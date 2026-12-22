// Exercise exactly the published installation path in an empty Claude profile.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shiplog-install-'));
const source = path.join(tmp, 'marketplace');
const config = path.join(tmp, '.claude');
const root = fileURLToPath(new URL('../', import.meta.url));
const env = { HOME: tmp, PATH: process.env.PATH, CLAUDE_CONFIG_DIR: config,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' };
const run = (exe, args) => execFileSync(exe, args, { cwd: tmp, env, timeout: 60000, encoding: 'utf8' }).trim();
const plugin = (...args) => JSON.parse(run('claude', ['plugin', ...args, '--json']));
try {
  fs.mkdirSync(source);
  for (const name of ['.claude-plugin','skills','scripts','hooks','templates','icon.png','README.md','PRIVACY.md','LICENSE']) {
    fs.cpSync(path.join(root, name), path.join(source, name), { recursive: true });
  }
  const manifest = path.join(source, '.claude-plugin', 'plugin.json');
  const { version, icon } = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  // Validate the same distribution we install, excluding local project instructions.
  const check = plugin('validate', manifest, '--profile', 'directory', '--strict');
  assert.equal(check.success, true);
  assert.deepEqual(check.provides.skills.sort(), ['shiplog:note','shiplog:standup','shiplog:today','shiplog:watch']);
  assert.deepEqual(check.provides.monitors.map(m => m.name), ['watch']);
  for (const key of ['commands','agents','mcpServers']) assert.deepEqual(check.provides[key], []);
  assert.ok(plugin('validate', path.join(source, '.claude-plugin', 'marketplace.json'), '--strict').success);
  plugin('marketplace', 'add', source);
  plugin('install', 'shiplog@kushtrimhyseni');
  const cached = path.join(config, 'plugins/cache/kushtrimhyseni/shiplog', version);
  assert.ok(fs.statSync(path.join(cached, icon)).isFile());
  for (const name of ['note','today','standup','watch']) {
    const dir = path.join(cached, 'skills', name);
    const skill = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
    assert.match(skill, /^disable-model-invocation: true$/m);
    assert.match(skill, /^allowed-tools: Bash\(node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/digest\.mjs" \*\)$/m);
    // The steps a skill prints with --doc, and the ones those steps print, come out of the installed copy with its own folder written in.
    const follow = (steps) => {
      for (const [, doc] of steps.matchAll(/--doc ([\w-]+)/g)) {
        const text = run(process.execPath, [path.join(cached, 'scripts/digest.mjs'), '--data-dir', path.join(tmp, 'private data'), '--doc', doc]);
        assert.doesNotMatch(text, /\$\{CLAUDE_/);
        assert.ok(text.includes('node "' + cached.split(path.sep).join('/') + '/scripts/digest.mjs"'), doc);
        follow(text);
      }
    };
    follow(skill);
  }
  const digest = (...args) => run(process.execPath, [path.join(cached, 'scripts/digest.mjs'), ...args]);
  // The installed script reports the template it bundles, whatever its number.
  assert.equal(digest('--template-version'), /<meta name="worklog-template" content="(\d+)">/.exec(fs.readFileSync(path.join(root, 'templates/work-log.html'), 'utf8'))[1]);
  // The one monitor starts with /shiplog:watch only, and its command is one the installed script takes.
  const { monitors } = JSON.parse(fs.readFileSync(path.join(cached, '.claude-plugin/plugin.json'), 'utf8')).experimental;
  assert.deepEqual(monitors.map(m => m.when), ['on-skill-invoke:shiplog:watch']);
  assert.ok(monitors[0].command.endsWith('--watch-monitor') && digest('--help').includes('--watch-monitor'));
  const data = path.join(tmp, 'private data');
  const { run: id } = JSON.parse(digest('--data-dir', data, '--run-id'));
  const setting = String.raw`ticketPattern=(?:^|/)(T\d{4,})`;
  assert.equal(JSON.parse(digest('--data-dir', data, '--set', setting)).config.ticketPattern, setting.slice(14));
  const file = path.join(data, 'approved-' + id + '.json');
  fs.writeFileSync(file, JSON.stringify([{ date:'2026-12-11', title:'Review', repo:'api', entryId:id+'-1' }]));
  assert.equal(JSON.parse(digest('--data-dir', data, '--format-entries', file)).title, 'Review');
  assert.deepEqual(JSON.parse(digest('--root', data, '--no-git')).groups, []);
  console.log('Both strict validations, local marketplace install and installed commands passed for ' + version);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
