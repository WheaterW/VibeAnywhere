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
    clearTimeout, setTimeout,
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

function fixture({pageSize = 64} = {}) {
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
  const api = async (path, {params} = {}) => {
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
