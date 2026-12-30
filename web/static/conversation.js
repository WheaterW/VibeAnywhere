"use strict";

const codexInputPrompt = /^\s*[›»](?:\s|$)/u;
const terminalInputDivider = /^\s*[─━]{4,}\s*$/u;
const codexCompactionStatus = /^\s*[•●]\s+Compacting context\b/u;

function codexComposerRow(lines) {
  let row = lines.length - 1;
  while (row >= 0 && !codexInputPrompt.test(lines[row])) row--;
  return row;
}

function codexReadyPrompt(lines, cursorY) {
  const prompt = lines[cursorY] || "";
  if (/^\s*[›»]\s+Ask Codex to do anything\s*$/u.test(prompt)) return true;
  return /^\s*[›»]\s*$/u.test(prompt) &&
    terminalInputDivider.test(lines[cursorY - 1] || "") &&
    lines.slice(cursorY + 1).some((line) => /\bfor shortcuts\b/.test(line));
}

function codexQueuedMessages(lines) {
  const item = /^\s*↳\s*(.*)$/u;
  const input = codexComposerRow(lines);
  if (input < 0) return null;

  // Only inspect the queue next to the live composer. The same text can
  // appear in an earlier turn or in a command's output.
  let end = input;
  while (end > 0 && (!lines[end - 1].trim() || terminalInputDivider.test(lines[end - 1]))) end--;
  let heading = end - 1;
  while (heading >= 0 && !/^\s*[•●]\s+(?:Messages|Queued follow-up inputs)\b/u.test(lines[heading])) {
    if (codexInputPrompt.test(lines[heading]) || terminalInputDivider.test(lines[heading])) return [];
    heading--;
  }
  if (heading < 0) return [];
  const rows = lines.slice(heading + 1, end);
  const first = rows.findIndex((line) => item.test(line));
  if (first < 0 || !/^\s*[•●]\s+(?:Queued follow-up inputs|Messages\s+to\s+be\s+submitted\s+after\s+(?:the\s+)?next\s+tool\s+call)\b/i
      .test([lines[heading], ...rows.slice(0, first)].join(" "))) return [];

  const messages = [];
  for (const line of rows.slice(first)) {
    if (/^\s*(?:\?\s*\d+ questions?|shift\+← to answer|↑ to edit queued messages)\s*$/i.test(line)) continue;
    const entry = line.match(item);
    if (entry) messages.push(entry[1]);
    else messages[messages.length - 1] += "\n" + line.trim();
  }
  return messages;
}

function terminalMessageMatches(messages, text) {
  // Prompt echoes can wrap in the middle of a word or CJK text.
  const compact = (value) => value.replace(/\s+/g, "");
  const expected = compact(text);
  return expected ? messages.filter((value) => compact(value) === expected).length : 0;
}

function codexComposerBounds(term, lines) {
  const input = codexComposerRow(lines);
  if (input < 0) return null;
  const divider = lines.findIndex((line, i) => i > input && terminalInputDivider.test(line));
  if (input && terminalInputDivider.test(lines[input - 1]) && divider > input) {
    return {start: input - 1, input, bottom: divider};
  }
  // Recent Codex builds paint a solid editor with blank padding instead
  // of rules. A historical user bubble can have the very same background.
  const buffer = term.buffer.active;
  const shaded = row => buffer.getLine(buffer.baseY + row)?.getCell(0)?.isBgDefault() === false;
  if (!shaded(input) || !(buffer.cursorY >= input)) return null;
  let bottom = input + 1;
  while (bottom < lines.length && shaded(bottom)) bottom++;
  if (buffer.cursorY >= bottom || !lines.slice(bottom, bottom + 4).some(line =>
    /^\s*[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b/i.test(line) ||
    /\b(?:esc to interrupt|for shortcuts|context left|for agents)\b/i.test(line))) return null;
  return {start: input, input, bottom};
}

function codexSubmissionFrame(term, lines) {
  const bounds = codexComposerBounds(term, lines);
  if (!bounds) return null;

  // Codex gives submitted user messages a background that spans each row,
  // including wrapped lines and blank lines between paragraphs.
  const buffer = term.buffer.active;
  const messages = [];
  const end = bounds.start;
  let messageEnd = -1;
  for (let row = 0; row < end; row++) {
    const line = buffer.getLine(buffer.baseY + row);
    if (line?.getCell(0)?.isBgDefault() !== false) continue;
    const header = !line.isWrapped && lines[row].match(/^[›»]\s+(.*)$/u);
    if (header) messages.push(header[1]);
    else if (messageEnd === row - 1 && messages.length) messages[messages.length - 1] += "\n" + lines[row];
    else continue;
    messageEnd = row;
  }
  let status = messageEnd + 1;
  while (status < end && !lines[status].trim()) status++;
  const compacting = messageEnd >= 0 && status < end && codexCompactionStatus.test(lines[status]);
  return {messages, compacting};
}

function agyEchoStyle(cell) {
  return cell?.isFgPalette() && cell.getFgColor() === 4 && cell.isBold();
}

function agySubmittedMessages(term, lines) {
  const prompt = /^[>❯](?:\s+|$)(.*)$/u;
  let input = lines.length - 1;
  while (input > 0 && !(prompt.test(lines[input]) && terminalInputDivider.test(lines[input - 1]))) input--;
  if (input < 1 || !lines.slice(input + 1).some((line) => terminalInputDivider.test(line))) return null;

  const buffer = term.buffer.active;
  const end = buffer.baseY + input - 1;
  const messages = [];
  let messageEnd = -2;
  // The draft is inside the dividers. Submitted prompts above it use bold blue.
  for (let row = Math.max(0, end - 512); row < end; row++) {
    const line = buffer.getLine(row);
    if (!line) continue;
    const text = line.translateToString(true);
    const header = !line.isWrapped && text.match(prompt);
    if (header && header[1] && (agyEchoStyle(line.getCell(0)) || agyEchoStyle(line.getCell(2)))) {
      messages.push(header[1]);
    } else if (messageEnd === row - 1 &&
        (line.isWrapped || !text || /^ {2}/.test(text) && agyEchoStyle(line.getCell(2)))) {
      messages[messages.length - 1] += "\n" + text;
    } else continue;
    messageEnd = row;
  }
  return messages;
}

// The saved model replies between one input and the next input, used by the anchor dialog.
function anchorOutputBounds(anchors, anchor, total) {
  const at = anchors.findIndex((item) => item.id === anchor.id);
  const next = at >= 0 ? anchors[at + 1] : null;
  const end = Math.max(0, Math.min(total, next ? next.index : total));
  const start = Math.max(0, (anchor.index ?? 0) + 1);
  return start < end ? {start, end} : {start: 0, end: 0};
}

function anchorOutputMessages(entries) {
  return entries.filter((entry) => entry?.role === "assistant" && entry.text);
}

// Some CLIs have already converted Markdown emphasis to terminal cell attributes.
function terminalReplyLine(line, text, column) {
  if (!text || /[*`]|^\s*(?:#|>|[|])/.test(text)) return text;
  let result = "", bold = "", offset = 0;
  const flush = () => {
    result += bold.replace(/^(\s*)(.*?)(\s*)$/, (_, before, value, after) =>
      value ? before + "**" + value + "**" + after : bold);
    bold = "";
  };
  let cell;
  while (offset < text.length) {
    cell = line.getCell(column, cell);
    if (!cell) return text;
    const chars = cell.getChars() || " ";
    if (cell.isBold()) bold += chars;
    else {
      if (bold) flush();
      result += chars;
    }
    column += Math.max(1, cell.getWidth());
    offset += chars.length;
  }
  if (bold) flush();
  return result.replace(/^(\s*)[•◦▪‣] /u, "$1- ");
}

const terminalReplyMarkupCache = new WeakMap();

// A streaming reply rescans its rows every frame; unchanged rows reuse their converted Markdown.
function terminalReplyMarkup(row) {
  const cached = terminalReplyMarkupCache.get(row.cells);
  if (cached && cached.text === row.text && cached.column === row.column) return cached.markup;
  const markup = terminalReplyLine(row.cells, row.text, row.column);
  terminalReplyMarkupCache.set(row.cells, {text: row.text, column: row.column, markup});
  return markup;
}

function terminalMarkdownRow(cells) {
  return `| ${cells.map((cell) => cell.replace(/\|/g, "\\|")).join(" | ")} |`;
}

function terminalMarkdownTable(header, body, next) {
  return {text: [header, header.map(() => "---"), ...body].map(terminalMarkdownRow).join("\n"), next};
}

function joinTerminalCells(previous, cells) {
  return previous.map((text, column) => [text, cells[column]].filter(Boolean).join(" "));
}

function codexTerminalTable(rows, index, continuation = false) {
  const rule = rows[index + 1];
  if (!rule || rule.cells.isWrapped) return null;
  const heavy = continuation ? rule.text.replace(/─/gu, "━") : rule.text;
  if (!/^ *━{3,}(?: {2,}━{3,})* *$/u.test(heavy)) return null;
  // The heavy rule gives the actual cell ranges, including blank and right-aligned cells.
  const columns = Array.from(heavy.matchAll(/━+/gu), (segment) => {
    const start = rule.column + segment.index;
    return {start, end: start + segment[0].length};
  });
  const read = (row) => {
    if (!row.text.trim() || row.cells.isWrapped) return null;
    const values = [];
    let previous = row.column, shift = 0;
    // Codex reserves two columns for emoji. Older xterm width tables can
    // give them just one. Map the rule's coordinates to actual buffer cells.
    const emoji = /\p{Emoji_Presentation}/u;
    const checkWidth = emoji.test(row.text);
    for (const range of columns) {
      const start = range.start - shift;
      if (start < previous || row.cells.translateToString(false, previous, start).trim()) return null;
      if (checkWidth) {
        for (let x = start; x < range.end - shift; x++) {
          const cell = row.cells.getCell(x);
          if (cell?.getWidth() === 1 && emoji.test(cell.getChars())) shift++;
        }
      }
      const end = range.end - shift;
      const cell = row.cells.translateToString(false, start, end);
      if (!cell.startsWith(" ")) return null;
      values.push(terminalReplyLine(row.cells, cell.trimEnd(), start).trim());
      previous = end;
    }
    return row.cells.translateToString(true, previous).trim() ? null : values;
  };
  const header = continuation ? null : read(rows[index]);
  if (!continuation && !header?.some(Boolean)) return null;
  const body = [];
  const rowRule = rule.text.replace(/━/gu, "─");
  let pending = null;
  let next = index + 2;
  for (; next < rows.length; next++) {
    const row = rows[next];
    if (!row.cells.isWrapped && row.text === rowRule) {
      if (pending) body.push(pending);
      pending = null;
      continue;
    }
    const cells = read(row);
    if (!cells) break;
    // A cell can span several physical lines before the next light rule.
    pending = pending ? joinTerminalCells(pending, cells) : cells;
  }
  if (pending) body.push(pending);
  return continuation ? {body: body.map(terminalMarkdownRow), next} : terminalMarkdownTable(header, body, next);
}

const terminalBoxBorder = /^[┌├└]─+(?:[┬┼┴]─+)*[┐┤┘]$/u;

function terminalBoxTable(rows, index) {
  function read(at) {
    let text = rows[at]?.text || "";
    let next = at + 1;
    while (rows[next]?.cells.isWrapped) text += rows[next++].text;
    return {text: text.trim(), next};
  }
  const first = read(index);
  const boxed = first.text.startsWith("┌") && terminalBoxBorder.test(first.text);
  const title = boxed ? read(first.next) : first;
  if (!title.text.includes("│")) return null;
  const rule = read(title.next);
  if (boxed ? !/^├─+(?:┼─+)*┤$/u.test(rule.text) : !/^─+(?:┼─+)+$/u.test(rule.text)) return null;
  const count = rule.text.split("┼").length;
  const readCells = (text) => {
    if (boxed) {
      if (!text.startsWith("│") || !text.endsWith("│")) return null;
      text = text.slice(1, -1);
    }
    const cells = text.split("│").map((cell) => cell.trim());
    return cells.length === count && cells.some(Boolean) ? cells : null;
  };
  const header = readCells(title.text);
  if (!header) return null;
  const body = [];
  let next = rule.next;
  let newRow = true;
  while (next < rows.length) {
    const row = read(next);
    if (boxed && terminalBoxBorder.test(row.text)) {
      next = row.next;
      if (row.text.startsWith("└")) break;
      newRow = true;
      continue;
    }
    const cells = readCells(row.text);
    if (!cells) break;
    if (!newRow && !cells[0]) body[body.length - 1] = joinTerminalCells(body.at(-1), cells);
    else body.push(cells);
    newRow = false;
    next = row.next;
  }
  return terminalMarkdownTable(header, body, next);
}

// Codex can strip fences and color the syntax instead. Require a whole
// colored line, not a single highlighted word in a sentence.
function terminalCodeRow(row) {
  const offset = row.text.search(/\S/);
  if (offset < 0 || !row.cells.getCell(row.column + offset)?.isFgRGB?.()) return false;
  let cell, col = row.column + offset;
  for (let i = offset; i < row.text.length;) {
    cell = row.cells.getCell(col, cell);
    if (!cell) return false;
    const chars = cell.getChars() || " ";
    if (chars.trim() && (!cell.isFgRGB() || cell.isBold() || cell.isUnderline?.())) return false;
    col += Math.max(1, cell.getWidth());
    i += chars.length;
  }
  return true;
}

function extendTerminalReply(previous, text) {
  if (text.startsWith(previous)) return text;
  if (previous.startsWith(text)) return previous;
  const old = previous.split("\n");
  const fresh = text.split("\n");
  // A clipped frame can begin on a partial line and redraw its last line as it grows.
  for (let first = 0; first < Math.min(8, fresh.length); first++) {
    if (fresh[first].trim().length < 12) continue;
    for (let at = old.length - 1; at >= 0; at--) {
      if (old[at] !== fresh[first]) continue;
      let overlap = 1;
      while (at + overlap < old.length && old[at + overlap] === fresh[first + overlap]) overlap++;
      if (at + overlap < old.length - 1 || overlap < 2 && old[at].length < 32 ||
          first + overlap >= fresh.length) continue;
      return old.slice(0, at).concat(fresh.slice(first)).join("\n");
    }
  }
  return previous;
}

// Active tools alternate between a spinner and the ordinary answer bullet.
// Codex bolds the verb alone. Plain snapshots can lose that styling, so also
// check shell syntax without discarding every sentence starting with Running.
function codexActiveTool(text, cells) {
  const match = /^([•◦○●]) (\w+)(?:\s+(.*))?$/u.exec(text);
  if (!match) return false;
  const [, marker, verb, rest = ""] = match;
  const actions = ["Running", "Exploring", "Searching", "Calling"];
  if (!actions.includes(verb)) {
    return !rest && verb.length >= 2 && actions.some(action => action.startsWith(verb)) &&
      !!cells.getCell(2)?.isBold();
  }
  if (marker === "◦" || marker === "○" ||
      (cells.getCell(2)?.isBold() && !cells.getCell(3 + verb.length)?.isBold())) return true;
  if (verb === "Calling" && !rest) return true;
  if (verb !== "Running") return false;
  return !rest || /^(?:cd|ls|pwd|echo|cat|rg|git|python[23]?|node|bash|sh|npm|pytest|cargo)(?:\s|$)/u.test(rest) ||
    /^(?:sleep\s+\d|[\w.-]+=|\.?\.?\/|[\w.\/-]+\s+-[\w-]|\S+\s*&&\s)/u.test(rest);
}

// Codex uses the same bullet for assistant text and patch previews. Check the
// header before converting any rows to Markdown, including an incomplete paint.
function codexPatchPreview(label, cells, rows) {
  const verb = /^(?:Edited|Editing|Added|Created|Deleted|Moved|Renamed|Updated)(?=\s|$)/u.exec(label)?.[0];
  if (!verb) return ("Edited".startsWith(label) || "Editing".startsWith(label)) && cells.getCell(2)?.isBold();
  // The CLI bolds just the action, leaving the path in regular weight.
  if (cells.getCell(0)?.isDim?.() && cells.getCell(2)?.isBold() && !cells.getCell(3 + verb.length)?.isBold()) return true;

  // rows are collected bottom-up. A narrow terminal can wrap even the stats.
  let header = label;
  for (let i = rows.length - 1; i >= 0 && rows[i].cells.isWrapped; i--) header += rows[i].text;
  return /\(\+\d+(?:\s+[-−]\d*)?\)?$/u.test(header) ||
    /^(?:Edited|Editing)(?:\s+\d+ files?|\s+\S*[\w~-])?$/u.test(header) ||
    rows.some(row => /^\s*\d+\s+[+−-]/u.test(row.text));
}

// Codex redraws a growing table in place. Its first paint may replace the
// entire paragraph, then the header scrolls off and column widths change.
// Join decoded cells, never raw divider lines or a guessed character offset.
function continueCodexTable(rows, previous, frame) {
  const heavy = rows.findLastIndex(row => /^ *━{3,}(?: {2,}━{3,})+ *$/u.test(row.text));
  const old = previous.split("\n");
  const divider = old.findLastIndex(line => /^\|(?: --- \|){2,}$/.test(line));
  let prefix, table;
  if (heavy > 0) {
    table = codexTerminalTable(rows, heavy - 1);
    if (!table) return "";
    const heading = table.text.split("\n", 1)[0];
    const same = divider > 0 && old[divider - 1] === heading;
    // A full header with no reply bullet can be a repaint from scrollback.
    // Keep its identity separate from the prose we would append it to.
    if (!same && frame) frame.detachedTable = liveReplyTextKey(table.text);
    prefix = (same ? old.slice(0, divider - 1).join("\n") : previous).trimEnd() + "\n\n" + table.text;
  } else {
    if (divider < 1) return "";
    const light = rows.findIndex(row => /^ *─{3,}(?: {2,}─{3,})+ *$/u.test(row.text));
    if (light < 0) return "";
    table = codexTerminalTable(rows, light - 1, true);
    if (!table?.body.length) return "";
    let end = divider + 1;
    while (old[end]?.startsWith("| ")) end++;
    let count = Math.min(end - divider - 1, table.body.length);
    while (count && !table.body.slice(0, count).every((line, i) => line === old[end - count + i])) count--;
    if (!count) return "";
    prefix = old.slice(0, end).concat(table.body.slice(count)).join("\n");
  }
  const tail = rows.slice(table.next).map(terminalReplyMarkup).join("\n").trim();
  return prefix.trim() + (tail ? "\n\n" + tail : "");
}

// Codex can replace "Working" with a free-form activity. Only recognize the
// timed interrupt hint near the editor, never a verb in the assistant's prose.
function codexActivity(line, start, end) {
  for (let row = end - 1; row >= Math.max(start, end - 8); row--) {
    if (!/^\s*[•◦○●]\s+/u.test(line(row))) continue;
    const hint = Array.from({length: end - row}, (_, i) => line(row + i).trim()).join(" ")
      .replace(/^[•◦○●]\s+/u, "");
    const match = hint.match(/^(.{1,220}?)\s+\((<?\d+(?:\.\d+)?[hms](?:\s*\d+[ms])*)\s*[•·]\s*esc\s+to\s+interrupt\s*\)/i);
    if (match) return {row, label: match[1], elapsed: match[2]};
    if (/^(?:Working|Waiting for background terminal|Compacting context)\b.*\besc\s+to\s+interrupt\b/i.test(hint)) {
      return {row, label: hint.split(/\s+\(/)[0]};
    }
    break;
  }
  return null;
}

function terminalReplyFrame(term, kind, previous, watching = false, activityOnly = false) {
  const buffer = term.buffer.active;
  const bottom = Math.min(buffer.length, buffer.baseY + term.rows);
  const start = Math.max(0, bottom - 2048);
  const line = (row) => buffer.getLine(row)?.translateToString(true) || "";
  const prompt = {codex: /^[›»](?:\s|$)/, claude: /^❯(?:\s|$)/, agy: /^>(?:\s|$)/}[kind];
  if (!prompt) return {busy: false, text: ""};

  let input = bottom - 1;
  while (input >= buffer.baseY && !prompt.test(line(input))) input--;
  if (input < buffer.baseY) return null; // The CLI can clear the screen between two writes.
  const footer = Array.from({length: bottom - input - 1}, (_, offset) => line(input + offset + 1)).join(" ");
  let end = input;
  const divider = /^\s*(?:─{4,}|━{4,})\s*$/u;
  const progress = /^(?:[\u2800-\u28ff]\s|[✻✶✽✳✢*]\s.*\b(?:for|tokens)\b|└\s*Tip:|\s*[•◦○●]\s+(?:Working|Waiting for background terminal|Compacting context)\b|\s*Worked for [\d<])/u;
  while (end > start && (!line(end - 1).trim() || divider.test(line(end - 1)))) end--;
  const activity = kind === "codex" && codexActivity(line, buffer.baseY, end);
  if (activity) end = activity.row;
  const busy = kind === "agy" ? /\besc to cancel\b/i.test(footer) : !!activity || /\besc to interrupt\b/i.test(footer);
  const frame = {busy, text: ""};
  if (activity) frame.activity = activity;
  // Compaction repaints earlier rows but cannot stream a new assistant reply.
  if (activityOnly || /^Compacting context$/i.test(activity?.label)) return frame;
  if (!busy && !previous && !watching) return frame;
  while (end > start && (!line(end - 1).trim() || divider.test(line(end - 1)) || progress.test(line(end - 1)))) end--;
  if (end <= start) return frame;

  const rows = [];
  let foundStart = false;
  for (let row = end - 1; row >= start; row--) {
    const text = line(row);
    const cells = buffer.getLine(row);
    // A compaction notice can sit above repainted history, including a
    // complete table. Stop here instead of treating its bullet as a reply.
    if (kind === "codex" && /^[•●]\s+Context compacted(?:\s*[·•]\s*<?\d+(?:\.\d+)?[hms](?:\s*\d+[ms])*)?\s*$/iu.test(text)) return frame;
    // A reconnect can repaint the tool tree before the room state arrives.
    if (kind === "codex" && /^\s*└\s*vibe_consult\.\w+\s*\(/u.test(text)) return frame;
    if (cells.isWrapped) {
      rows.push({cells, text, column: 0});
      continue;
    }
    if (kind === "agy") {
      if (!text.trim() || text.startsWith("  ")) {
        if (/^\s*⎿\s/u.test(text)) return frame;
        // AGY renders the submitted prompt, including its wrapped lines, in blue.
        if (text && agyEchoStyle(cells.getCell(2))) {
          foundStart = true;
          break;
        }
        rows.push({cells, text: text.slice(2), column: 2});
        continue;
      }
      if (/^(?:▸|○)\s*Thought\b|^[•●]\s+(?:Explored|Ran|Called|Searched)\b/i.test(text) || prompt.test(text)) {
        foundStart = true;
        break;
      }
      return frame;
    }

    if (kind === "codex" && codexActiveTool(text, cells)) return frame;
    const marker = kind === "codex" ? /^•\s(.*)$/u : /^[●⏺]\s(.*)$/u;
    const match = text.match(marker);
    if (match) {
      const label = match[1];
      const color = cells.getCell(0);
      const claudeTool = kind === "claude" && color?.isFgPalette() &&
        ![7, 15, 231].includes(color.getFgColor());
      const toolLabel = /^(?:Ran|Explored|Searched|Called|Updated Plan|Working|Waiting|Reconnecting)\b|^(?:Bash|Read|Write|Edit|Update|Search|Glob|Grep|Agent|TodoWrite|WebFetch|WebSearch|Task)\(/i;
      const codexTool = kind === "codex" && (/^(?:Messages to be submitted|Queued follow-up inputs|Compacting context|Service tier set to)\b/i.test(label) ||
        /\(\d+[hms](?:\s*\d+[ms])*\s*[•·]\s*esc\b/i.test(label) ||
        codexPatchPreview(label, cells, rows));
      if (claudeTool || codexTool || toolLabel.test(label.trimStart())) return frame;
      if (kind === "codex") {
        // A visible prompt directly above the bullet can disambiguate an
        // intentional repeat from a redraw of a previous turn.
        let above = row - 1;
        while (above >= start && !line(above).trim()) above--;
        if (above >= start && codexInputPrompt.test(line(above))) {
          frame.prompt = line(above).replace(codexInputPrompt, "").trim();
        }
      }
      rows.push({cells, text: label, column: 2});
      foundStart = true;
      break;
    }
    const boxedRow = kind === "claude" && /^│.*│$/u.test(text.trim());
    if (text && (!/^\s{2}/.test(text) || /^\s*(?:⎿|└|│)\s/u.test(text) && !boxedRow)) {
      if (kind === "codex" && previous && watching && !prompt.test(text) && !progress.test(text) &&
          !/^\s*(?:⎿|└|│)/u.test(text)) break;
      return frame;
    }
    rows.push({cells, text: text.slice(2), column: 2});
  }

  // A long reply can scroll its marker out of tmux's visible pane. Only continue
  // an existing reply when its trailing lines overlap the new screen.
  rows.reverse();
  if (!foundStart && kind === "codex" && previous && watching) {
    const table = continueCodexTable(rows, previous, frame);
    if (table) return {...frame, text: table};
  }
  let text = terminalRowsMarkdown(rows, kind);
  if (!foundStart && previous && text) {
    text = extendTerminalReply(previous, text);
  } else if (!foundStart && kind !== "agy" && !previous) return frame;
  return {...frame, text};
}

// Main and side replies share terminal cell styling, soft wraps and tables.
function terminalRowsMarkdown(rows, kind) {
  let text = "", fence = "";
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (kind === "codex" && !fence && !row.cells.isWrapped && terminalCodeRow(row)) {
      let code = row.text;
      while (index + 1 < rows.length) {
        const next = rows[index + 1];
        if (!next.cells.isWrapped && !terminalCodeRow(next)) break;
        code += (next.cells.isWrapped ? "" : "\n") + next.text;
        index++;
      }
      const marker = "~".repeat(Math.max(3, ...Array.from(code.matchAll(/^ {0,3}~+/gm), m => m[0].length + 1)));
      text += (text ? "\n" : "") + marker + "\n" + code + "\n" + marker + "\n";
      continue;
    }
    const table = !fence && (kind === "codex" ? codexTerminalTable(rows, index) : terminalBoxTable(rows, index));
    if (table) {
      text = (text ? text.trimEnd() + "\n\n" : "") + table.text + "\n";
      index = table.next - 1;
      continue;
    }
    if (!row.cells.isWrapped && text) text += "\n";
    const delimiter = row.text.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    text += fence || delimiter ? row.text : terminalReplyMarkup(row);
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter.startsWith(fence)) fence = "";
    }
  }
  return text.trim();
}

// Codex can emit private-use delimited display instructions directly in prose.
// Interpret only recognized display payloads. Never send their IDs to a tool.
function codexDisplayText(text, streaming) {
  if (!text.includes("genui") && !streaming) return text;
  if (!/[\ue000-\uf8ff]/u.test(text)) return text;
  let fence = "";
  return text.split("\n").map((line, index, lines) => {
    const marker = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = "";
      return line;
    }
    if (fence || line.startsWith("    ")) return line;
    const clean = line.replace(/[\ue000-\uf8ff]genui[\ue000-\uf8ff]([^\ue000-\uf8ff]+)[\ue000-\uf8ff]/gu,
      (full, raw) => {
        try {
          const id = JSON.parse(raw)?.display_automation?.automation_id;
          if (typeof id === "string" && id) return "〔" + uiText("自动化任务") + "〕";
        } catch {}
        return full;
      });
    if (!streaming || index !== lines.length - 1) return clean;
    return clean.replace(/[\ue000-\uf8ff](?:g|ge|gen|genu|genui(?:[\ue000-\uf8ff][^\ue000-\uf8ff]*)?)?$/u, "");
  }).join("\n");
}

function liveReplyTextKey(text) {
  return text.normalize("NFKC")
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*[-+*•◦▪‣] +/gm, "")
    .replace(/^[ \t]*[`~]{3,}[^\n]*$/gm, "")
    .replace(/^[ \t|:-]+$/gm, "")
    .replace(/[\s`*_~#|>•\u2500-\u257f]/g, "");
}

// Codex displays [label](/project/docs/a.md) as label (docs/a.md).
// Compare against actual saved destinations, never synthesize links from terminal text.
function matchesRenderedLinks(liveKey, text, key) {
  if (liveKey.length <= key.length || !text.includes("](") || !liveKey.includes("(")) return false;
  const paths = new Map();
  for (const [, raw] of text.matchAll(/\]\(([^()\n]+)\)/g)) {
    const path = liveReplyTextKey(raw.replace(/#L\d+(?:-L?\d+)?$/i, "")).replace(/^\.\//, "");
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (!name) continue;
    if (!paths.has(name)) paths.set(name, []);
    paths.get(name).push(path);
  }
  const stripped = liveKey.replace(/\(([^()]+)\)/g, (whole, raw) => {
    const path = raw.replace(/^\.\//, "").replace(/:\d+(?::\d+)?$/, "");
    const candidates = paths.get(path.slice(path.lastIndexOf("/") + 1));
    return candidates?.some(saved => saved === path || saved.endsWith("/" + path)) ? "" : whole;
  });
  return stripped === key;
}

// Growing replies keep their finalized Markdown blocks; only the block that is still
// streaming can change. Match those block sources back to their whitespace-separated text.
function replyBlockPrefix(blocks, text) {
  if (!blocks?.length) return {keep: 0, offset: 0};
  let offset = 0, keep = 0, start = 0;
  while (keep < blocks.length) {
    while (offset < text.length && /\s/.test(text[offset])) offset++;
    const source = blocks[keep].source;
    if (!source || !text.startsWith(source, offset)) break;
    start = offset;
    offset += source.length;
    keep++;
  }
  // Re-lex the last matched block too: it may still be growing or may split.
  if (keep > 0) { keep--; offset = start; }
  return {keep, offset};
}

// Split a streaming reply into Markdown blocks, lexing only the part after the stable prefix.
function replyParts(lexer, blocks, text, linked) {
  const prefix = linked ? {keep: 0, offset: 0} : replyBlockPrefix(blocks, text);
  const tokens = lexer(text.slice(prefix.offset));
  if (Object.keys(tokens.links).length || tokens.some((token) => token.type === "html")) {
    return {parts: [text], linked: true};
  }
  return {parts: [
    ...(blocks || []).slice(0, prefix.keep).map((block) => block.source),
    ...tokens.filter((token) => token.type !== "space").map((token) => token.raw),
  ], linked: false};
}

// Keep unchanged articles and formatted blocks attached, including selections
// and scroll positions inside wide tables and code blocks.
function reconcileNodes(parent, nodes) {
  const keep = new Set(nodes);
  for (const child of [...parent.childNodes]) {
    if (!keep.has(child)) child.remove();
  }
  let next = parent.firstChild;
  for (const node of nodes) {
    if (node !== next) parent.insertBefore(node, next);
    else next = next.nextSibling;
  }
}

const HISTORY_BATCH = 64;
const CHAT_BOTTOM_THRESHOLD = 32;

// Historical Markdown is stable across many terminal paints.
const replyKeys = new WeakMap();
function savedReplyKey(entry) {
  const cached = replyKeys.get(entry);
  if (cached && cached.text === entry.text) return cached.key;
  const key = liveReplyTextKey(entry.text || "");
  replyKeys.set(entry, {text: entry.text, key});
  return key;
}

function chatMessageTime(entry) {
  return entry?.time == null ? NaN : new Date(entry.time).getTime();
}

function sameSavedMessage(first, second) {
  if (first.role !== second.role || (first.answers || second.answers) &&
      JSON.stringify(first.answers) !== JSON.stringify(second.answers)) return false;
  // The index can timestamp the start of a reply while the log records completion.
  if (first.item_id && second.item_id) return first.item_id === second.item_id;
  return first.text === second.text &&
    (!first.turn || !second.turn || first.turn === second.turn) &&
    (first.id === second.id || Math.abs(chatMessageTime(first) - chatMessageTime(second)) < 1000);
}

function newerCodexMessages(indexed, recent) {
  const latest = indexed.findLast((entry) => Number.isFinite(chatMessageTime(entry)));
  // Consume each saved row at most once, even for adjacent identical prompts.
  let next = 0, overlap = -1;
  for (const [index, entry] of recent.entries()) {
    const match = indexed.findIndex((saved, i) => i >= next && sameSavedMessage(saved, entry));
    if (match < 0) continue;
    next = match + 1;
    overlap = index;
    if (next === indexed.length) break;
  }
  if (!latest) return recent.slice(overlap + 1);
  const cutoff = chatMessageTime(latest);
  return recent.slice(overlap + 1).filter((entry) => {
    const time = chatMessageTime(entry);
    return time > cutoff || (overlap >= 0 && time === cutoff);
  });
}

function queuedMessageEntries(page) {
  if (!page || page.end !== page.total) return [];
  const queued = [];
  for (const entry of page.queued || []) {
    const text = (entry.body || entry.text || "").trim();
    if (!text || /^<(?:task-notification|system-reminder)>/.test(text)) continue;
    queued.push({...entry, text, role: "user", queued: true});
  }
  return queued;
}

// Reading marks belong to the open tab, never to a saved transcript or snapshot.
const ReadingMarks = {
  tabs: new WeakMap(),

  init() {
    this.strip = $("reading-marks");
    $("add-reading-mark").addEventListener("click", () => this.add());
  },

  select(session) {
    if (!this.strip) return;
    if (session && !this.tabs.has(session)) this.tabs.set(session, {next:1, marks:[]});
    this.tab = this.tabs.get(session);
    this.paint();
  },

  paint() {
    const {strip, tab} = this;
    strip.replaceChildren();
    strip.hidden = !tab?.marks.length;
    if (strip.hidden) return;
    for (const mark of tab.marks) {
      const row = element("div", "reading-mark");
      const jump = button("", "mark-jump", () => Conversation.jumpToMark(mark), mark.number < 100 ? "mark" : null);
      jump.append(element("span", "", mark.number));
      const remove = button("", "mark-remove", () => {
        const at = tab.marks.indexOf(mark);
        if (at < 0) return;
        tab.marks.splice(at, 1);
        if (!tab.marks.length) tab.next = 1;
        row.remove();
        strip.hidden = !tab.marks.length;
      }, "close");
      for (const [control, label] of [[jump,"跳到书签"], [remove,"移除书签"]]) {
        control.title = uiText(label) + " " + mark.number;
        control.setAttribute("aria-label", control.title);
      }
      row.append(jump, remove);
      strip.append(row);
    }
    strip.scrollTop = strip.scrollHeight;
  },

  // Only measure blocks on a click. A relative position within a paragraph
  // survives changes in font size, window width and the file pane.
  blocks(article) {
    return article.querySelectorAll(".chat-body > :not(ul,ol), .chat-body > :is(ul,ol) > li");
  },

  add() {
    const scroll = $("chat-scroll");
    const middle = scroll.getBoundingClientRect().top + scroll.clientHeight / 2;
    const article = Conversation.firstChildBelow(middle) || $("chat-messages").lastElementChild;
    const id = article?.dataset.message || article?.dataset.group;
    const live = article && Conversation.liveReply?.card?.article === article;
    if (!this.tab || (!id && !live)) return notice(uiText("此处暂无可标记的消息"));
    const blocks = this.blocks(article);
    const block = Array.from(blocks).findIndex(node => node.getBoundingClientRect().bottom >= middle);
    const rect = (blocks[block] || article).getBoundingClientRect();
    const page = Conversation.page;
    const index = page?.messages.findIndex(item => item.id === id);
    this.tab.marks.push({number:this.tab.next++, id, group:!!article.dataset.group,
      index:index >= 0 ? page.offset + index : null, block,
      ratio:(middle - rect.top) / Math.max(1, rect.height),
      live:!id && live ? new WeakRef(article) : null});
    this.paint();
  },

  resolve(id, saved, page) {
    for (const mark of this.tab?.marks || []) {
      if ((id && mark.id === id) || mark.live?.deref() === saved) {
        mark.id = saved.dataset.message;
        const at = page?.messages.findIndex(item => item.id === mark.id);
        if (at >= 0) mark.index = page.offset + at;
        mark.live = null;
      }
    }
  },
};

const Conversation = {
  session: null, page: null, anchored: false, anchorId: null, request: 0,
  polling: false, navigating: false, loaded: false,
  drag: null,
  cards: new Map(),
  cache: new Map(),
  historyLoads: new Set(),
  scrollPosition: 0,
  paging: null,
  pageErrors: new Set(),
  liveRenderTimer: null, liveRenderAt: 0, liveRenderCost: 0,
  expandedAnchors: new Set(), anchorOutputs: new Map(), anchorOutputNodes: new Map(),

  init() {
    ReadingMarks.init();
    this.activityBar = $("codex-activity");
    $("older-messages").addEventListener("click", () => {
      if (this.session?.kind === "codex" && this.page?.pending_full) this.loadCompleteCodexHistory();
      else this.loadPage(-1);
    });
    $("newer-messages").addEventListener("click", () => this.loadPage(1));
    $("message-start").addEventListener("click", () => this.jumpWithinMessage(false));
    $("message-end").addEventListener("click", () => this.jumpWithinMessage(true));
    $("latest-messages").addEventListener("click", () => this.latest());
    $("previous-anchor").addEventListener("click", () => this.step(-1));
    $("next-anchor").addEventListener("click", () => this.step(1));
    $("open-anchors").addEventListener("click", () => {
      if ($("anchor-dialog").open) return $("anchor-dialog").close();
      $("anchor-search").value = "";
      $("anchor-favorites").setAttribute("aria-pressed", "false");
      this.anchorFavorites = null;
      this.expandedAnchors.clear();
      this.closeAnchorNote();
      this.renderAnchors();
      showActionPanel($("anchor-dialog"), $("open-anchors"), () => {
        if (this.noteEditor) this.closeAnchorNote();
        else $("anchor-dialog").close();
      });
      // The list runs oldest to newest, so the latest input sits at the bottom.
      const entries = $("anchor-entries");
      entries.scrollTop = entries.scrollHeight;
      if (matchMedia("(pointer: fine)").matches) $("anchor-search").focus();
      this.loadAnchorFavorites();
    });
    $("anchor-note-cancel").addEventListener("click", () => this.closeAnchorNote());
    $("anchor-note-save").addEventListener("click", () => this.saveAnchorNote());
    $("anchor-note").addEventListener("input", () => this.updateNoteAction());
    $("anchor-note").addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (!event.repeat) void this.saveAnchorNote();
    });
    $("anchor-search").addEventListener("input", () => this.renderAnchors());
    $("anchor-favorites").addEventListener("click", (event) => {
      const button = event.currentTarget;
      button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true"));
      $("anchor-entries").scrollTop = 0;
      this.renderAnchors();
    });
    $("chat-scroll").addEventListener("scroll", () => {
      const sample = Delivery.sample(Delivery.scroll);
      const previous = this.scrollPosition;
      this.syncScroll();
      if (this.scrollPosition !== previous) {
        this.loadAtEdge(Math.sign(this.scrollPosition - previous));
        clearTimeout(this.readTimer);
        this.readTimer = setTimeout(() => window.workspaceStateChanged?.(), 180);
      }
      Delivery.mark(sample, "handler");
    }, {passive: true});
    const track = $("chat-scrollbar");
    track.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      const thumb = $("chat-scroll-thumb").getBoundingClientRect();
      this.drag = event.target === $("chat-scroll-thumb") ? event.clientY - thumb.top : thumb.height / 2;
      track.setPointerCapture(event.pointerId);
      this.dragScroll(event);
      event.preventDefault();
    });
    track.addEventListener("pointermove", (event) => this.dragScroll(event));
    track.addEventListener("lostpointercapture", () => {
      this.drag = null;
      this.loadAtEdge();
    });
    track.addEventListener("keydown", (event) => {
      const scroll = $("chat-scroll");
      const offsets = {ArrowUp: -36, ArrowDown: 36, PageUp: -scroll.clientHeight,
        PageDown: scroll.clientHeight, Home: -scroll.scrollHeight, End: scroll.scrollHeight};
      if (!(event.key in offsets)) return;
      event.preventDefault();
      scroll.scrollTop += offsets[event.key];
    });
    new ResizeObserver(() => {
      this.restoreScroll();
      this.syncScroll();
      const scroll = $("chat-scroll");
      if (scroll.scrollHeight <= scroll.clientHeight) this.loadAtEdge();
    }).observe($("chat-scroll"));
    // Images, diagrams and expanded tool groups can move the reading position without scrolling.
    new ResizeObserver(() => this.syncScroll()).observe($("chat-messages"));
    setInterval(() => {
      if (!this.session?.attached || document.hidden) return;
      void this.readCodexTail();
      if (!this.navigating && !this.polling) this.readLatest();
    }, 1550);
  },

  open(session, anchor = null, reading = null, bookmark = null) {
    this.clearLiveReply(false);
    clearTimeout(this.liveRenderTimer);
    this.liveRenderTimer = null;
    this.liveRenderAt = 0;
    this.liveRenderCost = 0;
    this.noteEditor = null;
    this.expandedAnchors = new Set();
    this.anchorOutputs = new Map();
    this.anchorOutputNodes = new Map();
    this.request++;
    this.session = session;
    ReadingMarks.select(session);
    this.cards = new Map();
    this.codexTail = null;
    this.tailPoll = null;
    this.paging = null;
    this.pageErrors.clear();
    this.anchorFavorites = null;
    const cached = this.cachedHistory(session);
    const saved = !anchor && session && reading?.page?.id === session.id &&
      !(session.kind === "codex" && reading.page.pending_full && cached) ? reading : null;
    this.page = saved?.page ? {...saved.page} : cached;
    if (saved?.codexTail && saved.codexTail.id === session?.id) this.codexTail = saved.codexTail;
    this.anchored = Boolean(saved?.anchored && !saved.scroll?.latest);
    this.anchorId = saved?.anchorId || null;
    this.savedScroll = saved?.scroll || null;
    this.savedGroups = saved?.groups || null;
    this.loaded = Boolean(this.page);
    this.loadError = null;
    this.initialAnchor = anchor;
    this.pendingBookmark = !anchor && session?.id && bookmark?.key === this.cacheKey(session) ? bookmark : null;
    this.polling = false;
    this.navigating = false;
    if ($("anchor-dialog").open) $("anchor-dialog").close();
    this.render({bottom: !saved});
    if (session && (session.id || session.token)) {
      if (this.pendingBookmark) return void this.resumeReading(session, bookmark);
      void this.readCodexTail();
      if (anchor) this.readLatest().then(() => {
        if (this.session === session && this.initialAnchor === anchor &&
            !(session.kind === "codex" && this.page?.pending_full)) this.openAnchor(anchor);
      });
      else this.readLatest();
    }
  },

  // A checkpoint contains a stable message ID and an offset, never the transcript.
  bookmark(session = this.session, reading = null) {
    if (!session?.id) return;
    if (session === this.session && !reading) {
      if (this.pendingBookmark) return this.pendingBookmark;
      const saved = this.savedScroll;
      this.saveScroll();
      reading = {page: this.page, scroll: this.savedScroll};
      this.savedScroll = saved;
    }
    const page = reading?.page, position = reading?.scroll;
    const id = position?.message || position?.group;
    if (!id || position.latest || page?.id !== session.id || page.pending_full) return;
    const at = page.messages.findIndex(entry => entry.id === id);
    if (at < 0) return;
    return {key: this.cacheKey(session), index: page.offset + at, id, group: !!position.group, offset: position.offset};
  },

  async resumeReading(session, bookmark) {
    const request = ++this.request;
    this.setNavigating(true);
    let restored = false;
    try {
      if (!Number.isSafeInteger(bookmark.index) || bookmark.index < 0 || !Number.isFinite(bookmark.offset)) return;
      const after = Math.max(0, bookmark.index - 12);
      const history = await this.fetch({after, complete: 1}, request);
      if (!history || history.id !== session.id || history.pending_full ||
          history.messages[bookmark.index - history.offset]?.id !== bookmark.id) return;
      this.rememberPage(session, history);
      this.page = history;
      this.loaded = this.anchored = true;
      this.savedScroll = {latest: false, top: 0, offset: bookmark.offset,
        [bookmark.group ? "group" : "message"]: bookmark.id};
      this.render();
      restored = true;
    } catch {
      // The history may have been rewritten or removed.
    } finally {
      if (this.session === session && this.request === request) {
        this.pendingBookmark = null;
        this.setNavigating(false);
        if (!restored) void this.readLatest(true);
        void this.readCodexTail();
      }
    }
  },

  firstChildBelow(edge) {
    const children = $("chat-messages").children;
    let lo = 0, hi = children.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (children[mid].getBoundingClientRect().bottom <= edge) lo = mid + 1;
      else hi = mid;
    }
    return children[lo];
  },

  saveScroll() {
    const scroll = $("chat-scroll");
    if (!this.page || !scroll.clientHeight) return;
    const edge = scroll.getBoundingClientRect().top;
    const first = this.firstChildBelow(edge);
    this.savedScroll = {latest: this.page.end === this.page.total && this.nearBottom(),
      top: scroll.scrollTop, message: first?.dataset.message, group: first?.dataset.group,
      offset: first ? first.getBoundingClientRect().top - edge : 0};
  },

  readingState() {
    if (!this.page) return null;
    this.saveScroll();
    const groups = Array.from($("chat-messages").querySelectorAll("details[open]"), (node) => node.dataset.group);
    return {page: this.page, anchored: this.anchored, anchorId: this.anchorId, scroll: this.savedScroll, groups,
      codexTail: this.codexTail};
  },

  restoreScroll() {
    const position = this.savedScroll;
    const scroll = $("chat-scroll");
    if (!position || !scroll.clientHeight) return false;
    this.savedScroll = null;
    const anchor = position.message ? this.messageNode(position.message) : position.group &&
      Array.from($("chat-messages").children).find((node) => node.dataset.group === position.group);
    if (position.latest) scroll.scrollTop = scroll.scrollHeight;
    else if (anchor) scroll.scrollTop += anchor.getBoundingClientRect().top - scroll.getBoundingClientRect().top - position.offset;
    else scroll.scrollTop = position.top;
    return true;
  },

  clearActivity() {
    clearTimeout(this.activityTimeout);
    this.activityTimeout = null;
    this.activity = null;
    if (!this.activityBar || this.activityBar.hidden) return;
    this.activityBar.hidden = true;
    $("activity-label").textContent = "";
    $("activity-time").textContent = "";
  },

  updateActivity(frame, streaming) {
    if (!this.activityBar) return;
    // During a paragraph the CLI can hide its status entirely. Keep the
    // last label alive on each new chunk, even if history already caught up.
    if (frame.busy || streaming) {
      clearTimeout(this.activityTimeout);
      this.activityTimeout = null;
    }
    if (!frame.busy && !this.activityTimeout && (streaming || this.activity)) {
      this.activityTimeout = setTimeout(() => this.clearActivity(), 1800);
    }
    if (!frame.busy && !streaming) return;
    const next = frame.activity || this.activity || {label: uiText("执行中")};
    if (next === this.activity) return;
    const follow = this.activityBar.hidden && !this.anchored && this.nearBottom();
    if (next.label !== this.activity?.label) $("activity-label").textContent = next.label;
    if (next.elapsed !== this.activity?.elapsed) $("activity-time").textContent = next.elapsed || "";
    this.activity = next;
    this.activityBar.hidden = false;
    if (follow) $("chat-scroll").scrollTop = $("chat-scroll").scrollHeight;
  },

  // During a round, Codex redraws old prose and long tool results in the
  // same cells. Use saved assistant events for text and the TUI for status.
  codexRoundActive() {
    return this.session?.kind === "codex" && typeof Collaboration !== "undefined" &&
      Collaboration.activeRound?.(this.session);
  },

  observeTerminal(session, view, lines) {
    if (session !== this.session) return;
    // A fast first paragraph can replace Working within a single animation frame.
    if (session.kind === "codex" && view.agentBusy && !view.agentLock) {
      this.streamSocket = view.socket;
      this.streamUntil = Date.now() + 15000;
      if (lines) {
        const activity = codexActivity(i => lines[i], 0, codexComposerRow(lines));
        if (activity) this.pendingActivity = activity;
      }
    }
    if (this.liveFrame) return;
    this.liveFrame = requestAnimationFrame(() => {
      this.liveFrame = null;
      if (session !== this.session || session !== state.current || view !== activeView) return;
      if (!session.attached || view.socket?.readyState !== WebSocket.OPEN || view.nativeLocked ||
          view.codexSide || (view.sideChat && view.sideChat.phase !== "draft") || view.codexUpdate || Approval.current ||
          (session.id && view.observedCodexId && session.id !== view.observedCodexId)) {
        this.clearLiveReply();
        return;
      }
      if (view.agentLock) return;
      const previous = this.liveReply;
      // Codex hides Working as soon as the first paragraph is painted.
      // Keep following this turn without treating a stale screen at attach as new.
      const watching = this.streamSocket === view.socket && Date.now() < this.streamUntil;
      const frame = terminalReplyFrame(view.terminal, session.kind, previous?.text, watching, this.codexRoundActive());
      if (!frame) return;
      if (frame.busy) {
        this.streamSocket = view.socket;
        this.streamUntil = Date.now() + 15000;
        clearTimeout(this.finishTimer);
        this.finishTimer = null;
      }
      // A status repaint can arrive before the history poll. Wait for a
      // reply paint before attaching an entirely new, unanchored table.
      const statusRepaint = frame.detachedTable && (frame.activity || this.pendingActivity);
      const changed = !statusRepaint && frame.text && frame.text !== previous?.text;
      if (changed && (frame.busy || watching || previous)) {
        const key = liveReplyTextKey(frame.text);
        const echo = this.lastTerminalReply;
        const messages = this.displayedMessages();
        const saved = !previous && echo && echo.id === messages.at(-1)?.id && echo.key.startsWith(key);
        const shorter = previous && previous.key.startsWith(key) && key.length < previous.key.length;
        // An idle redraw can expose an unrelated earlier tool or message.
        const related = !previous || key.startsWith(previous.key) || key.includes(previous.key.slice(-160)) ||
          (previous.key.length >= 16 && key.startsWith(previous.key.slice(0, 16)));
        if (key && !saved && !shorter && (frame.busy || related) &&
            this.acceptDetachedTable(messages, frame.detachedTable) &&
            !this.earlierCodexReply(messages, key, frame.prompt)) {
          const resuming = !previous || previous.finished;
          const continuing = previous && (!previous.finished || related);
          const live = continuing ? previous : {start: this.page ? this.page.offset + messages.length : undefined};
          if (previous && live !== previous) this.clearLiveReply(true, true);
          clearTimeout(this.finishTimer);
          this.finishTimer = null;
          Object.assign(live, {text: frame.text, key, prompt: frame.prompt, finished: false, rechecked: false,
            detachedTable: frame.detachedTable});
          if (typeof Delivery !== "undefined") live.paintSample ??= Delivery.sample(Delivery.streams);
          this.liveReply = live;
          this.streamSocket = view.socket;
          this.streamUntil = Date.now() + 15000;
          this.scheduleLiveReply();
          if (resuming) this.updateStreamingControls();
        }
      }
      const live = this.liveReply;
      if (session.kind === "codex") {
        if (!frame.activity && this.pendingActivity) frame.activity = this.pendingActivity;
        this.pendingActivity = null;
        this.updateActivity(frame, changed && live?.text === frame.text);
      }
      if (frame.busy || !live || live.finished || this.finishTimer) return;
      // A pause affects the sync indicator only. Never delay painting new text.
      this.finishTimer = setTimeout(() => {
        this.finishTimer = null;
        if (this.liveReply !== live || this.session !== session) return;
        live.finished = true;
        this.updateStreamingControls();
        this.renderLiveReply();
        void this.readCodexTail();
        if (!this.polling && !this.navigating) this.readLatest();
      }, 750);
    });
  },

  updateStreamingControls() {
    if (typeof AgentControls !== "undefined") AgentControls.toolbar();
  },

  clearLiveReply(render = true, keepActivity = false) {
    this.pendingActivity = null;
    if (!keepActivity) this.clearActivity();
    this.streamSocket = null;
    this.streamUntil = 0;
    cancelAnimationFrame(this.liveFrame);
    clearTimeout(this.finishTimer);
    clearTimeout(this.liveRenderTimer);
    this.liveFrame = null;
    this.finishTimer = null;
    this.liveRenderTimer = null;
    this.lastTerminalReply = null;
    const live = this.liveReply;
    this.liveReply = null;
    if (render && live) this.updateStreamingControls();
    if (!render || !live?.card) return;
    if (live.savedId) this.render();
    else {
      live.card.article.remove();
      $("chat-empty").hidden = Boolean($("chat-messages").childElementCount);
      this.syncScroll();
    }
  },

  // Working can outlive a single exchange. After a follow-up the terminal
  // may repaint an older bullet, even several prompts behind the current one.
  earlierCodexReply(messages, key, prompt) {
    if (this.session?.kind !== "codex" || !this.page || this.page.end !== this.page.total || key.length < 12) return false;
    let pastPrompt = false, pastTool = false;
    for (let i = messages.length - 1; i >= Math.max(0, messages.length - HISTORY_BATCH); i--) {
      const entry = messages[i];
      if (entry.role === "user" && !pastPrompt) {
        if (prompt && terminalMessageMatches([prompt], entry.text || "")) return false;
        pastPrompt = true;
      }
      if (entry.role === "tool") pastTool = true;
      if (entry.role !== "assistant") continue;
      const saved = savedReplyKey(entry);
      // After a tool or prompt, a clipped repaint may contain only the
      // last paragraph of an older answer. Keep new prose quoting that tail.
      if (key.length >= 24 && saved.endsWith(key)) return pastPrompt || pastTool;
      if (saved === key || (key.length >= 20 && saved.startsWith(key)) ||
          (saved && matchesRenderedLinks(key, entry.text, saved))) return pastPrompt;
    }
    return false;
  },

  acceptDetachedTable(messages, table) {
    if (!table) return true;
    // A prompt alone gives us no baseline for a scrollback repaint. Wait
    // for a marked reply, overlapping rows, or the saved Markdown instead.
    let hasHistory = false;
    for (let i = messages.length - 1; i >= Math.max(0, messages.length - HISTORY_BATCH); i--) {
      const entry = messages[i];
      if (entry.role !== "assistant" || !entry.text) continue;
      hasHistory = true;
      if (entry.text.includes("|") && savedReplyKey(entry).includes(table)) return false;
    }
    return hasHistory;
  },

  savedReply(live, messages = this.displayedMessages()) {
    const page = this.page;
    if (!page || page.end !== page.total) return null;
    // A terminal can draw a rendered table or a link label with no trace of
    // its Markdown. Fall back only to a new assistant at the end of this turn.
    const tail = messages.at(-1);
    const newTail = tail?.role === "assistant" && page.offset + messages.length > live.start && !live.savedId;
    for (let i = messages.length - 1; i >= 0; i--) {
      const entry = messages[i];
      if (entry.role === "user") break;
      if (!live.savedId && page.offset + i < live.start && entry !== tail) break;
      if (entry.role !== "assistant") continue;
      if (live.savedId && entry.id !== live.savedId) continue;
      const key = savedReplyKey(entry);
      if (this.session?.kind === "codex" && key && matchesRenderedLinks(live.key, entry.text, key)) {
        return {entry, key: live.key};
      }
      if (entry.id === live.savedId) return {entry, key};
      if (!key) continue;
      // Formatting, wrapping and link destinations may differ from the CLI.
      if (key.startsWith(live.key) ||
          (live.key.length >= 16 && key.includes(live.key)) ||
          (live.key.startsWith(key) && (key.length >= 12 || page.offset + i >= live.start ||
            entry.id === this.lastTerminalReply?.id)) ||
          (page.offset + i >= live.start && (key.slice(0, 20) === live.key.slice(0, 20) ||
            key.slice(-20) === live.key.slice(-20)))) {
        return {entry, key};
      }
    }
    return newTail ? {entry: tail, key: liveReplyTextKey(tail.text)} : null;
  },

  // Reuse the original DOM node even when history arrives before the terminal
  // goes idle, or when a provider saves several revisions of the same reply.
  reconcileReply(messages = this.displayedMessages()) {
    const live = this.liveReply;
    if (!live) return;
    // History can catch up after the preview was painted. Retire only the
    // preview, keeping the current activity and stream watcher alive.
    if (this.codexRoundActive() || this.earlierCodexReply(messages, live.key, live.prompt)) {
      this.retireLiveReply();
      return;
    }
    const saved = this.savedReply(live, messages);
    if (!saved) return;
    const {entry, key} = saved;
    live.savedId = entry.id;
    live.card ??= this.cards.get(entry.id);
    if (live.card) this.cards.set(entry.id, live.card);
    if (key && live.key.length > key.length && live.key.startsWith(key)) {
      // An unfinished history snapshot normally lags the live preview. A tool
      // following this Codex message closes it, even while compaction is busy.
      const closed = this.session?.kind === "codex" && messages[messages.lastIndexOf(entry) + 1]?.role === "tool";
      if (!closed && this.acceptDetachedTable(messages, live.detachedTable)) return;
    }
    this.finishSavedReply(live);
  },

  finishSavedReply(live) {
    this.lastTerminalReply = {id: live.savedId, key: live.key};
    this.streamSocket = null;
    this.retireLiveReply();
  },

  retireLiveReply() {
    clearTimeout(this.finishTimer);
    clearTimeout(this.liveRenderTimer);
    this.finishTimer = null;
    this.liveRenderTimer = null;
    this.liveReply = null;
    this.updateStreamingControls();
  },

  // Heavy replies render at the pace they can afford; terminal parsing stays responsive.
  scheduleLiveReply() {
    if ($("chat-pane").hidden) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const due = this.liveRenderAt + Math.max(16, (this.liveRenderCost || 0) * 1.5) - now;
    if (this.liveRenderCost >= 12 && due > 8) {
      if (!this.liveRenderTimer) {
        this.liveRenderTimer = setTimeout(() => {
          this.liveRenderTimer = null;
          this.renderLiveReply();
        }, Math.min(64, due));
      }
      return;
    }
    this.renderLiveReply();
  },

  renderLiveReply(follow = this.nearBottom()) {
    clearTimeout(this.liveRenderTimer);
    this.liveRenderTimer = null;
    const live = this.liveReply;
    if (!live) return;
    const visible = this.session?.attached && !this.anchored && (!this.page || this.page.end === this.page.total)
      && !$("chat-pane").hidden;
    if (!visible) {
      if (live.card && !live.savedId) live.card.article.remove();
      return;
    }
    this.reconcileReply();
    if (!this.liveReply) {
      if (live.card && live.card.streaming) this.render({bottom: follow});
      return;
    }
    const started = typeof performance !== "undefined" ? performance.now() : Date.now();
    live.card ??= this.createCard("assistant");
    this.updateCard(live.card, live, true);
    if (!live.card.article.isConnected) $("chat-messages").append(live.card.article);
    $("chat-empty").hidden = true;
    if (follow && !$("chat-pane").hidden) {
      const scroll = $("chat-scroll");
      scroll.scrollTop = scroll.scrollHeight;
    }
    this.syncScroll();
    const ended = typeof performance !== "undefined" ? performance.now() : Date.now();
    this.liveRenderAt = ended;
    this.liveRenderCost = ended - started;
    if (live.paintSample) {
      Delivery.mark(live.paintSample, "rendered");
      live.paintSample = null;
    }
  },

  cacheKey(session) {
    return session?.id && JSON.stringify([session.host, session.kind, session.id]);
  },

  historyCache(session) {
    const key = this.cacheKey(session);
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
    }
    return cached;
  },

  rememberPage(session, page) {
    const key = this.cacheKey(session);
    if (!key || page.id !== session.id || page.pending_full) return false;
    const cached = this.historyCache(session) || {entries: new Map()};
    // A rewrite can reuse offsets for different messages. Drop old ranges when
    // a new page reveals that the transcript no longer has the same positions.
    const changed = cached.header && (page.total < cached.header.total ||
      page.messages.some((entry, i) => {
        const previous = cached.entries.get(page.offset + i);
        return previous && previous.id !== entry.id;
      }));
    if (changed) cached.entries.clear();
    const {messages, offset, end, ...header} = page;
    cached.header = header;
    messages.forEach((entry, i) => {
      cached.entries.delete(offset + i);
      cached.entries.set(offset + i, entry);
    });
    // Keep the active transcript intact. Older ranges can be fetched on demand.
    while (cached.entries.size > HISTORY_BATCH * 6) cached.entries.delete(cached.entries.keys().next().value);
    this.cache.set(key, cached);
    while (this.cache.size > 8) this.cache.delete(this.cache.keys().next().value);
    return Boolean(changed);
  },

  cachedHistory(session, {before, after, anchor} = {}) {
    const cached = this.historyCache(session);
    if (!cached) return null;
    const {entries, header} = cached;
    const {total} = header;
    let start, end;
    if (anchor) {
      if (entries.get(anchor.index)?.id !== anchor.id &&
          !(anchor.role === "goal" && (anchor.index === total || entries.has(anchor.index)))) return null;
      start = end = anchor.index;
      while (start > Math.max(0, anchor.index - 7) && entries.has(start - 1)) start--;
      while (end < Math.min(total, start + HISTORY_BATCH) && entries.has(end)) end++;
    } else if (after != null) {
      start = end = after;
      while (end < Math.min(total, start + HISTORY_BATCH) && entries.has(end)) end++;
    } else {
      start = end = before ?? total;
      while (start > Math.max(0, end - HISTORY_BATCH) && entries.has(start - 1)) start--;
    }
    if (start === end && total && !(anchor?.role === "goal" && end === total)) return null;
    const messages = Array.from({length: end - start}, (_, index) => entries.get(start + index));
    return {...header, offset: start, end, messages};
  },

  missingHistory(session, {before, after}) {
    const entries = this.historyCache(session)?.entries;
    if (before != null) {
      for (let i = before - 1; entries && i >= Math.max(0, before - HISTORY_BATCH); i--) {
        if (entries.has(i)) return {before, after: i + 1};
      }
      return {before};
    }
    for (let i = after; entries && i < after + HISTORY_BATCH; i++) {
      if (entries.has(i)) return {after, before: i};
    }
    return {after};
  },

  openAnchor(id) {
    const anchor = this.inputAnchors().find((entry) => entry.id === id);
    if (!anchor) return;
    displayMode("chat", false);
    this.jump(anchor);
  },

  goalCards(page = this.page) {
    return page?.goals || (page?.goal ? [page.goal] : []);
  },

  inputAnchors() {
    const anchors = this.page?.anchors || [];
    const goals = this.goalCards();
    if (!goals.length) return anchors;
    const targets = goals.map((goal) => {
      const full = goal.text.replace(/\s+/g, " ");
      return {...goal, text: "Goal · " + full.slice(0, 250),
        searchText: /^\/goal(?=\s|$)/i.test(full) ? full : "/goal " + full};
    });
    return [...targets, ...anchors].sort((a, b) => a.index - b.index);
  },

  anchorOutputRange(anchor) {
    return anchorOutputBounds(this.inputAnchors(), anchor, this.page?.total ?? 0);
  },

  toggleAnchorOutput(anchor) {
    if (this.expandedAnchors.has(anchor.id)) {
      this.expandedAnchors.delete(anchor.id);
      this.renderAnchors();
      return Promise.resolve();
    }
    this.expandedAnchors.add(anchor.id);
    this.renderAnchors();
    return this.loadAnchorOutput(anchor);
  },

  async loadAnchorOutput(anchor) {
    const session = this.session;
    const outputs = this.anchorOutputs;
    const existing = outputs.get(anchor.id);
    if (!session || existing?.status === "loading") return;
    const {start, end} = this.anchorOutputRange(anchor);
    if (existing?.status === "ready" && existing.start === start && existing.end === end) return;
    if (!end) {
      outputs.set(anchor.id, {status: "ready", start, end, messages: []});
      if ($("anchor-dialog").open) this.renderAnchors();
      return;
    }
    // Each state is a new object: the rendered output node is cached by object identity.
    outputs.set(anchor.id, {status: "loading", messages: []});
    if ($("anchor-dialog").open) this.renderAnchors();
    let result;
    try {
      result = {status: "ready", start, end, messages: anchorOutputMessages(await this.anchorEntries(session, start, end))};
    } catch (error) {
      result = {status: "error", error: error.message};
    }
    if (this.session !== session || this.anchorOutputs !== outputs) return;
    outputs.set(anchor.id, result);
    if ($("anchor-dialog").open) this.renderAnchors();
  },

  async anchorEntries(session, start, end) {
    const id = this.page?.id || session.id;
    const found = [];
    for (let at = start, pages = 0; at < end; ) {
      const entries = this.historyCache(session)?.entries;
      if (entries?.has(at)) {
        found.push({...entries.get(at), index: at});
        at++;
        continue;
      }
      if (++pages > 24) throw new Error(uiText("消息记录已更新，请重试"));
      const history = await this.requestHistory(session, {after: at,
        complete: session.kind === "agy" ? 1 : undefined});
      if (this.session !== session || !history || history.id !== id ||
          history.end <= at || !history.messages?.length) {
        throw new Error(uiText("消息记录已更新，请重试"));
      }
      this.rememberPage(session, history);
      const stop = Math.min(end, history.end);
      for (let index = Math.max(at, history.offset); index < stop; index++) {
        found.push({...history.messages[index - history.offset], index});
      }
      at = stop;
    }
    return found;
  },

  anchorOutputNode(anchor, saved) {
    const output = this.anchorOutputs.get(anchor.id);
    const cached = this.anchorOutputNodes.get(anchor.id);
    if (cached && cached.output === output && cached.stars === saved?.outputs) return cached.node;
    const node = element("div", "anchor-output");
    if (!output || output.status === "loading") {
      node.append(element("p", "list-message", uiText("正在读取模型输出…")));
    } else if (output.status === "error") {
      node.append(element("p", "list-message error", uiText("读取模型输出失败：") + output.error));
      node.append(button(uiText("重试"), "text-button", () => {
        this.anchorOutputs.delete(anchor.id);
        this.anchorOutputNodes.delete(anchor.id);
        void this.loadAnchorOutput(anchor);
      }));
    } else if (!output.messages.length) {
      node.append(element("p", "list-message", uiText("这条输入之后还没有已保存的回复。")));
    } else {
      for (const entry of output.messages) {
        const text = entry.text.replace(/\s+/g, " ").trim();
        const reply = button("", "anchor-entry anchor-reply", () => {
          $("anchor-dialog").close();
          displayMode("chat", false);
          this.jump({id: entry.id, index: entry.index});
        });
        const label = element("span", "anchor-text", text);
        label.title = text;
        reply.setAttribute("aria-label", uiText("查看回复：") + text.slice(0, 160));
        reply.append(label, element("span", "chat-time", this.formatTime(entry.time)));
        if (saved?.outputs && entry.id) {
          const row = element("div", "anchor-row anchor-reply-row");
          row.append(reply, this.anchorStar(anchor.id, saved, entry.id));
          node.append(row);
        } else node.append(reply);
      }
    }
    this.anchorOutputNodes.set(anchor.id, {output, node, stars: saved?.outputs});
    return node;
  },

  displayedMessages() {
    const page = this.page;
    const indexed = page?.messages || [];
    if (!page || page.pending_full || page.end !== page.total || !this.codexTail || this.codexTail.id !== page.id) return indexed;
    return indexed.concat(newerCodexMessages(indexed, this.codexTail.messages));
  },

  async readCodexTail() {
    const session = this.session;
    if (session?.kind !== "codex" || !session.attached || !session.id || !this.page ||
        this.page.pending_full || this.tailPoll) return;
    const {id} = session;
    const request = {};
    const previous = this.codexTail?.id === id ? this.codexTail : null;
    this.tailPoll = request;
    try {
      const tail = await this.requestHistory(session, {tail: 1, revision: previous?.revision});
      if (this.tailPoll !== request || this.session !== session || tail.id !== id || this.page?.id !== id) return;
      if (typeof recordWakeStage === "function") recordWakeStage(session, "wakeHistoryMs");
      if (tail.unchanged) {
        this.codexTail = {...previous, ...tail, messages: previous?.messages || []};
        return;
      }
      if (!tail.pending_full) return;
      confirmSubmission(tail);
      const before = this.displayedMessages();
      this.codexTail = tail;
      const after = this.displayedMessages();
      if (before.length !== after.length || after.some((entry, index) =>
        entry.id !== before[index]?.id || entry.text !== before[index]?.text)) {
        this.render({bottom: !this.anchored && this.nearBottom()});
      }
    } catch (_) {
      // Keep the current page available while the next poll retries.
    } finally {
      if (this.tailPoll === request) this.tailPoll = null;
    }
  },

  async readLatest(force = false) {
    if (!this.session || this.navigating || (this.polling && !force)) return;
    const session = this.session;
    const updatingPreview = session.kind === "codex" && this.page?.pending_full;
    this.polling = true;
    if (updatingPreview && !this.loadError) {
      void this.loadCompleteCodexHistory();
    }
    try {
      const revision = !force && (updatingPreview || !this.page?.pending_full) ? this.page?.revision : undefined;
      const pending = this.liveReply?.finished ? this.liveReply : null;
      const pendingKey = pending?.key;
      const params = updatingPreview ? {revision, tail: 1}
        : session.kind === "codex" && this.loaded ? {revision, complete: 1} : {revision, preview: 1};
      let history = await this.fetch(params);
      if (history && typeof recordWakeStage === "function") recordWakeStage(session, "wakeHistoryMs");
      // A CLI can append a link destination or other display-only text. If
      // the saved prefix is stable after idle, settle it in the existing card.
      if (revision && history?.unchanged && pending && pending === this.liveReply && pending.finished && pending.key === pendingKey &&
          this.page?.revision === revision && !this.anchored && this.page.end === this.page.total) {
        if (pending.savedId && this.savedReply(pending)) {
          this.finishSavedReply(pending);
          this.render({bottom: this.nearBottom()});
        } else if (session.kind === "codex" && !pending.rechecked && !updatingPreview) {
          // A final redraw can arrive after the indexed revision. Re-read one
          // recent page without the revision, preserving the current scroll.
          history = await this.fetch({complete: 1});
          if (history && this.liveReply === pending && pending.key === pendingKey && pending.finished) {
            pending.rechecked = true;
          }
        }
      }
      if (!history || history.unchanged) return;
      if (history.deferred) history = await this.fetch({complete: 1});
      if (!history) return;
      this.applyLatest(history, session, force);
      if (history.pending_full) {
        if (session.kind === "codex") {
          if (!this.loadError) void this.loadCompleteCodexHistory();
        } else {
          const full = await this.fetch({complete: 1});
          if (full) this.applyLatest(full, session);
        }
      }
    } catch (error) {
      if (this.session === session && (error.status === 401 || error.status === 404)) {
        this.cache.delete(this.cacheKey(session));
        this.page = null;
        this.loaded = false;
      }
      if (this.session === session && !this.loaded) {
        this.loadError = error.message;
        this.render();
      }
    } finally {
      if (this.session === session) this.polling = false;
    }
  },

  async loadCompleteCodexHistory(session = this.session) {
    const key = this.cacheKey(session);
    if (!key || this.historyLoads.has(key)) return;
    const {id, host, kind} = session;
    const activePreview = () => this.cacheKey(this.session) === key && this.page?.pending_full;
    this.historyLoads.add(key);
    this.loadError = null;
    this.updatePagingControls();
    try {
      let full = await this.requestHistory(session, {complete: 1});
      if (full.id !== id) return;
      const indexedTime = new Date(full.messages.at(-1)?.time).getTime();
      if (activePreview() && new Date(this.page.messages.at(-1)?.time).getTime() >
          (Number.isFinite(indexedTime) ? indexedTime : -Infinity)) {
        const newer = await this.requestHistory(session, {complete: 1, revision: full.revision});
        if (!newer.unchanged && newer.id === id) full = newer;
      }
      if (activePreview()) {
        this.codexTail = this.page;
        this.request++;
        this.applyLatest(full, this.session, true);
        if (this.initialAnchor) {
          const anchor = this.initialAnchor;
          this.initialAnchor = null;
          void this.openAnchor(anchor);
        }
      } else {
        this.rememberPage({id, host, kind}, full);
      }
    } catch (error) {
      if (activePreview()) this.loadError = error.message;
    } finally {
      this.historyLoads.delete(key);
      if (activePreview()) this.updatePagingControls();
    }
  },

  applyLatest(history, session, force = false) {
    if ((history.id || session.kind === "agy") && session.id !== history.id) {
      session.id = history.id;
      if (session === state.current) {
        updateSessionHeading();
        updateConnectionControls();
        if (session.attached) remember("bridge-terminal", session);
      }
    }
    const rewritten = this.rememberPage(session, history);
    confirmSubmission(history);
    const hadPage = this.page;
    if (session.kind === "codex" && hadPage?.pending_full && history.pending_full && hadPage.id === history.id) {
      const follow = force || this.nearBottom();
      this.page = history;
      this.render({bottom: follow});
      return;
    }
    const completedTail = hadPage && hadPage.end === hadPage.total && !this.anchored && this.nearBottom();
    if (!hadPage || force || rewritten || hadPage.id !== history.id || completedTail) {
      const addendum = hadPage && hadPage.id === history.id && !force && !rewritten && history.offset >= hadPage.offset
        && history.offset <= hadPage.end && history.end >= hadPage.end;
      if (addendum) {
        const retained = hadPage.messages.slice(0, history.offset - hadPage.offset);
        history = {...history, messages: retained.concat(history.messages), offset: hadPage.offset};
      }
      this.page = history;
      this.anchored = false;
      this.anchorId = null;
      this.loaded = true;
      this.render({bottom: true});
    } else {
      Object.assign(this.page, {revision: history.revision, total: history.total, anchors: history.anchors, queued: history.queued,
        goal: history.goal, goals: history.goals, pending_full: history.pending_full});
      if (hadPage.end >= history.offset && history.end >= hadPage.end) {
        const overlap = history.offset - hadPage.offset;
        this.page.messages = overlap >= 0
          ? hadPage.messages.slice(0, overlap).concat(history.messages)
          : history.messages.slice(-overlap);
        this.page.end = history.end;
      }
      this.render();
    }
  },

  async fetch(params, request = ++this.request) {
    const session = this.session;
    if (!session) return null;
    try {
      const response = await this.requestHistory(session, params);
      return this.session === session && request === this.request ? response : null;
    } catch (error) {
      if (this.session === session && request === this.request) throw error;
      return null;
    }
  },

  requestHistory(session, params) {
    const paged = params.anchor != null || params.before != null || params.after != null;
    // An anchor or offset belongs to the displayed history, even if the terminal switched branches.
    const id = (paged && this.page?.id) || session.id;
    const query = {kind: session.kind};
    if (id) query.id = id;
    if (session.token && (!id || (!paged && historyNeedsTerminal(session)))) {
      query.token = session.token;
    }
    if (!id && session.inputDigest) query.input = session.inputDigest;
    for (const [key, value] of Object.entries(params)) {
      if (value != null) query[key] = value;
    }
    return api("/api/history", {host: session.host, params: query});
  },

  loadAtEdge(direction = 0) {
    const page = this.page;
    const scroll = $("chat-scroll");
    if (!page || this.navigating || !scroll.clientHeight || $("chat-pane").hidden) return;
    const threshold = Math.min(240, scroll.clientHeight / 2);
    const remaining = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
    if (direction >= 0 && page.end < page.total && remaining <= threshold && !this.pageErrors.has(1)) {
      void this.loadPage(1);
    } else if (direction <= 0 && page.offset > 0 && scroll.scrollTop <= threshold && !this.pageErrors.has(-1)) {
      void this.loadPage(-1);
    } else if (direction >= 0 && page.end === page.total && this.anchored && this.nearBottom()) {
      this.anchored = false;
      this.renderLiveReply();
    }
  },

  setNavigating(navigating) {
    this.navigating = navigating;
    this.updatePagingControls();
  },

  updatePagingControls() {
    const preview = this.session?.kind === "codex" && this.page?.pending_full;
    for (const [direction, id, more, label] of [
      [-1, "older-messages", this.page?.offset > 0, uiText("更早消息")],
      [1, "newer-messages", this.page?.end < this.page?.total, uiText("后续消息")],
    ]) {
      const control = $(id);
      const completing = direction === -1 && preview;
      control.hidden = !more && !completing;
      control.disabled = this.navigating || (completing && this.historyLoads.has(this.cacheKey(this.session)));
      if (completing) {
        control.textContent = this.loadError ? uiText("重试读取完整历史") : uiText("正在读取完整历史…");
        continue;
      }
      control.textContent = this.paging === direction ? uiText("正在加载{0}…", label)
        : this.pageErrors.has(direction) ? uiText("重试加载{0}", label) : uiText("加载{0}", label);
    }
  },

  async latest() {
    void this.readCodexTail();
    if (this.navigating) {
      this.pendingBookmark = null;
      this.request++;
      this.paging = null;
      this.setNavigating(false);
    }
    this.anchored = false;
    this.anchorId = null;
    if (this.page?.end !== this.page?.total || this.pageErrors.size) {
      const tail = this.cachedHistory(this.session);
      if (!tail) return this.readLatest(true);
      this.page = tail;
    }
    this.pageErrors.clear();
    this.render({bottom: true});
  },

  async loadPage(direction) {
    const current = this.page;
    const session = this.session;
    const earlier = direction < 0;
    if (!session || !current?.id || this.navigating ||
        (earlier ? !current.offset : current.end >= current.total)) return;
    const params = earlier ? {before: current.offset} : {after: current.end};
    const request = ++this.request;
    this.paging = direction;
    this.pageErrors.delete(direction);
    this.setNavigating(true);
    let appended = false;
    try {
      let history = this.cachedHistory(session, params);
      if (!history) {
        history = await this.fetch({...this.missingHistory(session, params),
          complete: session.kind === "agy" ? 1 : undefined}, request);
        if (history) this.rememberPage(session, history);
      }
      if (!history) return;
      if (history.id !== current.id || history.total < current.end ||
          (earlier ? history.end !== current.offset : history.offset !== current.end) ||
          !history.messages.length) {
        throw new Error(uiText("消息记录已更新，请返回最新后重试。"));
      }
      this.page = earlier
        ? {...history, end: current.end, messages: history.messages.concat(current.messages)}
        : {...history, offset: current.offset, messages: current.messages.concat(history.messages)};
      this.render();
      appended = true;
    } catch (error) {
      if (this.session === session && request === this.request) {
        this.pageErrors.add(direction);
        notice(error.message, true);
      }
    } finally {
      if (this.session === session && request === this.request) {
        this.paging = null;
        this.setNavigating(false);
        if (appended) {
          const page = this.page;
          requestAnimationFrame(() => {
            if (this.page === page) this.loadAtEdge(direction);
          });
        }
      }
    }
  },

  async jump(anchor) {
    if (!this.session || !anchor) return;
    const session = this.session;
    const request = ++this.request;
    this.paging = null;
    let card = this.messageNode(anchor.id);
    if (!card) {
      this.setNavigating(true);
      try {
        const id = this.page?.id || session.id;
        let history = this.cachedHistory(session, {anchor});
        if (!history) {
          history = await this.fetch({anchor: anchor.id, complete: session.kind === "agy" ? 1 : undefined}, request);
          if (history) this.rememberPage(session, history);
        }
        if (!history) return;
        if ((id && history.id !== id) ||
            (!this.goalCards(history).some((entry) => entry.id === anchor.id) &&
             !history.messages.some((entry) => entry.id === anchor.id))) {
          notice(uiText("这条输入已找不到，请刷新对话后重试。"), true);
          return;
        }
        this.page = history;
        this.anchored = true;
        this.anchorId = anchor.id;
        this.render();
        card = this.messageNode(anchor.id);
      } catch (error) {
        if (this.session === session && request === this.request) notice(error.message, true);
        return;
      } finally {
        if (this.session === session && request === this.request) this.setNavigating(false);
      }
    } else this.setNavigating(false);
    if (!card) return;
    this.pageErrors.clear();
    this.updatePagingControls();
    this.anchored = true;
    this.anchorId = anchor.id;
    this.renderLiveReply(false);
    const scroll = $("chat-scroll");
    this.scrollToMessage(card);
    for (const highlight of $("chat-messages").querySelectorAll(".anchor-highlight")) {
      highlight.classList.remove("anchor-highlight");
    }
    card.classList.add("anchor-highlight");
    this.syncScroll();
    this.loadAtEdge(1);
    if (scroll.scrollHeight <= scroll.clientHeight) this.loadAtEdge(-1);
  },

  async jumpToMark(mark) {
    const session = this.session;
    const locate = () => mark.live?.deref() || (mark.group
      ? Array.from($("chat-messages").children).find(node => node.dataset.group === mark.id)
      : mark.id && this.messageNode(mark.id));
    let article = locate();
    if (this.navigating) {
      this.request++;
      this.pendingBookmark = null;
      this.paging = null;
      this.setNavigating(false);
    }
    if (!article?.isConnected && session?.id && Number.isSafeInteger(mark.index)) {
      const request = ++this.request;
      this.paging = null;
      this.setNavigating(true);
      try {
        const page = await this.fetch({after:Math.max(0, mark.index - 12), complete:1}, request);
        if (!page || !ReadingMarks.tab?.marks.includes(mark)) return;
        if (page.id === session.id && page.messages.some(row => row.id === mark.id)) {
          this.rememberPage(session, page);
          this.page = page;
          this.anchored = true;
          this.savedScroll = null;
          this.render();
          article = locate();
        }
      } catch (error) {
        if (this.session === session && request === this.request) notice(error.message, true);
        return;
      } finally {
        if (this.session === session && request === this.request) this.setNavigating(false);
      }
    }
    if (!article?.isConnected) return notice(uiText("找不到这条书签对应的消息"));
    const scroll = $("chat-scroll");
    const target = ReadingMarks.blocks(article)[mark.block] || article;
    const rect = target.getBoundingClientRect();
    scroll.scrollTop += rect.top + mark.ratio * rect.height -
      scroll.getBoundingClientRect().top - scroll.clientHeight / 2;
    target.classList.add("mark-target");
    setTimeout(() => target.classList.remove("mark-target"), 1250);
    this.syncScroll();
  },

  longMessageInView(scroll) {
    const viewport = scroll.getBoundingClientRect();
    const middle = viewport.top + scroll.clientHeight / 2;
    const article = this.firstChildBelow(middle);
    if (!article?.matches(".chat-card.user, .chat-card.assistant")) return null;
    const rect = article.getBoundingClientRect();
    if (rect.top > middle || rect.height <= scroll.clientHeight) return null;
    return {article, atStart: rect.top >= viewport.top - 1, atEnd: rect.bottom <= viewport.bottom + 1};
  },

  jumpWithinMessage(end) {
    // Recheck the target in case streaming or a resize has moved the current card.
    const current = this.longMessageInView($("chat-scroll"));
    if (current && !(end ? current.atEnd : current.atStart)) this.scrollToMessage(current.article, end);
  },

  scrollToMessage(article, end = false) {
    // A live reply may have no history ID yet. Scroll in place without entering history mode.
    const scroll = $("chat-scroll");
    this.savedScroll = null;
    const rect = article.getBoundingClientRect();
    const viewport = scroll.getBoundingClientRect();
    scroll.scrollTop += end ? rect.bottom - viewport.bottom + 8 : rect.top - viewport.top - 8;
  },

  step(direction) {
    const anchors = this.inputAnchors();
    if (!anchors.length) return;
    let index = anchors.findIndex((anchor) => anchor.id === this.anchorId);
    if (index < 0) {
      const first = this.firstVisible()?.dataset.message;
      index = anchors.findIndex((anchor) => anchor.id === first);
      if (index < 0) {
        const visibleIndex = this.page.messages.findIndex((entry) => entry.id === first);
        const firstIndex = this.page.offset + Math.max(0, visibleIndex);
        const next = direction < 0
          ? anchors.findLast((anchor) => anchor.index < firstIndex || (anchor.index === firstIndex && anchor.role === "goal"))
          : anchors.find((anchor) => anchor.index > firstIndex);
        if (next) this.jump(next);
        return;
      }
    }
    const next = anchors[index + direction];
    if (next) this.jump(next);
  },

  trackInput(text, session = this.session) {
    if (session?.kind === "codex" && !session.id && !session.inputDigest && window.crypto?.subtle) {
      const normalized = new TextEncoder().encode(text.trim().replace(/\s+/g, " "));
      window.crypto.subtle.digest("SHA-256", normalized).then((hash) => {
        if (session.id) return;
        session.inputDigest = [...new Uint8Array(hash)].map((value) => value.toString(16).padStart(2, "0")).join("");
      }).catch(() => {});
    }
    if (this.session === session) {
      this.lastTerminalReply = null;
      if (this.liveReply?.finished) this.clearLiveReply();
      this.anchored = false;
      this.anchorId = null;
      // Existing Codex sessions have a dedicated receipt tail poll. Avoid
      // starting a full history refresh before Enter has reached the PTY.
      if (!this.polling && !(session.kind === "codex" && session.id && this.page)) this.readLatest();
    }
  },

  firstVisible() {
    const scroll = $("chat-scroll");
    const border = scroll.getBoundingClientRect().top;
    return [...$("chat-messages").querySelectorAll("[data-message]")]
      .find((node) => node.getBoundingClientRect().bottom > border);
  },

  messageNode(id) {
    return [...$("chat-messages").querySelectorAll("[data-message]")].find((node) => node.dataset.message === id);
  },

  nearBottom() {
    const scroll = $("chat-scroll");
    return Boolean(scroll.clientHeight) && this.drag == null && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < CHAT_BOTTOM_THRESHOLD;
  },

  formatTime(value) {
    const time = value ? new Date(value) : null;
    return time && !Number.isNaN(time.getTime()) ? date.format(time) : "";
  },

  render({bottom = false} = {}) {
    const scroll = $("chat-scroll");
    const first = this.firstVisible();
    const original = first?.getBoundingClientRect().top;
    const page = this.page;
    const indexed = page?.messages || [];
    if (page && !page.pending_full && this.codexTail && this.codexTail.id === page.id) {
      for (const entry of indexed) {
        if (this.cards.has(entry.id) || (entry.role !== "user" && entry.role !== "assistant")) continue;
        const recent = this.codexTail.messages.find((row) => this.cards.has(row.id) && sameSavedMessage(entry, row));
        if (!recent) continue;
        this.cards.set(entry.id, this.cards.get(recent.id));
        this.cards.delete(recent.id);
        if (this.liveReply?.savedId === recent.id) this.liveReply.savedId = entry.id;
        if (this.lastTerminalReply?.id === recent.id) this.lastTerminalReply.id = entry.id;
      }
    }
    const all = this.displayedMessages();
    this.reconcileReply(all);
    const fragments = [];
    const goals = this.goalCards(page);
    const goalsAt = new Map();
    for (const goal of goals) {
      const index = goal.index - page.offset;
      if (index < 0 || index > indexed.length) continue;
      if (!goalsAt.has(index)) goalsAt.set(index, []);
      goalsAt.get(index).push(goal);
    }
    const forks = new Map();
    const session = this.session;
    const anchors = session?.id && session.kind !== "agy" ? page?.anchors || [] : [];
    for (const [index, anchor] of anchors.entries()) {
      const next = anchors[index + 1];
      if (next && anchor.turn && next.turn === anchor.turn) continue;
      const end = (next?.index ?? page.total) - 1;
      if (end <= anchor.index || end < page.offset || end >= page.end) continue;
      const last = end - page.offset;
      if (end === page.total - 1 && all[last].role !== "assistant") continue;

      // Place the action beside the last message of this turn, even if tools ran afterward.
      let message = last;
      while (all[message].role === "tool" && message > 0 && page.offset + message > anchor.index) message--;
      forks.set(all[message].role === "tool" ? last : message, anchor);
    }
    let tools = [];
    const openGroups = new Set(this.savedGroups ||
      Array.from($("chat-messages").querySelectorAll("details[open]"), (node) => node.dataset.group));
    this.savedGroups = null;
    for (const [index, entry] of all.entries()) {
      const here = goalsAt.get(index);
      if (here) {
        if (tools.length) {
          fragments.push(this.toolGroup(tools, openGroups));
          tools = [];
        }
        for (const goal of here) fragments.push(this.card(goal));
      }
      const fork = forks.get(index);
      if (entry.role === "tool") {
        tools.push(entry);
      } else {
        if (tools.length) {
          fragments.push(this.toolGroup(tools, openGroups));
          tools = [];
        }
        const card = this.card(entry);
        this.updateForkAction(card.lastElementChild, fork);
        fragments.push(card);
      }
      if (fork && entry.role === "tool") {
        fragments.push(this.toolGroup(tools, openGroups));
        tools = [];
        const actions = element("div", "message-actions tool-actions");
        this.updateForkAction(actions, fork);
        fragments.push(actions);
      }
    }
    if (tools.length) fragments.push(this.toolGroup(tools, openGroups));
    if (page && page.end === page.total) {
      if (all.length === indexed.length) {
        for (const goal of goalsAt.get(indexed.length) || []) fragments.push(this.card(goal));
      }
    }
    const live = this.liveReply;
    if (live && !live.savedId && !this.anchored && (!page || page.end === page.total)) {
      live.card ??= this.createCard("assistant");
      this.updateCard(live.card, live, true);
      fragments.push(live.card.article);
    }
    for (const entry of queuedMessageEntries(page)) fragments.push(this.card(entry));
    const list = $("chat-messages");
    if (typeof Collaboration !== "undefined") Collaboration.inline(this.session, page, fragments);
    reconcileNodes(list, fragments);
    for (const [id, card] of this.cards) {
      if (card.article.parentNode !== list) this.cards.delete(id);
    }
    const empty = $("chat-empty");
    empty.hidden = Boolean(fragments.length);
    const awaitingHistory = this.session?.id || this.session?.token;
    empty.textContent = !this.session ? "" : this.session.launchError || (!this.loaded && awaitingHistory ? this.loadError || uiText("正在读取对话…") :
      this.session.opening && !awaitingHistory ? uiText("正在启动终端…") : uiText("这条会话还没有消息。"));
    if (!this.loaded && this.loadError) {
      empty.append(" ", button(uiText("重试"), "text-button", () => this.open(this.session, this.initialAnchor)));
    }
    this.updatePagingControls();
    const hasInputs = Boolean(page?.anchors?.length || goals.length);
    $("open-anchors").disabled = !hasInputs;
    $("previous-anchor").disabled = !hasInputs;
    $("next-anchor").disabled = !hasInputs;
    if ($("anchor-dialog").open) this.renderAnchors();
    if (!this.restoreScroll()) {
      if (bottom) scroll.scrollTop = scroll.scrollHeight;
      else if (first && original != null) {
        const retained = this.messageNode(first.dataset.message);
        if (retained) scroll.scrollTop += retained.getBoundingClientRect().top - original;
      }
    }
    this.syncScroll();
    if (page && !this.navigating && scroll.clientHeight && scroll.scrollHeight <= scroll.clientHeight) {
      requestAnimationFrame(() => {
        if (this.page === page) this.loadAtEdge();
      });
    }
  },

  syncScroll() {
    if (typeof AgentControls !== "undefined") AgentControls.history();
    const scroll = $("chat-scroll");
    this.scrollPosition = scroll.scrollTop;
    const track = $("chat-scrollbar");
    const thumb = $("chat-scroll-thumb");
    const length = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
    // The end of the loaded history window can still be many pages from the latest reply.
    const hidden = $("chat-pane").hidden || !scroll.clientHeight;
    const newer = this.page?.end < this.page?.total;
    const current = hidden ? null : this.longMessageInView(scroll);
    $("message-jumps").hidden = !current;
    if (current) {
      $("message-start").disabled = current.atStart;
      $("message-end").disabled = current.atEnd;
    }
    $("latest-messages").hidden = hidden || (!newer && length - scroll.scrollTop < CHAT_BOTTOM_THRESHOLD);
    track.hidden = length <= 1 || hidden;
    if (track.hidden) return;
    const size = Math.min(track.clientHeight, Math.max(30, track.clientHeight * scroll.clientHeight / scroll.scrollHeight));
    const ratio = Math.max(0, Math.min(1, scroll.scrollTop / length));
    thumb.style.height = `${size}px`;
    thumb.style.transform = `translateY(${ratio * (track.clientHeight - size)}px)`;
    track.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
  },

  dragScroll(event) {
    const track = $("chat-scrollbar");
    if (this.drag == null || !track.hasPointerCapture(event.pointerId)) return;
    const space = track.clientHeight - $("chat-scroll-thumb").offsetHeight;
    if (space <= 0) return;
    const scroll = $("chat-scroll");
    scroll.scrollTop = (event.clientY - track.getBoundingClientRect().top - this.drag)
      * (scroll.scrollHeight - scroll.clientHeight) / space;
  },

  card(entry) {
    const card = this.cards.get(entry.id) || this.createCard(entry.role);
    this.cards.set(entry.id, card);
    const streaming = entry.id === this.liveReply?.savedId && !this.anchored;
    this.updateCard(card, streaming ? this.liveReply : entry, streaming);
    const previous = card.article.dataset.message;
    card.article.dataset.message = entry.id;
    if (previous !== entry.id && ReadingMarks.tab?.marks.length) ReadingMarks.resolve(previous, card.article, this.page);
    card.article.classList.toggle("anchor-highlight", this.anchorId === entry.id);
    return card.article;
  },

  messageCopy(getText) {
    const copy = button("", "quiet message-copy", async () => {
      const copied = await copyPlainText(getText());
      notice(copied ? uiText("已复制消息") : uiText("请选中消息后复制"), !copied);
    }, "copy");
    copy.dataset.label = uiText("复制");
    copy.setAttribute("aria-label", uiText("复制"));
    return copy;
  },

  createCard(role) {
    const article = element("article", "chat-card " + role);
    const meta = element("div", "chat-meta");
    const body = element("div", "chat-body");
    const actions = element("div", "message-actions");
    const card = {article, meta, body, actions, role};
    card.copy = this.messageCopy(() => card.text);
    actions.append(card.copy);
    article.append(meta, body, actions);
    return card;
  },

  updateCard(card, entry, streaming) {
    const {article, meta, body, role} = card;
    let status = "";
    if (streaming) status = !entry.finished ? uiText("正在输出") :
      entry.rechecked ? uiText("终端预览") : uiText("正在同步");
    else if (role === "goal") {
      status = {active: uiText("进行中"), paused: uiText("已暂停"), cleared: uiText("已清除"), replaced: uiText("已替换"), failed: uiText("无法完成"),
        blocked: uiText("受阻"), complete: uiText("已完成"),
        usage_limited: uiText("用量受限"), budget_limited: uiText("已达预算上限")}[entry.status] || "";
    }
    else if (role === "user") status = entry.queued ? uiText("待提交") : uiText("已提交");
    article.classList.toggle("queued", Boolean(entry.queued));
    const origin = role === "user" && entry.consultOrigin;
    if (role === "user" && typeof Collaboration !== "undefined") entry = {...entry, text:Collaboration.visible(entry.text)};
    const name = role === "user" ? (origin?.source === "agent" ? kindName[origin.kind] : uiText("你")) :
      uiEntryLabel(entry.label) || kindName[this.session.kind];
    if (card.locale !== uiLanguage.locale) {
      card.locale = uiLanguage.locale;
      card.time = null;
      card.copy.dataset.label = uiText("复制");
      card.copy.setAttribute("aria-label", uiText("复制"));
      const fork = card.actions.querySelector(".turn-fork");
      if (fork) fork.setAttribute("aria-label", uiText("从这里创建分支会话"));
    }
    if (card.status !== status || card.name !== name || card.time !== entry.time) {
      if (origin && typeof Collaboration !== "undefined") {
        const link = button(name + " ↗", "quiet co-origin", () => Collaboration.jump(origin, this.session.host));
        link.title = uiText("查看来源讨论");
        meta.replaceChildren(link);
      } else meta.replaceChildren(element("span", "", name));
      if (status) meta.append(element("span", "chat-time", status));
      if (entry.time) meta.append(element("time", "chat-time", this.formatTime(entry.time)));
      Object.assign(card, {name, status, time: entry.time});
    }
    if (role === "assistant" && this.session.kind === "codex") {
      entry = {...entry, text: codexDisplayText(entry.text, streaming)};
    }
    if (card.text === entry.text && card.streaming === streaming && card.answers === entry.answers) return;
    card.answers = entry.answers;
    article.classList.toggle("live-reply", streaming);
    if (role === "user" && entry.answers?.length) {
      body.replaceChildren(...entry.answers.map(pair => {
        const group = element("div", "question-answer");
        group.append(element("blockquote", "", pair.question), element("div", "", pair.answer));
        return group;
      }));
    } else if (role === "assistant" && window.marked && window.DOMPurify) {
      this.renderReply(card, entry.text, streaming);
    } else {
      body.textContent = entry.text;
      body.classList.add("plain");
    }
    card.text = entry.text;
    card.streaming = streaming;
  },

  renderReply(card, text, streaming) {
    if (!streaming && !card.blocks) {
      this.formatReply(card.body, text);
      return;
    }
    // Re-lex to catch block boundaries changing (tables, lists, fences).
    // Only the growing tail is lexed and only changed blocks go through the sanitizer,
    // KaTeX and code toolbar.
    const {parts, linked} = replyParts((source) => markdown.lexer(source), card.blocks, text, Boolean(card.linked));
    const blocks = parts.map((source, index) => {
      const previous = card.blocks?.[index];
      if (previous?.source === source && (streaming || !previous.deferDiagram)) return previous;
      // Append plain code as text. A closing fence still uses the sanitized
      // Markdown path, including language and diagram handling.
      if (streaming && !linked && previous && source.startsWith(previous.source) &&
          /^(?:`{3,}|~{3,})[^\n]*\n/.test(previous.source) &&
          !/\n {0,3}(?:`{3,}|~{3,})/.test(source)) {
        const old = previous.nodes.find(node => node.nodeType === Node.ELEMENT_NODE);
        const code = old?.matches(".code-block") && old.querySelector("pre > code");
        if (code) {
          const content = source.slice(source.indexOf("\n") + 1);
          code.textContent = content.endsWith("\n") ? content : content + "\n";
          return {...previous, source};
        }
      }
      const chunk = element("div");
      const deferDiagram = streaming && /(?:```|~~~)\s*mermaid\b/i.test(source);
      this.formatReply(chunk, source, deferDiagram);
      // Retain the scrolling viewport as the current code block or table grows.
      // Move only sanitized content, keeping the live copy button and its target.
      if (previous && !linked && chunk.childElementCount === 1) {
        const old = previous.nodes.find(node => node.nodeType === Node.ELEMENT_NODE);
        const next = chunk.firstElementChild;
        if (old?.matches(".markdown-table") && next.matches(".markdown-table")) {
          old.replaceChildren(...next.childNodes);
          return {...previous, source};
        }
        if (old?.matches(".code-block") && next.matches(".code-block")) {
          const code = old.querySelector("pre > code");
          const updated = next.querySelector("pre > code");
          if (code && updated && code.className === updated.className) {
            code.textContent = updated.textContent;
            return {...previous, source, deferDiagram};
          }
        }
      }
      return {source, deferDiagram, nodes: [...chunk.childNodes]};
    });
    reconcileNodes(card.body, blocks.flatMap(block => block.nodes));
    card.blocks = streaming ? blocks : null;
    card.linked = streaming ? linked : false;
  },

  formatReply(body, source, deferDiagrams = false) {
    renderLinkedMarkdown(body, source, this.session, {deferDiagrams});
    for (const block of body.querySelectorAll("pre")) {
      const code = block.querySelector("code");
      const wrapper = element("div", "code-block");
      const controls = element("div", "code-toolbar");
      const language = code?.className.match(/(?:^| )language-([^ ]+)/)?.[1] || uiText("代码");
      controls.append(element("span", "", language), button(uiText("复制"), "quiet", async () => {
        const copied = await copyPlainText(code?.textContent || block.textContent);
        notice(copied ? uiText("已复制代码") : uiText("请选中代码后复制"), !copied);
      }));
      block.replaceWith(wrapper);
      wrapper.append(controls, block);
    }
  },

  updateForkAction(actions, anchor) {
    const previous = actions.querySelector(".turn-fork");
    if (previous?.dataset.anchor === anchor?.id) return;
    previous?.remove();
    if (!anchor) return;

    const session = this.session;
    const action = button("", "quiet turn-fork",
      () => start(session.kind, "fork", session, undefined, anchor.id), "fork");
    action.dataset.anchor = anchor.id;
    action.dataset.label = "Fork";
    action.setAttribute("aria-label", uiText("从这里创建分支会话"));
    actions.append(action);
  },

  toolGroup(entries, open) {
    const group = element("details", "tool-group");
    group.dataset.group = entries[0].id;
    group.open = open.has(group.dataset.group);
    group.append(element("summary", "", entries.length === 1 ? uiEntryLabel(entries[0].label) : uiText("{0} 项工具操作", entries.length)));
    for (const entry of entries) {
      const row = element("div", "tool-entry");
      row.append(element("span", "tool-label", uiEntryLabel(entry.label)), element("pre", "", entry.text));
      group.append(row);
    }
    return group;
  },

  async loadAnchorFavorites() {
    const host = this.session?.host;
    const kind = this.session?.kind;
    const id = this.page?.id || this.session?.id;
    if (!host || !id) return;
    const current = this.anchorFavorites = {host, kind, id, ids: null, revision: this.page?.revision};
    try {
      this.readAnchorMarks(current, await api("/api/input-favorites", {host, params: {kind, id}}));
    } catch (error) {
      current.error = uiText("收藏读取失败。") + error.message;
    }
    if (this.anchorFavorites === current && $("anchor-dialog").open) this.renderAnchors();
  },

  readAnchorMarks(current, result) {
    current.ids = new Set(result.favorites);
    current.pending = result.pending;
    // Legacy services only return input IDs.
    if (result.outputs && result.notes) {
      current.outputs = new Map(Object.entries(result.outputs));
      current.notes = new Map(Object.entries(result.notes));
    }
  },

  async saveAnchorMarks(current, change) {
    if (!current.ids || current.saving || this.anchorFavorites !== current || this.page?.id !== current.id) return false;
    const {host, kind, id} = current;
    current.saving = true;
    current.error = "";
    try {
      const result = await api("/api/input-favorites", {host, data: {kind, id, ...change}});
      this.readAnchorMarks(current, result);
      return true;
    } catch (error) {
      current.error = uiText(change.action === "note" ? "批注保存失败。" : "收藏更新失败。") + error.message;
      return false;
    } finally {
      current.saving = false;
      if (this.anchorFavorites === current && $("anchor-dialog").open) this.renderAnchors();
    }
  },

  anchorStar(anchor, saved, output) {
    const replies = saved.outputs?.get(anchor) || [];
    const selected = output ? replies.includes(output) : saved.ids.has(anchor);
    const linked = !output && replies.length > 0;
    const star = button("", "icon-button bare anchor-star", () => this.saveAnchorMarks(saved, {
      anchor, output, action: (selected ? "remove" : "add") + (output ? "-output" : ""),
    }), "star");
    const action = output ? uiText(selected ? "取消收藏这条回复" : "收藏这条回复")
      : uiText(selected ? "取消收藏这条输入" : "收藏这条输入");
    star.title = linked ? uiText(selected ? "输入和回复均已收藏" : "仅收藏了回复") + " · " + action : action;
    star.setAttribute("aria-label", star.title);
    star.setAttribute("aria-pressed", String(selected));
    star.dataset.favoriteAnchor = output || anchor;
    // On a turn the outline belongs to the input, the fill to its replies.
    if (!output && selected) star.dataset.inputStar = "true";
    if (output ? selected : linked) star.dataset.replyStar = "true";
    return star;
  },

  editAnchorNote(anchor, saved) {
    const previous = saved.notes.get(anchor.id) || "";
    this.noteEditor = {anchor: anchor.id, saved, previous};
    $("anchor-toolbar").hidden = $("anchor-entries").hidden = true;
    $("anchor-note-context").textContent = anchor.text;
    $("anchor-note-editor").hidden = false;
    $("anchor-note").value = previous;
    this.updateNoteAction();
    $("anchor-note").focus();
  },

  updateNoteAction() {
    const text = $("anchor-note").value.trim();
    $("anchor-note-save").textContent = uiText(text || !this.noteEditor.previous ? "保存" : "删除批注");
    $("anchor-note-save").disabled = text === this.noteEditor.previous;
  },

  closeAnchorNote() {
    const editor = this.noteEditor;
    this.noteEditor = null;
    $("anchor-note").value = "";
    $("anchor-note-editor").hidden = true;
    $("anchor-toolbar").hidden = $("anchor-entries").hidden = false;
    if (editor && $("anchor-dialog").open) {
      const buttons = $("anchor-entries").querySelectorAll("[data-note-anchor]");
      Array.from(buttons).find(b => b.dataset.noteAnchor === editor.anchor)?.focus({preventScroll: true});
    }
  },

  async saveAnchorNote() {
    const editor = this.noteEditor;
    if (!editor || editor.saved.saving || $("anchor-note-save").disabled) return;
    const {saved, anchor, previous} = editor;
    $("anchor-note-save").disabled = true;
    $("anchor-note").readOnly = true;
    const ok = await this.saveAnchorMarks(saved, {action: "note", anchor, previous, note: $("anchor-note").value.trim()});
    $("anchor-note").readOnly = false;
    if (this.noteEditor !== editor) return;
    if (ok) this.closeAnchorNote();
    else this.updateNoteAction();
  },

  renderAnchors() {
    const q = $("anchor-search").value.toLowerCase().trim();
    const saved = this.anchorFavorites?.id === this.page?.id ? this.anchorFavorites : null;
    if (!this.noteEditor && saved?.pending && !saved.saving && saved.revision !== this.page.revision) {
      this.loadAnchorFavorites();
      return;
    }
    const filter = $("anchor-favorites");
    filter.disabled = !saved?.ids;
    const onlySaved = !filter.disabled && filter.getAttribute("aria-pressed") === "true";
    const feedback = $("anchor-favorite-error");
    feedback.hidden = !saved?.error;
    feedback.textContent = saved?.error || "";
    const matches = this.inputAnchors().filter((anchor) =>
      (!onlySaved || saved.ids.has(anchor.id) || saved.outputs?.get(anchor.id)?.length) &&
      (anchor.text.toLowerCase().includes(q) || anchor.searchText?.toLowerCase().includes(q) ||
        saved?.notes?.get(anchor.id)?.toLowerCase().includes(q)));
    const container = $("anchor-entries");
    const focusedStar = document.activeElement?.dataset.favoriteAnchor;
    let nextFocus;
    const items = matches.map((anchor) => {
      const item = element("div", "anchor-item");
      item.dataset.anchor = anchor.id;
      const row = element("div", "anchor-row");
      const expanded = this.expandedAnchors.has(anchor.id);
      const toggle = button("", "anchor-toggle", () => this.toggleAnchorOutput(anchor), "chevron");
      const action = expanded ? uiText("收起模型输出") : uiText("查看模型输出");
      toggle.setAttribute("aria-expanded", String(expanded));
      toggle.setAttribute("aria-label", action);
      toggle.title = action;
      row.append(toggle);
      const entry = button("", "anchor-entry", () => {
        $("anchor-dialog").close();
        displayMode("chat", false);
        this.jump(anchor);
      });
      const note = saved?.notes?.get(anchor.id);
      const label = element("span", "anchor-text", typeof Collaboration === "undefined" ? anchor.text : Collaboration.visible(anchor.text));
      if (note) {
        const summary = element("span", "anchor-summary");
        const preview = element("span", "anchor-note-preview", note);
        preview.title = note;
        summary.append(label, preview);
        entry.append(summary);
      } else entry.append(label);
      entry.append(element("span", "chat-time", this.formatTime(anchor.time)));
      row.append(entry);
      if (saved?.ids) {
        const star = this.anchorStar(anchor.id, saved);
        if (anchor.id === focusedStar) nextFocus = star;
        row.append(star);
        if (saved.notes) {
          const edit = button("", "icon-button bare anchor-note-button", () => this.editAnchorNote(anchor, saved), "note");
          edit.dataset.noteAnchor = anchor.id;
          edit.title = uiText(note ? "编辑批注" : "添加批注");
          edit.setAttribute("aria-label", edit.title);
          if (note) edit.dataset.noted = "true";
          row.append(edit);
        }
      }
      item.append(row);
      if (expanded) {
        // The last turn can gain more replies while the panel is open.
        const cached = this.anchorOutputs.get(anchor.id);
        if (cached?.status === "ready") {
          const {start, end} = this.anchorOutputRange(anchor);
          if (cached.start !== start || cached.end !== end) {
            queueMicrotask(() => {
              if (this.anchorOutputs.get(anchor.id) === cached && this.expandedAnchors.has(anchor.id)) {
                void this.loadAnchorOutput(anchor);
              }
            });
          }
        }
        const output = this.anchorOutputNode(anchor, saved);
        item.append(output);
        if (focusedStar && !nextFocus) {
          nextFocus = Array.from(output.querySelectorAll("[data-favorite-anchor]"))
            .find(b => b.dataset.favoriteAnchor === focusedStar);
        }
      }
      return item;
    });
    container.replaceChildren(...(items.length ? items : [element("p", "list-message",
      onlySaved && !q ? uiText("这个会话还没有收藏的输入或回复。") : uiText("没有匹配的输入。"))]));
    if (focusedStar) (nextFocus || filter).focus({preventScroll: true});
  },
};
