// Return whole records only. A continuation always reads the original snapshot.
import path from 'node:path';
import { dataFile, readChecked, writePrivate, WORK } from './data-folder.mjs';
import { OUTPUT_BUDGET } from './shared.mjs';

function location(dir, id, create) {
  if (!dir || !WORK.id.test(id)) throw new Error('Expected --data-dir and a valid snapshot run ID');
  return dataFile(dir, path.join(dir, 'snapshot-' + id + '.json'), '--snapshot', create);
}

// Reserve space for the cursor and separators. Validate new lines against the largest
// first-page header, even when the queue currently has no unreadable lines.
const pageOverhead = header => JSON.stringify(header).length + 100;
const recordSize = value => JSON.stringify(value).length + 1;
const queueOverhead = pageOverhead({
  pendingCount: Number.MAX_SAFE_INTEGER, unreadableQueueLines: Number.MAX_SAFE_INTEGER, lines: []
});

export function checkQueueLine(line, index) {
  if (queueOverhead + recordSize(line) > OUTPUT_BUDGET) {
    throw new Error(`Entry ${index + 1} exceeds the queue snapshot budget. Shorten it before approving.`);
  }
}

function paginate(data, id, offset) {
  const { entries, pending, lines, ...header } = data;
  const result = offset ? {} : header;
  if (lines) result.lines = [];
  else result.entries = [];
  const fields = lines ? ['lines'] : ['entries', 'pending'];
  let index = 0;
  let size = pageOverhead(result);
  if (size >= OUTPUT_BUDGET) throw new Error('Too many project names to display safely. Narrow the project selection.');
  for (const key of fields) {
    for (const value of data[key] ?? []) {
      if (index++ < offset) continue;
      size += recordSize(value);
      if (size > OUTPUT_BUDGET || result[key]?.length >= 40) {
        if (index === offset + 1) throw new Error('One record exceeds the output budget. Shorten it before approving.');
        if (!id) throw new Error('Output is too long. Repeat with --snapshot RUN and follow every next cursor.');
        result.next = id + ':' + (index - 1);
        return result;
      }
      (result[key] ??= []).push(value);
    }
  }
  if (offset && offset >= index) throw new Error('Invalid snapshot offset');
  return result;
}

export function snapshot(dir, id, data) {
  const first = paginate(data, id, 0);
  if (!first.next) return first;
  const file = location(dir, id, true), text = JSON.stringify(data);
  let kept = null;
  try { kept = readChecked(file); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  // A cursor must read the data of the page that gave it, so a snapshot is repeated as it is and never replaced.
  if (kept === null) writePrivate(file, text, true);
  else if (kept !== text) throw new Error(`This run already has a snapshot of other data, and a page of it may still be open. Delete ${path.basename(file)} in the data folder, then run this again and read every page anew.`);
  return first;
}
export function continuation(dir, token) {
  const match = /^([a-f0-9]{12}):([1-9]\d{0,8})$/.exec(token);
  if (!match) throw new Error('Invalid snapshot cursor');
  let data;
  const file = location(dir, match[1], false);
  try { data = JSON.parse(readChecked(file)); } catch { throw new Error('Unreadable snapshot'); }
  return paginate(data, match[1], Number(match[2]));
}
