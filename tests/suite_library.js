// Tests for the trainer's published list: updates, duplicates and publishing.
const LIST = () => fetch("/__test__/list.json").then(r => r.json());
// Stand in for an app update: change the published list, bump its rev.
async function publish(change){
  const list = await LIST();
  if(!change) return fetch("/__published", { method:"POST", body:"" });
  list.rev = 2; change(list.lifts, list);
  await fetch("/__published", { method:"POST", body:JSON.stringify(list) });
}
const lift = (list, id) => list.find(l => l.id === id);
function newLift(id, name, more){
  const l = { id, name, description:"d", tags:["strength"], movement_type:"compound", single_side:0, equipment:"barbell",
    chest:0, back:0, shoulders:0, biceps:0, triceps:0, forearms:0, abs:0, quads:1, hamstrings:0, glutes:0, calves:0, support:0, assisted:0, timed:0 };
  return Object.assign(l, more);
}
// A client adds their own exercise through the form.
function addOwn(w, name){
  w.openLiftForm({ prefill:name });
  q(w, "#prim_quads").checked = true;
  w.saveLiftForm();
  return state(w).lifts.find(l => l.name === name);
}
function logOne(w, id){
  freestyle(w, [id]);
  w.eval("state.draft.entries[0].sets[0] = {weight:'50', reps:'5'}");
  w.finishSession();
}
const dump = w => JSON.stringify(Object.keys(w.localStorage).filter(k => k.startsWith(P)).sort().map(k => [k, w.localStorage.getItem(k)]));
const sessionIds = w => j(w, "state.sessions.flatMap(s => s.entries.map(e => e.liftId))");

clientTest("an update changes, adds and retires; exclusions survive", async () => {
  let w = await open();
  w.setLiftActive("plank", false); w.setLiftActive("push-up", false);
  await publish(list => {
    Object.assign(lift(list, "plank"), { name:"Front Plank", description:"new cue", equipment:"other", abs:2, back:1 });
    lift(list, "push-up").retired = 1; lift(list, "deadlift").retired = 1;
    list.push(newLift("sled-push", "Sled Push"));
  });
  w = await reload();
  const p = w.liftById("plank");
  eq([p.name, p.description, p.equipment, p.abs, p.back, p.active], ["Front Plank", "new cue", "other", 2, 1, 0]);
  eq([w.liftById("sled-push").active, w.liftById("deadlift").retired], [1, 1]);
  const notice = text(w);
  ok(notice.includes("Sled Push") && notice.includes("Front Plank") && notice.includes("No longer offered"), "notice");
  w.dismissNotice();
  w = await reload();
  ok(!text(w).includes("trainer updated"), "shown once");
  await publish(list => { list.rev = 3; });
  w = await reload();
  eq(w.liftById("push-up").active, 0, "choice kept after it returns");
});
clientTest("retired lifts leave pools but stay in history and saved workouts", async () => {
  let w = await open();
  w.useStarter(0); w.saveWorkoutForm(); logOne(w, "barbell-bench-press");
  await publish(list => { lift(list, "barbell-bench-press").retired = 1; });
  w = await reload();
  for(const where of [w.poolFor("push"), w.stationPoolFor("push"), w.swapSuggestions("dumbbell-bench-press")])
    ok(!where.some(l => l.id === "barbell-bench-press"), "in a pool");
  w.go("search", { searchQuery:"Barbell Bench Press" });
  ok(!qa(w, ".lift-row .name").some(e => e.textContent.startsWith("Barbell Bench")), "listed");
  w.useStarter(0);
  ok(!state(w).workoutDraft.items.some(i => i.liftId === "barbell-bench-press"), "template");
  w.go("history"); state(w).historyView = "lift"; w.render();
  ok(text(w).includes("Barbell Bench Press"), "history");
  w.startSession(state(w).workouts[0].id);
  eq(state(w).draft.entries[0].liftId, "barbell-bench-press");
});
clientTest("data from the live version upgrades, keeping a renamed built-in as theirs", async () => {
  await publish(list => { Object.assign(lift(list, "plank"), { name:"Front Plank" }); });
  const lifts = (await LIST()).lifts.map(l => Object.assign({ active:1 }, l));
  lift(lifts, "deadlift").name = "My Trap Bar Pull";
  lift(lifts, "plank").active = 0;
  const w = await open(() => {
    localStorage.setItem(P + "lifts", JSON.stringify(lifts));
    localStorage.setItem(P + "sessions", JSON.stringify([{id:"xs", date:"2026-01-01", entries:[
      {liftId:"deadlift", name:"My Trap Bar Pull", sets:[{weight:1, reps:1}]}, {liftId:"plank", name:"Plank", sets:[{weight:1, reps:1}]}]}]));
    noLibrary();
  });
  eq(sessionIds(w), ["deadlift", "plank"]);
  const d = w.liftById("deadlift");
  eq([d.nick, d.name, !!d.t], ["My Trap Bar Pull", "Deadlift", true]);
  eq([w.liftById("plank").name, w.liftById("plank").active, w.liftById("plank").nick], ["Front Plank", 0, undefined]);
  eq(state(w).lifts.length, lifts.length, "no copies");
});
clientTest("a lift with the same id is the same exercise, keeping their words", async () => {
  await open();
  const own = Object.assign(newLift("sled-push", "Sled Drag Backwards"), { active:1, description:"pull it" });
  const stored = JSON.parse(localStorage.getItem(P + "lifts")).concat(own);
  await publish(list => { list.push(newLift("sled-push", "Sled Push")); });
  const w = await open(() => {
    localStorage.setItem(P + "lifts", JSON.stringify(stored));
    localStorage.setItem(P + "sessions", JSON.stringify([{id:"xs", date:"2026-01-01", entries:[{liftId:"sled-push", name:"Sled Drag Backwards", sets:[{weight:1, reps:1}]}]}]));
  });
  const l = w.liftById("sled-push");
  eq([sessionIds(w), l.name, l.nick, l.myNotes, l.description], [["sled-push"], "Sled Push", "Sled Drag Backwards", "pull it", "d"]);
  eq(state(w).lifts.filter(x => x.id.startsWith("sled-push")).length, 1);
});
clientTest("identical names are asked about, never merged by themselves", async () => {
  let w = await open();
  const own = addOwn(w, "Sled Push");
  ok(own.id !== "sled-push", "own ids never collide with published ones");
  logOne(w, own.id);
  w.useStarter(0); state(w).workoutDraft.items.push({ liftId:own.id, name:own.name }); w.saveWorkoutForm();
  freestyle(w, [own.id]);
  w.eval("state.draft.entries[0].sets[0] = {weight:'7', reps:''}; persistDraft()");
  w.setLiftActive(own.id, false);
  await publish(list => { list.push(newLift("sled-push", "Sled Push")); });
  w = await reload();
  ok(w.liftById(own.id) && w.liftById("sled-push"), "both exist until answered");
  tap(w, "Check 1 exercise");
  eq(state(w).page, "matches");
  const counts = () => j(w, "[state.sessions[0].entries.length, state.workouts[0].items.length, state.draft.entries.length]");
  const before = counts();
  tap(w, "Same exercise");
  eq(state(w).page, "home", "the last answer goes home");
  ok(!w.liftById(own.id), "own copy gone");
  eq([sessionIds(w), counts(), w.liftById("sled-push").active], [["sled-push"], before, 0]);
  eq([j(w, "state.workouts[0].items.at(-1).liftId"), state(w).draft.entries[0].liftId, state(w).draft.entries[0].sets[0].weight], ["sled-push", "sled-push", "7"]);
  w = await reload();
  eq(sessionIds(w), ["sled-push"]);
  eq(w.candidatePairs().length, 0);
});
clientTest("Different is remembered, also through backup and a new phone", async () => {
  let w = await open();
  const own = addOwn(w, "Sled Push");
  await publish(list => { list.push(newLift("sled-push", "Sled Push")); });
  w = await reload();
  w.openMatches(); tap(w, "Decide later");
  eq([w.candidatePairs().length, state(w).page], [1, "home"]);
  w.openMatches(); tap(w, "Keep as its own");
  eq([w.candidatePairs().length, state(w).page], [0, "home"]);
  const b = j(w, "buildBackup()");
  w = await reload(); eq(w.candidatePairs().length, 0);
  for(const mode of ["merge", "replace"]){
    w = await open(); w.handleBackupText(JSON.stringify(b)); w.applyRestore(mode);
    eq([!!w.liftById(own.id), w.candidatePairs().length], [true, 0], mode);
  }
});
clientTest("the screen stays until the last pair is answered", async () => {
  let w = await open();
  addOwn(w, "Sled Push"); addOwn(w, "Tyre Flip");
  await publish(list => { list.push(newLift("sled-push", "Sled Push"), newLift("tyre-flip", "Tyre Flip")); });
  w = await reload();
  w.openMatches(); tap(w, "Keep as its own");
  eq([state(w).page, w.candidatePairs().length], ["matches", 1]);
  tap(w, "Keep as its own");
  eq(state(w).page, "home");
});
clientTest("an old backup after combining does not ask again and keeps one copy of history", async () => {
  let w = await open();
  const own = addOwn(w, "Sled Push"); logOne(w, own.id);
  const b = j(w, "buildBackup()");
  await publish(list => { list.push(newLift("sled-push", "Sled Push")); });
  w = await reload(); w.sameExercise(own.id, "sled-push");
  w.handleBackupText(JSON.stringify(b)); w.applyRestore("merge");
  eq([state(w).sessions.length, sessionIds(w)], [1, ["sled-push"]]);
  eq([w.candidatePairs().length, !!w.liftById(own.id), state(w).page], [0, false, "home"]);
});
test("a backup with a newer list is refused", async () => {
  const w = await open();
  const b = j(w, "buildBackup()"); b.library.rev = 99;
  eq(w.handleBackupText(JSON.stringify(b)), false);
});
test("name matching is narrow", async () => {
  const w = await open();
  const yes = [["Push-Up","push up"], ["Push-Up","Pushups"], ["DB Bench Press","Dumbbell Bench Press"], ["RDL","Romanian Deadlift"],
    ["Bench Press Dumbbell","Dumbbell Bench Press"], ["Zercher Squatt","Zercher Squat"], ["Romanian Deadlift","Barbell Romanian Deadlift"]];
  const no = [["Incline Press","Decline Press"], ["Dumbbell Curl","Barbell Curl"], ["Row","Barbell Row"], ["","!!!"], ["Жим","Тяга"], ["Squat","Jump Squat"]];
  eq(yes.filter(([a,b]) => !w.similarName(a,b)), []);
  eq(no.filter(([a,b]) => w.similarName(a,b)), []);
  ok(w.sameName("Жим лёжа", "жим лежа"));
  const names = j(w, "PUBLISHED.lifts.map(l => l.name)");
  eq(names.filter((a, i) => names.slice(i + 1).some(b => w.sameName(a, b))), []);
});
clientTest("storage failing at any write leaves the old data exactly", async () => {
  let w = await open();
  w.useStarter(0); w.saveWorkoutForm(); logOne(w, "deadlift");
  const lifts = JSON.parse(localStorage.getItem(P + "lifts"));
  lifts.forEach(l => { delete l.t; }); lift(lifts, "deadlift").name = "My Pull";
  localStorage.setItem(P + "lifts", JSON.stringify(lifts));
  localStorage.removeItem(P + "library");
  const start = dump(w);
  await publish(list => { list.push(newLift("sled-push", "Sled Push")); });
  for(const key of ["lifts", "library"]){
    const real = Storage.prototype.setItem;
    let first = true;
    // Break this key before the app's own start-up code runs.
    w = await load("/app/" + BUILD + ".html");
    const undoState = dump(w);
    localStorage.clear(); JSON.parse(start).forEach(([k, v]) => localStorage.setItem(k, v));
    w.eval("state.lifts = loadLifts(); state.sessions = loadSessions(); state.workouts = loadWorkouts(); state.library = loadLibrary()");
    const before = dump(w);
    w.Storage.prototype.setItem = function(k, v){ if(k === P + key && first){ first = false; throw new Error("quota"); } return real.call(this, k, v); };
    w.syncLibrary();
    w.Storage.prototype.setItem = real;
    eq(dump(w), before, "after failing " + key);
    w.syncLibrary();
    eq([sessionIds(w), w.liftById("deadlift").nick], [["deadlift"], "My Pull"], "retry " + key);
  }
});
test("a second load writes nothing", async () => {
  await publish(list => { list.push(newLift("sled-push", "Sled Push")); });
  let w = await open(); logOne(w, "deadlift");
  w = await reload();
  const writes = [];
  const real = w.Storage.prototype.setItem;
  w.Storage.prototype.setItem = function(k, v){ writes.push(k); return real.call(this, k, v); };
  w.syncLibrary();
  w.Storage.prototype.setItem = real;
  eq(writes, []);
});
clientTest("an older copy left open does not undo a newer list", async () => {
  let w = await open();
  const lifts = JSON.parse(localStorage.getItem(P + "lifts")); lift(lifts, "plank").name = "Newer Name";
  localStorage.setItem(P + "lifts", JSON.stringify(lifts));
  localStorage.setItem(P + "library", JSON.stringify({ rev:5 }));
  w = await reload();
  eq(w.liftById("plank").name, "Newer Name");
});
clientTest("trainer lifts are read-only for clients", async () => {
  const w = await open();
  w.openLiftForm({ id:"plank" });
  ok(!q(w, "#f_name") && text(w).includes("Exclude from my workouts"));
  const before = dump(w);
  w.saveLiftForm(); w.deleteLiftForm();
  eq(dump(w), before);
  tap(w, "Exclude from my workouts");
  eq(w.liftById("plank").active, 0);
});
clientTest("adding a duplicate is suggested against while typing", async () => {
  const w = await open();
  w.setLiftActive("push-up", false);
  w.openLiftForm({});
  const box = q(w, "#f_name");
  type(w, box, "pushup");
  ok(w.document.activeElement === box && q(w, "#dup-hint").textContent.includes("Push-Up"));
  q(w, "#prim_chest").checked = true;
  const n = state(w).lifts.length;
  w.saveLiftForm();
  eq(state(w).lifts.length, n, "exact duplicate blocked");
  tap(w, "Use this one");
  eq([w.liftById("push-up").active, state(w).lifts.length], [1, n]);
  w.startSession(null); w.startAddToSession();
  w.openLiftForm({ prefill:"Plankk" });
  tap(w, "Use this one");
  eq([state(w).page, state(w).draft.entries[0].liftId], ["session", "plank"]);
  addOwn(w, "Dumbbell Romanian Deadlifts Paused");
  eq(w.candidatePairs().length, 0);
});

// ---------- trainer ----------
trainerTest("an update never overwrites what the trainer changed", async () => {
  let w = await open();
  const edit = (id, d) => w.eval("liftById('" + id + "').description = '" + d + "'; saveLifts(state.lifts)");
  edit("plank", "phone only"); edit("deadlift", "phone side");
  await publish(list => {
    lift(list, "push-up").description = "published only";
    lift(list, "deadlift").description = "published side";
  });
  w = await reload();
  eq(["plank","push-up","deadlift"].map(id => w.liftById(id).description), ["phone only", "published only", "phone side"]);
  eq(state(w).library.conflicts, ["deadlift"]);
  w.openPublish();
  ok(!qa(w, "button").some(b => b.textContent === "Send list"), "blocked until decided");
  tap(w, "Use published");
  eq([w.liftById("deadlift").description, state(w).library.conflicts], ["published side", []]);
});
trainerTest("publishing an older file keeps the newer edit", async () => {
  let w = await open();
  const edit = d => w.eval("liftById('plank').description = '" + d + "'; saveLifts(state.lifts)");
  w.shareFile = async () => "shared";
  edit("A"); await w.sendPublish();
  edit("B"); await w.sendPublish();
  await publish(list => { lift(list, "plank").description = "A"; });
  w = await reload();
  eq([w.liftById("plank").description, state(w).library.conflicts], ["B", ["plank"]]);
});
trainerTest("an edit made after sending is not a conflict", async () => {
  let w = await open();
  w.shareFile = async () => "shared";
  w.eval("liftById('plank').description = 'sent'; saveLifts(state.lifts)");
  await w.sendPublish();
  w.eval("liftById('plank').description = 'later'; saveLifts(state.lifts)");
  await publish(list => { lift(list, "plank").description = "sent"; });
  w = await reload();
  eq([w.liftById("plank").description, state(w).library.conflicts], ["later", []]);
});
trainerTest("the publish file holds only offered or published lifts, nothing personal", async () => {
  let w = await open();
  logOne(w, "plank"); w.setName("Secret Client");
  w.openLiftForm({ prefill:"Private Thing" }); q(w, "#prim_abs").checked = true; q(w, "#f_offered").checked = false; w.saveLiftForm();
  w.openLiftForm({ prefill:"For Everyone" }); q(w, "#prim_abs").checked = true; w.saveLiftForm();
  w.openLiftForm({ id:"push-up" }); q(w, "#f_offered").checked = false; w.saveLiftForm();
  let sent = "";
  w.shareFile = async (name, content) => { sent = content; return "shared"; };
  w.openPublish(); await w.sendPublish();
  const file = JSON.parse(sent);
  eq(Object.keys(file).sort(), ["app","baseRev","exportedAt","formatVersion","lifts"]);
  eq([file.formatVersion, file.lifts.every(l => (l.assisted === 0 || l.assisted === 1) && (l.timed === 0 || l.timed === 1))], [2, true]);
  ok(!/Private Thing|Secret Client|sessions|"active"|"offered"/.test(sent), "leak");
  ok(file.lifts.some(l => l.name === "For Everyone") && file.lifts.find(l => l.id === "push-up").retired === 1);
  eq(file.lifts.find(l => l.id === "cable-crossover").retired, undefined, "gym exclusions stay private");
});
trainerTest("the publish page blocks a list that would be refused", async () => {
  const w = await open();
  w.eval("liftById('plank').abs = 0; liftById('plank').tags = ['strength']; liftById('push-up').name = 'Deadlift'");
  w.openPublish();
  ok(text(w).includes("primary muscle") && text(w).includes("two offered lifts"));
  ok(!qa(w, "button").some(b => b.textContent === "Send list"));
});
trainerTest("a published lift can't be deleted or dropped by reset or CSV", async () => {
  const w = await open();
  w.shareFile = async () => "shared";
  w.openLiftForm({ prefill:"Sled Push" }); q(w, "#prim_quads").checked = true; w.saveLiftForm();
  await w.sendPublish();
  w.openLiftForm({ id:"t_sled-push" }); w.deleteLiftForm();
  ok(w.liftById("t_sled-push"), "deleted");
  w.resetLibrary();
  ok(w.liftById("t_sled-push"), "reset");
  ok(w.planImport("name\nPlank\n").lifts.some(l => l.id === "t_sled-push"), "csv");
});
clientTest("a phone that dies part way through an update recovers on the next open", async () => {
  await publish(list => { list.push(newLift("sled-push", "Sled Push")); });
  const w = await open();
  const lifts = JSON.parse(localStorage.getItem(P + "lifts")).filter(l => l.id !== "sled-push")
    .concat(Object.assign(newLift("sled-push", "Sled Drag Backwards"), { active:1 }));
  const start = { lifts, sessions:[{id:"xs", date:"2026-01-01", entries:[{liftId:"sled-push", name:"Sled Drag Backwards", sets:[{weight:1, reps:1}]}]}] };
  const load = "state.lifts = loadLifts(); state.sessions = loadSessions(); state.workouts = loadWorkouts(); state.library = loadLibrary()";
  const proto = w.Storage.prototype, real = { setItem:proto.setItem, removeItem:proto.removeItem };
  for(let survive = 0; survive < 5; survive++){
    localStorage.clear();
    Object.keys(start).forEach(k => localStorage.setItem(P + k, JSON.stringify(start[k])));
    w.eval(load);
    let left = survive;
    for(const name of Object.keys(real)) proto[name] = function(...a){ if(left <= 0) throw new Error("power off"); left--; return real[name].apply(this, a); };
    try{ w.syncLibrary(); } finally { Object.assign(proto, real); }
    w.eval(load); w.syncLibrary();
    eq([sessionIds(w), w.liftById("sled-push").nick], [["sled-push"], "Sled Drag Backwards"], "after " + survive + " writes");
  }
});
trainerTest("nothing is sent while a conflict or a problem is open", async () => {
  const w = await open();
  let sent = 0;
  w.shareFile = async () => { sent++; return "shared"; };
  w.eval("state.library.conflicts = ['deadlift']");
  await w.sendPublish();
  w.eval("state.library.conflicts = []; liftById('push-up').name = 'Deadlift'");
  await w.sendPublish();
  eq(sent, 0);
});

// ---------- after review ----------
const noLibrary = () => localStorage.setItem(P + "library", JSON.stringify({ seedRev:1 }));
const stored = async () => (await LIST()).lifts.map(l => Object.assign({ active:1 }, l));
const buttons = w => qa(w, "button").map(b => b.textContent.trim());

trainerTest("a lift un-offered before it was ever published never leaves the phone", async () => {
  const w = await open();
  let sent = "";
  w.shareFile = async (name, content) => { sent = content; return "shared"; };
  w.openLiftForm({ prefill:"Jane knee rehab" }); q(w, "#prim_abs").checked = true; w.saveLiftForm();
  await w.sendPublish();
  ok(sent.includes("Jane knee rehab"));
  w.openLiftForm({ id:state(w).lifts.find(l => l.name === "Jane knee rehab").id }); q(w, "#f_offered").checked = false; w.saveLiftForm();
  await w.sendPublish();
  ok(!sent.includes("Jane"), "still in the file");
  w.openPublish();
  ok(text(w).includes("stays on your phone: Jane knee rehab"));
});
trainerTest("a client's backup never changes the master list", async () => {
  await publish(list => { lift(list, "plank").description = "new cue"; });
  for(const mode of ["merge", "replace"]){
    const w = await open();
    const b = backupOf(w);
    b.build = "client"; b.library = { seedRev:1, rev:1 };
    b.lifts.forEach(l => { l.t = 1; delete l.offered; l.active = 1; });
    lift(b.lifts, "plank").description = "old cue";
    lift(b.lifts, "push-up").retired = 1;
    delete lift(b.lifts, "deadlift").t;
    Object.assign(lift(b.lifts, "deadlift"), { name:"Sumo Pull", description:"private note" });
    b.sessions = [{id:"cs", date:"2026-01-01", entries:[{liftId:"deadlift", name:"Sumo Pull", sets:[{weight:1, reps:1}]}]}];
    restore(w, b, mode);
    eq([w.liftById("plank").description, w.liftById("deadlift").name, w.liftById("push-up").offered], ["new cue", "Deadlift", 1], mode);
    eq([sessionIds(w), state(w).lifts.filter(l => l.nick || l.myNotes).length], [["deadlift"], 0], mode);
    const list = w.publishList();
    ok(!JSON.stringify(list).includes("private note") && !list.some(l => l.retired), mode);
  }
});
trainerTest("merging the trainer's own older backup keeps the current text", async () => {
  let w = await open();
  const old = backupOf(w);
  await publish(list => { lift(list, "plank").description = "new cue"; });
  w = await reload();
  restore(w, old, "merge");
  eq([w.liftById("plank").description, state(w).library.conflicts], ["new cue", []]);
});
trainerTest("the publish page lists renames, every new lift and affected starters", async () => {
  const w = await open();
  w.eval("liftById('plank').name = 'Front Plank'; liftById('deadlift').offered = 0;" +
    "for(let i = 0; i < 41; i++) state.lifts.push(Object.assign({}, liftById('plank'), { id:'n' + i, name:'Extra number ' + i }))");
  w.liftById("push-up").offered = 0; w.liftById("barbell-bench-press").offered = 0;
  w.openPublish();
  ok(text(w).includes("Renamed (1)") && text(w).includes("Plank \u2192 Front Plank"), "rename");
  ok(text(w).includes("Extra number 40"), "41st");
  ok(text(w).includes("Starter workouts use") && text(w).includes("Push Day"), "starter");
});
trainerTest("lifts left unmarked by a failed first update are not sent as retired", async () => {
  const w = await open();
  w.eval("state.lifts.forEach(l => { delete l.offered; })");
  eq(w.publishList().filter(l => l.retired).length, 0);
});
clientTest("only suggestions that were on screen count as answered", async () => {
  const w = await open();
  const shown = j(w, "dupMatches('Bench Press').map(l => l.id)");
  ok(!shown.includes("dumbbell-bench-press"), "test needs a hidden match");
  addOwn(w, "Bench Press");
  ok(j(w, "candidatePairs().map(p => p.t.id)").includes("dumbbell-bench-press"));
});
clientTest("combining also moves the generator's memory", async () => {
  const w = await open();
  const own = addOwn(w, "Zed Pull");
  w.saveHistory("pull", [own.id]);
  w.sameExercise(own.id, "deadlift");
  eq(j(w, "loadHistory()[0].ids"), ["deadlift"]);
});
clientTest("two different renames of one built-in share it, without copies", async () => {
  const lifts = await stored();
  lift(lifts, "deadlift").name = "Trap Bar Pull";
  let w = await open(() => { localStorage.setItem(P + "lifts", JSON.stringify(lifts)); noLibrary(); });
  const n = state(w).lifts.length;
  const other = backupOf(w);
  lift(other.lifts, "deadlift").nick = "Snatch Grip Pull";
  other.sessions = [{id:"os", date:"2026-01-01", entries:[{liftId:"deadlift", name:"Deadlift", sets:[{weight:1, reps:1}]}]}];
  restore(w, other, "merge");
  eq([w.liftById("deadlift").nick, sessionIds(w), state(w).lifts.length], ["Trap Bar Pull", ["deadlift"], n]);
  restore(w, other, "replace");
  eq(w.liftById("deadlift").nick, "Snatch Grip Pull");
});

// ---------- safeguards that had no test ----------
trainerTest("a phone from before this update keeps its own lifts private", async () => {
  const lifts = await stored();
  lifts.push(Object.assign(newLift("secret", "Private Drill"), { active:1 }));
  const w = await open(() => { localStorage.setItem(P + "lifts", JSON.stringify(lifts)); noLibrary(); });
  eq([w.liftById("secret").offered, w.liftById("plank").offered], [0, 1]);
});
trainerTest("a phone from before this update takes changes to lifts it never edited", async () => {
  const lifts = await stored();
  await publish(list => { lift(list, "plank").description = "new cue"; });
  const w = await open(() => { localStorage.setItem(P + "lifts", JSON.stringify(lifts)); noLibrary(); });
  eq([w.liftById("plank").description, state(w).library.conflicts], ["new cue", []]);
});
clientTest("retired lifts are not offered by the picker", async () => {
  await publish(list => { lift(list, "plank").retired = 1; });
  const w = await open();
  w.eval("state.picker = { query:'Plank', muscle:'' }");
  ok(!w.pickerMatches().some(l => l.id === "plank"));
});
clientTest("a trainer's backup doesn't turn the trainer's renames into client lifts", async () => {
  const w = await open();
  const b = backupOf(w);
  b.build = "full"; b.lifts.forEach(l => { delete l.t; l.offered = 1; });
  lift(b.lifts, "deadlift").name = "Trainer Working Title";
  restore(w, b, "replace");
  eq([w.liftById("deadlift").nick, w.liftById("deadlift").name], [undefined, "Deadlift"]);
});
clientTest("coming back to an open app brings the list up to date", async () => {
  const w = await open();
  localStorage.setItem(P + "lifts", JSON.stringify(JSON.parse(localStorage.getItem(P + "lifts")).filter(l => l.id !== "plank")));
  localStorage.removeItem(P + "library");
  w.resync();
  ok(w.liftById("plank"));
});
clientTest("merging an old backup catches it up before combining", async () => {
  const w = await open();
  const b = backupOf(w);
  b.library = { seedRev:1 }; b.lifts.forEach(l => { delete l.t; });
  lift(b.lifts, "deadlift").name = "My Trap Bar Pull";
  b.sessions = [{id:"os", date:"2026-01-01", entries:[{liftId:"deadlift", name:"My Trap Bar Pull", sets:[{weight:1, reps:1}]}]}];
  restore(w, b, "merge");
  eq([sessionIds(w), w.liftById("deadlift").nick], [["deadlift"], "My Trap Bar Pull"]);
});
clientTest("a restore that fails leaves the library record alone", async () => {
  const w = await open();
  const b = backupOf(w);
  b.library.notSame = ["a|b"];
  b.sessions = [{id:"s", date:"2026-01-01", entries:[]}];
  const before = localStorage.getItem(P + "library");
  const real = w.Storage.prototype.setItem;
  w.Storage.prototype.setItem = function(k, v){ if(k === P + "sessions") throw new Error("quota"); return real.call(this, k, v); };
  restore(w, b, "merge");
  w.Storage.prototype.setItem = real;
  eq(localStorage.getItem(P + "library"), before);
});

// ---------- second review ----------
// Two clients who each renamed Deadlift their own way.
async function renamedBackup(name, sessionId){
  const lifts = await stored();
  lift(lifts, "deadlift").name = name;
  const w = await open(() => {
    localStorage.setItem(P + "lifts", JSON.stringify(lifts)); noLibrary();
    localStorage.setItem(P + "sessions", JSON.stringify([{id:sessionId, date:"2026-01-01", entries:[{liftId:"deadlift", name, sets:[{weight:1, reps:1}]}]}]));
  });
  const b = backupOf(w); b.build = "client";
  return b;
}
const logged = w => j(w, "state.sessions.map(s => s.id + ':' + shownName(s.entries[0].liftId)).sort()");
clientTest("restoring two people's backups repeatedly makes no extra copies", async () => {
  const a = await renamedBackup("Sumo Pull", "sa"), b = await renamedBackup("Snatch Grip", "sb");
  const w = await open();
  const n = state(w).lifts.length;
  for(const x of [a, b, b, a, b]) restore(w, x, "merge");
  eq(state(w).lifts.length, n);
  eq(logged(w), ["sa:Sumo Pull", "sb:Sumo Pull"]);
});
trainerTest("clients' backups never add names or copies to the trainer's list", async () => {
  const a = await renamedBackup("Sumo Pull", "sa"), b = await renamedBackup("Snatch Grip", "sb");
  const w = await open();
  const n = state(w).lifts.length;
  for(const x of [a, b, b, a, b]) restore(w, x, "merge");
  eq([state(w).lifts.length, logged(w)], [n, ["sa:Deadlift", "sb:Deadlift"]]);
  restore(w, b, "replace");
  eq([state(w).lifts.length, logged(w)], [n, ["sb:Deadlift"]]);
});
clientTest("changing a nickname, then merging an older backup, keeps the newer one", async () => {
  const old = await renamedBackup("Sumo Pull", "sa");
  const w = await open();
  restore(w, old, "merge");
  w.openLiftForm({ id:"deadlift" }); q(w, "#f_nick").value = "Hex Bar Pull"; w.saveMine("deadlift");
  restore(w, old, "merge");
  eq(w.liftById("deadlift").nick, "Hex Bar Pull");
});
trainerTest("a backup with no lifts leaves the list alone", async () => {
  const w = await open();
  w.eval("liftById('plank').description = 'mine'; saveLifts(state.lifts)");
  const b = backupOf(w); b.build = "client"; b.lifts = [];
  restore(w, b, "merge");
  eq(w.liftById("plank").description, "mine");
});
trainerTest("merging an older backup doesn't reopen a settled question", async () => {
  let w = await open();
  w.eval("liftById('plank').description = 'mine'; saveLifts(state.lifts)");
  await publish(list => { lift(list, "plank").description = "theirs"; });
  w = await reload();
  const old = backupOf(w);
  w.keepMine("plank");
  restore(w, old, "merge");
  eq(state(w).library.conflicts, []);
});
