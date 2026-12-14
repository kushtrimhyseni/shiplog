// shiplog digest: Ticket ids from branch names.
import { Script } from 'node:vm';
// Only this constant program is compiled. Pattern and subject are data.
// Limit custom regex execution independently of Git command timeouts.
const matchTicket = new Script('new RegExp(pattern, "i").exec(subject)');

/* ---------------------------------------------------------------- ticket ids */

const NOT_TICKET_PREFIX = new Set([
  'FEATURE', 'FEAT', 'FIX', 'BUGFIX', 'BUG', 'HOTFIX', 'RELEASE', 'REL', 'VERSION', 'VER',
  'SPRINT', 'ISSUE', 'PR', 'MR', 'PATCH', 'TASK', 'CHORE', 'REFACTOR', 'TEST', 'TESTS', 'DOCS',
  'WIP', 'TMP', 'TEMP', 'DEV', 'STAGE', 'STAGING', 'PROD', 'UTF', 'ISO', 'SHA', 'MD', 'ES',
  'NODE', 'VUE', 'PHP', 'PYTHON', 'JAVA', 'NET', 'HTTP', 'HTTPS', 'IPV', 'COVID',
  'OAUTH', 'OAUTH2', 'LOG4J', 'PY3', 'PY2', 'GPT', 'CLAUDE', 'ES6', 'ES5', 'HTML5', 'CSS3', 'WEB3',
  'BASE64', 'SHA256', 'MD5', 'UTF8', 'ISO8601', 'RFC', 'CVE', 'PHP7', 'PHP8', 'NODE18', 'NODE20', 'NODE22',
  'ANGULAR', 'REACT', 'NEXT', 'LARAVEL', 'DJANGO', 'RAILS', 'TYPESCRIPT', 'WEBPACK', 'VITE', 'ESLINT'
]);
const BOT_BRANCH = /^(?:dependabot|renovate|snyk|greenkeeper)[/-]/i;

// A real project key has at least two letters and is not a common branch word: V2-1 and FIX-3 are not tickets.
function plausible(id) {
  const prefix = id.split('-')[0];
  return (prefix.match(/[A-Z]/g) || []).length >= 2 && !NOT_TICKET_PREFIX.has(prefix);
}

/**
 * The ticket a branch name points to: { ticket, guess }. `guess` is true when the name only looks like a
 * ticket (fix/404-page, tailwind-4-upgrade) and a person should confirm it.
 */
export function ticketInfo(branch, customPattern) {
  const none = { ticket: null, guess: false };
  if (!branch) return none;
  if (customPattern) {
    if (customPattern.length > 256 || branch.length > 200) return none;
    let m;
    try {
      m = matchTicket.runInNewContext({ pattern: customPattern, subject: branch }, { timeout: 50 });
    } catch (e) {
      if (e.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new Error('ticketPattern timed out. Simplify it or clear the setting.');
      return none;
    }
    return m ? { ticket: String(m[1] || m[0]).toUpperCase(), guess: false } : none;
  }
  if (BOT_BRANCH.test(branch)) return none;
  // An id is letters, a dash, digits, and is not the start of a version number such as lodash-4.17.21.
  const tail = '(?![A-Za-z0-9])(?!\\.\\d)';
  const strict = new RegExp('(?:^|[^A-Za-z0-9])([A-Z][A-Z0-9]{1,14}-\\d{1,7})' + tail).exec(branch);
  if (strict && plausible(strict[1])) return { ticket: strict[1], guess: false };
  const year = /^(?:19|20)\d\d$/;
  // A number right after a word that means "issue" is an issue number.
  const named = /(?:^|[/_-])(?:issues?|gh|ticket|pr|mr)[/_#-]?#?(\d{1,6})(?![\d.A-Za-z])|#(\d{1,6})(?![\d.A-Za-z])/i.exec(branch);
  if (named && !year.test(named[1] || named[2])) return { ticket: '#' + (named[1] || named[2]), guess: false };
  // Everything below is a guess: lower-case ids (tailwind-4), and bare numbers (fix/404-page, 486-part-page).
  const loose = new RegExp('(?:^|[^A-Za-z0-9])([A-Za-z][A-Za-z0-9]{1,14}-\\d{1,7})' + tail, 'g');
  let m;
  while ((m = loose.exec(branch))) {
    const id = m[1].toUpperCase();
    if (plausible(id) && !/^(?:fix|bug|bugfix|hotfix|feature|feat|task)$/i.test(id.split('-')[0])) return { ticket: id, guess: true };
    loose.lastIndex = m.index + 1;
  }
  const keyed = /(?:^|[/_-])(?:bug|bugfix|task|fix|hotfix|feature|feat)[/_-](\d{1,6})(?![\d.A-Za-z])/i.exec(branch);
  if (keyed && !year.test(keyed[1])) return { ticket: '#' + keyed[1], guess: true };
  const leading = /(?:^|\/)(\d{2,6})[-_](?=[A-Za-z])/.exec(branch);
  if (leading && !year.test(leading[1])) return { ticket: '#' + leading[1], guess: true };
  return none;
}
