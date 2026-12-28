const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");

const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
const approval = readFileSync(join(__dirname, "../static/approval.js"), "utf8");
const extract = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end));

function inspect(lines) {
  const terminal = {rows: lines.length, buffer: {active: {
    baseY: 0, cursorY: lines.length - 2, length: lines.length,
    getLine: (row) => ({translateToString: () => lines[row]}),
  }}};
  const activeView = {terminal};
  const kind = "codex";
  const Approval = {update(menu) { this.current = menu; }};
  const context = {
    terminal, activeView, Approval, SideChat: {observe() {}}, AgentControls: {observe() {return false;}}, state: {current: {kind}},
    kindName: {codex: "Codex"}, Conversation: {},
    codexUpdatePrompt: () => false, waitingForAgy: () => false, codexSideState: () => null,
    setNativeLock() {}, setCodexUpdate() {}, inspectCodexSubmission() {},
    setAttention() { activeView.terminalAttention = activeView.screenAttention; },
  };
  return vm.runInNewContext(
    extract(approval, "function readTerminalApproval(", "const Approval") +
    extract(app, "function terminalScreen(", "function historyNeedsTerminal(") +
    extract(app, "function requiresTerminalInput(", "function closeSession(") +
    `inspectScreen();
    ({active: requiresTerminalInput(activeView, "codex"),
      background: requiresTerminalInput({terminal}, "codex"), menu: Approval.current});`,
    context,
  );
}

test("Codex approval review progress does not open or block on terminal controls", () => {
  for (const progress of [
    ["• Reviewing approval request (2h 14m 42s • esc to interrupt) · 1 background terminal running"],
    ["• Reviewing", "  approval request", "  (42s • esc to interrupt)"],
  ]) {
    const result = inspect([
      "• Ran an operation", "  └ +414 lines (^t to view transcript)", "",
      ...progress, "  └ /bin/bash -c …", "", "› Ask Codex to do anything", "? for shortcuts",
    ]);
    assert.equal(result.active, false);
    assert.equal(result.background, false);
    assert.equal(result.menu, null);
  }
});

test("a live approval menu still asks for interaction even with review progress visible", () => {
  const result = inspect([
    "• Reviewing approval request (42s • esc to interrupt)", "",
    "Would you like to run the following command?", "  echo ready", "",
    "› 1. Yes, proceed", "  2. No, cancel", "",
    "Press enter to confirm or esc to cancel",
  ]);
  assert.equal(result.active, true);
  assert.equal(result.background, true);
  assert.equal(result.menu.options.length, 2);
});

test("an unparsed approval heading still prompts for terminal controls", () => {
  const result = inspect(["  │ Approval request: │", "  Needs a decision.", ""]);
  assert.equal(result.active, true);
  assert.equal(result.background, true);
  assert.equal(result.menu, null);
});

const parse = vm.runInNewContext(approval + "\n({readTerminalApproval, queueHint})", {
  kindName: {codex:"Codex", claude:"Claude Code", agy:"AGY"},
});

test("Codex pending questions are controls only at the composer, separate from submission", () => {
  const rows = ["• Queued follow-up inputs", "  ? 1 question", "  shift+← to answer", "─────", "› Ask Codex to do anything"];
  assert.equal(parse.queueHint(rows, "codex").key, "\x1b[1;2D");
  assert.equal(parse.queueHint([...rows, "• New reply", "› "], "codex"), null);
  const menu = ["Question 1/2 (2 unanswered)", "Which?", "› 1. First", "  2. Second",
    "tab to add notes | enter to submit answer | ←/→ to navigate questions | esc to interrupt"];
  const first = parse.readTerminalApproval(menu, "codex");
  assert.ok(first.navigate && first.notes && !first.escape);
  assert.equal(first.confirm, "answer");
  assert.equal(parse.readTerminalApproval([...menu, "› "], "codex"), null);
  menu[4] = menu[4].replace("submit answer", "submit all");
  assert.equal(parse.readTerminalApproval(menu, "codex").confirm, "all");
});

test("Claude queue, multi-select, and final review are distinct screens", () => {
  const rows = ["  ❯ first", "  ❯ second", "─────", "❯ Press up to edit queued messages", "─────"];
  assert.equal(parse.queueHint(rows,"claude").queued, "first\nsecond");
  assert.equal(parse.queueHint(rows,"agy"), null);
  const tabs = "←  ☒ Language  ☐ Output  ✔ Submit  →";
  const multi = parse.readTerminalApproval([tabs, "Which outputs?", "❯ 1. [✔] HTML", "  2. [ ] JSON",
    "  3. [ ] Type something", "  Submit", "─────", "  4. Chat about this",
    "Enter to select · Tab/Arrow keys to navigate · Esc to cancel"], "claude");
  assert.ok(multi.multi && multi.navigate);
  assert.equal(multi.options[2].label, "[ ] Type something");
  const review = parse.readTerminalApproval([tabs, "Review your answers", "  ● Which outputs?", "   → HTML",
    "Ready to submit your answers?", "❯ 1. Submit answers", "  2. Cancel"], "claude");
  assert.ok(!review.multi && !review.navigate);
  assert.match(review.body, /HTML/);
});

test("Claude footerless confirmations share controls only at the bottom of a live dialog", () => {
  const rows = ["previous reply", "────────────", "Discard changes?", "There are unsaved edits.", "",
    "❯ 1. Yes, discard", "  2. No, go back", ""];
  const menu = parse.readTerminalApproval(rows, "claude");
  assert.equal(menu.title, "Discard changes?");
  assert.equal(menu.selected, 0);
  assert.equal(menu.body, "There are unsaved edits.");
  assert.equal(menu.options[1].label, "No, go back");
  const moved = [...rows.slice(0,5), "  1. Yes, discard", "❯ 2. No, go back"];
  assert.equal(parse.readTerminalApproval(moved, "claude").key, menu.key);
  for (const invalid of [rows.slice(2), [...rows,"❯"], [...rows,"3. Other"],rows.slice(0,6),
      [...rows.slice(0,6),"❯ 2. No, go back"], [...rows.slice(0,6),"  2. Maybe"]]) {
    assert.equal(parse.readTerminalApproval(invalid, "claude"),null);
  }
  for (const kind of ["codex","agy"]) assert.equal(parse.readTerminalApproval(rows,kind),null);
});

test("old approval text no longer blocks chat once the CLI returns to its prompt", () => {
  for (const prompt of [["› Ask Codex to do anything"], ["─────","› "], ["─────","❯","─────"]]) {
    const result = inspect(["Approval request:", "Enter to confirm", ...prompt, "? for shortcuts"]);
    assert.equal(result.active, false);
    assert.equal(result.background, false);
  }
  assert.equal(inspect(["› Ask Codex to do anything", "Approval request:", "Details"]).active, true);
});

function controls(kind = "codex") {
  const fields = {}, modes = [], sent = [];
  const $ = id => fields[id] ??= {
    hidden: true, children: [], addEventListener(type, fn) { this[type] = fn; },
    replaceChildren(...nodes) { this.children = nodes; }, querySelectorAll() { return []; },
    append(node) { this.children.push(node); },
  };
  const socket = {readyState:1}, activeView = {socket};
  const context = {state:{current:{kind,attached:true}}, socket, activeView, $, WebSocket:{OPEN:1},
    kindName:{codex:"Codex"}, clearTimeout, setTimeout() {},
    button: (text, css, click) => ({text,click,classList:{toggle() {}}}),
    displayMode(mode) { modes.push(mode); },
    inputBytes(value) { sent.push(value); return true; },
    terminal: {}, terminalScreen: () => context.rows,
  };
  const {panel, setAttention} = vm.runInNewContext(approval + "\n" +
    extract(app, "function setAttention(", "function waitingForCodex(") +
    "\n({panel:Approval, setAttention})", context);
  panel.init();
  return {panel, $, modes, sent, socket, activeView, setAttention,
    screen(rows, attention) {
      context.rows = rows;
      panel.update(panel.liveMenu(), rows);
      activeView.screenAttention = attention;
      setAttention();
    }};
}

test("inline approvals take priority, the terminal shortcut sends no keys, and idle clears both", async () => {
  const {screen, $, modes, sent, panel} = controls();
  const request = ["Would you like to run the following command?", "› 1. Yes", "  2. No",
    "Press enter to confirm or esc to cancel"];
  screen(request, true);
  assert.equal($("approval").hidden, false);
  assert.equal($("terminal-attention").hidden, true);
  assert.equal($("approval-options").children.length, 2);
  $("approval-terminal").click();
  assert.deepEqual(modes, ["terminal"]);
  assert.deepEqual(sent, []);
  await panel.choose(0);
  assert.deepEqual(sent, ["\r"]);
  screen(["› Ask Codex to do anything"], false);
  assert.equal($("approval").hidden, true);
  assert.equal($("terminal-attention").hidden, true);
  assert.equal(panel.operation, null);
});

test("unparsed prompts offer the real terminal only in Chat and disappear on resolution", () => {
  const {screen, $, modes, sent, setAttention, panel} = controls();
  screen(["Approval request:"], true);
  assert.equal($("approval").hidden, true);
  assert.equal($("terminal-attention").hidden, false);
  $("attention-terminal").click();
  assert.deepEqual(modes, ["terminal"]);
  assert.deepEqual(sent, []);
  $("terminal-wrap").hidden = false;
  setAttention();
  assert.equal($("terminal-attention").hidden, true);
  $("terminal-wrap").hidden = true;
  screen(["› Ask Codex to do anything"], false);
  assert.equal($("terminal-attention").hidden, true);
  screen(["Approval request:"], true);
  panel.reset();
  assert.equal($("terminal-attention").hidden, true);
});

test("Claude queue editing hands off to Terminal without submitting or switching a stale session", async () => {
  const {panel, $, modes, socket, sent} = controls("claude");
  panel.waitBuffer = async () => true;
  panel.editBuffer = () => "draft";
  await panel.recall(socket, "draft");
  assert.equal($("approval-edit").hidden, false);
  await panel.replaceQueued();
  assert.equal(panel.edit, null);
  assert.deepEqual(modes, ["terminal"]);
  assert.deepEqual(sent, []);
  await panel.recall(socket, "[Pasted text]");
  assert.deepEqual(modes, ["terminal", "terminal"]);
  panel.waitBuffer = async () => { panel.reset(); return false; };
  await panel.recall(socket, "draft");
  assert.equal(modes.length, 2);
});
