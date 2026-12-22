#!/usr/bin/env node
/**
 * shiplog update check
 *
 * Run by the SessionStart hook. Prints one line for the terminal when a newer shiplog has been released, and
 * nothing otherwise. This is the only file of the plugin with network code: at most once a day it downloads the
 * public plugin.json from GitHub, and sends nothing of yours with the request. digest.mjs never loads it.
 *
 * Off with SHIPLOG_UPDATE_CHECK=0, and when Claude Code's own CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC is set.
 *
 * Usage: node update-check.mjs DATA_DIR
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureDir, readChecked, replacePrivate } from './lib/data-folder.mjs';

const LATEST = 'https://raw.githubusercontent.com/kushtrimhyseni/shiplog/main/.claude-plugin/plugin.json';
const DAY_MS = 24 * 60 * 60 * 1000;
const FETCH_MS = 2000;   // the session waits for this hook, so a slow network must not hold it up

/** [1, 6, 6] for "1.6.6", or null. What was downloaded reaches the terminal only in this form. */
function parts(version) {
  const m = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(version);
  return m && m.slice(1).map(Number);
}
function newer(a, b) {
  const x = parts(a), y = parts(b);
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

async function latestVersion(file) {
  let saved = null;
  try { saved = JSON.parse(readChecked(file)); } catch { /* first check, or a damaged file: look again */ }
  const age = Date.now() - saved?.checkedAt;
  if (age >= 0 && age < DAY_MS) return saved.latest;
  // Saved before the request, so that an offline machine, or a folder that cannot be written, does not ask every time.
  const save = (latest) => replacePrivate(file, JSON.stringify({ checkedAt: Date.now(), latest }));
  const known = saved?.latest ?? null;
  ensureDir(path.dirname(file));
  save(known);
  try {
    const res = await fetch(LATEST, { redirect: 'error', signal: AbortSignal.timeout(FETCH_MS) });
    const { version } = res.ok ? await res.json() : {};
    if (!parts(version)) return known;
    save(version);
    return version;
  } catch { return known; }
}

async function main(dataDir) {
  const { SHIPLOG_UPDATE_CHECK, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC } = process.env;
  if (!dataDir || SHIPLOG_UPDATE_CHECK === '0' || CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC) return;
  const root = fileURLToPath(new URL('../', import.meta.url));
  // Only a copy installed from this marketplace is updated by the command below: not a clone run with
  // --plugin-dir, and not a copy that claude.ai keeps up to date.
  if (!root.split(path.sep).join('/').includes('/plugins/cache/kushtrimhyseni/shiplog/')) return;
  const { version } = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8'));
  const latest = await latestVersion(path.join(dataDir, 'update-check.json'));
  if (!newer(latest, version)) return;
  // systemMessage is shown to the user by Claude Code itself; plain output would go to Claude instead.
  process.stdout.write(JSON.stringify({
    systemMessage: `shiplog ${latest} is available (you have ${version}). To update, run: claude plugin update shiplog@kushtrimhyseni`
      + ' and then /reload-plugins here.',
  }));
}

// A failed check never disturbs a session.
main(process.argv[2]).catch(() => {});
