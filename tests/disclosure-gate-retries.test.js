'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');

const workflow = readFileSync('.github/workflows/_disclosure-gate.yml', 'utf8');

test('gitleaks scans with both rulesets, redacted, also when the first scan fails', () => {
  const scans = [...workflow.matchAll(/^ {8}run: '"\$RUNNER_TEMP\/gitleaks" git --config "\$RUNNER_TEMP\/gitleaks-(\w+)\.toml" --redact /gm)];
  assert.deepEqual(scans.map((m) => m[1]), ['base', 'private']);
  assert.match(workflow, /- name: Scan every commit with the org private ruleset\n\s+if: \$\{\{ !cancelled\(\) \}\}\n/);
  assert.match(workflow, /timeout-minutes: 2$/m);
});

test('the gitleaks download is retried and checked against its pinned digest before it is unpacked', () => {
  assert.match(workflow, /curl -fsSL --retry 3 --retry-all-errors [\s\S]+?\n\s+echo "[0-9a-f]{64} {2}\$RUNNER_TEMP\/gitleaks\.tar\.gz" \| sha256sum -c -\n\s+tar -xzf /);
});

test('the public base keeps the built-in rules and disables only generic-api-key', () => {
  assert.match(workflow, /\[extend\]\n\s+useDefault = true\n\s+disabledRules = \["generic-api-key"\]\n/);
});

test('an empty private ruleset fails by name instead of falling back silently', () => {
  assert.match(workflow, /if \[ -z "\$GITLEAKS_PRIVATE_CONFIG" \]; then\n\s+echo "::error title=GITLEAKS_PRIVATE_CONFIG empty::[^\n]+"\n\s+exit 1\n\s+fi/);
});
