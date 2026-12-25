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
  const commits = [], restored = [], styles = {};
  function element() {
    return {
      classList: {add() {}, remove() {}}, style: {setProperty(k, v) { styles[k] = v; }},
      getBoundingClientRect: () => ({top: 0}), setPointerCapture() {}, hasPointerCapture: () => false,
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
  const context = {
    $, window, mobileWorkspace: element(), document: {documentElement: element()},
    ResizeObserver: class { observe() {} }, Conversation: {syncScroll() {}}, dimensions() {},
    requestAnimationFrame(fn) { fn(); return 1; }, cancelAnimationFrame() {},
    commitDisplaySize: (...args) => commits.push(args), applyDisplaySize: name => restored.push(name),
  };
  vm.runInNewContext(section("const widthRanges =", "const initialNativeDisplaySettings =") +
    section("function initWidthGrips(", "function commitDisplaySize(") + "initWidthGrips()", context);
  const event = clientX => ({clientX, clientY: 60, button: 0, isPrimary: true, pointerId: 4, preventDefault() {}});
  return {$, window, event, commits, restored, styles};
}

test("preview a sidebar drag locally, commit once on release and undo on Escape", () => {
  const {$, window, event, commits, restored, styles} = fixture();
  const divider = $("sidebar-resizer");
  divider.pointerdown(event(320));
  divider.pointermove(event(317));
  assert.equal(styles["--sidebar-width"], "317px");
  assert.deepEqual(commits, []);
  window.keydown({key: "Escape", preventDefault() {}, stopPropagation() {}});
  divider.pointerup(event(317));
  assert.deepEqual(restored, ["sidebar-width"]);
  assert.deepEqual(commits, []);
  divider.pointerdown(event(320));
  divider.pointerup(event(1100));
  divider.lostpointercapture(event(1100));
  assert.deepEqual(commits, [["sidebar-width", 816]]);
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
  vm.runInNewContext(section('$("focus-enter").addEventListener(', '$("close-terminal").addEventListener('), context);
  window.workspaceToggleFocus();
  window.workspaceExitFocus();
  assert.deepEqual(calls, [true, "present", false]);
  calls.length = 0;
  context.displayClient = "android";
  window.workspaceToggleFocus();
  assert.deepEqual(calls, [true]);
});
