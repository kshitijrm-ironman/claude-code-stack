#!/usr/bin/env node
// pxguard - warns before a pxpipe session reaches the "cache cliff".
//
// Background (docs/cache-cliff.md): pxpipe collapses old conversation history
// into images. When that collapse no longer fits a hard limit (image count or
// image bytes), pxpipe drops it and sends the whole history as plain text. The
// cached prefix changes, so the entire context is written to the cache again.
// pxguard reads pxpipe's events log and tells you before that happens.
//
// Usage:
//   node pxguard.mjs statusline   (Claude Code statusLine command, JSON on stdin)
//   node pxguard.mjs hook         (Claude Code UserPromptSubmit hook, JSON on stdin)
//   node pxguard.mjs check        (print the state of recent sessions)
//
// No dependencies. Never throws to the caller: on any error the status line
// prints nothing and the hook lets the prompt through.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const num = (name, dflt) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : dflt;
};

export function config(env = process.env) {
  return {
    log: env.PXGUARD_LOG || env.PXPIPE_LOG || path.join(os.homedir(), '.pxpipe', 'events.jsonl'),
    state: env.PXGUARD_STATE || path.join(os.homedir(), '.pxguard', 'state.json'),
    warnImages: num('PXGUARD_WARN_IMAGES', 60),
    critImages: num('PXGUARD_CRIT_IMAGES', 80),
    warnBytes: num('PXGUARD_WARN_BYTES', 10_000_000),
    critBytes: num('PXGUARD_CRIT_BYTES', 14_000_000),
    warnText: num('PXGUARD_WARN_TEXT', 300_000),
    critText: num('PXGUARD_CRIT_TEXT', 500_000),
    rewrite: num('PXGUARD_REWRITE', 100_000),
    block: env.PXGUARD_BLOCK !== '0',
    bumpMs: num('PXGUARD_BUMP_SECONDS', 120) * 1000,
    tailBytes: num('PXGUARD_TAIL_BYTES', 2_000_000),
  };
}

// ---------- reading ----------

// Last `maxBytes` of a file as parsed JSONL rows (oldest first). The first
// line of the window is dropped because it is usually cut in half.
export function tailJsonl(file, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift();
    const rows = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      try { rows.push(JSON.parse(line)); } catch { /* partial or foreign line */ }
    }
    return rows;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

const isMessages = (e) => e && e.path === '/v1/messages' && typeof e.image_count === 'number';

// Claude Code reports the token usage of its last API response. pxpipe logs the
// same three numbers for the same request, so they identify the session.
export function findSessionKey(events, usage) {
  if (!usage) return null;
  const inp = usage.input_tokens ?? 0;
  const cc = usage.cache_creation_input_tokens ?? 0;
  const cr = usage.cache_read_input_tokens ?? 0;
  if (inp + cc + cr === 0) return null;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (isMessages(e) && e.input_tokens === inp && e.cache_create_tokens === cc &&
        e.cache_read_tokens === cr && e.first_user_sha8) return e.first_user_sha8;
  }
  return null;
}

export function latestForSession(events, key) {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (isMessages(e) && e.first_user_sha8 === key && e.status === 200) return e;
  }
  return null;
}

// Usage of the last main-thread assistant message in a Claude Code transcript.
// Returns null when the session was compacted after that message: the next
// request will be small, so the old numbers no longer apply.
export function usageFromTranscript(transcriptPath, maxBytes = 1_000_000) {
  const rows = tailJsonl(transcriptPath, maxBytes);
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (!r || r.isSidechain) continue;
    if (r.isCompactSummary || r.subtype === 'compact_boundary') return null;
    if (r.type === 'assistant' && r.message && r.message.usage) return r.message.usage;
  }
  return null;
}

// ---------- assessment ----------

const k = (n) => (n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n));
const mb = (n) => (n / 1e6).toFixed(1) + 'MB';
const FALLBACK = new Set(['too_many_images', 'image_bytes']);

export function assess(e, cfg) {
  const images = e.image_count || 0;
  const bytes = e.image_bytes || 0;
  const text = e.baseline_tokens || 0;
  const rewrite = (e.cache_create_tokens || 0) >= cfg.rewrite ? e.cache_create_tokens : 0;
  const fallback = FALLBACK.has(e.history_reason) ? e.history_reason : null;
  const reasons = [];
  let level = 'ok';
  const bump = (l, why) => { reasons.push(why); if (l === 'crit' || level === 'ok') level = l; };

  if (fallback) bump('crit', `pxpipe already dropped the history images (${fallback}); history is going as plain text`);
  if (images >= cfg.critImages) bump('crit', `${images} images (pxpipe gives up near 95)`);
  else if (images >= cfg.warnImages) bump('warn', `${images} images`);
  if (bytes >= cfg.critBytes) bump('crit', `${mb(bytes)} of images (pxpipe has given up at 15-18MB)`);
  else if (bytes >= cfg.warnBytes) bump('warn', `${mb(bytes)} of images`);
  if (text >= cfg.critText) bump('crit', `${k(text)} tokens if sent as text`);
  else if (text >= cfg.warnText) bump('warn', `${k(text)} tokens if sent as text`);

  return { level, images, bytes, text, rewrite, fallback, reasons, session: e.first_user_sha8 };
}

const C = { ok: '\x1b[32m', warn: '\x1b[33m', crit: '\x1b[1;31m', dim: '\x1b[2m', off: '\x1b[0m' };

export function statusText(a, color = true) {
  const paint = (c, s) => (color ? c + s + C.off : s);
  const parts = [`pxpipe ${a.images} img`, mb(a.bytes), `${k(a.text)} as text`];
  let line = paint(C[a.level], parts.join(' · '));
  if (a.rewrite) line += paint(C.crit, ` · cache rewritten ${k(a.rewrite)}`);
  if (a.fallback) line += paint(C.crit, ' · HISTORY SENT AS TEXT - start a new session');
  else if (a.level === 'crit') line += paint(C.crit, ' · /compact NOW');
  else if (a.level === 'warn') line += paint(C.warn, ' · /compact soon');
  return line;
}

export function hookMessage(a) {
  const head = a.level === 'crit'
    ? 'pxguard: this session is at the pxpipe cache cliff.'
    : 'pxguard: this session is getting close to the pxpipe cache cliff.';
  const cost = `If pxpipe falls back to text, about ${k(a.text)} tokens are written to the cache again.`;
  const act = a.fallback
    ? 'Start a new session (or /compact) before sending more.'
    : 'Run /compact or start a new session.';
  return `${head} ${a.reasons.join('; ')}. ${cost} ${act}`;
}

// ---------- state ----------

function loadState(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { sessions: {} }; }
}
function saveState(file, state) {
  try {
    const ids = Object.keys(state.sessions);
    if (ids.length > 50) {
      ids.sort((a, b) => (state.sessions[a].seen || 0) - (state.sessions[b].seen || 0));
      for (const id of ids.slice(0, ids.length - 50)) delete state.sessions[id];
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(state));
  } catch { /* state is a convenience only */ }
}

// Resolve the pxpipe session for a Claude Code session and assess it.
export function evaluate({ sessionId, usage, cfg, now = Date.now() }) {
  const events = tailJsonl(cfg.log, cfg.tailBytes);
  if (!events.length) return { assessment: null, state: null };
  const state = loadState(cfg.state);
  if (!state.sessions) state.sessions = {};
  const rec = (sessionId && state.sessions[sessionId]) || {};
  const key = findSessionKey(events, usage) || rec.key || null;
  if (sessionId) state.sessions[sessionId] = { ...rec, key, seen: now };
  const e = key ? latestForSession(events, key) : null;
  return { assessment: e ? assess(e, cfg) : null, state, sessionId };
}

// ---------- commands ----------

function readStdin() {
  try { return JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { return {}; }
}

const usageTotal = (u) => (u ? (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) : 0);

export function runStatusline(input, cfg) {
  let usage = input.context_window && input.context_window.current_usage;
  if (!usageTotal(usage)) usage = input.transcript_path ? usageFromTranscript(input.transcript_path) : null;
  // Claude Code reports no usage right after /compact or /clear (and before the
  // first response). The numbers pxpipe logged for the old context no longer
  // describe this session, so drop them instead of showing a stale warning.
  if (!usageTotal(usage) && input.context_window && input.session_id) {
    const st = loadState(cfg.state);
    if (st.sessions && st.sessions[input.session_id] && st.sessions[input.session_id].key) {
      st.sessions[input.session_id] = { key: null, seen: Date.now() };
      saveState(cfg.state, st);
    }
    return process.env.NO_COLOR ? 'pxpipe: no request yet' : C.dim + 'pxpipe: no request yet' + C.off;
  }
  const { assessment, state } = evaluate({ sessionId: input.session_id, usage, cfg });
  if (state) saveState(cfg.state, state);
  return assessment ? statusText(assessment, !process.env.NO_COLOR) : '';
}

// Returns { exitCode, stdout, stderr }.
export function runHook(input, cfg, now = Date.now()) {
  const pass = { exitCode: 0, stdout: '', stderr: '' };
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  if (prompt.startsWith('/')) return pass; // never stand between the user and /compact
  if (!input.transcript_path) return pass;
  const usage = usageFromTranscript(input.transcript_path);
  if (!usage) return pass; // new or freshly compacted session
  const { assessment: a, state, sessionId } = evaluate({ sessionId: input.session_id, usage, cfg, now });
  if (!a || a.level === 'ok') { if (state) saveState(cfg.state, state); return pass; }

  const msg = hookMessage(a);
  const rec = sessionId ? state.sessions[sessionId] : null;
  const recentlyBlocked = rec && rec.blockedAt && now - rec.blockedAt < cfg.bumpMs;
  if (a.level === 'crit' && cfg.block && rec && !recentlyBlocked) {
    rec.blockedAt = now;
    saveState(cfg.state, state);
    const secs = Math.round(cfg.bumpMs / 1000);
    return { exitCode: 2, stdout: '', stderr: `${msg} Prompt held once: send it again within ${secs}s to go ahead anyway.` };
  }
  saveState(cfg.state, state);
  return { exitCode: 0, stdout: JSON.stringify({ systemMessage: msg }), stderr: '' };
}

export function runCheck(cfg) {
  const events = tailJsonl(cfg.log, cfg.tailBytes);
  if (!events.length) return `No events found in ${cfg.log}`;
  const last = new Map();
  for (const e of events) if (isMessages(e) && e.status === 200 && e.first_user_sha8) last.set(e.first_user_sha8, e);
  const rows = [...last.values()].sort((a, b) => (a.ts < b.ts ? 1 : -1)).slice(0, 10);
  return rows.map((e) => {
    const a = assess(e, cfg);
    return `${e.ts}  ${a.session}  ${a.level.toUpperCase().padEnd(4)}  ${statusText(a, false)}`;
  }).join('\n');
}

function main() {
  const cmd = process.argv[2];
  const cfg = config();
  try {
    if (cmd === 'statusline') {
      const out = runStatusline(readStdin(), cfg);
      if (out) process.stdout.write(out + '\n');
    } else if (cmd === 'hook') {
      const r = runHook(readStdin(), cfg);
      if (r.stdout) process.stdout.write(r.stdout);
      if (r.stderr) process.stderr.write(r.stderr + '\n');
      process.exitCode = r.exitCode;
    } else if (cmd === 'check') {
      process.stdout.write(runCheck(cfg) + '\n');
    } else {
      process.stdout.write('usage: node pxguard.mjs statusline|hook|check\n');
      process.exitCode = cmd ? 1 : 0;
    }
  } catch {
    process.exitCode = 0; // fail open
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
