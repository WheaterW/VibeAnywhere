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

test("Android Back unwinds the web workspace before handing the session list back to the host picker", () => {
  const back = app.slice(app.indexOf("function showSessionList("), app.indexOf("window.workspaceToggleFiles ="));
  const classes = new Set(["show-terminal"]);
  const events = [];
  const dialog = {open: true, close() { this.open = false; events.push("dialog"); }};
  const elements = {
    "diagram-dialog": dialog, workspace: {classList: {
      contains: name => classes.has(name), remove: name => classes.delete(name),
    }},
    message: {value: "unsent", blur() { events.push("blur"); }},
  };
  let files = true;
  const context = {
    window: {}, document: {activeElement: elements.message, querySelector: () => null},
    $: id => elements[id], focusLayout: true,
    FileBrowser: {close() { if (!files) return false; files = false; events.push("files"); return true; }},
    setFocusLayout(value) { context.focusLayout = value; events.push("focus"); },
    Conversation: {saveScroll() { events.push("session"); }},
    updateConnectionControls() {}, usableHeight() {}, render() {},
  };
  require("node:vm").runInNewContext(back, context);
  const goBack = context.window.workspaceBack;
  for (const step of ["dialog", "files", "focus"]) {
    assert.equal(goBack(), true);
    assert.equal(events.at(-1), step);
    assert.ok(classes.has("show-terminal"));
  }
  assert.equal(goBack(), true);
  assert.equal(classes.has("show-terminal"), false);
  assert.equal(goBack(), false);
  assert.equal(elements.message.value, "unsent");
  assert.deepEqual(events, ["dialog", "files", "focus", "session", "blur"]);
});

test("the Android toolbar and system Back share a non-destructive return to hosts", () => {
  assert.match(java, /ic_back, \(\) -> workspaceBack\(page\)/);
  assert.match(java, /else if \(activePage != null\) workspaceBack\(activePage\);\s*else if .*moveTaskToBack/);
  const back = java.slice(java.indexOf("private void workspaceBack("), java.indexOf("private void invokeWorkspaceAction("));
  assert.match(back, /if \(!"true".equals\(handled\)\) returnToHosts\(page\)/);
  assert.match(back, /settings != null \|\| page != activePage\) return;/);
  assert.match(back, /browsingHosts = true;[\s\S]*activePage = null;[\s\S]*showSetup\(null, false\)/);
  assert.doesNotMatch(back, /moveTaskToBack|stopTunnel|stopAll|removePage|destroyPage/);
});

test("Android clips the home mark and separates package failures from an uncertain SSH result", () => {
  assert.match(java, /icon\.setBackground\(rounded\([^;]+;\s*icon\.setClipToOutline\(true\)/);
  const apply = java.slice(java.indexOf("private void applyServiceChange("), java.indexOf("private void showMoreMenu("));
  assert.match(apply, /bundledWorkspace \? getAssets\(\)::open : null/);
  assert.match(apply, /ReleaseFeed\.NotFound/);
  assert.match(apply, /尚未向远端发送安装请求/);
  assert.match(apply, /String installed = ssh\.workspaceInfo\(\)\.getString\("current"\);\s*if \(!target\.equals\(installed\)\)/);
  assert.match(java, /ReleaseFeed\.canUpgrade\(current, version\)/);
  assert.doesNotMatch(java, /getBoolean\("newer"\)/);
  assert.equal(apply.match(/"upgrade"/g).length, 1);
});
