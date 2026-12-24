const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");

const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
const style = readFileSync(join(__dirname, "../static/style.css"), "utf8");
const java = readFileSync(join(__dirname, "../../android/app/src/main/java/app/vibeanywhere/android/MainActivity.java"), "utf8");

test("the Android native shell hides the web top bar and exposes native actions", () => {
  assert.match(app, /\$\("workspace"\)\.classList\.toggle\("android-shell", displayClient === "android" && clientParams\.get\("nativeBrand"\) === "1"\)/);
  assert.match(style, /\.workspace\.android-shell \{ grid-template-rows: 0 minmax\(0, 1fr\); \}/);
  assert.match(style, /\.workspace\.android-shell > \.top \{ display: none; \}/);
  assert.match(style, /\.workspace\.android-shell > \.sidebar \{ grid-row: 2; grid-column: 1; \}/);
  assert.match(style, /\.workspace\.android-shell > \.content \{ grid-row: 2; grid-column: 1; \}/);
  assert.match(style, /\.workspace \.session-tabs button \{ min-height: 36px; \}/);
  assert.match(style, /\.workspace \.session-tabs \.session-tab-pin \{ width: 34px; \}/);
  assert.match(style, /\.workspace \.session-tab-pin svg \{ width: 16px; height: 16px; \}/);
  assert.match(style, /\.android-shell \.session-tab-grip::before \{ content: attr\(data-kind\)/);
  assert.match(style, /\.workspace\.android-shell \.viewbar \.session-tabs \{ flex: 1; \}/);
  assert.match(style, /\.workspace\.android-shell \.sidebar > \.session-tabs \{ flex: none; \}/);
  assert.doesNotMatch(style, /\.workspace\.android-shell \.session-tabs \{[^}]*flex: 1/);
  assert.match(style, /\.session-tab-grip::before \{ content: "⠿"; \}/);
  assert.match(app, /element\("span", "session-tab-grip"\)/);
  assert.match(app, /window\.workspaceToggleFiles = \(\) => \{/);
  assert.match(app, /window\.workspaceOpenDisplaySettings = \(\) => \{/);
  assert.match(style, /\.workspace\.mac-layout \{ grid-template-rows: 2\.5rem minmax\(0, 1fr\); \}/);
});

test("the Android unified top bar replaces the separate host strip", () => {
  assert.match(java, /R\.drawable\.ic_back/);
  assert.match(java, /R\.drawable\.ic_folder/);
  assert.match(java, /R\.drawable\.ic_more/);
  assert.match(java, /showHostMenu/);
  assert.match(java, /showMoreMenu/);
  assert.match(java, /"workspaceToggleFiles"/);
  assert.match(java, /"workspaceOpenDisplaySettings"/);
  assert.match(java, /workspaceBack/);
  assert.doesNotMatch(java, /hostChips|hostBar|updateHostSwitcher/);
  const workspace = java.slice(java.indexOf("private WorkspacePage createWorkspace("),
    java.indexOf("// Snapshots live only", java.indexOf("private WorkspacePage createWorkspace(")));
  assert.doesNotMatch(workspace, /toolbarAction\("设置", R\.drawable\.ic_settings/);
  assert.doesNotMatch(workspace, /toolbarAction\("断开 SSH", R\.drawable\.ic_disconnect/);
});
