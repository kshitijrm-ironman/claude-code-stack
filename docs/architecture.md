# Architecture

## The request path

Claude Code never talks to `api.anthropic.com` directly on this machine. Every
request passes through two local proxies first.

```
  Bash output ──► RTK hook ──┐              ┌──► Caveman ──► reply text
                             ▼              │
  Claude Code ───────────────────────────────
      │  ANTHROPIC_BASE_URL = http://127.0.0.1:8787
      ▼
  Headroom proxy  ──────────────── 127.0.0.1:8787
      │  --anthropic-api-url http://127.0.0.1:47821
      ▼
  pxpipe          ──────────────── 127.0.0.1:47821
      │
      ▼
  api.anthropic.com
```

Responses return along the same path in reverse. Both hops are plain HTTP on the
loopback interface; TLS is terminated once, by pxpipe, on the way out.

Compression outside this chain — RTK on Bash tool output, Caveman on reply text —
is covered in [`pipeline.md`](pipeline.md) and in *Token optimization layer* below.

## Why two proxies

They do different jobs and are independently replaceable.

**pxpipe** (`pxpipe-proxy`, Node) is the egress layer. It owns the real upstream
connection and is the only component that knows how to reach Anthropic. Anything
that needs to sit "closest to the wire" belongs here.

**Headroom** (`headroom-ai`, Python) is the context layer. It inspects and
compresses conversation payloads before they leave the machine. It deliberately
does not manage the upstream connection — it just forwards to whatever
`--anthropic-api-url` names, which happens to be pxpipe.

Because Headroom treats its upstream as opaque, you can pull pxpipe out of the
chain by pointing Headroom at `https://api.anthropic.com` instead, and everything
still works. The reverse is also true: unset `ANTHROPIC_BASE_URL` to `:47821` and
Claude Code talks to pxpipe alone, skipping compression.

## Ports

| Port | Owner | Bound by | Notes |
|---|---|---|---|
| `8787` | Headroom proxy | `python.exe` | What Claude Code points at |
| `47821` | pxpipe | `node.exe` | Headroom's upstream |

Both are loopback-only. Nothing in this stack opens a listener on an external
interface, and no firewall rule is required.

Changing a port means changing it in three places at once — the VBS template, the
other component's upstream URL, and `ANTHROPIC_BASE_URL`. There is no shared
config file; the values are wired through `scripts/_common.ps1` (`$StackDefaults`).

## Startup and ordering

Both proxies start from **Task Scheduler at logon**, each through a small
VBScript shim.

The shim exists for one reason: `wscript.exe` can launch a process with
`WshShell.Run(cmd, 0, False)` where `0` means *hidden window*. Registering the
executable directly with Task Scheduler leaves a console window flashing on every
logon, and on some configurations a persistent black window. VBScript is the
lightest way to get a truly silent launch without a helper binary.

```
 t=0s    logon
 t=0s    task "pxpipe-proxy"   → wscript pxpipe-silent.vbs   → node cli.js       → binds 47821
 t=15s   task "Headroom Proxy" → wscript headroom-silent.vbs → headroom proxy    → binds 8787
```

### Why 15 seconds

Task Scheduler has no "start after another task" relationship. Ordering is
enforced purely by the delay on the Headroom trigger.

Headroom performs an upstream health check shortly after binding. If pxpipe has
not yet claimed 47821, that check fails and Headroom logs an upstream error —
recoverable, but it produces a confusing first-request failure. Fifteen seconds is
comfortably more than pxpipe's cold start (typically ~1–2s) while staying short
enough to be invisible at logon.

The delay is set on the trigger, not in the script:

```xml
<LogonTrigger>
  <Delay>PT15S</Delay>
</LogonTrigger>
```

### Task settings that matter

- `RunLevel: HighestAvailable` — both tasks run elevated.
- `ExecutionTimeLimit: PT0S` — never time out. These are long-lived daemons; the
  default 72-hour limit would silently kill them.
- `MultipleInstances: IgnoreNew` — a manual `Start-ScheduledTask` while the proxy
  is already up does nothing rather than double-binding the port.
- pxpipe adds `RestartOnFailure` (3 attempts, 1 minute apart). Headroom does not:
  if pxpipe is down, restarting Headroom repeatedly does not help, and the retry
  noise obscures the real cause.

## MCP servers

The MCP servers are **not** part of the proxy chain. Claude Code spawns each one
as a child process and speaks MCP over stdio. They never touch ports 8787 or
47821.

| Server | Command | Provides |
|---|---|---|
| `headroom` | `headroom.EXE mcp serve` | On-demand context compression / retrieval |
| `mempalace` | `mempalace-mcp` | Persistent long-term memory across sessions |
| `playwright` | `npx @playwright/mcp@latest` | Browser automation against a local Chromium |

All three are registered at **user scope** (`claude mcp add … --scope user`),
landing in `~\.claude.json` under `mcpServers`. User scope makes them available in
every project directory; project scope would confine them to one repo.

Note that `headroom-ai` supplies both a proxy and an MCP server from one package.
They are separate processes with separate lifecycles — the proxy is a daemon
under Task Scheduler, the MCP server is spawned per Claude Code session.

## Plugins and skills

A third layer, independent of both the proxy chain and the MCP servers. Nothing
here opens a port or spawns a daemon; it all lives inside the Claude Code process.

| Piece | Kind | Where it lands |
|---|---|---|
| Ponytail | Plugin (hook + 6 skills) | `~\.claude\plugins\marketplaces\ponytail` |
| Graphify | Skill + Python CLI | `~\.claude\skills\graphify`, `graphifyy` on PATH |
| Caveman | Plugin (output compression) | `~\.claude\plugins\marketplaces\caveman` |
| RTK | Hook + Rust binary | winget package `rtk-ai.rtk` (older installs: `%APPDATA%\npm\rtk.exe`), `@RTK.md` imported by `CLAUDE.md` |

**Ponytail** registers a `SessionStart` hook. The hook is a small Node script that
prints its ruleset to stdout, and Claude Code prepends that output to the session
as an instruction block — which is why `node` has to be resolvable from the
non-interactive shell, not just an interactive terminal. Failure mode is silent:
no hook output, no always-on mode, skills still work.

**Graphify** is the inverse shape — the skill is the logic and the package is the
tool it drives. The skill's first step resolves an interpreter that can
`import graphify` (uv tool dir → pipx venv → active env) and caches the path in
`graphify-out\.graphify_python`. Graph state is per-project, written to
`graphify-out\` next to the scanned files, so it is not shared across machines the
way `~\.claude\projects` is.

Graphs built so far:

| Project | Graph |
|---|---|
| CODERED PDF Audit | 38 nodes · 66 edges · 8 communities |
| MarkItDown (`markitdown-app`) | 259 nodes · 446 edges · 8 communities |
| `steel-invoice-app` | 156 nodes · 316 edges · 14 communities |

Each run also drops a `## graphify` block into that project's `CLAUDE.md` — that
block, not the graph itself, is what points a later session at `graphify query`
instead of grep.

Ordering note: plugins and skills are read at session start. Installing either one
mid-session does nothing until Claude Code restarts.

## Token optimization layer

Added 2026-09-27, by hand — `install.ps1` does not touch it. Three pieces, three
different attachment points, no shared state:

| Piece | Attaches to | Cuts |
|---|---|---|
| RTK v0.50.0 | Bash tool output, before it enters context | 60-90% |
| Headroom + pxpipe | the request path itself | 3.4% then 21% |
| Caveman | Claude's own reply text | ~65% |
| ccusage | nothing — reads session JSONL after the fact | 0% (reporting) |

Ordering matters only for the proxy pair. RTK fires per Bash call, Caveman shapes
generation, and neither knows the other exists; either can be removed without
touching ports, tasks or `ANTHROPIC_BASE_URL`.

RTK is wired by `rtk init -g`, which registers the hook and appends `@RTK.md` to
the global `CLAUDE.md`. Caveman installs through the Claude Code plugin
marketplace (`JuliusBrussee/caveman`). Measured baseline on this machine:
3.65M tokens / $7.79 API-equivalent, billed under the Max plan.

### Worked example

One ordinary debugging session — 12 Bash calls, 20 assistant replies, a fixed
system prompt and tool definitions on top:

| What enters the context | Vanilla | This stack | Cut by |
|---|---:|---:|---|
| Bash tool output (12 calls) | 48,000 | 7,200 | RTK, −85% |
| Assistant reply text (20 replies) | 30,000 | 10,500 | Caveman, −65% |
| System prompt + tools + file reads | 60,000 | 60,000 | — |
| **Context total** | **138,000** | **77,700** | **−44%** |
| On the wire, last turn | 138,000 | 61,400 | Headroom, a further −21% |

The context total is what matters: the whole transcript is re-sent every turn, so
the cut applies once per turn, not once per session. Over a 32-turn session that
is roughly 1.9M tokens billed against 4.4M — and it is the difference between
compacting three times and not compacting at all.

Percentages are the per-piece figures from the table above; the counts are a
representative session, not a benchmark. Measure locally with
`npx ccusage@latest daily`.

Request-path diagram: [`pipeline.md`](pipeline.md).

## Memory sync

```
C:\Users\<username>\.claude\projects   ──symlink──►   D:\OneDrive\Claude\projects
```

Claude Code writes per-project session transcripts under `~\.claude\projects`.
Redirecting that directory onto OneDrive means session history follows the user
to any machine running this stack.

A **directory symlink** is used rather than a junction or a moved folder:

- Claude Code resolves the path normally and needs no configuration change.
- Unlike a junction, a symlink is explicit about its target in `Get-Item`, which
  makes verification straightforward.
- Creating one requires elevation *or* Windows Developer Mode.

OneDrive syncs the target like any other folder. Transcripts are small JSON files,
so sync pressure is negligible — but two machines writing the same project
concurrently can produce OneDrive conflict copies (`… -MSI-KRM-271212.json`).
These are harmless; Claude Code ignores files it did not write.

## What is not stored here

No API key, token, or credential is written by any script in this repo.
Authentication stays entirely inside Claude Code's own credential store, and the
proxies forward whatever `Authorization` header the client sends.
