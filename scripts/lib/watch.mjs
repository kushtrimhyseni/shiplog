// shiplog digest: Watching one checkout for new commits: the monitor's check, its switch and its events.
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fail } from './shared.mjs';
import { git, repoRoot, rootName } from './git.mjs';
import { readChecked, writePrivate, replacePrivate, removePrivate, withLock, dataFile, newRunId, WORK } from './data-folder.mjs';

/* ---------------------------------------------------------------- watch */

// How often the monitor looks at HEAD, how long HEAD must stay the same before it reports, and how long a
// start or a stop waits for the running monitor to take it: three looks, as a look also starts git.
export const WATCH = { tickMs: 2000, quietMs: 6000, ackMs: 6000, ackStepMs: 50 };

const COMMIT = /^[0-9a-f]{40,64}$/;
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

// Called with the data lock held. Two sessions can see the same tip a poll or
// two apart. A later move back to that tip is eligible again.
function report(dataDir, last, root, event, script, print) {
  let previous;
  try { previous = JSON.parse(readChecked(last)); }
  catch (e) { if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e; }
  const now = Date.now();
  const age = now - previous?.at;
  if (previous?.to === event.to && age >= 0 && age < WATCH.quietMs * 2) return;
  const id = newRunId();
  const file = path.join(dataDir, `watch-event-${id}.json`);
  writePrivate(file, JSON.stringify({ root, ...event, at: new Date(now).toISOString() }) + '\n', true);
  let recorded = false;
  try {
    replacePrivate(last, JSON.stringify({ to: event.to, at: now }) + '\n');
    recorded = true;
    print(`shiplog watch: HEAD of this checkout moved. Run this command and follow what it prints: node "${inQuotes(script)}" --data-dir "${inQuotes(dataDir)}" --watch-event ${id}`);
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
 * watch (`since`): the baseline stays, and so does a change that waits to be reported. A change is reported once
 * HEAD has stayed the same for the quiet time, as the two ends of what is new. Returns the next state and, at
 * most, one event.
 * shortcut: every move of HEAD is reported, a branch switch, a pull and a reset too; read the HEAD reflog between
 * the two ends and keep own commits only when the watch reviews what it reports.
 */
export function step(state, control, now, read) {
  if (!control || !control.active) return { state: null };
  const tip = read();
  if (!state || state.since !== control.since) return { state: { since: control.since, base: tip, seen: tip, changed: now } };
  if (tip === null) return { state };                                          // no answer from git is not a change
  if (tip !== state.seen) return { state: { ...state, seen: tip, changed: now } };
  if (tip === state.base || now - state.changed < WATCH.quietMs) return { state };
  return { state: { ...state, base: tip }, event: { from: state.base, to: tip } };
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
  let state = null, said = null;
  const look = () => {
    try {
      const control = readControl(files.control);
      const next = step(state, control, Date.now(), () => {
        const head = git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
        return head && COMMIT.test(head) ? head : null;
      });
      if (control && (!control.acknowledged || next.event)) {
        withLock(dataDir, () => {
          // A stop or a new start may have arrived during the git read. Only the request this look read is
          // answered: the answer says that its baseline is taken. A change is reported while the watch is the same
          // one, whichever start wrote the switch last: this look has moved the baseline past it.
          const current = readControl(files.control);
          if (current?.token === control.token && !current.acknowledged) replacePrivate(files.control, JSON.stringify({ ...current, acknowledged: true }) + '\n');
          if (next.event && current?.active && current.since === control.since) report(dataDir, files.last, root, next.event, script, print);
        });
      }
      // A failed write leaves the previous baseline intact for the next tick.
      state = next.state;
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
  withLock(dataDir, () => {
    // A start of a watch that is on is the same watch, and keeps its `since`: the monitors keep their baseline
    // and a change that waits to be reported. Only a start of a watch that is off begins at HEAD as it is then.
    const before = on ? readControl(files.control) : null;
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
  const answered = withLock(dataDir, () => {
    const current = readControl(files.control);
    if (current?.token !== token) fail('A newer watch command superseded this one. Its setting was left alone.');
    if (!on || !current.acknowledged) removePrivate(files.control);
    return current.acknowledged === true;
  });
  return { watching: on && answered, monitor: answered, checkout: rootName(root), path: root };
}

/**
 * What Claude is told about one event of the monitor. The words are fixed and the checkout's name stays in a
 * field of its own: a name is the repository's text, not an instruction.
 * shortcut: says only that HEAD moved, replace with the review of one task when the watch drafts.
 */
export function watchEvent(dataDir, id) {
  if (!WORK.id.test(String(id))) fail('--watch-event takes the event id that the watch printed. Nothing was read.');
  const file = dataFile(dataDir, path.join(dataDir, `watch-event-${id}.json`), '--watch-event');
  let event = null;
  try { event = JSON.parse(readChecked(file)); } catch { /* refused below */ }
  if (!event || typeof event.root !== 'string') fail(`--watch-event: ${file} is not an event of the watch. Nothing was read.`);
  return {
    event: id,
    checkout: rootName(event.root),
    next: 'Tell the user in one line that shiplog saw HEAD move in the checkout named in `checkout`: a commit, or a branch switch, a pull or a reset, which this version does not tell apart. In this version of the watch nothing is drafted or posted: /shiplog:today picks the work up at the end of the day. Do not read the repository for this.',
  };
}
