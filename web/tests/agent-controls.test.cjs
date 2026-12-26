const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");
const source = ["agent-controls", "delivery"].map(name =>
  readFileSync(join(__dirname, "../static/" + name + ".js"), "utf8")).join("\n");

function setup() {
  let now = 0, interval;
  const timers = new Map(), sent = [];
  const session = {kind: "codex", token: "test", host: "local", id: "same"};
  const socket = {readyState: 1, send: data => sent.push(JSON.parse(data)), close: () => sent.push("close")};
  const view = {socket, terminal: {paste: text => view.capturePaste(text)}};
  const env = {
    state: {current: session}, activeView: view, WebSocket: {OPEN: 1}, window: {dispatchEvent() {}},
    Event, crypto: require("node:crypto").webcrypto, encoder: new TextEncoder(), performance: {now: () => now},
    updateConnectionControls() {}, Conversation: {trackInput() {}}, serverClockOffset: 0,
    requiresTerminalInput: () => view.terminalAttention, waitForSubmission() {}, document: {},
    setTimeout(fn, delay) {timers.set(delay, fn); return delay;}, clearTimeout(id) {timers.delete(id);},
    setInterval(fn) {interval = fn;}, clearInterval() {},
    $: () => ({open: true}), Approval: {}, terminalScreen: () => env.rows,
    keys: {Down: "down", Up: "up", Enter: "enter"}, inputBytes: key => sent.push(key),
  };
  const helpers = vm.runInNewContext(source + "\n({agentMenu,agentFooter,usageRows,AgentControls,Delivery})", env);
  const {AgentControls: controls, Delivery: delivery} = helpers;
  controls.render = controls.toolbar = () => {};
  const start = () => delivery.start(view, {session, socket, token: session.token, text: "draft"}, true);
  const ack = stage => delivery.receive(view, JSON.stringify({type: "receipt", id: sent[0].id, stage}));
  return {env, sent, start, ack, controls, delivery, view, session, socket, timers, ...helpers,
    tick: value => {now = value; interval();}};
}

const picker = ["Select Model and Effort", "› 1. model-a (current)", "  2. model-b",
  "Press enter to confirm or esc to go back"];

test("only unambiguous CLI pickers qualify for control", () => {
  const {agentMenu} = setup();
  assert.equal(agentMenu(picker).selected, 0);
  assert.equal(agentMenu(["Select Reasoning Level for model-b", "  1. Low", "› 2. High", picker[3]]).selected, 1);
  assert.equal(agentMenu(["Select model", "❯ 1. Default", "  2. Other", "Enter to confirm · Esc to cancel"]).selected, 0);
  assert.equal(agentMenu(picker.slice(0, 3)), null);
  assert.equal(agentMenu([picker[0], "Do you want to proceed?", ...picker.slice(1)]), null);
  assert.equal(agentMenu([picker[0], "› 1. first", "› 2. second", picker[3]]), null);
  assert.equal(agentMenu([picker[0], "› 1. first", "  3. third", picker[3]]), null);
});

test("the confirmed option must match the live cursor, connection and host", () => {
  const {controls, session, socket, view, env, agentMenu, sent} = setup();
  env.rows = picker;
  const ctx = controls.current = {...session, session, socket, view, phase: "menu", menu: agentMenu(picker), command: "model"};
  controls.choose(ctx, ctx.menu, 1);
  controls.confirm(ctx, ctx.menu);
  assert.deepEqual(sent, ["down"]);
  env.rows = [picker[0], "  1. model-a (current)", "› 2. model-b", picker[3]];
  controls.observe(env.rows);
  assert.equal(ctx.menu.selected, 1);
  session.host = "another";
  controls.confirm(ctx, ctx.menu);
  assert.deepEqual(sent, ["down"]);
  session.host = "local";
  controls.confirm(ctx, ctx.menu);
  controls.confirm(ctx, ctx.menu);
  assert.deepEqual(sent, ["down", "enter"]);
});

test("usage excludes context percentages and stale session footers", () => {
  const {usageRows, agentFooter} = setup();
  const rows = usageRows(["Context window: 90% left", "Current session", "██ 18% used", "Resets tomorrow",
    "│ Weekly limit: 0% left │", "Daily limit: 101% left"]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].remaining, 82);
  assert.equal(rows[0].resetText, "Resets tomorrow");
  assert.equal(rows[1].remaining, 0);
  const id = "00000000-0000-4000-8000-000000000001";
  const footer = [id + " · model high · /project"];
  assert.equal(agentFooter(footer, "codex", id), "model high");
  assert.equal(agentFooter(footer, "codex", "another"), "");
});

test("an acknowledgement cannot submit twice or regress the write stage", () => {
  const {start, ack, sent, view, timers, env} = setup();
  start();
  ack("received"); ack("pasted"); ack("pasted");
  const enter = timers.get(350);
  enter(); enter(); ack("written"); ack("pasted");
  assert.deepEqual(sent.map(f => f.phase), ["paste", "enter"]);
  assert.equal(view.submission.stage, "written");
  assert.ok(view.submission.committed);
  assert.ok(!JSON.stringify(env.window.workspaceTimingStats()).includes("draft"));
});

test("lost receipt or an approval between paste and enter never replays input", () => {
  for (const approval of [true, false]) {
    const {start, ack, sent, view, timers, delivery} = setup();
    start();
    if (approval) {
      ack("pasted");
      view.terminalAttention = true;
      timers.get(350)();
    } else timers.get(10000)();
    assert.ok(view.submission.waiting);
    view.socket = {...view.socket};
    delivery.connected(view);
    ack("pasted");
    assert.deepEqual(sent.map(f => f.phase), ["paste", "check"]);
    assert.equal(sent[0].id, sent[1].id);
  }
});

test("only a stale visible connection is closed, and ping never reaches the PTY", () => {
  const {view, socket, delivery, tick, sent, env} = setup();
  delivery.monitor(view, socket, () => sent.push("reconnect"));
  env.document.hidden = true;
  tick(18000);
  assert.equal(sent.length, 0);
  env.document.hidden = false;
  tick(24000);
  tick(36000);
  assert.deepEqual(sent, [{type:"ping"}, "reconnect", "close"]);
});

function closing(command, phase, rows) {
  const fixture = setup();
  const {env, controls, socket, session, view, agentMenu} = fixture;
  env.keys.Escape = "esc";
  env.$ = () => ({open: true, close() {}});
  env.rows = rows;
  env.terminalPromptNeedsAttention = () => false;
  env.readTerminalApproval = lines => lines.includes("Approval");
  controls.current = {...session, session, socket, view, command, phase, menu: agentMenu(rows), before: "/" + command};
  return fixture;
}

test("closing reasoning and its known parent unwinds one observed level at a time", () => {
  const child = ["Select Reasoning Level for model-b", "  1. Low", "› 2. High", picker[3]];
  const {controls,view,sent,agentMenu} = closing("model","menu",child);
  controls.current.parentMenu = agentMenu(picker).key;
  controls.close(true);
  controls.observe(child);
  assert.deepEqual(sent, ["esc"]);
  controls.observe(picker);
  controls.observe(picker);
  controls.observe(["› Ask Codex to do anything"]);
  assert.deepEqual(sent, ["esc","esc"]);
  assert.equal(view.agentLock, false);
});

test("delayed usage overlays close once and idle, approvals or switched tabs receive no key", () => {
  const overlay = ["Current session", "██ 24% used", "Esc to close"];
  const {controls,sent,view} = closing("usage","response",["/usage"]);
  controls.close(true);
  controls.observe(overlay);
  controls.observe(overlay);
  controls.observe(["❯ "]);
  assert.deepEqual(sent, ["esc"]);
  assert.equal(view.agentLock, false);
  for (const rows of [["Approval", ...overlay], ["Working · esc to interrupt"], ["› "], ["Esc to close"]]) {
    const other = closing("usage","result",rows);
    other.controls.current.usageOverlay = true;
    other.controls.close(true);
    assert.deepEqual(other.sent, []);
  }
  const switched = closing("model","menu",picker);
  switched.view.socket = {...switched.socket};
  switched.controls.close(true);
  assert.deepEqual(switched.sent, []);
});

test("Fast requires a new completion, then waits for confirmation", () => {
  const {controls, sent, view} = closing("fast","echo",[]);
  controls.commandEcho = () => true;
  controls.observe(["› /fast"]);
  assert.deepEqual(sent, []);
  controls.observe(["› /fast"," /fast  toggle fast mode"]);
  assert.deepEqual(sent, ["enter"]);
  assert.equal(controls.current.phase, "response");
  controls.observe(["• Fast mode is now on"]);
  assert.equal(controls.current.phase, "result");
  assert.equal(view.agentModel, undefined);
});

test("only observed model and effort changes update non-Codex labels", () => {
  const {controls,view,session,agentFooter} = closing("model","confirm",[]);
  session.kind = "claude";
  controls.observe(["⎿ Set model to Sonnet"]);
  assert.equal(view.agentModel, "Sonnet");
  assert.equal(agentFooter(["Model: Gemini · Effort: High"], "agy"), "Gemini · High");
});

test("restored pre-Enter snapshot can reconcile a server write without sending another key", () => {
  const {start, sent, view, delivery, env, timers} = setup();
  start();
  const pending = view.submission;
  let checked = 0;
  env.waitForSubmission = () => checked++;
  delivery.uncertain(view);
  view.socket = {...view.socket};
  delivery.connected(view);
  delivery.receive(view, JSON.stringify({type:"receipt",id:pending.requestId,stage:"written",enteredAt:42}));
  assert.equal(pending.committed,42);
  assert.equal(checked,1);
  timers.get(1200)();
  assert.equal(checked,2);
  view.submission = null;
  timers.get(3000)();
  assert.equal(checked,2);
  assert.deepEqual(sent.map(f=>f.phase),["paste","check"]);
});
