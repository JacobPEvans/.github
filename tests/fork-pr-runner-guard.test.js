'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readdirSync, readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');

const GUARD = '!github.event.pull_request || github.event.pull_request.head.repo.full_name == github.repository';
const hosted = 'ubuntu-24.04';
const repository = 'JacobPEvans/.github';

function workflow(file) {
  return JSON.parse(execFileSync('python3', [
    '-c', 'import json, sys, yaml; print(json.dumps(yaml.load(sys.stdin, Loader=yaml.BaseLoader)))',
  ], { input: readFileSync(file) }));
}

const gate = workflow('.github/workflows/_ci-gate.yml');
const required = ['conventions-check', 'main-source-gate', 'markdownlint', 'pr-policy']
  .map((name) => workflow(`.github/workflows/${name}.yml`));
const selector = (job) => job['runs-on'] ?? job.with?.runner_label;

function evaluate(line, github, inputs = {}, vars = {}) {
  const expression = line.slice(line.indexOf('${{') + 3, line.lastIndexOf('}}')).trim();
  return runInNewContext(expression, {
    github, inputs, vars,
    contains: (list, item) => list.includes(item),
    startsWith: (text, prefix) => text.startsWith(prefix),
    fromJSON: JSON.parse,
    toJSON: JSON.stringify,
    format: (label, id) => label.replaceAll('{0}', id),
  });
}

for (const file of [
  '.github/workflows/_ci-gate.yml',
  '.github/workflows/_ansible-ci.yml',
  '.github/workflows/_ansible-changes.yml',
]) {
  test(`${file}: every caller-selected runner is guarded for any event that carries a pull request`, () => {
    const text = readFileSync(file, 'utf8');
    const flat = text.replace(/\n\s*/g, ' ');
    assert.doesNotMatch(flat, /\(github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.head/);
    const selectors = Object.values(workflow(file).jobs)
      .map((job) => job['runs-on']).filter((line) => /inputs\.\w*(runner|label)/.test(line));
    assert.ok(selectors.length > 0);
    for (const line of selectors) {
      assert.ok(line.includes(GUARD), `unguarded runner selector: ${line.trim()}`);
    }
  });
}

test('_ci-gate.yml: merge groups use caller-selected runners and fork PRs stay hosted', () => {
  const selectors = Object.values(gate.jobs).map(selector).filter((line) => /inputs\.\w*(runner|label)/.test(line));
  assert.equal(selectors.length, 16, 'all caller-selected runners are covered');
  const inputs = {
    runner_label: 'self-hosted-default',
    orchestration_runner: 'self-hosted-orchestration',
    light_runner_label: 'self-hosted-light',
    nix_validate_runner_label: 'self-hosted-nix',
  };
  const pick = (line, event_name, pull_request) => evaluate(line, {
    event_name, repository,
    event: pull_request ? { pull_request: { head: { repo: { full_name: pull_request } } } } : {},
  }, inputs);
  for (const line of selectors) {
    assert.ok(line.includes(GUARD), `unguarded runner selector: ${line.trim()}`);
    const inputName = line.match(/inputs\.(nix_validate_runner_label|light_runner_label|orchestration_runner|runner_label)/)?.[1];
    assert.ok(inputName, `caller input missing: ${line.trim()}`);
    assert.equal(pick(line, 'merge_group', undefined), inputs[inputName], line.trim());
    assert.equal(pick(line, 'pull_request', 'JacobPEvans/.github'), inputs[inputName], line.trim());
    assert.equal(pick(line, 'pull_request', 'contributor/fork'), 'ubuntu-24.04', line.trim());
    assert.equal(pick(line, 'push', undefined), inputs[inputName], line.trim());
  }
});

test('_ci-gate.yml: light checks take light_runner_label, falling back to runner_label', () => {
  const jobs = gate.jobs;
  const light = ['shared-checks', 'agent-packages', 'agent-patch-guard', 'agent-pr-body',
    'renovate-annotations'];
  for (const name of light) {
    const block = jobs[name];
    assert.ok(block, `job ${name} not found`);
    const line = selector(block).replace(/\s+/g, ' ');
    assert.ok(line.startsWith(`\${{ (${GUARD}) &&`) &&
      line.includes(`(!vars.CI_ROUTES && !contains(toJSON(vars), '"CI_ROUTES":') && ` +
        '(inputs.light_runner_label || inputs.runner_label) ||'),
      `${name} does not route through light_runner_label`);
  }
  const heavy = Object.entries(jobs).filter(([name]) => /^(tofu-ci|ansible-ci|python-ci|repo-tests)$/.test(name));
  assert.equal(heavy.length, 4);
  for (const [, block] of heavy) assert.ok(!JSON.stringify(block).includes('light_runner_label'));
});

test('a job without an App key takes an own runner by default only in a private repository of a listed owner', () => {
  const runners = [
    ...required.flatMap(({ jobs }) => Object.values(jobs).map(selector)),
    ...Object.values(gate.on.workflow_call.inputs).map((input) => input.default)
      .filter((line) => /ubuntu|review/.test(line)),
  ];
  assert.equal(runners.length, 8);
  for (const line of runners) {
    const pick = (isPrivate, owner) => evaluate(line, {
      event_name: 'pull_request', repository, repository_owner: owner,
      event: { repository: { private: isPrivate }, pull_request: { head: { repo: { full_name: repository } } } },
    });
    for (const owner of ['dryvist', 'jpe-ai-agents', 'jpe-ansible', 'jpe-nix', 'jpe-opentofu', 'jpe-private']) {
      assert.match(pick(true, owner), /^(review|self-hosted)$/, line.trim());
      assert.match(pick(false, owner), /^(ubuntu-2[46]\.04)?$/, line.trim());
    }
    assert.match(pick(true, 'another-owner'), /^(ubuntu-2[46]\.04)?$/, line.trim());
  }
});

test('each job preserves absent routes and selects a class only for trusted private runs', () => {
  const routes = { short: 'quick', medium: 'normal', long: 'runs-on={0}/runner=large', other: 'unused' };
  const configured = { CI_ROUTES: JSON.stringify(routes) };
  const overrides = {
    runner_label: 'custom', orchestration_runner: 'control', light_runner_label: 'light', nix_validate_runner_label: 'nix',
  };
  const github = {
    repository, repository_owner: 'dryvist', run_id: '42', event_name: 'pull_request',
    event: { repository: { private: true }, pull_request: { head: { repo: { full_name: repository } } } },
  };
  const publicRun = { ...github, event: { ...github.event, repository: { private: false } } };
  const unlisted = { ...github, repository_owner: 'another-owner' };
  const groups = [
    [gate, ['changes', 'release-settle', 'gate'], 'review', 'control', 'short'],
    [gate, ['shared-checks', 'agent-packages', 'agent-patch-guard', 'agent-pr-body', 'renovate-annotations'],
      'review', 'light', 'short'],
    [gate, ['nix-validate'], 'self-hosted', 'nix', 'medium'],
    [gate, ['python-security', 'python-ci', 'dependency-review', 'ansible-ci', 'tofu-ci', 'osv-scan', 'repo-tests'],
      'self-hosted', 'custom', 'medium'],
    ...required.map((file) => [file, Object.keys(file.jobs), 'review', 'review', 'short']),
  ];
  for (const [file, names, legacy, override, jobClass] of groups) {
    const defaults = file.on.workflow_call?.inputs;
    const selectable = file === gate ? jobClass === 'medium' : !!defaults;
    const defaultInputs = (context) => {
      const inputs = { runner_class: defaults?.runner_class.default };
      for (const key of Object.keys(overrides)) {
        const value = defaults?.[key]?.default;
        if (value !== undefined) inputs[key] = value ? evaluate(value, context) : value;
      }
      return inputs;
    };
    const inputs = defaultInputs(github);
    const labels = { ...inputs, ...overrides };
    for (const name of names) {
      const line = selector(file.jobs[name]);
      const check = (expected, vars, withInputs = inputs, context = github) =>
        assert.equal(evaluate(line, context, withInputs, vars), expected, `${name} on ${context.event_name}`);
      check(legacy, {});
      check(override, {}, overrides);
      for (const context of [publicRun, unlisted]) {
        check(file === gate ? hosted : 'ubuntu-26.04', {}, defaultInputs(context), context);
      }
      if (override === 'light' || override === 'nix') check('custom', {}, { runner_label: 'custom' });
      check(routes[jobClass], configured);
      check(routes[jobClass], configured, {}, unlisted);
      for (const [runner_class, label] of [['short', 'quick'], ['medium', 'normal'], ['long', 'runs-on=42/runner=large'],
        ['other', hosted]]) {
        check(selectable ? label : 'quick', configured, { ...overrides, runner_class });
      }
      for (const CI_ROUTES of ['', '{}', '{"other":"unused"}', '{"short":"","medium":""}']) {
        check(hosted, { CI_ROUTES }, labels);
      }
      if (selectable) check(hosted, { CI_ROUTES: '{"short":"quick"}' }, { ...labels, runner_class: 'long' });
      check(hosted, configured, labels, publicRun);
      check(file === gate ? override : 'ubuntu-26.04', {}, overrides, publicRun);
      for (const vars of [{}, configured]) {
        for (const event_name of ['pull_request', 'pull_request_target', 'pull_request_review']) {
          for (const full_name of ['contributor/fork', undefined]) {
            const event = { ...github.event, pull_request: { head: { repo: { full_name } } } };
            check(hosted, vars, labels, { ...github, event_name, event });
          }
        }
        if (!defaults) continue;
        check(hosted, vars, labels, { ...github, event: { repository: { private: true } } });
        const trusted = vars.CI_ROUTES ? routes[jobClass] : override;
        for (const event_name of ['push', 'merge_group', 'schedule', 'workflow_dispatch']) {
          check(trusted, vars, labels, { ...github, event_name, event: { repository: { private: true } } });
        }
        for (const [full_name, event, expected] of [
          [repository, 'push', trusted], ['contributor/fork', 'pull_request', hosted],
          [undefined, 'push', hosted], [repository, 'pull_request_target', hosted], [repository, undefined, hosted],
        ]) {
          const workflow_run = { event, head_repository: { full_name } };
          check(expected, vars, labels, { ...github, event_name: 'workflow_run',
            event: { repository: { private: true }, workflow_run } });
        }
      }
    }
  }
});

for (const file of ['.github/workflows/_nix-validate.yml', '.github/workflows/_nix-build.yml']) {
  test(`${file}: flake nixConfig is trusted only outside fork pull requests`, () => {
    const lines = readFileSync(file, 'utf8').split('\n').filter((line) => line.includes('accept-flake-config ='));
    assert.equal(lines.length, 1);
    assert.ok(lines[0].includes(`\${{ ${GUARD} }}`), `unguarded accept-flake-config: ${lines[0].trim()}`);
  });
}

test('a job that signs with an App key runs on a hosted runner unless its caller names another', () => {
  const dir = '.github/workflows/';
  const signing = readdirSync(dir).filter((file) => file.endsWith('.yml')).flatMap((file) => {
    const text = readFileSync(dir + file, 'utf8');
    return text.split(/\n(?=  [\w-]+:\n)/).filter((job) => /^\s+private-key: /m.test(job) && /^ {4}runs-on: /m.test(job))
      .map((job) => {
        const label = job.match(/^ {4}runs-on: (.*)$/m)[1];
        const input = label.match(/^\$\{\{ inputs\.(\w+) \}\}$/)?.[1];
        const runner = input ? text.match(new RegExp(`^ {6}${input}:\\n(?: {8,}.*\\n)*? {8}default: (.*)$`, 'm'))?.[1] : label;
        return [`${file}: ${job.trim().split(':')[0]}`, runner];
      });
  });
  assert.ok(signing.length >= 11, `jobs found: ${signing.length}`);
  for (const [name, runner] of signing) assert.match(runner ?? 'none', /^ubuntu-[\d.]+$/, name);
});
