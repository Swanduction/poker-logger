"""scripts/publishable-commit, run as a process in a throwaway clone with a fake gh, and
what publish.yml promises of the commit it was given.

The clone is fetched as publish.yml's checkout does it: every branch and tag, never
refs/pull/*. The fake gh answers as GitHub does for `List workflow runs for a workflow`:
the runs on the commit asked for, with the fields the script reads named as in a real
answer. The refusals' words come from ticket #20: failed, still running, never ran."""
import json
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / ".claude/hooks/tests"))
from gitsandbox import GitSandbox  # noqa: E402
sys.path.insert(0, str(ROOT / ".claude/hooks"))
import actions_yaml as yml  # noqa: E402

WORKFLOW = ROOT / ".github/workflows/publish.yml"
CAN_PUBLISH = {"package.json": '{"scripts": {"build:live": "ng build"}}'}
OURS, A_FORK = {"id": 1}, {"id": 2}
FAKE_GH = f"""#!{sys.executable}
import json, sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
here = Path(__file__).parent
url = urlsplit(sys.argv[2])
if (here / "gh-is-down").exists():
    sys.exit("gh: Bad Gateway (HTTP 502)")
if sys.argv[1] != "api" or not url.path.endswith("/actions/workflows/check.yml/runs"):
    sys.exit("unexpected call: " + " ".join(sys.argv[1:]))
sha = parse_qs(url.query)["head_sha"][0]
runs = [r for r in json.loads((here / "runs.json").read_text()) if r["head_sha"] == sha]
print(json.dumps({{"total_count": len(runs), "workflow_runs": runs}}))
"""


class PublishableCommit(unittest.TestCase):
    def setUp(self):
        s = self.s = GitSandbox()
        self.addCleanup(s.close)
        s.install(".claude/hooks/workflow.py", "scripts/publishable-commit")
        self.bin = s.root / "bin"
        (self.bin / "gh").write_text(FAKE_GH)
        self.runs = []
        self.sha = self.on_branch("PL-17", CAN_PUBLISH)

    def on_branch(self, branch, files):
        """The commit holding files at the tip of branch, on origin and fetched."""
        sha = self.commit(branch, files)
        self.s.git("push", "-q", "origin", f"{sha}:refs/heads/{branch}")
        self.fetch()
        return sha

    def commit(self, branch, files):
        """A commit in the clone, on no branch there."""
        self.s.git("checkout", "-q", "--detach", "main")
        sha = self.s.commit(f"Work on {branch}", files)
        self.s.git("checkout", "-q", "main")
        return sha

    def fetch(self):
        self.s.git("fetch", "-q", "origin", "+refs/heads/*:refs/remotes/origin/*",
                   "+refs/tags/*:refs/tags/*")

    def checked(self, sha, status="completed", conclusion="success", started="01:00",
                source=OURS, n=1):
        self.runs.append({
            "id": n, "head_sha": sha, "status": status, "conclusion": conclusion,
            "run_started_at": f"2026-12-30T{started}:00Z", "repository": OURS,
            "head_repository": source, "html_url": f"https://github.com/o/r/actions/runs/{n}"})

    def ask(self, given):
        (self.bin / "runs.json").write_text(json.dumps(self.runs))
        return self.s.run([self.s.repo / "scripts/publishable-commit", given],
                          env={"GITHUB_STEP_SUMMARY": str(self.s.root / "summary.md")})

    def assertPublishes(self, given, sha):
        out = self.ask(given)
        self.assertEqual((out.returncode, out.stdout), (0, f"{sha}\n"), out.stderr)

    def assertRefused(self, given, *words):
        out = self.ask(given)
        self.assertEqual((out.returncode, out.stdout), (1, ""), out.stderr)
        self.assertNotIn("Traceback", out.stderr)
        summary = (self.s.root / "summary.md").read_text()
        for word in words:
            self.assertIn(word, out.stderr)
            self.assertIn(word, summary)


class TheCheck(PublishableCommit):
    def test_a_commit_whose_check_passed_is_published(self):
        self.checked(self.sha)
        self.assertPublishes(self.sha, self.sha)

    def test_a_commit_whose_check_failed_is_refused(self):
        self.checked(self.sha, conclusion="failure")
        self.assertRefused(self.sha, "check failed", "/actions/runs/1")

    def test_a_commit_whose_check_ended_another_way_is_refused(self):
        for conclusion in ("cancelled", "timed_out", "action_required", "skipped", "neutral"):
            with self.subTest(conclusion):
                self.runs = []
                self.checked(self.sha, conclusion=conclusion)
                self.assertRefused(self.sha, conclusion)

    def test_a_commit_whose_check_is_still_running_is_refused(self):
        for status in ("queued", "in_progress", "waiting"):
            with self.subTest(status):
                self.runs = []
                self.checked(self.sha, status=status, conclusion=None)
                self.assertRefused(self.sha, "still running")

    def test_a_commit_whose_check_never_ran_is_refused(self):
        self.checked(self.s.git("rev-parse", "main"))
        self.assertRefused(self.sha, "never ran")

    def test_the_check_started_last_decides(self):
        for last, publishes in (("success", True), ("failure", False)):
            with self.subTest(last):
                self.runs = []
                other = "failure" if publishes else "success"
                # Listed newest first; run 1 was started again, and keeps its id and place.
                self.checked(self.sha, conclusion=other, started="02:00", n=2)
                self.checked(self.sha, conclusion=last, started="03:00", n=1)
                if publishes:
                    self.assertPublishes(self.sha, self.sha)
                else:
                    self.assertRefused(self.sha, "check failed")

    def test_a_check_started_from_a_fork_does_not_count(self):
        for source in (A_FORK, None):  # None: the fork is deleted
            with self.subTest(source):
                self.runs = []
                self.checked(self.sha, source=source)
                self.assertRefused(self.sha, "never ran")

    def test_no_answer_from_github_is_refused(self):
        (self.bin / "gh-is-down").touch()
        self.checked(self.sha)
        self.assertRefused(self.sha, "HTTP 502")


class TheInput(PublishableCommit):
    def test_a_branch_is_published_at_the_commit_it_points_at(self):
        self.checked(self.sha)
        self.assertPublishes("PL-17", self.sha)

    def test_a_shortened_commit_is_published(self):
        self.checked(self.sha)
        self.assertPublishes(self.sha[:7], self.sha)

    def test_a_shortened_commit_in_capitals_is_published(self):
        # Digits alone have no capitals: commit until the first 8 hold a letter.
        while self.sha[:8].isdigit():
            self.sha = self.on_branch(f"after-{self.sha}", {**CAN_PUBLISH, "n.txt": self.sha})
        self.checked(self.sha)
        self.assertPublishes(self.sha[:8].upper(), self.sha)

    def test_a_branch_named_like_a_shortened_commit_is_the_branch(self):
        named = self.on_branch(self.sha[:8], {**CAN_PUBLISH, "named.txt": "\n"})
        self.checked(self.sha)
        self.checked(named)
        self.assertPublishes(self.sha[:8], named)

    def tag(self, name, *args):
        """A tag of that name on origin, fetched."""
        self.s.git("tag", *args)
        self.s.git("push", "-q", "origin", f"refs/tags/{name}")
        self.fetch()

    def test_a_tag_named_like_a_commit_or_branch_is_never_what_is_published(self):
        other = self.on_branch("PL-18", {**CAN_PUBLISH, "other.txt": "\n"})
        self.checked(self.sha)
        self.checked(other)
        self.tag("deadbeef", "deadbeef", other)
        self.tag(self.sha[:8], self.sha[:8], other)
        self.tag("refs/remotes/origin/gone", "refs/remotes/origin/gone", other)
        with self.subTest("like no commit"):
            self.assertRefused("deadbeef", "no branch or commit")
        with self.subTest("like another commit"):
            self.assertPublishes(self.sha[:8], self.sha)
        with self.subTest("like a branch that is gone"):
            self.assertRefused("gone", "no branch or commit")

    def test_the_sha_of_a_tag_itself_is_refused(self):
        self.checked(self.sha)
        self.tag("v1", "-a", "-m", "v1", "v1", self.sha)
        tag = self.s.git("rev-parse", "refs/tags/v1")
        for given in (tag, tag[:12]):
            with self.subTest(given):
                self.assertRefused(given, "no branch or commit")

    def test_an_earlier_commit_of_a_branch_is_published(self):
        self.checked(self.sha)
        self.s.git("checkout", "-q", "--detach", self.sha)
        later = self.s.commit("Later", {"later.txt": "\n"})
        self.s.git("push", "-q", "origin", f"{later}:refs/heads/PL-17")
        self.fetch()
        self.assertPublishes(self.sha, self.sha)

    def test_a_commit_only_in_a_forks_pull_request_is_refused(self):
        fork = self.commit("fork", {**CAN_PUBLISH, "fork.txt": "\n"})
        self.checked(fork)
        self.s.git("push", "-q", "origin", f"{fork}:refs/pull/7/head")
        # Here the clone holds the commit, as if something had fetched it.
        for given in (fork, "refs/pull/7/head", "pull/7/head"):
            with self.subTest(given):
                self.assertRefused(given, "branch")
        # As publish.yml's checkout leaves it: the clone never saw the commit.
        self.s.git("reflog", "expire", "--expire=now", "--all")
        self.s.git("gc", "-q", "--prune=now")
        self.assertRefused(fork, "branch")

    def test_a_commit_only_a_tag_holds_is_refused(self):
        tagged = self.commit("tagged", {**CAN_PUBLISH, "tagged.txt": "\n"})
        self.checked(tagged)
        self.s.git("push", "-q", "origin", f"{tagged}:refs/tags/v1")
        self.fetch()
        for given in (tagged, "v1"):
            with self.subTest(given):
                self.assertRefused(given, "branch")

    def test_what_names_no_branch_or_commit_is_refused(self):
        self.checked(self.sha)
        for given in ("no-such-branch", "0" * 40, "", "--all", "-h", "PL-17~0", "PL-17 main",
                      "PL-17\nmain", "../origin/PL-17", "$(touch ran)", "`touch ran`",
                      "PL-17; touch ran"):
            with self.subTest(given):
                self.assertRefused(given, "no branch or commit")
        self.assertFalse((self.s.repo / "ran").exists())


class NothingToPublish(PublishableCommit):
    def test_a_commit_without_build_live_is_refused(self):
        for name, files in (("no-script", {"package.json": '{"scripts": {"build": "x"}}'}),
                            ("no-scripts", {"package.json": "{}"}),
                            ("no-package", {"other.txt": "\n"})):
            with self.subTest(name):
                sha = self.on_branch(name, files)
                self.checked(sha)
                self.assertRefused(name, "nothing to publish", "build:live")


class TheWorkflow(unittest.TestCase):
    """What a reader of publish.yml relies on, held by its text."""

    def setUp(self):
        self.lines = yml.read(WORKFLOW)

    def test_no_script_holds_an_expression(self):
        scripts = [i for i, line in enumerate(self.lines) if re.match(r"\s*(- )?run:", line)]
        self.assertTrue(scripts)
        for i in scripts:
            for line in [self.lines[i], *yml.children(self.lines, i)]:
                self.assertNotIn("${{", line)

    def test_the_job_that_can_write_only_deploys(self):
        start = self.lines.index("  publish:")
        job = self.lines[start:]
        self.assertEqual([action for _, action, _ in yml.pinned_uses(self.lines)
                          if any(action in line for line in job)], ["actions/deploy-pages"])
        before = "\n".join(self.lines[:start])
        self.assertNotRegex(before, r":\s*write")

    def test_a_later_run_waits(self):
        i = self.lines.index("concurrency:")
        self.assertEqual([line.strip() for line in yml.children(self.lines, i) if line],
                         ["group: publish", "cancel-in-progress: false", "queue: max"])


if __name__ == "__main__":
    unittest.main()
