# JacobPEvans 🚪

**Commit on in.** The front door for shared GitHub Actions workflows, organization defaults, the docs site, and GitHub governance as code.

<p align="center">
  <a href="https://docs.jacobpevans.com"><img src="https://img.shields.io/badge/docs-docs.jacobpevans.com-4FB3A9?style=flat-square" alt="Documentation" /></a>
  <a href="https://www.apache.org/licenses/LICENSE-2.0"><img src="https://img.shields.io/badge/license-Apache--2.0-2F7E78?style=flat-square" alt="Apache-2.0" /></a>
  <a href="https://www.conventionalcommits.org"><img src="https://img.shields.io/badge/commits-Conventional-E06B4A?style=flat-square" alt="Conventional Commits" /></a>
</p>

## What lives here

- Shared automation and defaults: reusable GitHub Actions workflows in [`.github`](https://github.com/JacobPEvans/.github), plus organization guidance.
- Governance and documentation: [GitHub governance as code](https://github.com/JacobPEvans/tofu-github) and the [docs site](https://github.com/JacobPEvans/docs).
- Build and cloud tooling: [Splunk packaging pipelines](https://github.com/JacobPEvans/azure-pipelines-splunk-apps) and [AWS Bedrock configuration](https://github.com/JacobPEvans/tofu-aws-bedrock).
- Observability and dashboards: [Splunk dashboards](https://github.com/JacobPEvans/splunk-homelab-dashboards), alerting, and collector definitions.

The full table below is regenerated every week from each repository's own
description and topics, so it never goes stale. (It also never takes a day off.)

<!-- org-index:start -->
## Repositories

### cloud

| Repository | Description |
| --- | --- |
| [azure-pipelines-splunk-apps](https://github.com/JacobPEvans/azure-pipelines-splunk-apps) | Reusable Azure Pipelines templates and Python tools for packaging and deploying Splunk Cloud apps. |

### homelab

| Repository | Description |
| --- | --- |
| [glance-homelab-pages](https://github.com/JacobPEvans/glance-homelab-pages) | Page configuration for a Glance dashboard that groups homelab services and useful links. |
| [splunk-homelab-alerts](https://github.com/JacobPEvans/splunk-homelab-alerts) | Splunk app: provides a custom Zammad alert action and delivery defaults for homelab detectors. |
| [splunk-homelab-dashboards](https://github.com/JacobPEvans/splunk-homelab-dashboards) | Splunk app: provides dashboards for homelab storage capacity, drive health, and node resources. |
| [splunk-homelab-indexes](https://github.com/JacobPEvans/splunk-homelab-indexes) | Splunk app: provides index and HTTP Event Collector input definitions for homelab data. |
| [splunk-homelab-wall](https://github.com/JacobPEvans/splunk-homelab-wall) | A Splunk app that presents homelab infrastructure status on a shared wall display. |

### Other

| Repository | Description |
| --- | --- |
| [.github-ai](https://github.com/JacobPEvans/.github-ai) | Enterprise-central AI workflows: PR-Agent review and agent automation |
| [docs](https://github.com/JacobPEvans/docs) | Source for the docs.jacobpevans.com documentation site — Mintlify, MDX + docs.json, portable to any MDX-aware generator |
| [jpe-ai-voice](https://github.com/JacobPEvans/jpe-ai-voice) | Personal writing voice guide and Vale style for AI agents |
| [prometheus-sql-exporter-collectors](https://github.com/JacobPEvans/prometheus-sql-exporter-collectors) | sql_exporter collector definitions for the homelab Prometheus stack |
| [tofu-aws-bedrock](https://github.com/JacobPEvans/tofu-aws-bedrock) | Deploy an AI-powered assistant with a public API endpoint using AWS Bedrock and Terraform. No authentication required—just send text via curl and get intelligent responses back. |
| [tofu-github](https://github.com/JacobPEvans/tofu-github) | OpenTofu-managed GitHub org governance for dryvist: rulesets, required workflows, and org/repo settings as code. |

### profile

| Repository | Description |
| --- | --- |
| [.agents](https://github.com/JacobPEvans/.agents) | Reusable skills and guidance that help AI agents work consistently across software repositories. |
| [.github](https://github.com/JacobPEvans/.github) | Organization profile and community defaults for open source automation projects. |

## Archived repositories (0)

_No archived repositories._
<!-- org-index:end -->

## How to use it

Use the shared reusable GitHub Actions workflows in
[`JacobPEvans/.github`](https://github.com/JacobPEvans/.github) at `@v1`.
Start with the organization defaults, documentation, and governance as code
when setting up a repository.

Every repository releases with [release-please](https://github.com/googleapis/release-please).
Pin the moving major tag `v0` to get fixes and features as they land; pin an exact
`vX.Y.Z` tag when you need the same bytes forever.

## Contributing

Issues and pull requests are welcome. Use [Conventional Commits](https://www.conventionalcommits.org),
sign your commits, and let CI finish before asking for review: every pull request is
linted, tested and reviewed by more than one model before a human signs off.
Found a security problem? Follow [`SECURITY.md`](https://github.com/JacobPEvans/.github/blob/main/SECURITY.md)
instead of opening an issue.

## The family 👪

| Organization | What it holds |
| --- | --- |
| [JacobPEvans](https://github.com/JacobPEvans) | The front door: shared workflows, org defaults, docs. Commit on in. |
| [JacobPEvans-ai](https://github.com/JacobPEvans-ai) | AI coding-agent tooling, plugins and evals. The robots' workshop. |
| [jpe-ansible](https://github.com/jpe-ansible) | Ansible collections. Playbooks, not play-by-ear. |
| [jpe-opentofu](https://github.com/jpe-opentofu) | OpenTofu and Terraform modules and stacks. Plan twice, apply once. |
| [jpe-nix](https://github.com/jpe-nix) | Composable Nix flakes. Upstream defaults, your choices. |
| [jpe-splunk](https://github.com/jpe-splunk) | Splunk apps and configuration. A well-organized dump. |
| [jpe-cribl](https://github.com/jpe-cribl) | Cribl Stream and Edge packs. Nobody gets Cribl'd. |
| [jpe-siem-observability](https://github.com/jpe-siem-observability) | Dashboards, alert rules and wall displays. We watch the watchers. |
| [jpe-openbao-plugin-secrets](https://github.com/jpe-openbao-plugin-secrets) | OpenBao secrets-engine plugins. Keeping secrets is our Bao-nus. |

Architecture, decisions and how the pieces connect: [docs.jacobpevans.com](https://docs.jacobpevans.com).

## License

[Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) unless a repository says otherwise.
