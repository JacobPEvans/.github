import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/_shared-checks.yml', import.meta.url), 'utf8');
const hooks = readFileSync(new URL('../precommit/shared.yaml', import.meta.url), 'utf8');
const script = workflow.slice(workflow.lastIndexOf('        run: |\n') + '        run: |\n'.length).replace(/^ {10}/gm, '');

// Runs the workflow's script with a stub uvx that prints SKIP and its arguments, and fails when FAIL_ON is among them.
function run(env) {
  const bin = mkdtempSync(join(tmpdir(), 'shared-checks-'));
  try {
    writeFileSync(join(bin, 'uvx'), '#!/bin/sh\necho "SKIP=$SKIP $*"\ncase "$*" in *"$FAIL_ON"*) exit 1 ;; esac\n');
    chmodSync(join(bin, 'uvx'), 0o755);
    const result = spawnSync('bash', ['--norc', '-e', '-c', script], {
      encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: bin, FAIL_ON: 'nothing', NEVER: 'zizmor', CHANGED_ONLY: 'detect-private-key,actionlint', ...env },
    });
    return { status: result.status, passes: result.stdout.trim().split('\n') };
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

test('a pull request runs every hook on its changes, then the whole-repository hooks', () => {
  const { status, passes } = run({ PULL_REQUEST: 'true' });

  assert.equal(status, 0);
  assert.equal(passes.length, 2);
  assert.match(passes[0], /^SKIP=zizmor .* --from-ref HEAD\^1 --to-ref HEAD$/);
  assert.match(passes[1], /^SKIP=zizmor,detect-private-key,actionlint,markdownlint .* --all-files$/);
});

test('any other event judges the whole repository in one pass', () => {
  const { passes } = run({ PULL_REQUEST: 'false' });

  assert.equal(passes.length, 1);
  assert.match(passes[0], /^SKIP=zizmor,detect-private-key,actionlint .* --all-files$/);
});

test('a failure in the first pass still runs the second and fails the job', () => {
  const { status, passes } = run({ PULL_REQUEST: 'true', FAIL_ON: '--from-ref' });

  assert.equal(status, 1);
  assert.equal(passes.length, 2);
});

test('the workflow checks out every file the hooks read', () => {
  const read = [...hooks.matchAll(/\$SHARED_CHECKS\/([^"]+)"/g)].map((match) => match[1]);

  assert.ok(read.length > 0, 'the hooks name shared files');
  for (const path of read) {
    assert.ok(workflow.includes(`            ${path}\n`), `${path} is in the sparse checkout`);
  }
});

test('pre-push disclosure hooks do not run in the shared CI workflow', () => {
  assert.match(hooks, /id: gitleaks[\s\S]*?stages: \[pre-push\][\s\S]*?always_run: true[\s\S]*?pass_filenames: false/);
  assert.match(script, /checks --all-files/);
  assert.doesNotMatch(script, /--hook-stage\s+(?:push|pre-push)/);
});
