'use strict';

// nix-focused-checks.sh: evaluate everything, then build only the checks whose
// derivation differs from the PR base. A fake `nix` on PATH covers the
// orchestration; the last test runs the real Nix comparison when nix is installed.
const assert = require('node:assert/strict');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const script = path.join(__dirname, '..', 'scripts', 'nix-focused-checks.sh');

const FAKE_NIX = `#!/bin/sh
case "$1 $2" in
  "flake check") exit 0 ;;
  "build --no-link") shift 5; echo "$@" > "$FAKE_DIR/built"; exit 0 ;;
esac
case "$*" in
  *builtins.currentSystem) echo x86_64-linux ;;
  *--json*)
    [ -f "$FAKE_DIR/base-fails" ] && exit 1
    cat "$FAKE_DIR/base.json" ;;
  *)
    printf '%s' "$BASE_DRVS" > "$FAKE_DIR/base-seen"
    if [ "$BASE_DRVS" = '{}' ]; then cat "$FAKE_DIR/all"; else cat "$FAKE_DIR/changed"; fi ;;
esac
`;

function run({ base = true, baseFails = false, changed = ['b'], all = ['a', 'b', 'c'], shard = '' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nfc-'));
  fs.writeFileSync(path.join(dir, 'nix'), FAKE_NIX, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'base.json'), '{"a":"/nix/store/a.drv"}');
  fs.writeFileSync(path.join(dir, 'changed'), changed.join('\n'));
  fs.writeFileSync(path.join(dir, 'all'), all.join('\n'));
  if (baseFails) fs.writeFileSync(path.join(dir, 'base-fails'), '');
  const baseDir = path.join(dir, 'base');
  if (base) fs.mkdirSync(baseDir);
  const r = spawnSync('bash', [script], {
    cwd: dir,
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE_DIR: dir, BASE_DIR: baseDir, BASE_SHA: 'abc', FOCUSED_CHECKS_SHARD: shard },
    encoding: 'utf8',
  });
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8').trim() : null);
  return { ...r, built: read('built'), baseSeen: read('base-seen') };
}

test('builds only the checks that differ from the base', () => {
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.baseSeen, '{"a":"/nix/store/a.drv"}');
  assert.equal(r.built, '.#checks.x86_64-linux.b');
  assert.match(r.stdout, /Building 1 checks whose derivation differs from abc/);
});

test('builds nothing when no check changed', () => {
  const r = run({ changed: [] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.built, null);
});

test('builds every check without a base checkout', () => {
  const r = run({ base: false });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.baseSeen, '{}');
  assert.equal(r.built, '.#checks.x86_64-linux.a .#checks.x86_64-linux.b .#checks.x86_64-linux.c');
});

test('builds every check and warns when the base does not evaluate', () => {
  const r = run({ baseFails: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.baseSeen, '{}');
  assert.match(r.stdout, /::warning::Base abc did not evaluate/);
  assert.equal(r.built, '.#checks.x86_64-linux.a .#checks.x86_64-linux.b .#checks.x86_64-linux.c');
});

test('shards the changed checks, not all of them', () => {
  const r = run({ changed: ['a', 'b', 'c'], shard: '2/2' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.built, '.#checks.x86_64-linux.b');
  assert.match(r.stdout, /Shard 2\/2 builds 1 of 3 checks/);
});

test('rejects a malformed shard', () => {
  const r = run({ shard: '3/2' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /focused_checks_shard must be i\/n/);
});

const hasNix = spawnSync('nix', ['--version']).status === 0;

test('real Nix: compares check derivations against the base', { skip: !hasNix && 'nix is not installed' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nfc-real-'));
  const flake = (b, extra) => `{ outputs = { self }: let mk = n: t: derivation { name = n; system = "x86_64-linux"; builder = "/bin/sh"; args = [ "-c" "echo \${t} > $out" ]; }; in { checks.x86_64-linux = { a = mk "a" "one"; b = mk "b" "${b}"; } // ${extra}; }; }`;
  const git = (cwd, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  const head = path.join(dir, 'head');
  fs.mkdirSync(head);
  git(head, 'init', '-q');
  fs.writeFileSync(path.join(head, 'flake.nix'), flake('two', '{}'));
  git(head, 'add', '.');
  git(head, 'commit', '-qm', 'base');
  git(dir, 'clone', '-q', head, path.join(dir, 'base'));
  fs.writeFileSync(path.join(head, 'flake.nix'), flake('three', '{ c = mk "c" "new"; }'));
  git(head, 'commit', '-qam', 'head');
  // Stand-in `nix build` so the test evaluates for real but builds nothing.
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const realNix = spawnSync('sh', ['-c', 'command -v nix'], { encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(bin, 'nix'), `#!/bin/sh\nif [ "$1" = build ]; then shift 5; echo "$@" > "${dir}/built"; exit 0; fi\nexec ${realNix} "$@"\n`, { mode: 0o755 });
  const r = spawnSync('bash', [script], {
    cwd: head,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, BASE_DIR: path.join(dir, 'base'), NIX_CONFIG: 'experimental-features = nix-command flakes' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(dir, 'built'), 'utf8').trim(), '.#checks.x86_64-linux.b .#checks.x86_64-linux.c');
});
