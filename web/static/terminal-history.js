"use strict";

// Both layouts keep a dark terminal. Only the ANSI palette is themed,
// leaving application-supplied true colors intact.
const lightTerminalTheme = {
  background: "#20242a", foreground: "#d2d7df", cursor: "#b2c2d5", cursorAccent: "#20242a",
  selectionBackground: "#7894b566", black: "#20242a", brightBlack: "#959faa",
  red: "#dc8985", green: "#87b88d", yellow: "#d1af77", blue: "#80a9d4",
  magenta: "#b99ccd", cyan: "#78babb", white: "#c4c9d0",
  brightRed: "#ed9f9b", brightGreen: "#a0cfa6", brightYellow: "#e3c38e", brightBlue: "#9cc0e3",
  brightMagenta: "#ccb2de", brightCyan: "#95cecd", brightWhite: "#e0e3e6",
};
const darkTerminalTheme = {...lightTerminalTheme, background: "#222427", black: "#222427",
  foreground: "#d0d3d7", cursor: "#c0c6cf"};

function setTerminalScheme(mode) {
  let theme = mode === "dark" ? darkTerminalTheme : lightTerminalTheme;
  if (mode === "dark" && typeof getComputedStyle === "function") {
    const css = getComputedStyle(document.documentElement);
    const background = css.getPropertyValue("--terminal").trim();
    const foreground = css.getPropertyValue("--ink").trim() || theme.foreground;
    if (background) theme = {...theme, foreground, background, black:background, cursorAccent:background};
  }
  terminalAppearance.theme = theme;
  for (const view of openSessions.values()) {
    if (view.terminal) view.terminal.options.theme = theme;
  }
  if (TerminalHistory.archive) TerminalHistory.archive.options.theme = theme;
}

const terminalAppearance = {
  fontFamily: '"SFMono-Regular", Consolas, "Liberation Mono", monospace',
  lineHeight: 1.15,
  macOptionClickForcesSelection: true,
  theme: lightTerminalTheme,
};

const TerminalClipboard = {
  init() {
    const dialog = $("terminal-copy-dialog");
    $("terminal-copy").addEventListener("click", () => {
      const term = TerminalHistory.current?.ready ? TerminalHistory.archive : terminal;
      if (!term) return;
      const selected = term.getSelection();
      if (selected) this.copySelection(selected);
      else this.open(this.visibleText(term));
    });
    $("terminal-copy-confirm").addEventListener("click", async () => {
      const field = $("terminal-copy-text");
      const selected = field.value.slice(field.selectionStart, field.selectionEnd);
      const copied = await this.write(selected || field.value);
      if (dialog.open) this.report(copied ? uiText("已复制终端文字") : uiText("请选中文字后用系统菜单复制"));
    });
    dialog.addEventListener("close", () => {
      if (dialog.open) return;
      $("terminal-copy-text").value = "";
      this.report("");
    });
  },

  bind(term) {
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown" || event.key.toLowerCase() !== "c" || event.altKey) return true;
      const shortcut = (event.metaKey && !event.ctrlKey && !event.shiftKey) ||
        (event.ctrlKey && event.shiftKey && !event.metaKey);
      const selected = shortcut && term.getSelection();
      if (!selected) return true;
      event.preventDefault();
      this.copySelection(selected);
      return false;
    });
  },

  visibleText(term) {
    const buffer = term.buffer.active;
    const lines = [];
    for (let row = 0; row < term.rows; row++) {
      const line = buffer.getLine(buffer.viewportY + row);
      if (!line) break;
      const text = line.translateToString(true);
      if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    return lines.join("\n").replace(/\n+$/, "");
  },

  report(message) {
    $("terminal-copy-status").textContent = message;
  },

  open(text) {
    if (!text) { notice(uiText("当前终端没有可复制的文字")); return; }
    const dialog = $("terminal-copy-dialog");
    $("terminal-copy-text").value = text;
    this.report("");
    if (!dialog.open) dialog.showModal();
  },

  async copySelection(text) {
    if (await this.write(text)) {
      notice(uiText("已复制终端文字"));
    } else {
      this.open(text);
      this.report(uiText("请选中文字后用系统菜单复制"));
    }
  },

  write(text) {
    const dialog = $("terminal-copy-dialog");
    return copyPlainText(text, dialog.open ? dialog : document.body);
  },
};

const TerminalHistory = {
  archive: null,
  cached: null,
  rendered: null,
  rendering: null,
  current: null,
  revision: 0,
  rowHeight: 16,
  liveRemainder: 0,
  queuedX: 0,
  queuedY: 0,
  velocity: 0,
  movingAxis: "y",
  frame: 0,
  lastFrame: 0,

  init() {
    const view = $("terminal-wrap");
    let touch = null;
    view.addEventListener("touchstart", (event) => {
      this.stopMotion();
      const first = event.touches[0];
      touch = event.touches.length === 1 && !event.target.closest("button")
        ? {x: first.clientX, y: first.clientY, time: performance.now(), axis: null, speed: 0} : null;
    }, {passive: true, capture: true});
    view.addEventListener("touchmove", (event) => {
      if (!touch || event.touches.length !== 1) { touch = null; return; }
      // xterm has a second, line-based touch handler. Own the gesture from
      // the first movement, including the short axis-detection interval.
      event.stopPropagation();
      const finger = event.touches[0];
      const dx = touch.x - finger.clientX, dy = touch.y - finger.clientY;
      if (!touch.axis) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 2) return;
        touch.axis = this.current?.layout?.maxPan && Math.abs(dx) > Math.abs(dy) * 1.25 ? "x" : "y";
      }
      const now = performance.now();
      const speed = (touch.axis === "x" ? dx : dy) / Math.max(8, now - touch.time);
      touch.speed = touch.speed * .35 + Math.max(-2.6, Math.min(2.6, speed)) * .65;
      Object.assign(touch, {x: finger.clientX, y: finger.clientY, time: now});
      this.fingerScroll = true;
      this.queue(touch.axis === "x" ? dx : 0, touch.axis === "y" ? dy : 0);
    }, {passive: true, capture: true});
    view.addEventListener("touchend", () => {
      if (touch?.axis && performance.now() - touch.time < 80) {
        this.velocity = touch.speed;
        this.movingAxis = touch.axis;
        this.lastFrame = performance.now();
        this.queue(0, 0);
      }
      touch = null;
    }, {passive: true, capture: true});
    view.addEventListener("touchcancel", () => { touch = null; this.stopMotion(); }, {passive: true, capture: true});
    view.addEventListener("wheel", (event) => {
      if (!terminal || event.ctrlKey || (!event.deltaY && !event.deltaX)) return;
      const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      if (horizontal && !this.current?.ready) return;
      event.preventDefault();
      event.stopPropagation();
      this.velocity = 0;
      this.cancelRowPaint();
      this.fingerScroll = false;
      this.shiftLive(0);
      const unit = event.deltaMode === 2 ? this.rowHeight * terminal.rows : event.deltaMode === 1 ? this.rowHeight : 1;
      this.queue(horizontal ? event.deltaX * unit : 0, horizontal ? 0 : event.deltaY * unit);
    }, {passive: false, capture: true});
    $("terminal-live").addEventListener("click", () => this.dismiss(true));
  },

  queue(x, y) {
    this.queuedX += x;
    this.queuedY += y;
    if (!this.frame) this.frame = requestAnimationFrame((now) => this.animate(now));
  },

  animate(now) {
    this.frame = 0;
    if ($("terminal-wrap").hidden) { this.stopMotion(); return; }
    let dx = this.queuedX, dy = this.queuedY;
    this.queuedX = this.queuedY = 0;
    if (Math.abs(this.velocity) > .035) {
      const elapsed = Math.max(0, Math.min(32, now - this.lastFrame));
      const momentum = this.velocity * elapsed;
      this.velocity *= Math.exp(-elapsed / 220);
      this.lastFrame = now;
      if (this.movingAxis === "x") dx += momentum;
      else dy += momentum;
      this.queue(0, 0);
    }
    const current = this.current;
    if (dx && current?.ready) {
      current.left = Math.max(0, Math.min(current.layout.maxPan, current.left + dx));
      if (!dy) this.paint(current);
    }
    if (dy) this.move(dy);
  },

  stopMotion() {
    cancelAnimationFrame(this.frame);
    this.frame = this.queuedX = this.queuedY = this.velocity = 0;
  },

  preload() {
    if (!terminal || !state.current?.attached || !state.current?.token || $("terminal-wrap").hidden) return;
    const height = terminal.element?.querySelector(".xterm-screen")?.clientHeight;
    if (height) this.rowHeight = height / terminal.rows;
    this.read().catch(() => {});
  },

  read() {
    const session = state.current;
    const previous = this.cached;
    if (previous?.session === session && previous.cols === terminal.cols && previous.rows === terminal.rows
        && (!previous.done || previous.revision === this.revision || Date.now() - previous.time < 15000)) {
      return previous.promise;
    }
    const cache = {session, cols: terminal.cols, rows: terminal.rows, revision: this.revision, time: Date.now()};
    this.cached = cache;
    cache.promise = api("/api/terminal-history", {host: session.host, params: {token: session.token}})
      .then((snapshot) => this.prepare(cache, snapshot))
      .then((layout) => {
        cache.done = true;
        if (!layout && this.cached === cache) this.cached = null;
        return layout;
      })
      .catch((error) => {
        if (this.cached === cache) this.cached = null;
        throw error;
      });
    return cache.promise;
  },

  async prepare(cache, snapshot) {
    await this.rendering;
    if (this.cached !== cache || $("terminal-wrap").hidden) return null;
    const overlay = $("terminal-scrollback");
    const cols = Math.max(cache.cols, Math.min(1000, snapshot.maxCols || snapshot.cols || cache.cols));
    const rows = cache.rows + 1;
    const previous = this.rendered;
    if (previous?.ansi === snapshot.ansi && previous.cols === cols && previous.rows === rows) return previous;

    overlay.hidden = false;
    overlay.style.visibility = "hidden";
    if (!this.archive) {
      this.archive = new Terminal({...terminalAppearance, scrollback: 20000, disableStdin: true});
      this.archive.open($("terminal-archive-screen"));
      TerminalClipboard.bind(this.archive);
    }
    this.archive.options.fontSize = terminal.options.fontSize;
    this.archive.resize(cols, rows);
    this.archive.reset();
    // Each capture line is already a physical tmux row. Replay at its full width and never wrap it again.
    const replay = "\x1b[?7l\x1b[?25l" + snapshot.ansi.replaceAll("\n", "\r\n") + "\x1b[0m\r\n";
    this.rendering = new Promise((resolve) => {
      let cursor = 0;
      while (replay.length - cursor > 16384) {
        const boundary = replay.indexOf("\n", cursor + 16384);
        if (boundary < 0) break;
        this.archive.write(replay.slice(cursor, boundary + 1));
        cursor = boundary + 1;
      }
      this.archive.write(replay.slice(cursor), resolve);
    });
    await this.rendering;
    if (this.cached !== cache) return null;
    const screen = $("terminal-archive-screen").querySelector(".xterm-screen");
    const rowHeight = screen.clientHeight / rows || this.rowHeight;
    const maxPan = Math.max(0, screen.clientWidth - $("terminal-archive").clientWidth);
    return this.rendered = {ansi: snapshot.ansi, cols, rows, rowHeight, maxPan};
  },

  shiftLive(offset) {
    if (!offset && !this.liveLayer) return;
    if (!this.liveLayer) this.liveLayer = terminal?.element?.querySelector(".xterm-screen");
    if (!this.liveLayer) return;
    this.liveLayer.style.transform = offset ? "translate3d(0," + -offset + "px,0)" : "";
    if (!offset) this.liveLayer = null;
  },

  // xterm updates viewportY immediately but paints its rows on the next frame.
  // Apply the fractional offset against the rows actually on screen until then.
  alignRows(term, delta, height, offset, shift) {
    if (delta && term.onRender && !this.rowPaint) {
      const paint = this.rowPaint = {rows: 0};
      paint.listener = term.onRender(() => {
        this.cancelRowPaint();
        paint.shift(paint.offset);
      });
    }
    const paint = this.rowPaint;
    if (!paint) return shift(offset);
    paint.rows += delta;
    paint.offset = offset;
    paint.shift = shift;
    const pending = offset + paint.rows * height;
    // Avoid exposing a blank band during fast flings.
    if (Math.abs(pending) <= height) shift(pending);
  },

  cancelRowPaint() {
    this.rowPaint?.listener.dispose();
    this.rowPaint = null;
  },

  move(pixels) {
    const current = this.current;
    if (current?.ready) {
      const next = current.position + pixels;
      if (next >= current.limit) {
        this.dismiss(false);
        if (next > current.limit) this.move(next - current.limit);
      } else {
        current.position = Math.max(0, next);
        this.paint(current);
      }
      return;
    }
    if (current) {
      current.offset += pixels;
      if (current.offset >= 0) this.dismiss(false);
      return;
    }
    const before = terminal.buffer.active.viewportY;
    const offset = pixels + this.liveRemainder;
    const lines = this.fingerScroll ? Math.round(offset / this.rowHeight) : Math.trunc(offset / this.rowHeight);
    this.liveRemainder = offset - lines * this.rowHeight;
    if (offset < -before * this.rowHeight) {
      this.cancelRowPaint();
      this.shiftLive(0);
      terminal.scrollToTop();
      this.liveRemainder = 0;
      this.open(offset + before * this.rowHeight);
    } else if (offset >= (terminal.buffer.active.baseY - before) * this.rowHeight) {
      this.cancelRowPaint();
      if (before !== terminal.buffer.active.baseY) terminal.scrollToBottom();
      this.liveRemainder = 0;
      this.shiftLive(0);
      if (this.velocity > 0) this.velocity = 0;
    } else {
      if (lines) terminal.scrollLines(lines);
      if (this.fingerScroll) this.alignRows(terminal, lines, this.rowHeight, this.liveRemainder, y => this.shiftLive(y));
    }
  },

  paint(current) {
    const height = current.layout.rowHeight;
    const row = Math.floor(current.position / height);
    const delta = row - this.archive.buffer.active.viewportY;
    if (delta) this.archive.scrollToLine(row);
    const shift = y => {
      $("terminal-archive-screen").style.transform = "translate3d(" + -current.left + "px," + -y + "px,0)";
    };
    const offset = current.position - row * height;
    if (this.fingerScroll) this.alignRows(this.archive, delta, height, offset, shift);
    else shift(offset);
  },

  boundary(live, saved, rows) {
    const text = (buffer, index) => (buffer.getLine(index)?.translateToString(true) || "").trimEnd();
    const anchor = Math.max(0, live.viewportY);
    const sample = Array.from({length: Math.min(7, rows)}, (_, i) => text(live, anchor + i));
    const first = sample.findIndex(Boolean);
    if (first >= 0) {
      for (let y = saved.baseY; y >= Math.max(0, saved.baseY - live.baseY - 1200); y--) {
        if (sample[first] === text(saved, y + first) && sample.every((line, i) => line === text(saved, y + i))) return y;
      }
    }
    return Math.max(0, saved.baseY - live.baseY + live.viewportY);
  },

  async open(pixels) {
    if (!state.current?.token) return;
    const pending = this.current = {ready: false, offset: pixels, left: 0};
    const overlay = $("terminal-scrollback");
    try {
      const layout = await this.read();
      if (this.current !== pending) return;
      const join = layout && this.boundary(terminal.buffer.active, this.archive.buffer.active, terminal.rows);
      if (!join) { this.dismiss(false); this.stopMotion(); return; }
      pending.layout = layout;
      pending.limit = join * layout.rowHeight;
      pending.position = Math.max(0, pending.limit + pending.offset);
      pending.ready = true;
      overlay.hidden = false;
      this.paint(pending);
      overlay.style.visibility = "";
      $("terminal").style.visibility = "hidden";
    } catch (error) {
      if (this.current !== pending) return;
      this.dismiss(false);
      notice(error.message, true);
    }
  },

  dismiss(jump) {
    this.cancelRowPaint();
    this.current = null;
    const overlay = $("terminal-scrollback");
    overlay.style.visibility = "hidden";
    $("terminal").style.visibility = "";
    this.shiftLive(0);
    this.liveRemainder = 0;
    if (jump || $("terminal-wrap").hidden) this.stopMotion();
    if (jump) terminal?.scrollToBottom();
  },

  reset() {
    this.cached = this.rendered = null;
    this.liveRemainder = 0;
    this.stopMotion();
    this.dismiss(false);
  },
};
