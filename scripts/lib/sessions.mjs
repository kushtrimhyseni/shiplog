// shiplog digest: Reading the Claude Code session files of one day.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { LIMITS, OUTSIDE, cut, clip } from './shared.mjs';
import { toDate } from './dates.mjs';
import { redact } from './redact.mjs';
import { isWorkFile } from './data-folder.mjs';

/* ---------------------------------------------------------------- session files */

export function listSessionFiles(root, sinceMs) {
  const files = [];
  const walk = (dir, depth) => {
    let items;
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      const full = path.join(dir, it.name);
      if (it.isDirectory()) {
        if (depth < 4 && it.name !== 'tool-results') walk(full, depth + 1);
      } else if (it.isFile() && it.name.endsWith('.jsonl')) {
        let st;
        try { st = fs.statSync(full); } catch { continue; }
        if (st.mtimeMs >= sinceMs) files.push(full);
      }
    }
  };
  walk(root, 0);
  return files.sort();
}

/** The working folder recorded in a session file, read from its first lines. */
async function folderOf(file) {
  const input = fs.createReadStream(file, { encoding: 'utf8', end: 512 * 1024 });
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  let seen = 0, found = '';
  try {
    for await (const line of rl) {
      if (++seen > 200) break;
      if (!line.includes('"cwd"')) continue;
      try {
        const o = JSON.parse(line);
        if (o && typeof o.cwd === 'string' && o.cwd) { found = o.cwd; break; }
      } catch { /* a cut or unreadable line */ }
    }
  } catch { /* unreadable file */ } finally { rl.close(); input.destroy(); }
  return found;
}

/**
 * The repositories under the repoRoots setting: each folder itself when it is a repository, and every folder
 * directly inside it that is one. One level only. A folder is a repository when it holds .git, so a folder
 * that merely sits inside some other repository, such as a home folder kept in git, is not taken for one.
 */
export function configuredRepos(text, warnings, deadline = Infinity) {
  const found = [];
  const isRepo = (dir) => { try { return fs.existsSync(path.join(dir, '.git')); } catch { return false; } };
  for (const folder of String(text ?? '').split(',').map((p) => p.trim()).filter(Boolean)) {
    if (Date.now() >= deadline) break;
    let st;
    try { st = fs.statSync(folder); } catch { warnings.push(`repoRoots: ${cut(folder, 200)} no longer exists, so it was not looked at.`); continue; }
    if (!st.isDirectory()) { warnings.push(`repoRoots: ${cut(folder, 200)} is not a folder, so it was not looked at.`); continue; }
    if (isRepo(folder)) found.push(folder);
    let kids = [];
    try { kids = fs.readdirSync(folder, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); }
    catch { warnings.push(`repoRoots: the folders in ${cut(folder, 200)} could not be listed.`); }
    for (const k of kids) {
      if (Date.now() >= deadline) break;
      if (isRepo(path.join(folder, k))) found.push(path.join(folder, k));
    }
  }
  return [...new Set(found)];
}

/** Working folders of projects with a session since `sinceMs`, most recent first. One session file is opened per project. */
export async function recentFolders(root, sinceMs, warnings, deadline = Infinity) {
  let dirs;
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return []; }
  const newest = [];
  for (const d of dirs) {
    if (Date.now() >= deadline) break;
    const dir = path.join(root, d.name);
    let best = null;
    let items;
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const it of items) {
      if (Date.now() >= deadline) break;
      if (!it.isFile() || !it.name.endsWith('.jsonl')) continue;
      let st;
      try { st = fs.statSync(path.join(dir, it.name)); } catch { continue; }
      if (st.mtimeMs >= sinceMs && (!best || st.mtimeMs > best.mtimeMs)) best = { file: path.join(dir, it.name), mtimeMs: st.mtimeMs };
    }
    if (best) newest.push(best);
  }
  newest.sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (newest.length > OUTSIDE.folders) warnings.push(`${newest.length} projects had a session in the last ${OUTSIDE.days} days. Commits outside sessions were looked for in the ${OUTSIDE.folders} used most recently only.`);
  const folders = [];
  for (const n of newest.slice(0, OUTSIDE.folders)) {
    if (Date.now() >= deadline) break;
    const cwd = await folderOf(n.file);
    if (cwd && !folders.includes(cwd)) folders.push(cwd);
  }
  return folders;
}

const NOISE_PREFIX = /^\s*(?:<(?:command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|system-reminder|task-notification|bash-input|bash-stdout|bash-stderr|user-prompt-submit-hook)\b|Caveat:|\[Request interrupted|This session is being continued from a previous conversation|Base directory for this skill:)/i;
// One of this plugin's own commands. What Claude says in answer is about the log, not about the work.
// Only a message that begins with the command counts: a summary that merely quotes one does not.
const OWN_COMMAND = /^\s*(?:<command-message>[^<]{0,200}<\/command-message>\s*)?<command-name>\/?shiplog:[a-z-]+<\/command-name>/;
// Any slash command, ours or another one. A command that is not ours is the user asking for something again.
const ANY_COMMAND = /^\s*(?:<command-message>[^<]{0,200}<\/command-message>\s*)?<command-name>/;

// Monitor messages start their own turns, often long after /shiplog:watch.
// Match the structured event, never a prompt that merely quotes the output.
function watchNotification(o) {
  if (o.type !== 'user' || o.isSidechain || o.isCompactSummary || o.origin?.kind === 'human') return false;
  const raw = rawText(o.message?.content).trimStart();
  return raw.startsWith('<task-notification>') &&
    /<event>shiplog watch: [^\n]* --watch-event [0-9a-f]{12}<\/event>/.test(raw);
}

// An alert that arrives while Claude is busy starts no turn: it is an attachment in the turn of the work, and no row
// says where Claude's answer to it ends, and a post it leads to goes on in turns the user starts with an answer. So
// only what is plainly the watch is left out: its command and those of a post, the working files of a run, each with
// the result, and the part of a reply from a line that begins as the watch's instructions ask. The rest is work.
const WATCH_CMD = /digest\.mjs"? .*--watch-event [0-9a-f]{12}\s*$/;
// One command of the script and nothing else in the same call, as the skills write it. In double quotes a shell
// still runs what stands in $( ) or backticks.
const OWN_SCRIPT = /^\s*node "[^"\n]*\/scripts\/digest\.mjs"(?: --[a-z-]+(?: (?:"[^"\n$`]*"|(?!--)[^"\s;&|<>$`]+))?)+\s*$/;
const WATCH_REPLY = /^[ \t*_]{0,8}shiplog watch:[\s\S]*/m;
/** Whether a message is a step of the watch or of a post, its result or a reply about it and nothing else. `calls` keeps the ids of the steps. */
function aboutWatch(content, calls) {
  if (!Array.isArray(content) || content.length !== 1 || !content[0]) return false;
  const [c] = content;
  if (c.type === 'tool_result') return calls.has(c.tool_use_id);
  if (c.type === 'text') return typeof c.text === 'string' && WATCH_REPLY.test(c.text) && !c.text.replace(WATCH_REPLY, '').trim();
  if (c.type !== 'tool_use') return false;
  const own = c.name === 'Bash' ? WATCH_CMD.test(c.input?.command) || OWN_SCRIPT.test(c.input?.command)
    : EDIT_TOOLS.has(c.name) && isWorkFile(String(c.input?.file_path ?? '').split(/[\\/]/).pop());
  if (!own) return false;
  calls.add(c.id);
  return true;
}

/** The text of a message as it was stored, whatever it holds. */
function rawText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n');
}

function humanText(content) {
  let text = '';
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    if (content.some((c) => c && c.type === 'tool_result')) return '';
    text = content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n');
  }
  text = text.slice(0, 200000).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ').trim();
  if (!text || NOISE_PREFIX.test(text)) return '';
  return text;
}

const GIT_CMD = /(?:^|[\s;&|(])(?:git\s+(?:-C\s+\S+\s+)?(?:commit|push|merge|rebase|cherry-pick|tag|revert)\b|gh\s+pr\s+(?:create|merge|ready)\b|glab\s+mr\s+(?:create|merge)\b)/;
/**
 * The git operations a shell command runs, each once, and nothing it runs them with: `git push`, `gh pr create`.
 * A command can hold a client's folder, a commit message or other text beside the operation, so none of it is kept.
 */
function gitOps(command) {
  const out = [];
  for (const m of command.matchAll(new RegExp(GIT_CMD.source, 'g'))) {
    const op = m[0].replace(/^[\s;&|(]/, '').replace(/\s+-C\s+\S+/, '').split(/\s+/).join(' ');
    if (!out.includes(op)) out.push(op);
  }
  return out;
}
export const PUSH_CMD = /\bgit\s+(?:-C\s+\S+\s+)?push\b|\bgh\s+pr\s+(?:create|merge)\b|\bglab\s+mr\s+(?:create|merge)\b/;
export const COMMIT_CMD = /\bgit\s+(?:-C\s+\S+\s+)?commit\b/;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

export function newGroup(cwd, branch) {
  return { cwd, branch, sessions: new Set(), times: [], prompts: [], promptCount: 0, notes: [], files: new Set(), gitCommands: [] };
}

export async function scanFile(file, day, groups, stats, inspect, seen) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  let lastCwd = '', lastBranch = '';
  let lines = 0, isoLines = 0;
  let hits = 0;
  // True from one of this plugin's commands until the user next asks for something.
  let ownTurn = false;
  const watchTurns = new Set();
  let inWatch = false;
  const watchCalls = new Set();
  const fallbackSession = path.basename(file, '.jsonl');
  // Only the top-level timestamp belongs to this event. Nested tool output
  // may include other dates even on a row whose own timestamp is numeric.
  for await (const line of rl) {
    if (!line) continue;
    lines++;
    handle(line);
  }
  if (lines && !hits && isoLines === 0) stats.oddFiles++;

  function handle(line) {
    let o;
    try { o = JSON.parse(line); } catch { stats.badLines++; return; }
    if (!o || typeof o !== 'object') return;

    if (typeof o.cwd === 'string' && o.cwd) lastCwd = o.cwd;
    if (typeof o.gitBranch === 'string') lastBranch = o.gitBranch;
    if (o.timestamp === undefined) { stats.noTimestamp++; return; }
    const ts = toDate(o.timestamp);
    if (!ts) { stats.badTimestamp++; return; }
    if (typeof o.timestamp === 'string') isoLines++;
    else stats.oddTimestamp++;
    const user = o.type === 'user' && o.isSidechain !== true && o.isMeta !== true && o.isCompactSummary !== true;
    // Exclude the event, its tool calls and the answer before recording any
    // activity. Keep a resumed coding turn even if it has no new user prompt.
    if (watchNotification(o)) {
      if (o.turnPromptId) watchTurns.add(o.turnPromptId);
      inWatch = true;
    } else if (o.turnPromptId && (user || o.type === 'assistant')) {
      inWatch = watchTurns.has(o.turnPromptId);
    } else if (user && inWatch) {
      // Older rows can lack turn IDs. Tool results continue the same turn.
      const content = o.message?.content;
      if (o.origin?.kind === 'task-notification' || humanText(content) || ANY_COMMAND.test(rawText(content))) inWatch = false;
    }
    if (ts < day.start) {
      if (user) ownTurn = turnState(ownTurn, o.message && o.message.content);
      return;
    }
    if (ts >= day.end) return;
    if (typeof o.uuid === 'string') {
      if (seen.has(o.uuid)) return;   // the same message copied into a resumed session
      seen.add(o.uuid);
    }

    hits++;
    stats.entries++;
    if (typeof o.gitBranch === 'string') stats.withBranch++;

    if (inspect) {
      const kind = String(o.type);
      const rec = (inspect.types[kind] ||= { count: 0, fields: new Set() });
      rec.count++;
      Object.keys(o).forEach((k) => rec.fields.add(k));
      const content = o.message && o.message.content;
      if (Array.isArray(content)) {
        for (const c of content) {
          if (!c || typeof c !== 'object') continue;
          inspect.blocks[c.type] = (inspect.blocks[c.type] || 0) + 1;
          if (c.type === 'tool_use') inspect.tools[c.name] = (inspect.tools[c.name] || 0) + 1;
        }
      }
      return;
    }

    if (o.type !== 'user' && o.type !== 'assistant') { stats.otherTypes++; return; }
    const side = o.isSidechain === true;
    const content = o.message && o.message.content;

    // One of this plugin's own commands starts a turn that is about the log, and the next thing the user asks
    // for ends it. Nothing in between is work: it adds no folder, no time, no prompt and no note to the day.
    if (user) ownTurn = turnState(ownTurn, content);
    if (ownTurn || inWatch || aboutWatch(content, watchCalls)) { stats.own++; return; }

    const cwd = (typeof o.cwd === 'string' && o.cwd) || lastCwd;
    if (!cwd) { stats.noCwd++; return; }
    const branch = typeof o.gitBranch === 'string' ? o.gitBranch : lastBranch;
    const key = cwd + '\u0000' + branch;
    let g = groups.get(key);
    if (!g) { g = newGroup(cwd, branch); groups.set(key, g); }
    g.sessions.add(o.sessionId || fallbackSession);
    const t = ts.getTime();
    g.times.push(t);

    if (o.type === 'user') {
      stats.userEntries++;
      if (content === undefined) stats.noContent++;
      if (side || o.isMeta === true || o.isCompactSummary === true) return;
      const text = humanText(content);
      if (!text) return;
      stats.prompts++;
      g.promptCount++;
      g.prompts.push({ t, text: clip(redact(text), LIMITS.promptChars) });
      if (g.prompts.length > 400) g.prompts.splice(200, 100);   // keep the start and the end of a very long day
    } else {
      stats.assistantEntries++;
      if (!Array.isArray(content)) return;
      for (const c of content) {
        if (!c || typeof c !== 'object') continue;
        const said = c.type === 'text' && !side && typeof c.text === 'string' ? c.text.replace(WATCH_REPLY, '') : '';
        if (said.trim().length > 40) {
          g.notes.push({ t, text: clip(redact(said), LIMITS.noteChars) });
          if (g.notes.length > 40) g.notes.splice(0, 20);
        } else if (c.type === 'tool_use' && c.input && typeof c.input === 'object') {
          stats.toolUses++;
          const ops = c.name === 'Bash' && typeof c.input.command === 'string' ? gitOps(c.input.command.slice(0, 2000)) : [];
          if (ops.length) {
            for (const op of ops) if (g.gitCommands.length < 60) g.gitCommands.push(op);
          } else if (EDIT_TOOLS.has(c.name)) {
            const p = c.input.file_path || c.input.notebook_path;
            if (typeof p === 'string' && p) g.files.add(p);
          }
        }
      }
    }

  }
}

/** Whether one of this plugin's turns is still running after this message from the user. */
function turnState(ownTurn, content) {
  const raw = rawText(content).slice(0, 2000);
  if (OWN_COMMAND.test(raw)) return true;
  if (ownTurn && (humanText(content) || ANY_COMMAND.test(raw))) return false;
  return ownTurn;
}
