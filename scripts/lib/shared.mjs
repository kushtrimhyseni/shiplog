// shiplog digest: Limits, small text and date helpers, and fail(): used by every other module.
import { createHash } from 'node:crypto';

export const IDLE_GAP_MS = 5 * 60 * 1000;      // a gap longer than this is not counted as active time
export const REDACT_INPUT_CHARS = 4000;        // text is cut to this before redaction, so no pattern sees a huge input
export const OUTPUT_BUDGET = 24000;            // Claude Code's Bash tool returns about 30,000 characters
export const LIMITS = { prompts: 10, promptChars: 240, notes: 2, noteChars: 500, files: 20, gitCommands: 10, commits: 20 };
// Commits made outside Claude Code sessions: how far back a repository is remembered, and how much is looked at and printed.
export const OUTSIDE = { days: 30, folders: 40, branches: 8, commits: 5, subjectChars: 110, timeMs: 5000 };
// Repositories under the folders named in the repoRoots setting have a cap of their own, so that the cap on
// folders that had a session never pushes out the ones the user named.
export const ROOTS = { repos: 60 };

export function fail(msg) {
  process.stderr.write(`shiplog: ${msg}\n`);
  process.exit(2);
}

/* ---------------------------------------------------------------- dates */

const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const TEXT_FIELDS = { ticket: 60, repo: 80, title: 200, problem: 1200, fix: 1200, why: 1200 };

/**
 * Text as it is stored: one line, with no control characters. Characters that cannot be seen, or that change
 * the direction of the text around them, are removed, so two names that look the same are the same.
 */
// eslint-disable-next-line no-control-regex
export const INVISIBLE = /[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
/** As `tidy`, but the spaces inside are kept: the page tells the project "A  B" from "A B". */
// eslint-disable-next-line no-control-regex
export const oneLine = (value) => String(value).replace(INVISIBLE, '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim();
export const tidy = (value) => oneLine(value).replace(/\s+/g, ' ');
/**
 * A project name as an entry stores it, so the digest, the page and the standup all use the same one. An entry's
 * name keeps its inner spaces (`clean` is `oneLine`), as the page does; a folder's name is tidied.
 */
export function projectName(value, clean = tidy) {
  const name = clean(value);
  if (name.length <= TEXT_FIELDS.repo) return name;
  const suffix = createHash('sha256').update(name).digest('hex').slice(0, 12);
  return wholeChars(name, TEXT_FIELDS.repo - 13) + '-' + suffix;
}

/** The first `max` units of a text, never ending in half of a character. */
export function wholeChars(text, max) {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}
export const ALIAS_LIMIT = { name: 80, count: 200 };
export const isPlainMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** Shorten without touching the text otherwise: names and paths must stay exactly as they are. */
export const cut = (text, max) => (text.length > max ? text.slice(0, max) : text);

export function clip(text, max) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
}

export const capList = (list, max, what) => (list.length <= max ? list : [...list.slice(0, max), `and ${list.length - max} more ${what}`]);
