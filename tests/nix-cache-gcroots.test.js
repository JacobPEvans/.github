'use strict';

// The reusable workflow roots locally built check paths before cache-nix-action's
// save-time garbage collection. Exercise the exact inline workflow step so its
// selection and nix-store arguments stay covered without a standalone script.
const assert = require('node:assert/strict');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const workflowPath = path.join(__dirname, '..', '.github', 'workflows', '_nix-validate.yml');
const workflow = fs.readFileSync(workflowPath, 'utf8');
const stepName = 'Keep built outputs in the Nix cache';

test('a push with proof skips builds only on an exact cache hit', () => {
  for (const focused of [false, true]) {
    const step = focused ? 'Check focused flake checks' : 'Check flake';
    const condition = workflow.split('- name: ' + step + '\n')[1].split('\n')[0].split('if: ')[1];
    const expression = condition.replace(/\$\{\{|\}\}/g, '').replace('inputs.focused_checks', String(focused))
      .replace('inputs.cache_only', 'proof').replace('github.event_name', "'push'")
      .replace('steps.nix-cache.outputs.hit-primary-key', 'hit');
    const builds = new Function('hit', 'proof', 'return ' + expression);
    for (const hit of ['true', 'false', '']) {
      assert.equal(builds(hit, true), hit !== 'true');
      assert.equal(builds(hit, false), true);
    }
  }
});

function readStepScript() {
  const lines = workflow.split('\n');
  const nameIndex = lines.findIndex((line) => line === `      - name: ${stepName}`);
  assert.notEqual(nameIndex, -1, `${stepName} step exists`);
  assert.match(lines[nameIndex + 1], /^        if: steps\.nix-cache\.outcome == 'success' && github\.event_name != 'pull_request'$/);
  assert.equal(lines[nameIndex + 2], '        continue-on-error: true');

  const runIndex = lines.findIndex((line, index) => index > nameIndex && line === '        run: |');
  assert.notEqual(runIndex, -1, `${stepName} has an inline run block`);
  const body = [];
  for (const line of lines.slice(runIndex + 1)) {
    if (line.startsWith('          ')) body.push(line.slice(10));
    else if (line.trim() === '') body.push('');
    else break;
  }
  return body.join('\n');
}

const stepScript = readStepScript();

function runStep({ commands = {}, env = {}, cwd, unset = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ncg-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  for (const [name, contents] of Object.entries(commands)) {
    fs.writeFileSync(path.join(bin, name), contents, { mode: 0o755 });
  }

  const childEnv = { ...process.env, ...env, PATH: `${bin}:${process.env.PATH}`, FAKE_DIR: dir };
  for (const name of unset) delete childEnv[name];
  const result = spawnSync('bash', ['-c', stepScript], {
    cwd: cwd || dir,
    env: childEnv,
    encoding: 'utf8',
  });
  return { ...result, dir };
}

test('requires RUNNER_TEMP', () => {
  const result = runStep({ unset: ['RUNNER_TEMP'] });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /RUNNER_TEMP is not set/);
});

test('skips rooting when this system has no flake checks', () => {
  const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'ncg-runner-'));
  const result = runStep({
    commands: { nix: '#!/bin/sh\nexit 0\n' },
    env: { RUNNER_TEMP: runnerTemp },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /No checks for this system; nothing to keep/);
  assert.equal(fs.existsSync(path.join(runnerTemp, 'nix-cache-gcroots', 'built')), false);
  fs.rmSync(runnerTemp, { recursive: true, force: true });
});

test('roots locally built check paths and leaves substituted paths eligible for collection', () => {
  const commands = {
    nix: `#!/bin/bash
case "$1 $2" in
  "eval --raw") printf '%s\\n' /nix/store/check.drv; exit 0 ;;
  "path-info --stdin")
    while IFS= read -r path; do
      case "$path" in
        /nix/store/check-output|/nix/store/build-input) printf '%s ultimate\\n' "$path" ;;
        *) printf '%s cache-signature\\n' "$path" ;;
      esac
    done
    exit 0 ;;
  "path-info --recursive")
    shift 3
    for path in "$@"; do printf '%s 1073741824\\n' "$path"; done
    exit 0 ;;
esac
exit 1
`,
    'nix-store': `#!/bin/bash
case "$1" in
  --query)
    printf '%s\\n' /nix/store/check.drv /nix/store/input.drv /nix/store/check-output /nix/store/build-input /nix/store/substituted-output
    ;;
  --add-root) printf '%s\\n' "$@" > "$FAKE_DIR/root-args" ;;
  *) exit 1 ;;
esac
`,
  };
  const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'ncg-runner-'));
  const result = runStep({ commands, env: { RUNNER_TEMP: runnerTemp } });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Kept 2 locally built paths/);

  const rootArgs = fs.readFileSync(path.join(result.dir, 'root-args'), 'utf8').trim().split('\n');
  assert.deepEqual(rootArgs.slice(0, 3), ['--add-root', path.join(runnerTemp, 'nix-cache-gcroots', 'built'), '--realise']);
  assert.deepEqual(rootArgs.slice(3), ['/nix/store/check-output', '/nix/store/build-input']);
  fs.rmSync(runnerTemp, { recursive: true, force: true });
});

const hasNix = spawnSync('nix', ['--version']).status === 0;

test('real Nix: roots check outputs and build inputs but not unrelated outputs', { skip: !hasNix && 'nix is not installed' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ncg-real-'));
  const nixEnv = { ...process.env, NIX_CONFIG: 'experimental-features = nix-command flakes' };
  const nix = (...args) => spawnSync('nix', args, { cwd: dir, env: nixEnv, encoding: 'utf8' });
  const systemResult = nix('eval', '--impure', '--raw', '--expr', 'builtins.currentSystem');
  assert.equal(systemResult.status, 0, systemResult.stderr);
  const system = systemResult.stdout.trim();
  const tag = `${process.pid}-${Date.now()}`;

  fs.writeFileSync(path.join(dir, 'flake.nix'), `{ outputs = { self }: let
    mk = n: extra: derivation ({ name = "ncg-\${n}-${tag}"; system = "${system}"; builder = "/bin/sh"; args = [ "-c" "echo \${n} > $out" ]; } // extra);
    dep = mk "dep" { };
  in {
    stale = mk "stale" { };
    checks.${system} = { a = mk "a" { inherit dep; }; };
  }; }`);
  const gitInit = spawnSync('git', ['init', '-q'], { cwd: dir, encoding: 'utf8' });
  assert.equal(gitInit.status, 0, gitInit.stderr);
  const gitAdd = spawnSync('git', ['add', 'flake.nix'], { cwd: dir, encoding: 'utf8' });
  assert.equal(gitAdd.status, 0, gitAdd.stderr);

  const checkBuild = nix('build', '--no-link', '--print-out-paths', `.#checks.${system}.a`);
  assert.equal(checkBuild.status, 0, checkBuild.stderr);
  const checkOut = checkBuild.stdout.trim();
  const staleBuild = nix('build', '--no-link', '--print-out-paths', '.#stale');
  assert.equal(staleBuild.status, 0, staleBuild.stderr);
  const staleOut = staleBuild.stdout.trim();
  const depEval = nix('eval', '--raw', `.#checks.${system}.a.dep.outPath`);
  assert.equal(depEval.status, 0, depEval.stderr);
  const depOut = depEval.stdout.trim();

  const runnerTemp = path.join(dir, 'tmp');
  const rootResult = spawnSync('bash', ['-c', stepScript], {
    cwd: dir,
    env: { ...nixEnv, RUNNER_TEMP: runnerTemp },
    encoding: 'utf8',
  });
  assert.equal(rootResult.status, 0, rootResult.stdout + rootResult.stderr);
  assert.match(rootResult.stdout, /Kept 2 locally built paths/);

  const rootsFor = (storePath) => spawnSync('nix-store', ['--query', '--roots', storePath], {
    cwd: dir,
    env: nixEnv,
    encoding: 'utf8',
  });
  const checkRoots = rootsFor(checkOut);
  const depRoots = rootsFor(depOut);
  const staleRoots = rootsFor(staleOut);
  assert.equal(checkRoots.status, 0, checkRoots.stderr);
  assert.equal(depRoots.status, 0, depRoots.stderr);
  assert.equal(staleRoots.status, 0, staleRoots.stderr);
  assert.match(checkRoots.stdout, /nix-cache-gcroots/);
  assert.match(depRoots.stdout, /nix-cache-gcroots/);
  assert.doesNotMatch(staleRoots.stdout, /nix-cache-gcroots/);
  fs.rmSync(runnerTemp, { recursive: true, force: true });
});
