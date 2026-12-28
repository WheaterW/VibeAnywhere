"use strict";

// The CLI owns the side conversation. Never feed its replies to the main
// transcript or reuse the main draft/receipt mechanism for a side question.
function codexSideExit(hint) {
  // Only accept a close binding in the current side footer. A command in
  // the answer or an interrupt hint must never send a control byte.
  const bindings = [...hint.matchAll(/(?:^|[\s·|])(?:ctrl\s*[+-]\s*|\^)([cd])\s+to\s+(?:return|close|archive)\b/gi)];
  if (bindings.length !== 1) return "";
  return bindings[0][1].toLowerCase() === "d" ? keys.CtrlD : keys.CtrlC;
}

// Side replies often scroll by a few short list items at a time. Keep the
// prefix only when the old suffix matches the new rows, including line breaks.
function extendSideReply(previous, text) {
  if (!text || previous.endsWith(text)) return previous;
  const fresh = text.split("\n"), old = previous.split("\n");
  for (let n = Math.min(old.length, fresh.length); n > 0; n--) {
    const at = old.length - n;
    if (old[at] !== fresh[0] || (n === 1 && fresh[0].trim().length < 3)) continue;
    if (fresh.slice(0,n).every((line,i) => old[at+i] === line)) {
      return old.slice(0,at).concat(fresh).join("\n");
    }
  }
  return extendTerminalReply(previous, text);
}

// Only cross the viewport boundary for a known side question. Never use
// prompts or exit bindings from scrollback to decide which keys to send.
function sideScrollback(buffer, question) {
  const rows = [];
  if (!question) return rows;
  for (let i = buffer.baseY - 1; i >= 0 && rows.length < 1024; i--) {
    const line = buffer.getLine(i)?.translateToString(true);
    if (line == null) break;
    rows.push(line);
    if (/^[›»]\s/.test(line)) {
      if (line.replace(/^[›»]\s+(?:\/btw\s+)?/,"") === question) return rows.reverse();
      break;
    }
  }
  return [];
}

function codexSideAnswer(lines, start, end, term, previous, offset = 0) {
  const activity = codexActivity(i => lines[i], start, end);
  if (/^Compacting context$/i.test(activity?.label)) return previous || "";
  if (activity) end = activity.row;
  while (end > start && /^(?:[─━]+|Worked for [\d<].*)?$/i.test(lines[end - 1].trim())) end--;
  const buffer = term.buffer.active;
  const rows = [];
  let tool = false;
  for (let i = start; i < end; i++) {
    const cells = buffer.getLine(buffer.baseY - offset + i);
    if (!cells) return "";
    if (!cells.isWrapped && /^[•◦○●] /u.test(lines[i])) {
      tool = codexActiveTool(lines[i], cells);
    }
    if (tool) continue; // Includes wrapped arguments and terminal tree rows.
    const prefix = cells.isWrapped ? "" : !rows.length && !previous ? /^[•●]\s/u.exec(lines[i])?.[0] : /^  /.exec(lines[i])?.[0];
    const column = prefix?.length || 0;
    rows.push({cells, column, text: lines[i].slice(column)});
  }
  if (previous) {
    // When the bullet scrolls away, only append rows overlapping this reply.
    return continueCodexTable(rows, previous) || extendSideReply(previous, terminalRowsMarkdown(rows, "codex"));
  }
  return terminalRowsMarkdown(rows, "codex");
}

function boxedSideAnswer(kind, lines, start, end, term) {
  const buffer = term.buffer.active;
  const rows = [];
  const border = /^\s*[│┃]\s?/u;
  const framed = border.test(lines[start - 1]);
  const rightBorder = framed && /[│┃]\s*$/.test(lines[start - 1]);
  for (let i = start; i < end; i++) {
    const cells = buffer.getLine(buffer.baseY + i);
    if (!cells) return "";
    const line = lines[i];
    let column = framed ? line.match(border)?.[0].length || 0 : 0;
    let text = line.slice(column);
    if (rightBorder) text = text.replace(/[│┃]\s*$/, "");
    const marker = text.match(/^\s*⎿\s*/u)?.[0] || "";
    column += marker.length;
    rows.push({cells, column, text: text.slice(marker.length).trimEnd()});
  }
  return terminalRowsMarkdown(rows, kind);
}

function sideFrame(kind, lines, term, previous, expected) {
  if (kind !== "codex" && !lines.some(row => /\b(?:btw|side question|by the way)\b/i.test(row))) return null;
  const rows = lines.map(row => row.trim().replace(/^[│┃╭┌─\s]+|[│┃\s]+$/gu,""));
  const tail = rows.slice(-16).join(" ");
  if (kind === "codex") {
    const input = rows.findLastIndex(row => /^[›»](?:\s|$)/.test(row));
    const status = rows.slice(input + 1).slice(-16).join(" ");
    const phase = codexSideState([status]) || (codexSideState(rows) === "starting" ? "starting" : "");
    if (phase === "active" && input >= 0) {
      const footer = status.slice(status.search(/\bSide(?:\s+\d+\/\d+)?\s+from\b/i));
      const threadId = rows.slice(input + 1).findLast(row =>
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?:\s*[·•|]|\s*$)/i.test(row))?.slice(0,36).toLowerCase();
      if (previous?.threadId && threadId && previous.threadId !== threadId) previous = null;
      const worked = rows.slice(0,input).findLastIndex(row => /^Worked for [\d<]/i.test(row));
      const done = worked >= 0 && rows.slice(worked+1,input).every(row => !row || /^[─━]+$/.test(row));
      // A fast redraw can skip every overlap row. Match the actual screen
      // ending against the log even if the accumulated answer stalled.
      const screenTail = done ? lines.slice(0,worked).join("\n").trim().slice(-200) : "";
      let prompt = lines.slice(0,input).findLastIndex(row => /^[›»]\s+\S/.test(row));
      const question = prompt < 0 ? previous?.question || expected || "" :
        rows[prompt].replace(/^[›»]\s+(?:\/btw\s+)?/,"");
      let offset = 0, answer = "";
      if (term && prompt < 0 && (!previous?.answer || (done && !previous.done))) {
        const older = sideScrollback(term.buffer.active, question);
        if (older.length) {
          offset = older.length;
          lines = older.concat(lines);
          prompt = 0;
        }
      }
      const end = input + offset;
      if (term && prompt >= 0) {
        const start = lines.findIndex((row,i) => i > prompt && i < end && /^[•●]\s+\S/.test(row));
        if (start >= 0) answer = codexSideAnswer(lines, start, end, term, "", offset);
      } else if (term && (previous?.answer || (done && threadId) || /^[›»]\s+Ask a follow-up question/i.test(rows[input]))) {
        // With the question offscreen, a bullet may just be a list item.
        answer = codexSideAnswer(lines, 0, end, term, previous?.answer);
      }
      return {phase, question, answer, key: codexSideExit(footer), threadId, done, screenTail, clipped: prompt < 0};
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
  const answer = term ? boxedSideAnswer(kind, lines, heading + 1, end < 0 ? lines.length : end, term) : "";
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

// A clipped terminal may be all we have on reconnect. Use only the last
// turn in the side thread, and require its ending to match the screen.
function sideTranscript(result, frame) {
  if (result?.id !== frame.threadId || !Array.isArray(result.messages)) return null;
  const rows = result.messages;
  const at = rows.findLastIndex(row => row.role === "user");
  if (at < 0) return null;
  const question = rows[at].text.trim().replace(/^\/btw\s+/,"");
  const normalize = text => text.replace(/\s+/gu,"");
  if (frame.question && normalize(frame.question) !== normalize(question)) return null;
  const answer = rows.slice(at + 1).findLast(row => row.role === "assistant")?.text?.trim();
  const plain = text => normalize(text).replace(/[*_~#>\x60|•●]/gu,"");
  const tail = plain(frame.screenTail).slice(-24);
  if (!answer || tail.length < (frame.question ? 4 : 12) || !plain(answer).endsWith(tail)) return null;
  return {question, answer};
}

const SideChat = {
  init() {
    const pane = $("side-content");
    $("side-start").addEventListener("click", () => { pane.scrollTop = 0; this.updateScroll(); });
    $("side-end").addEventListener("click", () => { pane.scrollTop = pane.scrollHeight; this.updateScroll(); });
    pane.addEventListener("scroll", () => this.updateScroll(), {passive:true});
    const observer = new ResizeObserver(() => this.updateScroll());
    for (const id of ["side-content","side-prompt","side-answer","side-history"]) observer.observe($(id));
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
  updateScroll() {
    const pane = $("side-content");
    const limit = pane.scrollHeight - pane.clientHeight;
    $("side-jumps").hidden = pane.hidden || !(limit > 1);
    $("side-start").disabled = pane.scrollTop <= 1;
    $("side-end").disabled = pane.scrollTop >= limit - 1;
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
      !Approval.edit && !Approval.current && !view.terminalTitleAttention;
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
      const top = pane.scrollTop;
      const followBottom = this.painted?.side !== s || pane.scrollHeight - top - pane.clientHeight < 28;
      const question = s.frame?.question || s.question || "";
      const answer = s.frame?.answer || "";
      const changed = this.renderTurns(s, question, answer);
      if (changed) pane.scrollTop = followBottom ? pane.scrollHeight : top;
    }
    this.updateScroll();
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
  renderTurns(side, question, answer) {
    // The shared panel can switch sessions while a side chat stays open.
    // Cache the source, never compare rendered text to Markdown.
    const old = this.painted;
    const same = old?.side === side;
    if (!same || old.history !== side.history) {
      const history = $("side-history");
      history.replaceChildren();
      for (const turn of side.history || []) {
        const body = element("div", "chat-body");
        Conversation.formatReply(body, turn.answer);
        history.append(element("div", "side-prompt", turn.question), body);
      }
    }
    if (!same || old.question !== question) $("side-prompt").textContent = question;
    const placeholder = answer ? "" : side.phase === "starting" ? uiText("侧聊正在回答…") : uiText("等待侧聊正文，可在终端查看。");
    if (same && old.history === side.history && old.question === question &&
        old.answer === answer && old.placeholder === placeholder) return false;
    const body = $("side-answer");
    body.classList.toggle("plain", !answer);
    if (answer) Conversation.formatReply(body, answer);
    else body.textContent = placeholder;
    this.painted = {side, history: side.history, question, answer, placeholder};
    return true;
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
    this.cancelLookup(side);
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
  cancelLookup(side) {
    clearTimeout(side.lookup?.timer);
    side.lookup = null;
  },
  recoverReply(side) {
    const frame = side.frame;
    const id = frame.threadId;
    if (!id || id === side.session.id || !frame.done || !frame.clipped || !frame.answer) {
      if (side.lookup) this.cancelLookup(side);
      return;
    }
    const tail = frame.screenTail.slice(-80);
    const cached = side.lookup;
    if (cached?.id === id && cached.tail === tail && (!frame.question || frame.question === (cached.turn?.question || cached.question))) {
      if (cached.turn) Object.assign(frame, cached.turn);
      return;
    }
    this.cancelLookup(side);
    const lookup = side.lookup = {id, tail, question:frame.question};
    const current = () => this.owns(side) && side.lookup === lookup && !side.leaving &&
      side.phase === "active" && side.frame.threadId === id;
    const read = async retry => {
      if (!current()) return;
      try {
        const result = await Conversation.requestHistory({kind:"codex",host:side.session.host,id}, {tail:1});
        if (!current()) return;
        const turn = sideTranscript(result, side.frame);
        if (turn) {
          lookup.turn = turn;
          Object.assign(side.frame, turn);
          this.render();
          return;
        }
      } catch { /* Ephemeral side threads may have no readable log. */ }
      if (retry && current()) lookup.timer = setTimeout(() => read(false), 1200);
    };
    lookup.timer = setTimeout(() => read(true), 250);
  },
  observe(lines) {
    const view = activeView, kind = state.current.kind;
    let side = view.sideChat;
    const previous = side?.phase === "active" ? side.frame : null;
    const frame = sideFrame(kind, lines, terminal, previous, side?.question);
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
        const {question, answer} = side.frame;
        const history = [...(side.history || []), {question, answer}];
        let size = 0;
        for (let i = history.length - 1; i >= 0; i--) {
          size += history[i].question.length + history[i].answer.length;
          if (i < history.length - 1 && size > 128000) { history.splice(0, i + 1); break; }
        }
        side.history = history;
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
        if (!frame.answer && previous?.answer && frame.phase === "active" &&
            (!frame.threadId || !previous.threadId || frame.threadId === previous.threadId) &&
            (!frame.question || frame.question === side.frame.question)) {
          frame.question = side.frame.question;
          frame.answer = side.frame.answer;
        }
      }
      side.frame = frame;
      side.phase = frame.phase;
      side.key = frame.key;
      if (kind === "codex") this.recoverReply(side);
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
    this.cancelLookup(side);
    clearTimeout(side.timer);
    clearTimeout(side.settle);
    side.settle = null;
    side.leaving = false;
    if (["echo","waiting"].includes(side.phase)) side.phase = "check";
  },
  reset(view) {
    this.suspend(view);
    if (this.painted?.side === view.sideChat) this.painted = null;
    view.sideChat = null;
    if (view === activeView) {
      for (const id of ["side-history","side-prompt","side-answer"]) $(id).textContent = "";
    }
  },
};
