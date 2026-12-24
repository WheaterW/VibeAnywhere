const {test} = require("node:test");
const assert = require("node:assert/strict");
const {existsSync, readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");

const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
const startup = app.slice(0, app.indexOf("const $ ="));
const request = app.slice(app.indexOf("async function api("), app.indexOf("function notice("));
const marked = join(__dirname, "../../packaging/node_modules/marked/lib/marked.umd.js");

function oldWebView() {
  const context = vm.createContext({
    URLSearchParams: class extends URLSearchParams { get size() { return undefined; } },
    FormData: class {},
    fetch: async (url, options) => ({ok: true, json: () => ({url, options})}),
  });
  vm.runInContext("delete Array.prototype.at; delete Array.prototype.findLast; delete Object.hasOwn;", context);
  vm.runInContext(startup + request, context);
  return context;
}

test("history and file requests preserve parameters without URLSearchParams.size", async () => {
  const {api} = oldWebView();
  const params = {kind: "codex", id: "session", anchor: "item:42"};
  const history = await api("/api/history", {host: "local", params});
  assert.equal(history.url, "/api/history?kind=codex&id=session&anchor=item%3A42&host=local");
  const path = "/文档/1 + 2 & 3.md";
  const file = await api("/api/file-preview", {params: {path}});
  assert.equal(new URL(file.url, "http://localhost").searchParams.get("path"), path);
  assert.equal((await api("/api/status")).url, "/api/status");
});

test("launch POST forwards the client's abort signal", async () => {
  const {api} = oldWebView();
  const {signal} = new AbortController();
  const response = await api("/api/launch", {data: {kind: "codex", mode: "new"}, signal});
  assert.equal(response.options.method, "POST");
  assert.equal(response.options.signal, signal);
});

function launchFixture(api, activate) {
  const state = {host: "local", path: "/project"};
  const openSessions = new Map();
  const terminalLaunches = new Map();
  const catalogRefreshes = [];
  const attached = [];
  let expire;
  const startSource = app.slice(app.indexOf("async function start("), app.indexOf("let folderBase"));
  const {start} = vm.runInNewContext(startSource + "\n({start})", {
    state, openSessions, terminalLaunches, api, AbortController,
    prepareTerminal(item) {
      openSessions.set(item, {});
      return item;
    },
    activateSession: activate,
    connectInBackground: (session) => attached.push(session),
    loadCatalog: (refresh) => catalogRefreshes.push(refresh),
    showConnectionStatus() {},
    render() {},
    console: {error() {}},
    setTimeout(callback) { expire = callback; },
    clearTimeout() {},
  });
  return {start, state, openSessions, terminalLaunches, attached, catalogRefreshes, expire: () => expire()};
}

test("a tab rendering failure does not interrupt terminal creation and attachment", async () => {
  const events = [];
  const fixture = launchFixture(async () => {
    events.push("request");
    return {token: "terminal-token"};
  }, () => {
    events.push("display");
    throw new Error("rendering failed");
  });
  await fixture.start("codex", "new");
  assert.deepEqual(events, ["request", "display"]);
  assert.equal(fixture.attached[0].token, "terminal-token");
  assert.equal(fixture.attached[0].opening, false);
});

test("a stalled launch ends the loading state and refreshes the session list", async () => {
  let attempts = 0;
  const fixture = launchFixture((path, {signal}) => {
    attempts++;
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), {once: true});
    });
  }, () => {});
  const launch = fixture.start("codex", "new");
  assert.equal(fixture.state.busy, true);
  fixture.expire();
  await launch;

  const [session] = fixture.openSessions.keys();
  assert.match(session.launchError, /启动超时/);
  assert.equal(session.opening, false);
  assert.equal(fixture.state.busy, false);
  assert.equal(fixture.terminalLaunches.size, 0);
  assert.equal(attempts, 1);
  assert.deepEqual(fixture.catalogRefreshes, [true]);
});

test("older WebViews retain tail lookup, previous input navigation and own-property checks", () => {
  const context = oldWebView();
  assert.equal(vm.runInContext("[1, 2, 3].at(-1)", context), 3);
  assert.equal(vm.runInContext("[].at(-1)", context), undefined);
  assert.equal(vm.runInContext("[1, 2, 4].findLast(n => n < 4)", context), 2);
  assert.equal(vm.runInContext("Object.hasOwn(Object.create({key: 1}), 'key')", context), false);
  assert.equal(vm.runInContext("Object.hasOwn({hasOwnProperty: 0}, 'hasOwnProperty')", context), true);
});

test("modern WebViews keep their native implementations", () => {
  const context = vm.createContext({});
  const native = vm.runInContext("[Array.prototype.at, Array.prototype.findLast, Object.hasOwn]", context);
  vm.runInContext(startup, context);
  assert.deepEqual(vm.runInContext("[Array.prototype.at, Array.prototype.findLast, Object.hasOwn]", context), native);
});

test("the bundled Markdown parser can render with older WebView builtins", {skip: !existsSync(marked)}, () => {
  const context = oldWebView();
  vm.runInContext(readFileSync(marked, "utf8"), context);
  const html = vm.runInContext(`
    const parser = new marked.Marked({extensions: [{name: "test", renderer() {}}]});
    parser.parse("## 标题\\n\\n- **链接** [文件](./README.md)");
  `, context);
  assert.match(html, /<h2>标题<\/h2>/);
  assert.match(html, /<strong>链接<\/strong>/);
  assert.match(html, /href="\.\/README.md"/);
});
