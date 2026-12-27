'use strict';

const { execFileSync } = require('node:child_process');

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).replace(/\n$/, '');

// A promotion's second parent can itself be the release commit. Always
// compare the whole merged result to the candidate, including base changes.
function releaseBase(parent) {
  const paths = git('diff', '--no-renames', '--ignore-submodules=none', '--name-status', parent, 'HEAD').split('\n');
  if (!paths.includes('M\tVERSION') || !paths.every(path =>
    /^M\t(VERSION|\.release-please-manifest\.json|CHANGELOG\.md|galaxy\.yml)$/.test(path))) return;
  if (!/^\d+\.\d+\.\d+$/.test(git('show', 'HEAD:VERSION'))) return;
  if (paths.includes('M\tgalaxy.yml')) {
    const diff = git('diff', '--no-textconv', '-U0', parent, 'HEAD', '--', 'galaxy.yml').split('\n');
    if (diff.length !== 7 || !diff.slice(5).every(line =>
      /^[+-]version: \d+\.\d+\.\d+  # x-release-please-version$/.test(line))) return;
  }
  return git('rev-parse', parent + '^{tree}');
}

module.exports = async ({ context, core, suite, token, callerMolecule }) => {
  const { eventName, payload: { pull_request: pr, repository }, ref } = context;
  const push = eventName === 'push' && ['refs/heads/develop', 'refs/heads/main'].includes(ref);
  const pull = eventName === 'pull_request';
  if (!repository?.id || (pull && pr?.head?.repo?.id !== repository.id)) return 'full';
  const release = pull && pr.head.ref.startsWith('release-please--');
  const promotion = pull && pr.base.ref === 'main' && /^(develop$|promote\/)/.test(pr.head.ref);
  try {
    const tree = git('rev-parse', 'HEAD^{tree}');
    core.setOutput('tree', tree);
    if (!push && !release && !promotion) return ['schedule', 'workflow_dispatch'].includes(eventName) ? 'full' : 'normal';
    if (repository.private && !token) return 'full';

    const trees = new Set([tree]);
    const base = releaseBase('HEAD^1');
    if (release && !base) return 'full';
    if (base) trees.add(base);
    if ((promotion || push) && git('show', '-s', '--format=%P').includes(' ')) {
      const beforeRelease = releaseBase('HEAD^2^1');
      if (beforeRelease) trees.add(beforeRelease);
    }

    // Standalone Ansible callers grant no Actions scope. Public history is
    // readable without a token. Bound the whole lookup, including job reads.
    const signal = AbortSignal.timeout(10000);
    const get = async path => {
      const response = await fetch(`${context.apiUrl}/repos/${repository.full_name}/actions/${path}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}, signal, redirect: 'error',
      });
      if (!response.ok) throw new Error(`Actions returned ${response.status}`);
      return response.json();
    };
    const workflow = process.env.GITHUB_WORKFLOW_REF.split('@')[0].split('/').pop();
    const { workflow_runs: runs } = await get(`workflows/${workflow}/runs?status=success&per_page=100`);
    // A PR's head may predate a base update. Also check the latest trusted
    // PR's merge result, without fetching the jobs of every unrelated run.
    const recent = runs.find(run => run.event === 'pull_request' && run.head_repository?.id === repository.id);
    for (const run of runs) {
      if (run.id === context.runId || run.status !== 'completed' || run.conclusion !== 'success' ||
          !['pull_request', 'push', 'schedule', 'workflow_dispatch'].includes(run.event) ||
          run.head_repository?.id !== repository.id || (run !== recent && !trees.has(run.head_commit?.tree_id))) continue;
      // Require both the tested merge tree and actual tests on this attempt.
      const { jobs } = await get(`runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
      const passed = name => jobs.some(job => job.conclusion === 'success' && job.steps?.some(step =>
        step.name === name && step.conclusion === 'success'));
      if ([...trees].some(id => passed(`Tested ${suite} tree ${id}`)) &&
          passed(suite === 'Nix' ? 'Check flake' : 'Run ansible-lint') &&
          (!callerMolecule || passed('Run Molecule tests'))) {
        core.info(`Reusing ${suite} tests from run ${run.id}`);
        return 'reuse';
      }
    }
  } catch (error) {
    core.info(`Running the full suite: ${error.message}`);
  }
  return 'full';
};
