const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");

function setup() {
  const nodes = {}, calls = [];
  const $ = id => nodes[id] ||= {addEventListener(name, fn) { this[name] = fn; },
    showModal() { this.open = true; }, close() { this.open = false; }, focus() {}};
  const source = readFileSync(join(__dirname, "../static/trash.js"), "utf8");
  const trash = vm.runInNewContext(source + "\nSessionTrash", {$, kindName: {}, hostLabel: x => x,
    state: {}, openSessions: new Map(), notice() {}, Conversation: {cache: new Map(), cacheKey() {}},
    api: async (path, {data}) => calls.push([path, data.action])});
  trash.init();
  return {trash, $, calls};
}

test("each recoverable session has one enabled confirmation, even on repeated clicks", async () => {
  for (const kind of ["codex", "claude", "agy"]) {
    const {trash, $, calls} = setup();
    trash.confirm({kind, id: "id1", token: "running"}, "local");
    assert.equal($("trash-review").hidden, true);
    assert.equal($("trash-consent").hidden, true);
    assert.equal($("trash-submit").disabled, false);
    assert.equal($("trash-submit").hidden, false);
    await Promise.all([$("trash-submit").click(), $("trash-submit").click()]);
    assert.deepEqual(calls, [["/api/session-trash", "trash"]]);
    assert.equal($("trash-confirm").open, false);
  }
});

test("a non-restorable shell still requires explicit consent after a normal chat", async () => {
  const {trash, $, calls} = setup();
  trash.confirm({kind: "claude", id: "id1"}, "local");
  trash.confirm({kind: "shell", token: "running"}, "local");
  $("trash-review").click();
  assert.equal($("trash-consent").hidden, false);
  await trash.remove();
  assert.equal(calls.length, 0);
  $("trash-checked").checked = true;
  $("trash-checked").change();
  await trash.remove();
  assert.equal(calls[0][0], "/api/terminal-delete");
});
