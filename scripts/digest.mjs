#!/usr/bin/env node
/**
 * shiplog digest
 *
 * Reads one day of Claude Code session files on this machine and prints a
 * compact, redacted JSON summary grouped by repository and branch. It has no
 * network code and never changes a repository: the only git commands it runs
 * are read-only (rev-parse, log, rev-list, for-each-ref, merge-base,
 * symbolic-ref, diff-tree, config --get, config --get-regexp).
 *
 * This file reads the flags and runs one command. The rest of the code is in
 * scripts/lib, one module per area, and what is said above holds for all of it.
 *
 * Usage:
 *   node digest.mjs [--date today|yesterday|YYYY-MM-DD] [--data-dir DIR]
 *                   [--root DIR] [--pattern REGEX] [--no-git] [--repos-file DIR/standup-repos-RUN.json]
 *   node digest.mjs --inspect [--date ...]          field and tool names (MCP server names too), no text
 *   node digest.mjs --data-dir DIR --set key=value
 *   node digest.mjs --data-dir DIR --format-entries DIR/approved-RUN.json   print page-safe lines for approved entries
 *   node digest.mjs --data-dir DIR --queue-entries DIR/approved-RUN.json   or DIR/unqueued-RUN.json, kept by a run that could not queue
 *   node digest.mjs --data-dir DIR --format-pending [--shown RUN]   with RUN: kept as what that run was shown
 *   node digest.mjs --data-dir DIR --queue-drop DIR/queue-done-RUN.json   remove the queued entries in the file, as they were shown
 *   node digest.mjs --data-dir DIR --queue-clear
 *   node digest.mjs --template-version
 *   node digest.mjs --data-dir DIR --rebuild-page DIR/page-old-RUN.html --out DIR/page-new-RUN.html
 *   node digest.mjs --data-dir DIR --run-id         an id for the working files of one run
 *   node digest.mjs --data-dir DIR --add-note DIR/note-draft-RUN.txt    save a note for today
 *   node digest.mjs --data-dir DIR --list-notes [--date ...] [--repos-file DIR/standup-repos-RUN.json]
 *   node digest.mjs --data-dir DIR --clear-notes today|yesterday|YYYY-MM-DD --ids A,B
 *   node digest.mjs --standup DIR/standup-page-RUN.html --data-dir DIR [--project NAME | --project-file DIR/standup-project-RUN.txt]
 *                   [--since YYYY-MM-DD] [--aliases DIR/standup-aliases-RUN.json] [--date ...]
 *   node digest.mjs --data-dir DIR --settings-rule DIR/declaration-RUN.json   the rules for the page's settings
 *   node digest.mjs --data-dir DIR --doc settings|drafting|publish|migration|page-settings   further instructions of the today skill
 *   node digest.mjs --data-dir DIR --watch start|stop      turn the watch of this folder's checkout on or off
 *   node digest.mjs --data-dir DIR --watch-monitor         the monitor of the watch: runs until the session ends
 *   node digest.mjs --data-dir DIR --watch-event ID        the tasks of one event the monitor printed, and what to do
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPost } from './lib/review.mjs';
import { transfer } from './lib/transfer.mjs';
import { snapshot, continuation, checkQueueLine } from './lib/snapshots.mjs';
import { OUTPUT_BUDGET, OUTSIDE, ROOTS, fail, tidy, cut, clip } from './lib/shared.mjs';
import { realDate, resolveDay } from './lib/dates.mjs';
import { readChecked, ensureDir, writePrivate, tightenDataFolder, checkDataFolder, notPrivate, dataFile, WORK, newRunId, workFileId, readRepos, sweepWorkFiles, replacePrivate, removePrivate } from './lib/data-folder.mjs';
import { parseDays, configState, loadConfig, checkPattern, saveSettings, refuseDamagedConfig, invalidSettingsNote } from './lib/config.mjs';
import { pageLine, readEntriesFile } from './lib/entries.mjs';
import { TEMPLATE_VERSION, rebuildPage, samePage } from './lib/page.mjs';
import { cleanAliases, standupFrom } from './lib/standup.mjs';
import { settingsRule } from './lib/settings-rule.mjs';
import { readPending, dropQueued, clearQueue, queueEntries, keptCopy, keptRun, readShown, recordShown } from './lib/queue.mjs';
import { gitState, rootCache, repoRoot, rootName } from './lib/git.mjs';
import { readNotes, dayNotes, notesOtherDays, addNote, clearNotes } from './lib/notes.mjs';
import { listSessionFiles, configuredRepos, recentFolders, scanFile } from './lib/sessions.mjs';
import { REFLOG_LINES, commitsOutsideSessions } from './lib/commits.mjs';
import { WATCH, monitor, setWatch, watchEvent } from './lib/watch.mjs';
import { buildGroups, fitToBudget } from './lib/build.mjs';
export { parseDays, parseRoots } from './lib/config.mjs';
export { redact, settle } from './lib/redact.mjs';
export { cleanEntry, entryKey, pageLine, redactEntry } from './lib/entries.mjs';
export { rebuildPage } from './lib/page.mjs';
export { projectOf, cleanAliases, standupFrom } from './lib/standup.mjs';
export { settingsRule } from './lib/settings-rule.mjs';
export { ticketInfo } from './lib/tickets.mjs';
export { safeBranch } from './lib/git.mjs';
export { fitToBudget } from './lib/build.mjs';

/* ---------------------------------------------------------------- args */

function parseArgs(argv) {
  const out = { date: 'today', git: true, inspect: false, set: [], queueClear: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) fail(`Missing value for ${a}`);
      return argv[++i];
    };
    if (a === '--date') out.date = next();
    else if (a === '--root') out.root = next();
    else if (a === '--data-dir') out.dataDir = next();
    else if (a === '--pattern') out.pattern = next();
    else if (a === '--no-git') out.git = false;
    else if (a === '--inspect') out.inspect = true;
    else if (a === '--snapshot') out.snapshot = next();
    else if (a === '--next-page') out.nextPage = next();
    else if (a === '--check-post') out.checkPost = next();
    else if (a === '--transfer') out.transfer = next();
    else if (a === '--open-work') out.openWork = true;
    else if (a === '--settings') out.settings = true;
    else if (a === '--settings-file') out.settingsFile = next();
    else if (a === '--set') out.set.push(next());
    else if (a === '--format-entries') out.formatEntries = next();
    else if (a === '--queue-entries') {
      out.queueEntries = next();
      if (!out.queueEntries.trim()) fail('--queue-entries needs a nonempty file name.');
    }
    else if (a === '--queue-clear') out.queueClear = true;
    else if (a === '--queue-drop') out.queueDrop = next();
    else if (a === '--format-pending') out.formatPending = true;
    else if (a === '--shown') out.shown = next();
    else if (a === '--rebuild-page') out.rebuildPage = next();
    else if (a === '--out') out.out = next();
    else if (a === '--posted') out.posted = next();
    else if (a === '--same-page') out.samePage = next();
    else if (a === '--template-version') out.templateVersion = true;
    else if (a === '--run-id') out.runId = true;
    else if (a === '--add-note') out.addNote = next();
    else if (a === '--list-notes') out.listNotes = true;
    else if (a === '--repos-file') out.reposFile = next();
    else if (a === '--clear-notes') out.clearNotes = next();
    else if (a === '--ids') out.ids = next();
    else if (a === '--seen') fail('--seen is no longer used: pass the ids of the notes that were shown, with --ids.');
    else if (a === '--standup') out.standup = next();
    else if (a === '--project') {
      out.project = next().trim();
      if (!out.project) fail('--project needs a nonempty project name.');
    }
    else if (a === '--project-file') out.projectFile = next();
    else if (a === '--since') out.since = next();
    else if (a === '--aliases') out.aliases = next();
    else if (a === '--settings-rule') out.settingsRule = next();
    else if (a === '--doc') out.doc = next();
    else if (a === '--watch') out.watch = next();
    else if (a === '--watch-monitor') out.watchMonitor = true;
    else if (a === '--watch-event') out.watchEvent = next();
    else if (a === '--help' || a === '-h') { printHelp(); process.exit(0); }
    else fail(`Unknown option ${a}. Run with --help.`);
  }
  // Each of these does one thing and exits, so a second one in the same call would be left out in silence.
  // Saving settings and changing the queue are one command: both are checked before either is written.
  const given = (v) => v !== undefined && v !== false;
  const commands = [
    ['--check-post', out.checkPost], ['--transfer', out.transfer], ['--next-page', out.nextPage], ['--template-version', out.templateVersion],
    ['--rebuild-page', out.rebuildPage], ['--same-page', out.samePage], ['--settings-rule', out.settingsRule], ['--format-pending', out.formatPending],
    ['--format-entries', out.formatEntries], ['--standup', out.standup], ['--run-id', out.runId], ['--add-note', out.addNote],
    ['--clear-notes', out.clearNotes], ['--list-notes', out.listNotes], ['--queue-drop', out.queueDrop], ['--settings', out.settings], ['--inspect', out.inspect || undefined], ['--doc', out.doc],
    ['--watch', out.watch], ['--watch-monitor', out.watchMonitor], ['--watch-event', out.watchEvent],
    ['--set, --settings-file, --queue-entries or --queue-clear', out.set.length || out.settingsFile !== undefined || out.queueEntries !== undefined || out.queueClear || undefined],
  ].filter(([, v]) => given(v)).map(([name]) => name);
  if (out.shown !== undefined && (!out.formatPending || out.snapshot !== undefined)) fail('--shown goes with --format-pending only, without --snapshot, which keeps what it prints in the same way. Nothing was done.');
  if (out.shown !== undefined && !WORK.id.test(out.shown)) fail('--shown takes the run id that --run-id printed. Nothing was done.');
  if (commands.length > 1) fail(`${commands.join(' and ')} cannot be used together: each is a command of its own. Nothing was done. Run them one at a time.`);
  return out;
}

function printHelp() {
  process.stdout.write([
    'shiplog digest: summarise one day of Claude Code sessions on this machine.',
    '',
    '  --date today|yesterday|YYYY-MM-DD   day to read, in local time (default today)',
    '  --data-dir DIR                      where config.json and pending.jsonl live',
    '  --root DIR                          session folder (default ~/.claude/projects)',
    '  --pattern REGEX                     ticket id pattern, overrides config',
    '  --no-git                            skip the git checks',
    '  --inspect                           print the field and tool names found, no text',
    '  --snapshot RUN                     page a standup or --format-pending from one frozen copy',
    '  --next-page RUN:OFFSET             continue the snapshot with its next cursor',
    '  --check-post FILE                  compare observed-RUN.json to review-RUN.json and the saved URL',
    '  --transfer FILE                    copy an artifact or the bundled template using transfer-RUN.json',
    '  --open-work                        check current branch status for a standup',
    '  --settings                         show the current settings',
    '  --settings-file FILE               apply a JSON object from settings-RUN.json in one transaction',
    '  --set key=value                     save a config value and exit',
    '  --format-entries FILE               print one page-safe line per entry in FILE and exit',
    '  --queue-entries FILE                queue the entries in FILE for a later post and exit; until they are queued,',
    '                                      a copy with secrets hidden is kept in unqueued-RUN.json, also a FILE for this',
    '                                      FILE, PAGE and NEW (below) must be files directly in --data-dir, named for their run:',
    '                                      approved-RUN.json for the two above, queue-done-RUN.json, declaration-RUN.json,',
    '                                      page-old-RUN.html and page-new-RUN.html, with the RUN that --run-id printed',
    '  --format-pending                    print one page-safe line per queued entry and exit',
    '  --shown RUN                         with --format-pending: keep what it printed as what that run was shown,',
    '                                      so that --queue-entries of that run replaces only those versions',
    '  --queue-drop FILE                   remove from the queue the entries in FILE, exactly as they were queued, and exit',
    '  --queue-clear                       empty the queue and exit',
    '  --template-version                  print the version of the bundled page template and exit',
    '  --run-id                            print an id for the working files of one run and exit: note-draft-RUN.txt,',
    '                                      standup-page-RUN.html, standup-aliases-RUN.json, standup-project-RUN.txt,',
    '                                      and the files of an end-of-day run named above',
    '  --add-note FILE                     save the text in FILE, which must be note-draft-RUN.txt in the data folder, as a note for today',
    '  --list-notes                        print the notes of the day given with --date (default today)',
    '  --repos-file FILE                   with a digest or --list-notes: only the sessions, commits, notes and warnings of',
    '                                      these repositories, without the prompts and closing notes of the sessions.',
    '                                      FILE is the standup-repos-RUN.json that --standup wrote',
    '  --clear-notes DAY --ids A,B         remove the notes of DAY (today, yesterday or YYYY-MM-DD) with these ids',
    '  --standup PAGE [--project NAME | --project-file NAME.txt] [--since DAY] [--aliases SETTINGS]',
    '                                      print the entries a saved Work Log page holds since the last standup: from DAY, or from the',
    '                                      last of the standupDays setting before --date (default today), or of the last logged day.',
    '                                      SETTINGS is the page\'s settings document: projects are named as the page shows them.',
    '                                      With a project, the repositories shown under it go to standup-repos-RUN.json',
    '  --rebuild-page PAGE --out NEW       put the entries of a Work Log page onto the bundled template, redacted, and\n                                      without the earlier lines of corrected entries',
    '      [--posted LINES]                LINES is posted-RUN.json: the lines this run put on the page before. PAGE must show',
    '                                      each of them for its day and ticket, or it is not a whole copy and nothing is built',
    '  --same-page PAGE                    PAGE is page-old-RUN.html, read back after publishing: check that its lines are those',
    '                                      of page-new-RUN.html, in the same order; a whole page must be that page, alone or',
    '                                      inside the artifact server\'s own document (serverWrapper: true)',
    '  --settings-rule FILE                FILE holds a page\'s declaration: print the rules that let only the owner change the',
    '                                      page\'s settings, with who may read them left as it is',
    '  --doc NAME                          print further instructions for a review or a post (' + DOCS.join(', ') + '),',
    '                                      with the plugin\'s folder and --data-dir written into their commands',
    '  --watch start|stop                  turn the watch of the checkout that holds this folder on or off, and say',
    '                                      whether the monitor of this session took it',
    '  --watch-monitor                     the monitor Claude Code starts for /shiplog:watch: every ' + WATCH.tickMs / 1000 + ' seconds it reads which',
    '                                      commit HEAD names. When that has changed and then stayed the same for ' + WATCH.quietMs / 1000 + ' seconds,',
    '                                      it prints one line with an event id if the user made commits, and nothing of them',
    '  --watch-event ID                    print the commits of the event ID that the monitor printed, as they are now, by',
    '                                      task (ticket or branch), with redacted subjects, and how to ask about them',
    '',
    'FILE holds a JSON array of entries: date, ticket, repo, entryId (unticketed), title, type, problem, fix, why, hours.',
    ''
  ].join('\n'));
}

/* ---------------------------------------------------------------- the skill's further instructions */

const DOCS = ['drafting', 'migration', 'page-settings', 'publish', 'settings'];
/**
 * A file of a skill that holds further steps, with the plugin's two folders written in. Claude Code fills
 * in ${CLAUDE_PLUGIN_ROOT} and ${CLAUDE_PLUGIN_DATA} in SKILL.md only, and opening a file of the plugin asks for
 * permission, so the skill gets these files from here. Both folders are spelled as this command was given them,
 * with forward slashes as Claude Code writes them, so that a command copied from the text is one the skill's
 * allowed-tools rule covers.
 */
function skillText(skill, name, dataDir) {
  const slashes = (p) => p.split(path.sep).join('/');
  const root = slashes(path.dirname(path.dirname(path.resolve(process.argv[1]))));
  const text = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skills', skill, name + '.md'), 'utf8');
  // Only double-quoted command arguments need Bash escaping. File tools use the literal path.
  return text.replace(/("?)\$\{CLAUDE_PLUGIN_(ROOT|DATA)\}/g, (_, quote, name) => {
    const folder = name === 'ROOT' ? root : slashes(dataDir);
    return quote ? quote + folder.replace(/["\\$`]/g, '\\$&') : folder;
  });
}

/**
 * The entries of --queue-entries, checked and read before anything is saved or cleared, so that a refused name, or
 * a file that holds no entries, changes nothing. Then a copy of them, secrets hidden, is kept under a name the
 * cleanup of a day later leaves alone, and an exit with an error names it. The copy goes once they are queued.
 */
function entriesToQueue(dataDir, name) {
  const file = dataFile(dataDir, name, '--queue-entries');
  // A copy kept by an earlier run that could not queue is queued under its own name.
  const keptFrom = keptRun(file);
  const run = keptFrom ?? workFileId(file, 'approved', '--queue-entries');
  const entries = readEntriesFile(file, true);
  entries.forEach((entry, index) => checkQueueLine(pageLine(entry), index));
  const shown = readShown(dataDir, run);
  let kept = keptFrom !== null ? file : null, why = '';
  if (!kept) {
    try { replacePrivate(keptCopy(dataDir, run), JSON.stringify(entries) + '\n'); kept = keptCopy(dataDir, run); } catch (e) { why = e.message; }
  }
  const untilQueued = (code) => {
    if (!code) return;
    process.stderr.write(kept
      ? `shiplog: The entries were not queued. They are kept, with secrets hidden, in ${kept} until they are queued: run --queue-entries with that file.\n`
      : `shiplog: The entries were not queued, and no copy of them could be kept (${why}). ${file} is removed a day later.\n`);
  };
  process.on('exit', untilQueued);
  return { entries, kept, untilQueued, shown, run };
}

/* ---------------------------------------------------------------- main */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  // Before anything looks at the data folder: this reads the plugin's own files only.
  if (args.doc !== undefined) {
    if (!DOCS.includes(args.doc)) fail(`--doc takes one of ${DOCS.join(', ')}, got "${clip(args.doc, 40)}"`);
    if (!args.dataDir) fail('--doc needs --data-dir');
    process.stdout.write(skillText('today', args.doc, args.dataDir));
    return;
  }
  checkDataFolder(args.dataDir);
  // Before the data folder's own files are read: a run that stops on one of them still keeps what it was given.
  const toQueue = args.queueEntries ? entriesToQueue(args.dataDir, args.queueEntries) : null;
  tightenDataFolder(args.dataDir);
  sweepWorkFiles(args.dataDir);

  if (args.checkPost !== undefined) {
    process.stdout.write(JSON.stringify(checkPost(args.dataDir, args.checkPost)) + '\n');
    return;
  }
  const templateFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'work-log.html');
  if (args.transfer !== undefined || args.nextPage !== undefined) {
    const result = args.transfer !== undefined ? transfer(args.dataDir, args.transfer, templateFile) : continuation(args.dataDir, args.nextPage);
    process.stdout.write(JSON.stringify(result) + '\n');
    return;
  }
  if (args.templateVersion) {
    const m = TEMPLATE_VERSION.exec(fs.readFileSync(templateFile, 'utf8'));
    process.stdout.write((m ? m[1] : '0') + '\n');
    return;
  }
  if (args.rebuildPage) {
    if (!args.out) fail('--rebuild-page needs --out FILE');
    const from = dataFile(args.dataDir, args.rebuildPage, '--rebuild-page');
    const to = dataFile(args.dataDir, args.out, '--out', true);
    // The copy of the page and the page built from it are one run's files: never another window's.
    const run = workFileId(from, 'page-old', '--rebuild-page');
    workFileId(to, 'page-new', '--out', run);
    // The new page is written only as an .html file, so it can never take the place of the settings, the queue or the notes.
    if (!/\.html?$/i.test(to)) fail('--out must name an .html file in the data folder');
    if (to === from) fail('--out must be a different file from the page being rebuilt');
    // The lines this run posted before it made the copy: the copy must show each of them.
    let posted = null;
    if (args.posted !== undefined) {
      const file = dataFile(args.dataDir, args.posted, '--posted');
      workFileId(file, 'posted', '--posted', run);
      posted = readEntriesFile(file, true);
    }
    let result;
    try { result = rebuildPage(readChecked(from), fs.readFileSync(templateFile, 'utf8'), posted); }
    catch (e) { fail(e.message); }
    writePrivate(to, result.html);
    process.stdout.write(JSON.stringify({ ok: true, out: args.out, linesIn: result.linesIn, entries: result.entries, shownEntries: result.shown, pageCheck: result.check, unreadableLines: result.unreadable, supersededLines: result.superseded, redactedLines: result.redacted, changedLines: result.changed, lineDetails: result.details, unreadableNotesKept: result.notes, fromVersion: result.from, toVersion: result.to, postedLines: result.posted }, null, 2) + '\n');
    return;
  }
  if (args.samePage) {
    // The page read back after publishing is saved over the copy of the old page. It is compared with the page
    // this run built, which is found by the run's id: no other page can be given in its place.
    const read = dataFile(args.dataDir, args.samePage, '--same-page');
    const run = workFileId(read, 'page-old', '--same-page');
    const built = dataFile(args.dataDir, path.join(path.dirname(read), `page-new-${run}${WORK.kinds['page-new']}`), '--same-page');
    let result;
    try { result = samePage(readChecked(built), readChecked(read)); }
    catch (e) { fail(e.message); }
    if (result.differs) fail(`The published page is not the page that was built. ${result.differs}`);
    process.stdout.write(JSON.stringify({ ok: true, same: true, fullPage: result.fullPage, serverWrapper: result.serverWrapper, lines: result.lines }, null, 2) + '\n');
    return;
  }
  if (args.settingsRule) {
    const file = dataFile(args.dataDir, args.settingsRule, '--settings-rule');
    workFileId(file, 'declaration', '--settings-rule');
    let declaration;
    try { declaration = JSON.parse(readChecked(file)); } catch { fail(`${args.settingsRule} is not valid JSON. It must hold the page's declaration, copied unchanged.`); }
    process.stdout.write(JSON.stringify(settingsRule(declaration), null, 2) + '\n');
    return;
  }
  if (args.formatPending) {
    if (!args.dataDir) fail('--format-pending needs --data-dir');
    const queued = readPending(args.dataDir);
    const lines = queued.map(pageLine);
    // What a run was shown, kept by the script: a queued entry is replaced only when it is still this version.
    const shownBy = args.snapshot ?? args.shown;
    if (shownBy !== undefined && WORK.id.test(shownBy)) recordShown(args.dataDir, shownBy, [...queued]);
    if (args.snapshot !== undefined) {
      process.stdout.write(JSON.stringify(snapshot(args.dataDir, args.snapshot, { lines, pendingCount: lines.length, unreadableQueueLines: queued.damaged.length || undefined })) + '\n');
    } else {
      const text = lines.join('\n');
      if (text.length >= OUTPUT_BUDGET) fail('Use --snapshot RUN to read the complete queue in pages.');
      process.stdout.write(text + (queued.length ? '\n' : ''));
    }
    return;
  }
  if (args.formatEntries) {
    const file = dataFile(args.dataDir, args.formatEntries, '--format-entries');
    workFileId(file, 'approved', '--format-entries');
    const entries = readEntriesFile(file, true);
    const lines = entries.map(pageLine);
    lines.forEach(checkQueueLine);
    const text = lines.join('\n');
    if (text.length >= OUTPUT_BUDGET) fail('Format fewer entries at once. Keep the remaining entries for another batch.');
    process.stdout.write(text + '\n');
    // Said apart from the lines, which go onto the page as they are, and without the text that was hidden.
    for (const r of entries.normalized) process.stderr.write(`shiplog: formatting changed entry ${r.entry} (${r.fields.join(', ')}). Confirm the printed version before posting.\n`);
    for (const r of entries.redacted) process.stderr.write(`shiplog: redaction changed entry ${r.entry} (${r.fields.join(', ')}). Show the user that line as printed and wait for a yes before posting it.\n`);
    return;
  }
  if (args.standup) {
    let out;
    const today = resolveDay(args.date).label;
    if (args.since !== undefined && (!realDate(args.since) || args.since >= today)) fail(`--since must be a real date before ${today}, as YYYY-MM-DD, got "${args.since}"`);
    const days = parseDays(loadConfig(args.dataDir).standupDays);
    refuseDamagedConfig('standupDays');
    const page = dataFile(args.dataDir, args.standup, '--standup');
    // The page, the settings and the project name are one run's files: a file of another run is refused.
    const run = workFileId(page, 'standup-page', '--standup');
    if (args.snapshot !== undefined && args.snapshot !== run) fail('Standup and snapshot must have the same run ID');
    let aliases;
    if (args.aliases !== undefined) {
      const file = dataFile(args.dataDir, args.aliases, '--aliases');
      workFileId(file, 'standup-aliases', '--aliases', run);
      // The reason is given without the text of the file: an error from the JSON reader quotes the start of it.
      try { aliases = cleanAliases(JSON.parse(readChecked(file))); } catch { fail(`--aliases: ${file} is not valid JSON. It must hold the page's settings document.`); }
    }
    // The name keeps the spaces inside it: the page tells "Juniper  Web" from "Juniper Web", and each is asked for
    // by its own name. Only its ends are trimmed.
    let project = args.project ?? null;
    // A name read from a file never passes through a shell, so it may hold any character: Research & Design.
    if (args.projectFile !== undefined) {
      const file = dataFile(args.dataDir, args.projectFile, '--project-file');
      workFileId(file, 'standup-project', '--project-file', run);
      project = readChecked(file).trim();
      if (!project) fail('--project-file: the file holds no project name.');
    }
    try { out = standupFrom(readChecked(page), today, project, { since: args.since ?? null, days, aliases, queued: readPending(args.dataDir), paginate: !!args.snapshot }); }
    catch (e) { fail(e.message); }
    // The repositories of the project asked for, for the session and notes readings that follow in the same run.
    if (out.repos && !out.unknownProject) {
      const file = dataFile(args.dataDir, path.join(path.dirname(page), `standup-repos-${run}${WORK.kinds['standup-repos']}`), '--standup', true);
      writePrivate(file, JSON.stringify(out.repos) + '\n');
      out.reposFile = file;
    }
    // The file holds the names as the page has them, for comparing. Printed, they are tidied like every other name.
    if (out.repos) out.repos = [...new Set(out.repos.map(tidy))];
    if (args.snapshot && !out.ambiguousProject && !out.unknownProject) {
      process.stdout.write(JSON.stringify(snapshot(args.dataDir, args.snapshot, out)) + '\n');
      return;
    }
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return;
  }
  if (args.watch !== undefined || args.watchMonitor || args.watchEvent !== undefined) {
    if (!args.dataDir) fail('The watch needs --data-dir');
    if (args.watchMonitor) {
      // Claude Code closes the monitor's output when the session ends.
      process.stdout.on('error', () => process.exit(0));
      const running = monitor(args.dataDir, process.cwd(), path.resolve(process.argv[1]), (line) => process.stdout.write(line + '\n'));
      if (!running) process.stderr.write('shiplog watch: the session\'s folder is not inside a git checkout, so nothing is watched.\n');
      return;
    }
    if (args.watchEvent !== undefined) {
      process.stdout.write(JSON.stringify(watchEvent(args.dataDir, args.watchEvent, () => skillText('watch', 'review', args.dataDir)), null, 2) + '\n');
      return;
    }
    if (!['start', 'stop'].includes(args.watch)) fail('--watch takes start or stop.');
    // The switch of the watch is written here, so the folder is there, and private, first.
    ensureDir(args.dataDir);
    tightenDataFolder(args.dataDir);
    const open = notPrivate(args.dataDir);
    if (open) fail(open);
    process.stdout.write(JSON.stringify(setWatch(args.dataDir, process.cwd(), args.watch === 'start'), null, 2) + '\n');
    return;
  }
  if (args.runId) {
    if (!args.dataDir) fail('--run-id needs --data-dir');
    // Asked for before a run writes its first working file, so the folder is there, and private, by then.
    ensureDir(args.dataDir);
    tightenDataFolder(args.dataDir);
    // Claude writes the working files with its own file tool and the default permissions: no id for a folder others can open.
    const open = notPrivate(args.dataDir);
    if (open) fail(open);
    process.stdout.write(JSON.stringify({ run: newRunId() }, null, 2) + '\n');
    return;
  }
  if (args.addNote) {
    process.stdout.write(JSON.stringify(addNote(args.dataDir, args.addNote, args.git), null, 2) + '\n');
    return;
  }
  if (args.clearNotes) {
    // Only the notes a run was shown are removed: one saved in another window meanwhile must stay, so there is no
    // form that removes a whole day.
    if (args.ids === undefined) fail('--clear-notes needs --ids: the ids of the notes that were shown, separated by commas. Nothing was removed.');
    const ids = new Set(args.ids.split(',').map((x) => x.trim()).filter(Boolean));
    if (!ids.size || ![...ids].every((x) => /^[0-9a-f]{12}$/.test(x))) fail(`--ids takes the ids of notes, separated by commas, got "${clip(args.ids, 80)}"`);
    process.stdout.write(JSON.stringify(clearNotes(args.dataDir, resolveDay(args.clearNotes).label, ids), null, 2) + '\n');
    return;
  }
  if (args.listNotes) {
    if (!args.dataDir) fail('--list-notes needs --data-dir');
    const label = resolveDay(args.date).label;
    const keep = args.reposFile !== undefined ? readRepos(args.dataDir, args.reposFile) : null;
    const all = readNotes(args.dataDir);
    const notes = keep ? all.filter((n) => keep(n.repo)) : all;
    const out = { date: label, notes: dayNotes(notes, label), notesOtherDays: notesOtherDays(notes, label) };
    if (all.damaged.length) out.unreadableNoteLines = all.damaged.length;
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return;
  }
  if (args.queueDrop) {
    const file = dataFile(args.dataDir, args.queueDrop, '--queue-drop');
    workFileId(file, 'queue-done', '--queue-drop');
    const r = dropQueued(args.dataDir, readEntriesFile(file));
    const out = { ok: true, dropped: r.dropped, pendingCount: r.count };
    if (r.aside) out.unreadableQueueLines = r.aside;
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return;
  }
  if (args.settings) {
    const config = loadConfig(args.dataDir);
    refuseDamagedConfig();
    process.stdout.write(JSON.stringify(config) + '\n');
    // Said apart from the settings, so that what is printed holds only values that are used.
    if (invalidSettingsNote()) process.stderr.write('shiplog: ' + invalidSettingsNote() + '\n');
    return;
  }
  if (args.settingsFile !== undefined) {
    const file = dataFile(args.dataDir, args.settingsFile, '--settings-file');
    workFileId(file, 'settings', '--settings-file');
    let values;
    try { values = JSON.parse(readChecked(file)); } catch { fail('Invalid settings JSON'); }
    if (!values || typeof values !== 'object' || Array.isArray(values) || !Object.keys(values).length) fail('Expected a nonempty settings object');
    for (const [k, v] of Object.entries(values)) {
      const expected = k === 'recordSessionTime' ? 'boolean' : 'string';
      if (!/^[a-zA-Z]+$/.test(k) || (v !== '' && typeof v !== expected)) fail('Invalid setting or value');
      args.set.push(k + '=' + v);
    }
  }
  if (args.set.length || args.queueEntries || args.queueClear) {
    let cfg, queued;
    const { entries, kept, untilQueued, shown, run } = toQueue ?? {};
    // Both are read before anything is saved or cleared: one that cannot be read stops the run here, not after
    // the other was written.
    const before = { config: loadConfig(args.dataDir), pending: readPending(args.dataDir).length };
    if (args.set.length) cfg = saveSettings(args.dataDir, args.set);
    let aside = 0, redacted = [], conflicts = [];
    if (entries) {
      const r = queueEntries(args.dataDir, entries, args.queueClear, shown); queued = r.count; aside = r.aside; redacted = entries.redacted; conflicts = r.conflicts;
    } else if (args.queueClear) { aside = clearQueue(args.dataDir); queued = 0; }
    const out = { ok: true, config: cfg ?? before.config, pendingCount: queued ?? before.pending };
    // Entries whose text redaction changed on the way into the queue: [{entry, fields}], counted from 1.
    if (redacted.length) out.redactedEntries = redacted;
    if (entries?.normalized.length) out.normalizedEntries = entries.normalized;
    // Lines of the queue that could not be read were moved to pending-unreadable.txt in the data folder.
    if (aside) out.unreadableQueueLines = aside;
    if (untilQueued) process.off('exit', untilQueued);
    if (conflicts.length) {
      // Not queued: the queue holds another version of each, saved by another run after this one read the queue.
      out.conflicts = conflicts.map((c) => ({ draft: pageLine(c.draft), queued: c.queued ? pageLine(c.queued) : null }));
      const file = kept ?? keptCopy(args.dataDir, run);
      try {
        replacePrivate(file, JSON.stringify(conflicts.map((c) => c.draft)) + '\n');
        out.kept = file;
        process.stderr.write(`shiplog: ${conflicts.length} of the entries were not queued: the queue holds another version of each, saved since this run read the queue. They are kept, with secrets hidden, in ${file}.\n`);
      } catch (e) {
        process.stderr.write(`shiplog: ${conflicts.length} of the entries were not queued, and no copy of them could be kept (${e.message}).\n`);
      }
    } else if (kept) { try { removePrivate(kept); } catch (e) { out.cleanupWarning = 'The entries are queued. ' + e.message; } }
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return;
  }

  const day = resolveDay(args.date);
  const config = loadConfig(args.dataDir);
  const root = args.root || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  const pattern = args.pattern || config.ticketPattern || '';
  if (pattern) checkPattern(pattern, 'The ticket pattern');
  const warnings = [], perItem = [];
  // A standup for one project: read before anything else, so a file that cannot be read stops the run at once.
  const keep = args.reposFile !== undefined ? readRepos(args.dataDir, args.reposFile) : null;
  if (configState.damaged) warnings.push(`The settings file ${configState.damaged} is not valid JSON or contains invalid settings and was ignored, so no Work Log address is known. Repair or delete it before posting: do not create a new Work Log because of this.`);
  if (invalidSettingsNote()) warnings.push(invalidSettingsNote());

  if (!fs.existsSync(root)) warnings.push(`No session folder at ${root}. Nothing to read on this machine.`);

  const files = fs.existsSync(root) ? listSessionFiles(root, day.start.getTime()) : [];
  const groups = new Map();
  const stats = { entries: 0, own: 0, withBranch: 0, badLines: 0, noTimestamp: 0, badTimestamp: 0, oddTimestamp: 0, otherTypes: 0, noCwd: 0, noContent: 0, userEntries: 0, assistantEntries: 0, prompts: 0, toolUses: 0, oddFiles: 0 };
  // No inherited names: a field called "toString" in a session file is just another field.
  const inspect = args.inspect ? { types: Object.create(null), blocks: Object.create(null), tools: Object.create(null) } : null;
  const seen = new Set();

  for (const f of files) {
    try { await scanFile(f, day, groups, stats, inspect, seen); }
    catch (e) { perItem.push(`Could not read ${path.basename(f)}: ${e.message}`); }
  }

  if (inspect) {
    const types = Object.create(null);
    for (const [k, v] of Object.entries(inspect.types)) types[k] = { count: v.count, fields: [...v.fields].sort() };
    process.stdout.write(JSON.stringify({ date: day.label, root, filesScanned: files.length, entries: stats.entries, entryTypes: types, contentBlocks: inspect.blocks, tools: inspect.tools, skipped: { unparsableLines: stats.badLines, noTimestamp: stats.noTimestamp, badTimestamp: stats.badTimestamp } }, null, 2) + '\n');
    return;
  }

  // Signs that the session file format is not the one this script was written for.
  const drift = [];
  if (stats.entries && !stats.withBranch) drift.push('no entry carried a gitBranch field');
  if (stats.badTimestamp) drift.push(`${stats.badTimestamp} entries had a timestamp that could not be read`);
  if (stats.oddTimestamp) drift.push('timestamps were numbers where text was expected');
  if (files.length && !stats.entries && (stats.noTimestamp > 20 || stats.oddFiles)) drift.push('entries had no timestamp in the expected form');
  if (stats.entries - stats.own >= 10 && !stats.userEntries && !stats.assistantEntries) drift.push('no entry had the type "user" or "assistant"');
  if (stats.userEntries >= 5 && !stats.prompts && stats.noContent === stats.userEntries) drift.push('user entries had no message content');
  if (stats.assistantEntries >= 10 && !stats.toolUses && !stats.prompts) drift.push('assistant entries had no readable content');
  if (stats.noCwd > 5 && !groups.size) drift.push('entries carried no working folder (cwd)');
  if (drift.length) warnings.push(`The session files do not look as expected (${drift.join('; ')}). The format may have changed: run with --inspect and report the field names.`);
  if (stats.badLines) warnings.push(`${stats.badLines} line(s) could not be parsed and were skipped.`);
  if (files.length && !stats.entries && !drift.length) warnings.push('Session files exist but none had activity on this date.');

  // Warnings about one folder or one file are kept apart and printed last, so that a long run of them cannot
  // push the warnings about the whole run out of the capped list.
  const pending = readPending(args.dataDir);
  if (pending.damaged.length) warnings.push(`${pending.damaged.length} line(s) of the queue of approved entries could not be read and are not offered here. They are still in pending.jsonl in the plugin's data folder.`);
  const notes = readNotes(args.dataDir);
  if (notes.damaged.length) warnings.push(`${notes.damaged.length} line(s) of the notes in notes.jsonl in the plugin's data folder could not be read and are not offered here.`);
  const built = buildGroups(groups, day, { git: args.git, pattern, openWork: args.openWork }, perItem);

  // Work committed without a Claude Code session that day: other branches of today's repositories, and
  // repositories that had a session in the last weeks.
  let other = [];
  if (args.git && !gitState.missing) {
    gitState.deadline = Date.now() + OUTSIDE.timeMs;
    const sinceMs = day.start.getTime() - OUTSIDE.days * 24 * 60 * 60 * 1000;
    // Repositories in this order: those of today's sessions, those under repoRoots, then those that had a session
    // in the last weeks. Each is named by its top folder, as git reports it, so it is looked at once.
    const ordered = [...rootCache.values()].map((i) => i.root);
    // With one project asked for, a warning that names a configured folder is one about a single folder.
    const named = config.repoRoots ? configuredRepos(config.repoRoots, keep ? perItem : warnings, gitState.deadline) : [];
    if (named.length > ROOTS.repos) warnings.push(`${named.length} repositories were found under repoRoots. Commits outside sessions were looked for in the first ${ROOTS.repos} only.`);
    for (const dir of named.slice(0, ROOTS.repos)) {
      if (gitState.missing || Date.now() >= gitState.deadline) break;
      const info = repoRoot(dir);
      if (info.root) ordered.push(info.root);
      else perItem.push(`repoRoots: git could not read ${cut(dir, 200)}, so it was not looked at.`);
    }
    for (const cwd of fs.existsSync(root) ? await recentFolders(root, sinceMs, warnings, gitState.deadline) : []) {
      if (gitState.missing || Date.now() >= gitState.deadline) break;
      ordered.push(repoRoot(cwd).root);
    }
    // Another project's repositories are not looked at, so its branches cannot crowd the project's own out of the list.
    const roots = [...new Set(ordered.filter(Boolean))].filter((r) => !keep || keep(rootName(r)));
    const covered = built.covered;
    const listed = new Set(built.flatMap((g) => (g.git ? g.git.commits.map((c) => c.hash) : [])));
    other = commitsOutsideSessions(roots, day, covered, listed, pattern, warnings, args.openWork);
    if (Date.now() >= gitState.deadline) warnings.push('The time limit for discovery and commits outside sessions was reached. Coverage is incomplete.');
    gitState.deadline = Infinity;
  }
  if (gitState.missing) warnings.push('git was not found on this machine, so no commits could be checked. Nothing can be confirmed as finished.');
  if (gitState.failures && !gitState.missing) warnings.push('Some Git reads failed. Commit coverage is incomplete.');
  if (gitState.timeouts) warnings.push(`${gitState.timeouts} git command(s) timed out. Some commit checks may be incomplete.`);
  if (gitState.byOthers.size) warnings.push(`${gitState.byOthers.size} commit(s) made under another Git identity than the checkout's user.email were left out as someone else's work. If they are yours, they count again once the checkout's user.email is the address they were made with.`);
  if (gitState.reflogCut) warnings.push(`A repository's local history holds more than ${REFLOG_LINES} moves for this day's range, and only the newest were read. Commits made early in the day may be missing.`);
  for (const r of gitState.redirected) perItem.push(`${path.basename(r.cwd)}: git names another folder (${cut(r.root, 200)}) as this repository's working folder, so its commits were not read.`);

  // A standup for one project: only that project's sessions, notes and warnings are printed. A warning about one
  // folder is kept only when it carries one of the project's repositories; any other is counted, not shown.
  let shown = built, shownNotes = notes, aboutFolders = perItem;
  if (keep) {
    // What was said in a session can name any client: a run of /shiplog:today covers every project, and what follows the
    // user's first answer is kept under the folder the session is in. So no prompt and no closing note is printed.
    // A folder that is gone is named by its old folder name only, and a folder named Wren can have held another
    // client's checkout. So its sessions cannot be told for the project's, and are counted, not shown.
    const gone = built.filter((g) => g.evidence === 'folder-missing' && keep(g.repo));
    // So is a folder git does not read as a repository: a plain folder, or one whose git config names another
    // folder as its working folder. Its name is the folder's, not a repository's.
    const unread = built.filter((g) => g.evidence === 'not-a-repository' && keep(g.repo));
    shown = built.filter((g) => keep(g.repo) && !gone.includes(g) && !unread.includes(g)).map((g) => ({ ...g, prompts: [], closingNotes: [] }));
    shownNotes = notes.filter((n) => keep(n.repo));
    aboutFolders = perItem.filter((w) => typeof w === 'object' && keep(w.repo) && !w.missing);
    const goneSessions = gone.reduce((n, g) => n + g.sessions, 0);
    if (goneSessions) warnings.push(`${goneSessions} session(s) in folders that no longer exist were left out: a folder's name can differ from its repository's, so their project cannot be checked. A digest without --repos-file shows them.`);
    const unreadSessions = unread.reduce((n, g) => n + g.sessions, 0);
    if (unreadSessions) warnings.push(`${unreadSessions} session(s) in folders git does not read as repositories were left out: such a folder is known only by its name, so its project cannot be checked. A digest without --repos-file shows them.`);
    const left = perItem.length - aboutFolders.length;
    if (left) warnings.push(`${left} warning(s) naming folders were left out, as a standup for one project was asked for. A digest without --repos-file shows them.`);
    // Said without the names that were left out: they can be another project's.
    if (keep.near.size) warnings.push(`${keep.near.size} repository name(s) on this machine differ only in capitals or spaces from ${[...new Set([...keep.near.values()].map(tidy))].join(', ')}, and were left out with their sessions, commits and notes. The Work Log tells such names apart, so they can be another project. To count one as this project, show it under this project's name in the Work Log's Settings (project names).`);
  }
  const result = {
    date: day.label,
    warnings: [...warnings, ...aboutFolders.map((w) => (typeof w === 'object' ? w.text : w))],
    truncated: undefined,
    omittedGroups: undefined,
    pending: keep ? [] : [...pending],
    pendingCount: undefined,
    pendingNote: keep ? 'Queued entries are not listed for one project: the standup gives that project\'s own.' : undefined,
    userNotes: dayNotes(shownNotes, day.label),
    userNotesNote: undefined,
    notesOtherDays: notesOtherDays(shownNotes, day.label),
    config: {
      artifact: config.artifact || null, ticketPattern: pattern || null, recordSessionTime: config.recordSessionTime === true
    },
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'local',
    filesScanned: files.length,
    entriesRead: stats.entries,
    groups: shown,
    otherCommits: other,
    otherCommitsNote: undefined,
    notes: [
      'Only Claude Code sessions run on this machine are included.',
      'git.commits lists commits made on that branch on this machine today, read from git\'s local history.',
      'otherCommits lists branches with commits made that day on this machine but no session that day, in repositories that had a session in the last ' + OUTSIDE.days + ' days and in those under the repoRoots setting. A repository that a session changed but never used as its folder, such as a service next to the one Claude Code was started in, is found only through repoRoots.',
      'userNotes are notes the user wrote that day with /shiplog:note, about work that may have left no commit. notesOtherDays counts notes still kept for other days.',
      'activeMinutes is time with session activity (gaps over 5 minutes are not counted). It is not time worked.',
      'Text is truncated and passed through best-effort secret redaction. Review before posting.'
    ]
  };
  process.stdout.write(JSON.stringify(fitToBudget(result)) + '\n');
}

let invokedDirectly = false;
try {
  invokedDirectly = !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
} catch { /* imported as a module */ }
if (invokedDirectly) {
  main().catch((e) => fail(e && e.message ? e.message : String(e)));
}
