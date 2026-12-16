// All paths supplied by the artifact tool arrive in JSON. Only an owned, regular
// temporary Work Log may come in. Only a newly created scratch directory may go out.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dataFile, workFileId, readChecked, writePrivate } from './data-folder.mjs';
import { dataLines } from './page.mjs';

function scratchPath(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('Expected an absolute temporary path');
  const resolved = fs.realpathSync(file);
  const roots = [os.tmpdir()];
  if (process.platform !== 'win32') roots.push('/tmp');
  const inside = roots.some(root => {
    const rel = path.relative(fs.realpathSync(root), resolved);
    return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
  });
  if (!inside || fs.lstatSync(file).isSymbolicLink()) throw new Error('Expected a temporary file or folder without links');
  return resolved;
}

export function transfer(dir, request, templateFile) {
  const file = dataFile(dir, request, '--transfer');
  const run = workFileId(file, 'transfer', '--transfer');
  let task;
  try { task = JSON.parse(readChecked(file)); } catch { throw new Error('Invalid transfer request'); }
  const scratch = scratchPath(task?.path);
  // The artifact tool sends no file from the plugin's own folder or its data folder, so what it publishes is copied out.
  if (task.action === 'publish' || task.action === 'create') {
    const page = task.action === 'create' ? fs.readFileSync(templateFile, 'utf8')
      : readChecked(dataFile(dir, path.join(dir, `page-new-${run}.html`), '--transfer'));
    const dest = path.join(scratch, 'shiplog-publish-' + run);
    // Never reused: the folder sits where other programs can write, and only one made here is known to hold this page alone.
    try { fs.mkdirSync(dest, { mode: 0o700 }); } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      throw new Error(`${dest} is already there, from an earlier publish request of this run. Delete that folder, then run this again.`);
    }
    writePrivate(path.join(dest, 'index.html'), page, true);
    return { ok: true, directory: dest };
  }
  if (!['standup','rebuild'].includes(task.action)) throw new Error('Unknown transfer action');
  const kind = task.action === 'standup' ? 'standup-page' : 'page-old';
  const dest = dataFile(dir, path.join(dir, kind + '-' + run + '.html'), '--transfer', true);
  if (fs.statSync(scratch).size > 16 * 1024 * 1024) throw new Error('Downloaded file is too large');
  const page = readChecked(scratch);
  if (!dataLines(page)) throw new Error('Expected a Work Log');
  // A repeat replaces this run's own earlier copy: the page is read back into the same file after publishing.
  writePrivate(dest, page);
  return { ok: true };
}
