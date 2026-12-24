const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");

const source = readFileSync(join(__dirname, "../static/markdown-editor.js"), "utf8");

function fixture(current, options = {}) {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) {
      elements.set(id, {
        id, value: "", hidden: false, disabled: false, textContent: "", scrollTop: 0,
        wrap: "off", attributes: new Map(), clientTop: 0, selection: 0, clientWidth: 600,
        classList: {add() {}, remove() {}},
        getAttribute(name) { return this.attributes.get(name) ?? null; },
        setSelectionRange(start) { this.selection = start; },
        focus() {},
        getBoundingClientRect() { return {top: 0, height: 0, bottom: 0}; },
      });
    }
    return elements.get(id);
  }
  const status = [], rendered = [];
  const sandbox = {
    $: element,
    FilePreview: {
      current, detached: false,
      downloadStatus(text) { status.push(text); },
      renderMarkdown(file, text) { rendered.push(text ?? file.text); },
    },
    getComputedStyle: () => ({lineHeight: "20px"}),
    clearTimeout() {}, setTimeout() { return 0; },
    Blob: class {
      constructor(parts) { this.size = parts.reduce((total, part) => total + part.length, 0); }
    },
    URLSearchParams,
    fetch: options.fetch || (async () => ({ok: true, json: async () => ({revision: "rev-2"})})),
  };
  const {MarkdownEditor} = vm.runInNewContext(source + "\n({MarkdownEditor})", sandbox);
  return {MarkdownEditor, element, status, rendered};
}

function markdown(revision, text) {
  return {host: "local", path: "/notes/周报.md", cwd: "/notes", revision, kind: "markdown", text};
}

test("draft captures unsaved editor text with its base revision", () => {
  const current = markdown("rev-1", "# 周报\n\n初稿\n");
  const {MarkdownEditor, element} = fixture(current);
  assert.equal(MarkdownEditor.draft(), null);
  MarkdownEditor.open();
  assert.equal(element("markdown-source-text").value, current.text);
  assert.equal(MarkdownEditor.draft(), null, "an unchanged editor has no draft");
  element("markdown-source-text").value = "# 周报\n\n修改后的内容\n";
  assert.equal(MarkdownEditor.dirty(), true);
  assert.deepEqual(JSON.parse(JSON.stringify(MarkdownEditor.draft())), {
    host: "local", path: "/notes/周报.md", cwd: "/notes", revision: "rev-1",
    text: "# 周报\n\n修改后的内容\n", line: 0,
  });
});

test("restore reopens an unsaved draft over the freshly loaded file", () => {
  const current = markdown("rev-1", "# 周报\n\n初稿\n");
  const {MarkdownEditor, element, status, rendered} = fixture(current);
  const draft = {host: "local", path: "/notes/周报.md", cwd: "/notes", revision: "rev-1",
    text: "# 周报\n\n修改后的内容\n", line: 0};
  assert.equal(MarkdownEditor.restore(draft), true);
  assert.equal(element("markdown-source-text").value, draft.text);
  assert.equal(current.revision, "rev-1");
  assert.equal(current.text, "# 周报\n\n初稿\n");
  assert.equal(MarkdownEditor.dirty(), true);
  assert.equal(status.at(-1), "已恢复未保存的草稿");
  assert.equal(rendered.at(-1), draft.text, "the preview shows the draft text");
});

test("a file changed off-screen keeps the draft and conflicts until discarded", () => {
  const current = markdown("rev-2", "# 周报\n\n别人改过的内容\n");
  const {MarkdownEditor, status, rendered} = fixture(current);
  const draft = {host: "local", path: "/notes/周报.md", cwd: "/notes", revision: "rev-1",
    text: "# 周报\n\n我的草稿\n", line: 1};
  assert.equal(MarkdownEditor.restore(draft), true);
  assert.equal(current.revision, "rev-1", "saving is still checked against the draft revision");
  assert.equal(current.text, "# 周报\n\n别人改过的内容\n");
  assert.match(status.at(-1), /别处修改/);
  assert.equal(MarkdownEditor.dirty(), true);
  assert.equal(MarkdownEditor.finish(true), true);
  assert.equal(current.revision, "rev-2", "discarding returns to the remote revision");
  assert.equal(rendered.at(-1), current.text, "discarding shows the remote file");
});

test("saving a restored draft adopts the new revision before leaving the editor", async () => {
  const current = markdown("rev-1", "# 周报\n\n初稿\n");
  const {MarkdownEditor} = fixture(current);
  const draft = {host: "local", path: "/notes/周报.md", cwd: "/notes", revision: "rev-1",
    text: "# 周报\n\n修改后的内容\n", line: 0};
  MarkdownEditor.restore(draft);
  await MarkdownEditor.save();
  assert.equal(current.revision, "rev-2");
  assert.equal(current.text, draft.text);
  assert.equal(MarkdownEditor.dirty(), false);
  assert.equal(MarkdownEditor.finish(), true);
  assert.equal(current.revision, "rev-2", "leaving keeps the saved revision");
});
