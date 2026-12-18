// shiplog digest: Running git read-only, and naming repositories.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { projectName } from './shared.mjs';

/* ---------------------------------------------------------------- git */

// git not found is believed for this long. A monitor lives for hours, and git can be back after an update.
export const MISSING_RETRY_MS = 30000;
export const gitState = { missing: false, missingAt: 0, deadline: Infinity, failures: 0, timeouts: 0, reflogCut: false, byOthers: new Set(), redirected: [] };
// Settings a repository's own config could use to run a program during a read-only command are switched off.
// log.mailmap is off because a repository can point it at a file that never ends. safe.bareRepository stops git
// from adopting a folder that merely looks like a repository inside a checkout, config and all.
const GIT_SAFE = ['-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', '-c', 'core.pager=cat', '-c', 'protocol.ext.allow=never',
  '-c', 'log.mailmap=false', '-c', 'safe.bareRepository=explicit'];
// git is started from the plugin's own scripts folder, never from the project: on Windows a program is looked for in
// the current folder before the PATH, and the project is not a place to run programs from. Every call names
// its repository with -C.
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
// A repository set up as a partial clone makes git fetch missing objects on demand, which would run the
// transport commands named in that repository's config. Fetching is switched off twice over: newer git obeys
// GIT_NO_LAZY_FETCH, and GIT_ALLOW_PROTOCOL with no real protocol in it stops every transport on older git.
// git is started with only the variables it needs to find itself, the home folder and its own config.
// Nothing else from the shell, such as an access token kept in a variable, is handed to it.
const GIT_NEEDS = ['PATH', 'Path', 'PATHEXT', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramData',
  'SystemRoot', 'SYSTEMROOT', 'windir', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'XDG_CONFIG_HOME', 'GIT_EXEC_PATH', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM'];
const GIT_ENV = { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', LC_ALL: 'C', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' };
for (const name of GIT_NEEDS) if (process.env[name] !== undefined) GIT_ENV[name] = process.env[name];

export function git(cwd, args) {
  const remaining = gitState.deadline - Date.now();
  if (gitState.missing && Date.now() - gitState.missingAt >= MISSING_RETRY_MS) gitState.missing = false;
  if (gitState.missing || remaining <= 0) return null;
  try {
    return execFileSync('git', [...GIT_SAFE, '-C', cwd, ...args], {
      encoding: 'utf8', timeout: Math.min(8000, remaining), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env: GIT_ENV, maxBuffer: 16 * 1024 * 1024, cwd: SCRIPT_DIR
    }).trimEnd();   // not a pattern: output can hold a very long run of spaces
  } catch (e) {
    if (e && e.code === 'ENOENT') { gitState.missing = true; gitState.missingAt = Date.now(); }
    else if (e && (e.killed || e.code === 'ETIMEDOUT')) gitState.timeouts++;
    // A missing setting/ref or a negative ancestor check has a documented negative exit.
    const negative = e.status === 1 && ['merge-base', 'config', 'rev-parse', 'symbolic-ref'].includes(args[0]);
    const outside = e.status === 128 && args[1] === '--show-toplevel';
    if (!negative && !outside) gitState.failures++;
    return null;
  }
}
export const gitOk = (cwd, args) => git(cwd, args) !== null;

// Branch names come from session files. Anything that is not a plain branch name is not passed to git.
export function safeBranch(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 200 && name !== 'HEAD'
    // eslint-disable-next-line no-control-regex
    && !/^[-.]|[\u0000-\u0020~^:?*[\\\u007f]|\.\.|@\{|\/\/|\.lock$|\/$/.test(name);
}

/**
 * Whether `root` is `folder` or one of the folders above it. Folders are compared by identity on disk, not by
 * name, so links, letter case, short names and mapped drives cannot make one folder look like two.
 */
function holdsFolder(root, folder) {
  let target;
  try { target = fs.statSync(root, { bigint: true }); } catch { return true; }   // cannot tell: do not turn a repository away
  let dir = path.resolve(folder);
  for (let i = 0; i < 200; i++) {
    let st;
    try { st = fs.statSync(dir, { bigint: true }); } catch { return true; }
    if (st.dev === target.dev && st.ino === target.ino) return true;
    const up = path.dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
  return false;
}

export const rootCache = new Map();
export function repoRoot(cwd) {
  if (rootCache.has(cwd)) return rootCache.get(cwd);
  const info = { exists: fs.existsSync(cwd), root: null };
  if (info.exists) info.root = git(cwd, ['rev-parse', '--show-toplevel']);
  // A repository's config can name any folder as its working folder (core.worktree). One that does not hold
  // the session's folder is another project, and is not read in this one's name.
  if (info.root && !holdsFolder(info.root, cwd)) { gitState.redirected.push({ cwd, root: info.root }); info.root = null; }
  rootCache.set(cwd, info);
  return info;
}

/**
 * The repository's name as its host knows it: the last part of the address of its "origin" remote, or of its
 * only remote, such as Juniper for git@github.com:acme/Juniper.git. Only that name is kept: the
 * address itself can hold a user name or a token, and is never printed. Without a usable remote, null.
 */
const remoteNames = new Map();
export function remoteName(root) {
  if (remoteNames.has(root)) return remoteNames.get(root);
  const urls = new Map();
  for (const line of (git(root, ['config', '--get-regexp', '^remote\\..*\\.url$']) || '').split('\n')) {
    const m = /^remote\.(.+)\.url\s+(.+)$/.exec(line);
    if (m) urls.set(m[1], m[2].trim());
  }
  const url = urls.get('origin') ?? (urls.size === 1 ? [...urls.values()][0] : null);
  let name = null;
  if (url) {
    const tail = url.replace(/[?#].*$/, '').split(/[/:\\]/).filter(Boolean).pop() || '';
    const bare = tail.endsWith('.git') ? tail.slice(0, -4) : tail;
    if (/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(bare)) name = projectName(bare);
  }
  remoteNames.set(root, name);
  return name;
}
/**
 * A repository's name: its remote's, else its folder's. A standup for one project matches notes, sessions and
 * commits by it, so all three take it from here. Without git, or outside a repository, the folder's name.
 */
export const rootName = (root, useGit = true) => (useGit && remoteName(root)) || projectName(path.basename(root) || root);
