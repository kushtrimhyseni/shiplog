// shiplog digest: The plugin data folder: private files, the lock, and the working files of one run.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fail, tidy, ALIAS_LIMIT } from './shared.mjs';

/* ---------------------------------------------------------------- the data folder */

// What the plugin keeps (the Work Log address, approved entries, notes) is readable by the owner only. On
// Windows, file modes do not apply and the folder's own permissions decide.
const PRIVATE = { file: 0o600, dir: 0o700 };
const posix = process.platform !== 'win32';
const F = fs.constants;
function checkFile(st) {
  if (!st.isFile() || st.nlink !== 1 || (posix && st.uid !== process.getuid())) throw new Error('expected a user-owned plain file with one name');
}
function openChecked(file, flags, fn, attempts = 4) {
  let before;
  try { before = fs.lstatSync(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  // Another run that replaces or removes the file at this moment can leave a look that shows a file with no name
  // left. Nothing is open yet, so look again. A file that stays without a name is refused below.
  if (before && before.nlink === 0 && attempts > 0) return openChecked(file, flags, fn, attempts - 1);
  if (before) checkFile(before);
  const fd = fs.openSync(file, flags | (F.O_NOFOLLOW || 0) | (F.O_NONBLOCK || 0), PRIVATE.file);
  try {
    const st = fs.fstatSync(fd);
    // A concurrent atomic replacement can unlink the inode between lstat and
    // fstat. Retry a fresh read, never use the stale descriptor for chmod or I/O.
    const changed = st.nlink === 0 || (before && (st.dev !== before.dev || st.ino !== before.ino));
    if (!changed) {
      checkFile(st);
      return fn(fd);
    }
    if (flags !== F.O_RDONLY || attempts === 0) throw new Error('file changed during open');
  } finally { fs.closeSync(fd); }
  return openChecked(file, flags, fn, attempts - 1);
}
export function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true, mode: PRIVATE.dir }); }
export function readChecked(file) {
  return openChecked(file, F.O_RDONLY, fd => fs.readFileSync(fd, 'utf8'));
}
export function writePrivate(file, text, exclusive = false) {
  openChecked(file, F.O_WRONLY | F.O_CREAT | (exclusive ? F.O_EXCL : 0), fd => {
    if (posix) fs.fchmodSync(fd, PRIVATE.file);
    fs.ftruncateSync(fd);
    fs.writeFileSync(fd, text);
  });
}
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// What Windows answers when a file cannot be moved onto another because a program has that one open.
const BUSY = { codes: ['EPERM', 'EACCES', 'EBUSY'], waitMs: 1000 };
/**
 * Write a file aside and move it into place, so that a reader never sees half of it. Windows refuses the move
 * while another program has the file open, and a run that reads it has that for a moment. So there the move is
 * tried again for a short time. A run that still cannot make it takes its unfinished copy away and stops.
 */
export function replacePrivate(file, text) {
  stopIfLockLost();
  const next = file + '.' + randomBytes(12).toString('hex') + '.new', started = Date.now();
  writePrivate(next, text, true);
  for (;;) {
    stopIfLockLost();
    try { fs.renameSync(next, file); return; } catch (e) {
      const busy = !posix && BUSY.codes.includes(e.code);
      if (busy && Date.now() - started <= BUSY.waitMs) { pause(LOCK.stepMs); stopIfLockLost(); continue; }
      try { fs.rmSync(next); } catch { /* nothing to take away */ }
      if (busy) throw new Error(`${file} could not be replaced, because another program kept it open (${e.code}). The file is as it was. Run this again.`);
      throw e;
    }
  }
}
/**
 * The text of a file the plugin keeps, or null when there is no such file. One that is there but cannot be read
 * is not an empty one: a run that took it for empty would write a new file in its place. So the run stops.
 */
export function readPrivate(file) {
  try { return readChecked(file); } catch (e) {
    if (e.code === 'ENOENT') return null;
    fail(`${file} could not be read (${e.code || e.message}). Nothing was changed.`);
  }
}

/**
 * The settings, the queue and the notes are each read, changed and written back. Two runs doing that at the
 * same moment would lose one run's change, so every such change is made while holding one lock for the data
 * folder: a file that only one run can create. A run that cannot get it waits a little, then stops having
 * changed nothing. A lock a second old whose run has ended, or one older than any run lasts, was left by a run
 * that was killed, and is taken over.
 *
 * A live process keeps its lock even when paused. The lock holds a token of the run that
 * made it: a run gives back only a lock that still holds its own, and looks at it before every write.
 */
// guardMs: under waitMs, so that the first run after a killed one still gets through; well over the moment a guard is held.
const LOCK = { name: '.lock', waitMs: 3000, staleMs: 30000, endedMs: 1000, guardMs: 2000, stepMs: 25 };
let lockHeld = null;   // { file, token } while this run holds the lock
function lockIsOurs() { try { return readChecked(lockHeld.file) === lockHeld.token; } catch { return false; } }
function releaseLock() {
  if (lockHeld && lockIsOurs()) { try { fs.rmSync(lockHeld.file); } catch { /* already gone */ } }
  lockHeld = null;
}
process.on('exit', releaseLock);
/**
 * Before a write made while holding the lock: a run that lost its lock must not write over the run that has it.
 * shortcut: the look and the write are two steps, so a takeover in the moment between them is not seen. Node has
 * no file lock that the system keeps; use one when it does.
 * Thrown, like the errors of taking the lock: a command reports it and ends, the monitor of the watch tries again.
 */
function stopIfLockLost() {
  if (lockHeld && !lockIsOurs()) throw new Error('Another shiplog command took over the data folder while this one was paused, so this one stopped before writing. Run it again.');
}
/**
 * The run a lock names: 'running', 'ended', 'unknown' when the system will not say (the process is another
 * account's, or hidden from this run), or null when the lock names none. A lock that cannot be read is not judged:
 * with `strict` that is an error, so that such a lock is never removed.
 */
function lockOwner(file, strict = false) {
  let text;
  try { text = readChecked(file); } catch (e) { if (strict) throw e; return null; }
  const owner = /^(\d+)-[0-9a-f]{16}$/.exec(text);
  if (!owner) return null;
  try { process.kill(Number(owner[1]), 0); return 'running'; } catch (e) {
    if (e.code === 'ESRCH') return 'ended';
    if (e.code === 'EPERM') return 'unknown';
    throw e;
  }
}
export function withLock(dataDir, fn) {
  ensureDir(dataDir);
  const file = path.join(dataDir, LOCK.name);
  const token = process.pid + '-' + randomBytes(8).toString('hex');
  const started = Date.now();
  let denied = null, unknownOwner = false, stuckGuard = null;
  for (;;) {
    try { fs.writeFileSync(file, token, { flag: 'wx', mode: PRIVATE.file }); break; } catch (e) {
      // Windows answers EPERM, not EEXIST, while another run is deleting its lock: wait for that one too.
      if (e.code !== 'EEXIST' && (posix || e.code !== 'EPERM')) throw new Error(`The data folder ${dataDir} could not be locked: ${e.message}`);
      denied = e.code === 'EPERM' ? e : null;
    }
    // Checked before every new try, so that a lock that cannot be read cannot keep a run going.
    if (Date.now() - started > LOCK.waitMs) {
      // The CLI reports the error and exits. A monitor can retry on its next tick.
      if (stuckGuard) throw new Error(`A shiplog command that was stopped left ${stuckGuard.guard} behind, and it could not be removed (${stuckGuard.code}). Nothing was changed. If no shiplog command is running, remove it and run this again.`);
      if (unknownOwner) throw new Error(`The data folder is locked by a process of another account, or one this run may not look at, so it cannot tell whether a shiplog command is still running. Nothing was changed. If none is running, remove ${file} and run this again.`);
      throw new Error(denied ? `The data folder ${dataDir} could not be locked: ${denied.message}` : 'Another shiplog command is changing the settings, the queue or the notes right now. Nothing was changed. Run this again in a moment.');
    }
    // lstat: a lock that is a link is judged by the link itself, and removed as one.
    let st = null;
    try { st = fs.lstatSync(file); } catch { if (!denied) continue; }   // freed meanwhile: try again at once
    // A lock is taken over when the run named in it has ended, or when it is older than any run lasts. One that
    // names no run can be a lock at the moment between its making and its writing, so only age frees it.
    // shortcut: a run in a container that shares this folder has process numbers of its own and reads as ended
    // here. A lock is held for moments, so one is believed ended only after a second; use a system lock when Node has one.
    const age = st ? Date.now() - st.mtimeMs : 0;
    if (st && (age > LOCK.staleMs || (age > LOCK.endedMs && lockOwner(file) === 'ended'))) {
      // Serialize stale-owner checks so a second waiter cannot remove a
      // successor's lock. A live or unreadable owner never loses the lock.
      const guard = file + '.reclaim';
      try { fs.mkdirSync(guard, { mode: PRIVATE.dir }); } catch (e) {
        // A guard is held for moments. An old one was left by a run killed while it held it, and is removed.
        // shortcut: two runs that both find it old can both remove it, and the second can remove the first one's
        // new guard; then both check the lock at once. Use a system lock when Node has one.
        let left = false;
        try { left = e.code === 'EEXIST' && Date.now() - fs.lstatSync(guard).mtimeMs > LOCK.guardMs; } catch { /* gone */ }
        if (left) {
          try { fs.rmdirSync(guard); stuckGuard = null; continue; } catch (err) { if (err.code === 'ENOENT') continue; stuckGuard = { guard, code: err.code }; }
        }
        pause(LOCK.stepMs); continue;
      }
      try {
        const current = fs.lstatSync(file);
        const owner = current.isSymbolicLink() ? null : lockOwner(file, true);
        if (owner === 'running' || owner === 'unknown') { unknownOwner = owner === 'unknown'; pause(LOCK.stepMs); continue; }
        if (Date.now() - current.mtimeMs <= (owner === 'ended' ? LOCK.endedMs : LOCK.staleMs)) continue;
        fs.unlinkSync(file);
      } catch (err) {
        if (err.code !== 'ENOENT') denied = err;
      } finally { try { fs.rmdirSync(guard); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
      continue;
    }
    pause(LOCK.stepMs);
  }
  // Given back on every way out, an error that ends the run included.
  lockHeld = { file, token };
  try { return fn(); } finally { releaseLock(); }
}
export function appendPrivate(file, text) {
  stopIfLockLost();
  openChecked(file, F.O_CREAT | F.O_WRONLY | F.O_APPEND, fd => {
    if (posix) fs.fchmodSync(fd, PRIVATE.file);
    fs.writeFileSync(fd, text);
  });
}
export function removePrivate(file) {
  stopIfLockLost();
  const started = Date.now();
  for (;;) {
    try { fs.unlinkSync(file); return; } catch (e) {
      if (e.code === 'ENOENT') return;
      if (!BUSY.codes.includes(e.code) || Date.now() - started >= BUSY.waitMs) throw new Error(`Could not remove ${file} (${e.code})`);
      pause(LOCK.stepMs);
      stopIfLockLost();
    }
  }
}
/** A Claude Code plugin data folder (…/plugins/data/<plugin>), not a folder given by hand for a test or by mistake. */
function isPluginDataFolder(dataDir) {
  const full = path.resolve(dataDir);
  return path.basename(path.dirname(full)) === 'data' && path.basename(path.dirname(path.dirname(full))) === 'plugins';
}
/** The data folder is a private directory of this account, or the run stops. Its files are not looked at. */
export function checkDataFolder(dataDir) {
  if (!dataDir) return;
  let st;
  try { st = fs.lstatSync(dataDir); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  if (!st.isDirectory() || (posix && st.uid !== process.getuid())) fail('The data folder must be a directory owned by this account, without a link.');
  if (posix && isPluginDataFolder(dataDir)) {
    fs.chmodSync(dataDir, PRIVATE.dir);
    const problem = notPrivate(dataDir);
    if (problem) fail(problem);
  } else if (posix && (st.mode & 0o022)) fail('The data folder is writable by other accounts. Make it private before using it.');
}
/** Files an earlier version wrote with the default permissions are tightened the next time the folder is used. */
export function tightenDataFolder(dataDir) {
  if (!dataDir) return;
  checkDataFolder(dataDir);
  if (!fs.existsSync(dataDir)) return;
  for (const name of ['config.json', 'pending.jsonl', 'notes.jsonl', 'pending-unreadable.txt', 'notes-unreadable.txt']) {
    const file = path.join(dataDir, name);
    try {
      openChecked(file, F.O_RDONLY, fd => { if (posix) fs.fchmodSync(fd, PRIVATE.file); });
    } catch (e) {
      if (e.code !== 'ENOENT') fail(`${file} could not be read (${e.code || e.message}). Nothing was changed.`);
    }
  }
}

/** Why no other account may be kept out of the data folder, or null when only this user can open it. Windows: folder permissions decide. */
export function notPrivate(dataDir) {
  if (!posix) return null;
  let st;
  try { st = fs.statSync(dataDir); } catch { return `The data folder ${dataDir} could not be checked. Nothing was written.`; }
  const own = typeof process.getuid !== 'function' || st.uid === process.getuid();
  if (own && (st.mode & 0o077) === 0) return null;
  const quoted = dataDir.replace(/["\\$\`]/g, '\\$&');
  return `The data folder ${dataDir} can be opened by other accounts on this machine${own ? '' : ', and it belongs to another account'}, so nothing is written there. Make it private with: chmod 700 "${quoted}". Nothing was written.`;
}

/**
 * A file the script reads or writes for Claude must sit directly in the plugin's data folder, and be a plain file:
 * not a link, and not in a folder below or beside it. The folder is compared by identity on disk, as a name can be
 * spelled in more than one way. Anything else is refused, so a mistaken or misled call cannot read or overwrite
 * other files. `write` allows a file that does not exist yet.
 */
export function dataFile(dataDir, file, flag, write = false) {
  if (!dataDir) fail(`${flag} needs --data-dir`);
  let folder;
  try { folder = fs.statSync(dataDir, { bigint: true }); } catch { fail(`The data folder ${dataDir} does not exist.`); }
  const full = path.resolve(String(file));
  let st = null;
  try { st = fs.lstatSync(full, { bigint: true }); } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    if (!write) fail(`${flag}: ${file} does not exist.`);
  }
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
export const WORK = {
  id: /^[0-9a-f]{12}$/,
  kinds: {
    review: '.json', observed: '.json', settings: '.json', transfer: '.json', snapshot: '.json',
    'note-draft': '.txt', 'standup-page': '.html', 'standup-aliases': '.json', 'standup-project': '.txt', 'standup-repos': '.json',
    approved: '.json', 'queue-done': '.json', declaration: '.json', 'page-old': '.html', 'page-new': '.html', posted: '.json',
    // An event of the watch: written by its monitor, read when Claude runs the command the monitor printed.
    'watch-event': '.json',
    'watch-last': '.json',
    // The commits each report of the watch showed, so that another report does not ask about them again.
    'watch-claims': '.json',
    // The queued entries a run was shown, written by --format-pending for --queue-entries of the same run.
    'queue-shown': '.json',
  },
  // The names these files had before: one for every run, or with six characters that Claude picked.
  old: [
    /^(note-draft\.txt|standup-page\.html|standup-aliases\.json|standup-project\.txt|page-old\.html|page-new\.html)$/,
    /^approved-\d{4}-\d\d-\d\d-[a-z0-9]{6}\.json$/,
    /^(queue-done|declaration)-[a-z0-9]{6}\.json$/,
  ],
  staleMs: 24 * 60 * 60 * 1000,
};
export const newRunId = () => randomBytes(6).toString('hex');

/** The part of a working file's name between `<kind>-` and its ending: the run id, when it is one. */
function workIdIn(name, kind) {
  const ext = WORK.kinds[kind];
  return name.startsWith(kind + '-') && name.endsWith(ext) ? name.slice(kind.length + 1, name.length - ext.length) : null;
}

/** Whether a file has the name of a run's working file. */
export const isWorkFile = (name) => Object.keys(WORK.kinds).some((kind) => WORK.id.test(workIdIn(name, kind) ?? ''));

/**
 * The run id of a working file, which must be named `<kind>-<run><ext>`. Any other name is refused: the names
 * every run shared before, a name whose id was left empty or not filled in, and, with `run`, a file of another run.
 */
export function workFileId(file, kind, flag, run) {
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
export function readRepos(dataDir, file) {
  const full = dataFile(dataDir, file, '--repos-file');
  workFileId(full, 'standup-repos', '--repos-file');
  let list;
  try { list = JSON.parse(readChecked(full)); } catch { fail(`--repos-file: ${file} is not valid JSON. Nothing was read.`); }
  if (!Array.isArray(list) || list.length > ALIAS_LIMIT.count || !list.every((n) => typeof n === 'string')) fail(`--repos-file: ${file} must hold the list of repository names that --standup wrote. Nothing was read.`);
  // Compared exactly, as the page compares project names: it tells Acme from ACME, and they can be two clients.
  // A repository whose name differs from a wanted one only in capitals or spaces is left out. It is remembered
  // in `near`, under the wanted name, so that the run can say how many were left out for that reason.
  const names = new Set(list);
  const loose = (name) => tidy(name).toLowerCase();
  const close = new Map(list.map((n) => [loose(n), n]));
  const keep = (repo) => {
    if (typeof repo !== 'string') return false;
    if (names.has(repo)) return true;
    if (close.has(loose(repo))) keep.near.set(repo, close.get(loose(repo)));
    return false;
  };
  keep.near = new Map();
  return keep;
}

/**
 * A run that was killed leaves its working files behind, and a note's draft holds the text before redaction.
 * A working file is read moments after it is written, so one a day old belongs to no run: it is removed, under
 * its run's name or a name these files had before. Nothing reads a leftover: entries that could not be posted
 * are in the queue. Nothing else in the folder is touched.
 */
export function sweepWorkFiles(dataDir) {
  if (!dataDir) return;
  let items;
  try { items = fs.readdirSync(dataDir, { withFileTypes: true }); } catch { return; }
  const now = Date.now();
  // The old names are plain (page-old.html, note-draft.txt): in a folder given by hand they can be someone's own
  // files, so they are removed in a plugin data folder only. A name with a run id is the plugin's anywhere.
  const oldNames = isPluginDataFolder(dataDir);
  for (const d of items) {
    if (!d.isFile()) continue;                                    // a link or a folder is never a working file
    const mine = (oldNames && WORK.old.some((re) => re.test(d.name))) || isWorkFile(d.name);
    if (!mine) continue;
    const full = path.join(dataDir, d.name);
    try {
      if (now - fs.lstatSync(full).mtimeMs > WORK.staleMs) removePrivate(full);
    } catch (e) {
      if (e.code !== 'ENOENT') process.stderr.write(`shiplog: could not clean up ${full}. Check the file permissions.\n`);
    }
  }
}
