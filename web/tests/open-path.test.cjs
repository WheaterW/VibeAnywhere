const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");

const files = readFileSync(join(__dirname, "../static/files.js"), "utf8");
const source = files.slice(files.indexOf("const PathOpener = {"), files.indexOf("const FileBrowser = {"));

function makeNode(tag, css = "", text = "") {
  let classes = new Set(css.split(/\s+/).filter(Boolean));
  const node = {
    tagName: String(tag).toUpperCase(), textContent: text, title: "", value: "", hidden: false,
    disabled: false, open: false, focused: false, children: [], parentNode: null, listeners: {},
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
    addEventListener(type, listener) { this.listeners[type] = listener; },
    append(...kids) { kids.forEach((kid) => { kid.parentNode = this; this.children.push(kid); }); },
    replaceChildren(...kids) { this.children = []; this.append(...kids); },
    querySelector(selector) {
      const name = selector.startsWith(".") ? selector.slice(1) : "";
      const stack = [...this.children];
      while (stack.length) {
        const child = stack.shift();
        if (name && child.classList.contains(name)) return child;
        stack.push(...(child.children || []));
      }
      return null;
    },
    focus() { this.focused = true; },
    click() { this.listeners.click?.({preventDefault() {}}); },
    showModal() { this.open = true; },
    close() { this.open = false; this.listeners.close?.(); },
  };
  return node;
}

function fixture({blocked = false} = {}) {
  const nodes = {};
  for (const id of ["files-path-form", "files-path-input", "files-path-submit", "files-path-status",
    "path-open-dialog", "path-open-query", "path-open-note", "path-open-list"]) {
    nodes[id] = makeNode("div");
  }
  const calls = {api: [], preview: [], locate: [], show: 0};
  let resolveApi, rejectApi;
  const FileBrowser = {
    context: {host: "local", directory: "/project/docs"},
    scope: () => ({host: "local", path: "/project"}),
    show() { calls.show++; },
    locate(host, path) { calls.locate.push({host, path}); },
  };
  const FilePreview = {
    open(target, context) {
      calls.preview.push({target, context});
      return blocked ? undefined : {};
    },
  };
  const api = (path, options) => {
    calls.api.push({path, ...options});
    return new Promise((resolve, reject) => { resolveApi = resolve; rejectApi = reject; });
  };
  const context = {
    $: (id) => nodes[id], api, FileBrowser, FilePreview,
    element: (tag, css, text) => makeNode(tag, css, text ?? ""),
    button: (text, css, callback) => {
      const node = makeNode("button", css, text);
      node.addEventListener("click", callback);
      return node;
    },
    resolveApi: (value) => resolveApi(value), rejectApi: (error) => rejectApi(error),
  };
  const {PathOpener} = vm.runInNewContext(source + "\n({PathOpener})", context);
  PathOpener.init();
  return {...context, PathOpener, nodes, calls};
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("exact relative result opens the preview and locates the file in the tree", async () => {
  const {nodes, calls, PathOpener, resolveApi} = fixture();
  nodes["files-path-input"].value = "docs/reports/1545/README.md";
  const pending = PathOpener.submit();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.api)), [{
    path: "/api/resolve-path", host: "local",
    params: {path: "docs/reports/1545/README.md", cwd: "/project", directory: "/project/docs"},
  }]);
  assert.equal(nodes["files-path-submit"].disabled, true);
  assert.equal(nodes["files-path-status"].textContent, "正在定位文件…");
  const match = {path: "/project/docs/reports/1545/README.md", name: "README.md",
    relative: "docs/reports/1545/README.md"};
  resolveApi({exact: true, directory: null, matches: [match], truncated: false});
  await pending;
  assert.equal(calls.preview.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.preview[0])),
    {target: {path: match.path}, context: {host: "local", cwd: "/project"}});
  assert.deepEqual(JSON.parse(JSON.stringify(calls.locate)), [{host: "local", path: match.path}]);
  assert.equal(nodes["files-path-input"].value, "");
  assert.equal(nodes["files-path-status"].textContent, "");
  assert.equal(nodes["files-path-submit"].disabled, false);
  assert.equal(nodes["path-open-dialog"].open, false);
});

test("an exact directory navigates the file browser instead of opening a preview", async () => {
  const {nodes, calls, PathOpener, resolveApi} = fixture();
  nodes["files-path-input"].value = "docs/reports";
  const pending = PathOpener.submit();
  resolveApi({exact: true, directory: "/project/docs/reports", matches: [], truncated: false});
  await pending;
  assert.equal(calls.preview.length, 0);
  assert.equal(calls.show, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.locate)),
    [{host: "local", path: "/project/docs/reports/"}]);
  assert.equal(nodes["files-path-input"].value, "");
});

test("a single fuzzy match opens directly and multiple matches open the chooser", async () => {
  const single = fixture();
  single.nodes["files-path-input"].value = "reports/1545/README.md";
  let pending = single.PathOpener.submit();
  single.resolveApi({exact: false, directory: null, truncated: false,
    matches: [{path: "/project/docs/reports/1545/README.md", name: "README.md",
      relative: "docs/reports/1545/README.md"}]});
  await pending;
  assert.equal(single.calls.preview.length, 1);
  assert.equal(single.calls.preview[0].target.path, "/project/docs/reports/1545/README.md");
  assert.equal(single.nodes["path-open-dialog"].open, false);

  const multiple = fixture();
  multiple.nodes["files-path-input"].value = "notes/target.md";
  pending = multiple.PathOpener.submit();
  const matches = [
    {path: "/project/a/notes/target.md", name: "target.md", relative: "a/notes/target.md"},
    {path: "/project/b/notes/target.md", name: "target.md", relative: "b/notes/target.md"},
  ];
  multiple.resolveApi({exact: false, directory: null, truncated: true, matches});
  await pending;
  assert.equal(multiple.calls.preview.length, 0);
  assert.equal(multiple.nodes["path-open-dialog"].open, true);
  assert.equal(multiple.nodes["path-open-query"].textContent, "notes/target.md");
  assert.equal(multiple.nodes["path-open-note"].hidden, false);
  assert.match(multiple.nodes["path-open-note"].textContent, /部分匹配/);
  const rows = multiple.nodes["path-open-list"].children;
  assert.equal(rows.length, 2);
  const first = rows[0].children[0];
  assert.equal(first.classList.contains("file-favorite-open"), true);
  assert.equal(first.title, "/project/a/notes/target.md");
  assert.equal(first.children[0].textContent, "target.md");
  assert.equal(first.children[1].textContent, "a/notes");
  assert.equal(first.focused, true);
  first.click();
  assert.equal(multiple.nodes["path-open-dialog"].open, false);
  assert.equal(multiple.calls.preview.length, 1);
  assert.equal(multiple.calls.preview[0].target.path, "/project/a/notes/target.md");
  assert.equal(multiple.nodes["files-path-input"].value, "");
});

test("missing matches, empty input and API errors are reported without clearing the input", async () => {
  const missing = fixture();
  missing.nodes["files-path-input"].value = "missing.md";
  let pending = missing.PathOpener.submit();
  missing.resolveApi({exact: false, directory: null, matches: [], truncated: false});
  await pending;
  assert.equal(missing.calls.preview.length, 0);
  assert.match(missing.nodes["files-path-status"].textContent, /找不到匹配的文件/);
  assert.equal(missing.nodes["files-path-status"].classList.contains("error"), true);
  assert.equal(missing.nodes["files-path-input"].value, "missing.md");

  const empty = fixture();
  empty.nodes["files-path-input"].value = "   ";
  await empty.PathOpener.submit();
  assert.equal(empty.calls.api.length, 0);
  assert.match(empty.nodes["files-path-status"].textContent, /请输入/);
  assert.equal(empty.nodes["files-path-input"].focused, true);

  const failed = fixture();
  failed.nodes["files-path-input"].value = "broken";
  pending = failed.PathOpener.submit();
  failed.rejectApi(new Error("文件路径无效"));
  await pending;
  assert.equal(failed.nodes["files-path-status"].textContent, "文件路径无效");
  assert.equal(failed.nodes["files-path-submit"].disabled, false);
  assert.equal(failed.nodes["files-path-input"].value, "broken");
});

test("blocked edits keep the typed path and skip tree navigation", async () => {
  const {nodes, calls, PathOpener} = fixture({blocked: true});
  nodes["files-path-input"].value = "README.md";
  PathOpener.open({path: "/project/README.md"}, "local", "/project");
  assert.equal(calls.preview.length, 1);
  assert.equal(calls.locate.length, 0);
  assert.equal(nodes["files-path-input"].value, "README.md");
});
