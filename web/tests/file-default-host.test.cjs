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
