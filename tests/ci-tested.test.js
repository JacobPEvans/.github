'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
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
Object.assign(process.env, { GITHUB_RUN_ATTEMPT: '1', CHECK_RUN_ID: '42', SCENARIOS: '["a","b"]',
  GITHUB_WORKFLOW_REF: 'owner/repo/.github/workflows/ci-gate.yml@refs/heads/develop' });

const repository = { id: 1, full_name: 'owner/repo' };
const shared = { path: 'JacobPEvans/.github/.github/workflows/_ansible-changes.yml@v1', sha: revision };
const gate = { ...shared, path: shared.path.replace('_ansible-changes', '_ci-gate') };
const local = sha => ({ path: 'owner/repo/.github/workflows/_local.yml', sha });
const current = { id: 10, run_attempt: 1, repository, workflow_id: 7, path: '.github/workflows/ci-gate.yml',
  created_at: new Date().toISOString(), referenced_workflows: [shared, gate] };
const previous = { ...current, id: 9, run_attempt: 2, status: 'completed', conclusion: 'success',
  event: 'pull_request', head_repository: repository, head_sha: head, head_commit: { id: head, tree_id: tree },
  pull_requests: [] };
const tested = { sha: merge, parents: [{ sha: base }, { sha: head }], committer: { login: 'web-flow' },
  commit: { verification: { verified: true }, tree: { sha: tree } } };
const job = (name, conclusion = 'success') => ({ name, conclusion, status: 'completed', run_id: 9, run_attempt: 2 });
const lint = { ...job('ci / Ansible Lint'), steps: [job('Run ansible-lint')] };
const a = job('ci / Molecule (a)');
const b = job('ci / Molecule (b)');
const nix = { ...job('gate / Nix Validate / Validate'), steps: [job('Check flake')] };
const promotion = { event: 'pull_request', branch: 'promote/1' };
const marker = { ...job('other'), steps: [job('Tested Ansible tree ' + tree)] };
const all = [lint, a, b];

test('both shared change jobs record the event commit in the existing name', () => {
  for (const file of ['_ansible-changes.yml', '_ci-gate.yml']) {
    const yaml = readFileSync(join(cwd, '.github/workflows', file), 'utf8');
    assert.ok(yaml.includes('  changes:\n    name: Detect Changes ${{ github.sha }}\n'));
  }
});

for (const [name, options, expected = {}] of [
  ['squash after branch deletion', {}, { skip_lint: true, pending: [] }],
  ['main push', { ref: 'refs/heads/main', run: { event: 'push' }, proof: [] }, { skip_lint: true, pending: [] }],
  ['promotion', { ...promotion, nix: true, jobs: [nix] }, { skip_nix: true }],
  ['early caller uses the shared gate', { ...promotion, nix: true, caller: 'Darwin Changes', jobs: [nix] },
    { job_name: 'Darwin Changes' }],
  ['missing gate for early caller', { nix: true, caller: 'collection-ci / Detect test directories', proof: [] }],
  ['feature push', { ref: 'refs/heads/topic', offline: true }, 'normal'],
  ['feature request', { ...promotion, branch: 'feature/x', offline: true }, 'normal'],
  ['fork request', { ...promotion, fork: true, offline: true }],
  ['current attempt changed', { current: { run_attempt: 2 } }],
  ['forged marker', { run: { head_commit: { id: head, tree_id: base } }, jobs: [lint, marker] }],
  ['shared SHA moved', { run: { referenced_workflows: [{ ...shared, sha: head }, gate] } }],
  ['shared path changed', { run: { referenced_workflows: [{ ...shared, path: 'other.yml' }, gate] } }],
  ['local calls bound to equal trees', { current: { referenced_workflows: [shared, local(checkout)] },
    run: { referenced_workflows: [shared, local(merge)] } }, { skip_lint: true, pending: [] }],
  ['another local revision', { current: { referenced_workflows: [shared, local(checkout)] },
    run: { referenced_workflows: [shared, local(head)] } }],
  ['detector omitted on both runs', { run: { referenced_workflows: [gate] }, current: { referenced_workflows: [gate] } }],
  ['missing references', { run: { referenced_workflows: [] } }],
  ['missing current SHA', { current: { referenced_workflows: [{ path: shared.path }] } }],
  ['lint only', { jobs: [lint, marker] }, { skip_lint: true }],
  ['one missing scenario', { jobs: [lint, a] }, { skip_lint: true, pending: ['b'] }],
  ['partial job list', { jobs: [a, ...Array.from({ length: 99 }, (_, i) => job('test ' + i)), b] }],
  ['another prefix or case', { jobs: [job('other / Molecule (a)'), job('ci / Molecule (B)')] }, { skip_lint: false }],
  ['skipped, cancelled, other attempt', { jobs: [{ ...lint, run_attempt: 1 }, job(a.name, 'skipped'), job(b.name, 'cancelled')] }],
  ['partial reuse does not propagate', { jobs: [job(a.name, 'skipped'), b] }, { skip_lint: false, pending: ['a'] }],
  ['cache-only lint', { jobs: [{ ...lint, steps: [job('Run ansible-lint', 'skipped')] }] }],
  ['case collision', { jobs: [job('Role tests'), job('Role Tests', 'skipped')] }],
  ['integration step disabled', { jobs: [job('collection-ci / ansible-test integration')] }],
  ['no caller tests executed', { jobs: [job('collection-ci / Caller pre-commit hooks'), job('collection-ci / Caller repository tests')] }],
  ['caller tests executed', { jobs: [{ ...job('collection-ci / Caller repository tests'), steps: [job('Run pytest')] }] },
    { skip_lint: false }],
  ['focused or cache-only validation', { nix: true, jobs: [{ ...nix, steps: [job('Check flake', 'skipped')] }] }],
  ['release request', { ...promotion, branch: 'release-please--branches--main', offline: true }],
  ['version bump on push', { run: { head_commit: { id: head, tree_id: git('rev-parse', base + '^{tree}') } },
    jobs: [lint, { ...marker, steps: [job('Tested Ansible tree ' + git('rev-parse', base + '^{tree}'))] }] }],
  ['checkout differs from event', { sha: head }],
  ['prior detector missing', { proof: [] }],
  ['old marker alone', { proof: [], jobs: [lint, marker] }],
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
  ['promotion uses completed release while push runs', { ...promotion, run: { head_branch: 'release-please--branches--develop' },
    pushing: true }, { skip_lint: true, pending: [] }],
  ['other repository', { run: { repository: { id: 2 } } }],
  ['other path', { run: { path: 'other.yml' } }],
  ['other workflow', { run: { workflow_id: 8 } }],
  ['fork history', { run: { head_repository: { id: 2 } } }],
  ['failed', { run: { conclusion: 'failure' } }],
  ['older than 24 hours', { run: { created_at: new Date(Date.now() - 86401000).toISOString() } }],
  ['schedule history', { run: { event: 'schedule' } }],
  ['manual', { event: 'workflow_dispatch', offline: true }],
  ['scheduled', { event: 'schedule', offline: true }],
  ['empty answer', { empty: true }],
  ['rate limited', { status: 429 }],
  ['timeout', { timeout: true }],
]) {
  test('job history: ' + name, async t => {
    const stem = options.nix ? 'gate / Detect Changes ' : 'ci / Detect Changes / Detect Changes ';
    const proof = { ...job(stem + (options.merge || merge)), ...options.detector };
    const calls = t.mock.method(globalThis, 'fetch', async url => {
      if (options.timeout) throw new Error('timeout');
      if (options.status) return { ok: false, status: options.status };
      if (url.endsWith('/runs/10')) return Response.json({ ...current, ...options.current });
      if (url.includes('/workflows/')) {
        const runs = options.empty ? [] : [{ ...previous, ...options.run }];
        if (options.pushing) runs.unshift({ ...previous, id: 8, event: 'push', status: 'in_progress', conclusion: null });
        return Response.json({ workflow_runs: runs });
      }
      if (url.endsWith('/commits/' + merge)) return options.missing ? new Response(null, { status: 404 }) :
        Response.json({ ...tested, ...options.commit });
      if (url.endsWith('/runs/10/attempts/1/jobs?per_page=100')) return Response.json({ total_count: 1, jobs: [
        { id: 88, run_id: 10, run_attempt: 1, check_run_url: 'checks/42', name: options.caller || stem + checkout },
      ] });
      assert.ok(url.endsWith('/runs/9/attempts/2/jobs?per_page=100'), url);
      const jobs = [...(options.proof || [proof]), ...(options.jobs || all)];
      if (options.duplicate) jobs.push(job(stem + head));
      return Response.json({ total_count: jobs.length, jobs: jobs.slice(0, 100) });
    });
    const context = { sha: options.sha || checkout, eventName: options.event || 'push', ref: options.ref || 'refs/heads/develop', runId: 10,
      payload: { repository, pull_request: { head: { ref: options.branch, repo: options.fork ? { id: 2 } : repository }, base: { ref: 'main' } } } };
    const outputs = {};
    const core = { info() {}, setOutput(key, value) { outputs[key] = value; } };
    const mode = await detect({ context, core, suite: options.caller ? 'Caller' : options.nix ? 'Nix' : 'Ansible' });
    assert.notEqual(mode, 'reuse');
    if (options.offline) assert.equal(calls.mock.callCount(), 0);
    if (expected === 'normal') return assert.equal(mode, 'normal');
    if (!Object.keys(expected).length) assert.equal(mode, 'full');
    else {
      assert.ok(calls.mock.calls.some(call => call.arguments[0].endsWith('/runs/9/attempts/2/jobs?per_page=100')));
      assert.deepEqual(outputs.passed_jobs, (options.jobs || all).filter(j => j.conclusion === 'success').map(j => j.name));
      delete outputs.passed_jobs;
    }
    assert.deepEqual(outputs, expected);
  });
}
