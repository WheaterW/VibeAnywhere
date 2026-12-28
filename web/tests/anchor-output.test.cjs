const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");

const source = readFileSync(join(__dirname, "../static/conversation.js"), "utf8");
const style = readFileSync(join(__dirname, "../static/style.css"), "utf8");

function dom(tag, css = "", text = "") {
  return {
    tagName: tag.toUpperCase(), className: css, textContent: text, children: [], dataset: {},
    attributes: new Map(), hidden: false, disabled: false, title: "", value: "", scrollTop: 0, scrollHeight: 0,
    append(...nodes) { for (const node of nodes) this.children.push(node); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    setAttribute(name, value) { this.attributes.set(name, String(value)); },
    getAttribute(name) { return this.attributes.get(name) ?? null; },
    querySelectorAll() { return []; },
    focus() {},
    close() { this.open = false; },
  };
}

function setup(api) {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, dom("div"));
    return elements.get(id);
  };
  elements.set("anchor-search", dom("input"));
  elements.set("anchor-dialog", Object.assign(dom("dialog"), {open: true}));
  const sandbox = {
    clearTimeout, setTimeout, queueMicrotask,
    $: element,
    element: (tag, css, text) => dom(tag, css, text),
    button(text, css, callback, glyph) {
      const node = dom("button", css, text);
      node.glyph = glyph;
      node.click = callback;
      return node;
    },
    document: {activeElement: null},
    date: {format: () => "12-20"},
    displayMode() {},
    notice() {},
    api: api || (async () => { throw new Error("unexpected api call"); }),
  };
  const exported = vm.runInNewContext(source
    + "\n({Conversation, anchorOutputBounds, anchorOutputMessages})", sandbox);
  return {...exported, elements};
}

test("anchor output spans the replies between this input and the next one", () => {
  const {anchorOutputBounds, anchorOutputMessages} = setup();
  const anchors = [{id: "u1", index: 0}, {id: "g1", index: 2, role: "goal"}, {id: "u2", index: 4}];
  const bounds = (anchor, total) => JSON.parse(JSON.stringify(anchorOutputBounds(anchors, anchor, total)));
  assert.deepEqual(bounds(anchors[0], 7), {start: 1, end: 2});
  assert.deepEqual(bounds(anchors[1], 7), {start: 3, end: 4});
  assert.deepEqual(bounds(anchors[2], 7), {start: 5, end: 7});
  assert.deepEqual(bounds({id: "unknown", index: 6}, 6), {start: 0, end: 0});
  const entries = [
    {role: "user", text: "输入"}, {role: "assistant", text: "回答"}, {role: "tool", text: "工具"},
    {role: "assistant", text: ""}, {role: "assistant", text: "再回答"},
  ];
  assert.deepEqual(JSON.parse(JSON.stringify(anchorOutputMessages(entries))),
    [{role: "assistant", text: "回答"}, {role: "assistant", text: "再回答"}]);
});

function fixture({pageSize = 64, favorites} = {}) {
  const page = {
    id: "s1", revision: "r1", offset: 0, end: 6, total: 6,
    messages: [
      {id: "u1", role: "user", text: "第一个输入", time: 1},
      {id: "a1", role: "assistant", text: "第一段输出", time: 2},
      {id: "t1", role: "tool", text: "工具调用", time: 3},
      {id: "a2", role: "assistant", text: "第二段输出", time: 4},
      {id: "u2", role: "user", text: "第二个输入", time: 5},
      {id: "a3", role: "assistant", text: "最后的输出", time: 6},
    ],
    anchors: [
      {id: "u1", index: 0, text: "第一个输入", time: 1},
      {id: "u2", index: 4, text: "第二个输入", time: 5},
    ],
    goals: [],
  };
  const calls = [];
  const api = async (path, {params, data} = {}) => {
    if (path === "/api/input-favorites") return favorites(data);
    calls.push({path, params: JSON.parse(JSON.stringify(params || {}))});
    const after = Number(params?.after ?? 0);
    const end = Math.min(page.total, after + pageSize);
    return {id: page.id, revision: page.revision, offset: after, end, total: page.total,
      messages: page.messages.slice(after, end), anchors: page.anchors, queued: [], goal: null, goals: [],
      pending_full: false};
  };
  const env = setup(api);
  const chat = env.Conversation;
  chat.session = {host: "local", kind: "codex", id: "s1"};
  chat.page = page;
  const jumped = [];
  chat.jump = (anchor) => { jumped.push(anchor); };
  return {...env, chat, calls, page, jumped};
}

test("the anchor dialog lists inputs oldest to newest with collapsible replies", async () => {
  const env = fixture();
  const chat = env.chat;
  chat.renderAnchors();
  const list = env.elements.get("anchor-entries");
  assert.deepEqual(list.children.map((item) => item.dataset.anchor), ["u1", "u2"]);
  const row = list.children[0].children[0];
  assert.equal(row.className, "anchor-row");
  const toggle = row.children[0];
  assert.equal(toggle.className, "anchor-toggle");
  assert.equal(toggle.glyph, "chevron");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(row.children[1].className, "anchor-entry");

  const anchor = chat.inputAnchors()[0];
  await chat.toggleAnchorOutput(anchor);
  chat.renderAnchors();
  const expanded = env.elements.get("anchor-entries").children[0];
  assert.equal(expanded.children[0].children[0].getAttribute("aria-expanded"), "true");
  const output = expanded.children[1];
  assert.equal(output.className, "anchor-output");
  // Every assistant reply between this input and the next input is its own jumpable row.
  const replies = output.children;
  assert.equal(replies.length, 2);
  assert.equal(replies[0].className, "anchor-entry anchor-reply");
  assert.equal(replies[1].className, "anchor-entry anchor-reply");
  assert.deepEqual(replies.map((node) => node.children[0].textContent), ["第一段输出", "第二段输出"]);
  assert.deepEqual(JSON.parse(JSON.stringify(replies.map((node) => node.children[1].textContent))),
    ["12-20", "12-20"]);
  replies[1].click();
  assert.equal(env.elements.get("anchor-dialog").open, false);
  assert.deepEqual(JSON.parse(JSON.stringify(env.jumped)), [{id: "a2", index: 3}]);

  await chat.toggleAnchorOutput(anchor);
  assert.equal(env.elements.get("anchor-entries").children[0].children.length, 1);
});

test("anchor output reads missing history pages from the server", async () => {
  const env = fixture({pageSize: 2});
  const chat = env.chat;
  const anchor = chat.inputAnchors()[0];
  await chat.toggleAnchorOutput(anchor);
  assert.deepEqual(env.calls.map((call) => call.path), ["/api/history", "/api/history"]);
  assert.deepEqual(env.calls.map((call) => call.params.after), [1, 3]);
  assert.deepEqual(env.calls.map((call) => call.params.kind), ["codex", "codex"]);
  const output = chat.anchorOutputs.get("u1");
  assert.equal(output.status, "ready");
  assert.deepEqual(JSON.parse(JSON.stringify(output.messages.map((message) => message.text))),
    ["第一段输出", "第二段输出"]);
  assert.deepEqual(JSON.parse(JSON.stringify(output.messages.map((message) => message.index))), [1, 3]);
});

test("the anchor dialog only scrolls its input list, not the outer dialog", () => {
  assert.match(style, /#anchor-dialog\[open\]\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*overflow:\s*hidden;/);
  assert.match(style, /\.anchor-body\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;/);
  assert.match(style, /\.anchor-entries\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;[^}]*max-height:\s*53dvh;[^}]*overflow-y:\s*auto;/);
});

test("reply-only and combined favorites survive collapse, filtering and partial removal", async () => {
  const ids = new Set(), replies = new Set();
  const {chat, elements} = fixture({favorites(change) {
    if (change) {
      const {anchor, output, action} = change;
      assert.equal(anchor, "u1");
      const set = output ? replies : ids;
      if (action.startsWith("add")) set.add(output || anchor);
      else set.delete(output || anchor);
    }
    return {favorites: [...ids], outputs: replies.size ? {u1: [...replies]} : {}, notes: {}};
  }});
  await chat.loadAnchorFavorites();
  const list = elements.get("anchor-entries"), filter = elements.get("anchor-favorites");
  const star = () => list.children[0].children[0].children[2];
  const checkStar = (input, reply) => {
    assert.equal(star().glyph, "star");
    assert.equal(Boolean(star().dataset.inputStar), input);
    assert.equal(Boolean(star().dataset.replyStar), reply);
  };
  checkStar(false, false);
  const output = index => list.children[0].children[1].children[index].children[1];
  await chat.toggleAnchorOutput(chat.inputAnchors()[0]);
  await output(1).click();
  checkStar(false, true);
  assert.equal(star().getAttribute("aria-pressed"), "false");
  assert.equal(output(1).getAttribute("aria-pressed"), "true");
  assert.equal(output(1).dataset.replyStar, "true");
  assert.equal(output(1).dataset.inputStar, undefined);
  await output(0).click();
  filter.setAttribute("aria-pressed", "true");
  await chat.toggleAnchorOutput(chat.inputAnchors()[0]);
  assert.equal(list.children.length, 1);
  checkStar(false, true);
  await star().click();
  checkStar(true, true);
  await star().click();
  checkStar(false, true);
  assert.equal(replies.size, 2);
  await chat.toggleAnchorOutput(chat.inputAnchors()[0]);
  await output(1).click();
  checkStar(false, true);
  await star().click();
  await output(0).click();
  checkStar(true, false);
  assert.equal(star().getAttribute("aria-pressed"), "true");
  await star().click();
  assert.equal(list.children[0].className, "list-message");
});

test("notes are searchable without starring, failed edits stay editable and clearing removes the note", async () => {
  let notes = {}, fail = false;
  const {chat, elements} = fixture({favorites(change) {
    if (fail) throw Error("conflict");
    if (change) {
      assert.equal(change.action, "note");
      assert.equal(change.previous, notes.u2 || "");
      notes = change.note ? {u2: change.note} : {};
    }
    return {favorites: [], outputs: {}, notes};
  }});
  await chat.loadAnchorFavorites();
  const list = elements.get("anchor-entries");
  const edit = () => list.children.at(-1).children[0].children[3].click();
  edit();
  const field = elements.get("anchor-note");
  field.value = "核对样本范围";
  chat.updateNoteAction();
  await chat.saveAnchorNote();
  elements.get("anchor-search").value = "样本";
  chat.renderAnchors();
  assert.deepEqual(list.children.map(item => item.dataset.anchor), ["u2"]);
  assert.equal(chat.anchorFavorites.ids.size, 0);
  edit();
  assert.equal(field.value, notes.u2);
  field.value = "新草稿";
  fail = true;
  chat.updateNoteAction();
  await chat.saveAnchorNote();
  assert.equal(field.value, "新草稿");
  assert.equal(field.readOnly, false);
  assert.equal(elements.get("anchor-note-save").disabled, false);
  assert.equal(elements.get("anchor-favorite-error").hidden, false);
  fail = false;
  field.value = "";
  chat.updateNoteAction();
  await chat.saveAnchorNote();
  assert.equal(list.children[0].className, "list-message");
  assert.equal(chat.anchorFavorites.notes.size, 0);
});

test("a new saved reply is available while the last turn stays expanded", async () => {
  const {chat, page} = fixture();
  await chat.toggleAnchorOutput(chat.inputAnchors()[1]);
  assert.equal(chat.anchorOutputs.get("u2").messages.length, 1);
  page.messages.push({id: "a4", role: "assistant", text: "最后更新", time: 7});
  page.end = page.total = 7;
  chat.renderAnchors();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(chat.anchorOutputs.get("u2").messages.at(-1).id, "a4");
});
