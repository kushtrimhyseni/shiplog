import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { entryKey, cleanEntry, pageLine, rebuildPage, standupFrom } from '../scripts/digest.mjs';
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
test('standup uses one range and reconciles queued corrections', () => {
  const queued = [cleanEntry(row), { ...row, date: '2026-12-13' }];
  const result = standupFrom(page(row), '2026-12-14', null, { queued });
  assert.equal(result.pending, undefined);
  const empty = standupFrom(page(), '2026-12-14', null, { queued });
  assert.equal(empty.from, '2026-12-13');
  assert.equal(empty.pending.length, 1);
  const correction = standupFrom(page(row), '2026-12-14', null, { queued: [{ ...row, fix: 'amended' }] });
  assert.equal(correction.pending[0].correction, true);
  assert.equal(correction.entries.length, 0);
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
  for (const body of ['[]', '{"recordSessionTime":"yes"}', '{"artifact":42}', '{}']) {
    const f = put('config.json', body);
    const args = body === '{}' ? ['--set','repoRoots=relative'] : [];
    assert.equal(cli('--set','standupDays=tue', ...args).status, 2);
    assert.equal(fs.readFileSync(f, 'utf8'), body);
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
test('the release skills require destination, review and recovery', () => {
  const skill = n => fs.readFileSync(new URL('../skills/'+n+'/SKILL.md',import.meta.url),'utf8');
  assert.ok(skill('today').split('\n').length <= 500);
  assert.match(skill('today'),/audience/);
  assert.doesNotMatch(skill('today')+skill('standup'), /node -e|last 150|--set 'artifact/);
  assert.match(skill('standup'),/--project /);
  assert.match(skill('standup'),/--open-work/);
  assert.match(skill('note'),/\[what you did\]/);
});

test('private temporary page transfer requires a valid source and exclusive destination', () => {
  const { dir, put, json, cli } = fixture();
  const source = path.join(root, "Claude's $download.html");
  fs.writeFileSync(source, page(row));
  const file = put('transfer-'+run+'.json', { action:'standup', path:source });
  assert.equal(json('--transfer',file).ok,true);
  assert.equal(fs.readFileSync(path.join(dir,'standup-page-'+run+'.html'),'utf8'),page(row));
  put('transfer-'+run+'.json',{action:'standup',path:script});
  assert.equal(cli('--transfer',file).status,2);
  put('page-new-'+run+'.html', template);
  put('transfer-'+run+'.json',{action:'publish',path:root});
  assert.equal(json('--transfer',file).ok,true);
  assert.equal(cli('--transfer',file).status,2);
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
  assert.equal(JSON.parse(read('.claude-plugin/plugin.json')).icon, './.claude-plugin/icon.png');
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
  const skill = read('SKILL.md');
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
