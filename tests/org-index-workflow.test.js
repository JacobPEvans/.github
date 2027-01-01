import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const workflow = readFileSync(
  new URL('../.github/workflows/_org-index.yml', import.meta.url),
  'utf8',
);

test('the rendered index stays within the lint limits by construction', () => {
  const render = workflow.slice(
    workflow.indexOf('      - name: Read repository metadata and render indexes'),
    workflow.indexOf('      - name: Write the repository index lint config'),
  );

  assert.match(render, /def wrap\(\$width\)/, 'long descriptions must be wrapped onto continuation lines');
  assert.match(render, /wrap\(156\)/, 'wrapping must stay under the 160 column lint limit');
  assert.doesNotMatch(render, /\| Repository \| Description \| Topics \|/, 'table rows cannot be wrapped');
  assert.match(render, /sections\(\$archived; " \(archived\)"\)/, 'archived group headings must not repeat the active ones');
  assert.match(render, /printf '# %s\\n\\n<!-- org-index:start -->/, 'a new profile file must start with a top-level heading');
  assert.doesNotMatch(render, /"[_*]No /, 'empty-state text has no emphasis: markdownlint and Prettier want different marks');
});

test('repositories stand under the title of their group, in the order of the group list', () => {
  const program = workflow.match(/--slurpfile groups "\$RUNNER_TEMP\/groups\.json" '\n([\s\S]*?)\n {10}' > /)[1];
  const folder = mkdtempSync(join(tmpdir(), 'org-index-'));
  const file = (name, value) => {
    writeFileSync(join(folder, name), JSON.stringify(value));
    return join(folder, name);
  };
  const repo = (name, group) => ({ name, group, description: 'text', url: `https://example.com/${name}`, isArchived: false, topics: ['extra'] });
  const groups = file('groups.json', {
    oneOf: [
      { const: 'media', title: 'Media', description: 'Films' },
      { const: 'cicd', title: 'CI/CD', description: 'Checks' },
    ],
  });
  const repos = file('repos.json', [repo('a', ''), repo('b', 'group-cicd'), repo('c', 'group-media'), repo('d', 'group-cicd'), repo('e', 'group-unlisted')]);
  const { markdown } = JSON.parse(
    execFileSync('jq', ['-n', '--arg', 'org', 'example', '--slurpfile', 'repos', repos, '--slurpfile', 'groups', groups, program]),
  );

  const heading = (id, title) =>
    `### [![${title}](https://jacobpevans.github.io/tiles/platform/${id}.svg) ${title}](https://github.com/topics/group-${id})`;
  assert.deepEqual(markdown.match(/^### .*/gm), [heading('media', 'Media'), heading('cicd', 'CI/CD'), '### Other']);
  assert.match(markdown, /^\| \[CI\/CD\]\(https:\/\/github\.com\/topics\/group-cicd\) \| Checks \| 2 \|$/m);
  assert.match(markdown, /^- \[c\]\(https:\/\/example\.com\/c\): text$/m, 'an entry is its link and description only, to stay under the file size limit');
});

test('the generated block is separated from its markers by blank lines', () => {
  assert.match(workflow, /print; printf "\\n%s\\n", body; inside = 1/, 'formatters add blank lines around the block, so the generator writes them');
});

test('generated README is linted before the index pull request is opened or updated', () => {
  const lintStep = workflow.indexOf('      - name: Lint the generated repository index');
  const pullRequestStep = workflow.indexOf('      - name: Open or update the index pull request');

  assert.notEqual(lintStep, -1, 'the generated README lint step must exist');
  assert.notEqual(pullRequestStep, -1, 'the index pull request step must exist');
  assert.ok(lintStep < pullRequestStep, 'lint must run before pull request writes');

  const lintConfig = workflow.slice(lintStep, pullRequestStep);
  assert.match(lintConfig, /uses: DavidAnson\/markdownlint-cli2-action@/);
  assert.match(workflow, /cp "\$RUNNER_TEMP\/org-index\.md" org-index\.lint\.md/);
  assert.match(lintConfig, /globs: org-index\.lint\.md/);
});

test('changed indexes use a GitHub-signed GraphQL commit after resetting the branch to the default head', () => {
  const commitStep = workflow.slice(workflow.indexOf('      - name: Open or update the index pull request'));
  const noDiff = commitStep.indexOf('git diff --cached --quiet');
  const updateRef = commitStep.indexOf('gh api --method PATCH');
  const createCommit = commitStep.indexOf('createCommitOnBranch');

  assert.notEqual(noDiff, -1, 'the no-diff short-circuit must remain');
  assert.ok(noDiff < updateRef, 'unchanged indexes must exit before updating the automation branch');
  assert.ok(updateRef < createCommit, 'the automation branch must be reset before adding the signed commit');
  assert.match(commitStep, /head_oid=\$\(git rev-parse "\$DEFAULT_BRANCH"\)/);
  assert.match(commitStep, /gh api --method PATCH .*git\/refs\/\$branch_ref/);
  assert.match(commitStep, /gh api --method POST .*git\/refs/);
  assert.match(commitStep, /expectedHeadOid: \$head_oid/);
  assert.match(commitStep, /signature \{ isValid wasSignedByGitHub \}/);
  assert.match(commitStep, /GraphQL commit was not verified as GitHub-signed/);
  assert.match(commitStep, /base64 -w0 < "\$OUTPUT_PATH"/);
  assert.match(commitStep, /base64 -w0 < llms\.txt/);
  assert.match(commitStep, /message: \{ headline: "chore\(index\): regenerate org index" \}/);
  assert.doesNotMatch(commitStep, /\bgit commit\b|\bgit push\b/);
  assert.match(commitStep, /gh pr list --head "\$branch"/);
  assert.match(commitStep, /gh pr edit "\$pr" --base "\$DEFAULT_BRANCH"/);
  assert.match(commitStep, /gh pr create --base "\$DEFAULT_BRANCH" --head "\$branch"/);
});
