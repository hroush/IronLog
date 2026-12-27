// Tests for Iron Log, run by run_tests.py. Each test loads the app in a fresh
// iframe with empty storage and drives it directly.
const BUILD = new URLSearchParams(location.search).get("build");
const ONLY = new URLSearchParams(location.search).get("only");
const P = BUILD === "client" ? "ironlogc_" : "ironlog_";
const OTHER = BUILD === "client" ? "full" : "client";
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const trainerTest = (name, fn) => { if(BUILD === "full") test(name, fn); };
const clientTest = (name, fn) => { if(BUILD === "client") test(name, fn); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

let frame = null, errors = [];
function load(src){
  return new Promise(resolve => {
    if(frame) frame.remove();
    frame = document.createElement("iframe");
    frame.style.cssText = "width:375px;height:667px;border:0";
    frame.onload = () => {
      const w = frame.contentWindow;
      w.addEventListener("error", e => errors.push(e.message));
      w.confirmAnswer = true; w.asked = [];
      w.confirm = msg => { w.asked.push(msg); return w.confirmAnswer; };
      resolve(w);
    };
    frame.src = src;
    document.body.appendChild(frame);
  });
}
async function open(setup){
  localStorage.clear();
  if(setup) setup();
  return load("/app/" + BUILD + ".html");
}
const reload = () => load("/app/" + BUILD + ".html");

function eq(a, b, what){
  if(JSON.stringify(a) !== JSON.stringify(b)) throw new Error((what || "") + " expected " + JSON.stringify(b) + " got " + JSON.stringify(a));
}
function ok(v, what){ if(!v) throw new Error(what || "expected true"); }
const q = (w, sel) => w.document.querySelector(sel);
const qa = (w, sel) => Array.from(w.document.querySelectorAll(sel));
const text = w => w.document.getElementById("app").textContent;
const state = w => w.eval("state");
const j = (w, code) => JSON.parse(w.eval("JSON.stringify(" + code + ")"));
const tap = (w, label) => {
  const el = qa(w, "button").find(b => b.textContent.trim() === label);
  ok(el, "no button " + label);
  el.click();
};
function type(w, el, value){ el.focus(); el.value = value; el.dispatchEvent(new w.Event("input", { bubbles:true })); }
async function until(fn, what){
  for(let i = 0; i < 100; i++){ if(fn()) return; await sleep(20); }
  throw new Error("timed out: " + what);
}
// Start a session holding these lifts.
function freestyle(w, ids){
  w.startSession(null);
  ids.forEach(id => { w.startAddToSession(); w.pickLift(id); });
}
function quota(w){
  const real = w.Storage.prototype.setItem;
  w.Storage.prototype.setItem = () => { throw new Error("quota"); };
  return () => { w.Storage.prototype.setItem = real; };
}

// ---------- baseline ----------
test("every page renders", async () => {
  const w = await open();
  for(const p of ["home","today","session","workouts","workoutEdit","picker","history","liftHistory","settings","backup","generate","stations","search","edit","presets","presetEdit","data"]){
    w.go(p);
    ok(!/\bundefined\b|\bNaN\b/.test(text(w)), p);
  }
  eq(errors, []);
});
test("data saved by the old version loads intact", async () => {
  const w = await open(() => {
    localStorage.setItem(P + "sessions", JSON.stringify([{id:"xabc", date:"2026-01-02", workoutId:null, workoutName:"Push", unit:"kg", createdAt:5,
      entries:[{slot:null, plannedLiftId:null, plannedName:"", liftId:"deadlift", name:"Deadlift", sets:[{weight:100, reps:5}]}]}]));
    localStorage.setItem(P + "workouts", JSON.stringify([{id:"xw", name:"Mine", items:[{liftId:"plank", name:"Plank"}]}]));
    localStorage.setItem(P + "schema", "2");
  });
  eq(state(w).sessions[0].entries[0].sets[0], {weight:100, reps:5});
  eq(state(w).workouts[0].id, "xw");
  eq(Object.keys(localStorage).filter(k => k.includes("bad_")), []);
});

// ---------- storage ----------
test("unreadable data is copied aside, never silently lost", async () => {
  for(const key of ["lifts","sessions","workouts","presets","settings","draft"]){
    const w = await open(() => localStorage.setItem(P + key, "{broken"));
    eq(localStorage.getItem(P + "bad_" + key), "{broken", key);
    ok(text(w).includes("couldn't be read"), "banner " + key);
  }
});
test("a second damaged copy locks the key instead of replacing it", async () => {
  const w = await open(() => { localStorage.setItem(P + "bad_sessions", "first"); localStorage.setItem(P + "sessions", "{second"); });
  eq(w.persist(P + "sessions", []), false);
  eq(localStorage.getItem(P + "sessions"), "{second");
  eq(localStorage.getItem(P + "bad_sessions"), "first");
});
test("one null lift does not swap the library for the built-in one", async () => {
  let w = await open();
  const lifts = JSON.parse(localStorage.getItem(P + "lifts"));
  lifts.push({id:"xown", name:"MINE", tags:["strength"], chest:1}, null);
  localStorage.setItem(P + "lifts", JSON.stringify(lifts));
  w = await reload();
  ok(state(w).lifts.some(l => l.name === "MINE"));
});
test("full storage at start-up keeps edits", async () => {
  const w = await open();
  w.eval("liftById('back-squat').name = 'MY SQUAT'; saveLifts(state.lifts); state.lifts = state.lifts.filter(l => l.id !== 'plank'); saveLifts(state.lifts)");
  const undo = quota(w);
  const lifts = w.loadLifts(); undo();
  eq(lifts.find(l => l.id === "back-squat").name, "MY SQUAT");
});
test("a failed save changes nothing", async () => {
  const w = await open();
  w.useStarter(0); w.saveWorkoutForm();
  const undo = quota(w);
  const before = [localStorage.getItem(P + "lifts"), j(w, "state.lifts"), j(w, "state.workouts")];
  w.setLiftActive("plank", false);
  w.editWorkout(state(w).workouts[0].id); w.deleteWorkoutForm();
  w.openLiftForm({ prefill:"New one" }); q(w, "#prim_abs").checked = true; w.saveLiftForm();
  undo();
  eq([localStorage.getItem(P + "lifts"), j(w, "state.lifts"), j(w, "state.workouts")], before);
});
test("finishing a leftover draft twice keeps one session", async () => {
  const w = await open();
  freestyle(w, ["push-up"]);
  w.eval("state.draft.entries[0].sets[0] = {weight:'', reps:'8'}");
  const draft = j(w, "state.draft");
  w.finishSession();
  state(w).draft = draft; w.finishSession();
  eq(state(w).sessions.length, 1);
});
test("another open copy is re-read", async () => {
  const w = await open();
  freestyle(w, ["push-up"]);
  localStorage.removeItem(P + "draft");           // finished elsewhere
  await until(() => state(w).draft === null, "resync");
  eq(state(w).page, "home");
});

// ---------- library ----------
test("built-in lifts can't be deleted; your own can", async () => {
  let w = await open();
  w.openLiftForm({ id:"plank" });
  ok(!text(w).includes("Delete Lift"));
  w.openLiftForm({ prefill:"Mine" }); q(w, "#prim_abs").checked = true; w.saveLiftForm();
  const made = state(w).lifts.find(l => l.name === "Mine").id;
  w.openLiftForm({ id:made }); w.deleteLiftForm();
  w = await reload();
  ok(!state(w).lifts.some(l => l.id === made));
  ok(state(w).lifts.some(l => l.id === "plank"));
});
trainerTest("calf raise fix applies once and respects your changes", async () => {
  const old = tags => () => {
    localStorage.setItem(P + "lifts", JSON.stringify([{id:"single-leg-calf-raise", name:"Calf", tags, calves:1, active:0}]));
  };
  let w = await open(old(["stability"]));
  let l = w.liftById("single-leg-calf-raise");
  eq([l.tags, l.active], [["strength","stability"], 0]);
  w.eval("liftById('single-leg-calf-raise').tags = ['stability']; saveLifts(state.lifts)");
  w = await reload();
  eq(w.liftById("single-leg-calf-raise").tags, ["stability"]);
  w = await open(old(["stability","mine"]));
  eq(w.liftById("single-leg-calf-raise").tags, ["stability","mine"]);
});

// ---------- backup and restore ----------
const backupOf = w => j(w, "buildBackup()");
function restore(w, obj, mode){ ok(w.handleBackupText(JSON.stringify(obj)), "parse"); w.applyRestore(mode); }
trainerTest("merge onto a new phone keeps edits, exclusions and units", async () => {
  let w = await open();
  w.eval("liftById('deadlift').description = 'my cue'; saveLifts(state.lifts)");
  w.setLiftActive("plank", false); w.setUnit("kg");
  const b = backupOf(w);
  w = await open(); restore(w, b, "merge");
  eq([w.liftById("deadlift").description, w.liftById("plank").active, state(w).settings.unit], ["my cue", 0, "kg"]);
});
trainerTest("merge keeps this phone's edit when both changed", async () => {
  let w = await open();
  w.eval("liftById('deadlift').description = 'theirs'; saveLifts(state.lifts)");
  const b = backupOf(w);
  w = await open();
  w.eval("liftById('deadlift').description = 'mine'; saveLifts(state.lifts)");
  restore(w, b, "merge");
  eq(w.liftById("deadlift").description, "mine");
});
trainerTest("tag order alone is not an edit", async () => {
  let w = await open();
  w.eval("liftById('deadlift').description = 'theirs'; saveLifts(state.lifts)");
  const b = backupOf(w);
  w = await open();
  w.eval("const l = state.lifts.find(x => x.tags.length > 1); window.tid = l.id; l.tags.reverse()");
  const tid = w.tid; b.lifts.find(x => x.id === tid).description = "theirs too";
  restore(w, b, "merge");
  eq(w.liftById(tid).description, "theirs too");
});
test("a file from the other build does not carry its defaults", async () => {
  for(const mode of ["merge","replace"]){
    const w = await open();
    const b = backupOf(w);
    b.build = OTHER;
    b.lifts.forEach(l => { l.active = OTHER === "client" ? 1 : w.eval("defaultActive")(l.id, "full"); });
    b.lifts.find(l => l.id === "back-squat").active = 0;
    restore(w, b, mode);
    const off = state(w).lifts.filter(l => !l.active).map(l => l.id).sort();
    const expected = state(w).lifts.filter(l => BUILD === "full" && w.eval("defaultActive")(l.id, "full") === 0).map(l => l.id).concat("back-squat").sort();
    eq(off, expected, mode);
  }
});
test("a failed restore rolls back", async () => {
  const w = await open();
  const b = backupOf(w);
  b.workouts = [{id:"w1", name:"A", items:[]}];
  const real = w.Storage.prototype.setItem;
  w.Storage.prototype.setItem = function(k, v){ if(k === P + "sessions") throw new Error("quota"); return real.call(this, k, v); };
  const before = localStorage.getItem(P + "workouts");
  restore(w, b, "replace");
  w.Storage.prototype.setItem = real;
  eq([localStorage.getItem(P + "workouts"), state(w).workouts], [before, []]);
});
test("a hostile backup cannot run script", async () => {
  const w = await open();
  const evil = "a');window.PWNED=1;('";
  restore(w, {app:"iron-log", backupVersion:1,
    lifts:[{id:evil, name:"<img src=x onerror=window.PWNED=1>", tags:["strength"], chest:1, equipment:"<img src=x onerror=window.PWNED=1>"}],
    workouts:[{id:evil, name:"wk", items:[{liftId:evil, name:"x"}]}],
    sessions:[{id:evil, date:"2026-01-01", workoutId:evil, entries:[{liftId:evil, plannedLiftId:evil, name:"x", sets:[null, {weight:1, reps:1}]}]}],
    presets:[{id:evil, name:"p", equipment:["<img src=x onerror=window.PWNED=1>"]}]}, "merge");
  for(const p of ["workouts","today","history","search","presets","generate"]){
    w.go(p);
    qa(w, ".lift-row, .session-head, .inc-btn").slice(0, 400).forEach(el => { if(el.isConnected && el.textContent.match(/wk|img|x|^p|Fri|Thu/)) el.click(); });
  }
  w.go("history"); state(w).historyView = "lift"; w.render(); qa(w, ".lift-row").forEach(e => e.click());
  await sleep(100);
  eq(w.PWNED, undefined);
  eq(state(w).workouts[0].items[0].liftId, state(w).sessions[0].entries[0].liftId, "references still match");
});
test("a download only counts as a backup once confirmed", async () => {
  const w = await open();
  w.shareFile = async () => "downloaded";
  await w.exportBackup();
  eq(state(w).settings.lastBackup, 0);
  tap(w, "Yes, I have it");
  ok(state(w).settings.lastBackup > 0);
  w.shareFile = async () => "cancelled";
  state(w).settings.lastBackup = 0; await w.exportBackup();
  eq(state(w).settings.lastBackup, 0);
});

// ---------- logging ----------
test("no grey numbers that look typed in", async () => {
  const w = await open();
  freestyle(w, ["push-up"]);
  w.eval("state.draft.entries[0].sets[0] = {weight:'135', reps:'8'}"); w.finishSession();
  freestyle(w, ["push-up"]);
  eq(qa(w, ".set-grid input").map(i => i.getAttribute("placeholder")).filter(Boolean), []);
});
test("reps without weight asks, except for bodyweight moves", async () => {
  const w = await open();
  freestyle(w, ["push-up"]);
  w.eval("state.draft.entries[0].sets[0] = {weight:'', reps:'8'}"); w.finishSession();
  eq([w.asked.length, state(w).sessions.length], [0, 1]);
  freestyle(w, ["barbell-bench-press"]);
  w.eval("state.draft.entries[0].sets[0] = {weight:'', reps:'8'}");
  w.confirmAnswer = false; w.finishSession();
  ok(w.asked[0].includes("no weight"));
  eq(state(w).sessions.length, 1);
});
test("swapping mid-workout leaves entered sets where they were", async () => {
  const w = await open();
  w.useStarter(0); w.saveWorkoutForm();
  w.startSession(state(w).workouts[0].id);
  w.eval("state.draft.entries[0].sets[0] = {weight:'135', reps:'8'}");
  w.startSwap(0); w.pickLift("push-up"); tap(w, "Just today");
  const e = j(w, "state.draft.entries.slice(0,2)");
  eq([e[0].liftId, e[0].slot, e[0].sets.length], ["barbell-bench-press", null, 1]);
  eq([e[1].liftId, e[1].slot, e[1].plannedLiftId, e[1].sets[0].weight], ["push-up", 0, "barbell-bench-press", ""]);
});
test("swapping in a past workout still corrects it", async () => {
  const w = await open();
  freestyle(w, ["push-up"]);
  w.eval("state.draft.entries[0].sets[0] = {weight:'', reps:'8'}"); w.finishSession();
  w.editSession(state(w).sessions[0].id);
  w.startSwap(0); w.pickLift("plank");
  eq(j(w, "state.draft.entries.map(e => [e.liftId, e.sets.length])"), [["plank", 1]]);
});
test("best set compares kg and lb properly", async () => {
  const w = await open();
  eq(w.bestSet([{weight:200, reps:1, unit:"lb"}, {weight:100, reps:1, unit:"kg"}]).weight, 100);
});
test("deleting a filled set asks first", async () => {
  const w = await open();
  freestyle(w, ["push-up"]);
  w.eval("state.draft.entries[0].sets[0] = {weight:'1', reps:'2'}");
  w.confirmAnswer = false; w.removeSet(0, 0);
  eq(state(w).draft.entries[0].sets[0].reps, "2");
  w.removeSet(0, 1); eq(w.asked.length, 1);
});

// ---------- forms and navigation ----------
test("search keeps the keyboard up while typing", async () => {
  const w = await open();
  w.go("search", { searchQuery:"" });
  const box = q(w, ".search-input");
  for(const s of ["b","be","ben"]) type(w, box, s);
  ok(w.document.activeElement === box && box.isConnected);
  ok(text(w).includes("Barbell Bench Press"));
});
test("odd characters in a new lift name, and no leftover name", async () => {
  const w = await open();
  w.go("search", { searchQuery:'Zed\'s "lift" <b>' });
  q(w, "#search-results button.primary").click();
  eq(q(w, "#f_name").value, 'Zed\'s "lift" <b>');
  w.go("home"); qa(w, ".menu-btn").find(b => b.textContent.includes("Add New Lift")).click();
  eq(q(w, "#f_name").value, "");
});
trainerTest("saving any built-in lift unchanged loses nothing", async () => {
  const w = await open();
  const ids = j(w, "state.lifts.map(l => l.id)");
  const key = id => w.eval("contentKey(liftById('" + id + "')) + liftById('" + id + "').active");
  const lost = [];
  for(const id of ids){
    const before = key(id);
    w.openLiftForm({ id }); w.saveLiftForm();
    if(key(id) !== before || state(w).page === "edit") lost.push(id);
  }
  eq(lost, []);
});
test("add-a-lift from the picker lands in the workout", async () => {
  const w = await open();
  w.startSession(null); w.startAddToSession();
  tap(w, "Can't find it? Add a new lift");
  q(w, "#f_name").value = "Sled Push"; q(w, "#prim_quads").checked = true; w.saveLiftForm();
  eq([state(w).page, state(w).draft.entries[0].name], ["session", "Sled Push"]);
  w.newWorkout(); state(w).workoutDraft.name = "N"; w.startWorkoutPicker("workout-add", null);
  tap(w, "Can't find it? Add a new lift");
  q(w, "#f_name").value = "Sled Pull"; q(w, "#prim_back").checked = true; w.saveLiftForm();
  eq([state(w).page, state(w).workoutDraft.items.map(i => i.name)], ["workoutEdit", ["Sled Pull"]]);
});
test("the Back button walks back through the app", async () => {
  const w = await open();
  w.go("history"); w.go("liftHistory", { historyLiftId:"plank" });
  w.history.back(); await until(() => state(w).page === "history", "to history");
  w.history.back(); await until(() => state(w).page === "home", "to home");
  w.go("search"); w.openModal("plank");
  w.history.back(); await until(() => !state(w).modalLift, "close popup");
  eq(state(w).page, "search");
  tap(w, "← Back"); await until(() => state(w).page === "home", "on-screen back");
});
test("leaving an unsaved form asks first", async () => {
  const w = await open();
  w.go("workouts"); w.newWorkout();
  type(w, q(w, "main input"), "Half made");
  w.confirmAnswer = false;
  w.history.back(); await until(() => w.asked.length === 1, "asked");
  await sleep(50); eq(state(w).page, "workoutEdit");
  w.confirmAnswer = true;
  w.history.back(); await until(() => state(w).page === "workouts", "discard");
  w.openLiftForm({ id:"plank" }); w.asked.length = 0;
  w.history.back(); await until(() => state(w).page === "workouts", "clean form");
  eq(w.asked.length, 0);
});
test("finishing a workout, Back does not reopen it", async () => {
  const w = await open();
  w.go("today"); freestyle(w, ["push-up"]);
  w.eval("state.draft.entries[0].sets[0] = {weight:'', reps:'8'}"); w.finishSession();
  await sleep(50);
  w.history.back(); await until(() => state(w).page === "today", "today");
});

// ---------- excluding ----------
test("one tap excludes a lift and it stays excluded", async () => {
  let w = await open();
  w.go("search", { searchQuery:"plank" });
  qa(w, ".lift-row").find(r => r.querySelector(".name").textContent === "Plank").querySelector(".inc-btn").click();
  eq([state(w).page, w.liftById("plank").active], ["search", 0]);
  w = await reload();
  eq(w.liftById("plank").active, 0);
});
test("excluded lifts are never generated, rerolled or suggested", async () => {
  const w = await open();
  const off = ["barbell-bench-press","push-up","plank","back-squat"];
  off.forEach(id => w.setLiftActive(id, false));
  const seen = new Set();
  for(let i = 0; i < 100; i++){
    state(w).workoutType = ["push","full_body","core","legs"][i % 4];
    w.generateWorkout(); w.rerollOne(0);
    state(w).workoutResult.forEach(id => seen.add(id));
    w.generateStationWorkout(); state(w).stationResult.forEach(s => s.roundIds.forEach(id => seen.add(id)));
  }
  w.swapSuggestions("dumbbell-bench-press").forEach(l => seen.add(l.id));
  eq(off.filter(id => seen.has(id)), []);
  w.startSession(null); w.startAddToSession(); w.pickLift("plank");
  eq(state(w).draft.entries.length, 0);
});
test("Don't use this swaps the lift out", async () => {
  const w = await open();
  w.go("generate"); w.generateWorkout();
  const id = state(w).workoutResult[0];
  tap(w, "Don't use this");
  eq([w.liftById(id).active, state(w).workoutResult.includes(id), state(w).workoutResult.length], [0, false, 5]);
});
test("templates and saved workouts respect exclusions; history doesn't change", async () => {
  const w = await open();
  w.useStarter(0); w.saveWorkoutForm();
  const wk = j(w, "state.workouts[0]");
  w.startSession(wk.id);
  w.eval("state.draft.entries[0].sets[0] = {weight:'135', reps:'8'}"); w.finishSession();
  const history = localStorage.getItem(P + "sessions");
  w.setLiftActive("barbell-bench-press", false);
  w.useStarter(0);
  ok(!state(w).workoutDraft.items.some(i => i.liftId === "barbell-bench-press"));
  w.startSession(wk.id);
  eq([state(w).draft.entries[0].liftId, state(w).draft.entries[0].slot], [wk.items[1].liftId, 1]);
  ok(text(w).includes("Left out: Barbell Bench Press (excluded)"));
  eq(state(w).workouts[0], wk);
  eq(localStorage.getItem(P + "sessions"), history);
});

trainerTest("excluding or deleting from the edit form clears it from results", async () => {
  const w = await open();
  w.go("generate"); w.generateWorkout();
  const id = state(w).workoutResult[0];
  w.openLiftForm({ id }); q(w, "#f_active").checked = false; w.saveLiftForm();
  eq([state(w).workoutResult.includes(id), state(w).workoutResult.length], [false, 5]);
  w.go("home"); w.openLiftForm({ prefill:"Mine" }); q(w, "#prim_abs").checked = true; w.saveLiftForm();
  const made = state(w).lifts.find(l => l.name === "Mine").id;
  w.go("generate"); state(w).workoutResult = [made]; w.render();
  w.openLiftForm({ id:made }); w.deleteLiftForm();
  ok(!w.liftById(made));
  ok(!state(w).workoutResult.includes(made), "deleted lift still listed");
});
test("a pick after the workout changed elsewhere is refused", async () => {
  const w = await open();
  freestyle(w, ["push-up", "plank"]);
  w.startSwap(1); w.openLiftForm({ prefill:"Late" });
  state(w).draft.entries.shift();                 // changed in another copy
  q(w, "#prim_abs").checked = true; w.saveLiftForm();
  eq(j(w, "state.draft.entries.map(e => e.liftId)"), ["plank"]);
  w.startAddToSession(); state(w).draft = null; w.pickLift("plank");
  eq(state(w).page, "home");
});
test("Save as Workout leaves out an excluded lift", async () => {
  const w = await open();
  state(w).workoutResult = ["push-up", "plank"];
  w.eval("liftById('plank').active = 0");
  w.saveGeneratedAsWorkout();
  eq(state(w).workoutDraft.items.map(i => i.liftId), ["push-up"]);
});
test("a saved-workout lift with a blank id is kept", async () => {
  const w = await open(() => localStorage.setItem(P + "workouts",
    JSON.stringify([{id:"xw", name:"Mine", items:[{liftId:"", name:"Sled Drag"}, {liftId:"plank", name:"Plank"}]}])));
  eq(state(w).workouts[0].items.map(i => i.liftId), ["sled-drag", "plank"]);
});
test("the picker is left if the workout changes in another copy", async () => {
  const w = await open();
  freestyle(w, ["push-up"]);
  w.startSwap(0);
  localStorage.removeItem(P + "draft");
  await until(() => state(w).page === "home", "left the picker");
});
test("re-reading does not see a change in an edited past workout", async () => {
  const w = await open();
  freestyle(w, ["push-up"]);
  w.eval("state.draft.entries[0].sets[0] = {weight:'', reps:'8'}"); w.finishSession();
  w.editSession(state(w).sessions[0].id);
  const box = q(w, ".set-grid input"); box.focus(); w.openModal("push-up");
  const before = q(w, ".modal-sheet");
  w.resync();
  ok(before.isConnected, "page was redrawn");
});

// ---------- CSV ----------
const csv = w => w.toCSV(state(w).lifts);
test("an export imports back with no changes", async () => {
  const w = await open();
  const p = w.planImport(csv(w));
  eq([p.errors, p.added, p.changed, p.removed, p.excluded], [[], [], [], [], []]);
  eq(w.planImport("﻿" + csv(w)).changed, []);
  ok(csv(w).split("\n")[0].includes(",assisted,timed,"), "exported");
  // A file made before the two columns existed keeps what the phone has.
  const older = w.planImport("id,name,description\nplank,Plank,x");
  const kept = older.lifts.find(l => l.id === "plank");
  eq([older.errors, kept.assisted, kept.timed], [[], 0, 1]);
  const plank = () => w.planImport("id,name,assisted,timed\nplank,Plank,,0").lifts.find(l => l.id === "plank");
  eq([plank().assisted, plank().timed], [0, 0], "blank keeps, 0 unticks");
  ok(w.planImport("id,name,timed\nplank,Plank,yes").errors.length, "bad value");
});
test("semicolons, blank ids and missing columns", async () => {
  const w = await open();
  w.setLiftActive("plank", false);
  const p = w.planImport("name;chest\r\nBarbell Bench Press;1\r\nNew One;1\r\nNew Two;1\r\nPlank;0\r\n");
  eq(p.errors, []);
  eq(p.added, ["New One", "New Two"]);
  eq(p.lifts.find(l => l.name === "Plank").active, 0, "blank column keeps value");
  ok(p.excluded.includes("Back Squat") || p.excluded.includes("Barbell Back Squat"), "missing built-ins listed");
  ok(p.lifts.some(l => l.id === "back-squat" && l.active === 0));
});
test("bad files change nothing", async () => {
  const w = await open();
  const before = localStorage.getItem(P + "lifts");
  for(const f of ["date,amount\n1,2\n", "name,chest\nA,7\n", "id,name\nx,A\nx,B\n", "name\n"]){
    w.previewImport(f);
    ok(state(w).importPrompt.errors.length, f);
    w.applyImport(); w.cancelImport();
  }
  w.previewImport("name\nSomething\n"); w.cancelImport();
  eq(localStorage.getItem(P + "lifts"), before);
});

// ---------- generator and stations ----------
test("station reroll always changes the exercise", async () => {
  const w = await open();
  state(w).stationTypesSelected = ["isolated_legs"]; state(w).stationCount = 1; state(w).stationRounds = 6;
  w.generateStationWorkout();
  for(let i = 0; i < 200; i++){
    const before = state(w).stationResult[0].roundIds[0];
    w.rerollStationRound(0, 0);
    ok(state(w).stationResult[0].roundIds[0] !== before, "repeat");
  }
});
test("changing the workout type clears the old list", async () => {
  const w = await open();
  w.generateWorkout(); w.selectWorkoutType("pull");
  eq(state(w).workoutResult, []);
});
test("Abs / Core stations include non-strength core lifts", async () => {
  const w = await open();
  ok(w.stationPoolFor("abs").some(l => !l.tags.includes("strength")));
});

// ---------- layout and offline ----------
test("header clears a phone notch", async () => {
  const w = await open();
  const css = q(w, "style").textContent;
  ok(css.includes("env(safe-area-inset-top, 0px)"));
  q(w, "style").textContent = css.split("env(safe-area-inset-top, 0px)").join("47px");
  w.go("history");
  ok(q(w, ".backbtn").getBoundingClientRect().top >= 47);
});
test("published app opens with no signal, updates, and ignores wifi sign-in pages", async () => {
  const url = "/repo/" + (BUILD === "full" ? "trainer" : "client") + "/";
  const mode = m => fetch("/__mode/" + m);
  localStorage.clear();
  let w = await load(url);
  await w.navigator.serviceWorker.ready;
  await until(() => w.navigator.serviceWorker.controller, "controller");
  await mode("down=1");
  for(const u of [url, url + "index.html", url + "?x=1"]){
    w = await load(u);
    ok(w.document.querySelector(".menu-btn"), "offline " + u);
  }
  await mode("down=0"); await mode("portal=1");
  w = await load(url);
  ok(w.document.querySelector(".menu-btn"), "portal page shown instead of app");
  await mode("portal=0"); await mode("release=NEW-");
  w = await load(url);
  ok(w.eval("APP_VERSION").startsWith("NEW-"), "update not picked up");
  await mode("release="); 
});

async function runAll(){
  const results = [];
  for(const t of tests){
    if(ONLY && !t.name.includes(ONLY)) continue;
    errors = [];
    await fetch("/__published", { method:"POST", body:"" });
    try{
      await Promise.race([t.fn(), sleep(15000).then(() => { throw new Error("test timed out"); })]);
      if(errors.length) throw new Error("page errors: " + errors.join("; "));
      results.push({ name:t.name, ok:true });
    }catch(e){ results.push({ name:t.name, ok:false, error:String(e && e.message || e) }); }
  }
  await fetch("/__result", { method:"POST", body:JSON.stringify(results) });
}
