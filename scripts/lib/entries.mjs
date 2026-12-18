// shiplog digest: Approved entries: cleaning, keys, page lines and reading entry files.
import { createHash } from 'node:crypto';
import { readChecked } from './data-folder.mjs';
import { fail, oneLine, projectName, TEXT_FIELDS, tidy, wholeChars } from './shared.mjs';
import { realDate } from './dates.mjs';
import { settle } from './redact.mjs';

/* ---------------------------------------------------------------- entries */

const ENTRY_TYPES = ['bug', 'feature', 'refactor', 'chore', 'review', 'other'];
export const ENTRY_TEXT = ['ticket', 'repo', 'title', 'problem', 'fix', 'why'];

const NO_TITLE = '(no title)';   // what the page shows for an entry with no title
const ENTRY_ID = /^[a-f0-9]{12}-[1-9]\d{0,5}$/;
/** An id as the page reads it: trimmed, and '' when it is not a valid one. */
export const pageEntryId = (v) => { const id = String(v ?? '').trim(); return ENTRY_ID.test(id) ? id : ''; };
/**
 * A line of the page as the page itself reads it: the page trims the date and the id, passes over an id that is
 * not valid, and shows an entry with no title as "(no title)". A line corrected by hand in that form is an entry
 * on the page, so the rebuild and the standup read it as one too, instead of keeping it as a note. The page also
 * shows a project name of any length. One too long to store is shortened as the digest shortens it; a new entry
 * with such a name is still refused (`redactEntry`).
 */
export function asThePageReadsIt(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const out = { ...obj };
  if (typeof out.date === 'string') out.date = out.date.trim();
  out.entryId = pageEntryId(out.entryId);
  if (!out.entryId) delete out.entryId;
  if (out.repo !== undefined && out.repo !== null) out.repo = projectName(out.repo, oneLine);
  if (out.title === undefined || out.title === null || !tidy(out.title)) out.title = NO_TITLE;
  return out;
}
// The project name keeps its inner spaces, as the page reads it; the other texts are tidied.
const fieldText = (f, value) => (f === 'repo' ? oneLine(value) : tidy(value));
export function cleanEntry(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('An entry must be a JSON object');
  if (!realDate(obj.date)) throw new Error(`An entry needs a real date as YYYY-MM-DD, got "${obj.date}"`);
  const out = { date: String(obj.date), ticket: '' };
  for (const [f, max] of Object.entries(TEXT_FIELDS)) {
    if (obj[f] === undefined || obj[f] === null) continue;
    let text = fieldText(f, obj[f]);
    // Half of a two-part character in a ticket id breaks the link a page builds from it: it becomes U+FFFD.
    if (f === 'ticket') text = text.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd');
    if (text || f === 'ticket') out[f] = wholeChars(text, max);
  }
  if (!out.ticket && obj.entryId !== undefined) {
    if (typeof obj.entryId !== 'string' || !ENTRY_ID.test(obj.entryId)) throw new Error('Invalid entryId');
    out.entryId = obj.entryId;
  }
  if (!out.title) throw new Error('An entry needs a title');
  const type = String(obj.type ?? '').toLowerCase();
  out.type = ENTRY_TYPES.includes(type) ? type : 'other';
  const h = Number(obj.hours);
  if (obj.hours !== undefined && obj.hours !== null && obj.hours !== '' && Number.isFinite(h) && h > 0) out.hours = Math.round(h * 100) / 100;
  if (out.hours !== undefined && obj.hoursSource === 'session') out.hoursSource = 'session';
  const ordered = {};
  for (const k of ['date', 'ticket', 'repo', 'entryId', 'title', 'type', 'problem', 'fix', 'why', 'hours', 'hoursSource']) if (out[k] !== undefined) ordered[k] = out[k];
  return ordered;
}

// Template 13 uses the same tuple. Preserve the original repository spelling.
export function entryKey(e) {
  const ticket = String(e.ticket ?? '').trim().toUpperCase();
  const repo = String(e.repo ?? '').trim();
  const identity = ticket ? ['ticket', ticket, ticket.startsWith('#') ? repo : '']
    : e.entryId ? ['id', repo, e.entryId] : ['title', repo, String(e.title ?? '').trim().toLowerCase()];
  return e.date + '|' + JSON.stringify(identity);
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

/**
 * An approved entry as it is posted or queued. Claude writes it with the whole session in view, so the texts
 * it wrote pass through redaction once more: this is the last step before they leave the machine. The project
 * and the ticket are left as they are, since entries are matched by them. Returns the entry and the names of
 * the texts redaction changed, so that the person can be shown what will be posted.
 */
const ENTRY_PROSE = ['title', 'problem', 'fix', 'why'];
export function redactEntry(obj) {
  cleanEntry(obj);
  for (const field of ['repo', 'ticket']) {
    if (fieldText(field, obj[field] ?? '').length > TEXT_FIELDS[field]) throw new Error(field + ' is too long');
  }
  const copy = { ...obj }, changed = [];
  for (const f of ENTRY_PROSE) {
    if (obj[f] === undefined || obj[f] === null) continue;
    // Redacted before the text is cut to its length, so that a cut never leaves half a secret no rule knows.
    copy[f] = settle(obj[f], TEXT_FIELDS[f]);
    // Formatting changes are reported separately from redactions.
    if (copy[f] !== settle(obj[f], TEXT_FIELDS[f], false)) changed.push(f);
  }
  return { entry: cleanEntry(copy), changed };
}

// Legacy titles doubled as IDs. Redaction or clipping can make unrelated
// titles identical. Derive replacement IDs only from the already safe entry,
// distinguishing even identical redacted rows by their occurrence in the file.
export function historicalReader() {
  const seen = new Map();
  return obj => {
    const result = redactEntry(obj);
    const e = result.entry;
    if (!e.entryId && !e.ticket && String(obj.title).trim() !== e.title) {
      const hash = createHash('sha256').update(pageLine(e)).digest('hex').slice(0, 12);
      const n = (seen.get(hash) ?? 0) + 1;
      seen.set(hash, n);
      result.entry = cleanEntry({ ...e, entryId: hash + '-' + n });
    }
    return result;
  };
}

/**
 * The entries of a file. With `hide`, as they are posted or queued: redacted, with `redacted` naming what was
 * changed, [{entry, fields}]. Without it, as they were written: to find queued entries exactly as they were shown.
 */
export function readEntriesFile(file, hide = false) {
  let data;
  // The reason is given without the text of the file: an error from the JSON reader quotes the start of it.
  let text;
  try { text = readChecked(file); } catch { fail(`Could not read ${file}.`); }
  try { data = JSON.parse(text); } catch { fail(`${file} is not valid JSON. It must hold a JSON array of entries.`); }
  const list = Array.isArray(data) ? data : [data];
  if (!list.length) fail(`${file} holds no entries`);
  const redacted = [], normalized = [];
  const out = list.map((e, i) => {
    try {
      if (!hide) return cleanEntry(e);
      const r = redactEntry(e);
      const fields = Object.keys(e).filter((key) => e[key] !== r.entry[key] && !r.changed.includes(key));
      if (fields.length) normalized.push({ entry: i + 1, fields: fields.map(k => Object.hasOwn(r.entry, k) || ENTRY_TEXT.includes(k) ? k : 'removed field') });
      if (r.changed.length) redacted.push({ entry: i + 1, fields: r.changed });
      return r.entry;
    } catch (err) { return fail(`Entry ${i + 1} in ${file}: ${err.message}`); }
  });
  out.redacted = redacted;
  out.normalized = normalized;
  return out;
}
