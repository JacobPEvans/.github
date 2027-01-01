'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');

const preset = JSON.parse(readFileSync('renovate-presets.json', 'utf8'));
const nixPreset = JSON.parse(readFileSync('renovate-nix.json', 'utf8'));

function findRule(config, predicate, description) {
  const rule = config.packageRules.find(predicate);
  assert.ok(rule, `missing policy rule: ${description}`);
  return rule;
}

function matchesPattern(value, pattern) {
  const regex = /^\/(.*)\/(i?)$/.exec(pattern);
  if (regex) {
    return new RegExp(regex[1], regex[2]).test(value);
  }

  const source = pattern.split('**')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*'))
    .join('.*');
  return new RegExp(`^${source}$`, 'i').test(value);
}

function matchesPatterns(value, patterns) {
  const exclusions = patterns.filter((pattern) => pattern.startsWith('!'));
  const inclusions = patterns.filter((pattern) => !pattern.startsWith('!'));
  return !exclusions.some((pattern) => matchesPattern(value, pattern.slice(1))) &&
    (!inclusions.length || inclusions.some((pattern) => matchesPattern(value, pattern)));
}

function matchesPackageRule(rule, packageName, updateType, manager, { baseBranch, datasource, depType, fileName, repository }) {
  if (rule.matchUpdateTypes && !rule.matchUpdateTypes.includes(updateType)) return false;
  if (rule.matchManagers && !rule.matchManagers.includes(manager)) return false;
  if (rule.matchDatasources && !rule.matchDatasources.includes(datasource)) return false;
  if (rule.matchDepTypes && !rule.matchDepTypes.includes(depType)) return false;
  if (rule.matchBaseBranches && !matchesPatterns(baseBranch, rule.matchBaseBranches)) return false;
  if (rule.matchPackageNames && !matchesPatterns(packageName, rule.matchPackageNames)) return false;
  if (rule.matchFileNames && !matchesPatterns(fileName, rule.matchFileNames)) return false;
  return !rule.matchRepositories || matchesPatterns(repository, rule.matchRepositories);
}

function resolvePackagePolicy(packageName, updateType, manager, {
  baseBranch = 'main',
  datasource,
  depType,
  fileName,
  nix = false,
  repository = 'JacobPEvans/example',
} = {}) {
  const rules = nix ? [...preset.packageRules, ...nixPreset.packageRules] : preset.packageRules;
  const lockMaintenance = updateType === 'lockFileMaintenance' ? preset.lockFileMaintenance : undefined;
  return rules
    .filter((rule) => matchesPackageRule(rule, packageName, updateType, manager, {
      baseBranch,
      datasource,
      depType,
      fileName,
      repository,
    }))
    .reduce((policy, rule) => {
      for (const key of ['minimumReleaseAge', 'minimumReleaseAgeBehaviour', 'automerge', 'enabled', 'groupName', 'groupSlug', 'schedule', 'pinDigests',
        'separateMajorMinor', 'prPriority', 'semanticCommitType', 'semanticCommitScope']) {
        if (Object.hasOwn(rule, key)) policy[key] = rule[key];
      }
      policy.labels.push(...(rule.addLabels || []));
      policy.labels = [...new Set(policy.labels)];
      return policy;
    }, {
      minimumReleaseAge: preset.minimumReleaseAge,
      automerge: lockMaintenance?.automerge ?? false,
      enabled: lockMaintenance?.enabled ?? true,
      separateMajorMinor: preset.separateMajorMinor ?? true,
      labels: [],
    });
}

test('npm majors and non-majors wait seven days across native and regex managers', () => {
  assert.equal(preset.minimumReleaseAge, '7 days');
  assert.equal(preset.internalChecksFilter, 'strict');

  for (const [manager, packageName] of [['npm', 'lodash'], ['custom.regex', '@biomejs/biome'], ['custom.regex', 'renovate']]) {
    for (const updateType of ['major', 'minor', 'patch']) {
      const policy = resolvePackagePolicy(packageName, updateType, manager, { datasource: 'npm' });
      assert.equal(policy.minimumReleaseAge, '7 days', `${manager}: ${packageName} ${updateType}`);
    }
  }
  for (const updateType of ['major', 'patch']) {
    const exception = resolvePackagePolicy('@anthropic-ai/claude-code', updateType, 'custom.regex', { datasource: 'npm' });
    assert.equal(exception.minimumReleaseAge, '0 days');
  }

  const npmLockRule = findRule(
    preset,
    (rule) => rule.matchManagers?.includes('npm') && rule.matchUpdateTypes?.includes('lockFileMaintenance'),
    'disable npm lock-file maintenance',
  );
  assert.equal(npmLockRule.enabled, false);
});

test('timestamp-less lock and digest updates retain the configured release-age periods', () => {
  const timestampRule = findRule(
    preset,
    (rule) => rule.matchUpdateTypes?.includes('lockFileMaintenance') &&
      rule.matchUpdateTypes?.includes('digest'),
    'allow timestamp-less lock maintenance and digest updates',
  );
  assert.deepEqual(timestampRule.matchUpdateTypes, ['lockFileMaintenance', 'digest', 'pinDigest']);
  assert.equal(timestampRule.minimumReleaseAgeBehaviour, 'timestamp-optional');
  assert.equal(timestampRule.minimumReleaseAge, undefined);
  for (const updateType of ['minor', 'patch', 'digest', 'pin', 'pinDigest']) {
    const policy = resolvePackagePolicy('example/package', updateType, 'dockerfile', { datasource: 'docker' });
    assert.equal(policy.minimumReleaseAge, '7 days');
    assert.equal(policy.automerge, true);
  }
  const majorAgeRule = findRule(
    preset,
    (rule) => rule.matchUpdateTypes?.includes('major') && !rule.matchPackageNames && rule.minimumReleaseAge,
    'restore the release-age hold for major updates',
  );
  assert.equal(majorAgeRule.minimumReleaseAge, '3 days');
  assert.equal(majorAgeRule.automerge, undefined);
});

test('pre-commit hooks that install exact registry releases keep the three-day hold', () => {
  for (const hook of ['astral-sh/ruff-pre-commit', 'DavidAnson/markdownlint-cli2', 'semgrep/pre-commit']) {
    assert.equal(resolvePackagePolicy(hook, 'minor', 'pre-commit').minimumReleaseAge, '3 days');
  }
  assert.equal(resolvePackagePolicy('pre-commit/pre-commit-hooks', 'minor', 'pre-commit').minimumReleaseAge, '0 days');
  assert.equal(resolvePackagePolicy('astral-sh/setup-uv', 'minor', 'github-actions').minimumReleaseAge, '0 days');
});

test('trusted-org updates use zero-day non-major and three-day major policies', () => {
  const trustedOrgRule = findRule(
    preset,
    (rule) => rule.description?.startsWith('Auto-merge trusted-org updates'),
    'trusted-org auto-merge policy',
  );
  assert.equal(trustedOrgRule.matchUpdateTypes, undefined);
  assert.equal(trustedOrgRule.automerge, true);
  assert.equal(trustedOrgRule.minimumReleaseAge, '0 days');
  assert.equal(
    preset.packageRules.filter((rule) =>
      JSON.stringify(rule.matchPackageNames) === JSON.stringify(trustedOrgRule.matchPackageNames)).length,
    1,
  );

  for (const updateType of ['minor', 'digest']) {
    const policy = resolvePackagePolicy('actions/checkout', updateType);
    assert.equal(policy.minimumReleaseAge, '0 days');
    assert.equal(policy.automerge, true);
    assert.deepEqual(policy.labels, []);
  }

  const trustedMajor = resolvePackagePolicy('actions/checkout', 'major');
  assert.equal(trustedMajor.minimumReleaseAge, '3 days');
  assert.equal(trustedMajor.automerge, true);
  assert.ok(trustedMajor.labels.includes('dep:review'));
  assert.ok(trustedMajor.labels.includes('update:major'));

  const otherMajor = resolvePackagePolicy('lodash', 'major');
  assert.equal(otherMajor.minimumReleaseAge, '3 days');
  assert.equal(otherMajor.automerge, false);
  assert.ok(otherMajor.labels.includes('dep:review'));

  const firstPartyMajor = resolvePackagePolicy('dryvist/example', 'major');
  assert.equal(firstPartyMajor.minimumReleaseAge, '0 days');
  assert.equal(firstPartyMajor.automerge, true);

  const claudeCodeMajor = resolvePackagePolicy('@anthropic-ai/claude-code', 'major');
  assert.equal(claudeCodeMajor.minimumReleaseAge, '0 days');
  assert.equal(claudeCodeMajor.automerge, true);
});

test('majors never ride in the grouped PR', () => {
  const grouping = JSON.parse(readFileSync('renovate-grouping.json', 'utf8'));
  for (const config of [preset, grouping]) {
    assert.ok(config.extends.includes('group:allNonMajor'));
    assert.ok(!config.extends.includes('group:all'));
    const digestRule = findRule(
      config,
      (rule) => rule.matchUpdateTypes?.includes('digest') && rule.matchUpdateTypes?.includes('pinDigest'),
      'group digest and pin updates with the non-major PR',
    );
    assert.deepEqual(digestRule.matchUpdateTypes, ['digest', 'pin', 'pinDigest']);
    assert.equal(digestRule.groupName, 'all non-major dependencies');
    assert.equal(digestRule.groupSlug, 'all-minor-patch');
  }
});

test('first-party updates on any base branch auto-merge at any time, one PR per dependency', () => {
  const owners = [
    'JacobPEvans', 'JacobPEvans-ai', 'dryvist', 'jpe-ai-agents', 'jpe-ansible', 'jpe-claude',
    'jpe-cribl', 'jpe-nix', 'jpe-openbao-plugin-secrets', 'jpe-opentofu', 'jpe-private', 'jpe-siem-observability',
    'jpe-splunk',
  ];
  const cases = [
    ['github-tags', 'major'], ['github-releases', 'minor'], ['github-tags', 'patch'],
    ['github-digest', 'digest'], ['github-tags', 'pin'], ['github-tags', 'pinDigest'],
  ];
  for (const owner of owners) {
    for (const baseBranch of ['develop', 'main']) {
      for (const [datasource, updateType] of cases) {
        for (const packageName of [`${owner}/.github`, `https://github.com/${owner.toUpperCase()}/tool`]) {
          const policy = resolvePackagePolicy(packageName, updateType, undefined, { baseBranch, datasource });
          assert.equal(policy.automerge, true, packageName);
          assert.equal(policy.minimumReleaseAge, '0 days', packageName);
          assert.deepEqual(policy.schedule, ['at any time'], packageName);
          assert.equal(policy.groupName, null, packageName);
          assert.equal(policy.prPriority, 10, packageName);
        }
      }
    }
  }
});

test('GitHub Actions dependency updates in workflow files use fix(deps) commits', () => {
  const workflowRule = findRule(
    preset,
    (rule) => rule.matchManagers?.includes('github-actions') && rule.matchFileNames?.includes('.github/workflows/**'),
    'classify workflow dependency updates as Release Please fixes',
  );
  assert.deepEqual(workflowRule.matchManagers, ['github-actions']);
  assert.deepEqual(workflowRule.matchFileNames, ['.github/workflows/**']);
  assert.deepEqual(workflowRule.matchRepositories, ['jpe-cribl/.github']);
  assert.equal(workflowRule.semanticCommitType, 'fix');
  assert.equal(workflowRule.semanticCommitScope, 'deps');

  const workflowPolicy = resolvePackagePolicy('actions/checkout', 'patch', 'github-actions', {
    fileName: '.github/workflows/release-reconciliation-canary.yml',
    repository: 'jpe-cribl/.github',
  });
  assert.equal(workflowPolicy.semanticCommitType, 'fix');
  assert.equal(workflowPolicy.semanticCommitScope, 'deps');

  const parentRepositoryPolicy = resolvePackagePolicy('actions/checkout', 'patch', 'github-actions', {
    fileName: '.github/workflows/release.yml',
    repository: 'JacobPEvans/.github',
  });
  assert.equal(parentRepositoryPolicy.semanticCommitType, undefined);
  assert.equal(parentRepositoryPolicy.semanticCommitScope, undefined);

  const nonWorkflowPolicy = resolvePackagePolicy('actions/checkout', 'patch', 'github-actions', {
    fileName: '.github/scripts/release.js',
    repository: 'jpe-cribl/.github',
  });
  assert.equal(nonWorkflowPolicy.semanticCommitType, undefined);
  assert.equal(nonWorkflowPolicy.semanticCommitScope, undefined);

  const nonActionPolicy = resolvePackagePolicy('example/package', 'patch', 'npm', {
    fileName: '.github/workflows/release-reconciliation-canary.yml',
    repository: 'jpe-cribl/.github',
  });
  assert.equal(nonActionPolicy.semanticCommitType, undefined);
  assert.equal(nonActionPolicy.semanticCommitScope, undefined);

  const unrelatedRepositoryPolicy = resolvePackagePolicy('actions/checkout', 'patch', 'github-actions', {
    fileName: '.github/workflows/release.yml',
    repository: 'dryvist/example',
  });
  assert.equal(unrelatedRepositoryPolicy.semanticCommitType, undefined);
  assert.equal(unrelatedRepositoryPolicy.semanticCommitScope, undefined);
});

test('the first-party rule matches only exact first-party owners', () => {
  for (const [packageName, datasource] of [
    ['jpe-lookalike/tool', 'github-tags'],
    ['JacobPEvans-ai-other/tool', 'github-tags'],
    ['jpe-cribl-extra/tool', 'github-releases'],
    ['https://example.com/jpe-cribl/tool', 'github-releases'],
    ['https://github.com.example.com/jpe-cribl/tool', 'github-releases'],
    ['jpe-cribl/tool/subpath', 'github-releases'],
  ]) {
    const policy = resolvePackagePolicy(packageName, 'major', undefined, { baseBranch: 'develop', datasource });
    assert.equal(policy.automerge, false, packageName);
    assert.equal(policy.minimumReleaseAge, '3 days', packageName);
    assert.equal(policy.schedule, undefined, packageName);
  }
});

test('internal GitHub Actions refs ride their floating major tag and third-party refs stay digest-pinned', () => {
  for (const baseBranch of ['develop', 'main']) {
    for (const packageName of ['JacobPEvans/example', 'JacobPEvans-ai/example', 'dryvist/example', 'jpe-nix/example']) {
      const digest = resolvePackagePolicy(packageName, 'digest', 'github-actions', { baseBranch, datasource: 'github-digest' });
      assert.equal(digest.pinDigests, false, packageName);
      assert.equal(digest.automerge, true, packageName);
      assert.equal(digest.minimumReleaseAge, '0 days', packageName);
    }
    const thirdParty = resolvePackagePolicy('actions/checkout', 'digest', 'github-actions', { baseBranch, datasource: 'github-digest' });
    assert.equal(thirdParty.pinDigests, true);
    assert.equal(thirdParty.automerge, true);
  }
  for (const repository of ['dryvist/ansible-example', 'jpe-nix/nix-ai']) {
    for (const baseBranch of ['develop', 'main']) {
      const options = { baseBranch, datasource: 'github-tags', repository };
      assert.equal(resolvePackagePolicy('jpe-cribl/.github', 'major', 'github-actions', options).automerge, false);
      assert.equal(resolvePackagePolicy('jpe-cribl/.github', 'minor', 'github-actions', options).automerge, true);
    }
  }
});

test('jpe-cribl shared reusable workflows stay on tags and can still receive major upgrades', () => {
  const options = { datasource: 'github-tags', depType: 'workflow' };
  for (const updateType of ['digest', 'pinDigest']) {
    const policy = resolvePackagePolicy('jpe-cribl/.github', updateType, 'github-actions', options);
    assert.equal(policy.pinDigests, false);
    assert.equal(policy.enabled, false);
    assert.equal(resolvePackagePolicy('jpe-cribl/other', updateType, 'github-actions', options).enabled, true);
    assert.equal(resolvePackagePolicy('jpe-cribl/.github', updateType, 'github-actions', { ...options, depType: 'action' }).enabled, true);
  }
  const major = resolvePackagePolicy('jpe-cribl/.github', 'major', 'github-actions', options);
  assert.equal(major.enabled, true);
  assert.equal(major.pinDigests, false);
});

test('repositories whose code is moving take vulnerability fixes only', () => {
  for (const name of ['ansible-proxmox', 'ansible-proxmox-ai', 'ansible-proxmox-apps', 'iac-platform', 'tofu-proxmox']) {
    for (const [packageName, updateType] of [['lodash', 'major'], ['jpe-ansible/tool', 'patch'], [undefined, 'lockFileMaintenance']]) {
      const policy = resolvePackagePolicy(packageName, updateType, undefined, { nix: true, repository: `dryvist/${name}` });
      assert.equal(policy.enabled, false, `${name} ${updateType}`);
    }
  }
  assert.equal(resolvePackagePolicy('lodash', 'major', undefined, { repository: 'dryvist/homelab-wall' }).enabled, true);
  // Renovate applies this block as `force` on an alert, so its `enabled` wins over the rule above.
  assert.equal(preset.vulnerabilityAlerts.enabled, true);
});

test('Terraform lock maintenance cannot move provider locks past declared pins', () => {
  const terraformLockRule = findRule(
    preset,
    (rule) => rule.matchManagers?.includes('terraform') && rule.matchUpdateTypes?.includes('lockFileMaintenance'),
    'disable Terraform lock-file maintenance',
  );
  assert.equal(terraformLockRule.enabled, false);
});

test('Nix repos raise Go directives in a dedicated review-required PR', () => {
  assert.equal(nixPreset.gomod.enabled, true);
  assert.equal(nixPreset.nix.enabled, true);

  const goDirectiveRule = findRule(
    nixPreset,
    (rule) => rule.matchManagers?.includes('gomod') && rule.matchDepTypes?.includes('golang'),
    'bump Go minimum-version directives',
  );
  const goToolchainRule = findRule(
    nixPreset,
    (rule) => rule.matchManagers?.includes('gomod') && rule.matchDepTypes?.includes('toolchain'),
    'isolate Go toolchain directive updates',
  );
  assert.equal(goDirectiveRule.matchDepNames[0], 'go');
  assert.equal(goDirectiveRule.rangeStrategy, 'bump');
  assert.equal(goDirectiveRule.groupName, 'Go toolchain');
  assert.equal(goToolchainRule.groupName, goDirectiveRule.groupName);
  assert.equal(nixPreset.lockFileMaintenance.groupName, 'Nix lock file maintenance');
  for (const rule of [goDirectiveRule, goToolchainRule]) {
    assert.equal(rule.minimumReleaseAge, null);
    assert.equal(rule.automerge, false);
  }
});

test('Renovate update, lock maintenance, and workflow retry windows use UTC', () => {
  assert.equal(Object.hasOwn(preset, 'timezone'), false);
  assert.deepEqual(preset.schedule, ['* 0-5 * * *']);
  assert.deepEqual(preset.lockFileMaintenance.schedule, ['* 0-5 * * 5']);
  assert.deepEqual(preset.lockFileMaintenance.automergeSchedule, ['* 13-23 * * 6']);
  // Renovate skips the merge step outside `schedule` when this is false, so the merge window would never apply.
  assert.equal(preset.lockFileMaintenance.updateNotScheduled, true);
  const workflow = readFileSync('.github/workflows/renovate.yml', 'utf8');
  const crons = [...workflow.matchAll(/^\s*- cron: "([^"]+)"$/gm)].map((match) => match[1]);
  assert.deepEqual(crons, ['23 * * * *', '43 0-5 * * *']);
});

test('our Renovate run covers repositories without a config through the shared preset', () => {
  const workflow = readFileSync('.github/workflows/renovate.yml', 'utf8');
  assert.match(workflow, /^\s+RENOVATE_REQUIRE_CONFIG: optional$/m);
  assert.match(workflow, /^\s+RENOVATE_EXTENDS: '\["github>JacobPEvans\/\.github:default"\]'$/m);
  assert.match(workflow, /^\s+RENOVATE_IGNORE_PRESETS: '\["github>JacobPEvans\/\.github", "local>JacobPEvans\/\.github"\]'$/m);
});

test('native Nix inputs require three days of verified age and allow first-party exemptions', () => {
  assert.deepEqual(nixPreset.extends, ['github>JacobPEvans/.github']);
  const options = { datasource: 'git-refs', nix: true };
  for (const updateType of ['major', 'digest']) {
    const thirdParty = resolvePackagePolicy('https://github.com/NixOS/nixpkgs', updateType, 'nix', options);
    assert.equal(thirdParty.minimumReleaseAge, '3 days');
    assert.equal(thirdParty.minimumReleaseAgeBehaviour, 'timestamp-required');

    const firstParty = resolvePackagePolicy('https://github.com/jpe-nix/nix-ai', updateType, 'nix', options);
    assert.equal(firstParty.minimumReleaseAge, '0 days');
    assert.equal(firstParty.automerge, true);
    assert.deepEqual(firstParty.schedule, ['at any time']);
  }
});

test('a new commit of a first-party flake input is a fix, so a release follows', () => {
  const commitType = (packageName) =>
    resolvePackagePolicy(packageName, 'digest', 'nix', { datasource: 'git-refs', nix: true }).semanticCommitType;
  assert.equal(commitType('https://github.com/jpe-ai-agents/ai-llm-prompts'), 'fix');
  assert.equal(commitType('https://github.com/hercules-ci/flake-parts'), undefined);
});

test('untimestamped Nix lock refreshes merge at any time where the shared gate holds them', () => {
  for (const [repository, automerge] of [['jpe-nix/nix-ai', true], ['JacobPEvans-ai/llm-prompt-evals', false], ['vct-cribl/example', false]]) {
    const nixLock = resolvePackagePolicy(undefined, 'lockFileMaintenance', 'nix', { nix: true, repository });
    assert.equal(nixLock.enabled, true);
    assert.equal(nixLock.minimumReleaseAgeBehaviour, 'timestamp-optional');
    assert.equal(nixLock.automerge, automerge, repository);
  }
  assert.deepEqual(nixPreset.lockFileMaintenance.automergeSchedule, ['at any time']);
});

test('lock refreshes merge by themselves only where the lock tool or the gate holds young releases', () => {
  for (const [manager, automerge] of [['pep621', true], ['bun', true], ['cargo', false], ['apm', false], ['nix', true]]) {
    const lock = resolvePackagePolicy(undefined, 'lockFileMaintenance', manager, { nix: true });
    assert.equal(lock.enabled, true, manager);
    assert.equal(lock.automerge, automerge, manager);
  }
});

test('release-age exceptions are limited to first-party, trusted-org, vulnerability alerts, and Claude Code', () => {
  assert.equal(preset.vulnerabilityAlerts.minimumReleaseAge, '1 day');

  const firstParty = findRule(
    preset,
    (rule) => rule.description?.startsWith('First-party updates from the listed owners'),
    'first-party zero-day rule',
  );
  assert.equal(firstParty.minimumReleaseAge, '0 days');

  const claudeCode = findRule(
    preset,
    (rule) => rule.matchPackageNames?.includes('@anthropic-ai/claude-code'),
    'Claude Code zero-day exception',
  );
  assert.equal(claudeCode.minimumReleaseAge, '0 days');

  const trustedOrg = findRule(
    preset,
    (rule) => rule.description?.startsWith('Auto-merge trusted-org updates'),
    'trusted-org zero-day rule',
  );
  assert.equal(trustedOrg.minimumReleaseAge, '0 days');

  for (const rule of preset.packageRules) {
    if (!rule.minimumReleaseAge) continue;
    const match = /^(\d+) days$/.exec(rule.minimumReleaseAge);
    assert.ok(match, `unexpected minimumReleaseAge: ${rule.minimumReleaseAge}`);
    const isFirstParty = rule === firstParty || rule === trustedOrg || rule.matchPackageNames?.some((name) =>
      /^(JacobPEvans|dryvist|jpe-)/i.test(name.replace('https://github.com/', '')) ||
      (matchesPattern('jpe-cribl/.github', name) && rule.groupSlug === 'first-party-dependencies'),
    );
    assert.ok(Number(match[1]) >= 3 || isFirstParty || rule === claudeCode,
      `unapproved release-age exception in ${rule.description}`);
  }
});

test('the shared AI workflow stays on the v2 release line in the held repositories only', () => {
  const rule = findRule(preset, (rule) => rule.allowedVersions
    && rule.matchPackageNames?.includes('JacobPEvans/.github-ai'), 'shared AI workflow release line');
  assert.deepEqual(rule.matchPackageNames, ['JacobPEvans/.github-ai']);
  assert.deepEqual(rule.matchManagers, ['github-actions']);
  assert.ok(rule.matchRepositories?.length, 'the hold names its repositories');

  const allowed = new RegExp(rule.allowedVersions.slice(1, -1));
  for (const version of ['v2', 'v2.15.0', '2.16.0']) assert.ok(allowed.test(version), version);
  for (const version of ['v3', 'v3.0.0', '20.1.0']) assert.ok(!allowed.test(version), version);
});

test('the review gate follows every release line, and every other caller moves to a new major by hand', () => {
  const rules = preset.packageRules.filter((rule) => rule.matchPackageNames?.includes('JacobPEvans/.github-ai'));
  const gate = rules.find((rule) => new RegExp(rule.allowedVersions?.slice(1, -1)).test('v4') && rule.matchJsonata);
  const hold = rules.findLastIndex((rule) => rule.allowedVersions && rule !== gate);
  assert.ok(rules.indexOf(gate) > hold, 'a later rule wins for the gate');

  const others = rules.find((rule) => rule.automerge === false);
  assert.match(others.matchJsonata[0], /^\$not\(.*_ai-merge-gate/);
  assert.ok(preset.packageRules.indexOf(others) > preset.packageRules.findLastIndex((rule) => rule.automerge === true),
    'no later rule merges a caller by itself');
});

test('Determinate Nix stays below 3.25.0, digests included', () => {
  const rule = findRule(preset, (rule) => rule.allowedVersions
    && rule.matchPackageNames?.includes('DeterminateSystems/determinate-nix-action'), 'Determinate Nix hold');
  const allowed = new RegExp(rule.allowedVersions.slice(1, -1));
  for (const version of ['v3.24.5', '3.24.2', 'v3.9.0']) assert.ok(allowed.test(version), version);
  for (const version of ['v3.25.0', '3.25.1', 'v3', 'v4.0.0']) assert.ok(!allowed.test(version), version);
  findRule(preset, (rule) => rule.enabled === false
    && rule.matchUpdateTypes?.includes('digest')
    && rule.matchPackageNames?.includes('DeterminateSystems/determinate-nix-action'), 'Determinate Nix digest hold');
});

test('PostgreSQL majors are never proposed as an image update', () => {
  const rule = findRule(preset, (rule) => rule.enabled === false && rule.matchPackageNames?.some((name) => name.includes('postgres')), 'PostgreSQL majors');
  const matches = (name, type) => matchesPackageRule(rule, name, type, 'docker-compose', { datasource: 'docker' });
  for (const name of ['postgres', 'mirror.gcr.io/library/postgres']) {
    assert.ok(matches(name, 'major'), name);
    assert.ok(!matches(name, 'minor'), name);
  }
  assert.ok(!matches('quay.io/prometheuscommunity/postgres-exporter', 'major'));
});

const scopedNpm = preset.customManagers.find((m) => m.datasourceTemplate === 'npm' && !m.depNameTemplate);
const gitUrl = preset.customManagers.find((m) => m.depTypeTemplate === 'ansible-git-url');
const gitSha = '7de2bfaf66dcd202d27ee9a8fb9b2ac54577aaf7';

const scalarPins = (manager, text) =>
  [...text.matchAll(new RegExp(manager.matchStrings[0], 'g'))].map(({ groups }) => ({ ...groups }));

test('Ansible package pins cover the same files as Docker image tags', () => {
  const images = preset.customManagers.find((m) => m.description.startsWith('Track Docker image tags'));
  for (const manager of [scopedNpm, gitUrl]) assert.deepEqual(manager.managerFilePatterns, images.managerFilePatterns);
});

test('scoped npm scalars and consecutive list items supply their own name and exact version', () => {
  assert.equal(scopedNpm.versioningTemplate, 'npm');
  const text = [
    "next_ai_drawio_docker_mcp_package: '@next-ai-drawio/mcp-server@0.4.15'",
    'llm_router_mcp_slack_args:',
    '  - --yes',
    '  - "@modelcontextprotocol/server-slack@2025.4.25"',
    '  - "@tools/cli@1.2.3-rc.1+build.2" # preview',
  ].join('\r\n');
  assert.deepEqual(scalarPins(scopedNpm, text), [
    { depName: '@next-ai-drawio/mcp-server', currentValue: '0.4.15' },
    { depName: '@modelcontextprotocol/server-slack', currentValue: '2025.4.25' },
    { depName: '@tools/cli', currentValue: '1.2.3-rc.1+build.2' },
  ]);
});

test('only whole scoped npm pins match', () => {
  for (const line of [
    '# pkg: "@org/pkg@1.2.3"', 'x: y # - "@org/pkg@1.2.3"', '- "me@org/pkg@1.2.3"', '- "@org/pkg@latest"',
    '- "@org/pkg@^1.2.3"', '- "@org/pkg@1.2.x"', '- "@org/pkg@1.2.3 - 2.0.0"', '- "@org/pkg@{{ version }}"',
    '- "@org/pkg@1.2.3{{ suffix }}"', 'args: "npx @org/pkg@1.2.3"',
  ]) assert.deepEqual(scalarPins(scopedNpm, line), [], line);
});

test('GitHub git+https pins identify the repository and only its digest', () => {
  assert.equal(gitUrl.datasourceTemplate, 'git-refs');
  assert.equal(gitUrl.currentValueTemplate, undefined);
  const packageName = 'https://github.com/basher83/Zammad-MCP';
  for (const line of [`  - git+${packageName}.git@${gitSha}`, `pkg: "git+${packageName}@${gitSha}" # source`]) {
    assert.deepEqual(scalarPins(gitUrl, line), [{ depName: 'basher83/Zammad-MCP', packageName, currentDigest: gitSha }]);
  }
});

test('only whole GitHub git+https commit pins match', () => {
  const url = 'git+https://github.com/org/tool.git';
  for (const line of [
    `# - ${url}@${gitSha}`, `- ${url}@main`, `- ${url}@${gitSha.slice(1)}`, `- ${url}@${gitSha}0`,
    `- git+https://example.com/org/tool@${gitSha}`, `- https://github.com/org/tool@${gitSha}`,
  ]) assert.deepEqual(scalarPins(gitUrl, line), [], line);
});

test('only outside Ansible Git URLs require manual review and retain the seven-day hold when dated', () => {
  for (const [owner, firstParty] of [['basher83', false], ['jpe-nix-extra', false], ['JPE-NIX', true]]) {
    const policy = resolvePackagePolicy(`https://github.com/${owner}/tool`, 'digest', 'custom.regex', {
      datasource: gitUrl.datasourceTemplate, depType: gitUrl.depTypeTemplate,
    });
    assert.equal(policy.automerge, firstParty);
    assert.equal(policy.groupName, null);
    assert.equal(policy.minimumReleaseAge, firstParty ? '0 days' : '7 days');
    assert.equal(policy.minimumReleaseAgeBehaviour, 'timestamp-optional');
    assert.deepEqual(policy.labels, firstParty ? [] : ['dep:review']);
  }
});

test('Molecule scenario image annotations track the annotated tag and digest', () => {
  const manager = preset.customManagers.find((m) => m.managerFilePatterns?.some((p) => p.includes('molecule')));
  assert.ok(manager, 'missing Molecule image customManager');
  assert.equal(manager.versioningTemplate, 'docker');

  const pathRegex = new RegExp(manager.managerFilePatterns[0].slice(1, -1));
  assert.ok(pathRegex.test('molecule/openbao/molecule.yml'));
  assert.ok(!pathRegex.test('molecule/openbao/converge.yml'));

  const matchRegex = new RegExp(manager.matchStrings[0]);
  const digest = '0123456789abcdef'.repeat(4);
  const image = 'registry.example.com/team/image';
  const plain = `    # renovate: datasource=docker depName=${image}\n    image: ${image}:1.2.3@sha256:${digest}\n`;
  const folded = `    # renovate: datasource=docker depName=${image}\n    image: >-\n      ${image}:1.2.4@sha256:${digest}\n`;
  const unannotated = `    image: ${image}:1.2.3@sha256:${digest}\n`;
  const portRegistry = `    # renovate: datasource=docker depName=${image}\n    image: registry.example.com:5000/team/image:1.2.5@sha256:${digest}\n`;

  const plainMatch = matchRegex.exec(plain);
  assert.equal(plainMatch.groups.datasource, 'docker');
  assert.equal(plainMatch.groups.depName, image);
  assert.equal(plainMatch.groups.currentValue, '1.2.3');
  assert.equal(plainMatch.groups.currentDigest, `sha256:${digest}`);

  const foldedMatch = matchRegex.exec(folded);
  assert.equal(foldedMatch.groups.currentValue, '1.2.4');
  assert.equal(foldedMatch.groups.currentDigest, `sha256:${digest}`);

  assert.equal(matchRegex.exec(unannotated), null);
  assert.equal(matchRegex.exec(portRegistry).groups.currentValue, '1.2.5');
});

test('outside Ansible collections and roles are written as a commit with the release as a comment', () => {
  const manager = (depType) => preset.customManagers.find((m) => m.depTypeTemplate === depType);
  const sha = '0123456789abcdef0123456789abcdef01234567';
  const collection = (version, name = 'https://github.com/ansible-collections/amazon.aws.git') =>
    `name: ${name}\n    type: git\n    version: ${version}`;
  const role = (version, lines = '.git\n    scm: git') => `src: https://github.com/acme/ansible-role-app${lines}\n    version: ${version}`;
  const match = (depType, text) => new RegExp(manager(depType).matchStrings[0]).exec(`  - ${text}\n`);
  const rewrite = (depType, text) => {
    const { depName, indentation, currentValue } = match(depType, text).groups;
    const values = { depName, indentation, newDigest: sha, newValue: currentValue };
    return manager(depType).autoReplaceStringTemplate
      .replace(/{{#if newDigest}}(.*?){{\/if}}/, '$1')
      .replace(/{{{(\w+)}}}/g, (_, key) => values[key]);
  };

  for (const [depType, entry, tag] of [
    ['ansible-collection', collection, '12.0.0'], ['ansible-role', role, 'v3.8.2-1'],
  ]) {
    const pinned = entry(`${sha} # ${tag}`);
    assert.equal(manager(depType).datasourceTemplate, 'github-tags');
    assert.equal(match(depType, pinned).groups.currentDigest, sha);
    for (const text of [pinned, entry(tag), entry(`"${tag}"`)]) {
      assert.equal(match(depType, text)[0], text);
      assert.equal(rewrite(depType, text), pinned);
    }
    assert.equal(match(depType, entry(sha)), null);
  }
  assert.equal(rewrite('ansible-role', role('"v2.1.6"', '')), role(`${sha} # v2.1.6`));
  assert.equal(match('ansible-collection', collection('v1', 'https://github.com/jpe-ansible/app.git')), null);
  assert.equal(match('ansible-collection', collection('12.0.0', 'https://git.example.com/team/collection.git')), null);

  const ruleFor = (depType, key) => findRule(preset, (r) => r.matchDepTypes?.includes(depType) && key in r, `${depType} ${key}`);
  assert.equal(ruleFor('ansible-collection', 'pinDigests'), ruleFor('ansible-role', 'pinDigests'));
  const firstParty = ruleFor('ansible-collection', 'automerge');
  assert.ok(new RegExp(firstParty.matchPackageNames[0].slice(1, -2), 'i').test('jpe-ansible/app'));
  assert.deepEqual([firstParty.enabled, firstParty.pinDigests, firstParty.automerge], [undefined, false, false]);
  assert.ok(preset.packageRules.indexOf(firstParty) > preset.packageRules.indexOf(ruleFor('ansible-collection', 'pinDigests')));

  const inFolder = preset.customManagers.find((m) => m.description.includes('in a folder'));
  const { depName, currentValue } = new RegExp(inFolder.matchStrings[0])
    .exec(collection('v5.1.0', 'https://github.com/jpe-ansible/app.git#/ansible/')).groups;
  assert.deepEqual([depName, currentValue], ['jpe-ansible/app', 'v5.1.0']);
  assert.equal(ruleFor('ansible-role', 'automerge').automerge, false);
});

test('major version tags are tracked in checkout refs, flake inputs and Markdown references', () => {
  const managers = preset.customManagers.filter((m) => m.versioningTemplate === 'regex:^v(?<major>\\d+)$');
  assert.equal(managers.length, 3);

  const tracked = (file, text) => managers
    .filter((m) => m.managerFilePatterns.some((p) => new RegExp(p.slice(1, -1)).test(file)))
    .flatMap((m) => m.matchStrings.flatMap((s) => [...text.matchAll(new RegExp(s, 'g'))]))
    .map(({ groups }) => [`${groups.depName}@${groups.currentValue}`, groups.currentDigest].filter(Boolean).join(' '));
  const repo = 'jpe-ai-agents/ai-llm-prompts';

  assert.deepEqual(tracked('.github/actions/a/action.yml', `  repository: ${repo}\n  ref: v1\n`), [`${repo}@v1`]);
  assert.deepEqual(tracked('flake.nix', `url = "github:${repo}?ref=v1";`), [`${repo}@v1`]);
  // Tag and commit are read together, so a new major cannot leave the old commit behind.
  const commit = 'a'.repeat(40);
  assert.deepEqual(tracked('flake.nix', `url = "git+https://github.com/${repo}?ref=v1&rev=${commit}&shallow=1";`),
    [`${repo}@v1 ${commit}`]);
  assert.deepEqual(tracked('docs/a.md', `[a](https://github.com/${repo}/blob/v1/a.md) \`${repo}@v1/a\``),
    [`${repo}@v1`, `${repo}@v1`]);

  // Exact versions, branches and third-party references belong to other managers or to none.
  assert.deepEqual(tracked('a.yml', `  repository: ${repo}\n  ref: v1.2.3\n`), []);
  assert.deepEqual(tracked('flake.nix', 'url = "github:cachix/git-hooks.nix?ref=v1";'), []);
  assert.deepEqual(tracked('a.md', `https://github.com/${repo}/blob/v1.2.3/a.md https://github.com/${repo}/blob/main/a.md`), []);
  assert.deepEqual(tracked('a.md', 'https://github.com/actions/checkout/tree/v4/'), []);

  const manualMajor = findRule(preset, (rule) => rule.matchFileNames?.includes('flake.nix')
    && rule.automerge === false, 'manual flake input majors');
  assert.deepEqual(manualMajor.matchUpdateTypes, ['major']);
  // The nix manager moves the commit, together with flake.lock.
  const watched = (updateType) => resolvePackagePolicy(repo, updateType, 'custom.regex', { fileName: 'flake.nix' }).enabled;
  assert.deepEqual([watched('major'), watched('digest')], [true, false]);
  findRule(preset, (rule) => rule.allowedVersions && rule.matchManagers?.includes('custom.regex')
    && rule.matchPackageNames?.includes('JacobPEvans/.github-ai'), 'shared AI workflow v2 hold for tracked tags');
});

test('the Python hold covers the shared Ansible workflow repository and the Ansible repositories', () => {
  const hold = findRule(preset, (rule) => rule.matchDepNames?.includes('python')
    && rule.allowedVersions === '<3.15' && rule.matchRepositories, 'Python hold for Ansible repositories');
  for (const repo of ['jpe-ansible/.github', 'jpe-ansible/ansible-collection-hermes', 'dryvist/homelab-contracts']) {
    assert.ok(matchesPatterns(repo, hold.matchRepositories), `${repo} must be held below Python 3.15`);
  }
  assert.equal(matchesPatterns('JacobPEvans/.github', hold.matchRepositories), false);
});

test('third-party agent skills are read before they merge, first-party packages stay on their major tag', () => {
  for (const name of ['anthropics/claude-plugins-official', 'hashicorp/agent-skills', 'jpe-other/agent-skills']) {
    for (const updateType of ['major', 'minor', 'patch', 'digest']) {
      const policy = resolvePackagePolicy(name, updateType, 'apm');
      assert.equal(policy.automerge, false, `${name} ${updateType}`);
      assert.equal(policy.groupName, 'third-party agent skills', `${name} ${updateType}`);
      assert.ok(policy.labels.includes('human:review'), `${name} ${updateType}`);
    }
  }

  const majorTag = findRule(preset, (rule) => rule.matchManagers?.includes('apm') && rule.versioning, 'agent package major tags');
  const versions = new RegExp(majorTag.versioning.replace('regex:', ''));
  assert.ok(versions.test('v0'));
  assert.ok(!versions.test('v0.1.0'));
  for (const name of ['jpe-ai-agents/agent-skills', 'jpe-ansible/agent-skills', 'jpe-opentofu/agent-skills']) {
    assert.ok(matchesPatterns(name, majorTag.matchPackageNames), name);
    assert.equal(resolvePackagePolicy(name, 'major', 'apm').automerge, true, name);
  }
});

test('Molecule images update once a month in their own group and are read before they merge', () => {
  for (const name of ['geerlingguy/docker-debian12-ansible', 'mirror.gcr.io/geerlingguy/docker-debian12-ansible', 'trfore/docker-debian12-systemd']) {
    for (const updateType of ['major', 'minor', 'patch', 'digest', 'pinDigest']) {
      const policy = resolvePackagePolicy(name, updateType, 'custom.regex', { datasource: 'docker' });
      assert.equal(policy.automerge, false, `${name} ${updateType}`);
      assert.equal(policy.groupName, 'Molecule images', `${name} ${updateType}`);
      assert.deepEqual(policy.schedule, ['* * 1 * *'], `${name} ${updateType}`);
      assert.ok(policy.labels.includes('human:review'), `${name} ${updateType}`);
    }
  }
  assert.equal(resolvePackagePolicy('library/debian', 'digest', 'custom.regex', { datasource: 'docker' }).automerge, true);
});

test('every first-party rule names the same owners', () => {
  const lists = [...preset.packageRules, ...nixPreset.packageRules]
    .flatMap((rule) => rule.matchPackageNames ?? [])
    .map((pattern) => pattern.match(/\(JacobPEvans\|[^)]*\)/)?.[0])
    .filter(Boolean);
  assert.ok(lists.length > 1);
  assert.equal(new Set(lists).size, 1);
});
