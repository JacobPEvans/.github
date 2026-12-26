'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const WORKFLOWS = path.join(__dirname, '../.github/workflows');
const gateWorkflow = fs.readFileSync(path.join(WORKFLOWS, '_ci-gate.yml'), 'utf8');
const promotionWorkflow = fs.readFileSync(path.join(WORKFLOWS, 'promote-major-tag.yml'), 'utf8');
const jobStart = gateWorkflow.indexOf('\n  major-tag:\n');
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

test('the App key stays in a hosted job of its own that passes the steps of the gate first, on a default-branch push', () => {
  assert.notEqual(jobStart, -1, 'major-tag job exists');
  const gate = gateWorkflow.slice(gateWorkflow.indexOf('\n  gate:\n'), jobStart);
  assert.doesNotMatch(gate, /PRIVATE_KEY/, 'the gate may run on own runners, so it names no key');
  assert.match(job, /^    needs: \*gate-needs$/m);
  assert.match(job, /^    runs-on: ubuntu-[\d.]+$/m);
  assert.ok(job.includes("if: ${{ always() && inputs.major_tag_follows_main && github.event_name == 'push' && github.ref == format('refs/heads/{0}', github.event.repository.default_branch) }}"));
  assert.match(job, /steps:\n      - \*gate-node\n      - \*gate-scripts\n      - \*gate-results\n      - \*gate-caller-results\n/,
    'the gate decides before the key is used');
});

test('the job copies the App authentication step and uses its token for the API calls', () => {
  assert.ok(promotionWorkflow.includes(appTokenStep), 'promotion workflow auth step is unchanged');
  assert.ok(job.includes(appTokenStep), 'the job reuses the exact auth step');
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
