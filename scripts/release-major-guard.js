'use strict';

const { execFileSync } = require('node:child_process');
const { appendFileSync, readFileSync } = require('node:fs');
const api = (route, ...args) => execFileSync('gh', ['api', route, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const major = (version) => {
  const match = /^v?(0|[1-9]\d*)\.\d+\.\d+(?:[-+].*)?$/.exec(version);
  if (!match) throw new Error();
  return Number(match[1]);
};

function classify(base, head, title, latestTag) {
  try {
    if (base === null && head === null) return { blocked: major(/\brelease\s+v?(\d+\.\d+\.\d+)\b/i.exec(title)?.[1]) > major(latestTag) };
    if (base === null || head === null) throw new Error();
    const before = JSON.parse(base), after = JSON.parse(head);
    if (!before || !after || Array.isArray(before) || Array.isArray(after) || typeof before !== 'object' || typeof after !== 'object') throw new Error();
    // release-please starts a component at 0.0.0, so a step from there is its first release, like a new name.
    return { blocked: Object.entries(after).some(([name, version]) => major(version) > major(before[name] ?? version) && before[name] !== '0.0.0') };
  } catch {
    return { blocked: true, warning: true };
  }
}

function manifest(repo, ref) {
  try {
    return Buffer.from(JSON.parse(api(`repos/${repo}/contents/.release-please-manifest.json?ref=${ref}`)).content, 'base64').toString('utf8');
  } catch (error) {
    if (String(error.stderr).includes('HTTP 404')) return null;
    throw error;
  }
}

if (require.main === module) {
  let result;
  try {
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const repo = process.env.GITHUB_REPOSITORY, base = manifest(repo, event.pull_request.base.sha), head = manifest(repo, event.pull_request.head.sha);
    result = classify(base, head, event.pull_request.title, base === null && head === null ? api(`repos/${repo}/releases/latest`, '--jq', '.tag_name') : undefined);
  } catch {
    result = { blocked: true, warning: true };
  }
  appendFileSync(process.env.GITHUB_OUTPUT, `blocked=${result.blocked}\n`);
  if (result.warning) console.log('::warning::Could not determine the release version; auto-merge not enabled.');
}

module.exports = { classify };
