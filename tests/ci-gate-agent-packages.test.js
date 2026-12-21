import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

function parseYaml(text) {
  return JSON.parse(execFileSync(
    'python3',
    ['-c', 'import json, sys, yaml; print(json.dumps(yaml.load(sys.stdin, Loader=yaml.BaseLoader)))'],
    { input: text, encoding: 'utf8' },
  ));
}

const workflow = parseYaml(readFileSync(new URL('../.github/workflows/_ci-gate.yml', import.meta.url), 'utf8'));
const resolve = workflow.jobs.changes.steps.find((step) => step.id === 'resolve').run;

function filtersFor(env) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-gate-filters-'));
  const output = join(dir, 'github-output');
  try {
    execFileSync('bash', ['-c', resolve], { env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, ...env } });
    return parseYaml(readFileSync(output, 'utf8').split('\n').slice(1, -2).join('\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('every caller gets the agent-packages filter beside its own filters', () => {
  const paths = ['apm.yml', 'apm.lock.yaml', 'apm-policy.yml', '.claude/skills/**', '.agents/skills/**'];
  const callers = [
    [{ PROFILE: '', CALLER_FILTERS: '' }, ['markdown']],
    [{ PROFILE: 'tofu', CALLER_FILTERS: '' }, ['markdown', 'terraform', 'changed-all']],
    [{ PROFILE: '', CALLER_FILTERS: 'nix:\n  - "**.nix"\n' }, ['nix']],
  ];
  for (const [env, own] of callers) {
    const filters = filtersFor(env);
    assert.deepEqual(filters['agent-packages'], paths);
    assert.deepEqual(Object.keys(filters), [...own, 'agent-packages']);
  }
});
