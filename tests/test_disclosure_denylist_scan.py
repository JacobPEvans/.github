"""Unit tests for scripts/disclosure-denylist-scan.sh.

Builds a tiny throwaway git repo, runs the scanner against it, and asserts:
  - a hit exits 1 and prints only "path:line" (never the matched term)
  - a clean diff exits 0
  - a PR title/body hit is caught the same way, never echoing the text
  - a `.disclosure-reviewed` prefix on the BASE ref skips prose files and lists
    them via DISCLOSURE_REVIEW_OUT, with the same base-ref and fail-closed rules
    as `.disclosure-vendored`
"""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = (
    Path(__file__).resolve().parents[1] / "scripts" / "disclosure-denylist-scan.sh"
)


def run_git(repo, *args):
    subprocess.run(
        ["git", "-C", str(repo), *args],
        check=True,
        capture_output=True,
        env={**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t",
             "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"},
    )


class DisclosureDenylistScanTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.repo = self.tmp / "repo"
        self.repo.mkdir()
        run_git(self.repo, "init", "-q")
        (self.repo / "README.md").write_text("hello\n")
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "base")
        run_git(self.repo, "rev-parse", "HEAD")
        self.base_sha = subprocess.run(
            ["git", "-C", str(self.repo), "rev-parse", "HEAD"],
            check=True, capture_output=True, text=True,
        ).stdout.strip()

        self.denylist = self.tmp / "denylist.txt"
        self.denylist.write_text("SECRET-TERM\n# a comment\n\nANOTHER-TERM\n")

    def _run(self, env_extra=None, allowlist=None):
        env = {**os.environ}
        if env_extra:
            env.update(env_extra)
        args = ["bash", str(SCRIPT), str(self.denylist), self.base_sha]
        if allowlist is not None:
            args.append(str(allowlist))
        return subprocess.run(args, cwd=self.repo, capture_output=True, text=True, env=env)

    def _allowlist(self, text):
        path = self.tmp / "allowlist.txt"
        path.write_text(text)
        return path

    def test_clean_diff_passes(self):
        (self.repo / "notes.txt").write_text("nothing sensitive here\n")
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "clean change")

        result = self._run()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("SECRET-TERM", result.stdout)

    def test_denylisted_term_in_diff_fails_without_leaking_it(self):
        (self.repo / "notes.txt").write_text("contains SECRET-TERM right here\n")
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "leaky change")

        result = self._run()
        self.assertEqual(result.returncode, 1)
        self.assertIn("notes.txt:1", result.stdout)
        self.assertNotIn("SECRET-TERM", result.stdout)
        self.assertNotIn("SECRET-TERM", result.stderr)

    def test_denylisted_term_in_a_commit_message_fails_without_leaking_it(self):
        (self.repo / "notes.txt").write_text("clean\n")
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "change\n\nseen on SECRET-TERM\n\nCo-authored-by: ANOTHER-TERM <t@t>")
        run_git(self.repo, "commit", "-q", "--allow-empty", "-m", "clean change")

        result = self._run()
        self.assertEqual(result.returncode, 1)
        self.assertRegex(result.stdout, r"\Amessage of [0-9a-f]{12}:3\n\Z")
        self.assertNotIn("TERM", result.stdout + result.stderr)

    def test_message_that_develop_holds_or_the_release_app_wrote_is_not_scanned(self):
        run_git(self.repo, "commit", "-q", "--allow-empty", "-m", "seen on SECRET-TERM")

        self.assertIn("fresh branch", self._run().stderr)
        self.assertEqual(self._run({"PR_AUTHOR": "jacobpevans-release-please[bot]"}).returncode, 0)
        run_git(self.repo, "update-ref", "refs/remotes/origin/develop", "HEAD")
        self.assertEqual(self._run().returncode, 0)

    def test_allowlist_counts_for_messages_and_names_of_new_files(self):
        (self.repo / "ANOTHER-TERM-PACK.txt").write_text("clean\n")
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "use ANOTHER-TERM-PACK")

        self.assertEqual(self._run().stdout.count("\n"), 2, "both hit without the allowlist")
        self.assertEqual(self._run(allowlist=self._allowlist("ANOTHER-TERM-PACK\n")).returncode, 0)

    def test_denylisted_term_in_the_name_of_a_new_file_fails_without_leaking_it(self):
        (self.repo / "SECRET-TERM.txt").write_text("clean\n")
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "clean change")

        result = self._run()
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "new file names:1\n")
        self.assertNotIn("TERM", result.stderr)

    def test_denylisted_term_in_diff_of_non_ascii_filename_fails_without_leaking_it(self):
        (self.repo / "über.txt").write_text("contains SECRET-TERM right here\n")
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "non-ascii filename")

        result = self._run()
        self.assertEqual(result.returncode, 1)
        self.assertIn("über.txt:1", result.stdout)
        self.assertNotIn("SECRET-TERM", result.stdout)
        self.assertNotIn("SECRET-TERM", result.stderr)

    def test_existing_term_in_touched_file_is_not_rescanned(self):
        (self.repo / "CHANGELOG.md").write_text("old SECRET-TERM entry\n")
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "history")
        self._mark_base()
        (self.repo / "CHANGELOG.md").write_text("new entry\nold SECRET-TERM entry\n")
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "prepend")

        result = self._run()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_added_line_hit_reports_its_new_line_number(self):
        (self.repo / "README.md").write_text("hello\nfine\nnow ANOTHER-TERM\n")
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "append")

        result = self._run()
        self.assertEqual(result.returncode, 1)
        self.assertIn("README.md:3", result.stdout)
        self.assertNotIn("ANOTHER-TERM", result.stdout + result.stderr)

    def test_added_line_starting_with_plus_plus_is_scanned(self):
        (self.repo / "README.md").write_text("hello\n++ ANOTHER-TERM\nafter\n")
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "plus-prefixed line")

        result = self._run()
        self.assertEqual(result.returncode, 1)
        self.assertIn("README.md:2", result.stdout)
        self.assertNotIn("ANOTHER-TERM", result.stdout + result.stderr)

    def test_own_repository_name_is_not_a_hit(self):
        body = "View the job log at https://example.test/github/acme/SECRET-TERM."
        own = self._run(env_extra={"PR_BODY": body, "GITHUB_REPOSITORY": "acme/secret-term"})
        self.assertEqual(own.returncode, 0, own.stdout + own.stderr)

        other = self._run(env_extra={"PR_BODY": body, "GITHUB_REPOSITORY": "acme/elsewhere"})
        self.assertEqual(other.returncode, 1)
        self.assertIn("PR body:1", other.stdout)

    def test_pr_title_hit_fails_without_leaking_it(self):
        result = self._run(env_extra={"PR_TITLE": "fix ANOTHER-TERM handling"})
        self.assertEqual(result.returncode, 1)
        self.assertIn("PR title:1", result.stdout)
        self.assertNotIn("ANOTHER-TERM", result.stdout)

    def test_term_inside_a_larger_word_does_not_hit(self):
        """The false-positive fix: a denylisted term is only a hit as a whole token.

        Without `grep -w` these three lines each matched, which is what made the
        gate fire on ordinary prose that merely contains the term as a substring.
        """
        (self.repo / "notes.txt").write_text(
            "prefixSECRET-TERM\n"
            "SECRET-TERMsuffix\n"
            "wrappedSECRET-TERMinside\n"
        )
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "substring only")

        result = self._run()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_standalone_term_still_hits(self):
        """Effectiveness is preserved: the same term as its own token still fails.

        Paired with the test above — the fix must narrow matching without
        blinding the gate, so this asserts recall at each separator a real leak
        would use.
        """
        for line in ("SECRET-TERM", "host SECRET-TERM here",
                     "(SECRET-TERM)", "SECRET-TERM.example", "a/SECRET-TERM/b"):
            with self.subTest(line=line):
                (self.repo / "notes.txt").write_text(line + "\n")
                run_git(self.repo, "add", "-A")
                run_git(self.repo, "commit", "-q", "-m", "leak")

                result = self._run()
                self.assertEqual(result.returncode, 1, f"missed: {line!r}")
                self.assertIn("notes.txt:1", result.stdout)
                self.assertNotIn("SECRET-TERM", result.stdout)
                self.assertNotIn("SECRET-TERM", result.stderr)

    def test_underscore_bounds_a_term(self):
        """`grep -w` counts `_` as a word character, so it is normalized away.

        Without the normalization this line escapes the gate, because `_` glues
        the term to the neighbouring token and `-w` then sees one long word.
        """
        (self.repo / "notes.txt").write_text("prefix_SECRET-TERM_suffix\n")
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "underscore adjacent")

        result = self._run()
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("notes.txt:1", result.stdout)
        self.assertNotIn("SECRET-TERM", result.stdout)

    RENOVATE_BODY = (
        "Bumps a dependency.\n"
        "### Release Notes\n"
        "upstream says SECRET-TERM\n"
        "### Configuration\n"
        "{config}\n"
    )

    def test_renovate_release_notes_are_not_scanned(self):
        body = self.RENOVATE_BODY.format(config="schedule: at any time")
        result = self._run(env_extra={"PR_BODY": body, "PR_AUTHOR": "renovate[bot]"})
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_self_hosted_renovate_release_notes_are_not_scanned(self):
        body = self.RENOVATE_BODY.format(config="schedule: at any time")
        result = self._run(
            env_extra={"PR_BODY": body, "PR_AUTHOR": "jacobpevans-release-please[bot]"}
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_other_author_release_notes_are_scanned(self):
        body = self.RENOVATE_BODY.format(config="schedule: at any time")
        result = self._run(env_extra={"PR_BODY": body, "PR_AUTHOR": "someone"})
        self.assertEqual(result.returncode, 1)

    def test_renovate_body_outside_release_notes_still_hits(self):
        body = self.RENOVATE_BODY.format(config="ANOTHER-TERM")
        result = self._run(env_extra={"PR_BODY": body, "PR_AUTHOR": "renovate[bot]"})
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout.split(), ["PR", "body:5"])
        self.assertNotIn("ANOTHER-TERM", result.stdout + result.stderr)

    def test_release_notes_heading_from_a_person_is_still_scanned(self):
        body = self.RENOVATE_BODY.format(config="nothing")
        result = self._run(env_extra={"PR_BODY": body, "PR_AUTHOR": "someone"})
        self.assertEqual(result.returncode, 1)
        self.assertIn("PR body:3", result.stdout)



    def test_allowlisted_identifier_is_not_a_hit(self):
        """A term inside a listed identifier does not hit; matching ignores case.

        ANOTHER-TERM is a whole token inside ANOTHER-TERM-PACK, so it hits on its own.
        """
        (self.repo / "notes.txt").write_text(
            "uses ANOTHER-TERM-PACK here\n"
            "and another-term-pack too\n"
        )
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "allowlisted identifier")

        self.assertEqual(self._run().returncode, 1, "term hits without the allowlist")
        result = self._run(allowlist=self._allowlist("ANOTHER-TERM-PACK\n"))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_term_outside_an_allowlisted_identifier_still_hits(self):
        (self.repo / "notes.txt").write_text(
            "ANOTHER-TERM-PACK\n"
            "plain ANOTHER-TERM here\n"
        )
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "identifier then term")

        result = self._run(allowlist=self._allowlist("ANOTHER-TERM-PACK\n"))
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout.split(), ["notes.txt:2"])
        self.assertNotIn("ANOTHER-TERM", result.stdout + result.stderr)

    def test_identifier_is_removed_only_as_a_whole_token(self):
        """A listed identifier glued to a word stays in place; a bounded one is removed.

        Line 1 joins it with `_`, line 2 with `-` then a capital letter, line 3 with
        `-` then a lowercase letter: the term still hits on all three. Line 4 bounds it
        with `/`, so it is removed and the line is clean.
        """
        (self.repo / "notes.txt").write_text(
            "CRIBL_ANOTHER-TERM-PACK_CONF\n"
            "ANOTHER-TERM-PACK-V2\n"
            "ANOTHER-TERM-PACK-x\n"
            "dir/ANOTHER-TERM-PACK/conf.yml\n"
        )
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "glued identifiers")

        result = self._run(allowlist=self._allowlist("ANOTHER-TERM-PACK\n"))
        self.assertEqual(result.returncode, 1)
        self.assertEqual(
            result.stdout.split(), ["notes.txt:1", "notes.txt:2", "notes.txt:3"]
        )

    def test_version_suffix_after_identifier_is_removed(self):
        """`<id>-` then a digit is a version suffix, so the identifier is removed.

        The released asset name `<id>-0.1.0.crbl` clears; the term hits without the
        allowlist.
        """
        (self.repo / "notes.txt").write_text(
            "asset ANOTHER-TERM-PACK-0.1.0.crbl here\n"
            "ANOTHER-TERM-PACK-2\n"
        )
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "version suffix")

        self.assertEqual(self._run().returncode, 1, "term hits without the allowlist")
        result = self._run(allowlist=self._allowlist("ANOTHER-TERM-PACK\n"))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_allowlist_entries_match_literally(self):
        (self.repo / "notes.txt").write_text("uses ANOTHER-TERM-PACK here\n")
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", "regex metacharacter entry")

        result = self._run(allowlist=self._allowlist("ANOTHER.TERM-PACK\n"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("notes.txt:1", result.stdout)

    def test_allowlist_does_not_cover_pr_title(self):
        result = self._run(
            env_extra={"PR_TITLE": "fix ANOTHER-TERM-PACK wiring"},
            allowlist=self._allowlist("ANOTHER-TERM-PACK\n"),
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("PR title:1", result.stdout)
        self.assertNotIn("ANOTHER-TERM", result.stdout + result.stderr)

    def test_missing_allowlist_is_instrument_error(self):
        result = self._run(allowlist=self.tmp / "nope.txt")
        self.assertEqual(result.returncode, 2)

    HOME_REPO = "JacobPEvans/.github"
    HOME_ALLOWLIST = "scripts/disclosure-denylist-allowlist.txt"

    def _commit_file(self, path, text, message):
        target = self.repo / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)
        run_git(self.repo, "add", "-A")
        run_git(self.repo, "commit", "-q", "-m", message)

    def test_allowlist_file_is_skipped_in_its_home_repository(self):
        """The allowlist file is not scanned where it is owned, and is scanned elsewhere.

        The same term at the same path hits in any other repository.
        """
        self._commit_file(self.HOME_ALLOWLIST, "ANOTHER-TERM\n", "home allowlist")

        home = self._run(env_extra={"GITHUB_REPOSITORY": self.HOME_REPO})
        self.assertEqual(home.returncode, 0, home.stdout + home.stderr)

        other = self._run(env_extra={"GITHUB_REPOSITORY": "acme/elsewhere"})
        self.assertEqual(other.returncode, 1)
        self.assertIn(f"{self.HOME_ALLOWLIST}:1", other.stdout)

    def test_skip_is_limited_to_the_allowlist_path(self):
        self._commit_file(self.HOME_ALLOWLIST, "plain text\n", "home allowlist")
        self._commit_file("notes.txt", "ANOTHER-TERM here\n", "other file")

        result = self._run(env_extra={"GITHUB_REPOSITORY": self.HOME_REPO})
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout.split(), ["notes.txt:1"])

    def test_title_and_body_are_scanned_in_the_home_repository(self):
        self._commit_file(self.HOME_ALLOWLIST, "ANOTHER-TERM\n", "home allowlist")

        result = self._run(env_extra={
            "GITHUB_REPOSITORY": self.HOME_REPO,
            "PR_TITLE": "fix ANOTHER-TERM wiring",
            "PR_BODY": "see ANOTHER-TERM",
        })
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout.split(), ["PR", "title:1", "PR", "body:1"])
        self.assertNotIn("ANOTHER-TERM", result.stdout + result.stderr)

    def test_missing_denylist_is_instrument_error(self):
        result = subprocess.run(
            ["bash", str(SCRIPT), str(self.tmp / "nope.txt"), self.base_sha],
            cwd=self.repo, capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 2)

    def _mark_base(self):
        self.base_sha = subprocess.run(
            ["git", "-C", str(self.repo), "rev-parse", "HEAD"],
            check=True, capture_output=True, text=True,
        ).stdout.strip()

    def _vendor_base(self, text):
        self._commit_file(".disclosure-vendored", text, "vendored list")
        self._mark_base()

    def _review_base(self, text):
        self._commit_file(".disclosure-reviewed", text, "reviewed list")
        self._mark_base()

    def _out_paths(self):
        review = self.tmp / "review-out.txt"
        exemptions = self.tmp / "exemptions-out.txt"
        return review, exemptions

    def test_vendored_prefix_on_base_is_not_scanned(self):
        self._vendor_base("# third party\nsite/vendor/\n")
        self._commit_file("site/vendor/lib.js", "ANOTHER-TERM inside upstream code\n", "vendor")

        result = self._run()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_vendored_entry_without_trailing_slash_is_a_directory_prefix(self):
        self._vendor_base("./site/vendor\n")
        self._commit_file("site/vendor/lib.js", "ANOTHER-TERM\n", "vendor")
        self._commit_file("site/vendored.js", "ANOTHER-TERM\n", "first party")

        result = self._run()
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout.splitlines()[0], "site/vendored.js:1")
        self.assertNotIn("site/vendor/lib.js", result.stdout)

    def test_vendored_list_added_in_the_same_change_exempts_nothing(self):
        self._commit_file(".disclosure-vendored", "site/vendor/\n", "vendored list")
        self._commit_file("site/vendor/lib.js", "ANOTHER-TERM\n", "vendor")

        result = self._run()
        self.assertEqual(result.returncode, 1)
        self.assertIn("site/vendor/lib.js:1", result.stdout)

    def test_files_outside_vendored_prefix_are_still_scanned(self):
        self._vendor_base("site/vendor/\n")
        self._commit_file("site/app.js", "ANOTHER-TERM\n", "first party")

        result = self._run()
        self.assertEqual(result.returncode, 1)
        self.assertIn("site/app.js:1", result.stdout)

    def test_vendored_list_itself_is_scanned(self):
        self._vendor_base("site/vendor/\n")
        self._commit_file(".disclosure-vendored", "site/vendor/\nANOTHER-TERM/\n", "edit list")

        result = self._run()
        self.assertEqual(result.returncode, 1)
        self.assertIn(".disclosure-vendored:2", result.stdout)

    def test_vendored_does_not_cover_pr_title(self):
        self._vendor_base("site/vendor/\n")

        result = self._run({"PR_TITLE": "bump ANOTHER-TERM"})
        self.assertEqual(result.returncode, 1)
        self.assertIn("PR title:1", result.stdout)

    def test_root_or_escaping_vendored_entry_is_instrument_error(self):
        for entry in (".", "/", "./", "/etc/", "../x/", "site/../../x/"):
            with self.subTest(entry=entry):
                self._vendor_base(entry + "\n")
                self._commit_file("notes.txt", "ANOTHER-TERM " + entry + "\n", "change " + entry)

                result = self._run()
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertEqual(result.stdout, "")



    def test_reviewed_prefix_on_base_is_not_scanned(self):
        self._review_base("# first-party prose\ndocs/\n")
        self._commit_file("docs/guide.md", "the SECRET-TERM manual\n", "prose")

        review, _ = self._out_paths()
        result = self._run(env_extra={"DISCLOSURE_REVIEW_OUT": str(review)})
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(review.read_text().split(), ["docs/guide.md"])

    def test_hit_outside_reviewed_prefix_still_fails(self):
        self._review_base("docs/\n")
        self._commit_file("docs/guide.md", "prose SECRET-TERM here\n", "prose")
        self._commit_file("notes.txt", "plain SECRET-TERM here\n", "code notes")

        review, _ = self._out_paths()
        result = self._run(env_extra={"DISCLOSURE_REVIEW_OUT": str(review)})
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout.split(), ["notes.txt:1"])
        self.assertNotIn("SECRET-TERM", result.stdout + result.stderr)
        self.assertEqual(review.read_text().split(), ["docs/guide.md"])

    def test_reviewed_prefix_added_in_the_same_change_exempts_nothing(self):
        """The list is read from the BASE ref, so it cannot exempt its own PR."""
        self._commit_file(".disclosure-reviewed", "docs/\n", "reviewed list")
        self._commit_file("docs/guide.md", "SECRET-TERM in prose\n", "prose")

        review, _ = self._out_paths()
        result = self._run(env_extra={"DISCLOSURE_REVIEW_OUT": str(review)})
        self.assertEqual(result.returncode, 1)
        self.assertIn("docs/guide.md:1", result.stdout)
        self.assertNotIn("SECRET-TERM", result.stdout + result.stderr)
        self.assertEqual(review.read_text(), "")

    def test_root_or_escaping_reviewed_entry_is_instrument_error(self):
        for entry in (".", "/", "./", "/etc/", "../x/", "site/../../x/"):
            with self.subTest(entry=entry):
                self._review_base(entry + "\n")
                self._commit_file("notes.txt", "ANOTHER-TERM " + entry + "\n", "change " + entry)

                review, _ = self._out_paths()
                result = self._run(env_extra={"DISCLOSURE_REVIEW_OUT": str(review)})
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertEqual(result.stdout, "")

    def test_review_out_lists_skipped_files_sorted(self):
        self._review_base("docs/\n")
        self._commit_file("docs/zulu.md", "SECRET-TERM notes\n", "prose zulu")
        self._commit_file("docs/alpha.md", "SECRET-TERM notes\n", "prose alpha")
        self._commit_file("docs/mike.md", "SECRET-TERM notes\n", "prose mike")

        review, _ = self._out_paths()
        result = self._run(env_extra={"DISCLOSURE_REVIEW_OUT": str(review)})
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(
            review.read_text().splitlines(),
            ["docs/alpha.md", "docs/mike.md", "docs/zulu.md"],
        )

    def test_review_out_is_empty_when_nothing_is_skipped(self):
        self._commit_file("notes.txt", "plain text\n", "no prose")

        review, _ = self._out_paths()
        result = self._run(env_extra={"DISCLOSURE_REVIEW_OUT": str(review)})
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(review.exists())
        self.assertEqual(review.read_text(), "")

    def test_review_output_file_is_not_created_without_the_variable(self):
        self._review_base("docs/\n")
        self._commit_file("docs/guide.md", "SECRET-TERM\n", "prose")

        review, _ = self._out_paths()
        result = self._run()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse(review.exists())

    def test_reviewed_list_itself_is_scanned(self):
        self._review_base("docs/\n")
        self._commit_file(".disclosure-reviewed", "docs/\nSECRET-TERM/\n", "edit reviewed list")

        review, _ = self._out_paths()
        result = self._run(env_extra={"DISCLOSURE_REVIEW_OUT": str(review)})
        self.assertEqual(result.returncode, 1)
        self.assertIn(".disclosure-reviewed:2", result.stdout)
        self.assertNotIn("SECRET-TERM", result.stdout + result.stderr)
        self.assertEqual(review.read_text(), "")

    def test_reviewed_does_not_cover_pr_title(self):
        self._review_base("docs/\n")

        review, _ = self._out_paths()
        result = self._run(env_extra={"PR_TITLE": "bump ANOTHER-TERM", "DISCLOSURE_REVIEW_OUT": str(review)})
        self.assertEqual(result.returncode, 1)
        self.assertIn("PR title:1", result.stdout)
        self.assertNotIn("ANOTHER-TERM", result.stdout + result.stderr)

    def test_vendored_prefix_wins_over_reviewed_prefix(self):
        """A path under both lists stays vendored: not scanned, not reported.

        Vendored trees are third-party copies accepted verbatim, so they are
        never handed to the first-party prose review job.
        """
        self._vendor_base("site/vendor/\n")
        self._commit_file(".disclosure-reviewed", "site/\n", "reviewed list")
        self._mark_base()
        self._commit_file("site/vendor/lib.js", "SECRET-TERM\n", "vendor tree")

        review, _ = self._out_paths()
        result = self._run(env_extra={"DISCLOSURE_REVIEW_OUT": str(review)})
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(review.read_text(), "")

    def test_exemptions_changed_is_written_when_a_list_is_added(self):
        self._commit_file(".disclosure-reviewed", "docs/\n", "reviewed list")
        self._commit_file("docs/guide.md", "prose only\n", "clean prose")

        review, exemptions = self._out_paths()
        result = self._run(env_extra={
            "DISCLOSURE_REVIEW_OUT": str(review),
            "DISCLOSURE_EXEMPTIONS_OUT": str(exemptions),
        })
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(exemptions.read_text(), "exemptions-changed\n")

    def test_exemptions_changed_is_written_when_a_list_is_removed(self):
        self._review_base("docs/\n")
        run_git(self.repo, "rm", "-q", ".disclosure-reviewed")
        run_git(self.repo, "commit", "-q", "-m", "drop reviewed list")

        review, exemptions = self._out_paths()
        result = self._run(env_extra={
            "DISCLOSURE_REVIEW_OUT": str(review),
            "DISCLOSURE_EXEMPTIONS_OUT": str(exemptions),
        })
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(exemptions.read_text(), "exemptions-changed\n")

    def test_exemptions_changed_is_written_when_the_vendored_list_changes(self):
        self._vendor_base("site/vendor/\n")
        self._commit_file(".disclosure-vendored", "site/vendor/\nsite/vendor2/\n", "edit list")

        review, exemptions = self._out_paths()
        result = self._run(env_extra={
            "DISCLOSURE_REVIEW_OUT": str(review),
            "DISCLOSURE_EXEMPTIONS_OUT": str(exemptions),
        })
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(exemptions.read_text(), "exemptions-changed\n")

    def test_exemptions_line_is_absent_when_lists_are_unchanged(self):
        self._review_base("docs/\n")
        self._commit_file("notes.txt", "plain text\n", "unrelated change")

        review, exemptions = self._out_paths()
        result = self._run(env_extra={
            "DISCLOSURE_REVIEW_OUT": str(review),
            "DISCLOSURE_EXEMPTIONS_OUT": str(exemptions),
        })
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(exemptions.read_text(), "")

    def test_exemptions_output_is_ignored_without_review_out(self):
        self._commit_file(".disclosure-reviewed", "docs/\n", "reviewed list")

        _, exemptions = self._out_paths()
        result = self._run(env_extra={"DISCLOSURE_EXEMPTIONS_OUT": str(exemptions)})
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse(exemptions.exists())

    def test_unwritable_review_output_is_instrument_error(self):
        result = self._run(
            env_extra={"DISCLOSURE_REVIEW_OUT": str(self.tmp / "missing-dir" / "out.txt")}
        )
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, "")


    def _denylist(self, text):
        self.denylist.write_text(text)

    def test_cs_entry_does_not_match_lowercase_identifier(self):
        """A `cs:` term is case-sensitive, so lowercase identifiers do not hit."""
        self._denylist("cs:Zqorbin\n")
        self._commit_file(
            "notes.txt",
            "zqorbincallback\n_zqorbinLog\nzqorbin_path\n",
            "lowercase identifiers",
        )

        result = self._run()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_cs_entry_does_not_match_lowercase_word_in_prose(self):
        self._denylist("cs:Zqorbin\n")
        self._commit_file("notes.txt", "the zqorbin word in prose\n", "lowercase prose")

        result = self._run()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_cs_entry_matches_capitalised_word_in_prose(self):
        self._denylist("cs:Zqorbin\n")
        self._commit_file("notes.txt", "Zqorbin is named here\n", "capitalised prose")

        result = self._run()
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout.split(), ["notes.txt:1"])
        self.assertNotIn("Zqorbin", result.stdout + result.stderr)

    def test_cs_entry_matches_next_to_punctuation(self):
        self._denylist("cs:Zqorbin\n")
        self._commit_file(
            "notes.txt", "(Zqorbin), then\nuse Zqorbin.\nZqorbin/path\n", "punctuation"
        )

        result = self._run()
        self.assertEqual(result.returncode, 1)
        self.assertEqual(
            result.stdout.split(), ["notes.txt:1", "notes.txt:2", "notes.txt:3"]
        )
        self.assertNotIn("Zqorbin", result.stdout + result.stderr)

    def test_cs_entry_keeps_whole_word_and_underscore_bounds(self):
        self._denylist("cs:Zqorbin\n")
        self._commit_file(
            "notes.txt", "Zqorbincallback\nprefix_Zqorbin_suffix\n", "bounds"
        )

        result = self._run()
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout.split(), ["notes.txt:2"])
        self.assertNotIn("Zqorbin", result.stdout + result.stderr)

    def test_normal_entry_still_matches_case_insensitively(self):
        """Entries without the prefix keep case-insensitive matching beside a cs: entry."""
        self._denylist("cs:Zqorbin\nANOTHER-TERM\n")
        self._commit_file(
            "notes.txt",
            "lower another-term here\nUPPER ANOTHER-TERM here\n",
            "case-insensitive",
        )

        result = self._run()
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout.split(), ["notes.txt:1", "notes.txt:2"])
        self.assertNotIn("ANOTHER-TERM", result.stdout + result.stderr)

    def test_cs_entry_in_pr_title_and_body_is_case_sensitive(self):
        self._denylist("cs:Zqorbin\n")

        lower = self._run(
            env_extra={"PR_TITLE": "fix zqorbin wiring", "PR_BODY": "uses zqorbin"}
        )
        self.assertEqual(lower.returncode, 0, lower.stdout + lower.stderr)

        upper = self._run(
            env_extra={"PR_TITLE": "fix Zqorbin wiring", "PR_BODY": "uses Zqorbin"}
        )
        self.assertEqual(upper.returncode, 1)
        self.assertEqual(upper.stdout.split(), ["PR", "title:1", "PR", "body:1"])
        self.assertNotIn("Zqorbin", upper.stdout + upper.stderr)

    def test_own_name_drops_a_cs_entry_only_on_an_exact_match(self):
        self._denylist("cs:Zqorbin\nANOTHER-TERM\n")
        body = "job log at https://example.test/acme/Zqorbin/runs"

        own = self._run(
            env_extra={"PR_BODY": body, "GITHUB_REPOSITORY": "acme/Zqorbin"}
        )
        self.assertEqual(own.returncode, 0, own.stdout + own.stderr)

        other_case = self._run(
            env_extra={"PR_BODY": body, "GITHUB_REPOSITORY": "acme/zqorbin"}
        )
        self.assertEqual(other_case.returncode, 1)
        self.assertIn("PR body:1", other_case.stdout)

    def test_cs_line_without_a_term_is_instrument_error(self):
        for line in ("cs:\n", "cs:   \n"):
            with self.subTest(line=line):
                self._denylist("ANOTHER-TERM\n" + line)
                result = self._run()
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertEqual(result.stdout, "")


if __name__ == "__main__":
    unittest.main()
