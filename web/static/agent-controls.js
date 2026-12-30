"use strict";

// Parse only recognizable CLI controls. Never copy arbitrary terminal output
// into the panel, and never infer an account quota from a context percentage.
function agentFooter(lines, kind, id) {
  for (const line of lines.filter(line => line.trim()).slice(-8).reverse()) {
    if (kind === "agy") {
      const model = /(?:^|\s{3,})((?:Gemini|Claude|GPT|Orchestrator)[\w .()-]{1,65})\s*[·•]\s*(low|medium|high|xhigh|max|default)\s*$/i.exec(line);
      if (model) return model[1].trim() + " · " + model[2];
    }
    if (kind === "codex") {
      const short = /^\s*(gpt-[\w.-]+(?: [\w.-]+){0,3}\s+(?:minimal|low|medium|high|xhigh|extra high|max|ultra|default)(?: fast)?)\s*[·•]\s*[~/]/i.exec(line);
      if (short) return short[1];
    }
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

// Both CLIs can draw a horizontal gauge. Only map the pointer to a label
// when the scale, direction, selection and cancellation hints are visible.
function effortGauge(lines) {
  const rows = lines.slice(-18).map(line => line.replace(/^[│┃]|[│┃]$/g, " ").trimEnd());
  while (rows.length && !rows.at(-1)) rows.pop();
  const title = rows.findLast(row => /^\s*(?:(?:select|choose|set) )?(?:reasoning )?effort(?: level)?(?: for .+)?$/i.test(row));
  if (!title) return null;
  const body = rows.slice(rows.lastIndexOf(title) + 1);
  const help = body.slice(-2).join(" ");
  if (!/←.*→/u.test(help) || !/\benter\b.*(?:confirm|select|save)/i.test(help) ||
      !/\besc\b.*(?:back|cancel|close)/i.test(help) ||
      /approv|permission|interrupt|allow |trust |would you|do you|submit answer/i.test(body.join(" "))) return null;
  const track = body.findIndex(row => /^\s*[─━┆┊│┄═━•·●○╌\- ]*[▲◆▼][─━┆┊│┄═•·●○╌\- ]*$/u.test(row));
  if (track < 0 || !body[track + 1]) return null;
  const pointer = body[track].search(/[▲◆▼]/u);
  const labels = body[track + 1];
  const matches = [...labels.matchAll(/\b(?:minimal|low|medium|high|xhigh|max|ultracode)\b/gi)];
  if (matches.length < 2 || matches.map(m => m[0]).join(" ") !== labels.trim().replace(/\s+/g, " ")) return null;
  const hits = matches.filter(m => pointer >= m.index && pointer < m.index + m[0].length);
  if (hits.length !== 1 || new Set(matches.map(m => m[0].toLowerCase())).size !== matches.length) return null;
  const selected = matches.indexOf(hits[0]);
  const options = matches.map(([name], i) => ({name, label:name, selected:i === selected, number:i + 1}));
  return {type:"effort", heading:title.trim(), horizontal:true, options, selected,
    key:JSON.stringify(["gauge", title.trim(), options.map(o => o.name)])};
}

// AGY's searchable picker has two independent cursors. The model at the
// bottom is the committed value, not the highlighted row above the gauge.
function agyPicker(rows) {
  const start = rows.findLastIndex(row => /^switch model$/i.test(row));
  const end = rows.findLastIndex(row => /^Keyboard:/i.test(row));
  if (start < 0 || end <= start) return null;
  const help = rows.slice(end).join(" ");
  if (!/↑\s*\/\s*↓\s+Navigate.*\benter\s+(?:to\s+)?select\b.*\besc\s+(?:go\s+)?back\b/i.test(help) ||
      /approv|permission|interrupt|allow |trust |would you|do you|submit answer/i.test(rows.slice(start).join(" "))) return null;
  const body = rows.slice(start+1, end).filter(Boolean);
  if (!/^Search:\s*$/i.test(body.shift())) return null;
  if (/^[─━_]+$/u.test(body[0])) body.shift();
  const options = [];
  while (body.length && !/^Effort\b/i.test(body[0])) {
    const row = /^([>❯›▸▶])?\s*((?:Gemini|Claude|GPT|Orchestrator)\b[\w .()+/-]{0,100}?)(?:\s+\(current\))?$/i.exec(body.shift());
    if (!row) return null;
    const name = row[2].trim();
    options.push({name, label:name, number:options.length+1, selected:!!row[1]});
  }
  const names = options.map(o => o.name);
  if (options.length < 2 || new Set(names).size !== names.length || options.filter(o => o.selected).length !== 1) return null;
  let effort;
  if (body.length && /←\s*\/\s*→\s+Effort/i.test(help)) {
    const marks = body[0].match(/[●○◉⦿⊙◎◍]/gu) || [];
    const levels = (body[1] || "").toLowerCase().split(/\s+/);
    const selected = marks.findIndex(m => /[◉⦿⊙◎◍]/u.test(m));
    if (selected >= 0 && marks.length === levels.length && marks.length >= 2 &&
        marks.every((m,i) => i === selected || m === (i < selected ? "●" : "○")) &&
        levels.every(level => /^(?:minimal|low|medium|high|xhigh|max)$/.test(level)) &&
        new Set(levels).size === levels.length) effort = {levels, selected};
  }
  return {type:"model", heading:"Switch Model", combined:true, options, effort,
    selected:options.findIndex(o => o.selected), key:JSON.stringify(["agy", names])};
}

const agentPromptRisk = /(?:approv|permission|allow |proceed|trust |run this|confirm action|would you like|do you want)/i;

// On a short terminal Claude's title scrolls out and the scope hint wraps.
// Never fall back to Enter (changes the default) on a partial session hint.
function claudeModelRows(rows) {
  const start = rows.findLastIndex(row => /^(?:[❯›>]\s*)?1[.)]\s+Default\b/i.test(row));
  const footer = rows.findLastIndex(row => /^Enter to set\b/i.test(row));
  if (footer < 0 || footer < rows.length - 5) return rows;
  const hint = rows.slice(footer).join(" ").replace(/\s+/g, " ");
  if (!/^Enter to set as default\b/i.test(hint)) return rows;
  if (!/^Enter to set as default\s*[·•](?:\s*s to use this session only\s*[·•])?\s*Esc to cancel$/i.test(hint)) return null;
  const heading = rows.findLastIndex(row => /^(?:select|choose|switch) (?:a )?model\b/i.test(row));
  if (heading < 0 && (start < 0 || start >= footer ||
      !rows.slice(start,footer).some(row => /\beffort\b.*to adjust|\bCustom (?:Opus|Sonnet|Haiku)\b/i.test(row)))) return null;
  if (heading < 0 && rows.slice(0,start).some(row => agentPromptRisk.test(row))) return null;
  return ["Select model", ...rows.slice(heading >= 0 ? heading + 1 : start, footer), hint];
}

function agentMenu(lines, kind) {
  if (kind === "claude" || kind === "agy") {
    const gauge = effortGauge(lines);
    if (gauge) return gauge;
  }
  let rows = lines.slice(-50).map(line => line.trim().replace(/^[│┃]\s*|\s*[│┃]$/g, ""));
  while (rows.length && !rows.at(-1)) rows.pop();
  if (kind === "claude") {
    const question = claudeConfirmation(lines);
    if (question) {
      const switchTarget = /^Yes, switch to (.{1,150})$/i.exec(question.options[0].label)?.[1];
      if (!/^Switch model\?$/i.test(question.title) || !switchTarget ||
          !/^No, go back$/i.test(question.options[1].label) || agentPromptRisk.test(question.body)) return null;
      return {...question, type:"model", switchTarget};
    }
    rows = claudeModelRows(rows);
    if (!rows) return null;
  }
  if (kind === "agy" && rows.some(row => /^switch model$/i.test(row))) return agyPicker(rows);
  const title = /^(?:(?:select|choose|switch|change|set|pick)\s+(?:(?:a|your|the)\s+)?(?:(?:more|advanced|additional)\s+)?|more\s+)(models?|(?:reasoning\s+)?efforts?|(?:reasoning|thinking)(?: levels?| options?)?|fast mode)\b/i;
  const compact = /^(?:advanced reasoning|reasoning (?:level|effort)|(?:more )?models?)(?: for .+)?$/i;
  const heading = rows.findLast(row => title.test(row) || (kind === "codex" && compact.test(row)));
  // In short terminals the Codex title can be above the viewport. Require
  // the complete numbered GPT list, a current badge and the exact footer.
  if (!heading && kind === "codex" && /^enter select [·•] esc back$/i.test(rows.at(-1))) {
    const items = rows.slice(0, -1).filter(row => row && !/^[↑↓]$/.test(row));
    if (items.every(row => /^[›»]?\s*\d{1,2}\. GPT-[\w.-]+\b/i.test(row)) &&
        items.filter(row => /\(current\)/i.test(row)).length === 1) {
      return agentMenu(["Models", ...items, rows.at(-1)], kind);
    }
  }
  if (!heading) return null;
  const category = (title.exec(heading)?.[1] || heading.replace(/^more /i,"")).toLowerCase();
  const advanced = /^advanced reasoning\b/i.test(heading);
  const type = category.startsWith("model") ? "model" : category === "fast mode" ? "fast" : "effort";
  const body = rows.slice(rows.lastIndexOf(heading) + 1);
  const footer = body.at(-1);
  if (!/\besc(?:ape)?\b.*(?:back|cancel|close|exit)\b/i.test(footer) ||
      !/\b(?:enter|return)\b/i.test(body.slice(-3).join(" ")) || /interrupt|submit answer/i.test(footer)) return null;
  const part = body.slice(0, -1);
  if (agentPromptRisk.test(part.join(" "))) return null;
  const options = [];
  const unnumbered = kind === "agy" && type === "model" && /↑.*↓/u.test(footer) &&
    !part.some(row => /^[›»❯>→▸▶]?\s*\d+[.)]\s+/.test(row));
  for (const row of part) {
    if (unnumbered && !row) continue;
    const m = unnumbered ? /^([›»❯>→▸▶])?\s*((?:Gemini|Claude|GPT|Orchestrator|More models)\b.{0,150})$/i.exec(row) :
      /^([›»❯>→▸▶])?\s*(\d{1,2})[.)]\s+(.{1,240})$/.exec(row);
    if (unnumbered && !m) return null;
    if (!m) continue;
    const number = unnumbered ? options.length + 1 : Number(m[2]);
    const label = m.at(-1);
    if (options.length && number !== options.at(-1).number + 1) return null;
    const model = kind === "claude" && type === "model";
    const optionText = model ? label.replace(/\s+Custom (?:Opus|Sonnet|Haiku)\b.*$/i, "") : label;
    const checked = model && /[✔✓✅]\uFE0F?(?:\s|$)/u.test(optionText);
    const name = optionText.split(/\s{2,}/)[0].replace(/\s*\((?:current|default|recommended)\)/gi, "").replace(/\s*[✔✓✅]\uFE0F?$/u, "").trim();
    const more = /^more\s+(?:reasoning|thinking|effort|models?|levels?|options?)\b/i.test(name) ||
      /^(?:show |see )?more(?:\s*(?:…|\.{3}|[›→>]))?$/i.test(name);
    const back = /^(?:←\s*)?(?:go )?back(?: to (?:models?|reasoning levels?))?$/i.test(name);
    options.push({label, name, more, back, number, checked, selected: !!m[1]});
  }
  if (options.length < 2 || options.filter(o => o.selected).length !== 1) return null;
  // Status badges and the description column change while the TUI redraws.
  // Keep full labels for ambiguous rows so distinct choices never alias.
  const unique = new Set(options.map(o => o.name)).size === options.length;
  const checked = options.filter(o => o.checked);
  if (checked.length > 1) return null;
  const sessionOnly = kind === "claude" && type === "model" && /\bs to use this session only\b/i.test(footer);
  return {heading, type, advanced, options, sessionOnly, current:checked[0], selected: options.findIndex(o => o.selected),
    key: JSON.stringify([heading, sessionOnly, options.map(o => [o.number, unique ? o.name : o.label])])};
}

function agentChild(parent, menu) {
  if (!parent || parent.key === menu.key) return false;
  if (menu.switchTarget) return parent.type === "model" && !parent.switchTarget &&
    parent.options[parent.selected].name === menu.switchTarget;
  return parent.options[parent.selected].more ? menu.type === parent.type :
    parent.type === "model" && menu.type === "effort";
}

// A confirmed effort may return to the model list before the composer.
// Match the same parent and its current badge even if the panel already closed.
function codexAppliedParent(ctx, menu) {
  if (ctx.session.kind !== "codex" || ctx.phase !== "confirm" || ctx.stalled ||
      ctx.menu?.type !== "effort" || menu.type !== "model" || menu.key !== ctx.parents?.at(-1)) return false;
  const chosen = ctx.menu.options[ctx.menu.selected];
  const row = menu.options[menu.selected];
  return !chosen.more && !chosen.back && row.name === ctx.effortModel && /\(current\)/i.test(row.label);
}

function matchesEffort(menu, footer, parentModel) {
  if (!footer || menu?.type !== "effort") return false;
  const option = menu.options[menu.selected];
  const model = menu.heading.split(/ for /i)[1] || parentModel;
  if (!model || option.more || option.back) return false;
  const normalize = s => s.toLowerCase().replace(/\bextra[ -]high\b/g, "xhigh").replace(/\s+/g, " ").trim();
  return normalize(footer).replace(/ fast$/, "") === normalize(model + " " + option.name);
}

// AGY draws the selected slash suggestion below the editor. Its "esc to
// cancel" belongs to autocomplete, even if the hardware cursor is parked.
function agyCompletion(lines) {
  const divider = /^\s*[─━]{4,}\s*$/u;
  const bottom = lines.findLastIndex(row => divider.test(row));
  if (bottom < 2 || !divider.test(lines[bottom-2])) return "";
  const cmd = /^\s*[>❯]\s+\/(model|usage|effort|btw)\s*$/.exec(lines[bottom-1])?.[1];
  const tail = lines.slice(bottom+1).filter(row => row.trim());
  const selected = tail.filter(row => /^\s*[>❯›▶]\s*\//.test(row));
  if (!cmd || selected.length !== 1 || selected[0].trim().slice(1).trim().split(/\s+/)[0] !== "/" + cmd) return "";
  if (/\b(?:interrupt|approve|allow|permission|proceed|trust)\b/i.test(tail.join(" "))) return "";
  return cmd;
}

function quotaLabel(w, kind, count) {
  if (kind === "codex" && count === 1) return "";
  if (w.name) return [w.name, w.window].filter(Boolean).join(" · ");
  if (w.minutes === 7 * 24 * 60) return uiText("每周额度");
  if (!w.minutes) return uiText("账号额度");
  return w.minutes % 60 === 0 ? uiText("{0} 小时额度", w.minutes / 60) : uiText("{0} 分钟", w.minutes);
}

function quotaBeijingTime(timestamp) {
  // Live checks use milliseconds, while log snapshots use ISO timestamps.
  const time = typeof timestamp === "string" ? Date.parse(timestamp) : timestamp;
  const date = new Date(time + 8 * 3600 * 1000);
  if (!Number.isFinite(time) || !Number.isFinite(date.getTime())) return "";
  return date.toISOString().slice(0, 19).replace("T", " ") + " (UTC+8)";
}

function usageRows(lines) {
  const rows = [];
  let window = "";
  let group = "";
  let remainingBar = false;
  for (const raw of lines) {
    const line = raw.replace(/[│┃]/g, "").trim();
    if (!line) continue;
    // /usage renders the label, filled bar and reset time on separate lines.
    // Only accept an unqualified percentage immediately after "Remaining".
    const bar = remainingBar && /^(?:\[[\s█▉▊▋▌▍▎▏▓▒░━─#=.-]*\]\s*)?(\d{1,3}(?:\.\d+)?)\s*%$/u.exec(line);
    remainingBar = false;
    const family = /^(Gemini(?: models)?|Claude (?:and|&) GPT(?: models)?)\s*:?$/i.exec(line);
    if (family) { group = family[1]; window = ""; continue; }
    const label = /^(current session|current week(?:\s*\([^)]*\))?|weekly limit|daily limit|(?:(?:\d+|five)[- ]*(?:hours?|h|d)|week(?:ly)?|day|monthly)\s+limit|quota|usage|session limit)(?=\s|:|$)/i.exec(line);
    if (label) window = label[0].slice(0, 65);
    if (/context|tokens/i.test(line)) { window = ""; continue; }
    remainingBar = !!(group && label && /\blimit remaining:?$/i.test(line));
    const value = bar || /(\d{1,3}(?:\.\d+)?)\s*%\s*(left|remaining|used|consumed)/i.exec(line) ||
      /\bremaining\s*:?\s*(\d{1,3}(?:\.\d+)?)\s*%/i.exec(line);
    if (window && value && +value[1] <= 100) {
      rows.push({name: group ? group + " · " + window : window, remaining: /used|consumed/i.test(value[2]) ? 100 - Number(value[1]) : +value[1]});
      window = "";
    }
    const reset = /\b(resets?\s+[^)]{1,75}|refreshes in(?:\s+\d+[dhms]){1,4})/i.exec(line);
    if (reset && !window && rows.length && !rows.at(-1).resetText) rows.at(-1).resetText = reset[1];
  }
  // /status can print the same window again in the visible scrollback.
  return [...new Map(rows.map(row => [row.name.toLowerCase(), row])).values()];
}

// Look below the empty editor, never in an earlier answer or a slash suggestion.
function agyQuotaPage(lines) {
  const rule = /^\s*[─━]{4,}\s*$/u;
  const edge = lines.findLastIndex(row => rule.test(row));
  if (edge < 2 || !rule.test(lines[edge-2]) || !/^\s*[>❯]\s*$/.test(lines[edge-1])) return null;
  const body = lines.slice(edge+1);
  const title = body.findIndex(row => /^\s*[\u2500-\u257f⎿⌞]?\s*Models\s*&\s*Quota\s*$/iu.test(row));
  const counter = body.findLastIndex(row => /^\s*\(\d+\s*[-–—]\s*\d+ of \d+ lines\)\s*$/i.test(row));
  const footer = body.slice(counter >= 0 ? counter+1 : -3).join(" ");
  if (/approv|permission|interrupt|allow |trust |would you|do you|enter to (?:select|submit)/i.test(footer)) return null;
  const paging = counter >= 0 && /↑\s*\/\s*↓\s+Scroll.*\bpgup\/pgdown\s+Page\b/i.test(footer);
  if (counter >= 0 && !paging) return null;
  const [first,last,total] = paging ? body[counter].match(/\d+/g).map(Number) : [];
  if (paging && !(first > 0 && last >= first && total >= last && total <= 500)) return null;
  if (title < 0 && !(paging && first > 1) || title > 0 && body.slice(0,title).some(s => s.trim())) return null;
  const content = body.slice(title+1, counter >= 0 ? counter : undefined);
  return {content, first,last,total, canClose:/\besc(?:ape)?\s+(?:to\s+)?(?:cancel|dismiss|exit|close|(?:go )?back)\b/i.test(footer)};
}

function usageOverlay(lines) {
  const tail = lines.filter(s => s.trim()).slice(-10);
  const footer = tail.slice(-2).join(" ");
  if (!/\besc(?:ape)? (?:to )?(?:cancel|close|exit|go back|dismiss)\b/i.test(footer)) return false;
  if (/approval|allow |trust |would you like|do you want|enter to (?:select|confirm|submit)|esc to interrupt/i.test(tail.join(" "))) return false;
  return usageRows(lines).length > 0 || lines.slice(-32).some(s => /^\s*(?:[│┃]\s*)?(?:usage|model quotas?|current session|current week|(?:settings\s+)?status\s+config\s+usage(?:\s+stats)?)\s*$/i.test(s));
}

function fastUnavailable(lines) {
  const tail = lines.filter(s => s.trim()).slice(-10).map(s => s.trim());
  const start = tail.findLastIndex(s => /^↯?\s*Fast mode(?: \(research preview\))?$/i.test(s));
  return start >= 0 && /^esc to (?:cancel|close)$/i.test(tail.at(-1)) &&
    /\bfast mode is (?:currently )?unavailable\b/i.test(tail.slice(start + 1, -1).join(" ")) &&
    !/enter to|allow |approv|interrupt|trust |do you|would you/i.test(tail.slice(start).join(" "));
}

const AgentControls = {
  current: null,
  busy(lines) {
    if (state.current?.kind === "agy" && agyCompletion(lines)) return false;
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
  canInterrupt(ctx) {
    return this.valid(ctx) && ctx.session.attached && !ctx.view.firstFrameTimer &&
      ctx.socket?.readyState === WebSocket.OPEN;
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
      $("agent-more").hidden = !session?.attached;
      $("agent-running").hidden = true;
      $("footer-actions").classList.remove("compact-agent");
      return;
    }
    const chat = $("terminal-wrap").hidden;
    $("footer-actions").classList.toggle("compact-agent", chat);
    $("agent-more").hidden = false;
    const view = activeView;
    const model = $("shortcut-model");
    const name = view.agentModel?.replace(/ default$/i, "") || uiText("模型");
    model.textContent = name + " ▾";
    model.title = name + " · " + uiText("模型 / 思考强度");
    if (chat && !view.sideChat) model.disabled = false;
    if (chat) $("shortcut-usage").disabled = false;
    const fast = view.agentFast ?? (session.kind === "codex" && /\bfast\b/i.test(view.agentModel || ""));
    $("shortcut-fast").classList.toggle("enabled", fast);
    $("shortcut-fast").setAttribute("aria-pressed", String(fast));
    $("agent-running").hidden = !chat || !view.agentBusy || !!view.submission || !!view.terminalAttention;
    this.history();
  },
  history() {
    const footer = $("footer-actions");
    if (!footer.classList.contains("compact-agent")) return;
    const show = Boolean(Conversation.anchored);
    $("previous-anchor").hidden = $("next-anchor").hidden = !show;
  },
  info(view) {
    const info = view.agentInfo;
    return info?.id === state.current?.id && info?.kind === state.current?.kind ? info : null;
  },
  async queryUsage(ctx) {
    if (!this.valid(ctx) || ctx.loading || ctx.waitingUsage || ctx.command || ctx.quota) return;
    const kind = ctx.session.kind;
    const command = usageCommands.get(kind);
    if (!command) return;
    ctx.refreshNote = ctx.error = "";
    ctx.waitingUsage = true;
    ctx.usageVerified = false;
    // Check the writer RPC or account CLI first, even while a task runs.
    // Claude's history only has model metadata, so go straight to /usage.
    if (kind === "agy" || (kind === "codex" && ctx.id)) {
      const result = await this.load(ctx,true);
      if (result !== "unverified" || !this.valid(ctx) || ctx.command || ctx.quota) return;
    }
    this.render(ctx);
    this.start(ctx, command, {automatic:true});
  },
  async load(ctx, refresh) {
    if (!this.valid(ctx) || ctx.loading) return;
    const kind = ctx.session.kind;
    if (kind === "agy" ? !refresh : !ctx.id) return;
    ctx.loading = true;
    ctx.error = "";
    ctx.refreshNote = "";
    ctx.abort = new AbortController();
    const signal = ctx.abort.signal;
    const timeout = setTimeout(() => ctx.abort.abort(), 11000);
    const live = refresh && kind === "codex";
    this.render(ctx);
    let received = false, expired = false;
    const read = async refresh => {
      try {
        const info = await api("/api/agent-info", {host: ctx.host, signal,
          params: {kind, id: ctx.id || "", refresh: refresh ? 1 : 0, live_only: refresh ? 1 : 0}});
        if (!this.valid(ctx) || ctx.command || signal.aborted || info.id !== (ctx.id || "") || info.kind !== kind) return;
        received = true;
        const old = this.info(ctx.view);
        // Logs can update context and model metadata, but must never replace
        // a live quota, even one obtained before this panel was opened.
        const {windows, updated, live: fromLive, ...metadata} = info;
        const next = {...old, ...metadata, id:ctx.id};
        if (windows?.length && (fromLive || !old?.live)) {
          next.windows = windows;
          next.live = Boolean(fromLive);
          next.updated = updated ?? (fromLive ? Date.now() : undefined);
          if (fromLive) ctx.usageVerified = true;
        }
        ctx.view.agentInfo = next;
        this.render(ctx);
      } catch (error) {
        if (error.status === 401) expired = true;
      }
    };
    try {
      await Promise.all(live ? [read(false), read(true)] : [read(kind === "agy")]);
      if (!this.valid(ctx) || ctx.command || ctx.quota) return;
      if (expired) ctx.error = uiText("连接授权已过期，请在 App 中重新连接。");
      else if (!received) ctx.error = signal.aborted ? uiText("读取超时，请刷新重试。") : uiText("读取失败，请重试。");
      else if ((live || kind === "agy") && !ctx.usageVerified && !this.info(ctx.view)?.windows?.length) ctx.refreshNote = uiText("未获取到实时额度，请稍后刷新。");
      if (!expired) return ctx.usageVerified ? "live" : "unverified";
    }
    finally {
      clearTimeout(timeout);
      ctx.loading = false;
      // Keep the panel pending across the handoff to the terminal check.
      if (ctx.usageVerified || expired) ctx.waitingUsage = false;
      if (this.valid(ctx)) { this.toolbar(); this.render(ctx); }
    }
  },
  resumeCodexPicker() {
    if (state.current?.kind !== "codex" || activeView.terminalWrites || Approval.current ||
        activeView.terminalTitleAttention || this.exiting || this.current) return false;
    const menu = agentMenu(terminalScreen(), "codex");
    if (!menu || menu.type === "fast") return false;
    this.open("model");
    return true;
  },
  open(tab) {
    if (this.current?.trigger === tab) return this.close(true);
    if (this.current) this.close(true);
    if (!state.current?.attached || !activeView || this.exiting) return;
    const ctx = this.current = {session: state.current, host: state.current.host, view: activeView,
      token: state.current.token, id: state.current.id, socket: activeView.socket, trigger: tab,
      tab: tab === "effort" ? "model" : tab};
    const dialog = $("agent-dialog");
    const anchor = $(tab === "more" ? "agent-more" : "shortcut-" + tab);
    $("agent-body").replaceChildren();
    showActionPanel(dialog, anchor, () => this.close(true));
    if (tab === "usage") {
      if (ctx.session.kind === "agy" && !ctx.view.terminalWrites && this.readQuota(ctx,terminalScreen())) return;
      void this.queryUsage(ctx);
      return;
    }
    const existing = (tab === "model" || tab === "effort" || tab === "fast") &&
      this.canControl(ctx) && agentMenu(terminalScreen(), ctx.session.kind);
    if (existing && (existing.type === "fast") === (tab === "fast")) {
      ctx.command = existing.type === "effort" && ctx.session.kind === "codex" ? "model" : existing.type;
      ctx.view.agentLock = true;
      this.showMenu(ctx, existing);
    } else if (ctx.session.kind === "agy" && tab === "model") {
      this.start(ctx,"model");
    } else if (tab === "fast" || tab === "effort" || (tab === "model" && ctx.session.kind === "codex")) {
      this.start(ctx, tab);
    } else {
      this.render(ctx);
      if (tab !== "more") void this.load(ctx, false);
    }
  },
  close(cancel = false) {
    const ctx = this.current;
    if (!ctx) return;
    // The dialog may close while the slash command or an arrow is in flight.
    // Keep ownership until the CLI leaves this picker, including a parent menu.
    if (cancel && this.valid(ctx) && ctx.command && (ctx.phase !== "unknown" || ctx.usageOverlay || ctx.menu) &&
        (ctx.phase !== "result" || ctx.usageOverlay || ctx.fastOverlay)) {
      this.exiting = ctx;
      ctx.dismissed = new Set((ctx.stalled || ctx.phase) === "back" ? [ctx.menu.key] : []);
      ctx.exitTimeout = setTimeout(() => {
        if (ctx === this.exiting) this.finishExit();
      }, 2800);
    }
    this.current = null;
    clearTimeout(ctx.clickTimer);
    clearTimeout(ctx.timer);
    clearTimeout(ctx.settle);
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
    const menu = agentMenu(lines, kind);
    const usage = ctx.command === "usage" || ctx.command === "status";
    if (usage && /\besc to interrupt\b/i.test(lines.filter(Boolean).slice(-4).join(" "))) return this.finishExit();
    const phase = ctx.stalled || ctx.phase;
    // A footerless confirmation never advertises Escape. Closing the panel
    // must leave that decision to the user.
    if (menu?.switchTarget) return this.finishExit();
    if (menu && !usage && phase !== "echo" && this.accepts(ctx, menu)) {
      if (phase === "confirm" && menu.key === ctx.previous && !ctx.dismissed.size) return true;
      if (ctx.dismissed.has(menu.key)) return true;
      const original = ctx.menu;
      const child = phase === "confirm" && agentChild(original, menu);
      const parents = ctx.parents ??= [];
      const same = menu.key === original?.key && (menu.selected === original.selected ||
        (phase === "moving" && menu.selected === ctx.next));
      if (ctx.dismissed.size || codexAppliedParent(ctx, menu)) {
        if (menu.key !== parents.at(-1)) return this.finishExit();
        parents.pop();
      } else if (child) parents.push(ctx.previous);
      else if (phase !== "response" && !same) return this.finishExit();
      ctx.dismissed.add(menu.key);
      inputBytes(keys.Escape);
      return true;
    }
    if (readTerminalApproval(lines, kind, ctx.view.terminal)) return this.finishExit();
    const overlay = usage ? (kind === "agy" && agyQuotaPage(lines)?.canClose || usageOverlay(lines)) :
      kind === "claude" && ctx.command === "fast" && fastUnavailable(lines);
    if (overlay && ctx.phase !== "echo" && screen !== ctx.before) {
      if (!ctx.dismissed.size) {
        ctx.dismissed.add(ctx.command);
        inputBytes(keys.Escape);
      }
      return true;
    }
    if (ctx.phase === "echo" && !ctx.dismissed.size && this.commandEcho(ctx, lines) &&
        (!this.busy(lines) || ctx.duringTurn) && !terminalPromptNeedsAttention(lines.slice(-12))) {
      // Only our exact, unsubmitted slash command is present.
      ctx.dismissed.add("echo");
      inputBytes("\x15");
      return true;
    }
    if (menu || terminalPromptNeedsAttention(lines.slice(-8))) return this.finishExit();
    if (!screen.trim()) return true;
    if ((ctx.dismissed.size || screen !== ctx.before && ctx.phase !== "echo") &&
        lines.some(line => /^\s*[›»❯>](?!\s*\d+[.)]\s)(?:\s|$)/u.test(line))) return this.finishExit();
    return false;
  },
  commandEcho(ctx, lines) {
    const expected = "/" + ctx.command, term = ctx.view.terminal;
    if (ctx.session.kind === "claude") return claudeComposer(term)?.text === expected;
    if (ctx.session.kind === "codex") return codexCommandAtCursor(term, expected);
    if (agyCompletion(lines) === ctx.command) return true;
    const row = term.buffer.active.cursorY;
    if (lines.slice(row+1).some(line => /^\s*[>❯›▶]\s*\//.test(line))) return false;
    return /^\s*[>❯]\s+/.test(lines[row]) && lines[row].trim().slice(1).trim() === expected;
  },
  canControl(ctx) {
    return this.valid(ctx) && !ctx.view.terminalWrites && !ctx.view.terminalTitleAttention &&
      !Approval.current && this.writable(ctx);
  },
  writable(ctx) {
    return ctx.socket?.readyState === WebSocket.OPEN && !ctx.view.firstFrameTimer &&
      !(ctx.id && ctx.view.observedCodexId && ctx.view.observedCodexId !== ctx.id) &&
      !ctx.view.nativeLocked && !ctx.view.submission && !ctx.view.slashInFlight &&
      !ctx.view.codexUpdate && !ctx.view.codexSide && !ctx.view.sideChat && !Approval.edit;
  },
  readQuota(ctx, lines, autoPage = ctx.command === "usage") {
    const page = agyQuotaPage(lines);
    if (!page) return false;
    const previous = ctx.quota;
    if (!previous && page.first > 1) return false;
    // A pending PageDown may repaint the old range many times. Wait for
    // contiguous forward progress before accepting another automatic step.
    if (previous?.auto && previous.total) {
      if (previous.total !== page.total || page.first > previous.last + 1) return false;
      if (page.last < previous.last || (page.last === previous.last && previous.pending)) return true;
    }
    if (previous && previous.total !== page.total && page.first !== 1) return false;
    if (previous && previous.first === page.first && previous.last === page.last &&
        previous.content.join("\n") === page.content.join("\n") && previous.canClose === page.canClose) return true;
    // A group heading, bar and its refresh time can span a page boundary.
    // Keep the page offsets rather than appending overlapping rows twice.
    if (page.first > 1 && page.first > previous.last+1) return false;
    const history = page.first > 1 ? previous.history.slice(0, Math.max(0,previous.history.length - (previous.last+1-page.first))) : [];
    history.push(...page.content);
    const windows = usageRows(history);
    if (!windows.length && !page.first) return false;
    ctx.abort?.abort();
    clearTimeout(ctx.timer);
    const auto = previous?.auto ?? autoPage;
    ctx.waitingUsage = false;
    ctx.quota = {...page, history, auto};
    ctx.phase = "result";
    ctx.error = ctx.refreshNote = "";
    ctx.stalled = null;
    ctx.usageOverlay = page.canClose;
    ctx.usageVerified = true;
    ctx.view.agentInfo = {id:ctx.id, kind:"agy", windows, updated:Date.now(), live:true};
    if (auto && page.last < page.total) {
      const current = ctx.quota;
      ctx.timer = setTimeout(() => this.nextQuota(ctx, current), 120);
    }
    this.render(ctx);
    return true;
  },
  nextQuota(ctx, page) {
    if (!this.valid(ctx) || ctx.quota !== page || page.pending || !(page.last < page.total)) return;
    const stop = () => {
      if (!this.valid(ctx) || ctx.quota !== page) return;
      page.pending = page.auto = false;
      ctx.error = uiText("未检测到翻页，请在终端核对。");
      this.render(ctx);
    };
    clearTimeout(ctx.timer);
    if (!this.canControl(ctx)) return stop();
    const lines = terminalScreen();
    const live = agyQuotaPage(lines);
    if (live?.first !== page.first || live.last !== page.last || live.total !== page.total ||
        live.content.join("\n") !== page.content.join("\n") || readTerminalApproval(lines,"agy",ctx.view.terminal)) return stop();
    if (!inputBytes("\x1b[6~")) return stop();
    page.pending = page.auto = true;
    ctx.error = "";
    ctx.timer = setTimeout(stop, 3000);
    this.render(ctx);
  },
  start(ctx, command, {retries = 12, automatic = false} = {}) {
    if (!this.valid(ctx) || ctx.command || ctx.quota) return;
    // Let xterm finish an outstanding write before inspecting its cursor.
    if (ctx.view.terminalWrites && retries > 0) {
      clearTimeout(ctx.timer);
      ctx.timer = setTimeout(() => this.start(ctx, command, {retries:retries - 1, automatic}), 40);
      return;
    }
    if (automatic) ctx.waitingUsage = false;
    if (ctx.session.kind === "agy" && command === "model" && this.canControl(ctx)) {
      const existing = agentMenu(terminalScreen(),"agy");
      if (existing?.combined) {
        ctx.command = command;
        ctx.view.agentLock = true;
        return this.showMenu(ctx,existing);
      }
    }
    if (ctx.session.kind === "agy" && command === "usage" && !ctx.view.terminalWrites &&
        this.readQuota(ctx,terminalScreen(),!automatic)) return;
    const lines = terminalScreen();
    const canRun = !automatic && ctx.session.kind === "codex" && ["model", "fast", "status"].includes(command);
    ctx.refreshNote = "";
    ctx.duringTurn = this.streaming() || this.busy(lines);
    if (!this.canControl(ctx) || !emptyNativePrompt() || Approval.current || ctx.view.terminalTitleAttention ||
        (ctx.duringTurn && !canRun) || waitingForAgy() ||
        (automatic && ($("message")?.value || ctx.view.agentBusy || ctx.view.agentLock ||
          usageOverlay(lines) || terminalPromptNeedsAttention(lines.slice(-12)) ||
          readTerminalApproval(lines, ctx.session.kind, ctx.view.terminal)))) {
      if (automatic) {
        ctx.refreshNote = uiText("会话忙或有待处理的输入，已跳过自动查询。");
        return this.render(ctx);
      }
      ctx.error = canRun ? uiText("请先处理终端提示或未提交的输入。") : uiText("请等当前任务结束，并确认终端输入框为空。");
      return this.render(ctx);
    }
    ctx.abort?.abort();
    ctx.command = command;
    ctx.before = lines.join("\n");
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
  accepts(ctx, menu) {
    return ctx.command === "model" ? menu.type !== "fast" : ctx.command === menu.type;
  },
  // Clicks can land between xterm.write and its parsed-frame callback.
  // Consume one intent on the next complete, identical menu. Never replay keys.
  deferChoice(ctx, menu, run) {
    if (!this.valid(ctx) || ctx.phase !== "menu" || ctx.menu !== menu || ctx.pendingClick) return true;
    if (!ctx.view.terminalWrites) return false;
    ctx.pendingClick = run;
    ctx.clickTimer = setTimeout(() => {
      if (this.valid(ctx) && ctx.pendingClick === run) {
        ctx.pendingClick = null;
        this.stop(ctx);
      }
    }, 1200);
    return true;
  },
  back(ctx) {
    if (this.deferChoice(ctx, ctx.menu, () => this.back(ctx))) return;
    if (!this.canControl(ctx) || ctx.phase !== "menu" || !ctx.parents?.length) return;
    const live = agentMenu(terminalScreen(), ctx.session.kind);
    if (live?.key !== ctx.menu.key || live.selected !== ctx.menu.selected) return this.stop(ctx);
    ctx.phase = "back";
    if (!inputBytes(keys.Escape)) return this.stop(ctx);
    this.wait(ctx);
    this.render(ctx);
  },
  showMenu(ctx, menu) {
    ctx.adjusting = null;
    clearTimeout(ctx.clickTimer);
    ctx.pendingClick = null;
    clearTimeout(ctx.timer);
    ctx.timer = null;
    ctx.phase = "menu";
    ctx.stalled = null;
    ctx.error = "";
    ctx.apply = false;
    ctx.target = null;
    if (menu.type === "model") ctx.effortModel = null;
    if (menu.current && menu.current.name !== ctx.view.agentModel) {
      ctx.view.agentModel = menu.current.name;
      this.toolbar();
    }
    if (menu.type === "effort") ctx.effortModel = menu.heading.split(/ for /i)[1] || ctx.effortModel ||
      ctx.view.agentModel?.replace(/\s+(?:minimal|low|medium|extra high|high|xhigh|max|ultra|default)(?: fast)?$/i, "");
    ctx.menu = menu;
    this.render(ctx);
  },
  rescan(ctx) {
    // Never replay a command, an arrow or Enter after losing synchronization.
    if (!this.canControl(ctx) || ctx.phase !== "unknown" || Approval.current || ctx.view.terminalTitleAttention) return;
    const lines = terminalScreen();
    if (!this.observe(lines) && this.valid(ctx) && ctx.phase === "unknown") {
      ctx.error = uiText("仍未识别到原菜单，请在终端核对。");
      this.render(ctx);
    }
  },
  stop(ctx) {
    if (!this.valid(ctx)) return;
    clearTimeout(ctx.clickTimer);
    ctx.pendingClick = null;
    clearTimeout(ctx.timer);
    clearTimeout(ctx.settle);
    if (ctx.phase === "echo" && this.canControl(ctx) && this.commandEcho(ctx, terminalScreen()) &&
        (!this.busy(terminalScreen()) || ctx.duringTurn) && !readTerminalApproval(terminalScreen(), ctx.session.kind, ctx.view.terminal) &&
        !terminalPromptNeedsAttention(terminalScreen().slice(-12))) {
      inputBytes("\x15");
    }
    ctx.stalled ||= ctx.phase;
    ctx.phase = "unknown";
    ctx.target = null;
    ctx.apply = false;
    ctx.error = ctx.stalled === "confirm" && ctx.menu?.options[ctx.menu.selected].more ?
      uiText("尚未读到下一级菜单，请重新识别。") :
      ctx.stalled === "confirm" ? uiText("已发送选择，尚未确认是否生效。") :
      uiText("未能确认 CLI 状态。请在终端核对，未自动重试。");
    this.render(ctx);
  },
  // The click authorizes one exact choice. Verify the cursor after every
  // step, including the final one, before submitting it.
  applyChoice(ctx, menu, index) {
    if (this.deferChoice(ctx, menu, () => this.applyChoice(ctx, menu, index))) return;
    if (!this.canControl(ctx) || ctx.phase !== "menu" || !menu.options[index]) return;
    ctx.apply = true;
    this.choose(ctx, menu, index);
  },
  choose(ctx, menu, index) {
    if (!this.canControl(ctx) || ctx.phase !== "menu") return;
    const live = agentMenu(terminalScreen(), ctx.session.kind);
    if (!live || live.key !== menu.key || live.selected !== menu.selected) return this.stop(ctx);
    ctx.target = index;
    ctx.expected = menu;
    ctx.phase = "moving";
    this.advance(ctx, live);
  },
  adjust(ctx, menu, target) {
    if (this.deferChoice(ctx,menu,() => this.adjust(ctx,menu,target)) || !this.canControl(ctx)) return;
    const live = agentMenu(terminalScreen(), "agy");
    if (!live?.combined || live.key !== menu.key || live.selected !== menu.selected ||
        JSON.stringify(live.effort) !== JSON.stringify(menu.effort) || !live.effort?.levels[target]) return this.stop(ctx);
    const delta = target - live.effort.selected;
    if (!delta) return this.confirm(ctx,live);
    ctx.adjusting = {target, next:live.effort.selected+Math.sign(delta)};
    ctx.phase = "moving";
    if (!inputBytes(delta > 0 ? keys.Right : keys.Left)) return this.stop(ctx);
    this.wait(ctx);
    this.render(ctx);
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
      if (ctx.apply) {
        ctx.apply = false;
        return this.confirm(ctx, menu);
      }
      return this.render(ctx);
    }
    ctx.next = menu.selected + Math.sign(delta);
    ctx.menu = menu;
    const key = menu.horizontal ? (delta > 0 ? keys.Right : keys.Left) : (delta > 0 ? keys.Down : keys.Up);
    if (!inputBytes(key)) return this.stop(ctx);
    this.wait(ctx);
    this.render(ctx);
  },
  confirm(ctx, menu) {
    if (!this.canControl(ctx) || ctx.phase !== "menu") return;
    const live = agentMenu(terminalScreen(), ctx.session.kind);
    if (!live || live.key !== menu.key || live.selected !== menu.selected ||
        (live.combined && JSON.stringify(live.effort) !== JSON.stringify(menu.effort))) return this.stop(ctx);
    ctx.phase = "confirm";
    ctx.previous = live.key;
    ctx.previousModel = ctx.view.agentModel;
    ctx.before = terminalScreen().join("\n");
    if (!inputBytes(live.sessionOnly ? "s" : keys.Enter)) return this.stop(ctx);
    this.wait(ctx);
    this.render(ctx);
  },
  observe(lines) {
    const view = activeView, kind = state.current.kind, ctx = this.current;
    const menu = ctx?.command && agentMenu(lines, kind);
    const busy = ctx?.duringTurn && menu ? true : this.busy(lines);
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
    if (kind === "agy" && this.valid(ctx) && !view.terminalWrites && !Approval.current &&
        (ctx.tab === "usage" || ctx.command === "usage") && ctx.phase !== "echo") {
      if (this.readQuota(ctx,lines)) return false;
      if (ctx.quota && !agyQuotaPage(lines) && emptyNativePrompt()) {
        clearTimeout(ctx.timer);
        ctx.command = ctx.quota = null;
        ctx.usageOverlay = view.agentLock = false;
        this.render(ctx);
      }
    }
    if (!this.valid(ctx) || !ctx.command || ctx.phase === "result") return false;
    if (view.terminalWrites) return false;
    if (!this.canControl(ctx) || (!menu && readTerminalApproval(lines, kind, view.terminal))) {
      this.close();
      return false;
    }
    const phase = ctx.stalled || ctx.phase;
    if (menu && (!this.accepts(ctx, menu) || phase === "echo")) {
      this.stop(ctx);
      return false;
    }
    // Late frames may restore a picker or supply a receipt. They may never
    // resume a partially executed movement or submit a timed-out command.
    if (ctx.stalled && (phase === "echo" || !menu && phase !== "confirm" && phase !== "response")) return false;
    if (menu && ctx.stalled && menu.key === ctx.menu?.key) {
      this.showMenu(ctx, menu);
      return true;
    }
    if (ctx.phase === "echo") {
      const echo = this.commandEcho(ctx, lines);
      const completion = kind === "agy" && agyCompletion(lines) === ctx.command;
      const prompt = lines.slice(-12);
      if (echo && (!this.busy(lines) || ctx.duringTurn) &&
          !terminalPromptNeedsAttention(completion ? prompt.filter(line => !/^\s*↑\/?↓\s+navigate/i.test(line)) : prompt)) {
        if (ctx.command === "fast" || ctx.duringTurn) {
          // Never submit an unrecognized command as a queued follow-up.
          if (!lines.slice(-14).some(row => /^\s*[›»❯>▶]?\s*\/(fast|model|status)\s+\S/i.exec(row)?.[1] === ctx.command &&
              !ctx.before.split("\n").includes(row))) return;
          ctx.previousModel = view.agentModel;
        }
        ctx.phase = "response";
        ctx.before = lines.join("\n");
        if (!inputBytes(keys.Enter)) return this.stop(ctx);
        this.wait(ctx);
      }
    } else if (phase === "response" && ctx.command === "fast" && kind === "claude" && fastUnavailable(lines)) {
      ctx.fastOverlay = true;
      ctx.feedback = uiText("当前无法使用快速模式。");
      ctx.phase = "result";
      ctx.error = "";
      ctx.stalled = null;
      clearTimeout(ctx.timer);
      this.render(ctx);
    } else if (phase === "response" && ctx.command === "effort" && kind === "agy" && !menu &&
        lines.slice(-10).some(row => /(?:effort (?:is not|isn['’]t) adjustable|does not support (?:adjustable |reasoning )?effort)/i.test(row) && !ctx.before.includes(row.trim()))) {
      ctx.feedback = uiText("当前模型不支持调整思考强度。");
      ctx.phase = "result";
      ctx.error = "";
      ctx.stalled = null;
      clearTimeout(ctx.timer);
      this.render(ctx);
    } else if (ctx.command === "usage" || ctx.command === "status") {
      const overlay = usageOverlay(lines);
      if (overlay && lines.join("\n") !== ctx.before) ctx.usageOverlay = true;
      const header = lines.findLastIndex(s => /^\s*(?:settings\s+)?status\s+config\s+usage(?:\s+stats)?\s*$/i.test(s));
      const panel = overlay && header >= 0 ? lines.slice(header) : lines;
      const windows = usageRows(panel);
      const cost = kind === "claude" && overlay && header >= 0 &&
        panel.map(s => /^\s*Total cost:\s*(\$[\d,.]+)\s*$/i.exec(s)).find(Boolean)?.[1];
      if ((windows.length || cost) && lines.join("\n") !== ctx.before && (overlay ||
          JSON.stringify(windows) !== JSON.stringify(usageRows(ctx.before.split("\n"))))) {
        ctx.usageOverlay = overlay;
        ctx.cost = cost;
        ctx.usageVerified = true;
        view.agentInfo = {...this.info(view), id: ctx.id, kind, windows, updated: Date.now(), live: true};
        ctx.phase = "result";
        ctx.stalled = null;
        ctx.error = "";
        clearTimeout(ctx.timer);
        this.toolbar();
        this.render(ctx);
      }
    } else if (phase === "moving" && ctx.adjusting) {
      if (menu && !ctx.stalled) {
        if (menu.key !== ctx.menu.key || menu.selected !== ctx.menu.selected) return this.stop(ctx);
        if (!menu.effort || menu.effort.selected === ctx.menu.effort.selected) return true;
        if (menu.effort.selected !== ctx.adjusting.next || menu.effort.levels.join() !== ctx.menu.effort.levels.join()) return this.stop(ctx);
        const target = ctx.adjusting.target;
        ctx.adjusting = null;
        ctx.phase = "menu";
        ctx.menu = menu;
        this.adjust(ctx, menu, target);
      }
    } else if (phase === "moving") {
      if (menu && !ctx.stalled && menu.key === ctx.expected.key && menu.selected !== ctx.expected.selected) {
        if (menu.selected !== ctx.next) this.stop(ctx);
        else this.advance(ctx, menu);
      }
    } else if (phase === "menu") {
      if (menu && ctx.menu.key === menu.key) {
        clearTimeout(ctx.timer);
        ctx.timer = null;
        if (menu.selected !== ctx.menu.selected || menu.current?.name !== ctx.menu.current?.name || JSON.stringify(menu.effort) !== JSON.stringify(ctx.menu.effort)) this.showMenu(ctx, menu);
        else if (ctx.pendingClick) {
          const run = ctx.pendingClick;
          clearTimeout(ctx.clickTimer);
          ctx.pendingClick = null;
          run();
        }
      } else if (!ctx.timer && !ctx.stalled) {
        // A repaint can clear the footer, then draw it in another SSH frame.
        ctx.timer = setTimeout(() => {
          if (!this.valid(ctx) || ctx.phase !== "menu") return;
          const live = !ctx.view.terminalWrites && agentMenu(terminalScreen(), ctx.session.kind);
          if (live?.key === ctx.menu.key) this.showMenu(ctx, live);
          else this.stop(ctx);
        }, 650);
      }
    } else if (menu) {
      const parents = ctx.parents ??= [];
      if ((phase === "back" || phase === "confirm") && menu.key === parents.at(-1)) {
        const applied = codexAppliedParent(ctx, menu);
        parents.pop();
        this.showMenu(ctx, menu);
        if (applied) this.close(true);
      } else if (phase === "confirm" && agentChild(ctx.menu, menu)) {
        parents.push(ctx.previous);
        this.showMenu(ctx, menu);
      } else if (phase === "response") this.showMenu(ctx, menu);
      else if (menu.switchTarget && menu.key !== ctx.menu?.key) {
        // A different target belongs to a separate prompt. Let the generic
        // confirmation controls display its actual choices without replay.
        this.close();
        return false;
      }
    } else if ((phase === "confirm" || (phase === "response" && ctx.command === "fast")) && lines.join("\n") !== ctx.before) {
      const declined = ctx.menu?.switchTarget && ctx.menu.selected === 1;
      const response = declined ? /^(?:[•●⎿]\s*)?kept model as .{1,220}$/i :
        ctx.command === "fast" ?
        /^(?:[•●⎿]\s*)?(?:fast mode(?: is(?: now)?)?|service tier set to) .{1,100}$/i :
        /^(?:[•●⎿]\s*)?(?:set (?:model|effort(?: level)?) to|(?:model|effort) changed to|switched model to|reasoning effort set to) .{1,220}$/i;
      const recent = lines.slice(-14).map(s => s.trim());
      // The last /model can repeat a previous "Kept model as ..." receipt.
      const feedback = recent.slice(declined ? recent.findLastIndex(s => /^❯\s*\/model$/u.test(s))+1 : 0)
        .findLast(s => response.test(s) && (declined || !ctx.before.includes(s)) &&
        !/unavailable|not available|research preview/i.test(s));
      if (declined && !feedback) return false;
      if (ctx.command === "fast" && feedback) {
        if (/\b(?:priority|on|enabled)\b/i.test(feedback)) view.agentFast = true;
        else if (/\b(?:default|standard|off|disabled)\b/i.test(feedback)) view.agentFast = false;
      }
      if (kind === "agy" && ctx.menu?.combined) {
        // While moving in the picker its bottom line still says "(old model) · high".
        // Accept only a matching, committed footer after the picker disappears.
        const [model,level] = name.toLowerCase().split(" · ");
        const gauge = ctx.menu.effort;
        if (lines.some(row => /^\s*(?:Switch Model|Keyboard:|Search:)/i.test(row)) ||
            model !== ctx.menu.options[ctx.menu.selected].name.toLowerCase() ||
            gauge && level !== gauge.levels[gauge.selected]) return false;
      } else if (!feedback && kind === "codex" && ctx.menu?.type === "effort") {
        if (!matchesEffort(ctx.menu, name, ctx.effortModel)) return false;
        // inspectScreen refreshes terminalAttention *after* observe. Recheck
        // the live prompt once that frame settles, even on an idle connection.
        if (!emptyNativePrompt()) {
          if (!ctx.settle) ctx.settle = setTimeout(() => {
            if (this.canControl(ctx) && emptyNativePrompt()) this.observe(terminalScreen());
          }, 120);
          return false;
        }
      } else if (!feedback && (!name || name === ctx.previousModel || phase === "confirm" && ctx.command === "fast")) return false;
      const confirmed = feedback?.match(/^(?:[•●⎿]\s*)?(?:set model to|model changed to|switched model to) (.+)$/i);
      if (confirmed && !name && !confirmed[1].includes("…")) {
        view.agentModel = confirmed[1].replace(/ (?:for this session only|and saved as your default for new sessions).*$/i, "");
      }
      const effort = feedback?.match(/^(?:[•●⎿]\s*)?(?:set effort(?: level)? to|effort changed to|reasoning effort set to) ([\w-]+)\b/i);
      if (effort && view.agentModel && !name) view.agentModel = view.agentModel.split(" · ")[0] + " · " + effort[1];
      ctx.feedback = feedback;
      ctx.phase = "result";
      ctx.error = "";
      ctx.stalled = null;
      clearTimeout(ctx.timer);
      clearTimeout(ctx.settle);
      ctx.view.agentLock = false;
      this.toolbar();
      if (ctx.trigger) {
        this.close();
        if (feedback) notice(feedback);
      } else this.render(ctx);
    }
    return !!menu && ctx.phase !== "unknown";
  },
  render(ctx) {
    if (!this.valid(ctx)) return;
    const body = $("agent-body"), kind = ctx.session.kind;
    // Keep the searchable picker's size stable across each SSH round trip.
    if (ctx.menu?.combined && ["moving","confirm"].includes(ctx.phase) && body.querySelector(".agent-option")) {
      for (const control of body.querySelectorAll("input,button")) control.disabled = true;
      body.setAttribute("aria-busy","true");
      return;
    }
    body.removeAttribute?.("aria-busy");
    const info = this.info(ctx.view);
    const pending = ctx.loading || ctx.waitingUsage || ["echo","response"].includes(ctx.phase);
    const nodes = [];
    const note = text => nodes.push(element("p", "agent-note", text));
    const action = (text, fn, css = "secondary") => nodes.push(button(text, css, fn));
    const shortcut = id => {
      const source = $(id);
      if (source.hidden || source.disabled) return;
      action(source.textContent.trim(), () => { this.close(); source.click(); });
    };
    $("agent-heading").textContent = ctx.tab === "fast" ? uiText("快速模式") :
      ctx.tab === "model" ? uiText("模型 / 思考强度") :
      ctx.tab === "usage" ? uiText("额度与上下文") : uiText("更多操作");
    if (ctx.tab === "usage") {
      const fresh = ctx.usageVerified && info?.live && info.windows?.length && !ctx.error && (!ctx.command || ctx.phase === "result") &&
        !(ctx.quota && ctx.quota.last < ctx.quota.total);
      note(kindName[kind] + " · " + hostLabel(ctx.host) + (fresh ? " · " + uiText("实时额度") : ""));
    }
    if (ctx.tab === "more") {
      for (const id of ["shortcut-agy-fork","fork-current"]) shortcut(id);
      if (this.canInterrupt(ctx)) {
        action(uiText("中断当前任务（Ctrl+C）"), () => {
          if (!this.canInterrupt(ctx)) return;
          this.close();
          interruptSession();
        }, "quiet agent-interrupt");
        if (kind !== "shell" && !ctx.view.sideChat && !ctx.view.slashInFlight) {
          action(uiText("退出会话"), () => {
            if (!this.canInterrupt(ctx) || ctx.view.sideChat || ctx.view.slashInFlight) return;
            this.close();
            exitCurrentSession();
          }, "quiet agent-exit");
        }
      }
    } else if (ctx.tab === "model" || ctx.tab === "fast") {
      if (!ctx.command && ctx.tab === "model") {
        if (ctx.view.agentModel) nodes.push(element("strong", "", ctx.view.agentModel));
        action(uiText("选择模型"), () => this.start(ctx, "model"), "primary");
        if (kind !== "codex") action(uiText("思考强度"), () => this.start(ctx, "effort"));
      } else if (ctx.phase === "menu" && ctx.menu.switchTarget) {
        const menu = ctx.menu;
        $("agent-heading").textContent = uiText("切换模型？");
        nodes.push(element("strong", "", menu.switchTarget));
        const warning = "Your next response will be slower and use more tokens This conversation is cached for the current model. Switching to " +
          menu.switchTarget + " means the full history gets re-read on your next message.";
        if (menu.body) note(menu.body === warning ?
          uiText("切换后，下一条消息将重新读取全部对话历史，回复会更慢，也会消耗更多 token。") : menu.body);
        action(uiText("确认切换"), () => this.applyChoice(ctx,menu,0), "primary");
        action(uiText("返回"), () => this.applyChoice(ctx,menu,1));
      } else if (ctx.phase === "menu") {
        const menu = ctx.menu;
        if (menu.sessionOnly) note(uiText("模型选择仅对当前会话生效。"));
        if (menu.horizontal) note(uiText("确认后可能同时更改 CLI 的默认思考强度。"));
        const levels = menu.effort ? menu.effort.levels.map(name => ({name})) : menu.options.filter(o => !o.more && !o.back);
        const selected = levels.indexOf(menu.options[menu.selected]);
        const current = levels.findIndex(o => /\(current\)/i.test(o.label));
        const initial = menu.effort?.selected ?? (selected < 0 ? current : selected);
        const slider = !!menu.effort || (menu.type === "effort" && !menu.advanced && levels.length > 1 && initial >= 0);
        if (menu.combined) {
          for (const [index,option] of menu.options.entries()) {
            const row = button(option.name, "agent-option quiet", () => {
              if (!this.deferChoice(ctx,menu,() => this.choose(ctx,menu,index))) this.choose(ctx,menu,index);
            });
            row.setAttribute("aria-pressed", option.selected);
            nodes.push(row);
          }
          if (!menu.effort) action(uiText("确认选择"), () => this.applyChoice(ctx,menu,menu.selected), "primary");
        }
        if (ctx.parents?.length) {
          $("agent-heading").textContent = menu.type === "effort" ? uiText("思考强度") : uiText("更多模型");
          action("‹ " + uiText("返回上一级"), () => this.back(ctx), "quiet agent-back");
        }
        if (menu.advanced) {
          $("agent-heading").textContent = uiText("高级思考");
          note(uiText("这些档位会更快消耗额度。"));
        }
        if (slider) {
          const level = element("strong", "agent-level");
          const range = element("input", "agent-range");
          range.type = "range";
          range.min = 0;
          range.max = levels.length - 1;
          range.step = 1;
          range.value = initial;
          range.setAttribute("aria-label", uiText("思考强度"));
          const update = () => {
            const value = levels[Number(range.value)].name;
            level.textContent = ({low:uiText("低"),medium:uiText("中"),high:uiText("高"),
              xhigh:uiText("极高"),"extra high":uiText("极高")})[value.toLowerCase()] || value;
            range.setAttribute("aria-valuetext", level.textContent);
            range.style.setProperty("--progress", (100 * range.value / range.max) + "%");
            range.style.setProperty("--steps", range.max);
          };
          update();
          range.addEventListener("input", update);
          nodes.push(level);
          const model = menu.heading.split(/ for /i)[1];
          if (model) nodes.push(element("span", "agent-model-name", model));
          nodes.push(range);
          action(uiText("确认选择"), () => menu.effort ? this.adjust(ctx,menu,Number(range.value)) :
            this.applyChoice(ctx, menu, menu.options.indexOf(levels[Number(range.value)])), "primary");
        }
        if (!menu.combined) menu.options.forEach((option, i) => {
          if (option.back && ctx.parents?.length) return;
          if (option.more) {
            const text = menu.type === "effort" ? uiText("更多思考强度") : uiText("更多模型");
            action(text + " ›", () => this.applyChoice(ctx, menu, i), "secondary agent-submenu");
          } else if (!slider || option.back) {
            const row = button(menu.advanced ? option.label.replace(/\s{2,}/g, " · ") : option.name,
              "agent-option quiet", () => this.applyChoice(ctx, menu, i));
            row.title = option.label;
            row.setAttribute("aria-pressed", menu.current ? option === menu.current : option.selected);
            nodes.push(row);
          }
        });
      } else if (ctx.phase === "result") note(ctx.feedback || uiText("已读取当前会话状态。"));
    } else {
      if (ctx.cost) note(uiText("当前会话费用 {0}", ctx.cost));
      // On first open wait for the live check (including the CLI fallback)
      // before showing a potentially expired session log.
      if (info?.windows?.length && (info.live || !pending)) {
        for (const w of info.windows) {
          const label = quotaLabel(w, kind, info.windows.length);
          const expired = w.reset && w.reset * 1000 <= Date.now();
          const left = w.count != null ? uiText("剩余 {0} 次", w.count) : uiText("剩余 {0}%", w.remaining);
          nodes.push(element("strong", "", [label, expired ? uiText("已过期") : left].filter(Boolean).join(" · ")));
          if (!expired && w.count == null) {
            const meter = element("progress");
            meter.max = 100; meter.value = w.remaining; meter.setAttribute("aria-label", label || uiText("账号额度"));
            nodes.push(meter);
          }
          const reset = w.reset && quotaBeijingTime(w.reset * 1000);
          if (reset || w.resetText) nodes.push(element("p", "quota-reset",
            reset ? uiText("重置时间 {0}", reset) : w.resetText));
        }
        const time = quotaBeijingTime(info.updated);
        if (time) nodes.push(element("p", "quota-updated",
          uiText(info.live ? "刷新时间 {0}" : "记录时间 {0}", time)));
        if (!info.live) note(uiText("来自最近一次会话记录，实际余量可能已变化。"));
        else if (!pending && !ctx.usageVerified && !ctx.refreshNote && !ctx.error) note(uiText("刷新未成功，显示上次查询结果。"));
      } else if (!pending && !ctx.command && !ctx.error && !ctx.cost && !ctx.quota && !ctx.refreshNote) note(uiText("暂无可用的账号额度数据。"));
      if (ctx.refreshNote && !ctx.command && !ctx.quota) note(ctx.refreshNote);
      if (ctx.quota) {
        const page = ctx.quota;
        if (page.last < page.total) {
          if (page.auto) note(uiText("正在读取额度（{0}/{1} 行）…", page.last, page.total));
          else action(uiText("读取下一页（{0}/{1} 行）", page.last, page.total), () => this.nextQuota(ctx,page));
        }
        if (!ctx.error && (!page.canClose || !info?.windows?.length)) action(uiText("在终端操作"), () => { this.close(); displayMode("terminal"); }, "quiet");
      }
      if (info?.context) note(uiText("上次上下文用量 {0} / {1} tokens", info.context.tokens, info.context.size));
      // A native overlay owns the terminal until dismissed. Never replay its command.
      const completed = ctx.phase === "result" && !ctx.usageOverlay;
      if (!ctx.quota && (!ctx.command || completed || pending)) {
        const refresh = button(pending ? uiText("刷新中…") : uiText("刷新"), "secondary", () => {
          if (pending || !this.valid(ctx)) return;
          if (ctx.phase === "result" && !ctx.usageOverlay) {
            ctx.command = ctx.phase = null;
            ctx.view.agentLock = false;
          }
          void this.queryUsage(ctx);
        });
        refresh.disabled = Boolean(pending);
        nodes.push(refresh);
      }
    }
    const reading = ctx.tab === "usage"
      ? !info?.live && pending
      : (ctx.loading && !ctx.command && !info?.windows?.length) || ["echo","response","moving","confirm","back"].includes(ctx.phase);
    if (reading && !ctx.error && !ctx.quota) note(uiText("正在读取会话状态…"));
    if (ctx.error) nodes.push(element("p", "error", ctx.error));
    if (ctx.phase === "unknown" && ctx.stalled !== "echo") action(uiText("重新识别"), () => this.rescan(ctx));
    if (ctx.error || ctx.phase === "menu") action(uiText("在终端操作"), () => { this.close(); displayMode("terminal"); }, "quiet");
    body.replaceChildren(...nodes);
    positionActionPanel();
  },
};
