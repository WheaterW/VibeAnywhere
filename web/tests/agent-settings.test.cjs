const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");

const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
const source = app.slice(app.indexOf("function bindAgentSettings()"), app.indexOf("function openDisplaySettings("));
const idle = () => new Promise(resolve => setImmediate(resolve));

function setup() {
  const elements = {}, calls = [];
  const $ = id => elements[id] ??= {
    value: "", classList: {toggle() {}},
    addEventListener(type, fn) { this[type] = fn; },
  };
  const state = {host: "local"};
  const api = (path, {host, data}) => new Promise((resolve, reject) => {
    calls.push({path, host, data: data && JSON.parse(JSON.stringify(data)), resolve, reject});
  });
  vm.runInNewContext(source, {state, $, api, hostLabel: host => host,
    agentKinds: ["codex", "claude", "agy"], loadCatalog: () => {}});
  const open = () => { $("agent-proxy").open = true; $("agent-proxy").toggle(); };
  const submit = () => $("proxy-form").submit({preventDefault() {}});
  return {state, $, calls, open, submit};
}

test("load per-account commands and save a single explicit proxy update", async () => {
  const {$, calls, open, submit} = setup();
  open();
  assert.equal(calls[0].path, "/api/agent-settings");
  assert.equal($("proxy-fields").disabled, true);
  calls[0].resolve({mode:"inherit", commands:{codex:"custom"}, revision:"previous"});
  await idle();
  assert.equal($("launch-codex").value, "custom");
  assert.equal($("agent-commands").open, true);
  $("launch-codex").value = "";
  $("launch-agy").value = " demo_agy ";
  $("proxy-mode").value = "http";
  $("proxy-mode").change();
  $("proxy-port").value = "7890";
  submit();
  submit();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].data, {mode:"http", ip:"127.0.0.1", port:7890, commands:{agy:"demo_agy"}, revision:"previous"});
  calls[1].reject(Object.assign(new Error("conflict"), {status:409}));
  await idle();
  assert.equal($("proxy-reload").hidden, false);
  submit();
  assert.equal(calls.length, 2);
  $("proxy-reload").click();
  calls[2].resolve({mode:"off", commands:{}, revision:"new"});
  await idle();
  assert.equal($("proxy-address").hidden, true);
  assert.equal($("launch-agy").value, "");
});

test("discard a late settings response after reopening or switching hosts", async () => {
  const {$, state, calls, open, submit} = setup();
  open();
  $("input-dialog").close();
  open();
  calls[1].resolve({mode:"inherit", commands:{}, revision:"current"});
  await idle();
  calls[0].resolve({mode:"http", commands:{codex:"old"}, revision:"old"});
  await idle();
  assert.equal($("launch-codex").value, "");
  state.host = "different";
  submit();
  assert.equal(calls.length, 2);
});
