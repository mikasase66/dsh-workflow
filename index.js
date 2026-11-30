// dsh-workflow：把「笔记 + 紧急档 + 收工守卫」当成一个状态机来管。
//
// 为什么是一个插件而不是三个：
//   这三件事共享同一个状态（当前档位）。紧急档要不要拦守卫、要不要提醒查库、收工要求多严，
//   全都取决于「现在是哪一档」。拆成三个插件，就要在三个地方各存一份状态，必然漂移。
//
// 开源取向：
//   - 不进任何本机路径。expDir / closeoutCommand 都由使用者配置，没配就降级。
//   - 不依赖 python、onnx、外置脚本。检索是纯 Node 读文件。
//   - 不认「回执格式」这类私有约定；收工只要求「调过 closeout 工具」。
import { defineTool } from '@deepseek-ai/dsh-tools'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import {
  DEFAULT_DENY,
  DEFAULT_WRITE_TOOLS,
  MODE_NORMAL,
  MODE_URGENT,
  ENTER_TEXT,
  EXIT_TEXT,
  newRecord,
  release,
  formatStatus,
  formatSearch,
  parseDeadline,
  budget,
  findTrigger,
  isDenied,
  formatDenial,
  searchNotes,
  shouldSteer,
  buildSteerText,
  analyzeTurn,
} from './core.mjs'

export const name = 'dsh-workflow'
export const inject = ['tools']

const CLOSEOUT_TOOL = 'workflow_closeout'

function userMessage(text) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({ kind: 'user' }),
  })
}

/** 把结论安全地塞进 shell 命令：跨平台各用各的引号规则。 */
function shellQuote(s) {
  const v = String(s || '')
  if (process.platform === 'win32') return `"${v.replace(/"/g, '""')}"`
  return `'${v.replace(/'/g, `'\\''`)}'`
}

function runCommand(command, cwd) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    let child
    try {
      child = spawn(command, {
        shell: true,
        cwd: cwd || process.cwd(),
        windowsHide: true,
        // 子进程若按系统代码页输出（Windows 上是 GBK），Node 按 UTF-8 解码就会全乱码。
        // 这两个变量让 Python 类脚本统一输出 UTF-8；别的程序忽略它们。
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      })
    } catch (err) {
      resolve({ ok: false, code: -1, out: '', err: String(err && err.message ? err.message : err), ms: 0 })
      return
    }
    let out = ''
    let err = ''
    const cap = 20000
    child.stdout.on('data', (b) => {
      if (out.length < cap) out += String(b)
    })
    child.stderr.on('data', (b) => {
      if (err.length < cap) err += String(b)
    })
    child.on('error', (e) => resolve({ ok: false, code: -1, out, err: String(e && e.message ? e.message : e), ms: Date.now() - t0 }))
    child.on('close', (code) => resolve({ ok: code === 0, code, out: out.trim(), err: err.trim(), ms: Date.now() - t0 }))
  })
}

export function apply(ctx, config = {}) {
  const cfg = {
    expDir: '',
    closeoutCommand: '',
    closeoutTool: CLOSEOUT_TOOL,
    requireCloseout: true,
    urgentDeny: DEFAULT_DENY,
    writeTools: DEFAULT_WRITE_TOOLS,
    autoUrgent: true,
    maxSteers: 2,
    ...config,
  }
  const denyDefault = Array.isArray(cfg.urgentDeny) && cfg.urgentDeny.length ? cfg.urgentDeny.map(String) : DEFAULT_DENY
  const agents = new Map() // Agent -> record

  const recOf = (agent) => {
    let r = agents.get(agent)
    if (!r) {
      r = newRecord()
      agents.set(agent, r)
    }
    return r
  }

  /** 进紧急档：先摘/挡工具，再记状态。两个监听（工具与 pre-step）共用。 */
  const enterUrgent = (agent, rec, opts = {}) => {
    const deny = Array.isArray(opts.deny) && opts.deny.length ? opts.deny.map(String) : denyDefault
    rec.deny = deny
    let note = ''
    try {
      const scope = agent && agent.ctx
      if (scope && scope.tools && typeof scope.tools.restrict === 'function') {
        const d = scope.tools.restrict({ deny })
        if (typeof d === 'function') rec.disposers.push(d)
        note = `已从工具表摘除：${deny.join(', ')}`
      } else {
        note = 'agent.ctx 上没有 tools.restrict：改由 guard 在调用前拒绝。'
      }
    } catch (err) {
      const msg = err && err.message ? err.message : String(err)
      if (/unknown global tool/.test(msg)) {
        note = `${deny.join(', ')} 不是 global tool，改由 guard 在调用前拒绝。`
      } else {
        rec.restrictError = msg
        note = `工具限制失败：${msg}`
      }
    }
    rec.mode = MODE_URGENT
    rec.since = Date.now()
    rec.sinceIso = new Date(rec.since).toTimeString().slice(0, 8)
    rec.deadlineMs = parseDeadline(opts.deadline)
    rec.note = opts.note ? String(opts.note) : ''
    return note
  }

  ctx.on('agent/created', ({ agent }) => {
    agents.set(agent, newRecord())
  })

  ctx.on('agent/disposed', ({ agent }) => {
    const r = agents.get(agent)
    if (!r) return
    release(r)
    agents.delete(agent)
  })

  // ---- 兜底拦截：restrict 只认 global tools，guard 才能挡住任意名字 ----
  try {
    if (ctx.tools && typeof ctx.tools.guard === 'function') {
      ctx.tools.guard((exec) => {
        try {
          const agent = exec && exec.agent
          if (!agent) return undefined
          const rec = agents.get(agent)
          if (!isDenied(rec, exec && exec.name)) return undefined
          return formatDenial(exec.name)
        } catch {
          return undefined
        }
      })
    }
  } catch (err) {
    if (ctx.logger && typeof ctx.logger.warn === 'function') {
      ctx.logger.warn(`[workflow] guard 注册失败：${err && err.message ? err.message : err}`)
    }
  }

  // ---- 自动进档：用户消息里出现触发词，就在这一步把纪律跟上 ----
  ctx.on('agent/pre-step', async (payload, next) => {
    let decision
    try {
      decision = await next()
    } catch (err) {
      throw err
    }
    try {
      if (!cfg.autoUrgent) return decision
      if (!decision || decision.kind !== 'enter') return decision
      const agent = payload && payload.agent
      if (!agent) return decision
      const rec = recOf(agent)
      if (rec.mode === MODE_URGENT) return decision
      const hit = findTrigger(payload.messages)
      if (!hit) return decision
      enterUrgent(agent, rec, { note: `auto:${hit}` })
      return { ...decision, messages: [...decision.messages, userMessage(ENTER_TEXT)] }
    } catch {
      return decision
    }
  })

  // ---- 收工守卫：改过文件却没调收工工具，就把模型拉回来 ----
  ctx.on('agent/turn-stopping', async ({ agent, turn }) => {
    try {
      const session = agent && agent.session
      if (!session || typeof session.ownEvents !== 'function') return
      const header = session.header || {}
      if (header.origin === 'subagent' || (header.delegationDepth || 0) > 0) return
      if (header.cwd && cfg.expDir && !String(header.cwd).startsWith(cfg.expDir)) {
        // 只在配置了经验目录时按 cwd 收窄；没配就全局生效（多数用户只有一个工作区）
      }
      const rec = recOf(agent)
      const a = analyzeTurn(session.ownEvents(), turn, { writeTools: cfg.writeTools, closeoutTool: cfg.closeoutTool })
      const go = shouldSteer({
        wroteFile: a.wrote,
        closedOut: a.closedOut,
        mode: rec.mode,
        steers: rec.steers,
        maxSteers: cfg.maxSteers,
        requireCloseout: cfg.requireCloseout,
      })
      if (!go) return
      rec.steers += 1
      agent.steer(userMessage(buildSteerText(cfg.closeoutTool)))
    } catch (err) {
      if (ctx.logger && typeof ctx.logger.warn === 'function') {
        ctx.logger.warn(`[workflow] turn-stopping：${err && err.message ? err.message : err}`)
      }
    }
  })

  const register = () => {
    ctx.tools.register(
      defineTool({
        name: 'workflow_mode',
        description:
          '切换当前会话的工作流档位。mode=urgent：挡住重型 shell 工具并注入极速纪律（不调研、不预演、第一句给结果），收工守卫同时让路；mode=normal：恢复完整流程。用户说「紧急状态」「快点」「赶时间」时先切 urgent，任务收尾或要回头查资料时切回 normal。',
        parameters: {
          mode: { type: 'string', enum: ['urgent', 'normal'], description: '目标档位。' },
          deadline: { type: 'string', description: '仅 urgent 用：截止时刻，支持 "22:00" 或 ISO 串，用于回算剩余分钟。' },
          note: { type: 'string', description: '仅 urgent 用：一句话记下为什么急。' },
          deny: {
            type: 'array',
            description: '仅 urgent 用：覆盖要挡的工具名列表，默认取配置 urgentDeny。',
            items: { type: 'string' },
          },
        },
        output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: v.message }] },
        execute: async (args, exec) => {
          const a = args || {}
          const agent = exec && exec.agent
          if (!agent) return { ok: false, status: 'no-agent', message: '拿不到当前 agent。' }
          const rec = recOf(agent)
          const mode = a.mode === 'urgent' ? MODE_URGENT : MODE_NORMAL

          if (mode === MODE_NORMAL) {
            const n = release(rec)
            rec.mode = MODE_NORMAL
            rec.since = 0
            rec.sinceIso = ''
            rec.deadlineMs = null
            rec.note = ''
            rec.restrictError = ''
            rec.deny = []
            try {
              if (exec && typeof exec.deferContext === 'function') exec.deferContext(userMessage(EXIT_TEXT))
              else if (typeof agent.inject === 'function') agent.inject(userMessage(EXIT_TEXT))
            } catch {}
            return { ok: true, status: 'normal', message: `已回到常规档（撤销 ${n} 项工具限制）。` }
          }

          if (rec.mode === MODE_URGENT) {
            return { ok: true, status: 'urgent', message: `本来就在紧急档。\n${formatStatus(rec)}` }
          }

          const note = enterUrgent(agent, rec, { deny: a.deny, deadline: a.deadline, note: a.note })
          try {
            if (exec && typeof exec.deferContext === 'function') exec.deferContext(userMessage(ENTER_TEXT))
            else if (typeof agent.inject === 'function') agent.inject(userMessage(ENTER_TEXT))
          } catch {}
          const b = budget(rec.deadlineMs)
          return {
            ok: true,
            status: 'urgent',
            message: [`已切紧急档：挡住 ${rec.deny.join(', ')}。${b ? ` 截止剩余 ${b.remainMin} min。` : ''}`, note]
              .filter(Boolean)
              .join('\n'),
          }
        },
      })
    )

    ctx.tools.register(
      defineTool({
        name: 'workflow_status',
        description: '只看当前工作流档位与剩余时间，不改任何状态。',
        parameters: {},
        output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: v.message }] },
        execute: async (_args, exec) => {
          const agent = exec && exec.agent
          if (!agent) return { ok: false, message: '拿不到当前 agent。' }
          const rec = recOf(agent)
          return { ok: true, status: rec.mode, message: formatStatus(rec) }
        },
      })
    )

    ctx.tools.register(
      defineTool({
        name: 'exp_search',
        description:
          '在工作流配置的经验目录里按关键词搜 Markdown 笔记（全部词都要命中），返回 文件:行号 + 命中行。开工前先用它捞旧结论，比从零想一遍便宜。目录没配置时明确返回未配置，不会静默查空。',
        parameters: {
          query: { type: 'string', description: '一句话任务描述；空白分隔的多个词按「全部命中」处理。' },
          limit: { type: 'number', description: '最多返回几条命中，默认 12。' },
        },
        output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: v.message }] },
        execute: async (args) => {
          const a = args || {}
          const q = String(a.query || '').trim()
          if (!q) return { ok: false, message: '需要 query：一句话任务描述。' }
          const r = await searchNotes(cfg.expDir, q, { limit: Number(a.limit) || 12 })
          return { ok: true, configured: r.configured, hits: r.hits.length, message: formatSearch(r, q) }
        },
      })
    )

    ctx.tools.register(
      defineTool({
        name: CLOSEOUT_TOOL,
        description:
          '收工：把本轮的一句话结论记下来。配置了 closeoutCommand 时执行它并把输出带回来；没配置就只记录结论。改过文件的轮次调它一次，收工守卫就不会再拉你。',
        parameters: {
          summary: { type: 'string', description: '一句话结论：改了什么、结论是什么、还有什么没解决。' },
          dry: { type: 'boolean', description: '只记录结论，不执行配置的 closeoutCommand。' },
        },
        output: { schema: { type: 'json' }, render: (_a, v) => [{ type: 'text', text: v.message }] },
        execute: async (args, exec) => {
          const a = args || {}
          const summary = String(a.summary || '').trim()
          if (!summary) return { ok: false, message: '需要 summary：一句话结论。' }
          const agent = exec && exec.agent
          if (agent) {
            const rec = recOf(agent)
            rec.closeouts += 1
            rec.note = summary.slice(0, 200)
          }
          if (a.dry || !cfg.closeoutCommand) {
            return {
              ok: true,
              ran: false,
              message: cfg.closeoutCommand
                ? `已记录结论（dry，未执行命令）：${summary}`
                : `已记录结论：${summary}\n（未配置 closeoutCommand，只留痕，不执行任何脚本）`,
            }
          }
          const cwd = agent && agent.session && agent.session.header ? agent.session.header.cwd : undefined
          // {summary} 会被替换成带引号的结论；没写占位符就原样执行。
          const cmd = String(cfg.closeoutCommand).includes('{summary}')
            ? String(cfg.closeoutCommand).replaceAll('{summary}', shellQuote(summary))
            : String(cfg.closeoutCommand)
          const r = await runCommand(cmd, cwd)
          const head = r.ok ? `收工命令通过（${r.ms} ms）` : `收工命令失败（exit ${r.code}，${r.ms} ms）`
          return {
            ok: r.ok,
            ran: true,
            code: r.code,
            message: [head, summary, r.out ? `\n${r.out}` : '', r.err ? `\nstderr: ${r.err}` : ''].filter(Boolean).join('\n'),
          }
        },
      })
    )
  }

  if (ctx.tools && typeof ctx.tools.register === 'function') register()
  else if (typeof ctx.inject === 'function') ctx.inject(['tools'], register)
}
