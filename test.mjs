// 不装宿主也能跑：node test.mjs
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {
  DEFAULT_WRITE_TOOLS,
  ENTER_TEXT,
  EXIT_TEXT,
  MODE_NORMAL,
  MODE_URGENT,
  newRecord,
  release,
  formatStatus,
  stamp,
  parseDeadline,
  budget,
  findTrigger,
  isDenied,
  searchNotes,
  formatSearch,
  analyzeTurn,
  shouldSteer,
} from './core.mjs'

let fail = 0
const eq = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (!ok) {
    fail++
    console.log(`FAIL ${label}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`)
  } else console.log(`ok   ${label}`)
}
const truthy = (label, v) => eq(label, !!v, true)

// ---------- 文本 ----------
truthy('ENTER_TEXT 非空且不冗长', ENTER_TEXT.length > 20 && ENTER_TEXT.length < 600)
truthy('EXIT_TEXT 非空', EXIT_TEXT.length > 0)

// ---------- 时间 ----------
const st = stamp(new Date(2026, 10, 30, 21, 44, 13))
eq('stamp.iso 用本地时区', st.iso, '2026-11-30T21:44:13')

const now = new Date(2026, 10, 30, 21, 44, 13)
const dl = parseDeadline('22:00', now)
eq('deadline 22:00 落在当天 22 点', new Date(dl).getHours(), 22)
eq('deadline 乱码 → null', parseDeadline('后天'), null)
eq('deadline 空 → null', parseDeadline(''), null)
eq('remainMin', budget(dl, now.getTime()).remainMin, 15.8)
eq('overdue', budget(dl, now.getTime() + 3600_000).overdue, true)

// ---------- 触发词 ----------
const um = (t) => ({ role: 'user', content: [{ type: 'text', text: t }] })
eq('命中「紧急状态」', findTrigger([um('现在紧急状态，快答')]), '紧急状态')
eq('命中「赶时间」', findTrigger([um('赶时间，先说结论')]), '赶时间')
eq('普通请求不触发', findTrigger([um('帮我把这个重构一下')]), '')
eq('assistant 消息不触发', findTrigger([{ role: 'assistant', content: [{ type: 'text', text: '紧急' }] }]), '')
eq('空输入', findTrigger([]), '')
eq('非 text 块忽略', findTrigger([{ role: 'user', content: [{ type: 'image' }] }]), '')

// ---------- 档位判据 ----------
const recOn = { mode: MODE_URGENT, deny: ['ops_bash'] }
eq('紧急档拦名单内', isDenied(recOn, 'ops_bash'), true)
eq('紧急档放名单外', isDenied(recOn, 'pwsh'), false)
eq('常规档不拦', isDenied({ mode: MODE_NORMAL, deny: ['ops_bash'] }, 'ops_bash'), false)
eq('没记录不拦', isDenied(undefined, 'ops_bash'), false)

const r0 = newRecord()
truthy('新记录是常规档', formatStatus(r0).includes('常规档'))
const r1 = { ...newRecord(), mode: MODE_URGENT, sinceIso: '21:44:13', deny: ['ops_bash'], deadlineMs: dl }
truthy('紧急档回显工具', formatStatus(r1, now.getTime()).includes('ops_bash'))
truthy('紧急档回显剩余', formatStatus(r1, now.getTime()).includes('15.8 min'))

let calls = 0
r1.disposers = [() => calls++, () => calls++]
eq('release 调用数', release(r1), 2)
eq('release 清空', r1.disposers.length, 0)

// ---------- 事件解析 ----------
const ev = (type, turn, extra = {}) => ({ type, data: { turn, ...extra } })
const events = [
  ev('turn/start', 1),
  ev('tool/call', 1, { name: 'read' }),
  ev('tool/call', 1, { name: 'write' }),
  ev('turn/end', 1),
  ev('turn/start', 2),
  ev('tool/call', 2, { name: 'write' }),
  ev('tool/call', 2, { name: 'workflow_closeout' }),
  ev('turn/end', 2),
]
eq('第 1 轮写了文件、没收工', analyzeTurn(events, 1), { wrote: true, closedOut: false, toolNames: ['read', 'write'] })
eq('第 2 轮写了文件、也收工了', analyzeTurn(events, 2), {
  wrote: true,
  closedOut: true,
  toolNames: ['write', 'workflow_closeout'],
})
eq('空事件', analyzeTurn([], 1), { wrote: false, closedOut: false, toolNames: [] })
eq('自定义写工具名', analyzeTurn(events, 1, { writeTools: ['patch'] }).wrote, false)
truthy('DEFAULT_WRITE_TOOLS 含 write', DEFAULT_WRITE_TOOLS.includes('write'))

// ---------- 守卫决策 ----------
const base = { wroteFile: true, closedOut: false, mode: MODE_NORMAL, steers: 0, maxSteers: 2, requireCloseout: true }
eq('写文件没收工 → 拦', shouldSteer(base), true)
eq('已收工 → 不拦', shouldSteer({ ...base, closedOut: true }), false)
eq('没写文件 → 不拦', shouldSteer({ ...base, wroteFile: false }), false)
eq('紧急档 → 不拦', shouldSteer({ ...base, mode: MODE_URGENT }), false)
eq('超过上限 → 不拦', shouldSteer({ ...base, steers: 2 }), false)
eq('关了开关 → 不拦', shouldSteer({ ...base, requireCloseout: false }), false)

// ---------- 笔记检索（真建目录） ----------
const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-wf-'))
try {
  await writeFile(path.join(dir, '01-router.md'), '# 路由器\n半夜自己重启，是电源适配器老化。\n', 'utf8')
  await mkdir(path.join(dir, 'sub'))
  await writeFile(path.join(dir, 'sub', '02-pnpm.md'), 'pnpm 装插件装不上：先看 lockfile。\n', 'utf8')
  await writeFile(path.join(dir, 'note.txt'), '路由器 不该被扫到\n', 'utf8')

  const none = await searchNotes('', '路由器')
  eq('未配置 → configured:false', none.configured, false)
  truthy('未配置的提示语', formatSearch(none, '路由器').includes('未配置'))

  const hit = await searchNotes(dir, '路由器')
  eq('命中一个文件', hit.hits.length, 1)
  truthy('命中含文件名', hit.hits[0].file.includes('01-router.md'))
  eq('命中行号', hit.hits[0].line, 1)
  eq('非 md 不扫', hit.scanned, 2)

  const miss = await searchNotes(dir, '路由器 电源')
  eq('多词文件级命中（列两行）', miss.hits.length, 2)
  eq('多词跨行也算', miss.scanned, 2)
  const miss2 = await searchNotes(dir, '路由器 不存在的词')
  eq('少一个词就不算命中', miss2.hits.length, 0)

  const sub = await searchNotes(dir, 'lockfile')
  truthy('递归子目录', sub.hits.length === 1 && sub.hits[0].file.includes('02-pnpm.md'))
} finally {
  await rm(dir, { recursive: true, force: true })
}

if (fail) {
  console.log(`\n${fail} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
