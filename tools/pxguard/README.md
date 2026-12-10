# pxguard

Warns before a long Claude Code session hits pxpipe's **cache cliff**: the point
where pxpipe can no longer fit the conversation history into images, sends it as
plain text instead, and the whole context is written to the prompt cache again.
Background and the incident that prompted it: [`docs/cache-cliff.md`](../../docs/cache-cliff.md).

It reads pxpipe's own log (`~/.pxpipe/events.jsonl`). It does not sit in the
request path and changes nothing about what is sent.

## What you get

**Status line** — one line for the current session:

```
pxpipe 15 img · 0.9MB · 165k as text
pxpipe 72 img · 4.9MB · 430k as text · /compact soon
pxpipe 95 img · 4.8MB · 731k as text · /compact NOW
```

"as text" is what the context would cost if pxpipe stopped imaging it. That is
the amount at risk.

**Prompt hook** — at the warning level it shows a one-line warning. At the
critical level it holds the prompt once and tells you why; send the same prompt
again within 120 seconds to go ahead anyway. Slash commands such as `/compact`
are never held.

**Check** — state of the ten most recent sessions:

```powershell
node tools\pxguard\pxguard.mjs check
```

## Install

From a normal (non-admin) PowerShell, in the repo root:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-pxguard.ps1 -DryRun   # preview
powershell -ExecutionPolicy Bypass -File .\scripts\install-pxguard.ps1
```

Then restart Claude Code. The installer backs up `~\.claude\settings.json` first,
keeps every existing hook, and is safe to run twice. If you already have a status
line it is left alone (use `-Force` to replace it); the hook works either way.
`-Uninstall` removes both entries.

## Thresholds

| Level | Images | Image bytes | Context as text |
|---|---|---|---|
| warn | 60 | 10 MB | 300k tokens |
| critical | 80 | 14 MB | 500k tokens |

The limits behind them, from this stack's own log: pxpipe stopped imaging history
at 95 images once, and at 15.1–18.5 MB of image bytes three times.

| Variable | Default | Meaning |
|---|---|---|
| `PXGUARD_WARN_IMAGES` / `PXGUARD_CRIT_IMAGES` | 60 / 80 | image count |
| `PXGUARD_WARN_BYTES` / `PXGUARD_CRIT_BYTES` | 10000000 / 14000000 | image bytes |
| `PXGUARD_WARN_TEXT` / `PXGUARD_CRIT_TEXT` | 300000 / 500000 | context size as text, tokens |
| `PXGUARD_BLOCK` | `1` | `0` = warn only, never hold a prompt |
| `PXGUARD_BUMP_SECONDS` | 120 | window in which a held prompt can be re-sent |
| `PXGUARD_LOG` | `~/.pxpipe/events.jsonl` | pxpipe events log (`PXPIPE_LOG` is honoured too) |

## How it finds your session

pxpipe names sessions by a hash Claude Code never sees. pxguard matches the
token usage of your last response (input, cache-write and cache-read counts)
against the same three numbers in pxpipe's log. Two terminals running at once
are therefore judged separately. If nothing matches, pxguard stays silent.

## Limits

- Tested with `node --test` against synthetic data and replayed against a real
  events log. Not yet run inside a live Claude Code session on Windows.
- It relies on field names in pxpipe's log and Claude Code's transcript. A
  change in either makes it go silent, not wrong: it fails open.
- It prevents the cliff by making you compact in time. It does not change
  pxpipe's fallback behaviour; see the upstream proposal in the doc above.

## Tests

```powershell
node --test tools\pxguard\test\pxguard.test.mjs
```
