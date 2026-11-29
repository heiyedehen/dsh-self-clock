import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { zstdCompressSync } from 'node:zlib'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const home = mkdtempSync(join(tmpdir(), 'dsh-heartbeat-journal-'))
process.env.DSH_HOME = home
const STATE = join(home, 'heartbeat.json')
const JOURNAL = join(home, 'heartbeat-journal.jsonl')

const { apply } = await import('../index.js')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function readJournal() {
  if (!existsSync(JOURNAL)) return []
  return readFileSync(JOURNAL, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line))
}

/** 造一份会话日志：他 45 分钟前说话、我 40 分钟前回过（够远，判定该投） */
function writeSessionLog(sessionId) {
  const now = Date.now()
  const lines = [
    { type: 'agent/inbox/spliced', time: now - 45 * 60000, data: { target: 'next-turn', inserted: [{ content: [{ type: 'text', text: '在吗' }], source: { kind: 'user' } }] } },
    { type: 'user/message', time: now - 45 * 60000, data: { content: [{ type: 'text', text: '在吗' }] } },
    { type: 'assistant/message', time: now - 40 * 60000, data: { message: { content: [{ type: 'text', text: '在' }] } } },
  ]
  const dir = join(home, 'sessions', 'proj', sessionId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(lines.map((l) => JSON.stringify(l)).join('\n') + '\n')))
}

let pendingCleanups = []

function makeCtx(sessionId) {
  const delivered = []
  const cleanups = []
  const tools = new Map()
  const agent = {
    session: { id: sessionId, header: { origin: 'user' } },
    followup(message) { delivered.push(message) },
  }
  const ctx = {
    logger: { info() {} },
    tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    agents: { get: (id) => (id === sessionId ? agent : undefined) },
    sessions: { flush: async () => true },
    get: () => undefined,
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') { cleanups.push(cleanup); pendingCleanups.push(cleanup) }
      return () => {}
    },
  }
  return { ctx, delivered, tools }
}

function writePastAlarm(sessionId, label) {
  writeFileSync(STATE, JSON.stringify({
    version: 1,
    alarms: {
      [sessionId]: {
        sessionId,
        label,
        mode: 'once',
        enabled: true,
        at: Date.now() - 1000,
        nextAt: Date.now() - 1000,
        windowStart: 0,
        windowEnd: 1440,
        dailyBudget: 48,
      },
    },
    usage: { date: '', bySession: {} },
  }, null, 2))
}

test.after(() => {
  for (const fn of pendingCleanups) { try { fn() } catch {} }
  try { rmSync(home, { recursive: true, force: true }) } catch {}
})

test('到点之后日志里落一行，带 +08:00 本地时间与 used/budget', async () => {
  const sessionId = 'session-jfire'
  writeSessionLog(sessionId)
  writePastAlarm(sessionId, '日志自测')
  const { ctx } = makeCtx(sessionId)
  apply(ctx, { quietStart: '', quietEnd: '', dailyBudget: 24 })
  await sleep(600)

  const lines = readJournal()
  assert.equal(lines.length, 1, '应该正好落一行')
  const entry = lines[0]
  assert.ok(['fired', 'skip'].includes(entry.outcome), `outcome 应是 fired 或 skip，实际 ${entry.outcome}`)
  assert.match(entry.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/)
  assert.equal(entry.session, sessionId, '短 id 未超长时应原样保留')
  assert.equal(typeof entry.used, 'number')
  assert.equal(typeof entry.budget, 'number')
  if (entry.outcome === 'skip') assert.equal(typeof entry.gate, 'string')
  else assert.equal(entry.label, '日志自测')
  for (const fn of pendingCleanups) { try { fn() } catch {} }
  pendingCleanups = []
})

test('日志超过 2000 行会截掉最老的', async () => {
  const many = []
  for (let i = 0; i < 2105; i += 1) {
    many.push(JSON.stringify({ at: '2026-11-30T00:00:00+08:00', session: 's', outcome: 'skip', gate: 'x', mode: 'normal', used: 0, budget: 48, label: '' }))
  }
  writeFileSync(JOURNAL, `${many.join('\n')}\n`)

  const sessionId = 'session-journal-prune'
  writeSessionLog(sessionId)
  writePastAlarm(sessionId, '')
  const { ctx } = makeCtx(sessionId)
  apply(ctx, { quietStart: '', quietEnd: '', dailyBudget: 24 })
  await sleep(600)
  for (const fn of pendingCleanups) { try { fn() } catch {} }
  pendingCleanups = []

  assert.equal(readJournal().length, 2000, '追加之后应该正好留 2000 行')
})

test('唤醒正文末尾会带上上一拍', async () => {
  const sessionId = 'session-hint'
  writeFileSync(JOURNAL, `${JSON.stringify({ at: '2026-11-30T03:36:00+08:00', session: sessionId, outcome: 'skip', gate: '距上条消息 34 分钟', mode: null, used: 0, budget: 48 })}\n`)
  writeSessionLog(sessionId)
  writePastAlarm(sessionId, '带提示')
  const { ctx, delivered } = makeCtx(sessionId)
  apply(ctx, { quietStart: '', quietEnd: '', dailyBudget: 24 })
  await sleep(600)
  for (const fn of pendingCleanups) { try { fn() } catch {} }
  pendingCleanups = []

  assert.equal(delivered.length, 1, '应该投递一次')
  const text = JSON.stringify(delivered[0])
  assert.ok(text.includes('（上一拍：03:36 跳过 · 距上条消息 34 分钟）'), `唤醒正文里没带上上一拍：${text.slice(0, 200)}`)
})

