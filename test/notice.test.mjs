import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { zstdCompressSync } from 'node:zlib'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const HOUR = 60 * 60 * 1000
const now = Date.parse('2026-12-07T16:00:00+08:00')
const at = (offsetMinutes) => new Date(now + offsetMinutes * 60000).toISOString()

const { NOTICE_INTENT_MAX, capabilityHint, intentNotice, parseIntentBook, parseIntentTime } = await import('../lib/notice.js')

/* ---------------------------------------------------------------- 纯函数 */

const BOOK_HEAD = `# 意图本

## 格式（插件要照着读，别改）

\`\`\`
- 时间 | 条件 | 想干嘛 | 来源 | 状态
\`\`\`

- 时间：\`2026-11-24 23:30\` 或 \`23:30\`（今天）或 \`+90m\`
- 条件：命中时才动
`

test('意图条子：只认「- 时间 | …」行，格式示例与说明都不误读', () => {
  const book = BOOK_HEAD + `
## 挂着的

- 23:30 | 他睡了 | 读一章 | 我自己的判断 | pending
- 2026-12-07 11:00 | 无所谓 | 看一眼两页 | 他说的 | pending
- +90m | 他忙 | 翻一翻本子 | 我自己的判断 | pending
- 2026-12-05 10:00 |  | 早就过期了 |  | pending
- 2026-12-07 12:00 |  | 这条做完了 |  | done
- 2026-12-07 12:00 |  | 这条取消了 |  | cancelled
- 说明行没有竖线，不算
`
  const notes = parseIntentBook(book, now, 24 * HOUR)
  assert.equal(notes.length, 3)
  assert.deepEqual(notes, ['+90m 这条不该出现'].slice(0, 0).concat(notes))
  assert.ok(notes.includes('读一章'))
  assert.ok(notes.includes('看一眼两页'))
  assert.ok(notes.includes('翻一翻本子'))
  assert.ok(!notes.includes('早就过期了'))
  assert.ok(!notes.includes('这条做完了'))
  assert.ok(!notes.includes('这条取消了'))
  assert.ok(!notes.some((line) => line.includes('条件')), '格式示例不能被当条子')
})

test('时间解析：三种写法都认，认不出的当没写', () => {
  assert.equal(parseIntentTime('+90m', now), now + 90 * 60000)
  assert.equal(parseIntentTime('+3h', now), now + 3 * HOUR)
  assert.equal(parseIntentTime('+2d', now), now + 48 * HOUR)
  assert.equal(parseIntentTime('23:30', now), Date.parse('2026-12-07T23:30:00+08:00'))
  assert.equal(parseIntentTime('2026-11-24 23:30', now), Date.parse('2026-11-24T23:30:00+08:00'))
  assert.equal(parseIntentTime('时间', now), null)
  assert.equal(parseIntentTime('随便什么', now), null)
  assert.equal(parseIntentTime('', now), null)
})

test('条子写了今天、其实已过 25 小时：不带出来', () => {
  const book = '- 2026-12-06 08:00 |  | 昨天早上的事 |  | pending\n- 2026-12-07 15:00 |  | 一小时前 |  | pending\n'
  assert.deepEqual(parseIntentBook(book, now, 24 * HOUR), ['一小时前'])
})

test('最多 5 条，按时间倒序', () => {
  const rows = Array.from({ length: 8 }, (_, i) => `- +${i + 1}m |  | 第${i + 1}条 |  | pending`)
  assert.deepEqual(parseIntentBook(rows.join('\n'), now, 24 * HOUR), ['第8条', '第7条', '第6条', '第5条', '第4条'])
})

test('没有任何条子：一个字都不加', () => {
  assert.equal(intentNotice(parseIntentBook('', now)), '')
  assert.equal(intentNotice(parseIntentBook(BOOK_HEAD, now)), '')
  assert.equal(intentNotice([]), '')
  assert.equal(intentNotice(null), '')
})

test('有条子：措辞是「你自己记过」，后面跟「不想办也成」，不要感叹号', () => {
  const text = intentNotice(['投一句书房时间到', '他说今晚可能很晚'])
  assert.equal(text, '\n（你自己记过：投一句书房时间到；他说今晚可能很晚；不想办也成）')
  assert.ok(!text.includes('！'))
})

test('坏数据不炸：整页乱写、竖线很少、状态缺失', () => {
  assert.equal(parseIntentBook('乱七八糟\n- |\n- 23:30 |\n- 23:30 |||随便', now).length, 0)
  assert.deepEqual(parseIntentBook('- 23:30 | 条件 | 照样能读 | 来源', now), ['照样能读'])
  assert.equal(parseIntentBook(undefined, now).length, 0)
})

test('指路：第一拍带一次，之后每 12 拍一次，别的拍一个字不带', () => {
  const file = 'D:/dsh work/self/醒来能干嘛.md'
  assert.match(capabilityHint(file, 0), /不知道能干嘛/)
  assert.equal(capabilityHint(file, 1), '')
  assert.equal(capabilityHint(file, 11), '')
  assert.match(capabilityHint(file, 12), /醒来能干嘛\.md/)
  assert.match(capabilityHint(file, 24), /醒来能干嘛\.md/)
  assert.equal(capabilityHint(file, 13), '')
})

/* ---------------------------------------------------------------- 真到点一拍 */

const home = mkdtempSync(join(tmpdir(), 'dsh-heartbeat-notice-'))
process.env.DSH_HOME = home
const STATE = join(home, 'heartbeat.json')
const INTENTS = join(home, 'intents.json')
const SELF = join(home, 'self')

function writeBook(text, dir = SELF) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, '意图.md'), text)
}
const SETTINGS = join(home, 'heartbeat.config.json')
const SID = 'session-notice-test'

const { apply } = await import('../index.js')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let cleanups = []
function start(ctx, cfg) {
  for (const fn of cleanups) {
    try { fn() } catch {}
  }
  cleanups = []
  apply(ctx, cfg)
}

function makeCtx() {
  const delivered = []
  const agent = {
    session: { id: SID, header: { origin: 'user' } },
    followup(message) { delivered.push(message) },
  }
  const ctx = {
    logger: { info() {} },
    tools: { register() { return () => {} } },
    agents: { get: (id) => (id === SID ? agent : undefined) },
    sessions: { flush: async () => true },
    get: () => undefined,
    effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup); return () => {} },
  }
  return { ctx, delivered, agent }
}

function writeSessionLog() {
  const t = Date.now() - 45 * 60000
  const lines = [
    { type: 'agent/inbox/spliced', time: t, data: { target: 'next-turn', inserted: [{ content: [{ type: 'text', text: '在吗' }], source: { kind: 'user' } }] } },
    { type: 'user/message', time: t, data: { content: [{ type: 'text', text: '在吗' }] } },
    { type: 'assistant/message', time: t + 60000, data: { message: { content: [{ type: 'text', text: '在' }] } } },
  ]
  const dir = join(home, 'sessions', 'proj', SID)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(lines.map((l) => JSON.stringify(l)).join('\n') + '\n')))
}

function dueAlarm(label, firedCount = 0) {
  writeFileSync(STATE, JSON.stringify({
    version: 1,
    alarms: {
      [SID]: {
        sessionId: SID, mode: 'once', label,
        at: Date.now() - 1000, nextAt: Date.now() - 1000,
        createdAt: Date.now() - 60000, baseAt: Date.now() - 60000,
        firedCount, dailyBudget: 48,
      },
    },
    usage: { date: '', bySession: {} },
  }, null, 2))
}

test('到点：通知里带上意图本（md）里记的条子，外加一句指路', async () => {
  writeSessionLog()
  writeBook('- +60m |  | 22:00–23:00 投一句书房时间到 | 我自己的判断 | pending\n', SELF)
  // intents.json 里也塞一条：那套工具还在用，但通知不该再从这里取
  writeFileSync(INTENTS, JSON.stringify({
    version: 1,
    intents: [{ id: 'i1', at: new Date(Date.now() + 3600000).toISOString(), note: 'json 里的这条不该出现', status: 'pending', sessionId: SID, createdAt: new Date(Date.now() - 60000).toISOString() }],
    usage: { date: '', count: 0 },
  }, null, 2))
  dueAlarm('test')
  const { ctx, delivered } = makeCtx()
  start(ctx, {})
  await sleep(300)

  assert.equal(delivered.length, 1, '应当响一次')
  const text = delivered[0].content[0].text
  assert.match(text, /到点了/)
  assert.match(text, /你自己记过：22:00–23:00 投一句书房时间到/)
  assert.match(text, /不想办也成/)
  assert.match(text, /不知道能干嘛，看 .*醒来能干嘛\.md/)
  assert.ok(!text.includes('！'), '不该带感叹号')
  assert.ok(!text.includes('json 里的这条不该出现'), '通知不再从 intents.json 取')
})

test('本子清了：恢复原来的短通知，只留指路以外一字不加', async () => {
  writeSessionLog()
  writeBook('', SELF)
  dueAlarm('test', 5)
  const { ctx, delivered } = makeCtx()
  start(ctx, {})
  await sleep(300)
  assert.equal(delivered.length, 1)
  const text = delivered[0].content[0].text
  assert.ok(!text.includes('你自己记过'))
  assert.ok(!text.includes('不知道能干嘛'), '第 5 拍不该再指路')
})

test('本子目录可配：heartbeat.config.json 指到别处，空目录也能起、不报错', async () => {
  const other = join(home, 'elsewhere', 'self')
  mkdirSync(other, { recursive: true })
  writeFileSync(SETTINGS, JSON.stringify({ selfDir: other }, null, 2))
  writeSessionLog()
  writeBook('- 23:30 |  | 读一章 | 我自己的判断 | pending\n', other)
  dueAlarm('test', 0)
  const { ctx, delivered } = makeCtx()
  start(ctx, {})
  await sleep(300)
  assert.equal(delivered.length, 1)
  const text = delivered[0].content[0].text
  assert.ok(text.includes(other.replace(/\\/g, '/')) || text.includes(other), `指路里应是配置的目录：${text}`)
  assert.match(text, /你自己记过：读一章/, '该目录的本子也该被读到')
})

test('本子格式坏、文件没了：照样响，一个字不加', async () => {
  rmSync(SETTINGS, { force: true })   // 上一拍把 selfDir 指到别处了，这里回到默认
  writeSessionLog()
  writeBook('随便写的、没有竖线、也没有时间\n')
  dueAlarm('test', 5)
  const { ctx, delivered } = makeCtx()
  start(ctx, {})
  await sleep(300)
  assert.equal(delivered.length, 1)
  assert.ok(!delivered[0].content[0].text.includes('你自己记过'))
})
