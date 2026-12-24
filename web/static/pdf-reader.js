"use strict";

// Keep only the visible paper and its neighbours decoded. Page geometry is
// independent of image loading, so a slow page never blanks the whole reader.
class PdfReader {
  static pages = new Map();
  static cacheBytes = 0;

  static cacheKey(file, page, detail) {
    if (file.revision) return JSON.stringify([file.host, file.path, file.revision, page, detail]);
  }

  static cachedPage(key) {
    const data = this.pages.get(key);
    if (data) {
      this.pages.delete(key);
      this.pages.set(key, data);
    }
    return data;
  }

  static cachePage(key, data) {
    const limit = 48 * 1024 ** 2;
    if (!key || !data || data.length > limit) return;
    this.cacheBytes -= this.pages.get(key)?.length || 0;
    this.pages.delete(key);
    this.pages.set(key, data);
    this.cacheBytes += data.length;
    while (this.cacheBytes > limit || this.pages.size > 96) {
      const [oldest, image] = this.pages.entries().next().value;
      this.pages.delete(oldest);
      this.cacheBytes -= image.length;
    }
  }

  static async image(data, page) {
    const image = element("img", "preview-pdf");
    image.alt = uiText("PDF 第 ") + page + uiText(" 页");
    image.draggable = false;
    image.src = "data:image/png;base64," + data;
    await image.decode();
    return image;
  }

  constructor(current, image, position) {
    this.file = current;
    this.count = current.pages;
    this.body = $("file-body");
    this.track = element("div", "pdf-track");
    this.ratio = image.naturalHeight / image.naturalWidth;
    this.ratios = new Map();
    this.sheets = new Map();
    // Store the cumulative height in page-width units. Pinching then only
    // resizes the mounted pages, even for a very long document.
    this.heights = new Float64Array(this.count + 2);
    for (let n = 2; n < this.heights.length; n++) this.heights[n] = (n - 1) * this.ratio;
    this.requests = 0;
    this.pendingPages = new Map();
    this.abort = new AbortController();
    this.horizontal = stored("pdf-horizontal", false) === true;
    this.zoom = position?.zoom ?? (displaySizes.pdf || 100) / 100;
    this.body.classList.add("pdf-reader");
    this.body.replaceChildren(this.track);
    const first = this.sheet(current.page);
    first.paper.replaceChildren(image);
    first.ready = true;
    this.layout(position || {page: current.page});
    this.controls();
    this.observe = new ResizeObserver(() => {
      if (this.width !== this.body.clientWidth || this.height !== this.body.clientHeight) {
        this.layout(this.anchor());
      }
    });
    this.observe.observe(this.body);
  }

  destroy() {
    this.abort.abort();
    this.observe.disconnect();
    clearTimeout(this.detailTimer);
    cancelAnimationFrame(this.frame);
    this.body.classList.remove("pdf-reader", "pdf-horizontal");
    this.track.remove();
    this.sheets.clear();
  }

  on(node, event, listener, passive = false) {
    node.addEventListener(event, listener, {signal: this.abort.signal, passive});
  }

  controls() {
    this.on(this.body, "scroll", () => {
      if (this.frame) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = null;
        this.update();
      });
    }, true);
    const mode = $("pdf-mode");
    mode.value = this.horizontal ? "horizontal" : "vertical";
    this.on(mode, "change", () => {
      const pos = this.anchor();
      this.horizontal = mode.value === "horizontal";
      remember("pdf-horizontal", this.horizontal);
      this.layout(pos);
    });
    const input = $("file-page-number");
    $("pdf-total").textContent = "/ " + this.count;
    this.on(input, "focus", () => input.select());
    this.on(input, "keydown", event => {
      if (event.key === "Enter") input.blur();
      if (event.key === "Escape") {
        event.stopPropagation();
        input.value = this.file.page;
        input.blur();
      }
    });
    this.on(input, "change", () => {
      if (/^\d+$/.test(input.value)) this.go(Number(input.value));
      input.value = this.file.page;
    });
    this.on($("file-prev"), "click", () => this.go(this.file.page - 1));
    this.on($("file-next"), "click", () => this.go(this.file.page + 1));
    this.on($("pdf-minus"), "click", () => this.scale(this.zoom - .25));
    this.on($("pdf-plus"), "click", () => this.scale(this.zoom + .25));
    this.on($("pdf-scale"), "click", () => this.scale(1));
    this.on($("file-dialog"), "keydown", event => {
      if (event.target.matches("input,select") || event.ctrlKey || event.metaKey || event.altKey) return;
      switch (event.key) {
        case "ArrowLeft": case "PageUp": this.go(this.file.page - 1); break;
        case "ArrowRight": case "PageDown": this.go(this.file.page + 1); break;
        case "+": case "=": this.scale(this.zoom + .25); break;
        case "-": this.scale(this.zoom - .25); break;
        case "0": this.scale(1); break;
        default: return;
      }
      event.preventDefault();
    });
    this.on(this.body, "wheel", event => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const {x, y} = this.point(event);
      this.scale(this.zoom * Math.exp(-event.deltaY * .003), this.anchor(x, y), x, y);
    });
    this.on(this.body, "dblclick", event => {
      if (event.target.closest("button")) return;
      const {x, y} = this.point(event);
      this.scale(this.zoom > 1.01 ? 1 : 2, this.anchor(x, y), x, y);
    });

    // Leave one-finger motion and momentum to the native scroll containers.
    const fingers = touches => {
      const a = this.point(touches[0]), b = this.point(touches[1]);
      return {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))};
    };
    let pinch;
    this.on(this.body, "touchstart", event => {
      if (event.touches.length !== 2) return;
      if (event.cancelable) event.preventDefault();
      const {x, y, distance} = fingers(event.touches);
      pinch = {anchor: this.anchor(x, y), distance, zoom: this.zoom};
    });
    this.on(this.body, "touchmove", event => {
      if (!pinch || event.touches.length !== 2) return;
      if (event.cancelable) event.preventDefault();
      const {x, y, distance} = fingers(event.touches);
      this.scale(pinch.zoom * distance / pinch.distance, pinch.anchor, x, y);
    });
    for (const name of ["touchend", "touchcancel"]) this.on(this.body, name, () => { pinch = null; }, true);
  }

  point(event) {
    const rect = this.body.getBoundingClientRect();
    return {x: event.clientX - rect.left, y: event.clientY - rect.top};
  }

  scale(value, pos = this.anchor(), x, y) {
    this.zoom = Math.min(4, Math.max(.5, Math.round(value * 100) / 100));
    this.layout(pos, x, y);
  }

  go(page) {
    page = Math.max(1, Math.min(this.count, page));
    this.layout({page});
  }

  pageAt(y) {
    let lo = 1, hi = this.count;
    while (lo < hi) {
      const middle = Math.ceil((lo + hi) / 2);
      if (this.pageTop(middle) <= y) lo = middle;
      else hi = middle - 1;
    }
    return lo;
  }

  visiblePage(y = this.height / 2) {
    if (!this.horizontal) return this.pageAt(this.body.scrollTop + y);
    return Math.min(this.count, Math.max(1, Math.round(this.body.scrollLeft / this.width) + 1));
  }

  // Express the focal point as a fraction of one sheet, never of the whole
  // document. This also handles rotations and PDFs with mixed page sizes.
  anchor(x = this.width / 2, y = this.height / 2) {
    const page = this.visiblePage(y);
    const scroller = this.horizontal ? this.sheets.get(page)?.node : this.body;
    const height = this.pageHeight(page);
    const top = this.horizontal ? Math.max(0, (this.height - height) / 2) : this.pageTop(page);
    return {page, zoom: this.zoom,
      x: (x + (scroller?.scrollLeft || 0) - Math.max(0, (this.width - this.paperWidth) / 2)) / this.paperWidth,
      y: (y + (scroller?.scrollTop || 0) - top) / height};
  }

  pageHeight(page) {
    return Math.round(this.paperWidth * (this.ratios.get(page) || this.ratio));
  }

  pageTop(page) {
    return this.inset + Math.round(this.paperWidth * this.heights[page]) + 10 * (page - 1);
  }

  layout(pos, x, y) {
    const body = this.body;
    const page = pos.page;
    body.classList.toggle("pdf-horizontal", this.horizontal);
    this.width = Math.max(1, body.clientWidth);
    this.height = Math.max(1, body.clientHeight);
    const limit = $("file-dialog").classList.contains("is-fullscreen") ? 1152 : 832;
    this.paperWidth = Math.round(Math.min(this.width, limit) * this.zoom);
    if (this.horizontal) {
      this.track.style.width = this.width * this.count + "px";
      this.track.style.height = "100%";
    } else {
      this.inset = Math.max(0, (this.height - this.pageHeight(1)) / 2);
      const bottom = Math.max(0, (this.height - this.pageHeight(this.count)) / 2);
      this.track.style.width = this.paperWidth + "px";
      this.track.style.height = this.pageTop(this.count + 1) - 10 + bottom + "px";
    }
    this.sheet(page);
    for (const sheet of this.sheets.values()) this.place(sheet);
    if (this.horizontal) body.scrollLeft = (page - 1) * this.width;
    const scroller = this.horizontal ? this.sheets.get(page).node : body;
    const height = this.pageHeight(page);
    const top = this.horizontal ? 0 : this.pageTop(page);
    scroller.scrollLeft = (pos.x ?? .5) * this.paperWidth - (x ?? this.width / 2);
    scroller.scrollTop = pos.y == null ? top - Math.max(0, (this.height - height) / 2)
      : top + pos.y * height - (y ?? this.height / 2);
    $("pdf-scale").textContent = Math.round(this.zoom * 100) + "%";
    $("pdf-minus").disabled = this.zoom <= .5;
    $("pdf-plus").disabled = this.zoom >= 4;
    this.update();
  }

  place({page, node, paper}) {
    const height = this.pageHeight(page);
    Object.assign(node.style, {
      left: (this.horizontal ? (page - 1) * this.width : 0) + "px",
      top: (this.horizontal ? 0 : this.pageTop(page)) + "px",
      width: this.horizontal ? this.width + "px" : "100%",
      height: (this.horizontal ? this.height : height) + "px",
    });
    paper.style.width = this.paperWidth + "px";
    paper.style.height = height + "px";
  }

  sheet(page) {
    if (this.sheets.has(page)) return this.sheets.get(page);
    const node = element("div", "pdf-sheet");
    node.dataset.page = page;
    const paper = element("div", "pdf-paper", uiText("第 ") + page + uiText(" 页 · 加载中…"));
    node.append(paper);
    const sheet = {page, node, paper};
    this.sheets.set(page, sheet);
    this.track.append(node);
    return sheet;
  }

  update() {
    const page = this.visiblePage();
    const changed = page !== this.file.page;
    this.file.page = page;
    const input = $("file-page-number");
    if (input !== document.activeElement) input.value = page;
    $("file-prev").disabled = page === 1;
    $("file-next").disabled = page === this.count;
    const start = Math.max(1, page - 4, this.visiblePage(0) - 1);
    const stop = Math.min(this.count, page + 4, this.visiblePage(this.height) + 1);
    for (const [n, sheet] of this.sheets) {
      if (n >= start && n <= stop) continue;
      this.sheets.delete(n);
      sheet.node.remove();
    }
    for (let n = start; n <= stop; n++) {
      if (!this.sheets.has(n)) this.place(this.sheet(n));
    }
    if (changed || this.detailZoom !== this.zoom) {
      this.detailZoom = this.zoom;
      this.detailPage = null;
      clearTimeout(this.detailTimer);
      if (this.zoom > 1.1) this.detailTimer = setTimeout(() => {
        this.detailPage = page;
        this.pump();
      }, 220);
    }
    this.pump();
  }

  pump() {
    if (this.abort.signal.aborted) return;
    const priority = sheet => Math.abs(sheet.page - this.file.page);
    const order = [...this.sheets.values()].sort((a, b) => priority(a) - priority(b));
    for (const sheet of order) {
      if (this.requests >= 2) break;
      const detail = sheet.ready && sheet.page === this.detailPage && !sheet.detailed;
      if (!sheet.loading && !sheet.failed && (!sheet.ready || detail)) this.load(sheet, detail);
    }
  }

  async pageData(page, detail) {
    const {path, host, revision} = this.file;
    const key = PdfReader.cacheKey(this.file, page, detail);
    const cached = PdfReader.cachedPage(key);
    if (cached) return cached;
    const pendingKey = detail ? -page : page;
    if (this.pendingPages.has(pendingKey)) return this.pendingPages.get(pendingKey);
    const params = {path, page};
    if (detail) params.detail = 1;
    const request = api("/api/file-preview", {host, params, signal: this.abort.signal}).then(result => {
      if (revision && result.revision !== revision) throw new Error(uiText("PDF 文件已更新，请刷新预览"));
      PdfReader.cachePage(key, result.image);
      return result.image;
    });
    this.pendingPages.set(pendingKey, request);
    try {
      return await request;
    } finally {
      this.pendingPages.delete(pendingKey);
    }
  }

  async load(sheet, detail) {
    const {page, paper} = sheet;
    sheet.loading = true;
    this.requests++;
    try {
      const data = await this.pageData(page, detail);
      if (this.sheets.get(page) !== sheet) return;
      const image = await PdfReader.image(data, page);
      if (this.sheets.get(page) !== sheet) return;
      const ratio = image.naturalHeight / image.naturalWidth;
      const anchor = this.anchor();
      paper.replaceChildren(image);
      sheet.ready = true;
      sheet.detailed = detail;
      const change = ratio - (this.ratios.get(page) || this.ratio);
      if (Math.abs(change) > .002) {
        this.ratios.set(page, ratio);
        for (let n = page + 1; n < this.heights.length; n++) this.heights[n] += change;
        // A neighbouring landscape page does not change the snap offsets.
        // Repositioning the track here would interrupt an in-flight swipe.
        if (this.horizontal) this.place(sheet);
        else this.layout(anchor);
      }
    } catch (error) {
      if (this.sheets.get(page) !== sheet) return;
      if (sheet.ready) sheet.detailed = true; // Keep the standard page on a failed upgrade.
      else {
        sheet.failed = true;
        const retry = button(uiText("第 ") + page + uiText(" 页加载失败 · 重试"), "secondary pdf-retry", () => {
          sheet.failed = false;
          paper.textContent = uiText("正在加载…");
          this.pump();
        });
        retry.title = error.message;
        paper.replaceChildren(retry);
      }
    } finally {
      sheet.loading = false;
      this.requests--;
      this.pump();
    }
  }
}
