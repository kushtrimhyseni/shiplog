// shiplog digest: Notes taken during the day (notes.jsonl).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { REDACT_INPUT_CHARS, fail, ymd, hm, TEXT_FIELDS, tidy, projectName, wholeChars, capList } from './shared.mjs';
import { realDate } from './dates.mjs';
import { replacePrivate, withLock, appendPrivate, workFileId } from './data-folder.mjs';
import { redact, settle } from './redact.mjs';
import { setAsideDamaged } from './queue.mjs';
import { repoRoot, remoteName } from './git.mjs';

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
export function readNotes(dataDir) {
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

export const dayNotes = (notes, label) => notes.filter((n) => n.date === label).map(({ id, time, text, repo }) => ({ id, time, text, repo }));

/** How many notes each other day still holds, oldest first, so that notes from a day never logged are not forgotten. */
export function notesOtherDays(notes, label) {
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
export function addNote(dataDir, file, useGit) {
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
export function clearNotes(dataDir, label, ids) {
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
