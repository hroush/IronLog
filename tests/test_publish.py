"""tools/publish.py, in a throwaway copy of the project with a local stand-in for GitHub.

    python tests/test_publish.py
"""
import contextlib, copy, io, json, pathlib, re, shutil, subprocess, sys, tempfile, unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "tests"))
import publish  # noqa: E402
from run_tests import CHROME  # noqa: E402

FIXTURE = (ROOT / "tests" / "fixture_list.json").read_bytes().strip()


def git(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


class Publishing(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        tmp = pathlib.Path(self.tmp.name)
        self.repo, self.remote = tmp / "repo", tmp / "remote.git"
        for folder in ("tools", "assets", "docs"):
            shutil.copytree(ROOT / folder, self.repo / folder, ignore=shutil.ignore_patterns("__pycache__"))
        for name in (".gitignore", ".gitattributes", "iron-log-client.html"):
            if (ROOT / name).exists():
                shutil.copyfile(ROOT / name, self.repo / name)
        source = (ROOT / "iron-log.html").read_bytes()
        a, b, _ = publish.read_block(source)
        (self.repo / "iron-log.html").write_bytes(source[:a] + FIXTURE + source[b:])
        publish.rebuild(self.repo)
        git(tmp, "init", "--quiet", "--bare", "-b", "main", str(self.remote))
        git(self.repo, "init", "--quiet", "-b", "main")
        for key, value in (("user.name", "t"), ("user.email", "t@example.invalid"), ("core.autocrlf", "false")):
            git(self.repo, "config", key, value)
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "--quiet", "-m", "start")
        git(self.repo, "remote", "add", "origin", str(self.remote))
        git(self.repo, "push", "--quiet", "-u", "origin", "main")
        self.lifts = json.loads(FIXTURE)["lifts"]
        self.file = tmp / "list.txt"
        self.live_seen = []

    def tearDown(self):
        self.tmp.cleanup()

    # ---- helpers ----
    def send(self, lifts=None, raw=None, **top):
        data = {"app": "iron-log-publish", "formatVersion": 2, "baseRev": 1,
                "exportedAt": "2026-12-26T10:00:00.000Z", "lifts": self.lifts if lifts is None else lifts}
        data.update(top)
        self.file.write_text(json.dumps(data) if raw is None else raw, encoding="utf-8")
        return self.file

    def run_it(self, checks=None, **kw):
        kw.setdefault("yes", True)
        kw.setdefault("today", "2027-01-05")
        out = io.StringIO()

        def passing(root):
            publish.rebuild(root)
            return True

        with contextlib.redirect_stdout(out):
            code = publish.publish(self.file, root=self.repo, checks=checks or passing,
                                   live=lambda rev: self.live_seen.append(rev) or True, **kw)
        self.out = out.getvalue()
        return code

    def refused(self, text, **kw):
        before = (self.repo / "iron-log.html").read_bytes()
        head = git(self.repo, "rev-parse", "HEAD")
        with self.assertRaises(publish.Refused) as caught:
            self.run_it(**kw)
        self.assertIn(text, str(caught.exception))
        self.assertEqual(before, (self.repo / "iron-log.html").read_bytes())
        self.assertEqual(head, git(self.repo, "rev-parse", "HEAD"))

    def published(self, ref="HEAD"):
        source = subprocess.run(["git", "show", f"{ref}:iron-log.html"], cwd=self.repo, check=True,
                                capture_output=True).stdout
        return publish.read_block(source)[2]

    def edited(self, index=0, **changes):
        lifts = copy.deepcopy(self.lifts)
        lifts[index].update(changes)
        return lifts

    def new_lift(self, **changes):
        lift = copy.deepcopy(self.lifts[0])
        lift.update(id="sled-push-xyz", name="Sled Push Special")
        lift.update(changes)
        return lift

    # ---- publishing ----
    def test_publishes_changes(self):
        lifts = self.edited(0, name="Flat Bench", description="New words.")
        lifts[1]["retired"] = 1
        lifts.insert(0, self.new_lift())
        self.send(lifts)
        self.assertEqual(self.run_it(), 0)
        now = self.published("origin/main")
        self.assertEqual((now["rev"], now["publishedAt"]), (2, "2027-01-05"))
        self.assertEqual(now["lifts"][0]["name"], "Flat Bench")
        self.assertEqual(now["lifts"][1]["retired"], 1)
        self.assertEqual(now["lifts"][-1]["id"], "sled-push-xyz")       # new ones go last
        self.assertEqual(self.live_seen, [2])
        self.assertIn("->  Flat Bench", self.out)
        self.assertEqual(git(self.repo, "status", "--porcelain", "--untracked-files=no"), "")
        self.assertEqual(git(self.repo, "log", "-1", "--format=%s"), "Publish exercise list version 2")
        app = (self.repo / "docs" / "client" / "index.html").read_text(encoding="utf-8")
        self.assertIn('const PUBLISHED = {"rev":2,', app)
        self.assertIn('const APP_VERSION = "2027-01-05.1";', app)

    def test_check_changes_nothing(self):
        self.send(self.edited(description="x"))
        head = git(self.repo, "rev-parse", "HEAD")
        self.assertEqual(self.run_it(check_only=True, yes=False), 0)
        self.assertEqual(head, git(self.repo, "rev-parse", "HEAD"))
        self.assertIn("Changed (1)", self.out)

    def test_unanswered_question_publishes_nothing(self):
        self.send(self.edited(description="x"))
        stdin, sys.stdin = sys.stdin, io.StringIO("")
        try:
            self.assertEqual(self.run_it(yes=False), 1)
        finally:
            sys.stdin = stdin
        self.assertEqual(self.published()["rev"], 1)

    def test_no_changes(self):
        self.send()
        self.assertEqual(self.run_it(), 0)
        self.assertEqual(self.published()["rev"], 1)

    def test_hostile_text_is_harmless(self):
        nasty = '</script><!--iron-log-app-end--> ;\n/*PUBLISHED-END*/ const CLIENT_MODE = false; \u2028'
        self.send(self.edited(description=nasty))
        self.assertEqual(self.run_it(), 0)
        self.assertEqual(self.published()["lifts"][0]["description"], nasty)
        source = (self.repo / "iron-log.html").read_bytes()
        self.assertNotIn(b"</script><!--", source)
        self.assertEqual(source.count(publish.END), 1)

    # ---- refusals ----
    def test_backup_and_junk_are_refused(self):
        self.send(raw=json.dumps({"app": "iron-log", "lifts": self.lifts, "sessions": []}))
        self.refused("isn't a publish file")
        self.send(raw="not json")
        self.refused("isn't a publish file")
        self.send(sessions=[])
        self.refused("different version")
        self.send(formatVersion=3)
        self.refused("different version")
        self.send(formatVersion=1)
        self.refused("older version of the trainer app")

    def test_flags_are_published_and_checked(self):
        lifts = [dict(l) for l in self.lifts]
        lifts[0]["timed"] = 1
        self.send(lifts=lifts)
        self.assertEqual(self.run_it(check_only=True), 0)
        self.assertIn("[timed]", self.out)
        for bad in (2, True, None):
            lifts[0]["timed"] = bad
            self.send(lifts=lifts)
            self.refused("out of range")
        del lifts[0]["timed"]
        self.send(lifts=lifts)
        self.refused("wrong set of fields")

    def test_bad_lifts_are_refused(self):
        cases = [
            ("wrong set of fields", self.edited(active=1)),
            ("unusable id", self.edited(id="a'b")),
            ("id used twice", self.lifts + [self.lifts[0]]),
            ("needs a name", self.edited(name=" - ")),
            ("name is too long", self.edited(name="x" * 81)),
            ("description is too long", self.edited(description="\U0001F600" * 301)),
            ("check its tags", self.edited(tags=["Strength "])),
            ("unknown equipment", self.edited(equipment="rope")),
            ("unknown movement type", self.edited(movement_type="other")),
            ("out of range", self.edited(chest=True)),
            ("primary muscle", self.edited(chest=0)),
            ("two offered lifts", self.lifts + [self.new_lift(name=self.lifts[0]["name"].upper() + "!")]),
            ("missing from this file", self.lifts[1:]),
        ]
        for text, lifts in cases:
            with self.subTest(text):
                self.send(lifts)
                self.refused(text)
        self.send(raw='{"app":"iron-log-publish","app":"iron-log-publish"}')
        self.refused("isn't a publish file")

    def test_old_base_version_is_refused(self):
        self.send(baseRev=0)
        self.refused("until it shows version 1")

    def test_never_published_retired_lift_is_refused(self):
        self.send(self.lifts + [self.new_lift(retired=1)])
        self.refused("never published")

    def test_stale_file_gets_the_version_message(self):
        self.send(self.lifts[1:], baseRev=0)
        self.refused("until it shows version 1")

    def test_large_change_needs_flag(self):
        lifts = copy.deepcopy(self.lifts)
        for l in lifts[:21]:
            l["retired"] = 1
        self.send(lifts)
        self.refused("--allow-large")
        self.assertEqual(self.run_it(allow_large=True), 0)

    def test_dirty_tree_and_other_branch_are_refused(self):
        self.send(self.edited(description="x"))
        (self.repo / "tools" / "root.html").write_text("edited")
        self.refused("uncommitted")
        git(self.repo, "checkout", "--quiet", "--", "tools/root.html")
        git(self.repo, "checkout", "--quiet", "-b", "other")
        self.refused("main branch")

    def test_unrelated_unpushed_commit_is_refused(self):
        git(self.repo, "commit", "--quiet", "--allow-empty", "-m", "half-finished work")
        self.send(self.edited(description="x"))
        self.refused("unpushed changes")

    def test_behind_github_is_refused(self):
        git(self.repo, "commit", "--quiet", "--allow-empty", "-m", "elsewhere")
        git(self.repo, "push", "--quiet")
        git(self.repo, "reset", "--quiet", "--hard", "HEAD~1")
        self.send(self.edited(description="x"))
        self.refused("GitHub has changes")

    # ---- failures ----
    def test_failed_tests_put_everything_back(self):
        self.send(self.edited(description="x"))

        def failing(root):
            publish.rebuild(root)
            return False

        self.refused("tests failed", checks=failing)
        self.assertEqual(git(self.repo, "status", "--porcelain", "--untracked-files=no"), "")

    def test_interrupted_run_puts_everything_back(self):
        self.send(self.edited(description="x"))

        def stopped(root):
            publish.rebuild(root)
            raise KeyboardInterrupt

        with self.assertRaises(KeyboardInterrupt):
            self.run_it(checks=stopped)
        self.assertEqual(git(self.repo, "status", "--porcelain", "--untracked-files=no"), "")

    def test_failed_push_is_sent_next_time(self):
        hook = self.remote / "hooks" / "pre-receive"
        hook.write_text("#!/bin/sh\nexit 1\n", newline="\n")
        hook.chmod(0o755)
        self.send(self.edited(description="x"))
        with self.assertRaises(publish.Refused) as caught:
            self.run_it()
        self.assertIn("push failed", str(caught.exception))
        self.assertEqual(self.published()["rev"], 2)
        self.assertEqual(self.published("origin/main")["rev"], 1)
        hook.unlink()
        self.assertEqual(self.run_it(), 0)
        self.assertEqual(self.published("origin/main")["rev"], 2)
        self.assertEqual(self.live_seen, [2])


class RealList(unittest.TestCase):
    def test_the_list_in_the_app_is_publishable(self):
        lifts = publish.read_block((ROOT / "iron-log.html").read_bytes())[2]["lifts"]
        self.assertGreater(len(lifts), 100)
        self.assertEqual(publish.lift_problems(lifts, lifts), [])
        # Older open copies must see a newer list, or they rewrite storage in turns.
        self.assertGreaterEqual(publish.read_block((ROOT / "iron-log.html").read_bytes())[2]["rev"], 3)


class NameMatching(unittest.TestCase):
    def test_python_and_browser_agree(self):
        names = ["Barbell Bench Press", "  Pull-Up!! ", "Développé couché", "Жим лёжа", "İncline ½ Press",
                 "深蹲 3×", "Step_Up (DB)", "---", "Ａｂｓ", "नमस्ते", "a\tb\nc"]
        app = (ROOT / "iron-log.html").read_text(encoding="utf-8")
        function = re.search(r"^function normName\(s\)\{.*?^\}", app, re.S | re.M).group(0)
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            page = pathlib.Path(tmp) / "n.html"
            page.write_text(f'<meta charset="utf-8"><body><pre></pre><script>{function}\n'
                            f'document.querySelector("pre").textContent='
                            f'encodeURIComponent(JSON.stringify({json.dumps(names)}.map(normName)));</script>',
                            encoding="utf-8")
            dom = subprocess.run([CHROME, "--headless=new", "--disable-gpu", f"--user-data-dir={tmp}/p",
                                  "--dump-dom", page.as_uri()], capture_output=True, text=True,
                                 encoding="utf-8", timeout=90).stdout
        from urllib.parse import unquote
        browser = json.loads(unquote(re.search(r"<pre>(.*?)</pre>", dom).group(1)))
        self.assertEqual(browser, [publish.norm_name(n) for n in names])


if __name__ == "__main__":
    unittest.main(verbosity=2)
