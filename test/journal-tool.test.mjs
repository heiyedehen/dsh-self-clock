import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

// 单独一个进程跑：只起一次 apply，专测只读工具心跳日志
const home = mkdtempSync(join(tmpdir(), 'dsh-heartbeat-jtool-'))
process.env.DSH_HOME = home
const JOURNAL = join(home, 'heartbeat-journal.jsonl')

const { apply } = await import('../index.js')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const tools = new Map()
const cleanups = []
const ctx = {
  logger: { info() {} },
  tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
  agents: { get: () => undefined },
  sessions: { flush: async () => true },
  get: () => undefined,
  effect(fn) {
    const cleanup = fn()
    if (typeof cleanup === 'function') cleanups.push(cleanup)
    return () => {}
  },
}

test.after(() => {
  for (const fn of cleanups) { try { fn() } catch {} }
  try { rmSync(home, { recursive: true, force: true }) } catch {}
})

test('工具表里有 heartbeat_journal，能查到日志', async () => {
  const entries = [
    { at: '2026-11-30T03:30:00+08:00', session: 'session-tool', outcome: 'skip', gate: '距上条消息 34 分钟', mode: null, used: 2, budget: 48 },
    { at: '2026-11-30T04:00:00+08:00', session: 'session-tool', outcome: 'fired', gate: null, mode: 'normal', used: 3, budget: 48, label: 'x' },
  ]
  writeFileSync(JOURNAL, `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`)

  apply(ctx, {})
  await sleep(100)

  const tool = tools.get('heartbeat_journal')
  assert.ok(tool, `工具表里应有 heartbeat_journal（当前：${[...tools.keys()].join(',')}）`)
  assert.match(tool.description, /想知道上一拍为什么没响先查它/)

  const result = await tool.execute({ limit: 5 })
  assert.equal(result.ok, true)
  assert.equal(result.count, 2)
  assert.equal(result.lines.length, 2)
  assert.match(result.lines[0], /响过 · normal 3\/48/)
  assert.match(result.lines[1], /跳过 · 距上条消息 34 分钟/)

  const scoped = await tool.execute({ limit: 5, session: 'session-other' })
  assert.equal(scoped.ok, true)
  assert.equal(scoped.count, 0)
})

test('日志为空时给一句人话，不报错', async () => {
  writeFileSync(JOURNAL, '')
  const tool = tools.get('heartbeat_journal')
  const result = await tool.execute({})
  assert.equal(result.ok, true)
  assert.equal(result.count, 0)
  assert.match(result.message, /还没有记录/)
  // 文件内容没被工具写坏
  assert.equal(readFileSync(JOURNAL, 'utf8'), '')
})
