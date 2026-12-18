// shiplog digest: Commits from git: own work, rewrites, pushes and work outside the sessions.
import { LIMITS, OUTSIDE, hm, cut, clip } from './shared.mjs';
import { redact } from './redact.mjs';
import { ticketInfo } from './tickets.mjs';
import { gitState, git, gitOk, safeBranch, rootName } from './git.mjs';

const FULL_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const OWN_WORK = /^(commit(?: \((?:amend|initial|cherry-pick|revert)\))?|cherry-pick|revert): /;

/**
 * Reflog of a ref, oldest first: [{hash, time, message, actor}]. The reflog records what was done on this machine,
 * and `actor` is the address of the Git identity that did it. `me` is the address git records for a commit in
 * this checkout: its committer.email, else its user.email, else null.
 */
export const REFLOG_LINES = 3000;
const address = (email) => String(email ?? '').trim().toLowerCase();
function reflog(root, ref) {
  const raw = git(root, ['log', '-g', '--date=iso-strict', '--format=%H%x09%gd%x09%at%x09%ge%x09%gs', '-n', String(REFLOG_LINES), ref, '--']);
  if (raw === null) return null;
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    const [hash, selector, authored, actor, ...rest] = line.split('\t');
    if (!/^[0-9a-f]{40,64}$/.test(hash)) continue;
    const m = /@\{([^}]+)\}$/.exec(selector || '');
    const time = m ? new Date(m[1]) : null;
    if (!time || Number.isNaN(time.getTime())) continue;
    // authored: when the commit was first written. It survives a rebase, a squash and a reworded message.
    out.push({ hash, time, authored: /^\d+$/.test(authored) ? Number(authored) : null, actor: address(actor), message: rest.join('\t') });
  }
  out.reverse();
  const set = new Map((git(root, ['config', '--get-regexp', '^(committer|user)\\.email$']) || '').split('\n')
    .map((l) => /^(\S+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1].toLowerCase(), address(m[2])]));
  out.me = set.get('committer.email') || set.get('user.email') || null;
  // Only the newest lines were read. If they do not reach back past the day, earlier work may be missing.
  out.cut = out.length >= REFLOG_LINES;
  return out;
}

/**
 * Commits made today, taken from an oldest-first reflog. `onBranch(i)` says whether entry i counts. A commit made
 * under another Git identity than the checkout's own (`me`), a colleague's or a bot's, is not the user's: it is
 * left out and counted in `gitState.byOthers`. With no address to compare with, every commit counts.
 */
function ownCommits(entries, day, onBranch) {
  const picked = [];
  entries.forEach((e, i) => {
    // What was done after the day asked for has no say in it: an amend made today leaves yesterday's commit in yesterday.
    if (e.time >= day.end) return;
    const m = OWN_WORK.exec(e.message);
    if (!m || !onBranch(i)) return;
    // An amend replaces the commit made just before it.
    if (m[1] === 'commit (amend)' && picked.length && picked[picked.length - 1].index === i - 1) picked.pop();
    picked.push({ index: i, hash: e.hash, time: e.time, authored: e.authored, subject: e.message.slice(m[0].length), other: !!entries.me && e.actor !== entries.me });
  });
  if (entries.cut && entries.length && entries[0].time >= day.start) gitState.reflogCut = true;
  const inDay = picked.filter((c) => c.time >= day.start);
  for (const c of inDay) if (c.other) gitState.byOthers.add(c.hash);
  return inDay.filter((c) => !c.other).map(({ other, ...c }) => c);
}

/**
 * Which commit each amended or squashed commit took the place of, from the local history of HEAD. Each line of
 * that history holds where HEAD was after a step, so the line before an amend, a squash, a fixup or a reword
 * is the commit that step replaced. Returns hash -> [{ hash, authored, subject }].
 */
const replacedCache = new Map();
function replacedBy(root) {
  if (replacedCache.has(root)) return replacedCache.get(root);
  const steps = [];
  for (const line of (git(root, ['log', '-g', '--format=%H%x00%at%x00%gs%x00%s', '-n', String(REFLOG_LINES), 'HEAD', '--']) || '').split('\n')) {
    const [hash, authored, step, subject] = line.split('\u0000');
    if (/^[0-9a-f]{40,64}$/.test(hash || '')) steps.push({ hash, authored: /^\d+$/.test(authored) ? Number(authored) : null, step: step || '', subject: subject || '' });
  }
  const map = new Map();
  for (let i = 0; i + 1 < steps.length; i++) {
    if (!/^(?:commit \(amend\)|rebase[^:]*\((?:squash|fixup|reword)\))/.test(steps[i].step) || steps[i + 1].hash === steps[i].hash) continue;
    if (!map.has(steps[i].hash)) map.set(steps[i].hash, []);
    map.get(steps[i].hash).push(steps[i + 1]);
  }
  replacedCache.set(root, map);
  return map;
}

/**
 * Whether the commit `now`, which a branch holds, came from the commit `c` by amending or squashing, however
 * many times. That some amend made `now` is not enough: it must lead back to `c` itself, or to the commit a
 * rebase made of `c`, which has its author time and subject.
 */
function rewriteOf(root, now, c) {
  const map = replacedBy(root);
  const seen = new Set([now]);
  const todo = [now];
  for (let n = 0; todo.length && n < 200; n++) {
    for (const was of map.get(todo.pop()) || []) {
      if (was.hash === c.hash || (was.authored === c.authored && was.subject === c.subject)) return true;
      if (!seen.has(was.hash)) { seen.add(was.hash); todo.push(was.hash); }
    }
  }
  return false;
}

/** The change a commit makes, without the details a rebase alters: blob ids and line numbers. Null when unknown or empty. */
function changeOf(root, hash) {
  const raw = git(root, ['diff-tree', '-p', '--no-color', '--no-commit-id', '--no-ext-diff', '--no-textconv', hash, '--']);
  if (!raw) return null;
  return raw.split('\n').filter((l) => !l.startsWith('index ')).map((l) => (l.startsWith('@@') ? '@@' : l)).join('\n');
}
function sameChange(root, a, b) {
  const x = changeOf(root, a);
  return x !== null && x === changeOf(root, b);
}

/**
 * The commits of a list that are still part of a branch. A commit counts as itself, or as the commit the branch
 * now holds with the same author time and a sign that it is a rewrite of this very commit: the same subject,
 * the same change, or git's own record that an amend or a squash turned the one into the other. That is what
 * a rebase, a squash or a reworded message leaves behind, and the branch's own commit is the one listed. A
 * commit that was reset away matches nothing, even when another commit was written in the same second.
 */
function stillOnBranch(root, ref, commits) {
  const byAuthored = new Map();
  for (const line of (git(root, ['log', ref, '--format=%H%x09%at%x09%s', '-n', '300', '--']) || '').split('\n')) {
    const [hash, authored, ...rest] = line.split('\t');
    if (!/^[0-9a-f]{40,64}$/.test(hash) || !/^\d+$/.test(authored)) continue;
    if (!byAuthored.has(Number(authored))) byAuthored.set(Number(authored), []);
    byAuthored.get(Number(authored)).push({ hash, subject: rest.join('\t') });
  }
  const kept = [], seen = new Set();
  for (const c of commits) {
    let now = null;
    if (gitOk(root, ['merge-base', '--is-ancestor', c.hash, ref])) now = c;
    else if (c.authored !== null) {
      // A commit this one was built on is not a rewrite of it, even when both were written in the same second.
      const same = (byAuthored.get(c.authored) || []).filter((b) => !gitOk(root, ['merge-base', '--is-ancestor', b.hash, c.hash]));
      const match = same.find((b) => b.subject === c.subject) || same.find((b) => rewriteOf(root, b.hash, c) || sameChange(root, b.hash, c.hash));
      if (match) now = { ...c, hash: match.hash, subject: match.subject };
    }
    if (!now || seen.has(now.hash)) continue;
    seen.add(now.hash);
    kept.push(now);
  }
  return kept;
}

/** Whether a commit is still kept: by a local or remote-tracking branch, or by what is checked out now. */
const heldSomewhere = (root, hash) => !!git(root, ['for-each-ref', '--count=1', '--contains', hash, '--format=%(refname)', 'refs/heads', 'refs/remotes'])
  || gitOk(root, ['merge-base', '--is-ancestor', hash, 'HEAD']);

/** Own commits by the branch that was checked out when each was made: name -> commits, in the order they were made. */
function byBranch(root, h, made) {
  // A repository where no branch was ever switched records no checkout: its branch is the one checked out now.
  let only;
  const map = new Map();
  for (const c of made) {
    let branch = h.current[c.index];
    if (branch === null) {
      if (only === undefined) only = git(root, ['symbolic-ref', '--short', '-q', 'HEAD']) || '';
      branch = only;
    }
    if (!map.has(branch)) map.set(branch, []);
    map.get(branch).push(c);
  }
  return map;
}

/**
 * The commits still part of the branch they were made on. When the branch is gone, or nothing was checked out
 * by name, the work counts only if some branch still holds it.
 */
function keptOn(root, name, commits) {
  const usable = safeBranch(name);
  const ref = usable ? 'refs/heads/' + name : null;
  const exists = !!ref && git(root, ['rev-parse', '--verify', '--quiet', ref]) !== null;
  return { usable, ref, exists, kept: exists ? stillOnBranch(root, ref, commits) : commits.filter((c) => heldSomewhere(root, c.hash)) };
}

/**
 * The name to print for the branch that work was made on, given what `keptOn` says of it, or null. A commit id, a
 * remote branch or a tag as the name means the work was done with no branch checked out.
 */
function printedBranch(root, name, { usable, exists }) {
  if (!usable || /^[0-9a-f]{7,40}$/.test(name)) return null;
  const detachedAt = !exists && (git(root, ['rev-parse', '--verify', '--quiet', 'refs/remotes/' + name]) !== null || git(root, ['rev-parse', '--verify', '--quiet', 'refs/tags/' + name]) !== null);
  return detachedAt ? null : name;
}

/** A commit as it is printed where no session stands behind it: its subject is redacted and short. */
export const printedCommit = (c) => ({ hash: String(c.hash).slice(0, 8), time: hm(c.time), subject: clip(redact(c.subject), OUTSIDE.subjectChars) });

/**
 * The own commits in one change of HEAD that the watch saw, oldest first, each still held by the branch it was
 * made on, which `branch` names. `from` and `to` are what HEAD named at the moments `fromAt` and `at`. HEAD can name one commit many
 * times, so each end is the last line of the local history that names it and is no later than its moment.
 * Null when that history does not tell: no reflog, an end that is not in it, or git that failed or ran out of time.
 */
export function newWork(root, { from, fromAt, to, at }) {
  const before = gitState.failures;
  replacedCache.delete(root);   // the monitor runs for hours, and the history has grown since it last asked
  const h = headHistory(root);
  if (!h) return null;
  const lineOf = (hash, ms) => h.entries.findLastIndex((e) => e.hash === hash && e.time <= ms);
  const end = lineOf(to, at);
  // With no commit to start from, everything since that moment is new. The reflog keeps whole seconds.
  const start = from === null ? h.entries.findLastIndex((e) => e.time < fromAt - 1000) : lineOf(from, fromAt);
  if (end < 0 || (from !== null && start < 0)) return null;
  // Inside a rebase git writes "commit:" for a conflict resolved by hand too, so a replay cannot be told from new work.
  // shortcut: a rebase ended with --quit or run on a detached HEAD writes no end, so commits made after it count as
  // replayed until the next checkout; ask git whether a rebase is still going on if that work is missed.
  let rebasing = false;
  const replayed = h.entries.map((e) => {
    const m = /^(?:rebase|pull)[^()]*\((start|finish|abort)\): /.exec(e.message);
    if (m) rebasing = m[1] === 'start';
    else if (/^checkout: moving /.test(e.message)) rebasing = false;
    return rebasing;
  });
  const made = ownCommits(h.entries, { start: 0, end: Infinity }, (i) => i > start && i <= end && !replayed[i]);
  const kept = [...byBranch(root, h, made)].flatMap(([name, commits]) => {
    const on = keptOn(root, name, commits);
    const branch = on.kept.length ? printedBranch(root, name, on) : null;
    return on.kept.map((c) => ({ ...c, branch }));
  });
  if (gitState.failures !== before || Date.now() >= gitState.deadline) return null;
  return kept.sort((a, b) => a.index - b.index);
}

function commitsFromHead(root, branch, day) {
  const h = headHistory(root);
  if (!h || !h.current.some((c) => c !== null)) return null;   // no checkout was ever recorded: the branch is unknown
  return ownCommits(h.entries, day, (i) => h.current[i] === branch);
}

function headHistory(root) {
  const entries = reflog(root, 'HEAD');
  if (!entries || !entries.length) return null;
  // Work out which branch was checked out at each point from the "checkout: moving from A to B" entries.
  const current = new Array(entries.length).fill(null);
  const first = entries.find((e) => /^checkout: moving from \S+ to /.test(e.message));
  let cur = first ? /^checkout: moving from (\S+) to /.exec(first.message)[1] : null;
  // "git checkout --detach main" writes "moving from X to main", as a checkout of main does. Only the way HEAD is
  // left tells them apart: a detached HEAD is left "from" a full commit id. Work in such a stretch is named by that
  // id, as work after a checkout of a commit id is. A stretch starts at a checkout and ends at a rebase line.
  let since = 0, rebasing = false;
  const detached = (to, id) => { for (let k = since; k < to; k++) if (current[k] === cur) current[k] = id; };
  entries.forEach((e, i) => {
    const moved = /^checkout: moving from (\S+) to (\S+)$/.exec(e.message);
    // "git rebase main topic" ends on topic without a checkout line of its own.
    const rebased = /^rebase[^:]*: returning to refs\/heads\/(\S+)$/.exec(e.message) || /^rebase: checkout (\S+)$/.exec(e.message);
    const renamed = /^Branch: renamed refs\/heads\/(\S+) to refs\/heads\/(\S+)$/.exec(e.message);
    if (/^(?:rebase|pull)/.test(e.message)) {
      since = i;
      const step = /^(?:rebase|pull)[^()]*\((start|finish|abort)\): /.exec(e.message);
      if (step) rebasing = step[1] === 'start';
    }
    if (moved) {
      if (FULL_ID.test(moved[1])) detached(i, moved[1]);
      cur = moved[2]; since = i; rebasing = false;
    } else if (rebased) cur = rebased[1];
    else if (renamed) {
      // The branch is the same branch under a new name: what was done under the old name belongs to it.
      for (let k = 0; k < i; k++) if (current[k] === renamed[1]) current[k] = renamed[2];
      if (cur === renamed[1]) cur = renamed[2];
    }
    current[i] = cur;
  });
  // The stretch HEAD is still in: detached now, outside a rebase, means it was detached at its checkout.
  if (cur !== null && !FULL_ID.test(cur) && !rebasing && git(root, ['symbolic-ref', '--short', '-q', 'HEAD']) === null
    && git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']) !== null) detached(entries.length, entries[entries.length - 1].hash);
  return { entries, current };
}

function movedHere(root, branch, ref, day) {
  const h = headHistory(root);
  if (!h) return [];
  return ownCommits(h.entries, day, (i) => h.current[i] !== null && h.current[i] !== branch).slice(-30).filter((c) => {
    const from = h.current[c.index];
    if (!gitOk(root, ['merge-base', '--is-ancestor', c.hash, ref])) return false;
    if (!safeBranch(from)) return true;
    // "Moved" means the other branch is still there and no longer has the commit. When that branch is gone it was
    // merged here and deleted: the work is listed under its own name, not a second time under this one.
    if (git(root, ['rev-parse', '--verify', '--quiet', 'refs/heads/' + from]) === null) return false;
    return !gitOk(root, ['merge-base', '--is-ancestor', c.hash, 'refs/heads/' + from]);
  });
}

/** Whether a branch is fully pushed: true, false, or null when that cannot be told. */
function pushedState(root, ref) {
  const raw = git(root, ['for-each-ref', '--format=%(upstream)', ref]);
  if (raw === null) return null;
  const upstream = raw.split('\n')[0];
  const heldByRemote = () => {
    const remote = git(root, ['for-each-ref', '--count=1', '--contains', ref, '--format=%(refname)', 'refs/remotes']);
    return remote === null ? null : !!remote;
  };
  // No upstream of its own: the branch is pushed all the same when a remote branch holds everything on it, as
  // after a merge into main by hand.
  if (!upstream) return heldByRemote();
  // The upstream is whatever the repository's config says. Only a remote-tracking ref is "pushed", and anything
  // else, text shaped like an option included, never reaches git.
  if (!/^refs\/remotes\/[^\s]+$/.test(upstream) || upstream.includes('..')) return null;
  // Deleted on the remote, as after a merge. If no remote branch holds the work, as after a squash, it cannot be told.
  if (git(root, ['rev-parse', '--verify', '--quiet', upstream]) === null) return heldByRemote() || null;
  const ahead = git(root, ['rev-list', '--count', '--end-of-options', upstream + '..' + ref, '--']);
  return ahead === null ? null : ahead === '0';
}

/**
 * Commits made that day on this machine on branches that had no session that day. They are worked out from
 * each repository's record of what was checked out when, so merges, pulls and rebases are not counted.
 * `covered` holds "root\0branch" for the branches the sessions already account for, `listed` the commits
 * already shown for them.
 */

export function commitsOutsideSessions(roots, day, covered, listed, pattern, warnings, openWork) {
  const out = [];
  let looked = 0;
  for (const root of roots) {
    if (Date.now() >= gitState.deadline) break;
    const before = gitState.failures;
    looked++;
    if (git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']) === null) continue;
    const h = headHistory(root);
    if (!h) continue;
    const made = ownCommits(h.entries, day, () => true);
    if (!made.length) continue;
    for (const [name, commits] of byBranch(root, h, made)) {
      if (Date.now() >= gitState.deadline) break;
      if (covered.has(root + '\u0000' + name)) continue;
      const on = keptOn(root, name, commits.slice(-30));
      const { ref, exists, kept } = on;
      const list = [], seenHere = new Set();
      for (const c of kept.slice().reverse()) {
        if (listed.has(String(c.hash).slice(0, 8)) || seenHere.has(c.hash)) continue;
        seenHere.add(c.hash);
        list.push(printedCommit(c));
      }
      if (!list.length) continue;
      const branch = printedBranch(root, name, on);
      const pushed = exists ? pushedState(root, ref) : null;
      const info = ticketInfo(branch || '', pattern);
      const open = openWork && exists ? stillOpen(root, ref, day, pushed, list.length) : null;
      const failed = gitState.failures !== before || Date.now() >= gitState.deadline;
      out.push({
        repo: rootName(root),
        ...(openWork && { openWork: failed ? null : open }),
        path: cut(root, 400),
        branch,
        branchExists: exists,
        ticket: info.ticket,
        ticketGuess: info.guess || undefined,
        evidence: failed ? 'cannot-tell' : pushed === true ? 'committed-and-pushed' : 'committed',
        commitCount: list.length,
        commits: list.slice(0, OUTSIDE.commits),
        _sort: kept[0].time.getTime()
      });
    }
  }
  if (looked < roots.length) warnings.push(`Commits outside sessions were looked for in ${looked} of ${roots.length} known repositories before the time limit was reached.`);
  out.sort((a, b) => a._sort - b._sort);
  out.forEach((o) => delete o._sort);
  if (out.length > OUTSIDE.branches) {
    warnings.push(`${out.length - OUTSIDE.branches} more branch(es) with commits outside sessions were left out of "otherCommits".`);
    out.length = OUTSIDE.branches;
  }
  return out;
}

// A later change makes an old session too uncertain to suggest as outstanding.
function stillOpen(root, ref, day, pushed, count) {
  if (count && pushed === true) return false;
  const later = git(root, ['log', ref, '--since=' + day.end.toISOString(), '-1', '--format=%H', '--']);
  if (later === null) return null;
  if (later) return false;
  return count && pushed === null ? null : true;
}

export function gitEvidence(root, branch, day, openWork) {
  const usable = safeBranch(branch);
  const ref = usable ? 'refs/heads/' + branch : null;
  const exists = !!ref && git(root, ['rev-parse', '--verify', '--quiet', ref]) !== null;
  let commits = null, scope = null;

  if (exists) {
    const entries = reflog(root, ref);
    if (entries && entries.length) {
      // A commit counts only while it is still part of the branch.
      commits = stillOnBranch(root, ref, ownCommits(entries, day, () => true).slice(-60));
      scope = 'branch-history';
      if (!commits.length) {
        // Work committed on another branch by mistake and then moved here: it is on this branch now and no longer on that one.
        const moved = movedHere(root, branch, ref, day);
        if (moved.length) { commits = moved; scope = 'moved-from-another-branch'; }
      }
    }
  }
  if (commits === null && usable) {
    const fromHead = commitsFromHead(root, branch, day);
    if (fromHead !== null) {
      // The branch is gone. Work that some branch still holds was merged; work nothing holds was thrown away with it.
      commits = exists ? stillOnBranch(root, ref, fromHead.slice(-60)) : fromHead.slice(-30).filter((c) => heldSomewhere(root, c.hash));
      scope = exists ? 'checkout-history' : 'checkout-history-branch-deleted';
    }
  }
  if (commits === null && exists) {
    // No local history to go on (reflogs switched off): fall back to commits by this author that no other
    // branch has. Without a configured email that cannot be told apart from other people's work.
    const email = git(root, ['config', '--get', 'user.email']);
    if (email) {
      const others = (git(root, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes']) || '').split('\n')
        .filter((r) => r && r !== ref && !r.endsWith('/HEAD') && !r.endsWith('/' + branch)).slice(0, 400);
      const raw = git(root, ['log', ref, '--no-merges', '--since=' + day.start.toISOString(), '--until=' + day.end.toISOString(),
        // The whole address, as a fixed string: a pattern would also match an address that only contains it.
        '--fixed-strings', '--regexp-ignore-case', '--author=<' + email.trim() + '>', '--format=%H%x09%cI%x09%s', '-n', '50', '--not', ...others, '--']);
      commits = (raw || '').split('\n').filter(Boolean).map((l) => {
        const [hash, when, ...rest] = l.split('\t');
        return { hash, time: new Date(when), subject: rest.join('\t') };
      });
      commits = commits.filter(c => c.time >= day.start && c.time < day.end);
      scope = 'unique-to-branch';
    } else {
      scope = 'no-author-configured';
    }
  }
  if (commits === null) commits = [];

  const pushed = exists ? pushedState(root, ref) : null;
  const seenHashes = new Set();
  const list = [];
  for (const c of commits.slice().reverse()) {          // newest first; two commits with one subject are still two
    if (seenHashes.has(c.hash)) continue;
    seenHashes.add(c.hash);
    list.push({ hash: String(c.hash).slice(0, 8), time: Number.isNaN(c.time.getTime()) ? '' : hm(c.time), subject: clip(redact(c.subject), 160) });
  }
  const open = openWork && exists ? stillOpen(root, ref, day, pushed, list.length) : null;
  return { open, commits: list.slice(0, LIMITS.commits), commitCount: list.length, commitScope: scope, pushed, branchExists: exists };
}
