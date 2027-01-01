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

// The rules that the installed gitleaks reports for each line, one line per file.
function findings(t, lines) {
  const dir = mkdtempSync(join(tmpdir(), 'push-rules-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  lines.forEach((line, i) => writeFileSync(join(dir, `${i}.txt`), `${line}\n`));
  const { status, stdout, stderr, error } = spawnSync('gitleaks', ['dir', '.', '--config', join(root, 'configs/gitleaks-push.toml'), '--no-banner',
    '--log-level', 'error', '--report-format', 'template', '--report-template', join(root, 'configs/gitleaks-push.tmpl'), '--report-path', '-'],
  { cwd: dir, encoding: 'utf8' });
  assert.ifError(error);
  assert.equal(stderr, '');
  assert.equal(status, stdout ? 1 : 0);
  return lines.map((_, i) => stdout.split('\n').find((row) => row.startsWith(`${i}.txt:`))?.split(' ')[1]);
}

test('one private address or MAC address is a finding', (t) => {
  const addresses = [ip(10, 73, 41, 26), `"${ip(192, 168, 7, 9)}"`, `host: ${ip(172, 22, 8, 14)}`, `http://${ip(192, 168, 7, 9)}:3000/d`,
    `http://${ip(10, 73, 41, 26)}/d`, `at ${ip(10, 73, 41, 26)}.`, `${ip(10, 73, 41, 26)}/32`, `${ip(10, 73, 41, 26)}/24`,
    `srv${ip(10, 73, 41, 26)}`, `version ${ip(10, 1, 2, 3)} on ${ip(10, 73, 41, 26)}`, `version: ${ip(192, 168, 7, 9)}`];
  const macs = [mac('3c', '7c', '3f', '1b', 'aa', '42'), `hw ${['3C', '7C', '3F', '1B', 'AA', '42'].join('-')}`, ['3c7c', '3f1b', 'aa42'].join('.')];
  assert.deepEqual(findings(t, [...addresses, ...macs]), [...addresses.map(() => 'private-ipv4'), ...macs.map(() => 'mac-address')]);
});

test('ranges, documentation values, versions and longer numbers are no finding', (t) => {
  const lines = [`${ip(10, 0, 0, 0)}/8`, `${ip(192, 168, 0, 0)}/16`, ip(127, 0, 0, 1), ip(192, 0, 2, 44), ip(172, 32, 0, 1),
    `1.3.6.1.2.1.${ip(10, 127, 1, 1)}.4`, `v${ip(1, 10, 2, 3)}`, `v${ip(10, 1, 2, 3)}`, `driver_version: "${ip(10, 1, 2, 3)}"`,
    mac('00', '00', '00', '00', '00', '00'), mac('FF', 'ff', 'ff', 'ff', 'ff', 'ff'), mac('00', '00', '5E', '00', '53', '11'),
    mac('02', '00', '00', '00', '00', '01'), ['2027', '0101', '1234'].join('.')];
  assert.deepEqual(findings(t, lines), lines.map(() => undefined));
});

// Pushes the given commits, each the content of notes.txt, with stand-ins for curl and gitleaks.
// The repository already has the first `there` commits; `remote` is the only remote of the clone.
// `refs` makes the refs to push; they then reach the check as Git's own hook gets them, not through pre-commit.
// A ref in `held` is on the remote already.
function push(t, { commits, there = 0, message = 'test: change', file = 'notes.txt', shared = root, remote = 'git@github.com:Example/public.git', status = '200', list = `${NAME}\n`, gitleaks = '', mktemp, refs, held = [], tagger = 't' }) {
  const dir = mkdtempSync(join(tmpdir(), 'push-scan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const sub of ['bin', 'repo', 'home/.config/gh-guard']) mkdirSync(join(dir, sub), { recursive: true });
  writeFileSync(join(dir, 'bin/curl'), `#!/bin/sh\nprintf ${status}\n`, { mode: 0o755 });
  writeFileSync(join(dir, 'bin/gitleaks'), `#!/bin/sh\n${gitleaks}\n`, { mode: 0o755 });
  if (mktemp) writeFileSync(join(dir, 'bin/mktemp'), `#!/bin/sh\n${mktemp}\n`, { mode: 0o755 });
  if (list !== null) writeFileSync(join(dir, 'home/.config/gh-guard/identifiers.txt'), list);
  const env = {
    ...process.env, HOME: join(dir, 'home'), PATH: `${join(dir, 'bin')}:${process.env.PATH}`, SHARED_CHECKS: shared,
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    PRE_COMMIT_REMOTE_URL: 'https://github.com/example/public.git', PRE_COMMIT_TO_REF: 'work',
  };
  const git = (...args) => execFileSync('git', ['-c', `user.name=${tagger}`, '-c', 'user.email=t@example.invalid', ...args],
    { cwd: join(dir, 'repo'), env, stdio: 'pipe' });
  git('init', '-q', '-b', 'work');
  git('remote', 'add', 'upstream', remote);
  for (const [i, content] of commits.entries()) {
    writeFileSync(join(dir, 'repo', file), content);
    git('add', '-A');
    git('commit', '-q', '-m', message);
    if (i + 1 === there) git('update-ref', 'refs/remotes/upstream/main', 'HEAD');
  }
  const pushed = refs?.(git, dir).map((ref) => `${ref} ${String(git('rev-parse', ref)).trim()} refs/x/${ref} ${(held.includes(ref) ? '1' : '0').repeat(40)}\n`).join('');
  git('checkout', '-q', '--orphan', 'elsewhere');
  if (refs) for (const name of Object.keys(env)) if (name.startsWith('PRE_COMMIT_')) delete env[name];
  const { status: code, stdout, stderr } = spawnSync('bash',
    [join(root, 'scripts/disclosure-push-scan.sh'), ...(refs ? ['origin', 'https://github.com/example/public.git'] : [])],
    { cwd: join(dir, 'repo'), env, encoding: 'utf8', input: pushed ?? '' });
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
  const { code, output } = push(t, { commits: ['one\n'], file: `${NAME} notes.txt` });
  assert.equal(code, 1, output);
  assert.match(output, /new file names of [0-9a-f]{12}:1\n/);
});

test('a listed name in the path of a finding is masked', (t) => {
  const { code, output } = push(t, { commits: [`one\n${NAME}\n`], file: `${NAME}.txt`, gitleaks: `echo ${NAME.toUpperCase()}.txt:1 rule; exit 1` });
  assert.equal(code, 1, output);
  assert.match(output, /<name>\.txt:2\n/);
  assert.match(output, /<name>\.txt:1 rule\n/);
  assert.ok(!output.toLowerCase().includes(NAME), output);
});

test('every ref of a push is checked, and a deleted one is not', (t) => {
  const branches = (content) => (git, dir) => {
    git('checkout', '-q', '-b', 'second');
    writeFileSync(join(dir, 'repo/notes.txt'), content);
    git('commit', '-qam', 'test: change');
    return ['work', 'second'];
  };
  const { code, output } = push(t, { commits: ['one\n'], refs: branches(`${NAME}\n`) });
  assert.equal(code, 1, output);
  assert.match(output, /notes\.txt:1/);
  assert.equal(push(t, { commits: ['one\n'], refs: branches('two\n') }).code, 0);
  assert.equal(push(t, { commits: [`${NAME}\n`], refs: () => [] }).code, 0);
});

test('the message of an annotated tag is checked, also behind another tag and on a commit that is there', (t) => {
  const tags = (message) => (git) => {
    git('tag', '-a', 'inner', '-m', `release\n\n${message}`);
    git('tag', '-a', 'outer', '-m', 'outer', 'inner');
    return ['outer'];
  };
  const { code, output } = push(t, { commits: ['one\n'], there: 1, refs: tags(`seen on ${NAME}`) });
  assert.equal(code, 1, output);
  assert.match(output, /message of [0-9a-f]{12}:\d+\n/);
  assert.equal(push(t, { commits: ['one\n'], there: 1, refs: tags('clean') }).code, 0);
  assert.equal(push(t, { commits: ['one\n'], there: 1, refs: tags('clean'), tagger: NAME }).code, 0);
  assert.equal(push(t, { commits: ['one\n'], there: 1, refs: tags(`\ntagger ${NAME}`), tagger: NAME }).code, 1);
});

test('the name of a new branch or lightweight tag is checked', (t) => {
  const refs = (git) => {
    git('branch', `fix/${NAME}`);
    return [`fix/${NAME}`];
  };
  const { code, output } = push(t, { commits: ['one\n'], there: 1, refs });
  assert.equal(code, 1, output);
  assert.match(output, /names of new branches and tags:1\n/);
  assert.equal(push(t, { commits: ['one\n'], there: 1, refs, held: [`fix/${NAME}`] }).code, 0);
  assert.equal(push(t, { commits: [`${NAME}\n`], there: 1, refs }).code, 0);
});

test('a listed name in a binary file refuses the push', (t) => {
  for (const content of [Buffer.from(`\0\x01\xff ${NAME} \0`, 'latin1'), Buffer.from(`host ${NAME}\n`, 'utf16le'), Buffer.from(`host ${NAME}\n`, 'utf16le').swap16()]) {
    const { code, output } = push(t, { commits: [content] });
    assert.equal(code, 1, output);
    assert.match(output, /notes\.txt:1\n/);
  }
  const bytes = (text) => Buffer.from(`\0\x01\xff${text}\xfe\n`, 'latin1');
  assert.equal(push(t, { commits: [bytes(' xq7 ')], list: 'xq7\n' }).code, 0);
  assert.equal(push(t, { commits: [bytes('on xq7 now')], list: 'xq7\n' }).code, 1);
});

test('a list of names that cannot be written refuses the push', (t) => {
  const mktemp = 'case "$*" in "") echo /nonexistent/names;; *) exec /usr/bin/mktemp "$@";; esac';
  assert.equal(push(t, { commits: [`${NAME}\n`], mktemp }).code, 1);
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

test('capitalisation counts for a `cs:` name only', (t) => {
  const again = (there, now, list) => push(t, { commits: [`${there}\n`, `${there}\n${now}\n`], there: 1, list }).code;
  assert.equal(again(NAME.toUpperCase(), NAME, `${NAME}\n`), 0);
  assert.equal(again('Invented', 'Invented', 'cs:Invented\n'), 0);
  assert.equal(again('invented', 'Invented', 'cs:Invented\n'), 1);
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
