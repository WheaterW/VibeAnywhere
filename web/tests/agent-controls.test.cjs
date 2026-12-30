const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");
const approval = readFileSync(join(__dirname, "../static/approval.js"),"utf8");
const source = approval.slice(approval.indexOf("function claudeConfirmation("),approval.indexOf("// Advertise shortcuts")) +
  ["agent-controls", "delivery"].map(name =>
  readFileSync(join(__dirname, "../static/" + name + ".js"), "utf8")).join("\n");

function setup() {
  let now = 0, interval;
  const timers = new Map(), sent = [];
  const session = {kind: "codex", token: "test", host: "local", id: "same"};
  const socket = {readyState: 1, send: data => sent.push(JSON.parse(data)), close: () => sent.push("close")};
  const view = {socket, terminal: {paste: text => view.capturePaste(text)}};
  const env = {
    state: {current: session}, activeView: view, WebSocket: {OPEN: 1}, window: {dispatchEvent() {}},
    Event, crypto: require("node:crypto").webcrypto, encoder: new TextEncoder(), performance: {now: () => now},
    updateConnectionControls() {}, Conversation: {trackInput() {}}, serverClockOffset: 0,
    requiresTerminalInput: () => view.terminalAttention, waitForSubmission() {}, document: {},
    setTimeout(fn, delay) {timers.set(delay, fn); return delay;}, clearTimeout(id) {timers.delete(id);},
    setInterval(fn) {interval = fn;}, clearInterval() {},
    $: () => ({open: true}), Approval: {}, terminalScreen: () => env.rows,
    keys: {Down: "down", Up: "up", Enter: "enter"}, inputBytes: key => sent.push(key),
  };
  const helpers = vm.runInNewContext(source + "\n({agentMenu,agentFooter,usageRows,AgentControls,Delivery})", env);
  const {AgentControls: controls, Delivery: delivery} = helpers;
  const renderPanel = controls.render.bind(controls);
  controls.render = controls.toolbar = () => {};
  const start = () => delivery.start(view, {session, socket, token: session.token, text: "draft"}, true);
  const ack = stage => delivery.receive(view, JSON.stringify({type: "receipt", id: sent[0].id, stage}));
  return {env, renderPanel, sent, start, ack, controls, delivery, view, session, socket, timers, ...helpers,
    tick: value => {now = value; interval();}};
}

const picker = ["Select Model and Effort", "› 1. model-a (current)", "  2. model-b",
  "Press enter to confirm or esc to go back"];

test("only unambiguous CLI pickers qualify for control", () => {
  const {agentMenu} = setup();
  assert.equal(agentMenu(picker).selected, 0);
  assert.equal(agentMenu(["Select Reasoning Level for model-b", "  1. Low", "› 2. High", picker[3]]).selected, 1);
  assert.equal(agentMenu(["Select model", "❯ 1. Default", "  2. Other", "Enter to confirm · Esc to cancel"]).selected, 0);
  assert.equal(agentMenu(picker.slice(0, 3)), null);
  assert.equal(agentMenu([picker[0], "Do you want to proceed?", ...picker.slice(1)]), null);
  assert.equal(agentMenu([picker[0], "› 1. first", "› 2. second", picker[3]]), null);
  assert.equal(agentMenu([picker[0], "› 1. first", "  3. third", picker[3]]), null);
});

test("the confirmed option must match the live cursor, connection and host", () => {
  const {controls, session, socket, view, env, agentMenu, sent} = setup();
  env.rows = picker;
  const ctx = controls.current = {...session, session, socket, view, phase: "menu", menu: agentMenu(picker), command: "model"};
  controls.choose(ctx, ctx.menu, 1);
  controls.confirm(ctx, ctx.menu);
  assert.deepEqual(sent, ["down"]);
  env.rows = [picker[0], "  1. model-a (current)", "› 2. model-b", picker[3]];
  controls.observe(env.rows);
  assert.equal(ctx.menu.selected, 1);
  session.host = "another";
  controls.confirm(ctx, ctx.menu);
  assert.deepEqual(sent, ["down"]);
  session.host = "local";
  controls.confirm(ctx, ctx.menu);
  controls.confirm(ctx, ctx.menu);
  assert.deepEqual(sent, ["down", "enter"]);
});

test("usage excludes context percentages and stale session footers", () => {
  const {usageRows, agentFooter} = setup();
  const rows = usageRows(["Context window: 90% left", "Current session", "██ 18% used", "Resets tomorrow",
    "│ Weekly limit: 0% left │", "Daily limit: 101% left"]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].remaining, 82);
  assert.equal(rows[0].resetText, "Resets tomorrow");
  assert.equal(rows[1].remaining, 0);
  const id = "00000000-0000-4000-8000-000000000001";
  const footer = [id + " · model high · /project"];
  assert.equal(agentFooter(footer, "codex", id), "model high");
  assert.equal(agentFooter(footer, "codex", "another"), "");
});

test("an acknowledgement cannot submit twice or regress the write stage", () => {
  const {start, ack, sent, view, timers, env} = setup();
  start();
  ack("received"); ack("pasted"); ack("pasted");
  const enter = timers.get(350);
  enter(); enter(); ack("written"); ack("pasted");
  assert.deepEqual(sent.map(f => f.phase), ["paste", "enter"]);
  assert.equal(view.submission.stage, "written");
  assert.ok(view.submission.committed);
  assert.ok(!JSON.stringify(env.window.workspaceTimingStats()).includes("draft"));
});

test("only a complete bracketed Codex editor can beat the paste timer", () => {
  const {start, ack, view, env, sent, delivery, timers} = setup();
  view.terminal.paste = text => view.capturePaste("\x1b[200~" + text + "\x1b[201~");
  view.terminal.buffer = {active: {cursorY: 1}};
  env.codexComposerBounds = () => ({input: 1, bottom: 2});
  start();
  ack("pasted");
  const fallback = timers.get(350);
  delivery.pasteEcho(view, ["────", "› dra", "────"]);
  assert.equal(sent.length, 1);
  delivery.pasteEcho(view, ["────", "› draft", "────"]);
  assert.equal(sent[1].phase, "enter");
  fallback();
  assert.equal(sent.length, 2);
});

test("written releases only its own draft, uses server time and promptly checks the tail", async () => {
  for (const edited of [false, true]) {
    const {start, ack, view, env, sent, delivery, timers, session} = setup();
    const field = {value: "draft"};
    env.$ = () => field;
    env.resizeDraft = () => {};
    let reads = 0;
    Object.assign(env.Conversation, {session, page: {}, readCodexTail() { reads++; }});
    start();
    ack("pasted");
    timers.get(350)();
    if (edited) view.draftRevision = 2;
    assert.equal(field.value, "draft");
    delivery.receive(view, JSON.stringify({type:"receipt", id:sent[0].id, stage:"written", enteredAt:1234}));
    assert.equal(view.submission.committed, 1234);
    assert.equal(field.value, edited ? "draft" : "");
    assert.equal(view.submission.text, "draft");
    await timers.get(80)();
    assert.equal(reads, 1);
    view.submission = null;
    await timers.get(300)();
    assert.equal(reads, 1);
    assert.equal(sent.length, 2);
  }
});

test("lost receipt or an approval between paste and enter never replays input", () => {
  for (const approval of [true, false]) {
    const {start, ack, sent, view, timers, delivery} = setup();
    start();
    if (approval) {
      ack("pasted");
      view.terminalAttention = true;
      timers.get(350)();
    } else timers.get(10000)();
    assert.ok(view.submission.waiting);
    view.socket = {...view.socket};
    delivery.connected(view);
    ack("pasted");
    assert.deepEqual(sent.map(f => f.phase), ["paste", "check"]);
    assert.equal(sent[0].id, sent[1].id);
  }
});

test("only a stale visible connection is closed, and ping never reaches the PTY", () => {
  const {view, socket, delivery, tick, sent, env} = setup();
  delivery.monitor(view, socket, () => sent.push("reconnect"));
  env.document.hidden = true;
  tick(18000);
  assert.equal(sent.length, 0);
  env.document.hidden = false;
  tick(24000);
  tick(36000);
  assert.deepEqual(sent, [{type:"ping"}, "reconnect", "close"]);
});

function closing(command, phase, rows) {
  const fixture = setup();
  const {env, controls, socket, session, view, agentMenu} = fixture;
  env.keys.Escape = "esc";
  env.$ = () => ({open: true, close() {}});
  env.rows = rows;
  env.terminalPromptNeedsAttention = () => false;
  env.readTerminalApproval = lines => lines.includes("Approval");
  controls.current = {...session, session, socket, view, command, phase, menu: agentMenu(rows), before: "/" + command};
  return fixture;
}

test("closing reasoning and its known parent unwinds one observed level at a time", () => {
  const child = ["Select Reasoning Level for model-b", "  1. Low", "› 2. High", picker[3]];
  const {controls,view,sent,agentMenu} = closing("model","menu",child);
  controls.current.parents = [agentMenu(picker).key];
  controls.close(true);
  controls.observe(child);
  assert.deepEqual(sent, ["esc"]);
  controls.observe(picker);
  controls.observe(picker);
  controls.observe(["› Ask Codex to do anything"]);
  assert.deepEqual(sent, ["esc","esc"]);
  assert.equal(view.agentLock, false);
});

test("delayed usage overlays close once and idle, approvals or switched tabs receive no key", () => {
  const overlay = ["Current session", "██ 24% used", "Esc to close"];
  const {controls,sent,view} = closing("usage","response",["/usage"]);
  controls.close(true);
  controls.observe(overlay);
  controls.observe(overlay);
  controls.observe(["❯ "]);
  assert.deepEqual(sent, ["esc"]);
  assert.equal(view.agentLock, false);
  for (const rows of [["Approval", ...overlay], ["Working · esc to interrupt"], ["› "], ["Esc to close"]]) {
    const other = closing("usage","result",rows);
    other.controls.current.usageOverlay = true;
    other.controls.close(true);
    assert.deepEqual(other.sent, []);
  }
  const switched = closing("model","menu",picker);
  switched.view.socket = {...switched.socket};
  switched.controls.close(true);
  assert.deepEqual(switched.sent, []);
});

test("Fast requires a new completion, then waits for confirmation", () => {
  const {controls, sent, view} = closing("fast","echo",[]);
  controls.commandEcho = () => true;
  controls.observe(["› /fast"]);
  assert.deepEqual(sent, []);
  controls.observe(["› /fast"," /fast  toggle fast mode"]);
  assert.deepEqual(sent, ["enter"]);
  assert.equal(controls.current.phase, "response");
  controls.observe(["• Fast mode is now on"]);
  assert.equal(controls.current.phase, "result");
  assert.equal(view.agentModel, undefined);
});

test("only observed model and effort changes update non-Codex labels", () => {
  const {controls,view,session,agentFooter} = closing("model","confirm",[]);
  session.kind = "claude";
  controls.observe(["⎿ Set model to Sonnet"]);
  assert.equal(view.agentModel, "Sonnet");
  assert.equal(agentFooter(["Model: Gemini · Effort: High"], "agy"), "Gemini · High");
});

test("restored pre-Enter snapshot can reconcile a server write without sending another key", () => {
  const {start, sent, view, delivery, env, timers} = setup();
  start();
  const pending = view.submission;
  let checked = 0;
  env.waitForSubmission = () => checked++;
  delivery.uncertain(view);
  view.socket = {...view.socket};
  delivery.connected(view);
  delivery.receive(view, JSON.stringify({type:"receipt",id:pending.requestId,stage:"written",enteredAt:42}));
  assert.equal(pending.committed,42);
  assert.equal(checked,1);
  timers.get(1200)();
  assert.equal(checked,2);
  view.submission = null;
  timers.get(3000)();
  assert.equal(checked,2);
  assert.deepEqual(sent.map(f=>f.phase),["paste","check"]);
});

test("running Codex requires a fresh completion and the exact cursor echo before Enter", () => {
  const working = "◦ Working (3s • esc to interrupt)";
  for (const command of ["model", "fast"]) {
    const {controls, sent, env, view} = closing("", "", [working, "› Ask Codex"]);
    env.emptyNativePrompt = () => true;
    env.waitingForAgy = () => false;
    controls.streaming = () => true;
    const ctx = controls.current;
    controls.start(ctx, command);
    controls.commandEcho = () => true;
    controls.observe([working, "› /" + command]);
    assert.deepEqual(sent, ["\x1b[200~/" + command + "\x1b[201~"]);
    controls.observe([working, "› /" + command, "  /" + command + "  choose"]);
    assert.equal(sent.at(-1), "enter");
    if (command === "fast") {
      controls.observe(["• Service tier set to priority", working, "› Ask Codex"]);
      assert.equal(view.agentFast, true);
      assert.equal(view.agentLock, false);
    } else {
      env.rows = picker;
      controls.observe(picker);
      controls.applyChoice(ctx,ctx.menu,1);
      assert.equal(sent.at(-1), "down");
      env.rows = [picker[0], "  1. model-a (current)", "› 2. model-b", picker[3]];
      controls.observe(env.rows);
      assert.deepEqual(sent.slice(1), ["enter","down","enter"]);
    }
  }
});

test("running-task controls never type over drafts, approvals or a different agent", () => {
  for (const mode of ["draft", "approval", "claude", "locked"]) {
    const {controls, sent, env, session, view} = closing("", "", ["• Working (esc to interrupt)", "›"]);
    env.emptyNativePrompt = () => mode !== "draft";
    env.waitingForAgy = () => false;
    if (mode === "approval") env.Approval.current = {};
    if (mode === "locked") view.nativeLocked = true;
    if (mode === "claude") session.kind = mode;
    controls.start(controls.current,"model");
    assert.deepEqual(sent,[]);
  }
});

test("a foreground probe repairs only an unresponsive socket from the same connection", () => {
  for (const mode of ["healthy","replaced","hidden","stuck"]) {
    const {delivery, env, sent, timers, view} = setup();
    delivery.wake(view, () => sent.push("reconnect"));
    if (mode === "healthy") view.probe = null;
    if (mode === "replaced") view.socket = {...view.socket};
    if (mode === "hidden") env.document.hidden = true;
    timers.get(2500)();
    assert.deepEqual(sent, [{type:"ping"}, ...(mode === "stuck" ? ["reconnect"] : [])]);
  }
});

const effortTitle = "Select Reasoning Level for GPT-6.3 Astra";
const effort = [effortTitle, "1. Low", "2. Medium", "3. High", "› 4. Extra High (current)  Slower", "5. More reasoning...", picker[3]];
const more = [effortTitle, "1. Low", "2. Medium", "3. High", "4. Extra High   More thorough", "› 5. More reasoning...", picker[3]];
const advanced = ["More Reasoning Levels for GPT-6.3 Astra", "› 1. Max", "2. Back", picker[3]];

function frame(f, lines) {
  f.env.rows = lines;
  return f.controls.observe(lines);
}

const advancedSession = ["Advanced Reasoning", "⚠ Consumes usage limits faster", "",
  "› 1. Max    For difficult problems when quality matters more than speed · higher usage",
  "  2. Ultra  For demanding work using multiple agents · highest usage", "enter session · esc back", ""];

test("Codex Advanced Reasoning opens during a turn and requires a matching effort receipt", () => {
  const f = closing("model","menu",more);
  const ctx = f.controls.current;
  ctx.duringTurn = true;
  f.controls.showMenu(ctx,ctx.menu);
  f.controls.applyChoice(ctx,ctx.menu,4);
  frame(f,advancedSession.slice(0,5));
  assert.equal(ctx.phase,"confirm");
  frame(f,["• Running command", ...advancedSession]);
  assert.equal(ctx.phase,"menu");
  assert.equal(ctx.menu.advanced,true);
  assert.equal(ctx.parents.length,1);
  assert.deepEqual(Array.from(ctx.menu.options,o => o.name),["Max","Ultra"]);
  f.controls.applyChoice(ctx,ctx.menu,1);
  frame(f,advancedSession.map(row => row.replace("› 1.", "1.").replace("  2.", "› 2.")));
  assert.deepEqual(f.sent,["enter","down","enter"]);
  f.env.emptyNativePrompt = () => true;
  frame(f,["› Ask Codex", "GPT-6.3 Astra xhigh fast · /demo"]);
  assert.equal(ctx.phase,"confirm");
  frame(f,["› Ask Codex", "GPT-6.3 Astra ultra fast · /demo"]);
  assert.equal(ctx.phase,"result");
  assert.equal(ctx.view.agentLock,false);
});

test("compact menus require their own footer and cannot contain an approval", () => {
  const {agentMenu} = setup();
  assert.equal(agentMenu(advancedSession.slice(0,5),"codex"),null);
  assert.equal(agentMenu(["Advanced Reasoning","Do you want to proceed?",...advancedSession.slice(1)],"codex"),null);
  assert.equal(agentMenu(advancedSession,"claude"),null);
});

test("only one pending click survives an xterm write and only on the identical live cursor", () => {
  for (const next of [effort,more,null]) {
    const f = closing("model","menu",effort);
    const ctx = f.controls.current;
    f.view.terminalWrites = 1;
    f.controls.applyChoice(ctx,ctx.menu,3);
    f.controls.applyChoice(ctx,ctx.menu,3);
    assert.deepEqual(f.sent,[]);
    if (!next) f.controls.close();
    f.view.terminalWrites = 0;
    frame(f,next || effort);
    frame(f,next || effort);
    assert.deepEqual(f.sent,next === effort ? ["enter"] : []);
  }
});

test("usage reads metadata immediately and keeps live limits regardless of arrival order", async () => {
  for (const liveFirst of [false,true]) {
    const f = closing("","",[]);
    const ctx = f.controls.current;
    ctx.error = "previous failure";
    f.env.AbortController = AbortController;
    const calls = [];
    f.env.api = (_, {params}) => new Promise(resolve => {
      calls[params.refresh] = () => resolve({id:ctx.id,kind:"codex",live:!!params.refresh,
        windows:[{remaining:params.refresh ? 62 : 78}], updated:params.refresh ? 200 : 100});
    });
    const pending = f.controls.load(ctx,true);
    assert.equal(ctx.error,"");
    calls[Number(liveFirst)]();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ctx.loading,true);
    assert.equal(f.view.agentInfo.windows[0].remaining,liveFirst ? 62 : 78);
    calls[Number(!liveFirst)]();
    await pending;
    assert.equal(ctx.loading,false);
    assert.equal(f.view.agentInfo.windows[0].remaining,62);
    assert.equal(f.view.agentInfo.updated,200);
    assert.equal(f.view.agentInfo.live,true);
    assert.deepEqual(f.sent,[]);
  }
});

test("a live query failure retains the available snapshot without terminal input", async () => {
  const f = closing("","",[]);
  const ctx = f.controls.current;
  f.env.AbortController = AbortController;
  f.env.api = async (_, {params}) => {
    if (params.refresh) throw new Error("offline");
    return {id:ctx.id,kind:"codex",windows:[{remaining:72}]};
  };
  await f.controls.load(ctx,true);
  assert.equal(ctx.error,"");
  assert.equal(ctx.loading,false);
  assert.equal(f.view.agentInfo.windows[0].remaining,72);
  assert.deepEqual(f.sent,[]);
});

test("only effort choices appear in the slider and submenu clicks follow the live row numbers", () => {
  const rows = [effortTitle,"1. Low", "2. More reasoning…", "› 3. High", picker[3]];
  for (const target of ["slider","more"]) {
    const f = closing("model","menu",rows);
    const ctx = f.controls.current;
    ctx.tab = "model";
    let nodes;
    f.env.$ = () => ({open:true, replaceChildren(...children) {nodes = children;}});
    f.env.element = (tag, css) => ({tag, css, style:{setProperty(){}}, setAttribute(){}, addEventListener(){}});
    f.env.button = (text, css, click) => ({css, click, text, setAttribute(){}});
    f.env.positionActionPanel = () => {};
    f.renderPanel(ctx);
    const slider = nodes.find(n => n.tag === "input");
    assert.equal(slider.max, 1);
    assert.equal(slider.value, 1);
    assert.equal(nodes.filter(n => n.css.includes("agent-submenu")).length, 1);
    if (target === "slider") {
      nodes.find(n => n.css === "primary").click();
      assert.deepEqual(f.sent, ["enter"]);
    } else {
      nodes.find(n => n.css.includes("agent-submenu")).click();
      assert.deepEqual(f.sent, ["up"]);
      frame(f,[effortTitle,"1. Low", "› 2. More reasoning…", "3. High",picker[3]]);
      assert.deepEqual(f.sent, ["up","enter"]);
    }
  }
});

function nested() {
  const f = closing("model","menu",picker);
  const c = f.controls, ctx = c.current;
  c.applyChoice(ctx,ctx.menu,0);
  frame(f,effort);
  c.applyChoice(ctx,ctx.menu,4);
  frame(f,[]);
  frame(f,more);
  frame(f,more);
  frame(f,advanced);
  assert.equal(ctx.parents.length,2);
  assert.equal(ctx.phase,"menu");
  assert.deepEqual(f.sent,["enter","down","enter"]);
  return f;
}

test("back and close unwind only observed parents, including closing in the middle of Back", () => {
  for (const when of ["before","during","after"]) {
    const f = nested();
    const c = f.controls;
    if (when !== "before") c.back(c.current);
    if (when === "after") {
      frame(f,more);
      assert.equal(c.current.parents.length,1);
    }
    c.close(true);
    frame(f,[]);
    frame(f,more);
    frame(f,more);
    frame(f,picker);
    frame(f,["› Ask Codex to do anything", "esc to interrupt"]);
    assert.deepEqual(f.sent,["enter","down","enter","esc","esc","esc"]);
    assert.equal(f.view.agentLock,false);
  }
});

test("a split redraw does not cancel the picker or send input to a partial menu", () => {
  const f = closing("model","menu",effort);
  const ctx = f.controls.current;
  frame(f,effort.slice(0,-1));
  assert.equal(ctx.phase,"menu");
  assert.ok(f.timers.has(650));
  frame(f,effort);
  assert.ok(!f.timers.has(650));
  f.controls.applyChoice(ctx,ctx.menu,4);
  frame(f,more.slice(0,-1));
  assert.deepEqual(f.sent,["down"]);
  frame(f,more);
  assert.deepEqual(f.sent,["down","enter"]);
});

test("read-only recovery never replays an arrow or auto-confirms a late cursor", () => {
  for (const mode of ["manual","late","socket","approval"]) {
    const f = closing("model","menu",effort);
    const c = f.controls, ctx = c.current;
    c.applyChoice(ctx,ctx.menu,4);
    f.timers.get(5500)();
    assert.equal(ctx.phase,"unknown");
    f.env.rows = more;
    if (mode === "socket") f.view.socket = {...f.socket};
    if (mode === "approval") f.env.rows = ["Approval"];
    if (mode === "late") frame(f,more);
    else c.rescan(ctx);
    if (mode === "socket" || mode === "approval") assert.notEqual(ctx.phase,"menu");
    else {
      assert.equal(ctx.phase,"menu");
      assert.equal(ctx.menu.selected,4);
      assert.equal(ctx.error,"");
    }
    assert.deepEqual(f.sent,["down"]);
  }
});

test("an unchanged matching effort needs a fresh idle prompt, not another Enter", () => {
  const f = closing("model","menu",effort);
  f.view.agentModel = "GPT-6.3 Astra xhigh fast";
  const c = f.controls, ctx = c.current;
  c.applyChoice(ctx,ctx.menu,3);
  f.env.emptyNativePrompt = () => false;
  frame(f,["› Ask Codex to do anything","GPT-6.3 Astra high fast · /test"]);
  assert.equal(ctx.phase,"confirm");
  frame(f,["› Ask Codex to do anything","GPT-6.3 Astra xhigh fast · /test"]);
  assert.equal(ctx.phase,"confirm");
  f.env.emptyNativePrompt = () => true;
  f.timers.get(120)();
  assert.equal(ctx.phase,"result");
  assert.equal(f.view.agentLock,false);
  assert.deepEqual(f.sent,["enter"]);
});

test("a late child can arrive after timeout, but a new approval must take over", () => {
  const f = closing("model","menu",more);
  const c = f.controls, ctx = c.current;
  c.applyChoice(ctx,ctx.menu,4);
  f.timers.get(5500)();
  frame(f,advanced);
  assert.equal(ctx.phase,"menu");
  assert.equal(ctx.parents.length,1);
  frame(f,["Approval"]);
  assert.equal(c.current,null);
  assert.deepEqual(f.sent,["enter"]);
});

test("More models opens another model list and can return to the exact original list", () => {
  const rows = [picker[0], "1. Standard", "› 2. More models…", picker[3]];
  const f = closing("model","menu",rows);
  const c = f.controls, ctx = c.current;
  c.applyChoice(ctx,ctx.menu,1);
  frame(f,picker);
  assert.equal(ctx.menu.type,"model");
  assert.equal(ctx.parents.length,1);
  c.back(ctx);
  frame(f,rows);
  assert.equal(ctx.parents.length,0);
  assert.equal(ctx.phase,"menu");
  assert.deepEqual(f.sent,["enter","esc"]);
});

test("a matching UUID footer can settle a timed-out choice, a foreign session cannot", () => {
  const f = closing("model","menu",effort);
  const c = f.controls, ctx = c.current;
  const id = "00000000-0000-4000-8000-000000000003";
  f.session.id = ctx.id = id;
  f.env.emptyNativePrompt = () => true;
  c.applyChoice(ctx,ctx.menu,3);
  f.timers.get(5500)();
  const footer = " · GPT-6.3 Astra xhigh fast · /test";
  frame(f,["›", id.slice(0,-1) + "2" + footer]);
  assert.equal(ctx.phase,"unknown");
  frame(f,["›", id + footer]);
  assert.equal(ctx.phase,"result");
  assert.deepEqual(f.sent,["enter"]);
});

function nativePanel(kind, command) {
  const f = closing(command, "response", []);
  f.session.kind = kind;
  Object.assign(f.env.keys, {Right:"right", Left:"left"});
  return f;
}

test("Claude uses the advertised session key, never Enter for a changed default scope", () => {
  const rows = ["Select model", "❯ 1. Default (recommended) ✔  Current model", "2. Sonnet  Fast model",
    "● High effort (default) ←/→ to adjust", "Enter to set as default · s to use this session only · Esc to cancel"];
  for (const changed of [false,true]) {
    const f = nativePanel("claude","model"), ctx = f.controls.current;
    frame(f,rows);
    assert.equal(ctx.menu.options[0].name,"Default");
    f.controls.applyChoice(ctx,ctx.menu,1);
    const moved = [rows[0], rows[1].slice(2), "❯ " + rows[2],rows[3],changed ? "Enter to set as default · Esc to cancel" : rows[4]];
    frame(f,moved);
    assert.deepEqual(f.sent, changed ? ["down"] : ["down","s"]);
    if (!changed) {
      frame(f,["⎿  Set model to Sonnet 5 for this session only","❯"]);
      assert.equal(f.view.agentModel,"Sonnet 5");
    }
  }
});

test("horizontal effort gauges advance only after observing the marker over a unique label", () => {
  for (const kind of ["claude","agy"]) {
    const f = nativePanel(kind,"effort"), ctx = f.controls.current;
    const rows = marker => ["Effort", "Faster              Smarter", marker, "low   medium   high   max",
      "←/→ to adjust · Enter to confirm · Esc to cancel"];
    const track = i => "─".repeat(i) + "▲" + "─".repeat(25-i);
    assert.equal(f.agentMenu(rows(track(4)),kind),null);
    assert.equal(f.agentMenu(rows(track(7)),"codex"),null);
    assert.equal(f.agentMenu(["Effort","Do you want to proceed?",...rows(track(7)).slice(1)],kind),null);
    frame(f,rows(track(8)));
    assert.equal(ctx.menu.selected,1);
    f.controls.applyChoice(ctx,ctx.menu,2);
    frame(f,rows(track(8)));
    frame(f,rows(track(14)));
    assert.deepEqual(f.sent,["right"]);
    frame(f,rows(track(16)));
    assert.deepEqual(f.sent,["right","enter"]);
    f.view.agentModel = "Demo";
    frame(f,["⎿  Set effort level to high (saved as your default for new sessions): Detailed work"]);
    assert.equal(f.view.agentModel,"Demo · high");
    assert.equal(ctx.phase,"result");
  }
});

test("Claude cost-only usage and unavailable Fast do not leave the terminal behind a panel", () => {
  for (const command of ["usage","fast"]) {
    const f = nativePanel("claude",command), ctx=f.controls.current;
    const rows = command === "usage" ? ["Current week 81% left","Settings  Status   Config   Usage   Stats",
      "Session", "Total cost:  $0.0012", "Usage:  0 input, 0 output","Esc to cancel"] :
      ["↯ Fast mode (research preview)","Fast mode is currently unavailable","Esc to cancel"];
    frame(f,rows);
    assert.equal(ctx.phase,"result");
    if (command === "usage") {
      assert.equal(ctx.cost,"$0.0012");
      assert.equal(f.view.agentInfo.windows.length,0);
    } else assert.equal(f.view.agentFast,undefined);
    f.controls.close(true);
    frame(f,rows);
    frame(f,["❯"]);
    assert.deepEqual(f.sent,["esc"]);
    assert.equal(f.view.agentLock,false);
  }
});

test("AGY only recognizes unnumbered models with navigation hints and separates shared quota groups", () => {
  const f = nativePanel("agy","model");
  const rows=["Select model", "❯ Gemini Pro", "Claude Sonnet", "↑/↓ move · Enter to select · Esc to cancel"];
  assert.equal(f.agentMenu(rows,"claude"),null);
  assert.equal(f.agentMenu([...rows.slice(0,3), "Enter to select · Esc to cancel"],"agy"),null);
  assert.equal(f.agentMenu([rows[0], "Approve request?",...rows.slice(1)],"agy"),null);
  frame(f,rows);
  assert.equal(f.controls.current.menu.options.length,2);
  const quotas=f.usageRows(["Gemini models", "5-hour limit 40% left", "Claude and GPT models", "5-hour limit 10% used"]);
  assert.equal(quotas.length,2);
  assert.equal(quotas[1].remaining,90);
  const fixed=nativePanel("agy","effort");
  frame(fixed,["Effort isn't adjustable for the current model."]);
  assert.equal(fixed.controls.current.phase,"result");
  assert.deepEqual(fixed.sent,[]);
});

test("AGY slash completion's esc to cancel does not block Enter on the selected command", () => {
  const rule = "─".repeat(72);
  for (const command of ["model","usage","effort"]) {
    const f = closing("","",[rule,"> ",rule,"Gemini Neon · high"]);
    f.session.kind = "agy";
    f.env.emptyNativePrompt = () => true;
    f.env.waitingForAgy = () => false;
    f.env.terminalPromptNeedsAttention = lines => lines.some(row => /Enter to select|Do you want/.test(row));
    f.view.terminal.buffer = {active:{cursorY:1}};
    f.controls.start(f.controls.current,command);
    const rows = [rule,"> /"+command,rule,"> /"+command+"  Set a model, or run a single prompt on another model",
      "  ↑/↓ Navigate · Enter to select","esc to cancel                            Gemini Neon · high"];
    frame(f,rows.map((r,i)=>i===3?"> /different  Different command":r));
    assert.deepEqual(f.sent,["/"+command]);
    frame(f,rows);
    frame(f,rows);
    assert.equal(f.controls.current.phase,"response");
    assert.equal(f.view.agentBusy,false);
    assert.equal(f.view.agentModel,"Gemini Neon · high");
    assert.deepEqual(f.sent,["/"+command,"enter"]);
    if (command === "usage") {
      frame(f,["Model quotas","Gemini Models","Weekly Limit Remaining 78%","Five Hour Limit Remaining 65%", "Esc to close"]);
      assert.deepEqual(Array.from(f.view.agentInfo.windows,w=>w.remaining),[78,65]);
      f.controls.close(true);
      assert.equal(f.sent.at(-1),"esc");
    }
  }
});

const agyRule = "─".repeat(90);
const agyQuota = [agyRule,">",agyRule,"└ Models & Quota", "", "  Account: private@example.test", "",
  "GEMINI MODELS", "  Models within this group: Gemini Neon, Gemini Carbon", "",
  "  Weekly Limit Remaining", "   [                       ░░] 94.26%", "   Refreshes in 5d 11h 44m","",
  "  Five Hour Limit Remaining", "   [██████████████░░] 94.57%", "   Refreshes in 3h 26m", "",
  "CLAUDE AND GPT MODELS", "  Models within this group: Claude Opus", "", "  Weekly Limit Remaining",
  "(1–17 of 34 lines)", "", "↑/↓ Scroll · pgup/pgdown Page · ctrl+e Expand · esc Go Back", "Gemini Neon · high"];
test("AGY reads split progress bars, refresh times and paginated groups without replaying /usage",()=>{
  const f=nativePanel("agy","usage"), ctx=f.controls.current;
  frame(f,agyQuota);
  assert.equal(ctx.phase,"result");
  assert.deepEqual(Array.from(f.view.agentInfo.windows,w=>w.remaining),[94.26,94.57]);
  assert.equal(f.view.agentInfo.windows[0].resetText,"Refreshes in 5d 11h 44m");
  assert.ok(!JSON.stringify(f.view.agentInfo).includes("private"));
  f.controls.nextQuota(ctx,ctx.quota);
  f.controls.nextQuota(ctx,ctx.quota);
  frame(f,[agyRule,">",agyRule,"   [   ░] 28.73%","Refreshes in 2d","Five Hour Limit Remaining",
    "[░░░░] 0%","(18-34 of 34 lines)",...agyQuota.slice(-3)]);
  assert.deepEqual(Array.from(f.view.agentInfo.windows,w=>w.remaining),[94.26,94.57,28.73,0]);
  assert.match(f.view.agentInfo.windows[2].name,/CLAUDE AND GPT/);
  f.controls.close(true);
  assert.deepEqual(f.sent,["\x1b[6~","esc"]);
});
test("AGY picks up a visible usage screen without writing or dismissing a manually opened panel",async()=>{
  const f=nativePanel("agy",""), ctx=f.controls.current;
  ctx.tab="usage";
  f.env.emptyNativePrompt=()=>false;
  f.env.AbortController=AbortController;
  let finish;
  f.env.api=()=>new Promise(resolve=>finish=resolve);
  const pending=f.controls.load(ctx,true);
  frame(f,agyQuota);
  finish({id:"same",kind:"agy",windows:[]});
  await pending;
  assert.equal(ctx.error,"");
  assert.equal(f.view.agentInfo.windows[0].remaining,94.26);
  frame(f,["Allow this action?"]);
  f.controls.nextQuota(ctx,ctx.quota);
  f.env.emptyNativePrompt=()=>true;
  frame(f,[agyRule,">",agyRule]);
  assert.equal(ctx.quota,null);
  f.controls.close(true);
  assert.deepEqual(f.sent,[]);
  assert.equal(f.usageRows(["Gemini Models","Weekly Limit Remaining","context window 99%"]).length,0);
});

function agyModels(index=0,effort=2) {
  const names=["Gemini Neon","Gemini Carbon","Gemini Helium","Gemini Hydrogen","Orchestrator","Claude Opus 5.5","Claude Sonnet 5.5"];
  return ["> /model","└ Exited /model command",agyRule,">",agyRule,"Switch Model","", "  Search:", "        ─────────", "",
    ...names.map((name,i)=>(i===index?"> ":"  ")+name+(i===0?"        (current)":"")), "",
    "  Effort  ◂    "+[0,1,2,3].map(i=>i===effort?"◉":i<effort?"●":"○").join("────")+"    ▸",
    "             low   medium   high    xhigh","  Deeper reasoning for complex problems — slower but stronger","",
    "Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back","","Gemini Neon · high"];
}
test("AGY searchable model picker separates highlighted model, effort and committed footer",()=>{
  const f=nativePanel("agy","model"), ctx=f.controls.current;
  frame(f,agyModels());
  assert.equal(ctx.phase,"menu");
  assert.equal(ctx.menu.options.length,7);
  assert.equal(ctx.menu.options[0].name,"Gemini Neon");
  assert.equal(ctx.menu.effort.selected,2);
  f.controls.choose(ctx,ctx.menu,1);
  frame(f,agyModels(1));
  assert.deepEqual(f.sent,["down"]);
  f.controls.adjust(ctx,ctx.menu,0);
  frame(f,agyModels(1));
  frame(f,agyModels(1,1));
  frame(f,agyModels(1,0));
  assert.deepEqual(f.sent,["down","left","left","enter"]);
  frame(f,agyModels(1,0));
  frame(f,[agyRule,">",agyRule,"Gemini Neon · high"]);
  assert.equal(ctx.phase,"confirm");
  frame(f,[agyRule,">",agyRule,"Gemini Carbon · low"]);
  assert.equal(ctx.phase,"result");
});
test("AGY picker rejects changed search, approval and duplicate selection",()=>{
  const f=nativePanel("agy","model");
  for (const bad of ["Search: draft","Approve this action?","> GPT 5"]) {
    assert.equal(f.agentMenu(agyModels().map(row=>row.includes("Search:")?bad:row),"agy"),null);
  }
  assert.equal(f.agentMenu(agyModels(),"claude"),null);
});

test("AGY usage reads the account without typing in the terminal, even before a session ID exists",async () => {
  for (const id of ["same",null]) {
    const f = closing("","",[]);
    const ctx=f.controls.current;
    ctx.id=f.session.id=id;
    f.session.kind="agy";
    f.env.AbortController=AbortController;
    const requests=[];
    f.env.api=async (_, {params})=>{
      requests.push(params);
      return {id:id || "",kind:"agy",live:true,windows:[{name:"Gemini Models",window:"weekly",remaining:70}]};
    };
    await f.controls.load(ctx,true);
    assert.equal(requests.length,1);
    assert.equal(requests[0].refresh,1);
    assert.equal(f.controls.info(f.view).windows[0].remaining,70);
    assert.deepEqual(f.sent,[]);
  }
});

test("Codex quota highlights remaining percent with a fixed UTC+8 reset, distinguishing simultaneous limits", () => {
  const f = closing("status", "result", []);
  const ctx = f.controls.current;
  ctx.tab = "usage";
  ctx.usageVerified = true;
  let nodes;
  f.env.$ = () => ({open:true, replaceChildren(...children) {nodes = children;}});
  f.env.element = (tag, css, text) => ({tag, css, text, setAttribute(key, value) {this[key] = value;}});
  f.env.button = text => ({text});
  f.env.positionActionPanel = () => {};
  f.env.kindName = {codex: "Codex"};
  f.env.hostLabel = host => host;
  f.env.Date = class extends Date {static now() {return Date.parse("2026-12-26T15:46:38Z");}};
  const weekly = {minutes:10080, remaining:42, reset:Date.parse("2027-01-02T01:34:31Z") / 1000};
  f.view.agentInfo = {...f.session, live:true, updated:f.env.Date.now(), windows:[weekly]};
  f.renderPanel(ctx);
  assert.equal(nodes.find(n => n.tag === "strong").text, "剩余 42%");
  assert.equal(nodes.find(n => n.tag === "progress").value, 42);
  assert.equal(nodes.find(n => n.css === "quota-reset").text, "重置时间 2027-01-02 09:34:31 (UTC+8)");
  assert.equal(nodes.find(n => n.css === "quota-updated").text, "刷新时间 2026-12-26 23:46:38 (UTC+8)");
  assert.ok(!nodes.some(n => /数据时间|168/.test(n.text)));
  f.view.agentInfo.windows.unshift({minutes:300, remaining:19, reset:Date.parse("2026-12-26T17:05:00Z") / 1000});
  f.renderPanel(ctx);
  assert.deepEqual(nodes.filter(n => n.tag === "strong").map(n => n.text), ["5 小时额度 · 剩余 19%", "每周额度 · 剩余 42%"]);
  assert.ok(nodes.some(n => n.text === "重置时间 2026-12-27 01:05:00 (UTC+8)"));
  assert.equal(nodes.filter(n => n.css === "quota-updated").length, 1);
});

const narrowClaude = [
  "becomes the default for new sessions. For", "other/previous model names, specify with", "--model.", "",
  "  1. Default (recommended)     Use the", "                              default model",
  "                              (currently", "                              glm-5.4[1m])",
  "❯ 2. glm-5.4 ✔                Custom Opus", "                              model",
  "  3. deepseek-v4.1-flash-1214  Custom Sonnet", "                              model",
  "  4. qwen4-max                Custom Haiku", "                              model",
  "", "● High effort (default) ←/→ to adjust", "",
  "Enter to set as default · s to use this", "session only · Esc to cancel"
];

test("Claude recognizes a clipped picker, reads the checked model and uses the wrapped session-only key",()=>{
  const f=nativePanel("claude","model"), ctx=f.controls.current;
  frame(f,narrowClaude);
  assert.equal(ctx.phase,"menu");
  assert.equal(ctx.menu.sessionOnly,true);
  assert.equal(f.view.agentModel,"glm-5.4");
  assert.deepEqual(Array.from(ctx.menu.options,x=>x.name),["Default","glm-5.4","deepseek-v4.1-flash-1214","qwen4-max"]);
  f.controls.applyChoice(ctx,ctx.menu,2);
  const moved=narrowClaude.map(row=>row.replace("❯ 2.","  2.").replace("  3.","❯ 3."));
  frame(f,["Select model",...moved]);
  assert.deepEqual(f.sent,["down","s"]);
  assert.equal(f.view.agentModel,"glm-5.4");
  frame(f,["⎿  Set model to deepseek-v4.1-flash-1214 for this session only","❯"]);
  assert.equal(f.view.agentModel,"deepseek-v4.1-flash-1214");
});

test("a wrapped Claude picker requires intact scope and cancellation hints",()=>{
  const {agentMenu}=setup();
  assert.equal(agentMenu(narrowClaude,"codex"),null);
  assert.equal(agentMenu(["Allow this action?",...narrowClaude],"claude"),null);
  assert.equal(agentMenu(narrowClaude.slice(0,-1),"claude"),null);
  assert.equal(agentMenu([...narrowClaude,"❯"],"claude"),null);
  assert.equal(agentMenu([...narrowClaude.slice(0,-2),"Allow this action?",...narrowClaude.slice(-2)],"claude"),null);
  assert.equal(agentMenu([...narrowClaude.slice(0,-2),"Enter to set as default · s to use this","Esc to cancel"],"claude"),null);
});

test("Claude lightning is separate from the model and effort controls even when the CLI is busy",()=>{
  const f=setup(), nodes={};
  const get=id=>nodes[id]??={open:true,close(){},replaceChildren(...children){this.children=children;}};
  Object.assign(f.env,{$:get,showActionPanel(){},positionActionPanel(){},element:(tag,css,text)=>({text}),
    button:text=>({text}),rows:["Working (esc to interrupt)"],emptyNativePrompt:()=>true,waitingForAgy:()=>false});
  Object.assign(f.session,{kind:"claude",attached:true,id:null});
  f.controls.render=f.renderPanel;
  f.controls.open("model");
  assert.deepEqual(get("agent-body").children.map(x=>x.text),["选择模型","思考强度"]);
  f.controls.open("fast");
  assert.equal(get("agent-heading").textContent,"快速模式");
  assert.ok(!get("agent-body").children.some(n=>/选择模型|思考强度/.test(n.text)));
  assert.deepEqual(f.sent,[]);
  f.env.rows=["❯"];
  f.controls.close();
  f.controls.open("fast");
  assert.deepEqual(f.sent,["/fast"]);
  assert.equal(get("agent-heading").textContent,"快速模式");
});

test("AGY automatically collects overlapping pages once, including a reset on the next page",()=>{
  const f=nativePanel("agy","usage"), ctx=f.controls.current;
  const quota=(first,last,...rows)=>[agyRule,">",agyRule,...rows,"("+first+"–"+last+" of 11 lines)",...agyQuota.slice(-3)];
  const first=quota(1,4,"└ Models & Quota","GEMINI MODELS","Weekly Limit Remaining","[░] 92.02%");
  const second=quota(4,7,"[░] 92.02%","Refreshes in 2d","Five Hour Limit Remaining","[█] 100%");
  frame(f,first);
  f.timers.get(120)();
  frame(f,first);
  frame(f,first.map(s=>s.replace("92.02","92.01")));
  assert.deepEqual(f.sent,["\x1b[6~"]);
  frame(f,second);
  f.timers.get(120)();
  frame(f,quota(8,11,"CLAUDE AND GPT MODELS","Weekly Limit Remaining","[░] 20%","Refreshes in 3h"));
  assert.deepEqual(f.sent,["\x1b[6~","\x1b[6~"]);
  assert.deepEqual(Array.from(f.view.agentInfo.windows,w=>w.remaining),[92.02,100,20]);
  assert.equal(f.view.agentInfo.windows[0].resetText,"Refreshes in 2d");
  assert.equal(ctx.quota.last,11);
  assert.equal(ctx.quota.history.length,10);
});

test("AGY auto paging stops when the panel closes, an approval appears, or the counter stalls",()=>{
  for(const reason of ["close","approval","socket","stall","gap"]){
    const f=nativePanel("agy","usage"), ctx=f.controls.current;
    frame(f,agyQuota);
    const advance=f.timers.get(120);
    if(reason==="close") f.controls.close();
    if(reason==="approval") f.env.Approval.current={};
    if(reason==="socket") f.view.socket={readyState:1};
    advance();
    if(reason==="stall" || reason==="gap"){
      if(reason==="gap") frame(f,[agyRule,">",agyRule,"ignored","(25-34 of 34 lines)",...agyQuota.slice(-3)]);
      f.timers.get(3000)?.();
      assert.ok(ctx.error);
      frame(f,agyQuota);
      assert.deepEqual(f.sent,["\x1b[6~"]);
    } else assert.deepEqual(f.sent,[]);
  }
});

const switchModel = ["❯ /model","  ⎿  Kept model as glm-5.4","❯ /model", "", "─".repeat(80),
  "  Switch model?", "  Your next response will be slower and use more tokens", "",
  "  This conversation is cached for the current model. Switching to deepseek-v4.1-flash-1214 means the full",
  "  history gets re-read on your next message.", "",
  "  ❯ 1. Yes, switch to deepseek-v4.1-flash-1214", "    2. No, go back", ""];

function switchPanel() {
  const f=nativePanel("claude","model"), ctx=f.controls.current;
  const moved=narrowClaude.map(row=>row.replace("❯ 2.","  2.").replace("  3.","❯ 3."));
  frame(f,moved);
  f.controls.applyChoice(ctx,ctx.menu,2);
  frame(f,switchModel);
  assert.equal(ctx.phase,"menu");
  assert.equal(ctx.menu.switchTarget,"deepseek-v4.1-flash-1214");
  assert.deepEqual(f.sent,["s"]);
  return {f,ctx,moved};
}

test("Claude cache warning requires a fresh decision and waits for a model receipt",()=>{
  const {f,ctx}=switchPanel();
  frame(f,switchModel);
  const menu=ctx.menu;
  f.controls.applyChoice(ctx,menu,0);
  f.controls.applyChoice(ctx,menu,0);
  frame(f,switchModel);
  assert.deepEqual(f.sent,["s","enter"]);
  assert.equal(f.view.agentModel,"glm-5.4");
  frame(f,["⎿  Set model to deepseek-v4.1-flash-1214 for this session only","❯"]);
  assert.equal(ctx.phase,"result");
  assert.equal(f.view.agentModel,"deepseek-v4.1-flash-1214");
});

test("Claude go back rechecks the cursor before submitting and accepts the picker or a kept-model receipt",()=>{
  for(const returns of [true,false]){
    const {f,ctx,moved}=switchPanel();
    f.controls.applyChoice(ctx,ctx.menu,1);
    frame(f,switchModel);
    assert.deepEqual(f.sent,["s","down"]);
    frame(f,switchModel.map(s=>s.replace("❯ 1.","  1.").replace("  2.","❯ 2.")));
    assert.deepEqual(f.sent,["s","down","enter"]);
    frame(f,returns ? moved : ["❯ /model","⎿  Kept model as glm-5.4","❯"]);
    assert.equal(ctx.phase,returns?"menu":"result");
    if (returns) assert.equal(ctx.menu.switchTarget,undefined);
    assert.equal(f.view.agentModel,"glm-5.4");
  }
});

test("Claude model confirmation tolerates wrapping but never submits a changed prompt or sends Esc on dismissal",()=>{
  const {f,ctx}=switchPanel();
  const wrapped=[...switchModel.slice(0,11),"❯ 1. Yes, switch to","     deepseek-v4.1-flash-1214","  2. No, go back"];
  assert.equal(f.agentMenu(wrapped,"claude").switchTarget,ctx.menu.switchTarget);
  assert.equal(f.agentMenu(switchModel,"codex"),null);
  assert.equal(f.agentMenu([...switchModel,"❯"],"claude"),null);
  f.env.rows=switchModel.map(s=>s.replace("deepseek-v4.1-flash-1214","other"));
  f.controls.applyChoice(ctx,ctx.menu,0);
  assert.deepEqual(f.sent,["s"]);
  const other=switchPanel();
  other.f.controls.close(true);
  assert.deepEqual(other.f.sent,["s"]);
});

function usagePanel(kind, live=false) {
  const f=nativePanel(kind,""), requests=[], nodes={};
  f.controls.current=null;
  f.session.attached=true;
  const get=id=>nodes[id]??={open:false,close(){this.open=false;},replaceChildren(){}};
  Object.assign(f.env,{AbortController, $:get, showActionPanel(dialog){dialog.open=true;},
    usageCommands:new Map([["codex","status"],["claude","usage"],["agy","usage"]]),
    emptyNativePrompt:()=>true,waitingForAgy:()=>false,rows:["❯"],
    claudeComposer:()=>({text:f.env.rows[0].slice(2)}),
    api:async (_, {params})=>{
      requests.push(params.refresh);
      const fresh=live && params.refresh;
      return {id:"same",kind,live:!!fresh,windows:fresh?[{remaining:83}]:params.refresh?[]:[{remaining:23}]};
    }});
  return {...f,requests,get};
}

function renderedUsage() {
  const f=usagePanel("codex",true), body=f.get("agent-body");
  body.replaceChildren=(...children)=>{body.nodes=children;};
  Object.assign(f.env,{kindName:{codex:"Codex"},hostLabel:x=>x,positionActionPanel(){},
    element:(tag,css,text)=>({tag,css,text,setAttribute(){}}),button:(text,css,click)=>({text,click})});
  f.controls.render=f.renderPanel;
  return {...f, actions:()=>body.nodes.filter(n=>n.click), labels:()=>body.nodes.map(n=>n.text).join("\n")};
}

test("Usage offers a single guarded refresh and retains the last quota when busy",async()=>{
  const f=renderedUsage(), {actions}=f;
  f.controls.open("usage");
  assert.deepEqual(actions().map(n=>n.text),["刷新中…"]);
  assert.equal(actions()[0].disabled,true);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(actions().map(n=>n.text),["刷新"]);
  const refresh=actions()[0];
  refresh.click(); refresh.click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(f.requests,[0,1,0,1]);
  f.env.rows=["Working (esc to interrupt)"];
  const updated=f.view.agentInfo.updated;
  f.env.api=async(_, {params})=>({id:"same",kind:"codex",windows:params.refresh?[]:[{remaining:13}],updated:42});
  actions()[0].click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.view.agentInfo.windows[0].remaining,83);
  assert.equal(f.view.agentInfo.live,true);
  assert.equal(f.view.agentInfo.updated,updated);
  assert.equal(f.controls.current.usageVerified,false);
  assert.doesNotMatch(f.labels(), /实时额度/);
  assert.deepEqual(f.sent,[]);
  assert.deepEqual(actions().map(n=>n.text),["刷新"]);
});

test("opening Usage queries Claude every time and waits for the exact echo",()=>{
  const f=usagePanel("claude");
  for(let i=0;i<2;i++){
    f.controls.open("usage");
    assert.deepEqual(f.sent.slice(i*3),["/usage"]);
    frame(f,["❯ /us"]);
    assert.deepEqual(f.sent.slice(i*3),["/usage"]);
    frame(f,["❯ /usage"]);
    frame(f,["Settings Status Config Usage","Current week 81% left","Esc to cancel"]);
    assert.equal(f.view.agentInfo.windows[0].remaining,81);
    f.controls.open("usage");
    frame(f,["❯"]);
    assert.deepEqual(f.sent.slice(i*3),["/usage","enter","esc"]);
  }
});

test("Usage prefers fresh CLI data, falls back once on a stale snapshot and never queues a busy command",async()=>{
  for (const kind of ["agy","codex"]) for (const live of [true,false]) {
    const f=usagePanel(kind,live);
    f.controls.open("usage");
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(f.requests,kind==="codex"?[0,1]:[1]);
    assert.deepEqual(f.sent,live?[]:[kind==="codex"?"\x1b[200~/status\x1b[201~":"/usage"]);
    if(live) {
      assert.equal(f.view.agentInfo.windows[0].remaining,83);
      f.controls.close();
      f.controls.open("usage");
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(f.requests.filter(Boolean).length,2);
      assert.deepEqual(f.sent,[]);
    }
  }
  for(const kind of ["claude","codex","agy"]) for(const reason of ["approval","draft","busy","input","switch","expired","close"]) {
    if(kind==="claude" && ["switch","expired","close"].includes(reason)) continue;
    const f=usagePanel(kind);
    if(reason==="approval") f.env.Approval.current={};
    if(reason==="draft") f.get("message").value="unsent";
    if(reason==="busy") f.env.rows=["Working (esc to interrupt)"];
    if(reason==="input") f.env.emptyNativePrompt=()=>false;
    if(reason==="expired") f.env.api=async()=>{throw {status:401};};
    f.controls.open("usage");
    if(reason==="close") f.controls.close();
    if(reason==="switch") f.view.socket={readyState:1};
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(f.sent,[],kind+" "+reason);
  }
});

const currentModels = ["Select Model and Effort", "› 1. GPT-6.3 Astra (current)  Our most capable model.",
  "  2. GPT-6.2 Astra            Previous generation", "↓", "  enter select · esc back"];

test("Codex returning to the same committed model parent releases chat without a second Enter", () => {
  const f = closing("model","menu",currentModels);
  const c = f.controls, ctx = c.current;
  c.applyChoice(ctx, ctx.menu, 0);
  frame(f,effort);
  c.applyChoice(ctx, ctx.menu, 3);
  frame(f,currentModels);
  frame(f,currentModels);
  frame(f,["› Ask Codex to do anything","GPT-6.3 Astra xhigh fast · /test"]);
  assert.deepEqual(f.sent,["enter","enter","esc"]);
  assert.equal(c.current,null);
  assert.equal(c.exiting,null);
  assert.equal(f.view.agentLock,false);
});

test("Codex Back, changed current choice and unrelated menus do not trigger dismissal", () => {
  for (const action of ["back","changed","approval"]) {
    const f = closing("model","menu",currentModels);
    const c = f.controls, ctx = c.current;
    c.applyChoice(ctx, ctx.menu, 0);
    frame(f,effort);
    if (action === "back") c.back(ctx);
    else c.applyChoice(ctx, ctx.menu, 3);
    frame(f,action === "back" ? currentModels : action === "approval" ? ["Approval"] :
      currentModels.map(row => row.replace(" (current)","").replace("6.2 Astra","6.2 Astra (current)")));
    assert.deepEqual(f.sent,["enter",action === "back" ? "esc" : "enter"]);
  }
});

test("chat recovers a clipped Codex model list without typing or taking over an approval", () => {
  const f = closing("model","menu",currentModels.slice(1));
  const c = f.controls;
  c.current = null;
  const calls = [];
  c.open = tab => calls.push(tab);
  f.env.Approval = {current:{key:"approval"}};
  assert.equal(c.resumeCodexPicker(),false);
  f.env.Approval.current = null;
  assert.equal(c.resumeCodexPicker(),true);
  assert.deepEqual(calls,["model"]);
  assert.deepEqual(f.sent,[]);
  assert.equal(f.agentMenu(["Do you want to proceed?", ...f.env.rows],"codex"),null);
  assert.equal(f.agentMenu(f.env.rows,"claude"),null);
});

test("dismissing Codex immediately after confirmation waits for a split parent redraw", () => {
  for (const outcome of ["same", "idle", "approval", "another"]) {
    const f = closing("model", "menu", currentModels);
    const c = f.controls, ctx = c.current;
    c.applyChoice(ctx, ctx.menu, 0);
    frame(f, effort);
    c.applyChoice(ctx, ctx.menu, 3);
    c.close(true);
    frame(f, effort);
    frame(f, []);
    frame(f, currentModels.slice(0,-1));
    assert.deepEqual(f.sent, ["enter","enter"]);
    if (outcome === "same") {
      frame(f, currentModels);
      frame(f, currentModels);
    } else if (outcome === "approval") frame(f, ["Approval"]);
    else if (outcome === "another") frame(f, picker);
    frame(f, ["› Ask Codex to do anything", "GPT-6.3 Astra xhigh fast · /test"]);
    assert.deepEqual(f.sent, outcome === "same" ? ["enter","enter","esc"] : ["enter","enter"], outcome);
    assert.equal(c.exiting, null);
    assert.equal(f.view.agentLock, false);
  }
});

test("refresh and reopen never replace a live quota with the log, but still update context", async () => {
  const f = renderedUsage();
  const calls = [];
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const base = {id:f.session.id, kind:"codex"};
  const log = {...base, windows:[{remaining:80, reset:1}], updated:"2026-12-21T23:45:17Z",
    context:{tokens:186958, size:258400}};
  const live = {...base, live:true, windows:[{remaining:100, reset:Date.parse("2099-01-05T01:28:11Z")/1000}],
    updated:Date.parse("2026-12-28T12:00:01Z")};
  f.env.api = (_, {params}) => new Promise(resolve => { calls[params.refresh] = resolve; });
  f.controls.open("usage");
  calls[0](log);
  await tick();
  assert.doesNotMatch(f.labels(), /已过期|80%|重置时间|刷新时间|记录时间/);
  calls[1](live);
  await tick();
  for (const reopen of [false,true]) {
    if (reopen) {
      f.controls.close();
      f.controls.open("usage");
    } else f.actions()[0].click();
    calls[0]({...log,context:{tokens:187000,size:258400}});
    await tick();
    assert.match(f.labels(), /剩余 100%/);
    assert.match(f.labels(), /重置时间 2099-01-05 09:28:11/);
    assert.match(f.labels(), /刷新时间 2026-12-28 20:00:01/);
    assert.match(f.labels(), /187000 \/ 258400/);
    assert.doesNotMatch(f.labels(), /实时额度|已过期|80%|记录时间/);
    assert.equal(f.actions()[0].disabled,true);
    calls[1](reopen ? {...live,windows:[{remaining:99}],updated:live.updated+60000} : live);
    await tick();
  }
  assert.match(f.labels(), /剩余 99%/);
  assert.match(f.labels(), /刷新时间 2026-12-28 20:01:01/);
  assert.doesNotMatch(f.labels(), /重置时间/);
});

test("only a failed live check reveals a log timestamp, never as a successful refresh", async () => {
  const f = renderedUsage();
  f.env.rows = ["Working (esc to interrupt)"];
  f.env.api = async (_, {params}) => ({id:"same",kind:"codex",
    windows:params.refresh ? [] : [{remaining:80}],updated:"2026-12-21T23:45:17Z"});
  f.controls.open("usage");
  await new Promise(resolve => setImmediate(resolve));
  assert.match(f.labels(), /记录时间 2026-12-22 07:45:17/);
  assert.doesNotMatch(f.labels(), /刷新时间|实时额度/);
  assert.deepEqual(f.sent, []);
});
