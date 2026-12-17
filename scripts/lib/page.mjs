// shiplog digest: The Work Log page: its data block, and rebuilding the page on a new template.
import { REDACT_INPUT_CHARS, clip, capList, isPlainMap } from './shared.mjs';
import { settle } from './redact.mjs';
import { ENTRY_TEXT, cleanEntry, entryKey, pageLine, historicalReader, redactEntry, asThePageReadsIt, pageEntryId } from './entries.mjs';
import { realDate } from './dates.mjs';

const MARKER = '#APPEND-NEW-ENTRIES-ABOVE';
const UNREADABLE_NOTE = '# UNREADABLE LINE KEPT FROM THE OLD PAGE: ';
export const TEMPLATE_VERSION = /<meta name="worklog-template" content="(\d+)">/;
// The artifact server publishes a page over one that had its base style inside a document of its own that sets
// that style, and keeps doing so on every later publish. Served, the page is this opening, the page's own
// document, and this closing, exactly.
const SERVER_WRAPPER = [
  '<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1"><style>:root{color-scheme:light}body{margin:0;padding:0;font:14px -apple-system,BlinkMacSystemFont,sans-serif;background:#fff;color:#000}img{max-width:100%}[hidden]:not([hidden=until-found i]){display:none!important}</style></head><body>\n',
  '\n</body></html>',
];

// Accept the plugin's current and legacy script elements. Skip comments, quoted
// attributes and raw script bodies. Refuse multiple sources of truth.
function dataBlock(html) {
  const tags = /<!--|<[a-zA-Z][\w:-]*(?=[\s/>])/g;
  const attrs = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let found = null, match;
  while ((match = tags.exec(html))) {
    if (match[0] === '<!--') {
      const end = html.indexOf('-->', tags.lastIndex);
      if (end < 0) throw new Error('Unclosed HTML comment');
      tags.lastIndex = end + 3;
      continue;
    }
    const tag = match[0].slice(1).toLowerCase();
    let end = tags.lastIndex;
    for (; end < html.length && html[end] !== '>'; end++) {
      if (html[end] === '"' || html[end] === "'") {
        end = html.indexOf(html[end], end + 1);
        if (end < 0) throw new Error('Unclosed attribute');
      }
    }
    if (end >= html.length) throw new Error('Unclosed HTML tag');
    const ids = [...html.slice(tags.lastIndex, end).matchAll(attrs)]
      .filter(a => a[1].toLowerCase() === 'id').map(a => a[2] ?? a[3] ?? a[4]);
    tags.lastIndex = end + 1;
    if (!['script', 'style', 'textarea', 'title'].includes(tag)) continue;
    const close = new RegExp('</' + tag + '\\s*>', 'ig');
    close.lastIndex = end + 1;
    const last = close.exec(html);
    if (!last) throw new Error('Missing closing tag for ' + tag);
    tags.lastIndex = close.lastIndex;
    if (tag !== 'script' || !ids.includes('worklog-data')) continue;
    if (found || ids.length !== 1) throw new Error('Ambiguous Work Log data block');
    const start = end + 1;
    found = { before: html.slice(0, start).split('\n').length, block: html.slice(start, last.index),
      start, end: last.index, whole: html.slice(0, match.index).trim() !== '' || html.slice(tags.lastIndex).trim() !== '' };
  }
  return found;
}

/** Lines of the data block of a Work Log page that hold entries: [{n, text}]. Notes and the old wrapper are left out. */
export function dataLines(html) {
  const found = dataBlock(html);
  if (!found) return null;
  const { before, block } = found;
  // The first page format wrapped the entries in a script array with a comment block above it.
  const legacy = /^\s*window\.WORKLOG\s*=\s*\[\s*$/m.test(block);
  const out = [];
  let inComment = false;
  block.split('\n').forEach((raw, i) => {
    const text = raw.trim();
    if (!text) return;
    if (legacy) {
      // Only whole comment lines are skipped. A line holding an entry is never touched, whatever its text contains.
      if (inComment) { if (text.endsWith('*/')) inComment = false; return; }
      if (text.startsWith('/*')) {
        const close = text.indexOf('*/', 2);
        if (close < 0) { inComment = true; return; }          // a comment block opens here
        if (close === text.length - 2) return;                // a whole-line comment
        // A comment followed by more text on the same line: the line is kept and judged like any other.
      }
      if (/^(?:window\.WORKLOG\s*=\s*\[|\];?|\*\/)$/.test(text)) return;
    } else if (text.startsWith('#')) {
      // Notes are not entries. The one kind that is carried over is a line an earlier rebuild could not read.
      if (text.startsWith(UNREADABLE_NOTE)) out.push({ n: before + i, text, note: true });
      return;
    }
    out.push({ n: before + i, text });
  });
  return out;
}

const str = (v) => (v === null || v === undefined ? '' : String(v).trim());
/**
 * A line of the data block as the page judges it: its object, its date, and `work`, which is the same for two lines
 * the page takes for the same work. Null for a line the page skips: no JSON object, no real date, or a field that
 * cannot be turned into text, or hours into a number.
 */
function pageRow(text) {
  try {
    const row = JSON.parse(text.replace(/,$/, ''));
    if (!isPlainMap(row)) return null;
    const date = str(row.date);
    if (!realDate(date)) return null;
    for (const f of [...ENTRY_TEXT, 'type']) str(row[f]);
    Number(row.hours);
    return { row, date, work: entryKey({ ...row, date, entryId: pageEntryId(row.entryId) }) };
  } catch { return null; }
}

/**
 * The lines of `dataLines` as the page shows them: of the lines for the same work only the last, in the place of
 * the first, with the lines it replaced as `earlier`. This is decided on the text as it stands. Redaction can change
 * a title, and with it which lines look like the same work, and the last line can be one that cannot be stored:
 * decided after that, an earlier wording the page hides would come back. A line the page skips stands by itself,
 * with no `row`.
 */
export function pageRows(lines) {
  const out = [], place = new Map();
  for (const l of lines) {
    const read = l.note ? null : pageRow(l.text);
    const item = { ...l, ...read, earlier: [] };
    const at = read ? place.get(read.work) : undefined;
    if (at !== undefined) { item.earlier = [...out[at].earlier, out[at]]; out[at] = item; continue; }
    if (read) place.set(read.work, out.length);
    out.push(item);
  }
  return out;
}

/**
 * Put the entries of an existing Work Log page onto the bundled template.
 *
 * A corrected entry was posted as one more line. The page shows the later line of the same work and hides the
 * earlier one, which stayed in the HTML every viewer gets. Here the earlier line is taken out: the later one
 * stands in its place, as the page showed it. Every entry also passes today's redaction, since a line posted by
 * an earlier version never did. Which line is the later one is decided before redaction, as the page decides it
 * (`pageRows`). The entries that are left are compared once more in the form they are stored in, so that a second
 * run on the page built here finds nothing more to take out. A line that cannot be read is kept as a note, redacted
 * as text, and the line it replaced does not come back.
 */
/**
 * The number of entries the page itself shows at its top ("N entries"), counted from the lines of its data block
 * by the rules of its template version: a line that reads as a JSON object, with a real
 * date no later than tomorrow and fields that are text or numbers, and one per day and ticket (an issue number such as #12 also per repository, and
 * no ticket per title). The person compares it with the live page before an update is published: the copy of the
 * data block is made by hand, and a copy that lost lines gives a smaller number. Every other count of the rebuild
 * comes from the copy itself, so it cannot show that.
 */
function shownCount(lines, legacy = false) {
  const t = new Date(), horizon = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1);
  const keys = new Set();
  for (const l of lines) {
    const read = l.note ? null : pageRow(l.text);
    if (!read || realDate(read.date) > horizon) continue;
    if (!legacy) { keys.add(read.work); continue; }
    const o = read.row, ticket = str(o.ticket);
    keys.add(read.date + '|' + (ticket ? 't:' + ticket.toUpperCase() + (ticket.charAt(0) === '#' ? '@' + str(o.repo).toLowerCase() : '') : 'n:' + str(o.title).toLowerCase()));
  }
  return keys.size;
}

/**
 * The check value of a data block, as a page on template 12 or later shows it beside its entry count: the number of
 * lines an update carries over (what `dataLines` gives), and a sum over their characters (FNV-1a, 32 bits, over the
 * text as JavaScript holds it, with a line break after each line). The page works it out from the live page and this
 * from the copy, and the person compares the two. The copy is made by hand: one that lost or changed any line gives
 * another value, also when it shows as many entries. A page keeps showing the value of its own template, so this must
 * give the same value for the same block in every later version.
 */
function pageCheck(lines) {
  let h = 0x811c9dc5;
  for (const { text } of lines) for (let i = 0; i <= text.length; i++) h = Math.imul(h ^ (i < text.length ? text.charCodeAt(i) : 10), 16777619);
  return `${lines.length}-${(h >>> 0).toString(16).padStart(8, '0')}`;
}

/** An entry named to the person: its day, its ticket and its title, after redaction. */
const named = (e) => `${e.date} ${e.ticket || 'no ticket'}: ${clip(e.title, 80)}`;

/**
 * `posted` holds the lines this run put on the page before the copy was made, when it did. The copy is made by
 * hand, and one that holds an entry but lost the correction posted after it shows as many entries as the page
 * does: no count can tell. So each posted line must be the one the copy shows for its day and ticket. A copy
 * that fails that is not complete, and no page is built from it.
 */
export function rebuildPage(oldHtml, templateHtml, posted = null) {
  const source = dataBlock(oldHtml);
  // Manual copies retain the source tag. Pages from before versioning use legacy counts.
  const from = TEMPLATE_VERSION.exec(oldHtml)?.[1] ?? null;
  if (source) {
    const rows = source.block.split('\n').map(line => line.trim()).filter(Boolean);
    const count = rows.filter(line => line === MARKER).length;
    if (count > 1 || (count && rows.at(-1) !== MARKER) ||
        (!count && Number(from) >= 12)) {
      throw new Error('The Work Log has a missing, duplicate or misplaced marker. Check the original page.');
    }
  }
  const readEntry = historicalReader();
  const lines = dataLines(oldHtml);
  if (lines === null) throw new Error('This page has no Work Log data block');
  if (templateHtml.split(MARKER).length !== 2) throw new Error('The bundled template is damaged: its marker is missing');
  // One item per line that is carried over: its text, and for an entry the line it came from and what was done to it.
  const kept = [], unreadable = [], superseded = [];
  const place = new Map();   // the same work (entryKey) -> where its line stands in `kept`
  // Each entry line's date, ticket and title after redaction, so that a reported line can be named to the person
  // by what it is: the copy of the old page that its number points into is deleted at the end of the update.
  const about = new Map();
  const safe = (text) => text.replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/APPEND-NEW-ENTRIES-ABOVE/g, 'APPEND NEW ENTRIES ABOVE');
  // A line that could not be read is kept as a note. It is in the HTML every viewer gets and can hold what an
  // entry can, so it passes redaction as text. The line is JSON text, where a quote is written \" and a line
  // break \n: the rules would not know `password: \"...\"`, so they read a copy with the escapes written out,
  // and with anything that would break the line turned into a space. When nothing is hidden, the note keeps the
  // line exactly as it stood. When something is, the note keeps the copy, redacted. That is repeated until
  // nothing more is hidden, so that a second run on the page built here leaves the note as it is. Redaction
  // reads the first 4000 characters: a longer line is cut there, so that nothing unread is kept.
  // A browser reads a carriage return inside the block as a line break, so nothing of that kind is kept.
  const oneLine = (text) => text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ');
  const plainText = (text) => oneLine(text.replace(/\\(u[0-9a-fA-F]{4}|[^])/g, (m, c) => (c.length === 5 ? String.fromCharCode(parseInt(c.slice(1), 16)) : 'nrtbf'.includes(c) ? ' ' : c)));
  // The redacted copy of a text, or null when nothing in it is hidden. Text quoted inside text is escaped more
  // than once, so the escapes are written out level by level, and each level is read by the rules. When the
  // levels do not end, the copy is kept: what could not be read to the end is not kept as it stood.
  const hiddenCopy = (text) => {
    let plain = safe(text);
    for (let level = 0; level < 8; level++) {
      const next = plainText(plain), hidden = settle(next, REDACT_INPUT_CHARS);
      if (next.length > REDACT_INPUT_CHARS || hidden !== settle(next, REDACT_INPUT_CHARS, false)) return hidden;
      if (next === plain) return null;
      plain = next;
    }
    return settle(plain, REDACT_INPUT_CHARS);
  };
  const note = (l, text) => {
    let kept = oneLine(text), redacted = false;
    for (let pass = 0; pass < 4; pass++) {
      const hidden = hiddenCopy(kept);
      if (hidden === null) break;
      kept = hidden; redacted = true;
    }
    return { text: UNREADABLE_NOTE + safe(kept), n: l.n, redacted };
  };
  const describe = (n, e) => about.set(n, { date: e.date, ticket: e.ticket || '', title: e.title });
  let notes = 0;
  for (const l of pageRows(lines)) {
    if (l.note) { kept.push(note(l, l.text.slice(UNREADABLE_NOTE.length))); notes++; continue; }
    for (const gone of l.earlier) {
      superseded.push(gone.n);
      try { describe(gone.n, redactEntry(asThePageReadsIt(gone.row)).entry); } catch { /* reported by its number alone */ }
    }
    let item = null;
    try {
      const was = asThePageReadsIt(l.row);   // without a row, cleanEntry refuses it
      const plain = cleanEntry(was), hidden = readEntry(was);
      // An entry written by hand can be longer than a field allows, or hold line breaks. It is carried over in
      // the stored form, and the line is reported so that the person can look at what was cut.
      const written = { ...was, repo: l.row.repo };   // the name before it was shortened
      const cut = ENTRY_TEXT.some((f) => typeof written[f] === 'string' && written[f].trim() !== (plain[f] ?? ''));
      item = { text: pageLine(hidden.entry), n: l.n, key: entryKey(hidden.entry), cut, redacted: hidden.changed.length > 0 };
      describe(l.n, hidden.entry);
    } catch { item = null; }
    if (!item) {
      unreadable.push(l.n);
      // Kept as a note, with markup characters and the marker phrase neutralised, so the text is not lost.
      kept.push(note(l, l.text));
      continue;
    }
    const at = place.get(item.key);
    if (at === undefined) { place.set(item.key, kept.length); kept.push(item); }
    else {
      const [gone, stays] = kept[at].n < item.n ? [kept[at], item] : [item, kept[at]];
      superseded.push(gone.n); kept[at] = stays;
    }
  }
  for (const list of [unreadable, superseded]) list.sort((x, y) => x - y);
  // Of two posted lines for the same work, the page shows the later. Each goes through the steps a line of the
  // copy went through above, so that the two are compared in one form.
  const latest = new Map();
  for (const obj of posted ?? []) { const e = redactEntry(asThePageReadsIt(obj)).entry; latest.set(entryKey(e), e); }
  const lost = [...latest].filter(([key, e]) => place.get(key) === undefined || kept[place.get(key)].text !== pageLine(e)).map(([, e]) => named(e));
  if (lost.length) throw new Error(`The copy of the page does not show ${lost.length} line(s) that this run posted: ${capList(lost, 5, 'lines').join('; ')}. The copy is not complete, so no page was built from it.`);
  const entries = kept.filter((k) => k.key !== undefined);
  const redacted = kept.filter((k) => k.redacted).map((k) => k.n).sort((x, y) => x - y), changed = entries.filter((k) => k.cut).map((k) => k.n).sort((x, y) => x - y);
  const details = [...new Set([...superseded, ...redacted, ...changed])].sort((x, y) => x - y).filter((n) => about.has(n)).map((n) => ({ line: n, ...about.get(n) }));
  const html = templateHtml.replace(MARKER, () => [...kept.map((k) => k.text), MARKER].join('\n'));
  return {
    html, linesIn: lines.length - notes, entries: entries.length, shown: shownCount(lines, Number(from) < 13), check: pageCheck(lines), unreadable, superseded, redacted, changed, details,
    notes, from, to: (TEMPLATE_VERSION.exec(templateHtml) || [])[1] || null,
    posted: posted ? latest.size : undefined,
  };
}

/**
 * Whether a page read back after publishing is the page that was built: the same entry lines and kept notes, in
 * the same order, and the marker once, below them. Counting its entries again would not see a line that changed,
 * or one that took another's place.
 * Gives the number of lines, and for a page that differs, where it does: in the words of the built page only,
 * since what the other page holds at that place is not known.
 * A whole page must also be the built page itself, or the built page inside the artifact server's own document
 * (`serverWrapper`), with nothing else added.
 */
export function samePage(builtHtml, readHtml) {
  const built = dataLines(builtHtml), read = dataLines(readHtml);
  if (built === null) throw new Error('The page that was built has no Work Log data block');
  if (read === null) throw new Error('The page that was read back has no Work Log data block');
  const about = (l) => { if (l.note) return 'a line kept as a note'; try { return named(JSON.parse(l.text)); } catch { return 'a line that cannot be read'; } };
  const at = built.findIndex((l, i) => !read[i] || read[i].text !== l.text);
  let differs = null;
  if (at >= 0 && at < read.length) differs = `Line ${at + 1} of its data block differs: the page that was built has ${about(built[at])} there.`;
  else if (at >= 0) differs = `It holds ${read.length} line(s), and the page that was built ${built.length}: the first one missing is ${about(built[at])}.`;
  else if (read.length > built.length) differs = `It holds ${read.length} line(s), and the page that was built ${built.length}.`;
  // The marker is no entry line, so the comparison above does not see it. The next entries are put in its place:
  // a page that has it not at all, or twice, takes none, and one with lines below it gets them in the wrong order.
  if (!differs) {
    const { before, block } = dataBlock(readHtml);
    const markers = block.split('\n').flatMap((raw, i) => (raw.trim() === MARKER ? [before + i] : []));
    const below = read.filter((l) => l.n > markers[0]).length;
    if (markers.length !== 1) differs = `Its data block has ${markers.length ? `the marker line ${MARKER} ${markers.length} times` : `no marker line ${MARKER}`}: the next entries could not be posted to it.`;
    else if (below) differs = `${below} line(s) of its data block stand below the marker line ${MARKER}: the next entries would be put above them.`;
  }
  const source = dataBlock(readHtml);
  let serverWrapper = false;
  if (!differs && source.whole) {
    const normalize = html => html.replace(/\r\n/g, '\n').trim();
    const page = normalize(builtHtml), served = normalize(readHtml);
    // Only the server's exact document around the whole built page, and nothing else between them.
    const [head, tail] = SERVER_WRAPPER;
    serverWrapper = served !== page && served.startsWith(head) && served.endsWith(tail) &&
      served.length >= head.length + tail.length && normalize(served.slice(head.length, -tail.length)) === page;
    if (served !== page && !serverWrapper) differs = 'The published template or rendering code differs.';
  }
  return { lines: built.length, differs, fullPage: source.whole, serverWrapper };
}
