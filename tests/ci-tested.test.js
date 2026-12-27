'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const detect = require('../.github/scripts/ci-tested.js');

const cwd = process.cwd();
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const dir = mkdtempSync(join(tmpdir(), 'ci-tested-'));
test.after(() => { process.chdir(cwd); rmSync(dir, { recursive: true, force: true }); });
process.chdir(dir);
const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test',
  '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
git('init', '-q');
mkdirSync('.github/workflows', { recursive: true });
writeFileSync('.github/workflows/ci-gate.yml', `jobs:
  ci:
    uses: JacobPEvans/.github/.github/workflows/_ansible-ci.yml@v1
  roles:
    uses: JacobPEvans/.github/.github/workflows/_molecule.yml@v1
  tests:
    name: Tests
    steps: [{name: Run tests, run: ./ci-test}]
  parts:
    name: Check (\${{ matrix.part }})
    strategy:
      matrix:
        part: \${{ fromJSON(needs.ci.outputs.pending_shards || '[1,2]') }}
    steps: [{name: Run shard, run: pytest}]
`);
writeFileSync('ci-test', 'echo GITHUB_REF_SUFFIX\n');
writeFileSync('notes.md', 'GITHUB_EVENT_NAME\n');
writeFileSync('.github/workflows/other.yml', '# GITHUB_BASE_REF\n');
git('add', '.github', 'ci-test', 'notes.md');
writeFileSync('untracked', 'GITHUB_HEAD_REF\n');
writeFileSync('VERSION', '0.9.0\n');
git('add', 'VERSION');
git('commit', '-qm', 'test: set base version');
const base = git('rev-parse', 'HEAD');
writeFileSync('VERSION', '1.0.0\n');
git('add', 'VERSION');
git('commit', '-qm', 'test: update request version');
const head = git('rev-parse', 'HEAD');
git('checkout', '-q', '--detach', base);
git('merge', '-q', '--squash', head);
git('commit', '-qm', 'test: squash request');
const tree = git('rev-parse', 'HEAD^{tree}');
const checkout = git('rev-parse', 'HEAD');
const merge = git('commit-tree', tree, '-p', base, '-p', head, '-m', 'test merge');
assert.equal(tree, git('rev-parse', head + '^{tree}'));
Object.assign(process.env, { GITHUB_RUN_ATTEMPT: '1', CHECK_RUN_ID: '42', SCENARIOS: '["a","b"]' });
const workflow = readFileSync(join(cwd, '.github/workflows/_ansible-changes.yml'), 'utf8');
const detector = workflow.match(/\n  changes:\n    name: (.*)/)[1];
const label = sha => 'ci / Detect Changes / ' + detector.replace('${{ github.sha }}', sha);

const repository = { id: 1, full_name: 'owner/repo' };
const shared = { path: 'JacobPEvans/.github/.github/workflows/_ansible-changes.yml@v1', sha: revision };
const gate = { ...shared, path: shared.path.replace('_ansible-changes', '_ci-gate') };
const local = sha => ({ path: 'owner/repo/.github/workflows/_local.yml', sha });
const current = { id: 10, run_attempt: 1, repository, workflow_id: 7, path: '.github/workflows/ci-gate.yml',
  created_at: new Date().toISOString(), referenced_workflows: [shared, gate] };
const previous = { ...current, id: 9, run_attempt: 2, status: 'completed', conclusion: 'success',
  event: 'pull_request', head_branch: 'topic', head_repository: repository, head_sha: head,
  pull_requests: [] };
const tested = { sha: merge, parents: [{ sha: base }, { sha: head }], committer: { login: 'web-flow' },
  commit: { verification: { verified: true }, tree: { sha: tree } } };
const job = (name, conclusion = 'success') => ({ name, conclusion, completed_at: current.created_at, status: 'completed', run_id: 9, run_attempt: 2 });
const lint = { ...job('ci / Ansible Lint'), steps: [job('Run ansible-lint')] };
const [a, b] = ['a', 'b'].map(s => ({ ...job(`ci / Molecule (${s})`), steps: [job('Run molecule')] }));
const promotion = { event: 'pull_request', branch: 'promote/1' };
const all = [lint, a, b];
const caller = { test: 'tests', shards: 'parts' };
const check = name => ({ ...job(name), steps: [job(name.startsWith('Check') ? 'Run shard' : 'Run tests')] });

test('reuse requires every moving Git dependency to resolve to the same commit', async t => {
  const url = 'https://example.invalid/collection.git';
  git('config', 'url.' + dir + '.insteadOf', url);
  git('tag', '-a', 'v5', '-m', 'collection', base);
  git('branch', 'stable', head);
  const edit = ['requirements.yml', `collections:
  - {name: "${url}#/ansible/", type: git, version: v5}
  - {name: https://example.invalid/pinned.git, type: git, version: ${head}}
  - {name: example.registry, version: ">=2.0"}
roles:
  - {src: ${url}, scm: git, version: stable}
`];
  const digest = await history(t, { edit, ...promotion, branch: 'topic' }, 'normal');
  await history(t, { edit, digest }, { skip_lint: true, pending: [] });
  git('tag', '-f', 'v5', head);
  await history(t, { edit, digest });
  git('tag', '-f', 'v5', base);
  await history(t, { edit, digest }, { skip_lint: true, pending: [] });
  git('branch', '-f', 'stable', base);
  await history(t, { edit, digest });
  git('branch', '-D', 'stable');
  await history(t, { edit, digest, offline: true });
});

test('a release request runs in full and proves only executed checks for its own merge and promotion', async t => {
  for (const target of ['develop', 'main']) {
    const branch = 'release-please--branches--' + target;
    const merged = { merged_at: current.created_at, merge_commit_sha: checkout, base: { ref: target },
      head: { ref: branch, sha: head, repo: repository } };
    const release = { target, ref: 'refs/heads/' + target, run: { head_branch: branch }, pulls: [merged],
      jobs: [a, job(b.name, 'skipped')] };
    await history(t, { event: 'pull_request', branch, base: target, offline: true });
    await history(t, { ...release, ref: 'refs/heads/' + (target === 'main' ? 'develop' : 'main') });
    if (target === 'main') await history(t, { ...release, ...promotion });
    else await history(t, { ...release, ...promotion, head: base });
    for (const options of target === 'main' ? [release] : [release, { ...release, ...promotion }]) {
      await history(t, options, { skip_lint: false, pending: ['b'] });
      await history(t, { ...options, pulls: [] });
      for (const change of [{ merged_at: null }, { merge_commit_sha: head }, { base: { ref: 'topic' } },
        { head: { ...merged.head, sha: base } }, { head: { ...merged.head, repo: { id: 2 } } },
        { head: { ...merged.head, ref: 'topic' } }]) {
        await history(t, { ...options, pulls: [{ ...merged, ...change }] });
      }
    }
  }
});

test('declared jobs cannot share check or evidence step names even when only one ran', async t => {
  for (const [name, step] of [['Tests', 'Run tests'], ['Tests', 'Smoke'], ['Smoke', 'Run tests'],
    ['Check (2)', 'Smoke'], ['Smoke', 'Run shard'], ['Smoke', 'Run molecule'], ['ci / Ansible Lint', 'Smoke'],
    ['roles', 'Smoke'], ['Smoke', 'Run Molecule tests']]) {
    const extra = `  smoke:\n    name: ${name}\n    if: false\n    steps: [{name: ${step}, run: smoke}]\n`;
    await history(t, { caller, jobs: [check('Tests')], edit: [current.path, extra] });
  }
});

test('a computed scenario selection keeps reuse, any other computed input ends it', async t => {
  const options = { caller: { ...caller, molecule: 'roles' }, jobs: [check('Tests')] };
  for (const [input, expected] of [['full_suite', { skip_tests: true, pending_shards: [1, 2], skip_lint: false }], ['extra_env']]) {
    const extra = `  more:\n    uses: JacobPEvans/.github/.github/workflows/_molecule.yml@v1\n    with: {${input}: "\${{ github.event_name == 'push' }}"}\n`;
    await history(t, { ...options, edit: [current.path, extra] }, expected);
  }
});

test('event variables in tracked commands prevent caller and scenario reuse', async t => {
  const jobs = [check('Tests'), check('Check (1)'), a, { ...job('roles / Molecule (a)'), steps: [job('Run Molecule tests')] }];
  const options = { caller: { ...caller, molecule: 'roles' }, jobs };
  await history(t, options, { skip_tests: true, pending_shards: [2], skip_lint: false, pending: ['b'] });
  for (const suffix of ['EVENT_NAME', 'EVENT_PATH', 'REF', 'REF_NAME', 'REF_TYPE', 'HEAD_REF', 'BASE_REF']) {
    await history(t, { ...options, edit: ['ci-test', `echo "$GITHUB_${suffix}"\n`] });
  }
});

for (const [name, options, expected = {}] of [
  ['squash after branch deletion', {}, { skip_lint: true, pending: [] }],
  ['changed scenario argument invalidates a same-name pass', { priorArg: 'b', jobs: [a] }],
  ['main push', { ref: 'refs/heads/main', run: { event: 'push', head_branch: 'develop' } }, { skip_lint: true, pending: [] }],
  ['promotion', promotion, { skip_lint: true, pending: [] }],
  ['feature push', { ref: 'refs/heads/topic', offline: true }, 'normal'],
  ['feature request', { ...promotion, branch: 'feature/x', offline: true }, 'normal'],
  ['fork request', { ...promotion, fork: true, offline: true }],
  ['current attempt changed', { current: { run_attempt: 2 } }],
  ['shared SHA moved', { run: { referenced_workflows: [{ ...shared, sha: head }, gate] } }],
  ['shared path changed', { run: { referenced_workflows: [{ ...shared, path: 'other.yml' }, gate] } }],
  ['local calls bound to equal trees', { current: { referenced_workflows: [shared, local(checkout)] },
    run: { referenced_workflows: [shared, local(merge)] } }, { skip_lint: true, pending: [] }],
  ['another local revision', { current: { referenced_workflows: [shared, local(checkout)] },
    run: { referenced_workflows: [shared, local(head)] } }],
  ['detector omitted on both runs', { run: { referenced_workflows: [gate] }, current: { referenced_workflows: [gate] } }],
  ['missing references', { run: { referenced_workflows: [] } }],
  ['missing current SHA', { current: { referenced_workflows: [{ path: shared.path }] } }],
  ['exact caller name and original shard numbers', { caller, jobs: [check('Tests'), check('Check (1)')] },
    { skip_tests: true, pending_shards: [2], skip_lint: false }],
  ['a late output failure invalidates earlier skips', { caller, jobs: [check('Tests')], failOutput: 'passed_jobs' }],
  ['unrelated successes', { caller, jobs: [check('tests'), check('Other / Check (1)')] }],
  ['lint only', { jobs: [lint] }, { skip_lint: true }],
  ['one missing scenario', { jobs: [lint, a] }, { skip_lint: true, pending: ['b'] }],
  ['partial job list', { jobs: [a, ...Array.from({ length: 99 }, (_, i) => job('test ' + i)), b] }],
  ['another prefix or case', { jobs: [job('other / Molecule (a)'), job('ci / Molecule (B)')] }],
  ['skipped, cancelled, other attempt', { jobs: [{ ...lint, run_attempt: 1 }, job(a.name, 'skipped'), job(b.name, 'cancelled')] }],
  ['partial reuse does not propagate', { jobs: [job(a.name, 'skipped'), b] }, { skip_lint: false, pending: ['a'] }],
  ['cache-only lint', { jobs: [{ ...lint, steps: [job('Run ansible-lint', 'skipped')] }] }],
  ['case collision', { jobs: [lint, job('ci / Ansible lint', 'skipped')] }],
  ['version bump on push', { run: { head_commit: { id: head, tree_id: git('rev-parse', base + '^{tree}') } } }],
  ['checkout differs from event', { sha: head }],
  ['prior detector missing', { proof: [] }],
  ['wrong caller', { proof: [job('other / Detect Changes / Detect Changes ' + merge)] }],
  ['wrong attempt', { detector: { run_attempt: 1 } }],
  ['failed detector', { detector: { conclusion: 'failure' } }],
  ['unfinished detector', { detector: { status: 'in_progress' } }],
  ['ambiguous merge', { duplicate: true }],
  ['malformed SHA', { merge: merge + '/extra' }],
  ['commit unavailable', { missing: true }],
  ['wrong object', { commit: { sha: head } }],
  ['not a merge', { commit: { parents: [{ sha: head }] } }],
  ['another request head', { commit: { parents: [{ sha: head }, { sha: base }] } }],
  ['unverified merge', { commit: { commit: { ...tested.commit, verification: { verified: false } } } }],
  ['different committer', { commit: { committer: { login: 'other' } } }],
  ['base changed tested content', { commit: { commit: { ...tested.commit, tree: { sha: base } } } }],
  ['other target', { target: 'topic' }],
  ['feature push history', { run: { event: 'push' } }],
  ['tag named main', { run: { event: 'push', head_branch: 'main' }, target: 'refs/tags/main' }],
  ['other repository', { run: { repository: { id: 2 } } }],
  ['other path', { run: { path: 'other.yml' } }],
  ['other workflow', { run: { workflow_id: 8 } }],
  ['fork history', { run: { head_repository: { id: 2 } } }],
  ['failed', { run: { conclusion: 'failure' } }],
  ['older than 24 hours', { jobs: [{ ...a, completed_at: new Date(Date.now() - 86401000).toISOString() }] }],
  ['schedule history', { run: { event: 'schedule' } }],
  ['manual', { event: 'workflow_dispatch', offline: true }],
  ['scheduled', { event: 'schedule', offline: true }],
  ['empty answer', { empty: true }],
  ['rate limited', { status: 429 }],
  ['timeout', { timeout: true }],
]) {
  test('job history: ' + name, t => history(t, options, expected));
}

async function history(t, options, expected = {}) {
  if (options.edit) {
    writeFileSync(...options.edit, { flag: 'a' });
    git('add', options.edit[0]);
    git('commit', '-qm', 'test: vary checked tree');
  }
  try {
    const treeId = options.edit ? git('rev-parse', 'HEAD^{tree}') : tree;
    const push = options.run?.event === 'push';
    const sha = push ? head : options.merge || merge;
    const target = options.target || (push ? 'refs/heads/develop' : 'develop');
    const caller_tests = JSON.stringify(options.caller);
    process.env.INPUTS = JSON.stringify({ molecule_scenario_arg: 'a', caller_tests });
    const inputs = JSON.stringify({ molecule_scenario_arg: options.priorArg || 'a', caller_tests });
    const digest = options.digest || require('node:crypto').createHash('sha256').update(JSON.stringify([treeId, inputs, process.env.SCENARIOS])).digest('hex');
    const step = workflow.match(/- name: (Publish Molecule scenario selection.*)/)[1]
      .replace('${{ github.sha }}', sha).replace('${{ github.base_ref || github.ref }}', target).replace(/\$\{\{ [^}]*steps\.history\.outputs\.digest[^}]*\}\}/, digest);
    const proof = { ...job(label(sha)), ...options.detector, steps: [job(step)] };
    const calls = t.mock.method(globalThis, 'fetch', async url => {
      if (options.timeout) throw new Error('timeout');
      if (options.status) return { ok: false, status: options.status };
      if (url.endsWith('/runs/10')) return Response.json({ ...current, ...options.current });
      if (url.includes('/workflows/')) {
        const runs = options.empty ? [] : [{ ...previous, head_commit: { id: head, tree_id: treeId }, ...options.run }];
        return Response.json({ workflow_runs: runs });
      }
      if (url.endsWith('/commits/' + (options.head || checkout) + '/pulls')) return Response.json(options.pulls);
      if (url.endsWith('/commits/' + merge)) return options.missing ? new Response(null, { status: 404 }) :
        Response.json({ ...tested, commit: { ...tested.commit, tree: { sha: treeId } }, ...options.commit });
      if (url.endsWith('/runs/10/attempts/1/jobs?per_page=100')) return Response.json({ total_count: 1, jobs: [
        { id: 88, run_id: 10, run_attempt: 1, check_run_url: 'checks/42', name: label(checkout) },
      ] });
      assert.ok(url.endsWith('/runs/9/attempts/2/jobs?per_page=100'), url);
      const jobs = [...(options.proof || [proof]), ...(options.jobs || all)];
      if (options.duplicate) jobs.push(proof);
      return Response.json({ total_count: jobs.length, jobs: jobs.slice(0, 100) });
    });
    const context = { sha: options.sha || (options.edit ? git('rev-parse', 'HEAD') : checkout),
      eventName: options.event || 'push', ref: options.ref || 'refs/heads/develop', runId: 10,
      payload: { repository, pull_request: { head: { ref: options.branch, sha: options.head || checkout, repo: options.fork ? { id: 2 } : repository },
        base: { ref: options.base || 'main' } } } };
    const outputs = {};
    let failed = false;
    const core = { info() {}, setFailed() { failed = true; }, setOutput(key, value) {
      if (key === options.failOutput) throw new Error('output unavailable');
      outputs[key] = value;
    } };
    const mode = await detect({ context, core });
    if (options.failOutput) {
      assert.equal(outputs.skip_tests, true);
      return assert.equal(failed, true, 'the workflow discards all outputs only on step failure');
    }
    if (options.branch?.startsWith('release-please--')) assert.equal(outputs.digest, digest);
    assert.notEqual(mode, 'reuse');
    if (options.offline) assert.equal(calls.mock.callCount(), 0);
    if (expected === 'normal') {
      assert.equal(mode, 'normal');
      return outputs.digest;
    }
    delete outputs.digest;
    if (!Object.keys(expected).length) assert.equal(mode, 'full');
    else {
      assert.ok(calls.mock.calls.some(call => call.arguments[0].endsWith('/runs/9/attempts/2/jobs?per_page=100')));
      assert.deepEqual(outputs.passed_jobs, (options.jobs || all).filter(j => j.conclusion === 'success').map(j => j.name));
      delete outputs.passed_jobs;
    }
    assert.deepEqual(outputs, expected);
  } finally {
    if (options.edit) git('checkout', '-q', '--detach', checkout);
    t.mock.restoreAll();
  }
}
