import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('../scripts/run-pip-audit.sh', import.meta.url));

// `dirs` maps each PYTHON_DIRS entry to its pyproject.toml contents, or null
// for a directory without one. Stand-ins for uv and uvx record their arguments.
function run(dirs, env) {
  const dir = mkdtempSync(join(tmpdir(), 'run-pip-audit-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const calls = join(dir, 'calls.txt');
  for (const name of ['uv', 'uvx']) {
    writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> '${calls}'\n`, { mode: 0o755 });
  }
  const workspace = join(dir, 'workspace');
  for (const [name, contents] of Object.entries(dirs)) {
    mkdirSync(join(workspace, name), { recursive: true });
    if (contents !== null) {
      writeFileSync(join(workspace, name, 'pyproject.toml'), contents);
    }
  }
  try {
    const result = spawnSync('bash', [script], {
      encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH}`, GITHUB_WORKSPACE: workspace, ...env },
    });
    const logged = (() => {
      try {
        return readFileSync(calls, 'utf8');
      } catch {
        return '';
      }
    })();
    return { ...result, logged };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('space-separated IGNORE_VULNS reach the audit call as one --ignore-vuln flag each', () => {
  const result = run(
    { pkg: '[project]\nname = "pkg"\n' },
    { PYTHON_DIRS: 'pkg', IGNORE_VULNS: 'CVE-2026-1111 GHSA-2222-3333-4444' },
  );

  assert.equal(result.status, 0);
  assert.deepEqual(result.logged.match(/--ignore-vuln \S+/g), [
    '--ignore-vuln CVE-2026-1111',
    '--ignore-vuln GHSA-2222-3333-4444',
  ]);
  assert.ok(
    result.logged.includes(
      'uvx pip-audit --progress-spinner=off --desc --disable-pip --no-deps '
      + '--ignore-vuln CVE-2026-1111 --ignore-vuln GHSA-2222-3333-4444 -r requirements.txt',
    ),
  );
});

test('a directory without pyproject.toml is announced and never reaches uv or uvx', () => {
  const result = run({ scripts: null }, { PYTHON_DIRS: 'scripts' });

  assert.equal(result.status, 0);
  assert.match(result.stdout, /^::notice::scripts has no pyproject\.toml/m);
  assert.equal(result.logged, '');
});
