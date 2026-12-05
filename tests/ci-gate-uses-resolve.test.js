import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('../scripts/ci-gate-uses-resolve.sh', import.meta.url));
const clean = 'jobs:\n  a:\n    runs-on: ubuntu-24.04\n';
const internalOwners = [
  'dryvist',
  'JacobPEvans',
  'JacobPEvans-ai',
  'jpe-ai-agents',
  'jpe-ansible',
  'jpe-claude',
  'jpe-cribl',
  'jpe-nix',
  'jpe-splunk',
  'jpe-openbao-plugin-secrets',
  'jpe-private',
];

// Builds a throwaway caller repo, runs the checker inside it, and removes it.
function runInCaller(callerYaml, extraFiles = {}, env = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ci-gate-uses-'));
  try {
    mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
    writeFileSync(join(root, '.github', 'workflows', 'caller.yml'), callerYaml);
    for (const [path, body] of Object.entries(extraFiles)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), body);
    }
    return spawnSync('bash', [script], {
      cwd: root,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, ...env },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function internalWorkflow(owners, ref) {
  const uses = owners.map((owner, index) => {
    const suffix = ref === null ? '' : `@${ref}`;
    return `      - name: internal-${index}\n        uses: ${owner}/tool/action${suffix}`;
  });
  return `jobs:\n  gate:\n    steps:\n${uses.join('\n')}\n`;
}

function internalFlake(owners, ref) {
  return [
    '{',
    ...owners.map((owner, index) => {
      const query = ref === null ? '' : `?ref=${ref}`;
      return `  inputs.tool${index}.url = "github:${owner}/nix-tool${index}${query}";`;
    }),
    '}',
    '',
  ].join('\n');
}

function internalRequirements(owners, ref) {
  return [
    'collections:',
    ...owners.flatMap((owner, index) => {
      const version = ref === null ? [] : [`    version: ${ref}`];
      return [`  - name: git+https://github.com/${owner}/tool${index}.git`, ...version];
    }),
    '',
  ].join('\n');
}

test('a local reusable reference that exists passes', () => {
  const run = runInCaller(
    'jobs:\n  gate:\n    uses: ./.github/workflows/real.yml\n',
    { '.github/workflows/real.yml': 'on: workflow_call\n' },
  );

  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /all reusable workflow references resolve/);
});

test('a missing local reusable reference fails with the caller and target named', () => {
  const run = runInCaller('jobs:\n  gate:\n    uses: ./.github/workflows/missing.yml\n');

  assert.equal(run.status, 1);
  assert.match(
    run.stdout,
    /^::error file=\.github\/workflows\/caller\.yml::\.github\/workflows\/caller\.yml calls \.\/\.github\/workflows\/missing\.yml, which does not resolve/m,
  );
});

test('third-party action references are ignored', () => {
  const run = runInCaller(
    'jobs:\n  a:\n    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7\n',
  );

  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test('all internal owner classes accept v5 across workflow, flake, and Ansible refs', () => {
  const run = runInCaller(
    internalWorkflow(internalOwners, 'v5'),
    {
      'flake.nix': internalFlake(internalOwners, 'v5'),
      'requirements.yml': internalRequirements(internalOwners, 'v5'),
    },
  );

  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.doesNotMatch(run.stdout, /::(warning|error)/);
});

test('all internal owner classes warn on non-major refs across supported ref kinds', () => {
  const sha = '3d3c42e5aac5ba805825da76410c181273ba90b1';
  for (const ref of [sha, 'main', null, 'v5.2.1']) {
    const run = runInCaller(
      internalWorkflow(internalOwners, ref),
      {
        'flake.nix': internalFlake(internalOwners, ref),
        'requirements.yml': internalRequirements(internalOwners, ref),
      },
      { PIN_POLICY_MODE: 'warn' },
    );

    assert.equal(run.status, 0, `${ref ?? 'refless'}: ${run.stdout}${run.stderr}`);
    assert.equal((run.stdout.match(/::warning file=/g) ?? []).length, internalOwners.length * 3);
    assert.match(run.stdout, /expected @vN/);
    assert.match(run.stdout, /expected \?ref=vN/);
    assert.match(run.stdout, /expected vN/);
  }
});

test('newly covered non-major refs warn by default', () => {
  const workflow = [
    'jobs:',
    '  gate:',
    '    steps:',
    '      - name: branch ref',
    '        uses: jpe-private/tool/action@main',
    '      - name: exact release tag',
    '        uses: jpe-private/tool/action@v5.2.1',
    '',
  ].join('\n');
  const run = runInCaller(
    workflow,
    {
      'flake.nix': internalFlake(['jpe-private'], 'v5.2.1'),
      'requirements.yml': internalRequirements(['jpe-private'], 'main'),
    },
  );

  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal((run.stdout.match(/::warning file=/g) ?? []).length, 4);
  assert.match(run.stdout, /internal workflow reference uses ref main; expected @vN/);
  assert.match(run.stdout, /internal workflow reference uses ref v5\.2\.1; expected @vN/);
  assert.match(run.stdout, /jpe-private flake input uses ref v5\.2\.1; expected \?ref=vN/);
  assert.match(run.stdout, /internal Ansible git source uses version main; expected vN/);
});

test('newly covered refs fail when the rollout switch or explicit fail mode is set', () => {
  const workflow = 'jobs:\n  a:\n    uses: jpe-private/tool/action@main\n';
  for (const env of [{ PIN_POLICY_MODE: 'fail' }, { PIN_POLICY_FAIL_INTERNAL_REFS: 'true' }]) {
    const run = runInCaller(workflow, {}, env);

    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /^::error file=\.github\/workflows\/caller\.yml,line=3::.*expected @vN/m);
  }
});

test('a dryvist ref outside the public shared repos is not checked, only noticed', () => {
  // No GH_TOKEN is set, so reaching `gh api` would fail the run. A zero exit
  // with the notice proves the reference was skipped, not looked up.
  const ref = 'dryvist/private-thing/.github/workflows/x.yml@main';
  const run = runInCaller(`jobs:\n  a:\n    uses: ${ref}\n`, {}, { PIN_POLICY_MODE: 'warn' });

  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, new RegExp(`::notice::not checked \\(${ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`));
  assert.doesNotMatch(run.stdout, /::error/);
});

test('uses: an explicitly failing mode rejects a non-major internal ref', () => {
  const run = runInCaller('jobs:\n  a:\n    uses: dryvist/tool/action@main\n', {}, {
    PIN_POLICY_MODE: 'fail',
  });

  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout, /expected @vN/);
});

test('pin policy: a flake input without ?ref=v<major> is a warning in warn mode', () => {
  const run = runInCaller(clean, { 'flake.nix': '{\n  inputs.tool.url = "github:dryvist/nix-tool";\n}\n' }, {
    PIN_POLICY_MODE: 'warn',
  });

  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^::warning file=flake\.nix,line=2::dryvist flake input has no ref; expected \?ref=vN/m);
});

test('pin policy: legacy JacobPEvans owner and git+https dryvist flake inputs are checked too', () => {
  const run = runInCaller(clean, {
    'flake.nix': [
      '{',
      '  inputs.a.url = "github:JacobPEvans/nix-devenv";',
      '  inputs.b.url = "git+https://github.com/dryvist/nix-devenv.git?ref=develop";',
      '  inputs.c.url = "github:JacobPEvans/nix-devenv?ref=v1";',
      '}',
      '',
    ].join('\n'),
  }, { PIN_POLICY_MODE: 'warn' });

  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^::warning file=flake\.nix,line=2::jacobpevans flake input has no ref; expected \?ref=vN/m);
  assert.match(run.stdout, /^::warning file=flake\.nix,line=3::dryvist flake input uses ref develop; expected \?ref=vN/m);
  assert.doesNotMatch(run.stdout, /line=4::/);
});

test('pin policy: a legacy flake input without a ref still errors by default', () => {
  const run = runInCaller(clean, { 'flake.nix': '{\n  inputs.tool.url = "github:dryvist/nix-tool";\n}\n' });

  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout, /^::error file=flake\.nix,line=2::dryvist flake input has no ref; expected \?ref=vN/m);
});

test('pin policy: a floating major passes, exact release tags warn, and other refs fail in fail mode', () => {
  for (const ref of ['v1']) {
    const pinned = runInCaller(clean, { 'flake.nix': `inputs.tool.url = "github:dryvist/nix-tool?ref=${ref}";\n` }, {
      PIN_POLICY_MODE: 'fail',
    });
    assert.equal(pinned.status, 0, ref + pinned.stdout + pinned.stderr);
    assert.doesNotMatch(pinned.stdout, /::(warning|error)/);
  }

  const exact = runInCaller(clean, {
    'flake.nix': 'inputs.tool.url = "github:dryvist/nix-tool?ref=v1.9.10";\n',
  });
  assert.equal(exact.status, 0, exact.stdout + exact.stderr);
  assert.match(exact.stdout, /^::warning file=flake\.nix,line=1::dryvist flake input uses ref v1\.9\.10; expected \?ref=vN/m);

  const exactFail = runInCaller(clean, {
    'flake.nix': 'inputs.tool.url = "github:dryvist/nix-tool?ref=v1.9.10";\n',
  }, { PIN_POLICY_MODE: 'fail' });
  assert.equal(exactFail.status, 1, exactFail.stdout + exactFail.stderr);

  for (const ref of ['main', 'develop', 'v1.9', 'v1.9.10-rc1']) {
    const branch = runInCaller(clean, { 'flake.nix': `inputs.tool.url = "github:dryvist/nix-tool?ref=${ref}";\n` }, {
      PIN_POLICY_MODE: 'fail',
    });
    assert.equal(branch.status, 1, ref + branch.stdout + branch.stderr);
  }
});

test('pin policy: a remote dryvist flake in .envrc is a warning in warn mode', () => {
  const run = runInCaller(clean, { '.envrc': 'use flake github:dryvist/nix-tool\n' }, { PIN_POLICY_MODE: 'warn' });

  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^::warning file=\.envrc,line=1::use flake loads a remote dryvist or JacobPEvans flake/m);
});

test('pin policy: a remote dryvist flake in .envrc is an error and exits 1 in fail mode', () => {
  const run = runInCaller(clean, { '.envrc': 'use flake "git+https://github.com/dryvist/nix-tool"\n' }, {
    PIN_POLICY_MODE: 'fail',
  });

  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout, /^::error file=\.envrc,line=1::use flake loads a remote dryvist or JacobPEvans flake/m);
});

test('pin policy: a local .envrc flake passes in fail mode', () => {
  const run = runInCaller(clean, { '.envrc': 'use flake .\n' }, { PIN_POLICY_MODE: 'fail' });

  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.doesNotMatch(run.stdout, /::(warning|error)/);
});

test('pin policy: a dryvist git source on main is a warning in warn mode', () => {
  const requirements = [
    'collections:',
    '  - name: git+https://github.com/dryvist/ansible-tool.git',
    '    type: git',
    '    version: main',
    '',
  ].join('\n');
  const run = runInCaller(clean, { 'requirements.yml': requirements }, { PIN_POLICY_MODE: 'warn' });

  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(
    run.stdout,
    /^::warning file=requirements\.yml,line=4::internal Ansible git source uses version main; expected vN/m,
  );
});

test('pin policy: a dryvist git source on develop or HEAD is an error in fail mode', () => {
  const requirements = [
    'roles:',
    '  - src: git+https://github.com/dryvist/ansible-tool.git',
    '    scm: git',
    '    version: develop',
    '  - git+https://github.com/dryvist/other-tool.git,HEAD',
    '',
  ].join('\n');
  const run = runInCaller(clean, { 'requirements.yml': requirements });

  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(
    run.stdout,
    /^::error file=requirements\.yml,line=4::internal Ansible git source uses version develop; expected vN/m,
  );
  assert.match(
    run.stdout,
    /^::error file=requirements\.yml,line=5::internal Ansible git source uses version head; expected vN/m,
  );
});

test('pin policy: an exact release version warns by default and a third-party branch is unchanged', () => {
  const requirements = [
    'collections:',
    '  - name: git+https://github.com/dryvist/ansible-tool.git',
    '    version: v1.2.0',
    '  - name: git+https://github.com/other/tool.git',
    '    version: main',
    '',
  ].join('\n');
  const run = runInCaller(clean, {
    'requirements.yml': requirements,
    'flake.nix': 'inputs.thirdParty.url = "github:other/nix-tool?ref=main";\n',
  });

  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^::warning file=requirements\.yml,line=3::internal Ansible git source uses version v1\.2\.0; expected vN/m);
  assert.doesNotMatch(run.stdout, /line=5::/);
});

test('pin policy: an unknown PIN_POLICY_MODE is rejected with exit 2', () => {
  const run = runInCaller(clean, {}, { PIN_POLICY_MODE: 'strict' });

  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stdout, /PIN_POLICY_MODE must be warn or fail/);
});

test('pin policy: an invalid rollout boolean is rejected with exit 2', () => {
  const run = runInCaller(clean, {}, { PIN_POLICY_FAIL_INTERNAL_REFS: 'yes' });

  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stdout, /PIN_POLICY_FAIL_INTERNAL_REFS must be true or false/);
});
