const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");
const source = ["agent-controls", "delivery"].map(name =>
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

test("usage renders the first snapshot immediately and keeps live limits regardless of arrival order", async () => {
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
  assert.ok(nodes.some(n => n.text === "重置时间 2027-01-02 09:34:31 (UTC+8)"));
  assert.ok(!nodes.some(n => /数据时间|168/.test(n.text)));
  f.view.agentInfo.windows.unshift({minutes:300, remaining:19, reset:Date.parse("2026-12-26T17:05:00Z") / 1000});
  f.renderPanel(ctx);
  assert.deepEqual(nodes.filter(n => n.tag === "strong").map(n => n.text), ["5 小时额度 · 剩余 19%", "每周额度 · 剩余 42%"]);
  assert.ok(nodes.some(n => n.text === "重置时间 2026-12-27 01:05:00 (UTC+8)"));
});
