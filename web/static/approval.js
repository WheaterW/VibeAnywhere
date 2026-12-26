"use strict";

function readTerminalApproval(lines, kind, term) {
  // Join only terminal soft wraps. Hard newlines separate menu items.
  const buffer = term?.buffer?.active;
  const screen = lines.map((line, row) =>
    !row || buffer?.getLine(buffer.baseY + row)?.isWrapped ? line : "\n" + line).join("").trimEnd();
  const goalFooter = kind === "codex" && /^[ \t]*Replace goal\?[ \t]*$/im.test(screen)
    ? /\n[ \t]*(enter[ \t]+select[ \t]*[·•|][ \t]*esc[ \t]+back)$/i.exec(screen) : null;
  const codexQuestion = kind === "codex" &&
    /\n[ \t]*((?:tab to add notes\s*[|·]\s*)?enter to submit (?:answer|all)(?:\s*[|·]\s*(?:←\/→ to navigate questions|esc to interrupt))*)$/i.exec(screen);
  const review = kind === "claude" && /\n\s*Review your answers\b[\s\S]*Ready to submit your answers\?\s*(?:❯\s*)?1\. Submit answers\s*(?:❯\s*)?2\. Cancel$/i.test(screen);
  const footer = goalFooter || codexQuestion || (review && {index: screen.length, 1: ""}) || /\n[ \t]*((?:Press\s+enter\s+to\s+confirm\s+or\s+esc\s+to\s+cancel|Esc\s+to\s+cancel(?:\s*[·•|]\s*Tab\s+to\s+amend)?|(?:Enter|Return)\s+to\s+(?:select|submit|confirm|choose)[^\n]*)(?:\s*[·•|]\s*[^\n]+)?)$/i.exec(screen);
  if (!footer) return null;
  const above = screen.slice(0, footer.index).split("\n");
  const numbered = /^[ \t]*([›»❯>→▸▶])?[ \t]*(\d{1,2})[.)][ \t]+(\S.*)$/;
  const menu = above.map((line, row) => ({row, match: numbered.exec(line)})).filter((line) => line.match);
  let start = menu.length - 1;
  if (start < 1) return null;
  while (start > 0 && Number(menu[start - 1].match[2]) + 1 === Number(menu[start].match[2])
      && menu[start].row - menu[start - 1].row <= 6) start--;
  const choices = menu.slice(start);
  if (choices.length < 2 || choices.filter(({match}) => match[1]).length !== 1) return null;
  const selected = choices.findIndex(({match}) => match[1]);
  const claudeQuestion = kind === "claude" && /Tab\/Arrow keys to navigate/i.test(footer[1]);
  const check = /^\[[ ✔✓xX]\]/u;
  const options = choices.map(({row, match}, index) => ({
    number: match[2],
    label: [match[3], ...above.slice(row + 1, choices[index + 1]?.row ?? above.length)]
      .map((line) => line.trim()).filter(line => line && !(claudeQuestion && /^(?:─{4,}|Submit)$/.test(line))).join(" "),
  }));
  const heading = above.slice(0, choices[0].row).join("\n").trimEnd();
  const page = codexQuestion && [...heading.matchAll(/^[ \t]*Question \d+\/\d+\b.*$/gim)].at(-1);
  if (codexQuestion && !page) return null;
  const tabs = (review || claudeQuestion) && [...heading.matchAll(/^[ \t]*←.*✔ Submit\s*→[ \t]*$/gim)].at(-1);
  const goalHeading = goalFooter && [...heading.matchAll(/^[ \t]*Replace goal\?[ \t]*$/gim)].at(-1);
  const question = [...heading.matchAll(/^[ \t]*(?:(?:Would you like to|Do you want to|Do you approve|Allow|Tell (?:Claude|Codex))[^?]*\?)[ \t]*$/gim)].at(-1);
  const lastLines = heading.split("\n").slice(-12).join("\n").trim();
  const prompt = tabs || page || goalHeading || (kind === "codex" && question);
  const body = prompt ? heading.slice(prompt.index).trim() : lastLines;
  if (!body) return null;
  const title = goalHeading ? uiText("替换当前 Codex 目标？") : (kindName[kind] || uiText("终端")) + uiText(" 请求操作");
  const multi = options.some(option => check.test(option.label));
  const confirm = codexQuestion ? (/submit all/i.test(footer[1]) ? "all" : "answer") : null;
  const navigate = Boolean(!review && tabs || codexQuestion && /navigate questions/i.test(footer[1]));
  return {title: page || tabs || review ? uiText("回答问题") : title, body, options, selected,
    confirm, navigate, multi, notes: Boolean(codexQuestion && /tab to add notes/i.test(footer[1])),
    amend: /Tab\s+to\s+amend/i.test(footer[1]), escape: !codexQuestion && /\besc\b/i.test(footer[1]),
    truncated: /(?:\^a|ctrl\+a)\s+view all/i.test(body),
    key: JSON.stringify([kind, body, options, footer[1]]),
  };
}

// Advertise shortcuts only in the live queue, never from an old transcript.
function queueHint(lines, kind) {
  const last = (rows, pattern) => rows.lastIndexOf(rows.findLast(line => pattern.test(line)));
  const rule = /^\s*[─━]{4,}\s*$/u;
  if (kind === "claude") {
    const end = last(lines, rule);
    if (end < 3 || !rule.test(lines[end - 2]) ||
        !/^\s*❯\s+Press up to edit queued messages\s*$/i.test(lines[end - 1])) return null;
    const rows = [];
    for (let i = end - 3; i >= 0; i--) {
      const match = /^\s+❯\s(.*)$/u.exec(lines[i]);
      if (!match) break;
      rows.unshift(match[1]);
    }
    return {label: uiText("取回排队消息"), key: "\x1b[A", queued: rows.join("\n")};
  }
  if (kind === "codex") {
    const prompt = last(lines, /^\s*[›»](?:\s|$)/u);
    if (prompt < 3) return null;
    const queue = lines.slice(Math.max(0, prompt - 16), prompt).map(line => line.trim()).filter(line => line && !rule.test(line));
    const at = last(queue, /^[•●]\s+Queued follow-up inputs$/i);
    if (at < 0 || !queue.slice(at + 1).some(line => /^\?\s*\d+ questions?$/i.test(line)) ||
        !/^shift\+← to answer$/i.test(queue.at(-1))) return null;
    return {label: uiText("回答问题"), key: "\x1b[1;2D", queued: queue.slice(at).join("\n")};
  }
  return null;
}

const Approval = {
  current: null,
  operation: null,
  timer: null,
  controlsOpen: false,
  lines: [],

  init() {
    $("approval-edit-apply").addEventListener("click", () => this.replaceQueued());
    $("approval-edit-manual").addEventListener("click", () => this.closeEdit());
    $("approval-details").addEventListener("click", () => this.extra("\x01"));
    $("approval-amend").addEventListener("click", () => this.extra("\t"));
    $("approval-cancel").addEventListener("click", () => this.extra("\x1b"));
    $("approval-native-open").addEventListener("click", () => this.toggleControls());
    $("approval-native-close").addEventListener("click", () => this.toggleControls(false));
    $("approval-native-keys").addEventListener("click", (event) => {
      const key = event.target.closest("button")?.dataset.approvalKey;
      const value = {Up: "\x1b[A", Down: "\x1b[B", Left: "\x1b[D", Right: "\x1b[C",
        Backspace: "\x7f", BackTab: "\x1b[Z", Tab: "\t", Esc: "\x1b", Space: " ", Enter: "\r"}[key];
      if (!value || !this.canWrite() || this.operation || !inputBytes(value)) return;
      if (key === "Enter" || key === "Esc") this.toggleControls(false);
    });
    $("approval-reply").addEventListener("submit", (event) => {
      event.preventDefault();
      const input = $("approval-input");
      if (!input.value || !this.canWrite()) return;
      terminal.paste(input.value);
      input.value = "";
    });
  },

  update(next, lines) {
    this.lines = lines;
    if (next && this.edit) this.closeEdit();
    if (this.controlsOpen && next && this.current?.key !== next.key && !$("approval-input").value) {
      this.controlsOpen = false;
      $("approval-native").hidden = true;
      $("approval-native-open").textContent = uiText("更多操作");
    }
    if (this.current?.key !== next?.key) {
      clearTimeout(this.timer);
      this.operation = null;
      this.current = next;
      $("approval-menu").hidden = !next;
      $("approval-state").textContent = "";
      if (next) {
        $("approval-title").textContent = next.title;
        $("approval-preview").textContent = next.body;
        $("approval-preview").scrollTop = 0;
        $("approval-options").replaceChildren(...next.options.map(({number, label}, index) =>
          button(number + ". " + label, "secondary", () => this.choose(index))));
        const actions = $("question-actions");
        actions.replaceChildren();
        const add = (label, key) => actions.append(button(label, "text-button", () => this.questionKey(next.key, key)));
        if (next.navigate) {
          add(uiText("上一题"), "\x1b[D");
          add(uiText("下一题"), "\x1b[C");
        }
        if (next.notes) add(uiText("补充说明"), "\t");
        if (next.confirm) add(next.confirm === "all" ? uiText("提交全部") : uiText("提交本题"), "\r");
        if (next.multi && next.navigate) actions.append(element("small", "", uiText("多选后按下一题核对")));
        $("approval-details").hidden = !next.truncated;
        $("approval-amend").hidden = !next.amend;
        $("approval-cancel").hidden = !next.escape;
        this.setBusy(false);
      }
    } else this.current = next;
    if (next) {
      for (const [index, control] of [...$("approval-options").children].entries()) {
        control.classList.toggle("primary", index === next.selected);
        control.classList.toggle("secondary", index !== next.selected);
      }
    }
    const hint = !next && !this.controlsOpen && lines.length && state.current?.attached && !activeView.agentLock
      ? queueHint(lines, state.current.kind) : null;
    const hints = $("approval-hints");
    const signature = JSON.stringify(hint);
    if (signature !== this.hintSignature || this.hintSocket !== socket) {
      this.hintSignature = signature;
      this.hintSocket = socket;
      hints.hidden = !hint;
      hints.replaceChildren();
      if (hint) {
        const channel = socket;
        const action = button(hint.label, "text-button", () => {
          if (this.operation || !this.canWrite() || channel !== socket || activeView.terminalWrites ||
              JSON.stringify(queueHint(terminalScreen(), state.current.kind)) !== signature) {
            notice(uiText("按键提示已变化，请重新核对。"));
            return;
          }
          if (!inputBytes(hint.key)) return;
          action.disabled = true;
          setTimeout(() => { action.disabled = false; }, 2500);
          if (state.current.kind === "claude") {
            this.toggleControls(true);
            this.recall(channel, hint.queued);
          }
        });
        hints.append(action);
      }
    }
    $("approval").hidden = !next && !this.controlsOpen && !hint;
    if (this.controlsOpen) {
      const preview = $("approval-native-preview");
      const bottom = preview.scrollTop + preview.clientHeight >= preview.scrollHeight - 6;
      preview.textContent = lines.join("\n").trimEnd();
      if (bottom) preview.scrollTop = preview.scrollHeight;
    }
  },

  reset() {
    this.closeEdit();
    this.controlsOpen = false;
    $("approval-native").hidden = true;
    $("approval-native-open").textContent = uiText("更多操作");
    $("approval-input").value = "";
    this.update(null, []);
  },

  toggleControls(open = !this.controlsOpen) {
    if (open && !this.canWrite()) return;
    if (!open) this.closeEdit();
    this.controlsOpen = open;
    $("approval-native").hidden = !open;
    $("approval-native-open").textContent = open ? uiText("收起操作键") : uiText("更多操作");
    this.update(this.current, this.lines);
    if (open) {
      const preview = $("approval-native-preview");
      preview.scrollTop = preview.scrollHeight;
      $("approval").scrollTop = $("approval").scrollHeight;
    }
  },

  canWrite() {
    return state.current?.attached && socket === activeView.socket && socket?.readyState === WebSocket.OPEN &&
      !activeView.nativeLocked && !activeView.agentLock && !activeView.submission && !activeView.slashInFlight;
  },

  liveMenu() {
    if (!this.canWrite() || activeView.terminalWrites) return null;
    return readTerminalApproval(terminalScreen(), state.current.kind, terminal);
  },

  closeEdit() {
    this.edit = null;
    $("approval-edit").hidden = true;
    $("approval-edit-text").value = "";
    $("approval-reply").hidden = false;
    $("approval-native-keys").hidden = false;
  },

  // Recall is a native Up action. Never infer the contents of a folded paste,
  // offscreen queue, wrapped input, or a prompt whose cursor is not at the end.
  editBuffer(edit) {
    if (this.edit !== edit || this.current || !this.canWrite() || socket !== edit.channel ||
        state.current.token !== edit.token || activeView.terminalWrites || !this.controlsOpen) return null;
    const buffer = terminal.buffer.active;
    const lines = terminalScreen();
    const row = buffer.cursorY;
    if (!terminalInputDivider.test(lines[row + 1] || "")) return null;
    const composer = claudeComposer(terminal);
    if (!composer) return null;
    if (composer.empty) return "";
    const line = buffer.getLine(buffer.baseY + row);
    if (!line || line.translateToString(true, buffer.cursorX).trim() ||
        line.translateToString(true, 0, buffer.cursorX).trimEnd() !== lines[row].trimEnd()) return null;
    return composer.text.replace(/\n  /g, "\n");
  },

  async waitBuffer(edit, expected) {
    const deadline = performance.now() + 2200;
    while (this.edit === edit && performance.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 40));
      if (this.editBuffer(edit) === expected) return true;
    }
    return false;
  },

  async recall(channel, queued) {
    if (!Intl.Segmenter || !queued || queued.length > 1024 || /\[Pasted text|…|\s$/u.test(queued)) return;
    const edit = this.edit = {channel, token: state.current.token, queued};
    if (!await this.waitBuffer(edit, queued) || this.edit !== edit) return;
    $("approval-edit-text").value = queued;
    $("approval-edit").hidden = false;
    $("approval-reply").hidden = true;
    $("approval-native-keys").hidden = true;
    $("approval").scrollTop = $("approval").scrollHeight;
  },

  async replaceQueued() {
    const edit = this.edit;
    const input = $("approval-edit-text");
    if (!edit || edit.busy || !input.value.trim()) return;
    const value = input.value;
    const changed = () => notice(uiText("按键提示已变化，请重新核对。"));
    if (this.editBuffer(edit) !== edit.queued || /[\x00-\x09\x0b-\x1f\x7f]/.test(value)) return changed();
    edit.busy = true;
    input.readOnly = true;
    try {
      // Backspace only the changed suffix. Ctrl+U on Claude can leave earlier lines.
      const split = text => Array.from(new Intl.Segmenter().segment(text), part => part.segment);
      const before = split(edit.queued), after = split(value);
      let keep = 0;
      while (keep < before.length && before[keep] === after[keep]) keep++;
      while (keep > 0 && /\s/u.test(before[keep - 1])) keep--;
      const prefix = before.slice(0, keep).join("");
      if (keep !== before.length && (!inputBytes("\x7f".repeat(before.length - keep)) ||
          !await this.waitBuffer(edit, prefix))) {
        if (this.edit === edit) changed();
        return;
      }
      if (this.edit !== edit || this.editBuffer(edit) !== prefix) return;
      if (after.length > keep) terminal.paste(after.slice(keep).join(""));
      if (!await this.waitBuffer(edit, value)) {
        if (this.edit === edit) changed();
        return;
      }
      this.closeEdit(); // Enter remains a separate user action.
    } finally {
      edit.busy = false;
      input.readOnly = false;
    }
  },

  questionKey(expected, key) {
    const live = this.liveMenu();
    if (this.operation || !live || live.key !== expected || live.selected !== this.current?.selected) {
      notice(uiText("按键提示已变化，请重新核对。"));
      return;
    }
    if (key === "\t") this.toggleControls(true);
    if (!inputBytes(key)) return;
    this.lockUntilChange();
  },

  lockUntilChange() {
    const operation = this.operation = {};
    this.setBusy(true, uiText("正在提交…"));
    this.timer = setTimeout(() => {
      if (operation !== this.operation) return;
      this.operation = null;
      this.setBusy(false, uiText("仍在等待终端确认"));
    }, 3200);
  },

  extra(key) {
    if (this.operation || !this.current || this.liveMenu()?.key !== this.current.key) {
      notice(uiText("审批已更新，请核对当前请求。"));
      return;
    }
    if (key !== "\x1b") this.toggleControls(true);
    if (inputBytes(key)) this.lockUntilChange();
  },

  setBusy(busy, status = "") {
    $("approval-state").textContent = status;
    for (const control of $("approval-menu").querySelectorAll("button")) control.disabled = busy;
  },

  async choose(index) {
    if (this.operation || !this.current) return;
    const current = this.liveMenu();
    if (!current || current.key !== this.current.key) {
      notice(uiText("审批已更新，请核对当前请求。"));
      return;
    }
    const channel = socket;
    const expectedKey = current.key;
    const operation = this.operation = {};
    const active = () => socket === channel && this.operation === operation;
    this.setBusy(true, uiText("正在提交…"));
    let selected = current.selected;
    let submitted = false;
    try {
      while (selected !== index) {
        const direction = Math.sign(index - selected);
        const before = this.liveMenu();
        if (!active() || before?.key !== expectedKey || before.selected !== selected
            || !inputBytes(direction > 0 ? "\x1b[B" : "\x1b[A")) return;
        const deadline = performance.now() + 1500;
        let advanced = false;
        while (active() && performance.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 40));
          if (!active()) return;
          const after = this.liveMenu();
          if (!after) continue;
          if (after.key !== expectedKey) return;
          if (after.selected === selected) continue;
          if (after.selected !== selected + direction) return;
          selected = after.selected;
          advanced = true;
          break;
        }
        if (!advanced) return;
      }
      const final = this.liveMenu();
      if (!active() || final?.key !== expectedKey || final.selected !== index) return;
      if (final.confirm) {
        this.operation = null;
        this.setBusy(false, uiText("已选中，请确认提交"));
        return;
      }
      if (/\b(?:type|tell|write|custom|other|feedback|amend)\b/i.test(final.options[index].label)) {
        this.toggleControls(true);
      }
      const toggle = final.multi && /^\[[ ✔✓xX]\]/u.test(final.options[index].label);
      if (!inputBytes(toggle ? " " : "\r")) return;
      submitted = true;
      this.lockUntilChange();
    } finally {
      if (active() && !submitted) {
        this.operation = null;
        this.setBusy(false, uiText("选择未提交，请重新确认"));
      }
    }
  },
};
