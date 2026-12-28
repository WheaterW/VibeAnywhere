const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("node:vm");

const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
const layout = app.slice(app.indexOf("function normalizeSharedLayout("), app.indexOf("function setFocusLayout("));

function fixture() {
  const calls = [];
  const width = {options: [{textContent: ""}]};
  const properties = {};
  const style = {
    setProperty: (name, value) => { properties[name] = value; },
    removeProperty: name => { delete properties[name]; },
  };
  let opened = false;
  const context = {
    displayClient: "mac", workspaceLayout: {}, focusLayout: false, filesOpenShared: false,
    sharedLayoutAvailable: false, applyingSharedLayout: false,
    FileBrowser: {opened: () => opened, open: () => { opened = true; calls.push("open"); },
      close: () => { opened = false; calls.push("close"); }},
    $: id => id === "size-chat-width" ? width : id === "workspace" ? {style} : {},
    window: {webkit: {messageHandlers: {workspaceFocus: {postMessage: value => calls.push("focus:" + value)}}}},
    remember: (key, value) => calls.push("remember:" + key), displayDefaultLabel: () => "width",
    applyWorkspaceLayout: () => calls.push("apply"),
  };
  vm.createContext(context);
  vm.runInContext(layout, context);
  return {context, calls, width, properties, opened: () => opened};
}

test("a shared Mac layout updates panels, focus, file sidebar and width together", () => {
  const {context, calls, width, properties, opened} = fixture();
  const result = vm.runInContext(`applySharedWorkspaceLayout({
    layout: {project: true, info: true, filesWidth: 280},
    focusLayout: true, filesOpen: true,
  })`, context);
  assert.equal(result, true);
  assert.deepEqual(JSON.parse(JSON.stringify(context.workspaceLayout)),
    {project: true, info: true, filesWidth: 280});
  assert.equal(context.focusLayout, true);
  assert.equal(context.filesOpenShared, true);
  assert.equal(context.sharedLayoutAvailable, true);
  assert.equal(context.applyingSharedLayout, false);
  assert.equal(width.options[0].textContent, "width");
  assert.equal(properties["--file-sidebar-width"], "280px");
  assert.ok(calls.includes("open"));
  assert.ok(calls.includes("remember:bridge-layout"));
  assert.ok(calls.includes("focus:true"));
  assert.ok(calls.includes("apply"));
  assert.ok(opened());
});

test("a shared Mac layout closes an open file sidebar and invalid layout is ignored", () => {
  const {context, calls} = fixture();
  context.FileBrowser.open();
  calls.length = 0;
  const result = vm.runInContext(`applySharedWorkspaceLayout({
    layout: {project: false, info: false}, filesOpen: false,
  })`, context);
  assert.equal(result, true);
  assert.equal(context.workspaceLayout.project, false);
  assert.equal(context.workspaceLayout.info, false);
  assert.equal(context.filesOpenShared, false);
  assert.deepEqual(calls.filter(value => value === "close"), ["close"]);
  assert.equal(vm.runInContext("applySharedWorkspaceLayout({layout: 'bad'})", context), false);
});

test("focus broadcasts preserve an independent preview's manual zoom", () => {
  const {context} = fixture();
  const applied = [];
  Object.assign(context, {
    displaySizes: {}, displayChoices: {pdf: [100, 125]}, displayRevision: 0, receivedDisplay: true,
    validDisplaySize: (_, choices, size) => choices.includes(size),
    applyDisplaySize: () => applied.push(context.displaySizes.pdf ?? 100),
  });
  vm.runInContext(app.slice(app.indexOf("window.workspaceApplyDisplaySettings ="),
    app.indexOf("async function restoreDisplaySizes(")), context);
  const broadcast = (pdf, focusLayout) => context.window.workspaceApplyDisplaySettings({sizes: {pdf}, layout: {}, focusLayout});
  broadcast(100, true);
  broadcast(undefined, false);
  assert.deepEqual(applied, []);
  broadcast(125, true);
  broadcast(125, false);
  broadcast(undefined, true);
  assert.deepEqual(applied, [125, 100]);
});
