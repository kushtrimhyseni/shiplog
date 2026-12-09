#!/usr/bin/env node
/**
 * shiplog digest
 *
 * Reads one day of Claude Code session files on this machine and prints a
 * compact, redacted JSON summary grouped by repository and branch. It has no
 * network code and never changes a repository: the only git commands it runs
 * are read-only (rev-parse, log, rev-list, for-each-ref, merge-base,
 * symbolic-ref, diff-tree, config --get, config --get-regexp).
 *
 * Usage:
 *   node digest.mjs [--date today|yesterday|YYYY-MM-DD] [--data-dir DIR]
 *                   [--root DIR] [--pattern REGEX] [--no-git] [--repos-file DIR/standup-repos-RUN.json]
 *   node digest.mjs --inspect [--date ...]          field names only, no content
 *   node digest.mjs --data-dir DIR --set key=value
 *   node digest.mjs --data-dir DIR --format-entries DIR/approved-RUN.json   print page-safe lines for approved entries
 *   node digest.mjs --data-dir DIR --queue-entries DIR/approved-RUN.json
 *   node digest.mjs --data-dir DIR --format-pending
 *   node digest.mjs --data-dir DIR --queue-drop DIR/queue-done-RUN.json   remove the queued entries in the file, as they were shown
 *   node digest.mjs --data-dir DIR --queue-clear
 *   node digest.mjs --template-version
 *   node digest.mjs --data-dir DIR --rebuild-page DIR/page-old-RUN.html --out DIR/page-new-RUN.html
 *   node digest.mjs --data-dir DIR --run-id         an id for the working files of one run
 *   node digest.mjs --data-dir DIR --add-note DIR/note-draft-RUN.txt    save a note for today
 *   node digest.mjs --data-dir DIR --list-notes [--date ...] [--repos-file DIR/standup-repos-RUN.json]
 *   node digest.mjs --data-dir DIR --clear-notes today|yesterday|YYYY-MM-DD [--ids A,B]
 *   node digest.mjs --standup DIR/PAGE.html --data-dir DIR [--project NAME | --project-file DIR/NAME.txt] [--since YYYY-MM-DD] [--aliases DIR/SETTINGS.json] [--date ...]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const IDLE_GAP_MS = 5 * 60 * 1000;      // a gap longer than this is not counted as active time
const REDACT_INPUT_CHARS = 4000;        // text is cut to this before redaction, so no pattern sees a huge input
const OUTPUT_BUDGET = 24000;            // Claude Code's Bash tool returns about 30,000 characters
const LIMITS = { prompts: 10, promptChars: 240, notes: 2, noteChars: 500, files: 20, gitCommands: 10, commits: 20 };
// Commits made outside Claude Code sessions: how far back a repository is remembered, and how much is looked at and printed.
const OUTSIDE = { days: 30, folders: 40, branches: 8, commits: 5, subjectChars: 110, timeMs: 5000 };
// Repositories under the folders named in the repoRoots setting have a cap of their own, so that the cap on
// folders that had a session never pushes out the ones the user named.
const ROOTS = { repos: 60 };

/* ---------------------------------------------------------------- args */

function parseArgs(argv) {
  const out = { date: 'today', git: true, inspect: false, set: [], queueClear: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) fail(`Missing value for ${a}`);
      return argv[++i];
    };
    if (a === '--date') out.date = next();
    else if (a === '--root') out.root = next();
    else if (a === '--data-dir') out.dataDir = next();
    else if (a === '--pattern') out.pattern = next();
    else if (a === '--no-git') out.git = false;
    else if (a === '--inspect') out.inspect = true;
    else if (a === '--set') out.set.push(next());
    else if (a === '--format-entries') out.formatEntries = next();
    else if (a === '--queue-entries') out.queueEntries = next();
    else if (a === '--queue-clear') out.queueClear = true;
    else if (a === '--queue-drop') out.queueDrop = next();
    else if (a === '--format-pending') out.formatPending = true;
    else if (a === '--rebuild-page') out.rebuildPage = next();
    else if (a === '--out') out.out = next();
    else if (a === '--template-version') out.templateVersion = true;
    else if (a === '--run-id') out.runId = true;
    else if (a === '--add-note') out.addNote = next();
    else if (a === '--list-notes') out.listNotes = true;
    else if (a === '--repos-file') out.reposFile = next();
    else if (a === '--clear-notes') out.clearNotes = next();
    else if (a === '--ids') out.ids = next();
    else if (a === '--seen') fail('--seen is no longer used: pass the ids of the notes that were shown, with --ids.');
    else if (a === '--standup') out.standup = next();
    else if (a === '--project') out.project = next();
    else if (a === '--project-file') out.projectFile = next();
    else if (a === '--since') out.since = next();
    else if (a === '--aliases') out.aliases = next();
    else if (a === '--settings-rule') out.settingsRule = next();
    else if (a === '--help' || a === '-h') { printHelp(); process.exit(0); }
    else fail(`Unknown option ${a}. Run with --help.`);
  }
  return out;
}

function printHelp() {
  process.stdout.write([
    'shiplog digest: summarise one day of Claude Code sessions on this machine.',
    '',
    '  --date today|yesterday|YYYY-MM-DD   day to read, in local time (default today)',
    '  --data-dir DIR                      where config.json and pending.jsonl live',
    '  --root DIR                          session folder (default ~/.claude/projects)',
    '  --pattern REGEX                     ticket id pattern, overrides config',
    '  --no-git                            skip the git checks',
    '  --inspect                           print field names found, no content',
    '  --set key=value                     save a config value and exit',
    '  --format-entries FILE               print one page-safe line per entry in FILE and exit',
    '  --queue-entries FILE                queue the entries in FILE for a later post and exit',
    '                                      FILE, PAGE and NEW (below) must be files directly in --data-dir, named for their run:',
    '                                      approved-RUN.json for the two above, queue-done-RUN.json, declaration-RUN.json,',
    '                                      page-old-RUN.html and page-new-RUN.html, with the RUN that --run-id printed',
    '  --format-pending                    print one page-safe line per queued entry and exit',
    '  --queue-drop FILE                   remove from the queue the entries in FILE, exactly as they were queued, and exit',
    '  --queue-clear                       empty the queue and exit',
    '  --template-version                  print the version of the bundled page template and exit',
    '  --run-id                            print an id for the working files of one run and exit: note-draft-RUN.txt,',
    '                                      standup-page-RUN.html, standup-aliases-RUN.json, standup-project-RUN.txt,',
    '                                      and the files of an end-of-day run named above',
    '  --add-note FILE                     save the text in FILE, which must be note-draft-RUN.txt in the data folder, as a note for today',
    '  --list-notes                        print the notes of the day given with --date (default today)',
    '  --repos-file FILE                   with a digest or --list-notes: only the sessions, commits, notes and warnings of',
    '                                      these repositories. FILE is the standup-repos-RUN.json that --standup wrote',
    '  --clear-notes DAY [--ids A,B]       remove the notes of DAY (today, yesterday or YYYY-MM-DD), or only those with these ids',
    '  --standup PAGE [--project NAME | --project-file NAME.txt] [--since DAY] [--aliases SETTINGS]',
    '                                      print the entries a saved Work Log page holds since the last standup: from DAY, or from the',
    '                                      last of the standupDays setting before --date (default today), or of the last logged day.',
    '                                      SETTINGS is the page\'s settings document: projects are named as the page shows them.',
    '                                      With a project, the repositories shown under it go to standup-repos-RUN.json',
    '  --rebuild-page PAGE --out NEW       put the entries of a Work Log page onto the bundled template, redacted, and\n                                      without the earlier lines of corrected entries',
    '  --settings-rule FILE                FILE holds a page\'s declaration: print the rules that let only the owner change the',
    '                                      page\'s settings, with who may read them left as it is',
    '',
    'FILE holds a JSON array of entries: date, ticket, repo, title, type, problem, fix, why, hours.',
    ''
  ].join('\n'));
}

function fail(msg) {
  process.stderr.write(`shiplog: ${msg}\n`);
  process.exit(2);
}

/* ---------------------------------------------------------------- dates */

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

function realDate(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text ?? ''));
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
}

function resolveDay(arg) {
  const now = new Date();
  let d;
  if (!arg || arg === 'today') d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  else if (arg === 'yesterday') d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  else {
    d = realDate(arg);
    if (!d) fail(`--date must be today, yesterday or a real date as YYYY-MM-DD, got "${arg}"`);
  }
  const end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
  return { start: d, end, label: ymd(d) };
}

function toDate(value) {
  if (typeof value === 'string') { const d = new Date(value); return Number.isNaN(d.getTime()) ? null : d; }
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value < 1e12 ? value * 1000 : value);
  return null;
}

/* ---------------------------------------------------------------- the data folder */

// What the plugin keeps (the Work Log address, approved entries, notes) is readable by the owner only. On
// Windows, file modes do not apply and the folder's own permissions decide.
const PRIVATE = { file: 0o600, dir: 0o700 };
const posix = process.platform !== 'win32';
function tighten(file) { if (posix) { try { fs.chmodSync(file, PRIVATE.file); } catch { /* not there */ } } }
function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true, mode: PRIVATE.dir }); }
function writePrivate(file, text) { fs.writeFileSync(file, text, { mode: PRIVATE.file }); tighten(file); }
/** Write a file aside and move it into place, so that a reader never sees half of it. */
function replacePrivate(file, text) { const next = file + '.new'; writePrivate(next, text); fs.renameSync(next, file); }

/**
 * The settings, the queue and the notes are each read, changed and written back. Two runs doing that at the
 * same moment would lose one run's change, so every such change is made while holding one lock for the data
 * folder: a file that only one run can create. A run that cannot get it waits a little, then stops having
 * changed nothing. A lock older than any run lasts was left by a run that was killed, and is taken over.
 */
const LOCK = { name: '.lock', waitMs: 3000, staleMs: 30000, stepMs: 25 };
let lockHeld = null;
process.on('exit', () => { if (lockHeld) { try { fs.rmSync(lockHeld); } catch { /* already gone */ } } });
function withLock(dataDir, fn) {
  ensureDir(dataDir);
  const file = path.join(dataDir, LOCK.name);
  const started = Date.now();
  for (;;) {
    try { fs.closeSync(fs.openSync(file, 'wx', PRIVATE.file)); break; } catch (e) {
      if (e.code !== 'EEXIST') fail(`The data folder ${dataDir} could not be locked: ${e.message}`);
    }
    let age = null;
    try { age = Date.now() - fs.statSync(file).mtimeMs; } catch { continue; }   // freed meanwhile: try again at once
    if (age > LOCK.staleMs) { try { fs.rmSync(file); } catch { /* another run took it over */ } continue; }
    if (Date.now() - started > LOCK.waitMs) fail('Another shiplog command is changing the settings, the queue or the notes right now. Nothing was changed. Run this again in a moment.');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK.stepMs);
  }
  // Given back on every way out, an error that ends the run included.
  lockHeld = file;
  try { return fn(); } finally { try { fs.rmSync(file); } catch { /* already gone */ } lockHeld = null; }
}
function appendPrivate(file, text) { fs.appendFileSync(file, text, { mode: PRIVATE.file }); tighten(file); }
/** Files an earlier version wrote with the default permissions are tightened the next time the folder is used. */
function tightenDataFolder(dataDir) {
  if (!dataDir || !posix) return;
  for (const name of ['config.json', 'pending.jsonl', 'notes.jsonl', 'pending-unreadable.txt', 'notes-unreadable.txt']) tighten(path.join(dataDir, name));
  // Claude writes the working files (the note draft before redaction, approved entries, copies of the page)
  // with its own file tool and the default permissions. The folder itself is made private, so that nobody
  // else can open them either. Only a Claude Code plugin data folder (…/plugins/data/<plugin>) is changed:
  // a folder given by hand for a test, or by mistake, keeps its permissions.
  const full = path.resolve(dataDir);
  if (path.basename(path.dirname(full)) === 'data' && path.basename(path.dirname(path.dirname(full))) === 'plugins') {
    try { fs.chmodSync(full, PRIVATE.dir); } catch { /* not ours to change */ }
  }
}

/** Why no other account may be kept out of the data folder, or null when only this user can open it. Windows: folder permissions decide. */
function notPrivate(dataDir) {
  if (!posix) return null;
  let st;
  try { st = fs.statSync(dataDir); } catch { return `The data folder ${dataDir} could not be checked. Nothing was written.`; }
  const own = typeof process.getuid !== 'function' || st.uid === process.getuid();
  if (own && (st.mode & 0o077) === 0) return null;
  return `The data folder ${dataDir} can be opened by other accounts on this machine${own ? '' : ', and it belongs to another account'}, so nothing is written there. Make it private with: chmod 700 "${dataDir}". Nothing was written.`;
}

/**
 * A file the script reads or writes for Claude must sit directly in the plugin's data folder, and be a plain file:
 * not a link, and not in a folder below or beside it. The folder is compared by identity on disk, as a name can be
 * spelled in more than one way. Anything else is refused, so a mistaken or misled call cannot read or overwrite
 * other files. `write` allows a file that does not exist yet.
 */
function dataFile(dataDir, file, flag, write = false) {
  if (!dataDir) fail(`${flag} needs --data-dir`);
  let folder;
  try { folder = fs.statSync(dataDir, { bigint: true }); } catch { fail(`The data folder ${dataDir} does not exist.`); }
  const full = path.resolve(String(file));
  let st = null;
  try { st = fs.lstatSync(full, { bigint: true }); } catch { if (!write) fail(`${flag}: ${file} does not exist.`); }
  if (st && !st.isFile()) fail(`${flag}: ${file} is not a plain file. Only plain files in the data folder are read or written.`);
  // A second name for the same file could sit outside the folder.
  if (st && st.nlink > 1n) fail(`${flag}: ${file} has another name on disk. Only plain files in the data folder are read or written.`);
  let parent;
  try { parent = fs.statSync(path.dirname(full), { bigint: true }); } catch { parent = null; }
  if (!parent || parent.dev !== folder.dev || parent.ino !== folder.ino) fail(`${flag}: ${file} must be a file directly in the data folder ${dataDir}.`);
  return full;
}

/* ---------------------------------------------------------------- working files */

// A note's draft, a standup's page, settings and project name, and the approved entries, page copies and
// declaration of an end-of-day run are written by Claude's file tool before the script reads them. Two windows
// can run at the same moment, and with one name for all of them a run could read what another wrote. So each
// run asks for an id first and names its files with it: <kind>-<run><ext>.
const WORK = {
  id: /^[0-9a-f]{12}$/,
  kinds: {
    'note-draft': '.txt', 'standup-page': '.html', 'standup-aliases': '.json', 'standup-project': '.txt', 'standup-repos': '.json',
    approved: '.json', 'queue-done': '.json', declaration: '.json', 'page-old': '.html', 'page-new': '.html',
  },
  // The names these files had before: one for every run, or with six characters that Claude picked.
  old: [
    /^(note-draft\.txt|standup-page\.html|standup-aliases\.json|standup-project\.txt|page-old\.html|page-new\.html)$/,
    /^approved-\d{4}-\d\d-\d\d-[a-z0-9]{6}\.json$/,
    /^(queue-done|declaration)-[a-z0-9]{6}\.json$/,
  ],
  staleMs: 24 * 60 * 60 * 1000,
};
const newRunId = () => randomBytes(6).toString('hex');

/** The part of a working file's name between `<kind>-` and its ending: the run id, when it is one. */
function workIdIn(name, kind) {
  const ext = WORK.kinds[kind];
  return name.startsWith(kind + '-') && name.endsWith(ext) ? name.slice(kind.length + 1, name.length - ext.length) : null;
}

/**
 * The run id of a working file, which must be named `<kind>-<run><ext>`. Any other name is refused: the names
 * every run shared before, a name whose id was left empty or not filled in, and, with `run`, a file of another run.
 */
function workFileId(file, kind, flag, run) {
  const id = workIdIn(path.basename(String(file)), kind);
  if (id === null || !WORK.id.test(id)) fail(`${flag}: the file must be named ${kind}-<run>${WORK.kinds[kind]}, with the <run> that --run-id printed for this run. Nothing was read.`);
  if (run !== undefined && id !== run) fail(`${flag}: the file is not of the same run as the page. Every working file of one run carries the same <run>. Nothing was read or written.`);
  return id;
}

/**
 * The repositories a standup for one project shows under it, as --standup wrote them for this run. A digest or a
 * notes listing given this file prints nothing of any other repository, so another project's prompts, folders and
 * notes never reach the conversation. A file that cannot be read stops the run: it never falls back to everything.
 */
function readRepos(dataDir, file) {
  const full = dataFile(dataDir, file, '--repos-file');
  workFileId(full, 'standup-repos', '--repos-file');
  let list;
  try { list = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { fail(`--repos-file: ${file} is not valid JSON. Nothing was read.`); }
  if (!Array.isArray(list) || list.length > ALIAS_LIMIT.count || !list.every((n) => typeof n === 'string')) fail(`--repos-file: ${file} must hold the list of repository names that --standup wrote. Nothing was read.`);
  const names = new Set(list.map((n) => n.toLowerCase()));
  return (repo) => typeof repo === 'string' && names.has(repo.toLowerCase());
}

/**
 * A run that was killed leaves its working files behind, and a note's draft holds the text before redaction.
 * A working file is read moments after it is written, so one a day old belongs to no run: it is removed, under
 * its run's name or a name these files had before. Nothing reads a leftover: entries that could not be posted
 * are in the queue. Nothing else in the folder is touched.
 */
function sweepWorkFiles(dataDir) {
  if (!dataDir) return;
  let items;
  try { items = fs.readdirSync(dataDir, { withFileTypes: true }); } catch { return; }
  const now = Date.now();
  for (const d of items) {
    if (!d.isFile()) continue;                                    // a link or a folder is never a working file
    const mine = WORK.old.some((re) => re.test(d.name)) || Object.keys(WORK.kinds).some((kind) => WORK.id.test(workIdIn(d.name, kind) ?? ''));
    if (!mine) continue;
    const full = path.join(dataDir, d.name);
    try { if (now - fs.lstatSync(full).mtimeMs > WORK.staleMs) fs.rmSync(full); } catch { /* another run removed it */ }
  }
}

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

const configState = { damaged: null };
function loadConfig(dataDir) {
  if (!dataDir) return {};
  const file = path.join(dataDir, 'config.json');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return {}; }
  let cfg;
  // A file that is there but cannot be read as JSON is not the same as no settings: it is reported, and it is
  // never replaced by a fresh one, which would lose the address of the Work Log.
  try { cfg = JSON.parse(text); } catch { configState.damaged = file; return {}; }
  const out = {};
  if (cfg && typeof cfg === 'object' && !Array.isArray(cfg)) {
    for (const k of Object.keys(CONFIG_KEYS)) if (Object.hasOwn(cfg, k)) out[k] = cfg[k];
  }
  return out;
}

function refuseDamagedConfig() {
  if (configState.damaged) fail(`${configState.damaged} is not valid JSON, so it was not changed. Repair it, or delete it to start with empty settings.`);
}

function checkPattern(text, label) {
  try { new RegExp(text, 'i'); } catch (e) { fail(`${label} is not a valid regular expression: ${e.message}`); }
}

function saveSetting(dataDir, pair) {
  if (!dataDir) fail('--set needs --data-dir');
  const eq = pair.indexOf('=');
  if (eq < 1) fail(`--set expects key=value, got "${pair}"`);
  const key = pair.slice(0, eq);
  const raw = pair.slice(eq + 1);
  if (!Object.hasOwn(CONFIG_KEYS, key)) fail(`Unknown setting "${key}". Known settings: ${Object.keys(CONFIG_KEYS).join(', ')}`);
  let value = raw;
  if (CONFIG_KEYS[key] === 'boolean') {
    if (raw !== 'true' && raw !== 'false') fail(`${key} must be true or false`);
    value = raw === 'true';
  }
  if (key === 'ticketPattern' && raw) checkPattern(raw, 'ticketPattern');
  if (key === 'repoRoots' && raw) value = parseRoots(raw).join(',');
  if (key === 'standupDays' && raw) {
    const days = parseDays(raw);
    if (!days) fail(`standupDays must name days of the week, such as mon,wed,fri, got "${raw}"`);
    value = days.map((d) => WEEK[d]).join(',');
  }
  return withLock(dataDir, () => {
    const cfg = loadConfig(dataDir);
    refuseDamagedConfig();
    if (raw === '') delete cfg[key]; else cfg[key] = value;
    replacePrivate(path.join(dataDir, 'config.json'), JSON.stringify(cfg, null, 2) + '\n');
    return cfg;
  });
}

/* ---------------------------------------------------------------- entries */

const ENTRY_TYPES = ['bug', 'feature', 'refactor', 'chore', 'review', 'other'];
const ENTRY_TEXT = ['ticket', 'repo', 'title', 'problem', 'fix', 'why'];
const TEXT_FIELDS = { ticket: 60, repo: 80, title: 200, problem: 1200, fix: 1200, why: 1200 };

/**
 * Text as it is stored: one line, with no control characters. Characters that cannot be seen, or that change
 * the direction of the text around them, are removed, so two names that look the same are the same.
 */
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
const tidy = (value) => String(value).replace(INVISIBLE, '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
/** A project name as an entry stores it, so the digest, the page and the standup all use the same one. */
const projectName = (value) => wholeChars(tidy(value), TEXT_FIELDS.repo);

/** The first `max` units of a text, never ending in half of a character. */
function wholeChars(text, max) {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

export function cleanEntry(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('An entry must be a JSON object');
  if (!realDate(obj.date)) throw new Error(`An entry needs a real date as YYYY-MM-DD, got "${obj.date}"`);
  const out = { date: String(obj.date), ticket: '' };
  for (const [f, max] of Object.entries(TEXT_FIELDS)) {
    if (obj[f] === undefined || obj[f] === null) continue;
    const text = tidy(obj[f]);
    if (text || f === 'ticket') out[f] = wholeChars(text, max);
  }
  if (!out.title) throw new Error('An entry needs a title');
  const type = String(obj.type ?? '').toLowerCase();
  out.type = ENTRY_TYPES.includes(type) ? type : 'other';
  const h = Number(obj.hours);
  if (obj.hours !== undefined && obj.hours !== null && obj.hours !== '' && Number.isFinite(h) && h > 0) out.hours = Math.round(h * 100) / 100;
  if (out.hours !== undefined && obj.hoursSource === 'session') out.hoursSource = 'session';
  const ordered = {};
  for (const k of ['date', 'ticket', 'repo', 'title', 'type', 'problem', 'fix', 'why', 'hours', 'hoursSource']) if (out[k] !== undefined) ordered[k] = out[k];
  return ordered;
}

/** Two entries are the same work when they share a date and a ticket (and a repository, for issue numbers), or a date and a title when there is no ticket. */
export function entryKey(e) {
  const ticket = String(e.ticket ?? '').trim().toUpperCase();
  if (!ticket) return `${e.date}|n:${String(e.title ?? '').trim().toLowerCase()}`;
  // An issue number such as #12 is only unique inside its repository.
  const repo = ticket.startsWith('#') ? '@' + String(e.repo ?? '').trim().toLowerCase() : '';
  return `${e.date}|t:${ticket}${repo}`;
}

/**
 * One line for the page's data block. The block sits inside a <script> element,
 * so every character that could end the element or start markup is escaped.
 */
export function pageLine(entry) {
  return JSON.stringify(cleanEntry(entry))
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
    // An entry that quotes the marker must not look like a second marker to whoever posts next.
    .replace(/APPEND-NEW-ENTRIES-ABOVE/g, 'APPEND\\u002dNEW-ENTRIES-ABOVE');
}

const MARKER = '#APPEND-NEW-ENTRIES-ABOVE';
const UNREADABLE_NOTE = '# UNREADABLE LINE KEPT FROM THE OLD PAGE: ';
const TEMPLATE_VERSION = /<meta name="worklog-template" content="(\d+)">/;

/**
 * Where the data block of a Work Log page starts: just after the opening tag of the script element with the id
 * worklog-data, or -1. Each part of the page is looked at once, so no page, however odd, makes this slow.
 */
function dataBlockStart(html) {
  for (let from = 0; ;) {
    const tag = html.indexOf('<script', from);
    const close = tag < 0 ? -1 : html.indexOf('>', tag);
    if (close < 0) return -1;
    if (/\bid="worklog-data"/.test(html.slice(tag, close))) return close + 1;
    // A later tag that opens before this one closes ends at the same place, and holds less.
    from = close + 1;
  }
}

/** Lines of the data block of a Work Log page that hold entries: [{n, text}]. Notes and the old wrapper are left out. */
function dataLines(html) {
  const start = dataBlockStart(html);
  if (start < 0) return null;
  const end = html.indexOf('</script>', start);
  if (end < 0) return null;
  const before = html.slice(0, start).split('\n').length;
  const block = html.slice(start, end);
  // The first page format wrapped the entries in a script array with a comment block above it.
  const legacy = /^\s*window\.WORKLOG\s*=\s*\[\s*$/m.test(block);
  const out = [];
  let inComment = false;
  block.split('\n').forEach((raw, i) => {
    const text = raw.trim();
    if (!text) return;
    if (legacy) {
      // Only whole comment lines are skipped. A line holding an entry is never touched, whatever its text contains.
      if (inComment) { if (text.endsWith('*/')) inComment = false; return; }
      if (text.startsWith('/*')) {
        const close = text.indexOf('*/', 2);
        if (close < 0) { inComment = true; return; }          // a comment block opens here
        if (close === text.length - 2) return;                // a whole-line comment
        // A comment followed by more text on the same line: the line is kept and judged like any other.
      }
      if (/^(?:window\.WORKLOG\s*=\s*\[|\];?|\*\/)$/.test(text)) return;
    } else if (text.startsWith('#')) {
      // Notes are not entries. The one kind that is carried over is a line an earlier rebuild could not read.
      if (text.startsWith(UNREADABLE_NOTE)) out.push({ n: before + i, text, note: true });
      return;
    }
    out.push({ n: before + i, text });
  });
  return out;
}

/** The project an entry is filed under, by the page's own rule: its repository, else its ticket's letters. */
export function projectOf(e, aliases = NO_ALIASES) {
  let base = 'No project';
  if (e.repo) base = e.repo;
  else {
    const ticket = String(e.ticket ?? '');
    const m = /^([A-Za-z][A-Za-z0-9]*)[-_ ]\d+/.exec(ticket) || /^([A-Za-z]+)\d+$/.exec(ticket);
    if (m) base = m[1].toUpperCase();
  }
  // The page's "project names" setting can show several filed names under one name.
  return aliases.get(base) ?? base;
}

const NO_ALIASES = new Map();
const ALIAS_LIMIT = { name: 80, count: 200 };
const isPlainMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const aliasText = (v) => (typeof v === 'string' && v.trim() && v.trim().length <= ALIAS_LIMIT.name ? v.trim() : '');

/**
 * The project names from the page's settings document, checked as the page checks them: a filed name to the
 * name it is shown under, each at most 80 characters, at most 200 of them, the first of two equal names kept.
 * Anyone the page is shared with for writing could have put anything there, so a value that does not fit is
 * left out, and a document of the wrong shape gives no names at all.
 */
export function cleanAliases(settings) {
  const out = new Map();
  if (!isPlainMap(settings) || !isPlainMap(settings.aliases)) return out;
  for (const k of Object.keys(settings.aliases)) {
    const name = aliasText(k), shown = aliasText(settings.aliases[k]);
    if (out.size < ALIAS_LIMIT.count && name && shown && !out.has(name)) out.set(name, shown);
  }
  return out;
}

// The levels of the page's database, loosest first. `self` is a level nobody holds, the owner included.
const LEVELS = ['view', 'interact', 'admin', 'owner', 'self'];
const SETTINGS_DOC = 'config/settings';
// The rules that can decide a level for the settings, nearest first. A level a rule leaves out comes from the
// next one, and with no rule at all the database lets everyone read and contributors write.
const SETTINGS_RULE_PATHS = [SETTINGS_DOC, 'config', ''];
const LEVEL_DEFAULT = { read: 'view', write: 'interact' };

/**
 * What to do with the rules of a page that already has a database, so that only the owner can change the
 * page's settings. `declaration` is what the page declares, as it was read.
 *
 * Who may read the settings is never changed: a stricter rule is the owner's choice, and posting must not undo
 * it. Only a write level looser than `owner` is changed, and the rule that does it names the read level that
 * applied before. Rules that are not understood are left alone: a guess here could open the settings.
 *
 * Returns `action`: "none" (leave the rules), "tighten" (declare `rules` in place of the old ones) or "unknown"
 * (leave the rules, and say why: `reason`). `was` and `now` are who could, and can, read and write the settings.
 */
export function settingsRule(declaration) {
  const unknown = (reason) => ({ action: 'unknown', reason });
  const caps = isPlainMap(declaration) && isPlainMap(declaration.capabilities) ? declaration.capabilities : declaration;
  if (!isPlainMap(caps) || !isPlainMap(caps.db)) return unknown('The declaration holds no database.');
  const rules = caps.db.rules ?? [];
  if (!Array.isArray(rules)) return unknown('The rules of the database are not a list.');
  const at = new Map();
  // A reason names a rule by its place in the list, never by its text: others may have written the rules.
  const plain = (s) => /^[A-Za-z0-9_-]+$/.test(s ?? '');
  const pattern = (s) => /^\{[A-Za-z0-9_-]+\}$/.test(s ?? '');
  for (const [i, r] of rules.entries()) {
    const nth = `Rule ${i + 1} of the database`;
    if (!isPlainMap(r) || typeof r.path !== 'string') return unknown(`${nth} has no path.`);
    for (const k of ['read', 'write']) if (r[k] !== undefined && !LEVELS.includes(r[k])) return unknown(`${nth} names a level that is not known.`);
    if (SETTINGS_RULE_PATHS.includes(r.path)) {
      if (at.has(r.path)) return unknown(`${nth} has the same path as a rule before it.`);
      at.set(r.path, r);
      continue;
    }
    // Any other rule is passed over only when it plainly cannot reach the settings. Its path is taken as it is
    // written, with nothing tidied first, since the database may read an odd path in a way this would not:
    // - another collection: a first part in plain letters that is not "config", then plain parts or {names};
    // - under "config": plain parts only, and either another document or a path longer than the document's.
    // Everything else is not understood: an empty part, "..", a space, a letter case or a character this does
    // not expect, or a pattern of any kind where "config" or "settings" would stand.
    const parts = r.path.split('/');
    const [first, second] = parts;
    const config = plain(first) && first.toLowerCase() === 'config';
    const elsewhere = plain(first) && !config && parts.slice(1).every((s) => plain(s) || pattern(s));
    const underConfig = config && parts.length >= 2 && parts.every(plain) && (parts.length > 2 || second.toLowerCase() !== 'settings');
    if (!(elsewhere || underConfig)) return unknown(`${nth} may apply to the settings, and is not one this can work out.`);
  }
  const level = (k) => { for (const p of SETTINGS_RULE_PATHS) { const v = at.get(p)?.[k]; if (v !== undefined) return v; } return LEVEL_DEFAULT[k]; };
  const rank = (l) => LEVELS.indexOf(l);
  const was = { read: level('read'), write: level('write') };
  if (rank(was.write) >= rank('owner')) return { action: 'none', was };
  // The database refuses a write level below the read level, so this cannot be declared. Nothing is guessed.
  if (rank(was.read) > rank('owner')) return unknown('Nobody may read the settings, yet others may write them.');
  const rule = { path: SETTINGS_DOC, read: was.read, write: 'owner' };
  const next = at.has(SETTINGS_DOC) ? rules.map((r) => (r.path === SETTINGS_DOC ? rule : r)) : [...rules, rule];
  return { action: 'tighten', was, now: { read: rule.read, write: rule.write }, rules: next };
}

const STANDUP = { entries: 40, titleChars: 120, fixChars: 200 };

const shiftDay = (label, n) => { const d = realDate(label); return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };

const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
/** An entry cut to what a standup line needs. */
function standupLine(e, aliases) {
  const o = { date: e.date, ticket: e.ticket, project: projectOf(e, aliases), title: clip(e.title, STANDUP.titleChars), type: e.type };
  if (e.fix) o.fix = clip(e.fix, STANDUP.fixChars);
  return o;
}

/**
 * What a standup reports as done: the entries the page holds for the days since the last standup, optionally
 * for one project. The range ends the day before `today`. It starts on `since` when one is given, else on the
 * last of the person's standup `days` before today (work done after that standup was not reported in it),
 * else it is the last day before today that has entries. Entries are read as the page reads them, so a later
 * line for the same work replaces the earlier one. Each is cut to what a standup line needs.
 *
 * `queued` holds the entries approved for the page but still queued on this machine. Those for the same range
 * and project are given as `pending`. They are chosen here, from the whole queue, so that one project's
 * standup never holds another's work. `aliases` are the page's project names: a project is asked for, and
 * shown, by the name the page shows it under.
 */
export function standupFrom(html, today, project, { since = null, days = null, aliases = NO_ALIASES, queued = [] } = {}) {
  const lines = dataLines(html);
  if (lines === null) throw new Error('This page has no Work Log data block');
  const byKey = new Map();
  let unreadable = 0;
  for (const l of lines) {
    if (l.note) continue;
    let e;
    // A line posted by an earlier version was never redacted, so it passes today's rules as it is read.
    try { e = redactEntry(JSON.parse(l.text.replace(/,$/, ''))).entry; } catch { unreadable++; continue; }
    // Keyed by the entry as filed, so that #12 in two repositories shown under one name stays two entries.
    byKey.set(entryKey(e), e);
  }
  const want = project ? project.toLowerCase() : null;
  const mine = (e) => !want || projectOf(e, aliases).toLowerCase() === want;
  const before = [...byKey.values()].filter((e) => e.date < today && mine(e));
  const lastDay = before.reduce((latest, e) => (latest === null || e.date > latest ? e.date : latest), null);
  let from = lastDay, to = lastDay, basis = 'last-logged-day';
  if (since || (days && days.length)) {
    to = shiftDay(today, -1);
    if (since) { from = since; basis = 'since'; }
    else {
      from = to;
      for (let i = 0; i < 7 && !days.includes(realDate(from).getDay()); i++) from = shiftDay(from, -1);
      basis = 'standup-days';
    }
  }
  // The page keeps entries in the order they were posted. A standup reads them day by day.
  const day = before.filter((e) => from !== null && e.date >= from).sort(byDate).map((e) => standupLine(e, aliases));
  const out = { today, from, to, basis, lastDay, project: project || null, entries: day.slice(0, STANDUP.entries) };
  if (want) {
    // Every filed name shown under the project asked for, so that sessions, branches and notes, which know only
    // their repository, can be matched to it. The name itself counts too, unless the page shows it under another.
    const repos = new Set();
    for (const [name, shown] of aliases) if (shown.toLowerCase() === want) repos.add(name);
    for (const e of [...byKey.values(), ...queued]) if (mine(e)) repos.add(projectOf(e));
    if (![...aliases].some(([name, shown]) => name.toLowerCase() === want && shown.toLowerCase() !== want)) repos.add(project);
    out.repos = [...repos].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0)).slice(0, ALIAS_LIMIT.count).map((name) => clip(name, ALIAS_LIMIT.name));
  }
  // A name that matches nothing on the whole page, in the queue or among the page's names is a typing mistake,
  // or not a project at all.
  const all = [...byKey.values(), ...queued];
  if (want && !all.some(mine) && ![...aliases.values()].some((shown) => shown.toLowerCase() === want)) {
    const count = new Map();
    for (const e of all) { const p = projectOf(e, aliases); count.set(p, (count.get(p) || 0) + 1); }
    out.unknownProject = true;
    out.projects = [...count.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 20).map(([name]) => clip(name, 80));
  }
  if (day.length > STANDUP.entries) out.entryCount = day.length;
  if (unreadable) out.unreadableLines = unreadable;
  const pending = queued.filter((e) => e.date < today && (from === null || e.date >= from) && mine(e));
  if (pending.length) out.pending = pending.sort(byDate).slice(0, STANDUP.entries).map((e) => standupLine(e, aliases));
  return out;
}

/**
 * Put the entries of an existing Work Log page onto the bundled template.
 *
 * A corrected entry was posted as one more line. The page shows the later line of the same work and hides the
 * earlier one, which stayed in the HTML every viewer gets. Here the earlier line is taken out: the later one
 * stands in its place, as the page showed it. Every entry also passes today's redaction, since a line posted by
 * an earlier version never did. Entries are redacted first and compared after, so that a second run on the
 * page built here finds nothing more to take out. A line that cannot be read is never dropped: it is kept as a
 * note, redacted as text.
 */
export function rebuildPage(oldHtml, templateHtml) {
  const lines = dataLines(oldHtml);
  if (lines === null) throw new Error('This page has no Work Log data block');
  if (templateHtml.split(MARKER).length !== 2) throw new Error('The bundled template is damaged: its marker is missing');
  // One item per line that is carried over: its text, and for an entry the line it came from and what was done to it.
  const kept = [], unreadable = [], superseded = [];
  const place = new Map();   // the same work (entryKey) -> where its line stands in `kept`
  const safe = (text) => text.replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/APPEND-NEW-ENTRIES-ABOVE/g, 'APPEND NEW ENTRIES ABOVE');
  // A line that could not be read is kept as a note. It is in the HTML every viewer gets and can hold what an
  // entry can, so it passes redaction as text. The line is JSON text, where a quote is written \" and a line
  // break \n: the rules would not know `password: \"...\"`, so they read a copy with the escapes written out,
  // and with anything that would break the line turned into a space. When nothing is hidden, the note keeps the
  // line exactly as it stood. When something is, the note keeps the copy, redacted. That is repeated until
  // nothing more is hidden, so that a second run on the page built here leaves the note as it is. Redaction
  // reads the first 4000 characters: a longer line is cut there, so that nothing unread is kept.
  // A browser reads a carriage return inside the block as a line break, so nothing of that kind is kept.
  const oneLine = (text) => text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ');
  const plainText = (text) => oneLine(text.replace(/\\(u[0-9a-fA-F]{4}|[^])/g, (m, c) => (c.length === 5 ? String.fromCharCode(parseInt(c.slice(1), 16)) : 'nrtbf'.includes(c) ? ' ' : c)));
  // The redacted copy of a text, or null when nothing in it is hidden. Text quoted inside text is escaped more
  // than once, so the escapes are written out level by level, and each level is read by the rules. When the
  // levels do not end, the copy is kept: what could not be read to the end is not kept as it stood.
  const hiddenCopy = (text) => {
    let plain = safe(text);
    for (let level = 0; level < 8; level++) {
      const next = plainText(plain), hidden = settle(next, REDACT_INPUT_CHARS);
      if (next.length > REDACT_INPUT_CHARS || hidden !== settle(next, REDACT_INPUT_CHARS, false)) return hidden;
      if (next === plain) return null;
      plain = next;
    }
    return settle(plain, REDACT_INPUT_CHARS);
  };
  const note = (l, text) => {
    let kept = oneLine(text), redacted = false;
    for (let pass = 0; pass < 4; pass++) {
      const hidden = hiddenCopy(kept);
      if (hidden === null) break;
      kept = hidden; redacted = true;
    }
    return { text: UNREADABLE_NOTE + safe(kept), n: l.n, redacted };
  };
  let notes = 0;
  for (const l of lines) {
    if (l.note) { kept.push(note(l, l.text.slice(UNREADABLE_NOTE.length))); notes++; continue; }
    let item = null;
    try {
      const was = JSON.parse(l.text.replace(/,$/, ''));
      const plain = cleanEntry(was), hidden = redactEntry(was);
      // An entry written by hand can be longer than a field allows, or hold line breaks. It is carried over in
      // the stored form, and the line is reported so that the person can look at what was cut.
      const cut = ENTRY_TEXT.some((f) => typeof was[f] === 'string' && was[f].trim() !== (plain[f] ?? ''));
      item = { text: pageLine(hidden.entry), n: l.n, key: entryKey(hidden.entry), cut, redacted: hidden.changed.length > 0 };
    } catch { item = null; }
    if (!item) {
      unreadable.push(l.n);
      // Kept as a note, with markup characters and the marker phrase neutralised, so the text is not lost.
      kept.push(note(l, l.text));
      continue;
    }
    const at = place.get(item.key);
    if (at === undefined) { place.set(item.key, kept.length); kept.push(item); }
    else { superseded.push(kept[at].n); kept[at] = item; }
  }
  const entries = kept.filter((k) => k.key !== undefined);
  const html = templateHtml.replace(MARKER, () => [...kept.map((k) => k.text), MARKER].join('\n'));
  return {
    html, linesIn: lines.length - notes, entries: entries.length, unreadable, superseded,
    redacted: kept.filter((k) => k.redacted).map((k) => k.n).sort((x, y) => x - y), changed: entries.filter((k) => k.cut).map((k) => k.n).sort((x, y) => x - y),
    notes, from: (TEMPLATE_VERSION.exec(oldHtml) || [])[1] || null, to: (TEMPLATE_VERSION.exec(templateHtml) || [])[1] || null,
  };
}

/**
 * An approved entry as it is posted or queued. Claude writes it with the whole session in view, so the texts
 * it wrote pass through redaction once more: this is the last step before they leave the machine. The project
 * and the ticket are left as they are, since entries are matched by them. Returns the entry and the names of
 * the texts redaction changed, so that the person can be shown what will be posted.
 */
const ENTRY_PROSE = ['title', 'problem', 'fix', 'why'];
export function redactEntry(obj) {
  cleanEntry(obj);   // refuses what is not an entry, in its own words
  const copy = { ...obj }, changed = [];
  for (const f of ENTRY_PROSE) {
    if (obj[f] === undefined || obj[f] === null) continue;
    // Redacted before the text is cut to its length, so that a cut never leaves half a secret no rule knows.
    copy[f] = settle(obj[f], TEXT_FIELDS[f]);
    // Only what redaction changed is reported: a long text that was merely cut is not shown for a second yes.
    if (copy[f] !== settle(obj[f], TEXT_FIELDS[f], false)) changed.push(f);
  }
  return { entry: cleanEntry(copy), changed };
}

/**
 * The entries of a file. With `hide`, as they are posted or queued: redacted, with `redacted` naming what was
 * changed, [{entry, fields}]. Without it, as they were written: to find queued entries exactly as they were shown.
 */
function readEntriesFile(file, hide = false) {
  let data;
  // The reason is given without the text of the file: an error from the JSON reader quotes the start of it.
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { fail(`Could not read ${file}.`); }
  try { data = JSON.parse(text); } catch { fail(`${file} is not valid JSON. It must hold a JSON array of entries.`); }
  const list = Array.isArray(data) ? data : [data];
  if (!list.length) fail(`${file} holds no entries`);
  const redacted = [];
  const out = list.map((e, i) => {
    try {
      if (!hide) return cleanEntry(e);
      const r = redactEntry(e);
      if (r.changed.length) redacted.push({ entry: i + 1, fields: r.changed });
      return r.entry;
    } catch (err) { return fail(`Entry ${i + 1} in ${file}: ${err.message}`); }
  });
  out.redacted = redacted;
  return out;
}

function pendingFile(dataDir) { return path.join(dataDir, 'pending.jsonl'); }

/**
 * Queued entries, redacted as they would be today: one queued by an earlier version was saved before redaction,
 * or under older rules. The file is not written here; every command that rewrites it stores what was read.
 * Lines that cannot be read are returned apart, as `damaged`, so that nothing is lost unseen.
 */
function readPending(dataDir) {
  const out = [];
  out.damaged = [];
  if (!dataDir) return out;
  let text;
  try { text = fs.readFileSync(pendingFile(dataDir), 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(redactEntry(JSON.parse(line)).entry); } catch { out.damaged.push(line); }
  }
  return out;
}

/** Move unreadable lines to a file of their own, where a person can still recover them. */
function setAsideDamaged(dataDir, damaged, name = 'pending-unreadable.txt') {
  if (!damaged.length) return 0;
  ensureDir(dataDir);
  appendPrivate(path.join(dataDir, name), damaged.join('\n') + '\n');
  return damaged.length;
}

/**
 * Remove from the queue the entries a run was shown and then posted or dropped. An entry is removed only when
 * it is still queued exactly as it was shown: one queued in the meantime, or a newer wording of one, stays.
 */
function dropQueued(dataDir, entries) {
  const done = new Set(entries.map((e) => JSON.stringify(e)));
  return withLock(dataDir, () => {
    const queued = readPending(dataDir);
    const keep = queued.filter((e) => !done.has(JSON.stringify(e)));
    const aside = setAsideDamaged(dataDir, queued.damaged);
    if (keep.length) replacePrivate(pendingFile(dataDir), keep.map((e) => JSON.stringify(e)).join('\n') + '\n');
    else { try { fs.rmSync(pendingFile(dataDir)); } catch { /* nothing queued */ } }
    return { dropped: queued.length - keep.length, count: keep.length, aside };
  });
}

/** Empty the queue. Lines that could not be read are set aside first. */
function clearQueue(dataDir) {
  if (!dataDir) fail('--queue-clear needs --data-dir');
  return withLock(dataDir, () => {
    const aside = setAsideDamaged(dataDir, readPending(dataDir).damaged);
    try { fs.rmSync(pendingFile(dataDir)); } catch { /* nothing queued */ }
    return aside;
  });
}

function queueEntries(dataDir, entries) {
  if (!dataDir) fail('--queue-entries needs --data-dir');
  return withLock(dataDir, () => {
    // The same date and ticket is the same work: the later wording replaces the queued one, as it does on the page.
    const queued = readPending(dataDir);
    const byKey = new Map();
    for (const e of [...queued, ...entries]) byKey.set(entryKey(e), e);
    const all = [...byKey.values()];
    const aside = setAsideDamaged(dataDir, queued.damaged);
    replacePrivate(pendingFile(dataDir), all.map((e) => JSON.stringify(e)).join('\n') + '\n');
    return { count: all.length, aside };
  });
}

/* ---------------------------------------------------------------- redaction */

const TRIVIAL_VALUE = /^["']?(?:true|false|null|none|undefined|yes|no|\d{1,6})["']?$/i;
// A bare value runs to the next space, so it can end in punctuation. Two or three characters are a word such as
// "it" or "is", not a secret.
function isTrivialValue(value) {
  const quoted = value.charAt(0) === '"' || value.charAt(0) === "'";
  const core = quoted ? value : value.replace(/[,;.:)\]}]+$/, '');
  return TRIVIAL_VALUE.test(core) || (!quoted && core.length < 4);
}
const looksLikeToken = (v) => /\d/.test(v) || (/[a-z]/.test(v) && /[A-Z]/.test(v)) || v.length >= 24;
/** A value as it was written after a key, without its quotes and the punctuation that ends a sentence. */
const bareValue = (v) => v.replace(/^["']|["',;.:)\]}]+$/g, '');
const hideToken = (m, key, value) => { const v = bareValue(value); return (/\d/.test(v) && v.length >= 8) || (v.length >= 24 && !/\s/.test(v)) ? key + '[redacted]' : m; };

// Runs of token-like characters. A run is hidden only when one unbroken piece of it
// looks random, so file paths and branch names survive.
function hideIfRandom(run) {
  for (const piece of run.split(/[/_.=-]+/)) {
    if (piece.length >= 24 && /\d/.test(piece) && /[a-z]/.test(piece) && /[A-Z]/.test(piece)) return '[redacted]';
  }
  return run;
}

const SECRET_WORDS = ['password', 'passwd', 'passphrase', 'pass', 'pwd', 'secret', 'token', 'apikey', 'api_key', 'api-key', 'accesskey', 'access_key', 'access-key', 'privatekey', 'private_key', 'private-key', 'clientsecret', 'client_secret', 'client-secret'];

// "accessToken", "DB_PASSWORD" and "token" name a secret. "tokens", "tokenizer" and "secretary" do not:
// there the word runs on in lower case.
function isSecretKey(key) {
  const lower = key.toLowerCase();
  for (const word of SECRET_WORDS) {
    for (let i = lower.indexOf(word); i >= 0; i = lower.indexOf(word, i + 1)) {
      const next = key.charAt(i + word.length);
      if (next >= 'a' && next <= 'z') continue;
      // "pass" is a common ending: DB_PASS and dbPass name a secret, bypass and compass do not.
      if (word === 'pass' && i > 0) {
        const before = key.charAt(i - 1), first = key.charAt(i);
        if (before >= 'a' && before <= 'z' && first === 'p') continue;
      }
      return true;
    }
  }
  return false;
}

const SECRET_RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g, '[redacted key]'],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  [/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}/g, '[redacted]'],
  [/\bwhsec_[A-Za-z0-9]{16,}/g, '[redacted]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[redacted]'],
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  [/\bnpm_[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\bdckr_pat_[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  [/\bhf_[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[redacted]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[redacted]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, '[redacted]'],
  // user:password@host, where the password may itself contain @
  [/\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/:@]+:[^\s/]*@/gi, '$1[redacted]@'],
  // a bare token in front of the host name of a web address
  [/\b(https?:\/\/)[^\s/:@]{16,}@/gi, '$1[redacted]@'],
  // With a scheme word the next word is the credential. Without one, only a value that looks like a token is
  // hidden, so "the Authorization: header is missing" and "bearer authentication" stay readable.
  [/\b(authorization\s*[:=]\s*)((?:bearer|basic|token)\s+)?([^\s"',;]+)/gi, (m, head, scheme, value) => (scheme || looksLikeToken(value) ? head + (scheme || '') + '[redacted]' : m)],
  [/\b(bearer\s+)([A-Za-z0-9._~+/=-]{12,})/gi, (m, head, value) => (looksLikeToken(value) ? head + '[redacted]' : m)],
  // command-line flags: --password x, --token=x, -p for the mysql tools, curl -u user:pass
  [/(\s--?(?:password|passwd|passphrase|pass|pwd|token|secret|api-?key|access-?key|client-?secret)(?:=|\s+))("[^"]*"|'[^']*'|\S+)/gi, '$1[redacted]'],
  [/(\bmysql(?:dump|admin|import)?\b[^|;&\n]{0,200}?\s-p)(\S+)/g, '$1[redacted]'],
  [/(\b(?:docker\s+login|sshpass)\b[^|;&\n]{0,200}?\s-p\s*)("[^"]*"|'[^']*'|\S+)/g, '$1[redacted]'],
  // -u user:password, but not -u 1000:1000, which is a user and group id
  [/(\s(?:-u|--user)\s+)(?!\d+:\d+(?:\s|$))("[^"\s]*:[^"]*"|'[^'\s]*:[^']*'|[^\s:"']+:\S+)/g, '$1[redacted]'],
  // key = value and key: value, including camelCase and UPPER_CASE keys. Bounded, so it stays fast on any input.
  [/((?:^|[^A-Za-z0-9_.-])[A-Za-z0-9_.-]{0,40}?(?:password|passwd|pass|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)[A-Za-z0-9_.-]{0,40}["']?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s"']+)/gi,
    (m, key, value) => (isTrivialValue(value) || !isSecretKey(key) ? m : key + '[redacted]')],
  // A passphrase is often several words, and the rule above looks at the first only: it hides that word, or leaves
  // it when it is short or reads like "none". So what follows a passphrase label is hidden here to the end of the
  // line, whatever its first word is: a full stop, a comma, a quote or a bracket can be part of the phrase, and
  // nothing says where it ends. One trivial word standing alone is kept, as above. ":=" and "=>" set a value as
  // "=" does. "passphrase == x" compares two values, and is left alone.
  [/(passphrase["']?\s*(?::=|=>|[:=](?!=))\s*)([^\n]+)/gi,
    (m, key, value) => { const v = value.trim(); return /\s/.test(v) || !isTrivialValue(v) ? key + '[redacted]' : m; }],
  // A secret written in a sentence: "the password is hunter22". Only a value that looks like a token is hidden,
  // so "the password is wrong" and "the token was expired" stay readable.
  [/\b((?:password|passphrase|passwd|token|secret|api[ _-]?key|access[ _-]?key)\s+(?:is|was|are|were)\s+)(["'`]?)([^\s"'`,;]{6,})/gi,
    (m, head, quote, value) => (looksLikeToken(value.replace(/[.)\]}]+$/, '')) ? head + quote + '[redacted]' : m)],
  // "credentials" and names such as ENCRYPTION_KEY are ordinary words as often as they name a secret
  // ("invalid credentials: check the login", PRIMARY_KEY=order_id), so only a value of 8 characters or more that
  // holds a digit, or a very long one with no space in it, is hidden. The second rule is for names in capitals only: cache_key=user is not one.
  [/(credentials?["']?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s"']+)/gi, hideToken],
  [/(\b[A-Z][A-Z0-9_]{0,40}_KEY["']?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s"']+)/g, hideToken],
  [/\b[A-Fa-f0-9]{32,}\b/g, '[redacted]'],
  [/[A-Za-z0-9+/_=-]{40,}/g, hideIfRandom]
];

export function redact(text) {
  // Characters that cannot be seen are taken out first: one placed inside a token would hide it from every
  // rule here, and is dropped later anyway, which would put the token back together.
  let s = String(text ?? '').slice(0, REDACT_INPUT_CHARS).replace(INVISIBLE, '');
  // Run again until nothing changes: a rule can take the punctuation after a value another rule hid, and a text
  // that is redacted a second time, as an approved entry can be, must come out as it went in.
  for (let pass = 0; pass < 3; pass++) {
    const before = s;
    for (const [re, to] of SECRET_RULES) s = s.replace(re, to);
    if (s === before) break;
  }
  return s;
}

/**
 * Text as it is stored and shown: one line, redacted, cut to its length. A cut can leave text that reads
 * differently the next time (a space at the end, half of a marker, the start of a new match), so the steps are
 * repeated until the text stops changing. A queued entry is matched, and a note is named, by this text: settling
 * it again must give it back. With `hide` false the text is only joined and cut, to tell what redaction changed.
 */
const SETTLE_PASSES = 8;
export function settle(text, max, hide = true) {
  let s = String(text ?? '');
  for (let pass = 0; pass < SETTLE_PASSES; pass++) {
    const line = tidy(s), next = tidy(wholeChars(hide ? redact(line) : line, max));
    if (next === s) break;
    s = next;
  }
  return s;
}

/** Shorten without touching the text otherwise: names and paths must stay exactly as they are. */
const cut = (text, max) => (text.length > max ? text.slice(0, max) : text);

function clip(text, max) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
}

/* ---------------------------------------------------------------- notes */

// Work that leaves no commit, such as a call, a review or a deploy, is noted during the day with /shiplog:note and
// offered at the end of it. A note is short and a day holds a bounded number of them, so the digest stays small.
const NOTE = { chars: 500, perDay: 30, otherDays: 14 };

function notesFile(dataDir) { return path.join(dataDir, 'notes.jsonl'); }

function cleanNote(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || !realDate(obj.date)) throw new Error('not a note');
  // Redacted as it would be today, before the id is taken: a note saved by an earlier version was redacted under
  // older rules, and the id must not be a hash of a secret.
  const text = settle(obj.text ?? '', NOTE.chars);
  if (!text) throw new Error('not a note');
  const repo = typeof obj.repo === 'string' && tidy(obj.repo) ? wholeChars(tidy(obj.repo), TEXT_FIELDS.repo) : null;
  const note = { date: String(obj.date), time: /^\d\d:\d\d$/.test(obj.time) ? obj.time : '', text, repo };
  return { id: noteId(note), ...note };
}

/**
 * A note's id comes from what it says and when, so it is the same on every reading, and notes stored by an
 * earlier version have one too. Two notes that say the same at the same minute are one note.
 */
function noteId({ date, time, text, repo }) {
  return createHash('sha256').update(JSON.stringify([date, time, text, repo])).digest('hex').slice(0, 12);
}

/** Notes in the order they were written. Lines that cannot be read are returned apart, as `damaged`. */
function readNotes(dataDir) {
  const out = [];
  out.damaged = [];
  if (!dataDir) return out;
  let text;
  try { text = fs.readFileSync(notesFile(dataDir), 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(cleanNote(JSON.parse(line))); } catch { out.damaged.push(line); }
  }
  return out;
}

const dayNotes = (notes, label) => notes.filter((n) => n.date === label).map(({ id, time, text, repo }) => ({ id, time, text, repo }));

/** How many notes each other day still holds, oldest first, so that notes from a day never logged are not forgotten. */
function notesOtherDays(notes, label) {
  const count = new Map();
  // Notes written today are not left over: today's run has not happened yet.
  const today = ymd(new Date());
  for (const n of notes) if (n.date !== label && n.date !== today) count.set(n.date, (count.get(n.date) || 0) + 1);
  const days = [...count.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, n]) => ({ date, count: n }));
  return capList(days, NOTE.otherDays, 'days');
}

/**
 * Save a note for today. The text is read from a file that Claude's file tool wrote in the data folder, so it
 * never passes through a shell. Only a file directly in that folder is read, and it is removed once saved.
 * The project is the repository of the folder the command runs in, named as for sessions.
 */
function addNote(dataDir, file, useGit) {
  if (!dataDir) fail('--add-note needs --data-dir');
  let real, here, there;
  try {
    real = fs.realpathSync(file);
    here = fs.statSync(path.dirname(real), { bigint: true });
    there = fs.statSync(dataDir, { bigint: true });
  } catch (e) { fail(`Could not read the note: ${e.message}`); }
  // The file is read and then removed, so it can only be this run's draft: never the settings, the queue, the
  // notes or the draft of another run. The folder is compared by identity on disk, as a name can be spelled in
  // more than one way.
  if (here.dev !== there.dev || here.ino !== there.ino) fail(`The note must be a draft in the data folder ${dataDir}. Nothing was saved.`);
  workFileId(real, 'note-draft', '--add-note');
  let raw;
  try { raw = fs.readFileSync(real, 'utf8').slice(0, REDACT_INPUT_CHARS); } catch (e) { fail(`Could not read the note: ${e.message}`); }
  // Joined into one line before it is redacted, as it is when it is read back: the id given here is the id listed.
  const text = settle(raw, NOTE.chars);
  // A note that is refused is not left behind in its draft either: the draft holds the text before redaction.
  const refuse = (message) => { try { fs.rmSync(real); } catch { /* already gone */ } fail(message); };
  if (!text) refuse('The note is empty. Nothing was saved.');
  const now = new Date();
  const date = ymd(now);
  let repo = null;
  if (useGit) {
    let cwd = null;
    try { cwd = process.cwd(); } catch { /* the folder was removed */ }
    const info = cwd ? repoRoot(cwd) : {};
    if (info.root) repo = remoteName(info.root) || projectName(path.basename(info.root));
  }
  const note = { date, time: hm(now), text, repo };
  // Counted and added in one step, so that a run clearing the day's notes at the same moment cannot lose it.
  const today = withLock(dataDir, () => {
    const count = readNotes(dataDir).filter((n) => n.date === date).length;
    if (count >= NOTE.perDay) refuse(`${date} already has ${NOTE.perDay} notes, the most a day holds. Nothing was saved, and the draft was removed.`);
    // A write cut short can leave the file ending in half a line. The new note starts on a line of its own, so
    // only the broken line is unreadable.
    appendPrivate(notesFile(dataDir), (endsMidLine(notesFile(dataDir)) ? '\n' : '') + JSON.stringify(note) + '\n');
    return count;
  });
  try { fs.rmSync(real); } catch { /* the note is saved either way */ }
  const out = { ok: true, id: noteId(note), ...note, notesThatDay: today + 1 };
  if (tidy(redact(tidy(raw))).length > NOTE.chars) out.shortened = true;
  // Redaction also catches ordinary words now and then ("password: everyone was locked out"). The person is
  // told, so that a note that lost its meaning can be written again in other words.
  if (text !== settle(raw, NOTE.chars, false)) out.redacted = true;
  return out;
}

/** Whether a file ends without a line break. False when it is empty or missing. */
function endsMidLine(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (!size) return false;
    const last = Buffer.alloc(1);
    fs.readSync(fd, last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } catch { return false; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

/**
 * Remove one day's notes, after they were posted, queued or dropped. With `ids`, only those notes: the ones a
 * run was shown. A note written while its draft was on screen stays and is offered next time, and clearing
 * the same ids again removes nothing. Unreadable lines are set aside, not lost.
 */
function clearNotes(dataDir, label, ids) {
  if (!dataDir) fail('--clear-notes needs --data-dir');
  return withLock(dataDir, () => {
    const notes = readNotes(dataDir);
    const keep = notes.filter((n) => n.date !== label || (ids && !ids.has(n.id)));
    const aside = setAsideDamaged(dataDir, notes.damaged, 'notes-unreadable.txt');
    const file = notesFile(dataDir);
    if (keep.length) replacePrivate(file, keep.map((n) => JSON.stringify(n)).join('\n') + '\n');
    else { try { fs.rmSync(file); } catch { /* there were no notes */ } }
    const out = { ok: true, date: label, cleared: notes.length - keep.length, remaining: keep.length };
    const leftThatDay = keep.filter((n) => n.date === label).length;
    if (leftThatDay) out.leftThatDay = leftThatDay;
    if (aside) out.unreadableNoteLines = aside;
    return out;
  });
}

/* ---------------------------------------------------------------- ticket ids */

const NOT_TICKET_PREFIX = new Set([
  'FEATURE', 'FEAT', 'FIX', 'BUGFIX', 'BUG', 'HOTFIX', 'RELEASE', 'REL', 'VERSION', 'VER',
  'SPRINT', 'ISSUE', 'PR', 'MR', 'PATCH', 'TASK', 'CHORE', 'REFACTOR', 'TEST', 'TESTS', 'DOCS',
  'WIP', 'TMP', 'TEMP', 'DEV', 'STAGE', 'STAGING', 'PROD', 'UTF', 'ISO', 'SHA', 'MD', 'ES',
  'NODE', 'VUE', 'PHP', 'PYTHON', 'JAVA', 'NET', 'HTTP', 'HTTPS', 'IPV', 'COVID',
  'OAUTH', 'OAUTH2', 'LOG4J', 'PY3', 'PY2', 'GPT', 'CLAUDE', 'ES6', 'ES5', 'HTML5', 'CSS3', 'WEB3',
  'BASE64', 'SHA256', 'MD5', 'UTF8', 'ISO8601', 'RFC', 'CVE', 'PHP7', 'PHP8', 'NODE18', 'NODE20', 'NODE22',
  'ANGULAR', 'REACT', 'NEXT', 'LARAVEL', 'DJANGO', 'RAILS', 'TYPESCRIPT', 'WEBPACK', 'VITE', 'ESLINT'
]);
const BOT_BRANCH = /^(?:dependabot|renovate|snyk|greenkeeper)[/-]/i;

// A real project key has at least two letters and is not a common branch word: V2-1 and FIX-3 are not tickets.
function plausible(id) {
  const prefix = id.split('-')[0];
  return (prefix.match(/[A-Z]/g) || []).length >= 2 && !NOT_TICKET_PREFIX.has(prefix);
}

/**
 * The ticket a branch name points to: { ticket, guess }. `guess` is true when the name only looks like a
 * ticket (fix/404-page, tailwind-4-upgrade) and a person should confirm it.
 */
export function ticketInfo(branch, customPattern) {
  const none = { ticket: null, guess: false };
  if (!branch) return none;
  if (customPattern) {
    let re;
    try { re = new RegExp(customPattern, 'i'); } catch { return none; }
    const m = re.exec(branch);
    return m ? { ticket: String(m[1] || m[0]).toUpperCase(), guess: false } : none;
  }
  if (BOT_BRANCH.test(branch)) return none;
  // An id is letters, a dash, digits, and is not the start of a version number such as lodash-4.17.21.
  const tail = '(?![A-Za-z0-9])(?!\\.\\d)';
  const strict = new RegExp('(?:^|[^A-Za-z0-9])([A-Z][A-Z0-9]{1,14}-\\d{1,7})' + tail).exec(branch);
  if (strict && plausible(strict[1])) return { ticket: strict[1], guess: false };
  const year = /^(?:19|20)\d\d$/;
  // A number right after a word that means "issue" is an issue number.
  const named = /(?:^|[/_-])(?:issues?|gh|ticket|pr|mr)[/_#-]?#?(\d{1,6})(?![\d.A-Za-z])|#(\d{1,6})(?![\d.A-Za-z])/i.exec(branch);
  if (named && !year.test(named[1] || named[2])) return { ticket: '#' + (named[1] || named[2]), guess: false };
  // Everything below is a guess: lower-case ids (tailwind-4), and bare numbers (fix/404-page, 486-part-page).
  const loose = new RegExp('(?:^|[^A-Za-z0-9])([A-Za-z][A-Za-z0-9]{1,14}-\\d{1,7})' + tail, 'g');
  let m;
  while ((m = loose.exec(branch))) {
    const id = m[1].toUpperCase();
    if (plausible(id) && !/^(?:fix|bug|bugfix|hotfix|feature|feat|task)$/i.test(id.split('-')[0])) return { ticket: id, guess: true };
    loose.lastIndex = m.index + 1;
  }
  const keyed = /(?:^|[/_-])(?:bug|bugfix|task|fix|hotfix|feature|feat)[/_-](\d{1,6})(?![\d.A-Za-z])/i.exec(branch);
  if (keyed && !year.test(keyed[1])) return { ticket: '#' + keyed[1], guess: true };
  const leading = /(?:^|\/)(\d{2,6})[-_](?=[A-Za-z])/.exec(branch);
  if (leading && !year.test(leading[1])) return { ticket: '#' + leading[1], guess: true };
  return none;
}

export function ticketFrom(branch, customPattern) {
  return ticketInfo(branch, customPattern).ticket;
}

/* ---------------------------------------------------------------- session files */

function listSessionFiles(root, sinceMs) {
  const files = [];
  const walk = (dir, depth) => {
    let items;
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const full = path.join(dir, it.name);
      if (it.isDirectory()) {
        if (depth < 4 && it.name !== 'tool-results') walk(full, depth + 1);
      } else if (it.isFile() && it.name.endsWith('.jsonl')) {
        let st;
        try { st = fs.statSync(full); } catch { continue; }
        if (st.mtimeMs >= sinceMs) files.push(full);
      }
    }
  };
  walk(root, 0);
  return files.sort();
}

/** The working folder recorded in a session file, read from its first lines. */
async function folderOf(file) {
  const input = fs.createReadStream(file, { encoding: 'utf8', end: 512 * 1024 });
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  let seen = 0, found = '';
  try {
    for await (const line of rl) {
      if (++seen > 200) break;
      if (!line.includes('"cwd"')) continue;
      try {
        const o = JSON.parse(line);
        if (o && typeof o.cwd === 'string' && o.cwd) { found = o.cwd; break; }
      } catch { /* a cut or unreadable line */ }
    }
  } catch { /* unreadable file */ } finally { rl.close(); input.destroy(); }
  return found;
}

/**
 * The repositories under the repoRoots setting: each folder itself when it is a repository, and every folder
 * directly inside it that is one. One level only. A folder is a repository when it holds .git, so a folder
 * that merely sits inside some other repository, such as a home folder kept in git, is not taken for one.
 */
function configuredRepos(text, warnings) {
  const found = [];
  const isRepo = (dir) => { try { return fs.existsSync(path.join(dir, '.git')); } catch { return false; } };
  for (const folder of String(text ?? '').split(',').map((p) => p.trim()).filter(Boolean)) {
    let st;
    try { st = fs.statSync(folder); } catch { warnings.push(`repoRoots: ${cut(folder, 200)} no longer exists, so it was not looked at.`); continue; }
    if (!st.isDirectory()) { warnings.push(`repoRoots: ${cut(folder, 200)} is not a folder, so it was not looked at.`); continue; }
    if (isRepo(folder)) found.push(folder);
    let kids = [];
    try { kids = fs.readdirSync(folder, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); }
    catch { warnings.push(`repoRoots: the folders in ${cut(folder, 200)} could not be listed.`); }
    for (const k of kids) if (isRepo(path.join(folder, k))) found.push(path.join(folder, k));
  }
  return [...new Set(found)];
}

/** Working folders of projects with a session since `sinceMs`, most recent first. One session file is opened per project. */
async function recentFolders(root, sinceMs, warnings) {
  let dirs;
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return []; }
  const newest = [];
  for (const d of dirs) {
    const dir = path.join(root, d.name);
    let best = null;
    let items;
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const it of items) {
      if (!it.isFile() || !it.name.endsWith('.jsonl')) continue;
      let st;
      try { st = fs.statSync(path.join(dir, it.name)); } catch { continue; }
      if (st.mtimeMs >= sinceMs && (!best || st.mtimeMs > best.mtimeMs)) best = { file: path.join(dir, it.name), mtimeMs: st.mtimeMs };
    }
    if (best) newest.push(best);
  }
  newest.sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (newest.length > OUTSIDE.folders) warnings.push(`${newest.length} projects had a session in the last ${OUTSIDE.days} days. Commits outside sessions were looked for in the ${OUTSIDE.folders} used most recently only.`);
  const folders = [];
  for (const n of newest.slice(0, OUTSIDE.folders)) {
    const cwd = await folderOf(n.file);
    if (cwd && !folders.includes(cwd)) folders.push(cwd);
  }
  return folders;
}

const NOISE_PREFIX = /^\s*(?:<(?:command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|system-reminder|task-notification|bash-input|bash-stdout|bash-stderr|user-prompt-submit-hook)\b|Caveat:|\[Request interrupted|This session is being continued from a previous conversation|Base directory for this skill:)/i;
// One of this plugin's own commands. What Claude says in answer is about the log, not about the work.
// Only a message that begins with the command counts: a summary that merely quotes one does not.
const OWN_COMMAND = /^\s*(?:<command-message>[^<]{0,200}<\/command-message>\s*)?<command-name>\/?shiplog:[a-z-]+<\/command-name>/;
// Any slash command, ours or another one. A command that is not ours is the user asking for something again.
const ANY_COMMAND = /^\s*(?:<command-message>[^<]{0,200}<\/command-message>\s*)?<command-name>/;

/** The text of a message as it was stored, whatever it holds. */
function rawText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n');
}

function humanText(content) {
  let text = '';
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    if (content.some((c) => c && c.type === 'tool_result')) return '';
    text = content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n');
  }
  text = text.slice(0, 200000).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ').trim();
  if (!text || NOISE_PREFIX.test(text)) return '';
  return text;
}

const GIT_CMD = /(?:^|[\s;&|(])(?:git\s+(?:-C\s+\S+\s+)?(?:commit|push|merge|rebase|cherry-pick|tag|revert)\b|gh\s+pr\s+(?:create|merge|ready)\b|glab\s+mr\s+(?:create|merge)\b)/;
/**
 * The git operations a shell command runs, each once, and nothing it runs them with: `git push`, `gh pr create`.
 * A command can hold a client's folder, a commit message or other text beside the operation, so none of it is kept.
 */
function gitOps(command) {
  const out = [];
  for (const m of command.matchAll(new RegExp(GIT_CMD.source, 'g'))) {
    const op = m[0].replace(/^[\s;&|(]/, '').replace(/\s+-C\s+\S+/, '').split(/\s+/).join(' ');
    if (!out.includes(op)) out.push(op);
  }
  return out;
}
const PUSH_CMD = /\bgit\s+(?:-C\s+\S+\s+)?push\b|\bgh\s+pr\s+(?:create|merge)\b|\bglab\s+mr\s+(?:create|merge)\b/;
const COMMIT_CMD = /\bgit\s+(?:-C\s+\S+\s+)?commit\b/;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

function newGroup(cwd, branch) {
  return { cwd, branch, sessions: new Set(), times: [], prompts: [], promptCount: 0, notes: [], files: new Set(), gitCommands: [] };
}

async function scanFile(file, day, utcDays, groups, stats, inspect, seen) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  let lastCwd = '', lastBranch = '';
  let lines = 0, isoLines = 0, usePrefilter = true;
  let hits = 0;
  // True from one of this plugin's commands until the user next asks for something.
  let ownTurn = false;
  const fallbackSession = path.basename(file, '.jsonl');
  // The day before is read too, but only to see whether one of this plugin's commands was still running at
  // midnight: a reply just after midnight to a command run just before it is not work either.
  const before = new Date(day.start.getTime() - 1).toISOString().slice(0, 10);
  const wanted = utcDays.includes(before) ? utcDays : [before, ...utcDays];
  const head = [];
  for await (const line of rl) {
    if (!line) continue;
    lines++;
    // Timestamps are expected as UTC ISO strings. The first lines decide: if none of them shows that form,
    // every line is read. They are held back until then, so that they are read either way.
    if (lines <= 25) {
      if (line.includes('"timestamp":"')) isoLines++;
      head.push(line);
      if (lines < 25) continue;
      if (isoLines === 0) usePrefilter = false;
      for (const l of head.splice(0)) handle(l);
      continue;
    }
    handle(line);
  }
  if (head.length) {
    if (isoLines === 0) usePrefilter = false;
    for (const l of head.splice(0)) handle(l);
  }
  if (lines && !hits && isoLines === 0) stats.oddFiles++;

  function handle(line) {
    if (usePrefilter && !wanted.some((d) => line.includes(d))) return;
    let o;
    try { o = JSON.parse(line); } catch { stats.badLines++; return; }
    if (!o || typeof o !== 'object') return;

    if (typeof o.cwd === 'string' && o.cwd) lastCwd = o.cwd;
    if (typeof o.gitBranch === 'string') lastBranch = o.gitBranch;
    if (o.timestamp === undefined) { stats.noTimestamp++; return; }
    const ts = toDate(o.timestamp);
    if (!ts) { stats.badTimestamp++; return; }
    if (typeof o.timestamp !== 'string') stats.oddTimestamp++;
    const user = o.type === 'user' && o.isSidechain !== true && o.isMeta !== true && o.isCompactSummary !== true;
    if (ts < day.start) {
      if (user) ownTurn = turnState(ownTurn, o.message && o.message.content);
      return;
    }
    if (ts >= day.end) return;
    if (typeof o.uuid === 'string') {
      if (seen.has(o.uuid)) return;   // the same message copied into a resumed session
      seen.add(o.uuid);
    }

    hits++;
    stats.entries++;
    if (typeof o.gitBranch === 'string') stats.withBranch++;

    if (inspect) {
      const kind = String(o.type);
      const rec = (inspect.types[kind] ||= { count: 0, fields: new Set() });
      rec.count++;
      Object.keys(o).forEach((k) => rec.fields.add(k));
      const content = o.message && o.message.content;
      if (Array.isArray(content)) {
        for (const c of content) {
          if (!c || typeof c !== 'object') continue;
          inspect.blocks[c.type] = (inspect.blocks[c.type] || 0) + 1;
          if (c.type === 'tool_use') inspect.tools[c.name] = (inspect.tools[c.name] || 0) + 1;
        }
      }
      return;
    }

    if (o.type !== 'user' && o.type !== 'assistant') { stats.otherTypes++; return; }
    const side = o.isSidechain === true;
    const content = o.message && o.message.content;

    // One of this plugin's own commands starts a turn that is about the log, and the next thing the user asks
    // for ends it. Nothing in between is work: it adds no folder, no time, no prompt and no note to the day.
    if (user) ownTurn = turnState(ownTurn, content);
    if (ownTurn) { stats.own++; return; }

    const cwd = (typeof o.cwd === 'string' && o.cwd) || lastCwd;
    if (!cwd) { stats.noCwd++; return; }
    const branch = typeof o.gitBranch === 'string' ? o.gitBranch : lastBranch;
    const key = cwd + '\u0000' + branch;
    let g = groups.get(key);
    if (!g) { g = newGroup(cwd, branch); groups.set(key, g); }
    g.sessions.add(o.sessionId || fallbackSession);
    const t = ts.getTime();
    g.times.push(t);

    if (o.type === 'user') {
      stats.userEntries++;
      if (content === undefined) stats.noContent++;
      if (side || o.isMeta === true || o.isCompactSummary === true) return;
      const text = humanText(content);
      if (!text) return;
      stats.prompts++;
      g.promptCount++;
      g.prompts.push({ t, text: clip(redact(text), LIMITS.promptChars) });
      if (g.prompts.length > 400) g.prompts.splice(200, 100);   // keep the start and the end of a very long day
    } else {
      stats.assistantEntries++;
      if (!Array.isArray(content)) return;
      for (const c of content) {
        if (!c || typeof c !== 'object') continue;
        if (c.type === 'text' && !side && typeof c.text === 'string' && c.text.trim().length > 40) {
          g.notes.push({ t, text: clip(redact(c.text), LIMITS.noteChars) });
          if (g.notes.length > 40) g.notes.splice(0, 20);
        } else if (c.type === 'tool_use' && c.input && typeof c.input === 'object') {
          stats.toolUses++;
          const ops = c.name === 'Bash' && typeof c.input.command === 'string' ? gitOps(c.input.command.slice(0, 2000)) : [];
          if (ops.length) {
            for (const op of ops) if (g.gitCommands.length < 60) g.gitCommands.push(op);
          } else if (EDIT_TOOLS.has(c.name)) {
            const p = c.input.file_path || c.input.notebook_path;
            if (typeof p === 'string' && p) g.files.add(p);
          }
        }
      }
    }

  }
}

/** Whether one of this plugin's turns is still running after this message from the user. */
function turnState(ownTurn, content) {
  const raw = rawText(content).slice(0, 2000);
  if (OWN_COMMAND.test(raw)) return true;
  if (ownTurn && (humanText(content) || ANY_COMMAND.test(raw))) return false;
  return ownTurn;
}

/* ---------------------------------------------------------------- git */

const gitState = { missing: false, timeouts: 0, reflogCut: false, redirected: [] };
// Settings a repository's own config could use to run a program during a read-only command are switched off.
// log.mailmap is off because a repository can point it at a file that never ends. safe.bareRepository stops git
// from adopting a folder that merely looks like a repository inside a checkout, config and all.
const GIT_SAFE = ['-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', '-c', 'core.pager=cat', '-c', 'protocol.ext.allow=never',
  '-c', 'log.mailmap=false', '-c', 'safe.bareRepository=explicit'];
// git is started from this script's own folder, never from the project: on Windows a program is looked for in
// the current folder before the PATH, and the project is not a place to run programs from. Every call names
// its repository with -C.
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
// A repository set up as a partial clone makes git fetch missing objects on demand, which would run the
// transport commands named in that repository's config. Fetching is switched off twice over: newer git obeys
// GIT_NO_LAZY_FETCH, and GIT_ALLOW_PROTOCOL with no real protocol in it stops every transport on older git.
// git is started with only the variables it needs to find itself, the home folder and its own config.
// Nothing else from the shell, such as an access token kept in a variable, is handed to it.
const GIT_NEEDS = ['PATH', 'Path', 'PATHEXT', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramData',
  'SystemRoot', 'SYSTEMROOT', 'windir', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'XDG_CONFIG_HOME', 'GIT_EXEC_PATH', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM'];
const GIT_ENV = { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', LC_ALL: 'C', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' };
for (const name of GIT_NEEDS) if (process.env[name] !== undefined) GIT_ENV[name] = process.env[name];

function git(cwd, args) {
  if (gitState.missing) return null;
  try {
    return execFileSync('git', [...GIT_SAFE, '-C', cwd, ...args], {
      encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env: GIT_ENV, maxBuffer: 16 * 1024 * 1024, cwd: SCRIPT_DIR
    }).trimEnd();   // not a pattern: output can hold a very long run of spaces
  } catch (e) {
    if (e && e.code === 'ENOENT') gitState.missing = true;
    else if (e && (e.killed || e.code === 'ETIMEDOUT')) gitState.timeouts++;
    return null;   // a non-zero exit is an ordinary "no" answer
  }
}
const gitOk = (cwd, args) => git(cwd, args) !== null;

// Branch names come from session files. Anything that is not a plain branch name is not passed to git.
export function safeBranch(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 200 && name !== 'HEAD'
    // eslint-disable-next-line no-control-regex
    && !/^[-.]|[\u0000-\u0020~^:?*[\\\u007f]|\.\.|@\{|\/\/|\.lock$|\/$/.test(name);
}

/**
 * Whether `root` is `folder` or one of the folders above it. Folders are compared by identity on disk, not by
 * name, so links, letter case, short names and mapped drives cannot make one folder look like two.
 */
function holdsFolder(root, folder) {
  let target;
  try { target = fs.statSync(root, { bigint: true }); } catch { return true; }   // cannot tell: do not turn a repository away
  let dir = path.resolve(folder);
  for (let i = 0; i < 200; i++) {
    let st;
    try { st = fs.statSync(dir, { bigint: true }); } catch { return true; }
    if (st.dev === target.dev && st.ino === target.ino) return true;
    const up = path.dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
  return false;
}

const rootCache = new Map();
function repoRoot(cwd) {
  if (rootCache.has(cwd)) return rootCache.get(cwd);
  const info = { exists: fs.existsSync(cwd), root: null };
  if (info.exists) info.root = git(cwd, ['rev-parse', '--show-toplevel']);
  // A repository's config can name any folder as its working folder (core.worktree). One that does not hold
  // the session's folder is another project, and is not read in this one's name.
  if (info.root && !holdsFolder(info.root, cwd)) { gitState.redirected.push({ cwd, root: info.root }); info.root = null; }
  rootCache.set(cwd, info);
  return info;
}

/**
 * The repository's name as its host knows it: the last part of the address of its "origin" remote, or of its
 * only remote, such as Juniper for git@github.com:acme/Juniper.git. Only that name is kept: the
 * address itself can hold a user name or a token, and is never printed. Without a usable remote, null.
 */
const remoteNames = new Map();
function remoteName(root) {
  if (remoteNames.has(root)) return remoteNames.get(root);
  const urls = new Map();
  for (const line of (git(root, ['config', '--get-regexp', '^remote\\..*\\.url$']) || '').split('\n')) {
    const m = /^remote\.(.+)\.url\s+(.+)$/.exec(line);
    if (m) urls.set(m[1], m[2].trim());
  }
  const url = urls.get('origin') ?? (urls.size === 1 ? [...urls.values()][0] : null);
  let name = null;
  if (url) {
    const tail = url.replace(/[?#].*$/, '').split(/[/:\\]/).filter(Boolean).pop() || '';
    const bare = tail.endsWith('.git') ? tail.slice(0, -4) : tail;
    if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(bare)) name = projectName(bare);
  }
  remoteNames.set(root, name);
  return name;
}

const OWN_WORK = /^(commit(?: \((?:amend|initial|cherry-pick|revert)\))?|cherry-pick|revert): /;

/** Reflog of a ref, oldest first: [{hash, time, message}]. The reflog records what was done on this machine. */
const REFLOG_LINES = 3000;
function reflog(root, ref) {
  const raw = git(root, ['log', '-g', '--date=iso-strict', '--format=%H%x09%gd%x09%at%x09%gs', '-n', String(REFLOG_LINES), ref, '--']);
  if (raw === null) return null;
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    const [hash, selector, authored, ...rest] = line.split('\t');
    if (!/^[0-9a-f]{40,64}$/.test(hash)) continue;
    const m = /@\{([^}]+)\}$/.exec(selector || '');
    const time = m ? new Date(m[1]) : null;
    if (!time || Number.isNaN(time.getTime())) continue;
    // authored: when the commit was first written. It survives a rebase, a squash and a reworded message.
    out.push({ hash, time, authored: /^\d+$/.test(authored) ? Number(authored) : null, message: rest.join('\t') });
  }
  out.reverse();
  // Only the newest lines were read. If they do not reach back past the day, earlier work may be missing.
  out.cut = out.length >= REFLOG_LINES;
  return out;
}

/** Commits made today, taken from an oldest-first reflog. `onBranch(i)` says whether entry i counts. */
function ownCommits(entries, day, onBranch) {
  const picked = [];
  entries.forEach((e, i) => {
    // What was done after the day asked for has no say in it: an amend made today leaves yesterday's commit in yesterday.
    if (e.time >= day.end) return;
    const m = OWN_WORK.exec(e.message);
    if (!m || !onBranch(i)) return;
    // An amend replaces the commit made just before it.
    if (m[1] === 'commit (amend)' && picked.length && picked[picked.length - 1].index === i - 1) picked.pop();
    picked.push({ index: i, hash: e.hash, time: e.time, authored: e.authored, subject: e.message.slice(m[0].length) });
  });
  if (entries.cut && entries.length && entries[0].time >= day.start) gitState.reflogCut = true;
  return picked.filter((c) => c.time >= day.start);
}

/**
 * The commits of a list that are still part of a branch. A commit counts as itself, or as the commit the branch
 * now holds with the same author time and a sign that it is a rewrite of this very commit: the same subject,
 * the same change, or git's own record that an amend or a squash turned the one into the other. That is what
 * a rebase, a squash or a reworded message leaves behind, and the branch's own commit is the one listed. A
 * commit that was reset away matches nothing, even when another commit was written in the same second.
 */
/**
 * Which commit each amended or squashed commit took the place of, from the local history of HEAD. Each line of
 * that history holds where HEAD was after a step, so the line before an amend, a squash, a fixup or a reword
 * is the commit that step replaced. Returns hash -> [{ hash, authored, subject }].
 */
const replacedCache = new Map();
function replacedBy(root) {
  if (replacedCache.has(root)) return replacedCache.get(root);
  const steps = [];
  for (const line of (git(root, ['log', '-g', '--format=%H%x00%at%x00%gs%x00%s', '-n', String(REFLOG_LINES), 'HEAD', '--']) || '').split('\n')) {
    const [hash, authored, step, subject] = line.split('\u0000');
    if (/^[0-9a-f]{40,64}$/.test(hash || '')) steps.push({ hash, authored: /^\d+$/.test(authored) ? Number(authored) : null, step: step || '', subject: subject || '' });
  }
  const map = new Map();
  for (let i = 0; i + 1 < steps.length; i++) {
    if (!/^(?:commit \(amend\)|rebase[^:]*\((?:squash|fixup|reword)\))/.test(steps[i].step) || steps[i + 1].hash === steps[i].hash) continue;
    if (!map.has(steps[i].hash)) map.set(steps[i].hash, []);
    map.get(steps[i].hash).push(steps[i + 1]);
  }
  replacedCache.set(root, map);
  return map;
}

/**
 * Whether the commit `now`, which a branch holds, came from the commit `c` by amending or squashing, however
 * many times. That some amend made `now` is not enough: it must lead back to `c` itself, or to the commit a
 * rebase made of `c`, which has its author time and subject.
 */
function rewriteOf(root, now, c) {
  const map = replacedBy(root);
  const seen = new Set([now]);
  const todo = [now];
  for (let n = 0; todo.length && n < 200; n++) {
    for (const was of map.get(todo.pop()) || []) {
      if (was.hash === c.hash || (was.authored === c.authored && was.subject === c.subject)) return true;
      if (!seen.has(was.hash)) { seen.add(was.hash); todo.push(was.hash); }
    }
  }
  return false;
}

/** The change a commit makes, without the details a rebase alters: blob ids and line numbers. Null when unknown or empty. */
function changeOf(root, hash) {
  const raw = git(root, ['diff-tree', '-p', '--no-color', '--no-commit-id', '--no-ext-diff', '--no-textconv', hash, '--']);
  if (!raw) return null;
  return raw.split('\n').filter((l) => !l.startsWith('index ')).map((l) => (l.startsWith('@@') ? '@@' : l)).join('\n');
}
function sameChange(root, a, b) {
  const x = changeOf(root, a);
  return x !== null && x === changeOf(root, b);
}

function stillOnBranch(root, ref, commits) {
  const byAuthored = new Map();
  for (const line of (git(root, ['log', ref, '--format=%H%x09%at%x09%s', '-n', '300', '--']) || '').split('\n')) {
    const [hash, authored, ...rest] = line.split('\t');
    if (!/^[0-9a-f]{40,64}$/.test(hash) || !/^\d+$/.test(authored)) continue;
    if (!byAuthored.has(Number(authored))) byAuthored.set(Number(authored), []);
    byAuthored.get(Number(authored)).push({ hash, subject: rest.join('\t') });
  }
  const kept = [], seen = new Set();
  for (const c of commits) {
    let now = null;
    if (gitOk(root, ['merge-base', '--is-ancestor', c.hash, ref])) now = c;
    else if (c.authored !== null) {
      // A commit this one was built on is not a rewrite of it, even when both were written in the same second.
      const same = (byAuthored.get(c.authored) || []).filter((b) => !gitOk(root, ['merge-base', '--is-ancestor', b.hash, c.hash]));
      const match = same.find((b) => b.subject === c.subject) || same.find((b) => rewriteOf(root, b.hash, c) || sameChange(root, b.hash, c.hash));
      if (match) now = { ...c, hash: match.hash, subject: match.subject };
    }
    if (!now || seen.has(now.hash)) continue;
    seen.add(now.hash);
    kept.push(now);
  }
  return kept;
}

/** Whether a commit is still kept: by a local or remote-tracking branch, or by what is checked out now. */
const heldSomewhere = (root, hash) => !!git(root, ['for-each-ref', '--count=1', '--contains', hash, '--format=%(refname)', 'refs/heads', 'refs/remotes'])
  || gitOk(root, ['merge-base', '--is-ancestor', hash, 'HEAD']);

function commitsFromHead(root, branch, day) {
  const h = headHistory(root);
  if (!h || !h.current.some((c) => c !== null)) return null;   // no checkout was ever recorded: the branch is unknown
  return ownCommits(h.entries, day, (i) => h.current[i] === branch);
}

function headHistory(root) {
  const entries = reflog(root, 'HEAD');
  if (!entries || !entries.length) return null;
  // Work out which branch was checked out at each point from the "checkout: moving from A to B" entries.
  const current = new Array(entries.length).fill(null);
  const first = entries.find((e) => /^checkout: moving from \S+ to /.test(e.message));
  let cur = first ? /^checkout: moving from (\S+) to /.exec(first.message)[1] : null;
  entries.forEach((e, i) => {
    const moved = /^checkout: moving from \S+ to (\S+)$/.exec(e.message);
    // "git rebase main topic" ends on topic without a checkout line of its own.
    const rebased = /^rebase[^:]*: returning to refs\/heads\/(\S+)$/.exec(e.message) || /^rebase: checkout (\S+)$/.exec(e.message);
    const renamed = /^Branch: renamed refs\/heads\/(\S+) to refs\/heads\/(\S+)$/.exec(e.message);
    if (moved) cur = moved[1];
    else if (rebased) cur = rebased[1];
    else if (renamed) {
      // The branch is the same branch under a new name: what was done under the old name belongs to it.
      for (let k = 0; k < i; k++) if (current[k] === renamed[1]) current[k] = renamed[2];
      if (cur === renamed[1]) cur = renamed[2];
    }
    current[i] = cur;
  });
  return { entries, current };
}

function movedHere(root, branch, ref, day) {
  const h = headHistory(root);
  if (!h) return [];
  return ownCommits(h.entries, day, (i) => h.current[i] !== null && h.current[i] !== branch).slice(-30).filter((c) => {
    const from = h.current[c.index];
    if (!gitOk(root, ['merge-base', '--is-ancestor', c.hash, ref])) return false;
    if (!safeBranch(from)) return true;
    // "Moved" means the other branch is still there and no longer has the commit. When that branch is gone it was
    // merged here and deleted: the work is listed under its own name, not a second time under this one.
    if (git(root, ['rev-parse', '--verify', '--quiet', 'refs/heads/' + from]) === null) return false;
    return !gitOk(root, ['merge-base', '--is-ancestor', c.hash, 'refs/heads/' + from]);
  });
}

/** Whether a branch is fully pushed: true, false, or null when that cannot be told. */
function pushedState(root, ref) {
  const upstream = (git(root, ['for-each-ref', '--format=%(upstream)', ref]) || '').split('\n')[0];
  // No upstream of its own: the branch is pushed all the same when a remote branch holds everything on it, as
  // after a merge into main by hand.
  if (!upstream) return !!git(root, ['for-each-ref', '--count=1', '--contains', ref, '--format=%(refname)', 'refs/remotes']);
  // The upstream is whatever the repository's config says. Only a remote-tracking ref is "pushed", and anything
  // else, text shaped like an option included, never reaches git.
  if (!/^refs\/remotes\/[^\s]+$/.test(upstream) || upstream.includes('..')) return null;
  const ahead = git(root, ['rev-list', '--count', '--end-of-options', upstream + '..' + ref, '--']);
  return ahead === null ? null : ahead === '0';
}

/**
 * Commits made that day on this machine on branches that had no session that day. They are worked out from
 * each repository's record of what was checked out when, so merges, pulls and rebases are not counted.
 * `covered` holds "root\0branch" for the branches the sessions already account for, `listed` the commits
 * already shown for them.
 */
/** A repository named as everywhere else: by its remote, or by its folder. */
const rootName = (root) => remoteName(root) || projectName(path.basename(root) || root);

function commitsOutsideSessions(roots, day, covered, listed, pattern, warnings) {
  const out = [];
  const started = Date.now();
  let looked = 0;
  for (const root of roots) {
    if (Date.now() - started > OUTSIDE.timeMs) break;
    looked++;
    const h = headHistory(root);
    if (!h) continue;
    const made = ownCommits(h.entries, day, () => true);
    if (!made.length) continue;
    // A repository where no branch was ever switched records no checkout: its branch is the one checked out now.
    let only;
    const byBranch = new Map();
    for (const c of made) {
      let branch = h.current[c.index];
      if (branch === null) {
        if (only === undefined) only = git(root, ['symbolic-ref', '--short', '-q', 'HEAD']) || '';
        branch = only;
      }
      if (!byBranch.has(branch)) byBranch.set(branch, []);
      byBranch.get(branch).push(c);
    }
    for (const [name, commits] of byBranch) {
      if (covered.has(root + '\u0000' + name)) continue;
      const usable = safeBranch(name);
      const ref = usable ? 'refs/heads/' + name : null;
      const exists = !!ref && git(root, ['rev-parse', '--verify', '--quiet', ref]) !== null;
      // Still part of the branch. When the branch is gone, or nothing was checked out by name, the work counts
      // only if some branch still holds it.
      const kept = exists ? stillOnBranch(root, ref, commits.slice(-30)) : commits.slice(-30).filter((c) => heldSomewhere(root, c.hash));
      const list = [], seenHere = new Set();
      for (const c of kept.slice().reverse()) {
        if (listed.has(String(c.hash).slice(0, 8)) || seenHere.has(c.hash)) continue;
        seenHere.add(c.hash);
        list.push({ hash: String(c.hash).slice(0, 8), time: hm(c.time), subject: clip(redact(c.subject), OUTSIDE.subjectChars) });
      }
      if (!list.length) continue;
      // A commit id, a remote branch or a tag as the name means the work was done with no branch checked out.
      const detachedAt = !exists && usable && (git(root, ['rev-parse', '--verify', '--quiet', 'refs/remotes/' + name]) !== null || git(root, ['rev-parse', '--verify', '--quiet', 'refs/tags/' + name]) !== null);
      const branch = usable && !detachedAt && !/^[0-9a-f]{7,40}$/.test(name) ? name : null;
      const pushed = exists ? pushedState(root, ref) : null;
      const info = ticketInfo(branch || '', pattern);
      out.push({
        repo: rootName(root),
        path: cut(root, 400),
        branch,
        branchExists: exists,
        ticket: info.ticket,
        ticketGuess: info.guess || undefined,
        evidence: pushed === true ? 'committed-and-pushed' : 'committed',
        commitCount: list.length,
        commits: list.slice(0, OUTSIDE.commits),
        _sort: kept[0].time.getTime()
      });
    }
  }
  if (looked < roots.length) warnings.push(`Commits outside sessions were looked for in ${looked} of ${roots.length} known repositories before the time limit was reached.`);
  out.sort((a, b) => a._sort - b._sort);
  out.forEach((o) => delete o._sort);
  if (out.length > OUTSIDE.branches) {
    warnings.push(`${out.length - OUTSIDE.branches} more branch(es) with commits outside sessions were left out of "otherCommits".`);
    out.length = OUTSIDE.branches;
  }
  return out;
}

function gitEvidence(root, branch, day) {
  const usable = safeBranch(branch);
  const ref = usable ? 'refs/heads/' + branch : null;
  const exists = !!ref && git(root, ['rev-parse', '--verify', '--quiet', ref]) !== null;
  let commits = null, scope = null;

  if (exists) {
    const entries = reflog(root, ref);
    if (entries && entries.length) {
      // A commit counts only while it is still part of the branch.
      commits = stillOnBranch(root, ref, ownCommits(entries, day, () => true).slice(-60));
      scope = 'branch-history';
      if (!commits.length) {
        // Work committed on another branch by mistake and then moved here: it is on this branch now and no longer on that one.
        const moved = movedHere(root, branch, ref, day);
        if (moved.length) { commits = moved; scope = 'moved-from-another-branch'; }
      }
    }
  }
  if (commits === null && usable) {
    const fromHead = commitsFromHead(root, branch, day);
    if (fromHead !== null) {
      // The branch is gone. Work that some branch still holds was merged; work nothing holds was thrown away with it.
      commits = exists ? stillOnBranch(root, ref, fromHead.slice(-60)) : fromHead.slice(-30).filter((c) => heldSomewhere(root, c.hash));
      scope = exists ? 'checkout-history' : 'checkout-history-branch-deleted';
    }
  }
  if (commits === null && exists) {
    // No local history to go on (reflogs switched off): fall back to commits by this author that no other
    // branch has. Without a configured email that cannot be told apart from other people's work.
    const email = git(root, ['config', '--get', 'user.email']);
    if (email) {
      const others = (git(root, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes']) || '').split('\n')
        .filter((r) => r && r !== ref && !r.endsWith('/HEAD') && !r.endsWith('/' + branch)).slice(0, 400);
      const raw = git(root, ['log', ref, '--no-merges', '--since=' + day.start.toISOString(), '--until=' + day.end.toISOString(),
        // The whole address, as a fixed string: a pattern would also match an address that only contains it.
        '--fixed-strings', '--regexp-ignore-case', '--author=<' + email.trim() + '>', '--format=%H%x09%cI%x09%s', '-n', '50', '--not', ...others, '--']);
      commits = (raw || '').split('\n').filter(Boolean).map((l) => {
        const [hash, when, ...rest] = l.split('\t');
        return { hash, time: new Date(when), subject: rest.join('\t') };
      });
      scope = 'unique-to-branch';
    } else {
      scope = 'no-author-configured';
    }
  }
  if (commits === null) commits = [];

  const pushed = exists ? pushedState(root, ref) : null;
  const seenHashes = new Set();
  const list = [];
  for (const c of commits.slice().reverse()) {          // newest first; two commits with one subject are still two
    if (seenHashes.has(c.hash)) continue;
    seenHashes.add(c.hash);
    list.push({ hash: String(c.hash).slice(0, 8), time: Number.isNaN(c.time.getTime()) ? '' : hm(c.time), subject: clip(redact(c.subject), 160) });
  }
  return { commits: list.slice(0, LIMITS.commits), commitCount: list.length, commitScope: scope, pushed, branchExists: exists };
}

/* ---------------------------------------------------------------- build */

function activeMinutes(times) {
  const t = [...times].sort((a, b) => a - b);
  let total = 0;
  for (let i = 1; i < t.length; i++) {
    const gap = t[i] - t[i - 1];
    if (gap > 0 && gap <= IDLE_GAP_MS) total += gap;
  }
  return Math.round(total / 60000);
}

function headAndTail(list, max) {
  if (list.length <= max) return list;
  const head = Math.ceil(max * 0.6);
  return [...list.slice(0, head), ...list.slice(list.length - (max - head))];
}

function relPath(file, root) {
  const rel = path.relative(root, file);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : path.basename(file);
}

/** Where a session's folder sits inside its repository: '' at the top, 'packages/api' in a subfolder. */
function insideRepo(cwd, root) {
  if (!root) return '';
  const tries = [cwd];
  // git names the repository with links and short names resolved, so compare the resolved folder first.
  try { tries.unshift(fs.realpathSync.native(cwd)); } catch { /* the folder is gone */ }
  for (const from of tries) {
    const rel = path.relative(root, from);
    if (!rel) return '';
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
  }
  return '';
}

// A warning about one branch's repository is { repo, text }, so that a standup for one project can keep its own.
function buildGroups(rawGroups, day, opts, warnings) {
  const merged = new Map();
  for (const g of rawGroups.values()) {
    const info = opts.git ? repoRoot(g.cwd) : { exists: fs.existsSync(g.cwd), root: null };
    const base = info.root || g.cwd;
    const sub = insideRepo(g.cwd, info.root);
    const branch = g.branch && g.branch !== 'HEAD' ? g.branch : '';
    const key = base + '\u0000' + branch;
    let m = merged.get(key);
    if (!m) { m = { ...newGroup(base, branch), isRepo: !!info.root, folderExists: info.exists }; merged.set(key, m); }
    g.sessions.forEach((s) => m.sessions.add(s));
    for (const t of g.times) m.times.push(t);          // a spread fails on a very long day
    for (const x of g.prompts) m.prompts.push(x);
    m.promptCount += g.promptCount;
    for (const x of g.notes) m.notes.push(x);
    g.files.forEach((f) => {
      // A session can reach its project through a link (on macOS, anything under /tmp or /var), while git
      // reports the resolved folder. Re-anchor each file on the folder git named so the two always line up.
      const within = path.relative(g.cwd, f);
      m.files.add(within && !within.startsWith('..') && !path.isAbsolute(within) ? path.join(base, sub, within) : f);
    });
    for (const x of g.gitCommands) m.gitCommands.push(x);
  }

  const out = [];
  const covered = new Set();
  for (const m of merged.values()) {
    m.times.sort((a, b) => a - b);
    m.prompts.sort((a, b) => a.t - b.t);
    m.notes.sort((a, b) => a.t - b.t);
    const files = [...new Set([...m.files].map((f) => clip(redact(relPath(f, m.cwd)), 160)))];
    const cmds = [...new Set(m.gitCommands)];
    const info = ticketInfo(m.branch, opts.pattern);
    const item = {
      // The name the repository has on GitHub or GitLab, so that a project cloned into a folder of another
      // name, on any machine, is still one project. Without a remote, the folder's name.
      repo: (m.isRepo && opts.git && remoteName(m.cwd)) || projectName(path.basename(m.cwd) || m.cwd),
      path: cut(m.cwd, 400),
      branch: m.branch ? cut(m.branch, 200) : null,
      ticket: info.ticket,
      ticketGuess: info.guess || undefined,
      evidence: 'no-commits',
      sessions: m.sessions.size,
      firstSeen: hm(new Date(m.times[0])),
      lastSeen: hm(new Date(m.times[m.times.length - 1])),
      activeMinutes: activeMinutes(m.times),
      git: null,
      promptCount: m.promptCount,
      prompts: headAndTail(m.prompts.map((p) => p.text), LIMITS.prompts),
      closingNotes: m.notes.slice(-LIMITS.notes).map((n) => n.text),
      filesEdited: files.slice(0, LIMITS.files),
      filesEditedCount: files.length,
      gitCommands: headAndTail(cmds, LIMITS.gitCommands)
    };
    const ranCommit = cmds.some((c) => COMMIT_CMD.test(c));
    const ranPush = cmds.some((c) => PUSH_CMD.test(c));

    if (!opts.git) item.evidence = 'git-checks-skipped';
    else if (gitState.missing) item.evidence = 'git-unavailable';
    else if (!m.folderExists) {
      item.evidence = 'folder-missing';
      warnings.push({ repo: item.repo, text: `${item.repo}: the folder ${m.cwd} no longer exists (a removed worktree?), so its commits could not be checked.` });
    } else if (!m.isRepo) item.evidence = gitState.missing ? 'git-unavailable' : 'not-a-repository';
    else {
      item.git = gitEvidence(m.cwd, m.branch, day);
      if (item.git.commitScope === 'no-author-configured') {
        item.evidence = 'cannot-tell';
        warnings.push({ repo: item.repo, text: `${item.repo}: no local history for ${m.branch || 'this branch'} and no git user.email is set, so its commits cannot be told apart from other people's.` });
      } else if (item.git.commitCount) {
        item.evidence = item.git.pushed === true ? 'committed-and-pushed' : 'committed';
      }
    }
    if (item.evidence === 'no-commits' && ranCommit) item.note = 'This session ran git commit, but no commit made on this branch today was found.';
    if (item.evidence === 'committed' && ranPush) item.note = 'A push or pull request command ran in the session, but the branch is not known to be fully pushed.';
    item._sort = m.times[0];
    // A session with no branch recorded accounts for nothing: commits made in that checkout are still looked for.
    if (item.git && m.branch) covered.add(m.cwd + '\u0000' + m.branch);
    out.push(item);
  }
  out.sort((a, b) => a._sort - b._sort);
  out.forEach((g) => delete g._sort);
  out.covered = covered;
  return out;
}

const capList = (list, max, what) => (list.length <= max ? list : [...list.slice(0, max), `and ${list.length - max} more ${what}`]);

/** Keep the printed JSON inside what Claude Code's Bash tool returns, trimming the least useful text first. */
export function fitToBudget(result, budget = OUTPUT_BUDGET) {
  const size = () => JSON.stringify(result).length;
  // The queue and the warnings are bounded first: both can grow without limit from one run to the next.
  if (result.pending && (result.pending.length > 6 || JSON.stringify(result.pending).length > 3000)) {
    result.pendingCount = result.pending.length;
    result.pending = capList(result.pending.map((e) => `${e.date} ${e.ticket || '(no ticket)'} ${projectOf(e)}: ${clip(e.title, 60)}`), 20, 'queued entries');
    result.pendingNote = 'Queued entries are listed in short form. Use --format-pending to get their page lines.';
  }
  // A day's notes are bounded in number and length, but together they can still be large.
  if (result.userNotes && JSON.stringify(result.userNotes).length > 4000) {
    result.userNotes = result.userNotes.map((n) => ({ ...n, text: clip(n.text, 120) }));
    result.userNotesNote = 'Notes were shortened to fit. Use --list-notes to read them in full.';
  }
  result.warnings = capList(result.warnings.map((w) => clip(w, 300)), 8, 'warnings');
  if (size() <= budget) return result;

  const finished = (g) => /^committed/.test(g.evidence);
  const steps = [
    (g) => { g.prompts = headAndTail(g.prompts, 6).map((p) => clip(p, 160)); },
    (g) => { g.closingNotes = g.closingNotes.slice(-1).map((n) => clip(n, 300)); g.filesEdited = g.filesEdited.slice(0, 10); },
    (g) => { g.gitCommands = g.gitCommands.slice(0, 4); if (g.git) g.git.commits = g.git.commits.slice(0, 10); },
    (g) => { if (!finished(g)) { g.prompts = g.prompts.slice(0, 2); g.closingNotes = []; g.filesEdited = g.filesEdited.slice(0, 3); } },
    (g) => { g.prompts = headAndTail(g.prompts, 3).map((p) => clip(p, 120)); g.filesEdited = g.filesEdited.slice(0, 5); },
    (g) => { if (!finished(g)) { g.prompts = []; g.filesEdited = []; g.gitCommands = []; g.path = undefined; } }
  ];
  result.truncated = true;
  result.warnings.unshift('The day was too large to print in full: some prompts, notes or groups were shortened. See "omittedGroups" for any group left out.');
  if (result.otherCommits && result.otherCommits.length) {
    result.otherCommits.forEach((o) => { o.commits = o.commits.slice(0, 2).map((c) => ({ ...c, subject: clip(c.subject, 70) })); });
    if (size() <= budget) return result;
  }
  for (const step of steps) {
    result.groups.forEach(step);
    if (size() <= budget) return result;
  }
  if (result.otherCommits && result.otherCommits.length) {
    result.otherCommits = result.otherCommits.map((o) => `${o.repo} @ ${o.branch ? clip(o.branch, 60) : '(no branch)'}: ${o.commitCount} commit(s), ${o.evidence}`);
    result.otherCommitsNote = 'Branches with commits outside sessions are listed in short form.';
    if (size() <= budget) return result;
  }
  // Still too large: leave out whole groups, unfinished ones first, and name them where the reader will see it.
  const names = [];
  const overhead = 1500;
  while (size() + overhead > budget && result.groups.length > 1) {
    let i = -1;
    for (let k = result.groups.length - 1; k >= 0; k--) if (!finished(result.groups[k])) { i = k; break; }
    const dropped = result.groups.splice(i >= 0 ? i : result.groups.length - 1, 1)[0];
    names.push(`${dropped.repo}${dropped.branch ? ' @ ' + clip(dropped.branch, 60) : ''} (${dropped.evidence})`);
  }
  // Finished groups are named first, so a cut list never hides one.
  names.sort((a, b) => Number(/\(committed/.test(b)) - Number(/\(committed/.test(a)));
  result.omittedGroups = capList(names, 25, 'groups');
  return result;
}

/* ---------------------------------------------------------------- main */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  tightenDataFolder(args.dataDir);
  sweepWorkFiles(args.dataDir);

  const templateFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'work-log.html');
  if (args.templateVersion) {
    const m = TEMPLATE_VERSION.exec(fs.readFileSync(templateFile, 'utf8'));
    process.stdout.write((m ? m[1] : '0') + '\n');
    return;
  }
  if (args.rebuildPage) {
    if (!args.out) fail('--rebuild-page needs --out FILE');
    const from = dataFile(args.dataDir, args.rebuildPage, '--rebuild-page');
    const to = dataFile(args.dataDir, args.out, '--out', true);
    // The copy of the page and the page built from it are one run's files: never another window's.
    workFileId(to, 'page-new', '--out', workFileId(from, 'page-old', '--rebuild-page'));
    // The new page is written only as an .html file, so it can never take the place of the settings, the queue or the notes.
    if (!/\.html?$/i.test(to)) fail('--out must name an .html file in the data folder');
    if (to === from) fail('--out must be a different file from the page being rebuilt');
    let result;
    try { result = rebuildPage(fs.readFileSync(from, 'utf8'), fs.readFileSync(templateFile, 'utf8')); }
    catch (e) { fail(e.message); }
    writePrivate(to, result.html);
    process.stdout.write(JSON.stringify({ ok: true, out: args.out, linesIn: result.linesIn, entries: result.entries, unreadableLines: result.unreadable, supersededLines: result.superseded, redactedLines: result.redacted, changedLines: result.changed, unreadableNotesKept: result.notes, fromVersion: result.from, toVersion: result.to }, null, 2) + '\n');
    return;
  }
  if (args.settingsRule) {
    const file = dataFile(args.dataDir, args.settingsRule, '--settings-rule');
    workFileId(file, 'declaration', '--settings-rule');
    let declaration;
    try { declaration = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { fail(`${args.settingsRule} is not valid JSON. It must hold the page's declaration, copied unchanged.`); }
    process.stdout.write(JSON.stringify(settingsRule(declaration), null, 2) + '\n');
    return;
  }
  if (args.formatPending) {
    if (!args.dataDir) fail('--format-pending needs --data-dir');
    const queued = readPending(args.dataDir);
    process.stdout.write(queued.map(pageLine).join('\n') + (queued.length ? '\n' : ''));
    return;
  }
  if (args.formatEntries) {
    const file = dataFile(args.dataDir, args.formatEntries, '--format-entries');
    workFileId(file, 'approved', '--format-entries');
    const entries = readEntriesFile(file, true);
    process.stdout.write(entries.map(pageLine).join('\n') + '\n');
    // Said apart from the lines, which go onto the page as they are, and without the text that was hidden.
    for (const r of entries.redacted) process.stderr.write(`shiplog: redaction changed entry ${r.entry} (${r.fields.join(', ')}). Show the user that line as printed and wait for a yes before posting it.\n`);
    return;
  }
  if (args.standup) {
    let out;
    const today = resolveDay(args.date).label;
    if (args.since !== undefined && (!realDate(args.since) || args.since >= today)) fail(`--since must be a real date before ${today}, as YYYY-MM-DD, got "${args.since}"`);
    const days = parseDays(loadConfig(args.dataDir).standupDays);
    const page = dataFile(args.dataDir, args.standup, '--standup');
    // The page, the settings and the project name are one run's files: a file of another run is refused.
    const run = workFileId(page, 'standup-page', '--standup');
    let aliases;
    if (args.aliases !== undefined) {
      const file = dataFile(args.dataDir, args.aliases, '--aliases');
      workFileId(file, 'standup-aliases', '--aliases', run);
      // The reason is given without the text of the file: an error from the JSON reader quotes the start of it.
      try { aliases = cleanAliases(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { fail(`--aliases: ${file} is not valid JSON. It must hold the page's settings document.`); }
    }
    let project = args.project ? tidy(args.project) : null;
    // A name read from a file never passes through a shell, so it may hold any character: Research & Design.
    if (args.projectFile !== undefined) {
      const file = dataFile(args.dataDir, args.projectFile, '--project-file');
      workFileId(file, 'standup-project', '--project-file', run);
      project = tidy(fs.readFileSync(file, 'utf8'));
      if (!project) fail('--project-file: the file holds no project name.');
    }
    try { out = standupFrom(fs.readFileSync(page, 'utf8'), today, project, { since: args.since ?? null, days, aliases, queued: readPending(args.dataDir) }); }
    catch (e) { fail(e.message); }
    // The repositories of the project asked for, for the session and notes readings that follow in the same run.
    if (out.repos && !out.unknownProject) {
      const file = dataFile(args.dataDir, path.join(path.dirname(page), `standup-repos-${run}${WORK.kinds['standup-repos']}`), '--standup', true);
      writePrivate(file, JSON.stringify(out.repos) + '\n');
      out.reposFile = file;
    }
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return;
  }
  if (args.runId) {
    if (!args.dataDir) fail('--run-id needs --data-dir');
    // Asked for before a run writes its first working file, so the folder is there, and private, by then.
    ensureDir(args.dataDir);
    tightenDataFolder(args.dataDir);
    // Claude writes the working files with its own file tool and the default permissions: no id for a folder others can open.
    const open = notPrivate(args.dataDir);
    if (open) fail(open);
    process.stdout.write(JSON.stringify({ run: newRunId() }, null, 2) + '\n');
    return;
  }
  if (args.addNote) {
    process.stdout.write(JSON.stringify(addNote(args.dataDir, args.addNote, args.git), null, 2) + '\n');
    return;
  }
  if (args.clearNotes) {
    let ids;
    if (args.ids !== undefined) {
      ids = new Set(args.ids.split(',').map((x) => x.trim()).filter(Boolean));
      if (![...ids].every((x) => /^[0-9a-f]{12}$/.test(x))) fail(`--ids takes the ids of notes, separated by commas, got "${clip(args.ids, 80)}"`);
    }
    process.stdout.write(JSON.stringify(clearNotes(args.dataDir, resolveDay(args.clearNotes).label, ids), null, 2) + '\n');
    return;
  }
  if (args.listNotes) {
    if (!args.dataDir) fail('--list-notes needs --data-dir');
    const label = resolveDay(args.date).label;
    const keep = args.reposFile !== undefined ? readRepos(args.dataDir, args.reposFile) : null;
    const all = readNotes(args.dataDir);
    const notes = keep ? all.filter((n) => keep(n.repo)) : all;
    const out = { date: label, notes: dayNotes(notes, label), notesOtherDays: notesOtherDays(notes, label) };
    if (all.damaged.length) out.unreadableNoteLines = all.damaged.length;
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return;
  }
  if (args.queueDrop) {
    const file = dataFile(args.dataDir, args.queueDrop, '--queue-drop');
    workFileId(file, 'queue-done', '--queue-drop');
    const r = dropQueued(args.dataDir, readEntriesFile(file));
    const out = { ok: true, dropped: r.dropped, pendingCount: r.count };
    if (r.aside) out.unreadableQueueLines = r.aside;
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return;
  }
  if (args.set.length || args.queueEntries || args.queueClear) {
    let cfg, queued;
    // The file is checked before anything is saved or cleared, so that a refused name changes nothing.
    let queueFile;
    if (args.queueEntries) {
      queueFile = dataFile(args.dataDir, args.queueEntries, '--queue-entries');
      workFileId(queueFile, 'approved', '--queue-entries');
    }
    for (const pair of args.set) cfg = saveSetting(args.dataDir, pair);
    let aside = 0, redacted = [];
    if (args.queueClear) { aside += clearQueue(args.dataDir); queued = 0; }
    if (args.queueEntries) {
      const entries = readEntriesFile(queueFile, true);
      const r = queueEntries(args.dataDir, entries); queued = r.count; aside += r.aside; redacted = entries.redacted;
    }
    const out = { ok: true, config: cfg ?? loadConfig(args.dataDir), pendingCount: queued ?? readPending(args.dataDir).length };
    // Entries whose text redaction changed on the way into the queue: [{entry, fields}], counted from 1.
    if (redacted.length) out.redactedEntries = redacted;
    // Lines of the queue that could not be read were moved to pending-unreadable.txt in the data folder.
    if (aside) out.unreadableQueueLines = aside;
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return;
  }

  const day = resolveDay(args.date);
  const config = loadConfig(args.dataDir);
  const root = args.root || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  const pattern = args.pattern || config.ticketPattern || '';
  if (pattern) checkPattern(pattern, 'The ticket pattern');
  const warnings = [], perItem = [];
  // A standup for one project: read before anything else, so a file that cannot be read stops the run at once.
  const keep = args.reposFile !== undefined ? readRepos(args.dataDir, args.reposFile) : null;
  if (configState.damaged) warnings.push(`The settings file ${configState.damaged} is not valid JSON and was ignored, so no Work Log address is known. Repair or delete it before posting: do not create a new Work Log because of this.`);

  if (!fs.existsSync(root)) warnings.push(`No session folder at ${root}. Nothing to read on this machine.`);

  // Local day -> the one or two UTC dates its timestamps can carry.
  const utcDays = [...new Set([day.start.toISOString().slice(0, 10), new Date(day.end.getTime() - 1).toISOString().slice(0, 10)])];
  const files = fs.existsSync(root) ? listSessionFiles(root, day.start.getTime()) : [];
  const groups = new Map();
  const stats = { entries: 0, own: 0, withBranch: 0, badLines: 0, noTimestamp: 0, badTimestamp: 0, oddTimestamp: 0, otherTypes: 0, noCwd: 0, noContent: 0, userEntries: 0, assistantEntries: 0, prompts: 0, toolUses: 0, oddFiles: 0 };
  // No inherited names: a field called "toString" in a session file is just another field.
  const inspect = args.inspect ? { types: Object.create(null), blocks: Object.create(null), tools: Object.create(null) } : null;
  const seen = new Set();

  for (const f of files) {
    try { await scanFile(f, day, utcDays, groups, stats, inspect, seen); }
    catch (e) { perItem.push(`Could not read ${path.basename(f)}: ${e.message}`); }
  }

  if (inspect) {
    const types = Object.create(null);
    for (const [k, v] of Object.entries(inspect.types)) types[k] = { count: v.count, fields: [...v.fields].sort() };
    process.stdout.write(JSON.stringify({ date: day.label, root, filesScanned: files.length, entries: stats.entries, entryTypes: types, contentBlocks: inspect.blocks, tools: inspect.tools, skipped: { unparsableLines: stats.badLines, noTimestamp: stats.noTimestamp, badTimestamp: stats.badTimestamp } }, null, 2) + '\n');
    return;
  }

  // Signs that the session file format is not the one this script was written for.
  const drift = [];
  if (stats.entries && !stats.withBranch) drift.push('no entry carried a gitBranch field');
  if (stats.badTimestamp) drift.push(`${stats.badTimestamp} entries had a timestamp that could not be read`);
  if (stats.oddTimestamp) drift.push('timestamps were numbers where text was expected');
  if (files.length && !stats.entries && (stats.noTimestamp > 20 || stats.oddFiles)) drift.push('entries had no timestamp in the expected form');
  if (stats.entries - stats.own >= 10 && !stats.userEntries && !stats.assistantEntries) drift.push('no entry had the type "user" or "assistant"');
  if (stats.userEntries >= 5 && !stats.prompts && stats.noContent === stats.userEntries) drift.push('user entries had no message content');
  if (stats.assistantEntries >= 10 && !stats.toolUses && !stats.prompts) drift.push('assistant entries had no readable content');
  if (stats.noCwd > 5 && !groups.size) drift.push('entries carried no working folder (cwd)');
  if (drift.length) warnings.push(`The session files do not look as expected (${drift.join('; ')}). The format may have changed: run with --inspect and report the field names.`);
  if (stats.badLines) warnings.push(`${stats.badLines} line(s) could not be parsed and were skipped.`);
  if (files.length && !stats.entries && !drift.length) warnings.push('Session files exist but none had activity on this date.');

  // Warnings about one folder or one file are kept apart and printed last, so that a long run of them cannot
  // push the warnings about the whole run out of the capped list.
  const pending = readPending(args.dataDir);
  if (pending.damaged.length) warnings.push(`${pending.damaged.length} line(s) of the queue of approved entries could not be read and are not offered here. They are still in pending.jsonl in the plugin's data folder.`);
  const notes = readNotes(args.dataDir);
  if (notes.damaged.length) warnings.push(`${notes.damaged.length} line(s) of the notes in notes.jsonl in the plugin's data folder could not be read and are not offered here.`);
  const built = buildGroups(groups, day, { git: args.git, pattern }, perItem);

  // Work committed without a Claude Code session that day: other branches of today's repositories, and
  // repositories that had a session in the last weeks.
  let other = [];
  if (args.git && !gitState.missing) {
    const sinceMs = day.start.getTime() - OUTSIDE.days * 24 * 60 * 60 * 1000;
    // Repositories in this order: those of today's sessions, those under repoRoots, then those that had a session
    // in the last weeks. Each is named by its top folder, as git reports it, so it is looked at once.
    const ordered = [...rootCache.values()].map((i) => i.root);
    // With one project asked for, a warning that names a configured folder is one about a single folder.
    const named = config.repoRoots ? configuredRepos(config.repoRoots, keep ? perItem : warnings) : [];
    if (named.length > ROOTS.repos) warnings.push(`${named.length} repositories were found under repoRoots. Commits outside sessions were looked for in the first ${ROOTS.repos} only.`);
    for (const dir of named.slice(0, ROOTS.repos)) {
      if (gitState.missing) break;
      const info = repoRoot(dir);
      if (info.root) ordered.push(info.root);
      else perItem.push(`repoRoots: git could not read ${cut(dir, 200)}, so it was not looked at.`);
    }
    const started = Date.now();
    for (const cwd of fs.existsSync(root) ? await recentFolders(root, sinceMs, warnings) : []) {
      if (gitState.missing || Date.now() - started > OUTSIDE.timeMs) break;
      ordered.push(repoRoot(cwd).root);
    }
    // Another project's repositories are not looked at, so its branches cannot crowd the project's own out of the list.
    const roots = [...new Set(ordered.filter(Boolean))].filter((r) => !keep || keep(rootName(r)));
    const covered = built.covered;
    const listed = new Set(built.flatMap((g) => (g.git ? g.git.commits.map((c) => c.hash) : [])));
    other = commitsOutsideSessions(roots, day, covered, listed, pattern, warnings);
  }
  if (gitState.missing) warnings.push('git was not found on this machine, so no commits could be checked. Nothing can be confirmed as finished.');
  if (gitState.timeouts) warnings.push(`${gitState.timeouts} git command(s) timed out. Some commit checks may be incomplete.`);
  if (gitState.reflogCut) warnings.push(`A repository's local history holds more than ${REFLOG_LINES} moves for this day's range, and only the newest were read. Commits made early in the day may be missing.`);
  for (const r of gitState.redirected) perItem.push(`${path.basename(r.cwd)}: git names another folder (${cut(r.root, 200)}) as this repository's working folder, so its commits were not read.`);

  // A standup for one project: only that project's sessions, notes and warnings are printed. A warning about one
  // folder is kept only when it carries one of the project's repositories; any other is counted, not shown.
  let shown = built, shownNotes = notes, aboutFolders = perItem;
  if (keep) {
    shown = built.filter((g) => keep(g.repo));
    shownNotes = notes.filter((n) => keep(n.repo));
    aboutFolders = perItem.filter((w) => typeof w === 'object' && keep(w.repo));
    const left = perItem.length - aboutFolders.length;
    if (left) warnings.push(`${left} warning(s) naming folders were left out, as a standup for one project was asked for. A digest without --repos-file shows them.`);
  }
  const result = {
    date: day.label,
    warnings: [...warnings, ...aboutFolders.map((w) => (typeof w === 'object' ? w.text : w))],
    truncated: undefined,
    omittedGroups: undefined,
    pending: keep ? [] : [...pending],
    pendingCount: undefined,
    pendingNote: keep ? 'Queued entries are not listed for one project: the standup gives that project\'s own.' : undefined,
    userNotes: dayNotes(shownNotes, day.label),
    userNotesNote: undefined,
    notesOtherDays: notesOtherDays(shownNotes, day.label),
    config: {
      artifact: config.artifact || null, ticketPattern: pattern || null, recordSessionTime: config.recordSessionTime === true
    },
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'local',
    filesScanned: files.length,
    entriesRead: stats.entries,
    groups: shown,
    otherCommits: other,
    otherCommitsNote: undefined,
    notes: [
      'Only Claude Code sessions run on this machine are included.',
      'git.commits lists commits made on that branch on this machine today, read from git\'s local history.',
      'otherCommits lists branches with commits made that day on this machine but no session that day, in repositories that had a session in the last ' + OUTSIDE.days + ' days and in those under the repoRoots setting. A repository that a session changed but never used as its folder, such as a service next to the one Claude Code was started in, is found only through repoRoots.',
      'userNotes are notes the user wrote that day with /shiplog:note, about work that may have left no commit. notesOtherDays counts notes still kept for other days.',
      'activeMinutes is time with session activity (gaps over 5 minutes are not counted). It is not time worked.',
      'Text is truncated and passed through best-effort secret redaction. Review before posting.'
    ]
  };
  process.stdout.write(JSON.stringify(fitToBudget(result)) + '\n');
}

let invokedDirectly = false;
try {
  invokedDirectly = !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
} catch { /* imported as a module */ }
if (invokedDirectly) {
  main().catch((e) => fail(e && e.stack ? e.stack : String(e)));
}
