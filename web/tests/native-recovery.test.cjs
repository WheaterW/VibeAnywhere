const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("node:vm");

const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
const bridge = app.slice(app.indexOf("const terminalRecovery ="), app.indexOf("function showSessionList("));

function fixture(authenticated = true, extra = {}) {
  const window = {workspaceReady: Promise.resolve()};
  const state = {host: "local", hosts: ["local"], path: "/实验 A", current: null};
  const openSessions = new Map();
  const reconnects = [];
  const message = {value: ""};
  function openTerminal(item, host, attached) {
    if (state.current) openSessions.get(state.current).draft = message.value;
    let session = [...openSessions.keys()].find(entry => entry.id === item.id);
    if (!session) {
      session = {...item, host, attached};
      openSessions.set(session, {mode: "chat", draft: ""});
    }
    state.current = session;
    message.value = openSessions.get(session).draft;
    return session;
  }
  const sandbox = {
    window, state, openSessions, openTerminal, AbortController, setTimeout, clearTimeout,
    $: id => ({message, "file-dialog": {open: false}, workspace: {hidden: false},
      descendants: {checked: true}, "terminal-wrap": {hidden: true}}[id]),
    workspaceLayout: {}, focusLayout: false, FileBrowser: {opened: () => false},
    selectHost(host, project) { state.host = host; state.path = project.path; },
    resizeDraft() {}, displayMode() {}, remember() {}, applyWorkspaceLayout() {},
    api: async () => ({authenticated}), Conversation: {}, WebSocket: {CLOSING: 2},
    connectInBackground(item) { reconnects.push(item.id); },
    loadCatalog() {}, loadFavorites() {}, restoreDisplaySizes() {},
    ...extra,
  };
  vm.runInNewContext(bridge, sandbox);
  return {window, state, openSessions, openTerminal, message, reconnects, sandbox};
}

test("native page refresh recovers each draft, active tab and working directory without sending input", async () => {
  const before = fixture();
  before.openTerminal({id: "1", kind: "codex", token: "live1"}, "local", true);
  before.message.value = "第一条 · '中文'\n多行";
  before.openTerminal({id: "2", kind: "agy", token: "live2"}, "local", true);
  before.message.value = '第二条 · "</script>"';
  const saved = JSON.stringify(before.window.workspaceSnapshot());
  const after = fixture();
  after.state.path = "";
  await after.window.workspaceRestore(JSON.parse(saved));
  assert.equal(after.state.path, "/实验 A");
  assert.equal(after.state.current.id, "2");
  assert.equal(after.message.value, before.message.value);
  assert.equal([...after.openSessions.values()][0].draft, "第一条 · '中文'\n多行");
  assert.equal(after.openSessions.size, 2);
});

test("native resume reattaches only closed sockets after successful authorization", async () => {
  for (const allowed of [true, false]) {
    const f = fixture(allowed);
    for (const [id, attached, readyState] of [["open", true, 1], ["closed", true, 3],
      ["dialing", true, 0], ["detached", false, 3]]) {
      const session = f.openTerminal({id, token: id}, "local", attached);
      f.openSessions.get(session).socket = {readyState};
    }
    assert.equal(await f.window.workspaceReconnected(), allowed);
    assert.deepEqual(f.reconnects, allowed ? ["closed"] : []);
  }
});

test("unsaved Markdown edits travel in the snapshot and reopen the editor", async () => {
  const draft = {host: "local", path: "/notes/设计.md", cwd: "/notes", revision: "rev-1",
    text: "# 标题\n未保存的修改\n", line: 2};
  const before = fixture(true, {MarkdownEditor: {dirty: () => true, draft: () => draft}});
  before.openTerminal({id: "1", kind: "codex", token: "live1"}, "local", true);
  const snapshot = before.window.workspaceSnapshot();
  assert.deepEqual(snapshot.editor, draft);

  let opened = null, restored = null;
  const after = fixture(true, {
    MarkdownEditor: {restore(value) { restored = value; return true; }},
    FilePreview: {open: async (target, context) => { opened = {target, context}; }},
  });
  after.state.path = "";
  await after.window.workspaceRestore(JSON.parse(JSON.stringify(snapshot)));
  assert.deepEqual(JSON.parse(JSON.stringify(opened.target)), {path: "/notes/设计.md"});
  assert.equal(opened.context.host, "local");
  assert.equal(opened.context.cwd, "/notes");
  assert.deepEqual(restored, draft);
});

test("an open file preview restores its reading position without an editor draft", async () => {
  const previewState = {host: "local", cwd: "/notes", target: {path: "/notes/报告.md"},
    position: {fraction: 0.25, top: 320, left: 0, index: 3}};
  const before = fixture(true, {
    MarkdownEditor: {draft: () => null, dirty: () => false},
    FilePreview: {current: {path: "/notes/报告.md"}, windowState: () => previewState},
  });
  before.sandbox.$ = id => ({message: before.message, "file-dialog": {open: true},
    workspace: {hidden: false}, descendants: {checked: true}, "terminal-wrap": {hidden: true}}[id]);
  const snapshot = JSON.parse(JSON.stringify(before.window.workspaceSnapshot()));
  assert.deepEqual(snapshot.preview, previewState);

  let opened = null;
  const after = fixture(true, {
    FilePreview: {open: async (target, context, link, transfer) => {
      opened = {target, context, link, transfer};
    }},
  });
  await after.window.workspaceRestore(snapshot);
  assert.deepEqual(opened.target, previewState.target);
  assert.deepEqual(opened.transfer, previewState, "the dock transfer carries the reading position");
  assert.equal(opened.context.host, "local");
});

test("bounded snapshots drop optional editor and preview state before unrelated drafts", () => {
  const draft = {host: "local", path: "/notes/长.md", cwd: "/notes", revision: "rev-1",
    text: "长".repeat(4000), line: 0};
  const editor = {dirty: () => true, draft: () => draft};
  const before = fixture(true, {MarkdownEditor: editor});
  before.openTerminal({id: "1", kind: "codex", token: "live1"}, "local", true);
  before.message.value = "保留的对话草稿";
  const full = JSON.stringify(before.window.workspaceSnapshot());
  const bounded = before.window.workspaceSnapshot(full.length - 1);
  assert.equal(bounded.editor, null);
  assert.equal(bounded.draft, "保留的对话草稿");
  assert.equal(before.window.workspaceRefreshSnapshot(full.length - 1), "unsaved");
  const refresh = before.window.workspaceRefreshSnapshot(full.length);
  assert.equal(refresh.editor.text.length, 4000);
  assert.equal(refresh.draft, "保留的对话草稿");

  const previewState = {host: "local", cwd: "/notes", target: {path: "/notes/图.md"},
    position: {fraction: 0, top: 10, left: 0, index: 0}};
  const withPreview = fixture(true, {
    MarkdownEditor: {draft: () => null, dirty: () => false},
    FilePreview: {current: {path: "/notes/图.md"}, windowState: () => previewState},
  });
  withPreview.sandbox.$ = id => ({message: withPreview.message, "file-dialog": {open: true},
    workspace: {hidden: false}, descendants: {checked: true}, "terminal-wrap": {hidden: true}}[id]);
  const fullPreview = JSON.stringify(withPreview.window.workspaceSnapshot());
  const trimmed = withPreview.window.workspaceSnapshot(fullPreview.length - 1);
  assert.equal(trimmed.preview, null);
  assert.equal(trimmed.host, "local");
});

test("terminal recovery time spans page restore until the first output", async () => {
  const before = fixture();
  const first = before.openTerminal({id: "1", kind: "codex", token: "live1"}, "local", true);
  const view = before.openSessions.get(first);
  view.recoveryStarted = Date.now() - 1500;
  before.sandbox.recordTerminalRecovery(view);
  const stats = JSON.parse(JSON.stringify(before.window.workspaceRecoveryStats()));
  assert.equal(stats.count, 1);
  assert.ok(stats.lastMs >= 1500 && stats.lastMs < 3000, "measured elapsed " + stats.lastMs);
  assert.equal(stats.maxMs, stats.lastMs);
  const snapshot = JSON.parse(JSON.stringify(before.window.workspaceSnapshot()));
  assert.deepEqual(snapshot.recovery, stats);

  const after = fixture();
  await after.window.workspaceRestore(snapshot);
  assert.deepEqual(JSON.parse(JSON.stringify(after.window.workspaceRecoveryStats())), stats);
  const restored = [...after.openSessions.keys()][0];
  const restoredView = after.openSessions.get(restored);
  assert.equal(typeof restoredView.recoveryStarted, "number", "restored sockets start recovery timing");
  restoredView.recoveryStarted = Date.now() - 200;
  after.sandbox.recordTerminalRecovery(restoredView);
  const next = JSON.parse(JSON.stringify(after.window.workspaceRecoveryStats()));
  assert.equal(next.count, 2);
  assert.ok(next.lastMs >= 200 && next.lastMs < 1000, "latest recovery " + next.lastMs);
  assert.ok(next.maxMs >= 1500, "slowest recovery is kept " + next.maxMs);
});

test("Mac restore keeps the shared layout instead of applying a per-host snapshot layout", async () => {
  const after = fixture(true, {displayClient: "mac", workspaceLayout: {}, focusLayout: false});
  let filesOpened = 0, focusSet = 0;
  after.sandbox.FileBrowser = {opened: () => false, open: () => { filesOpened++; }};
  after.sandbox.setFocusLayout = () => { focusSet++; };
  await after.window.workspaceRestore({
    host: "local", path: "/实验 A", descendants: true, tabs: [], current: null,
    layout: {project: true, info: true}, focusLayout: true, filesOpen: true,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(after.sandbox.workspaceLayout)), {});
  assert.equal(after.sandbox.focusLayout, false);
  assert.equal(filesOpened, 0);
  assert.equal(focusSet, 0);
});

test("recovery restores only committed input for the same token and never sends Enter again", async () => {
  const before = fixture();
  const session = before.openTerminal({id: "1", kind: "claude", token: "one"}, "local", true);
  before.message.value = "继续";
  const view = before.openSessions.get(session);
  view.submission = {session, text: "继续", token: session.token, id: "1", known: new Set(["q1"]), started: 1};
  assert.equal(before.window.workspaceSnapshot().tabs[0].receipt, undefined);
  view.submission.committed = 2;
  const snapshot = JSON.parse(JSON.stringify(before.window.workspaceSnapshot()));
  const after = fixture(true, {activeView: null});
  await after.window.workspaceRestore(snapshot);
  const pending = after.openSessions.get(after.state.current).submission;
  assert.equal(pending.waiting, true);
  assert.equal(pending.known.has("q1"), true);
  assert.equal(pending.session, after.state.current);
  assert.equal(pending.text, "继续");
  snapshot.tabs[0].receipt.token = "other";
  const replaced = fixture();
  await replaced.window.workspaceRestore(snapshot);
  assert.equal(replaced.openSessions.get(replaced.state.current).submission, undefined);
});

test("a detached written input survives reload independently of the next draft", async () => {
  const before = fixture();
  const session = before.openTerminal({id: "1", kind: "codex", token: "one"}, "local", true);
  before.message.value = "下一条";
  before.openSessions.get(session).submission = {session, text: "原文", token: "one", id: "1",
    requestId: "a".repeat(32), stage: "written", committed: 100, detached: true, known: new Set()};
  const after = fixture(true, {activeView: null});
  await after.window.workspaceRestore(JSON.parse(JSON.stringify(before.window.workspaceSnapshot())));
  const {submission} = after.openSessions.get(after.state.current);
  assert.equal(submission.detached, true);
  assert.equal(submission.text, "原文");
  assert.equal(after.message.value, "下一条");
});

test("recovery keeps a paste-only request separate from an edited or retyped draft", async () => {
  for (const draft of ["next", "same", ""]) {
    const before = fixture();
    const session = before.openTerminal({id: "1", kind: "codex", token: "one"}, "local", true);
    before.message.value = draft;
    const view = before.openSessions.get(session);
    view.draftRevision = 2;
    view.submission = {session, text: "same", draftRevision: 1, token: session.token, id: "1",
      requestId: "a".repeat(32), stage: "pasted", started: 1, known: new Set()};
    const after = fixture(true, {activeView: null});
    await after.window.workspaceRestore(JSON.parse(JSON.stringify(before.window.workspaceSnapshot())));
    const restored = after.openSessions.get(after.state.current);
    assert.equal(restored.submission.text, "same");
    assert.equal(restored.submission.waiting, true);
    assert.equal(restored.submission.committed, undefined);
    assert.notEqual(restored.draftRevision, restored.submission.draftRevision);
    assert.equal(after.message.value, draft);
  }
});

test("coalesced foreground notifications probe once and replacement tunnels reattach only active tabs", async () => {
  const probes = [], stopped = [];
  const f = fixture(true, {
    WebSocket: {OPEN: 1, CLOSING: 2},
    Delivery: {wake: view => probes.push(view.draft)},
    stopSocket(session) {stopped.push(session.id); f.openSessions.get(session).socket = null;},
  });
  const active = f.openTerminal({id: "active",token: "active"}, "local", true);
  const view = f.openSessions.get(active);
  view.socket = {readyState:1};
  f.message.value = "unsent";
  f.openTerminal({id: "detached",token: "closed"}, "local", false);
  await Promise.all([f.window.workspaceReconnected(), f.window.workspaceReconnected()]);
  assert.deepEqual(probes, ["unsent"]);
  assert.deepEqual(f.reconnects, []);
  await f.window.workspaceReconnected(true);
  assert.deepEqual(stopped, ["active"]);
  assert.deepEqual(f.reconnects, ["active"]);
  assert.equal(view.draft, "unsent");
});

test("disconnect checks active, background and pending input, refresh blocks page-only edits", () => {
  const f = fixture(true, {MarkdownEditor: {dirty: () => false}});
  const {workspaceHasUnsavedInput: dirty, workspaceRefreshSnapshot: refresh} = f.window;
  const previous = f.openSessions.get(f.openTerminal({id: "one"}, "local", true));
  assert.equal(dirty(), false);
  f.message.value = "待发送";
  assert.equal(dirty(), true);
  f.openTerminal({id: "two"}, "local", true);
  assert.equal(dirty(), true);
  assert.equal(refresh().tabs[0].draft, "待发送");
  previous.draft = "";
  previous.unconfirmed = true;
  assert.equal(dirty(), true);
  previous.unconfirmed = false;
  previous.sideDraft = "侧聊";
  assert.equal(dirty(), true);
  assert.equal(refresh(), "unsaved");
  previous.sideDraft = "";
  f.sandbox.Conversation.noteEditor = {previous: ""};
  const lookup = f.sandbox.$;
  f.sandbox.$ = id => id === "anchor-note" ? {value: "批注"} : lookup(id);
  assert.equal(dirty(), true);
  assert.equal(refresh(), "unsaved");
});

function mobileResume(client) {
  const calls=[], timers=new Map();
  let release;
  const f=fixture(true,{
    displayClient:client,document:{hidden:false},WebSocket:{OPEN:1,CLOSING:2},
    api:async path=>{calls.push(path);return {authenticated:true};},
    Delivery:{wake:()=>calls.push("ping")},
    Conversation:{page:{},readCodexTail(){calls.push("tail");return new Promise(resolve=>{release=resolve;});},
      readLatest(){calls.push("full");}},
    loadCatalog(){calls.push("catalog");},loadFavorites(){calls.push("favorites");},
    stopSocket(session){calls.push("stop");f.openSessions.get(session).socket=null;},
    connect(){calls.push("connect");},
    setTimeout(fn,ms){timers.set(ms,fn);return ms;},clearTimeout(id){timers.delete(id);},
  });
  const current=f.openTerminal({id:"current",kind:"codex",token:"token"},"local",true);
  const view=f.openSessions.get(current);
  view.socket={readyState:1};
  f.sandbox.Conversation.session=current;
  return {...f,current,view,calls,timers,finish:()=>release()};
}

for(const client of ["ios","android"]) {
  test(client+" merges consecutive foreground checks but always replaces an old tunnel",async()=>{
    const f=mobileResume(client);
    f.view.socket.readyState=1;
    await f.window.workspaceReconnected();
    await f.window.workspaceReconnected();
    assert.deepEqual(f.calls,["/api/status","ping","tail"]);
    assert.ok(f.window.workspaceRecoveryStats().wakeStatusMs>=0);
    f.finish();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(f.calls.at(-1),"full");
    f.timers.get(300)();
    assert.deepEqual(f.calls.slice(-2),["catalog","favorites"]);
    await f.window.workspaceReconnected(true);
    assert.deepEqual(f.reconnects,["current"]);
    assert.equal(f.calls.filter(x=>x==="stop").length,1);
  });
  test(client+" gives slow tails a bounded lead and skips stale work on suspend",async()=>{
    const f=mobileResume(client);
    await f.window.workspaceReconnected();
    f.timers.get(400)();
    f.finish();
    await Promise.resolve();
    f.sandbox.suspendResume();
    f.timers.get(300)();
    assert.deepEqual(f.calls,["/api/status","ping","tail","full"]);
    await f.window.workspaceReconnected();
    assert.equal(f.calls.filter(x=>x==="tail").length,2);
  });
  test(client+" stalled first frame reconnects only if the same handshake is still pending",async()=>{
    for(const mode of ["pending","ready","changed","hidden","detached"]){
      const f=mobileResume(client);
      f.view.firstFrameTimer=123;
      f.view.socket.readyState=0;
      await f.window.workspaceReconnected();
      if(mode==="ready")f.view.firstFrameTimer=null;
      if(mode==="changed")f.view.socket={readyState:1};
      if(mode==="hidden")f.sandbox.document.hidden=true;
      if(mode==="detached")f.current.attached=false;
      f.timers.get(2500)();
      assert.equal(f.calls.includes("connect"),mode==="pending",mode);
    }
  });
}
