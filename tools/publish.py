"""Puts the trainer's exercise list into the app and sends it to clients.

    py tools/publish.py FILE            show the changes, ask, then publish
    py tools/publish.py FILE --check    only show what would change
    py tools/publish.py FILE --yes      publish without asking (changes already approved)

FILE is what "Publish to Clients" in the trainer app produces.
Add --allow-large when a big part of the list really is meant to change.

To undo a publish, fix the exercises on the trainer phone and publish again.
Don't use git revert: phones ignore a list with a lower version number.
"""
import argparse
import datetime
import json
import pathlib
import re
import subprocess
import sys
import time
import unicodedata
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
LIVE_URL = "https://hroush.github.io/IronLog/client/"
SUBJECT = "Publish exercise list version "
COMMITTED = ["iron-log.html", "iron-log-client.html", "docs"]

START = b"/*PUBLISHED-START*/\nconst PUBLISHED = "
END = b";\n/*PUBLISHED-END*/"
MUSCLES = ["chest", "back", "shoulders", "biceps", "triceps", "forearms", "abs", "quads",
           "hamstrings", "glutes", "calves"]
EQUIPMENT = ["barbell", "dumbbell", "bodyweight", "machine", "cable", "kettlebell", "band", "other"]
# Same order and limits as PUBLISH_FIELDS and PUBLISH_LIMITS in the app.
FIELDS = ["id", "name", "description", "tags", "movement_type", "single_side", "equipment",
          *MUSCLES, "support", "assisted", "timed"]
TOP = ["app", "formatVersion", "baseRev", "exportedAt", "lifts"]
LIMITS = {"name": 80, "description": 600, "tag": 30}
SAFE_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,119}")


class Refused(Exception):
    pass


def norm_name(text):
    """The same comparison as normName() in the app."""
    text = unicodedata.normalize("NFD", text.lower())
    out = []
    for ch in text:
        kind = unicodedata.category(ch)[0]
        if kind != "M":
            out.append(ch if kind in "LN" else " ")
    return " ".join("".join(out).split())


def length(text):
    return len(text.encode("utf-16-le", "surrogatepass")) // 2   # as the browser counts


# ---------- reading ----------

def read_block(source):
    if source.count(START) != 1 or source.count(END) != 1:
        raise Refused("iron-log.html doesn't have exactly one published-list block.")
    a = source.index(START) + len(START)
    b = source.index(END)
    return a, b, json.loads(source[a:b].decode("utf-8"))


def no_repeats(pairs):
    out = dict(pairs)
    if len(out) != len(pairs):
        raise ValueError("a key appears twice")
    return out


def read_file(path):
    try:
        data = json.loads(pathlib.Path(path).read_text(encoding="utf-8-sig"), object_pairs_hook=no_repeats)
    except OSError as e:
        raise Refused(f"Can't read {path}: {e.strerror}")
    except (ValueError, RecursionError):
        raise Refused("That isn't a publish file (it can't be read as one).")
    if not isinstance(data, dict) or data.get("app") != "iron-log-publish":
        raise Refused("That isn't a publish file. In the trainer app use Publish to Clients, not Export Backup.")
    if data.get("formatVersion") == 1:
        raise Refused("This file is from an older version of the trainer app. Open the app with signal so it "
                      "updates, then send the list again.")
    if data.get("formatVersion") != 2 or sorted(data) != sorted(TOP):
        raise Refused("This publish file is from a different version of the app than this tool understands.")
    if not (type(data["baseRev"]) is int and isinstance(data["exportedAt"], str)
            and re.fullmatch(r"[0-9T:.Z+-]{10,40}", data["exportedAt"]) and isinstance(data["lifts"], list)):
        raise Refused("This publish file is damaged.")
    return data


def whole(value, allowed):
    return type(value) is int and value in allowed


def lift_problems(lifts, previous):
    out, ids, names = [], set(), set()
    for i, l in enumerate(lifts):
        if not isinstance(l, dict) or sorted(set(l) - {"retired"}) != sorted(FIELDS):
            out.append(f"entry {i + 1}: wrong set of fields")
            continue
        if not all(isinstance(l[k], str) for k in ("id", "name", "description", "movement_type", "equipment")):
            out.append(f"entry {i + 1}: a text field isn't text")
            continue
        label = repr(l["name"].strip() or l["id"])[:90]

        def bad(why):
            out.append(f"{label}: {why}")

        if not SAFE_ID.fullmatch(l["id"]) or l["id"] in ("constructor", "prototype"):
            bad("unusable id")
        if l["id"] in ids:
            bad("id used twice")
        ids.add(l["id"])
        if not norm_name(l["name"]):
            bad("needs a name")
        if length(l["name"]) > LIMITS["name"]:
            bad("name is too long")
        if length(l["description"]) > LIMITS["description"]:
            bad("description is too long")
        tags = l["tags"]
        if not (isinstance(tags, list) and tags and all(isinstance(t, str) and t for t in tags)
                and all(t == " ".join(t.split()).lower() and length(t) <= LIMITS["tag"] for t in tags)
                and len(set(tags)) == len(tags)):
            bad("check its tags")
            tags = []
        if l["movement_type"] not in ("compound", "isolated"):
            bad("unknown movement type")
        if l["equipment"] not in EQUIPMENT:
            bad("unknown equipment")
        if not (whole(l["single_side"], (0, 1)) and whole(l["support"], (0, 1))
                and all(whole(l[m], (0, 1, 2)) for m in MUSCLES)
                and whole(l["assisted"], (0, 1)) and whole(l["timed"], (0, 1))):
            bad("a number is out of range")
        if "retired" in l:
            if not whole(l["retired"], (1,)):
                bad("bad retired marker")
            continue
        if "strength" in tags and not any(l[m] == 1 for m in MUSCLES):
            bad("strength lifts need a primary muscle")
        key = norm_name(l["name"])
        if key in names:
            bad("two offered lifts have this name")
        names.add(key)
    known = {p["id"] for p in previous}
    for l in lifts:
        if isinstance(l, dict) and "retired" in l and isinstance(l.get("id"), str) and l["id"] not in known:
            out.append(f"{l.get('name')!r}: was never published, so it can't be sent as no longer offered")
    for p in previous:
        if p["id"] not in ids:
            out.append(f"{p['name']!r}: was published before and is missing from this file")
    return out


# ---------- comparing and writing ----------

def content(l):
    return json.dumps([sorted(l[f]) if f == "tags" else l[f] for f in FIELDS[1:]])


def differences(previous, lifts):
    before = {p["id"]: p for p in previous}
    diff = {"renamed": [], "changed": [], "added": [], "back": [], "retired": []}
    for l in lifts:
        p = before.get(l["id"])
        if p is None:
            if not l.get("retired"):
                diff["added"].append((None, l))
        elif l.get("retired") and not p.get("retired"):
            diff["retired"].append((p, l))
        elif p.get("retired") and not l.get("retired"):
            diff["back"].append((p, l))
        elif content(p) != content(l):
            diff["renamed" if p["name"] != l["name"] else "changed"].append((p, l))
    return diff


def shown(text):
    """Text from the file, safe to put on a terminal."""
    return "".join(c if unicodedata.category(c)[0] != "C" else "?" for c in text)


def describe(diff):
    lines = []
    if diff["renamed"]:
        lines.append(f"Renamed ({len(diff['renamed'])}) - clients' history moves with the new name:")
        lines += [f"  {shown(p['name'])}  ->  {shown(l['name'])}" for p, l in diff["renamed"]]
    for key, title in (("added", "New"), ("changed", "Changed"), ("back", "Offered again"),
                       ("retired", "No longer offered")):
        if not diff[key]:
            continue
        lines.append(f"{title} ({len(diff[key])}):")
        for p, l in diff[key]:
            what = ""
            if p is not None and key != "retired":
                what = ", ".join(f for f in FIELDS[1:] if (sorted(p[f]) != sorted(l[f]) if f == "tags" else p[f] != l[f]))
            old = f"{shown(p['name'])}  ->  " if p is not None and p["name"] != l["name"] else ""
            lines.append(f"  {old}{shown(l['name'])}" + (f"  [{what}]" if what else ""))
            if key != "retired":
                lines.append(f"      {shown(l['description'])}")
    return "\n".join(lines)


def encode(value):
    """JSON that can't end the script block, the list block or look like the app's own settings."""
    text = json.dumps(value, ensure_ascii=True, separators=(",", ":"))
    return text.replace("<", "\\u003c").replace("=", "\\u003d").replace("*/", "*\\/")


def block(rev, date, lifts):
    lines = [encode({k: l[k] for k in FIELDS + (["retired"] if "retired" in l else [])}) for l in lifts]
    return (f'{{"rev":{rev},"publishedAt":"{date}","lifts":[\n' + ",\n".join(lines) + "\n]}").encode("ascii")


def next_app_version(source, today):
    found = re.findall(rb'const APP_VERSION = "([^"]*)";', source)
    if len(found) != 1:
        raise Refused("Can't find the app version in iron-log.html.")
    old = found[0].decode()
    date, _, n = old.partition(".")
    new = f"{date}.{int(n or 0) + 1}" if date >= today else f"{today}.1"
    return source.replace(b'const APP_VERSION = "' + found[0] + b'";', f'const APP_VERSION = "{new}";'.encode())


# ---------- git, build, live page ----------

def git(root, *args, check=True):
    # certificate checking stays on even if the computer's git settings turn it off
    r = subprocess.run(["git", "-c", "http.sslVerify=true", *args], cwd=root,
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    if check and r.returncode:
        raise Refused(f"git {args[0]} failed:\n{r.stderr.strip()}")
    return r.stdout.strip()


def repo_state(root):
    """Returns the publish commits still waiting to be pushed, or refuses."""
    if git(root, "rev-parse", "--abbrev-ref", "HEAD") != "main":
        raise Refused("Switch to the main branch first.")
    if git(root, "status", "--porcelain", "--untracked-files=no"):
        raise Refused("There are uncommitted changes in the project. Commit or discard them first.")
    git(root, "fetch", "--quiet", "origin", "main")
    behind, ahead = map(int, git(root, "rev-list", "--left-right", "--count", "origin/main...HEAD").split())
    if behind:
        raise Refused("GitHub has changes this computer doesn't. Pull them first.")
    waiting = git(root, "log", "--format=%s", "origin/main..HEAD").splitlines() if ahead else []
    if any(not s.startswith(SUBJECT) for s in waiting):
        raise Refused("There are unpushed changes that aren't exercise-list publishes. Push or remove them first,\n"
                      "so publishing doesn't send them by accident.")
    return waiting


def run_checks(root):
    for script in ("tools/build.py", "tests/run_tests.py"):
        if subprocess.run([sys.executable, script], cwd=root).returncode:
            return False
    return True


def rebuild(root):
    subprocess.run([sys.executable, "tools/build.py"], cwd=root, check=True)


def check_live(rev, tries=30, pause=10):
    print(f"Waiting for the live page to show version {rev} (can take a few minutes)...")
    mark = f'const PUBLISHED = {{"rev":{rev},'.encode()
    for _ in range(tries):
        try:
            request = urllib.request.Request(f"{LIVE_URL}?t={int(time.time())}",
                                             headers={"User-Agent": "publish-check", "Cache-Control": "no-cache"})
            with urllib.request.urlopen(request, timeout=20) as response:
                if mark in response.read():
                    return True
        except OSError:
            pass
        time.sleep(pause)
    return False


def confirmed(question, yes):
    if yes:
        return True
    try:
        return input(question + " [y/N] ").strip().lower() in ("y", "yes")
    except EOFError:
        return False


def push(root, rev, live):
    r = subprocess.run(["git", "-c", "http.sslVerify=true", "push", "origin", "main"], cwd=root)
    if r.returncode:
        raise Refused("The push failed. The change is saved on this computer; run this again to send it.")
    if live(rev):
        print(f"Live. Clients get version {rev} the next time they open the app with signal.")
    else:
        print(f"Pushed, but the live page doesn't show version {rev} yet. Check the Pages build on GitHub.")


def publish(path, root=ROOT, check_only=False, yes=False, allow_large=False,
            checks=run_checks, live=check_live, today=None):
    root = pathlib.Path(root)
    target = root / "iron-log.html"
    original = target.read_bytes()
    a, b, current = read_block(original)
    rev, previous = current["rev"], current["lifts"]

    if not check_only:
        waiting = repo_state(root)
        if waiting:
            print(f"{len(waiting)} earlier publish still needs sending: version {rev}.")
            if confirmed("Send it now?", yes):
                push(root, rev, live)
                print("If you have a newer file than that one, run this again with it.")
                return 0
            raise Refused("Nothing sent.")

    data = read_file(path)
    lifts = data["lifts"]
    if data["baseRev"] != rev:
        raise Refused(f"This file was made from list version {data['baseRev']}, but the current one is {rev}.\n"
                      f"Open the trainer app with signal until it shows version {rev}, then send the file again.")
    problems = lift_problems(lifts, previous)
    if problems:
        raise Refused("The file can't be published:\n  " + "\n  ".join(shown(p) for p in problems[:30]))
    diff = differences(previous, lifts)
    if not any(diff.values()):
        print("Nothing to publish: the file matches the current list.")
        return 0
    print(f"File made {data['exportedAt']} (version {rev} -> {rev + 1})\n")
    print(describe(diff))
    print("\nPublished text is public and old versions stay in the project history.")

    existing = sum(len(diff[k]) for k in ("renamed", "changed", "back", "retired"))
    large = len(diff["retired"]) > 20 or existing * 4 >= len(previous)
    if large and not allow_large:
        if not check_only:
            raise Refused(f"This changes {existing} of {len(previous)} existing exercises. If that's intended, "
                          "add --allow-large.")
        print("This is a large change; publishing it needs --allow-large.")
    if check_only:
        return 0
    if not confirmed("\nPublish this to clients?", yes):
        print("Nothing changed.")
        return 1

    today = today or datetime.date.today().isoformat()
    order = {p["id"]: i for i, p in enumerate(previous)}
    lifts = sorted(lifts, key=lambda l: order.get(l["id"], len(order)))   # new ones at the end
    changed = next_app_version(original[:a] + block(rev + 1, today, lifts) + original[b:], today)
    done = False
    try:
        target.write_bytes(changed)
        if not checks(root):
            raise Refused("The tests failed, so nothing was published. The project is back as it was.")
        git(root, "add", "-u", "--", *COMMITTED)
        git(root, "commit", "--quiet", "-m", SUBJECT + str(rev + 1))
        done = True
    finally:
        if not done:
            target.write_bytes(original)
            rebuild(root)
            git(root, "reset", "--quiet", check=False)
    push(root, rev + 1, live)
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--yes", action="store_true")
    ap.add_argument("--allow-large", action="store_true")
    args = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(errors="replace")   # names in any language on a Windows console
    try:
        return publish(args.file, check_only=args.check, yes=args.yes, allow_large=args.allow_large)
    except Refused as e:
        print(e, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
