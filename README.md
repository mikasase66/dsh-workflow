# Cairn

*A cairn is the stack of stones a hiker leaves so the next person finds the trail.*

One workflow state machine for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): **search your own notes → do the work → leave a conclusion**, with an urgent mode that shortens the middle step when time runs out.

It is deliberately **one plugin, not three**. Note search, the urgent switch, and the closeout guard all depend on the same piece of state — the current mode. Splitting them means copying that state three times and watching it drift.

## What it gives you

| Tool | What it does |
|---|---|
| `exp_search` | Greps a Markdown directory you configure. All query terms must match. Returns `file:line` plus the matching line. |
| `workflow_mode` | `urgent` hides heavy shell tools from the agent's tool table and injects a short discipline; `normal` restores the full pipeline. |
| `workflow_status` | Read-only: current mode, remaining time against a deadline, which tools are hidden. |
| `workflow_closeout` | Records a one-line conclusion. Runs your configured command only if you set one. |

Plus two behaviours that need no tool call:

- **Auto urgent** — a user message containing `urgent`, `紧急状态`, `快点`, `赶时间`, `没时间`, or similar switches the mode for that step.
- **Closeout guard** — a turn that edits files without calling `workflow_closeout` is steered back once. At most twice per session, and never while urgent mode is on.

## Install

```bash
dsh plugin install /path/to/dsh-workflow
```

Or add it to your profile's `cordis.patch.yml`:

```yaml
- insert:
    - id: dsh-workflow
      name: dsh-workflow
      config:
        expDir: "/path/to/your/notes"
```

## Configuration

Every key is optional. With an empty config the plugin still loads and behaves sensibly.

| Key | Default | Meaning |
|---|---|---|
| `expDir` | `""` | Markdown directory to search. Empty = `exp_search` reports "not configured" instead of silently finding nothing. |
| `closeoutCommand` | `""` | Shell command run by `workflow_closeout`. `{summary}` is replaced with the quoted conclusion. Empty = record only, execute nothing. |
| `closeoutTool` | `"workflow_closeout"` | Name treated as "this turn closed out", for the guard. Change it if you already have your own closeout tool. |
| `requireCloseout` | `true` | Set `false` to disable the guard entirely. |
| `urgentDeny` | `["ops_bash"]` | Tools hidden in urgent mode. |
| `writeTools` | `["write","edit",...]` | Tool names counted as "edited a file". |
| `autoUrgent` | `true` | Watch user messages for trigger words. |
| `maxSteers` | `2` | Per-session cap on closeout reminders. |

## How urgent mode actually works

Two layers, because one of them is not enough:

1. `ctx.tools.restrict({ deny })` — removes the tool from resolution. Strongest, but only covers *global* tools; a tool registered by another plugin throws `unknown global tool` here.
2. `ctx.tools.guard(fn)` — a dispatch-time denial. Covers any name, including the scope-local ones layer 1 cannot reach.

Both are registered; layer 2 is what actually catches tools like `ops_bash`. The injected discipline text is the weakest of the three and only shapes judgement.

Urgent mode is **per agent**: other sessions, subagents, and parent agents are untouched. `agent/disposed` releases every restriction.

## Privacy

- Reads only the directory in `expDir`.
- Writes nothing anywhere. No cache, no index, no copy.
- No network access of any kind.
- Runs a command only if you put one in `closeoutCommand`.
- Ships with no paths, project names, or note content — the package is mechanism only.

## Limitations

- `exp_search` is a literal substring match over lines, not a semantic search. No embeddings, no ranking; the first `limit` hits win.
- The guard judges only what it can see: a `tool/call` with a write-tool name and no closeout call in the same turn. A turn that edits files through a tool you did not list in `writeTools` will not be caught.
- Auto urgent matches text, so a message that merely *mentions* "urgent" switches the mode. Set `autoUrgent: false` if that is too eager.
- `workflow_closeout` executes `closeoutCommand` through the shell. It runs with your user's permissions — put only a command you trust there.

## 中文速览

一个插件管三件事：**查自己的笔记 → 干活 → 留一句结论**，中间那个"没时间了"的档位把查证和验证砍掉。

- `exp_search` 在你指定的 Markdown 目录里按关键词搜（多个词全部命中），返回 `文件:行号 + 命中行`。
- `workflow_mode urgent` 把重型 shell 工具从工具表摘掉（`restrict` + `guard` 双层），并注入极速纪律；`normal` 恢复。
- `workflow_closeout` 记一句结论；配了 `closeoutCommand` 才执行脚本。
- 改过文件却没调 closeout → 被拉回来一次，每会话最多两次，紧急档不拦。

**不上传任何东西**：只读你配置的目录，不写缓存、不联网、包里没有作者的路径或笔记内容。

## License

MIT
