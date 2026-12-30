const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("node:vm");

const html = readFileSync(join(__dirname, "../static/index.html"), "utf8");
const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");

test("the file preview header exposes the display settings entry", () => {
  const start = html.indexOf('<div class="file-actions">');
  const actions = html.slice(start, html.indexOf("</div>", start));
  assert.match(actions, /<button id="file-display-settings"[^>]*aria-label="文件预览设置"/);
  assert.match(actions, /<use href="#i-type"\/>/);
  assert.match(html, /<symbol id="i-type"[^>]*>/);
  const dialogStart = html.indexOf('<dialog id="input-dialog"');
  const dialog = html.slice(dialogStart, html.indexOf("</dialog>", dialogStart));
  assert.match(dialog, /id="size-preview"/);
  assert.match(dialog, /id="size-pdf"/);
});

test("only the file toolbar opens preview settings, even with the dock open", () => {
  const start = app.indexOf("function openDisplaySettings(scope)");
  const line = app.indexOf('$("file-display-settings").addEventListener');
  const wiring = app.slice(start, app.indexOf("\n", line) + 1);
  const opened = [];
  const preview = {open: false, classList: {contains: name => name === "beside-chat"}};
  const title = {};
  const nodes = [...html.matchAll(/<[^>]*?id="([^"]+)"[^>]*?data-scope="([^"]+)"/g)]
    .map(([,id,scope]) => ({id, dataset: {scope}}));
  const visible = id => !nodes.find(node => node.id === id).hidden;
  const check = isPreview => {
    assert.equal(title.textContent, isPreview ? "文件预览设置" : "显示与输入设置");
    for (const id of ["agent-proxy", "ui-language", "file-default-host", "size-chat"])
      assert.equal(visible(id), !isPreview, id);
    for (const id of ["size-preview", "size-pdf"]) assert.equal(visible(id), isPreview, id);
  };
  const handlers = {};
  const dialog = {
    dataset: {},
    querySelectorAll() { return nodes; },
    showModal() { opened.push(this.dataset.scope); },
  };
  vm.runInNewContext(wiring, {
    uiText: text => text,
    $: id => id === "input-title" ? title : id === "input-dialog" ? dialog
      : id === "file-dialog" ? preview
      : id === "chat-pane" ? {hidden: false}
      : {addEventListener(type, handler) { handlers[id + ":" + type] = handler; }},
    FilePreview: {detached: false},
    FileBrowser: {opened: () => false},
    mobileListVisible: () => false,
    state: {current: {}},
  });
  handlers["input-settings:click"]();
  preview.open = true;
  handlers["input-settings:click"]();
  check(false);
  handlers["file-display-settings:click"]();
  check(true);
  preview.classList.contains = () => false;
  handlers["input-settings:click"]();
  check(false);
  assert.deepEqual(opened, ["conversation", "conversation", "preview", "conversation"]);
});

test("the display settings expose an adjustable default font size", () => {
  const dialogStart = html.indexOf('<dialog id="input-dialog"');
  const dialog = html.slice(dialogStart, html.indexOf("</dialog>", dialogStart));
  assert.match(dialog, /<label for="size-base"[^>]*>默认字号<\/label><select[^>]*id="size-base"[^>]*data-size="base"/);
  assert.match(dialog, /id="base-size-hint"/);
  assert.ok(dialog.indexOf('id="size-base"') < dialog.indexOf('id="size-chat"'));
  assert.match(app, /const displayChoices = \{\r?\n  base: listSizes,/);
  assert.match(app, /css\.setProperty\("font-size", size \+ "px"\)/);
  assert.match(app, /function refreshDefaultLabels\(\)/);
  assert.match(app, /currentDefaultFontSize\(\)/);
  const style = readFileSync(join(__dirname, "../static/style.css"), "utf8");
  assert.match(style, /max-width: var\(--chat-width, 880px\)/);
});

test("display settings are scoped to the visible interface", () => {
  const dialogStart = html.indexOf('<dialog id="input-dialog"');
  const dialog = html.slice(dialogStart, html.indexOf("</dialog>", dialogStart));
  for (const [control, scopes] of [
    ["size-base", "conversation terminal list"],
    ["size-chat", "conversation"],
    ["size-composer", "conversation"],
    ["size-table-column", "conversation"],
    ["size-terminal", "terminal"],
    ["size-sessions", "list"],
    ["size-files", "list"],
    ["size-preview", "preview"],
    ["size-pdf", "preview"],
  ]) {
    assert.match(dialog, new RegExp(`id="${control}"[^>]*data-scope="${scopes}"`), control);
  }

  assert.match(app, /FileBrowser\.opened\(\) \|\| mobileListVisible\(\)/);
  assert.match(app, /node\.hidden = !node\.dataset\.scope\.split\(\" \"\).*includes\(scope\)/);
  assert.match(app, /\$\("file-display-settings"\)\.addEventListener\("click", \(\) => openDisplaySettings\("preview"\)\)/);
});
