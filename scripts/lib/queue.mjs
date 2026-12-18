// shiplog digest: Entries queued for the next post (pending.jsonl).
import path from 'node:path';
import { fail } from './shared.mjs';
import { ensureDir, readPrivate, readChecked, replacePrivate, withLock, appendPrivate, removePrivate } from './data-folder.mjs';
import { entryKey, historicalReader } from './entries.mjs';

function pendingFile(dataDir) { return path.join(dataDir, 'pending.jsonl'); }

/**
 * The copy of the entries a run is about to queue, with secrets hidden: written before the queue is read, removed
 * once the entries are queued. A queue that cannot be written leaves it for the user. Its name is not a working
 * file's, so the cleanup of a day later leaves it alone.
 */
export const keptCopy = (dataDir, run) => path.join(dataDir, 'unqueued-' + run + '.json');
export const keptRun = (file) => /^unqueued-([0-9a-f]{12})\.json$/.exec(path.basename(String(file)))?.[1] ?? null;

/**
 * The queued entries a run was shown, as --format-pending printed them for it. A run queues over a queued entry
 * only when that entry is still the one it was shown: another run may have queued a newer version meanwhile.
 * Written by the script itself, never by Claude. A run that has none was shown an empty queue.
 */
export const shownCopy = (dataDir, run) => path.join(dataDir, 'queue-shown-' + run + '.json');
export function recordShown(dataDir, run, entries) {
  replacePrivate(shownCopy(dataDir, run), JSON.stringify(entries) + '\n');
}
export function readShown(dataDir, run) {
  let text;
  try { text = readChecked(shownCopy(dataDir, run)); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  let list;
  try { list = JSON.parse(text); } catch { list = null; }
  if (!Array.isArray(list) || !list.every((e) => e && typeof e === 'object' && !Array.isArray(e))) fail(`${shownCopy(dataDir, run)} is not what --format-pending wrote. Nothing was queued: delete it, show the queue again and queue then.`);
  return list;
}

/**
 * Queued entries, redacted as they would be today: one queued by an earlier version was saved before redaction,
 * or under older rules. The file is not written here; every command that rewrites it stores what was read.
 * Lines that cannot be read are returned apart, as `damaged`, so that nothing is lost unseen.
 */
export function readPending(dataDir) {
  const readEntry = historicalReader();
  const out = [];
  out.damaged = [];
  if (!dataDir) return out;
  for (const line of (readPrivate(pendingFile(dataDir)) ?? '').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(readEntry(JSON.parse(line)).entry); } catch { out.damaged.push(line); }
  }
  return out;
}

/** Move unreadable lines to a file of their own, where a person can still recover them. */
export function setAsideDamaged(dataDir, damaged, name = 'pending-unreadable.txt') {
  if (!damaged.length) return 0;
  ensureDir(dataDir);
  appendPrivate(path.join(dataDir, name), damaged.join('\n') + '\n');
  return damaged.length;
}

/**
 * Remove from the queue the entries a run was shown and then posted or dropped. An entry is removed only when
 * it is still queued exactly as it was shown: one queued in the meantime, or a newer wording of one, stays.
 */
export function dropQueued(dataDir, entries) {
  const done = new Set(entries.map((e) => JSON.stringify(e)));
  return withLock(dataDir, () => {
    const queued = readPending(dataDir);
    const keep = queued.filter((e) => !done.has(JSON.stringify(e)));
    const aside = setAsideDamaged(dataDir, queued.damaged);
    if (keep.length) replacePrivate(pendingFile(dataDir), keep.map((e) => JSON.stringify(e)).join('\n') + '\n');
    else removePrivate(pendingFile(dataDir));
    return { dropped: queued.length - keep.length, count: keep.length, aside };
  });
}

/** Empty the queue. Lines that could not be read are set aside first. */
export function clearQueue(dataDir) {
  if (!dataDir) fail('--queue-clear needs --data-dir');
  return withLock(dataDir, () => {
    const aside = setAsideDamaged(dataDir, readPending(dataDir).damaged);
    removePrivate(pendingFile(dataDir));
    return aside;
  });
}

/**
 * Add entries to the queue. With `replace` they take the place of the queue: emptied and filled while holding
 * the one lock, so an entry another run queues at that moment is never written between the two and then lost.
 * Otherwise an entry takes the place of a queued one of the same identity only when that one is still as `shown`,
 * the queued entries this run was shown. A draft this run did not change leaves the queued version alone, and so
 * does one already queued as it is. Any other draft is not queued: it is returned in `conflicts`, beside the queued
 * version (null when it left the queue). The same draft queued again conflicts again, until the run is shown the queue.
 */
export function queueEntries(dataDir, entries, replace = false, shown = []) {
  if (!dataDir) fail('--queue-entries needs --data-dir');
  return withLock(dataDir, () => {
    // The same date and ticket is the same work: the later wording replaces the queued one, as it does on the page.
    const queued = readPending(dataDir);
    const byKey = new Map();
    for (const e of replace ? [] : queued) byKey.set(entryKey(e), e);
    const seen = new Map(shown.map((e) => [entryKey(e), JSON.stringify(e)]));
    const mine = new Set(), conflicts = [];
    for (const e of entries) {
      const key = entryKey(e), text = JSON.stringify(e);
      const now = byKey.has(key) ? JSON.stringify(byKey.get(key)) : null, was = seen.get(key) ?? null;
      if (replace || mine.has(key) || now === was) { byKey.set(key, e); mine.add(key); }
      else if (now !== text && text !== was) conflicts.push({ draft: e, queued: byKey.get(key) ?? null });
    }
    const all = [...byKey.values()];
    const aside = setAsideDamaged(dataDir, queued.damaged);
    if (all.length) replacePrivate(pendingFile(dataDir), all.map((e) => JSON.stringify(e)).join('\n') + '\n');
    else removePrivate(pendingFile(dataDir));
    return { count: all.length, aside, conflicts };
  });
}
