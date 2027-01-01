# JacobPEvans/.github

Reusable GitHub workflows for generic CI, releases, linting, validation, and repository policy, with shared tooling and configuration.

AI review and agent automation workflows live in [JacobPEvans/.github-ai](https://github.com/JacobPEvans/.github-ai).

## Pull request descriptions

Every pull request description follows the [pull request template](.github/PULL_REQUEST_TEMPLATE/pull_request_template.md).

## Security reports

Report a vulnerability as described in the [security policy](SECURITY.md).

## Reusable workflows

| Workflow | Purpose | Inputs |
| --- | --- | --- |
| [`_file-size.yml`](.github/workflows/_file-size.yml) | File-size check with org defaults and per-repo overrides. | `runner_label`. |
| [`_flake-lock-fresh.yml`](.github/workflows/_flake-lock-fresh.yml) | Owned flake-input pins; optional GitHub input age. | `runner_label`, `max_age_days`. |
| [`_markdown-lint.yml`](.github/workflows/_markdown-lint.yml) | Markdown lint with the caller's own config, falling back to org defaults. | `runner_label`. |
| [`_org-index.yml`](.github/workflows/_org-index.yml) | Org index by `group-<name>` topic, and `llms.txt`. | `visibility_scope`, `output_path`. |
| [`_osv-scan.yml`](.github/workflows/_osv-scan.yml) | Lockfile vulnerability scanning via Google OSV. | `runner_label`, `scan_args`, `config_file`. |
| [`_promotion-pr.yml`](.github/workflows/_promotion-pr.yml) | One promotion PR at a time from `promote/<version>`, pinned at a release commit. | None. |
| [`_zizmor.yml`](.github/workflows/_zizmor.yml) | Workflow security audit with the org's canonical policy. | `zizmor_version`, `runner_label`. |

`visibility_scope` accepts `public` or `all`; `output_path` defaults to
`profile/README.md`.

The caller needs the `GH_ACTION_RELEASE_PLEASE_PRIVATE_KEY` secret and the
`GH_ACTION_RELEASE_PLEASE_APP_ID` organization variable. The App needs contents
and pull request write on the caller repository, plus repository metadata read
for `visibility_scope: all`. Public scope lists repositories with the workflow
token. All scope mints an organization read token. Both open the index pull
request with a caller-repository token.

`JacobPEvans/.github` calls this workflow weekly and on manual dispatch with
`visibility_scope: public`. For `JacobPEvans/.github-private`, the caller is:

```yaml
name: Organization Index

on:
  schedule:
    - cron: "17 8 * * 1"
  workflow_dispatch:

permissions: {}

jobs:
  org-index:
    permissions: {}
    uses: JacobPEvans/.github/.github/workflows/_org-index.yml@v1
    with:
      visibility_scope: all
    secrets:
      GH_ACTION_RELEASE_PLEASE_PRIVATE_KEY: ${{ secrets.GH_ACTION_RELEASE_PLEASE_PRIVATE_KEY }}
```

`_promotion-pr.yml` opens at most one pull request on a git-flow repository from a short-lived `promote/<version>` branch
at the newest release commit on `develop` that is not yet in `main`. It is set to auto-merge by merge commit.
Through `_release.yml` it runs on every push to `develop` or `main`, so the next push makes up for a run that failed.

The caller needs the `GH_ACTION_RELEASE_PLEASE_PRIVATE_KEY` secret and the `GH_ACTION_RELEASE_PLEASE_APP_ID`
organization variable. The App needs contents write and pull request write on the caller repository. Callers
pinned to `@v1` resolve this workflow once a release moves the `v1` tag to a commit that contains it. A git-flow
repository calls it weekly with:

```yaml
name: Weekly Promotion PR
on:
  schedule:
    - cron: "13 12 * * 6"
permissions: {}
jobs:
  promotion-pr:
    uses: JacobPEvans/.github/.github/workflows/_promotion-pr.yml@v1
    secrets:
      GH_ACTION_RELEASE_PLEASE_PRIVATE_KEY: ${{ secrets.GH_ACTION_RELEASE_PLEASE_PRIVATE_KEY }}
```

## Required workflow

[`main-source-gate.yml`](.github/workflows/main-source-gate.yml) requires pull requests targeting `main` in
ruleset-targeted repositories to use `develop` or `hotfix/<name>` from the same repository. An organization's
`.github` repository can call it through `workflow_call` for an organization ruleset. Organization `.github`
repositories use trunk flow and are not ruleset targets, so the workflow skips any repository named `.github`.

## CI Gate (Merge Gate)

[`_ci-gate.yml`](.github/workflows/_ci-gate.yml) is the reusable branch-protection gate: callers
add one thin job (`uses: JacobPEvans/.github/.github/workflows/_ci-gate.yml@v1`) and the
`Merge Gate` check aggregates the following named jobs, each with its own input toggle:

To report the required `Merge Gate` check in GitHub merge queues, each caller's own
`.github/workflows/ci-gate.yml` must include `merge_group` in its `on:` block:

```yaml
  merge_group:
    types: [checks_requested]
```

Add this alongside the caller's existing events. The reusable workflow cannot add an event trigger to callers.

| Job | Default | Runs when |
| --- | --- | --- |
| Detect Changes | always | every event; computes the caller's path filters |
| Nix Validate / Nix Build | off | the `nix` filter matches (Nix Build also needs its toggle) |
| Shared Checks | on | every event (not filter-gated); runs `precommit/shared.yaml`, the file the Git hooks run too |
| Agent Packages | always | the change touches `apm.yml`, `apm.lock.yaml`, `apm-policy.yml`, `.claude/skills/` or `.agents/skills/` |
| Python Security / Python CI | off | the `python` filter matches |
| Ansible CI | off | the `ansible` filter matches |
| Renovate Annotations | off | once enabled, every event (not filter-gated) |
| OpenTofu CI | off | the `terraform` filter matches |
| OSV Scanner | off | once enabled, every PR and merge-group event (not filter-gated) |
| Dependency Review | on | public-repo PR and merge-group events only (needs Advanced Security) |
| Agent Patch Guard | on | every pull request and merge-group event (not filter-gated); resolves queue PR from `head_ref` |
| Uses Resolve (a step of Detect Changes) | always | every event; a broken reusable-workflow reference cannot merge |
| Repo Tests | off | once `test_command` is set |

In a private repository of `dryvist`, `jpe-ai-agents`, `jpe-ansible`, `jpe-nix`, `jpe-opentofu` or `jpe-private` the heavy checks run on `self-hosted` and
the light ones, Detect Changes and the Merge Gate on `review`, unless the caller sets a runner input. The Major Tag job
signs with an App key and is always hosted. Every other repository gets GitHub-hosted runners. Add an owner to the list in each `runs-on` and `default`
once its runner group admits its private repositories.

CI Gate concurrency is scoped by repository and PR (or ref); a newer `pull_request` run cancels only an
earlier run for the same PR. `merge_group` and `push` runs are never cancelled by concurrency. The AI Merge
Gate also runs on `closed`, so closing a PR cancels its review work.

Merge-group change detection compares `merge_group.base_sha` with `merge_group.head_sha`. Required checks run
for the queued commit. `Agent Patch Guard` runs on `pull_request` and `merge_group`.

`Agent Patch Guard` points the review at a PR that deletes tests, drops assertions, or adds
suppression directives, skip markers, Terraform `data "external"` blocks, or new scripts under
`scripts/`/`bin/`. Every finding is a warning annotation and the job passes; the AI Merge Gate's
security review decides whether a check was weakened.

## Molecule reusable workflow

Callers of `.github/workflows/_molecule.yml` can set `pre_steps_script`
to run a caller-repository script before each scenario, `extra_env` to pass
non-secret `KEY=VALUE` lines to Molecule, and `static_checks` to run one shell
command per line once in the scenario discovery job. Caller scripts receive the
scenario name as their first argument. `pull_request_timeout_minutes` and
`pull_request_discover_timeout_minutes` set per-caller PR timeouts while keeping
the existing 25- and 15-minute defaults; both are capped at 360 minutes.
`molecule_roles_path` can add a
caller-repository-relative role path; its empty default uses the configured
Ansible home. Repo-specific jobs remain in the caller.

## Ansible CI reusable workflow

Callers of `.github/workflows/_ansible-ci.yml` list their Molecule scenarios with
`molecule_scenarios` (a JSON array) and map each to changed paths with
`molecule_scenario_filters` (a YAML map of scenario -> path globs). Set
`molecule_discover_scenarios: true` and leave `molecule_scenarios` empty (`'[]'`
or `''`) instead, and the scenarios are discovered from the repository: every
`molecule/<name>/` directory holding a `molecule.yml` becomes a scenario
(shared folders such as `molecule/resources` hold no `molecule.yml`, so they
are never one), each filtered to `roles/<name>/**`, `molecule/<name>/**` and
the shared `molecule/resources/**`. Pull requests run only the discovered
scenarios whose filter matched their changed paths; a push to the default
branch or `full_suite` runs all discovered scenarios. Explicit
`molecule_scenarios` and `molecule_scenario_filters` still win when given, so
adding a role never has to edit the CI caller. The full discovered set is also
exported as the `molecule_discovered_scenarios` output for callers that run
Molecule in their own jobs.
