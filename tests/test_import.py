"""Tests for tools/import_sheet.py, with made-up data.  py tests/test_import.py"""
import datetime, pathlib, sys, tempfile, unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import import_sheet  # noqa: E402

SHEET = """day 9,back squat,,leg curl sled hold,,standing calf raises,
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
        hold = used["leg curl sled hold"]
        self.assertEqual((hold["id"], hold["hamstrings"], backup["lifts"]), ("ximp-leg-curl-sled-hold", 1, [hold]))
        first = backup["sessions"][0]["entries"]
        self.assertEqual([(e["liftId"], e["sets"]) for e in first],
                         [("back-squat", [{"weight": 100, "reps": 10}]),
                          ("ximp-leg-curl-sled-hold", [{"weight": 50, "reps": 30}])])
        self.assertEqual(backup["sessions"][1]["entries"][1]["sets"], [{"weight": 200, "reps": None}])
        self.assertEqual([i["liftId"] for i in backup["workouts"][0]["items"]],
                         ["back-squat", "ximp-leg-curl-sled-hold", "standing-calf-raise"])
        self.assertTrue(any("not a number" in p for p in problems))

    def test_same_sheet_gives_same_ids(self):
        ids = lambda: [s["id"] for s in self.convert()[0]["sessions"]]
        self.assertEqual(ids(), ids())

    def test_match_and_bad_input(self):
        used = self.convert(matches={"leg curl sled hold": "Seated Leg Curl"})[1]
        self.assertEqual(used["leg curl sled hold"]["id"], "seated-leg-curl")
        for text, kw in ((SHEET, {"matches": {"back squat": "Nope"}}), ("d,a,\nsoon,1,2\n", {}),
                         ("d,a,\n2/30,1,2\n", {})):
            with self.assertRaises(SystemExit):
                self.convert(text, **kw)

    def test_rows_that_would_move_the_years(self):
        ahead = self.convert("d,a,\n12/15,100,10\n12/22,105,10\n12/29,,\n1/2,,\n")[0]
        self.assertEqual([s["date"] for s in ahead["sessions"]], ["2026-12-15", "2026-12-22"])
        with self.assertRaises(SystemExit):
            self.convert("d,a,\n1/9,1,2\n1/23,1,2\n1/16,1,2\n12/22,1,2\n")

    def test_numbers_and_unread_cells(self):
        backup, _, problems = self.convert('d,a,\n12/22,"1,080",10,95\n12/23,"12,5",nan\n')
        self.assertEqual([s["entries"][0]["sets"][0] for s in backup["sessions"]],
                         [{"weight": 1080, "reps": 10}, {"weight": 12.5, "reps": None}])
        self.assertTrue(any("outside the named columns" in p for p in problems))

    def test_reuses_what_the_phone_has(self):
        phone = {"lifts": [{"id": "x1", "name": "Leg Curl Sled Hold"}], "workouts": [{"id": "w1", "name": "day 9"}]}
        backup, used, _ = self.convert(existing=phone)
        self.assertEqual((used["leg curl sled hold"]["id"], backup["lifts"]), ("x1", []))
        self.assertEqual({s["workoutId"] for s in backup["sessions"]} | {backup["workouts"][0]["id"]}, {"w1"})

    def test_rep_ranges_and_reps_only_columns(self):
        backup, used, problems = self.convert(
            "day 8,back squat,8 - 15,pullups,arnold press,6 - 10 reps\n12/22,95?,20+,3,40,8\n")
        self.assertEqual(list(used), ["back squat", "pullups", "arnold press"])
        self.assertEqual([e["sets"][0] for e in backup["sessions"][0]["entries"]],
                         [{"weight": 95, "reps": 20}, {"weight": None, "reps": 3}, {"weight": 40, "reps": 8}])
        self.assertEqual(sum("read as" in p for p in problems), 2)
        self.assertEqual(list(self.convert("d,a,8\u201315,b,3 to 5\n12/22,1,2,3,4\n")[1]), ["a", "b"])
        with self.assertRaises(SystemExit):
            self.convert("d,a,8+\n12/22,1,2\n")

    def test_bodyweight_zero_and_last_column_of_reps(self):
        backup, _, problems = self.convert("d,tricep dip,,pullups\n12/22,0,4,3\n")
        self.assertEqual([e["sets"][0] for e in backup["sessions"][0]["entries"]],
                         [{"weight": None, "reps": 4}, {"weight": None, "reps": 3}])
        self.assertFalse(any("outside" in p for p in problems))


if __name__ == "__main__":
    unittest.main()
