"use strict";

// Only composer messages use the receipt protocol. Shell input, interactive
// commands and individual terminal keys stay on the byte stream.
const Delivery = {
  samples: [], connections: [], streams: [], startup: [], scroll: [],
  ready() {
    const ms = new URLSearchParams(location.search).get("tunnelMs");
    const sample = {workspace: Math.round(performance.now())};
    if (ms && /^\d{1,8}$/.test(ms)) sample.tunnel = +ms;
    this.startup.push(sample);
  },
  sample(list) {
    const timing = {};
    list.push(timing);
    if (list.length > 100) list.shift();
    return {timing, origin: performance.now()};
  },
  mark(pending, stage) {
    if (pending?.timing && !(stage in pending.timing)) {
      pending.timing[stage] = Math.round(performance.now() - pending.origin);
    }
  },
  start(view, pending, fromChat) {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
    Object.assign(pending, this.sample(this.samples), {requestId: id, fromChat, stage: "sending"});
    view.submission = pending;
    this.changed();
    view.lastDelivery = null;
    updateConnectionControls();
    // Use xterm's actual paste encoding, including its bracketed-paste mode.
    let value = "";
    view.capturePaste = data => { value += data; };
    try { view.terminal.paste(pending.text); }
    finally { view.capturePaste = null; }
    pending.bracketed = value.startsWith("\x1b[200~") && value.endsWith("\x1b[201~");
    const frame = JSON.stringify({type: "submit", phase: "paste", id, value});
    if (!value || encoder.encode(frame).length > 500 * 1024) {
      return failSubmission(uiText("输入过长或无法粘贴，未发送。"), view);
    }
    try { pending.socket.send(frame); }
    catch { return failSubmission(uiText("终端已断开，命令未确认。"), view); }
    view.receiptTimer = setTimeout(() => {
      if (view.submission === pending && !pending.committed) this.uncertain(view);
    }, 10000);
  },
  changed() {
    window.dispatchEvent(new Event("workspace-receipt"));
  },
  uncertain(view) {
    const pending = view.submission;
    if (!pending) return;
    clearTimeout(view.draftTimer);
    clearTimeout(view.receiptTimer);
    pending.waiting = true;
    this.changed();
    if (view === activeView) updateConnectionControls();
  },
  pasteEcho(view, lines) {
    const pending = view.submission;
    if (!pending?.bracketed || pending.stage !== "pasted" || pending.committed || pending.waiting ||
        view.terminalWrites || view.codexSide || view.codexUpdate || view.nativeLocked ||
        pending.session.kind !== "codex" || pending.socket !== view.socket) return;
    const bounds = codexComposerBounds(view.terminal, lines);
    if (!bounds) return;
    const {input, bottom} = bounds;
    const cursor = view.terminal.buffer.active.cursorY;
    if (!(cursor >= input && cursor < bottom)) return;
    const echo = lines.slice(input, bottom).join("\n").replace(/^\s*[›»]\s*/u, "");
    // Only shortcut the paste debounce for an exact, fully drawn editor.
    // Folding, wrapping or truncation can still use the ordinary timer.
    if (!echo.trim() || echo.trim() !== pending.text.trim()) return;
    this.mark(pending, "pasteEcho");
    clearTimeout(view.draftTimer);
    this.enter(view, pending);
  },
  enter(view, pending) {
    if (view.submission !== pending || pending.committed || pending.waiting) return;
    const {session, socket: channel, requestId: id} = pending;
    if (view.socket !== channel || channel.readyState !== WebSocket.OPEN || view.nativeLocked ||
        session.token !== pending.token || (pending.id && session.id !== pending.id) ||
        (pending.fromChat && requiresTerminalInput(view, session.kind))) return this.uncertain(view);
    if (view.terminalWrites) {
      view.draftTimer = setTimeout(() => this.enter(view, pending), 25);
      return;
    }
    if (session.kind === "agy") {
      pending.agyEcho = agySubmissionBaseline(view, pending.text) ?? pending.agyEcho;
    }
    try { channel.send(JSON.stringify({type: "submit", phase: "enter", id})); }
    catch { return this.uncertain(view); }
    this.mark(pending, "enter");
    pending.committed = Date.now() + serverClockOffset;
    this.changed();
    Conversation.trackInput(pending.text, session);
    if (view === activeView) updateConnectionControls();
    clearTimeout(view.receiptTimer);
    this.probeReceipt(view, pending, 400);
    view.receiptTimer = setTimeout(() => waitForSubmission(view, pending), 8000);
  },
  probeReceipt(view, pending, delay) {
    clearTimeout(view.draftTimer);
    const {session} = pending;
    const delays = [300, 900];
    const current = () => view.submission === pending && !pending.waiting && view === activeView &&
      Conversation.session === session && session.token === pending.token && view.socket === pending.socket &&
      (!pending.id || session.id === pending.id);
    const check = async () => {
      if (!current()) return;
      this.mark(pending, "historyCheck");
      if (session.kind === "codex" && session.id && Conversation.page && !Conversation.page.pending_full) {
        await Conversation.readCodexTail();
      } else await Conversation.readLatest();
      if (current() && delays.length) view.draftTimer = setTimeout(check, delays.shift());
    };
    view.draftTimer = setTimeout(check, delay);
  },
  releaseDraft(view, pending) {
    const active = view === activeView;
    if (view.unconfirmed || pending.detached || pending.draftRevision !== view.draftRevision ||
        (active ? $("message").value : view.draft) !== (pending.draftText ?? pending.text)) return;
    pending.detached = true;
    if (active) {
      $("message").value = "";
      resizeDraft();
    } else view.draft = "";
  },
  receive(view, data) {
    let frame;
    try { frame = JSON.parse(data); } catch { return; }
    const pending = view.submission;
    if (frame?.type !== "receipt" || !pending?.requestId || frame.id !== pending.requestId ||
        pending.token !== pending.session.token) return;
    const stage = frame.stage;
    if (stage === "rejected" || stage === "busy") {
      return failSubmission(uiText("未写入终端。请检查输入长度或其他设备的发送状态。"), view);
    }
    if (!["received", "pasted", "written"].includes(stage)) return this.uncertain(view);
    if (pending.stage === "written" || (pending.stage === "pasted" && stage !== "written")) return;
    this.mark(pending, stage);
    if (pending.timing && Number.isFinite(frame.elapsed) && !pending.waiting && stage !== "received") {
      pending.timing[stage === "pasted" ? "serverPaste" : "serverEnter"] = frame.elapsed;
    }
    // A WebView can disappear after Enter reached the server but before the
    // updated checkpoint. Only a matching server write can recover this fact.
    if (stage === "written") {
      // The log and PTY share a server clock. A browser clock estimate
      // ahead by even a few milliseconds can exclude the matching input.
      if (Number.isSafeInteger(frame.enteredAt) && frame.enteredAt > 0) pending.committed = frame.enteredAt;
      if (pending.waiting) {
        if (pending.committed) this.reconcile(view, pending);
      } else if (pending.committed && view.socket === pending.socket) {
        this.releaseDraft(view, pending);
        this.probeReceipt(view, pending, 80);
      }
    }
    pending.stage = stage;
    this.changed();
    if (stage === "pasted" && !pending.waiting && !pending.committed && view.socket === pending.socket) {
      // Give the CLI its paste debounce interval, counting time already in transit.
      clearTimeout(view.draftTimer);
      view.draftTimer = setTimeout(() => this.enter(view, pending), Math.max(0, 350 - (performance.now() - pending.origin)));
    }
    if (view === activeView) updateConnectionControls();
  },
  connected(view) {
    const pending = view.submission;
    if (!pending?.waiting || pending.session.token !== pending.token) return;
    if (pending.requestId) {
      try { view.socket.send(JSON.stringify({type: "submit", phase: "check", id: pending.requestId})); }
      catch { return this.uncertain(view); }
    }
    if (pending.committed) this.reconcile(view, pending);
  },
  reconcile(view, pending) {
    const socket = view.socket;
    const delays = [1200, 3000, 8000];
    clearTimeout(view.reconcileTimer);
    const check = () => {
      if (view.submission !== pending || view.socket !== socket || socket.readyState !== WebSocket.OPEN ||
          pending.session.token !== pending.token || (pending.id && pending.session.id !== pending.id)) return;
      waitForSubmission(view, pending);
      if (view.submission === pending && delays.length) view.reconcileTimer = setTimeout(check, delays.shift());
    };
    check();
  },
  confirmed(view, pending, queued) {
    this.mark(pending, queued ? "queued" : "confirmed");
    view.lastDelivery = {pending: {committed: pending.committed, origin: pending.origin, timing: pending.timing},
      queued, until: Date.now() + 2500};
    clearTimeout(view.feedbackTimer);
    view.feedbackTimer = setTimeout(() => {
      view.lastDelivery = null;
      if (view === activeView) updateConnectionControls();
    }, 2500);
  },
  label(view) {
    const pending = view.submission;
    if (!pending) {
      if (view.lastDelivery?.until > Date.now()) return view.lastDelivery.queued ? uiText("已排队") : uiText("已提交");
      return "";
    }
    if (pending.waiting) return uiText("回执未确认，请核对终端");
    if (pending.stage === "written") return uiText("待 CLI 确认");
    if (pending.stage === "pasted") return uiText("已粘贴，待提交");
    if (pending.stage === "received") return uiText("服务器已接收");
    return uiText("发送中");
  },
  // A quiet connection can survive a network change as an open but unusable
  // socket. Check liveness without sending bytes to the running CLI.
  wake(view, reconnect) {
    const channel = view.socket;
    clearTimeout(view.wakeTimer);
    if (document.hidden || channel?.readyState !== WebSocket.OPEN) return;
    // A resumed clock may have jumped past a pending heartbeat. Only count
    // time spent waiting in the foreground. Any new frame clears this probe.
    const probe = view.probe = performance.now();
    try { channel.send(JSON.stringify({type: "ping"})); }
    catch { reconnect(); return; }
    view.wakeTimer = setTimeout(() => {
      if (!document.hidden && view.socket === channel && view.probe === probe &&
          channel.readyState === WebSocket.OPEN) reconnect();
    }, 2500);
  },
  monitor(view, channel, onTimeout) {
    view.lastFrame = performance.now();
    clearInterval(view.pulse);
    view.pulse = setInterval(() => {
      if (view.socket !== channel || channel.readyState !== WebSocket.OPEN) return;
      if (document.hidden) { view.probe = null; return; }
      const now = performance.now();
      if (view.probe && now - view.probe >= 12000 && now - view.probe < 30000) {
        onTimeout();
        channel.close();
      } else if (now - view.lastFrame >= 12000 && (!view.probe || now - view.probe >= 30000)) {
        channel.send(JSON.stringify({type: "ping"}));
        view.probe = now;
      }
    }, 6000);
  },
};
window.workspaceStateEvents = true;
window.workspaceStateChanged = () => window.dispatchEvent(new Event("workspace-state"));
window.workspaceReceiptEvents = true;
window.workspaceDeliveryStats = () => Delivery.samples.map(sample => ({...sample}));
window.workspaceTimingStats = () => {
  function summary(samples) {
    const result = {};
    for (const stage of new Set(samples.flatMap(s => Object.keys(s)))) {
      const times = samples.map(s => s[stage]).filter(Number.isFinite).sort((a,b) => a-b);
      const at = p => times[Math.ceil(times.length * p) - 1];
      result[stage] = {count: times.length, median: at(.5), p95: at(.95)};
    }
    return result;
  }
  return {startup: summary(Delivery.startup), scroll: summary(Delivery.scroll), connection: summary(Delivery.connections), submission: summary(Delivery.samples), stream: summary(Delivery.streams)};
};
