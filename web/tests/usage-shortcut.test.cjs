const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("node:vm");

const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
const place = app.slice(app.indexOf("function placeUsageShortcut("), app.indexOf("\nfunction placeChatHeader("));

function placement(displayClient, mobile) {
  const before = [];
  const target = (id) => ({id, before(node) { before.push(id); }});
  const targets = {"shortcut-agy-fork": target("shortcut-agy-fork"), "terminal-copy": target("terminal-copy")};
  const usage = {id: "shortcut-usage", nextElementSibling: targets["shortcut-agy-fork"]};
  const context = {
    displayClient, mobileWorkspace: {matches: mobile}, before,
    $: (id) => id === "shortcut-usage" ? usage : targets[id],
  };
  vm.runInNewContext(place + "\nplaceUsageShortcut();", context);
  return before[0] || usage.nextElementSibling.id;
}

test("the Mac shortcut footer includes the usage button", () => {
  assert.equal(placement("mac", false), "shortcut-agy-fork");
});

test("usage keeps its existing placement for other clients", () => {
  assert.equal(placement("ios", false), "shortcut-agy-fork");
  assert.equal(placement("windows", false), "shortcut-agy-fork");
  assert.equal(placement("android", false), "shortcut-agy-fork");
  assert.equal(placement(null, true), "shortcut-agy-fork");
  assert.equal(placement(null, false), "terminal-copy");
});
