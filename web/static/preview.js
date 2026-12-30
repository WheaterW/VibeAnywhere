"use strict";

function mathMarkup(text, displayMode) {
  return element(displayMode ? "div" : "span", displayMode ? "math-block" : "math-inline", text).outerHTML +
    (displayMode ? "\n" : "");
}

function mathExtension(level, patterns) {
  const name = level + "Math";
  return {
    name, level,
    start(src) {
      return level === "block" ? src.search(/\n {0,3}(?:\\\[|\$\$)/) : src.search(/\\\(|\$/);
    },
    tokenizer(src) {
      for (const [pattern, displayMode] of patterns) {
        const match = pattern.exec(src);
        if (match && match[1].trim()) {
          return {type: name, raw: match[0], text: match[1].trim(), displayMode};
        }
      }
    },
    renderer({text, displayMode}) { return mathMarkup(text, displayMode); },
  };
}

const markdown = new window.marked.Marked({extensions: [
  mathExtension("block", [
    [/^ {0,3}\\\[([\s\S]+?)\\\][ \t]*(?:\n|$)/, true],
    [/^ {0,3}\$\$([\s\S]+?)\$\$[ \t]*(?:\n|$)/, true],
  ]),
  mathExtension("inline", [
    [/^\\\((.+?)\\\)/, false],
    [/^\$(?![\s$])((?:\\.|[^$\n])*?[^\s$])\$(?![\d$])/, false],
  ]),
]});
const cjkText = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const markdownAlerts = {
  note: [uiText("备注"), "ⓘ"],
  tip: [uiText("建议"), "✦"],
  important: [uiText("重要"), "◆"],
  warning: [uiText("警告"), "⚠"],
  caution: [uiText("注意"), "⊘"],
};
markdown.use({
  hooks: {
    emStrongMask(masked) {
      // Let bold text end in punctuation when CJK prose immediately follows it.
      // Change only the same-length scan mask, so the rendered punctuation is preserved.
      return masked.replace(/(?!\*)[\p{P}\p{S}]\*\*(?=(.))/gu,
        (match, next) => cjkText.test(next) ? "a".repeat(match.length - 2) + "**" : match);
    },
  },
  tokenizer: {
    emStrong(source, masked, previous) {
      // CJK words can touch an opening ** even when the emphasized phrase starts with a quote.
      if (!cjkText.test(previous) || !/^\*\*(?!\*)[\p{P}\p{S}]/u.test(source)) return false;
      return window.marked.Tokenizer.prototype.emStrong.call(this, source, masked, "") ?? false;
    },
  },
  renderer: {
    blockquote({text, tokens}) {
      const marker = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?=\s|$)/i.exec(text);
      const [paragraph, ...rest] = tokens;
      const first = paragraph?.type === "paragraph" && paragraph.tokens?.[0];
      if (!marker || first?.type !== "text" || !first.raw.startsWith(marker[0])) return false;

      // Remove the marker from the parsed paragraph so links, math and formatting stay intact.
      const inline = paragraph.tokens.slice(1);
      const remaining = first.text.slice(marker[0].length).trimStart();
      if (remaining) inline.unshift({...first, text: remaining, raw: remaining});
      else if (inline[0]?.type === "br") inline.shift();
      if (inline.length) rest.unshift({...paragraph, tokens: inline});

      const kind = marker[1].toLowerCase();
      const [label, icon] = markdownAlerts[kind];
      return `<div class="markdown-alert markdown-alert-${kind}">
<p class="markdown-alert-title"><span aria-hidden="true">${icon}</span>${label}</p>
${this.parser.parse(rest)}</div>\n`;
    },
    code({lang, text}) {
      return lang?.trim() === "math" ? mathMarkup(text, true) : false;
    },
  },
});

function localFileLink(raw) {
  if (/^file:\/\//i.test(raw)) {
    try {
      const uri = new URL(raw);
      if (uri.hostname && uri.hostname.toLowerCase() !== "localhost") return null;
      raw = uri.pathname + uri.hash;
    } catch (_) { return null; }
  } else if (/^(?:[a-z][a-z0-9+.-]*:(?!\d+(?::\d+)?(?:#|$))|\/\/|#|\?)/i.test(raw)) return null;
  if (!raw) return null;
  const hash = raw.indexOf("#");
  const fragment = hash >= 0 ? raw.slice(hash + 1) : "";
  let path = hash >= 0 ? raw.slice(0, hash) : raw;
  try { path = decodeURIComponent(path); } catch (_) { return null; }
  const suffix = path.match(/:(\d+)(?::\d+)?$/);
  if (suffix) path = path.slice(0, -suffix[0].length);
  if (!path || path.endsWith("/") || !/\S/.test(path) || path.includes("\0")) return null;
  if (!/^(?:\/(?!\/)|\.\.?\/|~\/)|\.[\w-]+$/i.test(path) &&
      !/^(?:README|LICENSE|Makefile|Dockerfile|CHANGELOG)(?:$|\/)/i.test(path)) return null;
  const line = Number(fragment.match(/^L(\d+)/i)?.[1] || suffix?.[1]) || null;
  const page = Number(fragment.match(/^page=(\d+)$/i)?.[1]) || null;
  return {path, fragment, line, page};
}

function openFileOnChosenHost(file, context) {
  const payload = {host: fileDefaultHost, path: file.path, cwd: context?.cwd || ""};
  if (Number.isInteger(file.line)) payload.line = file.line;
  if (Number.isInteger(file.page)) payload.page = file.page;
  if (typeof file.fragment === "string") payload.fragment = file.fragment;
  const mac = window.webkit?.messageHandlers?.workspaceOpenFile;
  if (mac) {
    payload.detached = true;
    mac.postMessage(JSON.stringify(payload));
    return true;
  }
  const message = JSON.stringify(payload);
  if (typeof window.workspaceNative?.openFile === "function") {
    window.workspaceNative.openFile(message);
    return true;
  }
  return false;
}

let mermaidLoader;
let diagramNumber = 0;
const diagramCache = new Map();

// Use the same local pointer gestures for diagrams and image files.
function bindPreviewScale(field, read, apply) {
  let initial;
  const finish = cancel => {
    const text = field.value.trim().replace(/[%％]$/, "").trim().replace(",", ".");
    if (!cancel && field.value !== initial && /^\d+(\.\d+)?$/.test(text) && Number(text) > 0) {
      apply(Number(text) / 100);
    }
    initial = field.value = Math.round(read() * 100) + "%";
  };
  field.addEventListener("focus", () => {
    initial = field.value;
    field.select();
  });
  field.addEventListener("click", () => field.select());
  field.addEventListener("keydown", event => {
    if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
    event.stopPropagation();
    event.preventDefault();
    finish(event.key === "Escape");
    field.blur();
  });
  field.addEventListener("blur", () => finish(false));
}

const PreviewZoom = {
  bind(viewport, image, photo = false) {
    this.viewport = viewport;
    this.image = image;
    this.photo = photo;
    this.padding = photo ? 0 : 24;
    this.points = new Map();
    viewport.addEventListener("wheel", (event) => {
      if (!this.graph) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
      const point = this.point(event);
      this.zoomAt(Math.exp(-event.deltaY * unit * .0025), point, point);
    }, {passive: false});
    viewport.addEventListener("pointerdown", (event) => {
      if (!this.graph || event.button !== 0 || this.points.size >= 2) return;
      this.points.set(event.pointerId, this.point(event));
      viewport.setPointerCapture(event.pointerId);
    });
    viewport.addEventListener("pointermove", (event) => this.move(event));
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      viewport.addEventListener(type, (event) => this.points.delete(event.pointerId));
    }
    if (photo) viewport.addEventListener("dblclick", event => {
      if (this.scale > this.overview) this.fit();
      else {
        const point = this.point(event);
        this.zoomAt(2, point, point);
      }
    });
  },

  fit(mode = "screen") {
    const viewport = this.viewport;
    if (!this.graph || !viewport.clientWidth || !viewport.clientHeight) return;
    this.points.clear();
    this.bounds = viewport.getBoundingClientRect();
    const width = Math.max(1, this.bounds.width - this.padding) / this.graph.width;
    const height = Math.max(1, this.bounds.height - this.padding) / this.graph.height;
    this.overview = Math.min(width, height, this.photo ? 1 : Infinity);
    this.minimum = this.photo ? Math.min(.1, this.overview) : this.overview;
    this.maximum = this.photo ? Math.max(12, width, height) : Math.max(2, this.minimum * 12);
    this.fitMode = mode;
    this.scale = mode === "width" ? width : mode === "height" ? height : this.overview;
    this.draw((this.bounds.width - this.graph.width * this.scale) / 2, 0);
  },

  resize() {
    if (this.fitMode || !this.bounds) return this.fit(this.fitMode || "screen");
    const x = this.x - this.bounds.width / 2, y = this.y - this.bounds.height / 2;
    this.bounds = this.viewport.getBoundingClientRect();
    this.draw(x + this.bounds.width / 2, y + this.bounds.height / 2);
  },

  point(event) {
    const bounds = this.viewport.getBoundingClientRect();
    return {x: event.clientX - bounds.left, y: event.clientY - bounds.top};
  },

  draw(x, y) {
    const constrain = (position, area, size) =>
      size <= area ? (area - size) / 2 : Math.min(0, Math.max(area - size, position));
    this.x = constrain(x, this.bounds.width, this.graph.width * this.scale);
    this.y = constrain(y, this.bounds.height, this.graph.height * this.scale);
    this.image.style.transform = `translate(${this.x}px, ${this.y}px) scale(${this.scale})`;
    if (this.photo) {
      displayPreviewZoom(this.scale, this.minimum, this.maximum, this.fitMode);
      return;
    }
    $("diagram-smaller").disabled = this.scale <= this.minimum;
    $("diagram-larger").disabled = this.scale >= this.maximum;
  },

  zoomAt(factor, from, to) {
    this.fitMode = null;
    const old = this.scale;
    this.scale = Math.min(this.maximum, Math.max(this.minimum, old * factor));
    const ratio = this.scale / old;
    this.draw(to.x - (from.x - this.x) * ratio, to.y - (from.y - this.y) * ratio);
  },

  zoomFromCenter(factor) {
    if (!this.bounds) return;
    const center = {x: this.bounds.width / 2, y: this.bounds.height / 2};
    this.zoomAt(factor, center, center);
  },

  move(event) {
    const previous = this.points.get(event.pointerId);
    if (!previous) return;
    const current = this.point(event);
    this.points.set(event.pointerId, current);
    if (this.points.size === 1) {
      this.draw(this.x + current.x - previous.x, this.y + current.y - previous.y);
      return;
    }
    const other = [...this.points].find(([id]) => id !== event.pointerId)[1];
    const before = Math.hypot(previous.x - other.x, previous.y - other.y);
    const after = Math.hypot(current.x - other.x, current.y - other.y);
    const midpoint = (point) => ({x: (point.x + other.x) / 2, y: (point.y + other.y) / 2});
    if (before > 0 && after > 0) this.zoomAt(after / before, midpoint(previous), midpoint(current));
  },
};

const DiagramViewer = {
  ...PreviewZoom,

  init() {
    const dialog = $("diagram-dialog");
    const viewport = $("diagram-viewport");
    $("diagram-fit").addEventListener("click", () => this.fit());
    $("diagram-smaller").addEventListener("click", () => this.zoomFromCenter(1 / 1.35));
    $("diagram-larger").addEventListener("click", () => this.zoomFromCenter(1.35));
    this.bind(viewport, $("diagram-image"));
    new ResizeObserver(() => { if (dialog.open) this.fit(); }).observe(viewport);
    dialog.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (!event.repeat) dialog.close();
    });
    dialog.addEventListener("close", () => {
      // A queued close event can arrive after the viewer has been opened again.
      if (dialog.open) return;
      this.points.clear();
      this.graph = null;
      $("diagram-image").removeAttribute("src");
      this.opener?.focus({preventScroll: true});
      this.opener = null;
    });
  },

  open(graph, opener) {
    if ($("diagram-dialog").open) return;
    this.graph = graph;
    this.opener = opener;
    const image = $("diagram-image");
    image.referrerPolicy = "no-referrer";
    image.src = graph.src;
    image.alt = graph.alt;
    image.style.width = graph.width + "px";
    image.style.height = graph.height + "px";
    $("diagram-title").textContent = graph.alt;
    $("diagram-dialog").showModal();
    this.fit();
  },

};

function loadMermaid() {
  mermaidLoader ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/static/mermaid.js";
    script.onload = () => {
      try {
        const mermaid = window.mermaid;
        mermaid.initialize({
          startOnLoad: false, securityLevel: "strict", htmlLabels: false,
          suppressErrorRendering: true, maxTextSize: 50000, maxEdges: 400,
          secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize", "maxEdges",
            "suppressErrorRendering", "htmlLabels", "flowchart", "dompurifyConfig", "themeCSS", "themeVariables"],
        });
        resolve(mermaid);
      } catch (error) { reject(error); }
    };
    script.onerror = () => {
      script.remove();
      reject(new Error(uiText("Mermaid 加载失败")));
    };
    document.head.append(script);
  }).catch((error) => {
    mermaidLoader = null;
    throw error;
  });
  return mermaidLoader;
}

function mermaidImage(source) {
  if (diagramCache.has(source)) return diagramCache.get(source);
  const pending = loadMermaid().then(async (mermaid) => {
    const {svg} = await mermaid.render("workspace-diagram-" + ++diagramNumber, source);
    // Load the diagram as an image so its markup stays outside the workspace document.
    const safe = window.DOMPurify.sanitize(svg, {
      USE_PROFILES: {svg: true, svgFilters: true},
      FORBID_TAGS: ["foreignObject", "image", "a"],
    });
    const doc = new DOMParser().parseFromString(safe, "image/svg+xml");
    const root = doc.documentElement;
    const [, , width, height] = (root.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
    if (root.localName !== "svg" || !(Number.isFinite(width) && width > 0)
        || !(Number.isFinite(height) && height > 0)) throw new Error(uiText("Mermaid 图为空"));
    return {
      src: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(safe),
      width, height, alt: root.querySelector("title")?.textContent || uiText("Mermaid 图"),
    };
  }, (error) => {
    diagramCache.delete(source);
    throw error;
  });
  if (diagramCache.size >= 24) diagramCache.delete(diagramCache.keys().next().value);
  diagramCache.set(source, pending);
  return pending;
}

function renderMarkdownDiagrams(container, context) {
  for (const code of container.querySelectorAll("pre > code.language-mermaid")) {
    const pre = code.parentElement;
    const diagram = element("div", "markdown-diagram");
    diagram.tabIndex = 0;
    diagram.setAttribute("aria-label", uiText("Mermaid 图"));
    const status = element("p", "list-message", uiText("正在绘制 Mermaid 图…"));
    status.setAttribute("role", "status");
    pre.replaceWith(diagram);
    diagram.append(status, pre);
    const showSource = () => { status.textContent = uiText("未能绘制 Mermaid 图，以下是源码。"); };
    mermaidImage(code.textContent).then((graph) => {
      const image = document.createElement("img");
      image.width = Math.ceil(graph.width);
      image.alt = graph.alt;
      image.onload = () => {
        if (!diagram.isConnected) return;
        const follow = !context?.preview && Conversation.nearBottom();
        const open = button("", "diagram-open", () => DiagramViewer.open(graph, open));
        open.title = uiText("全屏查看 ") + graph.alt;
        open.setAttribute("aria-label", open.title);
        open.append(image);
        diagram.replaceChildren(open);
        if (context?.sourceMap) MarkdownEditor.layout(container);
        if (!context?.preview) {
          if (follow) $("chat-scroll").scrollTop = $("chat-scroll").scrollHeight;
          Conversation.syncScroll();
        }
      };
      image.onerror = showSource;
      image.referrerPolicy = "no-referrer";
    image.src = graph.src;
    }, showSource);
  }
}

function markdownImageSource(raw, context) {
  if (!raw) return null;
  if (/^data:image\/(?:avif|bmp|gif|jpeg|png|webp);base64,[a-z0-9+/=\s]+$/i.test(raw)) return raw;
  if (/^https:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      if (url.protocol === "https:" && url.hostname && !url.username && !url.password) return url.href;
    } catch { /* Skip malformed image URLs. */ }
    return null;
  }
  const target = localFileLink(raw.split("?", 1)[0]);
  if (!target) return null;
  return "/api/file-image?" + new URLSearchParams({host: context.host, path: target.path, cwd: context.cwd});
}

async function readReportSource(file, host, signal) {
  const url = "/api/file-download?" + new URLSearchParams({host, path: file.path});
  const response = await fetch(url, {signal, redirect: "error", cache: "no-store"});
  const incomplete = () => new Error(uiText("HTML 文件读取不完整或已更新，请刷新预览。"));
  if (response.status !== 200 || response.headers.get("ETag") !== '"' + file.revision + '"' ||
      !(file.size > 0 && file.size <= 32 * 1024 * 1024) ||
      Number(response.headers.get("Content-Length")) !== file.size) {
    response.body?.cancel().catch(() => {});
    throw incomplete();
  }
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== file.size) throw incomplete();
  let text;
  try { text = new TextDecoder("utf-8", {fatal: true}).decode(bytes); }
  catch { return null; }
  return text.includes("\0") ? null : text;
}

// Only inline local assets. The sandboxed document never gets a workspace URL or credentials.
async function reportHtml(text, host, path, signal, interactive = false) {
  const cwd = path.slice(0, path.lastIndexOf("/")) || "/";
  const inert = document.implementation.createHTMLDocument("");
  inert.documentElement.innerHTML = text;
  // The unsanitized branch is serialized only for the isolated native viewer.
  // Never mount this document, or its scripts, in the workspace.
  const page = interactive ? inert.documentElement : window.DOMPurify.sanitize(inert.documentElement, {
    WHOLE_DOCUMENT: true, RETURN_DOM: true,
    USE_PROFILES: {html: true, svg: true, svgFilters: true, mathMl: true},
    ADD_TAGS: ["link"],
    FORBID_TAGS: ["script", "base", "meta", "iframe", "object", "embed", "form", "audio", "video",
      "source", "foreignObject", "animate", "set", "animateTransform", "animateMotion", "template"],
    FORBID_ATTR: ["srcset", "target", "ping", "action", "formaction", "srcdoc", "autofocus", "background"],
  });
  if (interactive) {
    for (const node of page.querySelectorAll("base, meta[http-equiv], iframe, embed, object"))
      node.remove();
  }
  let remaining = 12 * 1024 * 1024;
  let missing = 0;
  const tasks = [];
  for (const node of page.querySelectorAll("[src], [href], [xlink\\:href], link")) {
    const image = node.tagName === "IMG";
    const sheet = node.tagName === "LINK" && node.relList.contains("stylesheet");
    const script = interactive && node.tagName === "SCRIPT" && node.hasAttribute("src");
    const raw = (node.getAttribute(image || script ? "src" : "href") || "").trim();
    node.removeAttribute("src");
    if (!node.closest("svg") || node.localName === "a" || !raw.startsWith("#")) node.removeAttribute("href");
    if (node.localName === "a" || !node.getAttribute("xlink:href")?.startsWith("#")) node.removeAttribute("xlink:href");
    if (!sheet && node.tagName === "LINK") node.remove();
    if (!sheet && !image && !script) continue;
    if (script) {
      node.removeAttribute("crossorigin");
      node.textContent = "";
      if (/^data:(?:text|application)\/javascript[;,]/i.test(raw)) {
        node.setAttribute("src", raw);
        continue;
      }
    }
    if (image && /^data:image\//i.test(raw)) {
      node.setAttribute("src", raw);
      continue;
    }
    const target = localFileLink(raw.split("?", 1)[0]);
    if (!target || (sheet && !/\.css$/i.test(target.path)) ||
        (script && !/\.m?js$/i.test(target.path)) || tasks.length >= 32) {
      missing++;
      continue;
    }
    tasks.push(async () => {
      const params = {cwd, path: target.path};
      let blob;
      if (sheet || script) {
        const file = await api("/api/file-preview", {host, params, signal});
        if (file.kind !== "text") throw new Error();
        blob = new Blob([file.text], {type: script ? "text/javascript" : "text/css"});
        if (blob.size > remaining) throw new Error();
        remaining -= blob.size;
        if (sheet) {
          const style = inert.createElement("style");
          style.media = node.media;
          style.textContent = file.text.replaceAll("<", "\\3c ");
          node.replaceWith(style);
          return;
        }
      } else {
        const response = await fetch("/api/file-image?" + new URLSearchParams({...params, host}), {signal});
        const size = Number(response.headers.get("Content-Length"));
        if (!response.ok || !(size > 0 && size <= remaining)) {
          await response.body?.cancel();
          throw new Error();
        }
        remaining -= size;
        blob = await response.blob();
      }
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      node.setAttribute("src", data);
    });
  }
  async function load() {
    while (tasks.length && !signal.aborted) {
      try { await tasks.shift()(); } catch { missing++; }
    }
  }
  await Promise.all([load(), load(), load()]);
  const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";
  const meta = inert.createElement("meta");
  meta.httpEquiv = "Content-Security-Policy";
  meta.content = interactive ? policy + "; script-src 'unsafe-inline' data:; media-src data:" : policy;
  page.querySelector("head").prepend(meta);
  return {markup: "<!doctype html>" + page.outerHTML, missing};
}

const markdownAnchors = new WeakMap();
const katexMarkupCache = new Map();

function collectMarkdownAnchors(container, content) {
  const anchors = new Map();
  for (const marker of content.querySelectorAll("[id], a[name]")) {
    const id = marker.getAttribute("id");
    const name = marker.tagName === "A" ? marker.getAttribute("name") : null;
    for (const key of [id, name]) {
      if (key && !anchors.has(key)) anchors.set(key, marker);
    }
    // Remove document-wide names before adding the preview to the workspace.
    marker.removeAttribute("id");
    if (name !== null) marker.removeAttribute("name");
    marker.classList.add("markdown-named-anchor");
  }
  markdownAnchors.set(container, anchors);
}

function renderLinkedMarkdown(container, text, context, {deferDiagrams = false} = {}) {
  // Preserve file: links by converting them to inert in-page links during sanitization.
  const purifier = window.DOMPurify;
  const links = new Map();
  const images = new Map();
  const allowImages = Boolean(context?.host);
  purifier.addHook("uponSanitizeAttribute", (node, attribute) => {
    if (attribute.attrName === "src") {
      if (allowImages && node.tagName === "IMG") {
        const placeholder = "#workspace-image-" + images.size;
        images.set(placeholder, markdownImageSource(attribute.attrValue.trim(), context));
        attribute.attrValue = placeholder;
      } else attribute.keepAttr = false;
      return;
    }
    if (attribute.attrName !== "href" || node.tagName !== "A") return;
    const file = localFileLink(attribute.attrValue.trim());
    if (!file) return;
    const key = "#workspace-file-" + links.size;
    links.set(key, file);
    attribute.attrValue = key;
  });
  try {
    const markup = context?.sourceMap ? MarkdownEditor.markup(text) : markdown.parse(text);
    const content = purifier.sanitize(markup, {
      USE_PROFILES: {html: true, mathMl: true},
      RETURN_DOM_FRAGMENT: true,
      FORBID_TAGS: ["video", "audio", "form", "input", "button", "iframe", "style", ...(allowImages ? [] : ["img"])],
      FORBID_ATTR: ["style", "srcset", "target", ...(allowImages ? [] : ["src"])],
    });
    if (context?.preview) collectMarkdownAnchors(container, content);
    container.replaceChildren(content);
  } finally {
    purifier.removeHook("uponSanitizeAttribute");
  }
  for (const image of container.querySelectorAll("img")) {
    const source = images.get(image.getAttribute("src"));
    const unavailable = () => image.replaceWith(element("span", "preview-image-status",
      image.alt ? uiText("图片无法显示（{0}）", image.alt) : uiText("图片无法显示")));
    if (!source) {
      unavailable();
      continue;
    }
    // Chat must never contact an external image host just by displaying a reply.
    if (!context.preview && /^https:/i.test(source)) {
      const load = button(uiText("加载外部图片（{0}）", new URL(source).hostname), "text-button", event => {
        event.preventDefault();
        event.stopPropagation();
        load.replaceWith(image);
        image.src = source;
      });
      image.replaceWith(load);
    }
    image.classList.add("preview-image");
    image.tabIndex = 0;
    image.setAttribute("role", "button");
    image.setAttribute("aria-label", uiText("放大查看图片（{0}）", image.alt || uiText("图片")));
    const expand = event => {
      if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      if (image.naturalWidth && image.naturalHeight)
        DiagramViewer.open({src:source, alt:image.alt || uiText("图片"),
          width:image.naturalWidth, height:image.naturalHeight}, image);
    };
    image.addEventListener("click", expand);
    image.addEventListener("keydown", expand);
    image.loading = "lazy";
    image.decoding = "async";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("error", unavailable, {once: true});
    if (context.sourceMap) image.addEventListener("load", () => MarkdownEditor.layout(container), {once: true});
    if (image.parentNode) image.src = source;
  }
  for (const formula of container.querySelectorAll(".math-block, .math-inline")) {
    const text = formula.textContent;
    const display = formula.classList.contains("math-block");
    // Streaming replies re-render their growing block every frame; unchanged formulas reuse KaTeX output.
    const key = (display ? "D:" : "I:") + text;
    let markup = katexMarkupCache.get(key);
    if (markup === undefined) {
      try {
        // Render after sanitizing Markdown so KaTeX can keep its generated layout styles.
        markup = window.katex.renderToString(text, {output: "htmlAndMathml", displayMode: display,
          trust: false, maxExpand: 300, maxSize: 20, strict: "ignore"});
      } catch {
        markup = null;
      }
      if (katexMarkupCache.size >= 300) katexMarkupCache.delete(katexMarkupCache.keys().next().value);
      katexMarkupCache.set(key, markup);
    }
    if (markup === null) formula.replaceChildren(element("code", "", text));
    else formula.innerHTML = markup;
  }
  for (const link of container.querySelectorAll("a[href]")) {
    const href = link.getAttribute("href");
    const file = links.get(href);
    if (file) link.addEventListener("click", (event) => {
      event.preventDefault();
      if (!context?.host) return;
      const chosen = typeof fileDefaultHost === "string" ? fileDefaultHost : "";
      const current = typeof nativeHostKey === "string" ? nativeHostKey : "";
      if (chosen && chosen !== current && openFileOnChosenHost(file, context)) return;
      FilePreview.open(file, context, link);
    });
    else if (href.startsWith("#") && context?.preview) {
      link.addEventListener("click", (event) => {
        event.preventDefault();
        jumpMarkdown(container, href.slice(1));
      });
    } else if (/^https?:/i.test(href)) {
      if (!nativeClient) link.target = "_blank";
      link.rel = "noopener noreferrer";
    } else if (/^mailto:/i.test(href)) {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    } else link.removeAttribute("href");
  }
  for (const table of container.querySelectorAll("table")) {
    const viewport = element("div", "markdown-table");
    viewport.tabIndex = 0;
    viewport.setAttribute("role", "region");
    viewport.setAttribute("aria-label", uiText("表格"));
    table.replaceWith(viewport);
    viewport.append(table);
  }
  if (!deferDiagrams) renderMarkdownDiagrams(container, context);
}

function headingSlug(text) {
  return text.toLowerCase().trim().replace(/[^\p{L}\p{N}_\s-]/gu, "").replace(/\s+/g, "-");
}

function jumpMarkdown(container, fragment) {
  let target;
  try { target = decodeURIComponent(fragment); } catch (_) { return; }
  const line = Number(/^l(\d+)(?:-l?\d+)?$/i.exec(target)?.[1]);
  if (line > 0 && line <= Number(container.dataset.sourceLines)) {
    const index = line - 1;
    const blocks = Array.from(container.children).filter((item) => item.classList.contains("markdown-source-block"));
    // Blank lines do not render, so use the next visible block when possible.
    const block = blocks.find((item) => index < Number(item.dataset.sourceLine) + Number(item.dataset.sourceSpan))
      || blocks.at(-1);
    if (!block) return;
    container.querySelector(".markdown-line-target")?.classList.remove("markdown-line-target");
    block.classList.add("markdown-line-target");
    block.scrollIntoView({block: "start", inline: "nearest"});
    return;
  }
  const marker = markdownAnchors.get(container)?.get(target) ||
    [...container.querySelectorAll("h1,h2,h3,h4,h5,h6")]
      .find((item) => headingSlug(item.textContent) === target.toLowerCase());
  if (marker) {
    container.querySelector(".markdown-line-target")?.classList.remove("markdown-line-target");
    marker.scrollIntoView({block: "start", inline: "nearest"});
  }
}

// Let the browser start a normal selection. Continue extending it when the
// pointer stops moving at the edge of the nested file scroller.
function bindPreviewSelection(body) {
  body.addEventListener("pointerdown", event => {
    const content = body.firstElementChild;
    if (event.pointerType !== "mouse" || event.button !== 0 ||
        !content?.matches(".preview-markdown, .preview-source") ||
        !content.contains(event.target) || event.target.closest("button, input, textarea, select, a, img")) return;
    const listeners = new AbortController();
    const options = {capture: true, signal: listeners.signal};
    let frame = 0, x, y, last;
    function stop() {
      cancelAnimationFrame(frame);
      listeners.abort();
    }
    function scroll(now) {
      frame = 0;
      const selection = window.getSelection();
      if (body.firstElementChild !== content || !$("file-dialog").open) return stop();
      if (!selection || !content.contains(selection.anchorNode)) return;
      const rect = body.getBoundingClientRect();
      const edge = Math.min(40, rect.height / 4);
      const distance = y - Math.max(rect.top + edge, Math.min(y, rect.bottom - edge));
      if (!distance || body.scrollHeight <= body.clientHeight) return;
      const dt = last ? Math.min(now - last, 32) : 16;
      last = now;
      const top = body.scrollTop;
      const direction = Math.sign(distance);
      const speed = Math.min(1, Math.abs(distance) / edge);
      body.scrollTop += direction * dt * (0.12 + 0.84 * speed ** 2);
      const end = direction > 0 ? body.scrollTop + body.clientHeight >= body.scrollHeight - 1 : body.scrollTop <= 0;
      if (end && (body.scrollTop !== top || y <= rect.top || y >= rect.bottom)) {
        selection.extend(content, direction > 0 ? content.childNodes.length : 0);
        return;
      }
      const cx = Math.max(rect.left + 1, Math.min(x, rect.left + body.clientWidth - 1));
      const cy = Math.max(rect.top + 2, Math.min(y, rect.bottom - 2));
      const caret = document.caretPositionFromPoint?.(cx, cy);
      const range = caret ? null : document.caretRangeFromPoint?.(cx, cy);
      const node = caret?.offsetNode ?? range?.startContainer;
      if (node && content.contains(node)) selection.extend(node, caret?.offset ?? range.startOffset);
      if (body.scrollTop !== top) frame = requestAnimationFrame(scroll);
    }
    window.addEventListener("pointermove", move => {
      if (move.pointerId !== event.pointerId) return;
      if (!(move.buttons & 1)) return stop();
      x = move.clientX;
      y = move.clientY;
      if (!frame) frame = requestAnimationFrame(scroll);
    }, options);
    for (const type of ["pointerup", "pointercancel", "dragstart", "blur"]) {
      window.addEventListener(type, stop, {...options, capture: type !== "blur"});
    }
  });
}

// Keep lightweight locations for inactive files. The active preview alone owns
// the editor, network requests, iframe and PDF/image resources.
const PreviewTabs = {
  items: [],
  active: null,
  collapsed: false,

  init() {
    this.narrow = matchMedia("(min-width:741px) and (max-width:1039px)");
    this.narrow.addEventListener("change", () => this.syncLayout());
    $("file-dialog").addEventListener("close", () => this.syncLayout());
    const width = stored("bridge-preview-width", null);
    if (Number.isFinite(width) && width >= 320) $("workspace").style.setProperty("--preview-width", width + "px");
    enableHorizontalWheel($("file-tabs"));
    new ResizeObserver(() => this.revealActive()).observe($("file-tabs"));
    $("preview-hide").addEventListener("click", () => this.hide());
    $("preview-open").addEventListener("click", () => this.show());
    $("preview-start").addEventListener("click", () => this.show());
    $("file-add").addEventListener("click", () => this.choose());
  },

  syncLayout() {
    const dialog = $("file-dialog");
    const compact = this.narrow?.matches && dialog.open && dialog.classList.contains("beside-chat");
    if (compact === this.compact) return;
    this.compact = compact;
    this.projectOpen = false;
    if (compact) FileBrowser.close(false);
    applyWorkspaceLayout();
  },

  choose() {
    if ($("file-dialog").classList.contains("is-fullscreen")) FilePreview.setFullscreen(false);
    FileBrowser.open();
    $("files-path-input").focus({preventScroll: true});
  },

  hide() {
    const dialog = $("file-dialog");
    if (!this.active) return FilePreview.close();
    FilePreview.setFullscreen(false);
    if (!this.active.panel) this.position = FilePreview.readingPosition();
    this.pdf = FilePreview.pdf?.anchor();
    this.active.pause?.();
    this.collapsed = true;
    dialog.close();
    $($("terminal-view").hidden ? "preview-start" : "preview-open").focus({preventScroll: true});
  },

  show() {
    const dialog = $("file-dialog");
    if (dialog.open) return;
    dialog.classList.add("beside-chat");
    this.collapsed = false;
    dialog.show();
    this.syncLayout();
    if (this.active) {
      if (this.active.panel) {
        this.render();
        this.active.resume?.();
        return;
      }
      if (this.resumeRead) {
        const resume = this.resumeRead;
        this.resumeRead = null;
        resume();
      } else if (this.pdf && FilePreview.pdf) FilePreview.pdf.layout(this.pdf);
      else if (this.position) FilePreview.restorePosition(this.position);
      this.position = this.pdf = null;
      this.render();
      $("file-body").focus({preventScroll: true});
      return;
    }
    $("file-title").textContent = uiText("文件预览");
    const empty = element("div", "file-start");
    empty.append(icon("file"), element("p", "", uiText("从左侧文件目录或对话中打开文件")),
      button(uiText("浏览文件"), "secondary", () => this.choose(), "folder"));
    $("file-body").replaceChildren(empty);
    this.render();
  },

  // Match relative links as well as absolute paths from the file tree.
  key(host, cwd, path) {
    const full = path.startsWith("/") || path.startsWith("~/") ? path : (cwd || "~") + "/" + path;
    return JSON.stringify([host, full.replace(/\/{2,}/g, "/").replace(/\/\.\//g, "/")]);
  },

  prepareSwitch() {
    if (this.compact) {
      FileBrowser.close(false);
      if (this.projectOpen) {
        this.projectOpen = false;
        applyWorkspaceLayout();
      }
    }
    const previous = this.active;
    if (previous?.panel) this.leavePanel();
    else if (previous) previous.state = FilePreview.windowState() || previous.state;
    return previous;
  },

  // File tabs restore their reader state on selection. Non-file panels share
  // the same strip but have no file path or file actions.
  openPanel(tab) {
    if (this.collapsed) this.show();
    const dialog = $("file-dialog");
    if (this.active === tab) return true;
    if (!MarkdownEditor.allowLeave()) return false;
    this.prepareSwitch();
    if (FilePreview.current) FilePreview.clearContent();
    if (!this.items.includes(tab)) this.items.push(tab);
    this.active = tab;
    dialog.classList.add("beside-chat", "showing-panel");
    dialog.setAttribute("aria-labelledby", tab.panel.getAttribute("aria-labelledby"));
    dialog.append(tab.panel);
    if (!dialog.open) {
      dialog.show();
      this.syncLayout();
    }
    this.render();
    tab.enter();
    return true;
  },

  leavePanel() {
    const tab = this.active;
    if (!tab?.panel) return;
    tab.leave();
    document.body.append(tab.panel);
    const dialog = $("file-dialog");
    dialog.classList.remove("showing-panel");
    dialog.setAttribute("aria-labelledby", "file-title");
  },

  activate(target, context, transfer) {
    const previous = this.prepareSwitch();
    const key = this.key(context.host, context.cwd, target.path);
    let tab = this.items.find(item => item.key === key || item.absolute === key);
    if (!tab) {
      tab = {key, host: context.host, cwd: context.cwd, target};
      this.items.push(tab);
    }
    if (context.preview && previous && previous !== tab) tab.back = previous;
    this.active = tab;
    tab.target = target;
    tab.cwd = context.cwd;
    if (!transfer && !target.line && !target.fragment && !target.page) transfer = tab.state;
    return transfer;
  },

  resolved(current) {
    const tab = this.active;
    if (!tab || !current.path) return;
    tab.absolute = this.key(current.host, current.cwd, current.path);
    tab.path = current.path;
    // The server can canonicalize a path only after the read finishes.
    const alias = this.items.find(item => item !== tab && item.absolute === tab.absolute);
    if (alias) this.remove(alias);
  },

  select(tab) {
    if (tab.panel) return this.openPanel(tab);
    if (tab === this.active) return $("file-body").focus({preventScroll: true});
    const state = tab.state || tab;
    return FilePreview.open(state.target, state, undefined, tab.state);
  },

  remove(tab) {
    const index = this.items.indexOf(tab);
    if (index < 0) return;
    this.items.splice(index, 1);
    for (const item of this.items) if (item.back === tab) delete item.back;
  },

  close(tab) {
    if (tab === this.active) return FilePreview.close();
    this.remove(tab);
    this.render();
  },

  render() {
    const strip = $("file-tabs");
    strip.replaceChildren();
    if (!this.active) {
      strip.append(element("strong", "", uiText("文件预览")));
      return;
    }
    for (const tab of this.items) {
      const path = tab.path || tab.target?.path;
      const name = tab.panel ? tab.label : path.split("/").pop() || path;
      const item = element("div", "file-tab");
      const open = button("", "bare file-tab-label", () => this.select(tab), tab.panel ? (tab.icon || "discussion") : "file");
      open.append(element("span", "", name));
      open.title = tab.panel ? tab.title : [hostLabel(tab.host), path].filter(Boolean).join(" · ");
      if (tab.running) {
        item.classList.add("running");
        open.title += " · " + uiText("讨论中");
        open.setAttribute("aria-label", name + " · " + uiText("讨论中"));
      }
      open.setAttribute("aria-current", String(tab === this.active));
      const close = button("", "icon-button bare file-tab-close", () => this.close(tab), "close");
      close.title = tab.panel ? uiText("关闭标签页 {0}", name) : uiText("关闭文件 {0}", name);
      close.setAttribute("aria-label", close.title);
      item.append(open, close);
      strip.append(item);
      if (tab === this.active) item.classList.add("active");
    }
    this.revealActive();
  },

  revealActive() {
    const strip = $("file-tabs");
    const active = strip.querySelector(".active");
    if (active) {
      const rect = active.getBoundingClientRect(), frame = strip.getBoundingClientRect();
      strip.scrollLeft += Math.min(0, rect.left - frame.left) + Math.max(0, rect.right - frame.right);
    }
  },
};

const FilePreview = {
  current: null,
  history: [],
  request: 0,

  selectContents() {
    const dialog = $("file-dialog");
    const active = document.activeElement;
    const content = $("file-body").firstElementChild;
    if (!dialog.open || !content?.matches(".preview-markdown, .preview-source") ||
        active?.matches("input, textarea, select") || active?.isContentEditable) return false;
    const selection = window.getSelection();
    if (!selection || (!dialog.contains(active) &&
        !(active === document.body && content.contains(selection.anchorNode)))) return false;
    selection.selectAllChildren(content);
    return true;
  },

  init() {
    this.detached = clientParams.get("previewWindow") === "1";
    document.body.classList.toggle("detached-preview", this.detached);
    MarkdownEditor.init();
    const dialog = $("file-dialog");
    $("file-popout").hidden = this.detached || (nativeClient && clientParams.get("filePopout") !== "1");
    $("file-dock").hidden = !this.detached;
    $("file-fullscreen").hidden = this.detached;
    $("file-popout").addEventListener("click", () => this.popOut());
    $("file-dock").addEventListener("click", () => this.dock());
    window.addEventListener("message", (event) => this.previewMessage(event));
    window.addEventListener("pagehide", () => this.popup?.window.close());
    dialog.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (!event.repeat) this.dismiss();
    });
    dialog.addEventListener("cancel", (event) => {
      if (!event.cancelable) return;
      event.preventDefault();
      this.dismiss();
    });
    dialog.addEventListener("close", () => { if (!dialog.open && !PreviewTabs.collapsed && (this.current || PreviewTabs.active)) this.reset(); });
    $("file-back").addEventListener("click", () => this.back());
    $("file-close").addEventListener("click", () => this.close());
    bindPreviewSelection($("file-body"));
    window.workspaceSelectPreview = () => this.selectContents();
    window.workspacePreviewZoom = step => this.zoom(step);
    window.addEventListener("keydown", event => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing) return;
      if (!event.shiftKey && event.key.toLowerCase() === "a" && this.selectContents()) {
        event.preventDefault();
        return;
      }
      const step = {"+":1, "=":1, "-":-1, "0":0}[event.key];
      if (typeof step !== "number" || !this.zoom(step)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
    $("preview-minus").addEventListener("click", () => this.zoom(-1));
    $("preview-plus").addEventListener("click", () => this.zoom(1));
    const setScale = value => {
      if (this.pdf) this.pdf.scale(value);
      else if (this.imageViewer?.scale) this.imageViewer.zoomFromCenter(value / this.imageViewer.scale);
    };
    bindPreviewScale($("preview-scale"), () => this.pdf?.zoom ?? this.imageViewer?.scale ?? 1, setScale);
    $("preview-reset").addEventListener("click", () => setScale(1));
    for (const axis of ["width", "height"]) {
      $("preview-fit-" + axis).addEventListener("click", () => (this.pdf || this.imageViewer)?.fit(axis));
    }
    $("preview-collapse").addEventListener("click", () => this.hideTools(true));
    $("preview-reveal").addEventListener("click", () => this.hideTools(false));
    $("html-browser").hidden = !window.webkit?.messageHandlers?.browserHTML && !window.workspaceNative?.browserHTML;
    $("html-browser").addEventListener("click", () => {
      if (this.current?.kind !== "html") return;
      const handler = window.webkit?.messageHandlers?.browserHTML;
      if (handler) handler.postMessage(this.current.htmlText);
      else window.workspaceNative?.browserHTML?.(this.current.htmlText);
    });
    $("html-run").hidden = clientParams.get("ios") === "1" && !window.webkit?.messageHandlers?.interactiveHTML;
    $("html-run").addEventListener("click", () => this.runHtml());
    $("html-preview").addEventListener("click", () => this.showHtml(false));
    $("html-source").addEventListener("click", () => this.showHtml(true));
    $("file-refresh")?.addEventListener("click", () => {
      if (this.current) this.read(this.current, true);
    });
    $("file-fullscreen")?.addEventListener("click", () => {
      this.setFullscreen(!dialog.classList.contains("is-fullscreen"));
    });
    $("file-locate").addEventListener("click", () => {
      const {host, path} = this.current || {};
      if (!path) return;
      if (PreviewTabs.active) {
        if (dialog.classList.contains("is-fullscreen")) this.setFullscreen(false);
        FileBrowser.locate(host, path);
      } else if (this.close()) FileBrowser.locate(host, path);
    });
    $("file-download").addEventListener("click", (event) => {
      if (nativeClient && clientParams.get("fileDownload") !== "1") {
        event.preventDefault();
        this.downloadStatus(uiText("请更新会话工作台 App，启用文件下载。"));
      } else this.downloadStatus("");
    });
    const location = $("file-location");
    location.addEventListener("contextmenu", (event) => event.preventDefault());
    location.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !this.current?.path || this.pathPress) return;
      this.skipPathClick = false;
      const press = {id: event.pointerId, x: event.clientX, y: event.clientY, held: false};
      this.pathPress = press;
      press.timer = setTimeout(() => {
        press.held = true;
        this.showPath();
      }, 500);
      location.setPointerCapture(press.id);
    });
    location.addEventListener("pointermove", (event) => {
      const press = this.pathPress;
      if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 12) {
        this.skipPathClick = true;
        this.stopPathPress();
      }
    });
    location.addEventListener("pointerup", (event) => {
      if (this.pathPress?.id !== event.pointerId) return;
      const {held} = this.pathPress;
      this.stopPathPress();
      if (held) {
        this.skipPathClick = true;
        this.copyPath();
      }
    });
    for (const type of ["pointercancel", "lostpointercapture"]) {
      location.addEventListener(type, (event) => {
        if (this.pathPress?.id === event.pointerId) this.stopPathPress();
      });
    }
    location.addEventListener("click", (event) => {
      if (!this.skipPathClick || !event.detail) this.copyPath();
      this.skipPathClick = false;
    });
  },

  windowState() {
    if (!this.current?.path) return null;
    const {host, cwd, target, path} = this.current;
    const {anchor, ...position} = this.readingPosition();
    const children = $("file-body").firstElementChild?.children || [];
    position.index = Array.from(children).indexOf(anchor);
    const pdf = this.pdf?.anchor();
    return {host, cwd, htmlSource: this.current.htmlSource, target: {...target, path, page: pdf?.page ?? target.page}, position, pdf};
  },

  postPreview(target, type, state) {
    target.postMessage({preview: type, state}, location.origin);
  },

  startDetached(authenticated) {
    if (window.opener && authenticated) {
      this.postPreview(window.opener, "ready");
      return;
    }
    if (window.opener) this.postPreview(window.opener, "unavailable");
    $("file-dialog").showModal();
    $("file-dock").disabled = true;
    this.message(uiText("预览连接已失效，请从工作台重新打开文件。"));
  },

  popOut() {
    if (!this.current?.path || !MarkdownEditor.allowLeave()) return;
    if (this.popup && !this.popup.window.closed) {
      this.popup.window.focus();
      return;
    }
    const url = new URL("/", location.href);
    for (const key of ["mac", "windows", "nativeBrand", "fileDownload", "label"]) {
      if (clientParams.has(key)) url.searchParams.set(key, clientParams.get(key));
    }
    if (clientParams.has("uiLang")) {
      url.searchParams.set("uiLang", uiLanguage.choice);
      url.searchParams.set("systemLang", uiLanguage.system);
    }
    url.searchParams.set("previewWindow", "1");
    const popup = window.open(url.href, "_blank", "popup,width=1000,height=760");
    if (!popup) {
      this.downloadStatus(uiText("无法打开独立预览窗口，请检查弹窗设置。"), true);
      return;
    }
    const pending = this.popup = {window: popup, current: this.current};
    pending.timer = setTimeout(() => this.cancelPopout(pending), 8000);
  },

  cancelPopout(pending) {
    if (this.popup !== pending) return;
    clearTimeout(pending.timer);
    pending.window.close();
    this.popup = null;
    this.downloadStatus(uiText("独立预览窗口未能连接。"), true);
  },

  dock() {
    const state = this.windowState();
    if (state && window.opener && !window.opener.closed) this.postPreview(window.opener, "dock", state);
    else this.downloadStatus(uiText("原工作台窗口已关闭。"), true);
  },

  previewMessage(event) {
    if (event.origin !== location.origin || !event.data || typeof event.data.preview !== "string") return;
    const {preview, state} = event.data;
    if (this.detached) {
      if (event.source !== window.opener) return;
      if (preview === "open" && state) this.open(state.target, state, undefined, state);
      if (preview === "docked") window.close();
      if (preview === "blocked") this.downloadStatus(uiText("请先完成工作台中的 Markdown 编辑。"), true);
      return;
    }
    const pending = this.popup;
    if (!pending || event.source !== pending.window) return;
    if (preview === "unavailable") this.cancelPopout(pending);
    if (preview === "ready") {
      if (!pending.current) {
        this.postPreview(pending.window, "open", pending.state);
        return;
      }
      if (this.current !== pending.current || !MarkdownEditor.allowLeave()) {
        this.cancelPopout(pending);
        return;
      }
      clearTimeout(pending.timer);
      delete pending.current;
      pending.state = this.windowState();
      this.postPreview(pending.window, "open", pending.state);
      this.close();
    }
    if (preview === "dock" && state && !pending.current) {
      if (!MarkdownEditor.allowLeave()) {
        this.postPreview(pending.window, "blocked");
        return;
      }
      this.open(state.target, state, undefined, state);
      this.postPreview(pending.window, "docked");
      this.popup = null;
      window.focus();
    }
  },

  stopPathPress() {
    clearTimeout(this.pathPress?.timer);
    this.pathPress = null;
  },

  hidePath() {
    this.stopPathPress();
    clearTimeout(this.pathTimer);
    $("file-path-detail").hidden = true;
  },

  showPath() {
    if (!this.current?.path) return;
    $("file-full-path").textContent = this.current.path;
    $("file-copy-status").textContent = "";
    $("file-path-detail").hidden = false;
    clearTimeout(this.pathTimer);
    this.pathTimer = setTimeout(() => { $("file-path-detail").hidden = true; }, 3000);
  },

  async copyPath() {
    const current = this.current;
    const path = current?.path;
    if (!path) return;
    this.showPath();
    let copied = false;
    try {
      await navigator.clipboard.writeText(path);
      copied = true;
    } catch {
      if (this.current !== current || !$("file-dialog").open) return;
      const field = element("textarea", "path-copy-buffer");
      field.value = path;
      field.readOnly = true;
      const active = document.activeElement;
      $("file-dialog").append(field);
      field.focus({preventScroll: true});
      field.select();
      try { copied = document.execCommand("copy"); }
      catch { /* Keep the path visible for manual copying. */ }
      finally {
        field.remove();
        active?.focus({preventScroll: true});
      }
    }
    if (this.current === current) {
      $("file-copy-status").textContent = copied ? uiText("已复制路径") : uiText("可选中文字复制路径");
    }
  },

  readingPosition() {
    const body = $("file-body");
    const top = body.getBoundingClientRect().top;
    const content = body.firstElementChild;
    const anchor = content?.classList.contains("preview-markdown")
      ? Array.from(content.children).find((child) => child.getBoundingClientRect().bottom > top)
      : content;
    const rect = anchor?.getBoundingClientRect();
    return {anchor, fraction: rect?.height ? (top - rect.top) / rect.height : 0,
      top: body.scrollTop, left: body.scrollLeft};
  },

  restorePosition({anchor, fraction, top, left}) {
    const body = $("file-body");
    if (anchor && body.contains(anchor)) {
      const rect = anchor.getBoundingClientRect();
      body.scrollTop += rect.top + fraction * rect.height - body.getBoundingClientRect().top;
    } else body.scrollTop = top;
    body.scrollLeft = left;
  },

  setFullscreen(enabled) {
    const dialog = $("file-dialog");
    const position = dialog.open ? this.readingPosition() : null;
    const pdfPosition = this.pdf?.anchor();
    dialog.classList.toggle("is-fullscreen", enabled);
    const control = $("file-fullscreen");
    if (control) {
      control.title = enabled ? uiText("退出全屏预览") : uiText("全屏预览");
      control.setAttribute("aria-label", control.title);
      control.querySelector("use").setAttribute("href", enabled ? "#i-restore" : "#i-focus");
    }
    if (pdfPosition) this.pdf.layout(pdfPosition);
    else if (position) this.restorePosition(position);
  },

  hideTools(hidden) {
    const position = this.pdf?.anchor();
    this.hidePath();
    $("file-dialog").classList.toggle("tools-hidden", hidden);
    $("preview-reveal").hidden = !hidden;
    $(hidden ? "preview-reveal" : "preview-collapse").focus({preventScroll: true});
    if (position) this.pdf.layout(position);
  },

  dismiss() {
    if ($("file-dialog").classList.contains("tools-hidden")) {
      this.hideTools(false);
      return true;
    }
    if (MarkdownEditor.session) {
      MarkdownEditor.finish();
      return true;
    }
    if ($("file-dialog").classList.contains("is-fullscreen")) {
      this.setFullscreen(false);
      return true;
    }
    return this.back();
  },

  back() {
    if (!$("file-dialog").open) return false;
    if (!MarkdownEditor.allowLeave()) return true;
    if (PreviewTabs.active?.back) {
      const tab = PreviewTabs.active;
      PreviewTabs.select(tab.back);
      delete tab.back;
      return true;
    }
    const previous = this.history.pop();
    if (!previous) {
      this.close();
      return true;
    }
    ++this.request;
    this.htmlRequest?.abort();
    this.setLoading(false);
    this.closePdf();
    this.current = previous.current;
    this.updateHeading();
    const body = $("file-body");
    body.replaceChildren(...previous.nodes);
    previous.link.focus({preventScroll: true});
    this.restorePosition(previous.position);
    return true;
  },

  close() {
    if (!MarkdownEditor.allowLeave()) return false;
    if (PreviewTabs.active && PreviewTabs.items.length > 1) {
      const index = PreviewTabs.items.indexOf(PreviewTabs.active);
      PreviewTabs.leavePanel();
      PreviewTabs.remove(PreviewTabs.active);
      PreviewTabs.active = null;
      PreviewTabs.select(PreviewTabs.items[index] || PreviewTabs.items[index - 1]);
      return true;
    }
    $("file-dialog").close();
    this.reset();
    if (this.detached) window.close();
    return true;
  },

  // Native hosts intercept Control before WebKit/WebView2. Report whether
  // the frontmost viewer consumed it so workspace zoom still works elsewhere.
  zoom(step) {
    const diagram = $("diagram-dialog").open;
    if (!diagram && (!$("file-dialog").open || $("input-dialog")?.open)) return false;
    if (!diagram && $("file-dialog").classList.contains("beside-chat") &&
        !$("file-dialog").contains(document.activeElement)) return false;
    if (!diagram && this.pdf) {
      this.pdf.scale(step ? this.pdf.zoom + Math.sign(step) * .25 : 1);
      return true;
    }
    const viewer = diagram ? DiagramViewer : this.imageViewer;
    if (!viewer?.graph) return false;
    if (!step) viewer.fit();
    else viewer.zoomFromCenter(step > 0 ? 1.35 : 1/1.35);
    return true;
  },

  closePdf() {
    this.imageViewer = null;
    $("file-dialog").classList.remove("tools-hidden");
    $("preview-reveal").hidden = true;
    $("file-pages").hidden = true;
    this.imageObserver?.disconnect();
    this.imageObserver = null;
    this.pdf?.destroy();
    this.pdf = null;
  },

  reset() {
    PreviewTabs.leavePanel();
    PreviewTabs.items = [];
    PreviewTabs.active = PreviewTabs.position = PreviewTabs.pdf = null;
    PreviewTabs.collapsed = false;
    PreviewTabs.resumeRead = null;
    $("file-tabs").replaceChildren();
    this.clearContent();
  },

  clearContent() {
    this.htmlRequest?.abort();
    this.closePdf();
    ++this.request;
    this.setLoading(false);
    this.hidePath();
    this.setFullscreen(false);
    this.current = null;
    this.htmlControls();
    MarkdownEditor.reset();
    this.history = [];
    $("file-body").replaceChildren();
  },

  async runHtml() {
    const current = this.current;
    const button = $("html-run");
    if (current?.kind !== "html" || button.disabled || current.runningHtml) return;
    const mac = window.webkit?.messageHandlers?.interactiveHTML;
    if (!mac && !window.workspaceNative?.interactiveHTML) {
      this.downloadStatus(uiText("请更新 Mac 或 Android 客户端到 Beta 8 后再打开动态预览。"));
      return;
    }
    const request = this.request;
    const controller = this.htmlRequest = new AbortController();
    current.runningHtml = true;
    button.disabled = true;
    this.downloadStatus("");
    $("html-note").textContent = uiText("正在准备本地脚本和图片…");
    try {
      const {markup, missing} = await reportHtml(current.htmlText, current.host, current.path, controller.signal, true);
      if (controller.signal.aborted || !this.isCurrent(current, request)) return;
      if (new Blob([markup]).size > 32 * 1024 * 1024) throw new Error(uiText("动态预览内容超过 32 MiB"));
      if (mac) mac.postMessage(markup);
      else window.workspaceNative.interactiveHTML(markup);
      if (missing) this.downloadStatus(uiText("动态预览有 ") + missing + uiText(" 项资源未加载。请将外部脚本和图片保存在项目目录中并使用相对路径。"));
    } catch (error) {
      if (this.isCurrent(current, request)) this.downloadStatus(uiText("无法打开动态预览：") + error.message, true);
    } finally {
      current.runningHtml = false;
      if (this.isCurrent(current, request)) this.htmlControls();
    }
  },

  htmlControls() {
    const html = this.current?.kind === "html";
    const source = Boolean(this.current?.htmlSource);
    $("html-toolbar").hidden = !html;
    $("file-body").classList.toggle("html-page", html && !source);
    $("file-body").classList.toggle("image-page", this.current?.kind === "image");
    if (!html) return;
    $("html-run").disabled = Boolean(this.current.runningHtml || $("file-refresh")?.disabled);
    $("html-source").setAttribute("aria-pressed", String(source));
    $("html-preview").setAttribute("aria-pressed", String(!source));
    $("html-preview").disabled = !this.current.pageHtml;
    const missing = this.current.pageHtml?.missing;
    $("html-note").textContent = !this.current.pageHtml ? uiText("预览失败，已显示源码") :
      source ? uiText("HTML 源码") : uiText("静态预览 · 脚本已停用") + (missing ? " · " + missing + uiText(" 项资源未加载") : "");
  },

  showHtml(source) {
    const current = this.current;
    if (current?.kind !== "html") return;
    current.htmlSource = source || !current.pageHtml;
    this.htmlControls();
    if (current.htmlSource) return this.showText(current.htmlText, current.target.line);
    const frame = document.createElement("iframe");
    frame.className = "html-frame";
    frame.title = uiText("HTML 静态预览");
    frame.setAttribute("sandbox", "");
    frame.referrerPolicy = "no-referrer";
    frame.srcdoc = current.pageHtml.markup;
    $("file-body").replaceChildren(frame);
  },

  updateHeading() {
    this.htmlControls();
    const {target, host, path, pages} = this.current;
    this.hidePath();
    $("file-title").textContent = target.path.split("/").pop() || uiText("文件预览");
    $("file-location").textContent = [hostLabel(host), path].filter(Boolean).join(" · ");
    $("file-location").disabled = !path;
    $("file-locate").hidden = this.detached || !path;
    if (this.detached) document.title = $("file-title").textContent;
    FileFavorites.updateStar();
    if (path && !FileFavorites.entries) FileFavorites.load().catch(() => {});
    const download = $("file-download");
    download.hidden = !path;
    if (path) {
      download.href = "/api/file-download?" + new URLSearchParams({host, path});
      if (!nativeClient) {
        download.download = path.split("/").pop();
        // Keep the workspace in place if the server returns an error document.
        download.target = "_blank";
        download.rel = "noopener";
      }
    } else download.removeAttribute("href");
    this.downloadStatus("");
    if (PreviewTabs.active) {
      PreviewTabs.resolved(this.current);
      PreviewTabs.render();
    }
    $("file-back").hidden = !this.history.length && !PreviewTabs.active?.back;
    $("pdf-navigation").hidden = !pages;
    $("file-pages").hidden = !pages && !this.imageViewer;
    MarkdownEditor.buttons();
  },

  async open(target, context, link, transfer) {
    if (PreviewTabs.collapsed) PreviewTabs.show();
    if (!MarkdownEditor.allowLeave()) return;
    const dialog = $("file-dialog");
    const body = $("file-body");
    const beside = dialog.open ? dialog.classList.contains("beside-chat") :
      !this.detached && $("workspace")?.classList?.contains("studio") && !document.querySelector("dialog:modal");
    if (beside) {
      transfer = PreviewTabs.activate(target, context, transfer);
    } else if (dialog.open && this.current && context.preview && body.contains(link)) {
      this.history.push({current: this.current, nodes: [...body.childNodes], link,
        position: this.readingPosition()});
    } else {
      this.history = [];
    }
    this.closePdf();
    const current = {target, host: context.host, cwd: context.cwd || "~"};
    this.current = current;
    this.updateHeading();
    this.message(uiText("正在读取文件…"));
    if (!dialog.open) {
      dialog.classList.toggle("beside-chat", !!beside);
      if (beside) {
        dialog.show();
        PreviewTabs.syncLayout();
        PreviewTabs.revealActive();
      }
      else dialog.showModal();
    } else body.focus({preventScroll: true});
    return this.read(current, false, transfer);
  },

  setLoading(loading) {
    const refresh = $("file-refresh");
    if (refresh) {
      refresh.disabled = loading;
      if (this.current?.kind === "html") $("html-run").disabled = loading;
      refresh.setAttribute("aria-busy", String(loading));
      MarkdownEditor.buttons();
    }
  },

  isCurrent(current, request) {
    return this.current === current && request === this.request && ($("file-dialog").open || PreviewTabs.collapsed);
  },

  async read(current, refresh = false, transfer) {
    this.htmlRequest?.abort();
    current.runningHtml = false;
    const request = ++this.request;
    const {target, host, cwd} = current;
    const first = Math.min(999999, current.page || transfer?.pdf?.page || target.page || 1);
    this.setLoading(true);
    if (refresh) this.downloadStatus("");
    try {
      const file = await api("/api/file-preview", {
        host, params: {path: target.path, cwd, first, htmlStream: 1},
      });
      if (!this.isCurrent(current, request)) return;
      let pageImage, pageHtml;
      if (file.kind === "html") {
        const controller = this.htmlRequest = new AbortController();
        if (file.streamed) {
          file.text = await readReportSource(file, host, controller.signal);
          if (!this.isCurrent(current, request)) return;
        }
        if (file.text == null) {
          file.kind = "unavailable";
          file.message = "该格式暂不支持预览，可下载原文件。";
        } else {
          try { pageHtml = await reportHtml(file.text, host, file.path, controller.signal); }
          catch { /* Keep the source readable when sanitization fails. */ }
        }
      } else if (file.kind === "pdf") {
        if (!file.image) {
          file.page = Math.max(1, Math.min(file.pages, first));
          const page = await api("/api/file-preview", {host, params: {path: file.path, page: file.page}});
          if (file.revision && page.revision !== file.revision) throw new Error(uiText("PDF 文件已更新，请刷新预览"));
          file.image = page.image;
        }
        pageImage = await PdfReader.image(file.image, file.page);
        PdfReader.cachePage(PdfReader.cacheKey({...file, host}, file.page, false), file.image);
      }
      if (!this.isCurrent(current, request)) return;
      // A closed dialog has no layout for restoring anchors or rendering a PDF.
      if (PreviewTabs.collapsed) {
        PreviewTabs.resumeRead = () => this.read(current, refresh, transfer);
        return;
      }
      const position = refresh && !pageImage && !this.pdf ? this.readingPosition() : null;
      const pdfPosition = refresh && pageImage && this.pdf ? this.pdf.anchor() : transfer?.pdf;
      this.closePdf();
      current.path = file.path;
      current.kind = file.kind;
      current.pageHtml = pageHtml;
      current.htmlText = file.kind === "html" ? file.text : undefined;
      current.revision = file.revision;
      current.text = file.kind === "markdown" ? file.text.replace(/\r\n?/g, "\n") : undefined;
      current.pages = pageImage ? file.pages : undefined;
      current.page = pageImage ? file.page : undefined;
      this.updateHeading();
      const body = $("file-body");
      if (pageImage) {
        if (pdfPosition) pdfPosition.page = Math.min(file.pages, pdfPosition.page);
        this.pdf = new PdfReader(current, pageImage, pdfPosition);
      } else if (file.kind === "html") {
        this.showHtml(current.htmlSource ?? transfer?.htmlSource ?? Boolean(target.line));
      } else if (file.kind === "image") {
        this.showImage(current);
      } else if (file.kind === "markdown") {
        const content = this.renderMarkdown(current);
        if (position?.anchor?.textContent) {
          const matches = Array.from(content.children).filter((child) =>
            child.tagName === position.anchor.tagName && child.textContent === position.anchor.textContent);
          if (matches.length === 1) position.anchor = matches[0];
        }
        body.scrollTop = 0;
        const fragment = target.fragment || (target.line ? `L${target.line}` : "");
        if (!position && fragment) jumpMarkdown(content, fragment);
      } else if (file.kind === "unavailable") this.unavailable(file);
      else this.showText(file.text, target.line);
      if (position) this.restorePosition(position);
      if (transfer?.position && !pageImage) {
        const {index, ...position} = transfer.position;
        const content = body.firstElementChild;
        const anchor = content?.classList.contains("preview-source") ? content : content?.children[index];
        this.restorePosition({...position, anchor});
      }
    } catch (error) {
      if (this.isCurrent(current, request)) {
        if (refresh) this.downloadStatus(uiText("刷新失败：") + error.message, true);
        else this.message(error.message);
      }
    } finally {
      if (this.isCurrent(current, request)) this.setLoading(false);
    }
  },

  renderMarkdown(current, text = current.text) {
    const {host, path} = current;
    const content = element("article", "chat-body preview-markdown");
    content.dataset.sourceLines = text.split("\n").length;
    renderLinkedMarkdown(content, text, {host, cwd: path.slice(0, path.lastIndexOf("/")) || "/",
      preview: true, sourceMap: true});
    $("file-body").replaceChildren(content);
    return content;
  },

  message(text) {
    $("file-body").replaceChildren(element("p", "list-message", text));
  },

  unavailable(file) {
    this.message(uiError(file.message));
    const browser = window.webkit?.messageHandlers?.browserHTMLFile;
    if (!file.large_html || !browser || !/\.html?$/i.test(file.path)) return;
    const open = element("button", "secondary", uiText("浏览器打开 ↗"));
    open.type = "button";
    open.addEventListener("click", () => browser.postMessage(file.path));
    $("file-body").append(open);
  },

  showImage(current) {
    const body = $("file-body");
    const stage = element("div", "preview-image-stage");
    const image = element("img", "preview-image-file");
    image.alt = current.path.split("/").pop() || uiText("图片");
    image.decoding = "async";
    image.referrerPolicy = "no-referrer";
    const params = new URLSearchParams({host: current.host, path: current.path, cwd: current.cwd});
    if (current.revision) params.set("v", current.revision);
    image.addEventListener("error", () => {
      if (!image.isConnected || this.current !== current) return;
      this.downloadStatus(uiText("图片无法显示，可下载原文件。"), true);
      body.replaceChildren(element("p", "list-message", uiText("图片无法显示，可能格式不受支持、文件已损坏或已被移除。")));
    }, {once: true});
    image.addEventListener("load", () => {
      if (!image.isConnected || this.current !== current) return;
      this.downloadStatus(`${image.naturalWidth} × ${image.naturalHeight}`);
      const viewer = {...PreviewZoom, graph: {width: image.naturalWidth, height: image.naturalHeight}};
      this.imageViewer = viewer;
      $("file-pages").hidden = false;
      viewer.bind(stage, image, true);
      viewer.fit();
      this.imageObserver = new ResizeObserver(() => viewer.resize());
      this.imageObserver.observe(stage);
    }, {once: true});
    image.src = "/api/file-image?" + params;
    stage.append(image);
    body.replaceChildren(stage);
    body.scrollTop = 0;
    body.scrollLeft = 0;
  },

  downloadStatus(text, error = false) {
    if ($("file-dialog").open) $("file-action-status").textContent = text;
    else if (text) notice(text, error);
  },

  showText(text, line) {
    const body = $("file-body");
    const pre = element("pre", "preview-source");
    const lines = text.split("\n");
    if (line && line <= lines.length) {
      pre.append(document.createTextNode(lines.slice(0, line - 1).join("\n") + (line > 1 ? "\n" : "")));
      const focus = element("mark", "preview-line", lines[line - 1] || " ");
      pre.append(focus, document.createTextNode("\n" + lines.slice(line).join("\n")));
      body.replaceChildren(pre);
      focus.scrollIntoView({block: "center"});
    } else {
      pre.textContent = text;
      body.replaceChildren(pre);
      body.scrollTop = 0;
    }
  },

};

window.workspaceFileDownloadStatus = (text, error) => FilePreview.downloadStatus(text, error);
