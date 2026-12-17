// shiplog digest: Standup lines from the page, by project.
import { ymd, ALIAS_LIMIT, INVISIBLE, isPlainMap, clip, tidy } from './shared.mjs';
import { realDate } from './dates.mjs';
import { entryKey, historicalReader, asThePageReadsIt } from './entries.mjs';
import { dataLines, pageRows } from './page.mjs';

/** The project an entry is filed under, by the page's own rule: its repository, else its ticket's letters. */
export function projectOf(e, aliases = NO_ALIASES) {
  let base = 'No project';
  if (e.repo) base = e.repo;
  else {
    const ticket = String(e.ticket ?? '');
    const m = /^([A-Za-z][A-Za-z0-9]*)[-_ ]\d+/.exec(ticket) || /^([A-Za-z]+)\d+$/.exec(ticket);
    if (m) base = m[1].toUpperCase();
  }
  // The page's "project names" setting can show several filed names under one name.
  return aliases.get(base) ?? base;
}

const NO_ALIASES = new Map();
// A name from the page's settings in the form the page keeps it: trimmed, and nothing more. The page tells apart
// names that differ in capitals or in the spaces inside them, and they can be two clients. So names are compared
// in this form, and tidied only where they are printed.
const aliasText = (v) => (typeof v === 'string' && v.trim() && v.trim().length <= ALIAS_LIMIT.name ? v.trim() : '');
const byName = (a, b) => { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0; };
/** Names as they are printed: "Juniper  Web", saved with two spaces, looks like "Juniper Web" on the page. */
const printed = (names) => [...new Set(names.map(tidy))];
/**
 * A name as it reads: nothing that cannot be seen, and a space of any kind as a plain one. The spaces are not
 * joined: "Juniper  Web" and "Juniper Web" are two names, and each is asked for by its own.
 */
// eslint-disable-next-line no-control-regex
const seen = (name) => name.replace(INVISIBLE, '').replace(/[\s\u0000-\u001f\u007f]/g, ' ').trim();

/**
 * The project names from the page's settings document, checked as the page checks them: a filed name to the
 * name it is shown under, each at most 80 characters, at most 200 of them, the first of two equal names kept.
 * Anyone the page is shared with for writing could have put anything there, so a value that does not fit is
 * left out, and a document of the wrong shape gives no names at all.
 */
export function cleanAliases(settings) {
  const out = new Map();
  if (!isPlainMap(settings) || !isPlainMap(settings.aliases)) return out;
  for (const k of Object.keys(settings.aliases)) {
    const name = aliasText(k), shown = aliasText(settings.aliases[k]);
    if (out.size < ALIAS_LIMIT.count && name && shown && !out.has(name)) out.set(name, shown);
  }
  return out;
}

const STANDUP = { entries: 40, titleChars: 120, fixChars: 200 };

const shiftDay = (label, n) => { const d = realDate(label); return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };

const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
/** An entry cut to what a standup line needs. */
function standupLine(e, aliases) {
  const o = { date: e.date, ticket: e.ticket, project: tidy(projectOf(e, aliases)), title: clip(e.title, STANDUP.titleChars), type: e.type };
  if (e.fix) o.fix = clip(e.fix, STANDUP.fixChars);
  return o;
}

/**
 * What a standup reports as done: the entries the page holds for the days since the last standup, optionally
 * for one project. The range ends the day before `today`. It starts on `since` when one is given, else on the
 * last of the person's standup `days` before today (work done after that standup was not reported in it),
 * else it is the last day before today that has entries, on the page or queued. Entries are read as the page reads them, so a later
 * line for the same work replaces the earlier one. Each is cut to what a standup line needs.
 *
 * `queued` holds the entries approved for the page but still queued on this machine. Those for the same range
 * and project are given as `pending`. They are chosen here, from the whole queue, so that one project's
 * standup never holds another's work. When the page holds another version of a queued entry, the published one is
 * reported: which of the two is newer cannot be told, and the queued one can be the text that was withdrawn. The
 * queued one is then a `conflict`, named by what the page shows and without its text. `aliases` are the page's
 * project names: a project is asked for, and shown, by the name the page shows it under.
 *
 * The page tells Acme from ACME, and "Juniper  Web" from "Juniper Web". So the name asked for is taken as it was
 * typed, its spaces too, when the page shows that name. A name that differs from the page's only in capitals or
 * in the number of spaces is taken when it can mean one project, and when it can mean several the answer is
 * `ambiguousProject` with their names, spaces kept, and no work of any of them.
 * `repos` holds the names exactly as the page has them, for comparing: they are tidied only when printed.
 */
export function standupFrom(html, today, project, { since = null, days = null, aliases = NO_ALIASES, queued = [], paginate = false } = {}) {
  const lines = dataLines(html);
  if (lines === null) throw new Error('This page has no Work Log data block');
  const byKey = new Map(), lineOf = new Map();
  const readEntry = historicalReader();
  let unreadable = 0;
  for (const l of pageRows(lines)) {
    if (l.note) continue;
    let e;
    // A line posted by an earlier version was never redacted, so it passes today's rules as it is read.
    try { e = readEntry(asThePageReadsIt(l.row)).entry; } catch { unreadable++; continue; }
    // Keyed by the entry as filed, so that #12 in two repositories shown under one name stays two entries.
    const key = entryKey(e);
    if (lineOf.get(key) > l.n) continue;   // the later line stays
    byKey.set(key, e); lineOf.set(key, l.n);
  }
  const all = [...byKey.values(), ...queued];
  // The names the page shows: those of the entries, on the page and queued, and those the settings give.
  let want = null, unknown = false;
  if (project) {
    const shown = [...new Set([...all.map((e) => projectOf(e, aliases)), ...aliases.values()])];
    const loose = (name) => tidy(name).toLowerCase();
    // First the names that read as the one typed, every space counted. Two of them differ only in what cannot be
    // seen, so neither can be picked by asking. Only when there is none, the names that differ in capitals or in
    // the number of spaces.
    const exact = shown.filter((name) => seen(name) === seen(project));
    const found = exact.length ? exact : shown.filter((name) => loose(name) === loose(project));
    // The names keep their spaces here, so that each can be asked for again exactly.
    if (found.length > 1) return { today, project: tidy(project), entries: [], ambiguousProject: true, projects: found.sort(byName).map(seen) };
    // A name that matches nothing on the whole page, in the queue or among the page's names is a typing mistake,
    // or not a project at all.
    unknown = !found.length;
    want = unknown ? project : found[0];
  }
  const mine = (e) => want === null || projectOf(e, aliases) === want;
  const before = [...byKey.values()].filter((e) => e.date < today && mine(e));
  const lastDay = before.reduce((latest, e) => (latest === null || e.date > latest ? e.date : latest), null);
  // Work that is on the page belongs to the project the page shows it under, whatever its queued version says.
  const publishedOf = (e) => byKey.get(entryKey(e));
  const waiting = queued.filter(e => e.date < today && mine(publishedOf(e) ?? e));
  const fallback = waiting.reduce((latest, e) => e.date > latest ? e.date : latest, '') || null;
  // Work approved after the page's last day is still to be reported: the range starts at the later of the two.
  const queuedLater = fallback !== null && (lastDay === null || fallback > lastDay);
  let from = queuedLater ? fallback : lastDay, to = from, basis = queuedLater ? 'last-queued-day' : 'last-logged-day';
  if (since || (days && days.length)) {
    to = shiftDay(today, -1);
    if (since) { from = since; basis = 'since'; }
    else {
      from = to;
      for (let i = 0; i < 7 && !days.includes(realDate(from).getDay()); i++) from = shiftDay(from, -1);
      basis = 'standup-days';
    }
  }
  const pending = [];
  for (const e of waiting.sort(byDate)) {
    if (!from || e.date < from || e.date > to) continue;
    const published = publishedOf(e);
    if (!published) pending.push(standupLine(e, aliases));
    else if (JSON.stringify(published) !== JSON.stringify(e)) {
      pending.push({ date: published.date, ticket: published.ticket, project: tidy(projectOf(published, aliases)), conflict: true });
    }
  }
  const day = before.filter(e => from && e.date >= from && e.date <= to)
    .sort(byDate).map(e => standupLine(e, aliases));
  const out = { today, from, to, basis, lastDay, project: want === null ? null : tidy(want), entries: day };
  if (want !== null) {
    // Every filed name shown under the project asked for, so that sessions, branches and notes, which know only
    // their repository, can be matched to it. The name itself counts too, unless the page shows it under another.
    const repos = new Set();
    for (const [name, shown] of aliases) if (shown === want) repos.add(name);
    for (const e of all) if (mine(e)) repos.add(projectOf(e));
    if (!aliases.has(want) || aliases.get(want) === want) repos.add(want);
    out.repos = [...repos].sort(byName).slice(0, ALIAS_LIMIT.count);
  }
  if (unknown) {
    const count = new Map();
    for (const e of all) { const p = projectOf(e, aliases); count.set(p, (count.get(p) || 0) + 1); }
    out.unknownProject = true;
    out.projects = printed([...count.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 20).map(([name]) => name));
  }
  if (queued.damaged?.length) out.unreadableQueueLines = queued.damaged.length;
  if (unreadable) out.unreadableLines = unreadable;
  if (pending.length) out.pending = pending;
  if (paginate || day.length > STANDUP.entries) out.entryCount = day.length;
  if (paginate || pending.length > STANDUP.entries) out.pendingCount = pending.length;
  if (!paginate) {
    out.entries = day.slice(0, STANDUP.entries);
    if (out.pending) out.pending = pending.slice(0, STANDUP.entries);
    // Older callers get a bounded preview with explicit totals.
    while (JSON.stringify(out).length > 23900 && (out.entries.length || out.pending?.length)) {
      if (out.entries.length >= (out.pending?.length ?? 0)) out.entries.pop();
      else out.pending.pop();
      out.entryCount = day.length;
      out.pendingCount = pending.length;
    }
  }
  return out;
}
