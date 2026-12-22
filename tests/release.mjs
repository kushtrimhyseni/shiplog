import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { entryKey, cleanEntry, pageLine, rebuildPage, standupFrom, redact } from '../scripts/digest.mjs';
import { samePage } from '../scripts/lib/page.mjs';
import { removePrivate } from '../scripts/lib/data-folder.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shiplog-release-'));
// Git for Windows rejects Node's null device as a global config file.
const emptyGitConfig = path.join(root, 'empty.gitconfig');
fs.writeFileSync(emptyGitConfig, '');
after(() => fs.rmSync(root, { recursive: true, force: true }));
const script = fileURLToPath(new URL('../scripts/digest.mjs', import.meta.url));
const template = fs.readFileSync(new URL('../templates/work-log.html', import.meta.url), 'utf8');
const marker = '#APPEND-NEW-ENTRIES-ABOVE';
const run = '123456abcdef';
const row = { date: '2026-12-11', repo: 'api', title: 'Release review', ticket: '', type: 'review' };
const page = (...rows) => template.replace(marker, () => [...rows.map(pageLine), marker].join('\n'));
function fixture() {
  const dir = fs.mkdtempSync(path.join(root, 'test-'));
  const put = (name, text) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text));
    // Synthetic sessions must remain discoverable even before their example date.
    if (name === 's.jsonl' || name === 'sessions.jsonl') {
      const future = new Date('2026-12-15T00:00:00Z');
      fs.utimesSync(file, future, future);
    }
    return file;
  };
  const cli = (...args) => spawnSync(process.execPath, [script, '--data-dir', dir, ...args], {
    cwd: dir, encoding: 'utf8', timeout: 10000, env: { ...process.env, TZ: 'UTC', CLAUDE_CONFIG_DIR: dir }
  });
  const json = (...args) => {
    const r = cli(...args);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  return { dir, put, cli, json };
}
test('unrelated work survives the queue, page rebuild and standup', () => {
  const { put, json } = fixture();
  const rows = [row, { ...row, repo: 'web' }, ...['Acme','ACME'].map(repo => ({ ...row, repo, ticket: '#12' }))];
  assert.equal(new Set(rows.map(entryKey)).size, 4);
  assert.equal(json('--queue-entries', put('approved-' + run + '.json', rows)).pendingCount, 4);
  assert.equal(rebuildPage(page(...rows), template).entries, 4);
  assert.equal(standupFrom(page(...rows), '2026-12-14').entries.length, 4);
});
test('unticketed work with independent IDs survives renames and corrections', () => {
  const a = { ...row, entryId: run + '-1' }, b = { ...row, entryId: run + '-2' };
  assert.notEqual(entryKey(cleanEntry(a)), entryKey(cleanEntry(b)));
  const r = rebuildPage(page(a, b, { ...a, title: 'Corrected' }), template);
  assert.equal(r.entries, 2);
  assert.equal(r.superseded.length, 1);
});
test('a project filter survives a rename and fails closed on a merge', () => {
  const html = page(row, { ...row, repo: 'web', title: 'other team' });
  const logic = html.slice(html.indexOf('/* page-logic:begin'), html.indexOf('/* page-logic:end */'));
  const app = new Function('document', logic + '\nreturn {applySettings,state,copyBody};')({
    getElementById: () => ({ textContent: /id="worklog-data">([\s\S]*?)<\/script>/.exec(html)[1] })
  });
  app.state.range = 'all';
  app.state.project = 'api';
  app.applySettings({ aliases: { api: 'Service' } });
  assert.equal(app.state.project, 'Service');
  assert.doesNotMatch(app.copyBody(), /other team/);
  app.applySettings({ aliases: { api: 'Service', web: 'Service' } });
  assert.equal(app.copyBody(), '');
});
test('standup uses one range and reconciles the queue with the page', () => {
  const queued = [cleanEntry(row), { ...row, date: '2026-12-13' }];
  // An entry queued as the page already has it is not reported twice. One queued for a later day moves the range to that day.
  assert.equal(standupFrom(page(row), '2026-12-14', null, { queued: queued.slice(0, 1) }).pending, undefined);
  const result = standupFrom(page(row), '2026-12-14', null, { queued });
  assert.deepEqual([result.from, result.pending.map(e => e.date)], ['2026-12-13', ['2026-12-13']]);
  const empty = standupFrom(page(), '2026-12-14', null, { queued });
  assert.equal(empty.from, '2026-12-13');
  assert.equal(empty.pending.length, 1);
  const changed = standupFrom(page(row), '2026-12-14', null, { queued: [{ ...row, fix: 'amended' }] });
  assert.deepEqual(changed.entries.map(e => e.title), [row.title]);
  assert.deepEqual(changed.pending, [{ date: row.date, ticket: '', project: 'api', conflict: true }]);
});
// Which of the two is newer cannot be told: the queued one can be the text the published one was posted to replace.
test('a standup shows the published entry, and of another queued version only that there is one', () => {
  const published = { ...row, ticket: '#3', title: 'OK', fix: 'OK' };
  const queued = { ...published, title: 'WITHDRAWN title', problem: 'WITHDRAWN', fix: 'WITHDRAWN', why: 'WITHDRAWN', type: 'bug' };
  const conflict = { date: row.date, ticket: '#3', project: 'api', conflict: true };
  for (const args of [[], ['--project', 'api'], ['--snapshot', run], ['--project', 'api', '--snapshot', run]]) {
    const { put, json } = fixture();
    json('--queue-entries', put('approved-' + run + '.json', [queued]));
    const answer = json('--standup', put('standup-page-' + run + '.html', page(published)), '--date', '2026-12-14', ...args);
    assert.deepEqual(answer.entries.map(e => [e.title, e.fix]), [['OK', 'OK']], args.join(' '));
    assert.deepEqual(answer.pending, [conflict]);
    assert.doesNotMatch(JSON.stringify(answer), /WITHDRAWN/);
    if (args.includes('--snapshot')) assert.deepEqual([answer.entryCount, answer.pendingCount], [1, 1]);
  }
});
test('a queued entry that is not on the page, or is the same there, is given as before', () => {
  const posted = cleanEntry({ ...row, ticket: '#3', fix: 'posted' }), waiting = cleanEntry({ ...row, ticket: '#4', fix: 'waiting' });
  const s = standupFrom(page(posted), '2026-12-14', null, { queued: [posted, waiting] });
  assert.deepEqual(s.entries.map(e => e.fix), ['posted']);
  assert.deepEqual(s.pending, [{ date: row.date, ticket: '#4', project: 'api', title: row.title, type: 'review', fix: 'waiting' }]);
});
test('a queued version filed under another project counts for the project the page shows', () => {
  // A ticket such as AB-7 is the same work in every repository, so the two versions can name different projects.
  const published = { ...row, ticket: 'AB-7', title: 'OK' }, other = { ...row, ticket: 'AB-8', repo: 'web', date: '2026-12-10' };
  const queued = [cleanEntry({ ...published, repo: 'web', title: 'WITHDRAWN' })];
  const ask = (project) => standupFrom(page(published, other), '2026-12-14', project, { queued });
  const conflict = [{ date: row.date, ticket: 'AB-7', project: 'api', conflict: true }];
  for (const s of [ask(null), ask('api')]) {
    assert.deepEqual([s.entries.map(e => e.title), s.pending], [['OK'], conflict]);
  }
  const web = ask('web');
  assert.deepEqual([web.from, web.entries.map(e => e.ticket), web.pending], ['2026-12-10', ['AB-8'], undefined]);
});
test('the standup skill uses the published entry and never reads the text of another queued version', () => {
  const flat = wholeSkill('standup').replace(/\s+/g, ' ');
  assert.match(flat, /`conflict: true`[^.]*`date`, `ticket` and `project`/);
  assert.match(flat, /say in one line, outside the text to paste, that another version is queued and that `\/shiplog:today` settles it/);
  assert.match(flat, /Never open the queue for its text/);
  assert.doesNotMatch(flat, /`correction`|queued correction/);
});
test('standup and queue pages are bounded immutable snapshots', () => {
  const { put, json } = fixture();
  const rows = Array.from({length: 84}, (_,i) => ({ ...row, ticket: 'AB-'+i, fix: 'long description '.repeat(60) }));
  const pending = rows.slice(42).map(pageLine).join('\n');
  put('pending.jsonl', pending);
  const data = put('standup-page-'+run+'.html', page(...rows.slice(0,42)));
  let answer = json('--standup', data, '--date', '2026-12-14', '--snapshot', run);
  assert.equal(answer.entryCount, 42);
  assert.equal(answer.pendingCount, 42);
  put('pending.jsonl', '');
  let total = 0;
  for (;;) {
    assert.ok(JSON.stringify(answer).length < 24000);
    total += answer.entries.length + (answer.pending || []).length;
    if (!answer.next) break;
    answer = json('--next-page', answer.next);
  }
  assert.equal(total, 84);
  put('pending.jsonl', pending);
  answer = json('--snapshot', 'abcdef123456', '--format-pending');
  put('pending.jsonl', '');
  const lines = [...answer.lines];
  while (answer.next) { answer = json('--next-page', answer.next); lines.push(...answer.lines); }
  assert.equal(lines.join('\n'), pending);
});
test('approval format discloses cuts and rejects overlong identifiers', () => {
  const { put, cli } = fixture();
  const save = (changes) => cli('--format-entries', put('approved-'+run+'.json', [{ ...row, ...changes }]));
  assert.match(save({ title: 'hello '.repeat(50) }).stderr, /title/);
  assert.equal(save({ ticket: 'AB-'.repeat(30) }).status, 2);
});
test('invalid config and partially invalid batches never overwrite state', () => {
  const { put, cli } = fixture();
  for (const body of ['[]', '{', '{}']) {
    const f = put('config.json', body);
    const args = body === '{}' ? ['--set','repoRoots=relative'] : [];
    assert.equal(cli('--set','standupDays=tue', ...args).status, 2);
    assert.equal(fs.readFileSync(f, 'utf8'), body);
  }
  // One setting that cannot be used stays in the file as it is, until it is itself saved again.
  for (const [key, bad] of [['recordSessionTime','yes'], ['artifact',42]]) {
    const f = put('config.json', { [key]: bad });
    assert.equal(cli('--set','standupDays=tue').status, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { standupDays: 'tue', [key]: bad });
  }
  assert.equal(cli('--set','artifact=not-a-url').status, 2);
});
test('settings file avoids shell interpolation and handles quotes', () => {
  const { put, json } = fixture();
  const ref = 'https://claude.ai/code/artifact/abc-123';
  const file = put('settings-'+run+'.json', { artifact: ref, ticketPattern: "a'b" });
  assert.equal(json('--settings-file',file).config.artifact, ref);
  assert.equal(json('--settings').ticketPattern, "a'b");
});
test('persistent files refuse links before changing permissions', {skip:process.platform==='win32'}, () => {
  const { dir, cli } = fixture();
  const source = path.join(root, 'kept');
  fs.writeFileSync(source, pageLine(row), { mode: 0o644 });
  fs.chmodSync(source, 0o644);
  const dest = path.join(dir, 'pending.jsonl');
  for (const link of [fs.linkSync, fs.symlinkSync]) {
    link(source, dest);
    assert.equal(cli('--format-pending').status, 2);
    assert.equal(fs.statSync(source).mode & 0o777, 0o644);
    fs.unlinkSync(dest);
  }
});
test('cleanup reports removal errors', () => {
  assert.throws(() => removePrivate(fixture().dir));
});
test('only the actual script ID matches and full verification checks rendering code', () => {
  const wrong = '<script data-id="worklog-data">\n' + pageLine({ ...row, title:'wrong' })+'\n</script>';
  assert.equal(standupFrom(wrong+page(row), '2026-12-14').entries[0].title, row.title);
  assert.throws(() => rebuildPage(page(row)+page(), template));
  assert.ok(samePage(template,template.replace('startSettings();','')).differs);
});
test('mixed timestamp formats are not silently skipped', () => {
  const { dir, put, json } = fixture();
  const ts = '2026-12-11T07:00:00Z';
  put('sessions.jsonl', [ts,Date.parse(ts)].map((timestamp,i) => JSON.stringify({
    timestamp, type:'user', cwd:dir, gitBranch:'main', message:{content:'prompt '+i}
  })).join('\n'));
  assert.equal(json('--no-git','--root',dir,'--date',row.date).groups[0].promptCount, 2);
});
test('fallback history excludes midnight of the next day', () => {
  const { dir, put, json } = fixture();
  const stamp = '2026-12-12T00:00:00Z';
  const git = (...args) => execFileSync('git',['-C',dir,...args],{env:{...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:emptyGitConfig,GIT_AUTHOR_DATE:stamp,GIT_COMMITTER_DATE:stamp}});
  git('init','-q','-b','main');
  git('config','core.logAllRefUpdates','false');
  git('config','user.email','test@example.org');
  git('config','user.name','Test');
  git('commit','-q','--allow-empty','-m','next day');
  put('s.jsonl',{type:'user',timestamp:'2026-12-11T12:00:00Z',cwd:dir,gitBranch:'main',message:{content:'Working'}});
  assert.equal(json('--root',dir,'--date',row.date).groups[0].git.commitCount,0);
});
test('custom patterns have a size bound', () => {
  assert.equal(fixture().cli('--set','ticketPattern='+'a'.repeat(1024)).status,2);
});
// A skill with the steps it prints with --doc written in, and the ones those steps print.
const wholeSkill = (name, file = 'SKILL.md') => fs.readFileSync(new URL('../skills/'+name+'/'+file,import.meta.url),'utf8')
  .replace(/--doc ([\w-]+)/g, (all, doc) => all+'\n'+wholeSkill(name,doc+'.md')+'\n');
test('the release skills require destination, review and recovery', () => {
  const skill = wholeSkill;
  assert.ok(fs.readFileSync(new URL('../skills/today/SKILL.md',import.meta.url),'utf8').split('\n').length <= 500);
  assert.match(skill('today'),/audience/);
  assert.doesNotMatch(skill('today')+skill('standup'), /node -e|last 150|--set 'artifact/);
  assert.match(skill('standup'),/--project /);
  assert.match(skill('standup'),/--open-work/);
  assert.match(skill('note'),/\[what you did\]/);
});

test('private temporary page transfer requires a valid source and a new folder to publish from', () => {
  const { dir, put, json, cli } = fixture();
  const source = path.join(root, "Claude's $download.html");
  fs.writeFileSync(source, page(row));
  const file = put('transfer-'+run+'.json', { action:'standup', path:source });
  assert.equal(json('--transfer',file).ok,true);
  assert.equal(fs.readFileSync(path.join(dir,'standup-page-'+run+'.html'),'utf8'),page(row));
  put('transfer-'+run+'.json',{action:'standup',path:script});
  assert.equal(cli('--transfer',file).status,2);
  // The page read back after publishing is saved over this run's own earlier copy.
  const later = page(row, { ...row, repo:'web' });
  fs.writeFileSync(source, later);
  for (const [action, kind] of [['standup','standup-page'], ['rebuild','page-old'], ['rebuild','page-old']]) {
    put('transfer-'+run+'.json',{action,path:source});
    assert.equal(json('--transfer',file).ok,true);
    assert.equal(fs.readFileSync(path.join(dir,kind+'-'+run+'.html'),'utf8'),later);
  }
  put('page-new-'+run+'.html', template);
  put('transfer-'+run+'.json',{action:'publish',path:root});
  assert.equal(json('--transfer',file).ok,true);
  // What goes out is only ever a folder made for it: one left from an earlier request is never reused.
  const again = cli('--transfer',file);
  assert.equal(again.status,2);
  assert.match(again.stderr,/shiplog-publish-123456abcdef.*Delete that folder/);
  assert.doesNotMatch(again.stderr,/EEXIST/);
});
test('the bundled template is copied unchanged to a new folder to create the first Work Log from', () => {
  const { put, json, cli } = fixture();
  const scratch = fs.mkdtempSync(path.join(root, 'scratch-'));
  const file = put('transfer-'+run+'.json', { action:'create', path:scratch });
  const { ok, directory } = json('--transfer',file);
  assert.equal(ok,true);
  assert.equal(path.basename(directory),'shiplog-publish-'+run);
  assert.deepEqual(fs.readdirSync(directory),['index.html']);
  assert.equal(fs.readFileSync(path.join(directory,'index.html'),'utf8'),template);
  const again = cli('--transfer',file);
  assert.equal(again.status,2);
  assert.match(again.stderr,/Delete that folder/);
});
test('the first Work Log is never published from the plugin folder, which the artifact tool refuses', () => {
  const steps = fs.readFileSync(new URL('../skills/today/publish.md',import.meta.url),'utf8').replace(/\s+/g,' ');
  assert.doesNotMatch(steps,/templates\/work-log\.html/);
  assert.match(steps,/"action":"create"/);
  assert.match(steps,/--transfer "\$\{CLAUDE_PLUGIN_DATA\}\/transfer-<run>\.json"/);
  assert.match(steps,/Delete that folder and the transfer request once the tool has answered, also when it fails/);
});
test('unverified Git evidence stays unknown, including a failed upstream query', {skip:process.platform==='win32'}, () => {
  const { put, dir } = fixture();
  const fake = put('git', '#!/bin/sh\ncase "$*" in\n  *--show-toplevel*) echo "' + dir + '";;\n  *for-each-ref*) exit 128;;\n  *--get-regexp*) exit 1;;\n  *) exit 0;;\nesac\n');
  fs.chmodSync(fake, 0o700);
  put('s.jsonl', {type:'user',timestamp:'2026-12-11T12:00:00Z',cwd:dir,gitBranch:'main',message:{content:'Working'}});
  const r = spawnSync(process.execPath,[script,'--root',dir,'--date',row.date],{encoding:'utf8',env:{...process.env,PATH:dir,TZ:'UTC'}});
  assert.equal(r.status,0,r.stderr);
  const g = JSON.parse(r.stdout).groups[0];
  assert.equal(g.git.pushed,null);
  assert.equal(g.evidence,'cannot-tell');
});
test('a later commit prevents a stale open work suggestion', () => {
  const { put, dir, json } = fixture();
  const git = (...args) => execFileSync('git',['-C',dir,'-c','user.name=Test','-c','user.email=test@example.org',...args],
      {env:{...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:emptyGitConfig,GIT_COMMITTER_DATE:'2026-12-12T12:00:00Z'}});
  git('init','-q','-b','main');
  git('commit','--allow-empty','-qm','done later');
  put('s.jsonl', {type:'user',timestamp:'2026-12-11T12:00:00Z',cwd:dir,gitBranch:'main',message:{content:'Working'}});
  assert.equal(json('--open-work','--root',dir,'--date',row.date).groups[0].openWork,false);
});
test('the directory listing and release CI include the install checks', () => {
  const read = name => fs.readFileSync(new URL('../'+name,import.meta.url),'utf8');
  assert.equal(JSON.parse(read('.claude-plugin/plugin.json')).icon, './icon.png');
  assert.ok(fs.statSync(new URL('../icon.png',import.meta.url)).isFile());
  assert.match(read('.github/workflows/test.yml'),/tests\/install/);
});

test('a queue-only run, refused publish and retry retain the approved text', () => {
  const { put, json, cli } = fixture();
  const approved = put('approved-'+run+'.json', [row]);
  const waiting = () => json('--snapshot',run,'--format-pending').lines;
  const old = put('page-old-'+run+'.html', template);
  const built = put('page-new-'+run+'.html', page(row));
  const queueOnly = put('standup-page-'+run+'.html',template);
  const standup = () => json('--standup',queueOnly,'--snapshot',run,'--date','2026-12-14');
  // No target or tools. The user's approval is for local queueing only.
  assert.equal(json('--settings').artifact,undefined);
  json('--queue-entries',approved);
  assert.equal(standup().basis,'last-queued-day');
  const reviewed = waiting();
  const done = put('queue-done-'+run+'.json',reviewed.map(line=>JSON.parse(line)));
  for (const response of [null, page(row,{ ...row,repo:'web' }),fs.readFileSync(built,'utf8')]) {
    // The artifact was refused, concurrently edited, then successfully retried.
    if (response) put('page-old-'+run+'.html',response);
    if (cli('--same-page',old).status === 0) json('--queue-drop',done);
    else assert.deepEqual(waiting(),reviewed);
  }
  assert.deepEqual(waiting(),[]);
  put('standup-page-'+run+'.html',page(row));
  json('--queue-entries',approved);
  assert.equal(standup().pendingCount,0);
  waiting(); // the other window was shown the queue before it queued its change
  json('--queue-entries',put('approved-'+run+'.json',[{...row,fix:'changed in another window'}]));
  json('--queue-drop',done);
  assert.equal(JSON.parse(waiting()[0]).fix,'changed in another window');
});
test('legacy rows are not lost when redaction hides their only difference', () => {
  const { put, json } = fixture();
  const rows = ['first','second'].map(label=>({...row,title:'password: '+label+'-example-12345678',fix:label}));
  const html = page(...rows);
  const rebuilt = rebuildPage(html,template);
  assert.equal(rebuilt.entries,2);
  assert.equal(rebuildPage(rebuilt.html,template).entries,2);
  assert.equal(standupFrom(html,'2026-12-14').entries.length,2);
  put('pending.jsonl',rows.map(pageLine).join('\n'));
  const approved = put('approved-'+run+'.json',[{...row,repo:'other'}]);
  assert.equal(json('--queue-entries',approved).pendingCount,3);
});
test('refuse ambiguous data markers and altered full-page comments', () => {
  assert.throws(()=>rebuildPage(page(row).replace(marker,marker+'\n'+marker),template));
  assert.throws(()=>rebuildPage(page(row).replace(marker,marker+'\n'+pageLine(row)),template));
  assert.ok(samePage(template,template.replace(marker,'# unexpected\n'+marker)).differs);
});
test('a boolean setting can be cleared through a settings file', () => {
  const {put,json} = fixture();
  const save = value => json('--settings-file',put('settings-'+run+'.json',{recordSessionTime:value}));
  assert.equal(save(true).config.recordSessionTime,true);
  assert.equal(save('').config.recordSessionTime,undefined);
});
test('the skill checks approval before publication and never widens a failed retry', () => {
  const read = file => fs.readFileSync(new URL('../skills/today/'+file,import.meta.url),'utf8');
  const skill = wholeSkill('today');
  const checks = ['--format-entries','final yes','recheck the id','Republish to the same artifact','After a verified post'];
  const places = checks.map(x=>skill.indexOf(x));
  assert.ok(places.every((i,n)=>i>=0 && (!n || i>places[n-1])));
  assert.match(read('migration.md'),/Require `fullPage: true`/);
  assert.match(read('page-settings.md'),/settings tools are unavailable/);
});

test('a reviewed publication cannot silently switch audience, owner, revision or content', () => {
  const {put,cli,json} = fixture();
  const artifact = 'https://claude.ai/code/artifact/team-a';
  json('--set','artifact='+artifact);
  const reviewed = {artifact, owner:'me', audience:'private', revision:'1', entries:[cleanEntry(row)]};
  put('review-'+run+'.json',reviewed);
  const current = values => put('observed-'+run+'.json',{...reviewed,...values});
  assert.equal(json('--check-post',current({})).same,true);
  for (const change of [{audience:'shared'},{owner:'other'},{revision:'2'},{revision:''},{entries:[]},
      {artifact:artifact+'-other'},{entries:[{...row,title:'other wording'}]}]) {
    assert.equal(cli('--check-post',current(change)).status,2);
  }
  json('--set','artifact='+artifact+'-other');
  assert.equal(cli('--check-post',current({})).status,2);
});
test('a numeric session timestamp remains authoritative even with nested UTC metadata', () => {
  const {dir,put,json} = fixture();
  const base = { type:'user',cwd:dir,gitBranch:'main',message:{content:'work'} };
  put('s.jsonl', [ { ...base, timestamp:'2026-12-11T04:00:00Z' },
    { ...base, metadata:{ timestamp:'2026-11-02T11:00:00Z' }, timestamp:Date.parse('2026-12-11T05:00:00Z') }
  ].map(x=>JSON.stringify(x)).join('\n'));
  assert.equal(json('--root',dir,'--no-git','--date',row.date).groups[0].promptCount,2);
});
test('case-distinct repositories have separate issue tracker links', () => {
  const html = page(...['Acme','ACME'].map(repo=>({...row,repo,ticket:'#12'})));
  const logic = html.slice(html.indexOf('/* page-logic:begin'),html.indexOf('/* page-logic:end */'));
  const app = new Function('document',logic+'\nreturn {applySettings,ALL,ticketLink};')({
    getElementById: () => ({textContent:/id="worklog-data">([\s\S]*?)<\/script>/.exec(html)[1]})
  });
  app.applySettings({links:{'#':{Acme:'https://one.example/{ticket}',ACME:'https://two.example/{ticket}'}}});
  assert.deepEqual(app.ALL.map(app.ticketLink).sort(),['https://one.example/12','https://two.example/12']);
});

test('repository labels with a shared 80-character prefix stay distinct', async () => {
  const {projectName} = await import('../scripts/lib/shared.mjs');
  const prefix = 'x'.repeat(80);
  const label = projectName(prefix+'one');
  assert.ok(label.length<=80);
  assert.equal(projectName(label),label);
  assert.notEqual(label,projectName(prefix+'two'));
});
test('typed settings requests reject non-string patterns and mixed batches', () => {
  const {put,cli,json} = fixture();
  const input = put('settings-'+run+'.json',{recordSessionTime:true,ticketPattern:true});
  assert.equal(cli('--settings-file',input).status,2);
  assert.deepEqual(json('--settings'),{});
});
test('a cleanup failure still returns the saved note and redaction status', async () => {
  const {dir,put,json} = fixture();
  const {addNote} = await import('../scripts/lib/notes.mjs');
  const draft = put('note-draft-'+run+'.txt','password: example12345678');
  const unlink = fs.unlinkSync;
  let result;
  try {
    fs.unlinkSync = file => {
      if (file===draft) throw Object.assign(new Error('read only'),{code:'EROFS'});
      return unlink(file);
    };
    result = addNote(dir,draft,false);
  } finally { fs.unlinkSync = unlink; }
  assert.equal(result.redacted,true);
  assert.match(result.cleanupWarning,/Note saved/);
  assert.equal(json('--list-notes','--date',result.date).notes.length,1);
});
test('a live owner keeps an aged lock', () => {
  const {put,cli} = fixture();
  const owner = process.pid+'-1234567890abcdef';
  const lock = put('.lock',owner);
  const old = new Date(Date.now()-120000);
  fs.utimesSync(lock,old,old);
  const r = cli('--set','standupDays=mon');
  assert.equal(r.status,2);
  assert.match(r.stderr,/Another shiplog command/);
  assert.equal(fs.readFileSync(lock,'utf8'),owner);
});
test('standup reports malformed pending records without printing them', () => {
  const {put,json} = fixture();
  put('pending.jsonl','damaged note\n'+pageLine(row));
  const result = json('--snapshot',run,'--standup',put('standup-page-'+run+'.html',template),'--date','2026-12-14');
  assert.equal(result.unreadableQueueLines,1);
  assert.equal(result.pendingCount,1);
  assert.doesNotMatch(JSON.stringify(result),/damaged note/);
});

/* ---- 1.5.1: from a review of 1.5.0 ---- */
// The form the artifact server gives: no /code/, and an id in mixed case.
const shortRef = 'https://claude.ai/artifact/aB3dE6gH9jK2mN5pQ8sT1v';
test('the address the artifact server gives is accepted, and kept in the form given', () => {
  const { put, json, cli } = fixture();
  assert.equal(json('--set','artifact='+shortRef+'/?from=share').config.artifact, shortRef);
  assert.equal(json('--settings').artifact, shortRef);
  const reviewed = {artifact:shortRef, owner:'me', audience:'private', revision:'1', entries:[cleanEntry(row)]};
  put('review-'+run+'.json',reviewed);
  assert.equal(json('--check-post',put('observed-'+run+'.json',reviewed)).same,true);
  // One form is never read as the other: they are compared as saved.
  const longForm = shortRef.replace('/artifact/','/code/artifact/');
  assert.equal(cli('--check-post',put('observed-'+run+'.json',{...reviewed,artifact:longForm})).status,2);
  assert.equal(json('--set','artifact='+longForm).config.artifact, longForm);
  for (const bad of ['http://claude.ai/artifact/x','https://claude.ai/artifacts/x','https://claude.ai.example.org/artifact/x',
      'https://claude.ai/artifact/a/b','https://claude.ai/artifact/','https://claude.ai/chat/artifact/x']) {
    assert.equal(cli('--set','artifact='+bad).status,2,bad);
  }
  assert.equal(json('--settings').artifact, longForm);
});
test('one saved setting that cannot be used does not void the others, and is replaced by command', () => {
  const { dir, put, json, cli } = fixture();
  const bad = 'https://example.org/not-a-work-log';
  const f = put('config.json', { artifact: bad, standupDays: 'mon,wed', ticketPattern: 'T\\d+' });
  const saved = () => JSON.parse(fs.readFileSync(f,'utf8'));
  const shown = cli('--settings');
  assert.equal(shown.status, 0, shown.stderr);
  assert.deepEqual(JSON.parse(shown.stdout), { standupDays: 'mon,wed', ticketPattern: 'T\\d+' });
  assert.match(shown.stderr, /artifact.*settings set artifact/);
  // No address is not a first run: the digest says so, and nothing may make a second Work Log.
  const d = json('--root', dir, '--no-git');
  assert.equal(d.config.artifact, null);
  assert.equal(d.config.ticketPattern, 'T\\d+');
  assert.ok(d.warnings.some(w => /artifact/.test(w) && /do not create a new Work Log/.test(w)), JSON.stringify(d.warnings));
  // A command that needs the setting stops and names it. One that does not need it runs.
  const reviewed = {artifact:bad, owner:'me', audience:'private', revision:'1', entries:[cleanEntry(row)]};
  put('review-'+run+'.json',reviewed);
  const post = cli('--check-post',put('observed-'+run+'.json',reviewed));
  assert.equal(post.status, 2);
  assert.match(post.stderr, /artifact.*not valid/);
  const sp = put('standup-page-'+run+'.html', page(row));
  assert.equal(json('--standup', sp, '--date', '2026-12-14').basis, 'standup-days');
  // Saving another setting keeps the one that cannot be used as it is: it may be an address a later version reads.
  json('--set','recordSessionTime=true');
  assert.deepEqual(saved(), { standupDays: 'mon,wed', ticketPattern: 'T\\d+', recordSessionTime: true, artifact: bad });
  assert.equal(json('--set','artifact='+shortRef).config.artifact, shortRef);
  assert.equal(saved().artifact, shortRef);
  assert.equal(cli('--settings').stderr, '');
  put('config.json', { artifact: shortRef, standupDays: 'funday' });
  const st = cli('--standup', sp, '--date', '2026-12-14');
  assert.equal(st.status, 2);
  assert.match(st.stderr, /standupDays.*not valid/);
  assert.equal(json('--set','standupDays=').config.artifact, shortRef);
  assert.deepEqual(saved(), { artifact: shortRef });
});
test('a standup covers approved work queued after the last day on the page', () => {
  const queued = (date, ticket) => [cleanEntry({ ...row, date, ticket })];
  const s = standupFrom(page(row), '2026-12-14', null, { queued: queued('2026-12-13','AB-2') });
  assert.deepEqual([s.from, s.to, s.basis, s.lastDay], ['2026-12-13', '2026-12-13', 'last-queued-day', '2026-12-11']);
  assert.deepEqual(s.pending.map(e => e.ticket), ['AB-2']);
  assert.deepEqual(s.entries, []);
  // Queued work older than the page's last day does not move the range back.
  const older = standupFrom(page(row), '2026-12-14', null, { queued: queued('2026-12-09','AB-1') });
  assert.deepEqual([older.from, older.basis, older.pending], ['2026-12-11', 'last-logged-day', undefined]);
  assert.equal(older.entries.length, 1);
  const same = standupFrom(page(row), '2026-12-14', null, { queued: queued('2026-12-11','AB-3') });
  assert.deepEqual([same.from, same.basis, same.pending.length, same.entries.length], ['2026-12-11', 'last-logged-day', 1, 1]);
});
test('a snapshot is repeated as it is, and never replaced under an open cursor', () => {
  const { put, json, cli } = fixture();
  const rows = Array.from({length: 60}, (_,i) => ({ ...row, ticket: 'AB-'+i, fix: 'long description '.repeat(60) }));
  put('pending.jsonl', rows.map(pageLine).join('\n'));
  const first = json('--snapshot', run, '--format-pending');
  assert.ok(first.next);
  assert.deepEqual(json('--snapshot', run, '--format-pending'), first);
  put('pending.jsonl', rows.slice(30).map(pageLine).join('\n'));
  const other = cli('--snapshot', run, '--format-pending');
  assert.equal(other.status, 2);
  assert.match(other.stderr, /snapshot-123456abcdef\.json/);
  assert.doesNotMatch(other.stderr, /EEXIST/);
  const next = json('--next-page', first.next);
  assert.equal(JSON.parse(next.lines[0]).ticket, 'AB-' + first.lines.length);
});
test('a lock left by a run that has ended is taken over without the long wait', () => {
  const { put, json } = fixture();
  const ended = spawnSync(process.execPath, ['-e', '']).pid;
  // Fresh, it is taken over within the time a command waits. A few seconds old, at once.
  for (const ageMs of [0, 5000]) {
    const lock = put('.lock', ended + '-1234567890abcdef');
    const made = new Date(Date.now() - ageMs);
    fs.utimesSync(lock, made, made);
    assert.equal(json('--set','standupDays=mon').config.standupDays, 'mon');
    assert.ok(!fs.existsSync(lock));
  }
});
/* ---- finding 15 of the 1.6.2 review: a guard left by a run killed while it took over a lock ---- */
const guardOf = (lock) => lock + '.reclaim';
const envOf = (lock) => ({ ...process.env, TZ: 'UTC', CLAUDE_CONFIG_DIR: path.dirname(lock) });
const aged = (file, ms) => { const t = new Date(Date.now() - ms); fs.utimesSync(file, t, t); };
test('a run killed while taking over a lock does not block the runs after it', async () => {
  const { put, cli } = fixture();
  const lock = put('.lock', '');
  aged(lock, 120000);
  // Killed right after it made the guard, before it could remove the old lock or the guard.
  const kill = put('kill-at-guard.cjs', `const fs = require('node:fs'), mkdir = fs.mkdirSync;
fs.mkdirSync = function (p, ...rest) {
  const made = mkdir.call(this, p, ...rest);
  if (String(p).endsWith('.lock.reclaim')) process.kill(process.pid, 'SIGKILL');
  return made;
};`);
  const killed = spawnSync(process.execPath, ['--require', kill, script, '--data-dir', path.dirname(lock), '--set', 'standupDays=mon'], { encoding: 'utf8', timeout: 10000, env: envOf(lock) });
  assert.equal(killed.signal ?? 'SIGKILL', 'SIGKILL');
  assert.ok(fs.existsSync(guardOf(lock)) && fs.existsSync(lock), 'the killed run left its guard and the old lock');
  // Two writers at once: both wait for the guard to be judged left behind, and both records are kept.
  const write = (id, title) => new Promise((done) => {
    const p = spawn(process.execPath, [script, '--data-dir', path.dirname(lock), '--queue-entries',
      put('approved-' + id + '.json', [{ ...row, title }])], { stdio: ['ignore', 'pipe', 'pipe'], env: envOf(lock) });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (status) => done({ status, err }));
  });
  const results = await Promise.all([write('aaaaaaaaaaaa', 'first writer'), write('bbbbbbbbbbbb', 'second writer')]);
  for (const r of results) assert.equal(r.status, 0, r.err);
  const queued = fs.readFileSync(path.join(path.dirname(lock), 'pending.jsonl'), 'utf8');
  assert.match(queued, /first writer/);
  assert.match(queued, /second writer/);
  assert.ok(!fs.existsSync(guardOf(lock)) && !fs.existsSync(lock));
});
test('a guard left behind, just now or long ago, gives way to the next run', () => {
  const { put, json } = fixture();
  for (const guardAge of [0, 60000]) {
    const lock = put('.lock', '');
    aged(lock, 120000);
    fs.mkdirSync(guardOf(lock));
    aged(guardOf(lock), guardAge);
    assert.equal(json('--set', 'standupDays=mon').config.standupDays, 'mon');
    assert.ok(!fs.existsSync(guardOf(lock)) && !fs.existsSync(lock));
  }
});
test('a live owner keeps an aged lock when an old guard is there too', () => {
  const { put, cli } = fixture();
  const owner = process.pid + '-1234567890abcdef';
  const lock = put('.lock', owner);
  aged(lock, 120000);
  fs.mkdirSync(guardOf(lock));
  aged(guardOf(lock), 60000);
  const r = cli('--set', 'standupDays=mon');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Another shiplog command/);
  assert.equal(fs.readFileSync(lock, 'utf8'), owner);
});
test('a guard that cannot be removed is named in the error, with what to do', () => {
  const { put, cli } = fixture();
  const lock = put('.lock', '');
  aged(lock, 120000);
  fs.mkdirSync(guardOf(lock));
  fs.writeFileSync(path.join(guardOf(lock), 'not empty'), '');
  aged(guardOf(lock), 60000);
  const r = cli('--set', 'standupDays=mon');
  assert.equal(r.status, 2);
  assert.ok(r.stderr.includes(guardOf(lock)), r.stderr);
  assert.match(r.stderr, /Nothing was changed\..*remove it/);
  assert.ok(fs.existsSync(lock));
});
test('a lock whose owner cannot be checked is kept, and the reason names the file',
    {skip: process.platform === 'win32' || process.getuid() === 0}, () => {
  const { put, cli } = fixture();
  // Process 1 belongs to the system: this account may not signal it.
  const owner = '1-1234567890abcdef';
  const lock = put('.lock', owner);
  const old = new Date(Date.now()-120000);
  fs.utimesSync(lock,old,old);
  const r = cli('--set','standupDays=mon');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /another account.*remove .*\.lock/);
  assert.doesNotMatch(r.stderr, /EPERM/);
  assert.equal(fs.readFileSync(lock,'utf8'), owner);
});
test('two commands in one call are refused before anything is done', () => {
  const { put, json, cli } = fixture();
  const queue = put('pending.jsonl', pageLine(row) + '\n');
  for (const pair of [['--queue-clear','--format-pending'], ['--settings','--set','standupDays=mon'], ['--run-id','--list-notes']]) {
    const r = cli(...pair);
    assert.equal(r.status, 2, pair.join(' '));
    assert.match(r.stderr, /cannot be used together/);
  }
  assert.equal(fs.readFileSync(queue,'utf8'), pageLine(row) + '\n');
  assert.equal(json('--settings').standupDays, undefined);
  // What belongs to one command still goes together.
  assert.equal(json('--set','standupDays=mon','--queue-clear').pendingCount, 0);
});
test('a bare AWS secret key with a slash and the newer Slack tokens are hidden', () => {
  // Made-up values, assembled from pieces so that secret scanners do not report this file.
  const aws = 'wJalrXUtnFEMI/K7MDENG/' + 'bPxRfiCYEXAMPLEKEY';
  const app = 'xap' + 'p-1-A0123456789-0123456789012-abcdef0123456789';
  const rotating = 'xox' + 'e-1-My0xLWFiY2RlZmdoaWprbG1ub3A';
  for (const secret of [aws, app, rotating]) {
    const out = redact('deployed with ' + secret + ' on staging');
    assert.doesNotMatch(out, new RegExp(secret.slice(-12)), secret.slice(0,5));
    assert.equal(redact(out), out);
  }
  for (const plain of ['feature/ACME-1234-rebuild-the-settings-page-for-billing', 'src/components/billing/invoices/InvoiceTable',
      'packages/web/src/features/billing/invoices/table.test.ts', 'the xapp-level token and the xoxe prefix']) {
    assert.equal(redact(plain), plain);
  }
});

/* ---- 1.5.2: the skill's further instructions come from the script ---- */
test('the script prints the skill\'s further instructions with the plugin\'s folders written in', () => {
  const { dir, cli } = fixture();
  const slashes = p => p.split(path.sep).join('/');
  const pluginRoot = slashes(path.dirname(path.dirname(script)));
  const folder = fileURLToPath(new URL('../skills/today/', import.meta.url));
  const names = fs.readdirSync(folder).filter(f => f.endsWith('.md') && f !== 'SKILL.md').map(f => f.slice(0, -3)).sort();
  assert.deepEqual(names, ['drafting', 'migration', 'page-settings', 'publish', 'settings']);
  const command = 'node "' + pluginRoot + '/scripts/digest.mjs" --data-dir "' + slashes(dir) + '"';
  for (const name of names) {
    const r = cli('--doc', name);
    assert.equal(r.status, 0, r.stderr);
    // Nothing is left for Claude to fill in, and a command copied from the text is the one the skill pre-approves.
    assert.doesNotMatch(r.stdout, /\$\{CLAUDE_/, name);
    assert.ok(r.stdout.includes(command), name);
    assert.ok(r.stdout.length < 24000, name);
    const file = fs.readFileSync(path.join(folder, name + '.md'), 'utf8');
    assert.equal(r.stdout, file.replaceAll('${CLAUDE_PLUGIN_ROOT}', () => pluginRoot).replaceAll('${CLAUDE_PLUGIN_DATA}', () => slashes(dir)));
  }
  for (const bad of ['SKILL', '../standup/SKILL', 'settings.md', '', 'nothing']) assert.equal(cli('--doc', bad).status, 2, bad);
  assert.match(cli('--doc', 'settings', '--settings').stderr, /cannot be used together/);
  // It only reads the plugin's own files: no data folder is needed, made or changed.
  const absent = path.join(dir, 'not yet');
  const first = spawnSync(process.execPath, [script, '--data-dir', absent, '--doc', 'settings'], { encoding: 'utf8' });
  assert.equal(first.status, 0, first.stderr);
  assert.ok(first.stdout.includes('--data-dir "' + slashes(absent) + '"'));
  assert.ok(!fs.existsSync(absent));
  assert.equal(spawnSync(process.execPath, [script, '--doc', 'settings'], { encoding: 'utf8' }).status, 2);
});
test('the today skill gets its further instructions from the script, never by opening a file', () => {
  const skill = wholeSkill('today');
  assert.doesNotMatch(skill, /CLAUDE_SKILL_DIR/);
  const asked = [...skill.matchAll(/--doc ([\w-]+)/g)].map(m => m[1]);
  assert.deepEqual([...new Set(asked)].sort(), ['drafting', 'migration', 'page-settings', 'publish', 'settings']);
  assert.match(skill, /^allowed-tools: Bash\(node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/digest\.mjs" \*\)$/m);
});

test('an empty replacement path cannot clear the queue or change settings', () => {
  const { put, cli, json } = fixture();
  const approved = put('approved-' + run + '.json', [row]);
  json('--queue-entries', approved);
  for (const value of ['', '   ']) {
    const result = cli('--queue-clear', '--queue-entries', value, '--set', 'standupDays=mon');
    assert.equal(result.status, 2);
    assert.deepEqual(json('--format-pending'), row);
    assert.deepEqual(json('--settings'), {});
  }
  assert.equal(json('--queue-clear').pendingCount, 0);
});

test('manual migration counts the source template while preserving both rows', () => {
  const { put, json, dir } = fixture();
  const entry = { ...row, date: '2025-01-01' };
  const html = page(entry, { ...entry, repo: 'web' });
  const block = /<script[^>]*id="worklog-data">[\s\S]*?<\/script>/.exec(html)[0];
  const build = text => json('--rebuild-page', put('page-old-' + run + '.html', text),
    '--out', path.join(dir, 'page-new-' + run + '.html'));
  const legacy = build(html.replace('worklog-template" content="14"', 'worklog-template" content="12"'));
  assert.equal(legacy.shownEntries, 1);
  assert.equal(build(block).shownEntries, legacy.shownEntries);
  for (const version of [12, 13, 14]) {
    const manual = build('<meta name="worklog-template" content="' + version + '">\n' + block);
    assert.equal(manual.fromVersion, String(version));
    assert.equal(manual.shownEntries, version === 12 ? 1 : 2);
    assert.equal(manual.entries, 2);
    assert.equal(manual.pageCheck, legacy.pageCheck);
  }
  const instructions = fs.readFileSync(new URL('../skills/today/migration.md', import.meta.url), 'utf8');
  assert.match(instructions, /copy the original `worklog-template` meta tag/i);
});

test('printed Bash commands keep literal path characters and file tools get the original path', () => {
  const { dir } = fixture();
  const data = path.join(dir, 'Team $Cash');
  const call = (...args) => execFileSync(process.execPath, [script, '--data-dir', data, ...args], { encoding: 'utf8' });
  call('--set', 'recordSessionTime=true');
  const doc = call('--doc', 'settings');
  const plain = data.split(path.sep).join('/');
  assert.ok(doc.includes('--data-dir "' + plain.replace('$Cash', '\\$Cash') + '"'));
  assert.ok(doc.includes('to save `' + plain + '/settings-<run>.json`'));
  if (process.platform !== 'win32') {
    const command = doc.split('`').find(s => s.startsWith('node ') && s.endsWith(' --settings'));
    const result = execFileSync('/bin/bash', ['-c', command], {
      env: { HOME: dir, PATH: process.env.PATH, Cash: 'demo' }, encoding: 'utf8'
    });
    assert.equal(JSON.parse(result).recordSessionTime, true);
  }
});

test('an explicit blank project cannot return a cross-project standup', () => {
  const { put, cli, json } = fixture();
  const args = ['--standup', put('standup-page-' + run + '.html', page(row, { ...row, repo: 'web' })), '--date', '2026-12-14'];
  for (const blank of ['', '   ']) {
    const result = cli(...args, '--project', blank);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
  }
  assert.equal(json(...args).entries.length, 2);
  assert.deepEqual(json(...args, '--project', ' api ').entries.map(e => e.project), ['api']);
});

test('a page line must also fit a queue snapshot before approval or replacement', () => {
  const { put, cli, json } = fixture();
  const name = 'approved-' + run + '.json';
  json('--queue-entries', put(name, [row]));
  const text = '&'.repeat(1200);
  const file = put(name, [{ ...row, problem: text, fix: text, why: text }]);
  for (const args of [['--format-entries', file], ['--queue-clear', '--queue-entries', file, '--set', 'standupDays=mon']]) {
    const result = cli(...args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /shorten/i);
    assert.equal(result.stdout, '');
  }
  assert.deepEqual(json('--settings'), {});
  assert.deepEqual(json('--format-pending', '--snapshot', run).lines, [pageLine(row)]);
  const smaller = { ...row, problem: text, fix: text };
  put(name, [smaller]);
  assert.deepEqual(json('--format-entries', file), smaller);
  assert.equal(json('--queue-clear', '--queue-entries', file).pendingCount, 1);
  assert.deepEqual(json('--format-pending', '--snapshot', run).lines, [pageLine(smaller)]);
});

/* ---- 1.5.3: a page the artifact server keeps inside its own document ---- */
test('an upgrade of a page the artifact server wraps verifies whole after publishing, and nothing else added passes', () => {
  const { put, json, cli, dir } = fixture();
  // Byte for byte as the server served a Work Log on 2026-12-14: its own document, with the published page inside.
  const head = '<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1"><style>:root{color-scheme:light}body{margin:0;padding:0;font:14px -apple-system,BlinkMacSystemFont,sans-serif;background:#fff;color:#000}img{max-width:100%}[hidden]:not([hidden=until-found i]){display:none!important}</style></head><body>\n';
  const wrap = html => head + html + '\n</body></html>';
  const old = put('page-old-' + run + '.html', wrap(page(row).replace('worklog-template" content="14"', 'worklog-template" content="12"')));
  const rebuilt = json('--rebuild-page', old, '--out', path.join(dir, 'page-new-' + run + '.html'));
  assert.equal(rebuilt.fromVersion, '12');
  const built = fs.readFileSync(path.join(dir, 'page-new-' + run + '.html'), 'utf8');
  put('page-old-' + run + '.html', wrap(built));
  assert.deepEqual(json('--same-page', old), { ok: true, same: true, fullPage: true, serverWrapper: true, lines: 1 });
  put('page-old-' + run + '.html', wrap(built.replace('</h1>', ' </h1>')));
  const changed = cli('--same-page', old);
  assert.equal(changed.status, 2);
  assert.match(changed.stderr, /The published template or rendering code differs/);
});

/* ---- 1.6.3: the last row of the same work is picked as the page picks it, before redaction ---- */
// Rows as a person or an earlier version wrote them: not cleaned and not redacted, unlike those of page().
const rawPage = (...rows) => template.replace(marker, () => [...rows.map(r => JSON.stringify(r)), marker].join('\n'));
const onPage = html => {
  const logic = template.slice(template.indexOf('/* page-logic:begin'), template.indexOf('/* page-logic:end */'));
  return new Function('document', logic + '\nreturn ALL;')({
    getElementById: () => ({ textContent: /id="worklog-data">([\s\S]*?)<\/script>/.exec(html)[1] })
  });
};
const fixes = list => list.map(e => e.fix);
const old = { date: '2026-12-10', repo: 'A', title: 'Rotate password=Fake909', fix: 'WITHDRAWN' }, corrected = { ...old, fix: 'OK' };
const longName = 'b'.repeat(81);
for (const [name, rows] of [
  ['a title that redaction changes', [old, corrected]],
  ['a padded entryId', [{ ...old, entryId: run + '-1' }, { ...corrected, entryId: ' ' + run + '-1 ' }]],
  ['an entryId that is not valid', [{ ...old, title: 'Plain' }, { ...corrected, title: 'Plain', entryId: 'mine' }]],
  ['a repository name over 80 characters', [{ ...old, ticket: 'AB-1' }, { ...corrected, ticket: 'AB-1', repo: longName }]],
]) {
  test('a correction replaces the earlier row on the page, in the standup and after a rebuild: ' + name, () => {
    const html = rawPage(...rows), r = rebuildPage(html, template);
    assert.deepEqual(fixes(onPage(html)), ['OK']);
    assert.deepEqual(fixes(standupFrom(html, '2026-12-11').entries), ['OK']);
    assert.deepEqual(fixes(onPage(r.html)), ['OK']);
    assert.doesNotMatch(r.html, /WITHDRAWN/);
    assert.deepEqual([r.shown, r.entries, r.superseded.length, r.unreadable.length, r.linesIn], [1, 1, 1, 0, 2]);
    // The row taken out is still named to the person.
    assert.equal(r.details.find(d => d.line === r.superseded[0]).date, old.date);
    const again = rebuildPage(r.html, template);
    assert.deepEqual([again.superseded, again.redacted, again.changed], [[], [], []]);
    assert.equal(again.html, r.html);
  });
}
test('two different titles that redaction makes the same stay two entries', () => {
  const html = rawPage(old, { ...corrected, title: 'Rotate password=Fake908' });
  for (const shown of [onPage(html), standupFrom(html, '2026-12-11').entries, onPage(rebuildPage(html, template).html)]) {
    assert.deepEqual(fixes(shown), ['WITHDRAWN', 'OK']);
  }
});
test('a correction that cannot be read does not bring the earlier text back', () => {
  const ticket = 'AB-' + '1'.repeat(60);
  const html = rawPage({ ...old, ticket }, { ...row, date: old.date }, { ...corrected, ticket });
  assert.deepEqual(fixes(onPage(html)), ['OK', '']);
  const s = standupFrom(html, '2026-12-11'), r = rebuildPage(html, template);
  assert.deepEqual([s.entries.map(e => e.title), s.unreadableLines], [[row.title], 1]);
  assert.doesNotMatch(r.html, /WITHDRAWN/);
  assert.match(r.html, /# UNREADABLE LINE KEPT FROM THE OLD PAGE: .*"fix":"OK"/);
  assert.deepEqual([r.entries, r.unreadable.length, r.superseded.length, r.linesIn], [1, 1, 1, 3]);
  assert.equal(rebuildPage(r.html, template).html, r.html);
});
test('a row the page skips replaces nothing', () => {
  for (const bad of [{ type: { toString: 1 } }, { entryId: { toString: 1 } }, { date: '2026-02-30' }]) {
    const html = rawPage({ ...old, ticket: 'AB-1' }, { ...corrected, ticket: 'AB-1', ...bad });
    const r = rebuildPage(html, template);
    assert.deepEqual(fixes(onPage(html)), ['WITHDRAWN']);
    assert.deepEqual(fixes(standupFrom(html, '2026-12-11').entries), ['WITHDRAWN']);
    assert.deepEqual([fixes(onPage(r.html)), r.shown, r.unreadable.length], [['WITHDRAWN'], 1, 1]);
  }
});
test('a long repository name on the page is shortened and reported, and refused in a new entry', () => {
  const { put, cli } = fixture();
  const other = longName.slice(0, 80) + 'c';
  const r = rebuildPage(rawPage({ ...old, ticket: '#1', repo: longName }, { ...corrected, ticket: '#1', repo: other }), template);
  const names = onPage(r.html).map(e => e.repo);
  assert.equal(new Set(names).size, 2);
  assert.ok(names.every(n => n.length === 80));
  assert.equal(r.changed.length, 2);
  assert.equal(cli('--format-entries', put('approved-' + run + '.json', [{ ...row, repo: longName }])).status, 2);
});
/* ---- finding 2 of the 1.6.2 review: the page trims a project name only, so "A  B" and "A B" are two ---- */
test('names that differ only in inner spaces stay two projects, as on the page, through two rebuilds', () => {
  const spaced = (repo, fix) => ({ ...old, ticket: '#1', repo, fix });
  const html = rawPage(spaced('A  B', 'first'), spaced('A B', 'second'), spaced('A  B', 'third'));
  const r = rebuildPage(html, template), again = rebuildPage(r.html, template);
  const live = fixes(onPage(html));
  assert.deepEqual(live, ['third', 'second']);
  assert.deepEqual([fixes(onPage(r.html)), fixes(onPage(again.html))], [live, live]);
  assert.deepEqual([r.entries, r.superseded.length, r.linesIn, again.entries], [2, 1, 3, 2]);
  assert.deepEqual(fixes(standupFrom(html, '2026-12-11').entries).sort(), ['second', 'third']);
});
test('a project asked for by one spelling gets none of the work filed under the other', () => {
  const html = rawPage({ ...old, repo: 'A  B', ticket: '#1', fix: 'PRIVATE' }, { ...old, repo: 'A B', ticket: '#2', fix: 'OK' });
  for (const h of [html, rebuildPage(html, template).html]) {
    assert.deepEqual(fixes(standupFrom(h, '2026-12-11', 'A B').entries), ['OK']);
    assert.deepEqual(fixes(standupFrom(h, '2026-12-11', 'A  B').entries), ['PRIVATE']);
  }
});
test('an entry keeps the inner spaces of its project name, so the queue keeps the two apart', () => {
  const two = cleanEntry({ ...row, ticket: '#1', repo: ' A  B ' }), one = cleanEntry({ ...row, ticket: '#1', repo: 'A B' });
  assert.equal(two.repo, 'A  B');
  assert.notEqual(entryKey(two), entryKey(one));
  assert.match(pageLine({ ...row, repo: 'A\tB' }), /"repo":"A B"/);
  const { put, cli, json } = fixture();
  assert.equal(json('--queue-entries', put('approved-' + run + '.json', [two, one])).pendingCount, 2);
  assert.deepEqual(cli('--format-pending').stdout.trim().split('\n').map((l) => JSON.parse(l).repo).sort(), ['A  B', 'A B']);
});

/* ---- finding 14 of the 1.6.2 review: a failed queue keeps the reviewed entries ---- */
const keptOf = (dir, id = run) => path.join(dir, 'unqueued-' + id + '.json');
const dayOld = (file) => { const t = new Date(Date.now() - 25 * 60 * 60 * 1000); fs.utimesSync(file, t, t); };
const secretRow = { ...row, title: 'Rotate password=Fake909 for the API' };
test('a queue that cannot be written keeps the entries, secrets hidden, past the cleanup a day later', () => {
  const { dir, put, cli, json } = fixture();
  const approved = put('approved-' + run + '.json', [secretRow]);
  fs.mkdirSync(path.join(dir, 'pending.jsonl'));          // a queue that cannot be read or written
  const failed = cli('--queue-entries', approved);
  assert.equal(failed.status, 2);
  assert.ok(failed.stderr.includes(keptOf(dir)), failed.stderr);
  assert.doesNotMatch(failed.stderr, /Fake909/);
  const kept = fs.readFileSync(keptOf(dir), 'utf8');
  assert.doesNotMatch(kept, /Fake909/);
  assert.match(kept, /Rotate password=\[redacted\]/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(keptOf(dir)).mode & 0o077, 0);
  // The queue is repaired. A day later any command removes the working files of that run, and keeps the copy.
  fs.rmdirSync(path.join(dir, 'pending.jsonl'));
  dayOld(approved); dayOld(keptOf(dir));
  assert.equal(cli('--settings').status, 0);
  assert.ok(!fs.existsSync(approved));
  assert.ok(fs.existsSync(keptOf(dir)));
  // Queued later from the copy: the same line as a direct queue, and the copy is gone.
  const later = json('--queue-entries', keptOf(dir));
  assert.equal(later.pendingCount, 1);
  assert.equal(later.redactedEntries, undefined);
  assert.ok(!fs.existsSync(keptOf(dir)));
  const direct = fixture();
  direct.json('--queue-entries', direct.put('approved-' + run + '.json', [secretRow]));
  assert.equal(fs.readFileSync(path.join(dir, 'pending.jsonl'), 'utf8'), fs.readFileSync(path.join(direct.dir, 'pending.jsonl'), 'utf8'));
});
test('a queue that works, or a file that is refused, leaves no kept copy', () => {
  const { dir, put, cli, json } = fixture();
  json('--queue-entries', put('approved-' + run + '.json', [row]));
  assert.ok(!fs.existsSync(keptOf(dir)));
  const bad = cli('--queue-entries', put('approved-' + run + '.json', '[{"date":"not-a-date","title":"x"}]'));
  assert.equal(bad.status, 2);
  assert.ok(!fs.existsSync(keptOf(dir)));
  assert.doesNotMatch(bad.stderr, /unqueued-/);
});
test('a kept copy is queued only under its own name', () => {
  const { dir, put, cli } = fixture();
  for (const name of ['unqueued.json', 'unqueued-' + run + '.txt', 'unqueued-XYZ.json']) {
    const r = cli('--queue-entries', put(name, [row]));
    assert.equal(r.status, 2, name);
    assert.ok(!fs.existsSync(path.join(dir, 'pending.jsonl')), name);
  }
});

/* ---- the line that says a newer release is out ---- */
// The hook's own command, on a copy where Claude Code installs it. The download is replaced, and each one is counted.
function updateFixture(where = 'plugins/cache/kushtrimhyseni/shiplog/1.9.0') {
  const { dir, put } = fixture();
  const plugin = path.join(dir, ...where.split('/')), data = path.join(dir, 'data');
  for (const name of ['scripts', 'hooks']) fs.cpSync(new URL('../' + name, import.meta.url), path.join(plugin, name), { recursive: true });
  fs.mkdirSync(path.join(plugin, '.claude-plugin'));
  fs.writeFileSync(path.join(plugin, '.claude-plugin/plugin.json'), '{"version":"1.9.0"}');
  const hooks = JSON.parse(fs.readFileSync(path.join(plugin, 'hooks/hooks.json'), 'utf8')).hooks.SessionStart;
  const command = hooks[0].hooks[0].command.replace('${CLAUDE_PLUGIN_ROOT}', () => plugin).replace('${CLAUDE_PLUGIN_DATA}', () => data);
  const asked = path.join(dir, 'asked');
  const start = (reply, env = {}) => {
    const stub = put('stub.cjs', `globalThis.fetch = async () => { require('node:fs').appendFileSync(${JSON.stringify(asked)}, 'x'); ${reply} };`);
    const clean = { ...process.env, ...env, NODE_OPTIONS: '--require ' + JSON.stringify(stub) };
    for (const name of ['SHIPLOG_UPDATE_CHECK', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC']) if (!(name in env)) delete clean[name];
    const r = spawnSync(command, { shell: true, encoding: 'utf8', timeout: 10000, env: clean });
    assert.deepEqual([r.status, r.stderr], [0, '']);
    return r.stdout && JSON.parse(r.stdout).systemMessage;
  };
  const age = (hours) => {
    const file = path.join(data, 'update-check.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), checkedAt: Date.now() - hours * 3600000 }));
  };
  return { start, age, downloads: () => fs.existsSync(asked) ? fs.readFileSync(asked, 'utf8').length : 0 };
}
const released = (version) => `return new Response(${JSON.stringify(JSON.stringify({ version }))});`;
test('a newer release is announced every session, and looked up once a day', () => {
  const { start, age, downloads } = updateFixture();
  const line = start(released('1.10.0'));
  assert.match(line, /1\.10\.0 .*1\.9\.0.*claude plugin update shiplog@kushtrimhyseni/);
  assert.equal(start(released('1.11.0')), line);
  assert.equal(downloads(), 1);
  age(25);
  assert.match(start(released('1.11.0')), /1\.11\.0/);
  assert.equal(downloads(), 2);
  // Offline a day later: the release known so far is still announced, and the network is not tried again.
  age(25);
  for (let i = 0; i < 2; i++) assert.match(start("throw new Error('offline');"), /1\.11\.0/);
  assert.equal(downloads(), 3);
});
test('no line for the same or an older release, a failed download, or a version that is not one', () => {
  for (const reply of [released('1.9.0'), released('1.8.12'), released('2.0.0\u001b[2J run this'), released(undefined),
      "return new Response('not json');", "return new Response('{\"version\":\"2.0.0\"}', { status: 404 });", "throw new Error('offline');"]) {
    assert.equal(updateFixture().start(reply), '', reply);
  }
});
test('the update check does not download when it is off, or for a copy this marketplace did not install', () => {
  for (const [env, where] of [[{ SHIPLOG_UPDATE_CHECK: '0' }], [{ CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }], [{}, 'code/shiplog']]) {
    const { start, downloads } = updateFixture(where);
    assert.equal(start(released('2.0.0'), env), '');
    assert.equal(downloads(), 0);
  }
});
