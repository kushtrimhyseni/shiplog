// shiplog digest: Redaction of secrets from any text the script prints or stores.
import { REDACT_INPUT_CHARS, INVISIBLE, tidy, wholeChars } from './shared.mjs';

/* ---------------------------------------------------------------- redaction */

const TRIVIAL_VALUE = /^["']?(?:true|false|null|none|undefined|yes|no|\d{1,6})["']?$/i;
// A bare value runs to the next space, so it can end in punctuation. Two or three characters are a word such as
// "it" or "is", not a secret.
function isTrivialValue(value) {
  const quoted = value.charAt(0) === '"' || value.charAt(0) === "'";
  const core = quoted ? value : value.replace(/[,;.:)\]}]+$/, '');
  return TRIVIAL_VALUE.test(core) || (!quoted && core.length < 4);
}
const looksLikeToken = (v) => /\d/.test(v) || (/[a-z]/.test(v) && /[A-Z]/.test(v)) || v.length >= 24;
/** A value as it was written after a key, without its quotes and the punctuation that ends a sentence. */
const bareValue = (v) => v.replace(/^["']|["',;.:)\]}]+$/g, '');
const hideToken = (m, key, value) => { const v = bareValue(value); return (/\d/.test(v) && v.length >= 8) || (v.length >= 24 && !/\s/.test(v)) ? key + '[redacted]' : m; };

// Runs of token-like characters. A run is hidden only when one unbroken piece of it
// looks random, so file paths and branch names survive.
function hideIfRandom(run) {
  for (const piece of run.split(/[/_.=-]+/)) {
    if (piece.length >= 24 && /\d/.test(piece) && /[a-z]/.test(piece) && /[A-Z]/.test(piece)) return '[redacted]';
  }
  // An AWS secret key is 40 characters that can hold "/", which cuts it into short pieces above.
  // shortcut: a path of exactly 40 such characters with a digit and both cases is hidden too; tell them apart if that is reported.
  if (/^[A-Za-z0-9+/]{40}$/.test(run) && /\d/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run)) return '[redacted]';
  return run;
}

const SECRET_WORDS = ['password', 'passwd', 'passphrase', 'pass', 'pwd', 'secret', 'token', 'apikey', 'api_key', 'api-key', 'accesskey', 'access_key', 'access-key', 'privatekey', 'private_key', 'private-key', 'clientsecret', 'client_secret', 'client-secret'];

// "accessToken", "DB_PASSWORD" and "token" name a secret. "tokens", "tokenizer" and "secretary" do not:
// there the word runs on in lower case.
function isSecretKey(key) {
  const lower = key.toLowerCase();
  for (const word of SECRET_WORDS) {
    for (let i = lower.indexOf(word); i >= 0; i = lower.indexOf(word, i + 1)) {
      const next = key.charAt(i + word.length);
      if (next >= 'a' && next <= 'z') continue;
      // "pass" is a common ending: DB_PASS and dbPass name a secret, bypass and compass do not.
      if (word === 'pass' && i > 0) {
        const before = key.charAt(i - 1), first = key.charAt(i);
        if (before >= 'a' && before <= 'z' && first === 'p') continue;
      }
      return true;
    }
  }
  return false;
}

// A rule put together from parts, so that each key below is written once.
const joined = (flags, ...parts) => new RegExp(parts.map((part) => part.source).join(''), flags);
const SECRET_KEY = /((?:^|[^A-Za-z0-9_.-])[A-Za-z0-9_.-]{0,40}?(?:password|passwd|pass|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)[A-Za-z0-9_.-]{0,40}(?:\\*["'])?\s*[:=]\s*)/;
const CREDENTIALS_KEY = /(credentials?(?:\\*["'])?\s*[:=]\s*)/;
const CAPITALS_KEY = /(\b[A-Z][A-Z0-9_]{0,40}_KEY(?:\\*["'])?\s*[:=]\s*)/;
const VALUE = /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s"']+)/;
// A quote that never closes, also when the input was cut before it did: the value runs to the end of the text.
// In 'the "Password:" label' the quote closes a name and opens no value: a space, or punctuation and a space, follows it.
// These are rules of their own, after the ones for VALUE: a key that names no secret ("tokens") would otherwise
// take the rest of the text with it, and a labelled secret in there would stay.
const OPEN_VALUE = /("(?![),.;:!?\]}>]*(?:\s|$))(?:[^"\\]|\\[\s\S])+\\?$|'(?![),.;:!?\]}>]*(?:\s|$))(?:[^'\\]|\\[\s\S])+\\?$)/;
// The same two for a value in escaped quotes, as in JSON inside a JSON text: {\"password\":\"x\"}. It ends at the
// quote with as many backslashes as the one that opened it: one with more is part of the value.
const ESCAPED_VALUE = /((\\+["'])(?![),.;:!?\]}>]*(?:\s|$))(?:(?!(?<!\\)\3)[\s\S])*(?<!\\)\3)/;
const OPEN_ESCAPED_VALUE = /((\\+["'])(?![),.;:!?\]}>]*(?:\s|$))(?:(?!(?<!\\)\3)[\s\S])+$)/;
// A flag's value, as a shell reads it: a backslash escapes a quote between double quotes only. A closing quote
// right after the flag, as in "add '--token=' to the list", is no value, and neither is the sign in "--token = x".
const FLAG_VALUE = /("(?:[^"\\]|\\[\s\S])*"|'[^']*'|"(?![),.;:!?\]}>]*(?:\s|$))(?:[^"\\]|\\[\s\S])+\\?$|'(?![),.;:!?\]}>]*(?:\s|$))[^']+$|(?!["'`):=]+(?:\s|$))\S+)/;
const hideValue = (m, key, value) => (isTrivialValue(value) || !isSecretKey(key) ? m : key + '[redacted]');

// All the ways a value can follow one of the keys above.
const keyRules = (flags, key, hide) => [
  ...[ESCAPED_VALUE, OPEN_ESCAPED_VALUE].map((value) => [joined(flags, key, value), (m, head, v) => hide(m, head, v.replace(/\\+(?=["'])/g, ''))]),
  ...[VALUE, OPEN_VALUE].map((value) => [joined(flags, key, value), hide])
];
// A flag and its value as two strings of a list. Words without a digit are the help text of an option:
// .option('--token', 'API token'). A passphrase is words, so there they are hidden.
const hideListed = (m, head, value) => (/\s/.test(value) && !/\d/.test(value) && !/passphrase/i.test(head) ? m : head + '[redacted]');

const SECRET_RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g, '[redacted key]'],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  [/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}/g, '[redacted]'],
  [/\bwhsec_[A-Za-z0-9]{16,}/g, '[redacted]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[redacted]'],
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  [/\bnpm_[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\bdckr_pat_[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  [/\bhf_[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  [/\b(?:xox[abeprs]|xapp)-[A-Za-z0-9-]{10,}/g, '[redacted]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[redacted]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, '[redacted]'],
  // user:password@host, where the password may itself contain @. The user name may be empty: redis://:password@host
  [/\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/:@]*:[^\s/]*@/gi, '$1[redacted]@'],
  // a bare token in front of the host name of a web address
  [/\b(https?:\/\/)[^\s/:@]{16,}@/gi, '$1[redacted]@'],
  // With a scheme word the next word is the credential. Without one, only a value that looks like a token is
  // hidden, so "the Authorization: header is missing" and "bearer authentication" stay readable. Name and value can
  // be in quotes, as in JSON, and those can be escaped. A scheme word alone in its quotes ('Bearer ' + token) stays.
  [/\b(authorization\\*["']?\s*[:=]\s*\\*["'`]?)(?!(?:bearer|basic|token)(?:\s*\\*["']|`))((?:bearer|basic|token)\s+)?([^\s"',;]+)/gi, (m, head, scheme, value) => (scheme || looksLikeToken(value) ? head + (scheme || '') + '[redacted]' : m)],
  [/\b(bearer\s+)([A-Za-z0-9._~+/=-]{12,})/gi, (m, head, value) => (looksLikeToken(value) ? head + '[redacted]' : m)],
  // command-line flags: --password x, --token=x, -p for the mysql tools, curl -u user:pass. A flag can stand at the
  // start of the text, or right after a quote, a backtick or a bracket. A flag given without its value does not take
  // the next such flag for one: that flag's own value would stay.
  [joined('gi', /((?:^|[\s"'`(])--?(?:password|passwd|passphrase|pass|pwd|token|secret|api-?key|access-?key|client-?secret)(?:=|\s+))(?!--?(?:password|passwd|passphrase|pass|pwd|token|secret|api-?key|access-?key|client-?secret|u|user)(?:=|\s))/, FLAG_VALUE), '$1[redacted]'],
  [/(\bmysql(?:dump|admin|import)?\b[^|;&\n]{0,200}?\s-p)(\S+)/g, '$1[redacted]'],
  [joined('g', /(\b(?:docker\s+login|sshpass)\b[^|;&\n]{0,200}?\s-p\s*)/, FLAG_VALUE), '$1[redacted]'],
  // -u user:password, but not -u 1000:1000, which is a user and group id
  [/((?:^|[\s"'`(])(?:-u|--user)(?:\s+|=))(?:"[^"\s:]*:(?:[^"\\]|\\[\s\S])*(?:"|\\?$)|'[^'\s:]*:[^']*(?:'|$))/g, '$1[redacted]'],
  [joined('g', /((?:^|[\s"'`(])(?:-u|--user)(?:\s+|=))(?!\d+:\d+(?:\s|$))[^\s:"']*:/, FLAG_VALUE, /\S*/), '$1[redacted]'],
  // the same flags in a list: ["--password", "x"], ["-u", "user:password"]. A flag after the comma is the next flag.
  [/(["'`]--?(?:password|passwd|passphrase|pass|pwd|token|secret|api-?key|access-?key|client-?secret)\\*["'`]\s*,\s*)((\\*["'`])(?!--?[a-z][a-z-]*\3|--[a-z])(?:(?!(?<!\\)\3)[\s\S])+(?:\3|$))/gi, hideListed],
  [/(["'`](?:-u|--user)\\*["'`]\s*,\s*)(\\*["'`])(?!\d+:\d+\2)[^\s:"'`\\]*:(?:(?!(?<!\\)\2)[\s\S])+(?:\2|$)/g, '$1[redacted]'],
  // key = value and key: value, including camelCase and UPPER_CASE keys. Bounded, so it stays fast on any input.
  ...keyRules('gi', SECRET_KEY, hideValue),
  // A passphrase is often several words, and the rule above looks at the first only: it hides that word, or leaves
  // it when it is short or reads like "none". So what follows a passphrase label is hidden here to the end of the
  // line, whatever its first word is: a full stop, a comma, a quote or a bracket can be part of the phrase, and
  // nothing says where it ends. One trivial word standing alone is kept, as above. ":=" and "=>" set a value as
  // "=" does. "passphrase == x" compares two values, and is left alone.
  [/(passphrase["']?\s*(?::=|=>|[:=](?!=))\s*)([^\n]+)/gi,
    (m, key, value) => { const v = value.trim(); return /\s/.test(v) || !isTrivialValue(v) ? key + '[redacted]' : m; }],
  // A secret written in a sentence: "the password is hunter22". Only a value that looks like a token is hidden,
  // so "the password is wrong" and "the token was expired" stay readable.
  [/\b((?:password|passphrase|passwd|token|secret|api[ _-]?key|access[ _-]?key)\s+(?:is|was|are|were)\s+)(["'`]?)([^\s"'`,;]{6,})/gi,
    (m, head, quote, value) => (looksLikeToken(value.replace(/[.)\]}]+$/, '')) ? head + quote + '[redacted]' : m)],
  // "credentials" and names such as ENCRYPTION_KEY are ordinary words as often as they name a secret
  // ("invalid credentials: check the login", PRIMARY_KEY=order_id), so only a value of 8 characters or more that
  // holds a digit, or a very long one with no space in it, is hidden. CAPITALS_KEY is for names in capitals only: cache_key=user is not one.
  ...keyRules('gi', CREDENTIALS_KEY, hideToken),
  ...keyRules('g', CAPITALS_KEY, hideToken),
  [/\b[A-Fa-f0-9]{32,}\b/g, '[redacted]'],
  [/[A-Za-z0-9+/_=-]{40,}/g, hideIfRandom]
];

export function redact(text) {
  // Characters that cannot be seen are taken out first: one placed inside a token would hide it from every
  // rule here, and is dropped later anyway, which would put the token back together.
  let s = String(text ?? '').slice(0, REDACT_INPUT_CHARS).replace(INVISIBLE, '');
  // Run again until nothing changes: a rule can take the punctuation after a value another rule hid, and a text
  // that is redacted a second time, as an approved entry can be, must come out as it went in.
  for (let pass = 0; pass < 3; pass++) {
    const before = s;
    for (const [re, to] of SECRET_RULES) s = s.replace(re, to);
    if (s === before) break;
  }
  return s;
}

/**
 * Text as it is stored and shown: one line, redacted, cut to its length. A cut can leave text that reads
 * differently the next time (a space at the end, half of a marker, the start of a new match), so the steps are
 * repeated until the text stops changing. A queued entry is matched, and a note is named, by this text: settling
 * it again must give it back. With `hide` false the text is only joined and cut, to tell what redaction changed.
 */
const SETTLE_PASSES = 8;
export function settle(text, max, hide = true) {
  let s = String(text ?? '');
  for (let pass = 0; pass < SETTLE_PASSES; pass++) {
    const line = tidy(s), next = tidy(wholeChars(hide ? redact(line) : line, max));
    if (next === s) break;
    s = next;
  }
  return s;
}
