'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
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
  assert.equal(selectors.length, 20, 'all caller-selected runners are covered');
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
  const light = ['markdown-lint', 'file-size', 'token-limits', 'agent-packages', 'zizmor', 'agent-patch-guard', 'agent-pr-body',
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

for (const file of ['.github/workflows/_nix-validate.yml', '.github/workflows/_nix-build.yml']) {
  test(`${file}: flake nixConfig is trusted only outside fork pull requests`, () => {
    const lines = readFileSync(file, 'utf8').split('\n').filter((line) => line.includes('accept-flake-config ='));
    assert.equal(lines.length, 1);
    assert.ok(lines[0].includes(`\${{ ${GUARD} }}`), `unguarded accept-flake-config: ${lines[0].trim()}`);
  });
}
