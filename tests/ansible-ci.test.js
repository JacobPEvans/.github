'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const test = require('node:test');

const ansibleCi = readFileSync('.github/workflows/_ansible-ci.yml', 'utf8');
const ansibleChanges = readFileSync('.github/workflows/_ansible-changes.yml', 'utf8');
const changes = JSON.parse(execFileSync('yq', ['-r', '.jobs.changes | @json', '-'], { input: ansibleChanges }));
const renovateValidator = readFileSync('.github/workflows/renovate-config-validate.yml', 'utf8');
const renovateAnnotations = readFileSync('.github/workflows/_renovate-annotations.yml', 'utf8');
const renovatePreset = JSON.parse(readFileSync('renovate-presets.json', 'utf8'));

function tinyRunScript() {
  const step = ansibleChanges.slice(ansibleChanges.indexOf('- name: Detect tiny develop pull request'));
  const run = step.match(/\n        run: \|\n((?: {10}[^\n]*(?:\n|$))*)/);
  assert.ok(run, 'tiny output step has an inline run script');
  return run[1]
    .split('\n')
    .filter(Boolean)
    .map((line) => line.slice(10))
    .join('\n');
}

function runTiny(overrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'ansible-ci-tiny-'));
  const output = join(directory, 'github-output');
  execFileSync('bash', ['-e', '-c', tinyRunScript()], {
    env: {
      PATH: process.env.PATH,
      GITHUB_OUTPUT: output,
      EVENT_NAME: 'pull_request',
      BASE_REF: 'develop',
      CHANGED_FILES: '2',
      ADDITIONS: '2',
      DELETIONS: '0',
      ALLOWED_FILES: '2',
      EXCLUDED_FILES: '0',
      ...overrides,
    },
  });
  return readFileSync(output, 'utf8').trim();
}

function jobRuns(jobName, lint) {
  const start = ansibleCi.indexOf(`\n  ${jobName}:\n`);
  assert.notEqual(start, -1, `${jobName} job exists`);
  const rest = ansibleCi.slice(start + 1);
  const nextJob = /\n  [a-zA-Z][\w-]*:\n/.exec(rest.slice(1));
  const job = rest.slice(0, nextJob ? nextJob.index + 1 : undefined);
  const condition =
    job.match(/^ {4}if: \$\{\{([\s\S]*?)\}\}/m) ??
    job.match(/^ {4}if: >-\n\s+\$\{\{([\s\S]*?)\}\}/m);
  assert.ok(condition, `${jobName} has a job-level if expression`);

  const expression = condition[1]
    .replace(/\binputs\.lint\b/g, 'lint')
    .replace(/\binputs\.[a-zA-Z_][\w]*\b/g, 'true')
    .replace(/needs\.changes\.outputs\.[a-zA-Z_][\w]*\s*(?:==|!=)\s*'true'/g, 'true')
    .replace("needs.changes.outputs.pending != '[]'", 'true')
    .replace(/always\(\)/g, 'true')
    .replace(/!cancelled\(\)/g, 'true');
  return new Function('lint', `return (${expression});`)(lint);
}

function ansibleLintJob() {
  const start = ansibleCi.indexOf('\n  ansible-lint:\n');
  assert.notEqual(start, -1, 'ansible-lint job exists');
  const rest = ansibleCi.slice(start + 1);
  const nextJob = /\n  [a-zA-Z][\w-]*:\n/.exec(rest.slice(1));
  return rest.slice(0, nextJob ? nextJob.index + 1 : undefined);
}

function jobStep(job, name) {
  const start = job.indexOf(`- name: ${name}`);
  assert.notEqual(start, -1, `${name} step exists in the job`);
  const rest = job.slice(start);
  const nextStep = /\n      - (?:name:|uses:)/.exec(rest.slice(1));
  return rest.slice(0, nextStep ? nextStep.index + 1 : undefined);
}

function stepCondition(step) {
  const condition = step.match(/^ {8}if: ([\s\S]*?)(?=^ {8}(?:uses|run|with):)/m);
  assert.ok(condition, 'step has an if condition');
  return condition[1];
}

test('org lint config checkout is pinned and runs before ansible-lint', () => {
  const job = ansibleLintJob();
  const checkout = jobStep(job, 'Checkout org Ansible helpers');
  assert.match(checkout, /uses: actions\/checkout@[0-9a-f]{40} # v7/);
  assert.match(checkout, /persist-credentials: false/);
  assert.ok(
    job.indexOf('Checkout org Ansible helpers') < job.indexOf('- name: Run ansible-lint'),
    'org config checkout precedes ansible-lint',
  );
});
test('org lint config copy steps check every caller config name for their tool', () => {
  const job = ansibleLintJob();
  const ansibleLintCopy = jobStep(job, 'Apply org-default ansible-lint config');
  const yamllintCopy = jobStep(job, 'Apply org-default yamllint config');
  const ansibleLintGuard = stepCondition(ansibleLintCopy);
  const yamllintGuard = stepCondition(yamllintCopy);

  for (const config of [
    '.ansible-lint',
    '.ansible-lint.yml',
    '.ansible-lint.yaml',
    '.config/ansible-lint.yml',
    '.config/ansible-lint.yaml',
  ]) {
    assert.ok(ansibleLintGuard.includes(config), `ansible-lint fallback guard checks ${config}`);
  }
  assert.match(ansibleLintGuard, /hashFiles\([\s\S]*?\) == ''/);

  for (const config of ['.yamllint', '.yamllint.yml', '.yamllint.yaml']) {
    assert.ok(yamllintGuard.includes(config), `yamllint fallback guard checks ${config}`);
  }
  assert.match(yamllintGuard, /hashFiles\([\s\S]*?\) == ''/);
});

test('org config checkout is removed before ansible-lint runs', () => {
  const job = ansibleLintJob();
  const cleanup = job.indexOf('- name: Remove org config checkout');
  const lint = job.indexOf('- name: Run ansible-lint');
  assert.notEqual(cleanup, -1, 'org config cleanup exists in ansible-lint job');
  assert.notEqual(lint, -1, 'ansible-lint step exists in ansible-lint job');
  assert.ok(cleanup < lint, 'org config checkout is removed before ansible-lint');
  const uv = job.slice(job.indexOf('uses: astral-sh/setup-uv@'));
  assert.doesNotMatch(uv.slice(0, uv.indexOf('\n      - ')), /^ {8}if:/m, 'every caller gets uv for the lint step');
});

test('lint false skips validation jobs; the gate runs and default lint keeps existing selection', () => {
  const lintDefault = ansibleCi.match(
    /^      lint:\n        description: .*\n        type: boolean\n        default: (true|false)$/m,
  );
  assert.ok(lintDefault, 'lint is a boolean workflow input with a default');
  assert.equal(lintDefault[1], 'true');

  for (const jobName of ['ansible-lint', 'molecule', 'shared-checks', 'renovate-annotations', 'renovate_config']) {
    assert.equal(jobRuns(jobName, false), false, `${jobName} skips when lint is false`);
    assert.equal(jobRuns(jobName, lintDefault[1] === 'true'), true, `${jobName} remains selected when lint defaults true`);
  }

  assert.equal(jobRuns('gate', false), true, 'the aggregate gate runs in changes-only mode');
  assert.equal(jobRuns('gate', lintDefault[1] === 'true'), true, 'the aggregate gate runs with default lint');
  assert.match(
    ansibleCi,
    /CI_GATE_ALLOWED_SKIPS:[^]*?skip_lint == 'true'[^]*?'ansible-lint,'[^]*?pending == '\[\]'[^]*?'molecule,'[^]*?!inputs\.lint && 'shared-checks,'/,
  );
});

test('shared Ansible CI delegates change selection to the reusable workflow and forwards its inputs and outputs', () => {
  assert.match(
    ansibleCi,
    /changes:\n\s+name: Detect Changes\n\s+uses: \.\/\.github\/workflows\/_ansible-changes\.yml\n\s+with:/,
  );
  for (const input of [
    'full_suite',
    'molecule',
    'molecule_scenarios',
    'molecule_scenario_filters',
    'molecule_discover_scenarios',
    'molecule_contract_filters',
    'runner_label',
  ]) {
    assert.ok(ansibleCi.includes(`      ${input}: \${{ inputs.${input} }}`), `${input} is forwarded`);
  }
  for (const output of ['ansible', 'molecule', 'tiny', 'renovate_config', 'renovate_config_present', 'molecule_scenarios', 'molecule_discovered_scenarios']) {
    assert.ok(ansibleCi.includes(`value: \${{ jobs.changes.outputs.${output} }}`), `${output} stays public`);
    assert.ok(ansibleChanges.includes(`value: \${{ jobs.changes.outputs.${output} }}`), `${output} is exported`);
  }
  assert.doesNotMatch(ansibleCi, /Select scenarios only when every relevant path is covered/);
});

test('tiny output is wired from Detect Changes and narrows Molecule only outside the full tier', () => {
  assert.match(ansibleCi, /tiny:\n\s+description: >-\n(?:.*\n)*?\s+value: \$\{\{ jobs\.changes\.outputs\.tiny \}\}/);
  assert.match(changes.outputs.tiny, /steps\.tiny\.outputs\.tiny/);
  assert.match(ansibleChanges, /- name: Detect tiny develop pull request\n\s+id: tiny/);
  assert.match(ansibleChanges, /printf 'tiny=%s\\n' "\$tiny" >> "\$GITHUB_OUTPUT"/);
  assert.match(ansibleCi, /full_suite:\n\s+description:.*\n\s+type: boolean\n\s+default: false/);
  assert.match(
    ansibleCi,
    /needs\.changes\.outputs\.molecule == 'true' &&\n\s+\(needs\.changes\.outputs\.full_run == 'true' \|\| needs\.changes\.outputs\.tiny != 'true'\)/,
  );
});

test('tiny is false for pushes and pull requests into main', () => {
  assert.equal(runTiny({ EVENT_NAME: 'push' }), 'tiny=false');
  assert.equal(runTiny({ BASE_REF: 'main' }), 'tiny=false');
});

test('tiny is false for deleted or renamed paths', () => {
  assert.match(ansibleChanges, /tiny_files:\n\s+- added\|modified: 'roles\/\*\/tasks\/\*\*'/);
  assert.match(ansibleChanges, /- added\|modified: 'roles\/\*\/handlers\/\*\*'/);
  assert.equal(runTiny({ CHANGED_FILES: '1', ALLOWED_FILES: '0' }), 'tiny=false');
});

test('tiny is false when any never-tiny path changed', () => {
  const excluded = [
    '.github/**',
    'inventory/**',
    'group_vars/**',
    'host_vars/**',
    'playbooks/**',
    'tests/**',
    'molecule/**',
    'requirements*',
    'ansible.cfg',
    'roles/openbao/**',
    'roles/openbao_secrets/**',
    'roles/*/vars/**',
    '**/*secret*',
    '**/*credential*',
    '**/*token*',
    '**/vault/**',
    '*.sops.*',
    '.sops.yaml',
    'llm-models.d/**',
  ];
  for (const pattern of excluded) assert.ok(ansibleChanges.includes(`              - '${pattern}'`), pattern);
  assert.equal(runTiny({ CHANGED_FILES: '1', ADDITIONS: '1', ALLOWED_FILES: '1', EXCLUDED_FILES: '1' }), 'tiny=false');
});

test('tiny is false for three files or more than ten changed lines', () => {
  assert.equal(runTiny({ CHANGED_FILES: '3', ADDITIONS: '3', ALLOWED_FILES: '3' }), 'tiny=false');
  assert.equal(runTiny({ CHANGED_FILES: '1', ADDITIONS: '11', ALLOWED_FILES: '1' }), 'tiny=false');
});

test('two task files with two changed lines produce tiny=true', () => {
  assert.match(ansibleChanges, /id: classify\n[\s\S]*?list-files: json\n[\s\S]*?tiny_files:/);
  assert.equal(runTiny(), 'tiny=true');
});

test('missing or non-numeric tiny counts fail closed', () => {
  assert.equal(runTiny({ CHANGED_FILES: '' }), 'tiny=false');
  assert.equal(runTiny({ ALLOWED_FILES: 'unknown' }), 'tiny=false');
});

test('shared Ansible CI runs strict Renovate validation for renovate.json changes', () => {
  assert.match(ansibleChanges, /renovate_config:\n\s+- 'renovate\.json'/);
  assert.match(ansibleCi, /renovate_config:\n\s+name: Renovate Config Validate/);
  assert.match(ansibleChanges, /renovate_config_present: \$\{\{ steps\.renovate-config-file\.outputs\.present \}\}/);
  assert.match(
    ansibleCi,
    /if: \$\{\{ inputs\.lint && needs\.changes\.outputs\.renovate_config_present == 'true' && \(needs\.changes\.outputs\.full_run == 'true' \|\| needs\.changes\.outputs\.renovate_config == 'true'\) \}\}/,
  );
  assert.match(ansibleCi, /uses: \.\/\.github\/workflows\/renovate-config-validate\.yml/);
  assert.match(ansibleCi, /needs: \[changes, ansible-lint, molecule, shared-checks, renovate-annotations, renovate_config\]/);
  assert.match(ansibleCi, /CI_GATE_ALLOWED_SKIPS:[^]*?renovate_config_present != 'true'[^]*?&& 'renovate_config'/);
  assert.match(renovateValidator, /workflow_call:/);
  assert.match(renovateValidator, /config_file:/);
  assert.match(renovateValidator, /RENOVATE_CONFIG_FILE/);
  assert.match(renovateValidator, /renovate-config-validator --strict/);
  assert.match(renovateValidator, /RENOVATE_VERSION: "\d+\.\d+\.\d+"/);
  assert.match(renovateValidator, /node-version: "\d+\.\d+\.\d+"/);
  assert.match(renovateValidator, /key: renovate-cli-\$\{\{ runner\.os \}\}-\$\{\{ env\.RENOVATE_VERSION \}\}/);
});

test('floating pin enforcement is opt-in and reaches the annotation check as PIN_CHECK_MODE', () => {
  assert.match(ansibleCi, /\n {6}pin_enforce:\n(?: {8}.*\n)+ {8}type: boolean\n {8}default: false\n/);
  assert.ok(ansibleCi.includes('pin_enforce: ${{ inputs.pin_enforce }}'), 'pin_enforce is forwarded to the annotation check');
  assert.match(renovateAnnotations, /\n {6}pin_enforce:\n(?: {8}.*\n)+ {8}type: boolean\n {8}default: false\n/);
  assert.ok(
    renovateAnnotations.includes("PIN_CHECK_MODE: ${{ inputs.pin_enforce && 'enforce' || 'warn' }}"),
    'the checker reads pin_enforce as its mode',
  );
});

test('Renovate custom managers track the validator tool and compatible Node pins', () => {
  const cases = [
    {
      depName: 'node',
      datasource: 'node-version',
      line: '          node-version: "24.11.0"',
      version: '24.11.0',
    },
    {
      depName: 'renovate',
      datasource: 'npm',
      line: '      RENOVATE_VERSION: "44.82.4"',
      version: '44.82.4',
    },
  ];

  for (const { depName, datasource, line, version } of cases) {
    const manager = renovatePreset.customManagers.find(
      (entry) => entry.depNameTemplate === depName && entry.datasourceTemplate === datasource,
    );
    assert.ok(manager, `missing ${datasource} manager for ${depName}`);
    assert.ok(manager.managerFilePatterns.some((pattern) => pattern.includes('.github/workflows')));
    const match = manager.matchStrings.map((pattern) => new RegExp(pattern).exec(line)).find(Boolean);
    assert.equal(match?.groups?.currentValue, version);
  }
});

test('unmapped Molecule paths never fail the run; they select the full profile with a warning per path', () => {
  assert.doesNotMatch(ansibleChanges, /Require focused Molecule path mappings/);
  assert.doesNotMatch(ansibleChanges, /Add Molecule scenario or caller-contract path mappings/);
  assert.match(ansibleChanges, /echo "::notice::molecule off, mapping not required"/);
  assert.match(ansibleChanges, /echo "::warning::unmapped path \$path, running full profile"/);
  assert.match(ansibleChanges, /done < <\(jq -r '\.\[\]' <<<"\$\{MOLECULE_FILES:-\[\]\}"\)/);
  assert.match(ansibleChanges, /echo "full_profile=true" >> "\$GITHUB_OUTPUT"/);
  assert.match(ansibleChanges, /elif \[\[ "\$FULL_PROFILE" == true \]\]; then\n\s+printf 'scenarios=\\n'/);
});

test('unmapped paths warn only on molecule-matched files and select the full profile whether or not mappings are set', () => {
  assert.match(ansibleChanges, /id: filter\n\s+with:\n\s+base: [^\n]*\n\s+list-files: json/);
  assert.match(ansibleChanges, /MOLECULE_FILES: \$\{\{ steps\.filter\.outputs\.molecule_files \}\}/);
  assert.match(
    ansibleChanges,
    /FULL_PROFILE: \$\{\{ steps\.unmapped\.outputs\.full_profile \|\| steps\.scenario_selection\.outputs\.full_profile \}\}/,
  );
  assert.doesNotMatch(ansibleChanges, /still fails classification/);
});

test('Galaxy installs run only when requirements.yml exists and say so when it does not', () => {
  assert.equal((ansibleCi.match(/echo "::notice::no requirements\.yml, nothing to install"/g) || []).length, 2);
  assert.doesNotMatch(ansibleCi, /if: steps\.galaxy-cache\.outputs\.cache-hit != 'true'\n/);
});

test('collections install every run while all Galaxy installs retry with bounded attempts', () => {
  const starts = [...ansibleCi.matchAll(/^      - name: Install Ansible (collections|roles)$/gm)];
  assert.ok(starts.length > 0);
  assert.deepEqual(new Set(starts.map((match) => match[1])), new Set(['collections', 'roles']));

  for (const match of starts) {
    const nextStep = ansibleCi.indexOf('\n      - ', match.index + match[0].length);
    const step = ansibleCi.slice(match.index, nextStep === -1 ? undefined : nextStep);
    const isRole = match[1] === 'roles';

    assert.match(step, /^      - name: Install Ansible (collections|roles)$/m);
    assert.match(step, /^        if: \$\{\{ hashFiles\('requirements\.yml'\) != '' \}\}$/m);
    if (isRole) {
      assert.match(step, /^        uses: nick-fields\/retry@ad984534de44a9489a53aefd81eb77f87c70dc60 # v4\.0\.0$/m);
      assert.match(step, /^          max_attempts: 3$/m);
      assert.match(step, /^          retry_wait_seconds: 30$/m);
      assert.match(step, /^          timeout_minutes: 1$/m);
      assert.match(
        step,
        /ansible-galaxy role install -r requirements\.yml -p "\$HOME\/\.ansible\/roles"\n +\$\{\{ steps\.galaxy-cache\.outputs\.cache-hit != 'true' && '--force' \|\| '' \}\}/,
      );
    } else {
      assert.match(step, /uses: \.\/\.org-ansible-checkout\/\.github\/actions\/ansible-collections/);
    }
  }

  assert.ok(ansibleCi.includes('# Roles install to ~/.ansible/roles, outside the checkout, so ansible-lint'));
  assert.ok(ansibleCi.includes('# never lints vendored Galaxy role code. Without -p, ansible-galaxy writes'));
});

test('mapped Molecule paths still go through the scenario selector', () => {
  assert.match(ansibleChanges, /Select scenarios only when every relevant path is covered/);
  assert.match(ansibleChanges, /run: node \.gh-shared\/\.github\/scripts\/select-molecule-scenarios\.js/);
});

test('scenario selection provisions Node.js even on a runner without Node on PATH', () => {
  const setup = jobStep(ansibleChanges, 'Set up Node.js for Molecule scenario selection');
  const selector = jobStep(ansibleChanges, 'Select scenarios only when every relevant path is covered');

  assert.ok(ansibleChanges.indexOf(setup) < ansibleChanges.indexOf(selector));
  assert.match(setup, /uses: actions\/setup-node@[0-9a-f]{40}/);
  assert.match(setup, /node-version: '22'/);
  assert.match(setup, /package-manager-cache: false/);
  const condition = changes.steps.find(step => step.id === 'scenario_selection').if;
  assert.ok(condition, 'scenario selector has an explicit condition');
  assert.equal(changes.steps.find(step => step.uses?.startsWith('actions/setup-node@')).if, condition);
});

test('lint roles path keeps the repo ansible.cfg roles_path between repo roles/ and Galaxy roles', () => {
  const { writeFileSync } = require('node:fs');
  const step = ansibleCi.match(/- name: Set Ansible roles path\n\s+run: (.*)\n/);
  assert.ok(step, 'Set Ansible roles path step exists');
  const resolve = (cfg) => {
    const dir = mkdtempSync(join(tmpdir(), 'roles-path-'));
    if (cfg !== null) writeFileSync(join(dir, 'ansible.cfg'), cfg);
    const env = { PATH: process.env.PATH, GITHUB_WORKSPACE: '/ws', HOME: '/h', GITHUB_ENV: join(dir, 'env') };
    execFileSync('bash', ['-ec', step[1]], { cwd: dir, env });
    return readFileSync(env.GITHUB_ENV, 'utf8').trim();
  };
  assert.equal(resolve(null), 'ANSIBLE_ROLES_PATH=/ws/roles:/h/.ansible/roles');
  assert.equal(resolve('[defaults]\nroles_path = ansible/roles\n'), 'ANSIBLE_ROLES_PATH=/ws/roles:ansible/roles:/h/.ansible/roles');
  assert.equal(resolve('[defaults]\n# roles_path = nope\n'), 'ANSIBLE_ROLES_PATH=/ws/roles:/h/.ansible/roles');
});

test('the molecule output is false when the caller repo has no Molecule scenario', () => {
  assert.match(
    ansibleChanges,
    /id: molecule_scenarios\n\s+if: \$\{\{ hashFiles\('\*\*\/molecule\/\*\/molecule\.yml'\) != '' \}\}\n\s+run: echo "present=true"/,
  );
  assert.match(
    ansibleChanges,
    /if: \$\{\{ hashFiles\('\*\*\/molecule\/\*\/molecule\.yml'\) == '' \}\}\n\s+run: echo "::notice::no Molecule scenarios in this repository, Molecule job not applicable"/,
  );
  assert.match(
    ansibleChanges,
    /molecule: >-\n\s+\$\{\{ steps\.molecule_scenarios\.outputs\.present == 'true'\n\s+&& \(inputs\.full_suite\n\s+\|\| \(steps\.filter\.outputs\.molecule == 'true'\n\s+&& steps\.nondocs\.outputs\.match == 'true'\)/,
  );
});

test('the molecule output is false when the selector maps the change to no scenario', () => {
  assert.match(
    ansibleChanges,
    /steps\.scenario_scope\.outputs\.full == 'true'\)\n\s+&& steps\.scenario_scope\.outputs\.scenarios != '\[\]' \}\}/,
  );
});

function select(event, ref, selected = '') {
  const step = ansibleChanges.slice(ansibleChanges.indexOf('- name: Publish Molecule scenario selection'));
  const script = step.match(/\n {8}run: \|\n((?: {10}[^\n]*(?:\n|$))*)/)[1].replace(/^ {10}/gm, '');
  const output = join(mkdtempSync(join(tmpdir(), 'ansible-ci-')), 'github-output');
  execFileSync('bash', ['-e', '-c', script], {
    env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, EVENT_NAME: event, REF: ref, FULL_SUITE: 'false', FULL_PROFILE: '', SELECTED_SCENARIOS: selected },
  });
  return readFileSync(output, 'utf8').trim();
}

test('a nightly run selects the full suite like a push to main', () => {
  for (const event of ['schedule', 'workflow_dispatch']) assert.equal(select(event, 'refs/heads/develop'), 'full=true\nscenarios=');
  assert.equal(select('push', 'refs/heads/main'), 'full=true\nscenarios=');
  assert.equal(select('pull_request', 'refs/pull/1/merge'), 'scenarios=[]');
  assert.equal(ansibleChanges.match(/steps\.scenario_scope\.outputs\.full == 'true'/g).length, 3);
});

test('a docs-only develop push starts from all checks despite an empty selection', () => {
  assert.equal(select('push', 'refs/heads/develop', '[]'), 'full=true\nscenarios=');
  const skips = ansibleCi.split('CI_GATE_ALLOWED_SKIPS: >-')[1].split('        run:')[0];
  const allowed = (outputs, ansibleLint = true) => skips.replace(/\$\{\{([^}]+)\}\}/g, (_, expr) =>
    new Function('inputs', 'needs', 'github', 'return (' + expr + ')')(
      { lint: true, ansible_lint: ansibleLint, molecule: true }, { changes: { outputs } }, { event_name: 'push' }));
  const full = { full_run: 'true', ansible: 'true', molecule: 'true' };
  assert.doesNotMatch(allowed(full), /ansible-lint|molecule/);
  assert.match(allowed({ ...full, pending: '[]' }), /molecule/);
  assert.match(allowed(full, false), /ansible-lint/);
  assert.doesNotMatch(allowed(full, false), /molecule/);
});

test('tags and releases always select all checks', () => {
  const guard = jobStep(ansibleChanges, 'Require a previous commit').match(/\$\{\{([^}]+)\}\}/)[1];
  const tag = { event_name: 'push', ref: 'refs/tags/v1', ref_type: 'tag', event: { before: '0'.repeat(40) } };
  assert.equal(new Function('github', 'return (' + guard + ')')(tag), false);
  assert.equal(select('push', tag.ref, '[]'), 'full=true\nscenarios=');
  assert.equal(select('release', 'refs/heads/topic', '[]'), 'full=true\nscenarios=');
});

test('detector setup and load failures discard every skip output and run the full suite', () => {
  const { steps, outputs } = changes;
  const checkout = steps.find(step => step.with?.path === '.gh-shared');
  const history = steps.find(step => step.id === 'history');
  const scope = steps.find(step => step.id === 'scenario_scope');
  assert.equal(history['continue-on-error'], true);
  const skips = { skip_lint: 'true', skip_tests: 'true', pending: '[]', pending_shards: '[]', passed_jobs: '["Tests"]' };
  for (const outcome of ['failure', 'skipped', 'success']) {
    const state = { [checkout.id]: { outcome: outcome === 'skipped' ? 'failure' : 'success' },
      history: { outcome, outputs: skips }, tiny: { outputs: { tiny: 'true' } } };
    const evaluate = (expr, enabled = 'true') => new Function('steps', 'github', 'inputs', 'startsWith', 'env',
      'return (' + expr.replace(/\$\{\{|\}\}/g, '') + ')')(state, { head_ref: '', base_ref: 'develop' }, {}, (s, p) => s.startsWith(p), { CHECK_HISTORY: enabled });
    assert.equal(evaluate(checkout['continue-on-error']), true);
    assert.equal(evaluate(checkout['continue-on-error'], 'false'), false);
    assert.equal(evaluate(history.if), outcome !== 'skipped');
    for (const [key, value] of Object.entries(skips)) {
      assert.equal(evaluate(outputs[key]), outcome === 'success' ? value : key === 'passed_jobs' ? '[]' : '', key);
    }
    assert.equal(evaluate(scope.env.FULL_SUITE), outcome !== 'success');
    assert.equal(evaluate(outputs.tiny), String(outcome === 'success'));
  }
});

test('a Markdown-only change selects no lint or Molecule outside the push to main', () => {
  assert.match(
    ansibleChanges,
    /id: nondocs\n\s+with:\n(?:.*\n)*?\s+predicate-quantifier: every\n\s+filters: \|\n\s+match:\n\s+- '\*\*'\n\s+- '!\*\*\/\*\.md'\n\s+- '!\*\*\/\*\.mdx'/,
  );
  assert.match(
    ansibleChanges,
    /ansible: >-\n\s+\$\{\{ inputs\.full_suite\n\s+\|\| \(steps\.filter\.outputs\.ansible == 'true'\n\s+&& steps\.nondocs\.outputs\.match == 'true'\)/,
  );
});

// Discovery helpers: extract the discovery step's inline script and run it in
// a temporary repository tree, the same way tinyRunScript exercises the tiny step.
function discoveryRunScript() {
  const step = ansibleChanges.slice(ansibleChanges.indexOf('- name: Discover Molecule scenarios'));
  const run = step.match(/\n        run: \|\n((?: {10}[^\n]*(?:\n|$))*)/);
  assert.ok(run, 'discovery step has an inline run script');
  return run[1]
    .split('\n')
    .filter(Boolean)
    .map((line) => line.slice(10))
    .join('\n');
}

function runDiscovery(setup, envOverrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'ansible-ci-discovery-'));
  setup(directory);
  const output = join(directory, 'github-output');
  execFileSync('bash', ['-e', '-c', discoveryRunScript()], {
    cwd: directory,
    env: {
      PATH: process.env.PATH,
      GITHUB_OUTPUT: output,
      MOLECULE_SCENARIO_FILTERS: '',
      ...envOverrides,
    },
  });
  return readFileSync(output, 'utf8');
}

function discoveryFilters(output) {
  const match = output.match(/^filters<<([^\n]+)\n([\s\S]*?)^\1$/m);
  assert.ok(match, 'discovery writes filters with a heredoc delimiter');
  assert.match(match[1], /^MOLECULE_DISCOVERY_FILTERS_[a-f0-9]{32}$/);
  return match[2];
}

function scenarioDirs(directory, ...names) {
  for (const name of names) {
    mkdirSync(join(directory, 'molecule', name), { recursive: true });
    writeFileSync(join(directory, 'molecule', name, 'molecule.yml'), '');
  }
}

// Evaluates the molecule job's matrix expression for one selection state.
function moleculeMatrix({ fullRun = false, pending = '', scope = '', discovered = '[]', discover = false, scenarios = '["default"]' }) {
  const match = ansibleCi.match(/^ {8}scenario: \$\{\{ (fromJSON\(.*\)) \}\}$/m);
  assert.ok(match, 'the molecule job has a scenario matrix expression');
  const expression = match[1]
    .replaceAll('needs.changes.outputs.full_run', JSON.stringify(String(fullRun)))
    .replaceAll('needs.changes.outputs.pending', JSON.stringify(pending))
    .replaceAll('needs.changes.outputs.molecule_discovered_scenarios', JSON.stringify(discovered))
    .replaceAll('needs.changes.outputs.molecule_scenarios', JSON.stringify(scope))
    .replaceAll('inputs.molecule_discover_scenarios', String(discover))
    .replaceAll('inputs.molecule_scenarios', JSON.stringify(scenarios))
    .replace('fromJSON(', 'JSON.parse(');
  return new Function(`return (${expression});`)();
}

test('scenario discovery is an opt-in boolean that defaults off in both workflows', () => {
  for (const [text, label] of [[ansibleCi, '_ansible-ci.yml'], [ansibleChanges, '_ansible-changes.yml']]) {
    assert.match(
      text,
      /\n {6}molecule_discover_scenarios:\n {8}description: >-\n(?: {8,}[^\n]*\n)+ {8}type: boolean\n {8}default: false\n/,
      `${label} declares molecule_discover_scenarios as an opt-in boolean`,
    );
  }
});

test('discovery only replaces an empty explicit scenario list', () => {
  assert.match(
    ansibleChanges,
    /id: molecule_discovery\n {8}if: >-\n {10}\$\{\{ inputs\.molecule_discover_scenarios &&\n {10}\(inputs\.molecule_scenarios == '' \|\| inputs\.molecule_scenarios == '\[\]'\) \}\}/,
  );
});

test('discovery finds every molecule directory with a molecule.yml, sorted, plus the shared resources filter', () => {
  const output = runDiscovery((directory) => {
    scenarioDirs(directory, 'default', 'beta');
    mkdirSync(join(directory, 'molecule', 'resources'), { recursive: true });
    writeFileSync(join(directory, 'molecule', 'resources', 'inventory.yml'), '');
    mkdirSync(join(directory, 'molecule', 'notes'), { recursive: true });
  });
  assert.match(output, /^scenarios=\["beta","default"\]$/m);
  for (const name of ['beta', 'default']) {
    assert.ok(
      output.includes(`${name}:\n  - 'roles/${name}/**'\n  - 'molecule/${name}/**'\n  - 'molecule/resources/**'\n`),
      `${name} is filtered to its role, its molecule directory and the shared resources`,
    );
  }
  assert.doesNotMatch(output, /^resources:/m, 'the shared resources folder is never a scenario');
  assert.doesNotMatch(output, /^notes:/m, 'a directory without molecule.yml is not a scenario');
});

test('discovery without a molecule directory selects nothing and emits empty filters', () => {
  const output = runDiscovery(() => {});
  assert.match(output, /^scenarios=\[\]$/m);
  assert.equal(discoveryFilters(output), '');
});

test('discovered filters feed the same classify filter and selector steps as explicit filters', () => {
  assert.match(
    ansibleChanges,
    /\$\{\{ inputs\.molecule_scenario_filters \}\}\n {12}\$\{\{ steps\.molecule_discovery\.outputs\.filters \}\}\n {12}\$\{\{ inputs\.molecule_contract_filters \}\}/,
  );
  for (const id of ['shared', 'scenario_selection']) {
    assert.match(changes.steps.find(step => step.id === id).if,
      /inputs\.molecule_scenario_filters != '' \|\| inputs\.molecule_contract_filters != '' \|\| steps\.molecule_discovery\.outputs\.filters != ''/);
  }
  assert.match(ansibleChanges, /path: \.gh-shared\n +sparse-checkout: \|\n +\.github\/scripts\/select-molecule-scenarios.js/);
  assert.match(
    ansibleChanges,
    /inputs\.molecule_contract_filters == '' &&\n {10}steps\.molecule_discovery\.outputs\.filters == '' \}\}/,
    'the unmapped-path warning step yields to the selector when discovery produced filters',
  );
});

test('explicit scenario filters win and discovery omits keys already provided by the caller', () => {
  const output = runDiscovery(
    (directory) => scenarioDirs(directory, 'alpha', 'beta'),
    { MOLECULE_SCENARIO_FILTERS: "'alpha':\n  - custom/alpha/**\n" },
  );
  const filters = discoveryFilters(output);
  assert.match(output, /^scenarios=\["alpha","beta"\]$/m);
  assert.doesNotMatch(filters, /^['"]?alpha['"]?:$/m, 'discovery does not emit a duplicate explicit key');
  assert.match(filters, /^beta:\n  - 'roles\/beta\/\*\*'$/m, 'discovery fills the unmapped beta key');
});

test('the full discovered set is published so the caller can widen the full-suite matrix', () => {
  assert.match(
    ansibleChanges,
    /molecule_discovered_scenarios: \$\{\{ steps\.molecule_discovery\.outputs\.scenarios \|\| '\[\]' \}\}/,
  );
  assert.match(ansibleChanges, /value: \$\{\{ jobs\.changes\.outputs\.molecule_discovered_scenarios \}\}/);
  assert.match(ansibleCi, /value: \$\{\{ jobs\.changes\.outputs\.molecule_discovered_scenarios \}\}/);
});

test('the shared matrix starts full and runs only pending scenarios', () => {
  assert.deepEqual(moleculeMatrix({ scope: '["a"]', fullRun: true, scenarios: '["a","b"]' }), ['a', 'b']);
  assert.deepEqual(moleculeMatrix({ scope: '["a","b"]', pending: '["b"]' }), ['b']);
});

test('the molecule matrix keeps explicit selection and widens to discovery only for the full suite', () => {
  assert.deepEqual(
    moleculeMatrix({ scope: '["explicit"]', discover: true, discovered: '["a","b"]', scenarios: '["default"]' }),
    ['explicit'],
    'an explicit selection wins over discovery',
  );
  assert.deepEqual(moleculeMatrix({ scope: '[]', discover: true, discovered: '["a","b"]' }), [], 'a covered change still selects no scenario');
  assert.deepEqual(
    moleculeMatrix({ scope: '', discover: true, discovered: '["beta","default"]', scenarios: '[]' }),
    ['beta', 'default'],
    'the full suite runs every discovered scenario',
  );
  assert.deepEqual(
    moleculeMatrix({ scope: '', discover: true, discovered: '[]', scenarios: '["custom"]' }),
    ['custom'],
    'an explicit caller scenario survives an empty discovery result on a full-suite run',
  );
  assert.deepEqual(
    moleculeMatrix({ scope: '', discover: true, discovered: '["beta"]', scenarios: '["custom"]' }),
    ['custom'],
    'an explicit caller scenario survives a populated discovery result on a full-suite run',
  );
  assert.deepEqual(
    moleculeMatrix({ scope: '', discover: false, scenarios: '["default"]' }),
    ['default'],
    'discovery off keeps today\'s fallback to the explicit list',
  );
  assert.deepEqual(
    moleculeMatrix({ scope: '', discover: true, discovered: '[]', scenarios: '[]' }),
    [],
    'an empty discovery widens to nothing when no explicit scenarios were given',
  );
});

test('discovery rejects invalid scenario directory names before writing YAML or GITHUB_OUTPUT', () => {
  for (const name of ['Uppercase', 'has space', 'has:colon', 'multi\nline', '.hidden']) {
    const directory = mkdtempSync(join(tmpdir(), 'ansible-ci-invalid-discovery-'));
    scenarioDirs(directory, name);
    const output = join(directory, 'github-output');
    const result = spawnSync('bash', ['-e', '-c', discoveryRunScript()], {
      cwd: directory,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        GITHUB_OUTPUT: output,
        MOLECULE_SCENARIO_FILTERS: '',
      },
    });

    assert.notEqual(result.status, 0, `${JSON.stringify(name)} fails discovery`);
    assert.match(result.stderr, /::error::Invalid Molecule scenario directory name .*expected \^\[a-z0-9_\]\[a-z0-9_-\]\*\$/);
    assert.equal(result.stdout, '', 'invalid names are rejected before YAML is emitted');
    assert.equal(existsSync(output), false, 'invalid names are rejected before GITHUB_OUTPUT is written');
  }
});
