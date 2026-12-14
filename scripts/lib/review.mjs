// Compare the two artifact observations supplied by the skill. The host still
// controls publishing and must supply a current revision for a conditional edit.
import path from 'node:path';
import { dataFile, readChecked, workFileId } from './data-folder.mjs';
import { loadConfig, refuseDamagedConfig } from './config.mjs';
import { pageLine, redactEntry } from './entries.mjs';

function observation(file, target) {
  let record;
  try { record = JSON.parse(readChecked(file)); } catch { throw new Error('Unreadable publication review'); }
  const { artifact, owner, audience, revision, entries } = record ?? {};
  if (!target || target !== artifact || ![owner, audience, revision].every(v => typeof v === 'string' && v.trim()) ||
      !Array.isArray(entries) || entries.length === 0) throw new Error('Missing or changed publication destination, revision or entries');
  const lines = entries.map(obj => {
    const safe = redactEntry(obj).entry;
    if (Object.keys(obj).length !== Object.keys(safe).length || Object.keys(obj).some(k => obj[k] !== safe[k])) {
      throw new Error('Review the formatted entries before publishing');
    }
    return pageLine(safe);
  });
  return JSON.stringify([artifact, owner, audience, revision, lines]);
}

export function checkPost(dir, current) {
  const observed = dataFile(dir, current, '--check-post');
  const run = workFileId(observed, 'observed', '--check-post');
  const review = dataFile(dir, path.join(dir, 'review-' + run + '.json'), '--check-post');
  const { artifact } = loadConfig(dir);
  refuseDamagedConfig('artifact');
  if (observation(review, artifact) !== observation(observed, artifact)) {
    throw new Error('The destination, sharing, revision or entries changed. Review again before posting.');
  }
  return { same: true };
}
