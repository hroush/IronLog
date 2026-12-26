"""Tests for tools/import_sheet.py, with made-up data.  py tests/test_import.py"""
import datetime, pathlib, sys, tempfile, unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import import_sheet  # noqa: E402

SHEET = """day 9,back squat,,leg curl hold,,standing calf raises,
11\\11,100,10,50,30,,
1/6,110,8,,,200,
1/6,115,8,,,,0
,,,,,,
12/22,120,x,55,20,210,12
"""


class Import(unittest.TestCase):
    def convert(self, text=SHEET, **kw):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "a.csv"
            path.write_text(text, encoding="utf-8")
            return import_sheet.convert([path], today=datetime.date(2026, 12, 26), **kw)

    def test_dates_names_and_sets(self):
        backup, used, problems = self.convert()
        self.assertEqual([s["date"] for s in backup["sessions"]],
                         ["2025-11-11", "2026-01-06", "2026-01-06", "2026-12-22"])
        self.assertEqual(len({s["id"] for s in backup["sessions"]}), 4)
        self.assertEqual(used["back squat"]["id"], "back-squat")
        self.assertEqual(used["standing calf raises"]["id"], "standing-calf-raise")
        hold = used["leg curl hold"]
        self.assertEqual((hold["id"], hold["hamstrings"], backup["lifts"]), ("ximp-leg-curl-hold", 1, [hold]))
        first = backup["sessions"][0]["entries"]
        self.assertEqual([(e["liftId"], e["sets"]) for e in first],
                         [("back-squat", [{"weight": 100, "reps": 10}]),
                          ("ximp-leg-curl-hold", [{"weight": 50, "reps": 30}])])
        self.assertEqual(backup["sessions"][1]["entries"][1]["sets"], [{"weight": 200, "reps": None}])
        self.assertEqual([i["liftId"] for i in backup["workouts"][0]["items"]],
                         ["back-squat", "ximp-leg-curl-hold", "standing-calf-raise"])
        self.assertTrue(any("not a number" in p for p in problems))

    def test_same_sheet_gives_same_ids(self):
        ids = lambda: [s["id"] for s in self.convert()[0]["sessions"]]
        self.assertEqual(ids(), ids())

    def test_match_and_bad_input(self):
        used = self.convert(matches={"leg curl hold": "Seated Leg Curl"})[1]
        self.assertEqual(used["leg curl hold"]["id"], "seated-leg-curl")
        for text, kw in ((SHEET, {"matches": {"back squat": "Nope"}}), ("d,a,\nsoon,1,2\n", {}),
                         ("d,a,\n2/30,1,2\n", {})):
            with self.assertRaises(SystemExit):
                self.convert(text, **kw)


if __name__ == "__main__":
    unittest.main()
