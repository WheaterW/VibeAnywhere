const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("node:vm");

const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
const configure = app.slice(app.indexOf("const clientParams ="), app.indexOf("const connectionLabel ="));
const controls = app.slice(app.indexOf("// Native navigation delegates"), app.indexOf('$("refresh").addEventListener("click"'));

function setup(search) {
  const state = {viewport: {content: "width=device-width"}, hidden: true};
  const logout = {
    set hidden(value) { state.hidden = value; },
    remove() { state.removed = true; },
    addEventListener(type, fn) { state.click = fn; },
  };
  const document = {
    querySelector() { return state.viewport; },
    documentElement: {classList: {add(name) { (state.classes ??= []).push(name); }}},
  };
  vm.runInNewContext(configure + controls, {
    location: {search}, URLSearchParams, document,
    $: id => id === "logout-web" ? logout : {removeAttribute() {}, close() {}},
    api: async path => { state.path = path; }, loginView() { state.login = true; },
  });
  return state;
}

test("native shells never wire browser logout and only restrict the workspace viewport", () => {
  for (const client of ["ios", "mac", "windows", "android", "nativeBrand"]) {
    const state = setup("?" + client + "=1");
    assert.equal(state.removed, true);
    assert.equal(state.click, undefined);
    assert.ok(state.classes.includes("native-workspace"));
    assert.equal(state.classes.includes("desktop-workspace"), ["mac", "windows"].includes(client));
    assert.match(state.viewport.content, /maximum-scale=1, user-scalable=no/);
  }
});

test("standalone web sessions retain page zoom and explicit web sign-out", async () => {
  const state = setup("");
  assert.equal(state.hidden, false);
  assert.equal(state.viewport.content, "width=device-width");
  await state.click();
  assert.equal(state.path, "/api/logout");
  assert.equal(state.login, true);
});
