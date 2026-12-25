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
  assert.match(actions, /<button id="file-display-settings"[^>]*aria-label="字号与显示设置"/);
  assert.match(actions, /<use href="#i-type"\/>/);
  assert.match(html, /<symbol id="i-type"[^>]*>/);
  const dialogStart = html.indexOf('<dialog id="input-dialog"');
  const dialog = html.slice(dialogStart, html.indexOf("</dialog>", dialogStart));
  assert.match(dialog, /id="size-preview"/);
  assert.match(dialog, /id="size-pdf"/);
});

test("the workspace and the preview open the same display settings dialog", () => {
  const start = app.indexOf("function openDisplaySettings(scope)");
  const line = app.indexOf('$("file-display-settings").addEventListener');
  const wiring = app.slice(start, app.indexOf("\n", line) + 1);
  const opened = [];
  const handlers = {};
  const dialog = {
    dataset: {},
    querySelectorAll() { return []; },
    showModal() { opened.push(this.dataset.scope); },
  };
  vm.runInNewContext(wiring, {
    $: id => id === "input-dialog" ? dialog
      : id === "file-dialog" ? {open: false}
      : id === "chat-pane" ? {hidden: false}
      : {addEventListener(type, handler) { handlers[id + ":" + type] = handler; }},
    FilePreview: {detached: false},
    FileBrowser: {opened: () => false},
    mobileListVisible: () => false,
    state: {current: {}},
  });
  handlers["input-settings:click"]();
  handlers["file-display-settings:click"]();
  assert.deepEqual(opened, ["conversation", "preview"]);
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
  assert.match(app, /FilePreview\.detached \|\| \$\("file-dialog"\)\.open/);
  assert.match(app, /FileBrowser\.opened\(\) \|\| mobileListVisible\(\)/);
  assert.match(app, /node\.hidden = !node\.dataset\.scope\.split\(\" \"\).*includes\(scope\)/);
  assert.match(app, /\$\("file-display-settings"\)\.addEventListener\("click", \(\) => openDisplaySettings\("preview"\)\)/);
});
