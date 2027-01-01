import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const workflowsDir = fileURLToPath(new URL('../.github/workflows/', import.meta.url));

// A reusable workflow declares `workflow_call:` under `on:` (two-space indent).
const readWorkflow = (name) => readFileSync(`${workflowsDir}${name}`, 'utf8');
const workflows = readdirSync(workflowsDir).filter((name) => name.endsWith('.yml'));
const reusables = workflows.filter((name) => /^ {2}workflow_call:/m.test(readWorkflow(name)));

test('the scan finds the shared gate among the reusable workflows', () => {
  for (const name of ['_ci-gate.yml']) {
    assert.ok(reusables.includes(name), `reusables found: ${reusables.join(', ')}`);
  }
});

test('_ci-gate preserves the fork PR runner guard without forcing merge groups hosted', () => {
  const gate = readWorkflow('_ci-gate.yml');
  const { jobs } = JSON.parse(execFileSync('python3', [
    '-c', 'import json, sys, yaml; print(json.dumps(yaml.load(sys.stdin, Loader=yaml.BaseLoader)))',
  ], { input: gate }));
  const selectors = Object.values(jobs).map((job) => job['runs-on'] ?? job.with?.runner_label)
    .filter((line) => /inputs\.\w*(?:runner|label)/.test(line));
  assert.equal(selectors.length, 17, 'all caller-selected runners are covered');
  for (const line of selectors) {
    assert.doesNotMatch(line, /github\.event_name != 'merge_group'/, line.trim());
    assert.ok(line.includes('!github.event.pull_request || github.event.pull_request.head.repo.full_name == github.repository'),
      `fork PR runner guard missing: ${line.trim()}`);
  }
});

// The top-level concurrency block of a workflow, or null when it has none.
function topLevelConcurrency(text) {
  const match = text.match(/^concurrency:\n((?:  .*\n?)+)/m);
  return match ? match[1] : null;
}

// Why a reusable's top-level concurrency block is unsafe, or null when allowed.
// Allowed: a non-cancelling lock whose group does not reference github.workflow.
function concurrencyProblem(block) {
  const group = block.match(/^  group:\s*(.*)$/m)?.[1] ?? '';
  const cancel = block.match(/^  cancel-in-progress:\s*(.*)$/m)?.[1]?.trim() ?? '';
  if (cancel !== 'false') {
    return `cancel-in-progress is "${cancel || 'unset'}", so a cancelling group cancels sibling calls in one caller run`;
  }
  if (group.includes('github.workflow')) {
    return "the group references github.workflow, which collides with the caller's own group and deadlocks";
  }
  return null;
}

// The job-level lock used by a workflow_call reusable.
function jobConcurrency(text, name) {
  const jobsStart = text.indexOf('\njobs:\n');
  if (jobsStart === -1) return null;
  const jobs = text.slice(jobsStart);
  const marker = `  ${name}:\n`;
  const start = jobs.indexOf(marker);
  if (start === -1) return null;
  const body = jobs.slice(start + marker.length);
  const nextJob = body.search(/^  [a-z0-9_-]+:\n/m);
  const job = nextJob === -1 ? body : body.slice(0, nextJob);
  const match = job.match(/^    concurrency:\n((?:      .*\n?)+)/m);
  return match ? match[1] : null;
}

test('a reusable workflow carries a concurrency block only as a non-cancelling, repository-keyed lock', () => {
  const offenders = [];
  for (const name of reusables) {
    const block = topLevelConcurrency(readWorkflow(name));
    const problem = block === null ? null : concurrencyProblem(block);
    if (problem) offenders.push(`${name}: ${problem}`);
  }
  assert.deepEqual(offenders, [], `top-level concurrency rejected:\n${offenders.join('\n')}`);
});

test('the concurrency rule rejects a cancelling group and a github.workflow group', () => {
  assert.match(concurrencyProblem('  group: x\n  cancel-in-progress: true\n'), /cancels sibling calls/);
  assert.match(
    concurrencyProblem('  group: y-${{ github.workflow }}\n  cancel-in-progress: false\n'),
    /deadlocks/,
  );
  assert.equal(
    concurrencyProblem('  group: flake-lock-${{ github.repository }}\n  cancel-in-progress: false\n'),
    null,
  );
});

test('_org-index uses a repository-keyed non-cancelling job lock', () => {
  const block = jobConcurrency(readWorkflow('_org-index.yml'), 'regenerate');
  assert.ok(block, 'regenerate job concurrency exists');
  assert.match(block, /^      group: org-index-\$\{\{ github\.repository \}\}$/m);
  assert.equal(concurrencyProblem(block.replace(/^ {4}/gm, '')), null);
});

test('_release-please uses a repository-keyed non-cancelling job lock', () => {
  const block = jobConcurrency(readWorkflow('_release-please.yml'), 'release-please');
  assert.ok(block, 'release-please job concurrency exists');
  assert.match(block, /^      group: release-please-\$\{\{ github\.repository \}\}-\$\{\{ github\.ref \}\}$/m);
  assert.equal(concurrencyProblem(block.replace(/^ {4}/gm, '')), null);
});

test('ansible_lint_args is declared on the gate and forwarded to lint_args', () => {
  const gate = readWorkflow('_ci-gate.yml');
  assert.match(gate, /^ {6}ansible_lint_args:$/m);
  assert.match(gate, /^ {6}lint_args: \$\{\{ inputs\.ansible_lint_args \}\}$/m);
});

test('the tofu-ci opt-in inputs keep behaviour-preserving defaults', () => {
  const gate = readWorkflow('_ci-gate.yml');
  const tofu = readWorkflow('_tofu-ci.yml');
  assert.match(
    gate,
    /^ {6}tofu_engines:\n(?:        .*\n)*?        type: string\n(?:        .*\n)*?        default: '\["tofu"\]'$/m,
  );
  assert.match(
    tofu,
    /^ {6}engines:\n(?:        .*\n)*?        type: string\n(?:        .*\n)*?        default: '\["tofu"\]'$/m,
  );
  for (const input of ['tofu_test', 'tofu_security_scan', 'tofu_docs_check']) {
    assert.match(
      gate,
      new RegExp(`^ {6}${input}:\\n(?:        .*\\n)*?        type: boolean\\n(?:        .*\\n)*?        default: false$`, 'm'),
    );
  }
  for (const input of ['test', 'security_scan', 'docs_check']) {
    assert.match(
      tofu,
      new RegExp(`^ {6}${input}:\\n(?:        .*\\n)*?        type: boolean\\n(?:        .*\\n)*?        default: false$`, 'm'),
    );
  }
});

test('the gate forwards the tofu-ci opt-in inputs to _tofu-ci.yml', () => {
  const gate = readWorkflow('_ci-gate.yml');
  for (const [gateInput, childInput] of [
    ['tofu_engines', 'engines'],
    ['tofu_test', 'test'],
    ['tofu_security_scan', 'security_scan'],
    ['tofu_docs_check', 'docs_check'],
  ]) {
    assert.match(gate, new RegExp(`^ {6}${gateInput}:$`, 'm'));
    assert.match(
      gate,
      new RegExp(`^ {6}${childInput}: \\$\\{\\{ inputs\\.${gateInput} \\}\\}$`, 'm'),
    );
  }
});

test('the tofu-ci opt-in jobs and steps run only when enabled', () => {
  const tofu = readWorkflow('_tofu-ci.yml');
  assert.match(
    tofu,
    /^  tofu:\n    name: OpenTofu\n    if: \$\{\{ contains\(fromJSON\(inputs\.engines\), 'tofu'\) \}\}$/m,
  );
  assert.match(
    tofu,
    /^  terraform:\n    name: Terraform\n    if: \$\{\{ contains\(fromJSON\(inputs\.engines\), 'terraform'\) \}\}$/m,
  );
  assert.match(tofu, /^  security:\n    name: Security scan\n    if: \$\{\{ inputs\.security_scan \}\}$/m);
  assert.match(tofu, /^  docs:\n    name: terraform-docs\n    if: \$\{\{ inputs\.docs_check \}\}$/m);
  assert.match(
    tofu,
    /^  test-parts:\n    name: Count the tests\n    if: \$\{\{ inputs\.test && contains\(fromJSON\(inputs\.engines\), 'tofu'\) \}\}$/m,
  );
  assert.match(tofu, /^  test:\n    name: OpenTofu Test \$\{\{ matrix\.part \}\}\n    needs: test-parts$/m);
  assert.match(tofu, /^      - name: Terraform Test\n        if: \$\{\{ inputs\.test \}\}$/m);
});

test('checkov skips only the module-ref checks that floating major tags fail', () => {
  const tofu = readWorkflow('_tofu-ci.yml');
  assert.match(tofu, /^          skip_check: CKV_TF_1,CKV_TF_2$/m);
  assert.equal(tofu.match(/skip_check:/g).length, 1);
  const security = tofu.slice(tofu.indexOf('\n  security:\n'), tofu.indexOf('\n  docs:\n'));
  assert.match(security, /--only terraform_module_pinned_source/);
});

test('flake lock freshness is optional and included in the merge gate', () => {
  const gate = readWorkflow('_ci-gate.yml');
  assert.match(
    gate,
    /^      flake_lock_max_age_days:\n(?:        .*\n)*?        type: number\n(?:        .*\n)*?        default: 0$/m,
  );
  assert.match(
    gate,
    /^  flake-lock-fresh:\n    name: Flake Lock Fresh\n    if: \$\{\{ inputs\.flake_lock_max_age_days > 0 \}\}\n    permissions:\n      contents: read\n    uses: \.\/\.github\/workflows\/_flake-lock-fresh\.yml\n    with:\n      max_age_days: \$\{\{ inputs\.flake_lock_max_age_days \}\}$/m,
  );
  assert.match(gate, /^    needs: &gate-needs \[.*\bflake-lock-fresh\b.*\]$/m);
  assert.match(gate, /^          CI_GATE_ALLOWED_SKIPS: >-\n(?:^            .*\n)*?^            .*flake-lock-fresh/m);
});

test('release-please pull requests wait in release-settle before the merge gate can pass', () => {
  const gate = readWorkflow('_ci-gate.yml');
  const settle = gate.match(/^  release-settle:\n((?:    .*\n|      .*\n|        .*\n)+)/m);
  assert.ok(settle, 'release-settle job exists');
  const body = settle[1];
  assert.match(body, /^    name: Release Settle$/m);
  assert.match(body, /^    environment: release-settle$/m);
  assert.match(body, /github\.event\.pull_request\.user\.login == 'jacobpevans-release-please\[bot\]'/);
  assert.match(body, /startsWith\(github\.event\.pull_request\.head\.ref, 'release-please--'\)/);
  assert.match(gate, /^    needs: &gate-needs \[.*\brelease-settle\b.*\]$/m);
  assert.match(gate, /^          CI_GATE_ALLOWED_SKIPS: >-\n(?:^            .*\n)*?^            .*release-settle/m);
});

test('a Nix lock refresh waits three days in lock-settle before the merge gate can pass', () => {
  const gate = readWorkflow('_ci-gate.yml');
  const settle = gate.match(/^  lock-settle:\n((?:    .*\n|      .*\n|        .*\n)+)/m);
  assert.ok(settle, 'lock-settle job exists');
  const body = settle[1];
  assert.match(body, /^    environment: lock-settle$/m);
  assert.match(gate, /^    needs: &gate-needs \[.*\block-settle\b.*\]$/m);

  // Renovate names the branch after the group, and the job and its allowed skip ask for the same prefix.
  const { groupName } = JSON.parse(readFileSync('renovate-nix.json', 'utf8')).lockFileMaintenance;
  const branch = `renovate/lock-file-maintenance-${groupName.toLowerCase().replaceAll(' ', '-')}`;
  const prefix = body.match(/startsWith\(github\.event\.pull_request\.head\.ref, '([^']+)'\)/)[1];
  const skip = gate.match(/!startsWith\(github\.head_ref, '([^']+)'\)\) && 'lock-settle'/)[1];
  assert.equal(skip, prefix);
  assert.ok(branch.startsWith(prefix), branch);
  assert.ok(!'renovate/lock-file-maintenance'.startsWith(prefix));

  const script = body.split('run: |\n')[1];
  const started = (days) => spawnSync('bash', ['-ec', script],
    { env: { ...process.env, UPDATED_AT: new Date(Date.now() - days * 86400e3).toISOString() }, encoding: 'utf8' });
  assert.equal(started(2.9).status, 1, 'an environment without a wait timer');
  assert.match(started(2.9).stdout, /::error::/);
  assert.equal(started(3.01).status, 0);
  assert.notEqual(spawnSync('bash', ['-ec', script], { env: { ...process.env, UPDATED_AT: '-' } }).status, 0, 'an unreadable time');
});
