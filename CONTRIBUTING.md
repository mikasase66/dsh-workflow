# Contributing to Cairn

Thanks for looking. Cairn is small on purpose — that is a feature, and it shapes what gets merged.

## Run it

No dependencies, no build step. Node 20+ is the only requirement.

```bash
node --check index.js && node --check core.mjs
node test.mjs
```

`test.mjs` is not a smoke test: it builds a temporary Markdown directory, synthesises session events, and asserts on the guard's decision. Keep that property. A change without a test is a change nobody can verify later.

## Where things live

| File | Holds | Rule |
|---|---|---|
| `core.mjs` | State machine, trigger words, note search, guard judgement | **Pure.** No host imports, no I/O beyond reading the note directory. Everything here must be testable with plain `node`. |
| `index.js` | Tool definitions, event listeners, config | **Wiring only.** If you find yourself writing logic here, it probably belongs in `core.mjs`. |
| `locale/*.json` | `meta.title` / `meta.description` shown in Plugins | Update **both** `en.json` and `zh.json` in the same PR. |
| `cordis.patch.yml` | Default config | Defaults must work with **empty values**. |
| `README.md` | Behaviour, config, limitations | If you change a tool signature or a config key, the README changes in the same commit. |

## What gets rejected

These are not style preferences; each one breaks a promise the plugin makes.

- **A network call.** The package says "no network access of any kind". One `fetch` makes that a lie.
- **Writing to disk outside your configured command.** No cache, no index, no copy. Users are told this.
- **A non-empty default path.** `expDir` and `closeoutCommand` default to `""` so the plugin works for someone who has no notes directory and no closeout script. Guess nothing.
- **Silent failure.** A missing config must say "not configured", not return an empty result. A rejected `restrict` must log the fallback, not swallow it.
- **A new runtime dependency.** The whole thing runs on Node built-ins. `fs`, `path`, `child_process`, `net` — that is the budget.

## Commits

Conventional prefixes, one concern per commit:

```
feat: add per-file hit cap to exp_search
fix: quote summary for shells that strip single quotes
docs: explain why expired deadline still blocks
test: cover empty query and non-user messages
```

## Adding a tool

Rarely the right answer. Before writing one, ask whether a config key changes the
existing behaviour enough. If a tool really is needed:

1. Put the logic in `core.mjs` with a pure function and a test.
2. Wire it in `index.js` using `defineTool`.
3. Add a row to the README tools table and the `meta.description` in both locales.
4. Say in the PR what happens when it is misconfigured.

## Reporting a security issue

See [SECURITY.md](SECURITY.md). Do not open a public issue for it.
