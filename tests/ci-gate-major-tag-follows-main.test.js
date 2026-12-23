'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const WORKFLOWS = path.join(__dirname, '../.github/workflows');
const gateWorkflow = fs.readFileSync(path.join(WORKFLOWS, '_ci-gate.yml'), 'utf8');
const promotionWorkflow = fs.readFileSync(path.join(WORKFLOWS, 'promote-major-tag.yml'), 'utf8');
const jobStart = gateWorkflow.indexOf('\n  gate:\n');
const job = jobStart === -1 ? '' : gateWorkflow.slice(jobStart + 1);

const appTokenStep = [
  '      - name: Mint the App token',
  '        id: app-token',
  '        uses: actions/create-github-app-token@64ab729a6294000f5aa4a4bc0b73d1f32bc45510 # v3.3.0',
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

test('major tag steps run in the gate job only after it succeeds on a default-branch push', () => {
  assert.notEqual(jobStart, -1, 'gate job exists');
  assert.doesNotMatch(gateWorkflow, /^  major-tag-follows-main:/m);
  const cond = "if: ${{ success() && inputs.major_tag_follows_main && github.event_name == 'push' && github.ref == format('refs/heads/{0}', github.event.repository.default_branch) }}";
  assert.equal(job.split(cond).length - 1, 2, 'both steps carry the success and default-branch condition');
  assert.ok(job.indexOf('- name: Aggregate results') < job.indexOf('- name: Mint the App token'));
});

test('the job copies the App authentication step and uses its token for the API calls', () => {
  assert.ok(promotionWorkflow.includes(appTokenStep), 'promotion workflow auth step is unchanged');
  const withoutIf = job.replace(/(        id: app-token\n)        if: .*\n/, '$1');
  assert.ok(withoutIf.includes(appTokenStep), 'gate job reuses the exact auth step');
  assert.match(job, /GH_TOKEN: \$\{\{ steps\.app-token\.outputs\.token \}\}/);
});

test('the highest exact vN tag moves only when it is an ancestor of the pushed commit', () => {
  assert.match(job, /awk '\/\^v\[0-9\]\+\$\/'/);
  assert.match(job, /compare\/\$tag\.\.\.\$TARGET_SHA/);
  assert.match(job, /"\$status" != ahead && "\$status" != identical/);
  assert.match(job, /gh api -X PATCH "repos\/\$REPO\/git\/refs\/tags\/\$tag" -f sha="\$TARGET_SHA"/);
});

test('a missing major tag is created at the pushed commit from the highest release major, else v0', () => {
  assert.match(job, /awk '\/\^v\[0-9\]\+\[\.\]\[0-9\]\+\[\.\]\[0-9\]\+\$\/'/);
  assert.ok(job.includes('tag="${release%%.*}"'));
  assert.ok(job.includes('tag="${tag:-v0}"'));
  assert.ok(job.includes('gh api -X POST "repos/$REPO/git/refs" -f ref="refs/tags/$tag" -f sha="$TARGET_SHA"'));
  assert.doesNotMatch(job, /a person must create the first major tag/);
});
