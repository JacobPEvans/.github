'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');

const workflow = readFileSync('.github/workflows/_disclosure-gate.yml', 'utf8');
const scans = [...workflow.matchAll(/^ {8}run: '("\$RUNNER_TEMP\/gitleaks" git .+)'$/gm)].map((m) => m[1]);

// Stands in for gitleaks: reads the same git log and fails when a commit adds the planted text.
const SCANNER = `#!/usr/bin/env bash
for arg in "$@"; do case "$arg" in --log-opts=*) opts="\${arg#--log-opts=}" ;; esac; done
log="$(git log -p $opts)" || exit 1
! grep -q '^+planted$' <<<"$log"
`;

function scan(t, build) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = mkdtempSync(path.join(tmpdir(), 'gate-bin-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(path.join(bin, 'gitleaks'), SCANNER);
  chmodSync(path.join(bin, 'gitleaks'), 0o755);
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const commit = (name, text = name) => {
    writeFileSync(path.join(dir, name), `${text}\n`);
    git('add', name);
    git('commit', '-qm', `test: add ${name}`);
  };
  git('init', '-q', '-b', 'main');
  commit('base');
  const base = git('rev-parse', 'HEAD');
  git('switch', '-qc', 'work');
  build(git, commit, dir);
  const range = `${base}..${git('rev-parse', 'HEAD')}`;
  return scans.map((run) => spawnSync('bash', ['-e', '-c', run], {
    cwd: dir, env: { ...process.env, RUNNER_TEMP: bin, RANGE: range },
  }).status);
}

const add = (commit, from, to) => { for (let i = from; i <= to; i += 1) commit(`file${i}`); };

test('the range runs from the base to the head of the pull request', () => {
  assert.match(workflow, /RANGE: \$\{\{ github\.event\.pull_request\.base\.sha \|\| 'HEAD~1' \}\}\.\.\$\{\{ github\.event\.pull_request\.head\.sha \|\| 'HEAD' \}\}/);
});

for (const [name, expected, build] of [
  ['commit 31 of 35', 1, (git, commit) => { add(commit, 1, 30); commit('hidden', 'planted'); add(commit, 32, 35); }],
  ['a commit that came in by a merge', 1, (git, commit) => {
    git('switch', '-qc', 'side'); commit('hidden', 'planted');
    git('switch', '-q', 'work'); commit('own');
    git('merge', '-q', '--no-ff', '-m', 'test: merge side', 'side');
  }],
  ['a merge commit', 1, (git, commit, dir) => {
    git('switch', '-qc', 'side'); commit('other');
    git('switch', '-q', 'work'); commit('own');
    git('merge', '-q', '--no-ff', '--no-commit', 'side');
    writeFileSync(path.join(dir, 'hidden'), 'planted\n');
    git('add', 'hidden'); git('commit', '-qm', 'test: merge side');
  }],
  ['a commit without a parent', 1, (git, commit) => {
    git('switch', '-q', '--orphan', 'moved'); commit('hidden', 'planted'); commit('own');
  }],
  ['nothing', 0, (git, commit) => add(commit, 1, 2)],
]) {
  test(`planted text in ${name} ends both scans with ${expected}`, (t) => assert.deepEqual(scan(t, build), [expected, expected]));
}
