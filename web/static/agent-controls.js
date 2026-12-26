"use strict";

// Parse only recognizable CLI controls. Never copy arbitrary terminal output
// into the panel, and never infer an account quota from a context percentage.
function agentFooter(lines, kind, id) {
  for (const line of lines.filter(line => line.trim()).slice(-8).reverse()) {
    const match = kind === "codex" ?
      /^\s*[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\s*[·•|]\s*([^·•|]{1,90})(?:[·•|]|$)/i.exec(line) :
      /^\s*(?:Model|模型)\s*[:：]\s*([^·•|]{1,90})(?:[·•|]|$)/i.exec(line);
    if (match && kind === "codex" && id && !line.trimStart().startsWith(id)) return "";
    if (match && !/[…]/.test(match[1])) {
      const effort = kind !== "codex" && /[·•|]\s*(?:reasoning |thinking )?(?:effort|level|思考强度)\s*[:：]\s*([\w-]{1,24})\b/i.exec(line);
      return match[1].trim() + (effort ? " · " + effort[1] : "");
    }
  }
  return "";
}

function agentMenu(lines) {
  const rows = lines.slice(-50).map(line => line.trim().replace(/^[│┃]\s*|\s*[│┃]$/g, ""));
  while (rows.length && !rows.at(-1)) rows.pop();
  const title = /^(?:select|choose|switch|change|set|pick)\s+(?:(?:a|your|the)\s+)?(model|(?:reasoning\s+)?effort|reasoning level|thinking level|fast mode)\b/i;
  const heading = rows.findLast(row => title.test(row));
  if (!heading) return null;
  const body = rows.slice(rows.lastIndexOf(heading) + 1);
  const footer = body.findLast(row => /\b(?:esc|escape)\b.*(?:back|cancel|close|exit)/i.test(row));
  if (!footer || body.at(-1) !== footer || !/\benter\b/i.test(body.slice(-5).join(" "))) return null;
  const part = body.slice(0, -1);
  if (/(?:approv|permission|allow |proceed|trust |run this|confirm action|would you like|do you want)/i.test(part.join(" "))) return null;
  const options = [];
  for (const row of part) {
    const m = /^([›»❯>→▸▶])?\s*(\d{1,2})[.)]\s+(.{1,240})$/.exec(row);
    if (!m) continue;
    if (options.length && Number(m[2]) !== options.at(-1).number + 1) return null;
    options.push({label: m[3], number: Number(m[2]), selected: !!m[1]});
  }
  if (options.length < 2 || options.filter(o => o.selected).length !== 1) return null;
  return {heading, options, selected: options.findIndex(o => o.selected),
    key: JSON.stringify([heading, options.map(o => [o.number, o.label])])};
}

function usageRows(lines) {
  const rows = [];
  let window = "";
  for (const raw of lines.slice(-40)) {
    const line = raw.replace(/[│┃]/g, "").trim();
    const label = /^(current session|current week[^:]*|weekly limit|daily limit|(?:\d+\s*[hd]|week(?:ly)?|day|monthly)\s+limit|quota|usage|session limit)\b/i.exec(line);
    if (label) window = label[0].slice(0, 65);
    if (/context|tokens/i.test(line)) { window = ""; continue; }
    const value = /(\d{1,3}(?:\.\d+)?)\s*%\s*(left|remaining|used|consumed)/i.exec(line);
    if (window && value && +value[1] <= 100) {
      rows.push({name: window, remaining: /used|consumed/i.test(value[2]) ? 100 - Number(value[1]) : +value[1]});
      window = "";
    }
    const reset = /\b(resets?\s+[^)]{1,75})/i.exec(line);
    if (reset && rows.length && !rows.at(-1).resetText) rows.at(-1).resetText = reset[1];
  }
  // /status can print the same window again in the visible scrollback.
  return [...new Map(rows.map(row => [row.name.toLowerCase(), row])).values()];
}

function usageOverlay(lines) {
  const tail = lines.filter(s => s.trim()).slice(-10);
  const footer = tail.slice(-2).join(" ");
  if (!/\besc(?:ape)? (?:to )?(?:cancel|close|exit|go back|dismiss)\b/i.test(footer)) return false;
  if (/approval|allow |trust |would you like|do you want|enter to (?:select|confirm|submit)|esc to interrupt/i.test(tail.join(" "))) return false;
  return usageRows(lines).length > 0 || tail.some(s => /^\s*(?:[│┃]\s*)?(?:usage|current session|current week|status\s+config\s+usage)\s*$/i.test(s));
}

const AgentControls = {
  current: null,
  busy(lines) {
    return /\besc to (?:interrupt|cancel)\b/i.test(lines.filter(line => line.trim()).slice(-15).join(" "));
  },
  owns(ctx) {
    return ctx && ctx.session === state.current && ctx.view === activeView &&
      ctx.socket === activeView.socket && ctx.token === state.current.token && ctx.id === state.current.id &&
      ctx.host === state.current.host;
  },
  valid(ctx) {
    return this.owns(ctx) && ctx === this.current && $("agent-dialog").open;
  },
  streaming() {
    return Conversation.session === state.current && Conversation.liveReply && !Conversation.liveReply.finished;
  },
  toolbar() {
    const session = state.current;
    const ctx = this.current;
    if (ctx && !this.valid(ctx)) this.close();
    if (this.exiting && !this.owns(this.exiting)) this.finishExit();
    if (!session || session.kind === "shell" || !session.attached) {
      $("agent-more").hidden = $("agent-running").hidden = true;
      $("footer-actions").classList.remove("compact-agent");
      return;
    }
    const chat = $("terminal-wrap").hidden;
    $("footer-actions").classList.toggle("compact-agent", chat);
    $("agent-more").hidden = false;
    const view = activeView;
    const info = this.info(view);
    const model = $("shortcut-model");
    const name = view.agentModel || uiText("模型");
    model.textContent = name + " ▾";
    model.title = name + " · " + uiText("模型 / 思考强度");
    if (chat) model.disabled = false;
    const usage = $("shortcut-usage");
    const window = info?.windows?.[0];
    const duration = window?.minutes && window.minutes % 60 === 0 ? uiText("{0} 小时", window.minutes / 60) + " · " : "";
    usage.textContent = window && (!window.reset || window.reset * 1000 > Date.now()) ?
      duration + uiText("剩余 {0}%", Math.round(window.remaining)) : uiText("用量");
    usage.title = uiText("额度与上下文");
    if (chat) usage.disabled = false;
    $("interrupt-session").textContent = chat ? uiText("停止") : "Ctrl+C";
    $("agent-running").hidden = !chat || !view.agentBusy || !!view.submission || !!view.terminalAttention;
    $("interrupt-session").hidden = chat && !view.agentBusy && !this.streaming() && !view.submission && !view.terminalAttention;
    this.history();
  },
  history() {
    const footer = $("footer-actions");
    if (!footer.classList.contains("compact-agent")) return;
    const show = Boolean(Conversation.anchored);
    $("previous-anchor").hidden = $("next-anchor").hidden = !show;
    const page = Conversation.page;
    $("latest-messages").hidden = !page || (page.end === page.total && Conversation.nearBottom());
  },
  info(view) {
    const info = view.agentInfo;
    return info?.id === state.current?.id && info?.kind === state.current?.kind ? info : null;
  },
  async load(ctx, refresh) {
    if (!this.valid(ctx) || !ctx.id || ctx.session.kind === "agy" || ctx.loading) return;
    ctx.loading = true;
    ctx.abort = new AbortController();
    const timeout = setTimeout(() => ctx.abort.abort(), 7000);
    this.render(ctx);
    try {
      const info = await api("/api/agent-info", {host: ctx.host, signal: ctx.abort.signal,
        params: {kind: ctx.session.kind, id: ctx.id, refresh: refresh ? 1 : 0}});
      if (this.valid(ctx) && !ctx.command && info.id === ctx.id && info.kind === ctx.session.kind) {
        ctx.view.agentInfo = info;
        ctx.error = "";
      }
    } catch { if (!ctx.command) ctx.error = uiText("读取失败，请重试。"); }
    finally {
      clearTimeout(timeout);
      ctx.loading = false;
      if (this.valid(ctx)) { this.toolbar(); this.render(ctx); }
    }
  },
  open(tab) {
    if (!state.current?.attached || !activeView || this.current || this.exiting) return;
    const ctx = this.current = {session: state.current, host: state.current.host, view: activeView,
      token: state.current.token, id: state.current.id, socket: activeView.socket, tab};
    const dialog = $("agent-dialog");
    dialog.showModal();
    this.render(ctx);
    if (tab !== "more") void this.load(ctx, tab === "usage");
  },
  close(cancel = false) {
    const ctx = this.current;
    if (!ctx) return;
    // The dialog may close while the slash command or an arrow is in flight.
    // Keep ownership until the CLI leaves this picker, including a parent menu.
    if (cancel && this.valid(ctx) && ctx.command && (ctx.phase !== "unknown" || ctx.usageOverlay) &&
        (ctx.phase !== "result" || ctx.usageOverlay)) {
      this.exiting = ctx;
      ctx.dismissed = new Set();
      ctx.exitTimeout = setTimeout(() => {
        if (ctx === this.exiting) this.finishExit();
      }, 2800);
    }
    this.current = null;
    clearTimeout(ctx.timer);
    ctx.abort?.abort();
    ctx.view.agentLock = this.exiting === ctx;
    if (this.exiting === ctx) this.exitFrame(terminalScreen());
    if ($("agent-dialog").open) $("agent-dialog").close();
    if (ctx.view === activeView) updateConnectionControls();
  },
  finishExit() {
    const ctx = this.exiting;
    if (!ctx) return false;
    this.exiting = null;
    clearTimeout(ctx.exitTimeout);
    ctx.view.agentLock = false;
    if (ctx.view === activeView) updateConnectionControls();
    return false;
  },
  exitFrame(lines) {
    const ctx = this.exiting;
    if (!this.owns(ctx) || !this.writable(ctx) || ctx.view.terminalTitleAttention || Approval.current) {
      return this.finishExit();
    }
    if (ctx.view.terminalWrites) return true;
    const kind = ctx.session.kind;
    const screen = lines.join("\n");
    const menu = agentMenu(lines);
    const usage = ctx.command === "usage" || ctx.command === "status";
    if (/\besc to interrupt\b/i.test(lines.filter(Boolean).slice(-4).join(" "))) return this.finishExit();
    if (menu && !usage && ctx.phase !== "echo") {
      if (ctx.phase === "confirm" && menu.key === ctx.previous && !ctx.dismissed.size) return true;
      if (ctx.dismissed.has(menu.key)) return true;
      const original = ctx.menu;
      const child = ctx.phase === "confirm" && menu.key !== ctx.previous &&
        /reasoning|effort|thinking/i.test(menu.heading);
      if (child) ctx.parentMenu = ctx.previous;
      const parent = ctx.dismissed.size && menu.key === ctx.parentMenu;
      const same = menu.key === original?.key && (menu.selected === original.selected ||
        (ctx.phase === "moving" && menu.selected === ctx.next));
      const expected = ctx.dismissed.size ? parent : child || ctx.phase === "response" || same;
      if (!expected) return this.finishExit();
      ctx.dismissed.add(menu.key);
      inputBytes(keys.Escape);
      return true;
    }
    if (readTerminalApproval(lines, kind, ctx.view.terminal)) return this.finishExit();
    if (usage && ctx.phase !== "echo" && screen !== ctx.before && usageOverlay(lines)) {
      if (!ctx.dismissed.size) {
        ctx.dismissed.add("usage");
        inputBytes(keys.Escape);
      }
      return true;
    }
    if (ctx.phase === "echo" && !ctx.dismissed.size && this.commandEcho(ctx, lines) &&
        !this.busy(lines) && !terminalPromptNeedsAttention(lines.slice(-12))) {
      // Only our exact, unsubmitted slash command is present.
      ctx.dismissed.add("echo");
      inputBytes("\x15");
      return true;
    }
    if (menu || terminalPromptNeedsAttention(lines.slice(-8))) return this.finishExit();
    if (!screen.trim()) return true;
    if (ctx.dismissed.size || screen !== ctx.before && ctx.phase !== "echo" &&
        lines.some(line => /^\s*[›»❯>](?:\s|$)/u.test(line))) return this.finishExit();
    return false;
  },
  commandEcho(ctx, lines) {
    const expected = "/" + ctx.command, term = ctx.view.terminal;
    return ctx.session.kind === "claude" ? claudeComposer(term)?.text === expected :
      ctx.session.kind === "codex" ? codexCommandAtCursor(term, expected) :
      lines[term.buffer.active.cursorY]?.trim().replace(/^[>❯]\s*/, "") === expected;
  },
  canControl(ctx) {
    return this.valid(ctx) && !ctx.view.terminalWrites && this.writable(ctx);
  },
  writable(ctx) {
    return ctx.socket?.readyState === WebSocket.OPEN && !ctx.view.firstFrameTimer &&
      !(ctx.id && ctx.view.observedCodexId && ctx.view.observedCodexId !== ctx.id) &&
      !ctx.view.nativeLocked && !ctx.view.submission && !ctx.view.slashInFlight &&
      !ctx.view.codexUpdate && !ctx.view.codexSide && !Approval.controlsOpen;
  },
  start(ctx, command) {
    if (!this.canControl(ctx) || ctx.command || !emptyNativePrompt() || Approval.current ||
        this.streaming() || this.busy(terminalScreen()) || waitingForAgy()) {
      ctx.error = uiText("请等当前任务结束，并确认终端输入框为空。");
      return this.render(ctx);
    }
    ctx.abort?.abort();
    ctx.command = command;
    ctx.before = terminalScreen().join("\n");
    ctx.error = "";
    ctx.view.agentLock = true;
    ctx.phase = "echo";
    const text = "/" + command;
    if (!inputBytes(ctx.session.kind === "codex" ? "\x1b[200~" + text + "\x1b[201~" : text)) return this.stop(ctx);
    this.wait(ctx);
    this.render(ctx);
  },
  wait(ctx) {
    clearTimeout(ctx.timer);
    ctx.timer = setTimeout(() => this.stop(ctx), 5500);
  },
  stop(ctx) {
    if (!this.valid(ctx)) return;
    clearTimeout(ctx.timer);
    if (ctx.phase === "echo" && this.canControl(ctx) && this.commandEcho(ctx, terminalScreen()) &&
        !this.busy(terminalScreen()) && !Approval.current && !terminalPromptNeedsAttention(terminalScreen().slice(-12))) {
      inputBytes("\x15");
    }
    ctx.phase = "unknown";
    ctx.target = null;
    ctx.error = uiText("未能确认 CLI 状态。请在终端核对，未自动重试。");
    this.render(ctx);
  },
  // Require a fresh frame for each cursor movement. Only an explicit click
  // on the selected option can submit it. No blind key sequences.
  choose(ctx, menu, index) {
    if (!this.canControl(ctx) || ctx.phase !== "menu") return;
    const live = agentMenu(terminalScreen());
    if (!live || live.key !== menu.key || live.selected !== menu.selected) return this.stop(ctx);
    ctx.target = index;
    ctx.expected = menu;
    ctx.phase = "moving";
    this.advance(ctx, live);
  },
  advance(ctx, menu) {
    if (!this.canControl(ctx) || menu.key !== ctx.expected.key) return this.stop(ctx);
    const delta = ctx.target - menu.selected;
    ctx.expected = menu;
    if (delta === 0) {
      ctx.menu = menu;
      ctx.phase = "menu";
      ctx.target = null;
      clearTimeout(ctx.timer);
      return this.render(ctx);
    }
    ctx.next = menu.selected + Math.sign(delta);
    inputBytes(delta > 0 ? keys.Down : keys.Up);
    this.wait(ctx);
    this.render(ctx);
  },
  confirm(ctx, menu) {
    if (!this.canControl(ctx) || ctx.phase !== "menu") return;
    const live = agentMenu(terminalScreen());
    if (!live || live.key !== menu.key || live.selected !== menu.selected) return this.stop(ctx);
    ctx.phase = "confirm";
    ctx.previous = live.key;
    ctx.previousModel = ctx.view.agentModel;
    ctx.before = terminalScreen().join("\n");
    inputBytes(keys.Enter);
    this.wait(ctx);
    this.render(ctx);
  },
  observe(lines) {
    const view = activeView, kind = state.current.kind, ctx = this.current;
    const busy = this.busy(lines) && !(ctx && agentMenu(lines));
    const name = agentFooter(lines, kind, state.current.id);
    if (busy && !view.agentBusy) {
      const pending = view.submission || view.lastDelivery?.pending;
      if (pending?.committed) Delivery.mark(pending, "running");
    }
    if (ctx && !this.valid(ctx)) this.close();
    if (busy !== view.agentBusy || (name && name !== view.agentModel)) {
      view.agentBusy = busy;
      if (name) view.agentModel = name;
      this.toolbar();
    }
    if (this.exiting) return this.exitFrame(lines);
    if (!this.valid(ctx) || !ctx.command || ctx.phase === "unknown") return false;
    const menu = agentMenu(lines);
    if (!this.canControl(ctx) || view.terminalTitleAttention || (!menu && readTerminalApproval(lines, kind, view.terminal))) {
      this.stop(ctx);
      this.close();
      return false;
    }
    if (menu && (!["model", "effort", "fast"].includes(ctx.command) || (ctx.command === "fast" && !/fast mode/i.test(menu.heading)) || ctx.phase === "echo")) {
      this.stop(ctx);
      return false;
    }
    if (ctx.phase === "echo") {
      const echo = this.commandEcho(ctx, lines);
      if (echo && !this.busy(lines) && !terminalPromptNeedsAttention(lines.slice(-12))) {
        if (ctx.command === "fast") {
          // An unsupported slash command could become an ordinary prompt.
          if (!lines.slice(-14).some(row => /^\s*[›»❯>▶]?\s*\/fast\s+\S/i.test(row) &&
              !ctx.before.split("\n").includes(row))) return;
          ctx.previousModel = view.agentModel;
        }
        ctx.phase = "response";
        ctx.before = lines.join("\n");
        inputBytes(keys.Enter);
        this.wait(ctx);
      }
    } else if (ctx.command === "usage" || ctx.command === "status") {
      const overlay = usageOverlay(lines);
      if (ctx.phase === "result") return false;
      if (overlay && lines.join("\n") !== ctx.before) ctx.usageOverlay = true;
      const windows = usageRows(lines);
      if (windows.length && lines.join("\n") !== ctx.before && (overlay ||
          JSON.stringify(windows) !== JSON.stringify(usageRows(ctx.before.split("\n"))))) {
        ctx.usageOverlay = overlay;
        view.agentInfo = {...this.info(view), id: ctx.id, kind, windows, updated: Date.now(), live: true};
        ctx.phase = "result";
        clearTimeout(ctx.timer);
        this.toolbar();
        this.render(ctx);
      }
    } else if (ctx.phase === "moving") {
      if (menu && menu.selected !== ctx.expected.selected) {
        if (menu.selected !== ctx.next) this.stop(ctx);
        else this.advance(ctx, menu);
      }
    } else if (menu && (ctx.phase !== "confirm" || menu.key !== ctx.previous)) {
      if (ctx.phase === "menu" && ctx.menu.key !== menu.key) return this.stop(ctx);
      if (ctx.phase !== "menu" || ctx.menu?.selected !== menu.selected) {
        if (ctx.phase === "confirm") ctx.parentMenu = ctx.previous;
        ctx.menu = menu;
        ctx.phase = "menu";
        clearTimeout(ctx.timer);
        this.render(ctx);
      }
    } else if (!menu && (ctx.phase === "confirm" || (ctx.phase === "response" && ctx.command === "fast")) && lines.join("\n") !== ctx.before) {
      const feedback = lines.slice(-14).map(s => s.trim()).findLast(s =>
        /^(?:[•●⎿]\s*)?(?:set (?:model|effort(?: level)?) to|(?:model|effort) changed to|fast mode(?: is(?: now)?)?) .{1,100}$/i.test(s) && !ctx.before.includes(s));
      if (!feedback && (!name || name === ctx.previousModel)) return;
      const confirmed = feedback?.match(/^(?:[•●⎿]\s*)?(?:set model to|model changed to) (.+)$/i);
      if (confirmed && !name && !confirmed[1].includes("…")) view.agentModel = confirmed[1];
      const effort = feedback?.match(/^(?:[•●⎿]\s*)?(?:set effort(?: level)? to|effort changed to) ([\w-]+)\.?$/i);
      if (effort && view.agentModel && !name) view.agentModel = view.agentModel.split(" · ")[0] + " · " + effort[1];
      ctx.feedback = feedback;
      this.toolbar();
      ctx.phase = "result";
      clearTimeout(ctx.timer);
      this.render(ctx);
    } else if (!menu && ctx.phase === "menu") this.stop(ctx);
    return !!menu && ctx.phase !== "unknown";
  },
  render(ctx) {
    if (!this.valid(ctx)) return;
    const body = $("agent-body"), kind = ctx.session.kind;
    const info = this.info(ctx.view);
    const nodes = [];
    const note = text => nodes.push(element("p", "agent-note", text));
    const action = (text, fn, css = "secondary") => nodes.push(button(text, css, fn));
    const shortcut = id => {
      const source = $(id);
      if (source.hidden || source.disabled) return;
      action(source.textContent.trim(), () => { this.close(); source.click(); });
    };
    $("agent-heading").textContent = ctx.tab === "model" ? uiText("模型 / 思考强度") :
      ctx.tab === "usage" ? uiText("额度与上下文") : uiText("更多操作");
    note(kindName[kind] + " · " + hostLabel(ctx.host));
    if (ctx.tab === "more") {
      action(uiText("操作当前提示"), () => { this.close(); Approval.toggleControls(true); });
      for (const id of ["open-anchors","shortcut-goal","shortcut-agy-fork","fork-current","interrupt-session"]) shortcut(id);
    } else if (ctx.tab === "model") {
      if (ctx.view.agentModel) nodes.push(element("strong", "", ctx.view.agentModel));
      if (info?.model) note(uiText("上次对话使用 {0}", [info.model, info.effort].filter(Boolean).join(" · ")));
      if (!ctx.command) {
        note(uiText("操作当前会话，生效范围以 CLI 确认为准。"));
        action(uiText("选择模型"), () => this.start(ctx, "model"), "primary");
        if (kind !== "agy") action(uiText("切换 Fast 模式"), () => this.start(ctx, "fast"));
        if (kind !== "codex") action(uiText("思考强度"), () => this.start(ctx, "effort"));
      } else if (ctx.phase === "menu") {
        const menu = ctx.menu;
        nodes.push(element("strong", "", menu.heading));
        menu.options.forEach((option, i) => {
          const row = button(option.label, "agent-option secondary", () => this.choose(ctx, menu, i));
          row.setAttribute("aria-pressed", option.selected);
          nodes.push(row);
        });
        action(uiText("确认选择"), () => this.confirm(ctx, menu), "primary");
      } else if (ctx.phase === "result") note(ctx.feedback || uiText("已读取当前会话状态。"));
    } else {
      if (info?.windows?.length) {
        for (const w of info.windows) {
          const label = w.name || (w.minutes ? (w.minutes % 60 === 0 ? uiText("{0} 小时", w.minutes / 60) :
            uiText("{0} 分钟", w.minutes)) : uiText("账号额度"));
          const expired = w.reset && w.reset * 1000 <= Date.now();
          nodes.push(element("strong", "", label + " · " + (expired ? uiText("已过期") : uiText("剩余 {0}%", w.remaining))));
          if (!expired) {
            const meter = element("progress");
            meter.max = 100; meter.value = w.remaining; meter.setAttribute("aria-label", label);
            nodes.push(meter);
          }
          if (w.resetText) note(w.resetText);
          else if (w.reset) note(uiText("重置时间 {0}", new Date(w.reset * 1000).toLocaleString()));
        }
        if (info.updated) note(uiText("数据时间 {0}", new Date(info.updated).toLocaleString()));
        if (!info.live) note(uiText("来自最近一次会话记录，实际余量可能已变化。"));
      } else if (!ctx.loading) note(uiText("暂无可用的账号额度数据。"));
      if (info?.context) note(uiText("上次上下文用量 {0} / {1} tokens", info.context.tokens, info.context.size));
      if (!ctx.command && !ctx.loading) {
        if (ctx.id && kind !== "agy") action(uiText("刷新"), () => this.load(ctx, true));
        action(uiText("向 CLI 查询 /{0}", usageCommands.get(kind)), () => this.start(ctx, usageCommands.get(kind)));
      }
    }
    if ((ctx.loading && !ctx.command) || ["echo","response","moving","confirm"].includes(ctx.phase)) note(uiText("正在读取会话状态…"));
    if (ctx.error) nodes.push(element("p", "error", ctx.error));
    if (ctx.tab !== "more") action(uiText("在终端操作"), () => { this.close(); displayMode("terminal"); }, "quiet");
    body.replaceChildren(...nodes);
  },
};
