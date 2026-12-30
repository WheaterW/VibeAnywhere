const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");

const source = readFileSync(join(__dirname, "../static/pdf-reader.js"), "utf8");

function reader(api) {
  const controls = {};
  const $ = id => controls[id] ??= {setAttribute() {}, classList: {contains: () => false}};
  const context = {document: {}, $, clearTimeout, setTimeout, AbortController, DOMException, api};
  const Reader = vm.runInNewContext(source + "\nPdfReader", context);
  const view = Object.create(Reader.prototype);
  Object.assign(view, {
    count: 1000, file: {page: 1}, sheets: new Map(), zoom: 1, ratio: 1.5,
    horizontal: false, track: {style: {}}, requests: 0, abort: new AbortController(), pendingPages: new Map(),
    ratios: new Map([[3, .5]]), heights: new Float64Array(1002),
    body: {clientWidth: 360, clientHeight: 600, classList: {toggle() {}}, scrollTop: 0, scrollLeft: 0},
  });
  for (let n = 1; n <= 1001; n++) view.heights[n] = 1.5 * (n - 1) - (n > 3 ? 1 : 0);
  view.sheet = page => {
    if (!view.sheets.has(page)) {
      const node = {style: {}, remove() {}};
      view.sheets.set(page, {page, node, paper: {style: {}}, ready: true});
    }
    return view.sheets.get(page);
  };
  return view;
}

test("mixed page sizes, jump boundaries and large document window", () => {
  const view = reader();
  view.go(3);
  assert.equal(view.file.page, 3);
  assert.equal(view.pageTop(4) - view.pageTop(3), 190);
  view.go(771);
  assert.equal(view.file.page, 771);
  assert.ok(view.sheets.size <= 5);
  assert.ok(!view.sheets.has(3));
  view.go(1100);
  assert.equal(view.file.page, 1000);
  view.go(0);
  assert.equal(view.file.page, 1);
});

test("pinch, mode switch and resize preserve the page and focal point", () => {
  const view = reader();
  view.go(9);
  const point = view.anchor(165, 210);
  view.scale(2.1, point, 165, 210);
  const zoomed = view.anchor(165, 210);
  assert.ok(Math.abs(point.x - zoomed.x) < .001);
  assert.ok(Math.abs(point.y - zoomed.y) < .001);
  const center = view.anchor();
  view.horizontal = true;
  view.layout(center);
  assert.equal(view.file.page, 9);
  assert.equal(view.body.scrollLeft, 0);
  assert.deepEqual([...view.sheets.values()].filter(s => !s.node.hidden).map(s => s.page), [9]);
  const switched = view.anchor();
  view.horizontal = false;
  view.body.clientWidth = 680;
  view.layout(switched);
  assert.equal(view.file.page, 9);
  assert.ok(Math.abs(view.anchor().y - center.y) < .001);
  clearTimeout(view.detailTimer);
});

test("the visible page loads first, with standard resolution before HD", () => {
  const view = reader();
  view.go(14);
  view.detailPage = 14;
  for (const sheet of view.sheets.values()) sheet.ready = false;
  const loads = [];
  view.load = (sheet, detail) => { loads.push([sheet.page, detail]); view.requests++; };
  view.pump();
  assert.equal(loads.length, 2);
  assert.deepEqual(loads[0], [14, false]);
  view.requests = 0;
  view.sheets.get(14).ready = true;
  view.pump();
  assert.deepEqual(loads[2], [14, true]);
});

test("revisiting an unmounted page reuses its rendered data and keeps HD separate", async () => {
  const requests = [];
  const view = reader(async (_, {params}) => {
    requests.push([params.page, Boolean(params.detail)]);
    return {revision: "original", image: params.detail ? "hd" : "standard"};
  });
  Object.assign(view.file, {host: "fixture", path: "/paper.pdf", revision: "original"});
  view.go(9);
  const oldSheet = view.sheets.get(9);
  assert.deepEqual(await Promise.all([view.pageData(9, false), view.pageData(9, false)]), ["standard", "standard"]);
  assert.equal(await view.pageData(9, true), "hd");
  view.go(30);
  assert.ok(!view.sheets.has(9));
  view.go(9);
  assert.notEqual(view.sheets.get(9), oldSheet);
  assert.equal(await view.pageData(9, false), "standard");
  assert.equal(await view.pageData(9, true), "hd");
  assert.deepEqual(requests, [[9, false], [9, true]]);
  view.file.revision = "replacement";
  await assert.rejects(view.pageData(9, false), /文件已更新/);
  assert.deepEqual(requests, [[9, false], [9, true], [9, false]]);
});

test("24 horizontal pages at 175% advance one at a time, including wheel inertia", () => {
  const view = reader();
  view.horizontal = true;
  view.count = 24;
  Object.assign(view.body, {clientWidth: 1920, clientHeight: 880, getBoundingClientRect: () => ({left: 0, top: 0})});
  view.go(1);
  view.scale(1.75);
  for (const step of [1, -1]) {
    for (let i = 1; i < view.count; i++) {
      view.go(view.file.page + step);
      const expected = step > 0 ? 1 + i : 24 - i;
      assert.equal(view.file.page, expected);
      assert.equal(view.zoom, 1.75);
      assert.deepEqual([...view.sheets.values()].filter(s => !s.node.hidden).map(s => s.page), [expected]);
    }
  }
  const wheel = (timeStamp, deltaX) => view.pageWheel({timeStamp, deltaX, deltaY: 0, preventDefault() {}});
  Object.assign(view.sheet(1).node, {scrollLeft: 80, scrollWidth: 2040, clientWidth: 1920});
  wheel(10, 70);
  view.sheet(1).node.scrollLeft = 120;
  wheel(50, 66);
  assert.equal(view.file.page, 1);
  for (let i = 0; i < 20; i++) wheel(500 + i * 20, 45);
  assert.equal(view.file.page, 2);
  view.sheet(2).node.scrollLeft = 0;
  wheel(1200, -55);
  assert.equal(view.file.page, 1);
  clearTimeout(view.detailTimer);
});

test("fit follows the viewport and page aspect until manually zoomed", () => {
  const view = reader();
  view.horizontal = true;
  view.go(2);
  view.fit("width");
  assert.equal(view.paperWidth, 344);
  view.fit("height");
  assert.ok(Math.abs(view.pageHeight(2) - 584) <= 1);
  view.go(3);
  assert.equal(view.pageHeight(3), 584);
  view.body.clientHeight = 400;
  view.layout(view.anchor());
  assert.equal(view.pageHeight(3), 384);
  view.scale(1.75);
  view.body.clientHeight = 600;
  view.layout(view.anchor());
  assert.equal(view.zoom, 1.75);
  clearTimeout(view.detailTimer);
});

test("PDF jumps load the current and next page before the previous page, including HD", () => {
  for (const horizontal of [true, false]) {
    const view = reader();
    view.horizontal = horizontal;
    view.go(40);
    const requests = [];
    view.load = ({page}, detail) => { requests.push([page, detail]); view.requests++; };
    for (const sheet of view.sheets.values()) sheet.ready = false;
    view.pump();
    assert.deepEqual(requests, [[40, false], [41, false]]);
    view.requests = 0;
    view.sheet(40).ready = view.sheet(41).ready = true;
    view.detailPage = 40;
    view.pump();
    assert.deepEqual(requests.slice(2), [[40, true], [41, true]]);
    view.requests = 0;
    view.go(view.count);
    assert.ok(requests.every(([n]) => n <= view.count));
  }
});

test("PDF advance reuses the next request and a distant jump cancels stale pages", async () => {
  const pending = [];
  const view = reader((_, {params, signal}) => new Promise((resolve, reject) => {
    pending.push({params, signal, resolve});
    signal.addEventListener("abort", () => reject(signal.reason));
  }));
  view.horizontal = true;
  view.go(15);
  const next = view.pageData(16, false);
  view.go(16);
  const foreground = view.pageData(16, false);
  assert.equal(pending.length, 1);
  pending[0].resolve({image: "page16"});
  assert.deepEqual(await Promise.all([next, foreground]), ["page16", "page16"]);
  const later = view.pageData(17, false);
  view.go(80);
  assert.equal(pending[1].signal.aborted, true);
  await assert.rejects(later, {name:"AbortError"});
  assert.equal(view.pendingPages.size, 0);
});

test("PDF failed preloads retry automatically when visible", async () => {
  const view = reader(async () => {throw new Error("offline");});
  view.horizontal = true;
  view.go(7);
  const next = view.sheet(8);
  next.ready = false;
  await view.load(next, false);
  assert.equal(next.prefetchFailed, true);
  const loads = [];
  view.load = sheet => loads.push(sheet.page);
  view.go(8);
  assert.deepEqual(loads, [8]);
});
