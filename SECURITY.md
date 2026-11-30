# Security policy

Cairn runs inside an agent session with your user's permissions. This page states
what it does with that access, and how to report a problem.

## What the plugin can and cannot do

**Reads** — Markdown files under the single directory you configure as `expDir`,
up to six levels deep, skipping `.git`, `node_modules`, `.obsidian`, `dist`, `build`.
Nothing outside that tree.

**Writes** — nothing. There is no cache, no index file, no copy of your notes.

**Network** — none. No sockets are opened by this plugin; `node:net` is imported in
an earlier iteration and is not part of the shipped surface.

**Executes** — only the command you put in `closeoutCommand`, only when the agent
calls `workflow_closeout`, and only with `{summary}` substituted. An empty
`closeoutCommand` executes nothing.

**States** — mode, deadline, and tool restrictions live in memory, keyed by agent.
They are released on `agent/disposed`. Nothing is persisted to disk.

## The one thing to be careful about

`closeoutCommand` runs through a shell with your permissions. Treat it exactly as
you would treat a line in your own crontab: quote paths, do not interpolate
untrusted values, and do not point it at anything destructive. `{summary}` is
quoted for the current platform before substitution, but the rest of the command
string is yours to get right.

## Reporting a vulnerability

Open a **private security advisory** on the repository (Security → Advisories →
Report a vulnerability), or contact the maintainer directly through the GitHub
profile linked in `package.json`.

Please do not open a public issue for anything that could be used against someone
running this plugin. Expect an initial reply within a few days; this is a
single-maintainer project, not a company.

Include: what you did, what happened, and the smallest config that reproduces it.
