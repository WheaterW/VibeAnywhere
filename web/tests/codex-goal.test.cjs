const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");

const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
const helper = (name, next) => app.slice(app.indexOf("function " + name + "("), app.indexOf("\nfunction " + next + "("));
const plain = (value) => JSON.parse(JSON.stringify(value));

function load() {
  const calls = {api: [], notice: [], latest: []};
  let resolveApi, rejectApi;
  const context = {
    state: {current: {kind: "codex", host: "local", id: "thread-id"}, host: "local"},
    activeView: {observedCodexId: "observed-id"},
    openSessions: new Map(),
    Conversation: {session: null, page: null, readLatest(force) { calls.latest.push(force); }},
    api(path, options) {
      calls.api.push({path, ...options});
      return new Promise((resolve, reject) => { resolveApi = resolve; rejectApi = reject; });
    },
    notice(message, error) { calls.notice.push([message, Boolean(error)]); },
  };
  const functions = vm.runInNewContext(
    helper("codexGoalThreadId", "parseCodexGoal") +
    helper("parseCodexGoal", "submitCodexGoal") +
    helper("submitCodexGoal", "submitClaudeGoalCommand") +
    "\n({codexGoalThreadId, parseCodexGoal, submitCodexGoal})", context);
  return {...functions, context, calls, api: {
    resolve: (value) => resolveApi(value), reject: (error) => rejectApi(error)}};
}

test("parseCodexGoal routes goal commands and keeps objectives intact", () => {
  const {parseCodexGoal} = load();
  assert.equal(parseCodexGoal("/model"), null);
  assert.equal(parseCodexGoal("普通消息"), null);
  assert.deepEqual(plain(parseCodexGoal("/goal")), {action: "panel"});
  assert.deepEqual(plain(parseCodexGoal("  /goal  ")), {action: "panel"});
  assert.deepEqual(plain(parseCodexGoal("/goal 完成实验")), {action: "set", objective: "完成实验"});
  assert.deepEqual(plain(parseCodexGoal("/goal 第一行\n第二行")), {action: "set", objective: "第一行\n第二行"});
  // Only a bare management word is a command; an objective may start with the same word.
  assert.deepEqual(plain(parseCodexGoal("/goal clear the cache")), {action: "set", objective: "clear the cache"});
  assert.deepEqual(plain(parseCodexGoal("/goal clear")), {action: "clear"});
  assert.deepEqual(plain(parseCodexGoal("/goal pause")), {action: "pause"});
  assert.deepEqual(plain(parseCodexGoal("/goal resume")), {action: "resume"});
  assert.deepEqual(plain(parseCodexGoal("/goal edit 新目标")), {action: "edit", objective: "新目标"});
  assert.match(parseCodexGoal("/goal edit").error, /新的目标内容/);
});

test("codexGoalThreadId prefers the saved id, then the observed terminal id, then history", () => {
  const {codexGoalThreadId, context} = load();
  assert.equal(codexGoalThreadId(context.state.current), "thread-id");
  context.state.current.id = null;
  assert.equal(codexGoalThreadId(context.state.current), "observed-id");
  context.activeView.observedCodexId = null;
  context.Conversation.session = context.state.current;
  context.Conversation.page = {id: "page-id"};
  assert.equal(codexGoalThreadId(context.state.current), "page-id");
  context.state.current.id = "thread-id";
  assert.equal(codexGoalThreadId(context.state.current), "thread-id");
});

test("submitCodexGoal posts the RPC action and refreshes the conversation", async () => {
  const {submitCodexGoal, context, calls, api} = load();
  context.Conversation.session = context.state.current;
  let finished;
  submitCodexGoal("set", "完成实验", (error) => { finished = error; });
  assert.equal(calls.api.length, 1);
  assert.equal(calls.api[0].path, "/api/codex-goal");
  assert.equal(calls.api[0].host, "local");
  assert.deepEqual(plain(calls.api[0].data), {id: "thread-id", action: "set", objective: "完成实验"});
  await Promise.resolve();
  api.resolve({goal: {status: "active"}});
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(finished, "");
  assert.deepEqual(calls.notice, [["已设置 Codex 目标。", false]]);
  assert.deepEqual(calls.latest, [true]);
});

test("management actions omit the objective and failures reach the caller", async () => {
  const {submitCodexGoal, context, calls, api} = load();
  let finished;
  submitCodexGoal("clear", undefined, (error) => { finished = error; });
  assert.deepEqual(plain(calls.api[0].data), {id: "thread-id", action: "clear"});
  api.reject(new Error("当前 Codex 版本不支持 Goal 接口，请升级到 0.179 或更高版本。"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(finished, /0\.179/);
  assert.deepEqual(calls.latest, []);
  assert.deepEqual(calls.notice, []);
});

test("submitCodexGoal stops before the API when the session has no thread id", () => {
  const {submitCodexGoal, context, calls} = load();
  context.state.current.id = null;
  context.activeView.observedCodexId = null;
  let finished;
  submitCodexGoal("set", "完成实验", (error) => { finished = error; });
  assert.equal(calls.api.length, 0);
  assert.match(finished, /会话 ID/);
});

function claudeGoal() {
  const sent = [], tasks = [], errors = [];
  const socket = {readyState: 1};
  const activeView = {socket};
  let clock = 0;
  const context = {
    state: {current: {kind: "claude", attached: true}}, activeView,
    socket, WebSocket: {OPEN: 1}, Approval: {}, keys: {Enter: "\r"},
    requiresTerminalInput: () => false, updateConnectionControls() {}, notice() {},
    inputBytes(value) { sent.push(value); return true; },
    performance: {now: () => clock}, setTimeout(fn) { tasks.push(fn); }, clearTimeout() {},
    terminalInputDivider: /^\s*[─━]{4,}\s*$/,
  };
  const source = helper("terminalScreen", "terminalPromptNeedsAttention") +
    helper("claudeComposer", "emptyNativePrompt") + helper("submitClaudeGoalCommand", "submitCodexCommand");
  const {submitClaudeGoalCommand} = vm.runInNewContext(source + "\n({submitClaudeGoalCommand})", context);
  function render(text) {
    const lines = ["❯ /goal 旧的对话", "───────", ...("❯\u00a0" + text).split("\n"), "───────", "manual mode on"];
    activeView.terminal = {rows: lines.length, buffer: {active: {baseY: 0, cursorY: 5, cursorX: 0,
      length: lines.length, getLine: row => ({translateToString: () => lines[row],
        getCell: () => ({isInverse: () => true, isDim: () => false})})}}};
  }
  render("");
  return {sent, errors, context, render,
    start(command) { submitClaudeGoalCommand(command, error => errors.push(error)); },
    tick(ms = 70) { clock += ms; tasks.shift()(); }};
}

test("Claude Goal waits for the native slash prefix before pasting multiline text, then sends one Enter", () => {
  for (const [body, echo] of [["完成测试", "完成测试"], ["目标一\n目标二", "目标一\n  目标二"],
    ["中文\n".repeat(61).trim(), "[Pasted text #1 +60 lines]"]]) {
    const f = claudeGoal();
    f.start("/goal " + body);
    assert.deepEqual(f.sent, ["/goal "]);
    f.tick();
    assert.equal(f.sent.length, 1);
    f.render("/goal  [<condition> | clear]");
    f.tick();
    assert.deepEqual(f.sent, ["/goal ", "\x1b[200~" + body + "\x1b[201~"]);
    f.tick();
    assert.equal(f.sent.length, 2);
    f.render("/goal " + echo);
    f.tick();
    assert.equal(f.sent[2], "\r");
    assert.deepEqual(f.errors, [""]);
  }
});

test("Claude Goal does not overwrite a draft, send a partial echo or commit to a new socket", () => {
  for (const draft of ["未提交的内容", "\n第二行", "/goal 已有命令"]) {
    const f = claudeGoal();
    f.render(draft);
    f.start("/goal 新指令");
    f.tick(5100);
    assert.deepEqual(f.sent, []);
    assert.ok(f.errors[0]);
  }
  const f = claudeGoal();
  f.start("/goal 中文测试");
  f.render("/goal ");
  f.tick();
  f.render("/goal 中文");
  f.tick();
  f.context.activeView.socket = {readyState: 1};
  f.tick();
  assert.ok(f.errors[0]);
  assert.equal(f.sent.length, 2);
});

test("Goal duration retains cumulative hours and distinguishes zero from missing time", () => {
  const duration = vm.runInNewContext(helper("goalDuration","goalPanelCurrent") + "\ngoalDuration");
  assert.equal(duration(346), "00:05:46");
  assert.equal(duration(100 * 3600 + 2), "100:00:02");
  assert.equal(duration(0), "00:00:00");
  assert.equal(duration(null), "—");
});

function goalFixture() {
  const f = load();
  const nodes = {"goal-dialog": {open: true, close() { this.open = false; }}, message: {value: "", focus() {}}};
  const panel = {session: f.context.state.current, id: "thread-id"};
  let now = 100000;
  const timers = new Set();
  const tick = ms => {
    now += ms;
    for (const timer of [...timers]) { timers.delete(timer); timer(); }
  };
  const ctx = {...f.context, Date: class extends Date { static now() { return now; } },
    document: {hidden: false}, clearTimeout: fn => timers.delete(fn),
    setTimeout(fn, delay) { assert.ok(delay > 0 && delay <= 1000); timers.add(fn); return fn; },
    goalPanel: panel, $: id => nodes[id] ??= {}, positionActionPanel() {},
    resizeDraft() {}, uiLanguage: {locale: "zh-CN"}};
  nodes["goal-form"] = {querySelectorAll: () => []};
  const actions = vm.runInNewContext(app.slice(app.indexOf("function goalDuration("), app.indexOf("function openGoalPanel(")) +
    app.slice(app.indexOf("function draftGoalReminder("), app.indexOf('$("goal-remind").addEventListener')) +
    "\n({renderGoalPanel, readGoalPanel, draftGoalReminder})", ctx);
  const goal = {threadId: panel.id, revision: "v1", status: "active", objective: "检查实验"};
  return {...f, ...actions, nodes, panel, ctx, goal, timers, tick};
}

test("reopening Goal shares reads, displays the verified result immediately and rechecks old data", async () => {
  const f = goalFixture();
  const first = f.readGoalPanel(f.panel, true);
  const panel = f.ctx.goalPanel = {...f.panel, busy: false};
  const second = f.readGoalPanel(panel, true);
  assert.equal(f.calls.api.length, 1);
  f.api.resolve({goal: f.goal});
  await Promise.all([first, second]);
  assert.equal(panel.mode, "summary");
  await f.readGoalPanel(panel, true);
  assert.equal(f.calls.api.length, 1);
  f.ctx.activeView.goalCache.at -= 5000;
  const checking = f.readGoalPanel(panel, true);
  assert.equal(f.nodes["goal-objective"].textContent, f.goal.objective);
  assert.equal(panel.busy, true);
  assert.equal(f.nodes["goal-receipt"].hidden, true);
  f.api.resolve({goal: null});
  await checking;
  assert.equal(panel.mode, "compose");
  assert.equal(f.calls.api.length, 2);
});

test("a Goal reminder stays a draft, preserves existing input and cannot cross threads", async () => {
  const f = goalFixture();
  const reading = f.readGoalPanel(f.panel);
  f.api.resolve({goal: f.goal});
  await reading;
  assert.equal(f.nodes["goal-receipt"].hidden, false);
  f.nodes.message.value = "已有草稿";
  f.draftGoalReminder();
  assert.equal(f.nodes.message.value, "已有草稿");
  f.nodes.message.value = "";
  f.ctx.state.current = {...f.panel.session, id: "other"};
  f.draftGoalReminder();
  assert.equal(f.nodes.message.value, "");
  f.ctx.state.current = f.panel.session;
  f.draftGoalReminder();
  assert.match(f.nodes.message.value, /核对当前目标.*\n\n检查实验/);
  assert.equal(f.nodes["goal-dialog"].open, false);
  assert.equal(f.calls.api.length, 1);
});

test("active Goal ticks from a snapshot, keeps scroll position and rechecks without blocking", async () => {
  const f = goalFixture();
  const goal = {...f.goal, timeUsedSeconds: 0};
  const read = f.readGoalPanel(f.panel);
  f.api.resolve({goal});
  await read;
  const elapsed = () => f.nodes["goal-elapsed"].textContent;
  assert.match(elapsed(), /00:00:00/);
  f.nodes["goal-objective"].scrollTop = 71;
  f.tick(1000);
  assert.match(elapsed(), /00:00:01/);
  f.tick(28000);
  assert.match(elapsed(), /00:00:29/);
  assert.equal(f.calls.api.length, 1);
  f.tick(1000);
  assert.equal(f.calls.api.length, 2);
  assert.equal(f.panel.busy, false);
  f.api.resolve({goal: {...goal}});
  await new Promise(setImmediate);
  assert.match(elapsed(), /00:00:30/);
  assert.equal(f.nodes["goal-objective"].scrollTop, 71);
  assert.equal(f.timers.size, 1);
  f.tick(30000);
  f.api.resolve({goal: {...goal, status: "complete", revision: "v2", timeUsedSeconds: 58}});
  await new Promise(setImmediate);
  f.tick(2000);
  assert.match(elapsed(), /00:00:58/);
  assert.equal(f.timers.size, 0);
});

test("Goal set, pause, resume, replace and close do not share a clock", () => {
  const f = goalFixture();
  function saved(status, timeUsedSeconds) {
    f.panel.goal = {...f.goal, status, timeUsedSeconds};
    f.ctx.activeView.goalCache = {goal: f.panel.goal, at: f.ctx.Date.now()};
    f.renderGoalPanel(f.panel, "summary");
  }
  saved("active", 59);
  f.tick(2000);
  assert.match(f.nodes["goal-elapsed"].textContent, /00:01:01/);
  saved("paused", 61);
  f.tick(4000);
  assert.equal(f.timers.size, 0);
  saved("active", 61);
  f.tick(1000);
  assert.match(f.nodes["goal-elapsed"].textContent, /00:01:02/);
  saved("active", 0);
  f.tick(1000);
  assert.match(f.nodes["goal-elapsed"].textContent, /00:00:01/);
  f.nodes["goal-dialog"].close();
  f.tick(1000);
  assert.equal(f.timers.size, 0);
});
