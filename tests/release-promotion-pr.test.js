'use strict';

// _release.yml calls the shared promotion workflow on every push to develop or main.

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

function releaseJob(name) {
  const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/_release.yml'), 'utf8');
  return workflow.split(new RegExp(`\\n  ${name}:\\n`))[1]?.split(/\n  [a-z-]+:\n/)[0] ?? '';
}

function promotionWorkflow() {
  return fs.readFileSync(path.join(__dirname, '../.github/workflows/_promotion-pr.yml'), 'utf8');
}

function promotionScript() {
  return promotionWorkflow().split('        run: |\n')[1].replace(/^ {10}/gm, '');
}

test('the promotion job exists', () => {
  assert.notEqual(releaseJob('promotion-pr'), '');
});

test('it runs on every push to develop or main in git-flow repositories, whatever the commit says', () => {
  const job = releaseJob('promotion-pr');
  assert.match(job, /github\.event_name == 'push'/);
  assert.match(job, /github\.event\.repository\.default_branch == 'develop'/);
  assert.match(job, /github\.ref == 'refs\/heads\/main'/);
  assert.match(job, /github\.ref == 'refs\/heads\/develop'/);
  assert.doesNotMatch(job, /head_commit/);
});

test('the promotion caller passes the release App key without token scopes', () => {
  const job = releaseJob('promotion-pr');
  assert.match(job, /uses: JacobPEvans\/\.github\/\.github\/workflows\/_promotion-pr\.yml@v1/);
  assert.match(job, /permissions: \{\}/);
  assert.match(job, /GH_ACTION_RELEASE_PLEASE_PRIVATE_KEY: \$\{\{ secrets\.GH_ACTION_RELEASE_PLEASE_PRIVATE_KEY \}\}/);
});

// Runs the promotion step with a stub gh. The compare API prints the already-filtered release line.
function runPromotion({ openPr = '', closedPr = '', releaseLine = '', branchExists = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'promotion-'));
  const log = path.join(dir, 'gh.log');
  fs.writeFileSync(path.join(dir, 'gh'), `#!/usr/bin/env bash
echo "$*" >> "${log}"
case "$1 $2" in
  "pr list") case "$*" in *"--state closed"*) printf '%s\\n' "$CLOSED_PR";; *) printf '%s\\n' "$OPEN_PR";; esac;;
  "pr create") echo https://github.com/o/r/pull/9;;
  "pr merge") [[ -z "$FAIL_MERGE" ]] || { echo 'auto-merge is not allowed' >&2; exit 1; };;
  "api repos/$GH_REPO/compare/main...develop") printf '%s\\n' "$RELEASE_LINE";;
  "api repos/$GH_REPO/git/refs/heads/"*) [[ "$BRANCH_EXISTS" == true ]];;
  "api repos/$GH_REPO/git/refs") :;;
esac
`, { mode: 0o755 });
  const script = promotionScript();
  const run = (env = {}) => execFileSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', script], {
    env: {
      PATH: `${dir}:${process.env.PATH}`,
      GH_REPO: 'o/r',
      OPEN_PR: openPr,
      CLOSED_PR: closedPr,
      RELEASE_LINE: releaseLine,
      BRANCH_EXISTS: branchExists ? 'true' : '',
      ...env,
    },
    stdio: 'pipe',
  });
  return { run, calls: () => fs.readFileSync(log, 'utf8').trim().split('\n') };
}

function compareFilter() {
  const match = promotionScript().match(/gh api "repos\/\$GH_REPO\/compare\/main\.\.\.develop" \\\n\s+--jq '([^']+)'/);
  assert.ok(match, 'compare API jq filter is present');
  return match[1];
}

function jqCompare(commits) {
  return execFileSync('jq', ['-r', compareFilter()], {
    input: JSON.stringify({ commits }),
    encoding: 'utf8',
  }).trimEnd();
}

test('the compare filter selects the newest release commit and returns its SHA and version', () => {
  const commits = [
    { sha: 'feat-sha', commit: { message: 'feat: first change' } },
    { sha: 'release-1.2.0-sha', commit: { message: 'chore(develop): release 1.2.0 (#10)' } },
    { sha: 'fix-sha', commit: { message: 'fix: follow-up' } },
    { sha: 'release-1.3.0-sha', commit: { message: 'chore(develop): release 1.3.0 (#12)' } },
    { sha: 'docs-sha', commit: { message: 'docs: update' } },
  ];
  assert.equal(jqCompare(commits), 'release-1.3.0-sha 1.3.0');
  assert.equal(jqCompare([{ sha: 'feature-sha', commit: { message: 'feat: no release' } }]), '');
  const component = { sha: 'c-sha', commit: { message: 'chore(develop): release nix-hermes 0.45.2 (#391)' } };
  assert.equal(jqCompare([component]), 'c-sha 0.45.2');
});

test('a new promotion is pinned to the newest release commit and set to auto-merge by merge commit', () => {
  const p = runPromotion({ releaseLine: 'release-1.3.0-sha 1.3.0' });
  p.run();
  const calls = p.calls();
  assert.ok(calls.includes('api repos/o/r/git/refs/heads/promote/1.3.0'));
  assert.ok(calls.includes('api repos/o/r/git/refs -f ref=refs/heads/promote/1.3.0 -f sha=release-1.3.0-sha'));
  assert.equal(
    calls.find((call) => call.startsWith('pr create')),
    'pr create --repo o/r --base main --head promote/1.3.0 --title chore(release): promote 1.3.0 to main --body Merges release 1.3.0 (release-1.3.0-sha) into main.',
  );
  assert.equal(calls.at(-1), 'pr merge https://github.com/o/r/pull/9 --repo o/r --auto --merge');
});

test('the promotion pull request title follows the repository title pattern', () => {
  const p = runPromotion({ releaseLine: 'release-1.3.0-sha 1.3.0' });
  p.run();
  const title = p.calls().find((call) => call.startsWith('pr create')).match(/--title (.+?) --body/)[1];
  assert.match(title, /^(Merge .+|(Revert ")*(build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test)(\([a-z0-9_\-]+\))?(!)?: .+)/);
});

test('an open promotion is armed when free, disarmed when held, and left alone otherwise', () => {
  for (const [openPr, merge] of [
    ['5 false false', ['pr merge 5 --repo o/r --auto --merge']],
    ['5 true true', ['pr merge 5 --repo o/r --disable-auto']],
    ['5 true false', []],
    ['5 false true', []],
  ]) {
    const p = runPromotion({ openPr });
    p.run();
    assert.deepEqual(p.calls().filter((call) => /^pr (merge|create)/.test(call)), merge, openPr);
  }
});

test('the open promotion is read with its auto-merge state and its hold', () => {
  const filter = promotionScript().match(/--json number,headRefName,autoMergeRequest,labels \\\n\s+--jq '([^']+)'/)[1];
  for (const [autoMergeRequest, labels, expected] of [
    [null, [], '5 false false'],
    [{}, [], '5 true false'],
    [null, ['human:review'], '5 false true'],
    [{}, ['human:review'], '5 true true'],
    [null, ['size/m'], '5 false false'],
  ]) {
    const input = JSON.stringify([{ number: 5, headRefName: 'promote/1.3.0', autoMergeRequest, labels: labels.map((name) => ({ name })) }]);
    assert.equal(execFileSync('jq', ['-r', filter], { input, encoding: 'utf8' }).trim(), expected);
  }
});

test('an existing promotion branch is reused', () => {
  const p = runPromotion({ releaseLine: 'release-1.3.0-sha 1.3.0', branchExists: true });
  p.run();
  const calls = p.calls();
  assert.ok(calls.includes('api repos/o/r/git/refs/heads/promote/1.3.0'));
  assert.ok(!calls.some((call) => call.startsWith('api repos/o/r/git/refs -f')));
  assert.ok(calls.some((call) => call.startsWith('pr create')));
});

test('no release commit ahead of main, or a closed promotion of it, creates no promotion', () => {
  for (const state of [{}, { releaseLine: 'release-1.3.0-sha 1.3.0', closedPr: '7' }]) {
    const p = runPromotion(state);
    p.run();
    assert.ok(!p.calls().some((call) => call.startsWith('pr create') || call.startsWith('api repos/o/r/git/refs -f')));
  }
});

test('the step fails when auto-merge cannot be set', () => {
  assert.throws(() => runPromotion({ releaseLine: 'release-1.3.0-sha 1.3.0' }).run({ FAIL_MERGE: '1' }));
  assert.throws(() => runPromotion({ openPr: '5 false false' }).run({ FAIL_MERGE: '1' }));
});

test('it never squashes', () => {
  assert.doesNotMatch(promotionWorkflow(), /--squash|--rebase/);
});

test('it does not apply a label', () => {
  assert.doesNotMatch(promotionWorkflow(), /--label/);
});
