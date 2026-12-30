'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const test = require('node:test');

const workflow = readFileSync('.github/workflows/pr-automerge.yml', 'utf8');
const automergeJob = workflow.match(/^  automerge:\n([\s\S]*?)(?=^  hold:)/m);

test('PR Auto-Merge is armed only for release App pull requests', () => {
  assert.ok(automergeJob, 'automerge job exists');
  const condition = automergeJob[1].match(/^    if: >-\n((?:      .*\n)+)/m);
  assert.ok(condition, 'automerge has a folded job-level if expression');

  const expression = condition[1].replace(/\s+/g, ' ');
  assert.ok(expression.includes("github.event.action != 'labeled'"));
  assert.ok(expression.includes('github.event.pull_request.head.repo.full_name == github.repository'));
  assert.ok(expression.includes("github.event.pull_request.user.login == 'jacobpevans-release-please[bot]'"));
  assert.ok(!automergeJob[1].includes('jacobpevans-claude[bot]'), 'agent-authored pull requests are never armed');
  assert.ok(!automergeJob[1].includes('renovate[bot]'), 'Renovate pull requests follow the Renovate preset');
});

test('PR Auto-Merge never arms agent sandbox pull requests', () => {
  assert.ok(automergeJob, 'automerge job exists');
  const condition = automergeJob[1].match(/^    if: >-\n((?:      .*\n)+)/m);
  assert.ok(condition, 'automerge has a folded job-level if expression');
  const expression = condition[1].replace(/\s+/g, ' ');
  assert.ok(expression.includes("!startsWith(github.event.pull_request.head.ref, 'agent/zcode/')"));
});

test('PR Auto-Merge leaves Renovate pull requests to the Renovate preset', () => {
  const expression = automergeJob[1].match(/^    if: >-\n((?:      .*\n)+)/m)[1].replace(/\s+/g, ' ');
  assert.ok(expression.includes("!startsWith(github.event.pull_request.head.ref, 'renovate/')"));
});

test('PR Auto-Merge gives filtered events unique concurrency groups', () => {
  const group = workflow.match(/^concurrency:\n  group: >-\n((?:    .*\n)+)/m);
  assert.ok(group, 'concurrency group exists');
  const expression = group[1].replace(/\s+/g, ' ');
  assert.ok(workflow.includes('types: [opened, reopened, ready_for_review, labeled, synchronize]'));
  const uniqueGroupIndex = expression.indexOf("&& format('pr-automerge-{0}-event-{1}'");
  assert.notEqual(uniqueGroupIndex, -1, 'unique group is selected from the concurrency predicate');
  const uniqueBranch = expression.slice(0, uniqueGroupIndex);

  assert.ok(uniqueBranch.includes("github.event.action == 'labeled'"));
  assert.ok(uniqueBranch.includes("github.event.label.name != 'human:review'"));
  assert.ok(uniqueBranch.includes("github.event.action != 'labeled' && ("));
  assert.ok(uniqueBranch.includes('github.event.pull_request.head.repo.full_name != github.repository'));
  assert.ok(uniqueBranch.includes("github.event.pull_request.user.login != 'jacobpevans-release-please[bot]'"));
  assert.ok(uniqueBranch.includes("startsWith(github.event.pull_request.head.ref, 'agent/zcode/')"));
  assert.ok(uniqueBranch.includes("startsWith(github.event.pull_request.head.ref, 'renovate/')"));
  assert.ok(uniqueBranch.includes("github.event.action == 'synchronize' && !startsWith(github.event.pull_request.head.ref, 'release-please--')"));
  assert.ok(expression.includes("format('pr-automerge-{0}', github.event.pull_request.number)"));
});

test('PR Auto-Merge arms release-please pull requests, the one place they are armed', () => {
  assert.ok(automergeJob, 'automerge job exists');
  const condition = automergeJob[1].match(/^    if: >-\n((?:      .*\n)+)/m);
  const expression = condition[1].replace(/\s+/g, ' ');
  assert.ok(expression.includes("github.event.action != 'synchronize' || startsWith(github.event.pull_request.head.ref, 'release-please--')"));
  assert.ok(!readFileSync('.github/workflows/_release-please.yml', 'utf8').includes('--auto'), 'release-please arms nothing itself');
  assert.ok(workflow.includes("steps.major.outputs.blocked != 'true'"));
  assert.ok(workflow.includes("steps.state.outputs.state == 'clear,armed' && steps.major.outputs.blocked == 'true'"));
});

test('synchronize only checks release-please heads and can only disable an armed major release', () => {
  const jobIf = automergeJob[1].match(/^    if: >-\n((?:      .*\n)+)/m)[1].replace(/\s+/g, ' ');
  assert.ok(jobIf.includes("github.event.action != 'synchronize' || startsWith(github.event.pull_request.head.ref, 'release-please--')"));

  const enable = workflow.match(/- name: Enable auto-merge\n([\s\S]*?)(?=\n      - name: )/)[1];
  assert.ok(enable.includes("github.event.action != 'synchronize'"));

  const token = workflow.match(/- name: Mint the App token\n([\s\S]*?)(?=\n      - name: )/)[1].replace(/\s+/g, ' ');
  assert.ok(token.includes("steps.state.outputs.state == 'clear,armed' && steps.major.outputs.blocked == 'true'"));
  assert.ok(token.includes("steps.state.outputs.state == 'clear,unarmed' && github.event.action != 'synchronize'"));

  const disable = workflow.match(/- name: Turn auto-merge off for a held or major release\n([\s\S]*?)(?=\n  hold:)/)[1];
  assert.ok(disable.includes("steps.state.outputs.state == 'clear,armed'"));
  assert.ok(disable.includes("steps.major.outputs.blocked == 'true'"));
  assert.ok(disable.replace(/\s+/g, ' ').includes("(steps.state.outputs.state == 'held,armed' ||"), 'a held PR is switched off on every transition');
});

test('only release-please heads are checked for a new major, and other pushes never replace a pending hold run', () => {
  assert.ok(workflow.includes("IS_RELEASE: ${{ startsWith(github.event.pull_request.head.ref, 'release-please--') }}"));
  assert.ok(workflow.match(/id: major\n        if: (.*)/)[1].includes("env.IS_RELEASE == 'true'"));
  const group = workflow.match(/  group: >-\n([\s\S]*?)  cancel-in-progress/)[1].replace(/\s+/g, ' ');
  assert.ok(group.includes("github.event.action == 'synchronize' && !startsWith(github.event.pull_request.head.ref, 'release-please--'))) && format('pr-automerge-{0}-event-{1}'"));
});

test('PR Auto-Merge does not compare the base with the default branch', () => {
  assert.ok(!workflow.includes('base.ref == github.event.repository.default_branch'));
});

test('PR Auto-Merge arms a merge commit into main on git-flow repos and a squash elsewhere', () => {
  const step = workflow.match(/- name: Enable auto-merge\n([\s\S]*?)(?=\n      - name: )/);
  assert.ok(step, 'Enable auto-merge step exists');
  const body = step[1].replace(/\s+/g, ' ');
  assert.ok(body.includes(
    "(github.event.pull_request.base.ref == 'main' && github.event.repository.default_branch != 'main') && '--merge' || '--squash'",
  ));
  assert.ok(body.includes('gh pr merge "$PR" --auto "$METHOD"'));
  assert.ok(!body.includes('--auto --squash'), 'the method is never hard-coded');
});

const gateQuery = workflow.match(/gh api "repos\/\$REPO\/rules\/branches\/\$BASE" --jq '([^']+)'/);
const rulesFor = (...contexts) => [{
  type: 'required_status_checks',
  parameters: { required_status_checks: contexts.map(context => ({ context })) },
}];

for (const [name, rules, expected, adopted = false] of [
  ['legacy gate', rulesFor('gate / Merge Gate'), true],
  ['unprefixed legacy gate', rulesFor('Merge Gate'), true],
  ['classified gate', rulesFor('gate / AI Merge Gate'), false, true],
  ['both gates', rulesFor('gate / Merge Gate', 'gate / AI Merge Gate'), false, true],
  ['gates in separate rules', [...rulesFor('gate / Merge Gate'), ...rulesFor('gate / AI Merge Gate')], false, true],
  ['different classified context', rulesFor('gate / Merge Gate', 'other / AI Merge Gate'), true],
  ['unrequired classified context', [...rulesFor('gate / Merge Gate'), {
    type: 'other', parameters: { required_status_checks: [{ context: 'gate / AI Merge Gate' }] },
  }], true],
  ['no rules', [], false],
  ['unrelated required check', rulesFor('test'), false],
  ['missing parameters', [{ type: 'required_status_checks' }], false],
  ['non-string context', rulesFor(null, 42), false],
]) {
  test(`PR Auto-Merge rules: ${name}`, () => {
    assert.ok(gateQuery, 'uses the live base-branch rules endpoint');
    const result = spawnSync('jq', ['-r', gateQuery[1]], {
      input: JSON.stringify(rules), encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), `adopted=${adopted}\nready=${expected}`);
  });
}

test('PR Auto-Merge reports adopted rules as informational and missing rules as a warning', () => {
  const defer = workflow.match(/- name: Defer to the classified PR pipeline\n([\s\S]*?)(?=\n      - name: )/)[1];
  assert.ok(defer.includes("steps.gate.outputs.adopted == 'true'"));
  assert.ok(defer.includes('run: echo '));
  assert.ok(!defer.includes('::warning::'));
  const warning = workflow.match(/- name: Warn when no required Merge Gate is active\n([\s\S]*?)(?=\n      - name: )/)[1];
  assert.ok(warning.includes("steps.gate.outputs.ready != 'true'"));
  assert.ok(warning.includes("steps.gate.outputs.adopted != 'true'"));
  assert.ok(warning.includes('::warning::No active rule on $BASE requires a Merge Gate check; auto-merge not enabled.'));
});

test('PR Auto-Merge fails closed for unreadable rules', () => {
  assert.ok(gateQuery);
  for (const input of ['null', 'invalid JSON', '{"message":"Not Found"}']) {
    const result = spawnSync('jq', ['-r', gateQuery[1]], { input, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.ok(!result.stdout.includes('ready=true'));
  }
  assert.ok(!workflow.includes('continue-on-error'));
  const arming = workflow.match(/- name: Enable auto-merge\n([\s\S]*?)(?=\n      - name: )/)[1];
  assert.ok(arming.includes("steps.gate.outputs.ready == 'true'"));
  assert.ok(!workflow.includes('--admin'));
});

test('PR Auto-Merge stops when the live rules API fails', () => {
  const command = workflow.match(/run: (gh api "repos\/\$REPO\/rules\/branches\/\$BASE"[^\n]+)/)[1];
  const result = spawnSync('bash', ['-e', '-c', `gh() { return 1; }\n${command}`], {
    env: { PATH: process.env.PATH, GITHUB_OUTPUT: '/dev/stdout', REPO: 'owner/repo', BASE: 'main' },
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
});

test('PR Auto-Merge retains late human-review holds independently of the gate', () => {
  const hold = workflow.slice(workflow.indexOf('\n  hold:'));
  assert.ok(hold.includes("github.event.label.name == 'human:review'"));
  assert.ok(hold.includes('gh pr merge "$PR" --disable-auto'));
  assert.ok(!hold.includes('steps.gate.outputs'));
  const heldTransition = workflow.match(/- name: Turn auto-merge off for a held or major release\n([\s\S]*?)(?=\n  hold:)/)[1];
  assert.ok(heldTransition.includes("steps.state.outputs.state == 'held,armed'"));
  assert.ok(heldTransition.includes('gh pr merge "$PR" --disable-auto'));
  assert.ok(!heldTransition.includes('steps.gate.outputs'));
});
