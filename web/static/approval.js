"use strict";

function readTerminalApproval(lines, kind) {
  const screen = lines.join("\n").trimEnd();
  const goalFooter = kind === "codex" && /^[ \t]*Replace goal\?[ \t]*$/im.test(screen)
    ? /\n[ \t]*(enter[ \t]+select[ \t]*[·•|][ \t]*esc[ \t]+back)$/i.exec(screen) : null;
  const footer = goalFooter || /\n[ \t]*((?:Press\s+enter\s+to\s+confirm\s+or\s+esc\s+to\s+cancel|Esc\s+to\s+cancel(?:\s*[·•|]\s*Tab\s+to\s+amend)?|(?:Enter|Return)\s+to\s+(?:select|submit|confirm|choose)[^\n]*)(?:\s*[·•|]\s*[^\n]+)?)$/i.exec(screen);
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
  const options = choices.map(({row, match}, index) => ({
    number: match[2],
    label: [match[3], ...above.slice(row + 1, choices[index + 1]?.row ?? above.length)]
      .map((line) => line.trim()).filter(Boolean).join(" "),
  }));
  const heading = above.slice(0, choices[0].row).join("\n").trimEnd();
  const goalHeading = goalFooter && [...heading.matchAll(/^[ \t]*Replace goal\?[ \t]*$/gim)].at(-1);
  const question = [...heading.matchAll(/^[ \t]*(?:(?:Would you like to|Do you want to|Do you approve|Allow|Tell (?:Claude|Codex))[^?]*\?)[ \t]*$/gim)].at(-1);
  const lastLines = heading.split("\n").slice(-12).join("\n").trim();
  const prompt = goalHeading || (kind === "codex" && question);
  const body = prompt ? heading.slice(prompt.index).trim() : lastLines;
  if (!body) return null;
  const title = goalHeading ? uiText("替换当前 Codex 目标？") : (kindName[kind] || uiText("终端")) + uiText(" 请求操作");
  return {title, body, options, selected,
    amend: /Tab\s+to\s+amend/i.test(footer[1]), escape: /\besc\b/i.test(footer[1]),
    truncated: /(?:\^a|ctrl\+a)\s+view all/i.test(body),
    key: JSON.stringify([kind, body, options]),
  };
}

const Approval = {
  current: null,
  operation: null,
  timer: null,
  controlsOpen: false,
  lines: [],

  init() {
    $("approval-details").addEventListener("click", () => this.extra("\x01"));
    $("approval-amend").addEventListener("click", () => this.extra("\t"));
    $("approval-cancel").addEventListener("click", () => this.extra("\x1b"));
    $("approval-native-open").addEventListener("click", () => this.toggleControls());
    $("approval-native-close").addEventListener("click", () => this.toggleControls(false));
    $("approval-native-keys").addEventListener("click", (event) => {
      const key = event.target.closest("button")?.dataset.approvalKey;
      const value = {Up: "\x1b[A", Down: "\x1b[B", Left: "\x1b[D", Right: "\x1b[C",
        Tab: "\t", Esc: "\x1b", Space: " ", Enter: "\r"}[key];
      if (value && this.canWrite()) inputBytes(value);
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
    $("approval").hidden = !next && !this.controlsOpen;
    if (this.controlsOpen) $("approval-native-preview").textContent = lines.join("\n").trimEnd();
  },

  reset() {
    this.controlsOpen = false;
    $("approval-native").hidden = true;
    $("approval-native-open").textContent = uiText("更多操作");
    $("approval-input").value = "";
    this.update(null, []);
  },

  toggleControls(open = !this.controlsOpen) {
    if (open && !this.canWrite()) return;
    this.controlsOpen = open;
    $("approval-native").hidden = !open;
    $("approval-native-open").textContent = open ? uiText("收起操作键") : uiText("更多操作");
    this.update(this.current, this.lines);
  },

  canWrite() {
    return state.current?.attached && socket?.readyState === WebSocket.OPEN;
  },

  liveMenu() {
    if (!this.canWrite() || activeView.terminalWrites) return null;
    return readTerminalApproval(terminalScreen(), state.current.kind);
  },

  extra(key) {
    if (this.operation || !this.current || this.liveMenu()?.key !== this.current.key) {
      notice(uiText("审批已更新，请核对当前请求。"));
      return;
    }
    if (key !== "\x1b") this.toggleControls(true);
    inputBytes(key);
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
      if (/\b(?:type|tell|write|custom|other|feedback|amend)\b/i.test(final.options[index].label)) {
        this.toggleControls(true);
      }
      if (!inputBytes("\r")) return;
      submitted = true;
      this.timer = setTimeout(() => {
        if (!active()) return;
        this.operation = null;
        this.setBusy(false, uiText("仍在等待终端确认"));
      }, 3200);
    } finally {
      if (active() && !submitted) {
        this.operation = null;
        this.setBusy(false, uiText("选择未提交，请重新确认"));
      }
    }
  },
};
