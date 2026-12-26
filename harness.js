// Test harness for Iron Log. Runs the app's JavaScript in a Node sandbox with an
// in-memory localStorage and a fake DOM, so logic can be driven without a browser.
//
// Setup: put this file next to the app saved as index.html (or pass opts.file), then:
//
//   const { load } = require('./harness');
//   const app = load();                    // full build
//   const client = load({ client: true }); // client build (flips the flag in memory)
//   app.run("useStarter(0); saveWorkoutForm()");   // run code inside the app
//   app.j('state.workouts')                         // run and get JSON back
//   app.appEl.innerHTML                             // what the page rendered
//   app.toasts                                      // toast elements shown
//   app.store                                       // the fake localStorage contents
//
// opts: file, client, store (reuse a storage object to simulate a reload),
//       navigator (mock share sheet / clipboard), extra (extra sandbox globals).
// Note: Math.random is real. For repeatable runs, override it inside the app
// (e.g. app.sb.__rnd = mySeededFn; app.run('Math.random = __rnd')).
const fs = require('fs');
const vm = require('vm');

function load(opts = {}) {
  let html = fs.readFileSync(opts.file || 'index.html', 'utf8');
  if (opts.client) {
    if (html.split('const CLIENT_MODE = false;').length !== 2) throw new Error('flag not found exactly once');
    html = html.replace('const CLIENT_MODE = false;', 'const CLIENT_MODE = true;');
  }
  const js = html.match(/<script>([\s\S]*)<\/script>/)[1];
  const store = opts.store || {};
  const appEl = { innerHTML: '' };
  const pickerEl = { innerHTML: '' };
  const toasts = [];
  const anchors = [];
  const ls = {
    fail: false, // set true to simulate a full / blocked storage
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { if (ls.fail) throw new Error('quota'); store[k] = String(v); },
    removeItem: k => { delete store[k]; }
  };
  const sandbox = {
    console, localStorage: ls, setTimeout: () => 0, __confirm: true, __copyOk: true,
    File, Blob, URL,
    confirm: () => sandbox.__confirm,
    window: { scrollTo() {}, matchMedia: () => ({ matches: false }), navigator: {} },
    document: {
      getElementById: id => id === 'app' ? appEl
        : id === 'picker-results' ? pickerEl
        : id === 'share-text' ? (sandbox.__shareEl || null)
        : (sandbox.__els && sandbox.__els[id]) || null,   // set sandbox.__els = {id: {value/checked}} to fake form fields
      createElement: () => { const el = { remove() {}, click() { el.clicked = true; } }; return el; },
      body: { appendChild: el => (el.id === 'toast' ? toasts : anchors).push(el) },
      execCommand: () => sandbox.__copyOk
    }
  };
  if (opts.navigator) sandbox.navigator = opts.navigator;
  Object.assign(sandbox, opts.extra || {});
  vm.createContext(sandbox);
  vm.runInContext(js, sandbox);
  const run = c => vm.runInContext(c, sandbox);
  const j = c => JSON.parse(run('JSON.stringify(' + c + ')'));
  return { sb: sandbox, run, j, appEl, pickerEl, store, ls, toasts, anchors };
}
module.exports = { load };
