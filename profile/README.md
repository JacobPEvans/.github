# Welcome aboard the Enterprise 🖖

[![Documentation][documentation-badge]][documentation-link]
[![Apache-2.0][license-badge]][license-link]
[![Conventional Commits][commits-badge]][commits-link]

[documentation-badge]: https://img.shields.io/badge/docs-docs.jacobpevans.com-4FB3A9?style=flat-square
[documentation-link]: https://docs.jacobpevans.com
[license-badge]: https://img.shields.io/badge/license-Apache--2.0-2F7E78?style=flat-square
[license-link]: https://www.apache.org/licenses/LICENSE-2.0
[commits-badge]: https://img.shields.io/badge/commits-Conventional-E06B4A?style=flat-square
[commits-link]: https://www.conventionalcommits.org

Space: the final frontier. Also: YAML, the final-final frontier.

This is the **JacobPEvans enterprise**: one human, the organizations below, and a fleet of robots that do the
boring parts. It has a billing page rather than a warp core, but the engineering is just as logical, Captain.

**The idea:** humans set direction, AI agents implement, automation runs the boring parts, and a human gives the
final thumbs-up. Everything is declared in code, reproduced from a single command, and observable end to end.

**The map for all of it:** [docs.jacobpevans.com](https://docs.jacobpevans.com). Start there; the repos are the
moving parts, the docs are the assembly diagram.

**The star chart:** the graph below shows which public repositories depend on which. Click it to explore.

[![Graph of the public repositories, colored by organization, with lines to the ones each depends on][graph-image]][graph-link]

[graph-image]: https://jacobpevans.github.io/repo-graph/preview.png
[graph-link]: https://jacobpevans.github.io/repo-graph/

## Meet the crew

| Org | What it holds | Tagline |
| --- | --- | --- |
| [JacobPEvans HQ](https://github.com/JacobPEvans) | The front door: shared workflows (`JacobPEvans/.github@v1`), GitHub-as-code, a Bedrock-powered assistant | We built it on Bedrock. Really. |
| [JacobPEvans AI](https://github.com/JacobPEvans-ai) | AI coding-agent tooling, plugins, evals and benchmarks | Resistance is futile (and well tested) |
| [Ansible Collections](https://github.com/jpe-ansible) | One collection per app (`jacobpevans.<app>`) plus the homelab playbooks | Playbooks, not play-by-ear |
| [OpenTofu](https://github.com/jpe-opentofu) | `terraform-<provider>-<name>` modules and `tf-*` stacks, tested on OpenTofu and Terraform | Plan. Apply. Engage. |
| [Nix](https://github.com/jpe-nix) | Composable Nix flakes for every machine on the bridge | It works on my machine. And yours. |
| [Cribl](https://github.com/jpe-cribl) | Cribl Stream packs for metrics and telemetry | Nobody gets Cribl'd on our watch |
| [Jacob's Splunk Dump](https://github.com/jpe-splunk) | Splunk apps and log analysis | Neatly organized, despite the name |
| [SIEM & Observability](https://github.com/jpe-siem-observability) | Dashboards, alert rules and wall displays | All sensors reporting, Captain |
| [Jacob's OpenBao Secrets Plugins](https://github.com/jpe-openbao-plugin-secrets) | OpenBao secrets-engine plugins | Keeping secrets is our Bao-nus |
| [VCT Cribl](https://github.com/vct-cribl) | Cribl Edge and Stream packs for AI-tool telemetry | Edge-ucation for your logs |
| [VCT Splunk](https://github.com/vct-splunk) | Splunk apps for AI observability | Splunk it like it's hot |
| [dryvist](https://github.com/dryvist) | The original portfolio, now moving out to the orgs above | Retiring with full honors |

<!-- org-index:start -->

## Repositories

### Other

- [JacobPEvans.github.io](https://github.com/JacobPEvans/JacobPEvans.github.io): Enterprise home page for the JacobPEvans organizations, served by GitHub
  Pages (topics: github-pages, homelab, organization-profile)
- [prometheus-sql-exporter-collectors](https://github.com/JacobPEvans/prometheus-sql-exporter-collectors): sql_exporter collector definitions for the homelab
  Prometheus stack (topics: homelab, observability, prometheus, sql-exporter)
- [python-template](https://github.com/JacobPEvans/python-template): Professional Python project template with pytest, automated code quality (Black, Ruff,
  MyPy, Bandit), pre-commit hooks, and GitHub Actions mandating 100% coverage. Targets Python 3.11+ and eliminates boilerplate setup, enabling immediate
  development with rigorous quality gates for production-ready projects. (topics: bandit, best-practices, black, boilerplate, ci-cd, code-coverage,
  code-quality, github-actions, mypy, pre-commit, pyproject-toml, pytest, python, python-template, ruff, security-scanning, testing, type-checking)
- [tofu-github](https://github.com/JacobPEvans/tofu-github): OpenTofu-managed GitHub org governance for dryvist: rulesets, required workflows, and org/repo
  settings as code. (topics: github, github-api, governance, infrastructure-as-code, opentofu, policy-as-code, repository-management, terraform)

### ai

- [jpe-ai-voice](https://github.com/JacobPEvans/jpe-ai-voice): Personal writing voice guide and Vale style for AI agents (topics: ai-agents, vale, writing)

### cloud

- [azure-pipelines-splunk-apps](https://github.com/JacobPEvans/azure-pipelines-splunk-apps): Reusable Azure Pipelines templates and Python tools for packaging
  and deploying Splunk Cloud apps. (topics: azure-devops, azure-pipelines, ci-cd, deployment, python, splunk-app)
- [tofu-aws-bedrock](https://github.com/JacobPEvans/tofu-aws-bedrock): Deploys an AI assistant API on AWS Bedrock with OpenTofu (topics: ai, api, aws,
  aws-lambda, bedrock, devops, generative-ai, infrastructure-as-code, lambda, llm, opentofu, serverless, terraform, terragrunt)

### docs

- [docs](https://github.com/JacobPEvans/docs): Source for the documentation site: Mintlify, MDX and docs.json, portable to any MDX-aware generator (topics:
  docs, docs-as-code, documentation, documentation-site, mdx, mintlify, nix, technical-writing)

### governance

- [.github-ai](https://github.com/JacobPEvans/.github-ai): Reusable GitHub Actions workflows for AI pull request review and agent automation (topics: ai,
  github-actions, reusable-workflows)

### homelab

- [glance-homelab-pages](https://github.com/JacobPEvans/glance-homelab-pages): Page configuration for a Glance dashboard that groups homelab services and
  useful links. (topics: configuration, dashboard, glance, homelab, self-hosted)
- [splunk-homelab-alerts](https://github.com/JacobPEvans/splunk-homelab-alerts): Splunk app: provides a custom Zammad alert action and delivery defaults for
  homelab detectors. (topics: alerting, homelab, observability, python, splunk, splunk-app)
- [splunk-homelab-dashboards](https://github.com/JacobPEvans/splunk-homelab-dashboards): Splunk app: provides dashboards for homelab storage capacity, drive
  health, and node resources. (topics: dashboards, homelab, observability, python, splunk, splunk-app)
- [splunk-homelab-indexes](https://github.com/JacobPEvans/splunk-homelab-indexes): Splunk app: provides index and HTTP Event Collector input definitions for
  homelab data. (topics: data-ingestion, hec, homelab, logging, splunk, splunk-app)
- [splunk-homelab-wall](https://github.com/JacobPEvans/splunk-homelab-wall): A Splunk app that presents homelab infrastructure status on a shared wall
  display. (topics: dashboard, homelab, observability, splunk, splunk-app)

### profile

- [.agents](https://github.com/JacobPEvans/.agents): Reusable skills and guidance that help AI agents work consistently across software repositories. (topics:
  agent-skills, ai-agents, automation, claude-code)
- [.github](https://github.com/JacobPEvans/.github): Organization profile and community defaults for open source automation projects. (topics:
  community-health-files, github-actions, organization-defaults, reusable-workflows)

## Archived repositories (0)

*No archived repositories.*

<!-- org-index:end -->

## House rules

- **Change things through pull requests.** Repository settings, descriptions, topics and rulesets live in
  [tofu-github](https://github.com/JacobPEvans/tofu-github); clicking around in the UI gets overwritten.
- **Conventional Commits** keep the release robots happy: `fix:` is a patch, `feat:` a minor. Major releases are
  human-only.
- **Pin the moving major tag.** Shared workflows use `v1` (`JacobPEvans/.github@v1`); collections and modules use `v0`
  (Ansible `version: v0`, OpenTofu `?ref=v0`). Never a commit SHA.
- **Community first.** If a maintained, popular project already does it, we use it and add a thin layer on top.
- **Multiple AI models review every change** before a human signs off, because two heads (or four) are better
  than one.
- **Sign your commits** and let CI finish before asking for review.
- **Docs first.** If a question isn't answered at [docs.jacobpevans.com](https://docs.jacobpevans.com), that's a
  bug.
- **Found a security problem?** Follow [`SECURITY.md`](https://github.com/JacobPEvans/.github/blob/main/SECURITY.md)
  instead of opening an issue.

## License

[Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) unless a repository says otherwise.

*Live long and merge.* 🖖
