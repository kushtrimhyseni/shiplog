// shiplog digest: The day a run is about, read from --date.
import { fail, ymd } from './shared.mjs';

export function realDate(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text ?? ''));
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getFullYear() === +m[1] && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
}

export function resolveDay(arg) {
  const now = new Date();
  let d;
  if (!arg || arg === 'today') d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  else if (arg === 'yesterday') d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  else {
    d = realDate(arg);
    if (!d) fail(`--date must be today, yesterday or a real date as YYYY-MM-DD, got "${arg}"`);
  }
  const end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
  return { start: d, end, label: ymd(d) };
}

export function toDate(value) {
  if (typeof value === 'string') { const d = new Date(value); return Number.isNaN(d.getTime()) ? null : d; }
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value < 1e12 ? value * 1000 : value);
  return null;
}
