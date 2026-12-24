const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");

const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
const source = app.slice(app.indexOf("function catalogOrder("), app.indexOf("function render("));

test("live terminals and saved sessions share one usage-time order", () => {
  const {catalogOrder} = vm.runInNewContext(source + "\n({catalogOrder})", {});
  const catalog = {
    sessions: [
      {kind: "codex", id: "c30", updated: 300, live: "w_3"},
      {kind: "claude", id: "c10", updated: 100},
      {kind: "codex", id: "c5", updated: 50},
    ],
    live: [
      {kind: "shell", token: "w_shell", updated: 200},
      {kind: "codex", id: "c30", token: "w_3", updated: 999},
      {kind: "claude", id: "pane", token: "t.1.2.3", updated: 250},
      {kind: "shell", token: "w_old"},
    ],
  };
  // The live c30 entry is linked to its saved session; live terminals and saved
  // sessions are ordered together by their last activity.
  const order = catalogOrder(catalog).map((item) => item.id || item.token);
  assert.deepEqual(JSON.parse(JSON.stringify(order)),
    ["c30", "pane", "w_shell", "c10", "c5", "w_old"]);
});

test("scrolling the project panel only updates the toggle, including reverse scroll and resize", () => {
  const events = {}, attributes = {}, moves = [];
  let resize, reduce = false, top = 0;
  const scroll = {
    get scrollTop() { return top; },
    set scrollTop(_) { assert.fail("scroll listener must not move the viewport"); },
    clientHeight: 600, style: {setProperty() {}},
    addEventListener(name, fn, options) { assert.equal(options.passive, true); events[name] = fn; },
    scrollTo({top, behavior}) { moves.push([top, behavior]); },
  };
  const toggle = {
    setAttribute(name, value) { attributes[name] = value; },
    addEventListener(name, fn) { events[name] = fn; },
  };
  const panel = {offsetHeight: 300};
  const nodes = {"session-scroll": scroll, "sidebar-project-controls": panel,
    "list-project-toggle": toggle, "list-controls": {offsetHeight: 132}};
  const code = app.slice(app.indexOf("function initSessionListScroll("), app.indexOf("function catalogOrder("));
  vm.runInNewContext(code + "\ninitSessionListScroll()", {
    $: id => nodes[id], matchMedia: () => ({matches: reduce}),
    ResizeObserver: class { constructor(fn) { resize = fn; } observe() {} },
  });
  resize();
  for (const y of [1, 22, 171, 300, 500, 301, 246, 80, 0]) {
    top = y;
    events.scroll();
    assert.equal(attributes["aria-expanded"], String(y < 300));
    assert.equal(panel.hidden, undefined);
  }
  panel.offsetHeight = 345;
  resize();
  events.click();
  top = 345;
  events.scroll();
  reduce = true;
  events.click();
  assert.deepEqual(moves, [[345, "smooth"], [0, "auto"]]);
});

test("background catalog refresh anchors the visible group even if one session moves", () => {
  const scroll = {clientHeight: 500, scrollTop: 550, getBoundingClientRect: () => ({bottom: 500})};
  const list = {children: []};
  const nodes = {"session-scroll": scroll, "session-list": list, "sidebar-project-controls": {offsetHeight: 300},
    "list-controls": {getBoundingClientRect: () => ({bottom: 140})}};
  const code = app.slice(app.indexOf("const sessionRowKeys ="), app.indexOf("function sessionCard("));
  const {sessionRowKeys, captureSessionPosition} = vm.runInNewContext(code +
    "\n({sessionRowKeys, captureSessionPosition})", {$: id => nodes[id]});
  const rows = ids => ids.map((id, index) => {
    const top = index * 120 - 100;
    const card = {getBoundingClientRect: () => ({top, bottom: top + 115})};
    sessionRowKeys.set(card, id);
    return card;
  });
  list.children = rows(["a", "b", "c", "d", "e", "f"]);
  const restore = captureSessionPosition();
  list.children = rows(["e", "a", "b", "c", "d", "f"]);
  restore();
  assert.equal(scroll.scrollTop, 670);
  scroll.scrollTop = 300;
  assert.equal(captureSessionPosition(), undefined);
});
