const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");

const read = name => readFileSync(join(__dirname, "../static", name), "utf8");
const source = read("agent-controls.js");
const html = read("index.html");
test("frequent actions keep accessible labels in the footer when space only permits icons", () => {
  const footer = html.slice(html.indexOf('id="footer-actions"'), html.indexOf('id="agent-more"'));
  for (const id of ["shortcut-goal", "shortcut-usage", "shortcut-fast", "shortcut-btw", "open-anchors"]) {
    const tag = footer.match(new RegExp('<button id="' + id + '".*?</button>'))?.[0];
    assert.match(tag, /adaptive-action.*aria-label="[^"]+".*<svg.*<span>.+<\/span>/);
  }
});
test("the quota stays inside the panel, even after a live update", () => {
  const nodes = {};
  const $ = id => nodes[id] ??= {classList:{toggle(){},contains(){return true;}},setAttribute(){}};
  const session = {id:"demo", kind:"codex", attached:true};
  const activeView = {agentInfo:{...session, windows:[{minutes:300,remaining:81}]}};
  const controls = vm.runInNewContext(source + "\nAgentControls", {$,state:{current:session},activeView,Conversation:{}});
  $("shortcut-usage").textContent = "用量";
  for (const chat of [true, false]) {
    $("terminal-wrap").hidden = chat;
    activeView.agentBusy = true;
    controls.toolbar();
    assert.equal($("agent-running").hidden,!chat);
    assert.equal($("agent-more").hidden,false);
    assert.equal($("shortcut-usage").textContent, "用量");
  }
});

test("Chat, Terminal and Shell share a single interrupt under More, bound to the active connection", () => {
  assert.doesNotMatch(html,/id="interrupt-session"/);
  for (const mode of ["chat","terminal","shell"]) {
    let actions = [], interrupts = 0, prompts = 0;
    const dialog = {open:true, close(){this.open = false;}};
    const nodes = {"agent-dialog":dialog,"terminal-wrap":{hidden:mode === "chat"},
      "agent-body":{replaceChildren(...children){ actions = children; }}};
    const $ = id => nodes[id] ??= {hidden:true};
    const session = {kind:mode === "shell" ? "shell" : "codex",attached:true};
    const socket = {readyState:1};
    const view = {socket,agentBusy:true};
    const controls = vm.runInNewContext(source + "\nAgentControls", {
      $,state:{current:session},activeView:view,WebSocket:{OPEN:1},clearTimeout,
      button:(text,css,click) => ({text,css,click}), positionActionPanel(){}, updateConnectionControls(){},
      interruptSession(){interrupts++;}, Approval:{toggleControls(open){if (open) prompts++;}},
    });
    const ctx = {session,view,socket,tab:"more"};
    controls.current = ctx;
    view.firstFrameTimer = 1;
    controls.render(ctx);
    assert.ok(!actions.some(a => a.css.includes("agent-interrupt")));
    view.firstFrameTimer = null;
    controls.render(ctx);
    const stop = actions.filter(a => a.css.includes("agent-interrupt"));
    assert.equal(stop.length,1);
    assert.match(stop[0].text,/Ctrl\+C/);
    assert.equal(interrupts,0);
    view.socket = {readyState:1};
    stop[0].click();
    assert.equal(interrupts,0);
    view.socket = socket;
    stop[0].click();
    stop[0].click();
    assert.equal(interrupts,1);
    assert.equal(prompts,0);
    assert.equal(dialog.open,false);
  }
});
