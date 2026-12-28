// Tests for "My name" and "My notes", the shared exercise box and the
// suggested weight.

// Log one workout directly: sets are "weightxreps", reps may be left off.
function history(w, id, date, sets, unit){
  const parse = s => { const [a, b] = s.split("x"); return { weight: a === "" ? null : Number(a), reps: b === undefined || b === "" ? null : Number(b) }; };
  state(w).sessions.push({ id:"h" + state(w).sessions.length, date, workoutId:null, workoutName:"W", unit:unit || "lb",
    createdAt:state(w).sessions.length + 1, entries:[{ slot:null, plannedLiftId:null, plannedName:"", liftId:id, name:id,
    sets:sets.split(" ").map(parse) }] });
}
// What the next workout would suggest for a lift.
const suggest = (w, id, unit) => { const s = w.suggestWeight(id, { date:"2026-12-26", unit:unit || "lb", editingSessionId:null }); return s ? s.value : null; };
const weights = w => qa(w, ".set-grid input[inputmode=decimal]").map(i => i.value);
const setFill = (w, change) => { state(w).settings.fill = w.normalizeFill(Object.assign({}, state(w).settings.fill, change)); w.saveSettings(); };

// ---------- suggested weight ----------
const CASES = [
  [["100x10 100x10 100x10"], "110"],
  [["100x10 110x10 120x10"], "130"],
  [["100x10 110x10 120x7"], "120"],
  [["100x10 100x10 100x7"], "100"],
  [["100x10 90x5 80x5"], "110"],
  [["90x10 80x10 80x5", "100x9 90x10 90x5"], "90"],
  [["85x11 70x10 70x5", "100x9 90x10 90x5"], "85"],
  [["100x7"], "90"],
  [["45x10"], "50"],
  [["49.5x10"], "54.5"],
  [["50x10"], "60"],
  [["5x6"], "5"],
  [["x10"], null],
  [["0x10"], null],
];
test("suggested weight follows the rules", async () => {
  const w = await open();
  const run = (sessions, want) => {
    state(w).sessions = [];
    sessions.forEach((s, i) => history(w, "deadlift", "2026-01-0" + (i + 1), s));
    eq(suggest(w, "deadlift"), want, sessions.join(" | "));
  };
  CASES.forEach(([sessions, want]) => run(sessions, want));
  run(["100x"], "100");                                  // no reps recorded
  run(["80x10", "100x7", "100x7"], "80");                // skips equal sessions
  run(["120x10", "100x7"], "90");                        // heavier ones too
  history(w, "deadlift", "2027-01-01", "300x10");        // later than the workout
  eq(suggest(w, "deadlift"), "90");
  setFill(w, { reps:5 }); run(["100x5"], "110");
  setFill(w, { reps:10, first:2 });
  run(["45x10 100x10"], "110");
  run(["45x10 100x7"], "90");
  run(["100x10"], "110");                                // fewer sets than "first"
  setFill(w, { first:1, on:0 }); run(["100x10"], null);
});
test("kg, lb and conversion between them", async () => {
  const w = await open();
  history(w, "deadlift", "2026-01-01", "24x10", "kg");
  eq(suggest(w, "deadlift", "kg"), "26.5");
  state(w).sessions = []; history(w, "deadlift", "2026-01-01", "25x10", "kg");
  eq(suggest(w, "deadlift", "kg"), "30");
  eq(suggest(w, "deadlift", "lb"), "65");               // 55.1 lb + 10, to the nearest 5
  state(w).sessions = [];
  history(w, "deadlift", "2026-01-01", "100x10", "lb");  // 45.36 kg
  history(w, "deadlift", "2026-01-02", "45.5x7", "kg");  // the same weight, not "lower"
  eq(suggest(w, "deadlift", "kg"), "40.5");
});
test("timed, assisted, bodyweight, mobility and removed exercises", async () => {
  const w = await open();
  history(w, "farmers-carry", "2026-01-01", "50x20");
  eq(suggest(w, "farmers-carry"), "60");
  state(w).sessions = []; history(w, "farmers-carry", "2026-01-01", "50x19");
  eq(suggest(w, "farmers-carry"), "40");
  state(w).lifts.push(Object.assign({}, w.liftById("pull-up"), { id:"ap", name:"Assisted Pull-Up", assisted:1 }));
  const assisted = (sessions, want) => {
    state(w).sessions = [];
    sessions.forEach((s, i) => history(w, "ap", "2026-01-0" + (i + 1), s));
    eq(suggest(w, "ap"), want, "assisted " + sessions.join(" | "));
  };
  assisted(["60x10"], "50");
  assisted(["60x7"], "70");
  assisted(["80x10", "60x7"], "80");
  assisted(["60x10 50x10 40x7"], "40");
  assisted(["5x10"], "5");
  history(w, "cat-cow", "2026-01-01", "10x10");
  eq(suggest(w, "cat-cow"), null, "mobility");
  history(w, "gone", "2026-01-01", "50x10");
  eq(suggest(w, "gone"), "60", "removed lift still works");
});
test("a suggestion is only saved when reps are entered", async () => {
  const w = await open();
  history(w, "deadlift", "2026-01-01", "50x10");
  const before = state(w).sessions.length;
  freestyle(w, ["deadlift"]);
  eq(weights(w), ["60"]);
  ok(q(w, ".set-grid input.sug") && text(w).includes("Suggested 60 lb"), "marked");
  ok(q(w, ".set-grid input.sug").getAttribute("aria-label").includes("suggested"));
  w.finishSession();
  eq(state(w).sessions.length, before, "untouched suggestion recorded");
  w.asked.length = 0; w.removeEntry(0); eq(w.asked, [], "no delete question");
  w.startAddToSession(); w.pickLift("deadlift");
  type(w, qa(w, ".set-grid input[inputmode=numeric]")[0], "8");
  w.finishSession();
  eq([w.asked, state(w).sessions.at(-1).entries[0].sets], [[], [{weight:60, reps:8}]]);
});
test("typing over or clearing a suggestion makes it their own", async () => {
  let w = await open();
  history(w, "deadlift", "2026-01-01", "50x10"); w.eval("persist(K_SESSIONS, state.sessions)");
  freestyle(w, ["deadlift"]);
  const box = () => qa(w, ".set-grid input[inputmode=decimal]")[0];
  box().focus(); await sleep(30);
  eq([box().selectionStart, box().selectionEnd], [0, 2], "selected");
  type(w, box(), "");
  ok(w.document.activeElement === box() && !box().classList.contains("sug") && !q(w, "[id^=sug_]"));
  w.addSet(0);
  w.setDraftDate("2026-02-01");
  eq([weights(w), state(w).draft.entries[0].sets.length], [["", ""], 2], "cleared stays cleared, rows stay");
  type(w, qa(w, ".set-grid input[inputmode=numeric]")[0], "8"); w.asked.length = 0; w.confirmAnswer = false;
  w.finishSession();
  ok(w.asked[0].includes("no weight"), "bodyweight is asked about");
});
test("a suggestion survives reopening and follows the date", async () => {
  let w = await open();
  history(w, "deadlift", "2026-01-01", "50x10"); history(w, "deadlift", "2026-03-01", "80x10");
  w.eval("persist(K_SESSIONS, state.sessions)");
  freestyle(w, ["deadlift"]);
  eq(weights(w), ["90"]);
  w = await reload(); w.resumeSession();
  eq([weights(w), q(w, ".set-grid input").classList.contains("sug")], [["90"], true]);
  w.setDraftDate("2026-02-01");
  eq(weights(w), ["60"]);
  w.setDraftDate("2025-12-01");
  eq(weights(w), [""]);
});
test("warm-up rows stay empty, and editing a past workout never fills", async () => {
  const w = await open();
  setFill(w, { first:3 });
  history(w, "deadlift", "2026-01-01", "45x10 95x10 135x10");
  freestyle(w, ["deadlift"]);
  eq(weights(w), ["", "", "145"]);
  type(w, qa(w, ".set-grid input[inputmode=numeric]")[0], "10");
  w.confirmAnswer = false; w.finishSession();
  ok(w.asked.some(m => m.includes("Suggested set has no reps")), "warns");
  w.confirmAnswer = true; state(w).draft = null;
  w.editSession("h0"); w.startAddToSession(); w.pickLift("deadlift");
  eq(state(w).draft.entries.at(-1).sets.filter(s => s.sug), []);
});
test("swapping a lift suggests for the new one and keeps what was done", async () => {
  const w = await open();
  history(w, "deadlift", "2026-01-01", "50x10"); history(w, "back-squat", "2026-01-01", "100x10");
  freestyle(w, ["deadlift"]);
  w.startSwap(0); w.pickLift("back-squat");
  eq(weights(w), ["110"]);
  type(w, qa(w, ".set-grid input[inputmode=numeric]")[0], "5");
  w.startSwap(0); w.pickLift("deadlift");
  eq(j(w, "state.draft.entries.map(e => [e.liftId, e.sets[0].weight, e.sets[0].sug || ''])"),
    [["back-squat", "", "110"], ["deadlift", "", "60"]]);
});
test("starting over a discarded past edit uses today's unit and suggestions", async () => {
  const w = await open();
  history(w, "deadlift", "2026-01-01", "100x10", "kg");
  w.eval("persist(K_SESSIONS, state.sessions)");
  w.useStarter(2); state(w).workoutDraft.items = [{ liftId:"deadlift", name:"Deadlift" }]; w.saveWorkoutForm();
  w.editSession("h0");
  w.startSession(state(w).workouts[0].id);
  eq([state(w).draft.unit, weights(w)], ["lb", ["230"]]);
});
test("suggestion settings are checked, saved and restored", async () => {
  let w = await open();
  w.go("settings");
  type(w, q(w, "#fill_reps"), "6"); type(w, q(w, "#fill_small"), "2,5");
  type(w, q(w, "#fill_secs"), "0"); type(w, q(w, "#fill_first"), "1.5"); type(w, q(w, "#fill_big"), "abc");
  w = await reload();
  const f = () => { const x = state(w).settings.fill; return [x.reps, x.lb.small, x.secs, x.first, x.lb.big, x.kg.small]; };
  eq(f(), [6, 2.5, 20, 1, 10, 2.5]);
  const b = j(w, "buildBackup()");
  for(const mode of ["merge", "replace"]){
    w = await open(); w.handleBackupText(JSON.stringify(b)); w.applyRestore(mode); eq(f()[0], 6, mode);
  }
  const old = JSON.parse(JSON.stringify(b)); delete old.settings.fill;
  w.handleBackupText(JSON.stringify(old)); w.applyRestore("replace"); eq(f()[0], 6, "an old backup leaves them");
  old.settings.fill = { reps:"<img src=x>", lb:5, first:-3, on:"no" };
  w.handleBackupText(JSON.stringify(old)); w.applyRestore("replace");
  eq(f(), [10, 5, 20, 1, 10, 2.5]);
  w.go("settings"); w.setFillOn(false);
  ok(!q(w, "#fill_reps"));
});

// ---------- the exercise box ----------
const infoIn = (w, sel) => { const b = q(w, sel + " .info-btn"); ok(b, "no info button in " + sel); return b; };
test("every exercise box has a working description button", async () => {
  const w = await open();
  const check = (where, sel) => {
    const page = state(w).page;
    infoIn(w, sel).click();
    ok(q(w, ".info-modal"), where + " did not open");
    eq(state(w).page, page, where + " navigated");
    w.closeModal(); ok(!q(w, ".info-modal"));
  };
  w.go("search", { searchQuery:"plank" }); check("search", ".lift-row");
  w.go("generate"); w.generateWorkout(); check("generator", ".result-row");
  if(BUILD === "full"){ w.go("stations"); w.generateStationWorkout(); check("stations", ".result-row"); }
  w.useStarter(0); check("builder", ".result-row");
  w.startWorkoutPicker("workout-add", null); check("picker", "#picker-results .lift-row");
  w.openLiftForm({ prefill:"Plank" }); check("already in your list", "#dup-hint .lift-row");
  freestyle(w, ["plank"]); check("logging", ".entry-card");
  type(w, qa(w, ".set-grid input[inputmode=numeric]")[0], "30"); w.finishSession(); check("history by date", ".session-detail");
  state(w).historyView = "lift"; w.go("history"); check("history by lift", ".lift-row");
  w.openLiftHistory("plank"); check("one lift", "main");
  eq(errors, []);
});
test("the popup leaves a half-filled form and the search text alone", async () => {
  const w = await open();
  w.openLiftForm({}); type(w, q(w, "#f_name"), "Plank"); q(w, "#f_desc").value = "half typed";
  const field = q(w, "#f_desc");
  infoIn(w, "#dup-hint").click();
  q(w, ".info-modal").click();                         // backdrop
  infoIn(w, "#dup-hint").click(); w.history.back();    // phone Back
  await until(() => !q(w, ".info-modal"), "closed by Back");
  ok(q(w, "#f_desc") === field && field.value === "half typed", "form redrawn");
  eq(state(w).page, "edit");
});
test("a removed exercise keeps its stored name and has no button", async () => {
  const w = await open();
  w.eval("state.workoutDraft = { id:null, name:'x', items:[{ liftId:'gone', name:'<b>Old</b>' }] }"); w.go("workoutEdit");
  ok(text(w).includes("<b>Old</b>") && !q(w, ".result-row b") && !q(w, ".result-row .info-btn"));
});

// ---------- My name and My notes ----------
function nickname(w, id, name, notes){
  w.openLiftForm({ id });
  q(w, "#f_nick").value = name; q(w, "#f_notes").value = notes || "";
  w.saveMine(id);
}
clientTest("My name shows everywhere, is found by either name and never leaves as the name", async () => {
  let w = await open();
  nickname(w, "romanian-deadlift", "Stiff Legs", "slow on the way down\nchest up");
  w = await reload();
  const id = "romanian-deadlift";
  eq([w.liftById(id).nick, w.liftById(id).name, w.liftById(id).myNotes], ["Stiff Legs", "Romanian Deadlift", "slow on the way down\nchest up"]);
  for(const q2 of ["stiff", "romanian dead"]){
    w.go("search", { searchQuery:q2 });
    ok(qa(w, ".lift-row .name").some(e => e.textContent === "Stiff Legs"), "search " + q2);
    state(w).picker = { mode:"workout-add", query:q2, muscle:"" };
    ok(w.pickerMatches().some(l => l.id === id), "picker " + q2);
  }
  ok(q(w, ".their-name").textContent === "Romanian Deadlift");
  w.openModal(id);
  ok(q(w, ".info-modal").textContent.includes("chest up") && q(w, ".info-modal").textContent.includes("Romanian Deadlift"));
  w.closeModal();
  w.eval("state.workouts = [{ id:'w1', name:'W', items:[{ liftId:'romanian-deadlift', name:'Romanian Deadlift' }] }]");
  w.startSession("w1");
  eq(state(w).draft.entries[0].name, "Romanian Deadlift");
  state(w).draft = null;
  freestyle(w, [id]);
  eq(state(w).draft.entries[0].name, "Romanian Deadlift");
  type(w, qa(w, ".set-grid input[inputmode=numeric]")[0], "8"); w.confirmAnswer = false; w.finishSession();
  ok(w.asked.at(-1).includes("Stiff Legs"), "confirm uses it");
  w.confirmAnswer = true; w.finishSession();
  const shared = w.logText(state(w).sessions);
  ok(shared.includes("Romanian Deadlift") && !/Stiff|chest up/.test(shared));
  w.setLiftActive(id, false);
  state(w).picker = { mode:"workout-add", query:"stiff", muscle:"" };
  ok(w.pickerResultsHTML().includes("Excluded lifts are hidden"));
  w.openLiftForm({ prefill:"Stiff Legs" });
  ok(q(w, "#dup-hint").textContent.includes("Stiff Legs"));
  q(w, "#prim_hamstrings").checked = true;
  const n = state(w).lifts.length; w.saveLiftForm(); eq(state(w).lifts.length, n, "duplicate of a nickname");
});
clientTest("My name and notes survive updates and can be cleared", async () => {
  let w = await open();
  nickname(w, "plank", "Hold Still", "breathe");
  await publish(list => { Object.assign(lift(list, "plank"), { name:"Front Plank", description:"new cue" }); });
  w = await reload();
  const p = () => w.liftById("plank");
  eq([p().name, p().description, p().nick, p().myNotes], ["Front Plank", "new cue", "Hold Still", "breathe"]);
  ok(text(w).includes("Hold Still (Front Plank)"), "notice shows both");
  nickname(w, "plank", "", "");
  eq([p().nick, p().myNotes, w.shownName("plank")], [undefined, undefined, "Front Plank"]);
});
clientTest("hostile text in My name and notes is harmless", async () => {
  const w = await open();
  const bad = "<img src=x onerror=\"window.pwned=1\">')";
  nickname(w, "plank", bad, bad);
  for(const p of ["search", "history"]){ w.go(p); }
  w.go("search", { searchQuery:"img" }); w.openModal("plank"); w.closeModal(); w.openLiftForm({ id:"plank" });
  await sleep(50);
  ok(!w.pwned && !q(w, "#app img"));
});
clientTest("half-typed text survives Include and Back asks first", async () => {
  const w = await open();
  w.openLiftForm({ id:"plank" }); q(w, "#f_nick").value = "Half"; q(w, "#f_notes").value = "typed";
  tap(w, "Exclude from my workouts");
  eq([q(w, "#f_nick").value, q(w, "#f_notes").value, w.liftById("plank").active], ["Half", "typed", 0]);
  w.confirmAnswer = false; w.history.back(); await sleep(100);
  eq([state(w).page, w.asked.at(-1)], ["edit", "Discard your changes?"]);
});
clientTest("a backup carries My name, and junk in one is dropped", async () => {
  let w = await open();
  nickname(w, "plank", "Hold Still", "breathe");
  const b = j(w, "buildBackup()");
  for(const mode of ["merge", "replace"]){
    w = await open(); w.handleBackupText(JSON.stringify(b)); w.applyRestore(mode);
    eq([w.liftById("plank").nick, w.liftById("plank").myNotes], ["Hold Still", "breathe"], mode);
  }
  b.lifts.find(l => l.id === "plank").nick = { a:1 }; b.lifts.find(l => l.id === "plank").myNotes = 7;
  w = await open(); w.handleBackupText(JSON.stringify(b)); w.applyRestore("replace");
  eq([!!w.liftById("plank"), w.liftById("plank").nick, w.liftById("plank").myNotes], [true, undefined, undefined]);
});
clientTest("an upgrade keeps names and descriptions that say something", async () => {
  const lifts = await stored();
  lift(lifts, "deadlift").description = "my own cue";
  lift(lifts, "barbell-bench-press").name = "barbell  bench-press";
  lift(lifts, "push-up").name = "Unnamed Lift";
  lift(lifts, "plank").name = "!!!";
  lift(lifts, "back-squat").name = "BB Back Squat";
  const w = await open(() => { localStorage.setItem(P + "lifts", JSON.stringify(lifts)); noLibrary(); });
  eq(["deadlift","barbell-bench-press","push-up","plank","back-squat"].map(id => w.liftById(id).nick || ""),
    ["", "", "", "", "BB Back Squat"]);
  eq([w.liftById("deadlift").myNotes, w.liftById("deadlift").description !== "my own cue"], ["my own cue", true]);
});
clientTest("an upgrade that only renames is not reported as a change", async () => {
  const lifts = await stored();
  lift(lifts, "deadlift").name = "My Pull";
  await publish(list => { list.push(newLift("sled-push", "Sled Push")); });
  const w = await open(() => { localStorage.setItem(P + "lifts", JSON.stringify(lifts)); noLibrary(); });
  eq(j(w, "state.library.notice.changed"), []);
  // The old name also decided the flags; that is not news either.
  lift(lifts, "plank").name = "Front Bridge";
  lifts.forEach(l => { delete l.assisted; delete l.timed; });
  await publish(list => { list.push(newLift("sled-push", "Sled Push")); });
  const again = await open(() => { localStorage.setItem(P + "lifts", JSON.stringify(lifts)); noLibrary(); });
  eq([j(again, "state.library.notice.changed"), again.liftById("plank").timed], [[], 1]);
});
clientTest("combining keeps the client's name and description", async () => {
  let w = await open();
  const own = addOwn(w, "Deadlifts Heavy");
  w.eval("liftById('" + own.id + "').name = 'Deadlifts'; liftById('" + own.id + "').description = 'hips low'; saveLifts(state.lifts)");
  w.sameExercise(own.id, "deadlift");
  eq([w.liftById("deadlift").nick, w.liftById("deadlift").myNotes], ["Deadlifts", "hips low"]);
  // A name that is not nearly the same would hide the trainer's everywhere.
  const other = addOwn(w, "Sled Shove");
  w.sameExercise(other.id, "plank");
  eq(w.liftById("plank").nick, undefined);
});
clientTest("saving past a nickname suggestion is not asked about again", async () => {
  const w = await open();
  nickname(w, "romanian-deadlift", "Zercher Thing");
  ok(w.similarName("Zercher Thinge", "Zercher Thing"), "test needs a near match");
  addOwn(w, "Zercher Thinge");
  eq(w.candidatePairs().length, 0);
});
trainerTest("the trainer app never takes in a client's name or notes", async () => {
  const w = await open();
  const b = j(w, "buildBackup()");
  Object.assign(b.lifts.find(l => l.id === "plank"), { t:1, nick:"Secret", myNotes:"sore knee" });
  w.handleBackupText(JSON.stringify(b)); w.applyRestore("replace");
  ok(!localStorage.getItem(P + "lifts").match(/Secret|sore knee/));
});

test("leaving a settings box doesn't redraw the page", async () => {
  const w = await open();
  w.go("settings");
  const box = q(w, "#fill_reps"), next = q(w, "#fill_secs"), button = qa(w, "button").at(-1);
  for(const [typed, shown] of [["7", "7"], ["0", "7"]]){
    type(w, box, typed); box.dispatchEvent(new w.Event("change", { bubbles:true }));
    eq(box.value, shown);
    ok(box.isConnected && next.isConnected && button.isConnected, "redrawn");
  }
});
test("turning suggestions off clears them from the workout in progress", async () => {
  const w = await open();
  history(w, "deadlift", "2026-01-01", "50x10");
  freestyle(w, ["deadlift"]);
  w.go("settings"); w.setFillOn(false); w.resumeSession();
  eq([weights(w)[0], state(w).draft.entries[0].sets[0].sug], ["", undefined]);
  ok(!localStorage.getItem(P + "draft").includes('"sug"'), "still saved");
});
test("a suggestion survives another copy's writes, and junk is dropped", async () => {
  let w = await open();
  history(w, "deadlift", "2026-01-01", "50x10"); w.eval("persist(K_SESSIONS, state.sessions)");
  freestyle(w, ["deadlift"]);
  w.resync();
  eq(weights(w)[0], "60");
  const d = JSON.parse(localStorage.getItem(P + "draft"));
  d.entries[0].sets = [{ weight:"", reps:"", sug:"<img src=x>" }, { weight:"", reps:"", sug:5 }, { weight:"40", reps:"", sug:"60" }];
  localStorage.setItem(P + "draft", JSON.stringify(d));
  w.resync();
  eq(state(w).draft.entries[0].sets.map(s => s.sug), [undefined, undefined, undefined]);
});
test("the popup's Close button leaves Back working", async () => {
  const w = await open();
  w.go("search", { searchQuery:"plank" });
  q(w, ".lift-row .info-btn").click(); tap(w, "Close");
  await sleep(100);
  ok(!q(w, ".info-modal"));
  w.history.back();
  await until(() => state(w).page === "home", "one Back goes home");
});
clientTest("combining warns before notes would be cut off", async () => {
  const w = await open();
  const own = addOwn(w, "Sled Shove");
  w.eval("liftById('" + own.id + "').description = 'd'.repeat(500); liftById('deadlift').myNotes = 'n'.repeat(1800); saveLifts(state.lifts)");
  w.confirmAnswer = false; w.sameExercise(own.id, "deadlift");
  ok(w.asked.at(-1).includes("cut off"));
  w.eval("liftById('deadlift').myNotes = 'short'"); w.sameExercise(own.id, "deadlift");
  ok(!w.asked.at(-1).includes("cut off"), "no warning when it fits");
});

test("a skipped warm-up row is remembered", async () => {
  let w = await open();
  setFill(w, { first:2 });
  history(w, "deadlift", "2026-01-01", "45x10 100x10 90x5");
  w.eval("persist(K_SESSIONS, state.sessions)");
  const reps = () => qa(w, ".set-grid input[inputmode=numeric]");
  const load = () => qa(w, ".set-grid input[inputmode=decimal]");
  // Leave the warm-up row empty.
  freestyle(w, ["deadlift"]);
  eq(weights(w), ["", "110", ""]);
  type(w, reps()[1], "10"); type(w, load()[2], "90"); type(w, reps()[2], "5");
  w.finishSession();
  eq(state(w).sessions.at(-1).entries[0].sets, [{weight:110, reps:10, row:1}, {weight:90, reps:5, row:2}]);
  w = await reload();
  freestyle(w, ["deadlift"]);
  eq(weights(w), ["", "120", ""], "judged on the set in row 2");
  // Editing that workout keeps the rows; a backup carries them.
  state(w).draft = null;
  const id = state(w).sessions.at(-1).id;
  w.editSession(id); w.finishSession();
  eq(state(w).sessions.at(-1).entries[0].sets.map(x => x.row), [1, 2]);
  const b = j(w, "buildBackup()");
  w = await open(); w.handleBackupText(JSON.stringify(b)); w.applyRestore("replace");
  eq(state(w).sessions.at(-1).entries[0].sets.map(x => x.row), [1, 2], "restored");
});
test("removing the warm-up row counts as skipping it", async () => {
  let w = await open();
  setFill(w, { first:2 });
  history(w, "deadlift", "2026-01-01", "45x10 100x10");
  w.eval("persist(K_SESSIONS, state.sessions)");
  freestyle(w, ["deadlift"]);
  w.removeSet(0, 0);
  w = await reload(); w.resumeSession();
  type(w, qa(w, ".set-grid input[inputmode=numeric]")[0], "10"); w.finishSession();
  eq(state(w).sessions.at(-1).entries[0].sets, [{weight:110, reps:10, row:1}]);
});
test("ordinary sets are stored without a row, and a junk row is dropped", async () => {
  let w = await open();
  history(w, "deadlift", "2026-01-01", "50x10");
  state(w).sessions[0].entries[0].sets[0].row = "<b>";
  w.eval("persist(K_SESSIONS, state.sessions)");
  w = await reload();
  eq(state(w).sessions[0].entries[0].sets, [{weight:50, reps:10}]);
  freestyle(w, ["deadlift"]);
  type(w, qa(w, ".set-grid input[inputmode=numeric]")[0], "10"); w.finishSession();
  eq(state(w).sessions.at(-1).entries[0].sets, [{weight:60, reps:10}]);
});

test("a swap or an added set keeps the skipped warm-up row", async () => {
  const w = await open();
  setFill(w, { first:2 });
  history(w, "deadlift", "2026-01-01", "45x10 100x10 90x5");
  const reps = i => qa(w, ".set-grid input[inputmode=numeric]")[i];
  const load = i => qa(w, ".set-grid input[inputmode=decimal]")[i];
  freestyle(w, ["deadlift"]);
  type(w, reps(1), "10"); type(w, load(2), "90"); type(w, reps(2), "5");
  w.startSwap(0); w.pickLift("back-squat");
  w.finishSession();
  eq(state(w).sessions.at(-1).entries[0].sets, [{weight:110, reps:10, row:1}, {weight:90, reps:5, row:2}]);
  freestyle(w, ["deadlift"]);
  eq(weights(w), ["", "120", ""]);
  w.removeSet(0, 0); w.addSet(0);
  for(let i = 0; i < 3; i++) type(w, reps(i), "10");
  w.finishSession();
  eq(state(w).sessions.at(-1).entries[0].sets.map(x => x.row), [1, 2, 3]);
});

test("a swap with no skipped row stores no rows", async () => {
  const w = await open();
  freestyle(w, ["deadlift"]);
  for(let i = 0; i < 3; i++) type(w, qa(w, ".set-grid input[inputmode=numeric]")[i], "8");
  w.startSwap(0); w.pickLift("back-squat");
  w.removeSet(0, 0); w.finishSession();
  eq(state(w).sessions.at(-1).entries[0].sets, [{weight:null, reps:8}, {weight:null, reps:8}]);
});

// ---------- Assisted and Timed ----------
const flagsOf = l => [l.assisted, l.timed];
const oldKey = (w, l) => JSON.stringify([l.name, l.description, l.tags.slice().sort(), l.movement_type, l.equipment, l.single_side, l.support]
  .concat(w.eval("MUSCLES").map(m => l[m])));
test("flags are filled from the name only where missing", async () => {
  const w = await open();
  const got = l => flagsOf(w.normalizeLift(Object.assign({ id:"x" }, l)));
  eq(got({ name:"Assisted Chin-Up" }), [1, 0]);
  eq(got({ name:"Wall Sit Hold" }), [0, 1]);
  eq(got({ name:"Plank", timed:0 }), [0, 0], "an unticked box stays");
  eq(got({ name:"Wall Sit", timed:1 }), [0, 1], "a ticked box stays");
  eq(got({ name:"Plank", assisted:"1", timed:5 }), [0, 1], "junk is replaced");
});
test("adding the flags moved no stored hash", async () => {
  const w = await open();
  for(const l of state(w).lifts) eq(w.contentKey(l), oldKey(w, l), l.name);
  const p = Object.assign({}, w.liftById("plank"), { timed:0 });
  ok(w.contentKey(p) !== oldKey(w, p), "going against the name is a difference");
});
test("best set for assisted is the least help", async () => {
  const w = await open();
  const best = (sets, assisted) => { const b = w.bestSet(sets, assisted); return [b.weight, b.reps]; };
  const s = (weight, reps, unit) => ({ weight, reps, unit:unit || "lb" });
  eq(best([s(80, 10), s(60, 8), s(60, 9)], true), [60, 9]);
  eq(best([s(60, 8), s(0, 3)], true), [0, 3], "a typed 0 is no help");
  eq(best([s(60, 8), s(null, 12), s(10, null), s(5, 0)], true), [60, 8], "incomplete sets don't win");
  eq(best([s(null, 12), s(null, null)], true), [null, 12]);
  eq(best([s(60, 8), s(20, 8, "kg")], true), [20, 8], "44 lb of help beats 60");
  eq(best([s(80, 10), s(100, 2)], false), [100, 2], "ordinary lifts as before");
});
test("suggestions follow the box, not the name", async () => {
  const w = await open();
  const add = (id, name, more) => state(w).lifts.push(Object.assign({}, w.liftById("pull-up"), { id, name }, more));
  add("h", "Machine Helper", { assisted:1 }); add("n", "Assisted Pull-Up Negative", { assisted:0 }); add("sit", "Wall Sit", { timed:1 });
  history(w, "h", "2026-01-01", "60x10"); history(w, "n", "2026-01-01", "60x10"); history(w, "sit", "2026-01-01", "50x20");
  eq([suggest(w, "h"), suggest(w, "n"), suggest(w, "sit")], ["50", "70", "60"]);
  add("both", "Helped Hang", { assisted:1, timed:1 }); history(w, "both", "2026-01-01", "60x20");
  eq(suggest(w, "both"), "50");
});
test("timed exercises say seconds", async () => {
  const w = await open();
  history(w, "plank", "2026-01-01", "x45"); history(w, "deadlift", "2026-01-01", "100x5");
  freestyle(w, ["plank", "deadlift"]);
  const t = text(w);
  ok(t.includes("Seconds") && t.includes("45 s"), "heading and Last");
  ok(t.includes("5") && !t.includes("\u00d7 5 s"), "others unchanged");
  ok(q(w, "[aria-label='Seconds, set 1']") && q(w, "[aria-label='Reps, set 1']"));
  w.go("history", { historyView:"lift" });
  ok(text(w).includes("Best BW \u00d7 45 s"), "By Lift");
  w.openLiftHistory("plank");
  ok(text(w).includes("45 s"), "history");
  ok(w.sessionText(state(w).sessions[0]).includes("x 45 s"), "shared");
});
test("By Lift shows the assisted best", async () => {
  const w = await open();
  w.liftById("pull-up").assisted = 1;   // the test list has no assisted exercise
  history(w, "pull-up", "2026-01-01", "80x10"); history(w, "pull-up", "2026-01-02", "60x8");
  w.go("history", { historyView:"lift" });
  ok(text(w).includes("Best 60 \u00d7 8"), text(w).slice(0, 300));
  w.openLiftHistory("pull-up");
  ok(q(w, ".station-card").textContent.includes("60 \u00d7 8"));
});
test("the form ticks, saves and keeps the boxes", async () => {
  const w = await open();
  const box = f => q(w, "#f_" + f);
  w.openLiftForm({ prefill:"Wall" });
  eq([box("timed").checked, box("assisted").checked], [false, false]);
  type(w, q(w, "#f_name"), "Wall Hold");
  eq(box("timed").checked, true, "follows the name");
  box("assisted").click(); type(w, q(w, "#f_name"), "Wall Holds");
  eq(box("assisted").checked, true, "a touched box stays");
  q(w, "#prim_quads").checked = true; w.saveLiftForm();
  const own = () => state(w).lifts.find(l => l.name === "Wall Holds");
  eq(flagsOf(own()), [1, 1]);
  w.openLiftForm({ id:own().id });
  type(w, q(w, "#f_name"), "Wall Sit");
  eq(box("timed").checked, true, "renaming changes nothing");
  w.saveLiftForm();
  eq(flagsOf(state(w).lifts.find(l => l.name === "Wall Sit")), [1, 1]);
});
trainerTest("a phone from before the flags shows no conflict and no change", async () => {
  // A stored list as the previous version left it: no flags, hashes by the old formula.
  let w = await open();
  const list = j(w, "state.lifts").map(l => { delete l.assisted; delete l.timed; return l; });
  const hash = l => w.strHash(oldKey(w, l) + 1);
  const base = {}; list.forEach(l => { base[l.id] = hash(l); });
  const exported = Object.assign({}, base);
  list.find(l => l.id === "plank").description = "my unsent cue";
  const lib = Object.assign(j(w, "state.library"), { rev:2, base, exported, conflicts:[] });
  w = await open(() => {
    localStorage.setItem(P + "lifts", JSON.stringify(list));
    localStorage.setItem(P + "library", JSON.stringify(lib));
  });
  eq(state(w).library.conflicts, []);
  eq(flagsOf(w.liftById("plank")), [0, 1]);
  const diff = w.publishDiff(w.publishList());
  eq([diff.changed.map(l => l.id), diff.added.length, diff.retired.length], [["plank"], 0, 0]);
});
clientTest("ticking a box reaches clients and is shown to them", async () => {
  let w = await open();
  await publish(list => { list.rev = 3; lift(list, "deadlift").timed = 1; });
  w = await reload();
  eq(w.liftById("deadlift").timed, 1);
  ok(text(w).includes("Changed:"), "they are told");
  w.openLiftForm({ id:"deadlift" });
  ok(text(w).includes("Timed: seconds, not reps") && !q(w, "#f_timed"), "read only");
});

// ---------- matching uploaded exercises ----------
// A file like the sheet converter's: its own exercises, history and a saved workout.
function sheetFile(names, date){
  const id = n => "ximp-" + n.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const own = n => ({ id:id(n), name:n, description:"", tags:["strength"], movement_type:"isolated", single_side:0,
    equipment:"machine", support:0, active:1, quads:1 });
  const day = date || "2026-01-05";
  return { app:"iron-log", backupVersion:1, schemaVersion:2, build:"client", settings:{ unit:"lb" }, library:{ seedRev:1 },
    lifts:names.map(own), presets:[],
    workouts:[{ id:"imp-day-1", name:"Day 1", items:names.map(n => ({ liftId:id(n), name:n })) }],
    sessions:[{ id:"imp-day-1-" + day, date:day, workoutId:"imp-day-1", workoutName:"Day 1", unit:"lb", createdAt:5,
      entries:names.map((n, i) => ({ slot:i, plannedLiftId:id(n), plannedName:n, liftId:id(n), name:n,
        sets:[{ weight:100, reps:8 }] })) }] };
}
const used = w => j(w, "[state.sessions.flatMap(s => s.entries.flatMap(e => [e.liftId, e.plannedLiftId])), state.workouts.flatMap(x => x.items.map(i => i.liftId))]");
test("an upload asks about what matches nothing, suggests, and combines", async () => {
  const w = await open();
  restore(w, sheetFile(["Superset Squats"]), "merge");
  eq(state(w).page, "matches");
  eq(w.likelyMatches(w.liftById("ximp-superset-squats"))[0].id, "back-squat");
  w.confirmAnswer = false; tap(w, "Same exercise");
  eq([state(w).page, !!w.liftById("ximp-superset-squats")], ["matches", true], "cancel changes nothing");
  w.confirmAnswer = true; tap(w, "Same exercise");
  eq([state(w).page, !!w.liftById("ximp-superset-squats")], ["home", false]);
  eq(used(w), [["back-squat", "back-squat"], ["back-squat"]]);
  eq(state(w).library.same, { "ximp-superset-squats":"back-squat" });
});
test("a combined exercise is remembered for later files and reloads", async () => {
  let w = await open();
  restore(w, sheetFile(["Zz Thing"]), "merge");
  tap(w, "Search all exercises");
  eq(state(w).page, "picker");
  w.pickLift("plank");
  eq(state(w).page, "home");
  w = await reload();
  restore(w, sheetFile(["Zz Thing"]), "merge");
  restore(w, sheetFile(["Zz Thing"], "2026-01-12"), "merge");
  eq([state(w).page, !!w.liftById("ximp-zz-thing"), state(w).sessions.length], ["home", false, 2]);
  ok(used(w).flat().every(id => id === "plank"));
  const b = backupOf(w);
  w = await open(); restore(w, b, "replace");
  restore(w, sheetFile(["Zz Thing"], "2026-01-19"), "merge");
  eq([state(w).page, !!w.liftById("ximp-zz-thing")], ["home", false], "through a backup");
});
test("keep, keep all and decide later", async () => {
  let w = await open();
  restore(w, sheetFile(["Aa Thing", "Bb Thing"]), "merge");
  tap(w, "Decide later");
  eq(state(w).page, "matches");
  tap(w, "Keep as its own");
  eq(state(w).page, "home");
  w = await reload();
  ok(text(w).includes("Check 1 exercise"), "still waiting");
  tap(w, "Check 1 exercise"); tap(w, "Keep as its own");
  restore(w, sheetFile(["Aa Thing", "Bb Thing"]), "merge");
  eq(state(w).page, "home", "answered ones are not asked again");
  restore(w, sheetFile(["Cc Thing", "Dd Thing"], "2026-02-02"), "merge");
  tap(w, "Keep all 2 as my own");
  eq([state(w).page, w.toReview().length], ["home", 0]);
});
test("nothing is asked when everything matches or the backup replaces", async () => {
  let w = await open();
  const file = sheetFile(["Aa Thing"]);
  restore(w, file, "replace");
  if(BUILD === "client") eq([state(w).page, w.toReview().length], ["home", 0]);
  w = await open();
  const same = sheetFile(["Aa Thing"]); same.lifts = []; same.sessions[0].entries = []; same.workouts = [];
  restore(w, same, "merge");
  eq(state(w).page, "home");
});
test("combining into an excluded exercise warns and leaves it excluded", async () => {
  const w = await open();
  w.setLiftActive("back-squat", false);
  restore(w, sheetFile(["Superset Squats"]), "merge");
  ok(text(w).includes("Excluded: workouts will leave it out"), "on the card");
  tap(w, "Same exercise");
  ok(w.asked.at(-1).includes("is excluded"), "in the question");
  eq(w.liftById("back-squat").active, 0);
});
test("combine from the exercise form, and a failed save changes nothing", async () => {
  const w = await open();
  const own = addOwn(w, "Zz Thing"); logOne(w, own.id);
  w.openLiftForm({ id:"deadlift" });
  ok(!text(w).includes("Combine with another"), "not on built-in ones");
  w.openLiftForm({ id:own.id });
  tap(w, "Combine with another exercise");
  const before = dump(w);
  const real = w.Storage.prototype.setItem;
  w.Storage.prototype.setItem = function(k, v){ if(k === P + "sessions") throw new Error("full"); return real.call(this, k, v); };
  w.pickLift("plank");
  w.Storage.prototype.setItem = real;
  eq(dump(w), before);
  w.pickLift("plank");
  eq([state(w).page, !!w.liftById(own.id), sessionIds(w)], ["search", false, ["plank"]]);
});
test("an uploaded name is only ever shown as text", async () => {
  const w = await open();
  restore(w, sheetFile(["<img src=x onerror=window.hacked=1> \"'"]), "merge");
  eq(state(w).page, "matches");
  tap(w, "Search all exercises");
  eq([w.hacked, qa(w, "main img").length], [undefined, 0]);
});
trainerTest("matching an upload never changes what would be published", async () => {
  const w = await open();
  const sent = () => j(w, "publishList()");
  const before = sent();
  restore(w, sheetFile(["Superset Squats"]), "merge");
  eq(sent(), before, "after the upload");
  tap(w, "Same exercise");
  eq(sent(), before, "after combining");
});
clientTest("combining an excluded exercise of your own excludes the target", async () => {
  const w = await open();
  const own = addOwn(w, "Zz Thing");
  w.setLiftActive(own.id, false);
  w.sameExercise(own.id, "plank");
  eq(w.liftById("plank").active, 0);
});
test("remembered matches follow chains, and a lost target or a revived exercise is left alone", async () => {
  const w = await open();
  restore(w, sheetFile(["Aa Thing", "Bb Thing"]), "merge");
  w.sameExercise("ximp-aa-thing", "ximp-bb-thing");
  w.sameExercise("ximp-bb-thing", "plank");
  eq(state(w).library.same, { "ximp-aa-thing":"plank", "ximp-bb-thing":"plank" });
  eq(w.flatSame({ a:"b", b:"c", x:"y", y:"x" }), { a:"c", b:"c", x:"y", y:"x" });
  eq(w.sameMap({ "a":"a", "b":5, "<i>":"plank", "c":"d" }), { c:"d" });
  // The target is gone: ask again rather than point history at nothing.
  const lib = state(w).library;
  lib.same = { "ximp-cc-thing":"nowhere" }; w.saveLifts(state(w).lifts);
  restore(w, sheetFile(["Cc Thing"], "2026-03-01"), "merge");
  ok(w.liftById("ximp-cc-thing") && used(w)[0].includes("ximp-cc-thing"));
  // The phone has that exercise again: its new data stays with it.
  state(w).library.same = { "ximp-cc-thing":"plank" };
  restore(w, sheetFile(["Cc Thing"], "2026-03-08"), "merge");
  eq(state(w).sessions.find(s => s.date === "2026-03-08").entries[0].liftId, "ximp-cc-thing");
});
test("a file's match never removes an exercise the file still has", async () => {
  const w = await open();
  const file = sheetFile(["Aa Thing"]);
  file.library.same = { "ximp-aa-thing":"plank" };
  restore(w, file, "merge");
  ok(w.liftById("ximp-aa-thing") && used(w)[0].includes("ximp-aa-thing"));
  eq(state(w).library.same, {});
});
test("combining refuses what it must and warns about seconds, assisted and exclusion", async () => {
  const w = await open();
  const own = addOwn(w, "Zz Thing");
  eq([w.sameExercise("plank", "deadlift"), w.sameExercise(own.id, own.id), w.sameExercise(own.id, "nope")], [false, false, false]);
  w.liftById("deadlift").retired = 1;
  eq(w.sameExercise(own.id, "deadlift"), false);
  delete w.liftById("deadlift").retired;
  w.confirmAnswer = false;
  const asked = id => { w.sameExercise(own.id, id); return w.asked.at(-1); };
  ok(asked("plank").includes("seconds") && !asked("plank").includes("assisted"));
  w.liftById("pull-up").assisted = 1;
  ok(asked("pull-up").includes("assisted"));
  ok(!asked("back-squat").includes("excluded"));
  w.liftById(own.id).active = 0;
  eq(asked("back-squat").includes("will be excluded"), BUILD === "client");
});
test("suggestions don't cross body parts, and the page says how many wait", async () => {
  const w = await open();
  restore(w, sheetFile(["Bicep Curls", "Leg Curl"]), "merge");
  const names = w.likelyMatches(w.liftById("ximp-bicep-curls")).map(l => l.name);
  ok(names.some(n => n.includes("Curl")) && !names.some(n => n.includes("Leg")), names.join(", "));
  ok(!w.likelyMatches(w.liftById("ximp-leg-curl")).some(l => l.name.includes("Bicep")));
  ok(text(w).includes("2 left to answer"));
  eq(qa(w, ".station-card").length, 1, "one at a time");
  tap(w, "Decide later");
  ok(text(w).includes("Leg Curl") && !text(w).includes("left to answer"), "the next one moves up");
});

test("an upload asks about your own exercises already on the phone", async () => {
  const w = await open();
  const file = sheetFile(["Aa Thing", "Bb Thing"]); file.build = BUILD;
  restore(w, file, "replace");
  eq(w.toReview().length, 0, "replacing asks nothing");
  restore(w, file, "merge");
  eq([state(w).page, w.toReview().length], ["matches", 2]);
  tap(w, "Keep as its own"); tap(w, "Keep as its own");
  restore(w, sheetFile(["Aa Thing", "Bb Thing"]), "merge");
  eq([state(w).page, w.toReview().length], ["home", 0], "kept ones are remembered");
});
test("the library can show only your own exercises", async () => {
  const w = await open();
  w.go("search");
  ok(!text(w).includes("of your own"), "no button with none of your own");
  addOwn(w, "Zz Thing");
  w.go("search");
  const shown = () => w.document.getElementById("search-results").textContent;
  ok(shown().includes("Plank"));
  tap(w, "1 of your own \u2014 show them");
  ok(shown().includes("Zz Thing") && !shown().includes("Plank"));
  tap(w, "Show all, not just my own");
  ok(shown().includes("Plank"));
});
test("a client's file does not ask about exercises it doesn't have", async () => {
  if(BUILD === "client") return;
  const w = await open();
  const own = addOwn(w, "Zz Private Thing"); logOne(w, own.id);
  w.eval("liftById('" + own.id + "').offered = 0");
  const file = sheetFile(["Aa Client Thing"]); file.build = "client";
  restore(w, file, "merge");
  eq(j(w, "toReview()"), ["ximp-aa-client-thing"]);
});
