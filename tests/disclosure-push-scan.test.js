'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const scanner = path.join(root, 'scripts/disclosure-push-scan.sh');
const precommit = readFileSync(path.join(root, 'precommit/shared.yaml'), 'utf8');
const stub = `#!/usr/bin/env bash
report=
logopts=
while (($#)); do
  case "$1" in
    --report-path) report="$2"; shift 2 ;;
    --log-opts=*) logopts="$(printf '%s' "$1" | sed 's/^[^=]*=//')"; shift ;;
    *) shift ;;
  esac
done
printf '%s\\n' "$logopts" >> "$GITLEAKS_ARGS_LOG"
if [[ -n "\${GITLEAKS_REPORT_JSON:-}" ]]; then
  printf '%s' "$GITLEAKS_REPORT_JSON" > "$report"
  exit "\${GITLEAKS_STATUS:-0}"
fi
if git log -p $logopts | grep -q '^+.*10\\.23\\.44\\.5'; then
  printf '[{"File":"address.txt","StartLine":1,"RuleID":"private-ipv4"}]' > "$report"
  exit 1
fi
printf '[]' > "$report"
`;

function fixture(t, commits = []) {
  const dir = mkdtempSync(path.join(tmpdir(), 'push-scan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'bin');
  mkdirSync(repo);
  mkdirSync(home);
  mkdirSync(bin);
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args,
  ], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const commit = (file, contents) => {
    const target = path.join(repo, file);
    mkdirSync(path.dirname(target), { recursive: true });
    if (contents === null) {
      rmSync(target, { force: true });
    } else {
      writeFileSync(target, contents);
    }
    git('add', '-A');
    git('commit', '-qm', `test: update ${file}`);
  };
  git('init', '-q', '-b', 'main');
  commit('README.md', 'base\n');
  const from = git('rev-parse', 'HEAD');
  git('switch', '-qc', 'pushed');
  for (const [file, contents] of commits) commit(file, contents);
  const to = git('rev-parse', 'HEAD');
  git('switch', '-qc', 'unrelated', from);
  commit('other.txt', 'not pushed\n');
  writeFileSync(path.join(bin, 'curl'), '#!/usr/bin/env bash\nprintf "%s" "$CURL_STATUS"\nprintf "%s\\n" "$*" >> "$CURL_ARGS_LOG"\n');
  writeFileSync(path.join(bin, 'gitleaks'), stub);
  chmodSync(path.join(bin, 'curl'), 0o755);
  chmodSync(path.join(bin, 'gitleaks'), 0o755);
  return { dir, repo, home, bin, from, to };
}

function run(fx, remote, env = {}) {
  return spawnSync('bash', [scanner], {
    cwd: fx.repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${fx.bin}:${process.env.PATH}`,
      HOME: fx.home,
      SHARED_CHECKS: root,
      PRE_COMMIT_REMOTE_URL: remote,
      PRE_COMMIT_FROM_REF: fx.from,
      PRE_COMMIT_TO_REF: fx.to,
      CURL_STATUS: '200',
      CURL_ARGS_LOG: path.join(fx.dir, 'curl-args'),
      GITLEAKS_ARGS_LOG: path.join(fx.dir, 'gitleaks-args'),
      ...env,
    },
  });
}

test('a private GitHub repository passes without running either scan', (t) => {
  const fx = fixture(t);
  const result = run(fx, 'git@github.com:example/private.git', { CURL_STATUS: '404' });

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(readFileSync(path.join(fx.dir, 'curl-args'), 'utf8'), /https:\/\/github\.com\/example\/private/);
  assert.throws(() => readFileSync(path.join(fx.dir, 'gitleaks-args')));
});

test('a public repository with a listed name fails without printing the name', (t) => {
  const fx = fixture(t, [['notes.txt', 'PRIVATE-NAME\n']]);
  mkdirSync(path.join(fx.home, '.config/gh-guard'), { recursive: true });
  writeFileSync(path.join(fx.home, '.config/gh-guard/identifiers.txt'), 'PRIVATE-NAME\n');
  const result = run(fx, 'https://github.com/example/public.git');

  assert.equal(result.status, 1);
  assert.match(result.stdout, /notes\.txt:1/);
  assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE-NAME/);
  assert.match(readFileSync(path.join(fx.dir, 'gitleaks-args'), 'utf8'), /--remerge-diff .*\.\./);
});

test('a missing identifier list refuses a public push and names its path', (t) => {
  const fx = fixture(t);
  const result = run(fx, 'ssh://git@github.com/example/public.git');

  assert.equal(result.status, 1);
  assert.match(result.stderr, /Identifier list missing, unreadable or empty:/);
  assert.match(result.stderr, /home\/\.config\/gh-guard\/identifiers\.txt/);
});

test('a finding added and removed inside the pushed range still fails safely', (t) => {
  const fx = fixture(t, [['address.txt', '10.23.44.5\n'], ['address.txt', null]]);
  const result = run(fx, 'https://github.com/example/public.git');

  assert.equal(result.status, 1);
  assert.match(result.stdout, /address\.txt:1 private-ipv4/);
  assert.doesNotMatch(result.stdout + result.stderr, /10\.23\.44\.5/);
  assert.match(readFileSync(path.join(fx.dir, 'gitleaks-args'), 'utf8'), /--remerge-diff .*\.\./);
});

test('a clean public pushed range passes', (t) => {
  const fx = fixture(t, [['notes.txt', '10.0.0.0/8 127.0.0.1 192.0.2.1 00:00:00:00:00:00 ff:ff:ff:ff:ff:ff\n']]);
  mkdirSync(path.join(fx.home, '.config/gh-guard'), { recursive: true });
  writeFileSync(path.join(fx.home, '.config/gh-guard/identifiers.txt'), 'INVENTED-NAME\n');
  const result = run(fx, 'ssh://git@github.com/example/public.git');

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(readFileSync(path.join(fx.dir, 'gitleaks-args'), 'utf8'), /--remerge-diff .*\.\./);
});

test('gitleaks findings print only path, line, and rule name', (t) => {
  const fx = fixture(t, [['notes.txt', 'clean\n']]);
  mkdirSync(path.join(fx.home, '.config/gh-guard'), { recursive: true });
  writeFileSync(path.join(fx.home, '.config/gh-guard/identifiers.txt'), 'INVENTED-NAME\n');
  const result = run(fx, 'https://github.com/example/public.git', {
    GITLEAKS_STATUS: '1',
    GITLEAKS_REPORT_JSON: JSON.stringify([{
      File: 'notes.txt', StartLine: 3, RuleID: 'sample-rule',
      Line: 'line with private sample text', Match: 'private sample text', Secret: 'private sample text',
    }]),
  });

  assert.equal(result.status, 1);
  assert.match(result.stdout, /notes\.txt:3 sample-rule/);
  assert.doesNotMatch(result.stdout + result.stderr, /private sample text/);
});

test('the shared pre-commit config keeps the requested pinned range hook', () => {
  assert.match(precommit, /repo: https:\/\/github\.com\/gitleaks\/gitleaks[\s\S]*?rev: v8\.30\.1[\s\S]*?id: gitleaks[\s\S]*?stages: \[pre-push\][\s\S]*?always_run: true[\s\S]*?pass_filenames: false/);
});
