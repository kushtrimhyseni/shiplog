// shiplog digest: Entries queued for the next post (pending.jsonl).
import path from 'node:path';
import { fail } from './shared.mjs';
import { ensureDir, readPrivate, replacePrivate, withLock, appendPrivate, removePrivate } from './data-folder.mjs';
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
 */
export function queueEntries(dataDir, entries, replace = false) {
  if (!dataDir) fail('--queue-entries needs --data-dir');
  return withLock(dataDir, () => {
    // The same date and ticket is the same work: the later wording replaces the queued one, as it does on the page.
    const queued = readPending(dataDir);
    const byKey = new Map();
    for (const e of [...(replace ? [] : queued), ...entries]) byKey.set(entryKey(e), e);
    const all = [...byKey.values()];
    const aside = setAsideDamaged(dataDir, queued.damaged);
    replacePrivate(pendingFile(dataDir), all.map((e) => JSON.stringify(e)).join('\n') + '\n');
    return { count: all.length, aside };
  });
}
