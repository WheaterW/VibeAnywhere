const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");

const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
const helper = (name, next) => app.slice(app.indexOf("function " + name + "("), app.indexOf("\n" + next));

function fixture(kind = "shell") {
  const connection = {readyState: 3};
  const session = {kind, host: "local", token: "terminal", attached: true};
  const view = {socket: connection, retries: 0};
  const events = [], scheduled = [];
  const functions = vm.runInNewContext(
    helper("primarySession", "async function start(") +
    helper("sameSession", "function mobileListVisible(") +
    helper("terminalSocketClosed", "function disconnectSession(") +
    "\n({primarySession, terminalSocketClosed})", {
      state: {current: session, host: session.host}, socket: connection, WebSocket: {OPEN: 1},
      openSessions: new Map([[session, view]]),
      Approval: {reset() {}}, Conversation: {}, render() {},
      setTimeout(fn, delay) { scheduled.push({fn, delay}); return scheduled.length; },
      connectInBackground(target) { events.push(["reconnect", target]); },
      showConnectionStatus(target, status) { events.push(["status", status]); },
      disconnectSession(exited, target) { events.push(["exit", exited, target]); },
      loadCatalog() { events.push(["refresh"]); },
      openTerminal(target, host) { events.push(["open", target.token, host]); },
      start() { events.push(["launch"]); },
    });
  return {...functions, connection, session, view, events, scheduled};
}

test("a clean WebSocket close keeps the Shell token and retries the same tab", () => {
  const {terminalSocketClosed, connection, session, view, events, scheduled} = fixture();
  terminalSocketClosed(session, view, connection, 1000, null);
  assert.equal(session.token, "terminal");
  assert.equal(session.attached, true);
  assert.equal(view.socket, null);
  assert.equal(scheduled[0].delay, 1000);
  assert.equal(events[0][1], "自动重连中");
  scheduled[0].fn();
  assert.deepEqual(events.at(-1), ["reconnect", session]);
});

test("manual reconnect uses the live token after retries run out, even for a saved agent session", () => {
  const {terminalSocketClosed, primarySession, connection, session, view, events, scheduled} = fixture("codex");
  session.id = "saved";
  view.retries = 3;
  terminalSocketClosed(session, view, connection, 1001, null);
  assert.equal(scheduled.length, 0);
  assert.equal(events[0][1], "重连失败");
  primarySession(session);
  assert.deepEqual(events.at(-1), ["open", session.token, session.host]);
  assert.equal(view.retries, 0);
});

test("a dropped socket starts recovery timing and exhausting retries clears it", () => {
  const {terminalSocketClosed, connection, session, view, scheduled} = fixture();
  terminalSocketClosed(session, view, connection, 1000, null);
  const started = view.recoveryStarted;
  assert.ok(started > 0, "timing starts on disconnect");
  view.socket = {readyState: 3};
  terminalSocketClosed(session, view, view.socket, 1006, null);
  assert.equal(view.recoveryStarted, started, "keeps the original start across retries");
  assert.equal(scheduled.length, 2);
  view.retries = 3;
  view.socket = {readyState: 3};
  terminalSocketClosed(session, view, view.socket, 1006, null);
  assert.equal(view.recoveryStarted, null, "clears timing once retries run out");
});

test("an explicit remote exit removes the terminal and authorization expiry pauses retries", () => {
  for (const [code, expected] of [[4004, "exit"], [1008, "status"]]) {
    const {terminalSocketClosed, connection, session, view, events, scheduled} = fixture();
    terminalSocketClosed(session, view, connection, code, null);
    assert.equal(events[0][0], expected);
    assert.equal(scheduled.length, 0);
    if (code === 1008) assert.equal(session.token, "terminal");
  }
});

test("a socket stalled before the first PTY frame reuses the existing retry path only once", () => {
  const session = {attached: true, token: "saved", host: "local", kind: "shell"};
  const view = {terminal: {}, screen: {}, retries: 0};
  const timers = [], calls = [];
  const ctx = {openSessions: new Map([[session, view]]), state: {current: null}, location: {href: "http://localhost/"},
    Delivery: {sample() {}}, URL, URLSearchParams, WebSocket: class {close() {calls.push("close"); this.onclose({code: 1006});}},
    stopSocket() {}, render() {}, showConnectionStatus() {}, setTimeout(fn, ms) {timers.push({fn, ms}); return timers.length;},
    clearTimeout() {}, connectInBackground(s) {calls.push(s.token);}};
  vm.runInNewContext(helper("fitChatTerminal", "function dimensions(") + helper("connect", "function disconnectSession(") + "\nconnect([...openSessions.keys()][0])", ctx);
  assert.equal(timers[0].ms, 15000);
  timers.shift().fn();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 1000);
  timers[0].fn();
  assert.deepEqual(calls, ["close", "saved"]);
});

test("Codex chat has a stable canvas independent of phone size, visible terminals keep their dimensions", () => {
  const fit = vm.runInNewContext(helper("fitChatTerminal","function dimensions(") + "\nfitChatTerminal");
  const calls = [];
  const view = {mode:"chat",terminal:{resize(cols, rows){calls.push([cols, rows]);Object.assign(this,{rows,cols});}}};
  assert.ok(fit({kind:"codex"},view));
  fit({kind:"codex"},view);
  assert.equal(fit({kind:"shell"},view),false);
  view.mode = "terminal";
  assert.equal(fit({kind:"codex"},view),false);
  assert.deepEqual(calls,[[112,100]]);
});

test("the heading refreshes saved or connected chat without attaching or restarting a terminal", () => {
  const session = {kind: "codex", id: "saved", attached: false};
  const events = [];
  const button = {
    addEventListener(_, action) { this.click = action; },
    setAttribute(key, value) { this[key] = value; },
  };
  const context = {
    state: {current: session}, activeView: {mode: "chat"}, socket: null,
    WebSocket: {CONNECTING: 0, OPEN: 1}, $: () => button,
    Conversation: {session, readLatest: () => events.push("read")},
    connect: () => events.push("connect"), primarySession: () => events.push("resume"),
  };
  vm.runInNewContext(helper("canRefreshConversation", "function updateConnectionControls(") +
    app.slice(app.indexOf('$("reconnect").addEventListener('), app.indexOf('$("view-conversation").addEventListener(')), context);
  function check(action, outcome) {
    context.updateRefreshAction();
    assert.equal(button.hidden, false);
    assert.equal(button.title, action);
    assert.equal(button["aria-label"], action);
    button.click();
    assert.deepEqual(events.splice(0), [outcome]);
  }
  check("刷新对话", "read");
  session.token = "background";
  check("刷新对话", "read");
  session.attached = true;
  context.socket = {readyState: 1};
  check("刷新对话", "read");
  context.activeView.mode = "terminal";
  check("重新连接", "connect");
  context.activeView.mode = "chat";
  context.socket.readyState = 3;
  check("重新连接", "resume");
  context.socket.readyState = 0;
  context.updateRefreshAction();
  assert.equal(button.disabled, true);
});
