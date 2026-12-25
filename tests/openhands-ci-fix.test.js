import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (name) => readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8');
const workflow = read('openhands-ci-fix');

test('the conflict scan leaves out forks, mergeable pull requests and coding loop branches', () => {
  const [, fields, filter] = workflow.match(/--json (\S+) \\\n\s+--jq '([^']+)'/);
  const pr = (number, headRefName, mergeable = 'CONFLICTING', isCrossRepository = false) =>
    ({ number, headRefName, mergeable, isCrossRepository });
  const pulls = [
    pr(1, 'openhands/vikunja-12-fix'),
    pr(2, 'openhands/fix'),
    pr(3, 'feat/x', 'MERGEABLE'),
    pr(4, 'feat/y', 'CONFLICTING', true),
    pr(5, 'feat/z'),
  ];
  assert.deepEqual(fields.split(',').sort(), Object.keys(pulls[0]).sort());
  assert.deepEqual(JSON.parse(execFileSync('jq', [filter], { input: JSON.stringify(pulls) })), ['2', '5']);
});

for (const [name, job, branch] of [
  ['openhands-ci-fix', 'ci-fix', 'github.event.workflow_run.head_branch'],
  ['agent-pr-review-responder', 'respond', 'github.event.pull_request.head.ref'],
]) {
  test(`the job ${job} leaves out coding loop branches`, () => {
    const [, condition] = read(name).match(new RegExp(`\\n {2}${job}:\\n {4}if: (.+)`));
    assert.ok(condition.endsWith(`&& !startsWith(${branch}, 'openhands/vikunja-')`));
  });
}
