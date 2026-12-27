'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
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
  assert.match(action, /ansible-galaxy collection install -r "\$GALAXY_SOURCES" && offline/);
  assert.match(action, /GALAXY_SOURCES: \$\{\{ github\.action_path \}\}\/galaxy-sources\.yml/);
  for (const version of galaxySources.matchAll(/^\s+version: (.*)$/gm)) {
    assert.match(version[1], /^[0-9a-f]{40}(?: # .+)?$/);
  }
});

test('offline lint finds the roles of the repository\'s own collection', () => {
  const lint = workflow.slice(workflow.indexOf('- name: Run ansible-lint'));
  const install = lint.indexOf('ansible-galaxy collection install . --no-deps --force --offline -p .ansible/collections');
  assert.ok(lint.indexOf('export ANSIBLE_COLLECTIONS_PATH="$PWD/.ansible/collections:') < install);
  assert.ok(install > 0 && install < lint.indexOf('--offline "${args[@]}"'));
});
