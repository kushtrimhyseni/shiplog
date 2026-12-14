// shiplog digest: Watching one checkout for new commits: the monitor's check, its switch and its events.
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fail } from './shared.mjs';
import { git, repoRoot, rootName } from './git.mjs';
import { readChecked, writePrivate, replacePrivate, dataFile, newRunId, WORK } from './data-folder.mjs';

/* ---------------------------------------------------------------- watch */

// How often the monitor looks at HEAD, how long HEAD must stay the same before it reports, and how long a
// start or a stop waits for the running monitor to take it: three looks, as a look also starts git.
export const WATCH = { tickMs: 2000, quietMs: 6000, ackMs: 6000, ackStepMs: 50 };

const COMMIT = /^[0-9a-f]{40,64}$/;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// A path inside the double quotes of a command, spelled as the skills' own commands spell it.
const inQuotes = (p) => p.split(path.sep).join('/').replace(/["\\$`]/g, '\\$&');

/** The two files of a checkout's watch: the switch a start or a stop writes, and the token the monitor last took. */
function filesOf(dataDir, root) {
  const base = path.join(dataDir, 'watch-' + createHash('sha256').update(root).digest('hex').slice(0, 12));
  return { control: base + '.json', seen: base + '.seen' };
}

/** The switch of a watch, or null when there is none. One that cannot be understood counts as off. */
function readControl(file) {
  let text;
  try { text = readChecked(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  try {
    const control = JSON.parse(text);
    return control && typeof control.token === 'string' ? control : null;
  } catch { return null; }
}

/**
 * One look of the monitor. `read` gives the commit HEAD names, or null, and is called only while the watch is on:
 * a watch that is off reads nothing of the checkout. The first look after a start takes HEAD as it is, so
 * earlier history is never reported. A change is reported once HEAD has stayed the same for the quiet time, as
 * the two ends of what is new. Returns the next state and, at most, one event.
 * shortcut: every move of HEAD is reported, a branch switch, a pull and a reset too; read the HEAD reflog between
 * the two ends and keep own commits only when the watch reviews what it reports.
 */
export function step(state, control, now, read) {
  if (!control || !control.active) return { state: null };
  const tip = read();
  if (!state || state.token !== control.token) return { state: { token: control.token, base: tip, seen: tip, changed: now } };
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
  let state = null, taken = null, said = null;
  const look = () => {
    try {
      const control = readControl(files.control);
      const next = step(state, control, Date.now(), () => {
        const head = git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
        return head && COMMIT.test(head) ? head : null;
      });
      state = next.state;
      if (control && control.token !== taken) { writePrivate(files.seen, control.token); taken = control.token; }
      if (next.event) {
        const id = newRunId();
        writePrivate(path.join(dataDir, `watch-event-${id}.json`), JSON.stringify({ root, ...next.event, at: new Date().toISOString() }) + '\n', true);
        print(`shiplog watch: HEAD of this checkout moved. Run this command and follow what it prints: node "${inQuotes(script)}" --data-dir "${inQuotes(dataDir)}" --watch-event ${id}`);
      }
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
  const write = (active) => replacePrivate(files.control, JSON.stringify({ active, token }) + '\n');
  const taken = () => { try { return readChecked(files.seen) === token; } catch { return false; } };
  write(on);
  let answered = taken();
  for (const end = Date.now() + WATCH.ackMs; !answered && Date.now() < end; answered = taken()) pause(WATCH.ackStepMs);
  // No monitor took the start. Left on, a monitor of another session would begin to watch without being asked.
  if (on && !answered) write(false);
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
