'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

const workflow = readFileSync(
  join(__dirname, '../.github/workflows/_ansible-ci.yml'),
  'utf8',
);
const action = readFileSync(
  join(__dirname, '../.github/actions/ansible-collections/action.yml'),
  'utf8',
);
const galaxySources = readFileSync(
  join(__dirname, '../.github/actions/ansible-collections/galaxy-sources.yml'),
  'utf8',
);

const ansibleLintStart = workflow.indexOf('  ansible-lint:\n');
const moleculeStart = workflow.indexOf('\n  molecule:\n', ansibleLintStart);
const sharedChecksStart = workflow.indexOf('\n  shared-checks:\n', moleculeStart);
assert.notEqual(ansibleLintStart, -1, 'Ansible lint job is present');
assert.notEqual(moleculeStart, -1, 'Molecule job follows Ansible lint');
assert.notEqual(sharedChecksStart, -1, 'Shared checks job follows Molecule');
const ansibleLint = workflow.slice(ansibleLintStart, moleculeStart);
const molecule = workflow.slice(moleculeStart, sharedChecksStart);

// Evaluates a Galaxy install step's `if:` for a cache state and a
// requirements.yml digest, so the tests assert when the step runs rather than
// how the expression is spelled.
function runsWhen(slice, { cacheHit, requirements }) {
  const expr = slice
    .match(/^\s*if: \$\{\{ (.*) \}\}\s*$/m)[1]
    .replace('steps.galaxy-cache.outputs.cache-hit', JSON.stringify(cacheHit))
    .replace("hashFiles('requirements.yml')", JSON.stringify(requirements));
  return new Function(`return (${expr});`)();
}

const INSTALL_STATES = [
  { cacheHit: 'false', requirements: 'digest', runs: true },
  { cacheHit: 'true', requirements: 'digest', runs: true },
  { cacheHit: 'false', requirements: '', runs: false },
];

test('refreshes collections on every run and reconciles roles before lint', () => {
  const cacheStart = ansibleLint.indexOf('- name: Cache Ansible Galaxy content');
  const collectionsStart = ansibleLint.indexOf('- name: Install Ansible collections');
  const rolesStart = ansibleLint.indexOf('- name: Install Ansible roles');
  const lintActionStart = ansibleLint.indexOf('- name: Run ansible-lint');

  assert.ok(cacheStart >= 0, 'Ansible lint job caches Galaxy content');
  assert.ok(collectionsStart > cacheStart, 'collection install follows cache restore');
  assert.ok(rolesStart > collectionsStart, 'role install follows collection install');
  assert.ok(lintActionStart > rolesStart, 'ansible-lint runs after dependency reconciliation');
  assert.match(ansibleLint.slice(cacheStart, collectionsStart), /id: galaxy-cache/);
  assert.match(ansibleLint.slice(cacheStart, collectionsStart), /restore-keys:/);

  const collections = ansibleLint.slice(collectionsStart, rolesStart);
  const roles = ansibleLint.slice(rolesStart, lintActionStart);
  for (const state of INSTALL_STATES) {
    assert.equal(runsWhen(collections, state), state.runs, JSON.stringify(state));
    assert.equal(runsWhen(roles, state), state.runs, JSON.stringify(state));
  }
  assert.match(collections, /uses: \.\/\.org-ansible-checkout\/\.github\/actions\/ansible-collections/);
});

test('uses a fresh, versioned Galaxy cache namespace in both jobs', () => {
  const versionedKey = "key: ansible-galaxy-v2-${{ runner.os }}-${{ hashFiles('requirements.yml') }}";
  const versionedRestoreKey = 'ansible-galaxy-v2-${{ runner.os }}-';
  const legacyPrefix = 'ansible-galaxy-${{ runner.os }}-';

  assert.equal(workflow.split(versionedKey).length - 1, 2);
  assert.ok(ansibleLint.includes(versionedRestoreKey));
  assert.equal(workflow.includes(legacyPrefix), false);
});

test('refreshes Molecule collections and roles on every run', () => {
  const collectionsStart = molecule.indexOf('- name: Install Ansible collections');
  const rolesStart = molecule.indexOf('- name: Install Ansible roles');
  const moleculeTestStart = molecule.indexOf('run: molecule test');

  assert.ok(collectionsStart >= 0);
  assert.ok(rolesStart > collectionsStart);
  assert.ok(moleculeTestStart > rolesStart);

  const collections = molecule.slice(collectionsStart, rolesStart);
  const roles = molecule.slice(rolesStart, moleculeTestStart);
  for (const state of INSTALL_STATES) {
    assert.equal(runsWhen(collections, state), state.runs, JSON.stringify(state));
    assert.equal(runsWhen(roles, state), state.runs, JSON.stringify(state));
  }
  assert.match(collections, /uses: \.\/\.org-ansible-checkout\/\.github\/actions\/ansible-collections/);
});

test('collection action uses Galaxy, cached offline copies, and pinned Git sources in order', () => {
  assert.match(action, /ansible-galaxy collection install -r requirements\.yml \|\| offline \|\| \{/);
  assert.match(action, /shallow "\$GALAXY_SOURCES" && ansible-galaxy collection install -r "\$GALAXY_SOURCES" && offline/);
  assert.match(action, /GALAXY_SOURCES: \$\{\{ github\.action_path \}\}\/galaxy-sources\.yml/);
  for (const version of galaxySources.matchAll(/^\s+version: (.*)$/gm)) {
    assert.match(version[1], /^[0-9a-f]{40}(?: # .+)?$/);
  }
});

test('collection action drops the cached copies of our own collections only', () => {
  const root = mkdtempSync(join(tmpdir(), 'collections-'));
  for (const name of ['dryvist/homelab', 'jacobpevans/platform', 'community/general']) {
    mkdirSync(join(root, 'ansible_collections', name), { recursive: true });
  }
  execFileSync('bash', ['-c', action.match(/^\s*rm -rf .*$/m)[0]], { env: { ...process.env, collections_root: root } });
  assert.deepEqual(readdirSync(join(root, 'ansible_collections'), { recursive: true }).sort(),
    ['community', 'community/general', 'dryvist']);
});

test('offline lint finds the roles of the repository\'s own collection', () => {
  const lint = workflow.slice(workflow.indexOf('- name: Run ansible-lint'));
  const install = lint.indexOf('ansible-galaxy collection install . --no-deps --force --offline -p .ansible/collections');
  assert.ok(lint.indexOf('export ANSIBLE_COLLECTIONS_PATH="$PWD/.ansible/collections:') < install);
  assert.ok(install > 0 && install < lint.indexOf('--offline "${args[@]}"'));
});

test('git reads a shallow copy of each pinned source', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shallow-'));
  const url = 'https://github.com/ansible-collections/a.b.git';
  const git = (args, env = {}) =>
    execFileSync('git', args, { cwd: dir, env: { ...process.env, ...env }, encoding: 'utf8' }).trim();
  const author = {
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test',
  };
  git(['init', '-q', '--bare', 'source']);
  const tree = git(['-C', 'source', 'hash-object', '-w', '-t', 'tree', '/dev/null']);
  const commit = (...parents) =>
    git(['-C', 'source', 'commit-tree', tree, '-m', 'c', ...parents.flatMap((p) => ['-p', p])], author);
  const pinned = commit(commit());
  git(['-C', 'source', 'update-ref', 'refs/tags/1.2.3', pinned]);
  git(['-C', 'source', '-c', 'tag.gpgSign=false', 'tag', '-a', '1.2.4', '-m', 'annotated', pinned], author);
  git(['-C', 'source', 'update-ref', 'refs/heads/main', commit(pinned)]);
  git(['config', '--file', 'global', `url.file://${dir}/source.insteadOf`, url]);

  for (const version of [`${pinned} # 1.2.3`, '"1.2.3"', '1.2.4']) {
    const copies = join(dir, `copies-${version.length}`);
    writeFileSync(join(dir, 'requirements.yml'),
      `collections:\n  - name: community.other\n    version: 1.0.0\n  - name: ${url}\n    type: git\n    version: ${version}\n`);
    execFileSync('bash', [join(__dirname, '../.github/actions/ansible-collections/shallow-sources.sh'),
      join(dir, 'requirements.yml'), copies], { env: { ...process.env, GIT_CONFIG_GLOBAL: join(dir, 'global') } });

    const clone = `clone-${version.length}`;
    git(['clone', '-q', url, clone], {
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'include.path',
      GIT_CONFIG_VALUE_0: join(copies, 'gitconfig'),
    });
    git(['-C', clone, 'checkout', '-q', version.replace(/["]| #.*/g, '')]);
    assert.equal(git(['-C', clone, 'rev-parse', 'HEAD']), pinned);
    assert.equal(git(['-C', clone, 'rev-list', '--count', 'HEAD']), '1');
  }
});
