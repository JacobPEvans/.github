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

**The idea:** humans set direction, AI agents implement, automation runs the boring parts, and AI review checks the
work before it merges. Everything is declared in code, reproduced from a single command, and observable end to end.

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

## Groups

Every repository, state, deployment, secret, dashboard, alert and page belongs to exactly one of these groups.
The list has [one source](https://github.com/jpe-ansible/homelab-contracts/blob/v5/schemas/groups-v1.json).

| Group | What belongs to it | Here |
| --- | --- | --- |
| [Proxmox](https://github.com/topics/group-proxmox) | Proxmox nodes, their hardware, guest images and templates, and remote consoles | 0 |
| [Networking](https://github.com/topics/group-networking) | Switches, access points, routing, name service, web entrances and mail relay | 0 |
| [Security](https://github.com/topics/group-security) | The secret store, sign-in, certificates, and who may read or change what | 0 |
| [Database](https://github.com/topics/group-database) | Shared database clusters, key-value stores and vector stores | 0 |
| [Storage](https://github.com/topics/group-storage) | Pools and drives, object storage, backup servers and archives | 0 |
| [CI/CD](https://github.com/topics/group-cicd) | GitHub settings, shared workflows, runners, deployment tools, registries and caches | 7 |
| [Observability](https://github.com/topics/group-observability) | Logs, metrics, traces, alerts, status pages and dashboards | 6 |
| [Productivity](https://github.com/topics/group-productivity) | Apps that track work, incidents and things, home pages and notifications | 0 |
| [LLM](https://github.com/topics/group-llm) | What runs a language model or leads to one: serving, router, gateways, chat, evals | 1 |
| [Hermes](https://github.com/topics/group-hermes) | Hermes agents, their web page and their memory | 0 |
| [Agents](https://github.com/topics/group-agents) | Coding agents, their sandboxes, instructions, skills and plugins | 2 |
| [Automation](https://github.com/topics/group-automation) | Workflow builders such as n8n, and what reads documents and web pages for them | 0 |
| [Media](https://github.com/topics/group-media) | Film, music, books and photos | 0 |
| [Smart home](https://github.com/topics/group-smarthome) | Home automation, voice, lights and printing | 0 |
| [Business](https://github.com/topics/group-business) | Apps that run a business, such as customer records and trading | 0 |
| [Workstation](https://github.com/topics/group-workstation) | Macs, Windows desktops and their Nix configuration | 0 |

## Repositories

### CI/CD

- [.github](https://github.com/JacobPEvans/.github): Organization profile and community defaults for open source automation projects. (topics: ci-cd, cicd,
  community-health-files, devops, github-actions, organization-defaults, reusable-workflows)
- [.github-ai](https://github.com/JacobPEvans/.github-ai): Reusable GitHub Actions workflows for AI pull request review and agent automation (topics: ai,
  ci-cd, cicd, devops, github-actions, reusable-workflows)
- [azure-pipelines-splunk-apps](https://github.com/JacobPEvans/azure-pipelines-splunk-apps): Reusable Azure Pipelines templates and Python tools for packaging
  and deploying Splunk Cloud apps. (topics: azure-devops, azure-pipelines, ci-cd, cicd, deployment, devops, python, splunk-app)
- [docs](https://github.com/JacobPEvans/docs): Source for the documentation site: Mintlify, MDX and docs.json, portable to any MDX-aware generator (topics:
  ci-cd, cicd, devops, docs, docs-as-code, documentation, documentation-site, mdx, mintlify, nix, technical-writing)
- [JacobPEvans.github.io](https://github.com/JacobPEvans/JacobPEvans.github.io): Enterprise home page for the JacobPEvans organizations, served by GitHub
  Pages (topics: ci-cd, cicd, devops, github-pages, homelab, organization-profile)
- [repo-graph](https://github.com/JacobPEvans/repo-graph): Interactive dependency graph of the public repositories in the JacobPEvans organizations (topics:
  ci-cd, cicd, dependency-graph, devops, github-actions, github-pages, renovate, visualization)
- [tofu-github](https://github.com/JacobPEvans/tofu-github): OpenTofu-managed GitHub org governance for dryvist: rulesets, required workflows, and org/repo
  settings as code. (topics: ci-cd, cicd, devops, github, github-api, governance, infrastructure-as-code, opentofu, policy-as-code, repository-management,
  terraform)

### Observability

- [glance-homelab-pages](https://github.com/JacobPEvans/glance-homelab-pages): Page configuration for a Glance dashboard that groups homelab services and
  useful links. (topics: configuration, dashboard, glance, homelab, monitoring, observability, self-hosted)
- [prometheus-sql-exporter-collectors](https://github.com/JacobPEvans/prometheus-sql-exporter-collectors): sql_exporter collector definitions for the homelab
  Prometheus stack (topics: homelab, monitoring, observability, prometheus, sql-exporter)
- [splunk-homelab-alerts](https://github.com/JacobPEvans/splunk-homelab-alerts): Splunk app: provides a custom Zammad alert action and delivery defaults for
  homelab detectors. (topics: alerting, homelab, monitoring, observability, python, splunk, splunk-app)
- [splunk-homelab-dashboards](https://github.com/JacobPEvans/splunk-homelab-dashboards): Splunk app: provides dashboards for homelab storage capacity, drive
  health, and node resources. (topics: dashboards, homelab, monitoring, observability, python, splunk, splunk-app)
- [splunk-homelab-indexes](https://github.com/JacobPEvans/splunk-homelab-indexes): Splunk app: provides index and HTTP Event Collector input definitions for
  homelab data. (topics: data-ingestion, hec, homelab, logging, monitoring, observability, splunk, splunk-app)
- [splunk-homelab-wall](https://github.com/JacobPEvans/splunk-homelab-wall): A Splunk app that presents homelab infrastructure status on a shared wall
  display. (topics: dashboard, homelab, monitoring, observability, splunk, splunk-app)

### LLM

- [tofu-aws-bedrock](https://github.com/JacobPEvans/tofu-aws-bedrock): Deploys an AI assistant API on AWS Bedrock with OpenTofu (topics: ai, api, aws,
  aws-lambda, bedrock, devops, generative-ai, infrastructure-as-code, lambda, llm, opentofu, serverless, terraform, terragrunt)

### Agents

- [.agents](https://github.com/JacobPEvans/.agents): Reusable skills and guidance that help AI agents work consistently across software repositories. (topics:
  agent-skills, agents, ai-agents, automation, claude-code)
- [jpe-ai-voice](https://github.com/JacobPEvans/jpe-ai-voice): Personal writing voice guide and Vale style for AI agents (topics: agents, ai-agents, vale,
  writing)

### Other

- [python-template](https://github.com/JacobPEvans/python-template): Professional Python project template with pytest, automated code quality (Black, Ruff,
  MyPy, Bandit), pre-commit hooks, and GitHub Actions mandating 100% coverage. Targets Python 3.11+ and eliminates boilerplate setup, enabling immediate
  development with rigorous quality gates for production-ready projects. (topics: bandit, best-practices, black, boilerplate, ci-cd, code-coverage,
  code-quality, github-actions, mypy, pre-commit, pyproject-toml, pytest, python, python-template, ruff, security-scanning, testing, type-checking)

## Archived repositories (0)

No archived repositories.

<!-- org-index:end -->

## House rules

- **Change things through pull requests.** Repository settings, descriptions, topics and rulesets live in
  [tofu-github](https://github.com/JacobPEvans/tofu-github); clicking around in the UI gets overwritten.
- **Conventional Commits** keep the release robots happy: `fix:` is a patch, `feat:` a minor. Major releases are
  human-only.
- **Pin the moving major tag.** Shared workflows use `v1` (`JacobPEvans/.github@v1`); collections and modules use `v0`
  (Ansible `version: v0`, OpenTofu `?ref=v0`). Never a commit SHA.
- **Community first.** If a maintained, popular project already does it, we use it and add a thin layer on top.
- **Multiple AI models review changes** before they merge, because two heads (or four) are better than one.
- **Sign your commits** and let CI finish before asking for review.
- **Docs first.** If a question isn't answered at [docs.jacobpevans.com](https://docs.jacobpevans.com), that's a
  bug.
- **Found a security problem?** Follow [`SECURITY.md`](https://github.com/JacobPEvans/.github/blob/main/SECURITY.md)
  instead of opening an issue.

## License

[Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) unless a repository says otherwise.

*Live long and merge.* 🖖
