// dsh-workflow 的纯逻辑层：状态机、触发词、笔记检索、守卫判据。
// 不 import 宿主包，可直接 `node` 跑（这也是它的测试方式）。
//
// 开源约束（决定了很多写法）：
// 1. 不含任何本机路径。所有目录都从 config 进来；没配就降级，绝不猜 $HOME 下的固定名字。
// 2. 不依赖 python / onnx / 任何外置运行时。检索用纯 Node 读文件，跨平台。
// 3. 收工动作不内置业务脚本，只留一个可配置的 command；空则只提醒，不执行。
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

export const DEFAULT_DENY = ['ops_bash']

/** 触发紧急档的词。只认用户自己打的字，注入消息靠 rec.mode 幂等挡住。 */
export const TRIGGER_RE = /(紧急状态|紧急|快点|快一点|赶时间|来不及|没时间)/

export const MODE_URGENT = 'urgent'
export const MODE_NORMAL = 'normal'

/** 开启紧急档时注入的纪律。要短——每次都吃上下文。 */
export const ENTER_TEXT = [
  '[紧急档] 用户要求快速反应。本轮起：',
  '1. 不调研——不读条目、不读源码、不 grep 工具表、不写脚本探路',
  '2. 不预演——一个动作做到位，错了再补，不反复验证',
  '3. 不铺陈——第一句就给结果，过程最多一句',
  '4. 单次调用解决一件事；能用现成工具就不拼命令行',
  '5. 只有不可逆或会真丢数据的操作才先确认',
  '收工仍要留痕，但可以只写一句结论。恢复：workflow_mode mode=normal',
].join('\n')

export const EXIT_TEXT = '[常规档] 已恢复完整工作流：可以查笔记、写脚本、多步验证、跑收工检查。'

// ---------- 时间（不写死时区，用宿主本地时间） ----------

export function stamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  return { date, time, iso: `${date}T${time}`, epochMs: d.getTime() }
}

/** "22:00" / "22:00:30" / ISO 串 → epoch ms；解析不了返回 null。 */
export function parseDeadline(spec, now = new Date()) {
  const s = String(spec || '').trim()
  if (!s) return null
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s)
  if (m) {
    const d = new Date(now)
    d.setHours(Number(m[1]), Number(m[2]), Number(m[3] || 0), 0)
    const ms = d.getTime()
    return Number.isFinite(ms) ? ms : null
  }
  const ms = Date.parse(s)
  return Number.isFinite(ms) ? ms : null
}

export function budget(deadlineMs, nowMs = Date.now()) {
  if (deadlineMs === null || deadlineMs === undefined) return null
  const remainSec = Math.round((deadlineMs - nowMs) / 1000)
  return { remainSec, remainMin: +(remainSec / 60).toFixed(1), overdue: remainSec <= 0 }
}

// ---------- 状态 ----------

export function newRecord() {
  return {
    mode: MODE_NORMAL,
    since: 0,
    sinceIso: '',
    deadlineMs: null,
    note: '',
    disposers: [],
    restrictError: '',
    deny: [],
    steers: 0,
    closeouts: 0,
  }
}

export function release(rec) {
  if (!rec) return 0
  let n = 0
  for (const d of rec.disposers.splice(0)) {
    try {
      d()
      n++
    } catch {}
  }
  return n
}

/** 触发词检测：只看用户消息的 text 块。 */
export function findTrigger(messages) {
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || m.role !== 'user') continue
    const parts = Array.isArray(m.content) ? m.content : []
    const text = parts.map((c) => (c && c.type === 'text' ? String(c.text || '') : '')).join('\n')
    if (!text) continue
    const hit = TRIGGER_RE.exec(text)
    if (hit) return hit[0]
  }
  return ''
}

/** guard 判据：该工具名在当前档位下要被拒。 */
export function isDenied(rec, name) {
  if (!rec || rec.mode !== MODE_URGENT) return false
  const n = String(name || '')
  if (!n) return false
  return Array.isArray(rec.deny) && rec.deny.includes(n)
}

export function formatDenial(name) {
  return `紧急档中：「${name}」被挡住——这类调用一次就是几十秒。确实需要就先 workflow_mode mode=normal。`
}

export function formatStatus(rec, nowMs = Date.now()) {
  if (!rec) return '工作流：常规档（无记录）。'
  if (rec.mode !== MODE_URGENT) {
    return '工作流：常规档。完整流程可用（查库 / 写脚本 / 多步验证 / 收工检查）。'
  }
  const out = [`工作流：紧急档（${rec.sinceIso} 起）`]
  const b = budget(rec.deadlineMs, nowMs)
  if (b) out.push(`截止剩余 ${b.remainMin} min${b.overdue ? '（已过期）' : ''}`)
  out.push(rec.deny.length ? `已挡工具：${rec.deny.join(', ')}` : '已挡工具：（无）')
  if (rec.restrictError) out.push(`工具限制未生效：${rec.restrictError}`)
  if (rec.note) out.push(`备注：${rec.note}`)
  return out.join('\n')
}

// ---------- 笔记检索（纯 Node，跨平台，零依赖） ----------

const SKIP_DIRS = new Set(['.git', 'node_modules', '.obsidian', '.vec', '_vec', 'dist', 'build'])

async function walkMd(dir, maxFiles, depth = 0, out = []) {
  if (depth > 6 || out.length >= maxFiles) return out
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    if (out.length >= maxFiles) break
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue
      await walkMd(p, maxFiles, depth + 1, out)
    } else if (e.isFile() && /\.md$/i.test(e.name)) {
      out.push(p)
    }
  }
  return out
}

/**
 * 在给定目录里搜 md：**文件级**要求全部词都出现（可以分布在不同行），
 * 再逐行列出含任一词的行。目录为空或不存在时返回 configured:false。
 * @returns {{configured:boolean, dir:string, scanned:number, hits:Array}}
 */
export async function searchNotes(dir, query, { limit = 12, maxFiles = 400, maxBytes = 1_500_000 } = {}) {
  const base = String(dir || '').trim()
  if (!base) return { configured: false, dir: '', scanned: 0, hits: [] }
  const terms = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return { configured: true, dir: base, scanned: 0, hits: [] }

  const files = await walkMd(base, maxFiles)
  const hits = []
  let scanned = 0
  for (const f of files) {
    if (hits.length >= limit) break
    let text
    try {
      text = await readFile(f, 'utf8')
    } catch {
      continue
    }
    if (text.length > maxBytes) continue
    scanned++
    const lowAll = text.toLowerCase()
    if (!terms.every((t) => lowAll.includes(t))) continue
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const low = lines[i].toLowerCase()
      if (!terms.some((t) => low.includes(t))) continue
      hits.push({
        file: path.relative(base, f) || path.basename(f),
        line: i + 1,
        text: lines[i].trim().slice(0, 240),
      })
      if (hits.length >= limit) break
    }
  }
  return { configured: true, dir: base, scanned, hits }
}

export function formatSearch(r, query) {
  if (!r.configured) {
    return `笔记未配置（expDir 为空），跳过检索。查 "${query}" 请直接用 grep/glob 在你自己知道的目录里找。`
  }
  if (!r.hits.length) {
    return `笔记无命中："${query}"（扫了 ${r.scanned} 个 md，目录 ${r.dir}）`
  }
  const out = [`笔记命中 ${r.hits.length} 条（扫 ${r.scanned} 个 md）`]
  for (const h of r.hits) out.push(`${h.file}:${h.line}  ${h.text}`)
  return out.join('\n')
}

// ---------- 收工判据 ----------

/** 写文件的工具名。可被 config 覆盖。 */
export const DEFAULT_WRITE_TOOLS = ['write', 'edit', 'write_file', 'multi_edit', 'apply_patch', 'str_replace_editor']

export function isWriteCall(name, writeTools = DEFAULT_WRITE_TOOLS) {
  return writeTools.includes(String(name || ''))
}

/**
 * 从会话事件里取某一轮：动没动文件、有没有调收工。
 * 事件名与 payload 形状取自宿主实测：turn/start、turn/end、tool/call{name,arguments}。
 * 放在 core 而不是 index：这样不装宿主也能测。
 */
export function analyzeTurn(events, turn, opts = {}) {
  const writes = new Set(opts.writeTools || DEFAULT_WRITE_TOOLS)
  const closeoutTool = opts.closeoutTool || 'workflow_closeout'
  const out = { wrote: false, closedOut: false, toolNames: [] }
  let inside = false
  for (const e of Array.isArray(events) ? events : []) {
    const t = e && e.data ? e.data.turn : undefined
    if (e && e.type === 'turn/start' && t === turn) {
      inside = true
      continue
    }
    if (e && e.type === 'turn/end' && t === turn) {
      inside = false
      continue
    }
    if (!inside || !e || e.type !== 'tool/call') continue
    const n = String((e.data && e.data.name) || '')
    if (!n) continue
    out.toolNames.push(n)
    if (writes.has(n)) out.wrote = true
    if (n === closeoutTool) out.closedOut = true
  }
  return out
}

/**
 * 该不该在轮次结束时把模型拉回来补收工。
 * 只看够得到的证据：本轮有写文件调用、没有收工调用、不在紧急档、还没超次数。
 */
export function shouldSteer({ wroteFile, closedOut, mode, steers, maxSteers, requireCloseout }) {
  if (!requireCloseout) return false
  if (!wroteFile) return false
  if (closedOut) return false
  if (mode === MODE_URGENT) return false
  return (steers || 0) < (maxSteers || 2)
}

export function buildSteerText(closeoutTool) {
  return (
    `这一轮改过文件，但没有留收工痕迹。请先调 ${closeoutTool} 写下一句结论` +
    '（改了什么、结论是什么、还有什么没解决），再结束这一轮。' +
    '纯查询或没改文件时忽略本条。'
  )
}
