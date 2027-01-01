'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const test = require('node:test');

const root = resolve(__dirname, '..');
const NAME = 'invented-name-7';

// The values are joined here, so this file holds no address.
const ip = (...parts) => parts.join('.');
const mac = (...parts) => parts.join(':');

function found(rule, line) {
  const toml = readFileSync(join(root, 'configs/gitleaks-push.toml'), 'utf8');
  const [regex, ...allowed] = [...toml.split(`id = "${rule}"`)[1].split('[[rules]]')[0].matchAll(/'''(.*?)'''/g)]
    .map(([, source]) => new RegExp(source.replace('(?i)', ''), source.includes('(?i)') ? 'i' : ''));
  const match = line.match(regex);
  return Boolean(match) && !allowed.some((exception) => exception.test(match[0]));
}

test('one private address or MAC address is a finding', () => {
  for (const line of [ip(10, 73, 41, 26), `"${ip(192, 168, 7, 9)}"`, `host: ${ip(172, 22, 8, 14)}`,
    `http://${ip(192, 168, 7, 9)}:3000/d`, `http://${ip(10, 73, 41, 26)}/d`, `at ${ip(10, 73, 41, 26)}.`, `${ip(10, 73, 41, 26)}/32`]) {
    assert.ok(found('private-ipv4', line), line);
  }
  for (const line of [mac('3c', '7c', '3f', '1b', 'aa', '42'), 'hw 3C-7C-3F-1B-AA-42']) assert.ok(found('mac-address', line), line);
});

test('ranges, documentation values and longer numbers are no finding', () => {
  for (const line of [`${ip(10, 0, 0, 0)}/8`, `${ip(192, 168, 0, 0)}/16`, ip(127, 0, 0, 1), ip(192, 0, 2, 44), ip(172, 32, 0, 1),
    `1.3.6.1.2.1.${ip(10, 127, 1, 1)}.4`, `v${ip(1, 10, 2, 3)}`]) {
    assert.ok(!found('private-ipv4', line), line);
  }
  for (const line of [mac('00', '00', '00', '00', '00', '00'), mac('FF', 'ff', 'ff', 'ff', 'ff', 'ff'),
    mac('00', '00', '5E', '00', '53', '11'), mac('02', '00', '00', '00', '00', '01')]) {
    assert.ok(!found('mac-address', line), line);
  }
});

// Pushes the given commits, each the content of notes.txt, with stand-ins for curl and gitleaks.
// The repository already has the first `there` commits; `remote` is the only remote of the clone.
function push(t, { commits, there = 0, message = 'test: change', file = 'notes.txt', shared = root, remote = 'git@github.com:Example/public.git', status = '200', list = `${NAME}\n`, gitleaks = '' }) {
  const dir = mkdtempSync(join(tmpdir(), 'push-scan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const sub of ['bin', 'repo', 'home/.config/gh-guard']) mkdirSync(join(dir, sub), { recursive: true });
  writeFileSync(join(dir, 'bin/curl'), `#!/bin/sh\nprintf ${status}\n`, { mode: 0o755 });
  writeFileSync(join(dir, 'bin/gitleaks'), `#!/bin/sh\n${gitleaks}\n`, { mode: 0o755 });
  if (list !== null) writeFileSync(join(dir, 'home/.config/gh-guard/identifiers.txt'), list);
  const env = {
    ...process.env, HOME: join(dir, 'home'), PATH: `${join(dir, 'bin')}:${process.env.PATH}`, SHARED_CHECKS: shared,
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    PRE_COMMIT_REMOTE_URL: 'https://github.com/example/public.git', PRE_COMMIT_TO_REF: 'work',
  };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args],
    { cwd: join(dir, 'repo'), env, stdio: 'pipe' });
  git('init', '-q', '-b', 'work');
  git('remote', 'add', 'upstream', remote);
  for (const [i, content] of commits.entries()) {
    writeFileSync(join(dir, 'repo', file), content);
    git('add', '-A');
    git('commit', '-q', '-m', message);
    if (i + 1 === there) git('update-ref', 'refs/remotes/upstream/main', 'HEAD');
  }
  git('checkout', '-q', '--orphan', 'elsewhere');
  const { status: code, stdout, stderr } = spawnSync('bash', [join(root, 'scripts/disclosure-push-scan.sh')],
    { cwd: join(dir, 'repo'), env, encoding: 'utf8' });
  return { code, output: stdout + stderr };
}

test('a listed name refuses the push, also when a later commit removes it, and is not printed', (t) => {
  const { code, output } = push(t, { commits: ['one\n', `one\nhost: ${NAME}\n`, 'one\n'] });
  assert.equal(code, 1, output);
  assert.match(output, /notes\.txt:2/);
  assert.ok(!output.includes(NAME), output);
});

test('the first commit of a repository is checked', (t) => {
  assert.equal(push(t, { commits: [`${NAME}\n`] }).code, 1);
});

test('a listed name in a commit message refuses the push', (t) => {
  const { code, output } = push(t, { commits: ['one\n'], message: `test: change\n\nseen on ${NAME}` });
  assert.equal(code, 1, output);
  assert.match(output, /message of [0-9a-f]{12}:3/);
  assert.ok(!output.includes(NAME), output);
  assert.equal(push(t, { commits: ['one\n'], message: `test: change\n\nCo-authored-by: ${NAME} <t@example.invalid>` }).code, 0);
});

test('a listed name in the name of a new file refuses the push', (t) => {
  assert.match(push(t, { commits: ['one\n'], file: `${NAME} notes.txt` }).output, /new file names of [0-9a-f]{12}:1\n/);
});

test('a names check that breaks off and ends with 0 refuses the push', (t) => {
  const shared = mkdtempSync(join(tmpdir(), 'push-shared-'));
  t.after(() => rmSync(shared, { recursive: true, force: true }));
  mkdirSync(join(shared, 'scripts'));
  writeFileSync(join(shared, 'scripts/disclosure-denylist-scan.sh'), 'exit 0\n');
  assert.equal(push(t, { commits: ['one\n'], shared }).code, 1);
});

test('a name that the repository already holds passes, another one or one from another repository does not', (t) => {
  const list = `${NAME}\nother-name-8\n`;
  assert.equal(push(t, { commits: [`${NAME}\n`, `${NAME}\n${NAME} again\n`], there: 1, list }).code, 0);
  assert.equal(push(t, { commits: [`${NAME}\n`, `${NAME}\nother-name-8\n`], there: 1, list }).code, 1);
  assert.equal(push(t, { commits: [`${NAME}\n`, `${NAME}\n${NAME} again\n`], there: 1, list, remote: 'https://github.com/example/other' }).code, 1);
});

test('a clean push passes', (t) => {
  const { code, output } = push(t, { commits: ['one\n', 'two\n'] });
  assert.equal(code, 0, output);
});

test('a repository that the public cannot see is not checked', (t) => {
  assert.equal(push(t, { commits: [`${NAME}\n`], status: '404' }).code, 0);
});

test('a list that cannot be read refuses the push and is named', (t) => {
  const { code, output } = push(t, { commits: ['one\n'], list: null });
  assert.equal(code, 1);
  assert.match(output, /cannot be read: .*identifiers\.txt/);
});

test('an error of gitleaks refuses the push although it ends with 0', (t) => {
  assert.equal(push(t, { commits: ['one\n'], gitleaks: 'echo unreadable >&2' }).code, 1);
});
