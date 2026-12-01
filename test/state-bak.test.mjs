import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const home = mkdtempSync(join(tmpdir(), 'dsh-heartbeat-bak-'))
process.env.DSH_HOME = home

const STATE = join(home, 'heartbeat.json')
const JOURNAL = join(home, 'heartbeat-journal.jsonl')

const { apply } = await import('../index.js')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function readJournal() {
  if (!existsSync(JOURNAL)) return []
  return readFileSync(JOURNAL, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
}

function makeCtx() {
  const cleanups = []
  const ctx = {
    logger: { info() {}, warn() {} },
    tools: { register() { return () => {} } },
    agents: { get: () => undefined },
    sessions: { flush: async () => true },
    get: () => undefined,
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return () => {}
    },
  }
  return { ctx, cleanups }
}

/** 本地日 key，跟 lib/core.js 的 dayKey 一致（YYYY-MM-DD） */
function today() {
  const date = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

test.after(() => {
  try { rmSync(home, { recursive: true, force: true }) } catch {}
})

test('盘上闹钟被清空：留 .bak、journal 记一行「盘上闹钟为空」', async () => {
  // 造现场：alarms 空，但今天还记着响过 3 次（就是 12-01 凌晨那种形状）
  const original = {
    version: 1,
    alarms: {},
    usage: { date: today(), bySession: { 'session-gone': 3 } },
  }
  writeFileSync(STATE, JSON.stringify(original, null, 2))

  const { ctx, cleanups } = makeCtx()
  apply(ctx, { quietStart: '', quietEnd: '', dailyBudget: 24 })
  await sleep(400)

  // 1) 落盘前留了上一版
  assert.ok(existsSync(`${STATE}.bak`), '应该留下 heartbeat.json.bak')
  const bak = JSON.parse(readFileSync(`${STATE}.bak`, 'utf8'))
  assert.equal(bak.usage.bySession['session-gone'], 3, 'bak 里应该是被覆盖前的原样')

  // 2) 启动时能看出「盘上是空的」
  const lines = readJournal()
  const hit = lines.find((entry) => entry.gate === '盘上闹钟为空（可能被覆盖）')
  assert.ok(hit, `journal 里应该有「盘上闹钟为空」那一行，实际：${JSON.stringify(lines)}`)
  assert.equal(hit.outcome, 'skip')
  assert.equal(hit.used, 3, '应该把今天响过的次数带上')
  assert.match(hit.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/)

  // 3) bak 只留一份，不攒
  const baks = readdirSync(home).filter((name) => name.startsWith('heartbeat.json.bak'))
  assert.deepEqual(baks, ['heartbeat.json.bak'], `bak 应该只有一份，实际：${baks.join(', ')}`)

  for (const fn of cleanups) { try { fn() } catch {} }
})

test('盘上闹钟正常时不写那行', async () => {
  writeFileSync(JOURNAL, '')
  const sessionId = 'session-keep'
  writeFileSync(STATE, JSON.stringify({
    version: 1,
    alarms: {
      [sessionId]: {
        sessionId, label: '还在', mode: 'cron', cron: '0 9 * * *', enabled: true,
        nextAt: Date.now() + 3600_000, windowStart: 0, windowEnd: 1440, dailyBudget: 48,
      },
    },
    usage: { date: today(), bySession: { [sessionId]: 2 } },
  }, null, 2))

  const { ctx, cleanups } = makeCtx()
  apply(ctx, { quietStart: '', quietEnd: '', dailyBudget: 24 })
  await sleep(400)

  const hit = readJournal().find((entry) => entry.gate === '盘上闹钟为空（可能被覆盖）')
  assert.equal(hit, undefined, '闹钟还在的时候不该记这一行')
  for (const fn of cleanups) { try { fn() } catch {} }
})
