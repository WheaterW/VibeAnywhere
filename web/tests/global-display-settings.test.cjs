const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("node:vm");

const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
const theme = {mode: "system", light: "classic", dark: "vscode"};
const ranges = app.slice(app.indexOf("const widthRanges ="), app.indexOf("const initialNativeDisplaySettings ="));
const initial = app.slice(app.indexOf("const initialNativeDisplaySettings ="), app.indexOf("let pinnedTabs = [];"));
const bridge = app.slice(app.indexOf("function nativeDisplayBridge()"), app.indexOf("async function api("));
const apply = app.slice(app.indexOf("window.workspaceApplyDisplaySettings ="), app.indexOf("async function restoreDisplaySizes"));

function setup(extra = {}) {
  const record = {applied: [], remembered: [], resized: 0};
  const lines = {value: "4", options: ["2", "3", "4", "5", "6", "8", "10"].map(value => ({value}))};
  const context = {
    workspaceTheme: {settings: theme}, window: {}, clientParams: new URLSearchParams(), displaySizes: {}, draftLines: 4, displayRevision: 0, fileDefaultHost: "", hiddenAgents: [],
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
    {action: "set", sizes: {chat: 18}, draftLines: 5, fileHost: "", hiddenAgents: [], theme},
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
    action: "set", sizes: {}, draftLines: 4, fileHost: "", hiddenAgents: [], theme,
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

function themedWorkspace({initialTheme, saved, dark = false, android} = {}) {
  const element = value => ({
    value, dataset: {accent: value}, addEventListener(name, fn) { this[name] = fn; },
    setAttribute(name, state) { this[name] = state; },
  });
  const buttons = values => Object.fromEntries(values.map(value => [value, element(value)]));
  const modes = buttons(["light", "dark", "system"]);
  const lightShades = buttons(["white", "soft", "gray", "ivory"]);
  const shades = buttons(["graphite","ash","slate","warm"]);
  const colors = buttons(["classic", "vscode", "teal", "violet", "rose", "amber"]);
  const nodes = {
    "light-options": {}, "dark-options": {},
    "light-shade": {querySelectorAll: () => Object.values(lightShades)},
    "dark-shade": {querySelectorAll: () => Object.values(shades)},
    "theme-mode": {querySelectorAll: () => Object.values(modes)},
    "theme-accent": {querySelectorAll: () => Object.values(colors)},
    "theme-reset": element(), "theme-accent-label": element(),
  };
  const media = {...element(), matches: dark};
  const root = element(), sent = [], terminalSchemes = [];
  const {context, record} = setup({
    $: id => nodes[id], document: {documentElement: root}, window: {...element(), workspaceNative: android},
    setTerminalScheme(mode) { terminalSchemes.push(mode); },
    stored: () => saved, uiText: text => text, initialNativeDisplaySettings: {theme: initialTheme},
    matchMedia: () => media, sendNativeDisplaySettings() { sent.push(JSON.parse(JSON.stringify(context.themeState.settings))); },
  });
  const source = app.slice(app.indexOf("function initWorkspaceTheme("), app.indexOf("function nativeDisplayBridge("));
  vm.runInContext(source + "this.themeState = workspaceTheme;\n" + apply, context);
  return {modes, colors, shades, lightShades, nodes, media, root: root.dataset, sent, record, terminalSchemes, reset: nodes["theme-reset"],
    receive: context.window.workspaceApplyDisplaySettings};
}

test("each mode remembers its own accent and resets only the active one", () => {
  const {modes, colors, root, sent, reset, record, terminalSchemes} = themedWorkspace();
  assert.deepEqual(root, {scheme: "light", accent: "classic"});
  colors.teal.click();
  modes.dark.click();
  assert.deepEqual(root, {scheme: "dark", accent: "vscode"});
  colors.rose.click();
  modes.light.click();
  assert.equal(root.accent, "teal");
  assert.deepEqual(terminalSchemes, ["light", "dark", "light"]);
  reset.click();
  assert.equal(reset.disabled, true);
  assert.equal(colors.classic["aria-pressed"], "true");
  const last = {mode: "light", light: "classic", dark: "rose"};
  assert.deepEqual(sent.at(-1), last);
  assert.deepEqual(record.remembered.at(-1), ["bridge-theme", last]);
  const restored = themedWorkspace({saved: last});
  restored.modes.dark.click();
  assert.equal(restored.root.accent, "rose");
});

test("system appearance follows changes without writing preferences or echoing native broadcasts", () => {
  const {root, media, modes, sent, receive, colors} = themedWorkspace({initialTheme: theme, saved: {mode: "dark"}});
  assert.equal(root.scheme, "light");
  media.matches = true;
  media.change();
  assert.deepEqual(root, {scheme: "dark", accent: "vscode"});
  assert.equal(modes.system["aria-pressed"], "true");
  colors.violet.click();
  assert.deepEqual(sent, [{...theme, dark: "violet"}]);
  receive({theme: {...theme, mode: "dark", dark: "teal"}});
  media.matches = false;
  media.change();
  receive({sizes: {}});
  assert.deepEqual(root, {scheme: "dark", accent: "teal"});
  assert.equal(sent.length, 1);
  assert.equal(themedWorkspace({initialTheme: theme, android: {systemDark: () => true}}).root.scheme, "dark");
});

test("invalid appearance settings never become document attributes", () => {
  const {root, modes} = themedWorkspace({saved: {mode: "bogus", light: "constructor", dark: []}});
  assert.deepEqual(root, {scheme: "light", accent: "classic"});
  modes.dark.click();
  assert.equal(root.accent, "vscode");
});

test("dark background persists across system transitions independently of accent",()=>{
  const {modes, shades, colors, media, root, sent}=themedWorkspace({dark:true});
  assert.equal(shades.ash["aria-pressed"], "true");
  assert.equal(themedWorkspace({saved:{mode:"dark",shade:"graphite"}}).shades.graphite["aria-pressed"], "true");
  modes.system.click(); shades.ash.click(); colors.teal.click();
  media.matches=false; media.change(); assert.equal(root.scheme,"light");
  media.matches=true; media.change(); assert.equal(root.shade,"ash");
  assert.equal(root.accent,"teal");
  const restored=themedWorkspace({dark:true,initialTheme:sent.at(-1)});
  assert.equal(restored.shades.ash["aria-pressed"],"true");
  assert.equal(restored.root.shade,"ash");
  assert.equal(themedWorkspace({saved:{shade:"unknown"}}).root.shade,undefined);
});

test("a width broadcast only applies changed settings, including resets", () => {
  const sizes = {chat: 16, terminal: 12, "sidebar-width": 320};
  const {context, record} = setup({displaySizes: {...sizes}});
  vm.runInContext(apply, context);
  const send = sizes => context.window.workspaceApplyDisplaySettings({sizes, draftLines: 4});
  send(sizes);
  assert.deepEqual(record.applied, []);
  send({...sizes, "sidebar-width": 360});
  assert.deepEqual(record.applied, ["sidebar-width"]);
  send({chat: 16, terminal: 12});
  assert.deepEqual(record.applied, ["sidebar-width", "sidebar-width"]);
  assert.equal(record.resized, 0);
});

test("light and dark backgrounds survive system switches, native sync and accent resets", () => {
  const {modes, colors, shades, lightShades, nodes, media, root, sent, receive, reset} =
    themedWorkspace({saved: {mode: "system", shade: "slate"}});
  assert.equal(lightShades.soft["aria-pressed"], "true");
  assert.equal(nodes["dark-options"].hidden, true);
  colors.violet.click();
  lightShades.ivory.click();
  assert.equal(root.shade, "ivory");
  media.matches = true;
  media.change();
  assert.equal(nodes["light-options"].hidden, true);
  assert.equal(nodes["dark-options"].hidden, false);
  assert.equal(root.shade, "slate");
  shades.graphite.click();
  modes.light.click();
  reset.click();
  assert.equal(root.shade, "ivory");
  assert.equal(root.accent, "classic");
  assert.equal(nodes["light-options"].hidden, false);
  const saved = sent.at(-1);
  assert.equal(saved.lightShade, "ivory");
  assert.equal(saved.shade, "graphite");
  const restored = themedWorkspace({saved});
  assert.equal(restored.root.shade, "ivory");
  restored.modes.dark.click();
  assert.equal(restored.root.shade, "graphite");
  const count = sent.length;
  receive({theme: {...saved, lightShade: "white"}});
  assert.equal(root.shade, "white");
  receive({theme: {...saved, lightShade: "slate"}});
  assert.equal(root.shade, undefined);
  assert.equal(lightShades.soft["aria-pressed"], "true");
  assert.equal(sent.length, count);
});
