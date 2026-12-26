'use strict';

const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');

const GUARD = '!github.event.pull_request || github.event.pull_request.head.repo.full_name == github.repository';

for (const file of [
  '.github/workflows/_ci-gate.yml',
  '.github/workflows/_ansible-ci.yml',
  '.github/workflows/_ansible-changes.yml',
]) {
  test(`${file}: every caller-selected runner is guarded for any event that carries a pull request`, () => {
    const text = readFileSync(file, 'utf8');
    const flat = text.replace(/\n\s*/g, ' ');
    assert.doesNotMatch(flat, /\(github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.head/);
    const selectors = text
      .split('\n')
      .filter((line) => /^\s+runs-on: \$\{\{.*inputs\.\w*(runner|label)/.test(line));
    for (const line of selectors) {
      assert.ok(line.includes(GUARD), `unguarded runner selector: ${line.trim()}`);
    }
  });
}

test('_ci-gate.yml: merge groups use caller-selected runners and fork PRs stay hosted', () => {
  const text = readFileSync('.github/workflows/_ci-gate.yml', 'utf8');
  const selectors = text.split('\n').filter((line) =>
    /^\s+(?:runs-on|runner_label): \$\{\{/.test(line) && /inputs\.\w*(?:runner|label)/.test(line),
  );
  assert.equal(selectors.length, 16, 'all caller-selected runners are covered');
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
      inputs,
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
  const text = readFileSync('.github/workflows/_ci-gate.yml', 'utf8');
  const jobs = text.split(/\n(?=  [a-z0-9_-]+:\n)/);
  const light = ['shared-checks', 'agent-packages', 'agent-patch-guard', 'agent-pr-body',
    'renovate-annotations'];
  for (const name of light) {
    const block = jobs.find((j) => j.startsWith(`  ${name}:\n`));
    assert.ok(block, `job ${name} not found`);
    assert.ok(block.includes(`${GUARD}) && (inputs.light_runner_label || inputs.runner_label) ||`),
      `${name} does not route through light_runner_label`);
  }
  const heavy = jobs.filter((j) => /^ {2}(tofu-ci|ansible-ci|python-ci|repo-tests):\n/.test(j));
  assert.equal(heavy.length, 4);
  for (const block of heavy) assert.ok(!block.includes('light_runner_label'));
});

test('a job without an App key takes an own runner by default only in a private repository of a listed owner', () => {
  const required = ['conventions-check', 'main-source-gate', 'markdownlint', 'pr-policy'];
  const runners = [...required, '_ci-gate'].flatMap((name) =>
    readFileSync(`.github/workflows/${name}.yml`, 'utf8').split('\n  gate:\n')[0].split('\n')
      .filter((line) => /^ +(runs-on|default): .*(ubuntu|review)/.test(line)
        && !line.includes('inputs.')));
  assert.equal(runners.length, 8);
  for (const line of runners) {
    const pick = (isPrivate, owner) => runInNewContext(line.match(/\$\{\{(.*)\}\}/)[1], {
      contains: (list, item) => list.includes(item),
      fromJSON: JSON.parse,
      github: { event: { repository: { private: isPrivate } }, repository_owner: owner },
    });
    for (const owner of ['dryvist', 'jpe-ai-agents', 'jpe-ansible', 'jpe-nix', 'jpe-opentofu', 'jpe-private']) {
      assert.match(pick(true, owner), /^(review|self-hosted)$/, line.trim());
      assert.match(pick(false, owner), /^(ubuntu-2[46]\.04)?$/, line.trim());
    }
    assert.match(pick(true, 'another-owner'), /^(ubuntu-2[46]\.04)?$/, line.trim());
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
