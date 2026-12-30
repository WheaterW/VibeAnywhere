const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");

const source = ["pdf-reader.js", "preview.js"].map(name => readFileSync(join(__dirname, "../static", name), "utf8")).join("\n");
const origin = "http://127.0.0.1:18765";

function preview(globals = {}) {
  return vm.runInNewContext(source + "\n({FilePreview, PreviewTabs, bindPreviewSelection, bindPreviewScale, localFileLink, collectMarkdownAnchors, jumpMarkdown, markdownImageSource, readReportSource})", {
    URL, URLSearchParams, location: new URL(origin), clearTimeout,
    ...globals,
    window: {marked: {Marked: class { use() {} }}, focus() {}, ...globals.window},
  });
}

test("Markdown images resolve against the document and filter unsafe URLs", () => {
  const {markdownImageSource} = preview();
  const context = {host: "local", cwd: "/notes/week"};
  const relative = new URL(markdownImageSource("../figures/结果%20图.svg", context), origin);
  assert.equal(relative.pathname, "/api/file-image");
  assert.equal(relative.searchParams.get("path"), "../figures/结果 图.svg");
  assert.equal(relative.searchParams.get("cwd"), context.cwd);
  assert.equal(markdownImageSource("https://example.org/chart.webp", context), "https://example.org/chart.webp");
  for (const raw of ["javascript:alert(1)", "https://user:token@example.org/a.png", "file://host/a.png",
    "data:image/svg+xml,%3Csvg%3E", "//example.org/a.png"]) {
    assert.equal(markdownImageSource(raw, context), null);
  }
});

test("named Markdown anchors resolve within the target document", () => {
  const {localFileLink, collectMarkdownAnchors, jumpMarkdown} = preview();
  const file = localFileLink("docs/design/弹性可靠推理总体设计.md#inputs");
  assert.equal(file.path, "docs/design/弹性可靠推理总体设计.md");

  function marker(attributes) {
    const props = new Map(Object.entries(attributes));
    return {
      tagName: "A", classList: {add() {}},
      getAttribute: key => props.get(key) ?? null,
      removeAttribute: key => props.delete(key),
      scrollIntoView() { this.visits = (this.visits || 0) + 1; },
    };
  }
  const explicit = marker({id: "inputs"});
  const legacy = marker({name: "旧书签"});
  const other = marker({id: "inputs"});
  const document = () => ({dataset: {}, querySelector: () => null, querySelectorAll: () => []});
  const first = document(), second = document();
  collectMarkdownAnchors(first, {querySelectorAll: () => [explicit, legacy]});
  collectMarkdownAnchors(second, {querySelectorAll: () => [other]});
  jumpMarkdown(first, file.fragment);
  jumpMarkdown(first, encodeURIComponent("旧书签"));
  assert.equal(explicit.visits, 1);
  assert.equal(legacy.visits, 1);
  assert.equal(other.visits, undefined);
  assert.equal(explicit.getAttribute("id"), null);
  assert.equal(legacy.getAttribute("name"), null);
  jumpMarkdown(second, file.fragment);
  assert.equal(other.visits, 1);
});

test("Markdown file links and in-page fragments locate their one-based source line", () => {
  const {localFileLink, jumpMarkdown} = preview();
  const target = localFileLink("file:///root/夜间实验明细.md#L159");
  assert.equal(target.path, "/root/夜间实验明细.md");
  assert.equal(target.line, 159);

  function block(start, span) {
    const classes = new Set(["markdown-source-block"]);
    return {
      dataset: {sourceLine: start, sourceSpan: span},
      classList: {add: name => classes.add(name), remove: name => classes.delete(name),
        contains: name => classes.has(name)},
      scrollIntoView() { this.visits = (this.visits || 0) + 1; },
    };
  }

  const first = block(0, 1), preceding = block(156, 2), section = block(158, 1), last = block(160, 3);
  const heading = {textContent: "第六节", scrollIntoView() { this.focused = true; }};
  const container = {dataset: {sourceLines: 163}, children: [first, preceding, section, last],
    querySelector: name => container.children.find(item => item.classList.contains(name.slice(1))),
    querySelectorAll: () => [heading]};
  jumpMarkdown(container, target.fragment);
  assert.equal(section.visits, 1);
  assert.equal(preceding.visits, undefined);
  assert.equal(container.querySelector(".markdown-line-target"), section);
  jumpMarkdown(container, "L160"); // Empty source line before the last visible block.
  assert.equal(container.querySelector(".markdown-line-target"), last);
  jumpMarkdown(container, "L164");
  assert.equal(last.visits, 1);
  jumpMarkdown(container, encodeURIComponent("第六节"));
  assert.equal(heading.focused, true);
  assert.equal(container.querySelector(".markdown-line-target"), undefined);
});

test("pop-out waits for the matching window and returns its current file and reading position", () => {
  const {FilePreview: previewWindow} = preview({MarkdownEditor: {allowLeave: () => true}});
  const messages = [];
  const popup = {postMessage: (data, targetOrigin) => messages.push({data, targetOrigin})};
  const sent = {target: {path: "/draft.md"}, host: "local", position: {top: 80}};
  const returned = {target: {path: "/draft.md"}, host: "local", position: {top: 460}};
  previewWindow.current = {};
  previewWindow.popup = {window: popup, current: previewWindow.current};
  previewWindow.windowState = () => sent;
  let mainClosed = false;
  previewWindow.close = () => { mainClosed = true; };
  let reopened;
  previewWindow.open = (target, context, link, state) => { reopened = state; };

  previewWindow.previewMessage({source: popup, origin: "https://example.org", data: {preview: "ready"}});
  assert.equal(mainClosed, false);
  previewWindow.previewMessage({source: popup, origin, data: {preview: "ready"}});
  assert.equal(mainClosed, true);
  assert.equal(messages[0].targetOrigin, origin);
  assert.equal(messages[0].data.state, sent);

  previewWindow.previewMessage({source: popup, origin, data: {preview: "dock", state: returned}});
  assert.equal(reopened, returned);
  assert.equal(messages[1].data.preview, "docked");
  assert.equal(previewWindow.popup, null);
});

test("image preview loads bytes through the authenticated image endpoint and handles failures", () => {
  const nodes = {"file-body": {replaceChildren(node) { this.child = node; }, scrollTop: 0, scrollLeft: 0}};
  const created = [];
  const element = (tag, css, text) => {
    const node = {tagName: tag.toUpperCase(), className: css || "", textContent: text ?? "",
      children: [], listeners: {}, isConnected: true,
      setAttribute(key, value) { this[key] = value; },
      addEventListener(name, listener) { (this.listeners[name] ||= []).push(listener); },
      append(...items) { this.children.push(...items); }};
    created.push(node);
    return node;
  };
  const {FilePreview} = preview({document: {}, $: id => nodes[id] ??= {setAttribute() {}, classList: {remove() {}}}, element, ResizeObserver: class { observe() {} disconnect() {} }});
  const current = FilePreview.current = {kind: "image", host: "local", cwd: "/tmp",
    path: "/tmp/图表.png", revision: "rev1"};
  let status = null;
  FilePreview.downloadStatus = (text, error) => { status = {text, error}; };
  FilePreview.showImage(current);
  const [stage, image] = created;
  assert.equal(stage.className, "preview-image-stage");
  assert.equal(nodes["file-body"].child, stage);
  assert.equal(image.className, "preview-image-file");
  assert.equal(image.alt, "图表.png");
  assert.equal(image.decoding, "async");
  assert.equal(image.referrerPolicy, "no-referrer");
  const src = new URL(image.src, origin);
  assert.equal(src.pathname, "/api/file-image");
  assert.equal(src.searchParams.get("host"), "local");
  assert.equal(src.searchParams.get("path"), "/tmp/图表.png");
  assert.equal(src.searchParams.get("cwd"), "/tmp");
  assert.equal(src.searchParams.get("v"), "rev1");
  Object.assign(stage, {clientWidth: 320, clientHeight: 240, setPointerCapture() {},
    getBoundingClientRect() { return {width: 320, height: 240, left: 0, top: 0}; }});
  image.style = {};
  image.naturalWidth = 640;
  image.naturalHeight = 360;
  image.listeners.load[0]();
  assert.equal(status.text, "640 × 360");
  assert.match(image.style.transform, /scale\(0.5\)/);
  const touch = (pointerId, clientX) => ({pointerId, clientX, clientY: 120, button: 0});
  stage.listeners.pointerdown[0](touch(1, 80));
  stage.listeners.pointerdown[0](touch(2, 240));
  stage.listeners.pointermove[0](touch(2, 320));
  assert.match(image.style.transform, /scale\(0.75\)/);
  stage.listeners.pointercancel[0](touch(1, 80));
  stage.listeners.dblclick[0](touch(2, 240));
  assert.match(image.style.transform, /scale\(0.5\)/);
  const viewer = FilePreview.imageViewer;
  viewer.fit("height");
  assert.equal(viewer.scale, 240/360);
  viewer.fit("width");
  assert.equal(viewer.scale, .5);
  viewer.zoomFromCenter(3.5);
  viewer.resize();
  assert.equal(viewer.scale, 1.75);
  assert.equal(nodes["preview-scale"].value, "175%");
  FilePreview.closePdf();
  assert.equal(FilePreview.imageObserver, null);
  image.listeners.error[0]();
  assert.equal(status.error, true);
  assert.match(nodes["file-body"].child.textContent, /图片无法显示/);
});

test("image file preview kind avoids the text renderer", async () => {
  const {FilePreview} = preview({
    api: async () => ({kind: "image", path: "/tmp/chart.png", revision: "r1", size: 12}),
    $: () => ({}),
  });
  const current = FilePreview.current = {target: {path: "chart.png"}, host: "local", cwd: "/tmp"};
  let shown = null;
  FilePreview.isCurrent = () => true;
  FilePreview.setLoading = () => {};
  FilePreview.updateHeading = () => {};
  FilePreview.closePdf = () => {};
  FilePreview.showImage = value => { shown = value; };
  await FilePreview.read(current);
  assert.equal(current.kind, "image");
  assert.equal(current.path, "/tmp/chart.png");
  assert.equal(current.revision, "r1");
  assert.equal(current.text, undefined);
  assert.equal(shown, current);
});

test("streamed HTML checks the file revision, length, encoding and request lifetime", async () => {
  const path = "/报告 + 1.htm";
  const signal = new AbortController().signal;
  let bytes = Buffer.from("\ufeff<h1>报告</h1>");
  const {readReportSource} = preview({TextDecoder, fetch: async (url, options) => {
    const target = new URL(url, origin);
    assert.equal(target.origin + target.pathname, origin + "/api/file-download");
    assert.equal(target.searchParams.get("path"), path);
    assert.equal(target.searchParams.get("host"), "local");
    assert.equal(options.redirect, "error");
    assert.equal(options.signal, signal);
    return new Response(bytes, {headers: {"Content-Length": String(bytes.length), ETag: '"rev1"'}});
  }});
  const read = fields => readReportSource({path, revision: "rev1", size: bytes.length, ...fields}, "local", signal);
  assert.equal(await read(), "<h1>报告</h1>");
  await assert.rejects(read({revision: "rev2"}), /刷新/);
  await assert.rejects(read({size: 42}), /刷新/);
  for (bytes of [Buffer.from([255]), Buffer.from([0])]) assert.equal(await read(), null);
});

test("oversized HTML offers explicit native browser handoff only for HTML and only on click", () => {
  let button;
  const paths = [];
  const {FilePreview} = preview({
    window: {webkit: {messageHandlers: {browserHTMLFile: {postMessage: path => paths.push(path)}}}},
    element: () => ({addEventListener(name, fn) { this[name] = fn; }}),
    $: () => ({append(node) { button = node; }}),
  });
  FilePreview.message = () => {};
  FilePreview.unavailable({path: "/bad.js", message: "", large_html: true});
  FilePreview.unavailable({path: "/invalid.htm", message: ""});
  assert.equal(button, undefined);
  FilePreview.unavailable({path: "/报告 + 1.HTML", message: "", large_html: true});
  assert.deepEqual(paths, []);
  button.click();
  assert.deepEqual(paths, ["/报告 + 1.HTML"]);
});

test("HTML preview uses an opaque scriptless frame and can switch to the original source", () => {
  const nodes = {};
  const attrs = {};
  const body = {
    classList: {toggle: (name, value) => { body[name] = value; }},
    replaceChildren: node => { body.frame = node; },
  };
  nodes["file-body"] = body;
  const {FilePreview} = preview({
    $: id => nodes[id] ??= {setAttribute(key, value) { this[key] = value; }},
    document: {createElement(tag) {
      assert.equal(tag, "iframe");
      return {setAttribute(key, value) { attrs[key] = value; }};
    }},
  });
  const current = FilePreview.current = {kind: "html", target: {line: 8},
    htmlText: "<script>unsafe()</script>", pageHtml: {markup: "<p>safe</p>", missing: 1}};
  FilePreview.showHtml(false);
  assert.equal(attrs.sandbox, "");
  assert.equal(body.frame.referrerPolicy, "no-referrer");
  assert.equal(body.frame.srcdoc, current.pageHtml.markup);
  assert.equal(body["html-page"], true);
  assert.match(nodes["html-note"].textContent, /1 项资源未加载/);
  const source = [];
  FilePreview.showText = (...args) => source.push(args);
  FilePreview.showHtml(true);
  assert.equal(body["html-page"], false);
  assert.equal(nodes["html-source"]["aria-pressed"], "true");
  current.pageHtml = null;
  FilePreview.showHtml(false);
  assert.equal(nodes["html-preview"].disabled, true);
  assert.deepEqual(source, [[current.htmlText, 8], [current.htmlText, 8]]);
  FilePreview.current = {kind: "markdown"};
  FilePreview.htmlControls();
  assert.equal(nodes["html-toolbar"].hidden, true);
});

test("dynamic HTML requires an explicit native viewer and drops superseded requests", async () => {
  const nodes = {"file-dialog": {open: true}, "html-run": {}, "html-note": {}, "file-action-status": {}};
  const calls = [];
  const head = {prepend(meta) { this.policy = meta.content; }};
  const root = {
    innerHTML: "",
    get outerHTML() { return this.innerHTML; },
    querySelectorAll() { return []; },
    querySelector() { return head; },
  };
  const globals = {
    $: id => nodes[id], Blob, AbortController,
    document: {implementation: {createHTMLDocument() {
      return {documentElement: root, createElement: () => ({})};
    }}},
  };
  const current = {kind: "html", host: "local", path: "/a/report.html", htmlText: "<script>chart()</script>"};
  for (const window of [
    {webkit: {messageHandlers: {interactiveHTML: {postMessage: html => calls.push(html)}}}},
    {workspaceNative: {interactiveHTML: html => calls.push(html)}},
  ]) {
    const {FilePreview} = preview({...globals, window});
    FilePreview.current = {...current};
    FilePreview.htmlControls = () => { nodes["html-run"].disabled = false; };
    await FilePreview.runHtml();
    assert.match(head.policy, /default-src 'none'/);
    assert.match(head.policy, /script-src 'unsafe-inline' data:/);
    assert.equal(calls.pop(), "<!doctype html>" + current.htmlText);
    const superseded = FilePreview.runHtml();
    FilePreview.request++;
    await superseded;
    assert.equal(calls.length, 0);
    nodes["html-run"].disabled = false;
  }
  const {FilePreview} = preview(globals);
  FilePreview.current = current;
  await FilePreview.runHtml();
  assert.match(nodes["file-action-status"].textContent, /更新 Mac 或 Android/);
});

test("preview shortcuts target the frontmost document and release workspace zoom on close", () => {
  const nodes = {"file-dialog": {open: false,classList:{contains:()=>false}}, "diagram-dialog": {open: false}, "input-dialog": {open:false}};
  const {FilePreview} = preview({$: id => nodes[id]});
  const changes = [];
  FilePreview.pdf = {zoom: 1, scale(value) {changes.push(value); this.zoom = value;}};
  assert.equal(FilePreview.zoom(1),false);
  nodes["file-dialog"].open=true;
  for(const step of [1,1,-1,0]) assert.equal(FilePreview.zoom(step),true);
  assert.deepEqual(changes,[1.25,1.5,1.25,1]);
  nodes["input-dialog"].open=true;
  assert.equal(FilePreview.zoom(-1),false);
  nodes["input-dialog"].open=false;
  FilePreview.pdf=null;
  FilePreview.imageViewer={graph:{},fit(){changes.push("fit");},zoomFromCenter(n){changes.push(n);}};
  for(const step of [1,-1,0]) assert.equal(FilePreview.zoom(step),true);
  assert.deepEqual(changes.slice(-3),[1.35,1/1.35,"fit"]);
  FilePreview.imageViewer=null;
  assert.equal(FilePreview.zoom(1),false);
});

test("mobile HTML opens only the selected document via the available native bridge", () => {
  for (const android of [true,false]) {
    const calls=[], listeners={}, nodes={};
    const send=s=>calls.push(s);
    const bridge=android?{workspaceNative:{browserHTML:send}}:{webkit:{messageHandlers:{browserHTML:{postMessage:send}}}};
    const {FilePreview}=preview({
      document:{body:{classList:{toggle(){}}}},clientParams:new URLSearchParams(), nativeClient:true,
      MarkdownEditor:{init(){}},window:{...bridge,addEventListener(){}},
      $: id => nodes[id]??={addEventListener(type,callback){listeners[id+type]=callback;}},
    });
    FilePreview.init();
    assert.equal(nodes["html-browser"].hidden,false);
    FilePreview.current={kind:"html",host:"server",path:"/private/report.html",htmlText:"<p>报告</p>"};
    listeners["html-browserclick"]();
    FilePreview.current={kind:"markdown"};
    listeners["html-browserclick"]();
    assert.deepEqual(calls,["<p>报告</p>"]);
  }
});

test("preview percentage commits once on Enter or blur, Escape and invalid input preserve zoom", () => {
  const {bindPreviewScale} = preview();
  const calls = [], events = {};
  let zoom = 1.75;
  const field = {value: "175%", select() {}, blur: () => events.blur(),
    addEventListener(name, fn) { events[name] = fn; }};
  bindPreviewScale(field, () => zoom, value => calls.push(zoom = value));
  const edit = (value, key) => {
    events.focus();
    field.value = value;
    if (key) events.keydown({key, stopPropagation() {}, preventDefault() {}});
    else field.blur();
  };
  edit("125%", "Escape");
  edit("");
  edit("175%");
  assert.equal(field.value, "175%");
  edit("150", "Enter");
  edit("210％");
  assert.deepEqual(calls, [1.5, 2.1]);
  assert.equal(field.value, "210%");
});

test("preview Select All is scoped to the current file and respects editors and chat focus", () => {
  const body = {matches: () => false};
  const content = body.firstElementChild = {matches: () => true, contains: node => node === content};
  const dialog = {open: true, contains: node => node === body};
  const document = {activeElement: body, body: {matches: () => false}};
  const selected = [];
  const selection = {selectAllChildren: node => selected.push(node)};
  const {FilePreview} = preview({document, window: {getSelection: () => selection},
    $: id => id === "file-body" ? body : dialog});
  assert.ok(FilePreview.selectContents());
  document.activeElement = {matches: () => false};
  assert.equal(FilePreview.selectContents(), false);
  document.activeElement = document.body;
  selection.anchorNode = content;
  assert.ok(FilePreview.selectContents());
  document.activeElement = body;
  body.matches = () => true;
  assert.equal(FilePreview.selectContents(), false);
  body.matches = () => false;
  dialog.open = false;
  assert.equal(FilePreview.selectContents(), false);
  assert.deepEqual(selected, [content, content]);
});

test("holding a selection at either file edge scrolls and extends until release", () => {
  const target = new EventTarget();
  const content = {matches: () => true, closest: () => null, contains: node => node === content};
  const body = Object.assign(new EventTarget(), {firstElementChild: content, scrollHeight: 900,
    scrollTop: 300, clientHeight: 240, clientWidth: 350,
    getBoundingClientRect: () => ({left: 0, top: 40, bottom: 280, height: 240})});
  let next, end;
  const selection = {anchorNode: content, extend(node, offset) { assert.equal(node, content); end = offset; }};
  const {bindPreviewSelection} = preview({AbortController, $: () => ({open: true}),
    window: {addEventListener: target.addEventListener.bind(target), getSelection: () => selection},
    requestAnimationFrame: fn => { next = fn; return 1; }, cancelAnimationFrame: () => { next = null; },
    document: {caretRangeFromPoint: (x,y) => ({startContainer: content, startOffset: y})}});
  let start;
  body.addEventListener = (_, fn) => { start = fn; };
  bindPreviewSelection(body);
  start({pointerType: "mouse", pointerId: 2, button: 0, target: content});
  const move = clientY => target.dispatchEvent(Object.assign(new Event("pointermove"), {
    pointerId: 2, buttons: 1, clientX: 100, clientY}));
  move(300);
  next(16);
  const down = body.scrollTop;
  assert.ok(down > 300);
  next(32);
  assert.ok(body.scrollTop > down);
  assert.equal(end, 278);
  move(20);
  next(48);
  next(64);
  assert.ok(body.scrollTop < down);
  assert.equal(end, 42);
  target.dispatchEvent(new Event("pointerup"));
  move(300);
  assert.equal(next, null);
});

test("file tabs use the host and path, restore independent positions, and respect explicit line links", () => {
  const {PreviewTabs: tabs, FilePreview: reader} = preview();
  const here = {host: "local", cwd: "/project"};
  const path = "/project/notes.md";
  let state = {target: {path}, ...here, position: {top: 321}};
  reader.windowState = () => state;
  tabs.activate({path: "./notes.md"}, here);
  const first = tabs.active;
  tabs.resolved({...here, path});
  tabs.activate({path}, {...here, host:"remote"});
  const second = tabs.active;
  assert.notEqual(first, second);
  state = {target: {path}, host:"remote", position:{top: 109}};
  assert.equal(tabs.activate({path}, here).position.top, 321);
  assert.equal(tabs.active, first);
  assert.equal(tabs.items.length, 2);
  assert.equal(second.state.position.top, 109);
  assert.equal(tabs.activate({path, line:20}, here), undefined);
  tabs.activate({path:"notes.md"}, {...here, cwd:"/other", preview:true});
  assert.equal(tabs.items.length, 3);
  assert.equal(tabs.active.back, first);
  tabs.remove(first);
  assert.equal(tabs.active.back, undefined);
});

test("closing the active file selects its neighbor, and never discards a dirty editor", () => {
  let editable = false;
  const {PreviewTabs: tabs, FilePreview: reader} = preview({MarkdownEditor:{allowLeave: () => editable}});
  const target = path => ({target:{path}, host:"local"});
  const a = target("/a"), b = target("/b"), c = target("/c");
  tabs.items.push(a,b,c);
  tabs.active = b;
  let selected;
  reader.open = (t,ctx) => { selected = ctx; };
  assert.equal(tabs.close(b), false);
  assert.equal(tabs.items.length, 3);
  assert.equal(selected, undefined);
  editable = true;
  assert.equal(tabs.close(b), true);
  assert.equal(selected, c);
  assert.equal(tabs.items.length, 2);
  tabs.active = c;
  tabs.close(c);
  assert.equal(selected, a);
});

test("collapsing the file panel preserves content and position without closing a tab", () => {
  const dialog = {open:true, classList:{add() {}}, close(){this.open=false;}, show(){this.open=true;}};
  const {PreviewTabs: tabs, FilePreview: reader} = preview({$:id=>id==="file-dialog"?dialog:{focus(){}}});
  const current = reader.current = {path:"/demo.md"};
  tabs.active = {path:current.path};
  tabs.items.push(tabs.active);
  tabs.render = () => {};
  reader.setFullscreen = () => {};
  reader.readingPosition = () => ({top:123});
  let position;
  reader.restorePosition = p => {position=p;};
  tabs.hide();
  assert.equal(dialog.open, false);
  assert.equal(reader.current, current);
  assert.equal(reader.isCurrent(current, reader.request), true);
  tabs.show();
  assert.equal(dialog.open, true);
  assert.equal(position.top, 123);
  assert.equal(tabs.items.length, 1);
});

test("discussion and file tabs share the strip, guard unsaved edits and restore reader state", () => {
  let editable = false, mounted = 0, restored;
  const dialog = {open:true, classList:{add(){},remove(){}},setAttribute(){},append(){}};
  const {PreviewTabs:tabs, FilePreview:reader} = preview({
    $: () => dialog, MarkdownEditor:{allowLeave:()=>editable}, document:{body:{append(){}}},
  });
  tabs.render = () => {};
  reader.current = {path:"/notes.md"};
  const saved = {target:reader.current,host:"local",position:{top:311}};
  reader.windowState = () => saved;
  reader.clearContent = () => {reader.current = null;};
  tabs.activate(saved.target,saved);
  const file = tabs.active;
  const panel = {getAttribute() {return "title";}};
  const discussion = {panel, enter(){mounted++;},leave(){mounted--;}};
  assert.equal(tabs.openPanel(discussion),false);
  assert.equal(tabs.active,file);
  editable = true;
  tabs.openPanel(discussion);
  tabs.openPanel(discussion);
  assert.equal(tabs.items.length,2);
  assert.equal(mounted,1);
  assert.equal(reader.current,null);
  assert.equal(file.state,saved);
  reader.open = (target, ctx, link, state) => {restored = tabs.activate(target,ctx,state);};
  tabs.select(file);
  assert.equal(restored.position.top,311);
  assert.equal(mounted,0);
  tabs.select(discussion);
  tabs.close(discussion);
  assert.equal(tabs.active,file);
  assert.equal(mounted,0);
  assert.equal(tabs.items.length,1);
});
