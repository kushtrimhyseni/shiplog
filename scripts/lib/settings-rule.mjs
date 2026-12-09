// shiplog digest: The rule that decides who may read and write the page settings.
import path from 'node:path';
import { isPlainMap } from './shared.mjs';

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
