# The pxpipe cache cliff

On 10 Dec 2026 two consecutive requests in one session cost about 1.98M
effective input tokens, a quarter of that day's input spend. pxpipe's dashboard
showed them as "image tokens far above text tokens". That reading is wrong. The
images were small. The loss was a prompt-cache rewrite, triggered when pxpipe
ran out of room for history images.

This note records what happened, how often it has happened before, and what this
repo now does about it ([`tools/pxguard`](../tools/pxguard/README.md)).

## What happened

All figures are from `~/.pxpipe/events.jsonl`. Times are UTC.

| Time | Images | History sent as | Cache read | Cache written | Effective cost |
|---|---|---|---|---|---|
| 10:00:42 | 95 | 91 images (1.36M chars, 545 turns) | 211,728 | 7,965 | ~37k |
| 10:04:50 | 40 | plain text | 0 | 613,622 | 1,227,246 |
| 10:07:12 | 40 | plain text | 11,927 | 601,552 | 755,272 |

1. The session had 605 messages. As text it was about 731k tokens; with history
   collapsed into images it was about 210k. Claude Code only sees the 210k, which
   is the likely reason it never auto-compacted.
2. The session had been at 95 images for 22 requests, with pxpipe logging
   `image_budget` skips on every one of them. 95 is the highest image count in
   the whole log.
3. At 10:04:50 the history collapse no longer fit. pxpipe logged
   `history_reason: too_many_images`, dropped all 91 history images, and sent
   the history as text. Outgoing text went from 183k to 1.21M characters.
4. The cached prefix no longer matched. Nothing was read from cache and 613,622
   tokens were written at the 1-hour rate (2x): 1,227,246.
5. The next request missed again (prefix differed by 11 bytes and two messages)
   and wrote 601,552 tokens at the 5-minute rate (1.25x): 755,272.

The 36 "tool result" images in the fallback requests are not one large tool
result. With the collapse gone, pxpipe imaged large tool results across the whole
history one by one (the log shows 354 blocks below its size threshold in that
request).

## It is a pattern

Requests that wrote more than 100k tokens to the cache, 21 Sep to 10 Dec 2026:

- 40 requests, about 10.3M of 77.8M effective input tokens (13%).
- Four of them are this cliff, in three sessions:

| Date | Trigger | Images before | Image bytes before | Context as text |
|---|---|---|---|---|
| 29 Sep | `image_bytes` | 70 | 18.2 MB | 326k |
| 30 Sep | `image_bytes` | 71 | 18.5 MB | 341k |
| 25 Nov | `image_bytes` | 55 | 15.1 MB | 250k |
| 10 Dec | `too_many_images` | 95 | 4.8 MB | 731k |

- The rest were not traced one by one. They look like sessions resumed after
  the cache expired and history images being re-packed as a session grows.
  Those costs scale with session size too.

Effective cost here is `input + cache_write_5m x 1.25 + cache_write_1h x 2 +
cache_read x 0.1`. Rows logged before pxpipe recorded the 5m/1h split are
counted at 1.25x.

## Why a token comparator does not fix it

The first idea was a gate: count the request both ways and send whichever is
smaller. On 10 Dec the images *were* smaller (the dashboard says the raw content
was 16% smaller as images). The cost came from changing representation in the
middle of a cached session. The right rule is about cache state:

- never change how already-cached content is represented;
- if something new does not fit the image budget, send the new thing as text and
  leave the cached history images alone.

## What this repo does

`tools/pxguard` reads the same log and warns before the cliff:

- status line: images, image bytes and "context as text" for the current session;
- prompt hook: a warning at 60 images / 10 MB / 300k, and a one-time hold at
  80 images / 14 MB / 500k.

Replayed over the 10 Dec session, the warning fires at 06:30 and the hold at
08:42, 82 minutes before the cliff at 10:04.

Working rule: **compact or start a new session when pxguard warns.** Every cliff
in the log happened in a session past the warning thresholds.

## Proposed upstream change (not done)

For pxpipe itself, when the history collapse would exceed the image or byte
budget:

1. keep the existing, already-cached history images as they are;
2. send only the turns that no longer fit as text, after the cache breakpoint;
3. log it, so the dashboard can show "history frozen at N images".

On 10 Dec that would have cost one cache write for the newest turns instead of
two full rewrites.

## Open questions

- Why the second fallback request did not reuse the first one's cache. The
  candidates are Claude Code (the message count dropped by two), Headroom
  rewriting bytes upstream of pxpipe, or pxpipe's own output. Test: run a long
  session with Headroom bypassed and compare `cache_prefix_head_sha8` between
  turns.
- The dashboard's "as text" baseline assumes the text would have been read from
  cache. For the first request of a new session that is not true, so the
  dashboard can show a loss where there was a saving.
