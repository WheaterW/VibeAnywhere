const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");

const source = readFileSync(join(__dirname, "../static/file-actions.js"), "utf8");
function setup(api) {
  const context = {host: "local"};
  const nodes = {
    "folder-download-dialog": {showModal() { this.open = true; }},
    "folder-download-link": {removeAttribute(key) { delete this[key]; }},
    "folder-download-status": {}, "folder-download-path": {}, "files-context-menu": {},
  };
  const actions = vm.runInNewContext(source + "\nFileActions", {
    api, $: id => nodes[id], nativeClient: false, URLSearchParams, AbortController, FileBrowser: {context},
  });
  return {actions, context, nodes};
}

test("folder archive uses the chosen directory and an explicit download link", async () => {
  const path = "/data/夜间 报告";
  const archive = "/state/file-archives/unique/夜间 报告.zip";
  const {actions, context, nodes} = setup(async (url, {host, data}) => {
    assert.equal(url, "/api/file-actions");
    assert.equal(host, "local");
    assert.equal(data.action, "archive");
    assert.deepEqual([...data.paths], [path]);
    return {path: archive, files: 5, skipped: 1};
  });
  await actions.packFolder({context, path});
  const link = nodes["folder-download-link"];
  assert.equal(link.hidden, false);
  assert.equal(link.download, "夜间 报告.zip");
  assert.equal(new URL(link.href, "http://localhost").searchParams.get("path"), archive);
  assert.match(nodes["folder-download-status"].textContent, /5 个文件.*跳过 1/);
});

test("closed dialogs and stale directory targets never offer an obsolete ZIP", async () => {
  let done;
  const {actions, context, nodes} = setup(() => new Promise(resolve => { done = resolve; }));
  await actions.packFolder({context, path: "/"});
  await actions.packFolder({context: {}, path: "/other"});
  assert.equal(done, undefined);
  const pending = actions.packFolder({context, path: "/src"});
  nodes["folder-download-dialog"].open = false;
  done({path: "/old.zip"});
  await pending;
  assert.equal(nodes["folder-download-link"].href, undefined);
  assert.equal(nodes["folder-download-link"].hidden, true);
});
