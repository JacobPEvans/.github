'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const detect = require('../.github/scripts/ci-tested.js');

const cwd = process.cwd();
const dir = mkdtempSync(join(tmpdir(), 'ci-tested-'));
test.after(() => { process.chdir(cwd); rmSync(dir, { recursive: true, force: true }); });
process.chdir(dir);
const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test',
  '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
git('init', '-q');
writeFileSync('VERSION', '0.9.0\n');
git('add', 'VERSION');
git('commit', '-qm', 'base');
const base = git('rev-parse', 'HEAD');
writeFileSync('VERSION', '1.0.0\n');
git('add', 'VERSION');
git('commit', '-qm', 'request');
const head = git('rev-parse', 'HEAD');
git('checkout', '-q', '--detach', base);
git('merge', '-q', '--squash', head);
git('commit', '-qm', 'squash');
const tree = git('rev-parse', 'HEAD^{tree}');
assert.equal(tree, git('rev-parse', head + '^{tree}'));
Object.assign(process.env, { GITHUB_RUN_ATTEMPT: '1', CHECK_RUN_ID: '42', SCENARIOS: '["a","b"]',
  GITHUB_WORKFLOW_REF: 'owner/repo/.github/workflows/ci-gate.yml@refs/heads/develop' });

const repository = { id: 1, full_name: 'owner/repo' };
const shared = { path: 'owner/shared/.github/workflows/check.yml@v1', sha: base };
const current = { id: 10, run_attempt: 1, repository, workflow_id: 7, path: '.github/workflows/ci-gate.yml',
  created_at: new Date().toISOString(), referenced_workflows: [shared] };
const previous = { ...current, id: 9, run_attempt: 2, status: 'completed', conclusion: 'success',
  event: 'pull_request', head_repository: repository, head_sha: head, head_commit: { id: head, tree_id: tree },
  pull_requests: [{ head: { sha: head }, base: { sha: base } }] };
const job = (name, conclusion = 'success') => ({ name, conclusion, run_id: 9, run_attempt: 2 });
const lint = { ...job('ci / Ansible Lint'), steps: [job('Run ansible-lint')] };
const a = job('ci / Molecule (a)');
const b = job('ci / Molecule (b)');
const nix = { ...job('gate / Nix Validate / Validate'), steps: [job('Check flake')] };
const promotion = { event: 'pull_request', branch: 'promote/1' };
const marker = { ...job('other'), steps: [job('Tested Ansible tree ' + tree)] };
const all = [lint, a, b];

for (const [name, options, expected = {}] of [
  ['exact squash', {}, { skip_lint: true, pending: [] }],
  ['main push', { ref: 'refs/heads/main', run: { event: 'push' } }, { skip_lint: true, pending: [] }],
  ['promotion', { ...promotion, nix: true, jobs: [nix] }, { skip_nix: true }],
  ['feature push', { ref: 'refs/heads/topic', offline: true }, 'normal'],
  ['feature request', { ...promotion, branch: 'feature/x', offline: true }, 'normal'],
  ['fork request', { ...promotion, fork: true, offline: true }],
  ['current attempt changed', { current: { run_attempt: 2 } }],
  ['forged marker', { run: { head_commit: { id: head, tree_id: base } }, jobs: [lint, marker] }],
  ['shared SHA moved', { jobs: [lint, marker], run: { referenced_workflows: [{ ...shared, sha: head }] } }],
  ['missing references', { run: { referenced_workflows: [] } }],
  ['missing current SHA', { current: { referenced_workflows: [{ path: shared.path }] } }],
  ['lint only', { jobs: [lint, marker] }, { skip_lint: true }],
  ['one missing scenario', { jobs: [lint, a] }, { skip_lint: true, pending: ['b'] }],
  ['second page cannot prove b', { jobs: [a, ...Array.from({ length: 99 }, (_, i) => job('test ' + i)), b] },
    { skip_lint: false, pending: ['b'] }],
  ['another prefix or case', { jobs: [job('other / Molecule (a)'), job('ci / Molecule (B)')] }, { skip_lint: false }],
  ['skipped, cancelled, other attempt', { jobs: [{ ...lint, run_attempt: 1 }, job(a.name, 'skipped'), job(b.name, 'cancelled')] }],
  ['partial reuse does not propagate', { jobs: [job(a.name, 'skipped'), b] }, { skip_lint: false, pending: ['a'] }],
  ['cache-only lint', { jobs: [{ ...lint, steps: [job('Run ansible-lint', 'skipped')] }] }],
  ['focused or cache-only validation', { nix: true, jobs: [{ ...nix, steps: [job('Check flake', 'skipped')] }] }],
  ['release request', { ...promotion, branch: 'release-please--branches--main', offline: true }],
  ['version bump on push', { run: { head_commit: { id: head, tree_id: git('rev-parse', base + '^{tree}') } },
    jobs: [lint, { ...marker, steps: [job('Tested Ansible tree ' + git('rev-parse', base + '^{tree}'))] }] }],
  ['base moved', { run: { pull_requests: [{ head: { sha: head }, base: { sha: head } }] } }],
  ['base not ancestor', { mergeBase: head }],
  ['unknown merge', { run: { pull_requests: [] } }],
  ['other repository', { run: { repository: { id: 2 } } }],
  ['other path', { run: { path: 'other.yml' } }],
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
    const calls = t.mock.method(globalThis, 'fetch', async url => {
      if (options.timeout) throw new Error('timeout');
      if (options.status) return { ok: false, status: options.status };
      if (url.endsWith('/runs/10')) return Response.json({ ...current, ...options.current });
      if (url.includes('/workflows/')) return Response.json({ workflow_runs: options.empty ? [] : [{ ...previous, ...options.run }] });
      if (url.includes('/compare/' + base + '...' + head)) return Response.json({ merge_base_commit: { sha: options.mergeBase || base } });
      if (url.endsWith('/runs/10/attempts/1/jobs?per_page=100')) return Response.json({ jobs: [
        { id: 88, run_id: 10, run_attempt: 1, check_run_url: 'checks/42',
          name: options.nix ? 'gate / Detect Changes' : 'ci / Detect Changes / Detect Changes' },
      ] });
      const jobs = options.jobs || all;
      return Response.json({ total_count: jobs.length, jobs: jobs.slice(0, 100) });
    });
    const context = { eventName: options.event || 'push', ref: options.ref || 'refs/heads/develop', runId: 10,
      payload: { repository, pull_request: { head: { ref: options.branch, repo: options.fork ? { id: 2 } : repository }, base: { ref: 'main' } } } };
    const outputs = {};
    const core = { info() {}, setOutput(key, value) { outputs[key] = value; } };
    const mode = await detect({ context, core, suite: options.nix ? 'Nix' : 'Ansible' });
    assert.notEqual(mode, 'reuse');
    if (options.offline) assert.equal(calls.mock.callCount(), 0);
    if (expected === 'normal') return assert.equal(mode, 'normal');
    if (!Object.keys(expected).length) assert.equal(mode, 'full');
    else {
      assert.ok(calls.mock.calls.some(call => call.arguments[0].endsWith('/runs/9/attempts/2/jobs?per_page=100')));
      assert.equal(outputs.passed_jobs.length, options.jobs ? options.jobs.filter(j => j.conclusion === 'success').slice(0, 100).length : all.length);
      delete outputs.passed_jobs;
    }
    assert.deepEqual(outputs, expected);
  });
}
