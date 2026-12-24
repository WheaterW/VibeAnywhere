const {test, afterEach} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {uiText, uiError, uiStatus, uiEntryLabel, uiLanguage, resolveLanguage} = require("../static/i18n.js");

afterEach(() => { uiLanguage.locale = "zh-CN"; });

test("follow the system unless an explicit choice overrides it", () => {
  for (const value of ["zh", "zh-CN", "zh-Hant-HK", "zh_TW"]) {
    assert.equal(resolveLanguage("system", value), "zh-CN");
    assert.equal(resolveLanguage("en", value), "en");
  }
  for (const value of ["en-US", "de", "ja-JP"]) {
    assert.equal(resolveLanguage("system", value), "en");
    assert.equal(resolveLanguage("zh-CN", value), "zh-CN");
  }
});

test("localize only known labels and diagnostics, preserving interpolated data", () => {
  const error = "服务器上找不到 示例，请确认交互式 Bash 中已定义该函数或安装了该命令";
  assert.equal(uiError(error), error);
  assert.equal(uiStatus("Connected"), "已连接");
  uiLanguage.locale = "en";
  assert.equal(uiStatus("已连接"), "Connected");
  assert.equal(uiText("待提交"), "Queued");
  assert.equal(uiText("已提交"), "Submitted");
  assert.equal(uiText("已删除 {0} 个文件，{1} 个失败 · {2}", 2, 1, "已连接{0}"), "Deleted: 2. Failed: 1 · 已连接{0}");
  assert.equal(uiEntryLabel("计划"), "Plan");
  assert.equal(uiEntryLabel("已连接"), "已连接");
  assert.match(uiError(error), /Command not found on server: 示例/);
  assert.equal(uiError("自定义 CLI 输出"), "自定义 CLI 输出");
  assert.equal(uiText("constructor"), "constructor");
});

test("bound labels can switch both ways and leave repurposed attributes intact", () => {
  const language = uiLanguage;
  const saved = {...language};
  language.labels = [];
  language.controls = [{value: ""}];
  const node = {nodeValue: "  已连接 "}, attr = {value: "已提交"};
  const old = global.document;
  try {
    global.document = {documentElement: {}};
    language.bind(node, "nodeValue");
    language.bind(attr, "value");
    language.apply("en", false);
    assert.equal(node.nodeValue, "  Connected ");
    assert.equal(attr.value, "Submitted");
    assert.equal(document.documentElement.lang, "en");
    assert.equal(language.controls[0].value, "en");
    attr.value = "自定义标题";
    language.apply("system", false);
    assert.equal(node.nodeValue, "  已连接 ");
    assert.equal(attr.value, "自定义标题");
  } finally {
    Object.assign(language, saved);
    if (old === undefined) delete global.document;
    else global.document = old;
  }
});

test("English covers the static UI and literal calls to uiText", () => {
  uiLanguage.locale = "en";
  const base = path.join(__dirname, "../static");
  const html = fs.readFileSync(path.join(base, "index.html"), "utf8");
  const labels = new Set();
  const collect = value => { if (/\p{Script=Han}/u.test(value)) labels.add(value); };
  for (const match of html.matchAll(/(?:title|aria-label|placeholder|alt)="([^"]+)"/g)) collect(match[1].trim());
  for (const match of html.matchAll(/>([^<>]+)</g)) collect(match[1].trim());
  for (const file of fs.readdirSync(base).filter(file => file.endsWith(".js") && file !== "i18n.js")) {
    const source = fs.readFileSync(path.join(base, file), "utf8");
    for (const match of source.matchAll(/uiText\(("(?:[^"\\]|\\.)*")/g)) collect(JSON.parse(match[1]));
  }
  labels.delete("简体中文");
  assert.deepEqual([...labels].filter(value => uiText(value) === value), []);
});
