import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const guardWorkflow = readFileSync(
  new URL('../.github/workflows/_agent-patch-guard.yml', import.meta.url),
  'utf8',
);
const gateWorkflow = readFileSync(
  new URL('../.github/workflows/_ci-gate.yml', import.meta.url),
  'utf8',
);
const rulesText = readFileSync(
  new URL('../configs/agent-patch-guard/rules.yml', import.meta.url),
  'utf8',
);

// The semgrep JS-suppression rule scans **/*.js, which includes this file, so
// the fixture for that rule is assembled at runtime instead of written
// literally anywhere in this test.
const jsDirective = ['eslint', '-disable'].join('');

function stepScript(workflow, name) {
  const start = workflow.indexOf(`- name: ${name}`);
  assert.ok(start > 0, `step "${name}" exists in the workflow`);
  const next = workflow.indexOf('\n      - ', start + 1);
  const step = workflow.slice(start, next === -1 ? workflow.length : next);
  const run = step.match(/\n        run: \|\n([\s\S]*)$/);
  assert.ok(run, `step "${name}" has an inline run script`);
  return run[1];
}

// Runs an extracted step script the way GitHub Actions runs `shell: bash`:
// bash -e -o pipefail. GITHUB_OUTPUT points into a temp file whose key=value
// lines come back as an object.
function runScript(t, script, env = {}, options = {}) {
  const directory = options.directory ?? mkdtempSync(join(tmpdir(), 'agent-patch-guard-'));
  if (!options.directory) t.after(() => rmSync(directory, { recursive: true, force: true }));
  const output = join(directory, 'github-output');
  const run = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
    cwd: options.cwd ?? directory,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, GITHUB_OUTPUT: output, ...env },
  });
  const outputs = {};
  if (existsSync(output)) {
    for (const line of readFileSync(output, 'utf8').match(/.+/g) ?? []) {
      const eq = line.indexOf('=');
      outputs[line.slice(0, eq)] = line.slice(eq + 1);
    }
  }
  return { run, outputs };
}

// ---------------------------------------------------------------------------
// Gate wiring
// ---------------------------------------------------------------------------

test('the gate declares the toggle with a true default and calls the reusable', () => {
  assert.match(gateWorkflow, /agent_patch_guard:\n {8}description: >-[\s\S]*? {8}default: true\n/);
  assert.match(
    gateWorkflow,
    /agent-patch-guard:\n {4}name: Agent Patch Guard\n {4}if: \$\{\{ inputs\.agent_patch_guard && \(github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group'\) \}\}\n {4}uses: \.\/\.github\/workflows\/_agent-patch-guard\.yml\n/,
  );
});

test('the reusable guard runs on pull requests and merge groups', () => {
  assert.match(
    guardWorkflow,
    /^    if: \$\{\{ github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group' \}\}$/m,
  );
  assert.match(guardWorkflow, /^    timeout-minutes: 2$/m);
});

test('the Merge Gate needs the guard job and tolerates its event-based skips', () => {
  const needs = gateWorkflow.match(/needs: &gate-needs \[[^\]]*agent-patch-guard[^\]]*\]/);
  assert.ok(needs, `gate.needs lists agent-patch-guard: ${gateWorkflow.match(/    needs: &gate-needs \[[^\]]+/)}`);
  const skips = gateWorkflow.match(/CI_GATE_ALLOWED_SKIPS: >-([\s\S]*?)\n {10}CI_GATE_ALLOWED_FAILURES/);
  assert.ok(skips, 'allowed-skips block found');
  assert.match(skips[1], /agent-patch-guard/);
});

test('the reusable is a workflow_call with exactly the standard permissions', () => {
  assert.match(guardWorkflow, /^on:\n {2}workflow_call:/m);
  const blocks = [...guardWorkflow.matchAll(/(^|\n)( {0,4})permissions:\n((?: +[a-z-]+: [a-z]+\n)+)/g)];
  assert.ok(blocks.length >= 2, 'workflow and job permission blocks present');
  for (const [, , , block] of blocks) {
    assert.deepEqual(
      block.trim().split('\n').map((line) => line.trim()).sort(),
      ['contents: read', 'pull-requests: read'],
      `permissions block limited to the standard grant:\n${block}`,
    );
  }
});

test('the semgrep pin is an immutable-style release tag, not a moving one', () => {
  const tag = guardWorkflow.match(/default: (\d+\.\d+\.\d+)\n/);
  assert.ok(tag, `semgrep_tag default found: ${guardWorkflow.match(/default: \d+[^\n]*/)}`);
  assert.equal(tag[1], '1.184.0');
  assert.match(guardWorkflow, /"semgrep==\$\{SEMGREP_VERSION\}"/);
});

test('no workflow step bind-mounts a workspace or runner path into a container', () => {
  for (const [name, text] of [['_agent-patch-guard.yml', guardWorkflow], ['_ci-gate.yml', gateWorkflow]]) {
    assert.doesNotMatch(text, /docker run[\s\S]{0,200}?-v\s/, `${name} has no docker run -v`);
  }
});

// ---------------------------------------------------------------------------
// Rung 1 / 4 check steps: deleted tests and added scripts
// ---------------------------------------------------------------------------

test('a deleted test file and an added script are warnings, and the steps pass', (t) => {
  for (const [name, env, line] of [
    ['Check deleted test files', { DELETED: JSON.stringify(['src/legacy.test.js']) }, '::warning file=src/legacy.test.js::PR deleted a test file'],
    ['Check added scripts', { ADDED: JSON.stringify(['bin/provision.py']) }, '::warning file=bin/provision.py::PR added a script under scripts/ or bin/'],
  ]) {
    const { run } = runScript(t, stepScript(guardWorkflow, name), env);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), line);
  }
});

// ---------------------------------------------------------------------------
// Rung 2 reporting: semgrep findings transform
// ---------------------------------------------------------------------------

const findingsFixture = JSON.stringify({
  results: [
    { check_id: 'agent-patch-guard-python-suppression', path: 'pkg/app.py', start: { line: 12 }, extra: { message: 'Agent added a Python suppression' } },
    { check_id: 'agent-patch-guard-terraform-external-data', path: 'infra/main.tf', start: { line: 3 }, extra: { message: 'Agent added a Terraform data external block' } },
  ],
});

// Writes a findings file the way the semgrep step's --output produces one.
function findingsFile(t, content) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-patch-guard-sg-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'semgrep-findings.json');
  writeFileSync(file, content);
  return file;
}

test('semgrep findings become warnings with rule, path and line, and the step passes', (t) => {
  const { run } = runScript(t, stepScript(guardWorkflow, 'Check semgrep findings'), {
    FINDINGS: findingsFile(t, findingsFixture),
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /::warning file=pkg\/app\.py,line=12,title=agent-patch-guard-python-suppression::Agent added a Python suppression/);
  assert.match(run.stdout, /::warning file=infra\/main\.tf,line=3,/);
});

// ---------------------------------------------------------------------------
// Rung 3: assertion-count drop on modified test files (real git fixture)
// ---------------------------------------------------------------------------

// Builds a git repo where `file` has `baseContent` at base and `headContent`
// at HEAD; returns the fixture directory and the base SHA.
function gitFixture(t, file, baseContent, headContent) {
  const directory = mkdtempSync(join(tmpdir(), 'agent-patch-guard-git-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const git = (...args) => spawnSync('git', args, { cwd: directory, encoding: 'utf8' });
  const runGit = (...args) => {
    const result = git(...args);
    assert.equal(result.status, 0, `${args.join(' ')}\n${result.stderr}`);
    return result;
  };
  for (const args of [
    ['init', '-q', '-b', 'main'],
    ['config', 'user.email', 'test@example.com'],
    ['config', 'user.name', 'Test'],
  ]) runGit(...args);
  const write = (content) => {
    const target = join(directory, file);
    mkdirSync(target.slice(0, target.lastIndexOf('/')), { recursive: true });
    writeFileSync(target, content);
    runGit('add', file);
  };
  write(baseContent);
  runGit('commit', '-qm', 'base');
  write(headContent);
  runGit('commit', '-qam', 'head');
  const base = runGit('rev-parse', 'HEAD~1');
  return { directory, base: base.stdout.trim() };
}

const baseTest = 'a();\nassert x;\nself.assertEqual(1, 1);\nexpect(z).toBe(2);\n';
const shrunkTest = 'a();\nassert x;\n';

test('merge-group diff detection uses the event base and head SHA pair', (t) => {
  const fixture = gitFixture(t, 'pkg/first.test.js', 'before();\n', 'middle();\n');
  const runGit = (...args) => {
    const result = spawnSync('git', args, { cwd: fixture.directory, encoding: 'utf8' });
    assert.equal(result.status, 0, `${args.join(' ')}\n${result.stderr}`);
    return result;
  };
  const queuedFile = join(fixture.directory, 'pkg/queued.test.js');
  writeFileSync(queuedFile, 'queued();\n');
  runGit('add', 'pkg/queued.test.js');
  runGit('commit', '-qm', 'test: add queued test fixture');
  writeFileSync(queuedFile, 'queued();\nassert queued;\n');
  runGit('add', 'pkg/queued.test.js');
  runGit('commit', '-qm', 'test: update queued test fixture');
  const queuedHead = runGit('rev-parse', 'HEAD').stdout.trim();

  const script = stepScript(guardWorkflow, 'Resolve PR base commit and modified files');
  const { run, outputs } = runScript(t, script, {
    EVENT_NAME: 'merge_group',
    BASE_SHA_EVENT: fixture.base,
    HEAD_SHA_EVENT: queuedHead,
  }, { directory: fixture.directory, cwd: fixture.directory });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(outputs.sha, fixture.base);
  assert.deepEqual(JSON.parse(outputs.modified), ['pkg/first.test.js']);
  assert.match(guardWorkflow, /BASE_SHA_EVENT: \$\{\{ github\.event\.merge_group\.base_sha \|\| github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(guardWorkflow, /HEAD_SHA_EVENT: \$\{\{ github\.event\.merge_group\.head_sha \|\| github\.sha \}\}/);
  assert.match(guardWorkflow, /base: \$\{\{ github\.event_name == 'merge_group' && github\.event\.merge_group\.base_sha \|\| '' \}\}/);
  assert.match(guardWorkflow, /ref: \$\{\{ github\.event_name == 'merge_group' && github\.event\.merge_group\.head_sha \|\| '' \}\}/);
});

test('a modified test file that loses assertions is a warning, and the step passes', (t) => {
  const { directory, base } = gitFixture(t, 'pkg/calc.test.js', baseTest, shrunkTest);
  const script = stepScript(guardWorkflow, 'Check assertion counts in modified test files');
  const { run } = runScript(t, script, {
    BASE_SHA: base, MODIFIED: JSON.stringify(['pkg/calc.test.js']),
  }, { directory, cwd: directory });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /::warning file=pkg\/calc\.test\.js::PR dropped assertions in a test file \(3 -> 1\)/);
});

test('an equal or grown assertion count passes, and new or non-test files are ignored', (t) => {
  const script = stepScript(guardWorkflow, 'Check assertion counts in modified test files');
  const grown = gitFixture(t, 'pkg/calc.test.js', baseTest, `${baseTest}expect(w).toBe(3);\n`);
  const grownRun = runScript(t, script, {
    BASE_SHA: grown.base, MODIFIED: JSON.stringify(['pkg/calc.test.js']),
  }, { directory: grown.directory, cwd: grown.directory });
  assert.equal(grownRun.run.stdout, '');

  const addedFile = gitFixture(t, 'pkg/new.test.js', 'x();\n', 'x();\nassert(x);\n');
  const addedRun = runScript(t, script, {
    BASE_SHA: addedFile.base, MODIFIED: JSON.stringify(['src/other.js']),
  }, { directory: addedFile.directory, cwd: addedFile.directory });
  assert.equal(addedRun.run.stdout, '', 'a file not in the modified list is not counted');

  const nonTest = gitFixture(t, 'src/app.js', baseTest, 'a();\n');
  const nonTestRun = runScript(t, script, {
    BASE_SHA: nonTest.base, MODIFIED: JSON.stringify(['src/app.js']),
  }, { directory: nonTest.directory, cwd: nonTest.directory });
  assert.equal(nonTestRun.run.stdout, '', 'a non-test path is not counted');
});

test('the assertion-count rung stays a 15-line shell body', () => {
  const script = stepScript(guardWorkflow, 'Check assertion counts in modified test files');
  const lines = script.split('\n').filter((line) => line.trim() && !line.trim().startsWith('#'));
  assert.ok(lines.length <= 15, `assertion-count shell body has ${lines.length} lines`);
});

// ---------------------------------------------------------------------------
// Semgrep rules: fixture emulation
//
// The authoritative run is the pinned semgrep container in CI (pattern-regex,
// unanchored search). These fixtures emulate exactly that semantics with JS
// RegExp on the rules file's own patterns, so a typo in a rule cannot pass
// this suite silently.
// ---------------------------------------------------------------------------

function parseRules(source) {
  const rules = {};
  const blocks = source.split(/^ {2}- id: /m).slice(1);
  for (const block of blocks) {
    const id = block.slice(0, block.indexOf('\n')).trim();
    const raw = block.match(/^ {4}pattern-regex: (.+)$/m);
    assert.ok(raw, `rule ${id} has a pattern-regex`);
    // YAML single-quoted scalars escape '' -> '; the fixtures below contain
    // no quotes, so stripping the surrounding quotes is enough to recover the
    // regex semgrep will compile.
    const value = raw[1].trim();
    assert.match(value, /^'[^']*'$/, `rule ${id} pattern is a single-quoted scalar`);
    const include = [...block.matchAll(/^ {8}- "(.+)"$/gm)].map((m) => m[1]);
    assert.ok(include.length > 0, `rule ${id} scopes paths.include`);
    rules[id] = { pattern: value.slice(1, -1).replaceAll("''", "'"), include };
  }
  return rules;
}

const ruleFixtures = {
  'agent-patch-guard-terraform-external-data': {
    matches: ['data "external" "runner" {\n  program = ["${path.module}/query.sh"]\n}'],
    misses: ['resource "external" "x" {}', 'data "http" "spec" {}'],
  },
  'agent-patch-guard-tflint-suppression': {
    matches: ['# tflint-ignore: aws_instance_invalid_type\nresource "aws_instance" "x" {}', '# tflint-ignore-file: module_version'],
    misses: ['resource "aws_instance" "x" {}'],
  },
  'agent-patch-guard-python-suppression': {
    matches: ['x = load()  # noqa: E501', 'token = get_token()  # nosec', 'y: int = q()  # type: ignore[union-attr]', 'def f():  # pragma: no cover'],
    misses: ['def covered():\n    return 1'],
  },
  'agent-patch-guard-shell-suppression': {
    matches: ['rm -rf "$dir" # shellcheck disable=SC2115'],
    misses: ['rm -rf "$dir"'],
  },
  'agent-patch-guard-js-suppression': {
    matches: [`// ${jsDirective}-next-line no-console\nconsole.log(1);`],
    misses: ['// eslint config lives in the root', 'console.log(1);'],
  },
  'agent-patch-guard-yaml-suppression': {
    matches: ['tags:\n  - skip_ansible_lint', 'tasks:\n  - name: x  # noqa: yaml[line-length]'],
    misses: ['tags:\n  - always'],
  },
  'agent-patch-guard-python-test-skip': {
    matches: ['@pytest.mark.skip(reason="flaky")', '@pytest.mark.xfail', 'pytest.skip("later")', '@unittest.skip("old")'],
    misses: ['def test_xfail_case():\n    assert True', 't.Skipf("no")'],
  },
  'agent-patch-guard-go-test-skip': {
    matches: ['func TestX(t *testing.T) {\n\tt.Skip("wip")\n}'],
    misses: ['t.Skipf("formatted %s", x)', 'func skipper() {}'],
  },
};

test('every rule matches its guard fixture and no benign fixture', () => {
  const rules = parseRules(rulesText);
  assert.deepEqual(Object.keys(ruleFixtures).sort(), Object.keys(rules).sort());
  for (const [id, { matches, misses }] of Object.entries(ruleFixtures)) {
    const re = new RegExp(rules[id].pattern);
    for (const sample of matches) assert.ok(re.test(sample), `${id} should match: ${JSON.stringify(sample)}`);
    for (const sample of misses) assert.ok(!re.test(sample), `${id} should not match: ${JSON.stringify(sample)}`);
  }
});

test('the YAML rule excludes the guard rule directory and workflow files so the rules do not self-match', () => {
  assert.match(rulesText, /exclude:\n {8}- "configs\/agent-patch-guard\/\*\*"\n {8}- "\.github\/workflows\/\*\*"/);
});

// Emulates the guard's own artifacts being scanned: every file this feature
// ships is checked against each rule whose paths include it, the way semgrep
// sees them in this repo's own CI (rules.yml and the workflows are excluded
// from the YAML rule; the test file carries no literal directive anywhere).
// Any hit here would warn on every change to them.
test('the guard artifacts on this hub repo trip none of the rules', () => {
  const artifacts = [
    '.github/workflows/_agent-patch-guard.yml',
    '.github/workflows/_ci-gate.yml',
    'configs/agent-patch-guard/rules.yml',
    'tests/agent-patch-guard.test.js',
  ];
  const rules = parseRules(rulesText);
  const re = (id) => new RegExp(rules[id].pattern);
  const hits = [];
  for (const file of artifacts) {
    const content = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const [id, { include }] of Object.entries(rules)) {
      const includeMatch = include.some((glob) => {
        const source = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '(?:.*/)?').replace(/\*/g, '[^/]*');
        return new RegExp(`^${source}$`).test(file);
      });
      if (!includeMatch) continue;
      if (id === 'agent-patch-guard-yaml-suppression') {
        if (file === 'configs/agent-patch-guard/rules.yml' || file.startsWith('.github/workflows/')) continue;
      }
      if (re(id).test(content)) hits.push(`${id} matched ${file}`);
    }
  }
  assert.deepEqual(hits, []);
});
