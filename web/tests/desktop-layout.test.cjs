const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("node:vm");

const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
const section = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));
const footer = {WheelEvent: {DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2}};
vm.runInNewContext(section("function enableHorizontalWheel(", "function initMacFooter("), footer);

test("the Mac footer wraps whole groups only when they stop fitting", () => {
  const {footerSecondRow: row} = footer;
  assert.equal(row(600, [240, 350], 10), -1);
  assert.equal(row(599, [240, 350], 10), 1);
  assert.equal(row(960, [220, 400, 320], 10), -1);
  assert.equal(row(630, [220, 400, 320], 10), 2);
  assert.equal(row(560, [220, 400, 320], 10), 1);
  assert.equal(row(560, [220, 350, 450], 10), 2);
  assert.equal(row(320, [370], 10), -1);
});

test("a vertical wheel moves overflowing actions and leaves zoom and trackpad gestures alone", () => {
  const strip = {clientWidth: 300, scrollWidth: 300, scrollLeft: 0,
    addEventListener(type, fn) { this[type] = fn; }};
  footer.enableHorizontalWheel(strip);
  function scroll(event) {
    let consumed = false;
    strip.wheel({cancelable: true, deltaX: 0, deltaY: 1, preventDefault() { consumed = true; }, ...event});
    return consumed;
  }
  assert.equal(scroll({}), false);
  strip.scrollWidth = 500;
  for (const event of [{deltaX: 10}, {ctrlKey: true}, {metaKey: true}, {cancelable: false}]) {
    assert.equal(scroll(event), false);
  }
  assert.equal(scroll({deltaMode: 1}), true);
  assert.equal(strip.scrollLeft, 16);
  assert.equal(scroll({deltaMode: 2}), true);
  assert.equal(strip.scrollLeft, 200);
  assert.equal(scroll({}), false);
  assert.equal(scroll({deltaY: -28}), true);
  assert.equal(strip.scrollLeft, 172);
});

function fixture() {
  const commits = [], guides = new Set(), frames = new Map();
  let serial = 0;
  function element() {
    return {
      classList: {add() {}, remove() {}, contains() {return false;}}, style: {setProperty(k, v) { this[k] = v; }},
      getBoundingClientRect: () => ({top: 0, left: 0, right: 640, height: 600}),
      append(node) { guides.add(node); }, remove() { guides.clear(); }, setPointerCapture() {}, hasPointerCapture: () => false,
      addEventListener(type, fn) { this[type] = fn; },
    };
  }
  const window = element(), nodes = {};
  const $ = id => nodes[id] ??= element();
  $("workspace").clientWidth = 1200;
  $("chat-scroll").clientWidth = 860;
  $("conversation-column").offsetWidth = 640;
  $("sidebar").offsetWidth = 320;
  $("session-scroll").scrollTop = 0;
  $("sidebar-project-controls").offsetHeight = 200;
  $("file-sidebar").offsetWidth = 400;
  const FileBrowser = {hideNameTooltip() {}, commitWidth(size) { commits.push(["files", size]); }};
  const context = {
    $, window, FileBrowser, mobileWorkspace: element(), document: {createElement: element, documentElement: element(), body: {append(layer) { assert.equal(layer.id, "width-drag"); }}},
    ResizeObserver: class { observe() {} }, Conversation: {syncScroll() {}}, dimensions() {},
    requestAnimationFrame(fn) { frames.set(++serial, fn); return serial; },
    cancelAnimationFrame(id) { frames.delete(id); },
    remember: (...args) => commits.push(args),
    commitDisplaySize: (...args) => commits.push(args),
  };
  vm.runInNewContext(section("const widthRanges =", "const initialNativeDisplaySettings =") +
    section("function initWidthGrips(", "function commitDisplaySize(") + "initWidthGrips()", context);
  const event = clientX => ({clientX, clientY: 60, button: 0, isPrimary: true, pointerId: 4, preventDefault() {}});
  const flush = () => {
    assert.equal(frames.size, 0);
    return [...guides].map(line => line.style.transform);
  };
  return {$, window, event, commits, guides, frames, flush, FileBrowser, root: context.document.documentElement};
}

test("sidebar preview only moves the guide, follows moves without a frame callback and cancels on Escape", () => {
  const {$, window, event, commits, guides, flush, root} = fixture();
  const divider = $("sidebar-resizer");
  divider.pointerdown(event(320));
  for (let i = 1; i <= 30; i++) divider.pointermove(event(320 - i));
  assert.deepEqual(flush(), ["translate3d(-30px, 0, 0)"]);
  assert.equal(root.style["--sidebar-width"], undefined);
  assert.deepEqual(commits, []);
  window.keydown({key: "Escape", preventDefault() {}, stopPropagation() {}});
  divider.pointerup(event(317));
  assert.equal(guides.size, 0);
  assert.deepEqual(commits, []);
  divider.pointerdown(event(320));
  divider.pointerup(event(1100));
  divider.lostpointercapture(event(1100));
  assert.deepEqual(commits, [["sidebar-width", 816]]);
});

test("chat previews both edges without touching the history, then uses the release position", () => {
  const {$, event, commits, frames, guides, flush, root} = fixture();
  const left = $("chat-resizer-left");
  left.pointerdown(event(500));
  left.pointermove(event(533));
  assert.deepEqual(flush().sort(), ["translate3d(-33px, 0, 0)", "translate3d(33px, 0, 0)"]);
  assert.equal(root.style["--chat-width"], undefined);
  left.pointermove(event(540));
  left.pointerup(event(550));
  assert.equal(frames.size + guides.size, 0);
  assert.deepEqual(commits, [["chat-width", 540]]);
});

test("file sidebar stages width until release and discards interrupted drags", () => {
  const {$, window, event, commits, frames, guides, flush, FileBrowser} = fixture();
  const grip = $("file-sidebar-resizer");
  for (const cancel of [window.blur, window.resize, () => FileBrowser.cancelResize(),
    () => grip.pointercancel(event(420)), () => grip.lostpointercapture(event(420))]) {
    grip.pointerdown(event(400));
    grip.pointermove(event(420));
    cancel();
    assert.equal(frames.size + guides.size, 0);
    assert.equal(FileBrowser.cancelResize, null);
  }
  grip.pointerdown(event(400));
  grip.pointermove(event(480));
  assert.deepEqual(flush(), ["translate3d(80px, 0, 0)"]);
  assert.equal($("workspace").style["--file-sidebar-width"], undefined);
  assert.deepEqual(commits, []);
  grip.pointerup(event(900));
  grip.keydown({key: "ArrowLeft", preventDefault() {}});
  assert.deepEqual(commits, [["files", 816], ["files", 376]]);
});

test("both chat edges move symmetrically and respect the available space", () => {
  const {$, event, commits} = fixture();
  const left = $("chat-resizer-left"), right = $("chat-resizer-right");
  for (const [grip, delta] of [[left, 33], [right, -33], [left, -200], [right, -300]]) {
    grip.pointerdown(event(500));
    grip.pointerup(event(500 + delta));
  }
  left.keydown({key: "ArrowRight", shiftKey: true, preventDefault() {}});
  right.dblclick();
  assert.deepEqual(commits, [574, 574, 860, 300, 639, null].map(size => ["chat-width", size]));
});

test("only an explicit Mac Focus action requests a full-screen transition", () => {
  const calls = [], nodes = {};
  const $ = id => nodes[id] ??= {addEventListener(type, fn) { this[type] = fn; }, focus() {}};
  const window = {webkit: {messageHandlers: {workspaceFocus: {postMessage: value => calls.push(value)}}}};
  const context = {
    $, window, document: {querySelector: () => null}, focusLayout: false, displayClient: "mac",
    setFocusLayout(enabled) { context.focusLayout = enabled; calls.push(enabled); },
  };
  vm.runInNewContext(section('$("focus-enter").addEventListener(', '$("reconnect").addEventListener('), context);
  window.workspaceToggleFocus();
  window.workspaceExitFocus();
  assert.deepEqual(calls, [true, "present", false]);
  calls.length = 0;
  context.displayClient = "android";
  window.workspaceToggleFocus();
  assert.deepEqual(calls, [true]);
});

test("the desktop sidebar switch stays below the host strip and follows the visible heading", () => {
  const classes = new Set(["merged-actions"]);
  const button = {setAttribute(key, value) { this[key] = String(value); },
    focus(options) { assert.equal(options.preventScroll, true); }};
  const nodes = {
    workspace: {classList: {contains: key => classes.has(key)}}, "project-toggle": button, "session-scroll": {scrollTop: 0},
    "files-toggle": {parentElement: "brand", before(control) { control.parentElement = this.parentElement; }},
  };
  for (const id of ["favorites-heading", "terminal-heading", "viewbar"]) {
    nodes[id] = {prepend(control) { control.parentElement = this; }};
  }
  const context = {$: id => nodes[id], uiText: value => value, uiLanguage: {locale: "zh-CN"},
    document: {activeElement: button}};
  vm.runInNewContext(section("function placeProjectToggle(", "function applyWorkspaceLayout("), context);
  function check(id, expanded) {
    context.placeProjectToggle();
    assert.equal(button.parentElement, nodes[id]);
    assert.equal(button["aria-expanded"], String(expanded));
    assert.equal(button["aria-label"], expanded ? "收起项目栏" : "展开项目栏");
  }
  check("favorites-heading", true);
  classes.add("project-collapsed");
  check("terminal-heading", false);
  classes.add("session-info-collapsed");
  check("viewbar", false);
  classes.delete("project-collapsed");
  check("favorites-heading", true);
  classes.delete("session-info-collapsed");
  classes.add("files-open");
  check("terminal-heading", false);
  classes.delete("files-open");
  nodes["session-scroll"].scrollTop = 250;
  check("terminal-heading", true);
  nodes["session-scroll"].scrollTop = 0;
  check("favorites-heading", true);
  classes.delete("merged-actions");
  context.placeProjectToggle();
  assert.equal(button.parentElement, "brand");
});

test("studio file and project panes share the left width and resize direction",()=>{
  const {$,event,commits,flush}=fixture();
  $("workspace").classList.contains = key => key === "studio";
  const grip=$("file-sidebar-resizer");
  grip.pointerdown(event(500));
  grip.pointermove(event(420));
  assert.deepEqual(flush(),["translate3d(-80px, 0, 0)"]);
  grip.pointerup(event(420));
  grip.keydown({key:"ArrowLeft",preventDefault(){}});
  assert.deepEqual(commits,[["sidebar-width",320],["sidebar-width",384]]);
});
test("properties use the targeted tab even when a foreign host has the same title",()=>{
  const context={};
  vm.runInNewContext(section("function tabProperties(", "function initTabProperties("),context);
  const make=(host,cwd)=>({tabInfo:{title:"Result",host,agent:"Codex",cwd}});
  assert.equal(context.tabProperties(make("lab-2","/data/b")).line,"lab-2 · Codex · /data/b");
  assert.equal(context.tabProperties(make("lab-1","/data/a b")).line,"lab-1 · Codex · /data/a b");
  assert.equal(context.tabProperties(make("lab-2")).line,"lab-2 · Codex");
});

test("the preview divider moves with the pointer, reserves chat space and resets independently", () => {
  const {$, event, commits, flush, window} = fixture();
  const grip = $("preview-resizer"), work = $("workspace"), panel = $("file-dialog");
  work.getBoundingClientRect = () => ({right: 1200});
  work.querySelector = () => ({getBoundingClientRect: () => ({left: 300})});
  work.style.removeProperty = key => delete work.style[key];
  panel.offsetWidth = 400;
  grip.pointerdown(event(800));
  grip.pointermove(event(740));
  assert.deepEqual(flush(), ["translate3d(-60px, 0, 0)"]);
  window.blur();
  assert.deepEqual(commits, []);
  grip.pointerdown(event(800));
  grip.pointerup(event(40));
  assert.equal(work.style["--preview-width"], "545px");
  grip.pointerdown(event(800));
  grip.pointerup(event(1100));
  assert.equal(work.style["--preview-width"], "320px");
  grip.keydown({key:"ArrowLeft", preventDefault() {}});
  assert.equal(work.style["--preview-width"], "416px");
  grip.dblclick();
  assert.equal(work.style["--preview-width"], undefined);
  assert.deepEqual(commits, [545, 320, 416, null].map(size => ["bridge-preview-width", size]));
});
