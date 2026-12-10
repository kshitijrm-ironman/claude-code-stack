# claude-code-stack

Reproducible Windows 11 setup for a layered Claude Code environment: a local proxy
chain that every Claude Code request flows through, plus the MCP servers and the
OneDrive-backed memory sync that go with it.

One command on a fresh machine:

```powershell
git clone https://github.com/kshitijrm-ironman/claude-code-stack.git
cd claude-code-stack
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

---

## What each piece does

| Component | Installed via | Role |
|---|---|---|
| **pxpipe** (`pxpipe-proxy`) | `npm install -g pxpipe-proxy` | Innermost proxy. Talks to the real Anthropic API. Listens on **47821**. |
| **Headroom** (`headroom-ai[all]`) | `pip install "headroom-ai[all]"` | Outer proxy on **8787**. Context compression + an MCP server. Forwards upstream to pxpipe. |
| **MemPalace** (`mempalace`) | `pip install mempalace` | Persistent long-term memory as an MCP server (`mempalace-mcp`). |
| **Playwright MCP** | `npx @playwright/mcp@latest` | Browser automation as an MCP server. Drives a downloaded Chromium. |
| **OneDrive memory sync** | directory symlink | `~/.claude/projects` lives on OneDrive so session history follows you across machines. |
| **Ponytail** (`DietrichGebert/ponytail`) | `/plugin marketplace add` + `/plugin install` | Claude Code plugin. Always-on anti-over-engineering ruleset + `/ponytail-*` commands. |
| **Graphify** (`graphifyy`) | `pip install graphifyy` + `graphify install --platform windows` | Turns a folder of code/docs into a queryable knowledge graph. Used via the `/graphify` skill. |
| **RTK** (`rtk.exe`, winget) | `winget install rtk-ai.rtk` + `rtk init -g` | Hook that compresses **Bash tool output** 60-90% before it enters the context window. |
| **Caveman** (`JuliusBrussee/caveman`) | `/plugin marketplace add` + `/plugin install` | Claude Code plugin. Compresses **Claude's own reply text** ~65%. |
| **ccusage** | `npx ccusage@latest daily` | Reads session JSONL after the fact and reports token/cost usage. Not in the request path. |

### pxpipe
A small Node proxy that sits closest to the network. Everything upstream of it
(Headroom, Claude Code) treats it as if it were `api.anthropic.com`. It is started
at login by Task Scheduler through a VBScript shim so no console window ever flashes.

### Headroom
`headroom-ai[all]` provides two separate things that are easy to confuse:

- **`headroom proxy`** — the HTTP proxy on port 8787 that Claude Code points at.
- **`headroom mcp serve`** — an MCP server registered with Claude Code for on-demand
  context compression/retrieval.

Both are installed by the same package. The proxy is the piece that must be running
for Claude Code to work at all; the MCP server is additive.

### Ponytail
A Claude Code **plugin**, not a proxy or an MCP server. It installs a `SessionStart`
hook that injects an always-on "lazy senior developer" ruleset into every session,
plus six skills (`/ponytail`, `/ponytail-review`, `/ponytail-audit`,
`/ponytail-debt`, `/ponytail-gain`, `/ponytail-help`). Its hooks are Node scripts,
so `node` must be on the **non-interactive** shell's PATH — which this stack already
requires.

### Graphify
A Python package (`graphifyy`) plus a Claude Code **skill** at
`~/.claude/skills/graphify`. The skill drives the CLI to build a persistent
knowledge graph from any folder — code, docs, papers, images, video — and writes
`graphify-out/` with interactive HTML, GraphRAG-ready JSON, and `GRAPH_REPORT.md`.
Once `graphify-out/` exists, questions about the codebase get answered from the
graph (`/graphify query …`, `path`, `explain`) instead of a blind file sweep.

### RTK, Caveman, ccusage
The token layer, added 2026-09-27. Three different attachment points, no shared
state:

- **RTK** is a hook on the Bash tool. Command output is rewritten *before* it is
  appended to the context, so the raw build log never costs a token.
- **Caveman** is a plugin that shapes generation. It constrains Claude's own reply
  text, which is the other half of what gets re-sent on every later turn.
- **ccusage** compresses nothing. It reads the session JSONL and reports what the
  other pieces saved.

None of them opens a port or touches `ANTHROPIC_BASE_URL`; remove any one and the
proxy chain is unaffected. Full detail in
[*Token Optimization Layer*](#token-optimization-layer) below.

### The chain
`ANTHROPIC_BASE_URL` is set permanently to `http://127.0.0.1:8787`, so Claude Code
never contacts Anthropic directly. Requests hop Headroom → pxpipe → Anthropic, and
responses come back the same way.

---

## Architecture

```
   Bash output ──► RTK hook ──┐                 ┌──► Caveman ──► reply text
                    −60-90%   │                 │      −65%
                              ▼                 │
                         ┌──────────────────────┴───┐
                         │       Claude Code        │
                         │  ANTHROPIC_BASE_URL =    │
                         │   http://127.0.0.1:8787  │
                         └───────────┬──────────────┘
                                     │ HTTPS-shaped HTTP
                                     ▼
        ┌────────────────────────────────────────────────────┐
        │  Headroom proxy          127.0.0.1:8787            │
        │  headroom proxy --port 8787                        │
        │      --anthropic-api-url http://127.0.0.1:47821    │
        │  · context compression                             │
        │  · Task Scheduler: at logon + 15s delay            │
        └───────────────────────────┬────────────────────────┘
                                    │ upstream
                                    ▼
        ┌────────────────────────────────────────────────────┐
        │  pxpipe                  127.0.0.1:47821           │
        │  node .../pxpipe-proxy/bin/cli.js                  │
        │  · Task Scheduler: at logon (no delay)             │
        └───────────────────────────┬────────────────────────┘
                                    │ TLS
                                    ▼
                        ┌───────────────────────┐
                        │   api.anthropic.com   │
                        └───────────────────────┘

   ccusage ── reads session JSONL after the fact, never in the request path

   MCP servers (stdio, spawned by Claude Code — not part of the proxy chain)
   ├── headroom     headroom.EXE mcp serve
   ├── mempalace    mempalace-mcp
   └── playwright   npx @playwright/mcp@latest

   Memory sync
   C:\Users\<username>\.claude\projects  ──symlink──►  D:\OneDrive\Claude\projects
```

The 15-second delay matters: Headroom logs a failed upstream health check if pxpipe
is not already bound to 47821 when it starts. Ordering is enforced by the delay, not
by a dependency — Task Scheduler has no native "start after" relation.

---

The token layer added 2026-09-27 sits beside this chain, not inside it:

```
  Claude Code
      ├── Bash tool output ──► RTK hook ──► context          −60-90%
      ├── API requests ──────► Headroom :8787 ──► pxpipe :47821   −3.4% then −21%
      └── reply text ────────► Caveman plugin                −65%

  ccusage ── reads session JSONL after the fact, never in the request path
```

Only the middle branch is the proxy chain. RTK and Caveman run inside the Claude
Code process; removing either leaves ports, tasks and `ANTHROPIC_BASE_URL`
untouched. Hop-by-hop detail: [`docs/pipeline.md`](docs/pipeline.md).

## Setup flow

End to end, from a bare machine to a working stack. Everything above
`install.ps1` is manual and has to happen first — in particular Claude Code must
be installed **and logged in** before the installer runs, because step 4 shells
out to `claude mcp add`.

```mermaid
flowchart TD
    A(["Bare Windows 11 machine"]) --> B{"Node ≥ 18 and Python ≥ 3.10 on PATH?"}
    B -->|no| B1["Install Node.js ≥ 18<br/>Install Python ≥ 3.10"]
    B1 --> C
    B -->|yes| C["npm install -g @anthropic-ai/claude-code"]
    C --> D["Run claude, then /login<br/>account must be authenticated before step 4"]
    D --> E{"OneDrive synced, at D:\OneDrive?"}
    E -->|no| E1["Sync OneDrive; if it lives elsewhere, create<br/>config\machine.local.ps1 (OneDriveTarget)<br/>or skip with -SkipSteps 5"]
    E1 --> F
    E -->|yes| F["git clone the repo, then cd claude-code-stack"]
    F --> G["Open PowerShell as Administrator"]
    G --> H["powershell -ExecutionPolicy Bypass -File .\install.ps1"]

    H --> S1["Step 1 · 01-check-prereqs.ps1<br/>OS, elevation, Node, Python, Claude, OneDrive, ports"]
    S1 --> Q1{"All checks pass?"}
    Q1 -->|no| X1["Fix what it reports, rerun install.ps1"]
    X1 --> S1
    Q1 -->|yes| S2["Step 2 · 02-install-pxpipe.ps1<br/>npm i -g pxpipe-proxy · VBS shim · task pxpipe-proxy · port 47821"]
    S2 --> S3["Step 3 · 03-install-headroom.ps1<br/>pip install headroom-ai&#91;all&#93; · VBS shim · task Headroom Proxy at logon +15s · sets ANTHROPIC_BASE_URL"]
    S3 --> S4["Step 4 · 04-install-mcp-servers.ps1<br/>claude mcp add -s user — mempalace, playwright, headroom"]
    S4 --> S5["Step 5 · 05-link-onedrive-memory.ps1<br/>symlink ~/.claude/projects onto OneDrive"]
    S5 --> S6["Step 6 · 06-verify-stack.ps1<br/>ports, tasks, env var, MCP health, symlink"]

    S6 --> ACT{"Both proxies listening on 47821 and 8787?"}
    ACT -->|no| ACT1["Log out and back in,<br/>or start both tasks by hand 15s apart"]
    ACT1 --> V
    ACT -->|yes| V["Run .\scripts\06-verify-stack.ps1"]
    V --> Q2{"Every line reports &#91;ok&#93;?"}
    Q2 -->|no| T["See docs/troubleshooting.md"]
    T --> V
    Q2 -->|yes| Z(["Stack live — Claude Code → Headroom 8787 → pxpipe 47821 → api.anthropic.com"])
    Z --> TK["Token layer · manual, not in install.ps1<br/>rtk init -g · plugin install caveman@caveman · npx ccusage@latest daily"]
    TK --> Z2(["Stack live + compressed<br/>Bash output −60-90% · replies −65% · usage visible in ccusage"])
```

The same path as copy-pasteable commands:

```powershell
# --- manual prologue (once per machine) ---
winget install OpenJS.NodeJS.LTS
winget install Python.Python.3.12
npm install -g @anthropic-ai/claude-code
claude                      # then /login, and quit once authenticated

# --- the repo ---
git clone https://github.com/kshitijrm-ironman/claude-code-stack.git
cd claude-code-stack

# --- installer, from an elevated PowerShell ---
powershell -ExecutionPolicy Bypass -File .\install.ps1

# --- activate without logging out ---
Start-ScheduledTask -TaskName 'pxpipe-proxy'
Start-Sleep -Seconds 15
Start-ScheduledTask -TaskName 'Headroom Proxy'

# --- Claude Code layer (not covered by install.ps1) ---
pip install graphifyy
graphify install --platform windows     # if "graphify" is not found, see Graphify below
claude                      # then: /plugin marketplace add DietrichGebert/ponytail
                            #       /plugin install ponytail@ponytail

# --- token layer (also not covered by install.ps1) ---
winget install rtk-ai.rtk   # NOT npm: the npm package named rtk is a different tool
rtk init -g                 # hook + @RTK.md import into the global CLAUDE.md
rtk telemetry disable
claude plugin marketplace add JuliusBrussee/caveman
claude plugin install caveman@caveman
npx ccusage@latest daily    # baseline before/after

# --- repo skills (normal, non-admin PowerShell) ---
powershell -ExecutionPolicy Bypass -File .\scripts\install-skills.ps1

# --- pxguard: cache-cliff warning (normal, non-admin PowerShell) ---
powershell -ExecutionPolicy Bypass -File .\scripts\install-pxguard.ps1

# --- open a NEW terminal before starting claude: winget/pip PATH changes
#     only reach processes started after them (else the RTK hook fails
#     with "rtk: command not found") ---

# --- confirm ---
.\scripts\06-verify-stack.ps1
```

---

## Prerequisites

- **Windows 11** (the scripts hard-refuse anything else)
- **Node.js ≥ 18** with npm on PATH
- **Python ≥ 3.10** with pip on PATH
- **Claude Code** (`npm install -g @anthropic-ai/claude-code`), tested against **2.1.283**
- **Administrator** — required for `New-Item -ItemType SymbolicLink` and for
  registering scheduled tasks at `HighestAvailable`
- **OneDrive** synced. Default target `D:\OneDrive\Claude\projects`; if this machine's
  OneDrive lives elsewhere, set it once in `config\machine.local.ps1` (see below)
- An Anthropic account already authenticated in Claude Code (`claude` → `/login`)

Developer Mode enabled in Windows Settings lets the symlink step work without
elevation, but the scheduled-task step still needs admin.

---

## Install

`install.ps1` runs the six steps in order and stops at the first failure:

| Step | Script | Does |
|---|---|---|
| 1 | `scripts/01-check-prereqs.ps1` | OS/Node/Python/Claude/admin/OneDrive checks |
| 2 | `scripts/02-install-pxpipe.ps1` | npm install, render VBS, register `pxpipe-proxy` task |
| 3 | `scripts/03-install-headroom.ps1` | pip install, render VBS, register `Headroom Proxy` task (15s), set `ANTHROPIC_BASE_URL` |
| 4 | `scripts/04-install-mcp-servers.ps1` | MemPalace + Playwright (+ Headroom) via `claude mcp add -s user` |
| 5 | `scripts/05-link-onedrive-memory.ps1` | symlink `~/.claude/projects` → OneDrive |
| 6 | `scripts/06-verify-stack.ps1` | ports, tasks, env var, MCP health, symlink |

Every script is idempotent — re-running on a configured machine reports
`already configured` and changes nothing. Useful flags:

```powershell
.\install.ps1 -WhatIf          # dry run, no changes
.\install.ps1 -SkipSteps 5     # skip the OneDrive symlink
.\install.ps1 -OneDrivePath 'E:\OneDrive\Claude\projects'
```

### Per-machine settings

Paths that differ between machines go in `config\machine.local.ps1` — gitignored,
so each machine keeps its own. Copy `config\machine.example.ps1` and edit:

```powershell
@{ OneDriveTarget = 'D:\One Drive\OneDrive\Claude\projects' }
```

Steps 1, 5 and 6 all read it, so `-OneDrivePath` is no longer needed and the
verifier stops warning about a link that is correct for that machine. Keys must
match `StackDefaults` in `scripts\_common.ps1`; an unknown key is an error, not a
silent fallback. `-OneDrivePath` on the command line still wins over the file.

Running a script directly (`.\install.ps1`) needs an execution policy that allows
it. On a machine set to `Restricted`, either use the `powershell -ExecutionPolicy
Bypass -File ...` form or run `Set-ExecutionPolicy -Scope Process Bypass -Force`
in that window first.

Individual steps are runnable on their own:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\06-verify-stack.ps1
```

**Log out and back in** after installing — the scheduled tasks are logon-triggered,
and `ANTHROPIC_BASE_URL` only reaches new processes after a fresh session. To avoid
the logout, start both tasks by hand:

```powershell
Start-ScheduledTask -TaskName 'pxpipe-proxy'
Start-Sleep -Seconds 15
Start-ScheduledTask -TaskName 'Headroom Proxy'
```

To **restart** a running proxy (e.g. after upgrading its Python or npm packages),
`Stop-ScheduledTask` is not enough: the task only runs a launcher, so the old
process keeps the port and the new copy exits. Use:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\restart-proxy.ps1 -Proxy headroom   # or -Proxy pxpipe
```

It kills the port owner, starts the task, and passes only if a new process id is
serving. Results are logged to `%USERPROFILE%\proxy-restart.log`.

---

## Plugins and skills

`install.ps1` does **not** install these — they are Claude Code layer, not proxy
layer, and both are added by hand once per machine.

### Ponytail

Inside a `claude` session:

```
/plugin marketplace add DietrichGebert/ponytail
/plugin install ponytail@ponytail
```

Restart Claude Code. A new session opens with `PONYTAIL MODE ACTIVE — level: full`.
Switch with `/ponytail lite|full|ultra`, or `/ponytail off`. The level persists for
the session.

### Graphify

From PowerShell:

```powershell
pip install graphifyy
graphify install --platform windows
```

pip has no `--allow-scripts` option (it errors on pip 25+); a plain install puts
`graphify.exe` in that Python's `Scripts` folder. If pip fell back to a per-user
install, that folder is `%APPDATA%\Python\Python3xx\Scripts`, which is often not on
PATH — append it to the **User** PATH with
`[Environment]::SetEnvironmentVariable('Path', <old>;<folder>, 'User')` (never
`setx`, which truncates PATH at 1024 characters), then open a new terminal.
`graphify install --platform windows` writes the skill to
`~\.claude\skills\graphify` and an entry in `~\.claude\CLAUDE.md`.

**Re-running `graphify install` (e.g. after an upgrade) rewrites `~\.claude\CLAUDE.md`
and can drop other entries — on the Home Desktop it removed the `@RTK.md` import.**
After every `graphify install`, check the file still contains `@RTK.md` (and any other
imports you rely on) and add it back if not. The RTK hook itself lives in
`settings.json` and keeps working; `@RTK.md` is what loads RTK's rules into context.

Then, in any project:

```
/graphify                    # build the graph for the current directory
/graphify <path> --update    # re-extract only new/changed files
/graphify query "how does the proxy chain start?"
```

`graphify extract` is the underlying build step the skill calls; running the slash
command is the normal path. Output lands in `graphify-out/` in the scanned
directory — add it to that project's `.gitignore` unless you want the graph
committed.

### Repo skills (`skills/`)

Skills kept in this repo, linked into `~\.claude\skills` by directory junction, so
`git pull` updates them on every machine with nothing to re-copy:

```powershell
git pull
powershell -ExecutionPolicy Bypass -File .\scripts\install-skills.ps1
```

Run from a normal (non-admin) PowerShell; junctions need no elevation. Restart
Claude Code afterwards.

| Skill | What it does |
|---|---|
| `desktop-com-automation` | Excel, Word, PowerPoint, Outlook and AutoCAD through COM (xlwings / pywin32). Isolated instances for new work; backup + read-back verification when working on files you have open. Needs `xlwings` and `pywin32` (Anaconda ships both). First run per machine: `python skills\desktop-com-automation\scripts\selftest.py --word`. |

### pxguard (`tools/pxguard/`)

Warns before a long session hits pxpipe's cache cliff, where pxpipe stops imaging
the history and the whole context is written to the prompt cache again
([`docs/cache-cliff.md`](docs/cache-cliff.md)). Adds a status line and a prompt
hook; reads pxpipe's log, changes nothing in the request path.

```powershell
git pull
powershell -ExecutionPolicy Bypass -File .\scripts\install-pxguard.ps1
```

Run from a normal (non-admin) PowerShell, then restart Claude Code. Details and
thresholds: [`tools/pxguard/README.md`](tools/pxguard/README.md).

---

## Verifying

```powershell
.\scripts\06-verify-stack.ps1
```

Expected:

```
[ok] pxpipe        listening on 47821 (node, pid 27324)
[ok] headroom      listening on 8787  (python, pid 27960)
[ok] task          pxpipe-proxy      Ready
[ok] task          Headroom Proxy    Ready  (logon +15s)
[ok] env           ANTHROPIC_BASE_URL = http://127.0.0.1:8787
[ok] mcp           mempalace, playwright, headroom connected
[ok] mempalace     palace  C:\Users\<you>\.config\mempalace\palace
[ok] symlink       ~\.claude\projects -> D:\OneDrive\Claude\projects
```

---

## Docs

- [`docs/architecture.md`](docs/architecture.md) — request path, ports, why the chain is ordered this way
- [`docs/troubleshooting.md`](docs/troubleshooting.md) — symptoms → fixes
- [`docs/updating.md`](docs/updating.md) — upgrading each component safely
- [`docs/pipeline.md`](docs/pipeline.md) — full request/response path with token reduction at each hop
- [`docs/cache-cliff.md`](docs/cache-cliff.md) — why long sessions can rewrite the whole prompt cache, and how pxguard warns first

---

## Token Optimization Layer

Layered on top of the proxy chain above (see [`docs/pipeline.md`](docs/pipeline.md) for the
full picture). Not installed by `install.ps1` — added by hand once per machine.

### RTK (Rust Token Killer)

Compresses Bash tool output 60-90% before it reaches the model. Install with
`winget install rtk-ai.rtk` (binary under `%LOCALAPPDATA%\Microsoft\WinGet\Packages\`,
added to the User PATH by winget). The npm package called `rtk` is a different
tool. The Home Desktop still runs an older npm-installed v0.50.0 at
`%APPDATA%\npm\rtk.exe`; the MSI and HP OMEN use winget. Wired in via `rtk init -g`,
which installs the PreToolUse hook (`rtk hook claude`) and adds `@RTK.md` to
`CLAUDE.md`. Telemetry disabled with `rtk telemetry disable`.

### Caveman

Claude Code plugin, marketplace `JuliusBrussee/caveman`. Compresses Claude's own
output ~65%.

```
claude plugin marketplace add JuliusBrussee/caveman
claude plugin install caveman@caveman
```

Stats via `/caveman-stats`.

### ccusage

Usage analytics, not compression. `npx ccusage@latest daily`. Baseline measured on
this setup: 3.65M tokens / $7.79 API-equivalent cost (billed via Max plan
subscription, not pay-per-token).

### What it actually saves

A worked example — one ordinary debugging session: 12 Bash calls (`git status`,
`grep`, a test run, a `pip install`) and 20 assistant replies, on top of a fixed
system prompt, tool definitions and file reads.

| What enters the context | Vanilla Claude Code | This stack | Cut by |
|---|---:|---:|---|
| Bash tool output (12 calls) | 48,000 | 7,200 | RTK, −85% |
| Assistant reply text (20 replies) | 30,000 | 10,500 | Caveman, −65% |
| System prompt + tools + file reads | 60,000 | 60,000 | — |
| **Context total** | **138,000** | **77,700** | **−44%** |
| Sent on the wire (last turn) | 138,000 | 61,400 | Headroom, a further −21% |

The context total is the number that matters, because the whole transcript is
re-sent on **every** turn. Cutting 60k tokens out of turn 5 does not save 60k
tokens once — it saves 60k on turn 5 and on every turn after it. Over the 32-turn
session above that is roughly **1.9M tokens billed vs 4.4M**, and it is also the
difference between compacting three times and not compacting at all.

The percentages are the per-piece figures from the table at the top of this
section; the token counts are a representative session, not a benchmark. Measure
your own with `npx ccusage@latest daily` before and after `rtk init -g`.

---

## Notes

- The npm package is **`pxpipe-proxy`**; the binary it puts on PATH is `pxpipe`.
  `npm install -g pxpipe` is a 404.
- Ports 47821 and 8787 are the defaults these scripts assume. Changing them means
  editing the Headroom `--anthropic-api-url`, the VBS templates, and
  `ANTHROPIC_BASE_URL` together.
- Nothing here stores an API key. Auth stays in Claude Code's own credential store.
