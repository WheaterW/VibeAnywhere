"use strict";

const MarkdownEditor = {
  session: null,

  init() {
    $("file-edit").addEventListener("click", () => this.open());
    $("markdown-save").addEventListener("click", () => this.save());
    $("markdown-done").addEventListener("click", () => this.finish());
    $("markdown-discard").addEventListener("click", () => this.finish(true));
    const source = $("markdown-source-text");
    const body = $("file-body");
    const wrap = $("markdown-wrap");
    wrap.checked = stored("markdown-source-wrap", true) !== false;
    source.wrap = wrap.checked ? "soft" : "off";
    wrap.addEventListener("change", () => {
      if (!this.session) return;
      const line = this.workingLine();
      source.wrap = wrap.checked ? "soft" : "off";
      remember("markdown-source-wrap", wrap.checked);
      this.session.line = line;
      this.scrollSource(line);
      this.scrollPreview(line);
    });
    source.addEventListener("input", () => {
      window.workspaceStateChanged?.();
      const editor = this.session;
      if (!editor) return;
      this.buttons();
      clearTimeout(editor.timer);
      editor.timer = setTimeout(() => this.renderDraft(editor), 150);
    });
    source.addEventListener("scroll", () => this.sync(source), {passive: true});
    body.addEventListener("scroll", () => this.sync(body), {passive: true});
    $("file-dialog").addEventListener("keydown", (event) => {
      if (this.session && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        this.save();
      }
    });
  },

  markup(text) {
    const source = text.replace(/\r\n?/g, "\n");
    let offset = 0, line = 0;
    return markdown.lexer(source).map((token) => {
      const at = source.indexOf(token.raw, offset);
      const start = at < 0 ? offset : at;
      line += source.slice(offset, start).split("\n").length - 1;
      const first = line;
      offset = start + token.raw.length;
      const lines = token.raw.split("\n").length - 1;
      line += lines;
      if (token.type === "space" || token.type === "def") return "";
      const span = Math.max(1, token.raw.trimEnd().split("\n").length);
      return `<div class="markdown-source-block" data-source-line="${first}" data-source-span="${span}">${markdown.parser([token])}</div>`;
    }).join("\n");
  },

  previewLine() {
    const body = $("file-body");
    const top = body.getBoundingClientRect().top + body.clientTop;
    const blocks = Array.from(body.firstElementChild?.children || []);
    const block = blocks.find((node) => node.getBoundingClientRect().bottom > top) || blocks.at(-1);
    if (!block) return 0;
    const rect = block.getBoundingClientRect();
    const fraction = rect.height ? Math.max(0, Math.min(1, (top - rect.top) / rect.height)) : 0;
    return Number(block.dataset.sourceLine) + fraction * Number(block.dataset.sourceSpan);
  },

  scrollPreview(line) {
    const body = $("file-body");
    const blocks = Array.from(body.firstElementChild?.children || []);
    const block = blocks.findLast((node) => Number(node.dataset.sourceLine) <= line) || blocks[0];
    if (!block) return;
    const rect = block.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (line - Number(block.dataset.sourceLine)) / Number(block.dataset.sourceSpan)));
    this.scroll(body, body.scrollTop + rect.top - body.getBoundingClientRect().top - body.clientTop + fraction * rect.height);
  },

  lineHeight() {
    return parseFloat(getComputedStyle($("markdown-source-text")).lineHeight);
  },

  wrappedLayout(source) {
    const style = getComputedStyle(source);
    const width = source.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const text = source.value;
    const cached = this.session.wrappedLayout;
    if (cached?.text === text && cached.width === width && cached.font === style.font) return cached;

    const measure = $("markdown-source-measure");
    measure.style.width = width + "px";
    // A trailing empty source line still needs a measurable position.
    measure.textContent = text + "\u200b";
    const starts = [0];
    for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
    const range = document.createRange();
    range.setStart(measure.firstChild, 0);
    range.setEnd(measure.firstChild, 1);
    return this.session.wrappedLayout = {text, width, font: style.font, starts, range,
      node: measure.firstChild, firstTop: range.getBoundingClientRect().top - measure.getBoundingClientRect().top,
      lineHeight: parseFloat(style.lineHeight), offsets: [0]};
  },

  sourceLineTop(layout, line) {
    if (line === layout.starts.length) {
      return layout.node.parentElement.scrollHeight;
    }
    if (layout.offsets[line] === undefined) {
      const start = layout.starts[line];
      layout.range.setStart(layout.node, start);
      layout.range.setEnd(layout.node, start + 1);
      layout.offsets[line] = layout.range.getBoundingClientRect().top - layout.node.parentElement.getBoundingClientRect().top
        - layout.firstTop;
    }
    return layout.offsets[line];
  },

  workingLine() {
    const source = $("markdown-source-text");
    if (source.wrap === "off") return source.scrollTop / this.lineHeight();
    const layout = this.wrappedLayout(source);
    let first = 0, last = layout.starts.length;
    while (last - first > 1) {
      const middle = Math.floor((first + last) / 2);
      if (this.sourceLineTop(layout, middle) <= source.scrollTop) first = middle;
      else last = middle;
    }
    const start = this.sourceLineTop(layout, first);
    const height = Math.max(layout.lineHeight, this.sourceLineTop(layout, first + 1) - start);
    return first + Math.min(1, Math.max(0, (source.scrollTop - start) / height));
  },

  scrollSource(line) {
    const source = $("markdown-source-text");
    if (source.wrap === "off") {
      this.scroll(source, line * this.lineHeight());
      return;
    }
    const layout = this.wrappedLayout(source);
    const index = Math.min(Math.floor(line), layout.starts.length - 1);
    const start = this.sourceLineTop(layout, index);
    const height = this.sourceLineTop(layout, index + 1) - start;
    this.scroll(source, start + Math.min(1, line - index) * height);
  },

  scroll(element, top) {
    if (Math.abs(element.scrollTop - top) < .75) return;
    element.scrollTop = top;
    this.session?.synced.set(element, element.scrollTop);
  },

  sync(from) {
    const editor = this.session;
    if (!editor) return;
    const expected = editor.synced.get(from);
    editor.synced.delete(from);
    if (Math.abs(expected - from.scrollTop) < 1) return;
    const source = $("markdown-source-text");
    editor.line = from === source ? this.workingLine() : this.previewLine();
    if (from === source) this.scrollPreview(editor.line);
    else this.scrollSource(editor.line);
  },

  open() {
    const current = FilePreview.current;
    if (this.session || $("file-refresh").getAttribute("aria-busy") === "true" ||
        !current?.revision || current.kind !== "markdown") return;
    this.begin(current, current.text, this.previewLine());
  },

  begin(current, text, line) {
    this.session = {current, line, rendered: current.text, synced: new WeakMap()};
    const source = $("markdown-source-text");
    source.value = text;
    $("file-dialog").classList.add("is-editing");
    $("markdown-toolbar").hidden = false;
    $("markdown-source").hidden = false;
    $("markdown-preview-label").hidden = false;
    this.buttons();
    FilePreview.downloadStatus("");
    const start = text.split("\n", Math.floor(line) + 1).slice(0, Math.floor(line))
      .reduce((offset, part) => offset + part.length + 1, 0);
    source.setSelectionRange(start, start);
    this.scrollSource(line);
    this.scrollPreview(line);
  },

  // The unsaved text and the revision it was based on, for the workspace snapshot.
  draft() {
    if (!this.session || !this.dirty()) return null;
    const {current, line} = this.session;
    return {host: current.host, path: current.path, cwd: current.cwd, revision: current.revision,
      text: $("markdown-source-text").value, line};
  },

  restore(draft) {
    const current = FilePreview.current;
    if (this.session || !draft || !current?.revision || current.kind !== "markdown" ||
        draft.host !== current.host || draft.path !== current.path ||
        typeof draft.revision !== "string" || typeof draft.text !== "string") return false;
    const line = Math.max(0, Number(draft.line) || 0);
    const remoteRevision = current.revision;
    const conflict = draft.revision !== remoteRevision;
    // Keep the draft's base revision so a file changed off-screen still conflicts on save.
    if (conflict) current.revision = draft.revision;
    this.begin(current, draft.text, line);
    this.session.remoteRevision = remoteRevision;
    if (draft.text !== current.text) {
      this.session.line = line;
      this.renderDraft(this.session);
      this.scrollSource(line);
    }
    FilePreview.downloadStatus(conflict ? uiText("已恢复草稿；文件已在别处修改，保存前请复制草稿") : uiText("已恢复未保存的草稿"));
    return true;
  },

  layout(container) {
    if (this.session && $("file-body").firstElementChild === container) this.scrollPreview(this.session.line);
  },

  dirty() {
    return !!this.session && $("markdown-source-text").value !== this.session.current.text;
  },

  buttons() {
    const editing = !!this.session;
    const current = FilePreview.current;
    $("file-edit").hidden = FilePreview.detached || editing || current?.kind !== "markdown" || !current?.revision;
    const loading = $("file-refresh").getAttribute("aria-busy") === "true";
    $("file-refresh").disabled = editing || loading;
    $("file-edit").disabled = loading;
    $("file-popout").disabled = editing || loading || !current?.path;
    $("file-dock").disabled = loading || !current?.path;
    $("file-edit").title = uiText("编辑 Markdown");
    $("markdown-save").disabled = !this.dirty() || !!this.session?.saving;
    $("markdown-save").textContent = this.session?.saving ? uiText("保存中…") : uiText("保存");
    $("markdown-discard").hidden = !this.dirty();
    $("markdown-discard").disabled = !!this.session?.saving;
    $("markdown-done").disabled = !!this.session?.saving;
  },

  renderDraft(editor) {
    if (this.session !== editor) return;
    const line = this.workingLine();
    editor.line = line;
    editor.rendered = $("markdown-source-text").value;
    FilePreview.renderMarkdown(editor.current, editor.rendered);
    this.scrollPreview(line);
  },

  allowLeave() {
    if (!this.session) return true;
    return this.finish();
  },

  finish(discard = false) {
    const editor = this.session;
    if (!editor) return true;
    if (editor.saving || (this.dirty() && !discard)) {
      FilePreview.downloadStatus(editor.saving ? uiText("等待保存完成") : uiText("请先保存或放弃更改。"), true);
      return false;
    }
    const line = editor.line;
    if (editor.remoteRevision !== undefined) editor.current.revision = editor.remoteRevision;
    this.reset();
    if (editor.rendered !== editor.current.text) FilePreview.renderMarkdown(editor.current);
    this.scrollPreview(line);
    FilePreview.downloadStatus(discard ? uiText("已放弃未保存的更改") : "");
    $("file-edit").focus({preventScroll: true});
    return true;
  },

  reset() {
    clearTimeout(this.session?.timer);
    this.session = null;
    $("file-dialog").classList.remove("is-editing");
    for (const id of ["markdown-toolbar", "markdown-source", "markdown-preview-label"]) $(id).hidden = true;
    $("markdown-source-text").value = "";
    $("markdown-source-measure").textContent = "";
    this.buttons();
  },

  async save() {
    const editor = this.session;
    if (!editor || editor.saving || !this.dirty()) return;
    const {current} = editor;
    const text = $("markdown-source-text").value;
    const body = new Blob([text], {type: "application/octet-stream"});
    if (body.size > 2 * 1024 * 1024) {
      FilePreview.downloadStatus(uiText("Markdown 文件不能超过 2 MiB。"), true);
      return;
    }
    editor.saving = true;
    this.buttons();
    FilePreview.downloadStatus("");
    try {
      const url = "/api/file-write?" + new URLSearchParams({host: current.host, path: current.path, revision: current.revision});
      const response = await fetch(url, {method: "POST", body});
      if (!response.ok) throw new Error(uiError(await response.text()) || uiText("保存失败"));
      const result = await response.json();
      current.revision = result.revision;
      current.text = text;
      if (this.session === editor) editor.remoteRevision = result.revision;
      if (this.session === editor) FilePreview.downloadStatus(uiText("已保存"));
    } catch (error) {
      if (this.session === editor) FilePreview.downloadStatus(error.message, true);
    } finally {
      editor.saving = false;
      if (this.session === editor) this.buttons();
    }
  },
};
