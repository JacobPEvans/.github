'use strict';

const { execFileSync } = require('node:child_process');

const sha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const git = (ref, cwd) => execFileSync('git', ['rev-parse', ref], { cwd, encoding: 'utf8', timeout: 2000 }).trim();

function references(run, tested, repository) {
  const refs = run.referenced_workflows;
  if (!refs?.length || !refs.every(ref => ref.path?.split('@')[0] && sha(ref.sha))) return;
  // Local calls are files in the checked tree. External workflows must keep their resolved SHA.
  return JSON.stringify(refs.map(ref => {
    const path = ref.path.split('@')[0];
    const local = repository !== 'JacobPEvans/.github' && path.startsWith(repository + '/.github/workflows/');
    return [path, local && ref.sha === tested ? 'local' : ref.sha];
  }).sort());
}

module.exports = async ({ context, core, token, suite }) => {
  const { eventName, payload: { pull_request: pr, repository }, ref, runId } = context;
  const push = eventName === 'push' && ['refs/heads/develop', 'refs/heads/main'].includes(ref);
  const pull = eventName === 'pull_request';
  if (!repository?.id || !repository.full_name || (pull && (!pr?.head?.ref || !pr.base?.ref || pr.head.repo?.id !== repository.id))) return 'full';
  const promotion = pull && pr.base.ref === 'main' && /^(develop$|promote\/.+)/.test(pr.head.ref);
  if (!push && !promotion) return ['schedule', 'workflow_dispatch'].includes(eventName) ||
    (pull && pr.head.ref.startsWith('release-please--')) ? 'full' : 'normal';

  try {
    // Standalone Ansible callers grant no Actions scope. Only read public history there.
    if (repository.private && !token) return 'full';
    const signal = AbortSignal.timeout(10000);
    const get = async path => {
      const response = await fetch(`${context.apiUrl}/repos/${repository.full_name}/${path}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}, signal, redirect: 'error',
      });
      if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
      return response.json();
    };
    const jobsFor = async run => {
      const { jobs, total_count } = await get(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
      if (jobs.length !== total_count) throw new Error('Incomplete job list');
      return jobs;
    };
    if (!sha(context.sha) || git('HEAD') !== context.sha) return 'full';
    const tree = git('HEAD^{tree}');
    const current = await get(`actions/runs/${runId}`);
    const refs = references(current, context.sha, repository.full_name);
    if (!/^\d+$/.test(process.env.CHECK_RUN_ID) || !refs || !current.path || !current.workflow_id || current.repository?.id !== repository.id ||
        current.id !== runId || current.run_attempt !== Number(process.env.GITHUB_RUN_ATTEMPT)) return 'full';
    const revision = git('HEAD', __dirname);
    const workflow = suite === 'Ansible' ? '_ansible-changes.yml' : '_ci-gate.yml';
    const shared = current.referenced_workflows.filter(ref =>
      ref.path.split('@')[0] === 'JacobPEvans/.github/.github/workflows/' + workflow);
    if (!shared.length || shared.some(ref => ref.sha !== revision)) return 'full';

    // Bind the name to this invocation, including the caller and any outer matrix.
    const detectors = (await jobsFor(current)).filter(job =>
      job.check_run_url?.endsWith('/' + process.env.CHECK_RUN_ID));
    const [detector] = detectors;
    if (detectors.length !== 1 || detector.run_id !== runId || detector.run_attempt !== current.run_attempt ||
        !detector.name || (suite !== 'Caller' && !detector.name.endsWith(' / Detect Changes ' + context.sha))) return 'full';
    // Caller jobs run before their gate. Read the earlier run's shared detector.
    const stem = suite === 'Caller' ? 'gate / Detect Changes ' : detector.name.slice(0, -context.sha.length);
    const since = Date.now() - 86400000;
    const { workflow_runs: runs } = await get(`actions/workflows/${current.workflow_id}/runs?status=success&per_page=100`);
    for (const run of runs) {
      if (!(run.id > 0 && run.id < runId && run.run_attempt > 0 && Date.parse(run.created_at) >= since &&
          Date.parse(run.created_at) <= Date.parse(current.created_at)) ||
          run.status !== 'completed' || run.conclusion !== 'success' || run.path !== current.path || run.workflow_id !== current.workflow_id ||
          run.repository?.id !== repository.id || run.head_repository?.id !== repository.id ||
          !['pull_request', 'push'].includes(run.event) || !sha(run.head_sha) ||
          run.head_commit?.id !== run.head_sha || run.head_commit.tree_id !== tree) continue;

      const jobs = await jobsFor(run);
      let tested = run.head_sha;
      const succeeded = job => job.run_id === run.id && job.run_attempt === run.run_attempt &&
        job.status === 'completed' && job.conclusion === 'success';
      if (run.event === 'pull_request') {
        // Keep the independent head-tree check above. A caller can choose a job name.
        const matches = jobs.filter(job => job.name?.startsWith(stem));
        const [proof] = matches;
        if (matches.length !== 1 || !succeeded(proof)) continue;
        tested = proof.name.slice(stem.length);
        if (!sha(tested)) continue;
      }
      if (references(run, tested, repository.full_name) !== refs) continue;
      if (run.event === 'pull_request') {
        const { sha: id, parents, commit, committer } = await get(`commits/${tested}`);
        if (id !== tested || parents?.length !== 2 || !sha(parents[0].sha) || parents[1].sha !== run.head_sha ||
            committer?.login !== 'web-flow' || commit?.verification?.verified !== true ||
            commit.tree?.sha !== tree) continue;
      }
      // Cache setup and conditional jobs can pass without executing the check.
      const passed = jobs.filter(job => {
        if (!job.name || job.name.startsWith(stem) || !succeeded(job) ||
            jobs.some(other => other !== job && other.name.toLowerCase() === job.name.toLowerCase())) return false;
        const steps = job.name.endsWith(' / Ansible Lint') ? ['Run ansible-lint'] :
          job.name.endsWith(' / ansible-test integration') ? ['Run ansible-test integration --docker'] :
          job.name.endsWith(' / Caller pre-commit hooks') ? ['Run caller pre-commit hooks'] :
          job.name.endsWith(' / Caller repository tests') ? ['Run caller test command', 'Run pytest'] :
          job.name.endsWith(' / Validate') ? ['Check flake'] : null;
        return !steps || job.steps?.some(s => steps.includes(s.name) && s.conclusion === 'success');
      }).map(job => job.name);
      if (!passed.length) continue;

      const suffix = suite === 'Nix' ? ' / Detect Changes ' : ' / Detect Changes / Detect Changes ';
      if (suite === 'Caller') {
        core.setOutput('job_name', detector.name);
      } else if (stem.endsWith(suffix)) {
        const prefix = stem.slice(0, -suffix.length) + ' / ';
        if (suite === 'Nix') core.setOutput('skip_nix', passed.includes(prefix + 'Nix Validate / Validate'));
        else {
          const scenarios = JSON.parse(process.env.SCENARIOS);
          const pending = scenarios.filter(name => !passed.includes(`${prefix}Molecule (${name})`));
          if (pending.length < scenarios.length) core.setOutput('pending', pending);
          core.setOutput('skip_lint', passed.includes(prefix + 'Ansible Lint'));
        }
      }
      core.setOutput('passed_jobs', passed);
      core.info(`Matched run ${run.id}, attempt ${run.run_attempt}`);
      return 'matched';
    }
  } catch (error) {
    core.info(`Running the full suite: ${error.message}`);
  }
  return 'full';
};
