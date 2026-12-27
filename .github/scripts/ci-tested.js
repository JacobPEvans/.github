'use strict';

const { execFile, execFileSync, spawnSync } = require('node:child_process');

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

// The equal tree fixes literal caller inputs, commands and shard definitions.
// Allow only matrix indexes and the detector's own selection outputs to vary.
function fixedInputs(path, caller) {
  if (!/^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(path)) return false;
  const workflow = JSON.parse(execFileSync('yq', ['-r', '. | @json', path], { timeout: 2000 }));
  const dynamic = value => /\$\{\{|\b(?:GITHUB_|RUNNER_)/.test(JSON.stringify(value)
    .replace(/\$\{\{ (?:github\.workspace|runner\.os|hashFiles\('requirements\.yml'\)|matrix\.(?:part|shard)) \}\}/g, ''));
  if (dynamic([workflow.env, workflow.defaults])) return false;
  const checks = new Map(), shards = [], names = [], steps = [], evidence = new Set();
  const test = workflow.jobs[caller.test]?.name;
  const molecule = workflow.jobs[caller.molecule];
  if (caller.molecule && (!molecule?.uses?.startsWith('JacobPEvans/.github/.github/workflows/_molecule.yml@') ||
      (molecule.with?.scenario_discovery || 'directories') !== 'directories')) return false;
  for (const [id, job] of Object.entries(workflow.jobs)) {
    const matrix = job.strategy?.matrix;
    const gate = /^\$\{\{ github\.event_name == 'push' && '([^']+)' \|\| '([^']+)' \}\}$/.exec(job.name);
    if (!matrix) names.push(...(gate ? gate.slice(1) : [job.name || id]));
    for (const step of job.steps || []) {
      const label = (step.name || 'Run ' + (step.run || step.uses).split('\n')[0]).trim().toLowerCase();
      if (label.includes('${{') || /^(publish molecule scenario selection |run (ansible-lint|molecule|molecule tests)$)/.test(label)) return false;
      steps.push(label);
      if (step.run && step === job.steps.at(-1)) evidence.add(label);
    }
    if (!matrix && id === 'gate' && (job.uses?.endsWith('/_ci-gate.yml@v1') ||
        job.steps?.some(step => step.uses?.startsWith('re-actors/alls-green@')))) continue;
    const { scenarios, passed_jobs, full_suite, ...args } = job.with || {};
    if (job['continue-on-error'] || dynamic([job.name, args, job.steps, job.env, job.defaults, job['runs-on'], job.container, job.services]) ||
        (dynamic([scenarios]) && !/^\$\{\{ needs\.changes\.outputs\.molecule_scenarios( \|\| needs\.changes\.outputs\.molecule_discovered_scenarios)? \}\}$/.test(scenarios)) ||
        (passed_jobs && passed_jobs !== '${{ needs.changes.outputs.passed_jobs }}') ||
        job.steps?.some(step => step['continue-on-error'] || (step.if && !/^steps\.galaxy-cache\.outputs\.cache-hit [!=]= 'true'$/.test(step.if)))) return false;
    if (matrix && (job.uses || id === caller.test) || !matrix && id === caller.shards) return false;
    if (!matrix && id !== caller.test) continue;
    const step = job.steps.at(-1);
    if (!job.name || !step.name || !step.run || step.if) return false;
    if (id === caller.test) checks.set(test, step.name);
    if (!matrix) continue;
    const [[key, expression]] = Object.entries(matrix);
    const match = /^\$\{\{ fromJSON\(needs\.(?:changes|ci)\.outputs\.pending_shards \|\| '(\[\d+(?:,\d+)*\])'\) \}\}$/.exec(expression);
    if (!match || Object.keys(matrix).length !== 1 || !['part', 'shard'].includes(key)) return false;
    for (const [i, number] of JSON.parse(match[1]).entries()) {
      const name = job.name.replace('${{ matrix.' + key + ' }}', number);
      if (number !== i + 1 || name === job.name) return false;
      names.push(name);
      if (id !== caller.shards) continue;
      shards.push(name);
      checks.set(name, step.name);
    }
  }
  // Count declarations, including jobs absent from the successful attempt.
  if (names.some(name => name.includes(' / ') || name.includes('${{')) ||
      new Set(names.map(name => name.trim().toLowerCase())).size !== names.length) return false;
  for (const label of evidence) {
    if (steps.filter(name => name === label).length !== 1) return false;
  }
  return { test, molecule: molecule?.name || caller.molecule, checks, shards };
}

module.exports = async ({ context, core }) => {
  const { eventName, payload: { pull_request: pr, repository }, ref, runId } = context;
  const push = eventName === 'push' && ['refs/heads/develop', 'refs/heads/main'].includes(ref);
  const pull = eventName === 'pull_request';
  if (!repository?.id || !repository.full_name || repository.private ||
      (pull && (!pr?.head?.ref || !pr.base?.ref || pr.head.repo?.id !== repository.id))) return 'full';
  try {
    const tree = git('HEAD^{tree}');
    const { INPUTS, SCENARIOS, CHECK_RUN_ID } = process.env;
    if (!INPUTS || !SCENARIOS || !sha(context.sha) || git('HEAD') !== context.sha) return 'full';
    const req = require('node:fs').existsSync('requirements.yml') ?
      JSON.parse(execFileSync('yq', ['-r', '. | @json', 'requirements.yml'], { timeout: 2000 })) : [];
    const deps = Array.isArray(req) ? req : [...(req.collections || []), ...(req.roles || [])];
    const execFileAsync = require('node:util').promisify(execFile);
    const commits = await Promise.all(deps.map(async dep => {
      const src = dep.src || (dep.type === 'git' && dep.source) || dep.name || dep;
      if (dep.type !== 'git' && dep.scm !== 'git' && !/^(git[+@:]|https?:|ssh:)/.test(src)) return;
      const [repo, version] = src.replace(/^git\+/, '').split(',');
      const ref = dep.version ?? (version || 'HEAD');
      if (sha(ref.toLowerCase())) return;
      const url = repo.split('#')[0];
      if (!/^https:\/\/[^/@\s]+\//.test(url)) throw new Error('Unsupported Git source');
      const { stdout } = await execFileAsync('git', ['ls-remote', '--', url, ref, ref + '^{}'], { timeout: 2000 });
      const refs = new Map(stdout.trim().split('\n').map(line => line.split('\t').reverse()));
      const names = [ref, 'refs/heads/' + ref, 'refs/tags/' + ref].filter(name => refs.has(name));
      const commit = refs.get(names[0] + '^{}') || refs.get(names[0]);
      if (names.length !== 1 || !sha(commit)) throw new Error('Unresolved Git dependency');
      return commit;
    }));
    const inputs = [tree, INPUTS, SCENARIOS, ...commits.filter(Boolean)];
    const digest = require('node:crypto').createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
    core.setOutput('digest', digest);
    if (!push && !(pull && pr.base.ref === 'main' && /^(develop$|promote\/.+)/.test(pr.head.ref))) {
      return (pull && !pr.head.ref.startsWith('release-please--')) ||
        (eventName === 'push' && ref.startsWith('refs/heads/')) ? 'normal' : 'full';
    }
    const signal = AbortSignal.timeout(10000);
    const get = async path => {
      const response = await fetch(`${context.apiUrl}/repos/${repository.full_name}/${path}`, { signal, redirect: 'error' });
      if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
      return response.json();
    };
    const jobsFor = async run => {
      const { jobs, total_count } = await get(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
      if (jobs.length !== total_count) throw new Error('Incomplete job list');
      return jobs;
    };
    const current = await get(`actions/runs/${runId}`);
    const refs = references(current, context.sha, repository.full_name);
    if (!/^\d+$/.test(CHECK_RUN_ID) || !refs || !current.workflow_id || current.repository?.id !== repository.id ||
        current.id !== runId || current.run_attempt !== Number(process.env.GITHUB_RUN_ATTEMPT)) return 'full';
    const caller = fixedInputs(current.path, JSON.parse(JSON.parse(INPUTS).caller_tests || '{}'));
    if (!caller) return 'full';
    const shared = current.referenced_workflows.filter(ref =>
      ref.path.split('@')[0] === 'JacobPEvans/.github/.github/workflows/_ansible-changes.yml');
    if (!shared.length || shared.some(ref => ref.sha !== git('HEAD', __dirname))) return 'full';
    const detectors = (await jobsFor(current)).filter(job => job.check_run_url?.endsWith('/' + CHECK_RUN_ID));
    const [detector] = detectors;
    if (detectors.length !== 1 || detector.run_id !== runId || detector.run_attempt !== current.run_attempt ||
        !detector.name?.endsWith(' / Detect Changes')) return 'full';
    const suffix = 'Detect Changes / Detect Changes';
    const prefix = detector.name.endsWith(' / ' + suffix) && detector.name.slice(0, -suffix.length);
    const scenarios = JSON.parse(SCENARIOS);
    const grepStatus = spawnSync('git', ['grep', '-qwE', 'GITHUB_(EVENT_NAME|EVENT_PATH|REF|REF_NAME|REF_TYPE|HEAD_REF|BASE_REF)',
      'HEAD', '--', ':!.github/workflows', ':!*.md'], { timeout: 2000 }).status;
    if (grepStatus !== 0 && grepStatus !== 1) return 'full';
    const now = Date.now();
    const { workflow_runs: runs } = await get(`actions/workflows/${current.workflow_id}/runs?status=success&per_page=100`);
    for (const run of runs) {
      const request = run.event === 'pull_request';
      const release = request && run.head_branch?.startsWith('release-please--');
      if (!(run.id > 0 && run.id < runId && run.run_attempt > 0) || run.status !== 'completed' ||
          run.conclusion !== 'success' || run.path !== current.path || run.workflow_id !== current.workflow_id ||
          run.repository?.id !== repository.id || run.head_repository?.id !== repository.id ||
          !run.head_branch ||
          (!request && (run.event !== 'push' || !['develop', 'main'].includes(run.head_branch))) ||
          !sha(run.head_sha) || run.head_commit?.id !== run.head_sha || run.head_commit.tree_id !== tree) continue;
      const jobs = await jobsFor(run);
      const succeeded = job => job.run_id === run.id && job.run_attempt === run.run_attempt &&
        job.status === 'completed' && job.conclusion === 'success' &&
        Date.parse(job.completed_at) >= now - 86400000 && Date.parse(job.completed_at) <= now;
      const unique = name => jobs.filter(j => j.name.toLowerCase() === name.toLowerCase()).length === 1;
      const proof = jobs.find(j => j.name === detector.name);
      if (!proof || !unique(proof.name) || !succeeded(proof)) continue;
      const evidence = proof.steps.filter(s => s.conclusion === 'success' && s.name.startsWith('Publish Molecule scenario selection '));
      if (evidence.length !== 1) continue;
      const [, tested, branch, inputs] = /^Publish Molecule scenario selection ([a-f0-9]{40}) (\S+) (\w+)$/.exec(evidence[0].name) || [];
      if (inputs !== digest || (request ? !['main', 'develop'].includes(branch) ||
          run.pull_requests?.some(pr => pr.base?.ref !== branch || pr.head?.sha !== run.head_sha) :
          tested !== run.head_sha || branch !== 'refs/heads/' + run.head_branch) ||
          references(run, tested, repository.full_name) !== refs) continue;
      if (request) {
        const { sha: id, parents, commit, committer } = await get(`commits/${tested}`);
        if (id !== tested || parents?.length !== 2 || !sha(parents[0].sha) || parents[1].sha !== run.head_sha ||
            committer?.login !== 'web-flow' || commit?.verification?.verified !== true || commit.tree?.sha !== tree) continue;
        if (release) {
          // A promotion carries the merge commit of its release request.
          const merged = push ? context.sha : pr.head.sha;
          if ((push ? ref : 'refs/heads/develop') !== 'refs/heads/' + branch ||
              run.head_branch !== 'release-please--branches--' + branch) continue;
          const pulls = await get(`commits/${merged}/pulls`);
          if (!pulls.some(pr => pr.merged_at && pr.merge_commit_sha === merged && pr.base?.ref === branch &&
              pr.head?.repo?.id === repository.id && pr.head.ref === run.head_branch && pr.head.sha === run.head_sha)) continue;
        }
      }
      const passed = jobs.filter(job => {
        if (!succeeded(job) || !unique(job.name)) return false;
        const ran = name => job.steps?.some(s => s.name === name && s.conclusion === 'success');
        if (prefix && job.name === prefix + 'Ansible Lint') return ran('Run ansible-lint');
        if (grepStatus === 0) return false;
        if (prefix && scenarios.some(s => job.name === `${prefix}Molecule (${s})`)) return ran('Run molecule');
        if (caller.molecule && job.name.startsWith(caller.molecule + ' / Molecule (')) return ran('Run Molecule tests');
        return caller.checks.has(job.name) && ran(caller.checks.get(job.name));
      }).map(job => job.name);
      if (!passed.length) continue;
      if (prefix) {
        const pending = scenarios.filter(name => !passed.includes(`${prefix}Molecule (${name})`));
        if (pending.length < scenarios.length) core.setOutput('pending', pending);
        core.setOutput('skip_lint', passed.includes(prefix + 'Ansible Lint'));
      }
      if (caller.test) core.setOutput('skip_tests', passed.includes(caller.test));
      if (caller.shards.length) core.setOutput('pending_shards', caller.shards.flatMap((name, i) => passed.includes(name) ? [] : [i + 1]));
      core.setOutput('passed_jobs', passed);
      core.info(`Matched run ${run.id}, attempt ${run.run_attempt}`);
      return 'matched';
    }
  } catch (error) {
    core.setFailed(`Running the full suite: ${error.cmd ? 'dependency lookup failed' : error.message}`);
  }
  return 'full';
};
