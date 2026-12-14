// shiplog digest: The settings kept in the data folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fail } from './shared.mjs';
import { readPrivate, replacePrivate, withLock } from './data-folder.mjs';

/* ---------------------------------------------------------------- config and queue */

const CONFIG_KEYS = { artifact: 'string', ticketPattern: 'string', recordSessionTime: 'boolean', standupDays: 'string', repoRoots: 'string' };

const WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const WEEK_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/**
 * The days of the week a person has standups on, from text such as "mon, Wed friday": a list of numbers as
 * Date.getDay() gives them, in week order from Monday, or null when a word is not a day.
 */
export function parseDays(text) {
  const words = String(text ?? '').toLowerCase().split(/[\s,;+]+/).filter(Boolean);
  if (!words.length) return null;
  const days = new Set();
  for (const w of words) {
    const i = w.length >= 3 ? WEEK_NAMES.findIndex((name) => name.startsWith(w)) : -1;
    if (i < 0) return null;
    days.add(i);
  }
  return [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
}

/** A folder as typed, with a leading ~ read as the home folder. */
function expandHome(p) {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/**
 * The folders of the repoRoots setting, from text such as "~/code, /srv/services": absolute paths of folders
 * that exist, each once. Anything else stops the command, so a typing mistake is never saved.
 */
export function parseRoots(text) {
  const parts = String(text ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) fail('repoRoots needs at least one folder. Nothing was saved.');
  const out = [];
  for (const p of parts) {
    const full = expandHome(p);
    if (!path.isAbsolute(full)) fail(`repoRoots takes full paths, or paths that start with ~, got "${p}". Nothing was saved.`);
    let st;
    try { st = fs.statSync(full); } catch { fail(`repoRoots: ${p} does not exist. Nothing was saved.`); }
    if (!st.isDirectory()) fail(`repoRoots: ${p} is not a folder. Nothing was saved.`);
    const norm = path.resolve(full);
    if (!out.includes(norm)) out.push(norm);
  }
  return out;
}

export const configState = { damaged: null };
export function loadConfig(dataDir) {
  if (!dataDir) return {};
  const file = path.join(dataDir, 'config.json');
  const text = readPrivate(file);
  if (text === null) return {};
  let cfg;
  // A file that is there but cannot be read as JSON is not the same as no settings: it is reported, and it is
  // never replaced by a fresh one, which would lose the address of the Work Log.
  try { cfg = JSON.parse(text); } catch { configState.damaged = file; return {}; }
  try {
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error();
    for (const [k, type] of Object.entries(CONFIG_KEYS)) {
      if (!Object.hasOwn(cfg, k)) continue;
      if (typeof cfg[k] !== type) throw new Error();
      if (k === 'artifact') cfg[k] = artifactUrl(cfg[k]);
      if (k === 'standupDays' && !parseDays(cfg[k])) throw new Error();
      if (k === 'repoRoots' && !cfg[k].split(',').every(p => path.isAbsolute(p.trim()))) throw new Error();
      if (k === 'ticketPattern') {
        if (cfg[k].length > 256) throw new Error();
        new RegExp(cfg[k], 'i');
      }
    }
  } catch { configState.damaged = file; return {}; }
  return cfg;
}

function artifactUrl(raw) {
  const m = /^https:\/\/claude\.ai\/code\/artifact\/([a-zA-Z0-9_-]{1,160})\/?(?:[?#][^\s]*)?$/.exec(raw);
  if (!m) throw new Error('Expected a Claude Code artifact URL on https://claude.ai/code/artifact/');
  return 'https://claude.ai/code/artifact/' + m[1];
}

export function refuseDamagedConfig() {
  if (configState.damaged) fail(`${configState.damaged} is not valid JSON or contains invalid settings, so it was not changed. Repair it, or delete it to start with empty settings.`);
}

export function checkPattern(text, label) {
  if (text.length > 256) fail(label + ' must be at most 256 characters');
  try { new RegExp(text, 'i'); } catch (e) { fail(`${label} is not a valid regular expression: ${e.message}`); }
}

function parseSetting(dataDir, pair) {
  if (!dataDir) fail('--set needs --data-dir');
  const eq = pair.indexOf('=');
  if (eq < 1) fail(`--set expects key=value, got "${pair}"`);
  const key = pair.slice(0, eq);
  const raw = pair.slice(eq + 1);
  if (!Object.hasOwn(CONFIG_KEYS, key)) fail(`Unknown setting "${key}". Known settings: ${Object.keys(CONFIG_KEYS).join(', ')}`);
  let value = raw;
  if (CONFIG_KEYS[key] === 'boolean' && raw !== '') {
    if (raw !== 'true' && raw !== 'false') fail(`${key} must be true or false`);
    value = raw === 'true';
  }
  if (key === 'artifact' && raw) {
    try { value = artifactUrl(raw); } catch (e) { fail(e.message); }
  }
  if (key === 'ticketPattern' && raw) checkPattern(raw, 'ticketPattern');
  if (key === 'repoRoots' && raw) value = parseRoots(raw).join(',');
  if (key === 'standupDays' && raw) {
    const days = parseDays(raw);
    if (!days) fail(`standupDays must name days of the week, such as mon,wed,fri, got "${raw}"`);
    value = days.map((d) => WEEK[d]).join(',');
  }
  return { key, value, clear: raw === '' };
}

export function saveSettings(dataDir, pairs) {
  const parsed = pairs.map(pair => parseSetting(dataDir, pair));
  return withLock(dataDir, () => {
    const cfg = loadConfig(dataDir);
    refuseDamagedConfig();
    for (const { key, value, clear } of parsed) {
      if (clear) delete cfg[key]; else cfg[key] = value;
    }
    replacePrivate(path.join(dataDir, 'config.json'), JSON.stringify(cfg, null, 2) + '\n');
    return cfg;
  });
}
