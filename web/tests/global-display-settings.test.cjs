const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("node:vm");

const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
const ranges = app.slice(app.indexOf("const widthRanges ="), app.indexOf("const initialNativeDisplaySettings ="));
const initial = app.slice(app.indexOf("const initialNativeDisplaySettings ="), app.indexOf("let pinnedTabs = [];"));
const bridge = app.slice(app.indexOf("function nativeDisplayBridge()"), app.indexOf("async function api("));
const apply = app.slice(app.indexOf("window.workspaceApplyDisplaySettings ="), app.indexOf("async function restoreDisplaySizes"));

function setup(extra = {}) {
  const record = {applied: [], remembered: [], resized: 0};
  const lines = {value: "4", options: ["2", "3", "4", "5", "6", "8", "10"].map(value => ({value}))};
  const context = {
    window: {}, clientParams: new URLSearchParams(), displaySizes: {}, draftLines: 4, displayRevision: 0, fileDefaultHost: "", hiddenAgents: [],
    displayChoices: {chat: [12, 16, 18], "chat-width": [720, 960, 0], "sidebar-width": [248, 320], terminal: [10, 12]},
    $: id => id === "input-lines" ? lines : {},
    remember: (key, value) => record.remembered.push([key, JSON.parse(JSON.stringify(value))]),
    applyDisplaySize: module => record.applied.push(module),
    resizeDraft: () => { record.resized++; },
    ...extra,
  };
  vm.createContext(context);
  vm.runInContext(ranges, context);
  return {context, record, lines};
}

test("custom widths survive startup, broadcast and full width reset", () => {
  const {context} = setup();
  const sizes = {"sidebar-width": 317, "chat-width": 913};
  context.clientParams = new URLSearchParams({displaySettings: JSON.stringify({sizes})});
  vm.runInContext(initial + apply, context);
  assert.deepEqual({...context.displaySizes}, sizes);
  context.window.workspaceApplyDisplaySettings({sizes: {"sidebar-width": 389, "chat-width": 0}});
  assert.deepEqual({...context.displaySizes}, {"sidebar-width": 389, "chat-width": 0});
  for (const [sidebar, chat] of [[247, 299], [4097, 16385], [256.5, "713"]]) {
    context.window.workspaceApplyDisplaySettings({sizes: {"sidebar-width": sidebar, "chat-width": chat}});
    assert.deepEqual({...context.displaySizes}, {});
  }
});

test("native display settings baked into the page URL replace per-host local values", () => {
  const {context} = setup();
  context.clientParams = new URLSearchParams({displaySettings: JSON.stringify({sizes: {chat: 18, terminal: 99}, draftLines: 5})});
  vm.runInContext(initial, context);
  assert.deepEqual(JSON.parse(JSON.stringify(context.displaySizes)), {chat: 18});
  assert.equal(context.draftLines, 5);
});

test("the native display-settings bridge sends set and request messages", () => {
  const sent = [];
  const {context} = setup({
    window: {webkit: {messageHandlers: {workspaceDisplaySettings: {postMessage: message => sent.push(message)}}}},
    displaySizes: {chat: 18}, draftLines: 5,
  });
  vm.runInContext(bridge, context);
  vm.runInContext("sendNativeDisplaySettings(); requestNativeDisplaySettings();", context);
  assert.deepEqual(sent.map(message => JSON.parse(message)), [
    {action: "set", sizes: {chat: 18}, draftLines: 5, fileHost: "", hiddenAgents: []},
    {action: "request"},
  ]);
});

test("the Android bridge uses workspaceNative.displaySettings", () => {
  const sent = [];
  const {context} = setup({window: {workspaceNative: {displaySettings: message => sent.push(message)}}});
  vm.runInContext(bridge, context);
  vm.runInContext("sendNativeDisplaySettings();", context);
  assert.equal(JSON.parse(sent[0]).action, "set");
});

test("settings broadcast from the native client are applied to the page", () => {
  const {context, record, lines} = setup();
  const {window} = context;
  context.window = window;
  vm.runInContext(apply, context);
  assert.equal(window.workspaceApplyDisplaySettings(JSON.stringify({action: "set", sizes: {chat: 16, terminal: 12}, draftLines: 5})), true);
  assert.equal(context.displaySizes.chat, 16);
  assert.equal(context.displaySizes.terminal, 12);
  assert.ok(record.applied.includes("chat") && record.applied.includes("terminal"));
  assert.equal(context.draftLines, 5);
  assert.equal(lines.value, "5");
  assert.ok(record.resized > 0);
  assert.ok(record.remembered.some(([key]) => key === "bridge-display-settings"));
});

test("the page reads the saved file host and native host choices", () => {
  const {context} = setup();
  context.clientParams = new URLSearchParams({
    displaySettings: JSON.stringify({sizes: {}, draftLines: 4, fileHost: "build-box"}),
    hostChoices: JSON.stringify(["gpu-box", {key: "build-box", label: "Build box"}, "gpu-box"]),
  });
  vm.runInContext(initial, context);
  assert.equal(vm.runInContext("fileDefaultHost", context), "build-box");
  assert.deepEqual(JSON.parse(vm.runInContext("JSON.stringify(hostChoices)", context)), [
    {key: "gpu-box", label: "gpu-box"}, {key: "build-box", label: "Build box"},
  ]);
});

test("Mac display settings also carry the shared workspace layout", () => {
  const sent = [];
  const {context} = setup({
    displayClient: "mac",
    workspaceLayout: {project: true, info: false, filesWidth: 320},
    focusLayout: true,
    FileBrowser: {opened: () => true},
    window: {webkit: {messageHandlers: {workspaceDisplaySettings: {postMessage: message => sent.push(message)}}}},
  });
  vm.runInContext(bridge, context);
  vm.runInContext("sendNativeDisplaySettings({seedLayout: true})", context);
  assert.deepEqual(JSON.parse(sent[0]), {
    action: "set", sizes: {}, draftLines: 4, fileHost: "", hiddenAgents: [],
    layout: {project: true, info: false, filesWidth: 320},
    focusLayout: true, filesOpen: true, seedLayout: true,
  });
});

test("hiding providers resets an inactive filter and keeps all and shell accessible", () => {
  const kinds = ["codex", "claude", "agy"];
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, {classList: {toggle(key, value) { this[key] = value; }}});
    return nodes.get(id);
  };
  const state = {filter: "claude"};
  get("filters").querySelector = key => get(key.split('"')[1]);
  const {context, record} = setup({$: get, state, agentKinds: kinds, updateFilter: filter => state.filter = filter});
  vm.runInContext(app.slice(app.indexOf("function applyAgentVisibility("), app.indexOf('$("agent-visibility").addEventListener')) + apply, context);
  context.window.workspaceApplyDisplaySettings({hiddenAgents: ["claude", "codex", "claude", "shell", "all"]});
  assert.equal(state.filter, "all");
  assert.equal(get("new-claude").hidden, true);
  assert.equal(get("show-claude").checked, false);
  assert.equal(get("codex").hidden, true);
  assert.equal(get("new-agy").classList.primary, true);
  assert.deepEqual(record.remembered.at(-1), ["bridge-hidden-agents", ["codex", "claude"]]);
  context.window.workspaceApplyDisplaySettings({hiddenAgents: kinds});
  assert.equal(get("new-shell").hidden, false);
  assert.equal(get("new-shell").classList.primary, true);
  context.window.workspaceApplyDisplaySettings({hiddenAgents: []});
  assert.equal(get("new-codex").classList.primary, true);
  assert.equal(get("show-claude").checked, true);
});

test("a pinned size overrides the initial value, then accepts live broadcasts", () => {
  const {context} = setup();
  const payload = {sizes:{chat:18,terminal:12},sizeDefaults:{chat:16,terminal:99}};
  context.clientParams = new URLSearchParams({displaySettings: JSON.stringify(payload)});
  vm.runInContext(initial + apply, context);
  assert.deepEqual({...context.displaySizes}, {chat:16,terminal:12});
  context.window.workspaceApplyDisplaySettings(payload);
  assert.deepEqual({...context.displaySizes}, {chat:16,terminal:12});
  context.window.workspaceApplyDisplaySettings(payload);
  assert.deepEqual({...context.displaySizes}, {chat:18,terminal:12});
});
