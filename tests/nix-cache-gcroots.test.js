'use strict';

// nix-cache-gcroots.sh: root the outputs this runner built for the current
// system's checks so cache-nix-action's pre-save garbage collection keeps them.
// The real-Nix test builds a toy flake, collects garbage and checks what survived.
const assert = require('node:assert/strict');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const script = path.join(__dirname, '..', 'scripts', 'nix-cache-gcroots.sh');

test('needs RUNNER_TEMP', () => {
  const env = { ...process.env };
  delete env.RUNNER_TEMP;
  const r = spawnSync('bash', [script], { env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /RUNNER_TEMP is not set/);
});

test('keeps nothing when the flake has no checks for this system', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ncg-'));
  fs.writeFileSync(path.join(dir, 'nix'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const r = spawnSync('bash', [script], {
    cwd: dir,
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /No checks for this system/);
});

const hasNix = spawnSync('nix', ['--version']).status === 0;

test('real Nix: built check outputs and their local inputs survive garbage collection', { skip: !hasNix && 'nix is not installed' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ncg-real-'));
  const nixEnv = { ...process.env, NIX_CONFIG: 'experimental-features = nix-command flakes' };
  const nix = (...args) => spawnSync('nix', args, { cwd: dir, env: nixEnv, encoding: 'utf8' });
  const tag = `${process.pid}-${Date.now()}`;
  const system = nix('eval', '--impure', '--raw', '--expr', 'builtins.currentSystem').stdout;
  // `dep` is a build input of check `a` only (no runtime reference); `stale` is built but no check needs it.
  fs.writeFileSync(path.join(dir, 'flake.nix'), `{ outputs = { self }: let
    mk = n: extra: derivation ({ name = "ncg-\${n}-${tag}"; system = "${system}"; builder = "/bin/sh"; args = [ "-c" "echo \${n} > $out" ]; } // extra);
    dep = mk "dep" { };
  in {
    stale = mk "stale" { };
    checks.${system} = { a = mk "a" { inherit dep; }; };
  }; }`);
  for (const args of [['init', '-q'], ['add', '.']]) spawnSync('git', args, { cwd: dir });
  const build = nix('build', '--no-link', '--print-out-paths', `.#checks.${system}.a`, '.#stale');
  assert.equal(build.status, 0, build.stderr);
  const [checkOut, staleOut] = build.stdout.trim().split('\n');
  const depOut = nix('eval', '--raw', `.#checks.${system}.a.dep.outPath`).stdout;

  const runnerTemp = path.join(dir, 'tmp');
  const r = spawnSync('bash', [script], { cwd: dir, env: { ...nixEnv, RUNNER_TEMP: runnerTemp }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Kept 2 locally built paths/);

  for (const p of [checkOut, depOut, staleOut]) nix('store', 'delete', p);
  assert.ok(fs.existsSync(checkOut), 'the check output is rooted');
  assert.ok(fs.existsSync(depOut), "the check's locally built input is rooted");
  assert.ok(!fs.existsSync(staleOut), 'a build no check needs is still garbage');
  fs.rmSync(runnerTemp, { recursive: true, force: true });
});
