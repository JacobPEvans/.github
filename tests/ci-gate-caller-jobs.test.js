'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/_ci-gate.yml'), 'utf8');
const gateJob = workflow.slice(workflow.indexOf('\n  gate:\n'));

test('caller job results are optional string inputs', () => {
  assert.match(workflow, /^      caller_jobs:\n(?:        .*\n)+?        type: string\n        required: false\n        default: ''$/m);
  assert.match(workflow, /^      caller_allowed_skips:\n(?:        .*\n)+?        type: string\n        required: false\n        default: ''$/m);
});

test('Merge Gate aggregates caller results with the shared aggregator and no allowed failures', () => {
  const step = gateJob.slice(gateJob.indexOf('- name: Aggregate caller results'));
  assert.notEqual(gateJob.indexOf('- name: Aggregate caller results'), -1);
  assert.ok(gateJob.indexOf('- name: Aggregate results') < gateJob.indexOf('- name: Aggregate caller results'));
  assert.match(step, /if: \$\{\{ inputs\.caller_jobs != '' \}\}/);
  assert.match(step, /CI_GATE_JOBS: \$\{\{ inputs\.caller_jobs \}\}/);
  assert.match(step, /CI_GATE_ALLOWED_SKIPS: \$\{\{ inputs\.caller_allowed_skips \}\}/);
  assert.match(step, /CI_GATE_ALLOWED_FAILURES: ''/);
  assert.match(step, /run: node \.gh-shared\/scripts\/ci-gate-aggregate\.mts/);
});
