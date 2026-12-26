"use strict";

// The CLI owns the side conversation. Never feed its replies to the main
// transcript or reuse the main draft/receipt mechanism for a side question.
function sideFrame(kind, lines) {
  if (kind !== "codex" && !lines.some(row => /\b(?:btw|side question|by the way)\b/i.test(row))) return null;
  const rows = lines.map(row => row.trim().replace(/^[│┃╭┌─\s]+|[│┃\s]+$/gu,""));
  const tail = rows.slice(-16).join(" ");
  if (kind === "codex") {
    const phase = codexSideState(rows);
    if (phase === "active") {
      const footer = rows.findLastIndex(row => /\bSide(?:\s+\d+\/\d+)?\s+from\b/i.test(row));
      const input = rows.findLastIndex(row => /^[›»](?:\s|$)/.test(row));
      const end = input >= 0 && input < footer ? input : footer;
      const body = end < 0 ? [] : rows.slice(0,end);
      const prompt = body.findLastIndex(row => /^[›»]\s+\S/.test(row));
      const start = prompt < 0 ? body.findLastIndex(row => /^[•●]\s+\S/.test(row)) :
        body.findIndex((row,i) => i > prompt && /^[•●]\s+\S/.test(row));
      const question = prompt < 0 ? "" : body[prompt].replace(/^[›»]\s+(?:\/btw\s+)?/,"");
      const answer = start <= prompt ? "" : lines.slice(start,end).join("\n").replace(/^\s*[•●]\s+/,"")
        .replace(/(?:^|\n)(?:[•●]\s*)?[^\n]*\besc to interrupt\b[^\n]*\s*$/i,"").replace(/[\s─━]+$/u,"").trim();
      return {phase,question,answer,key:/\bctrl\s*\+\s*c\s+to\s+(?:return|close|archive)\b/i.test(tail) ? keys.CtrlC : ""};
    }
    if (phase === "starting" && /\bSide\b/i.test(tail)) {
      return {phase, key: /\besc\b.{0,30}\bcancel\b/i.test(tail) ? keys.Escape : ""};
    }
    return null;
  }
  if (!["claude","agy"].includes(kind)) return null;
  const heading = rows.findLastIndex(row => /^(?:[●•✦✻✽*]\s*)?(?:\/?btw\b|side question\b|by the way\b)/i.test(row) &&
    !/^\/btw for side question/i.test(row));
  if (heading < 0) return null;
  // A /btw completion in a previous answer must not own the current picker.
  if (kind === "agy" && rows.slice(heading+1).some(row => /^(?:Switch Model|Keyboard:|[>❯]\s*\/|.*Models & Quota$)/i.test(row))) return null;
  const hints = rows.slice(heading).filter(Boolean).slice(-10).join(" ");
  const dismiss = /\besc(?:ape)?\b\s*(?:to\s+)?(?:close|dismiss|cancel|exit)\b/i.test(hints);
  const answering = /\b(?:answering|thinking|forking)(?:…|\.\.\.)/i.test(hints);
  if (!dismiss && !answering) return null;
  if (/\b(?:approve|permission required|do you want to|allow this|esc to interrupt)\b/i.test(hints)) return null;
  const end = rows.findIndex((row,i) => i > heading && /(?:Tab to (?:expand|collapse)|[←→].*navigate|\besc(?:ape)?\s+(?:to\s+)?(?:close|dismiss|cancel|exit)|^c copy\b|^[>❯](?:\s|$))/i.test(row));
  const question = rows[heading].replace(/^(?:[●•✦✻✽*]\s*)?(?:\/?btw|side question|by the way)\b\s*[:：]?\s*/i,"");
  const answer = lines.slice(heading+1, end < 0 ? undefined : end)
    .map(line => line.replace(/^\s*[│┃]\s?/, "").replace(/[│┃]\s*$/, "").trimEnd())
    .join("\n").trim().replace(/^⎿\s*/,"");
  const nav = kind === "agy" && /←\s*\/\s*→\s+to navigate/i.test(hints);
  const tab = kind === "agy" && /\btab to (expand|collapse)\b/i.exec(hints)?.[1]?.toLowerCase();
  return {phase:answering ? "starting" : "active", key:dismiss ? keys.Escape : "", question, answer, nav, tab};
}

// A soft-wrapped prompt is still one submission. Ignore the selected
// completion below it and never accept a matching string in scrollback.
function sideEcho(kind, term, lines, text) {
  const b = term.buffer.active;
  let first = b.cursorY;
  while (first > 0 && b.getLine(b.baseY + first)?.isWrapped) first--;
  const prefix = (kind === "codex" ? /^\s*[›»❯]\s+/ : /^\s*[>❯]\s+/).exec(lines[first] || "");
  if (kind === "claude") {
    const editor = claudeComposer(term);
    if (editor?.text === text) return true;
  }
  if (!prefix || !b.getLine(b.baseY+b.cursorY) || b.getLine(b.baseY+b.cursorY).translateToString(true,b.cursorX).trim()) return false;
  if (kind !== "codex" && (!terminalInputDivider.test(lines[first-1] || "") ||
      !terminalInputDivider.test(lines[b.cursorY+1] || ""))) return false;
  let value = "";
  for (let i=first; i<=b.cursorY; i++) {
    value += b.getLine(b.baseY+i).translateToString(false, i === first ? prefix[0].length : 0,
      i === b.cursorY ? b.cursorX : undefined);
  }
  return value === text;
}

const SideChat = {
  init() {
    $("shortcut-btw").addEventListener("click", () => this.open());
    $("side-question").addEventListener("input", () => {
      if (activeView.sideChat) activeView.sideDraft = $("side-question").value;
    });
    $("side-form").addEventListener("submit", event => {
      event.preventDefault();
      this.send();
    });
    $("side-switch").addEventListener("click", () => displayMode(activeView.mode === "chat" ? "terminal" : "chat",false));
    $("terminal-side-return").addEventListener("click", () => this.leave());
    for (const key of ["Left","Right","Tab"]) $("side-"+key).addEventListener("click", () => this.navigate(key));
  },
  navigate(key) {
    const view = activeView, side = view.sideChat;
    if (!this.owns(side) || !this.ready(view) || side.leaving || view.terminalWrites || state.current.kind !== "agy") return;
    const lines = terminalScreen(), frame = sideFrame("agy",lines);
    if (!frame || readTerminalApproval(lines,"agy",terminal) || agentMenu(lines,"agy") ||
        frame.question !== side.frame?.question || !frame.key) return;
    if (key === "Tab" ? frame.tab && frame.tab === side.frame.tab : frame.nav && ["Left","Right"].includes(key)) inputBytes(keys[key]);
  },
  ready(view) {
    return view === activeView && state.current?.attached && view.socket === socket &&
      socket?.readyState === WebSocket.OPEN && !view.firstFrameTimer && !view.nativeLocked &&
      !view.submission && !view.agentLock && !view.codexUpdate && !view.slashInFlight &&
      !Approval.controlsOpen && !Approval.current && !view.terminalTitleAttention;
  },
  create(phase) {
    return activeView.sideChat = {phase, origin:activeView.mode, socket, token:state.current.token, session:state.current};
  },
  owns(side) {
    return side && activeView.sideChat === side && side.socket === socket &&
      side.session === state.current && side.token === state.current?.token;
  },
  render() {
    const view = activeView, s = view.sideChat;
    const enabled = state.current?.attached && ["codex","claude","agy"].includes(state.current.kind);
    $("shortcut-btw").hidden = !enabled || !!s;
    $("shortcut-btw").disabled = !enabled || !this.ready(view);
    $("side-chat").hidden = !enabled || !s;
    if (!s || !enabled) return;
    $("composer").hidden = true;
    const drafting = s.phase === "draft", writing = s.phase === "echo" || s.phase === "waiting";
    const follow = s.phase === "active" && state.current.kind === "codex";
    const show = view.mode === "chat" && !drafting && !writing;
    $("side-label").textContent = drafting ? uiText("侧聊 /btw") : writing ? uiText("正在打开侧聊…") :
      s.phase === "starting" ? uiText("侧聊正在回答…") : s.phase === "check" ? uiText("请核对终端") :
      uiText("侧聊");
    $("side-switch").hidden = drafting || writing;
    $("side-switch").textContent = show ? uiText("终端") : uiText("查看侧聊");
    $("side-content").hidden = !show;
    if (show) {
      const pane = $("side-content");
      const followBottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 28;
      const question = s.frame?.question || s.question || "";
      if ($("side-history").textContent !== (s.history || "")) $("side-history").textContent = s.history || "";
      const answer = s.frame?.answer || (s.phase === "starting" ? uiText("侧聊正在回答…") : uiText("等待侧聊正文，可在终端查看。"));
      if ($("side-prompt").textContent !== question) $("side-prompt").textContent = question;
      if ($("side-answer").textContent !== answer) {
        $("side-answer").textContent = answer;
        if (followBottom) pane.scrollTop = pane.scrollHeight;
      }
    }
    $("side-Left").hidden = $("side-Right").hidden = !show || !s.frame?.nav;
    $("side-Tab").hidden = !show || !s.frame?.tab;
    $("side-Tab").textContent = s.frame?.tab === "collapse" ? uiText("收起") : uiText("展开");
    const exit = $("terminal-side-return");
    exit.textContent = drafting ? uiText("取消") : s.phase === "starting" && s.key === keys.Escape ?
      uiText("取消侧聊") : uiText("返回主会话");
    exit.disabled = writing || !!s.leaving || (!drafting && !this.ready(view));
    $("side-form").hidden = !drafting && !follow;
    $("side-question").placeholder = follow ? uiText("继续侧聊") : uiText("输入侧聊问题");
    $("side-send").textContent = follow ? uiText("追问") : uiText("提问");
    $("side-send").disabled = !this.ready(view);
    if ($("side-question").value !== (view.sideDraft || "")) $("side-question").value = view.sideDraft || "";
    if (!drafting) {
      for (const id of ["shortcut-model","shortcut-effort","shortcut-fast","shortcut-goal","shortcut-agy-fork"]) $(id).disabled = true;
    }
  },
  open(question, source) {
    if (!this.ready(activeView) || state.current.kind === "shell" || activeView.sideChat) return;
    const side = this.create("draft");
    if (source != null) {
      side.source = source;
      activeView.sideDraft = question.replace(/\r?\n/g," ");
    }
    this.render();
    if (source != null) this.send();
    else $("side-question").focus();
  },
  send() {
    const view = activeView, side = view.sideChat;
    if (!this.owns(side) || !this.ready(view) || !["draft","active"].includes(side.phase)) return;
    const kind = state.current.kind, follow = side.phase === "active";
    const question = $("side-question").value.trim();
    if ((!question && (follow || side.source == null)) || /[\x00-\x1f\x7f]/.test(question)) return $("side-question").focus();
    const lines = terminalScreen();
    const native = sideFrame(kind, lines);
    if (!emptyNativePrompt() || waitingForAgy() || waitingForCodex() ||
        (follow ? kind !== "codex" || native?.phase !== "active" || question.startsWith("/") : !!native)) {
      return notice(uiText("请先处理终端提示或未提交的输入。"), true);
    }
    side.text = follow ? question : ("/btw " + question).trimEnd();
    side.question = question;
    side.before = kind === "codex" ? lines.map(s => s.trim()) : null;
    side.follow = follow;
    side.phase = "echo";
    this.deadline(side);
    this.render();
    if (!inputBytes(kind === "codex" ? "\x1b[200~" + side.text + "\x1b[201~" : side.text)) this.check(side);
  },
  deadline(side) {
    clearTimeout(side.timer);
    side.timer = setTimeout(() => this.check(side), 6500);
  },
  check(side) {
    if (!this.owns(side)) return;
    side.phase = "check";
    side.leaving = false;
    this.render();
    notice(uiText("尚未确认侧聊，请在终端核对。未重复发送。"),true);
  },
  observe(lines) {
    const view = activeView, kind = state.current.kind;
    let side = view.sideChat;
    const frame = sideFrame(kind, lines);
    if (!side && (!frame || view.agentLock)) return;
    if (!side) side = this.create("waiting");
    if (!this.owns(side) || view.terminalWrites) return;
    if (side.phase === "echo") {
      if (!this.ready(view) || (side.follow && frame?.phase !== "active") ||
          (!side.follow && frame) || terminalPromptNeedsAttention(lines.slice(-6)) ||
          !sideEcho(kind,terminal,lines,side.text)) return;
      side.phase = "waiting";
      if (!inputBytes(keys.Enter)) return this.check(side);
      if (side.follow && side.frame?.answer) {
        const turn = [side.frame.question,side.frame.answer].filter(Boolean).join("\n");
        side.history = [side.history,turn].filter(Boolean).join("\n\n").slice(-32000);
      }
      if (side.source && $("message").value === side.source) {
        $("message").value = "";
        resizeDraft();
      }
      side.source = null;
      view.sideDraft = "";
      this.deadline(side);
      this.render();
      return;
    }
    if (frame) {
      clearTimeout(side.settle);
      side.settle = null;
      if (side.leaving) return;
      clearTimeout(side.timer);
      if (kind === "codex") {
        if (side.before?.some(line => /^[•●]\s+/.test(line) && line.slice(1).trim() === frame.answer?.split("\n")[0])) {
          frame.question = frame.answer = "";
        }
        if (frame.answer) side.before = null;
        if (!frame.answer && side.phase === "active" && frame.phase === "active" && side.frame?.answer &&
            (!frame.question || frame.question === side.frame.question)) {
          frame.question = side.frame.question;
          frame.answer = side.frame.answer;
        }
      }
      side.frame = frame;
      side.phase = frame.phase;
      side.key = frame.key;
      this.render();
      return;
    }
    if (side.phase === "draft" || side.phase === "waiting" || side.settle) return;
    if (kind === "agy" && agentMenu(lines,kind)?.combined) return this.finish(side);
    // Only restore the main editor when a complete main prompt has returned.
    side.settle = setTimeout(() => {
      side.settle = null;
      if (!this.owns(side) || view.terminalWrites || !emptyNativePrompt() ||
          sideFrame(kind,terminalScreen())) return;
      this.finish(side);
    }, 220);
  },
  leave() {
    const view = activeView, side = view.sideChat;
    if (!this.owns(side) || side.leaving) return;
    if (side.phase === "draft") return this.finish(side);
    if (!this.ready(view) || view.terminalWrites) return;
    const lines = terminalScreen();
    const frame = sideFrame(state.current.kind,lines);
    if (!frame && (emptyNativePrompt() || side.phase === "check")) return this.finish(side);
    if (!frame?.key || frame.key !== side.key || frame.phase !== side.phase ||
        readTerminalApproval(lines,state.current.kind,terminal) || agentMenu(lines,state.current.kind)) {
      displayMode("terminal",false);
      return notice(uiText("未识别到侧聊退出键，请在终端核对。"),true);
    }
    side.leaving = true;
    this.deadline(side);
    this.render();
    setTerminalControl(false);
    inputBytes(frame.key);
  },
  finish(side) {
    if (!this.owns(side)) return;
    this.reset(activeView);
    displayMode(side.origin === "terminal" ? "terminal" : "chat",false);
    updateConnectionControls();
    resizeDraft();
  },
  suspend(view) {
    const side = view.sideChat;
    if (!side) return;
    clearTimeout(side.timer);
    clearTimeout(side.settle);
    side.settle = null;
    side.leaving = false;
    if (["echo","waiting"].includes(side.phase)) side.phase = "check";
  },
  reset(view) {
    this.suspend(view);
    view.sideChat = null;
    if (view === activeView) {
      for (const id of ["side-history","side-prompt","side-answer"]) $(id).textContent = "";
    }
  },
};
