// shiplog digest: Approved entries: cleaning, keys, page lines and reading entry files.
import fs from 'node:fs';
import { fail, TEXT_FIELDS, tidy, wholeChars } from './shared.mjs';
import { realDate } from './dates.mjs';
import { settle } from './redact.mjs';

/* ---------------------------------------------------------------- entries */

const ENTRY_TYPES = ['bug', 'feature', 'refactor', 'chore', 'review', 'other'];
export const ENTRY_TEXT = ['ticket', 'repo', 'title', 'problem', 'fix', 'why'];

const NO_TITLE = '(no title)';   // what the page shows for an entry with no title
/**
 * A line of the page as the page itself reads it: the page trims the date, and shows an entry with no title as
 * "(no title)". A line corrected by hand in that form is an entry on the page, so the rebuild and the standup read
 * it as one too, instead of keeping it as a note and bringing back the earlier wording it replaced.
 */
export function asThePageReadsIt(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const out = { ...obj };
  if (typeof out.date === 'string') out.date = out.date.trim();
  if (out.title === undefined || out.title === null || !tidy(out.title)) out.title = NO_TITLE;
  return out;
}
export function cleanEntry(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('An entry must be a JSON object');
  if (!realDate(obj.date)) throw new Error(`An entry needs a real date as YYYY-MM-DD, got "${obj.date}"`);
  const out = { date: String(obj.date), ticket: '' };
  for (const [f, max] of Object.entries(TEXT_FIELDS)) {
    if (obj[f] === undefined || obj[f] === null) continue;
    let text = tidy(obj[f]);
    // Half of a two-part character in a ticket id breaks the link a page builds from it: it becomes U+FFFD.
    if (f === 'ticket') text = text.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd');
    if (text || f === 'ticket') out[f] = wholeChars(text, max);
  }
  if (!out.title) throw new Error('An entry needs a title');
  const type = String(obj.type ?? '').toLowerCase();
  out.type = ENTRY_TYPES.includes(type) ? type : 'other';
  const h = Number(obj.hours);
  if (obj.hours !== undefined && obj.hours !== null && obj.hours !== '' && Number.isFinite(h) && h > 0) out.hours = Math.round(h * 100) / 100;
  if (out.hours !== undefined && obj.hoursSource === 'session') out.hoursSource = 'session';
  const ordered = {};
  for (const k of ['date', 'ticket', 'repo', 'title', 'type', 'problem', 'fix', 'why', 'hours', 'hoursSource']) if (out[k] !== undefined) ordered[k] = out[k];
  return ordered;
}

/** Two entries are the same work when they share a date and a ticket (and a repository, for issue numbers), or a date and a title when there is no ticket. */
export function entryKey(e) {
  const ticket = String(e.ticket ?? '').trim().toUpperCase();
  if (!ticket) return `${e.date}|n:${String(e.title ?? '').trim().toLowerCase()}`;
  // An issue number such as #12 is only unique inside its repository.
  const repo = ticket.startsWith('#') ? '@' + String(e.repo ?? '').trim().toLowerCase() : '';
  return `${e.date}|t:${ticket}${repo}`;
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
  cleanEntry(obj);   // refuses what is not an entry, in its own words
  const copy = { ...obj }, changed = [];
  for (const f of ENTRY_PROSE) {
    if (obj[f] === undefined || obj[f] === null) continue;
    // Redacted before the text is cut to its length, so that a cut never leaves half a secret no rule knows.
    copy[f] = settle(obj[f], TEXT_FIELDS[f]);
    // Only what redaction changed is reported: a long text that was merely cut is not shown for a second yes.
    if (copy[f] !== settle(obj[f], TEXT_FIELDS[f], false)) changed.push(f);
  }
  return { entry: cleanEntry(copy), changed };
}

/**
 * The entries of a file. With `hide`, as they are posted or queued: redacted, with `redacted` naming what was
 * changed, [{entry, fields}]. Without it, as they were written: to find queued entries exactly as they were shown.
 */
export function readEntriesFile(file, hide = false) {
  let data;
  // The reason is given without the text of the file: an error from the JSON reader quotes the start of it.
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { fail(`Could not read ${file}.`); }
  try { data = JSON.parse(text); } catch { fail(`${file} is not valid JSON. It must hold a JSON array of entries.`); }
  const list = Array.isArray(data) ? data : [data];
  if (!list.length) fail(`${file} holds no entries`);
  const redacted = [];
  const out = list.map((e, i) => {
    try {
      if (!hide) return cleanEntry(e);
      const r = redactEntry(e);
      if (r.changed.length) redacted.push({ entry: i + 1, fields: r.changed });
      return r.entry;
    } catch (err) { return fail(`Entry ${i + 1} in ${file}: ${err.message}`); }
  });
  out.redacted = redacted;
  return out;
}
