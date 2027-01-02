"""Unit tests for scripts/check-renovate-annotations.sh.

Covers the git-refs requirements.yml gap this script exists to close: a
`type: git` collection entry's annotation sits above `- name:`/`type: git`
carrier lines, not immediately above the `version:` SHA line those managers
in most other file classes require. Asserts:
  - an annotated git-refs pin in requirements.yml passes despite the carrier
    lines (the actual bug this suite guards against regressing)
  - an unannotated git-refs pin in requirements.yml still fails
  - the stricter comment-only gap is unchanged for a role-defaults pin (the
    requirements.yml relaxation must not leak into other file classes)
  - zero covered files is reported as an instrument error (exit 2), never a
    silent pass
  - floating pins in role defaults and group_vars (container images without an
    exact x.y.z tag and sha256 digest, versions set to latest/release/stable)
    are warnings in the default warn mode and failures in enforce mode, with
    a same-line pin-exempt opt-out
"""

import os
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = (
    Path(__file__).resolve().parents[1] / "scripts" / "check-renovate-annotations.sh"
)

SHA = "c5e139cb7ccb286016020dd85c2f1d9c3b5a376f"
DIGEST = "sha256:" + "0123456789abcdef" * 4


class CheckRenovateAnnotationsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(
            subprocess.run, ["rm", "-rf", str(self.tmp)], check=False
        )

    def _run(self, mode=None):
        env = {k: v for k, v in os.environ.items() if k != "PIN_CHECK_MODE"}
        if mode is not None:
            env["PIN_CHECK_MODE"] = mode
        return subprocess.run(
            ["bash", str(SCRIPT), str(self.tmp)],
            capture_output=True,
            text=True,
            env=env,
        )

    def _write_defaults(self, body):
        role_dir = self.tmp / "roles" / "app" / "defaults"
        role_dir.mkdir(parents=True, exist_ok=True)
        (role_dir / "main.yml").write_text("---\n" + body)

    def test_annotated_git_ref_pin_with_carrier_lines_passes(self):
        (self.tmp / "requirements.yml").write_text(
            "---\n"
            "collections:\n"
            "  # renovate: datasource=git-refs depName=https://github.com/dryvist/homelab-contracts.git currentValue=main\n"
            "  - name: https://github.com/dryvist/homelab-contracts.git#/ansible/\n"
            "    type: git\n"
            f"    version: {SHA}\n"
        )
        result = self._run()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("0 unannotated", result.stderr)

    def test_unannotated_git_ref_pin_fails(self):
        (self.tmp / "requirements.yml").write_text(
            "---\n"
            "collections:\n"
            "  - name: https://github.com/dryvist/homelab-contracts.git#/ansible/\n"
            "    type: git\n"
            f"    version: {SHA}\n"
        )
        result = self._run()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("unannotated version pin", result.stderr)

    def test_github_collection_pin_with_its_release_needs_no_annotation(self):
        for name, expected in (
            ("https://github.com/ansible-collections/amazon.aws.git", 0),
            ("https://git.example.com/ansible-collections/amazon.aws.git", 1),
        ):
            with self.subTest(name=name):
                (self.tmp / "requirements.yml").write_text(
                    "---\n"
                    "collections:\n"
                    f"  - name: {name}\n"
                    "    type: git\n"
                    f"    version: {SHA} # 12.0.0\n"
                )
                self.assertEqual(self._run().returncode, expected)

    def test_references_and_api_versions_are_not_pins(self):
        self._write_defaults(
            'app_catalog_version: "v{{ app_version }}"\n'
            "app_tls_min_version: VersionTLS12\n"
            "app_query:\n"
            "  api_version: v1\n"
            "app_api_version: v3\n"
        )
        result = self._run()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_role_defaults_pin_keeps_comment_only_gap(self):
        # The requirements.yml relaxation must not leak into role defaults:
        # a real (non-comment) line between the annotation and the pin still
        # fails here, mirroring that customManager's comment-only regex gap.
        role_dir = self.tmp / "roles" / "example" / "defaults"
        role_dir.mkdir(parents=True)
        (role_dir / "main.yml").write_text(
            "---\n"
            "# renovate: datasource=github-releases depName=example/example\n"
            "unrelated_key: some_value\n"
            'traefik_version: "3.1.0"\n'
        )
        result = self._run()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("unannotated version pin", result.stderr)

    def test_release_download_annotation_passes(self):
        role_dir = self.tmp / "roles" / "example" / "defaults"
        role_dir.mkdir(parents=True)
        (role_dir / "main.yml").write_text(
            "---\n"
            "# renovate: datasource=github-release-attachments packageName=example/example\n"
            'example_version: "v3.1.0"\n'
        )
        result = self._run()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_unannotated_molecule_verify_pin_fails(self):
        scenario = self.tmp / "molecule" / "default"
        scenario.mkdir(parents=True)
        (scenario / "verify.yml").write_text('foo_version: "1.2.3"\n')
        self.assertEqual(self._run().returncode, 1)

    def test_zero_covered_files_is_instrument_error(self):
        (self.tmp / "README.md").write_text("nothing covered here\n")
        result = self._run()
        self.assertEqual(result.returncode, 2, result.stderr)

    def test_floating_image_tag_warns_by_default_and_fails_when_enforced(self):
        self._write_defaults('app_image: "nginx:latest"\n')
        warned = self._run()
        self.assertEqual(warned.returncode, 0, warned.stderr)
        self.assertIn("::warning", warned.stderr)
        self.assertIn("container image app_image 'nginx:latest'", warned.stderr)
        enforced = self._run("enforce")
        self.assertEqual(enforced.returncode, 1, enforced.stderr)
        self.assertIn("::error", enforced.stderr)

    def test_unannotated_commit_follows_pin_mode(self):
        for key, value in (
            ("langgraph_docker_chat_ui_ref", '"1cbd509d387b1e9602a80f05e638058b7543d7cc"'),
            ("nvidia_driver_gpu_burn_version", "0d19c94dcb2e9b6858b7586a4c327674cd67113b"),
            ("app_commit", SHA), ("app_sha", SHA.upper()), ("app_revision", f"'{SHA}'"),
        ):
            self._write_defaults(f"{key}: {value}\n")
            for mode, code, level in (("warn", 0, "warning"), ("enforce", 1, "error")):
                with self.subTest(key=key, mode=mode):
                    result = self._run(mode)
                    self.assertEqual(result.returncode, code, result.stderr)
                    self.assertIn(f"::{level} file=", result.stderr)
                    self.assertIn(f"main.yml,line=2::{key}", result.stderr)
                    self.assertIn("1 pin finding(s)", result.stderr)

    def test_commit_annotation_and_exemptions(self):
        for body in (
            f"app_version: {SHA} # pin-exempt: local build",
            f"# renovate: ignore — vendor snapshot\napp_commit: {SHA}",
            f"# renovate: datasource=git-refs depName=org/repo currentValue=main\n# source\napp_ref: {SHA}",
        ):
            with self.subTest(body=body):
                self._write_defaults(body)
                result = self._run("enforce")
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_checksums_and_tracked_scalars_are_not_commit_findings(self):
        self._write_defaults(
            f"app_checksum: {SHA}\napp_sha256: {SHA}\napp_version: {'0' * 64}\n"
            f"pkg: '@org/pkg@1.2.3'\nargs:\n  - git+https://github.com/org/tool.git@{SHA}\n"
        )
        result = self._run("enforce")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_image_without_digest_is_flagged(self):
        self._write_defaults("app_image: nginx:1.27.2\n")
        result = self._run("enforce")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("no sha256 digest", result.stderr)

    def test_minor_only_and_variant_major_tags_are_floating(self):
        self._write_defaults(
            f'a_image: "postgres:1.31-alpine@{DIGEST}"\n'
            f'b_image: "postgres:24-alpine@{DIGEST}"\n'
            f'c_image: "postgres:17@{DIGEST}"\n'
        )
        result = self._run("enforce")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(result.stderr.count("floating tag"), 3, result.stderr)

    def test_exact_tag_with_digest_passes(self):
        self._write_defaults(
            f'app_image: "nginx:1.27.2-alpine@{DIGEST}"\n'
            f"digest_only_image: nginx@{DIGEST}\n"
        )
        result = self._run("enforce")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("::error", result.stderr)
        self.assertIn("pin check (enforce): scanned 1 files, 0 pin finding(s)", result.stderr)

    def test_bare_image_name_is_implicit_latest(self):
        self._write_defaults("app_image: nginx\n")
        result = self._run("enforce")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("implicit latest", result.stderr)

    def test_floating_version_keyword_is_flagged(self):
        self._write_defaults("app_version: latest\nother_version: release\n")
        result = self._run("enforce")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("app_version is 'latest'", result.stderr)
        self.assertIn("other_version is 'release'", result.stderr)

    def test_pin_exempt_on_the_same_line_passes(self):
        self._write_defaults(
            'other_image: "local/app:dev" # pin-exempt: locally built\n'
            "channel_version: stable # pin-exempt: upstream channel name\n"
        )
        result = self._run("enforce")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("::error", result.stderr)

    def test_pin_exempt_on_the_line_above_does_not_exempt(self):
        self._write_defaults(
            "# pin-exempt: locally built image\n"
            "local_image: local/app:dev\n"
        )
        result = self._run("enforce")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("floating tag 'dev'", result.stderr)

    def test_pin_exempt_without_reason_does_not_exempt(self):
        self._write_defaults("app_image: local/app:dev # pin-exempt:\n")
        result = self._run("enforce")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("floating tag 'dev'", result.stderr)

    def test_jinja_templated_image_is_resolved_from_its_variable(self):
        self._write_defaults(
            'traefik_image: "traefik:{{ traefik_version }}"\n'
            "# renovate: datasource=docker depName=traefik\n"
            'traefik_version: "3.1.0"\n'
        )
        result = self._run("enforce")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("::error", result.stderr)

    def test_folded_image_value_is_judged_on_the_following_line(self):
        self._write_defaults(f"app_image: >-\n  nginx:1.27@{DIGEST}\n")
        result = self._run("enforce")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("floating tag '1.27'", result.stderr)

    def test_group_vars_are_covered_and_other_paths_are_not(self):
        group_dir = self.tmp / "inventory" / "group_vars"
        group_dir.mkdir(parents=True)
        (group_dir / "all.yml").write_text("---\nops_version: stable\n")
        playbook_dir = self.tmp / "playbooks"
        playbook_dir.mkdir()
        (playbook_dir / "site.yml").write_text("---\nsite_image: nginx:latest\n")
        result = self._run("enforce")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("inventory/group_vars/all.yml", result.stderr)
        self.assertNotIn("playbooks/site.yml", result.stderr)

    def test_pin_findings_do_not_mask_an_unannotated_pin(self):
        self._write_defaults('app_image: "nginx:latest"\ntraefik_version: "3.1.0"\n')
        result = self._run("warn")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("unannotated version pin", result.stderr)
        self.assertIn("pin check (warn)", result.stderr)

    def test_unknown_pin_check_mode_is_instrument_error(self):
        self._write_defaults("app_image: nginx:1.27.2\n")
        result = self._run("loud")
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn("PIN_CHECK_MODE must be 'warn' or 'enforce'", result.stderr)


if __name__ == "__main__":
    unittest.main()
