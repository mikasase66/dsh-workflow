# Cairn

[![test](https://github.com/mikasase66/dsh-workflow/actions/workflows/test.yml/badge.svg)](https://github.com/mikasase66/dsh-workflow/actions/workflows/test.yml)
[![license](https://img.shields.io/github/license/mikasase66/dsh-workflow)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D20-5FA04E?logo=node.js&logoColor=white)](package.json)

> *A cairn is the stack of stones a hiker leaves so the next person finds the trail.*

A workflow plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): **search what you already learned → do the work → leave one line behind** — with a switch that shortens the middle step when time runs out.

## The three problems it fixes

**1. Every task starts from zero.**
You solved this exact thing three weeks ago. The notes are somewhere. You re-derive it anyway, because searching felt slower than thinking.
→ `exp_search` returns `file:line` from your own Markdown directory in milliseconds.

**2. When time is short, the agent gets slower, not faster.**
Under pressure it reads more, explores more, writes more scripts, and verifies twice. Exactly backwards.
→ `workflow_mode urgent` removes heavy tools from the tool table and injects five lines of discipline.

**3. Work ends without a trace.**
Files changed, a decision made, nothing recorded. Next month it is problem 1 again.
→ `workflow_closeout` demands one line, and a guard steers the turn back if you skip it.

These three are **one plugin, not three**. They share one piece of state — the current mode. Urgent mode changes what the guard should do, what verification is allowed, and how much closing out is reasonable. Split across three plugins, that state gets copied three times and drifts.

## Install

In DSH: **Plugins → Add plugin**, then pick this directory.

Or add it to your profile's `cordis.patch.yml`:

```yaml
- insert:
    - id: dsh-workflow
      name: dsh-workflow
      config:
        expDir: "/path/to/your/notes"
```

Restart DSH once. Four tools appear: `exp_search`, `workflow_mode`, `workflow_status`, `workflow_closeout`.

## Configure

Every key is optional. **An empty config still loads and behaves sensibly** — that is the whole point of making the defaults empty.

```yaml
- id: dsh-workflow
  config:
    expDir: "/path/to/your/notes"                      # markdown directory to search
    closeoutCommand: "python tools/closeout.py -m {summary}"
    requireCloseout: true
    urgentDeny: ["ops_bash"]
    autoUrgent: true
    maxSteers: 2
```

| Key | Default | What it does |
|---|---|---|
| `expDir` | `""` | Directory searched by `exp_search`. Empty → the tool says "not configured" instead of silently returning nothing. |
| `closeoutCommand` | `""` | Command run by `workflow_closeout`. `{summary}` is replaced with the quoted conclusion. Empty → record only, execute nothing. |
| `closeoutTool` | `"workflow_closeout"` | Tool name the guard counts as "this turn closed out". Point it at your own closeout tool if you have one. |
| `requireCloseout` | `true` | `false` disables the guard entirely. |
| `urgentDeny` | `["ops_bash"]` | Tools blocked while in urgent mode. |
| `writeTools` | `["write","edit",…]` | Tool names counted as "edited a file", for the guard. |
| `autoUrgent` | `true` | Watch user messages for trigger words and switch automatically. |
| `maxSteers` | `2` | Per-session cap on closeout reminders. |

## A session, end to end

```
you:    the build fails on CI but passes locally
agent:  exp_search "build 失败 CI 本地通过"
        → 12-部署与运维.md:88  本地 Node 版本和 CI 容器不一致，先对齐 engines
        (fixes it from that line, instead of exploring for ten minutes)
        ...
        write  package.json
        workflow_closeout summary="对齐 engines.node 到 20.x；CI 容器仍是 18，已在 workflow 里升"
        → closeout command passed (1.2 s)
```

And when time is short:

```
you:    紧急状态，22:00 前要交
agent:  workflow_mode urgent deadline=22:00
        → urgent mode: ops_bash blocked. 34.2 min left.
        (stops researching, answers directly, still leaves one line at the end)
```

## Tools

### `exp_search`

```
query: "build 失败 CI"   limit: 12
```

Searches `.md` files under `expDir`, up to 6 levels deep, skipping `.git`, `node_modules`, `.obsidian`, `dist`, `build`. **All terms must appear in the same file** (they may be on different lines); matching lines are then listed.

```
笔记命中 5 条（扫 8 个 md）
12-部署与运维.md:88  本地 Node 版本和 CI 容器不一致，先对齐 engines
```

Literal substring matching, no embeddings, no network. If you want semantic search, keep your own retriever — this one is deliberately boring.

### `workflow_mode`

```
mode: "urgent" | "normal"
deadline?: "22:00" | ISO string
note?: "why now"
deny?: ["ops_bash", "..."]
```

Switching to `urgent` does three things, in this order:

1. Calls `ctx.tools.restrict({ deny })` — removes those tools from resolution.
2. If `restrict` rejects a name (it only accepts *global* tools), falls back to a `ctx.tools.guard()` registered at load time, which denies at dispatch.
3. Injects the five-line discipline as context, so the next step sees it.

Switching back to `normal` releases the restriction and injects the inverse message. State is **per agent** — other sessions, subagents, and parent agents are untouched, and `agent/disposed` releases everything.

### `workflow_status`

Read-only. Mode, remaining minutes against the deadline, which tools are hidden. No side effects.

### `workflow_closeout`

```
summary: "what changed, what you concluded, what is still open"
dry?: true
```

Records the line, then runs `closeoutCommand` with `{summary}` substituted (quoted for the current platform). Subprocesses get `PYTHONIOENCODING=utf-8` / `PYTHONUTF8=1` so Python-style scripts do not turn Chinese output into mojibake on Windows.

## The guard

A turn that **edited a file** and did **not** call `workflow_closeout` gets steered back once, with a short reminder. Constraints that keep it from being annoying:

- Never in urgent mode — the whole point there is to stop early.
- At most `maxSteers` (2) per session.
- Never for subagents (`delegationDepth > 0`).
- Never when nothing was written.

The judgement is deliberately mechanical: it looks for a `tool/call` whose name is in `writeTools` inside the current turn's events. It does not parse prose, look for receipts, or guess intent.

## Privacy

- Reads only the tree under `expDir`.
- **Writes nothing** — no cache, no index, no copy.
- **No network access** of any kind.
- Runs a command only if you put one in `closeoutCommand`.
- Ships with **no paths, project names, or note content** — the package is mechanism only.

## Limitations

- `exp_search` is line-based substring matching. It stops at `limit` hits, so one early file can fill the budget; raise `limit` or narrow the query.
- The guard judges only visible `tool/call` names. A turn that edits files through a tool you did not list in `writeTools` is not caught.
- `autoUrgent` matches text, so a message that merely *mentions* "urgent" switches the mode. Disable it if that is too eager.
- `closeoutCommand` runs through the shell with your user's permissions. Put only a command you trust there.
- Restricting a tool that is not a global tool logs a fallback note rather than failing — the guard still blocks it, but it stays visible in the tool table.

## 中文速览

**Cairn**（石堆路标）——徒步者在路边堆石头，给后来的人指路。经验库就是这个东西。

它只干三件事，对应三个真问题：

1. **每次都从零想** → `exp_search` 在你自己指定的 Markdown 目录里搜，返回 `文件:行号`。
2. **越急越慢** → `workflow_mode urgent` 把重型工具从工具表摘掉，注入五句纪律。
3. **干完不留痕** → `workflow_closeout` 要一句话；不写就把你拉回来。

三者共享同一个「当前档位」，所以是一个插件。紧急档下守卫让路、收工只要求一句话——这些判断都需要知道现在是哪一档。

配置全空也能跑：`expDir` 空就明说「未配置」，`closeoutCommand` 空就只记录不执行。**不上传任何东西**，不写缓存、不联网，包里没有作者的路径或笔记。

## Development

No dependencies, no build step.

```bash
node --check index.js && node --check core.mjs
node test.mjs
```

`core.mjs` is pure logic and holds every decision worth testing; `index.js` is host
wiring. If you change a tool signature or a config key, update the tables above in
the same commit.

- [CONTRIBUTING.md](CONTRIBUTING.md) — what gets merged, and the five changes that get rejected
- [CHANGELOG.md](CHANGELOG.md) — what changed when
- [SECURITY.md](SECURITY.md) — exactly what this plugin reads, writes, executes, and never sends
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) — the short version

## License

MIT
