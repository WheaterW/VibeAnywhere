const {test} = require("node:test");
const assert = require("node:assert/strict");
const {existsSync, readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");
const markedPath = join(__dirname, "../../packaging/node_modules/marked/lib/marked.umd.js");

const source = readFileSync(join(__dirname, "../static/conversation.js"), "utf8");
function setup(globals = {}) {
  return vm.runInNewContext(source
    + "\n({Conversation, terminalReplyFrame, liveReplyTextKey, codexQueuedMessages, terminalMessageMatches, codexSubmissionFrame, replyBlockPrefix, replyParts, queuedMessageEntries})",
  {clearTimeout, ...globals});
}

function terminal(rows, wrapped = [], highlighted = [], blue = []) {
  const lines = rows.map((text, index) => {
    const cells = [];
    const padding = {char: " ", width: 1};
    for (const char of text) {
      const width = /\p{Script=Han}/u.test(char) ? 2 : 1;
      cells.push({char, width});
      if (width === 2) cells.push(padding);
    }
    return {
      isWrapped: wrapped.includes(index),
      translateToString(trim, start = 0, end = cells.length) {
        let text = "";
        for (let column = start; column < end;) {
          const {char, width} = cells[column] || padding;
          text += char;
          column += width;
        }
        return trim ? text.trimEnd() : text;
      },
      getCell(column) {
        const {char, width} = cells[column] || padding;
        return {
          getChars: () => char,
          getWidth: () => width,
          isBold: () => char === "B" || blue.includes(index),
          isFgPalette: () => blue.includes(index),
          getFgColor: () => 4,
          isBgDefault: () => !highlighted.includes(index),
        };
      },
    };
  });
  const active = {baseY: 0, length: lines.length, getLine: index => lines[index]};
  return {rows: lines.length, buffer: {active}};
}

test("read styled output and wrapped lines without tool or footer text", () => {
  const {terminalReplyFrame: read} = setup();
  const footer = ["›", "esc to interrupt"];
  const codex = terminal(["• a B", "c", "  ", "  ~~~js", "  a B", ...footer], [1]);
  assert.equal(read(codex, "codex").text, "a **B**c\n\n~~~js\na B");
  assert.equal(read(terminal(["• Ran ls", ...footer]), "codex").text, "");
  assert.equal(read(terminal(["• Compacting context (13s • esc to interrupt)", ...footer]), "codex").text, "");
  const working = read(terminal(["• 正在分析", "◦ Working (8s • esc to interrupt)",
    "────────", "› Ask Codex to do anything", "────────", "? for shortcuts"]), "codex");
  assert.equal(working.busy, true);
  assert.equal(working.text, "正在分析");
  assert.equal(read(terminal(["● Hello", "❯", "esc to interrupt"]), "claude").text, "Hello");
  assert.equal(read(terminal(["  first", "  ", "  next", ">", "esc to cancel"]), "agy").text, "first\n\nnext");
  assert.equal(read(terminal([""]), "codex", "partial"), null);
});

test("Codex dynamic activities are separate from the reply, including wrapped interrupt hints", () => {
  const {terminalReplyFrame: read} = setup();
  const prompt = ["", "› Ask Codex to do anything", "GPT · /work", "esc to interrupt"];
  const status = "• Checking budget and time (8m 24s • esc to interrupt)";
  const only = read(terminal([status, ...prompt]), "codex");
  assert.equal(only.text, "");
  assert.equal(only.activity.label, "Checking budget and time");
  assert.equal(only.activity.elapsed, "8m 24s");
  const mixed = read(terminal(["• 正在核对。", "", "◦ Checking budget and", "  time (8m 25s • esc to", "  interrupt)", ...prompt]), "codex");
  assert.equal(mixed.text, "正在核对。");
  assert.equal(mixed.activity.label, only.activity.label);
  assert.equal(mixed.activity.elapsed, "8m 25s");
  assert.equal(read(terminal(["• Checking budget and time is useful.", ...prompt]), "codex").text,
    "Checking budget and time is useful.");
  assert.equal(read(terminal(["• Service tier set to priority", ...prompt]), "codex").text, "");
});

test("Codex activity persists below streamed text, then clears on idle and tab changes", () => {
  const nodes = {"codex-activity": {hidden: true}, "activity-label": {}, "activity-time": {}};
  const timers = new Set();
  const $ = id => nodes[id];
  const {Conversation: chat} = setup({$, cancelAnimationFrame() {}, clearTimeout(fn) { timers.delete(fn); },
    setTimeout(fn) { timers.add(fn); return fn; }});
  chat.activityBar = $("codex-activity");
  chat.nearBottom = () => false;
  chat.updateActivity({busy:true, activity:{label:"Checking budget and time", elapsed:"8m 24s"}},false);
  chat.updateActivity({busy:true, text:"第一段"},true);
  assert.equal($("activity-label").textContent,"Checking budget and time");
  assert.equal(chat.liveReply,undefined);
  chat.updateActivity({busy:false, text:"第二段"},true);
  assert.equal(chat.activityBar.hidden,false);
  chat.updateActivity({busy:true,activity:{label:"Reviewing",elapsed:"9m"}},false);
  assert.equal(timers.size,0);
  assert.equal($("activity-time").textContent,"9m");
  chat.updateActivity({busy:false},false);
  [...timers][0]();
  assert.equal(chat.activityBar.hidden,true);
  chat.updateActivity({busy:true,activity:{label:"Working"}},false);
  chat.clearLiveReply(false);
  assert.equal(chat.activityBar.hidden,true);
  assert.equal($("activity-label").textContent,"");
});

test("Codex running commands stay out of the reply while the background timer advances", () => {
  const {terminalReplyFrame: read} = setup();
  const command = "cd work; python3 -B job.py --minutes";
  const footer = ["", "• Waiting for background terminal (3h 22m 50s • esc to interrupt) · 4 background terminals running",
    "  └ " + command + " 14", "", "› Ask Codex to do anything", "Pursuing goal (1h 46m)"];
  for (const marker of ["•", "◦"]) {
    for (const wrapped of [[], [1]]) {
      const frame = read(terminal([marker+" Running "+command, "  │ 14", ...footer], wrapped), "codex", "上条说明", true);
      assert.equal(frame.text, "");
      assert.equal(frame.activity.label, "Waiting for background terminal");
      assert.equal(frame.activity.elapsed, "3h 22m 50s");
    }
  }
  assert.equal(read(terminal(["• Running "+command, "  14", ...footer]), "codex").text, "");
  for (const command of ["sleep 30", "ls", "python3 demo.py", "./tool", "cmd --check"]) {
    assert.equal(read(terminal(["• Running "+command, "◦ Working (1s • esc to interrupt)", "›"]), "codex").text, "");
  }
  for (const action of ["Runn", "Running", "Exploring", "Searching", "Calling"]) {
    const screen = terminal(["• "+action+(action==="Runn"?"":" custom_task"), ...footer]);
    const line = screen.buffer.active.getLine(0);
    const cell = line.getCell;
    line.getCell = col => ({...cell(col), isBold: () => col >= 2 && col < 2 + action.length});
    assert.equal(read(screen, "codex").text, "", action);
  }
});

test("ordinary text and quoted commands still stream after Codex tool activity", () => {
  const {terminalReplyFrame: read} = setup();
  const footer = ["◦ Working (2s • esc to interrupt)", "›"];
  for (const text of ["Running tests is useful.", "Running the program again.", "Searching for a solution."]) {
    assert.equal(read(terminal(["• Running sleep 30", "• "+text, ...footer]), "codex").text, text);
  }
  assert.equal(read(terminal(["• 示例", "  Running cd work; ls", ...footer]), "codex").text, "示例\nRunning cd work; ls");
  assert.equal(read(terminal(["● Running sleep 30", "❯", "esc to interrupt"]), "claude").text, "Running sleep 30");
});

test("Codex edit previews never become live replies, including across partial redraws", () => {
  const {terminalReplyFrame: read} = setup();
  const footer = ["◦ Working (8m 52s • esc to interrupt)", "────────", "› Ask Codex to do anything", "────────"];
  const diff = ["• Edited AGENTS.md (+4 -0)", "    2", "    3 +增加说明", "换行内容", "    4 +", "    5  上下文"];
  for (let n = 1; n <= diff.length; n++) {
    const frame = read(terminal([...diff.slice(0, n), ...footer], [3]), "codex", "先检查文件。");
    assert.equal(frame.busy, true);
    assert.equal(frame.text, "");
  }
  for (const header of ["• Edited", "• Edited AGENTS.md", "• Edited 2 files (+11 -3)",
    "• Added dir/my file.ts (+8 -0)", "• Deleted test.js (+0 -1)", "• Edited docs/a.md (+4 -"]) {
    assert.equal(read(terminal([header, ...footer]), "codex").text, "", header);
  }
  assert.equal(read(terminal(["• Edite", ...footer], [], [], [0]), "codex").text, "");
  assert.equal(read(terminal(["• Edited a long path", " with spaces.md (+4 -0)", ...footer], [1]), "codex").text, "");
  assert.equal(read(terminal(["• Edited a long path", "   1 +new", ...footer]), "codex").text, "");
  assert.equal(read(terminal([...diff, "› 继续", "• 检查完成。", ...footer], [3]), "codex").text, "检查完成。");
});

test("ordinary replies can begin with Edited or quote an edit header", () => {
  const {terminalReplyFrame: read} = setup();
  const footer = ["›", "esc to interrupt"];
  const prose = "Edited the examples and kept the original API.";
  assert.equal(read(terminal(["• " + prose, ...footer]), "codex").text, prose);
  assert.equal(read(terminal(["• Edited yesterday.", ...footer]), "codex").text, "Edited yesterday.");
  assert.equal(read(terminal(["• 示例", "  Edited AGENTS.md (+4 -0)", ...footer]), "codex").text,
    "示例\nEdited AGENTS.md (+4 -0)");
  assert.equal(read(terminal(["● Edited file.txt (+4 -0)", "❯", "esc to interrupt"]), "claude").text, "Edited file.txt (+4 -0)");
});

test("Codex terminal tables render as Markdown while the reply is growing", () => {
  const {terminalReplyFrame: read, liveReplyTextKey} = setup();
  const beginning = ["• 实测结果", "",
    "   模型           PCIe 300 W        SXM4 400 W    SXM4 提升",
    "  ━━━━━━━━━  ━━━━━━━━━━━━━━━━  ━━━━━━━━━━━━━━━━  ━━━━━━━━━━━"];
  const first = "   Qwen3      127.71 token/s    129.45 token/s        1.36%";
  const rest = ["  ─────────  ────────────────  ────────────────  ───────────",
    "   Qwen3.6    138.22 token/s    138.58 token/s        0.26%", "", "  单请求推理。"];
  const footer = ["›", "esc to interrupt"];
  const frames = [[], [first], [first, ...rest]].map((suffix) =>
    read(terminal([...beginning, ...suffix, ...footer]), "codex").text);
  const header = "实测结果\n\n| 模型 | PCIe 300 W | SXM4 400 W | SXM4 提升 |\n| --- | --- | --- | --- |";
  const firstRow = "\n| Qwen3 | 127.71 token/s | 129.45 token/s | 1.36% |";
  const secondRow = "\n| Qwen3.6 | 138.22 token/s | 138.58 token/s | 0.26% |";
  assert.deepEqual(frames, [header, header + firstRow, header + firstRow + secondRow + "\n\n\n单请求推理。"]);
  assert.equal(liveReplyTextKey(frames[2]), liveReplyTextKey((header + firstRow + secondRow) + "\n\n单请求推理。"));
  if (existsSync(markedPath)) {
    const {Marked} = vm.runInNewContext(readFileSync(markedPath, "utf8") + "\nmarked");
    const markdown = new Marked();
    const tables = frames.map((text) => markdown.lexer(text).find((token) => token.type === "table"));
    assert.deepEqual(tables.map((table) => table.rows.length), [0, 1, 2]);
    assert.match(markdown.parse(frames[2]), /<\/table>\s*<p>单请求推理。<\/p>/);
  }
});

test("terminal table columns preserve empty cells and continuation lines outside code fences", () => {
  const {terminalReplyFrame: read} = setup();
  const table = ["   名称      描述      备注", "  ━━━━━━━━  ━━━━━━━━  ━━━━━━━━",
    "   甲        a | b", "             第二行", "  ────────  ────────  ────────",
    "   乙                  末尾"];
  const footer = ["›", "esc to interrupt"];
  const frame = read(terminal(["• 数据", ...table, "", "  ```text", ...table, "  ```", ...footer]), "codex");
  assert.ok(frame.text.startsWith("数据\n\n| 名称 | 描述 | 备注 |\n| --- | --- | --- |\n" +
    "| 甲 | a \\| b 第二行 |  |\n| 乙 |  | 末尾 |\n"));
  assert.ok(frame.text.endsWith("```text\n" + table.map((line) => line.slice(2)).join("\n") + "\n```"));
});

function replay(text, finished = false) {
  const {Conversation: chat, liveReplyTextKey} = setup();
  const card = {};
  chat.liveReply = {text, start: 1, card, key: liveReplyTextKey(text), finished};
  const save = (...entries) => {
    const messages = [{id: "u", role: "user"}, ...entries];
    chat.page = {messages, offset: 0, end: messages.length, total: messages.length};
    chat.reconcileReply();
  };
  return {chat, card, save};
}

test("AGY and Claude Code box-drawn tables use the same live Markdown rendering", () => {
  const {terminalReplyFrame: read} = setup();
  const agy = read(terminal([
    "  演进复盘", "", "   阶段      │ 核心规划     │ 参考文档",
    "  ──────────┼─────────────┼─────────────",
    "   v6 规划   │ 切到 Qwen3.6 │ v6 计划",
    "             │ 继续验证     │", "   v7 计划   │ 开始实验     │ v7 Goal",
    ">", "esc to cancel",
  ]), "agy");
  assert.match(agy.text, /\| 阶段 \| 核心规划 \| 参考文档 \|\n\| --- \| --- \| --- \|\n\| v6 规划 \| 切到 Qwen3\.6 继续验证 \| v6 计划 \|\n\| v7 计划 \| 开始实验 \| v7 Goal \|/);
  const claude = read(terminal([
    "● 实验计划", "", "  ┌─────────┬──────────┐", "  │ 阶段    │ 结果     │", "  ├─────────┼──────────┤",
    "  │ v6      │ 已完成   │", "  ├─────────┼──────────┤", "  │         │ 未记录   │", "  └─────────┴──────────┘",
    "❯", "esc to interrupt",
  ]), "claude");
  assert.match(claude.text, /\| 阶段 \| 结果 \|\n\| --- \| --- \|\n\| v6 \| 已完成 \|\n\|  \| 未记录 \|/);
});

test("streaming replies reuse finalized blocks and match a full Markdown lex", () => {
  if (!existsSync(markedPath)) return;
  const {Marked} = vm.runInNewContext(readFileSync(markedPath, "utf8") + "\nmarked");
  const marked = new Marked();
  const {replyParts} = setup();
  const fullLex = (text) => {
    const tokens = marked.lexer(text);
    const linked = Object.keys(tokens.links).length > 0 || tokens.some((token) => token.type === "html");
    return {parts: linked ? [text] : tokens.filter((token) => token.type !== "space").map((token) => token.raw), linked};
  };
  const pieces = ["# 标题\n\n第一段", "继续写第一段。\n\n", "第二段介绍 **加粗** 与 `code`。\n\n",
    "- 列表一\n", "- 列表二\n", "- 列表三\n\n", "```js\nconst a = 1;\n", "const b = 2;\n```\n\n",
    "| 模型 | 速度 |\n| --- | --- |\n| A | 1 |\n", "| B | 2 |\n\n",
    "[名字][ref]\n\n[ref]: https://example.org\n", "最后一段 <span>原样</span>。"];
  let text = "", blocks = null, linked = false;
  for (const piece of pieces) {
    text += piece;
    const result = replyParts((source) => marked.lexer(source), blocks, text, linked);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), JSON.parse(JSON.stringify(fullLex(text))),
      "mismatch at: " + text.slice(-48));
    blocks = result.parts.map((source) => ({source}));
    linked = result.linked;
  }
});

test("converted terminal rows are cached until their text or weight changes", () => {
  const {terminalReplyFrame: read} = setup();
  function mockLine(text, bold = false) {
    const cells = [];
    const fill = (value, weight) => { cells.length = 0; for (const char of value) cells.push({char, bold: weight}); };
    fill(text, bold);
    return {
      isWrapped: false,
      translateToString(trim) { const value = cells.map((cell) => cell.char).join(""); return trim ? value.trimEnd() : value; },
      getCell(column) {
        const cell = cells[column] || {char: " ", bold: false};
        return {getChars: () => cell.char, getWidth: () => 1, isBold: () => cell.bold,
          isFgPalette: () => false, getFgColor: () => 0, isBgDefault: () => true};
      },
      set(value, weight = false) { fill(value, weight); },
    };
  }
  const lines = [mockLine("• Reply start"), mockLine("  plain"), mockLine("  "), mockLine("›"), mockLine("esc to interrupt")];
  const term = {rows: lines.length, buffer: {active: {baseY: 0, length: lines.length, getLine: (row) => lines[row]}}};
  assert.equal(read(term, "codex").text, "Reply start\nplain");
  // Same line object, new content: the cached conversion must not leak the old text.
  lines[1].set("  bold now", true);
  assert.equal(read(term, "codex", "Reply start\nplain").text, "Reply start\n**bold now**");
  lines[1].set("  plain");
  assert.equal(read(term, "codex", "Reply start\n**bold now**").text, "Reply start\nplain");
});

test("long AGY replies keep their beginning after the terminal scan window advances", () => {
  const {terminalReplyFrame: read} = setup();
  const lines = Array.from({length: 2150}, (_, i) => `  Streaming output line ${i}`);
  const footer = [">", "esc to cancel"];
  const first = read(terminal([...lines.slice(0, 1900), ...footer]), "agy");
  const next = read(terminal([...lines, ...footer]), "agy", first.text);
  assert.ok(next.text.startsWith(first.text + "\nStreaming output line 1900"));
  assert.ok(next.text.endsWith("Streaming output line 2149"));
  const redraw = read(terminal(["  unmatched clipped redraw", ...footer]), "agy", next.text);
  assert.equal(redraw.text, next.text);
});

test("a partial history revision never shortens the visible answer", () => {
  const {chat, card, save} = replay("第一段，继续输出");
  save({role: "assistant", id: "a", text: "第一段"});
  assert.equal(chat.liveReply.card, card);
  assert.equal(chat.cards.get("a"), card);
  chat.liveReply.finished = true;
  save({role: "assistant", id: "a", text: "第一段，继续"});
  assert.equal(chat.liveReply.card, card);
  save({role: "assistant", id: "a", text: "**第一段**，继续输出。"});
  assert.equal(chat.liveReply, null);
  assert.equal(chat.cards.get("a"), card);
});

test("the same card survives different terminal and saved table layouts, in either order", () => {
  for (const finished of [true, false]) {
    const {chat, card, save} = replay("A   B\n1   2", finished);
    save({role: "tool", id: "t"});
    assert.equal(chat.liveReply.card, card);
    save({role: "tool", id: "t"}, {role: "assistant", id: "a", text: "| A | B |\n| --- | --- |\n| 1 | 2 |"});
    assert.equal(chat.liveReply, null);
    assert.equal(chat.cards.get("a"), card);
  }
});

test("a previous turn with matching text cannot take over the live card", () => {
  const {chat, card, save} = replay("重复回复");
  save({role: "assistant", id: "old", text: "重复回复"}, {role: "user", id: "next"});
  assert.equal(chat.liveReply.card, card);
  assert.equal(chat.cards.has("old"), false);
});

test("late Codex redraw with wrapped paths cannot cover indexed Markdown", () => {
  const base = "docs/releases/sample-project/assets/example_report_v2/";
  const table = "\n\n| 资源 | 原计划 | 新计划 |\n| --- | --- | --- |\n| 图片 | 8 张 | **6 张** |";
  const {chat, card, save} = replay("已更新示例文档。\n\n- 完整文档 (" + base + "index.html)\n" +
    "- 调整指令 (" + base + "data/\n  EXAMPLES.txt)" + table, true);
  chat.session = {kind:"codex", id:"session"};
  chat.liveReply.start = 2; // History was already painted when the terminal redrew.
  const reply = {role:"assistant", id:"a", text:"已更新示例文档。\n\n- [完整文档](/project/" +
    base + "index.html)\n- [调整指令](" + base + "data/EXAMPLES.txt)" + table};
  save(reply);
  assert.equal(chat.liveReply, null);
  assert.equal(chat.cards.get("a"), card);
  assert.equal(chat.lastTerminalReply.id, "a");
});

test("an unmatched idle Codex frame revalidates the latest page once, without scrolling", async () => {
  const {chat, card, save} = replay("最终答案", true);
  save();
  chat.session = {kind:"codex", id:"session"};
  chat.loaded = true;
  chat.page.revision = "r1";
  const requests = [];
  chat.fetch = async params => {
    requests.push(params);
    if (params.revision) return {unchanged:true};
    return {...chat.page, messages:[...chat.page.messages, {id:"a", role:"assistant", text:"**最终答案**"}], end:2, total:2};
  };
  chat.applyLatest = (page, session, force) => {
    assert.equal(force, false);
    chat.page = page;
    chat.reconcileReply();
  };
  await chat.readLatest();
  await chat.readLatest();
  assert.equal(requests.filter(r => r.complete && !r.revision).length, 1);
  assert.equal(chat.liveReply, null);
  assert.equal(chat.cards.get("a"), card);
});

test("an unchanged Codex page cannot trigger repeated reloads or erase an unsaved answer", async () => {
  const {chat, save} = replay("阅读 (docs/b/index.html) 后继续", true);
  chat.session = {kind: "codex", id: "session"};
  chat.liveReply.start = 2;
  save({id: "a", role: "assistant", text: "[阅读](/project/docs/a/index.html) 后继续"});
  chat.loaded = true;
  chat.page.revision = "r1";
  let reloads = 0;
  chat.fetch = async params => {
    if (params.revision) return {unchanged: true};
    reloads++;
    return chat.page;
  };
  chat.applyLatest = () => chat.reconcileReply();
  await chat.readLatest();
  await chat.readLatest();
  assert.equal(reloads, 1);
  assert.equal(chat.liveReply.rechecked, true);
  assert.equal(chat.liveReply.savedId, undefined);
  assert.equal(chat.liveReply.text, "阅读 (docs/b/index.html) 后继续");
});

test("a poll that finishes after output resumed cannot settle the newer preview", async () => {
  const {chat, save} = replay("部分文字和后续", true);
  save({id: "a", role: "assistant", text: "部分文字"});
  chat.session = {kind: "codex", id: "session"};
  chat.page.revision = "r1";
  chat.fetch = async () => {
    chat.liveReply.key += "新内容";
    return {unchanged: true};
  };
  await chat.readLatest();
  assert.equal(chat.liveReply.savedId, "a");
});

test("a display-only file path cannot leave a completed reply syncing forever", async () => {
  const {chat, card, save} = replay("查看报告 (docs/report.md:42)", true);
  save({role: "assistant", id: "a", text: "查看[报告](./docs/report.md)"});
  chat.page.revision = "r1";
  chat.session = {kind: "codex", id: "session"};
  chat.fetch = async () => ({unchanged: true});
  chat.nearBottom = () => false;
  let rendered;
  chat.render = () => { rendered = chat.cards.get("a"); };
  await chat.readLatest();
  assert.equal(chat.liveReply, null);
  assert.equal(rendered, card);
});

test("keep polling a Codex preview and refresh a stale full snapshot before displaying it", async () => {
  const {Conversation: chat} = setup();
  chat.session = {host: "local", kind: "codex", id: "session"};
  const old = {id: "u", role: "user", time: "2026-12-15T06:18:52Z"};
  const reply = {id: "a", role: "assistant", time: "2026-12-15T06:19:16Z"};
  const preview = {id: "session", revision: "tail1", offset: 0, end: 1, total: 1, pending_full: true, messages: [old]};
  const latest = {...preview, revision: "tail2", end: 2, total: 2, messages: [old, reply]};
  const stale = {id: "session", revision: "r1", offset: 100, end: 101, total: 101,
    messages: [{...old, time: Date.parse(old.time)}]};
  const full = {...stale, revision: "r2", end: 102, total: 102, messages: [old, reply]};
  const requests = [];
  const pages = [];
  let deliverFull;
  const slow = new Promise((resolve) => { deliverFull = resolve; });
  chat.updatePagingControls = () => {};
  chat.applyLatest = (page, session, replace) => {
    chat.page = page;
    pages.push({page, replace});
  };
  chat.requestHistory = async (_, params) => {
    requests.push(params);
    if (params.complete) return params.revision ? full : slow;
    return params.tail ? latest : preview;
  };
  await chat.readLatest();
  assert.equal(requests[0].preview, 1);
  assert.equal(requests[1].complete, 1);
  assert.equal(chat.polling, false);
  assert.equal(chat.page, preview);
  await chat.readLatest();
  assert.equal(requests[2].tail, 1);
  assert.equal(requests[2].revision, "tail1");
  assert.equal(chat.page, latest);
  deliverFull(stale);
  await new Promise(setImmediate);
  assert.equal(requests[3].revision, "r1");
  assert.deepEqual(pages.map(({page}) => page), [preview, latest, full]);
  assert.equal(pages[2].replace, true);
});

test("an indexed Codex conversation shows new messages while its history request is blocked", async () => {
  const {Conversation: chat} = setup({confirmSubmission() {}});
  chat.session = {host: "local", kind: "codex", id: "session", attached: true};
  const old = {id: "a1", role: "assistant", text: "上一条回复", time: 10000};
  const user = {id: "tail:u2", role: "user", text: "新提问", time: "1970-01-01T00:00:12Z"};
  const reply = {id: "tail:a2", role: "assistant", text: "新回复", time: "1970-01-01T00:00:13Z"};
  chat.page = {id: "session", offset: 100, end: 101, total: 101, revision: "r1", messages: [old]};
  chat.loaded = true;
  let finish;
  const slow = new Promise((resolve) => { finish = resolve; });
  chat.requestHistory = async (_, params) => {
    if (!params.tail) {
      assert.equal(params.complete, 1);
      return slow;
    }
    return {id: "session", revision: "tail1", pending_full: true,
      messages: [{...old, id: "tail:a1", time: "1970-01-01T00:00:10.100Z"}, user, reply]};
  };
  chat.render = () => {};
  chat.nearBottom = () => true;
  const syncing = chat.readLatest();
  await chat.readCodexTail();
  assert.equal(chat.polling, true);
  assert.deepEqual(Array.from(chat.displayedMessages(), (m) => m.text), ["上一条回复", "新提问", "新回复"]);
  assert.equal(chat.page.total, 101);

  const canonical = {...chat.page, end: 103, total: 103, revision: "r2",
    messages: [old, {...user, id: "u2", time: 12000}, {...reply, id: "a2", time: 13000}]};
  finish(canonical);
  await syncing;
  assert.deepEqual(Array.from(chat.displayedMessages(), (m) => m.id), ["a1", "u2", "a2"]);
  assert.equal(chat.page.total, 103);
  chat.page = {...chat.page, end: 101, messages: [old]};
  assert.deepEqual(Array.from(chat.displayedMessages(), (m) => m.id), ["a1"]);
});

test("Codex uses native item IDs when the log timestamps replies later than the index", () => {
  const {Conversation: chat} = setup();
  const first = {id: "indexed:a1", item_id: "session:msg_1", role: "assistant", turn: "t1", text: "已完成", time: 10000};
  const mirror = {...first, id: "rollout:27", time: 14711};
  const next = {...mirror, id: "rollout:32", item_id: "session:msg_2", time: 14800};
  chat.page = {id: "session", offset: 0, end: 1, total: 1, messages: [first]};
  chat.codexTail = {id: "session", messages: [mirror, next]};

  assert.deepEqual(Array.from(chat.displayedMessages(), (m) => m.id), ["indexed:a1", "rollout:32"]);
  chat.codexTail.messages = [mirror];
  assert.deepEqual(Array.from(chat.displayedMessages(), (m) => m.id), ["indexed:a1"]);
});

const queueHeading = "• Messages to be submitted after next tool call (press esc to interrupt and send immediately)";
const codexPrompt = ["────────", "» Ask Codex to do anything", "────────", "? for shortcuts"];

test("read the Codex queue beside the composer, including wrapped Chinese and multiple entries", () => {
  const {codexQueuedMessages: read, terminalMessageMatches: count} = setup();
  const lines = ["• Working", "• Messages to be submitted after next",
    "  tool call (press esc to interrupt and send immediately)", "  ↳ 先继续这个任",
    "    务，再更新文档。", "  ↳ Check the notes.", ...codexPrompt];
  const messages = read(lines);
  assert.equal(messages.length, 2);
  assert.equal(count(messages, "先继续这个任务，再更新文档。"), 1);
  assert.equal(count(messages, "Check the notes."), 1);
  assert.equal(count(messages, "Check the notes"), 0);
  assert.equal(read([queueHeading, "  ↳ Only output above an earlier input", ...codexPrompt,
    "• Finished the reply.", ...codexPrompt]).length, 0);
  assert.equal(read([queueHeading, "  ↳ Waiting for a complete redraw"]), null);
});

function submissionFixture(kind, text) {
  const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
  const handlers = app.slice(app.indexOf("function clearSubmission("), app.indexOf("function requiresTerminalInput("));
  const activeView = {};
  const session = {id: "session", token: "token", kind};
  const field = {value: text};
  const notices = [];
  const screen = app.slice(app.indexOf("function terminalScreen("), app.indexOf("function terminalPromptNeedsAttention("));
  const functions = vm.runInNewContext(source + screen + handlers + "\n({clearSubmission, inspectCodexSubmission, agySubmissionBaseline, inspectAgySubmission, confirmSubmission, waitForSubmission})", {
    activeView, state: {current: session}, $: () => field, clearTimeout, resizeDraft() {},
    updateConnectionControls() {}, notice: (text) => notices.push(text), WebSocket: {OPEN: 1},
  });
  return {...functions, activeView, session, field, notices};
}

test("accept a newly queued Codex message without waiting for history or clearing another draft", () => {
  const {inspectCodexSubmission: inspect, activeView, session, field, notices} = submissionFixture("codex", "已写好的下一条");
  const pending = {session, token: session.token, committed: 10, queuedBefore: 1, text: "请继续"};
  activeView.submission = pending;
  inspect(activeView, [queueHeading, "  ↳ 请继续", ...codexPrompt]);
  assert.equal(activeView.submission, pending);
  inspect(activeView, [queueHeading, "  ↳ 请继续", "  ↳ 请继续", ...codexPrompt]);
  assert.equal(activeView.submission, null);
  assert.equal(activeView.codexQueuedCount, 2);
  assert.equal(field.value, "已写好的下一条");
  assert.match(notices[0], /已排队/);
  const background = {submission: {...pending, queuedBefore: 0}, draft: pending.text};
  inspect(background, [queueHeading, "  ↳ 请继续", ...codexPrompt]);
  assert.equal(background.submission, null);
  assert.equal(background.draft, "");
  assert.equal(notices.length, 1);
  inspect(activeView, codexPrompt);
  assert.equal(activeView.codexQueuedCount, 0);
});

test("Codex solid editor excludes the live draft and accepts a multiline turn above it", () => {
  const {codexSubmissionFrame: read} = setup();
  const footer = "00000000-0000-7000-8000-000000000004 · GPT-6.3 Astra xhigh · /work";
  const rows = ["› 核对", "  数据", "", "  再汇总", "", "• Working", "", "› 核对", "  数据", "", "  再汇总", "", footer];
  const term = terminal(rows, [], [0,1,2,3,6,7,8,9,10,11]);
  term.buffer.active.cursorY = 10;
  const result = read(term, rows);
  assert.deepEqual([...result.messages], ["核对\n  数据\n\n  再汇总"]);
  term.buffer.active.cursorY = 12;
  assert.equal(read(term, rows), null);
  term.buffer.active.cursorY = 10;
  assert.equal(read(term, rows.slice(0,-1)), null);
});

test("ending a detached receipt preserves the original and any newer draft separately", () => {
  for (const next of ["", "新的草稿"]) {
    const {clearSubmission, activeView, field} = submissionFixture("codex", next);
    activeView.submission = {text: "第一段\n\n第二段", detached: true};
    clearSubmission(activeView);
    assert.equal(field.value, next || "第一段\n\n第二段");
    assert.equal(activeView.unconfirmed, next ? "第一段\n\n第二段" : undefined);
  }
});

test("confirm a new multiline Codex message when context compaction starts before history updates", () => {
  const text = "先核对完整结果。\n\n然后发给我。";
  const {inspectCodexSubmission: inspect, activeView, session, field, notices} = submissionFixture("codex", text);
  const {codexSubmissionFrame: read, terminalMessageMatches: count} = setup();
  const bubble = ["› 先核对完整", "  结果。", "", "  然后发给我。"];
  const before = [...bubble, "", "• 上一次回复", ...codexPrompt];
  const baseline = read(terminal(before, [], [0, 1, 2, 3]), before);
  const pending = {session, id: session.id, token: session.token, committed: 10, queuedBefore: 0,
    submittedBefore: count(baseline.messages, text), text};
  assert.equal(pending.submittedBefore, 1);
  activeView.submission = pending;

  const progress = ["", "• Compacting context (13s • esc to interrupt)", "  └ Making room to continue.", ""];
  const draftOnly = [...progress, "────────", ...bubble, "────────", "? for shortcuts"];
  const oldEcho = [...bubble, ...progress, ...codexPrompt];
  const otherEcho = [...bubble, "", "› 另一条消息", ...progress, ...codexPrompt];
  for (const [lines, highlighted] of [[draftOnly, [5, 6, 7, 8]], [oldEcho, [0, 1, 2, 3]],
    [otherEcho, [0, 1, 2, 3, 5]]]) {
    activeView.terminal = terminal(lines, [], highlighted);
    inspect(activeView, lines);
    assert.equal(activeView.submission, pending);
    assert.equal(field.value, text);
  }

  const lines = [...before.slice(0, -codexPrompt.length), "", ...bubble, ...progress, ...codexPrompt];
  activeView.terminal = terminal(lines, [8], [0, 1, 2, 3, 7, 8, 9, 10]);
  inspect(activeView, lines);
  assert.equal(activeView.submission, null);
  assert.equal(field.value, "");
  assert.deepEqual(notices, ["已提交，Codex 正在压缩上下文。"]);
});

test("a Codex transcript echo confirms delivery before Working or a history receipt", () => {
  const text = "验证　跨行输入\n\n第二段";
  const {inspectCodexSubmission: inspect, activeView, session, field, notices} = submissionFixture("codex", text);
  const bubble = ["› 验证 跨行输入", "", "  第二段"];
  const pending = {session, id: session.id, token: session.token, committed: 10, queuedBefore: 0,
    submittedBefore: 1, text};
  activeView.submission = pending;
  const draft = [...bubble, "• 上次回复", "────────", ...bubble, "────────", "? for shortcuts"];
  activeView.terminal = terminal(draft, [], [0, 1, 2, 5, 6, 7]);
  inspect(activeView, draft);
  assert.equal(activeView.submission, pending);

  const echo = [...bubble, "• 上次回复", "", ...bubble, "", ...codexPrompt];
  activeView.terminal = terminal(echo, [], [0, 1, 2, 5, 6, 7]);
  activeView.observedCodexId = "other-session";
  inspect(activeView, echo);
  assert.equal(activeView.submission, pending);
  activeView.observedCodexId = session.id;
  inspect(activeView, echo);
  assert.equal(activeView.submission, null);
  assert.equal(field.value, "");
  assert.deepEqual(notices, []);
});

test("a delayed Claude receipt keeps the draft and accepts only a new matching queue record", () => {
  const {confirmSubmission, waitForSubmission, activeView, session, field, notices} = submissionFixture("claude", "继续");
  const pending = {session, token: session.token, id: session.id, committed: 10000, known: new Set(["prior"]), text: "继续"};
  activeView.submission = pending;
  waitForSubmission(activeView, pending);
  assert.equal(pending.waiting, true);
  assert.equal(activeView.submission, pending);
  assert.equal(field.value, "继续");
  assert.equal(notices.length, 0);
  const prior = {id: "prior", text: "继续", time: 12000};
  confirmSubmission({id: session.id, queued: [prior]});
  confirmSubmission({id: "different-session", queued: [{...prior, id: "different"}]});
  assert.equal(activeView.submission, pending);
  confirmSubmission({id: session.id, queued: [prior, {...prior, id: "queued", time: 30000}]});
  assert.equal(activeView.submission, null);
  assert.equal(field.value, "");
  assert.match(notices[0], /已排队/);
});

test("a fresh AGY echo confirms delivery while its history is still pending", () => {
  const text = "那如果 8:2 呢？\n\n测试集会不会太小？";
  const {agySubmissionBaseline, inspectAgySubmission, activeView, session, field} = submissionFixture("agy", text);
  const socket = activeView.socket = {readyState: 1};
  const echo = ["> 那如果 8: 2", "呢？", "", "  测试集会不会太小？"];
  const before = [...echo, "  上次的回答", ""];
  const rule = "──────────────────";
  const composer = [rule, ">", rule, "esc to cancel                              Gemini 4 Neon"];
  const working = ["⠿  Working..."];
  const live = [...before, ...echo, ...working, ...composer];
  const blue = [0, 1, 3];
  const fresh = [6, 7, 9];
  activeView.terminal = terminal([...before, ...composer], [1], [], blue);
  const baseline = agySubmissionBaseline(activeView, text);
  assert.equal(baseline.matches, 1);
  const pending = activeView.submission = {session, token: session.token, committed: 10, agyEcho: baseline, text};

  const onlyDraft = [...before, ...working, rule, ...echo, rule, "esc to cancel"];
  const oldEcho = [...before, ...working, ...composer];
  for (const [lines, wrapped, styled] of [[onlyDraft, [1, 9], [...blue, 8, 9, 11]],
    [oldEcho, [1], blue], [live, [1, 7], blue]]) {
    activeView.terminal = terminal(lines, wrapped, [], styled);
    inspectAgySubmission(activeView);
    assert.equal(activeView.submission, pending);
    assert.equal(field.value, text);
  }
  activeView.terminal = terminal(live, [1, 7], [], [...blue, ...fresh]);
  activeView.socket = {readyState: 1};
  inspectAgySubmission(activeView);
  assert.equal(activeView.submission, pending);
  activeView.socket = socket;
  inspectAgySubmission(activeView);
  assert.equal(activeView.submission, null);
  assert.equal(field.value, "");
});

test("AGY confirms a background submission without clearing the next draft", () => {
  const {agySubmissionBaseline, inspectAgySubmission, activeView, session, field} = submissionFixture("agy", "另外一条草稿");
  const rule = "──────────────────";
  const composer = [rule, ">", rule, "? for shortcuts"];
  const background = {socket: {readyState: 1}, draft: "下一条输入", terminal: terminal(composer)};
  const text = "继续";
  background.submission = {session, token: session.token, committed: 10, text,
    agyEcho: agySubmissionBaseline(background, text)};
  background.terminal = terminal(["> 继续", "⠿  Working...", ...composer], [], [], [0]);
  inspectAgySubmission(background);
  assert.equal(background.submission, null);
  assert.equal(background.draft, "下一条输入");
  assert.equal(field.value, "另外一条草稿");
  assert.equal(activeView.submission, undefined);
});

test("a new Codex receipt from the tail clears the draft before full history is available", () => {
  const {confirmSubmission, activeView, session, field} = submissionFixture("codex", "请继续");
  const pending = {session, token: session.token, id: session.id, committed: 10000, known: new Set(["prior"]), text: "请继续"};
  activeView.submission = pending;
  const prior = {id: "prior", text: "请继续", time: 12000};
  confirmSubmission({id: session.id, receipts: [prior]});
  assert.equal(activeView.submission, pending);
  confirmSubmission({id: session.id, receipts: [prior, {...prior, id: "new"}]});
  assert.equal(activeView.submission, null);
  assert.equal(field.value, "");
});

test("the shared error toast uses a five-second default and the configured duration", () => {
  const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
  const show = app.slice(app.indexOf("function notice("), app.indexOf("function loginView("));
  const displaySizes = {};
  const toast = {classList: {toggle() {}}};
  const timers = [];
  const notice = vm.runInNewContext(show + "\nnotice", {
    messageTimer: null, defaultErrorNoticeSeconds: 5, displaySizes, $: () => toast, clearTimeout,
    setTimeout: (_, delay) => timers.push(delay),
  });
  notice("报错", true);
  displaySizes["error-notice"] = 10;
  notice("另一条报错", true);
  notice("已完成");
  assert.deepEqual(timers, [5000, 10000, 3600]);
});

test("Claude queued inputs render as pending user messages on the latest history page", () => {
  const {queuedMessageEntries} = setup();
  const page = {end: 10, total: 10, queued: [
    {id: "sid:queue:1", text: "排队的消息", time: "2026-12-23T05:41:47.633Z"},
    {id: "sid:queue:2", text: "被截断的预览…", body: "完整的排队消息\n第二行", time: "2026-12-23T05:42:00Z"},
    {id: "sid:queue:3", text: "<task-notification>后台任务完成</task-notification>", time: "2026-12-23T05:43:00Z"},
  ]};
  const entries = queuedMessageEntries(page);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].text, "排队的消息");
  assert.equal(entries[0].role, "user");
  assert.equal(entries[0].queued, true);
  assert.equal(entries[1].text, "完整的排队消息\n第二行");
  assert.equal(queuedMessageEntries({end: 9, total: 10, queued: page.queued}).length, 0);
});

test("history previews cannot acknowledge a different long message or an earlier queue ticket", () => {
  const prefix = "😃".repeat(250);
  for (const kind of ["codex", "claude", "agy"]) {
    const text = prefix + " 中文\n第二行";
    const {confirmSubmission, activeView, session, field} = submissionFixture(kind, text);
    const pending = {session, token: session.token, id: session.id, started: 9900, committed: 10000,
      known: new Set(["queue-1"]), text};
    activeView.submission = pending;
    const receipt = {id: "new", text: prefix, time: 10001};
    const key = kind === "codex" ? "receipts" : "anchors";
    const page = {id: session.id, [key]: [receipt]};
    const message = {role: "user", id: receipt.id, text};
    confirmSubmission(page);
    confirmSubmission({...page, messages: [{...message, text: prefix + "另一条"}]});
    confirmSubmission({...page, [key]: [{...receipt, queue_id: "queue-1"}], messages: [message]});
    assert.equal(activeView.submission, pending);
    confirmSubmission({...page, messages: [message]});
    assert.equal(field.value, "");
    assert.equal(activeView.submission, null);
  }
});

test("a confirmed long Claude queue receipt preserves an identical retyped draft", () => {
  const text = "中".repeat(255);
  const {confirmSubmission, activeView, session, field} = submissionFixture("claude", text);
  activeView.submission = {session, token: session.token, draftRevision: 1, committed: 10000, known: new Set(), text};
  activeView.draftRevision = 2;
  const queued = {id: "next", text: text.slice(0, 250), time: 11000};
  confirmSubmission({id: session.id, queued: [{...queued, body: text + "错"}]});
  assert.ok(activeView.submission);
  confirmSubmission({id: session.id, queued: [{...queued, body: text}]});
  assert.equal(activeView.submission, null);
  assert.equal(field.value, text);
});

test("a replay from a replacement Codex socket cannot acknowledge pending input", () => {
  const {inspectCodexSubmission, activeView, session} = submissionFixture("codex", "继续");
  activeView.socket = {};
  activeView.submission = {session, socket: {}, token: session.token, committed: 10, text: "继续", queuedBefore: 0};
  inspectCodexSubmission(activeView, [queueHeading, "  ↳ 继续", ...codexPrompt]);
  assert.ok(activeView.submission);
});

test("two identical Codex turns less than a second apart use separate indexed rows", () => {
  const {Conversation: chat} = setup();
  const first = {id: "indexed:1", role: "user", text: "继续", time: 10000};
  chat.page = {id: "session", end: 1, total: 1, messages: [first]};
  chat.codexTail = {id: "session", messages: [{...first, id: "raw:1"}, {...first, id: "raw:2", time: 10180}]};
  assert.deepEqual(Array.from(chat.displayedMessages(), m => m.id), ["indexed:1", "raw:2"]);
  chat.page.messages.push({...first, id: "indexed:2", time: 10180});
  assert.deepEqual(Array.from(chat.displayedMessages(), m => m.id), ["indexed:1", "indexed:2"]);
});

test("Codex may hide Working before the very first paragraph and between subsequent chunks", () => {
  let paint;
  const session = {attached: true, kind: "codex"};
  const view = {socket: {readyState: 1}};
  const {Conversation: chat} = setup({state: {current: session}, activeView: view, WebSocket: {OPEN: 1},
    Approval: {}, requestAnimationFrame(fn) {paint = fn; return 1;}, setTimeout() {return 1;}});
  chat.session = session;
  const seen = [];
  chat.scheduleLiveReply = () => seen.push(chat.liveReply.text);
  function update(...lines) {
    view.terminal = terminal([...lines, "› Explain this codebase", "  session · model"]);
    chat.observeTerminal(session, view);
    paint();
  }
  update("• previous message");
  update("› demo", "◦ Working (1s • esc to", "  interrupt)");
  update("› demo", "• first **paragraph**");
  update("› demo", "• first **paragraph**", "", "  ## Title");
  update("› demo", "• first **paragraph**", "", "  ## Title", "", "  - list");
  update("› demo", "• first **paragraph**");
  update("• Edited notes.md (+1 -1)");
  assert.deepEqual(seen, ["first **paragraph**", "first **paragraph**\n\n## Title",
    "first **paragraph**\n\n## Title\n\n- list"]);
});

test("an open code fence stays a text node as the streamed block grows", {skip: !existsSync(markedPath)}, () => {
  const {Marked} = vm.runInNewContext(readFileSync(markedPath, "utf8") + "\nmarked");
  const marked = new Marked();
  const {Conversation: chat} = setup({markdown: marked, Node: {ELEMENT_NODE: 1}});
  const code = {textContent: "one\n"};
  const block = {nodeType: 1, matches: selector => selector === ".code-block", querySelector: () => code};
  const card = {body: {childNodes: [block], firstChild: block}, blocks: [{nodes: [block], source: "~~~js\none\n"}]};
  chat.renderReply(card, "~~~js\none\n<img src=x onerror=bad>", true);
  assert.equal(code.textContent, "one\n<img src=x onerror=bad>\n");
  assert.equal(card.blocks[0].nodes[0], block);
});

test("a full busy frame and first text coalesced into one animation frame still render", () => {
  let paint;
  const session = {attached: true, kind: "codex"};
  const view = {socket: {readyState: 1}, agentBusy: true, terminal: terminal(["◦ Working (1s • esc to interrupt)", "›"])};
  const {Conversation: chat} = setup({state: {current: session}, activeView: view, WebSocket: {OPEN: 1},
    Approval: {}, requestAnimationFrame(fn) {paint = fn; return 1;}, setTimeout() {return 1;}});
  chat.session = session;
  chat.scheduleLiveReply = () => {};
  chat.observeTerminal(session, view);
  view.agentBusy = false;
  view.terminal = terminal(["• first line", "›"]);
  chat.observeTerminal(session, view);
  paint();
  assert.equal(chat.liveReply.text, "first line");
});

test("automation display payloads remain inert, preserve code, and never flash partial IDs", () => {
  const render = vm.runInNewContext(source + "\ncodexDisplayText");
  const marker = '\ue200genui\ue202{"display_automation":{"automation_id":"Automation_test"}}\ue201';
  for (let i=1; i<marker.length; i++) assert.equal(render("demo "+marker.slice(0,i), true), "demo ");
  assert.equal(render("demo\n"+marker+"\n"+marker,false), "demo\n〔自动化任务〕\n〔自动化任务〕");
  const code = "~~~\n"+marker+"\n~~~";
  assert.equal(render(code,false),code);
  assert.equal(render("genui {}",false),"genui {}");
  assert.equal(render(marker.replace("display_automation","literal"),false),marker.replace("display_automation","literal"));
});

test("reading checkpoints contain only a verified message position and tolerate rewritten history", async () => {
  const {Conversation: c} = setup();
  const session = c.session = {host:"local",kind:"claude",id:"chat"};
  const page = {id:"chat", offset:90, end:91, total:200, messages:[{id:"m",text:"private"}]};
  const reading = {page,scroll:{message:"m",offset:-36,latest:false}};
  const bookmark = c.bookmark(session, reading);
  assert.equal(bookmark.index, 90);
  assert.equal(JSON.stringify(bookmark).includes("private"), false);
  assert.equal(c.bookmark({...session,id:"other"}, reading), undefined);
  let fallback = 0;
  c.render = c.readCodexTail = c.updatePagingControls = () => {};
  c.readLatest = () => fallback++;
  c.fetch = async () => page;
  await c.resumeReading(session, bookmark);
  assert.equal(c.savedScroll.offset,-36);
  assert.equal(c.savedScroll.message,"m");
  c.fetch = async () => ({...page, messages:[{id:"rewritten"}]});
  await c.resumeReading(session, bookmark);
  assert.equal(fallback,1);
});

test("the floating latest control follows both the scroll position and unloaded replies", async () => {
  const scroll = {clientHeight: 400, scrollHeight: 900, scrollTop: 350, getBoundingClientRect: () => ({top: 0, bottom: 400})};
  const arrow = {};
  const nodes = {
    "chat-messages": {children: []}, "message-jumps": {},
    "chat-scroll": scroll, "latest-messages": arrow, "chat-pane": {hidden: false},
    "chat-scrollbar": {clientHeight: 400, setAttribute() {}}, "chat-scroll-thumb": {style: {}},
  };
  const {Conversation: chat} = setup({$: id => nodes[id]});
  const tail = {end: 120, total: 120};
  chat.page = tail;
  chat.syncScroll();
  assert.equal(arrow.hidden, false);
  scroll.scrollTop = 499;
  chat.syncScroll();
  assert.equal(arrow.hidden, true);

  chat.page = {end: 60, total: 120};
  scroll.scrollHeight = scroll.clientHeight;
  scroll.scrollTop = 0;
  chat.syncScroll();
  assert.equal(nodes["chat-scrollbar"].hidden, true);
  assert.equal(arrow.hidden, false);
  chat.anchored = true;
  chat.readCodexTail = () => {};
  chat.cachedHistory = () => tail;
  chat.render = ({bottom}) => {
    assert.equal(bottom, true);
    chat.syncScroll();
  };
  await chat.latest();
  assert.equal(chat.page, tail);
  assert.equal(chat.anchored, false);
  assert.equal(arrow.hidden, true);
});

test("turn notes save once on Enter and let Shift+Enter and IME confirmation through", () => {
  let keydown, saves = 0;
  const {Conversation: chat} = setup({
    $: id => ({addEventListener(type, listener) {
      if (id === "anchor-note" && type === "keydown") keydown = listener;
    }}),
    ResizeObserver: class { observe() {} },
    setInterval() {},
  });
  chat.init();
  chat.saveAnchorNote = () => saves++;
  function press(options = {}) {
    let prevented = false;
    keydown({key: "Enter", preventDefault() { prevented = true; }, ...options});
    return prevented;
  }
  assert.equal(press({shiftKey: true}), false);
  assert.equal(press({isComposing: true}), false);
  assert.equal(press({keyCode: 229}), false);
  assert.equal(press({key: "a"}), false);
  assert.equal(saves, 0);
  assert.equal(press(), true);
  assert.equal(press({repeat: true}), true);
  assert.equal(saves, 1);
});

test("long-message jumps target the input or live reply across the viewport midpoint", () => {
  const scroll = {clientHeight: 400, scrollHeight: 2400, scrollTop: 150,
    getBoundingClientRect: () => ({top: 40, bottom: 440})};
  const item = (role, top, height) => ({
    matches: selector => selector.split(", ").includes(".chat-card." + role),
    getBoundingClientRect: () => ({top: 40 + top - scroll.scrollTop, bottom: 40 + top + height - scroll.scrollTop, height}),
  });
  const children = [item("user", 40, 700), item("assistant", 760, 850), item("tool", 1620, 520), item("assistant", 2160, 220)];
  const nodes = {
    "chat-scroll": scroll, "chat-messages": {children}, "message-jumps": {}, "message-start": {}, "message-end": {},
    "latest-messages": {}, "chat-pane": {hidden: false}, "chat-scrollbar": {clientHeight: 400, setAttribute() {}},
    "chat-scroll-thumb": {style: {}},
  };
  const {Conversation: chat} = setup({$: id => nodes[id]});
  chat.anchored = true;
  chat.syncScroll();
  assert.equal(nodes["message-jumps"].hidden, false);
  chat.jumpWithinMessage(true);
  assert.equal(scroll.scrollTop, 348);
  chat.syncScroll();
  assert.equal(nodes["message-end"].disabled, true);
  assert.equal(nodes["latest-messages"].hidden, false);
  scroll.scrollTop = 920;
  chat.jumpWithinMessage(false);
  assert.equal(scroll.scrollTop, 752);
  chat.syncScroll();
  assert.equal(nodes["message-start"].disabled, true);
  chat.jumpWithinMessage(true);
  assert.equal(scroll.scrollTop, 1218);
  assert.equal(chat.anchored, true);
  for (const top of [550, 1630, 2000]) {
    scroll.scrollTop = top;
    chat.syncScroll();
    assert.equal(nodes["message-jumps"].hidden, true);
  }
});

test("history cache bounds inactive pages and keeps its most recent range", () => {
  const {Conversation:c} = setup();
  const session = {host:"local",kind:"claude",id:"chat"};
  for (let offset = 0; offset < 1024; offset += 64) {
    c.rememberPage(session,{id:"chat",offset,end:offset+64,total:1024,
      messages:Array.from({length:64},(_,i) => ({id:String(offset+i)}))});
  }
  assert.equal(c.historyCache(session).entries.size,384);
  assert.equal(c.cachedHistory(session,{after:0}),null);
  assert.equal(c.cachedHistory(session).messages.at(-1).id,"1023");
});

test("Codex redraws an entire table without the reply bullet, then scrolls out the header", () => {
  const {terminalReplyFrame: read} = setup();
  const next = (rows, text) => read(terminal([...rows,"","› Ask",""]), "codex", text, true).text;
  let text = next(["• First paragraph.", "", "  Next paragraph."], "");
  const header = ["   Id      Value", "  ━━━━━━  ━━━━━━━"];
  const rule = "  ──────  ───────";
  const line = n => "   " + String(n).padEnd(8) + n * 3;
  text = next([...header,line(0),rule,line(1)],text);
  assert.match(text, /Next paragraph\.\n\n\| Id \| Value \|/);
  for (let n = 2; n <= 35; n++) {
    const frame = [rule,line(n-1),rule,line(n)];
    if (n === 35) frame.push("", "  Last paragraph.");
    text = next(frame,text);
    assert.ok(text.includes("| " + n + " | " + n*3 + " |"));
  }
  assert.equal(text.match(/^\| \d+ \|/gm).length,36);
  assert.ok(text.endsWith("Last paragraph."));
  assert.equal(next(["• Ran ls",...header,line(1)],text),"");
  assert.equal(next([rule,line(81),rule,line(82)],text),text);
});

const oldComment = {id: "old", role: "assistant", text: "新版相册已生成预览。每页可以展示 **6 张**，还有其他图片待处理。"};
const followUp = {id: "next", role: "user", text: "能按日期排序吗？"};
const newComment = {id: "new", role: "assistant", text: "我会按照片的拍摄日期排序。"};
const toolCall = {id: "tool", role: "tool"};
const oldScreen = "新版相册已生成预览。每页可以展示 6 张，\n还有其他图片待处理。";

test("Codex follow-ups retire an old preview on history arrival without borrowing a newer card", () => {
  for (const finished of [false, true]) {
    for (const later of [[], [newComment], [newComment, toolCall, {id: "second", role: "user", text: "继续"}]]) {
      const {chat, save} = replay(oldScreen, finished);
      chat.session = {kind: "codex"};
      chat.streamSocket = {};
      chat.finishTimer = chat.liveRenderTimer = 123;
      save(oldComment, followUp, ...later);
      assert.equal(chat.liveReply, null);
      assert.equal(chat.cards.size, 0);
      assert.equal(chat.finishTimer, null);
      assert.equal(chat.liveRenderTimer, null);
      assert.ok(chat.streamSocket);
    }
  }
});

test("Codex roundtables keep activity but never mix a previous answer and an MCP repaint", () => {
  let paint, active = false;
  const session = {attached: true, kind: "codex", id: "session"};
  const view = {socket: {readyState: 1}};
  const {Conversation: chat} = setup({state: {current: session}, activeView: view, WebSocket: {OPEN: 1},
    Collaboration: {activeRound: s => active && s === session},
    Approval: {}, requestAnimationFrame(fn) {paint = fn; return 1;}});
  chat.session = session;
  const messages = [
    {id: "old", role: "assistant", text: "今天适合散步。两位同事都回复了，每人咨询了一次。"},
    {id: "topic", role: "user", text: "请跟@所有人 讨论卫星互联网"},
    {id: "leader", role: "assistant", text: "我会分别请两位发言。"},
    {id: "tool", role: "tool", text: "consult_agent"},
  ];
  chat.page = {id: session.id, messages, offset: 0, end: 4, total: 4};
  const seen = [], activity = [];
  chat.scheduleLiveReply = () => seen.push(chat.liveReply.text);
  chat.updateActivity = frame => activity.push(frame.activity?.elapsed);
  chat.updateStreamingControls = () => {};
  function update(...lines) {
    view.terminal = terminal([...lines, "• Working (39s • esc to interrupt)", "› Ask Codex to do anything"]);
    chat.observeTerminal(session, view);
    paint();
  }
  const partial = "• 两位同事都回复了，每人咨询了一次。 ，非独立实测），说明覆盖承诺";
  update(partial); // Reconnect before the room snapshot arrives.
  assert.ok(chat.liveReply);
  active = true;
  chat.reconcileReply();
  assert.equal(chat.liveReply, null);
  seen.length = 0;
  update(partial);
  update("• Called", '  └ vibe_consult.consult_agent({"name":"测试1"})',
    '    {"replies":[{"name":"测试1","status":"done"}]}', "    +1 line (^t to view transcript)",
    "◦ Calling", '  └ vibe_consult.consult_agent({"name":"测试2"})');
  assert.deepEqual(seen, []);
  assert.deepEqual(activity, ["39s", "39s", "39s"]);
  assert.equal(chat.displayedMessages()[2].text, messages[2].text);
  active = false;
  update("• 综合两位的观点");
  assert.deepEqual(seen, ["综合两位的观点"]);
});

test("Codex tool headers and wrapped consult rows are not prose during reconnect", () => {
  const {terminalReplyFrame: read} = setup();
  const footer = ["• Working (39s • esc to interrupt)", "› Ask Codex to do anything"];
  assert.equal(read(terminal(["• Calling", ...footer]), "codex").text, "");
  assert.equal(read(terminal(["• 旧回复", "  └ vibe_consult.consult_agent({", "  工具内容", ...footer], [1, 2]), "codex").text, "");
  assert.equal(read(terminal(["• Calling this function is optional.", ...footer]), "codex").text, "Calling this function is optional.");
});

test("busy Codex redraws cannot revive an earlier answer or overwrite the current stream", () => {
  let paint;
  const session = {attached: true, kind: "codex", id: "session"};
  const view = {socket: {readyState: 1}};
  const {Conversation: chat} = setup({state: {current: session}, activeView: view, WebSocket: {OPEN: 1},
    Approval: {}, requestAnimationFrame(fn) {paint = fn; return 1;}});
  chat.session = session;
  chat.page = {id: session.id, messages: [oldComment], offset: 0, end: 1, total: 1};
  chat.codexTail = {id: session.id, messages: [oldComment, followUp, newComment, toolCall]};
  const seen = [];
  chat.scheduleLiveReply = () => seen.push(chat.liveReply.text);
  chat.updateActivity = () => {};
  function update(...lines) {
    view.terminal = terminal([...lines, "◦ Working (1s • esc to interrupt)", "› Ask Codex to do anything"]);
    chat.observeTerminal(session, view);
    paint();
  }
  update("• " + oldComment.text);
  update("• 新的分析结果");
  update("• " + oldComment.text);
  assert.deepEqual(seen, ["新的分析结果"]);
  assert.equal(chat.liveReply.text, "新的分析结果");
  chat.codexTail.messages = [oldComment, followUp];
  update("› " + followUp.text, "", "• " + oldComment.text);
  chat.reconcileReply();
  assert.equal(chat.liveReply.text, oldComment.text);
  chat.codexTail.messages.push({...oldComment, id: "repeated"});
  chat.reconcileReply();
  assert.equal(chat.liveReply, null);
  assert.equal(chat.lastTerminalReply.id, "repeated");
});

test("reply actions contain only copy and the available fork, even for live output", () => {
  const element = (tag, css) => ({
    css, children: [], dataset: {},
    append(...nodes) { this.children.push(...nodes); },
    querySelector(selector) { return this.children.find(n => n.css.split(" ").includes(selector.slice(1))) || null; },
    setAttribute(name, value) { this[name] = value; },
  });
  const {Conversation: chat} = setup({
    element,
    button: (text, css, click, glyph) => Object.assign(element("button", css), {click, glyph}),
  });
  chat.session = {kind: "codex"};
  const reply = chat.createCard("assistant");
  const live = chat.createCard("assistant");
  chat.updateForkAction(reply.actions, {id: "turn"});
  assert.deepEqual(reply.actions.children.map(n => n.glyph), ["copy", "fork"]);
  assert.deepEqual(live.actions.children.map(n => n.glyph), ["copy"]);
});

test("completed compaction is a stream boundary even with an old table below it", () => {
  const {terminalReplyFrame: read} = setup();
  const screen = ["• Context compacted · 58s", "", "   Id      Value", "  ━━━━━━  ━━━━━━━", "   01      old"];
  const footer = ["◦ Working (1m 8s • esc to interrupt)", "────────", "› Ask Codex to do anything"];
  for (const previous of ["", "existing output"]) {
    const frame = read(terminal([...screen, ...footer]), "codex", previous, true);
    assert.equal(frame.busy, true);
    assert.equal(frame.text, "");
    assert.equal(frame.activity.elapsed, "1m 8s");
  }
  assert.equal(read(terminal([...screen, "• New response.", ...footer]), "codex").text, "New response.");
  assert.equal(read(terminal(["• Context compacted is a status.", ...footer]), "codex").text, "Context compacted is a status.");
});

test("a clipped older answer cannot return as live text after a prompt or tool", () => {
  const tail = "这是第一轮报告的最后一段，其中还包括一个已经生成的完整六模型图册。";
  const old = {...oldComment, text: oldComment.text + "\n\n" + tail};
  for (const after of [[followUp, newComment], [toolCall]]) {
    const {chat, save} = replay(tail);
    chat.session = {kind: "codex"};
    save(old, ...after);
    assert.equal(chat.liveReply, null);
    assert.equal(chat.lastTerminalReply, undefined);
  }
  const {chat, save} = replay(tail + "这次补充了另一组结果。");
  chat.session = {kind: "codex"};
  chat.liveReply.start = 3;
  save(old, followUp);
  assert.ok(chat.liveReply);
});

test("Codex live table stays intact when xterm counts colored circles as one cell", async () => {
  const {terminalReplyFrame: read} = setup();
  const header = ["   区域             正确率相对完整计算的变化      研究含义",
    "  " + "━".repeat(15) + "  " + "━".repeat(26) + "  " + "━".repeat(28)];
  const rule = header[1].replace(/━/g, "─");
  const rows = [
    "   🟢相对平坦区     净下降不超过 2 个百分点      模型表现基本稳定",
    "   🟡过渡区         净下降 2–5 个百分点          开始出现值得关注的退化",
    "   🔴明显退化区     净下降超过 5 个百分点        超过当前用于比较的质量要求",
    "   深度退化区       净下降超过 15 个百分点       已经出现较大范围的任务失效",
  ];
  const screen = ["• 比较", "", ...header];
  let text = "";
  for (const [index, row] of rows.entries()) {
    if (index) screen.push(rule);
    screen.push(row);
    text = read(terminal([...screen, "", "  后文", "›", "esc to interrupt"]), "codex", text, true).text;
    assert.equal(text.match(/^\| /gm)?.length, index + 3, text);
    assert.doesNotMatch(text, /[─━]/);
  }
  assert.ok(text.includes("| 🟢相对平坦区 | 净下降不超过 2 个百分点 | 模型表现基本稳定 |"), text);
  assert.ok(text.endsWith("后文"));

  // In packaged builds also replay the redraws through the bundled emulator and Markdown parser.
  const xtermPath = join(__dirname, "../../packaging/node_modules/@xterm/xterm");
  if (!existsSync(xtermPath) || !existsSync(markedPath)) return;
  const {Terminal} = require(xtermPath);
  const {Marked} = vm.runInNewContext(readFileSync(markedPath, "utf8") + "\nmarked");
  const term = new Terminal({cols: 114, rows: 25});
  const md = new Marked();
  try {
    let previous = "";
    for (const [i, row] of rows.entries()) {
      const lines = [...screen.slice(0, screen.indexOf(row) + 1), "", "  后文",
        "◦ Working (1m 8s • esc to interrupt)", "────────", "› Ask Codex to do anything"];
      await new Promise(resolve => term.write("\x1b[2J\x1b[H" + lines.join("\r\n"), resolve));
      previous = read(term, "codex", previous, true).text;
      const table = md.lexer(previous).find(token => token.type === "table");
      assert.equal(table.rows.length, i + 1);
      assert.equal(table.rows[i].map(cell => cell.text).join(" "), row.trim().replace(/\s+/g, " "));
      assert.doesNotMatch(md.parse(previous), /[─━]/);
    }
  } finally {
    term.dispose();
  }
});

test("Codex compaction and unanchored table repaints cannot splice an earlier table into new prose", () => {
  const session = {attached: true, kind: "codex", id: "session"};
  const view = {socket: {readyState: 1}};
  let paint;
  const {Conversation: chat} = setup({state: {current: session}, activeView: view,
    WebSocket: {OPEN: 1}, Approval: {}, setTimeout: () => 42, requestAnimationFrame(fn) { paint = fn; return 1; }});
  const old = {role: "assistant", id: "old", text: "Report\n\n| Id | Value |\n|---:|---:|\n| 01 | **old** |\n\nEnd."};
  const table = ["   Id      Value", "  ━━━━━━  ━━━━━━━", "   01      old"];
  const prose = "Here is the plan for the new version.";
  const current = ["• Here is the plan for", "  the new version."];
  chat.session = session;
  chat.page = {id: session.id, messages: [old, followUp], offset: 0, end: 2, total: 2};
  chat.scheduleLiveReply = () => {};
  chat.updateActivity = () => {};
  function update(rows, mode = "working") {
    const status = mode === "idle" ? [] : mode === "compacting" ? ["◦ Compacting context (6s • esc to interrupt)", "  └ Making room to continue."]
      : ["◦ Working (2s • esc to interrupt)"];
    view.terminal = terminal([...rows, "", ...status, "", "› Ask Codex to do anything"]);
    chat.observeTerminal(session, view);
    paint();
  }
  update(current);
  const initial = chat.liveReply.text;
  assert.equal(initial.replace(/\s+/g, " "), prose);
  update([...table, "  Worked for 8m 15s", "› New question", ...current, "• Ran pwd", "  └ /tmp"], "compacting");
  update(table, "compacting");
  assert.equal(chat.liveReply.text, initial);
  chat.page.messages = [followUp]; // History has not loaded yet.
  update(table);
  update(table, "idle");
  assert.equal(chat.liveReply.text, initial);
  chat.page.messages = [old, followUp];
  update(table.slice(0, 2), "idle");
  update(table, "idle");
  assert.equal(chat.liveReply.text, initial);
  update([...table.slice(0, 2), "   02      new"], "idle");
  assert.match(chat.liveReply.text, /\| 02 \| new \|/);
  update([...current, "", ...table]); // A real repeat with a visible bullet is valid.
  assert.match(chat.liveReply.text, /\| 01 \| old \|/);
});

test("a tool closes a saved Codex paragraph even if a longer preview arrived before history", () => {
  const text = "The new version is ready.";
  const saved = {id: "answer", role: "assistant", text};
  const {chat, card, save} = replay(text + "\n\n| Id | Value |\n| --- | --- |\n| 01 | old |");
  chat.session = {kind: "codex"};
  save(saved);
  assert.equal(chat.liveReply.card, card);
  save(saved, toolCall);
  assert.equal(chat.liveReply, null);
  assert.equal(chat.cards.get(saved.id), card);
});

test("reading marks are temporary per tab and follow a block through reflow", async () => {
  const scroll = {scrollTop:400,clientHeight:200,getBoundingClientRect:()=>({top:10})};
  const block = {getBoundingClientRect:()=>({top:60,height:100,bottom:160}),classList:{add(){},remove(){}}};
  const article = {isConnected:true,dataset:{message:"answer"},querySelectorAll:()=>[block]};
  const {Conversation:c, ReadingMarks:m} = vm.runInNewContext(source+"\n({Conversation, ReadingMarks})",
    {$:()=>scroll,setTimeout(){}});
  m.strip = {};
  m.paint = () => {};
  c.page = {offset:50,messages:[{id:"answer"}]};
  c.firstChildBelow = c.messageNode = () => article;
  c.syncScroll = () => {};
  const a = {id:"same"}, b = {id:"same"};
  m.select(a);
  m.add();
  const mark = m.tab.marks[0];
  assert.equal(mark.index,50);
  assert.equal(mark.ratio,0.5);
  m.select(b);
  assert.equal(m.tab.marks.length,0);
  m.select(a);
  assert.equal(m.tab.marks[0],mark);
  block.getBoundingClientRect = () => ({top:180,height:140});
  await c.jumpToMark(mark);
  assert.equal(scroll.scrollTop,540);
});

test("jumping to a removed mark cannot replace history while a page loads", async () => {
  const {Conversation:c, ReadingMarks:m} = vm.runInNewContext(source+"\n({Conversation, ReadingMarks})");
  const mark={index:300,id:"answer"};
  m.tab={marks:[mark]};
  c.session={id:"test"};
  c.messageNode=()=>null;
  c.setNavigating=value=>c.navigating=value;
  c.fetch=async()=>{m.tab.marks.pop();return {id:"test",messages:[{id:"answer"}]};};
  await c.jumpToMark(mark);
  assert.equal(c.page,null);
  assert.equal(c.navigating,false);
});

test("bookmark numbers restart only after the last mark in that tab is removed", () => {
  const node = () => ({
    children: [], append(...items) { this.children.push(...items); },
    replaceChildren() { this.children = []; }, remove() {}, setAttribute() {}
  });
  const rect = () => ({top:0, height:200});
  const article = {dataset:{message:"answer"}, querySelectorAll:()=>[], getBoundingClientRect:rect};
  const {Conversation:c, ReadingMarks:m} = vm.runInNewContext(source+"\n({Conversation, ReadingMarks})", {
    $:()=>({getBoundingClientRect:rect, clientHeight:200}), element:node, uiText:s=>s,
    button:(_,css,click,glyph)=>({...node(),click,glyph})
  });
  c.firstChildBelow = () => article;
  m.strip = node();
  const a = {}, b = {};
  m.select(a);
  m.add();
  m.add();
  m.strip.children[0].children[1].click();
  m.add();
  assert.equal(m.tab.marks[0].number, 2);
  assert.equal(m.tab.marks[1].number, 3);
  m.select(b);
  m.add();
  m.select(a);
  m.tab.next = 99;
  m.add();
  m.add();
  assert.equal(m.strip.children[2].children[0].glyph, "mark");
  assert.equal(m.strip.children[3].children[0].glyph, null);
  for (const row of m.strip.children) row.children[1].click();
  assert.equal(m.strip.hidden, true);
  m.add();
  assert.equal(m.tab.marks[0].number, 1);
  m.select(b);
  m.add();
  assert.equal(m.tab.marks[1].number, 2);
});
