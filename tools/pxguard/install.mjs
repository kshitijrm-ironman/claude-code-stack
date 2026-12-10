#!/usr/bin/env node
// Registers pxguard in Claude Code's user settings (~/.claude/settings.json):
//   - a UserPromptSubmit hook (warns, and holds a prompt once at the cliff)
//   - a status line, only if no other status line is configured
// The settings point at this checkout, so `git pull` updates pxguard in place.
//
//   node tools/pxguard/install.mjs              install
//   node tools/pxguard/install.mjs --dry-run    show the result, write nothing
//   node tools/pxguard/install.mjs --force      replace an existing status line
//   node tools/pxguard/install.mjs --uninstall  remove both entries
//
// A timestamped backup of settings.json is written before any change.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MARK = 'pxguard.mjs';
const mentions = (v) => JSON.stringify(v ?? '').includes(MARK);

export function mergeSettings(settings, scriptPath, { force = false } = {}) {
  const s = structuredClone(settings ?? {});
  s.hooks ??= {};
  const groups = Array.isArray(s.hooks.UserPromptSubmit) ? s.hooks.UserPromptSubmit : [];
  const kept = groups.filter((g) => !mentions(g));
  // Shell form (not command+args) so it also works on older Claude Code versions.
  kept.push({ hooks: [{ type: 'command', command: `node "${scriptPath}" hook`, timeout: 10 }] });
  s.hooks.UserPromptSubmit = kept;

  const ours = { type: 'command', command: `node "${scriptPath}" statusline`, refreshInterval: 30 };
  let statusLine;
  if (!s.statusLine) { s.statusLine = ours; statusLine = 'added'; }
  else if (mentions(s.statusLine)) { s.statusLine = { ...s.statusLine, command: ours.command }; statusLine = 'present'; }
  else if (force) { s.statusLine = ours; statusLine = 'replaced'; }
  else statusLine = 'skipped';
  return { settings: s, statusLine };
}

export function removeSettings(settings) {
  const s = structuredClone(settings ?? {});
  if (s.hooks && Array.isArray(s.hooks.UserPromptSubmit)) {
    const kept = s.hooks.UserPromptSubmit.filter((g) => !mentions(g));
    if (kept.length) s.hooks.UserPromptSubmit = kept; else delete s.hooks.UserPromptSubmit;
  }
  if (s.statusLine && mentions(s.statusLine)) delete s.statusLine;
  return s;
}

function main() {
  const args = new Set(process.argv.slice(2));
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Forward slashes: Git Bash eats backslashes in the status line command.
  const scriptPath = path.join(here, 'pxguard.mjs').replace(/\\/g, '/');
  const file = process.env.PXGUARD_SETTINGS || path.join(os.homedir(), '.claude', 'settings.json');

  let current = {};
  if (fs.existsSync(file)) {
    try { current = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { console.error(`[fail] ${file} is not valid JSON (${e.message}). Nothing changed.`); process.exit(1); }
  }

  let next; let note = '';
  if (args.has('--uninstall')) next = removeSettings(current);
  else {
    const r = mergeSettings(current, scriptPath, { force: args.has('--force') });
    next = r.settings;
    if (r.statusLine === 'skipped') {
      note = '[warn] Another status line is already configured, so it was left alone.\n' +
        '       The hook still warns you. To show pxguard in the status line instead, rerun with --force,\n' +
        `       or call it from your own script: node "${scriptPath}" statusline`;
    }
  }

  const before = JSON.stringify(current, null, 2);
  const after = JSON.stringify(next, null, 2);
  if (before === after) { console.log('[ok]   settings already up to date'); if (note) console.log(note); return; }
  if (args.has('--dry-run')) { console.log(after); if (note) console.log(note); return; }

  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) {
    const bak = `${file}.bak-pxguard-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.copyFileSync(file, bak);
    console.log(`[info] backup: ${bak}`);
  }
  fs.writeFileSync(file, after + '\n');
  console.log(`[ok]   ${args.has('--uninstall') ? 'removed pxguard from' : 'wrote'} ${file}`);
  if (note) console.log(note);
  console.log('Restart Claude Code to pick up the change.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
