const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const vm = require("node:vm");
const script = readFileSync(require("node:path").join(__dirname, "../App/WorkspaceBridge.js"), "utf8");

function fixture() {
  const sent = [], callbacks = {}, handlers = {}, timers = new Map(), sessions = new Map();
  const window = {
    workspaceReady: Promise.resolve(),
    webkit: {messageHandlers: new Proxy({}, {get: (_, name) => ({
      postMessage(value) { sent.push({name, value}); }
    })})},
    workspaceSnapshot: () => ({tabs: [], draft: "原文"}),
    workspaceRestore: async snapshot => { window.previous = snapshot; },
    addEventListener(name, fn) { handlers[name] = fn; },
    getSelection: () => "",
  };
  const sandbox = {
    openSessions: sessions, window, WebSocket: {OPEN: 1},
    document: {
      getElementById(id) { return {id, hidden: false, addEventListener(name, fn) { handlers[name] = fn; },
        setAttribute() {}}; },
      querySelectorAll() { return []; }, querySelector() { return null; },
      addEventListener(name, fn) { handlers[name] = fn; },
    },
    MutationObserver: class {
      constructor(action) { this.action = action; }
      observe(target) { callbacks[target.id] = this.action; }
    },
    setTimeout(fn, ms) { timers.set(ms, fn); return ms; }, clearTimeout(id) { timers.delete(id); },
    matchMedia: () => ({matches: true}),
    tabSummaries: () => [{key: "one"}], validPin: pin => !!pin.kind,
    savePinnedTabs() {}, restorePinnedTabs() {}, pinnedTabs: [],
  };
  vm.runInNewContext(script, sandbox);
  return {sandbox, timers, handlers, callbacks, sent, sessions, window};
}

test("iOS leaves tab reporting to the native workspace and restores drafts", async () => {
  const {sandbox, sent, window, callbacks} = fixture();
  const state = {tabs: [], draft: "hi"};
  await sandbox.installAnywhere(state);
  assert.equal(window.previous, state);
  callbacks["session-queue-status"]();
  assert.equal(sent.some(item => item.name === "workspaceTabs"), false);
  assert.equal(JSON.parse(sent.at(-1).value).draft, "原文");
});

test("reconnect checks only the original pending receipt and never sends input", async () => {
  const {sandbox, timers, sessions} = fixture();
  const view = {submission: {committed: 12345, waiting: true}, socket: {readyState: 1, send: assert.fail}};
  sessions.set("first", view);
  sessions.set("second", {submission: {waiting: true}, socket: view.socket});
  let checks = 0;
  sandbox.waitForSubmission = (source, entry) => {
    assert.equal(entry, view.submission);
    assert.equal(source, view);
    checks++;
  };
  await sandbox.installAnywhere({tabs: []});
  timers.get(1000)();
  view.submission = {committed: 12346, waiting: true};
  timers.get(4000)();
  timers.get(12000)();
  assert.equal(checks, 1);
});

test("drop captures files before the directory loads and rejects a changed destination", async () => {
  for (const change of [true, false]) {
    const {sandbox, handlers, sent} = fixture();
    const context = {directory: "/one"};
    const received = [];
    sandbox.FileBrowser = {
      opened: () => true, context, request: 1,
      async list() { context.uploadDirectory = "/one"; if (change) this.request++; },
      directoryDestination() { return {context, path: context.directory}; },
      uploadDrop(data, destination) { received.push([data.items[0].webkitGetAsEntry(), destination.path]); },
    };
    await sandbox.installAnywhere({});
    let access = true;
    const drop = handlers.drop({
      target: {closest: () => false}, preventDefault() {},
      dataTransfer: {types: ["Files"], items: [{kind: "file", getAsFile() { assert.ok(access); return "demo"; }}]},
    });
    access = false;
    await drop;
    assert.deepEqual(received, change ? [] : [["demo", "/one"]]);
    assert.equal(sent.at(-1).name === "workspaceDropFailed", change);
  }
});

test("compact chat swipe ignores vertical scrolling and horizontal code blocks", async () => {
  const {sandbox, handlers, window} = fixture();
  let backs = 0;
  window.workspaceBack = () => backs++;
  await sandbox.installAnywhere({});
  for (const [code, y] of [[true, 15], [false, 185], [false, 15]]) {
    handlers.touchstart({target: {closest: () => code}, touches: [{clientX: 35, clientY: 15}]});
    handlers.touchend({touches: [], changedTouches: [{clientX: 200, clientY: y}]});
  }
  assert.equal(backs, 1);
});

test("receipt events checkpoint background tabs without polling DOM labels", async () => {
  const {sandbox, handlers, timers, callbacks, sent, window} = fixture();
  window.workspaceReceiptEvents = true;
  await sandbox.installAnywhere({});
  assert.equal(callbacks["session-queue-status"], undefined);
  handlers["workspace-receipt"]();
  timers.get(300)();
  assert.equal(sent.at(-1).name, "workspaceCheckpoint");
});

test("current workspaces checkpoint tabs, reading position and drafts without DOM observation", async () => {
  const {sandbox, handlers, timers, callbacks, sent, window} = fixture();
  window.workspaceReceiptEvents = window.workspaceStateEvents = true;
  await sandbox.installAnywhere({});
  assert.deepEqual(Object.keys(callbacks), []);
  sent.length = 0;
  handlers["workspace-state"]();
  handlers["workspace-receipt"]();
  timers.get(300)();
  assert.equal(sent.length,1);
  assert.equal(sent[0].name,"workspaceCheckpoint");
});
