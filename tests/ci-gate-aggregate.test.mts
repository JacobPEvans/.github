import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const script = fileURLToPath(new URL('../scripts/ci-gate-aggregate.mts', import.meta.url));

function runAggregator(jobs: object, allowedSkips = '', allowedFailures = '') {
  return spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    env: {
      ...process.env,
      CI_GATE_JOBS: JSON.stringify(jobs),
      CI_GATE_ALLOWED_SKIPS: allowedSkips,
      CI_GATE_ALLOWED_FAILURES: allowedFailures,
    },
  });
}

test('a failed job through a symbolic link fails the gate', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ci-gate-aggregate-'));
  const linkedScript = join(directory, 'ci-gate-aggregate.mts');
  symlinkSync(script, linkedScript);

  try {
    const run = spawnSync(process.execPath, [linkedScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        CI_GATE_JOBS: JSON.stringify({ lint: { result: 'failure' } }),
        CI_GATE_ALLOWED_SKIPS: '',
        CI_GATE_ALLOWED_FAILURES: '',
      },
    });

    assert.equal(run.status, 1);
    assert.equal(run.stderr.trim(), 'Merge Gate failed: job "lint" returned failure.');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('unknown results fail with the job name and result', () => {
  const run = runAggregator({ detect_changes: { result: 'abandoned' } });

  assert.equal(run.status, 1);
  assert.equal(run.stderr.trim(), 'Merge Gate failed: job "detect_changes" returned unknown result "abandoned".');
});

test('cancelled jobs remain named failures', () => {
  const run = runAggregator({ changes: { result: 'cancelled' } });

  assert.equal(run.status, 1);
  assert.equal(run.stderr.trim(), 'Merge Gate failed: job "changes" returned cancelled.');
});

test('a cancelled job remains a failure even when its skip is allowed', () => {
  const run = runAggregator({ 'nix-build': { result: 'cancelled' } }, 'nix-build');

  assert.equal(run.status, 1);
  assert.equal(run.stderr.trim(), 'Merge Gate failed: job "nix-build" returned cancelled.');
});

test('successes and explicitly allowed skips and failures pass', () => {
  const run = runAggregator(
    {
      changes: { result: 'success' },
      lint: { result: 'skipped' },
      optional_check: { result: 'failure' },
    },
    'lint',
    'optional_check',
  );

  assert.equal(run.status, 0);
  assert.match(run.stdout, /Merge Gate passed/);
});

test('focused PR passes when ci succeeds and Molecule has no selected scenarios', () => {
  const run = runAggregator(
    {
      ci: { result: 'success' },
      molecule: { result: 'skipped' },
    },
    'molecule',
  );

  assert.equal(run.status, 0);
  assert.match(run.stdout, /Merge Gate passed: 2 jobs checked\./);
});

test('focused PR still fails if ci fails while Molecule has no selected scenarios', () => {
  const run = runAggregator(
    {
      ci: { result: 'failure' },
      molecule: { result: 'skipped' },
    },
    'molecule',
  );

  assert.equal(run.status, 1);
  assert.equal(run.stderr.trim(), 'Merge Gate failed: job "ci" returned failure.');
});
