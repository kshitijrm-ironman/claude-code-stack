# patches

## pxpipe 0.18.4: real-count trim

| File | What it is |
|---|---|
| `pxpipe-0.18.4-real-count-trim.patch` | The source change, as a `git format-patch` against `teamchong/pxpipe` tag 0.18.4 (commit `7de7a6b`). |
| `pxpipe-proxy-0.18.4-rct.1.tgz` | Upstream 0.18.4 built with that patch (`npm pack`). Version string `0.18.4-rct.1`. |

### Why

pxpipe sizes the history collapse from a character-count estimate, but pages are
laid out by rows. On real transcripts the render runs past the estimate (10 Dec:
budget 80, rendered 91). When the real count crossed the provider's 100-image
cap, 0.18.4 discarded the whole collapse and sent all history as text. Every
cached history image was replaced, and the session paid a 613,622-token cache
rewrite. See `docs/cache-cliff.md`.

### What the patch changes

- History chunks are admitted one at a time against the real rendered image
  count and byte size. On overflow the admitted chunks are kept unchanged and
  the rest of the history stays as text.
- If the chunk that overflows is larger than the base 10-message grid, it is
  retried on the base grid.
- After a trim the chunk size is pinned for that session (persisted in
  `~/.pxpipe/session-state.json`), so later growth does not re-cut the images.
- Trimmed requests carry `history_hard_trimmed: true` in `~/.pxpipe/events.jsonl`.

### Install

Close Claude Code first: its API path is down while pxpipe is stopped. Then, in
a PowerShell opened as Administrator:

```powershell
cd C:\Users\kshit\claude-code-stack
powershell -ExecutionPolicy Bypass -File .\scripts\install-pxpipe-patched.ps1
```

The script stops pxpipe, installs the package, starts the `pxpipe-proxy` task
again and checks the port. pxpipe must be stopped because Windows locks the
package folder while it runs (`npm error EBUSY` otherwise).

Roll back with `install-pxpipe-patched.ps1 -Uninstall`.

`npm install -g pxpipe-proxy` or `npm update -g` replaces the patched build with
upstream. Re-run the install script after either.

### Verification

- Upstream test suite with the patch: 1,515 of 1,515 pass (two existing
  assertions updated for a new session-state field).
- New tests in the patch fail on unpatched 0.18.4 with `too_many_images`.
- The packaged build was run against a stand-in upstream with one session grown
  from 300 to 1,000 turns: 91 images on every request, same cut, pin persisted.

Not verified: a replay of the real 10 Dec session (the log holds measurements,
not request bodies), and behaviour against Anthropic's live cache.

### Rebuild from source

```bash
git clone https://github.com/teamchong/pxpipe && cd pxpipe
git checkout 7de7a6b
git am ../pxpipe-0.18.4-real-count-trim.patch
pnpm install --frozen-lockfile && pnpm test && pnpm run build && npm pack
```
