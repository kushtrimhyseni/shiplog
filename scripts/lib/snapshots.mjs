// Return whole records only. A continuation always reads the original snapshot.
import path from 'node:path';
import { dataFile, readChecked, writePrivate, WORK } from './data-folder.mjs';
import { OUTPUT_BUDGET } from './shared.mjs';

function location(dir, id, create) {
  if (!dir || !WORK.id.test(id)) throw new Error('Expected --data-dir and a valid snapshot run ID');
  return dataFile(dir, path.join(dir, 'snapshot-' + id + '.json'), '--snapshot', create);
}

function paginate(data, id, offset) {
  const { entries, pending, lines, ...header } = data;
  const result = offset ? {} : header;
  if (lines) result.lines = [];
  else result.entries = [];
  const fields = lines ? ['lines'] : ['entries', 'pending'];
  let index = 0;
  let size = JSON.stringify(result).length + 100;
  if (size >= OUTPUT_BUDGET) throw new Error('Too many project names to display safely. Narrow the project selection.');
  for (const key of fields) {
    for (const value of data[key] ?? []) {
      if (index++ < offset) continue;
      size += JSON.stringify(value).length + 1;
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
  if (first.next) writePrivate(location(dir, id, true), JSON.stringify(data), true);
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
