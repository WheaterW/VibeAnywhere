const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");

const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
const conversation = readFileSync(join(__dirname, "../static/conversation.js"), "utf8");
const slice = app.slice(app.indexOf("function moveSessionTab("), app.indexOf("function prepareTerminal("));
const reconcile = conversation.slice(conversation.indexOf("function reconcileNodes("), conversation.indexOf("const HISTORY_BATCH"));

function makeNode(tag, css = "", text = "") {
  let classes = new Set(css.split(/\s+/).filter(Boolean));
  const node = {
    tagName: String(tag).toUpperCase(), textContent: text ?? "", dataset: {}, attributes: new Map(),
    children: [], parentNode: null, hidden: false, type: "", title: "", focused: false,
    classList: {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      toggle(name, force) {
        const on = force === undefined ? !classes.has(name) : Boolean(force);
        if (on) classes.add(name); else classes.delete(name);
        return on;
      },
      contains: (name) => classes.has(name),
    },
    setAttribute(name, value) { this.attributes.set(name, String(value)); },
    getAttribute(name) { return this.attributes.get(name) ?? null; },
    append(...kids) {
      for (const kid of kids) {
        if (kid.parentNode) kid.remove();
        kid.parentNode = this;
        this.children.push(kid);
      }
    },
    insertBefore(kid, ref) {
      if (kid.parentNode) kid.remove();
      const index = ref ? this.children.indexOf(ref) : -1;
      kid.parentNode = this;
      if (index < 0) this.children.push(kid); else this.children.splice(index, 0, kid);
    },
    replaceChildren(...kids) {
      for (const kid of this.children) kid.parentNode = null;
      this.children = [];
      this.append(...kids);
    },
    addEventListener(type, listener) { (this.listeners ??= {})[type] = listener; },
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
      this.parentNode = null;
    },
    contains(other) {
      for (let at = other; at; at = at.parentNode) if (at === this) return true;
      return false;
    },
    querySelector(selector) {
      const name = selector.startsWith(".") ? selector.slice(1) : "";
      const stack = [...this.children];
      while (stack.length) {
        const child = stack.shift();
        if (name && child.classList.contains(name)) return child;
        stack.push(...child.children);
      }
      return null;
    },
    focus() { this.focused = true; },
    click() { this.onclick?.(); },
    get className() { return [...classes].join(" "); },
    set className(value) { classes = new Set(String(value).split(/\s+/).filter(Boolean)); },
    get parentElement() { return this.parentNode; },
    get childNodes() { return this.children; },
    get firstChild() { return this.children[0] || null; },
    get lastElementChild() { return this.children.at(-1) || null; },
    get nextSibling() {
      const parent = this.parentNode;
      return parent ? parent.children[parent.children.indexOf(this) + 1] || null : null;
    },
    get nextElementSibling() { return this.nextSibling; },
    get previousElementSibling() {
      const parent = this.parentNode;
      return parent ? parent.children[parent.children.indexOf(this) - 1] || null : null;
    },
    get isConnected() {
      return tabs.contains(this);
    },
  };
  return node;
}

let tabs;
let viewbar;
function fixture() {
  tabs = makeNode("nav");
  viewbar = makeNode("div");
  viewbar.append(makeNode("span", "view-tools"), tabs);
  const sidebar = makeNode("aside");
  const sandbox = {
    document: {activeElement: null},
    window: {},
    state: {host: "local", current: null, catalog: {sessions: [], live: []}},
    openSessions: new Map(),
    pinnedTabs: [], foreignTabs: [], lastTabReport: "", foreignTabNodes: new Map(), pinSave: Promise.resolve(),
    kindName: {codex: "Codex", claude: "Claude Code", agy: "AGY", shell: "终端"},
    hostLabel: (host) => host === "local" ? "mac-host" : host,
    nativeClient: true, displayClient: "mac", connectionLabel: "mac-host", nativeHostKey: "mac-host",
    mobileWorkspace: {matches: false},
    WebSocket: {CONNECTING: 0, CLOSING: 3},
    mobileListVisible: () => false,
    updateHosts() {},
    $: (id) => ({viewbar, sidebar, "session-tabs": tabs}[id]),
    element: (tag, css, text) => makeNode(tag, css, text),
    button(text, css, callback, glyph) {
      const node = makeNode("button", css, text);
      node.glyph = glyph;
      node.onclick = callback;
      return node;
    },
    notice(text) { sandbox.notices.push(text); },
    notices: [],
    memory: new Map(),
    stored(key, fallback) { return sandbox.memory.has(key) ? sandbox.memory.get(key) : fallback; },
    remember(key, value) { sandbox.memory.set(key, value); },
    api: async (path, options) => { sandbox.calls.push({path, options}); return {tabs: []}; },
    calls: [],
    sent: [],
    activateSession(session) { sandbox.activated.push(session); sandbox.state.current = session; },
    activated: [],
    closed: [],
    closeSession(session) { sandbox.closed.push(session); sandbox.openSessions.delete(session); },
    opened: [],
    openTerminal(item, host, attach) {
      sandbox.opened.push({item, host, attach});
      const session = {...item, host, attached: Boolean(attach && item.token)};
      if (!sandbox.openSessions.has(session)) {
        sandbox.openSessions.set(session, {status: "历史记录", online: false, socket: null, opening: false, mode: "chat", draft: ""});
      }
      return session;
    },
  };
  sandbox.window.webkit = {messageHandlers: {workspaceTabs: {postMessage: (message) => sandbox.sent.push(JSON.parse(message))}}};
  sandbox.exports = vm.runInNewContext(reconcile + "\n" + slice
    + "\n({moveSessionTab, reorderPinnedSession, sessionTabKey, pinMatchesSession, validPin, togglePinnedSession, restorePinnedTabs, tabSummaries, loadPinnedTabs, syncPinIdentity})", sandbox);
  return sandbox;
}

function addSession(env, session, view = {status: "已连接", online: true, socket: null, opening: false, mode: "chat", draft: ""}) {
  env.openSessions.set(session, view);
  return session;
}

test("pinned tabs sort first and foreign host tabs render with a host badge", () => {
  const env = fixture();
  const codex = addSession(env, {kind: "codex", id: "a", host: "local", title: "本地对话"});
  const shell = addSession(env, {kind: "shell", token: "w_" + "a".repeat(32), host: "local", title: "本地终端"});
  env.state.current = codex;
  env.pinnedTabs = [{kind: "shell", token: shell.token, pinnedAt: 50}];
  env.foreignTabs = [
    {host: "gpu-2", hostLabel: "gpu-2", key: "codex|b|", kind: "codex", title: "远端会话", pinned: true, pinnedAt: 10, connection: "online"},
    {host: "gpu-2", hostLabel: "gpu-2", key: "agy|c|", kind: "agy", title: "远端 AGY", pinned: false, connection: "offline"},
  ];
  // Render through the exported window bridge.
  env.window.workspaceForeignTabs(env.foreignTabs);
  const order = tabs.children.map((node) => node.querySelector(".session-tab-label").lastElementChild.textContent);
  assert.deepEqual(order, ["远端会话", "本地终端", "本地对话", "远端 AGY"]);
  const remote = tabs.children.find((node) => node.classList.contains("remote"));
  assert.equal(remote.querySelector(".session-tab-host").textContent, "gpu-2");
  assert.equal(remote.querySelector(".session-tab-pin").getAttribute("aria-pressed"), "true");
  assert.equal(tabs.children[1].querySelector(".session-tab-pin").getAttribute("aria-pressed"), "true");
  assert.equal(tabs.children[2].querySelector(".session-tab-pin").getAttribute("aria-pressed"), "false");
});

test("foreign tab buttons forward activate, pin and close to the native client", () => {
  const env = fixture();
  addSession(env, {kind: "codex", id: "a", host: "local", title: "本地"});
  env.window.workspaceForeignTabs([
    {host: "gpu-2", hostLabel: "gpu-2", key: "codex|b|", kind: "codex", title: "远端会话", pinned: false, connection: "online"},
  ]);
  env.sent.length = 0;
  const remote = tabs.children.find((node) => node.classList.contains("remote"));
  remote.children[0].click();
  remote.children[1].click();
  remote.children[2].click();
  assert.deepEqual(env.sent, [
    {action: "activate", host: "gpu-2", key: "codex|b|"},
    {action: "pin", host: "gpu-2", key: "codex|b|"},
    {action: "close", host: "gpu-2", key: "codex|b|"},
  ]);
});

test("local tabs report their state, persist pins and accept native commands", async () => {
  const env = fixture();
  const session = addSession(env, {kind: "codex", id: "a", host: "local", title: "本地对话"});
  env.state.current = session;
  const exported = env.exports;
  // Native commands find local sessions by tab key.
  assert.equal(env.window.workspaceTogglePin(exported.sessionTabKey(session)), true);
  await env.pinSave;
  assert.equal(env.pinnedTabs.length, 1);
  assert.equal(env.pinnedTabs[0].id, "a");
  assert.equal(env.calls.at(-1).path, "/api/pinned-tabs");
  assert.equal(env.calls.at(-1).options.params.client, "mac");
  assert.equal(env.calls.at(-1).options.data.tabs[0].kind, "codex");
  const sync = env.sent.filter((message) => message.action === "sync").at(-1);
  assert.equal(sync.host, "mac-host");
  assert.equal(sync.pinned, true);
  assert.equal(sync.tabs[0].key, "codex|a|");
  assert.equal(sync.tabs[0].pinned, true);
  assert.equal(sync.tabs[0].active, true);
  assert.equal(sync.tabs[0].connection, "online");
  assert.equal(env.window.workspaceActivateTab("codex|a|"), true);
  assert.equal(env.activated.at(-1), session);
  assert.equal(env.window.workspaceCloseTab("codex|a|"), true);
  assert.equal(env.closed.at(-1), session);
  assert.equal(env.window.workspaceActivateTab("missing"), false);
});

test("restored pinned tabs reattach live terminals, open saved chats and drop dead pins", async () => {
  const env = fixture();
  const token = "w_" + "b".repeat(32);
  env.state.catalog = {
    live: [{kind: "shell", token, title: "终端 · 实验"}],
    sessions: [{kind: "codex", id: "saved", title: "已保存"}, {kind: "claude", id: "live-chat", live: "w_" + "c".repeat(32), title: "运行中"}],
  };
  env.pinnedTabs = [
    {kind: "shell", token, attached: true, pinnedAt: 1, title: "终端 · 实验"},
    {kind: "codex", id: "saved", attached: false, pinnedAt: 2, title: "已保存"},
    {kind: "claude", id: "live-chat", token: "w_" + "c".repeat(32), attached: true, pinnedAt: 3, title: "运行中"},
    {kind: "codex", id: "history-only", attached: false, pinnedAt: 4, title: "只存历史"},
    {kind: "shell", token: "w_" + "d".repeat(32), attached: true, pinnedAt: 5, title: "已结束终端"},
  ];
  env.exports.restorePinnedTabs();
  assert.deepEqual(JSON.parse(JSON.stringify(env.opened.map(({item, host, attach}) => ({kind: item.kind, id: item.id || item.token, host, attach})))), [
    {kind: "shell", id: token, host: "local", attach: true},
    {kind: "codex", id: "saved", host: "local", attach: false},
    {kind: "claude", id: "live-chat", host: "local", attach: true},
    {kind: "codex", id: "history-only", host: "local", attach: false},
  ]);
  await env.pinSave;
  assert.equal(env.pinnedTabs.length, 4);
  assert.equal(env.pinnedTabs.some((pin) => pin.title === "已结束终端"), false);
  assert.equal(env.calls.at(-1).options.data.tabs.length, 4);
});

test("pin identity remembers the session id discovered after pinning", async () => {
  const env = fixture();
  const session = addSession(env, {kind: "codex", token: "w_" + "e".repeat(32), host: "local", title: "新会话"});
  env.pinnedTabs = [{kind: "codex", token: session.token, attached: true, pinnedAt: 1, title: "新会话"}];
  session.id = "fresh-id";
  session.title = "新会话 · 已命名";
  env.exports.syncPinIdentity();
  const summaries = env.exports.tabSummaries();
  assert.equal(summaries[0].pinned, true);
  assert.equal(summaries[0].id, "fresh-id");
  assert.equal(env.pinnedTabs[0].id, "fresh-id");
  assert.equal(env.pinnedTabs[0].title, "新会话 · 已命名");
});

test("a narrow Windows workspace keeps the only session close button", () => {
  const env = fixture();
  env.displayClient = "windows";
  env.mobileWorkspace.matches = true;
  addSession(env, {kind: "codex", id: "a", host: "local", title: "唯一标签"});
  env.window.workspaceForeignTabs([]);
  assert.equal(tabs.hidden, false);
  assert.ok(tabs.children[0].querySelector(".session-tab-close"));
});

test("a lone mobile tab hides the strip and a second tab brings it back", () => {
  const env = fixture();
  env.mobileWorkspace.matches = true;
  addSession(env, {kind: "codex", id: "a", host: "local", title: "唯一标签"});
  env.window.workspaceForeignTabs([]);
  assert.equal(tabs.hidden, true);
  assert.equal(viewbar.classList.contains("tabs-hidden"), true);
  env.mobileListVisible = () => true;
  env.window.workspaceForeignTabs([]);
  assert.equal(tabs.parentElement, env.$("sidebar"));
  assert.equal(tabs.hidden, false);
  assert.ok(tabs.querySelector(".session-tab-close"));
  env.mobileListVisible = () => false;
  addSession(env, {kind: "codex", id: "b", host: "local", title: "第二个标签"});
  env.window.workspaceForeignTabs([]);
  assert.equal(tabs.hidden, false);
  assert.equal(tabs.children.length, 2);
  assert.equal(viewbar.classList.contains("tabs-hidden"), false);
});

function tabTitles() {
  return tabs.children.map((node) => node.querySelector(".session-tab-label").lastElementChild.textContent);
}

test("pinned tabs can be drag-reordered and persist the new order", async () => {
  const env = fixture();
  const a = addSession(env, {kind: "codex", id: "a", host: "local", title: "A"});
  addSession(env, {kind: "codex", id: "b", host: "local", title: "B"});
  addSession(env, {kind: "codex", id: "c", host: "local", title: "C"});
  env.state.current = a;
  env.pinnedTabs = [
    {kind: "codex", id: "a", pinnedAt: 100},
    {kind: "codex", id: "b", pinnedAt: 200},
    {kind: "codex", id: "c", pinnedAt: 300},
  ];
  env.window.workspaceForeignTabs([]);
  assert.deepEqual(tabTitles(), ["A", "B", "C"]);
  const tabFor = (title) => tabs.children.find((node) => node.querySelector(".session-tab-label").lastElementChild.textContent === title);
  env.exports.moveSessionTab(tabFor("C"), tabFor("A"));
  assert.deepEqual(tabTitles(), ["C", "A", "B"]);
  assert.deepEqual(env.pinnedTabs.map((pin) => pin.id), ["c", "a", "b"]);
  assert.ok(env.pinnedTabs[0].pinnedAt < env.pinnedTabs[1].pinnedAt &&
    env.pinnedTabs[1].pinnedAt < env.pinnedTabs[2].pinnedAt);
  await env.pinSave;
  assert.equal(env.calls.at(-1).path, "/api/pinned-tabs");
  assert.deepEqual(env.calls.at(-1).options.data.tabs.map((pin) => pin.id), ["c", "a", "b"]);
});

test("dragging a pinned tab past an unpinned tab keeps it at the pinned boundary", async () => {
  const env = fixture();
  addSession(env, {kind: "codex", id: "a", host: "local", title: "A"});
  addSession(env, {kind: "codex", id: "b", host: "local", title: "B"});
  addSession(env, {kind: "codex", id: "u", host: "local", title: "U"});
  env.pinnedTabs = [{kind: "codex", id: "a", pinnedAt: 100}, {kind: "codex", id: "b", pinnedAt: 200}];
  env.window.workspaceForeignTabs([]);
  assert.deepEqual(tabTitles(), ["A", "B", "U"]);
  const tabFor = (title) => tabs.children.find((node) => node.querySelector(".session-tab-label").lastElementChild.textContent === title);
  env.exports.moveSessionTab(tabFor("A"), tabFor("U"));
  assert.deepEqual(tabTitles(), ["B", "A", "U"]);
  assert.deepEqual(env.pinnedTabs.map((pin) => pin.id), ["b", "a"]);
  await env.pinSave;
  assert.deepEqual(env.calls.at(-1).options.data.tabs.map((pin) => pin.id), ["b", "a"]);
});

test("reordering local pinned tabs keeps foreign pinned tabs in their timestamp slot", () => {
  const env = fixture();
  addSession(env, {kind: "codex", id: "a", host: "local", title: "A"});
  addSession(env, {kind: "codex", id: "b", host: "local", title: "B"});
  addSession(env, {kind: "codex", id: "c", host: "local", title: "C"});
  env.pinnedTabs = [
    {kind: "codex", id: "a", pinnedAt: 100},
    {kind: "codex", id: "b", pinnedAt: 200},
    {kind: "codex", id: "c", pinnedAt: 300},
  ];
  env.window.workspaceForeignTabs([
    {host: "gpu-2", hostLabel: "gpu-2", key: "codex|r|", kind: "codex", title: "R",
      pinned: true, pinnedAt: 150, connection: "online"},
  ]);
  assert.deepEqual(tabTitles(), ["A", "R", "B", "C"]);
  const tabFor = (title) => tabs.children.find((node) => node.querySelector(".session-tab-label").lastElementChild.textContent === title);
  env.exports.moveSessionTab(tabFor("C"), tabFor("A"));
  assert.deepEqual(tabTitles(), ["C", "R", "A", "B"]);
  assert.deepEqual(env.pinnedTabs.map((pin) => pin.id), ["c", "a", "b"]);
  assert.deepEqual(env.pinnedTabs.map((pin) => pin.pinnedAt), [100, 200, 300]);
});


test("restore the previous pinned session without reordering pins, preferring a matching folder if gone", () => {
  for (const last of ["codex:first", "codex:missing"]) {
    const env = fixture();
    env.state.path = "/work";
    env.inDirectory = path => path === "/work";
    env.state.catalog.sessions = [
      {kind:"codex", id:"first", cwd:"/work"},
      {kind:"codex", id:"second", cwd:"/work"},
      {kind:"agy", id:"third", cwd:"/other"},
    ];
    env.pinnedTabs = env.state.catalog.sessions.map((s, i) => ({...s, pinnedAt:i + 1}));
    env.exports.restorePinnedTabs(last);
    assert.deepEqual(env.opened.map(x => x.item.id), ["first", "second", "third"]);
    assert.equal(env.state.current.id, last === "codex:first" ? "first" : "second");
  }
});

test("initial selection and temporary parent lookup do not erase the per-host directory", async () => {
  const nodes = {}, saved = new Map(), events = [];
  const ctx = {
    state:{}, displayClient:"mac", searchInputs(){}, render(){}, renderFavorites(){}, loadCatalog(){},
    FileBrowser:{opened:()=>false}, $: key => nodes[key] ||= {},
    stored:(k,v) => saved.get(k) ?? v, remember:(k,v)=>saved.set(k,v),
    window:{workspaceLocation:()=>({path:ctx.state.path,host:ctx.state.host}),
      webkit:{messageHandlers:{workspaceLocation:{postMessage: e=>events.push(e)}}}},
  };
  const code = app.slice(app.indexOf("async function selectHost("),app.indexOf("function currentFavorite("));
  const {selectHost,setPath} = vm.runInNewContext(code+"\n({selectHost,setPath})",ctx);
  await selectHost("local",{path:"/work/项目 + #1",descendants:false},false);
  assert.equal(nodes["folder-label"].textContent,"/work/项目 + #1");
  assert.equal(nodes.descendants.checked,false);
  assert.equal(events.length,0);
  setPath("/work/other");
  setPath("",false);
  assert.equal(events.length,1);
  assert.equal(events[0].descendants,"0");
  await selectHost("local",null,false);
  assert.equal(ctx.state.path,"/work/other");
  assert.equal(nodes.descendants.checked,false);
  setPath("");
  assert.equal(events[1].path,"");
});

function overflowStrip(remote = []) {
  const env = fixture();
  const sessions = Array.from({length: 10}, (_, i) =>
    addSession(env, {kind: "codex", id: "tab"+i, host: "local", title: "会话 "+i}));
  env.state.current = sessions.at(-1);
  env.pinnedTabs = sessions.slice(0, 4).map((s, i) => ({...s, pinnedAt: i+1}));
  env.window.workspaceForeignTabs(remote);
  tabs.clientWidth = 320;
  tabs.scrollWidth = tabs.children.length * 100;
  tabs.scrollLeft = tabs.scrollWidth - tabs.clientWidth;
  tabs.getBoundingClientRect = () => ({left: 250});
  for (const node of tabs.children) {
    node.getBoundingClientRect = () => ({left: 250 + tabs.children.indexOf(node)*100 - tabs.scrollLeft, width: 100});
  }
  return env;
}

test("switching tabs and syncing titles preserve a scrolled strip in WebKit", () => {
  const remote = {kind: "codex", key: "r", host: "gpu", hostLabel: "Remote", title: "R"};
  const env = overflowStrip([remote]);
  const initial = tabs.scrollLeft;
  const writes = [];
  for (const node of tabs.children) {
    const label = node.children[0];
    const titles = node.classList.contains("remote") ? label.children : [label.lastElementChild];
    for (const title of titles) {
      let value = title.textContent;
      Object.defineProperty(title, "textContent", {
        get: () => value,
        set(text) {
          writes.push(text);
          value = text;
          // Simulate WebKit clamping the offset during text replacement.
          tabs.scrollLeft = 0;
        },
      });
    }
  }
  const next = [...env.openSessions.keys()].at(-2);
  const node = env.openSessions.get(next).tab;
  node.children[0].click();
  env.window.workspaceForeignTabs([remote]);
  assert.ok(node.classList.contains("active"));
  assert.deepEqual(writes, []);
  assert.equal(tabs.scrollLeft, initial);

  next.title = "本地新标题";
  const renamed = {...remote, title: "远端新标题"};
  env.window.workspaceForeignTabs([renamed]);
  assert.deepEqual(writes, [next.title, renamed.title]);
  assert.equal(tabs.scrollLeft, initial);
  tabs.scrollLeft = 155;
  env.window.workspaceForeignTabs([renamed]);
  assert.equal(tabs.scrollLeft, 155);
});

test("pin and unpin keep the current tab under the pointer on a long strip", () => {
  const env = overflowStrip();
  const me = env.state.current;
  const node = tabs.children.at(-1);
  const initial = node.getBoundingClientRect().left;
  node.children[1].click();
  assert.equal(tabs.children[4], node);
  assert.equal(node.getBoundingClientRect().left, initial);
  env.window.workspaceForeignTabs([]);
  assert.equal(node.getBoundingClientRect().left, initial);
  node.children[1].click();
  assert.equal(tabs.children.at(-1), node);
  assert.equal(node.getBoundingClientRect().left, initial);
  assert.equal(env.state.current, me);
  assert.deepEqual(env.activated, []);
});

test("pinning a partly visible tab reveals its full width without activating it", () => {
  const env = overflowStrip();
  const node = tabs.children[6];
  node.children[1].click();
  assert.equal(node.getBoundingClientRect().left, tabs.getBoundingClientRect().left);
  assert.deepEqual(env.activated, []);
  node.children[1].click();
  assert.equal(node.getBoundingClientRect().left, tabs.getBoundingClientRect().left);
});

test("remote pin waits for the changed state and ignores subsequent background reorders", () => {
  const remote = {kind: "codex", host: "other", key: "remote", pinned: false};
  const env = overflowStrip([remote]);
  const node = tabs.children.at(-1);
  const initial = node.getBoundingClientRect().left;
  node.children[1].click();
  env.window.workspaceForeignTabs([remote]);
  env.window.workspaceForeignTabs([{...remote, pinned: true, pinnedAt: 9}]);
  assert.equal(node.getBoundingClientRect().left, initial);
  tabs.scrollLeft = 55;
  env.window.workspaceForeignTabs([remote]);
  assert.equal(tabs.scrollLeft, 55);
  assert.deepEqual(env.activated, []);
});
