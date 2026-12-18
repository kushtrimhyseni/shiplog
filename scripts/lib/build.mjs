// shiplog digest: Building the printed groups, and keeping the output inside the budget.
import fs from 'node:fs';
import path from 'node:path';
import { IDLE_GAP_MS, OUTPUT_BUDGET, LIMITS, hm, cut, clip, capList } from './shared.mjs';
import { redact } from './redact.mjs';
import { projectOf } from './standup.mjs';
import { ticketInfo } from './tickets.mjs';
import { gitState, repoRoot, rootName } from './git.mjs';
import { PUSH_CMD, COMMIT_CMD, newGroup } from './sessions.mjs';
import { gitEvidence } from './commits.mjs';

/* ---------------------------------------------------------------- build */

function activeMinutes(times) {
  const t = [...times].sort((a, b) => a - b);
  let total = 0;
  for (let i = 1; i < t.length; i++) {
    const gap = t[i] - t[i - 1];
    if (gap > 0 && gap <= IDLE_GAP_MS) total += gap;
  }
  return Math.round(total / 60000);
}

function headAndTail(list, max) {
  if (list.length <= max) return list;
  const head = Math.ceil(max * 0.6);
  return [...list.slice(0, head), ...list.slice(list.length - (max - head))];
}

function relPath(file, root) {
  const rel = path.relative(root, file);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : path.basename(file);
}

/** Where a session's folder sits inside its repository: '' at the top, 'packages/api' in a subfolder. */
function insideRepo(cwd, root) {
  if (!root) return '';
  const tries = [cwd];
  // git names the repository with links and short names resolved, so compare the resolved folder first.
  try { tries.unshift(fs.realpathSync.native(cwd)); } catch { /* the folder is gone */ }
  for (const from of tries) {
    const rel = path.relative(root, from);
    if (!rel) return '';
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
  }
  return '';
}

// A warning about one branch's repository is { repo, text }, so that a standup for one project can keep its own.
// `missing` marks one about a folder that is gone: its repo is only the folder's old name.
export function buildGroups(rawGroups, day, opts, warnings) {
  const merged = new Map();
  for (const g of rawGroups.values()) {
    const info = opts.git ? repoRoot(g.cwd) : { exists: fs.existsSync(g.cwd), root: null };
    const base = info.root || g.cwd;
    const sub = insideRepo(g.cwd, info.root);
    const branch = g.branch && g.branch !== 'HEAD' ? g.branch : '';
    const key = base + '\u0000' + branch;
    let m = merged.get(key);
    if (!m) { m = { ...newGroup(base, branch), isRepo: !!info.root, folderExists: info.exists }; merged.set(key, m); }
    g.sessions.forEach((s) => m.sessions.add(s));
    for (const t of g.times) m.times.push(t);          // a spread fails on a very long day
    for (const x of g.prompts) m.prompts.push(x);
    m.promptCount += g.promptCount;
    for (const x of g.notes) m.notes.push(x);
    g.files.forEach((f) => {
      // A session can reach its project through a link (on macOS, anything under /tmp or /var), while git
      // reports the resolved folder. Re-anchor each file on the folder git named so the two always line up.
      const within = path.relative(g.cwd, f);
      m.files.add(within && !within.startsWith('..') && !path.isAbsolute(within) ? path.join(base, sub, within) : f);
    });
    for (const x of g.gitCommands) m.gitCommands.push(x);
  }

  const out = [];
  const covered = new Set();
  for (const m of merged.values()) {
    m.times.sort((a, b) => a - b);
    m.prompts.sort((a, b) => a.t - b.t);
    m.notes.sort((a, b) => a.t - b.t);
    const files = [...new Set([...m.files].map((f) => clip(redact(relPath(f, m.cwd)), 160)))];
    const cmds = [...new Set(m.gitCommands)];
    const info = ticketInfo(m.branch, opts.pattern);
    const item = {
      // The name the repository has on GitHub or GitLab, so that a project cloned into a folder of another
      // name, on any machine, is still one project. Without a remote, the folder's name.
      repo: rootName(m.cwd, m.isRepo && opts.git),
      path: cut(m.cwd, 400),
      branch: m.branch ? cut(m.branch, 200) : null,
      ticket: info.ticket,
      ticketGuess: info.guess || undefined,
      evidence: 'no-commits',
      sessions: m.sessions.size,
      firstSeen: hm(new Date(m.times[0])),
      lastSeen: hm(new Date(m.times[m.times.length - 1])),
      activeMinutes: activeMinutes(m.times),
      git: null,
      promptCount: m.promptCount,
      prompts: headAndTail(m.prompts.map((p) => p.text), LIMITS.prompts),
      closingNotes: m.notes.slice(-LIMITS.notes).map((n) => n.text),
      filesEdited: files.slice(0, LIMITS.files),
      filesEditedCount: files.length,
      gitCommands: headAndTail(cmds, LIMITS.gitCommands)
    };
    const ranCommit = cmds.some((c) => COMMIT_CMD.test(c));
    const ranPush = cmds.some((c) => PUSH_CMD.test(c));

    if (!opts.git) item.evidence = 'git-checks-skipped';
    else if (gitState.missing) item.evidence = 'git-unavailable';
    else if (!m.folderExists) {
      item.evidence = 'folder-missing';
      warnings.push({ repo: item.repo, missing: true, text: `${item.repo}: the folder ${m.cwd} no longer exists (a removed worktree?), so its commits could not be checked.` });
    } else if (!m.isRepo) item.evidence = 'not-a-repository';
    else {
      const before = gitState.failures;
      item.git = gitEvidence(m.cwd, m.branch, day, opts.openWork);
      if (opts.openWork) item.openWork = item.git.open;
      delete item.git.open;
      if (gitState.failures !== before) {
        item.evidence = 'cannot-tell';
        item.git.pushed = null;
        if (opts.openWork) item.openWork = null;
        warnings.push({ repo: item.repo, text: `${item.repo}: a Git read failed. Verify the branch before reporting its status.` });
      } else if (item.git.commitScope === 'no-author-configured') {
        if (opts.openWork) item.openWork = null;
        item.evidence = 'cannot-tell';
        warnings.push({ repo: item.repo, text: `${item.repo}: no local history for ${m.branch || 'this branch'} and no git user.email is set, so its commits cannot be told apart from other people's.` });
      } else if (item.git.commitCount) {
        item.evidence = item.git.pushed === true ? 'committed-and-pushed' : 'committed';
      }
    }
    if (item.evidence === 'no-commits' && ranCommit) item.note = 'This session ran git commit, but no commit made on this branch today was found.';
    if (item.evidence === 'committed' && ranPush) item.note = 'A push or pull request command ran in the session, but the branch is not known to be fully pushed.';
    item._sort = m.times[0];
    // A session with no branch recorded accounts for nothing: commits made in that checkout are still looked for.
    if (item.git && m.branch) covered.add(m.cwd + '\u0000' + m.branch);
    out.push(item);
  }
  out.sort((a, b) => a._sort - b._sort);
  out.forEach((g) => delete g._sort);
  out.covered = covered;
  return out;
}

/** Keep the printed JSON inside what Claude Code's Bash tool returns, trimming the least useful text first. */
export function fitToBudget(result, budget = OUTPUT_BUDGET) {
  const size = () => JSON.stringify(result).length;
  // The queue and the warnings are bounded first: both can grow without limit from one run to the next.
  if (result.pending && (result.pending.length > 6 || JSON.stringify(result.pending).length > 3000)) {
    result.pendingCount = result.pending.length;
    result.pending = capList(result.pending.map((e) => `${e.date} ${e.ticket || '(no ticket)'} ${projectOf(e)}: ${clip(e.title, 60)}`), 20, 'queued entries');
    result.pendingNote = 'Queued entries are listed in short form. Use --format-pending to get their page lines.';
  }
  // A day's notes are bounded in number and length, but together they can still be large.
  if (result.userNotes && JSON.stringify(result.userNotes).length > 4000) {
    result.userNotes = result.userNotes.map((n) => ({ ...n, text: clip(n.text, 120) }));
    result.userNotesNote = 'Notes were shortened to fit. Use --list-notes to read them in full.';
  }
  result.warnings = capList(result.warnings.map((w) => clip(w, 300)), 8, 'warnings');
  if (size() <= budget) return result;

  const finished = (g) => /^committed/.test(g.evidence);
  const steps = [
    (g) => { g.prompts = headAndTail(g.prompts, 6).map((p) => clip(p, 160)); },
    (g) => { g.closingNotes = g.closingNotes.slice(-1).map((n) => clip(n, 300)); g.filesEdited = g.filesEdited.slice(0, 10); },
    (g) => { g.gitCommands = g.gitCommands.slice(0, 4); if (g.git) g.git.commits = g.git.commits.slice(0, 10); },
    (g) => { if (!finished(g)) { g.prompts = g.prompts.slice(0, 2); g.closingNotes = []; g.filesEdited = g.filesEdited.slice(0, 3); } },
    (g) => { g.prompts = headAndTail(g.prompts, 3).map((p) => clip(p, 120)); g.filesEdited = g.filesEdited.slice(0, 5); },
    (g) => { if (!finished(g)) { g.prompts = []; g.filesEdited = []; g.gitCommands = []; g.path = undefined; } }
  ];
  result.truncated = true;
  result.warnings.unshift('The day was too large to print in full: some prompts, notes or groups were shortened. See "omittedGroups" for any group left out.');
  if (result.otherCommits && result.otherCommits.length) {
    result.otherCommits.forEach((o) => { o.commits = o.commits.slice(0, 2).map((c) => ({ ...c, subject: clip(c.subject, 70) })); });
    if (size() <= budget) return result;
  }
  for (const step of steps) {
    result.groups.forEach(step);
    if (size() <= budget) return result;
  }
  if (result.otherCommits && result.otherCommits.length) {
    result.otherCommits = result.otherCommits.map((o) => `${o.repo} @ ${o.branch ? clip(o.branch, 60) : '(no branch)'}: ${o.commitCount} commit(s), ${o.evidence}`);
    result.otherCommitsNote = 'Branches with commits outside sessions are listed in short form.';
    if (size() <= budget) return result;
  }
  // Still too large: leave out whole groups, unfinished ones first, and name them where the reader will see it.
  const names = [];
  const overhead = 1500;
  while (size() + overhead > budget && result.groups.length > 1) {
    let i = -1;
    for (let k = result.groups.length - 1; k >= 0; k--) if (!finished(result.groups[k])) { i = k; break; }
    const dropped = result.groups.splice(i >= 0 ? i : result.groups.length - 1, 1)[0];
    names.push(`${dropped.repo}${dropped.branch ? ' @ ' + clip(dropped.branch, 60) : ''} (${dropped.evidence})`);
  }
  // Finished groups are named first, so a cut list never hides one.
  names.sort((a, b) => Number(/\(committed/.test(b)) - Number(/\(committed/.test(a)));
  result.omittedGroups = capList(names, 25, 'groups');
  return result;
}
