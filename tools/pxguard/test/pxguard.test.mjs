// Run: node --test tools/pxguard/test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config, assess, findSessionKey, usageFromTranscript, runHook, runStatusline, tailJsonl } from '../pxguard.mjs';
import { mergeSettings, removeSettings } from '../install.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pxguard-'));
const ev = (o) => ({ path: '/v1/messages', status: 200, first_user_sha8: 'aaaa1111', image_count: 10,
  image_bytes: 500_000, baseline_tokens: 90_000, input_tokens: 2, cache_create_tokens: 1000,
  cache_read_tokens: 50_000, history_reason: 'collapsed', ts: '2026-12-10T10:00:00.000Z', ...o });
const usage = (e) => ({ input_tokens: e.input_tokens, cache_creation_input_tokens: e.cache_create_tokens,
  cache_read_input_tokens: e.cache_read_tokens });

function setup(events, transcriptRows) {
  const dir = tmp();
  const log = path.join(dir, 'events.jsonl');
  fs.writeFileSync(log, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const transcript = path.join(dir, 'transcript.jsonl');
  fs.writeFileSync(transcript, transcriptRows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const cfg = { ...config({}), log, state: path.join(dir, 'state.json') };
  return { cfg, transcript };
}
const assistant = (e, extra = {}) => ({ type: 'assistant', message: { usage: usage(e) }, ...extra });

test('assess: levels follow images, bytes, text size and fallback', () => {
  const cfg = config({});
  assert.equal(assess(ev({}), cfg).level, 'ok');
  assert.equal(assess(ev({ image_count: 60 }), cfg).level, 'warn');
  assert.equal(assess(ev({ image_count: 80 }), cfg).level, 'crit');
  assert.equal(assess(ev({ image_bytes: 11_000_000 }), cfg).level, 'warn');
  assert.equal(assess(ev({ image_bytes: 14_500_000 }), cfg).level, 'crit');
  assert.equal(assess(ev({ baseline_tokens: 300_000 }), cfg).level, 'warn');
  assert.equal(assess(ev({ baseline_tokens: 731_000 }), cfg).level, 'crit');
  const fb = assess(ev({ history_reason: 'too_many_images', cache_create_tokens: 613_622 }), cfg);
  assert.equal(fb.level, 'crit');
  assert.equal(fb.fallback, 'too_many_images');
  assert.equal(fb.rewrite, 613_622);
  // a warn reason after a crit reason must not downgrade the level
  assert.equal(assess(ev({ image_count: 85, baseline_tokens: 310_000 }), cfg).level, 'crit');
});

test('findSessionKey: matches the usage triple, newest first, ignores empty usage', () => {
  const a = ev({ first_user_sha8: 'aaaa1111', cache_read_tokens: 111 });
  const b = ev({ first_user_sha8: 'bbbb2222', cache_read_tokens: 222 });
  assert.equal(findSessionKey([a, b], usage(b)), 'bbbb2222');
  assert.equal(findSessionKey([a, b], usage(a)), 'aaaa1111');
  assert.equal(findSessionKey([a, b], { input_tokens: 9, cache_creation_input_tokens: 9, cache_read_input_tokens: 9 }), null);
  assert.equal(findSessionKey([a, b], { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }), null);
  assert.equal(findSessionKey([a, b], null), null);
});

test('usageFromTranscript: skips sidechains, returns null after compaction', () => {
  const big = ev({ cache_read_tokens: 200_000 });
  const side = ev({ cache_read_tokens: 5 });
  let s = setup([], [assistant(big), assistant(side, { isSidechain: true })]);
  assert.deepEqual(usageFromTranscript(s.transcript), usage(big));
  s = setup([], [assistant(big), { type: 'system', subtype: 'compact_boundary' }]);
  assert.equal(usageFromTranscript(s.transcript), null);
  assert.equal(usageFromTranscript(path.join(tmp(), 'missing.jsonl')), null);
});

test('hook: ok session passes silently', () => {
  const e = ev({});
  const { cfg, transcript } = setup([e], [assistant(e)]);
  assert.deepEqual(runHook({ session_id: 's1', transcript_path: transcript, prompt: 'hi' }, cfg),
    { exitCode: 0, stdout: '', stderr: '' });
});

test('hook: warn session passes with a visible warning', () => {
  const e = ev({ image_count: 65 });
  const { cfg, transcript } = setup([e], [assistant(e)]);
  const r = runHook({ session_id: 's1', transcript_path: transcript, prompt: 'hi' }, cfg);
  assert.equal(r.exitCode, 0);
  assert.match(JSON.parse(r.stdout).systemMessage, /65 images/);
});

test('hook: crit session is held once, then let through; slash commands always pass', () => {
  const e = ev({ image_count: 95, baseline_tokens: 731_000 });
  const { cfg, transcript } = setup([e], [assistant(e)]);
  const input = { session_id: 's1', transcript_path: transcript, prompt: 'continue' };
  assert.equal(runHook({ ...input, prompt: '/compact' }, cfg, 1000).exitCode, 0);
  const first = runHook(input, cfg, 1000);
  assert.equal(first.exitCode, 2);
  assert.match(first.stderr, /731k tokens/);
  const second = runHook(input, cfg, 1000 + 30_000);
  assert.equal(second.exitCode, 0);
  assert.match(JSON.parse(second.stdout).systemMessage, /cache cliff/);
  assert.equal(runHook(input, cfg, 1000 + 30_000 + cfg.bumpMs + 1).exitCode, 2, 'holds again after the window');
});

test('hook: PXGUARD_BLOCK=0 never holds; unknown session and compacted session pass', () => {
  const e = ev({ image_count: 95 });
  let s = setup([e], [assistant(e)]);
  assert.equal(runHook({ session_id: 's1', transcript_path: s.transcript, prompt: 'x' }, { ...s.cfg, block: false }).exitCode, 0);
  s = setup([e], [assistant(ev({ cache_read_tokens: 424242 }))]);
  assert.deepEqual(runHook({ session_id: 's2', transcript_path: s.transcript, prompt: 'x' }, s.cfg),
    { exitCode: 0, stdout: '', stderr: '' });
  s = setup([e], [assistant(e), { type: 'user', isCompactSummary: true }]);
  assert.equal(runHook({ session_id: 's3', transcript_path: s.transcript, prompt: 'x' }, s.cfg).exitCode, 0);
});

test('hook: only the matching session is judged when two sessions are active', () => {
  const big = ev({ first_user_sha8: 'bigbig11', image_count: 95, cache_read_tokens: 211_728 });
  const small = ev({ first_user_sha8: 'small222', image_count: 4, cache_read_tokens: 54_566 });
  const { cfg, transcript } = setup([small, big], [assistant(small)]);
  assert.equal(runHook({ session_id: 'sm', transcript_path: transcript, prompt: 'x' }, cfg).exitCode, 0);
});

test('statusline: prints the session state, remembers the session, empty when unknown', () => {
  const e1 = ev({ image_count: 70, image_bytes: 4_800_000, baseline_tokens: 420_000 });
  const e2 = ev({ image_count: 72, image_bytes: 4_900_000, baseline_tokens: 430_000, cache_read_tokens: 60_000, ts: '2026-12-10T10:01:00.000Z' });
  const { cfg } = setup([e1, e2], []);
  process.env.NO_COLOR = '1';
  const line = runStatusline({ session_id: 's1', context_window: { current_usage: usage(e1) } }, cfg);
  assert.equal(line, 'pxpipe 72 img · 4.9MB · 430k as text · /compact soon');
  // usage that matches nothing (e.g. a non-proxied call): falls back to the remembered session
  const odd = { input_tokens: 7, cache_creation_input_tokens: 7, cache_read_input_tokens: 7 };
  assert.match(runStatusline({ session_id: 's1', context_window: { current_usage: odd } }, cfg), /72 img/);
  assert.equal(runStatusline({ session_id: 'other', context_window: { current_usage: odd } }, cfg), '');
  // after /compact Claude Code reports no usage: the old figures must not linger
  const zero = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  assert.equal(runStatusline({ session_id: 's1', context_window: { current_usage: zero } }, cfg), 'pxpipe: no request yet');
  assert.equal(runStatusline({ session_id: 's1', context_window: { current_usage: null } }, cfg), 'pxpipe: no request yet');
  assert.equal(runStatusline({ session_id: 's1', context_window: { current_usage: odd } }, cfg), '', 'old session forgotten');
  assert.match(runStatusline({ session_id: 's1', context_window: { current_usage: usage(e2) } }, cfg), /72 img/, 'next response re-attaches');
  assert.equal(runStatusline({}, { ...cfg, log: path.join(tmp(), 'none.jsonl') }), '');
});

test('tailJsonl: drops the cut first line and unparseable lines', () => {
  const dir = tmp();
  const f = path.join(dir, 'x.jsonl');
  fs.writeFileSync(f, '{"a":1}\n{"a":2}\nnot json\n{"a":3}\n');
  assert.deepEqual(tailJsonl(f, 1_000_000).map((r) => r.a), [1, 2, 3]);
  assert.deepEqual(tailJsonl(f, 20).map((r) => r.a), [3]);
});

test('install: adds hook and status line once, keeps existing entries, uninstalls cleanly', () => {
  const script = 'C:/repo/tools/pxguard/pxguard.mjs';
  const existing = { permissions: { allow: ['Bash(*)'] },
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'rtk hook claude' }] }] } };
  const a = mergeSettings(existing, script);
  assert.deepEqual(a.settings.permissions, existing.permissions);
  assert.equal(a.settings.hooks.PreToolUse.length, 1);
  assert.equal(a.settings.hooks.UserPromptSubmit.length, 1);
  assert.equal(a.settings.statusLine.command, `node "${script}" statusline`);
  assert.equal(a.settings.hooks.UserPromptSubmit[0].hooks[0].command, `node "${script}" hook`);
  assert.equal(a.statusLine, 'added');
  const b = mergeSettings(a.settings, script);
  assert.equal(b.settings.hooks.UserPromptSubmit.length, 1, 'idempotent');
  assert.equal(b.statusLine, 'present');
  const c = mergeSettings({ statusLine: { type: 'command', command: 'npx ccstatusline' } }, script);
  assert.equal(c.settings.statusLine.command, 'npx ccstatusline', 'never replaces another status line');
  assert.equal(c.statusLine, 'skipped');
  const d = mergeSettings({ statusLine: { type: 'command', command: 'npx ccstatusline' } }, script, { force: true });
  assert.match(d.settings.statusLine.command, /pxguard/);
  const u = removeSettings(a.settings);
  assert.equal(u.hooks.UserPromptSubmit, undefined);
  assert.equal(u.statusLine, undefined);
  assert.deepEqual(u.hooks.PreToolUse, existing.hooks.PreToolUse);
  assert.equal(removeSettings(c.settings).statusLine.command, 'npx ccstatusline');
});
