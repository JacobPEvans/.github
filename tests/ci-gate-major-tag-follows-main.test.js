'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const WORKFLOWS = path.join(__dirname, '../.github/workflows');
const gateWorkflow = fs.readFileSync(path.join(WORKFLOWS, '_ci-gate.yml'), 'utf8');
const promotionWorkflow = fs.readFileSync(path.join(WORKFLOWS, 'promote-major-tag.yml'), 'utf8');
const jobStart = gateWorkflow.indexOf('\n  major-tag-follows-main:\n');
const job = jobStart === -1 ? '' : gateWorkflow.slice(jobStart + 1);

const appTokenStep = [
  '      - name: Mint the App token',
  '        id: app-token',
  '        uses: actions/create-github-app-token@64ab729a6294000f5aa4a4bc0b73d1f32bc45510 # v3',
  '        with:',
  '          client-id: ${{ vars.GH_ACTION_RELEASE_PLEASE_APP_ID }}',
  '          private-key: ${{ secrets.GH_ACTION_RELEASE_PLEASE_PRIVATE_KEY }}',
  '          permission-contents: write',
  '          permission-workflows: write',
].join('\n');

test('the reusable input is an opt-in boolean described in the header', () => {
  assert.match(gateWorkflow, /^#   major_tag_follows_main -> .*$/m);
  assert.match(
    gateWorkflow,
    /^      major_tag_follows_main:\n        description: >-\n(?:          .*\n)+        type: boolean\n        required: false\n        default: false$/m,
  );
  assert.match(
    gateWorkflow,
    /^      GH_ACTION_RELEASE_PLEASE_PRIVATE_KEY:\n        description: >-\n(?:          .*\n)+        required: false$/m,
  );
});

test('major tag follows main only after the Merge Gate succeeds on a default-branch push', () => {
  assert.notEqual(jobStart, -1, 'major-tag-follows-main job exists');
  assert.match(
    job,
    /^  major-tag-follows-main:\n    name: Major Tag Follows Main\n    needs: gate\n    if: \$\{\{ inputs\.major_tag_follows_main && github\.event_name == 'push' && github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\) && needs\.gate\.result == 'success' \}\}$/m,
  );
  assert.match(job, /^    concurrency:\n      group: major-tag-follows-main-\$\{\{ github\.repository \}\}\n      cancel-in-progress: false$/m);

  const gateJob = gateWorkflow.match(/^  gate:\n([\s\S]*?)(?=^  [a-z0-9_-]+:|\s*$)/m)?.[1] ?? '';
  assert.doesNotMatch(gateJob, /major-tag-follows-main/);
});

test('the job copies the App authentication step and uses its token without a checkout', () => {
  assert.ok(promotionWorkflow.includes(appTokenStep), 'promotion workflow auth step is unchanged');
  assert.ok(job.includes(appTokenStep), 'major-tag job reuses the exact auth step');
  assert.doesNotMatch(job, /uses: actions\/checkout@/);
  assert.match(job, /GH_TOKEN: \$\{\{ steps\.app-token\.outputs\.token \}\}/);
});

test('the highest exact vN tag moves only when it is an ancestor of the pushed commit', () => {
  assert.match(job, /awk '\/\^v\[0-9\]\+\$\/'/);
  assert.match(job, /::notice::[^\n]*person[^\n]*first major tag/);
  assert.match(job, /compare\/\$tag\.\.\.\$TARGET_SHA/);
  assert.match(job, /"\$status" != ahead && "\$status" != identical/);
  assert.match(job, /gh api -X PATCH "repos\/\$REPO\/git\/refs\/tags\/\$tag" -f sha="\$TARGET_SHA"/);
});
