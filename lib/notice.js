/**
 * 唤醒通知里带什么。
 *
 * 只带它自己记过的意图，外加一句指路——能力清单是它自己攒的，别人替它写就成了派活。
 * 本子读不到、格式坏：这些函数只吐空串，绝不抛错（定时器不能被本子带崩）。
 */

/** 一次最多贴几条意图；意图本本身的上限也是 5 条 */
export const NOTICE_INTENT_MAX = 5

/** 未过期、还没收尾的意图，按时间倒序取最近几条，只取一句话 */
export function pickIntentNotes(doc, now = Date.now(), ttl = 24 * 60 * 60 * 1000) {
  const list = Array.isArray(doc?.intents) ? doc.intents : []
  const alive = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const status = String(item.status || 'pending')
    if (status === 'done' || status === 'cancelled' || status === 'expired') continue
    const at = Date.parse(item.at)
    if (Number.isFinite(at) && at < now - ttl) continue
    const note = String(item.note || '').replace(/\s+/g, ' ').trim()
    if (!note) continue
    alive.push({ note: note.slice(0, 120), at: Number.isFinite(at) ? at : 0 })
  }
  alive.sort((left, right) => right.at - left.at)
  return alive.slice(0, NOTICE_INTENT_MAX).map((item) => item.note)
}

/** 「到点了」后面那句；没有条子就一个字都不加 */
export function intentNotice(notes) {
  const list = (Array.isArray(notes) ? notes : []).filter(Boolean)
  if (list.length === 0) return ''
  return `\n（你自己记过：${list.join('；')}；不想办也成）`
}

/** 第一拍带一次，之后每 12 拍一次（防上下文压缩后把指路丢了）；不贴清单内容 */
export function capabilityHint(file, firedCount) {
  const count = Number(firedCount) || 0
  if (count !== 0 && count % 12 !== 0) return ''
  return `\n（不知道能干嘛，看 ${file}）`
}

/* ---------- 读人写的意图本（<selfDir>/意图.md） ---------- */

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS

/** `+90m` / `+3h` / `+2d`；`23:30`（今天）；`2026-11-24 23:30`。认不出返回 null */
export function parseIntentTime(raw, now = Date.now()) {
  const text = String(raw || '').trim()
  if (!text) return null
  const rel = text.match(/^\+(\d+)\s*([mhd])$/i)
  if (rel) {
    const n = Number(rel[1])
    const unit = { m: MINUTE_MS, h: 60 * MINUTE_MS, d: DAY_MS }[rel[2].toLowerCase()]
    return Number.isFinite(n) ? now + n * unit : null
  }
  const full = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})$/)
  if (full) {
    const stamp = new Date(
      Number(full[1]), Number(full[2]) - 1, Number(full[3]), Number(full[4]), Number(full[5])
    ).getTime()
    return Number.isFinite(stamp) ? stamp : null
  }
  const clock = text.match(/^(\d{1,2}):(\d{2})$/)
  if (clock) {
    const base = new Date(now)
    const stamp = new Date(
      base.getFullYear(), base.getMonth(), base.getDate(), Number(clock[1]), Number(clock[2])
    ).getTime()
    return Number.isFinite(stamp) ? stamp : null
  }
  return null
}

/**
 * 从意图本 md 里读条子。
 *
 * 只认「以 `- ` 开头、第一个 `|` 之前是时间」的行，拆 `时间 | 条件 | 想干嘛 | 来源 | 状态`；
 * 其它行一律当说明忽略（格式示例 `- 时间 | 条件 | 想干嘛 | 来源 | 状态` 里的「时间」解析不成时间，天然被跳过）。
 */
export function parseIntentBook(text, now = Date.now(), ttl = DAY_MS) {
  const out = []
  for (const line of String(text || '').split('\n')) {
    const body = line.replace(/^\s*-\s+/, '')
    if (body === line) continue
    const parts = body.split('|').map((part) => part.trim())
    if (parts.length < 2) continue
    const at = parseIntentTime(parts[0], now)
    if (!Number.isFinite(at)) continue
    const status = String(parts[4] || '').toLowerCase()
    if (status === 'done' || status === 'cancelled' || status === 'expired') continue
    if (at < now - ttl) continue
    const note = String(parts[2] || '').replace(/\s+/g, ' ').trim()
    if (!note) continue
    out.push({ note: note.slice(0, 120), at })
  }
  const seen = new Set()
  const ordered = out
    .sort((left, right) => right.at - left.at)
    .filter((item) => (seen.has(item.note) ? false : (seen.add(item.note), true)))
  return ordered.slice(0, NOTICE_INTENT_MAX).map((item) => item.note)
}
