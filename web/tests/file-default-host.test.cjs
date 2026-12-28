const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("node:vm");

const preview = readFileSync(join(__dirname, "../static/preview.js"), "utf8");
const helper = preview.slice(preview.indexOf("function openFileOnChosenHost("), preview.indexOf("let mermaidLoader;"));

test("a conversation file link routes its path and line to the configured host", () => {
  const messages = [];
  const context = {
    fileDefaultHost: "gpu-box",
    window: {webkit: {messageHandlers: {workspaceOpenFile: {postMessage: message => messages.push(message)}}}},
  };
  vm.runInNewContext(helper + "\nopenFileOnChosenHost({path: '/work/report.md', line: 12, fragment: 'L12'}, {cwd: '/work'});", context);
  assert.deepEqual(JSON.parse(messages[0]), {
    host: "gpu-box", path: "/work/report.md", cwd: "/work", line: 12, fragment: "L12", detached: true,
  });
});

test("the Android bridge receives the same file-open request as JSON", () => {
  const messages = [];
  const context = {
    fileDefaultHost: "gpu-box",
    window: {workspaceNative: {openFile: message => messages.push(message)}},
  };
  vm.runInNewContext(helper + "\nopenFileOnChosenHost({path: '/work/report.md', page: 3}, {});", context);
  assert.deepEqual(JSON.parse(messages[0]), {host: "gpu-box", path: "/work/report.md", cwd: "", page: 3});
});

test("a detached Mac file request pops out without changing the host session", async () => {
  const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
  const source = app.slice(app.indexOf("window.workspaceOpenFileFromNative ="),
    app.indexOf("\nfunction stopSocket("));
  const calls = [];
  const context = {
    window: {workspaceReady: Promise.resolve()},
    state: {host: "local"},
    FilePreview: {open: async () => calls.push("open"), popOut: () => calls.push("popout")},
    notice: () => {},
    console,
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  await context.window.workspaceOpenFileFromNative({path: "/work/report.md", cwd: "/work", detached: true});
  assert.deepEqual(calls, ["open", "popout"]);
});

test("folder actions target the clicked folder, guard host changes and preserve unrelated file selections", async () => {
  const nodes = new Map(), requests = [];
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, {
      focus() {}, setSelectionRange() {}, showModal() {this.open = true;}, close() {this.open = false;},
      replaceChildren(...children) {this.children = children;}
    });
    return nodes.get(id);
  };
  const context = {host: "test", directory: "/work", listings: new Map()};
  const FileBrowser = {context, opened: () => false};
  const actions = vm.runInNewContext(readFileSync(join(__dirname, "../static/file-actions.js"), "utf8") + "\nFileActions", {
    $, FileBrowser, hostLabel: s => s, uiText: (s, host) => s.replace("{0}", host),
    element: (_, __, text) => text, notice() {},
    async api(url, {host, data}) { requests.push({url, host, ...data}); return {deleted: data.paths}; }
  });
  const path = "/work/dir.v1";
  const folder = {context, path, folder: {isConnected: true, dataset: {directoryPath: path}}};
  const event = {preventDefault() {}};
  actions.selected.add("/work/other.md");
  actions.openMutation("rename", folder);
  assert.equal($("file-mutation-name").value, "dir.v1");
  FileBrowser.context = {...context, host: "different"};
  await actions.mutate(event);
  assert.equal(requests.length, 0);
  $("file-mutation-dialog").close();
  FileBrowser.context = context;
  actions.openMutation("delete", folder);
  assert.deepEqual($("file-mutation-paths").children, [path]);
  assert.match($("file-mutation-location").textContent, /test.*隐藏文件/);
  assert.equal(requests.length, 0);
  await actions.mutate(event);
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [
    {url: "/api/file-actions", host: "test", action: "delete", name: "", paths: [path], confirmed: true, folder: true}
  ]);
  assert.deepEqual([...actions.selected], ["/work/other.md"]);
});
