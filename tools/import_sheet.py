"""Turns workout sheets (CSV) into a backup file that Iron Log can merge in.

    py tools/import_sheet.py day1.csv day2.csv ...
    py tools/import_sheet.py day4.csv --match "glute outer=Cable Glute Kickback"

One file per workout day. The first row is the workout's name followed by each
exercise name above its two columns (weight, reps or seconds). The cell beside a
name is empty or a rep range such as 8 - 15, which is not imported. A name with
no such cell has one column, of reps. Every other row is a date (month/day) and
those numbers, one first set per exercise.

Load the result in the app with Back Up & Share > Restore > MERGE, not Replace.
Importing again adds only new dates. It never changes a date already loaded, so
fix mistakes in the sheet before the first load.

--backup takes a backup saved from the app, so that exercises and workouts you
already have are used instead of being added a second time.
"""
import argparse, csv, datetime, json, math, pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
# Sheet wording that differs from the app's names.
ALIASES = {"back squat": "barbell back squat"}
MUSCLES = ["chest", "back", "shoulders", "biceps", "triceps", "forearms", "abs",
           "quads", "hamstrings", "glutes", "calves"]
# A guess for exercises the app doesn't have; it can be changed in the app.
GUESS = [("leg extension", "quads"), ("leg curl", "hamstrings"), ("glute", "glutes"),
         ("calf", "calves"), ("squat", "quads")]


def norm(name):
    words = re.sub(r"[^a-z0-9]+", " ", name.lower()).split()
    return " ".join(w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w for w in words)


def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "item"


def app_lifts(app=ROOT / "iron-log.html"):
    source = app.read_text(encoding="utf-8")
    start = source.index("const PUBLISHED = ", source.index("/*PUBLISHED-START*/")) + len("const PUBLISHED = ")
    return json.JSONDecoder().raw_decode(source[start:])[0]["lifts"]


def own_lift(name):
    lift = {"id": "ximp-" + slug(name), "name": " ".join(w.capitalize() for w in name.split()),
            "description": "", "tags": ["strength", "stability"] if "hold" in norm(name).split() else ["strength"],
            "movement_type": "isolated", "single_side": 0, "equipment": "machine", "support": 0, "active": 1}
    lift.update({m: 0 for m in MUSCLES})
    for words, muscle in GUESS:
        if words in norm(name):
            lift[muscle] = 1
            break
    return lift


def is_name(cell):
    """A header cell that names an exercise, not a blank or a rep range."""
    return bool(cell.strip()) and not re.fullmatch(
        r"\s*\d+\s*(-|\u2013|\u2014|to)\s*\d+\s*(reps?)?\s*", cell, re.I)


def number(text, where, problems):
    text = text.strip()
    unsure = re.fullmatch(r"([\d.,]*\d)\s*[+?]+", text)     # 20+ or 95?
    if unsure:
        problems.append(f"{where}: \"{text}\" read as {unsure.group(1)}")
        text = unsure.group(1)
    if re.fullmatch(r"\d{1,3}(,\d{3})+(\.\d+)?", text):
        text = text.replace(",", "")    # 1,080 is a thousand and eighty
    text = text.replace(",", ".")
    if not text:
        return None
    try:
        value = float(text)
        if not math.isfinite(value):
            raise ValueError
    except ValueError:
        problems.append(f"{where}: \"{text}\" is not a number, left out")
        return None
    return int(value) if value == int(value) else value


def read_sheet(path):
    """Returns (workout name, [(exercise, column, width)], [(row number, month, day, cells)], unread)."""
    with open(path, encoding="utf-8-sig", errors="replace", newline="") as f:
        rows = list(csv.reader(f))
    if not rows:
        sys.exit(f"{path} is empty.")
    head = rows[0]
    title = " ".join(head[0].split()).title() or pathlib.Path(path).stem
    odd = [c.strip() for c in head[1:] if is_name(c) and c.strip()[0].isdigit()]
    if odd:
        sys.exit(f"{path}: the first row has \"{odd[0]}\", which is neither an exercise name nor a "
                 "range like 8 - 15. Clear that cell or write it as a range.")
    columns = [(head[i].strip(), i, 2 if i + 1 < len(head) and not is_name(head[i + 1]) else 1)
               for i in range(1, len(head)) if is_name(head[i])]
    read = {column + k for _, column, width in columns for k in range(width)}
    dated, unread = [], []
    for n, cells in enumerate(rows[1:], 2):
        # A date typed ahead, with nothing done yet, must not decide the years.
        if not any(c.strip() for c in cells[1:]):
            continue
        if any(c.strip() for i, c in enumerate(cells) if i and i not in read):
            unread.append(n)
        m = re.fullmatch(r"\s*(\d{1,2})\s*[/\\-]\s*(\d{1,2})\s*", cells[0])
        if not m:
            sys.exit(f"{path} row {n}: \"{cells[0]}\" is not a month/day date.")
        dated.append((n, int(m.group(1)), int(m.group(2)), cells))
    return title, columns, dated, unread


def add_years(dated, today, path):
    """Rows are in order and end in the past year, so count back from the last."""
    out, year, later = [], today.year, (today.month, today.day)
    for n, month, day, cells in reversed(dated):
        back = (month, day) > later
        if back:
            year -= 1
        later = (month, day)
        try:
            date = datetime.date(year, month, day)
        except ValueError:
            sys.exit(f"{path} row {n}: {month}/{day}/{year} is not a real date.")
        # Nearly a year between neighbours means a row is out of order.
        if back and out and (out[-1][1] - date).days > 300:
            sys.exit(f"{path} row {out[-1][0]}: {out[-1][1].month}/{out[-1][1].day} is earlier than "
                     f"row {n} ({month}/{day}). Put the rows in date order.")
        out.append((n, date, cells))
    return out[::-1]


def convert(paths, matches=None, today=None, lifts=None, existing=None):
    today = today or datetime.date.today()
    lifts = app_lifts() if lifts is None else lifts
    by_name = {norm(l["name"]): l for l in lifts}
    matches = {norm(k): v for k, v in (matches or {}).items()}
    existing = existing or {}
    for l in existing.get("lifts", []):
        for name in (l.get("name"), l.get("nick")):
            if name:
                by_name.setdefault(norm(name), l)
    saved = {norm(w["name"]): w["id"] for w in existing.get("workouts", [])}
    new, sessions, workouts, problems, used = {}, [], [], [], {}

    def find(name):
        key = norm(name)
        if key in matches:
            found = by_name.get(norm(matches[key]))
            if not found:
                sys.exit(f"The app has no exercise called \"{matches[key]}\".")
        else:
            found = by_name.get(ALIASES.get(key, key))
        if not found:
            found = new.setdefault(key, own_lift(name))
        used[name] = found
        return found

    for path in paths:
        title, columns, dated, unread = read_sheet(path)
        day = slug(title)
        workout_id = saved.get(norm(title), "imp-" + day)
        if unread:
            problems.append(f"{title} rows {', '.join(map(str, unread))}: cells outside the named "
                            "columns, left out")
        if any(w["name"] == title for w in workouts):
            sys.exit(f"Two files are both called \"{title}\" in their first cell.")
        exercises = [(find(name), column, width) for name, column, width in columns]
        workouts.append({"id": workout_id, "name": title,
                         "items": [{"liftId": l["id"], "name": l["name"]} for l, _, _ in exercises]})
        recent, seen = {}, {}
        previous = None
        for row, date, cells in add_years(dated, today, path):
            where = f"{title} row {row} ({date.isoformat()})"
            if previous and (date - previous).days > 120:
                problems.append(f"{where}: {(date - previous).days} days after the row before; check the dates")
            previous = date
            entries = []
            for slot, (lift, column, width) in enumerate(exercises):
                pair = [cells[i] if i < len(cells) else "" for i in range(column, column + width)]
                if width == 1:
                    pair = ["", pair[0]]
                weight, reps = (number(v, f"{where} {lift['name']}", problems) for v in pair)
                if not weight and not reps:
                    continue
                if weight == 0 and lift.get("equipment") == "bodyweight":
                    weight = None               # how the app stores bodyweight
                if reps is None:
                    problems.append(f"{where} {lift['name']}: weight {weight} with no reps")
                if weight:
                    last = recent.setdefault(lift["id"], [])
                    usual = sorted(last)[len(last) // 2] if len(last) >= 3 else None
                    if usual and not 0.6 <= weight / usual <= 1.6:
                        problems.append(f"{where} {lift['name']}: {weight} lb, usually about {usual}")
                    recent[lift["id"]] = (last + [weight])[-5:]
                entries.append({"slot": slot, "plannedLiftId": lift["id"], "plannedName": lift["name"],
                                "liftId": lift["id"], "name": lift["name"],
                                "sets": [{"weight": weight, "reps": reps}]})
            if not entries:
                continue
            seen[date] = seen.get(date, 0) + 1
            suffix = "" if seen[date] == 1 else f"-{seen[date]}"
            noon = datetime.datetime(date.year, date.month, date.day, 12)
            sessions.append({"id": f"imp-{day}-{date.isoformat()}{suffix}", "date": date.isoformat(),
                             "workoutId": workout_id, "workoutName": title, "unit": "lb",
                             "createdAt": int(noon.timestamp() * 1000) + seen[date], "entries": entries})

    unused = set(matches) - {norm(name) for name in used}
    if unused:
        sys.exit(f"--match names \"{', '.join(sorted(unused))}\", which is not in any sheet.")

    backup = {"app": "iron-log", "backupVersion": 1, "schemaVersion": 2, "build": "client",
              "exportedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
              "settings": {"unit": "lb"}, "library": {"seedRev": 1},
              "lifts": list(new.values()), "workouts": workouts, "sessions": sessions, "presets": []}
    return backup, used, problems


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("files", nargs="+")
    ap.add_argument("--match", action="append", default=[], metavar="SHEET=APP",
                    help="use an app exercise for a name in the sheet")
    ap.add_argument("--out", help="where to write (default: next to the first sheet)")
    ap.add_argument("--backup", help="a backup saved from the app, to reuse its exercises and workouts")
    args = ap.parse_args()
    bad = [m for m in args.match if "=" not in m]
    if bad:
        ap.error("--match needs SHEET=APP")
    existing = json.loads(pathlib.Path(args.backup).read_text(encoding="utf-8-sig")) if args.backup else None
    backup, used, problems = convert(args.files, dict(m.split("=", 1) for m in args.match),
                                     existing=existing)
    if not backup["sessions"]:
        sys.exit("No workouts found.")
    days = "-".join(slug(w["name"]) for w in backup["workouts"])
    out = pathlib.Path(args.out) if args.out else \
        pathlib.Path(args.files[0]).resolve().parent / f"iron-log-backup-import-{days}-{datetime.date.today()}.txt"
    out.write_text(json.dumps(backup), encoding="utf-8")
    print("Exercises:")
    for name, lift in used.items():
        how = "added as your own" if lift in backup["lifts"] else "already in the app"
        print(f"  {name} -> {lift['name']} ({how})")
    dates = sorted(s["date"] for s in backup["sessions"])
    print(f"{len(backup['sessions'])} workouts, {dates[0]} to {dates[-1]}; saved workouts: "
          + ", ".join(w["name"] for w in backup["workouts"]))
    if problems:
        print(f"Worth checking ({len(problems)}; imported as written unless it says left out):")
        for p in problems:
            print("  " + p)
    if not args.backup:
        print("Without --backup, an exercise or workout you already made yourself is added a second time.")
    print(f"Written to {out}\nCheck the newest date above, then load it with Back Up & Share > Restore > MERGE."
          "\nREPLACE would delete what is on the phone and keep only these sheets.")


if __name__ == "__main__":
    main()
