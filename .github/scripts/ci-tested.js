'use strict';

const { execFileSync } = require('node:child_process');

const sha = value => /^[0-9a-f]{40}$/.test(value);
const git = ref => execFileSync('git', ['rev-parse', ref], { encoding: 'utf8', timeout: 2000 }).trim();

function references(run) {
  const refs = run.referenced_workflows;
  if (!refs?.length || !refs.every(ref => ref.path?.split('@')[0] && sha(ref.sha))) return;
  return JSON.stringify(refs.map(ref => [ref.path.split('@')[0], ref.sha]).sort());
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
    const jobsFor = async run =>
      (await get(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`)).jobs;
    const tree = git('HEAD^{tree}');
    const current = await get(`actions/runs/${runId}`);
    const refs = references(current);
    if (!/^\d+$/.test(process.env.CHECK_RUN_ID) || !refs || !current.path || !current.workflow_id || current.repository?.id !== repository.id ||
        current.id !== runId || current.run_attempt !== Number(process.env.GITHUB_RUN_ATTEMPT)) return 'full';

    const since = Date.now() - 86400000;
    const { workflow_runs: runs } = await get(`actions/workflows/${current.workflow_id}/runs?status=success&per_page=100`);
    for (const run of runs) {
      if (!(run.id > 0 && run.id < runId && run.run_attempt > 0 && Date.parse(run.created_at) >= since &&
          Date.parse(run.created_at) <= Date.parse(current.created_at)) ||
          run.status !== 'completed' || run.conclusion !== 'success' || run.path !== current.path ||
          run.repository?.id !== repository.id || run.head_repository?.id !== repository.id ||
          !['pull_request', 'push'].includes(run.event) || !sha(run.head_sha) ||
          run.head_commit?.id !== run.head_sha || run.head_commit.tree_id !== tree ||
          references(run) !== refs) continue;

      if (run.event === 'pull_request') {
        // A squash drops the PR head from local history. Its test merge has the
        // head tree if the unchanged base was already an ancestor of that head.
        const [request] = run.pull_requests || [];
        const base = request?.base?.sha;
        if (run.pull_requests?.length !== 1 || !sha(base) ||
            request.head?.sha !== run.head_sha || base !== git('HEAD^1')) continue;
        const comparison = await get(`compare/${base}...${run.head_sha}?per_page=1`);
        if (comparison.merge_base_commit?.sha !== base) continue;
      }

      const jobs = await jobsFor(run);
      // A cache-only job can be green without running its check. A focused
      // flake check also cannot stand in for the full validation.
      const passed = jobs.filter(job => {
        if (!job.name || job.run_id !== run.id || job.run_attempt !== run.run_attempt ||
            job.conclusion !== 'success' || jobs.some(other => other !== job && other.name === job.name)) return false;
        const step = job.name.endsWith(' / Ansible Lint') ? 'Run ansible-lint' :
          job.name.endsWith(' / Nix Validate / Validate') ? 'Check flake' : null;
        return !step || job.steps?.some(s => s.name === step && s.conclusion === 'success');
      }).map(job => job.name);
      if (!passed.length) continue;

      // Resolve the caller's actual prefix, including any outer matrix values.
      const detector = (await jobsFor(current)).find(job =>
        job.check_run_url?.endsWith('/' + process.env.CHECK_RUN_ID));
      const suffix = suite === 'Nix' ? ' / Detect Changes' : ' / Detect Changes / Detect Changes';
      if (!detector?.name || detector.run_id !== runId || detector.run_attempt !== current.run_attempt) return 'full';
      if (detector.name.endsWith(suffix)) {
        const prefix = detector.name.slice(0, -suffix.length) + ' / ';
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
