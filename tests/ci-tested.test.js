'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const detect = require('../.github/scripts/ci-tested.js');

const repo = { id: 1, full_name: 'owner/repo' };
const release = { event: 'pull_request', branch: 'release-please--branches--main', bump: true };
const cases = [
  ['merged PR', {}, 'reuse'],
  ['main push', { ref: 'refs/heads/main' }, 'reuse'],
  ['metadata release', release, 'reuse'],
  ['collection version', { ...release, galaxy: true }, 'reuse'],
  ['promotion', { event: 'pull_request', branch: 'promote/1', suite: 'Nix' }, 'reuse'],
  ['promotion after release', { event: 'pull_request', branch: 'develop', bump: true, merge: true }, 'reuse'],
  ['release with code', { ...release, code: true }, 'full'],
  ['release with extra VERSION content', { ...release, invalid: true }, 'full'],
  ['release with collection edits', { ...release, galaxy: true, extra: true }, 'full'],
  ['base changed', { code: true }, 'full'],
  ['PR tested another merge tree', { differentMerge: true }, 'full'],
  ['PR tested this merge on an updated base', { olderHead: true }, 'reuse'],
  ['failed', { conclusion: 'failure' }, 'full'],
  ['cancelled', { conclusion: 'cancelled' }, 'full'],
  ['green without tests', { skipped: true }, 'full'],
  ['cache fill only', { cache: true }, 'full'],
  ['caller skipped Molecule', { callerMolecule: true }, 'full'],
  ['caller ran Molecule', { callerMolecule: true, ran: true }, 'reuse'],
  ['earlier full pass', { skipped: true, earlier: true }, 'reuse'],
  ['fork history', { source: 2 }, 'full'],
  ['fork request', { ...release, fork: true }, 'full'],
  ['manual', { event: 'workflow_dispatch' }, 'full'],
  ['scheduled', { event: 'schedule' }, 'full'],
  ['lookup error', { error: true }, 'full'],
];

for (const [name, options, expected] of cases) {
  test(`tested tree: ${name}`, async t => {
    const cwd = process.cwd();
    const dir = mkdtempSync(join(tmpdir(), 'ci-tested-'));
    t.after(() => { process.chdir(cwd); rmSync(dir, { recursive: true, force: true }); });
    process.chdir(dir);
    const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test',
      '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    git('init', '-q');
    function commit(version, galaxy, code) {
      for (const file of ['VERSION', 'CHANGELOG.md', '.release-please-manifest.json']) writeFileSync(file, `${version}.0.0\n`);
      if (version === '2' && options.invalid) writeFileSync('VERSION', '2.0.0\nextra\n');
      writeFileSync('galaxy.yml', `version: ${galaxy}.0.0  # x-release-please-version\n${version === '2' && options.extra ? 'extra: true\n' : ''}`);
      writeFileSync('code', code);
      git('add', '.');
      git('commit', '-q', '--allow-empty', '-m', 'test: fixture');
      return git('rev-parse', 'HEAD^{tree}');
    }
    if (options.merge) commit('1', '1', 'old main');
    const tree = commit('1', '1', 'original');
    const head = commit(options.bump ? '2' : '1', options.galaxy ? '2' : '1', options.code ? 'change' : 'original');
    if (options.merge) {
      const develop = git('rev-parse', 'HEAD');
      git('checkout', '-q', '--detach', 'HEAD~2');
      git('merge', '-q', '--no-ff', '-m', 'test: promote', develop);
    }
    const suite = options.suite || 'Ansible';
    const previous = {
      id: 9, run_attempt: 2, status: 'completed', conclusion: options.conclusion || 'success',
      event: 'pull_request', head_repository: { id: options.source || 1 }, head_commit: { tree_id: options.olderHead ? 'other' : tree },
    };
    process.env.GITHUB_WORKFLOW_REF = 'owner/repo/.github/workflows/ci-gate.yml@refs/heads/main';
    const requests = t.mock.method(globalThis, 'fetch', async url => {
      if (options.error) return { ok: false, status: 403 };
      if (url.endsWith('/workflows/ci-gate.yml/runs?status=success&per_page=100')) {
        return Response.json({ workflow_runs: options.earlier ? [previous, { ...previous, id: 8 }] : [previous] });
      }
      const step = {
        name: `Tested ${suite} tree ${options.differentMerge ? 'other' : tree}`,
        conclusion: options.skipped && url.includes('/9/') ? 'skipped' : 'success',
      };
      const check = { name: suite === 'Nix' ? 'Check flake' : 'Run ansible-lint', conclusion: options.cache ? 'skipped' : 'success' };
      const molecule = { name: 'Run Molecule tests', conclusion: options.ran ? 'success' : 'skipped' };
      return Response.json({ jobs: [{ conclusion: 'success', steps: [step, check, molecule] }] });
    });
    const context = {
      eventName: options.event || 'push', ref: options.ref || 'refs/heads/develop', runId: 10,
      payload: { repository: repo, pull_request: { head: { ref: options.branch, repo: options.fork ? { id: 2 } : repo }, base: { ref: 'main' } } },
    };
    const outputs = {};
    const core = { info() {}, setOutput(key, value) { outputs[key] = value; } };
    assert.equal(await detect({ context, core, suite, callerMolecule: options.callerMolecule }), expected);
    if (!options.fork) assert.equal(outputs.tree, head);
    if (options.fork || ['schedule', 'workflow_dispatch'].includes(options.event)) assert.equal(requests.mock.callCount(), 0);
    if (expected === 'reuse') assert.match(requests.mock.calls.at(-1).arguments[0], /\/attempts\/2\/jobs\?/);
  });
}
