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

function context(isPrivate, head = repository, repository_owner = 'dryvist') {
  return {
    repository, repository_owner, run_id: '42',
    event: { repository: { private: isPrivate }, pull_request: { head: { repo: { full_name: head } } } },
  };
}

function runner(line, github, inputs = {}, CI_ROUTES) {
  return runInNewContext(line.slice(3, -2), {
    github, inputs, vars: { CI_ROUTES },
    contains: (list, item) => list.includes(item),
    fromJSON: JSON.parse,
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
  assert.equal(selectors.length, 17, 'all caller-selected runners are covered');
  const inputs = {
    runner_label: 'self-hosted-default',
    orchestration_runner: 'self-hosted-orchestration',
    light_runner_label: 'self-hosted-light',
    nix_validate_runner_label: 'self-hosted-nix',
  };
  const evaluate = (line, event_name, pull_request) => {
    const expression = line.slice(line.indexOf('${{') + 3, line.lastIndexOf('}}')).trim();
    return runInNewContext(expression, {
      github: {
        event_name,
        repository: 'JacobPEvans/.github',
        event: pull_request ? { pull_request: { head: { repo: { full_name: pull_request } } } } : {},
      },
      inputs, vars: {},
    });
  };
  for (const line of selectors) {
    assert.ok(line.includes(GUARD), `unguarded runner selector: ${line.trim()}`);
    const inputName = line.match(/inputs\.(nix_validate_runner_label|light_runner_label|orchestration_runner|runner_label)/)?.[1];
    assert.ok(inputName, `caller input missing: ${line.trim()}`);
    assert.equal(evaluate(line, 'merge_group', undefined), inputs[inputName], line.trim());
    assert.equal(evaluate(line, 'pull_request', 'JacobPEvans/.github'), inputs[inputName], line.trim());
    assert.equal(evaluate(line, 'pull_request', 'contributor/fork'), 'ubuntu-24.04', line.trim());
    assert.equal(evaluate(line, 'push', undefined), inputs[inputName], line.trim());
  }
});

test('_ci-gate.yml: light checks take light_runner_label, falling back to runner_label', () => {
  const jobs = gate.jobs;
  const light = ['shared-checks', 'agent-packages', 'agent-patch-guard', 'agent-pr-body',
    'renovate-annotations'];
  for (const name of light) {
    const block = jobs[name];
    assert.ok(block, `job ${name} not found`);
    assert.ok(selector(block).includes('!vars.CI_ROUTES && (inputs.light_runner_label || inputs.runner_label) ||'),
      `${name} does not route through light_runner_label`);
  }
  for (const name of ['tofu-ci', 'ansible-ci', 'python-ci', 'repo-tests']) {
    assert.ok(!selector(jobs[name]).includes('light_runner_label'), name);
  }
});

test('a job without an App key takes an own runner by default only in a private repository of a listed owner', () => {
  const runners = [
    ...required.flatMap(({ jobs }) => Object.values(jobs).map(selector)),
    ...Object.values(gate.on.workflow_call.inputs).map((input) => input.default)
      .filter((line) => /ubuntu|review/.test(line)),
  ];
  assert.equal(runners.length, 8);
  for (const line of runners) {
    const pick = (isPrivate, owner) => runner(line, context(isPrivate, repository, owner));
    for (const owner of ['dryvist', 'jpe-ai-agents', 'jpe-ansible', 'jpe-nix', 'jpe-opentofu', 'jpe-private']) {
      assert.match(pick(true, owner), /^(review|self-hosted)$/, line.trim());
      assert.match(pick(false, owner), /^(ubuntu-2[46]\.04)?$/, line.trim());
    }
    assert.match(pick(true, 'another-owner'), /^(ubuntu-2[46]\.04)?$/, line.trim());
  }
});

test('CI_ROUTES selects a runner class only for trusted private jobs', () => {
  const routes = '{"short":"quick","medium":"normal","long":"runs-on={0}/runner=large"}';
  const own = context(true);
  const fork = context(true, 'contributor/fork');
  const defaults = gate.on.workflow_call.inputs;
  for (const [file, jobs, legacy, routed, selectable] of [
    [gate, ['changes', 'release-settle', 'lock-settle', 'gate', 'shared-checks', 'agent-packages', 'agent-patch-guard',
      'agent-pr-body', 'renovate-annotations'], 'review', 'quick', false],
    [gate, ['nix-validate', 'python-security', 'python-ci', 'dependency-review', 'ansible-ci', 'tofu-ci',
      'osv-scan', 'repo-tests'], 'self-hosted', 'normal', true],
    ...required.map((file) => [file, Object.keys(file.jobs), 'review', 'quick', !!file.on.workflow_call]),
  ]) {
    const fallback = file === gate ? hosted : 'ubuntu-26.04';
    for (const [scenario, github, CI_ROUTES, runner_class, expected] of [
      ['unset private', own, undefined, undefined, legacy],
      ['unset public', context(false), undefined, undefined, fallback],
      ['unset fork', fork, undefined, undefined, fallback],
      ['default class', own, routes, undefined, routed],
      ['short', own, routes, 'short', 'quick'],
      ['medium', own, routes, 'medium', selectable ? 'normal' : 'quick'],
      ['long', own, routes, 'long', selectable ? 'runs-on=42/runner=large' : 'quick'],
      ['set public', context(false), routes, undefined, hosted],
      ['set fork', fork, routes, undefined, hosted],
      ['missing class', own, '{}', undefined, hosted],
      ['broken entry', own, '{"short":"","medium":""}', undefined, hosted],
    ]) {
      const inputs = { runner_class: runner_class ?? file.on.workflow_call?.inputs.runner_class.default };
      for (const key of ['runner_label', 'light_runner_label', 'orchestration_runner']) {
        inputs[key] = runner(defaults[key].default, github);
      }
      for (const job of jobs) {
        assert.equal(runner(selector(file.jobs[job]), github, inputs, CI_ROUTES), expected, `${job}: ${scenario}`);
      }
    }
  }
});

test('_molecule.yml: CI_ROUTES moves only trusted private jobs, every other job keeps its input', () => {
  const { discover, test: scenarios } = workflow('.github/workflows/_molecule.yml').jobs;
  const routes = '{"short":"quick","medium":"normal"}';
  const inputs = { discover_runner: 'ubuntu-latest', runner_label: 'self-hosted', public_and_fork_hosted: false };
  for (const [scenario, github, CI_ROUTES, expected] of [
    ['set private', context(true), routes, ['quick', 'normal']],
    ['unset private', context(true), undefined, ['ubuntu-latest', 'self-hosted']],
    ['set public', context(false), routes, ['ubuntu-latest', 'self-hosted']],
    ['set fork', context(true, 'contributor/fork'), routes, ['ubuntu-latest', 'self-hosted']],
    ['missing class', context(true), '{}', ['ubuntu-latest', 'self-hosted']],
  ]) {
    assert.deepEqual([discover, scenarios].map((job) => runner(job['runs-on'], github, inputs, CI_ROUTES)), expected, scenario);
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
