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

// `damaged`: the file, when it cannot be read as settings at all. `invalid`: the known settings whose saved value
// cannot be used, with that value as saved.
export const configState = { damaged: null, invalid: {} };
/** The value a setting is used with, from the value saved for it. Throws when that one cannot be used. */
function savedValue(k, v) {
  if (typeof v !== CONFIG_KEYS[k]) throw new Error();
  if (k === 'artifact') return artifactUrl(v);
  if (k === 'standupDays' && !parseDays(v)) throw new Error();
  if (k === 'repoRoots' && !v.split(',').every(p => path.isAbsolute(p.trim()))) throw new Error();
  if (k === 'ticketPattern') {
    if (v.length > 256) throw new Error();
    new RegExp(v, 'i');
  }
  return v;
}
export function loadConfig(dataDir) {
  if (!dataDir) return {};
  const file = path.join(dataDir, 'config.json');
  const text = readPrivate(file);
  if (text === null) return {};
  let cfg;
  // A file that is there but cannot be read as JSON is not the same as no settings: it is reported, and it is
  // never replaced by a fresh one, which would lose the address of the Work Log.
  try { cfg = JSON.parse(text); } catch { configState.damaged = file; return {}; }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) { configState.damaged = file; return {}; }
  // One setting that cannot be used does not void the others. It is left out here, and kept in the file as it is.
  configState.invalid = {};
  for (const k of Object.keys(CONFIG_KEYS)) {
    if (!Object.hasOwn(cfg, k)) continue;
    try { cfg[k] = savedValue(k, cfg[k]); } catch { configState.invalid[k] = cfg[k]; delete cfg[k]; }
  }
  return cfg;
}

// The address as the artifact tool gives it, https://claude.ai/artifact/<id>, or the earlier form with /code/.
// It is kept in the form given: a reviewed address is compared with the saved one exactly.
function artifactUrl(raw) {
  const m = /^(https:\/\/claude\.ai\/(?:code\/)?artifact\/)([A-Za-z0-9_-]{1,160})\/?(?:[?#]\S*)?$/.exec(raw);
  if (!m) throw new Error('Expected the address of a Claude artifact: https://claude.ai/artifact/<id>');
  return m[1] + m[2];
}

/** What to say about saved settings that cannot be used, or '' when every one can. Short: a digest cuts its warnings. */
export function invalidSettingsNote() {
  const keys = Object.keys(configState.invalid);
  if (!keys.length) return '';
  const noAddress = keys.includes('artifact') ? ' So no Work Log address is known: do not create a new Work Log because of this.' : '';
  return `The saved value of ${keys.join(', ')} in config.json is not valid and was not used.${noAddress} Save it again with /shiplog:today settings set ${keys[0]} <value>, or remove it with settings clear ${keys[0]}.`;
}

/** Stops when the settings file cannot be read at all, or when a setting this command needs cannot be used. */
export function refuseDamagedConfig(...needed) {
  if (configState.damaged) fail(`${configState.damaged} is not valid JSON or contains invalid settings, so it was not changed. Repair it, or delete it to start with empty settings.`);
  if (needed.some(k => Object.hasOwn(configState.invalid, k))) fail(invalidSettingsNote() + ' Nothing was changed.');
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
    // A saved value that cannot be used stays in the file until its own setting is saved or cleared: saving
    // another setting must never drop the address of the Work Log.
    const kept = { ...configState.invalid };
    for (const { key, value, clear } of parsed) {
      delete kept[key];
      if (clear) delete cfg[key]; else cfg[key] = value;
    }
    replacePrivate(path.join(dataDir, 'config.json'), JSON.stringify({ ...cfg, ...kept }, null, 2) + '\n');
    configState.invalid = kept;
    return cfg;
  });
}
