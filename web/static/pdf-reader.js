"use strict";

function displayPreviewZoom(zoom, min, max, fit) {
  const field = $("preview-scale");
  if (document.activeElement !== field) field.value = Math.round(zoom * 100) + "%";
  $("preview-minus").disabled = zoom <= min;
  $("preview-plus").disabled = zoom >= max;
  for (const axis of ["width", "height"]) $("preview-fit-" + axis).setAttribute("aria-pressed", String(fit === axis));
}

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
    this.fitMode = ["width", "height"].includes(position?.fitMode) ? position.fitMode : null;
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
    for (const pending of this.pendingPages.values()) pending.controller.abort();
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
    const jump = () => {
      if (/^\d+$/.test(input.value) && Number(input.value) !== this.file.page) this.go(Number(input.value));
      input.value = this.file.page;
    };
    this.on(input, "keydown", event => {
      if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
      event.stopPropagation();
      event.preventDefault();
      if (event.key === "Enter") jump();
      else input.value = this.file.page;
      input.blur();
    });
    this.on(input, "change", jump);
    this.on($("file-prev"), "click", () => this.go(this.file.page - 1));
    this.on($("file-next"), "click", () => this.go(this.file.page + 1));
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
      if (!event.ctrlKey && !event.metaKey) {
        if (this.horizontal) this.pageWheel(event);
        return;
      }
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
    let pinch, swipe;
    this.on(this.body, "touchstart", event => {
      swipe = this.horizontal && event.touches.length === 1 ? this.swipeStart(event.touches[0]) : null;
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
    this.on(this.body, "touchend", event => {
      if (swipe && !pinch && !event.touches.length && event.changedTouches.length) {
        const end = this.point(event.changedTouches[0]);
        const dx = swipe.x - end.x;
        if (Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(end.y - swipe.y) * 1.4) this.turn(swipe, dx);
      }
      swipe = pinch = null;
    }, true);
    this.on(this.body, "touchcancel", () => { swipe = pinch = null; }, true);
  }

  // Pan an enlarged page first. Only a new gesture starting at an edge may turn it.
  swipeStart(event) {
    const page = this.file.page, node = this.sheets.get(page).node;
    return {...this.point(event), page, prev: node.scrollLeft <= 1,
      next: node.scrollLeft + node.clientWidth >= node.scrollWidth - 1};
  }

  turn(start, dx) {
    if (this.horizontal && start.page === this.file.page && (dx > 0 ? start.next : start.prev)) {
      this.go(start.page + Math.sign(dx));
    }
  }

  pageWheel(event) {
    const now = event.timeStamp;
    if (!this.wheel || now - this.wheel.time > 200) {
      this.wheel = {...this.swipeStart(event), distance: 0, turned: false};
    }
    const wheel = this.wheel;
    wheel.time = now;
    if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    if (!wheel.turned && !(event.deltaX > 0 ? wheel.next : wheel.prev)) return;
    event.preventDefault();
    wheel.distance += event.deltaX * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.width : 1);
    if (!wheel.turned && Math.abs(wheel.distance) >= 40) {
      wheel.turned = true;
      this.turn(wheel, wheel.distance);
    }
  }

  point(event) {
    const rect = this.body.getBoundingClientRect();
    return {x: event.clientX - rect.left, y: event.clientY - rect.top};
  }

  scale(value, pos = this.anchor(), x, y) {
    this.fitMode = null;
    this.zoom = Math.min(8, Math.max(.1, Math.round(value * 100) / 100));
    this.layout(pos, x, y);
  }

  fit(axis) {
    this.fitMode = axis;
    this.layout({page: this.file.page});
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
    return this.activePage;
  }

  // Express the focal point as a fraction of one sheet, never of the whole
  // document. This also handles rotations and PDFs with mixed page sizes.
  anchor(x = this.width / 2, y = this.height / 2) {
    const page = this.visiblePage(y);
    const scroller = this.horizontal ? this.sheets.get(page)?.node : this.body;
    const height = this.pageHeight(page);
    const top = this.horizontal ? Math.max(0, (this.height - height) / 2) : this.pageTop(page);
    return {page, zoom: this.zoom, fitMode: this.fitMode,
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
    const base = Math.min(this.width, limit);
    const ratio = this.ratios.get(page) || this.ratio;
    if (this.fitMode === "width") this.zoom = Math.max(1, this.width - 16) / base;
    if (this.fitMode === "height") this.zoom = Math.max(1, Math.floor((this.height - 16) / ratio)) / base;
    this.paperWidth = Math.max(1, Math.round(base * this.zoom));
    // One viewport, one active page. Native snap offsets can jump when the
    // virtual window adds or removes neighbouring pages during a gesture.
    this.activePage = page;
    if (this.horizontal) {
      this.track.style.width = "100%";
      this.track.style.height = "100%";
    } else {
      this.inset = Math.max(0, (this.height - this.pageHeight(1)) / 2);
      const bottom = Math.max(0, (this.height - this.pageHeight(this.count)) / 2);
      this.track.style.width = this.paperWidth + "px";
      this.track.style.height = this.pageTop(this.count + 1) - 10 + bottom + "px";
    }
    this.sheet(page);
    for (const sheet of this.sheets.values()) this.place(sheet);
    if (this.horizontal) body.scrollLeft = body.scrollTop = 0;
    const scroller = this.horizontal ? this.sheets.get(page).node : body;
    const height = this.pageHeight(page);
    const top = this.horizontal ? 0 : this.pageTop(page);
    scroller.scrollLeft = (pos.x ?? .5) * this.paperWidth - (x ?? this.width / 2);
    scroller.scrollTop = pos.y == null ? top - Math.max(0, (this.height - height) / 2)
      : top + pos.y * height - (y ?? this.height / 2);
    displayPreviewZoom(this.zoom, .1, 8, this.fitMode);
    this.update();
  }

  place({page, node, paper}) {
    const height = this.pageHeight(page);
    node.hidden = this.horizontal && page !== this.activePage;
    Object.assign(node.style, {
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
    this.firstVisible = this.visiblePage(0);
    this.lastVisible = this.visiblePage(this.height);
    const start = Math.max(1, page - 4, this.firstVisible - 1);
    const stop = Math.min(this.count, page + 4, this.lastVisible + 1);
    // Release both network slots on a distant jump. An in-flight next page
    // becomes the foreground request when the reader advances.
    for (const [key, pending] of this.pendingPages) {
      const n = Math.abs(key);
      if (n < start || n > stop || (key < 0 && (this.zoom <= 1.1 || n < page || n > page + 1))) {
        pending.controller.abort();
        this.pendingPages.delete(key);
      }
    }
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
    // Visible sheets first, then the first unread one. On a tie, a forward
    // turn should not wait behind the previous page just because it came first.
    const page = this.file.page;
    const priority = ({page:n}) => {
      if (n === page) return 0;
      if (n > this.lastVisible) return 10;
      if (n < this.firstVisible) return 11;
      return 2 * Math.abs(n - page) + Number(n < page);
    };
    const order = [...this.sheets.values()].sort((a, b) => priority(a) - priority(b));
    for (const sheet of order) {
      if (this.requests >= 2) break;
      const detail = sheet.ready && this.detailPage === page && !sheet.detailed &&
        (sheet.page === page || sheet.page === page + 1);
      if (sheet.prefetchFailed && sheet.page >= this.firstVisible && sheet.page <= this.lastVisible) {
        sheet.failed = sheet.prefetchFailed = false;
      }
      if (!sheet.loading && !sheet.failed && (!sheet.ready || detail)) this.load(sheet, detail);
    }
  }

  async pageData(page, detail) {
    const {path, host, revision} = this.file;
    const key = PdfReader.cacheKey(this.file, page, detail);
    const cached = PdfReader.cachedPage(key);
    if (cached) return cached;
    const pendingKey = detail ? -page : page;
    if (this.pendingPages.has(pendingKey)) return this.pendingPages.get(pendingKey).request;
    const controller = new AbortController();
    const params = {path, page};
    if (detail) params.detail = 1;
    const request = api("/api/file-preview", {host, params, signal: controller.signal}).then(result => {
      if (controller.signal.aborted) throw new DOMException("Cancelled", "AbortError");
      if (revision && result.revision !== revision) throw new Error(uiText("PDF 文件已更新，请刷新预览"));
      PdfReader.cachePage(key, result.image);
      return result.image;
    });
    this.pendingPages.set(pendingKey, {request, controller});
    try {
      return await request;
    } finally {
      if (this.pendingPages.get(pendingKey)?.request === request) this.pendingPages.delete(pendingKey);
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
        if (this.fitMode === "height" && page === anchor.page) this.layout({page});
        else if (this.horizontal) this.place(sheet);
        else this.layout(anchor);
      }
    } catch (error) {
      if (this.sheets.get(page) !== sheet) return;
      if (error.name === "AbortError") return;
      if (sheet.ready) sheet.detailed = true; // Keep the standard page on a failed upgrade.
      else if (page < this.firstVisible || page > this.lastVisible) {
        // Retry once in the foreground rather than displaying a speculative error.
        sheet.failed = sheet.prefetchFailed = true;
      } else {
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
