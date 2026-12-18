// shiplog digest: Watching one checkout for new commits: the monitor's check, its switch and its events.
import path from 'node:path';
import { createHash } from 'node:crypto';
import { OUTSIDE, fail, ymd } from './shared.mjs';
import { git, gitState, repoRoot, rootName } from './git.mjs';
import { newWork, printedCommit } from './commits.mjs';
import { ticketInfo } from './tickets.mjs';
import { configState, loadConfig } from './config.mjs';
import { readChecked, writePrivate, replacePrivate, removePrivate, withLock, dataFile, newRunId, WORK } from './data-folder.mjs';

/* ---------------------------------------------------------------- watch */

// How often the monitor looks at HEAD, how long HEAD must stay the same before it reports, and how long a
// start or a stop waits for the running monitor to take it: three looks, as a look also starts git. Then how long
// git may take to tell what is new in a change.
export const WATCH = { tickMs: 2000, quietMs: 6000, ackMs: 6000, ackStepMs: 50, gitMs: 8000, retries: 5 };

const COMMIT = /^[0-9a-f]{40,64}$/;
// What Claude is told when an event has no commits any more.
const UNDONE = 'Tell the user in one line, beginning with `shiplog watch:`, that the commits shiplog saw in the repository named in `repo` are no longer there, or cannot be told from its local history, and that /shiplog:today reads the day\'s work. Do not read the repository for this.';
const PATTERN_UNREAD = 'The saved settings, or the ticketPattern in them, could not be used, so the tickets were found with the built-in rules. /shiplog:today settings show says more.';
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// A path inside the double quotes of a command, spelled as the skills' own commands spell it.
const inQuotes = (p) => p.split(path.sep).join('/').replace(/["\\$`]/g, '\\$&');

const key = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 12);

// One switch for a checkout, whatever session asks. /clear gives a session's commands a new session ID, and the
// monitor that session started keeps the old one, so a switch named by session could not be reached again.
// shortcut: a stop in one window stops the watch of this checkout in every window, and a start wakes them all; name
// the switch by session when Claude Code gives a monitor and its session one ID that lasts.
function filesOf(dataDir, root) {
  return {
    control: path.join(dataDir, 'watch-' + key(root) + '.json'),
    last: path.join(dataDir, 'watch-last-' + key(root) + '.json'),
    claims: path.join(dataDir, 'watch-claims-' + key(root) + '.json'),
  };
}

/**
 * The switch of a watch, or null when there is none. One that cannot be understood counts as off. `token` names
 * the start or the stop that wrote it, and `since` the watch: every start of a watch that is on keeps it.
 */
function readControl(file) {
  let text;
  try { text = readChecked(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  try {
    const control = JSON.parse(text);
    const id = (v) => typeof v === 'string' && WORK.id.test(v);
    return control && id(control.token) && typeof control.active === 'boolean' && (!control.active || id(control.since)) ? control : null;
  } catch { return null; }
}

/** The own commits a change of HEAD brought, as they are now, or null when the local history does not tell. */
function readNew(root, event) {
  gitState.deadline = Date.now() + WATCH.gitMs;
  try { return newWork(root, event); } finally { gitState.deadline = Infinity; }
}

/** As `readNew`, and whether git itself failed on the way: a failure can pass, where a history that does not tell stays. */
function readNewOnce(root, event) {
  const { failures, timeouts } = gitState, began = Date.now();
  const work = readNew(root, event);
  const late = Date.now() - began >= WATCH.gitMs;
  return { work, failed: work === null && (gitState.failures !== failures || gitState.timeouts !== timeouts || gitState.missing || late) };
}

// Called with the data lock held. Two windows can see the same tip a poll or two apart, and the first reports
// it. What one monitor reports itself is never the same change twice, even when HEAD is back at the same tip.
function report(dataDir, last, root, event, script, print) {
  let previous;
  try { previous = JSON.parse(readChecked(last)); }
  catch (e) { if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e; }
  const now = Date.now();
  const age = now - previous?.at;
  if (previous?.to === event.to && previous.by !== process.pid && age >= 0 && age < WATCH.quietMs * 2) return;
  const id = newRunId();
  const file = path.join(dataDir, `watch-event-${id}.json`);
  writePrivate(file, JSON.stringify({ root, ...event }) + '\n', true);
  let recorded = false;
  try {
    replacePrivate(last, JSON.stringify({ to: event.to, at: now, by: process.pid }) + '\n');
    recorded = true;
    print(`shiplog watch: new commits in this checkout. Run this command and follow what it prints: node "${inQuotes(script)}" --data-dir "${inQuotes(dataDir)}" --watch-event ${id}`);
  } catch (e) {
    if (recorded) removePrivate(last);
    removePrivate(file);
    throw e;
  }
}

/**
 * One look of the monitor. `read` gives the commit HEAD names, or null, and is called only while the watch is on:
 * a watch that is off reads nothing of the checkout. The first look at a watch takes HEAD as it is, so earlier
 * history is never reported. A start of a watch that is already on, from this window or another, is the same
 * watch (`since`): the baseline stays, and so does a change that waits to be reported. A change is given once
 * HEAD has stayed the same for the quiet time, as the two ends of what is new and when HEAD was at each. That
 * holds for a HEAD that is back where it was too: a commit on another branch can lie in between. Returns the
 * next state and, at most, one event. Whether an event holds own commits is for `newWork` to say.
 * `clock` is asked after `read`, so that no end is later than its moment.
 */
export function step(state, control, clock, read) {
  if (!control || !control.active) return { state: null };
  const tip = read(), now = clock();
  if (!state || state.since !== control.since) return { state: { since: control.since, base: tip, baseAt: now, seen: tip, changed: now } };
  if (tip === null) return { state };                                          // no answer from git is not a change
  if (tip !== state.seen) return { state: { ...state, seen: tip, changed: now } };
  if (state.changed === state.baseAt || now - state.changed < WATCH.quietMs) return { state };
  return { state: { ...state, base: tip, baseAt: now, changed: now }, event: { from: state.base, fromAt: state.baseAt, to: tip, at: now } };
}

/**
 * The monitor that Claude Code starts when /shiplog:watch first runs in a session, in the session's folder. It
 * lives as long as the session and is not started a second time, so a stop makes it idle and a start wakes it.
 * What it prints reaches Claude: fixed words, a command and an event id, and never anything of a commit.
 * Returns null when the folder is in no checkout.
 */
export function monitor(dataDir, cwd, script, print) {
  const { root } = repoRoot(cwd);
  if (!root) return null;
  const files = filesOf(dataDir, root);
  let state = null, said = null, tries = 0;
  const look = () => {
    try {
      const control = readControl(files.control);
      // A new start looks for git again at once, if it was missing.
      if (control?.active && state?.since !== control.since) gitState.missing = false;
      const next = step(state, control, Date.now, () => {
        const head = git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
        return head && COMMIT.test(head) ? head : null;
      });
      // A change with no own commit in it, and one the history does not explain, are left to /shiplog:today.
      // Asked outside the lock: git can take seconds, and no other run should wait for it.
      const read = next.event ? readNewOnce(root, next.event) : null;
      // A read that git failed keeps the baseline, so a later look asks for the same change again, up to WATCH.retries
      // times. Moving on would lose the commit for good: the next change starts where this one ended.
      const again = read?.failed && tries < WATCH.retries;
      if (read) tries = again ? tries + 1 : 0;
      if (read?.failed && !again) process.stderr.write('shiplog watch: git could not read the local history for a change of HEAD, so it is not reported here. /shiplog:today still reads the day\'s work.\n');
      const found = read?.work?.length > 0;
      if (control && (!control.acknowledged || found)) {
        withLock(dataDir, () => {
          // A stop or a new start may have arrived during the git read. Only the request this look read is
          // answered: the answer says that its baseline is taken. A change is reported while the watch is the same
          // one, whichever start wrote the switch last: this look has moved the baseline past it.
          const current = readControl(files.control);
          if (current?.token === control.token && !current.acknowledged) replacePrivate(files.control, JSON.stringify({ ...current, acknowledged: true }) + '\n');
          if (found && current?.active && current.since === control.since) report(dataDir, files.last, root, next.event, script, print);
        });
      }
      // A failed write leaves the previous baseline intact for the next tick.
      if (!again) state = next.state;
      said = null;
    } catch (e) {
      // A problem that stays is said once, not every two seconds.
      if (e.message !== said) process.stderr.write(`shiplog watch: ${e.message}\n`);
      said = e.message;
    }
  };
  look();
  return setInterval(look, WATCH.tickMs);
}

/** Turns the watch of the checkout that holds `cwd` on or off, and waits a moment for the running monitor to take it. */
export function setWatch(dataDir, cwd, on) {
  const { root } = repoRoot(cwd);
  if (!root) fail('This folder is not inside a git checkout, so there is nothing to watch. /shiplog:today reads the day\'s work as before.');
  const files = filesOf(dataDir, root), token = newRunId();
  let before = null;
  withLock(dataDir, () => {
    // A start of a watch that is on is the same watch, and keeps its `since`: the monitors keep their baseline
    // and a change that waits to be reported. Only a start of a watch that is off begins at HEAD as it is then.
    before = on ? readControl(files.control) : null;
    replacePrivate(files.control, JSON.stringify(on ? { active: true, token, since: before?.active ? before.since : token } : { active: false, token }) + '\n');
  });
  // Never hold the lock while waiting for the monitor. Only the current
  // request can clean up its switch, including on a timeout.
  const end = Date.now() + WATCH.ackMs;
  while (Date.now() < end) {
    const current = readControl(files.control);
    if (current?.token !== token || current.acknowledged) break;
    pause(WATCH.ackStepMs);
  }
  let kept = false;
  const answered = withLock(dataDir, () => {
    const current = readControl(files.control);
    if (current?.token !== token) fail('A newer watch command superseded this one. Its setting was left alone.');
    if (on && !current.acknowledged && before?.active && before.acknowledged) {
      // A watch its monitors confirmed stays on: they can be busy for longer than this wait, git alone for gitMs.
      replacePrivate(files.control, JSON.stringify(before) + '\n');
      kept = true;
    } else if (!on || !current.acknowledged) removePrivate(files.control);
    return current.acknowledged === true;
  });
  return { watching: on && (answered || kept), monitor: answered, kept: kept || undefined, checkout: rootName(root), path: root };
}

/**
 * The commits of one event as the tasks to ask about, oldest first. A ticket is one task a day, whatever branches of the
 * repository it was worked on in, as the Work Log keeps one entry for it on each day. One that was only guessed from
 * the name of a branch does not join two branches. Work on either side of midnight is two tasks, each of its local day.
 */
function tasksOf(commits, pattern) {
  const tasks = new Map();
  for (const c of commits) {
    const { ticket, guess } = ticketInfo(c.branch || '', pattern);
    const name = JSON.stringify([ymd(c.time), ...(ticket && !guess ? [ticket] : [null, c.branch])]);
    if (!tasks.has(name)) tasks.set(name, { ticket, ticketGuess: guess || undefined, branches: [], made: [] });
    const task = tasks.get(name);
    if (c.branch && !task.branches.includes(c.branch)) task.branches.push(c.branch);
    task.made.unshift(c);                                                      // printed newest first, as in a digest
  }
  return [...tasks.values()].map(({ made, ...task }) => ({
    ...task, date: ymd(made[0].time), commitCount: made.length, commits: made.slice(0, OUTSIDE.commits).map(printedCommit),
  }));
}

// What Claude is told when another report already showed every commit of an event.
const SHOWN = 'Every commit of this report was already shown for review, by an earlier report in this conversation or in another window on this checkout. There is nothing to ask: do not ask about these commits again, and do not read the repository for this. If you say anything about this report, say it in one line beginning with `shiplog watch:`.';
// How long a commit a report showed stays claimed, and how many claims a checkout keeps. A report is swept after a day.
const CLAIMS = { keptMs: 2 * WORK.staleMs, count: 2000 };

/**
 * The commits of an event that no other event showed, all of them claimed for this one. Two windows can report
 * changes that overlap, and an amend can end two changes at one commit: each commit is asked about once, in the
 * first report read. The same report read again, after /clear say, shows its own again. The file holds commit ids,
 * event ids and times only. One that cannot be understood counts as empty. When it cannot be used at all, every
 * commit is shown: a question asked twice costs less than one never asked.
 */
function unclaimed(dataDir, root, id, commits) {
  const file = filesOf(dataDir, root).claims;
  try {
    return withLock(dataDir, () => {
      let held = null;
      try { held = JSON.parse(readChecked(file)); }
      catch (e) { if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e; }
      const now = Date.now();
      const all = held && typeof held === 'object' && !Array.isArray(held) ? Object.entries(held) : [];
      const claims = new Map(all.filter(([hash, v]) => COMMIT.test(hash) && Array.isArray(v) && WORK.id.test(String(v[0])) && Number.isFinite(v[1]) && now - v[1] < CLAIMS.keptMs));
      const fresh = commits.filter((c) => !claims.has(c.hash));
      for (const c of fresh) claims.set(c.hash, [id, now]);
      if (fresh.length || claims.size !== all.length) {
        const newest = [...claims].sort((a, b) => b[1][1] - a[1][1]).slice(0, CLAIMS.count);
        replacePrivate(file, JSON.stringify(Object.fromEntries(newest)) + '\n');
      }
      return commits.filter((c) => claims.get(c.hash)[0] === id);
    });
  } catch (e) {
    process.stderr.write(`shiplog watch: the commits that other reports showed could not be looked up (${e.message}), so these may be asked about a second time.\n`);
    return commits;
  }
}

/**
 * What Claude is told about one event of the monitor: the tasks its commits belong to, and in `next` what to do.
 * The commits are read again here, in a process of its own, so one that was undone since is left out, and so is one
 * that another report showed. This one answer holds all the instructions: after /clear the text of the skill is gone
 * from the conversation while the monitor still runs, and a second command would ask the user for permission a second
 * time. `next` is the plugin's own text only. What the repository says, its name included, stays in fields of its own:
 * data, not instructions. Nothing is read of the sessions, the queue or the notes. Only the claims file is written.
 * `review` gives those instructions.
 */
export function watchEvent(dataDir, id, review) {
  if (!WORK.id.test(String(id))) fail('--watch-event takes the event id that the watch printed. Nothing was read.');
  const file = dataFile(dataDir, path.join(dataDir, `watch-event-${id}.json`), '--watch-event');
  let event = null;
  try { event = JSON.parse(readChecked(file)); } catch { /* refused below */ }
  if (!event || typeof event.root !== 'string') fail(`--watch-event: ${file} is not an event of the watch. Nothing was read.`);
  // git is asked before the lock is taken: it can take seconds, and no other run should wait for it.
  const commits = readNew(event.root, event) ?? [];
  const tasks = tasksOf(commits.length ? unclaimed(dataDir, event.root, id, commits) : [], loadConfig(dataDir).ticketPattern);
  return {
    event: id,
    repo: rootName(event.root),
    warning: configState.damaged || Object.hasOwn(configState.invalid, 'ticketPattern') ? PATTERN_UNREAD : undefined,
    tasks: tasks.slice(0, OUTSIDE.branches),
    moreTasks: tasks.length > OUTSIDE.branches ? tasks.length - OUTSIDE.branches : undefined,
    next: tasks.length ? review() : commits.length ? SHOWN : UNDONE,
  };
}
