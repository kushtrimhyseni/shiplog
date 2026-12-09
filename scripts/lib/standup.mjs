// shiplog digest: Standup lines from the page, by project.
import { ymd, ALIAS_LIMIT, isPlainMap, clip, tidy } from './shared.mjs';
import { realDate } from './dates.mjs';
import { entryKey, redactEntry, asThePageReadsIt } from './entries.mjs';
import { dataLines } from './page.mjs';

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
// Spaces inside a name are joined into one, as in the name asked for: "Juniper  Web" saved with two spaces is
// shown as "Juniper Web" on the page, and is found by that name.
const aliasText = (v) => (typeof v === 'string' && tidy(v) && tidy(v).length <= ALIAS_LIMIT.name ? tidy(v) : '');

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
  const o = { date: e.date, ticket: e.ticket, project: projectOf(e, aliases), title: clip(e.title, STANDUP.titleChars), type: e.type };
  if (e.fix) o.fix = clip(e.fix, STANDUP.fixChars);
  return o;
}

/**
 * What a standup reports as done: the entries the page holds for the days since the last standup, optionally
 * for one project. The range ends the day before `today`. It starts on `since` when one is given, else on the
 * last of the person's standup `days` before today (work done after that standup was not reported in it),
 * else it is the last day before today that has entries. Entries are read as the page reads them, so a later
 * line for the same work replaces the earlier one. Each is cut to what a standup line needs.
 *
 * `queued` holds the entries approved for the page but still queued on this machine. Those for the same range
 * and project are given as `pending`. They are chosen here, from the whole queue, so that one project's
 * standup never holds another's work. `aliases` are the page's project names: a project is asked for, and
 * shown, by the name the page shows it under.
 */
export function standupFrom(html, today, project, { since = null, days = null, aliases = NO_ALIASES, queued = [] } = {}) {
  const lines = dataLines(html);
  if (lines === null) throw new Error('This page has no Work Log data block');
  const byKey = new Map();
  let unreadable = 0;
  for (const l of lines) {
    if (l.note) continue;
    let e;
    // A line posted by an earlier version was never redacted, so it passes today's rules as it is read.
    try { e = redactEntry(asThePageReadsIt(JSON.parse(l.text.replace(/,$/, '')))).entry; } catch { unreadable++; continue; }
    // Keyed by the entry as filed, so that #12 in two repositories shown under one name stays two entries.
    byKey.set(entryKey(e), e);
  }
  const want = project ? project.toLowerCase() : null;
  const mine = (e) => !want || projectOf(e, aliases).toLowerCase() === want;
  const before = [...byKey.values()].filter((e) => e.date < today && mine(e));
  const lastDay = before.reduce((latest, e) => (latest === null || e.date > latest ? e.date : latest), null);
  let from = lastDay, to = lastDay, basis = 'last-logged-day';
  if (since || (days && days.length)) {
    to = shiftDay(today, -1);
    if (since) { from = since; basis = 'since'; }
    else {
      from = to;
      for (let i = 0; i < 7 && !days.includes(realDate(from).getDay()); i++) from = shiftDay(from, -1);
      basis = 'standup-days';
    }
  }
  // The page keeps entries in the order they were posted. A standup reads them day by day.
  const day = before.filter((e) => from !== null && e.date >= from).sort(byDate).map((e) => standupLine(e, aliases));
  const out = { today, from, to, basis, lastDay, project: project || null, entries: day.slice(0, STANDUP.entries) };
  if (want) {
    // Every filed name shown under the project asked for, so that sessions, branches and notes, which know only
    // their repository, can be matched to it. The name itself counts too, unless the page shows it under another.
    const repos = new Set();
    for (const [name, shown] of aliases) if (shown.toLowerCase() === want) repos.add(name);
    for (const e of [...byKey.values(), ...queued]) if (mine(e)) repos.add(projectOf(e));
    if (![...aliases].some(([name, shown]) => name.toLowerCase() === want && shown.toLowerCase() !== want)) repos.add(project);
    out.repos = [...repos].sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0)).slice(0, ALIAS_LIMIT.count).map((name) => clip(name, ALIAS_LIMIT.name));
  }
  // A name that matches nothing on the whole page, in the queue or among the page's names is a typing mistake,
  // or not a project at all.
  const all = [...byKey.values(), ...queued];
  if (want && !all.some(mine) && ![...aliases.values()].some((shown) => shown.toLowerCase() === want)) {
    const count = new Map();
    for (const e of all) { const p = projectOf(e, aliases); count.set(p, (count.get(p) || 0) + 1); }
    out.unknownProject = true;
    out.projects = [...count.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 20).map(([name]) => clip(name, 80));
  }
  if (day.length > STANDUP.entries) out.entryCount = day.length;
  if (unreadable) out.unreadableLines = unreadable;
  const pending = queued.filter((e) => e.date < today && (from === null || e.date >= from) && mine(e));
  if (pending.length) out.pending = pending.sort(byDate).slice(0, STANDUP.entries).map((e) => standupLine(e, aliases));
  return out;
}
