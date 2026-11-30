# Changelog

All notable changes to Cairn are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] — 2026-11-30

First public release.

### Added

- **`exp_search`** — searches a configured Markdown directory for a multi-word query.
  A file matches when every term appears in it (terms may sit on different lines);
  matching lines are returned with `file:line`. Literal substring matching, no
  embeddings, no network.
- **`workflow_mode`** — switches between `urgent` and `normal`. Entering `urgent`
  restricts the configured tools out of resolution and injects a short discipline;
  returning to `normal` releases both.
- **`workflow_status`** — read-only mode, remaining time against a deadline, hidden tools.
- **`workflow_closeout`** — records a one-line conclusion and optionally runs a
  configured command with the conclusion substituted for `{summary}`.
- **Closeout guard** — steers a turn back when it edited files without calling
  `workflow_closeout`. Capped per session, skipped in urgent mode, skipped for
  subagents.
- **Auto urgent** — a user message containing a trigger word switches the mode for
  that step without a tool call.
- **Two-layer tool denial** — `ctx.tools.restrict()` for global tools, plus a
  dispatch-time `ctx.tools.guard()` for the scope-local ones `restrict` rejects.

### Fixed

- Closeout subprocess output turned into mojibake on Windows when the child process
  wrote in the system code page. Subprocesses now get `PYTHONIOENCODING=utf-8` and
  `PYTHONUTF8=1`, which Python-style scripts honour and other programs ignore.

[Unreleased]: https://github.com/mikasase66/dsh-workflow/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/mikasase66/dsh-workflow/releases/tag/v0.1.0
