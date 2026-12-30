"use strict";

// The bundled Markdown parser also calls Array.at and Object.hasOwn. Only
// fill missing methods in older WebViews, before the first conversation loads.
function installWebViewFallbacks() {
  function define(target, name, value) {
    if (typeof target[name] !== "function") {
      Object.defineProperty(target, name, {value, configurable: true, writable: true});
    }
  }
  define(Object, "hasOwn", (object, key) => Object.prototype.hasOwnProperty.call(object, key));
  define(Array.prototype, "at", function (index) {
    const offset = Math.trunc(index) || 0;
    const position = offset < 0 ? this.length + offset : offset;
    return position >= 0 && position < this.length ? this[position] : undefined;
  });
  define(Array.prototype, "findLast", function (predicate, thisArg) {
    if (typeof predicate !== "function") throw new TypeError("Expected a predicate");
    for (let i = this.length - 1; i >= 0; i--) {
      const item = this[i];
      if (predicate.call(thisArg, item, i, this)) return item;
    }
  });
  define(Array.prototype, "findLastIndex", function (predicate, thisArg) {
    for (let index = this.length - 1; index >= 0; index--) {
      if (predicate.call(thisArg, this[index], index, this)) return index;
    }
    return -1;
  });
}
installWebViewFallbacks();

const $ = (id) => document.getElementById(id);
const state = { host: "", hosts: [], catalog: null, path: "", filter: "all",
  load: 0, directoryLoad: 0, directory: null, nextKind: null, busy: false, current: null,
  favorites: null, favoriteLoad: 0, favoriteBusy: false };
const kindName = { codex: "Codex", claude: "Claude Code", agy: "AGY", shell: uiText("终端") };
const usageCommands = new Map([["codex", "status"], ["claude", "usage"], ["agy", "usage"]]);
const uiDate = () => new Intl.DateTimeFormat(uiLanguage.locale, {month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit"});
let date = uiDate();
const encoder = new TextEncoder();
const clientParams = new URLSearchParams(location.search);
const displayClient = ["ios", "android", "mac", "windows"].find(name => clientParams.get(name) === "1") || null;
const nativeClient = Boolean(displayClient) || clientParams.get("nativeBrand") === "1";
if (nativeClient) {
  const viewport = document.querySelector('meta[name="viewport"]');
  viewport.content += ", maximum-scale=1, user-scalable=no";
  document.documentElement.classList.add("native-workspace");
  if (displayClient === "mac" || displayClient === "windows") {
    document.documentElement.classList.add("desktop-workspace");
  }
}
const connectionLabel = (clientParams.get("label") || "").slice(0, 160);
const hostLabel = (host) => host === "local" ? connectionLabel || uiText("当前 SSH 主机") : host;
// The native client identifies this host connection; session tabs are shared across hosts by it.
const nativeHostKey = clientParams.get("hostKey") || (nativeClient ? connectionLabel || "host" : "");
const mobileWorkspace = matchMedia("(max-width: 740px)");
// Compact views are local to the window. Resizing must not change other hosts' saved layouts.
const compactWindows = displayClient === "windows" ? {
  project: matchMedia("(min-width: 741px) and (max-width: 940px)"),
  info: matchMedia("(max-height: 460px)"),
} : {};
const compactOverrides = {};
const singleWindowsBar = displayClient === "windows" ? matchMedia("(min-width: 560px) and (max-width: 740px)") : null;
let workspaceLayout = stored("bridge-layout", {});
let focusLayout = false;
let applyingSharedLayout = false;
let filesOpenShared = false;
let sharedLayoutAvailable = false;
const sizesBetween = (min, max) => Array.from({length: max - min + 1}, (_, i) => min + i);
const messageSizes = sizesBetween(12, 26);
const listSizes = sizesBetween(12, 24);
const defaultErrorNoticeSeconds = 5;
const defaultBaseFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
const displayChoices = {
  base: listSizes,
  chat: messageSizes, composer: messageSizes, preview: messageSizes,
  "chat-width": [720, 960, 1200, 1440, 1680, 1920, 0],
  "sidebar-width": [248, 280, 320, 376, 420, 480, 560, 640, 720],
  "table-column": [72, 88, 112, 144, 180, 220, 280],
  terminal: sizesBetween(10, 24), sessions: listSizes, files: listSizes, pdf: [75, 90, 100, 110, 125, 150, 175, 200],
  "error-notice": [2, 3, 8, 10, 15, 30],
};
let displaySizes = stored("bridge-display-settings", {});
let displayRevision = 0;
let displaySave = Promise.resolve();
let terminal, fit, socket, messageTimer, resizeFrame;
const terminalLaunches = new Map();
const openSessions = new Map();
let activeView = newSessionView();
let historyUIReady = false;
let composingMessage = false;
const agyNoticeDismissed = new Set();
let shiftLatched = false, shiftHeld = null;
let searchTimer, searchRequest, searchResults;
let renameTarget;
let goalTarget;
let draftLines = stored("bridge-draft-lines", Number($("input-lines").value));
// Width menus are shortcuts. A pixel value from dragging must survive every settings round trip.
const widthRanges = {"sidebar-width": [248, 4096], "chat-width": [300, 16384]};
function validDisplaySize(module, choices, size) {
  const range = widthRanges[module];
  return choices.includes(size) || Boolean(range && Number.isInteger(size) && size >= range[0] && size <= range[1]);
}

const initialNativeDisplaySettings = (() => {
  try {
    const value = JSON.parse(clientParams.get("displaySettings") || "null");
    return value && typeof value === "object" ? value : null;
  } catch { return null; }
})();
// Keep independently saved defaults separate from live changes broadcast to other tabs.
let pinnedSizes = {};
let receivedDisplay = false;
function readSizeDefaults(payload) {
  if (!payload?.sizeDefaults || typeof payload.sizeDefaults !== "object") return;
  pinnedSizes = Object.fromEntries(Object.entries(displayChoices)
    .filter(([key, choices]) => payload.sizeDefaults[key] === null ||
      validDisplaySize(key, choices, payload.sizeDefaults[key]))
    .map(([key]) => [key, payload.sizeDefaults[key]]));
}
readSizeDefaults(initialNativeDisplaySettings);
if (initialNativeDisplaySettings?.sizes && typeof initialNativeDisplaySettings.sizes === "object") {
  displaySizes = {};
  for (const [module, choices] of Object.entries(displayChoices)) {
    const size = Object.hasOwn(pinnedSizes, module) ? pinnedSizes[module] : initialNativeDisplaySettings.sizes[module];
    if (validDisplaySize(module, choices, size)) displaySizes[module] = size;
  }
}
if (Number.isInteger(initialNativeDisplaySettings?.draftLines) &&
    Array.from($("input-lines").options).some((option) => Number(option.value) === initialNativeDisplaySettings.draftLines)) {
  draftLines = initialNativeDisplaySettings.draftLines;
}
if (typeof displayClient === "string" && (displayClient === "mac" || displayClient === "windows") && initialNativeDisplaySettings?.layout &&
    typeof initialNativeDisplaySettings.layout === "object") sharedLayoutAvailable = true;
const hostChoices = [];
{
  let values = [];
  try { values = JSON.parse(clientParams.get("hostChoices") || "[]"); } catch {}
  const seen = new Set();
  for (const value of Array.isArray(values) ? values : []) {
    const key = typeof value === "string" ? value : value?.key;
    const label = typeof value === "string" ? value : value?.label || value?.name || key;
    if (typeof key !== "string" || !key || seen.has(key)) continue;
    seen.add(key);
    hostChoices.push({key, label: typeof label === "string" && label ? label : key});
  }
}
let fileDefaultHost = typeof initialNativeDisplaySettings?.fileHost === "string" ? initialNativeDisplaySettings.fileHost : "";
let pinnedTabs = [];
const agentKinds = ["codex", "claude", "agy"];
let hiddenAgents = [];
let serverClockOffset = 0;
let foreignTabs = [];
let lastTabReport = "";
const foreignTabNodes = new Map();
let pinSave = Promise.resolve();

function element(tag, css, text) {
  const node = document.createElement(tag);
  if (css) node.className = css;
  if (text != null) node.textContent = text;
  return node;
}

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const node = document.createElementNS(ns, "svg");
  node.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", "#i-" + name);
  node.append(use);
  return node;
}

function button(text, css, callback, glyph) {
  const node = element("button", css);
  node.type = "button";
  if (glyph) node.append(icon(glyph));
  node.append(document.createTextNode(text));
  node.addEventListener("click", callback);
  return node;
}

async function copyPlainText(text, container = document.body) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const active = document.activeElement;
    const field = element("textarea", "path-copy-buffer");
    field.readOnly = true;
    field.value = text;
    container.append(field);
    field.focus({preventScroll: true});
    field.select();
    try { return document.execCommand("copy"); }
    catch { return false; }
    finally {
      field.remove();
      active?.focus({preventScroll: true});
    }
  }
}

function stored(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}

function remember(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}

// A system change selects the other palette without overwriting either preference.
function initWorkspaceTheme(initial) {
  const key = "bridge-theme";
  const defaults = {light: "classic", dark: "vscode"};
  const media = matchMedia("(prefers-color-scheme: dark)");
  const modes = Array.from($("theme-mode").querySelectorAll("button"));
  const colors = Array.from($("theme-accent").querySelectorAll("button"));
  // Keep the original "shade" key for existing dark-mode preferences.
  const backgrounds = [
    {mode: "light", key: "lightShade", fallback: "soft"},
    {mode: "dark", key: "shade", fallback: "ash"},
  ].map(group => ({...group, buttons: Array.from($(group.mode + "-shade")?.querySelectorAll("button") || [])}));
  const validColor = color => colors.some(button => button.dataset.accent === color);
  let settings;
  function scheme() {
    if (settings.mode !== "system") return settings.mode;
    return (window.workspaceNative?.systemDark?.() ?? media.matches) ? "dark" : "light";
  }
  function renderTheme() {
    const mode = scheme(), accent = settings[mode];
    const root = document.documentElement;
    const shade = mode === "light" ? settings.lightShade : settings.shade;
    const changed = root.dataset.scheme !== mode || (mode === "dark" && root.dataset.shade !== shade);
    if (shade) root.dataset.shade = shade;
    else delete root.dataset.shade;
    root.dataset.scheme = mode;
    if (changed) setTerminalScheme(mode);
    for (const group of backgrounds) {
      const panel = $(group.mode + "-options");
      if (panel) panel.hidden = mode !== group.mode;
      const selected = settings[group.key] || group.fallback;
      for (const b of group.buttons) b.setAttribute("aria-pressed", String(b.value === selected));
    }
    root.dataset.accent = accent;
    for (const button of modes) button.setAttribute("aria-pressed", String(button.value === settings.mode));
    for (const button of colors) button.setAttribute("aria-pressed", String(button.dataset.accent === accent));
    $("theme-accent-label").textContent = uiText(settings.mode === "system"
      ? (mode === "dark" ? "深色主题色" : "浅色主题色") : "主题色");
    $("theme-reset").disabled = accent === defaults[mode];
  }
  function apply(value) {
    settings = {
      mode: modes.some(button => button.value === value?.mode) ? value.mode : "light",
      light: validColor(value?.light) ? value.light : defaults.light,
      dark: validColor(value?.dark) ? value.dark : defaults.dark,
    };
    for (const {key, buttons} of backgrounds) {
      if (buttons.some(b => b.value === value?.[key])) settings[key] = value[key];
    }
    renderTheme();
  }
  function choose(field, value) {
    if (settings[field] === value) return;
    settings[field] = value;
    renderTheme();
    remember(key, settings);
    sendNativeDisplaySettings();
  }
  for (const {key, buttons} of backgrounds) {
    for (const b of buttons) b.addEventListener("click", () => choose(key, b.value));
  }
  for (const button of modes) button.addEventListener("click", () => choose("mode", button.value));
  for (const button of colors) button.addEventListener("click", () => choose(scheme(), button.dataset.accent));
  $("theme-reset").addEventListener("click", () => choose(scheme(), defaults[scheme()]));
  media.addEventListener("change", () => { if (settings.mode === "system") renderTheme(); });
  window.addEventListener("storage", event => {
    if (event.key === key && !nativeDisplayBridge()) apply(stored(key, null));
  });
  apply(initial ?? stored(key, null));
  return {get settings() { return settings; }, render: renderTheme, receive(value) {
    if (value && JSON.stringify(settings) !== JSON.stringify(value)) {
      apply(value);
      remember(key, settings);
    }
  }};
}

const workspaceTheme = initWorkspaceTheme(initialNativeDisplaySettings?.theme);

function nativeDisplayBridge() {
  const mac = window.webkit?.messageHandlers?.workspaceDisplaySettings;
  if (mac) return (message) => mac.postMessage(message);
  const android = window.workspaceNative?.displaySettings;
  if (typeof android === "function") return (message) => window.workspaceNative.displaySettings(message);
  return null;
}

function sendNativeDisplaySettings({seedLayout = false} = {}) {
  const send = nativeDisplayBridge();
  if (!send) return;
  const message = {action: "set", sizes: displaySizes, draftLines, fileHost: fileDefaultHost, hiddenAgents, theme: workspaceTheme.settings};
  if (typeof pinnedSizes !== "undefined" && Object.keys(pinnedSizes).length) message.sizeDefaults = pinnedSizes;
  if (typeof displayClient !== "undefined" && (displayClient === "mac" || displayClient === "windows")) {
    message.layout = workspaceLayout;
    message.focusLayout = focusLayout;
    message.filesOpen = typeof FileBrowser !== "undefined" && FileBrowser.opened();
    if (seedLayout) message.seedLayout = true;
  }
  send(JSON.stringify(message));
}

function syncMacLayout() {
  if (typeof displayClient !== "undefined" && (displayClient === "mac" || displayClient === "windows") && !applyingSharedLayout) {
    sendNativeDisplaySettings();
  }
}

function requestNativeDisplaySettings() {
  const send = nativeDisplayBridge();
  if (send) send(JSON.stringify({action: "request"}));
}

async function api(path, { data, host, params = {}, signal } = {}) {
  const query = new URLSearchParams(params);
  if (host) query.set("host", host);
  const search = query.toString();
  const upload = data instanceof FormData;
  const response = await fetch(path + (search ? "?" + search : ""), data === undefined ? {signal} : {
    method: "POST", signal, headers: upload ? undefined : {"Content-Type": "application/json"},
    body: upload ? data : JSON.stringify(data),
  });
  if (!response.ok) {
    const message = await response.text();
    if (response.status === 401 && path !== "/api/login") {
      Conversation.cache.clear();
      if (nativeClient) throw Object.assign(new Error(uiText("连接授权已过期，请在 App 中重新连接。")), {status: 401});
      loginView();
    }
    throw Object.assign(new Error(uiError(message) || uiText("请求失败")), {status: response.status, rawMessage: message});
  }
  return response.json();
}

function notice(message, error = false) {
  clearTimeout(messageTimer);
  const node = $("notice");
  node.textContent = message;
  node.classList.toggle("is-error", error);
  node.hidden = false;
  const duration = error ? (displaySizes["error-notice"] ?? defaultErrorNoticeSeconds) * 1000 : 3600;
  messageTimer = setTimeout(() => { node.hidden = true; }, duration);
}

function loginView() {
  Conversation.cache.clear();
  FileBrowser.close(false);
  FileBrowser.context = null;
  closeTerminal(false);
  terminalLaunches.clear();
  state.favorites = null;
  state.favoriteLoad++;
  $("workspace").hidden = true;
  $("login-view").hidden = false;
  if (nativeClient) {
    for (const field of $("login-form").querySelectorAll('label[for="access-key"], #access-key, button[type="submit"]')) {
      field.hidden = true;
    }
    $("login-error").textContent = uiText("连接授权已过期，请在 App 中重新连接。");
  }
}

async function workspace(inventory = null) {
  $("login-view").hidden = true;
  $("workspace").hidden = false;
  restoreDisplaySizes();
  try {
    void loadFavorites();
    if (!inventory?.hosts) inventory = await api("/api/hosts");
    state.hosts = inventory.hosts;
    const requestedPath = nativeClient ? clientParams.get("path") : null;
    const project = requestedPath === "" || requestedPath?.startsWith("/")
      ? {path: requestedPath, descendants: clientParams.get("descendants") !== "0"} : null;
    const opening = selectHost(inventory.local, project, false);
    const load = state.load;
    const directory = state.path;
    await Promise.all([opening, loadPinnedTabs()]);
    const savedTerminal = stored("bridge-terminal", null);
    if (load === state.load && directory === state.path) {
      state.restoringPins = true;
      try {
        restorePinnedTabs(displayClient === "mac" ? clientParams.get("lastTab") : null);
      } finally {
        state.restoringPins = false;
        reportTabs();
      }
    }
    if (load === state.load && directory === state.path && savedTerminal?.host === state.host
        && state.catalog?.live.some((s) => s.token === savedTerminal.token)) {
      openTerminal(state.catalog.live.find((s) => s.token === savedTerminal.token), savedTerminal.host);
    }
    if (typeof displayClient === "string" && (displayClient === "mac" || displayClient === "windows")) {
      applyWorkspaceLayout();
      if (filesOpenShared && !FileBrowser.opened()) FileBrowser.open();
    }
  } catch (error) { notice(error.message, true); }
}

async function selectHost(host, project = null, persist = true) {
  $("descendants").checked = project?.descendants ?? stored("bridge-descendants-" + host, true);
  if (project && host === state.host && state.catalog) {
    setPath(project.path, persist);
    return;
  }
  state.host = host;
  state.catalog = null;
  setPath(project?.path ?? stored("bridge-path-" + host, ""), persist);
  searchInputs();
  await loadCatalog();
}

function saveWorkspaceLocation() {
  if (!state.host) return;
  remember("bridge-path-" + state.host, state.path);
  remember("bridge-descendants-" + state.host, $("descendants").checked);
  if (displayClient === "mac" || displayClient === "windows") {
    window.webkit?.messageHandlers?.workspaceLocation?.postMessage({
      ...window.workspaceLocation(), descendants: $("descendants").checked ? "1" : "0",
    });
  }
}

function setPath(path, persist = true) {
  state.path = path;
  // Startup, reconnect and temporary parent lookup must not overwrite a user choice.
  if (persist) saveWorkspaceLocation();
  $("folder-label").textContent = path || uiText("全部目录");
  $("browse").title = path || uiText("选择工作目录");
  $("clear-path").hidden = !path;
  $("descendants").disabled = !path;
  renderFavorites();
  render();
  if (FileBrowser.opened()) FileBrowser.sync();
}

function currentFavorite() {
  return state.favorites?.find((item) => item.host === state.host && item.path === state.path);
}

async function loadFavorites() {
  if (state.favoriteBusy) return;
  const request = ++state.favoriteLoad;
  try {
    const {favorites} = await api("/api/favorites");
    if (request !== state.favoriteLoad) return;
    if (JSON.stringify(favorites) !== JSON.stringify(state.favorites)) {
      state.favorites = favorites;
      renderFavorites();
    }
  } catch (error) {
    if (request === state.favoriteLoad && !state.favorites) {
      $("favorites-list").replaceChildren(element("p", "favorite-empty", uiText("收藏加载失败，下次刷新时重试。")));
    }
  }
}

function renderFavorites() {
  const toggle = $("favorite-current");
  const selected = Boolean(currentFavorite());
  const label = selected ? uiText("取消收藏当前项目") : uiText("收藏当前项目");
  toggle.setAttribute("aria-label", label);
  toggle.setAttribute("aria-pressed", selected);
  toggle.title = label;
  toggle.disabled = !state.path || !state.favorites || state.favoriteBusy;
  if (!state.favorites) return;
  const entries = state.favorites.map((item) => {
    const name = item.path.split("/").pop() || "/";
    const row = element("div", "favorite-row");
    row.classList.toggle("selected", item.host === state.host && item.path === state.path);
    row.title = hostLabel(item.host) + " · " + item.path;
    const show = button("", "favorite-open", () => openFavorite(item));
    show.setAttribute("aria-label", uiText("打开收藏 ") + name + " · " + hostLabel(item.host));
    show.append(element("span", "favorite-name", name), element("span", "favorite-host", hostLabel(item.host)));
    const remove = button("", "icon-button bare favorite-remove", () => removeFavorite(item), "close");
    remove.setAttribute("aria-label", uiText("删除收藏 ") + name + " · " + hostLabel(item.host));
    remove.title = uiText("删除收藏");
    remove.disabled = state.favoriteBusy;
    row.append(show, remove);
    return row;
  });
  $("favorites-list").replaceChildren(...(entries.length ? entries : [
    element("p", "favorite-empty", uiText("选好目录后，点星标收藏。")),
  ]));
}

async function openFavorite(item) {
  if (mobileWorkspace.matches) showSessionList();
  else if (state.current) await leaveCurrent(true);
  if (!state.hosts.includes(item.host)) return;
  $("search").value = "";
  updateFilter("all");
  selectHost(item.host, item);
}

async function saveFavorite(data, success) {
  if (state.favoriteBusy) return;
  state.favoriteBusy = true;
  state.favoriteLoad++;
  renderFavorites();
  try {
    const {favorites} = await api("/api/favorites", {data});
    state.favorites = favorites;
    notice(success);
  } catch (error) { notice(error.message, true); }
  finally {
    state.favoriteBusy = false;
    renderFavorites();
  }
}

function removeFavorite(item) {
  saveFavorite({action: "remove", id: item.id}, uiText("已删除收藏"));
}

function toggleFavorite() {
  const item = currentFavorite();
  if (item) removeFavorite(item);
  else if (state.path) saveFavorite({
    action: "add", host: state.host, path: state.path, descendants: $("descendants").checked,
  }, uiText("已收藏项目"));
}

function catalogMessage(message) {
  $("session-list").replaceChildren(element("p", "list-message", message));
  $("count").textContent = "";
}

async function loadCatalog(refresh = false, quiet = false) {
  const request = ++state.load;
  const host = state.host;
  if (!quiet && !state.catalog) catalogMessage(uiText("正在读取 ") + host + uiText(" 的会话…"));
  if (!quiet) $("refresh").disabled = true;
  try {
    const catalog = await api("/api/catalog", {host, params: refresh ? {refresh: "1"} : {}});
    if (request !== state.load) return;
    state.catalog = catalog;
    const current = state.current;
    if (current?.host === host && (current.id || current.kind === "shell")) {
      const matchesCurrent = (item) => sameSession(current, {...item, host, token: item.token || item.live});
      const row = catalog.sessions.find(matchesCurrent) || catalog.live.find(matchesCurrent);
      if (row?.title) {
        current.title = row.title;
        updateSessionHeading();
      }
      if (row && current.token && (row.token || row.live) === current.token) {
        current.stale_warning = Boolean(row.stale_warning);
      }
    }
    const restore = quiet && captureSessionPosition();
    render();
    if (restore) restore();
    if (catalog.refreshing) setTimeout(() => {
      if (request === state.load && state.host === host && !$("workspace").hidden) loadCatalog(false, true);
    }, 850);
  } catch (error) {
    if (request === state.load && !quiet) {
      catalogMessage(error.message + uiText("\n可切换主机或刷新重试。"));
    }
  } finally {
    if (request === state.load) $("refresh").disabled = false;
  }
}

function inDirectory(cwd) {
  if (!state.path) return true;
  return cwd === state.path || ($("descendants").checked &&
    typeof cwd === "string" && cwd.startsWith(state.path === "/" ? "/" : state.path + "/"));
}

const sessionRowKeys = new WeakMap();

// A background refresh can prepend sessions or move the active one to the
// top. Keep the visible group in place, ignoring a single reordered card.
function captureSessionPosition() {
  const scroll = $("session-scroll");
  if (!scroll.clientHeight || scroll.scrollTop <= $("sidebar-project-controls").offsetHeight + 1) return;
  const list = $("session-list");
  const edge = $("list-controls").getBoundingClientRect().bottom;
  const bottom = scroll.getBoundingClientRect().bottom;
  const positions = new Map();
  for (const card of list.children) {
    const rect = card.getBoundingClientRect();
    if (rect.top >= bottom) break;
    if (rect.bottom > edge && sessionRowKeys.has(card)) positions.set(sessionRowKeys.get(card), rect.top);
  }
  return () => {
    const shifts = [];
    for (const card of list.children) {
      const top = positions.get(sessionRowKeys.get(card));
      if (top !== undefined) shifts.push(card.getBoundingClientRect().top - top);
    }
    if (!shifts.length) return;
    shifts.sort((a, b) => a - b);
    const shift = Math.round(shifts[Math.floor(shifts.length / 2)]);
    if (shift) scroll.scrollTop += shift;
  };
}

function sessionCard(session) {
  const live = session.token || session.live;
  const title = session.title || (session.id ? session.id : uiText("正在运行的会话"));
  const card = element("article", "session");
  sessionRowKeys.set(card, session.kind + ":" + (session.id || live));
  if (state.current?.host === state.host && (
    (live && live === state.current.token) || (session.id && session.id === state.current.id)
  )) card.classList.add("active");
  const opened = [...openSessions.keys()].find((item) => sameSession(item, {...session, host: state.host, token: live}));
  const view = openSessions.get(opened);
  const connected = opened?.attached && view.socket?.readyState === WebSocket.OPEN;
  const attached = opened === state.current && connected;
  const switchable = mobileListVisible() && connected && !attached;
  const opening = Boolean(opened?.opening || view?.connectScheduled || view?.retryTimer || view?.socket?.readyState === WebSocket.CONNECTING);
  const blocked = opened === state.current && opened?.attached ? activeView.nativeLocked : session.blocked;
  const action = opening ? uiText("连接中…") : switchable ? uiText("切换") : attached ? uiText("断开") : view?.online ? uiText("切换") :
    live ? uiText("连接") : session.background || session.daemon_available ? uiText("连接后台") : uiText("恢复");
  const hit = stateSearchHits()?.get(session.id);
  const shell = session.kind === "shell";
  const select = button("", "session-top",
    () => openTerminal({...session, token: live}, state.host, shell, hit?.anchor));
  select.setAttribute("aria-label", (shell ? uiText("打开终端 ") : uiText("查看对话 ")) + title);
  const context = element("span", "session-context");
  context.append(element("span", "kind " + session.kind, kindName[session.kind]));
  const status = blocked ? uiText("会话占用") : attached || opened?.attached || opening ? view.status :
    live || session.background ? uiText("终端运行中") : session.daemon_available ? uiText("可连接后台") : session.archived ? uiText("已归档") :
    session.updated ? date.format(session.updated * 1000) : "";
  const badge = element("span", blocked ? "blocked-badge" : live || session.background ? "live-badge" : "", status);
  if (!blocked && opened && (opened.attached || opening)) badge.dataset.connection = sessionConnection(opened, view);
  context.append(badge);
  const titleLine = element("span", "session-title", title);
  titleLine.title = [title, session.cwd, session.last_input?.slice(0,160)].filter(Boolean).join("\n");
  const path = element("span", "session-path", session.cwd || "");
  path.title = session.cwd || "";
  select.append(context, titleLine, path);
  const previewText = hit?.text || session.last_input;
  if (previewText && previewText !== title && !previewText.startsWith("<send_user_message_question_reply>")) {
    const preview = element("span", "session-path session-preview", previewText);
    if (hit) preview.classList.add("search-hit");
    preview.title = previewText;
    select.append(preview);
  }
  const actions = element("div", "session-actions");
  const connectButton = button(action, "secondary", () => {
    if (switchable || opening) activateSession(opened);
    else if (attached) leaveCurrent();
    else primarySession(session);
  });
  connectButton.disabled = opening && opened === state.current;
  actions.append(connectButton);
  if (session.id && session.kind !== "agy") {
    actions.append(button("Fork", "quiet", () => start(session.kind, "fork", session), "fork"));
  }
  if (session.parent) {
    const parent = button(uiText("父会话"), "quiet", () => {
      $("search").value = session.parent;
      $("filters").querySelector('[data-filter="all"]').click();
      setPath("", false);
    });
    parent.prepend(icon("parent"));
    parent.title = uiText("父会话") + " · " + session.parent;
    actions.append(parent);
  }
  if (sessionRenameTarget(session, state.host)) {
    const rename = button(uiText("重命名"), "quiet", () => showSessionRename(session, state.host), "edit");
    rename.setAttribute("aria-label", (shell ? uiText("重命名终端 ") : uiText("重命名会话 ")) + title);
    actions.append(rename);
  }
  if (session.id || (shell && session.managed && live)) {
    const label = shell ? uiText("删除终端") : uiText("删除会话");
    const remove = button(uiText("删除"), "quiet delete-session", () => SessionTrash.confirm(session, state.host), "trash");
    remove.setAttribute("aria-label", label + " " + title);
    remove.title = label;
    actions.append(remove);
  }
  for (const action of actions.querySelectorAll("button:not(.secondary)")) {
    const label = action.textContent;
    if (!action.title) action.title = label;
    if (!action.hasAttribute("aria-label")) action.setAttribute("aria-label", label);
    action.lastChild.replaceWith(element("span", "action-label", label));
  }
  card.append(select, actions);
  return card;
}

function updateSessionHeading() {
  const current = state.current;
  const title = current?.title || kindName[current?.kind] || "";
  $("terminal-title").textContent = title;
  $("terminal-title").title = title;
  const rename = $("rename-current");
  rename.hidden = !sessionRenameTarget(current, current?.host);
  rename.title = current?.kind === "shell" ? uiText("重命名终端") : uiText("重命名会话");
  rename.setAttribute("aria-label", rename.title);
}

function sessionRenameTarget(session, host) {
  if (!session) return null;
  const {kind, id, managed} = session;
  const token = session.token || session.live;
  if (kind === "shell") return managed && token ? {host, kind, token} : null;
  return id ? {host, kind, id} : null;
}

function showSessionRename(session, host) {
  const target = sessionRenameTarget(session, host);
  if (!target || $("rename-submit").disabled || $("rename-dialog").open) return;
  renameTarget = target;
  const shell = target.kind === "shell";
  $("rename-heading").textContent = shell ? uiText("重命名终端") : uiText("重命名会话");
  $("rename-label").textContent = shell ? uiText("终端名称") : uiText("会话名称");
  $("rename-error").textContent = "";
  const input = $("rename-input");
  input.value = session.title || "";
  input.setCustomValidity("");
  $("rename-dialog").showModal();
  input.select();
}

async function renameSession(event) {
  event.preventDefault();
  const target = renameTarget;
  const input = $("rename-input");
  const submit = $("rename-submit");
  const name = input.value.trim();
  if (!target || submit.disabled) return;
  const {host, kind, id, token} = target;
  if (!name) {
    input.setCustomValidity(uiText("请输入有效的名称"));
    input.reportValidity();
    return;
  }
  submit.disabled = true;
  $("rename-error").textContent = "";
  try {
    const {title} = await api("/api/session-title", {host, data: {kind, id, token, title: name}});
    const current = [...openSessions.keys()].find((item) => sameSession(item, target));
    if (current) {
      current.title = title;
      if (current === state.current) updateSessionHeading();
      renderSessionTabs();
    }
    if (state.host === host && state.catalog) {
      for (const item of [...state.catalog.sessions, ...state.catalog.live]) {
        if (sameSession({...item, host, token: item.token || item.live}, target)) item.title = title;
      }
      render();
      loadCatalog(false, true);
    }
    $("rename-dialog").close();
    notice(uiText("已重命名"));
  } catch (error) {
    $("rename-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
}

function initSessionListScroll() {
  const scroll = $("session-scroll");
  const panel = $("sidebar-project-controls");
  const controls = $("list-controls");
  const toggle = $("list-project-toggle");
  let panelHeight = 0;
  let collapsed;

  // Native scrolling moves the project panel and cards together. Never change
  // the layout or write scrollTop in response to a wheel/touch scroll.
  function sync() {
    const hidden = panelHeight > 0 && scroll.scrollTop >= panelHeight - 1;
    if (hidden === collapsed) return;
    collapsed = hidden;
    toggle.title = collapsed ? uiText("展开项目与新建区") : uiText("收起项目与新建区");
    toggle.setAttribute("aria-label", toggle.title);
    toggle.setAttribute("aria-expanded", String(!collapsed));
  }

  const sizes = new ResizeObserver(() => {
    if (!scroll.clientHeight) return;
    panelHeight = panel.offsetHeight;
    scroll.style.setProperty("--list-controls-height", controls.offsetHeight + "px");
    sync();
  });
  sizes.observe(panel);
  sizes.observe(controls);
  sizes.observe(scroll);
  scroll.addEventListener("scroll", sync, {passive: true});
  toggle.addEventListener("click", () => {
    scroll.scrollTo({top: collapsed ? 0 : panelHeight,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"});
  });
}

// Live terminals and saved sessions share one usage-time order in the sidebar.
function catalogOrder(catalog) {
  const linked = new Set(catalog.sessions.filter((s) => s.live).map((s) => s.kind + ":" + s.id));
  return [...(catalog.live || []).filter((s) => !linked.has(s.kind + ":" + s.id)), ...catalog.sessions]
    .sort((a, b) => (b.updated || 0) - (a.updated || 0));
}

function render() {
  renderSessionTabs();
  if (!state.catalog) return;
  for (const [kind, name] of Object.entries(kindName)) {
    const control = $("new-" + kind);
    const capability = state.catalog.agents?.[kind];
    control.disabled = !capability?.available;
    control.title = capability?.reason === "tmux_missing" ? uiText("目标主机未安装 tmux") : control.disabled
      ? uiText("在目标账号的命令环境中未找到 {0}", capability?.command || name)
      : kind === "shell" ? uiText("在当前目录打开 Shell") : uiText("在当前目录运行 {0}", name);
  }
  const q = $("search").value.trim().toLowerCase();
  const list = $("session-list");
  const all = catalogOrder(state.catalog);
  const hits = stateSearchHits();
  const items = all.filter((s) => (state.filter === "all" || s.kind === state.filter)
    && (hits?.has(s.id) || (inDirectory(s.resolved_cwd || s.cwd)
      && (!q || [s.title, s.cwd, s.id, s.parent, s.last_input].some((x) => x?.toLowerCase().includes(q))))));
  if (!items.length) {
    catalogMessage(uiText("当前筛选条件下没有会话。"));
    $("count").textContent = "0";
    return;
  }
  list.replaceChildren(...items.map(sessionCard));
  $("count").textContent = String(items.length);
}

function stateSearchHits() {
  return searchResults?.host === state.host && searchResults.query === $("search").value.trim()
    ? searchResults.hits : null;
}

function searchInputs() {
  clearTimeout(searchTimer);
  const query = $("search").value.trim();
  const host = state.host;
  const stamp = searchRequest = {};
  $("search-status").textContent = "";
  render();
  if (!host || query.length < 2 || query.length > 2000 || !["all", "codex"].includes(state.filter)) return;
  searchTimer = setTimeout(async () => {
    $("search-status").textContent = uiText("正在搜索当前主机的 Codex 历史…");
    try {
      const {matches} = await api("/api/search", {host, params: {q: query}});
      if (searchRequest !== stamp || $("search").value.trim() !== query || state.host !== host) return;
      searchResults = {host, query, hits: new Map(matches.map((hit) => [hit.id, hit]))};
      $("search-status").textContent = "";
      render();
    } catch (_) {
      if (searchRequest === stamp && $("search").value.trim() === query) {
        $("search-status").textContent = uiText("历史搜索暂不可用，可下拉查看列表或重试。");
      }
    }
  }, 320);
}

function primarySession(session) {
  const host = session.host || state.host;
  const token = session.token || session.live;
  const opened = [...openSessions.keys()].find((item) => sameSession(item, {...session, host, token}));
  if (opened?.attached && !session.blocked && openSessions.get(opened).socket?.readyState === WebSocket.OPEN) {
    return activateSession(opened);
  }
  if (token && !session.blocked) {
    if (opened) openSessions.get(opened).retries = 0;
    return openTerminal({...session, token}, host);
  }
  if (session.id) {
    return start(session.kind, session.kind === "claude" && session.background ? "background" : "resume", session);
  }
  if (token) return openTerminal({...session, token}, host);
  notice(uiText("此终端已退出，未找到可恢复的会话记录。"), true);
}

async function start(kind, mode, session = null, cwd = undefined, after = undefined, consultFork = false) {
  if (mode === "new" && kind !== "shell" && !cwd && !state.path) {
    showFolders(kind);
    return;
  }
  const host = session?.host || state.host;
  const launchCwd = cwd ?? (mode === "new" ? state.path : undefined);
  const key = JSON.stringify([host, kind, mode, session?.id, launchCwd, after, consultFork]);
  const resume = mode === "resume" || mode === "background";
  const pending = terminalLaunches.get(key);
  if (pending && openSessions.has(pending.view)) return activateSession(pending.view);
  const view = prepareTerminal(resume ? {...session, opening: true, launchError: undefined} : {
    kind, mode, cwd: launchCwd || session?.cwd, opening: true,
    title: mode === "fork" ? uiText("正在创建分支…") : kind === "shell" ? uiText("新建终端") : uiText("新会话"),
  }, host, false);
  if (pending) {
    pending.view = view;
    activateSession(view);
    return;
  }
  const launch = {view};
  terminalLaunches.set(key, launch);
  state.busy = true;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), mode === "fork" ? 110000 : 35000);
  let received = false;
  try {
    const request = api("/api/launch", {host, signal: controller.signal, data: {kind, mode, id: session?.id, after,
      consultMcp: kind === "codex" && ((mode === "new" && state.consultMcp) || (mode === "fork" && consultFork)),
      token: resume ? session?.token || session?.live : undefined, cwd: launchCwd}});
    try {
      activateSession(launch.view);
    } catch (error) {
      // A tab rendering error must not prevent the already-started terminal from attaching.
      console.error("Could not display the opening session", error);
    }
    const item = await request;
    received = true;
    const {view} = launch;
    if (openSessions.has(view)) {
      const previousId = view.id;
      if (view.token && view.token !== item.token) stopSocket(view);
      Object.assign(view, item, {opening: false, attached: Boolean(item.token)});
      delete view.launchError;
      delete view.terminalError;
      if (view.attached) connectInBackground(view);
      if (state.current === view) {
        updateSessionHeading();
        updateTerminalPath();
        updateConnectionControls();
        if (kind !== "shell") {
          if (previousId !== view.id) Conversation.open(view);
          else if (!view.id) Conversation.readLatest();
        }
        remember("bridge-terminal", view.attached ? view : null);
      }
      render();
    }
    if (host === state.host) loadCatalog(false, true);
  } catch (error) {
    if (received) {
      console.error("Could not update the launched session", error);
      return;
    }
    const {view} = launch;
    if (openSessions.has(view)) {
      view.opening = false;
      const message = controller.signal.aborted ? uiText("等待终端启动超时。请刷新会话列表，查看后台终端是否已创建。") : error.message;
      if (mode === "fork") {
        view.title = uiText("创建分支失败");
      }
      view.launchError = message;
      view.terminalError = message;
      showConnectionStatus(view, mode === "fork" ? uiText("分叉失败") : uiText("终端启动失败"));
      if (state.current === view) {
        updateSessionHeading();
        Conversation.render();
        notice(message, true);
        if (session && !cwd && (error.rawMessage || message).includes("原工作目录不存在")) showFolders({kind, mode, session, after});
      }
      render();
      if (controller.signal.aborted && host === state.host) loadCatalog(true, true);
    }
  } finally {
    clearTimeout(timeout);
    if (terminalLaunches.get(key) === launch) terminalLaunches.delete(key);
    state.busy = terminalLaunches.size > 0;
  }
}

let folderBase = "~";
let folderTimer;
let folderCache = new Map();
let folderMatches = [];
let folderCursor = -1;

function showFolders(next = null) {
  state.nextKind = next;
  state.directory = null;
  folderBase = state.path || "~";
  folderCache = new Map();
  $("folders").showModal();
  openDirectory(folderBase);
}

function folderJoin(parent, name) {
  return parent === "/" ? "/" + name : parent + "/" + name;
}

function folderTarget(raw) {
  if (!raw || raw === folderBase || raw === "~" || raw === "/") {
    return {parent: raw || folderBase, prefix: ""};
  }
  const slash = raw.lastIndexOf("/");
  if (slash < 0) return {parent: folderBase, prefix: raw};
  const leading = raw.slice(0, slash) || "/";
  return {
    parent: raw.startsWith("/") || raw.startsWith("~/") ? leading : folderJoin(folderBase, leading),
    prefix: raw.slice(slash + 1),
  };
}

function directoryKey(path) {
  return JSON.stringify([state.host, $("hidden-folders").checked, path]);
}

function listDirectory(path) {
  const key = directoryKey(path);
  const cache = folderCache;
  const host = state.host;
  const hidden = $("hidden-folders").checked;
  if (!cache.has(key)) {
    const data = api("/api/directories", {host, params: {path, hidden: hidden ? "1" : "0"}})
      .then((listing) => {
        cache.set(key, listing);
        cache.set(JSON.stringify([host, hidden, listing.path]), listing);
        return listing;
      }).catch((error) => { cache.delete(key); throw error; });
    cache.set(key, data);
  }
  return cache.get(key);
}

function renderDirectory(data, prefix) {
  state.directory = data;
  folderCursor = -1;
  folderMatches = data.directories.filter((name) => name.toLowerCase().startsWith(prefix.toLowerCase()));
  $("choose-directory").disabled = Boolean(prefix);
  $("up").disabled = data.parent === data.path;
  $("folder-error").textContent = "";
  const rows = folderMatches.map((name) => button(name, "folder-entry",
    () => openDirectory(folderJoin(data.path, name)), "folder"));
  const empty = prefix ? uiText("没有匹配此前缀的目录。") : uiText("此处没有子目录。");
  $("folder-entries").replaceChildren(...(rows.length ? rows : [element("p", "list-message", empty)]));
  $("folder-entries").scrollTop = 0;
}

function directoryLoading() {
  folderMatches = [];
  folderCursor = -1;
  $("choose-directory").disabled = true;
  $("up").disabled = true;
  $("folder-error").textContent = "";
  $("folder-entries").replaceChildren(element("p", "list-message", uiText("正在读取目录…")));
}

async function directoryResult(path, prefix, request, navigate) {
  try {
    const listing = await listDirectory(path);
    if (request !== state.directoryLoad || !$("folders").open) return;
    if (navigate) {
      folderBase = listing.path;
      $("path-input").value = listing.path;
    }
    renderDirectory(listing, prefix);
  } catch (error) {
    if (request !== state.directoryLoad || !$("folders").open) return;
    state.directory = null;
    $("folder-entries").replaceChildren();
    $("folder-error").textContent = error.message;
  }
}

function openDirectory(path) {
  clearTimeout(folderTimer);
  const request = ++state.directoryLoad;
  $("path-input").value = path;
  directoryLoading();
  directoryResult(path, "", request, true);
}

function filterDirectory() {
  clearTimeout(folderTimer);
  const request = ++state.directoryLoad;
  const {parent, prefix} = folderTarget($("path-input").value);
  const cached = folderCache.get(directoryKey(parent));
  if (cached && !(cached instanceof Promise)) {
    renderDirectory(cached, prefix);
    return;
  }
  directoryLoading();
  folderTimer = setTimeout(() => directoryResult(parent, prefix, request, false), 100);
}

function navigateFolderSelection() {
  const {parent, prefix} = folderTarget($("path-input").value);
  if (!prefix) {
    openDirectory(parent);
    return;
  }
  const match = folderMatches[folderCursor] || folderMatches.find((name) => name === prefix)
    || (folderMatches.length === 1 ? folderMatches[0] : null);
  openDirectory(match && state.directory ? folderJoin(state.directory.path, match) : folderJoin(parent, prefix));
}

function moveFolderHighlight(event) {
  if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || !folderMatches.length) return;
  event.preventDefault();
  const items = $("folder-entries").querySelectorAll(".folder-entry");
  items[folderCursor]?.classList.remove("highlighted");
  if (event.key === "ArrowDown") folderCursor = Math.min(folderMatches.length - 1, folderCursor + 1);
  else folderCursor = folderCursor < 0 ? folderMatches.length - 1 : Math.max(0, folderCursor - 1);
  items[folderCursor].classList.add("highlighted");
  items[folderCursor].scrollIntoView({block: "nearest"});
}

// The visible terminal follows the device. In chat, leave room for Codex's
// in-place redraws, independent of keyboard, sidebar and phone dimensions.
function fitChatTerminal(session, view) {
  if (session.kind !== "codex" || view.mode !== "chat") return false;
  if (view.terminal.cols !== 112 || view.terminal.rows !== 100) view.terminal.resize(112, 100);
  return true;
}

function dimensions() {
  // Fit the final PTY once instead of forwarding a resize for every pixel of a sidebar drag.
  if ($("width-drag")) return;
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    if (!terminal || !state.current) return;
    const {cols, rows} = terminal;
    if (!fitChatTerminal(state.current, activeView)) {
      if ($("terminal").clientWidth < 10 || $("terminal").clientHeight < 10) return;
      fit.fit();
    }
    if (socket?.readyState !== WebSocket.OPEN) return;
    if (cols === terminal.cols && rows === terminal.rows &&
        activeView.sentCols === cols && activeView.sentRows === rows) return;
    socket.send(JSON.stringify({type: "resize", cols: terminal.cols, rows: terminal.rows}));
    activeView.sentCols = terminal.cols;
    activeView.sentRows = terminal.rows;
  });
}

function terminalStatus(text, online = false) {
  Object.assign(activeView, {status: text, online});
  $("terminal-status").textContent = text;
  $("terminal-status").title = state.current?.terminalError || text;
  $("terminal-status").dataset.connection = text === uiText("自动重连中") || text === uiText("连接中") ? "connecting" :
    [uiText("重连失败"), uiText("连接授权失效"), uiText("终端启动失败"), uiText("分叉失败")].includes(text) ? "failed" : "offline";
  // The session tab already shows routine connection state.
  $("terminal-status").classList.toggle("routine", online || text === uiText("历史记录") || text === uiText("已断开"));
}

function setAttention() {
  activeView.terminalAttention = activeView.terminalTitleAttention || activeView.screenAttention;
  $("terminal-attention").hidden = !activeView.terminalAttention || !state.current?.attached ||
    !socket || !$("approval").hidden || !$("terminal-wrap").hidden;
}

function waitingForCodex(current = state.current, view = activeView) {
  return current?.kind === "codex" && current.mode === "new" && current.status_id && !view.codexPromptReady;
}

function waitingForAgy(current = state.current, view = activeView) {
  return current?.kind === "agy" && !current.id && !view.agyPromptReady;
}

function codexUpdatePrompt(lines) {
  const text = lines.slice(-24).join("\n");
  return /Update available!/i.test(text)
    && /(?:Update now \(runs|See full release notes|for installation options|\d+\.\d+\.\d+\s*(?:→|->))/i.test(text);
}

function setCodexUpdate(update) {
  if (activeView.codexUpdate === update) return;
  activeView.codexUpdate = update;
  $("codex-update").hidden = !(update && state.current?.attached);
  if (update) {
    notice(uiText("Codex 有可用更新，请在终端中处理更新。"));
    if (!activeView.nativeLocked) terminalStatus(uiText("Codex 等待更新，请在终端处理"));
  } else if (!activeView.nativeLocked && state.current?.attached) {
    terminalStatus(waitingForCodex() ? uiText("Codex 启动中") : uiText("已连接"), !waitingForCodex());
  }
  updateConnectionControls();
}

function placeMacActions(merged) {
  const workspace = $("workspace");
  if (workspace.classList.contains("merged-actions") === merged) return;
  workspace.classList.toggle("merged-actions", merged);
  const actions = workspace.querySelector(".top-actions");
  if (merged) {
    $("viewbar").querySelector(".view-tools").append(actions);
    actions.append($("focus-exit"));
  } else {
    actions.before($("focus-exit"));
    workspace.querySelector(".top").append(actions);
  }
  if (displayClient === "windows") applyWorkspaceLayout();
  else placeProjectToggle();
}

function canRefreshConversation(session) {
  return Boolean(session?.id) && session.kind !== "shell" &&
    (!session.attached || (activeView.mode === "chat" && socket?.readyState === WebSocket.OPEN));
}

function updateRefreshAction() {
  const session = state.current;
  const button = $("reconnect");
  const history = canRefreshConversation(session);
  button.hidden = !history && !session?.attached && !(session?.kind === "shell" && session.token);
  button.disabled = Boolean(session?.opening || socket?.readyState === WebSocket.CONNECTING);
  button.title = history ? uiText("刷新对话") : uiText("重新连接");
  button.setAttribute("aria-label", button.title);
}

function updateConnectionControls() {
  const current = state.current;
  if (typeof displayClient === "string" && (displayClient === "mac" || displayClient === "windows")) {
    const singleBar = singleWindowsBar?.matches && !mobileListVisible();
    placeMacActions(Boolean(current) && (!mobileWorkspace.matches || singleBar));
  }
  const shell = current?.kind === "shell";
  $("focus-enter").disabled = !current;
  const attached = Boolean(current?.attached);
  const connected = attached && socket?.readyState === WebSocket.OPEN && !activeView.firstFrameTimer;
  const ready = connected && !activeView.nativeLocked && !waitingForCodex() && !waitingForAgy()
    && !activeView.codexUpdate && !activeView.submission && !activeView.slashInFlight;
  updateRefreshAction();
  $("composer").hidden = !attached && !current?.opening;
  $("session-shortcuts").hidden = !attached;
  if (typeof Collaboration !== "undefined") Collaboration.sync(current);
  const queued = connected ? (current.kind === "codex" ? activeView.codexQueuedCount :
    current.kind === "claude" ? activeView.claudeQueuedCount : 0) : 0;
  const awaiting = attached && activeView.submission;
  const queueStatus = $("session-queue-status");
  const progress = attached && !shell ? Delivery.label(activeView) : "";
  queueStatus.hidden = !queued && !progress;
  const queueLabel = [queued ? uiText("待提交 {0} 条", queued) : "", progress].filter(Boolean).join(" · ");
  if (queueStatus.textContent !== queueLabel) queueStatus.textContent = queueLabel;
  $("end-submission-wait").hidden = !awaiting || !activeView.submission.waiting;
  const recovery = $("receipt-original");
  const original = activeView.unconfirmed || (awaiting?.waiting && awaiting.detached && awaiting.text);
  if (recovery.dataset.token !== current?.token || !original) recovery.open = false;
  recovery.dataset.token = current?.token || "";
  recovery.hidden = !attached || !original;
  if ($("receipt-text").textContent !== (original || "")) $("receipt-text").textContent = original || "";
  $("receipt-dismiss").hidden = !activeView.unconfirmed;
  $("shortcut-model").textContent = current?.kind === "codex" ? uiText("模型 / 思考强度") : uiText("模型");
  $("shortcut-model").hidden = shell;
  $("shortcut-effort").hidden = !["claude", "agy"].includes(current?.kind);
  const usage = usageCommands.get(current?.kind);
  $("shortcut-usage").hidden = !attached || !usage;
  $("shortcut-usage").title = usage ? uiText("查询用量（/{0}）", usage) : "";
  $("shortcut-fast").hidden = shell || current?.kind === "agy";
  $("shortcut-agy-fork").hidden = current?.kind !== "agy";
  $("shortcut-goal").hidden = !["codex", "claude"].includes(current?.kind);
  $("shortcut-goal").title = current?.kind === "claude" ? uiText("设置 Claude 目标") : uiText("Codex 目标");
  for (const id of ["shortcut-model", "shortcut-effort", "shortcut-usage", "shortcut-fast", "shortcut-agy-fork", "shortcut-goal"]) $(id).disabled = !ready;
  $("history-actions").hidden = shell || attached;
  $("view-terminal").disabled = !attached;
  $("resume-current").textContent = current?.opening ? uiText("终端启动中…") : current?.token ? uiText("连接终端") : uiText("恢复并继续");
  $("resume-current").disabled = Boolean(current?.opening || (!current?.id && !current?.token));
  $("fork-current").hidden = !current?.id || current.kind === "agy";
  AgentControls.toolbar();
  $("send-message").disabled = !ready || !!activeView.agentLock;
  $("send-message").textContent = shell ? uiText("运行") : uiText("发送");
  $("message").placeholder = shell ? uiText("输入 Shell 命令") :
    current?.kind === "agy" && !current.id ? uiText("发送首条消息，开始 AGY 会话") : uiText("输入消息，或输入 / 命令");
  $("message").setAttribute("aria-label", shell ? uiText("Shell 命令") : uiText("消息"));
  $("send-message").title = (displayClient === "mac" || displayClient === "windows") && current?.kind === "agy" ? uiText("发送（↵）") : "";
  $("session-lock").hidden = !attached || !activeView.nativeLocked;
  SideChat.render();
}

function setNativeLock(locked) {
  if (activeView.nativeLocked === locked) return;
  activeView.nativeLocked = locked;
  if (state.current) state.current.blocked = locked;
  terminalStatus(locked ? uiText("会话占用") : uiText("已连接"), !locked);
  if (locked && activeView.submission) {
    if (activeView.submission.committed) activeView.submission.waiting = true;
    else failSubmission(uiText("会话被占用，输入已保留。"));
  }
  updateConnectionControls();
  render();
}

function terminalScreen(term = terminal) {
  const buffer = term.buffer.active;
  const bottom = Math.min(buffer.length, buffer.baseY + term.rows);
  const lines = [];
  for (let row = buffer.baseY; row < bottom; row++) {
    lines.push(buffer.getLine(row)?.translateToString(true) || "");
  }
  // Keep cursor-relative indices but discard the unused area below the TUI.
  while (lines.length > buffer.cursorY + 1 && !lines.at(-1).trim()) lines.pop();
  return lines;
}

function terminalPromptNeedsAttention(lines) {
  // Ignore resolved requests still visible above the current CLI composer.
  const ready = lines.findLastIndex((line, index) =>
    /^\s*[›»]\s+Ask Codex to do anything\s*$/u.test(line) ||
    (/^\s*[›»❯>]\s*$/u.test(line) && /^\s*[─━]{4,}\s*$/u.test(lines[index - 1] || "")));
  if (ready >= 0) lines = lines.slice(ready + 1);
  const text = lines.join(" ");
  return /Quick safety check|Do you trust (?:this|the)|Would you like to run|Allow this (?:command|tool|action)|Enter to (?:confirm|select|submit)|Tab to amend|approval required|Do you want to (?:proceed|make this edit|execute)/i.test(text)
    // A heading can ask for input. Codex's "Reviewing approval request" is a progress line.
    || lines.some((line, index) => /^\s*[│┃║]?\s*Approval request:?\s*[│┃║]?\s*$/i.test(line)
      && !/\bReviewing\s*$/i.test(lines[index - 1] || ""));
}

function inspectScreen() {
  if (state.current?.kind === "shell") return;
  const buffer = terminal.buffer.active;
  const tail = [];
  for (let row = Math.max(0, buffer.baseY + buffer.cursorY - 11);
    row <= buffer.baseY + buffer.cursorY && row < buffer.length; row++) {
    tail.push(buffer.getLine(row)?.translateToString(true) || "");
  }
  const lines = terminalScreen();
  const footer = lines.join("\n").trimEnd().split("\n").slice(-12);
  const codexUpdateNow = state.current?.kind === "codex" && codexUpdatePrompt(lines);
  const selecting = !codexUpdateNow && AgentControls.observe(lines);
  Approval.update(codexUpdateNow || selecting ? null : readTerminalApproval(lines, state.current?.kind, terminal), lines);
  if (Approval.current && AgentControls.current) AgentControls.close();
  if (state.current?.kind === "codex") {
    const warning = footer.join(" ").replace(/\s+/g, " ");
    setNativeLock(/conversation is open in another app/i.test(warning)
      && /retry|continue here/i.test(warning));
  }
  if (state.current?.kind === "agy" && state.current.stale_warning) {
    const token = state.current.token;
    if (token && !agyNoticeDismissed.has(token)
        && /Conversation already open/i.test(lines.join(" "))) {
      agyNoticeDismissed.add(token);
      inputBytes(keys.Escape);
    }
  }
  activeView.screenAttention = Boolean(Approval.current) ||
    (!codexUpdateNow && !selecting && terminalPromptNeedsAttention([...tail, ...footer]));
  setAttention();
  if (waitingForAgy() && !activeView.terminalAttention && !activeView.nativeLocked
      && /^\s*[>❯](?:\s|$)/.test(lines[buffer.cursorY] || "")) {
    activeView.agyPromptReady = true;
    showConnectionStatus(state.current, uiText("AGY 已就绪"), true);
  }
  if (state.current?.kind === "codex") {
    setCodexUpdate(codexUpdateNow);
    const side = codexSideState(footer);
    activeView.codexSide = side;
    if (state.current.status_id) {
      const match = footer.findLast((line) =>
        /^\s*[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?:\s*[·•|]|\s*$)/i.test(line));
      if (!side && !codexUpdateNow && !activeView.nativeLocked && !activeView.codexPromptReady &&
          (match || (!activeView.terminalAttention && codexReadyPrompt(lines, buffer.cursorY)))) {
        activeView.codexPromptReady = true;
        showConnectionStatus(state.current, uiText("已连接"), true);
      }
      if (match) {
        const id = match.trimStart().slice(0, 36).toLowerCase();
        activeView.observedCodexId = side ? state.current.id : id;
        if (activeView.observedCodexId !== state.current.id && !Conversation.polling && !Conversation.navigating) {
          Conversation.readLatest();
        }
      }
    }
    if (!side && !codexUpdateNow && !activeView.nativeLocked) {
      inspectCodexSubmission(activeView, lines);
      if (activeView.submission?.stage === "pasted") Delivery.pasteEcho(activeView, lines);
    }
  } else if (state.current?.kind === "agy") inspectAgySubmission(activeView, lines);
  SideChat.observe(lines);
  Conversation.observeTerminal?.(state.current, activeView, lines);
}

function historyNeedsTerminal(session) {
  if (session.kind !== "codex" || !session.id) return true;
  if (!session.attached) return false;
  return !session.managed || !session.status_id || openSessions.get(session)?.observedCodexId !== session.id;
}

function bindTerminalTextInput(term) {
  const field = term.textarea;
  const desktop = displayClient === "mac" || displayClient === "windows";
  let composing = false;
  let compositionTimer;
  let keypressText;
  let deferredInput;
  const committedText = (event) => !composing && !event.isComposing &&
    event.inputType === "insertText" && event.data && (desktop || /[^\u0000-\u007f]/u.test(event.data));

  if (desktop) {
    // xterm 5.5 diffs the textarea on a timer. A following Enter can clear it
    // first, and overlapping 229 keydowns can replay or delete the same text.
    // Keep the preedit local and forward each committed string synchronously.
    const preview = term.element.querySelector(".composition-view");
    let lastCommit;
    term.element.addEventListener("keydown", event => {
      lastCommit = undefined;
      if (event.target === field && (event.isComposing || event.keyCode === 229 || composing)) {
        event.stopPropagation();
      }
    }, true);
    term.element.addEventListener("keypress", event => {
      if (event.target === field && (composing || event.isComposing)) event.stopPropagation();
    }, true);
    for (const type of ["compositionstart", "compositionupdate", "compositionend"]) {
      term.element.addEventListener(type, event => {
        if (event.target !== field) return;
        event.stopPropagation();
        deferredInput = undefined;
        composing = type !== "compositionend";
        if (preview) {
          preview.classList.toggle("active", composing);
          preview.textContent = composing ? event.data || "" : "";
          if (composing) Object.assign(preview.style, {
            top: field.style.top, left: field.style.left, lineHeight: field.style.lineHeight,
            fontFamily: term.options.fontFamily, fontSize: term.options.fontSize + "px",
          });
        }
        if (composing) return;
        field.value = "";
        lastCommit = event.data;
        if (lastCommit) term.input(lastCommit);
        clearTimeout(compositionTimer);
        compositionTimer = setTimeout(() => { lastCommit = undefined; }, 0);
      }, true);
    }
    term.element.addEventListener("beforeinput", event => {
      if (event.target !== field || !lastCommit || event.inputType !== "insertText" || event.data !== lastCommit) return;
      if (event.cancelable) event.preventDefault();
      event.stopPropagation();
    }, true);
    term.element.addEventListener("input", event => {
      if (event.target === field && (composing || event.isComposing || (lastCommit && lastCommit === event.data))) {
        event.stopImmediatePropagation();
      }
    }, true);
  } else {
    field.addEventListener("compositionstart", () => {
      clearTimeout(compositionTimer);
      composing = true;
    });
    field.addEventListener("compositionend", () => {
      // WebKit can dispatch the final text event after compositionend.
      compositionTimer = setTimeout(() => { composing = false; }, 0);
    });
  }
  term.onKey(({key, domEvent}) => {
    if (domEvent.type === "keypress" || desktop) keypressText = key;
  });
  for (const type of ["keydown", "keyup"]) {
    term.element.addEventListener(type, () => { keypressText = undefined; }, true);
  }
  const send = (text) => {
    if (text !== keypressText) term.input(text);
    keypressText = undefined;
  };

  // xterm 5.5 can discard text committed by an IME while a modifier is held.
  // Route the committed text before xterm's keydown and textarea diff can consume it.
  field.addEventListener("beforeinput", (event) => {
    deferredInput = undefined;
    if (!committedText(event)) return;
    if (!event.cancelable) {
      deferredInput = {text: event.data, value: field.value, start: field.selectionStart, end: field.selectionEnd};
      return;
    }
    event.preventDefault();
    send(event.data);
  });
  term.element.addEventListener("input", (event) => {
    if (event.target !== field) return;
    if (!deferredInput) {
      if (desktop && committedText(event)) {
        event.stopPropagation();
        field.value = "";
        send(event.data);
      }
      return;
    }
    const {text, value, start, end} = deferredInput;
    deferredInput = undefined;
    if (!committedText(event) || event.data !== text) return;
    field.value = value;
    field.setSelectionRange(start, end);
    event.stopPropagation();
    send(text);
  }, true);
}

function inputBytes(value, view = activeView) {
  if (view.socket?.readyState !== WebSocket.OPEN) {
    if (view === activeView) notice(uiText("终端已断开，请重新连接。"), true);
    return false;
  }
  if (view === activeView && TerminalHistory.current) TerminalHistory.dismiss(true);
  view.socket.send(typeof value === "string" ? encoder.encode(value) : value);
  return true;
}

function newSessionView() {
  return {draft: "", mode: "chat", status: uiText("历史记录"), retries: 0, terminalWrites: 0, recoveryStarted: null};
}

function sameSession(a, b) {
  return a?.host === b.host && a.kind === b.kind &&
    (Boolean(a.id && a.id === b.id) || Boolean(a.token && a.token === b.token));
}

function mobileListVisible() {
  return mobileWorkspace.matches && !$("workspace").classList.contains("show-terminal");
}

function moveSessionTab(tab, before) {
  if (tab === before) return;
  const entries = [...openSessions];
  const from = entries.findIndex(([, view]) => view.tab === tab);
  if (from < 0) return;
  const [moved] = entries.splice(from, 1);
  const target = entries.find(([, view]) => view.tab === before) || null;
  entries.splice(target ? entries.indexOf(target) : entries.length, 0, moved);
  openSessions.clear();
  for (const [session, view] of entries) openSessions.set(session, view);
  reorderPinnedSession(moved[0], target ? target[0] : null);
  renderSessionTabs();
}

function enableHorizontalWheel(strip) {
  strip.addEventListener("wheel", (event) => {
    if (event.defaultPrevented || !event.cancelable || event.ctrlKey || event.metaKey ||
        Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    const limit = strip.scrollWidth - strip.clientWidth;
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 :
      event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? strip.clientWidth : 1;
    const left = Math.max(0, Math.min(limit, strip.scrollLeft + event.deltaY * unit));
    if (limit <= 0 || left === strip.scrollLeft) return;
    event.preventDefault();
    strip.scrollLeft = left;
  }, {passive: false});
}

function footerSecondRow(available, widths, gap) {
  const total = widths.reduce((sum, width) => sum + width, 0) + gap * (widths.length - 1);
  if (widths.length < 2 || total <= available) return -1;
  // Keep the original order when possible. In a narrower pane, put the terminal keys alone.
  if (widths.length === 3 && widths[0] + widths[1] + gap > available && widths[1] > widths[2]) return 1;
  return widths.length - 1;
}

function initMacFooter() {
  const desktop = displayClient === "mac" || displayClient === "windows";
  const footer = $("footer-actions");
  const groups = Array.from(footer.children);
  if (desktop) enableHorizontalWheel(footer);
  let frame = 0;
  function arrange() {
    frame = 0;
    if (!footer.clientWidth) return;
    const visible = groups.filter(group => !group.hidden);
    // Measure the actual localized labels before wrapping whole groups.
    const gap = parseFloat(getComputedStyle(footer).columnGap) || 0;
    const width = footer.clientWidth;
    footer.classList.remove("icons-only");
    footer.classList.add("measuring");
    const full = visible.map(group => group.getBoundingClientRect().width);
    const crowded = footerSecondRow(width, full, gap) >= 0;
    footer.classList.toggle("icons-only", crowded && (full.length !== 3 || full[0] + gap + full[2] > width));
    footer.classList.remove("measuring");
    positionActionPanel();
    if (!desktop) return;
    const widths = visible.map(group => group.getBoundingClientRect().width);
    const index = footerSecondRow(width, widths, gap);
    const second = visible[index];
    if (footer.querySelector(".second-row") === (second || null)) return;
    const follow = Conversation.nearBottom();
    for (const group of groups) group.classList.toggle("second-row", group === second);
    footer.classList.toggle("two-rows", Boolean(second));
    footer.scrollLeft = 0;
    if (follow) $("chat-scroll").scrollTop = $("chat-scroll").scrollHeight;
    Conversation.syncScroll();
  }
  // Widths also change with language, agent, attachment state and queue feedback.
  const observer = new ResizeObserver(() => {
    if (!frame) frame = requestAnimationFrame(arrange);
  });
  observer.observe(footer);
  for (const group of groups) observer.observe(group);
  for (const button of footer.querySelectorAll("button")) observer.observe(button);
}

function initSessionTabControls() {
  const tabs = $("session-tabs");
  enableHorizontalWheel(tabs);
  let scrollTimer;
  tabs.addEventListener("scroll", () => {
    // A user who scrolled elsewhere while waiting for a remote host wins.
    if (pendingPin && tabs.scrollLeft !== pendingPin.scrollLeft) pendingPin = null;
    tabs.classList.add("scrolling");
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => tabs.classList.remove("scrolling"), 700);
  }, {passive: true});
  let sessionTabDrag = null;
  let ignoreClick = false;
  const isPinnedTab = (tab) => tab?.querySelector?.(".session-tab-pin")?.getAttribute("aria-pressed") === "true";
  const beforeAt = (x, dragged) => {
    const pinned = isPinnedTab(dragged);
    return Array.from(tabs.children).find((tab) => {
      if (tab === dragged || tab.classList.contains("remote") || isPinnedTab(tab) !== pinned) return false;
      const bounds = tab.getBoundingClientRect();
      return x < (bounds.left + bounds.right) / 2;
    });
  };
  const paint = () => {
    const drag = sessionTabDrag;
    if (!drag?.moving) return;
    const rect = tabs.getBoundingClientRect();
    if (drag.x < rect.left + 28) tabs.scrollLeft -= 12;
    else if (drag.x > rect.right - 28) tabs.scrollLeft += 12;
    const pinned = isPinnedTab(drag.tab);
    const others = Array.from(tabs.children).filter((tab) => tab !== drag.tab && !tab.classList.contains("remote") &&
      isPinnedTab(tab) === pinned);
    const before = beforeAt(drag.x, drag.tab);
    const marker = before || others.at(-1);
    const side = before ? "drop-before" : "drop-after";
    if (drag.marker !== marker || drag.side !== side) {
      drag.marker?.classList.remove(drag.side);
      marker?.classList.add(side);
      Object.assign(drag, {marker, side});
    }
    drag.frame = requestAnimationFrame(paint);
  };
  const finish = (event, drop) => {
    const drag = sessionTabDrag;
    if (!drag || (event.pointerId != null && event.pointerId !== drag.pointer)) return;
    sessionTabDrag = null;
    if (!drag.moving) return;
    cancelAnimationFrame(drag.frame);
    drag.tab.classList.remove("tab-dragging");
    drag.marker?.classList.remove(drag.side);
    if (tabs.hasPointerCapture(drag.pointer)) tabs.releasePointerCapture(drag.pointer);
    if (drop) {
      const bounds = tabs.getBoundingClientRect();
      if (event.clientY >= bounds.top - 16 && event.clientY <= bounds.bottom + 16) {
        moveSessionTab(drag.tab, beforeAt(event.clientX, drag.tab));
      }
    }
    ignoreClick = true;
    requestAnimationFrame(() => { ignoreClick = false; });
  };
  tabs.addEventListener("pointerdown", (event) => {
    const label = event.target.closest(".session-tab-label");
    if (!label || label.closest(".session-tab.remote") || !event.isPrimary || event.button !== 0 ||
        (event.pointerType === "touch" && !event.target.closest(".session-tab-grip"))) return;
    sessionTabDrag = {tab: label.parentElement, pointer: event.pointerId, x: event.clientX, start: event.clientX};
  });
  tabs.addEventListener("pointermove", (event) => {
    const drag = sessionTabDrag;
    if (!drag || drag.pointer !== event.pointerId) return;
    drag.x = event.clientX;
    if (!drag.moving && Math.abs(drag.start - drag.x) >= 6) {
      drag.moving = true;
      tabs.setPointerCapture(event.pointerId);
      drag.tab.classList.add("tab-dragging");
      paint();
    }
    if (drag.moving) event.preventDefault();
  });
  tabs.addEventListener("pointerup", (event) => finish(event, true));
  tabs.addEventListener("pointercancel", (event) => finish(event, false));
  tabs.addEventListener("lostpointercapture", (event) => finish(event, false));
  tabs.addEventListener("click", (event) => {
    if (!ignoreClick || !event.detail) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  tabs.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && sessionTabDrag) {
      finish(event, false);
      event.preventDefault();
      return;
    }
    const label = event.target.closest(".session-tab-label");
    if (!label || label.closest(".session-tab.remote") || !event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    const tab = label.parentElement;
    const right = event.key === "ArrowRight";
    let neighbor = right ? tab.nextElementSibling : tab.previousElementSibling;
    while (neighbor?.classList.contains("remote")) {
      neighbor = right ? neighbor.nextElementSibling : neighbor.previousElementSibling;
    }
    if (!neighbor) return;
    event.preventDefault();
    moveSessionTab(tab, right ? neighbor.nextElementSibling : neighbor);
    label.scrollIntoView({block: "nearest", inline: "nearest"});
  });
}

function sessionTabKey(session) {
  return [session.kind || "", session.id || "", session.token || session.live || ""].join("|");
}

function pinMatchesSession(pin, session) {
  if (!pin || !session || pin.kind !== session.kind) return false;
  const token = session.token || session.live || null;
  return Boolean((pin.id && session.id && pin.id === session.id) || (pin.token && token && pin.token === token));
}

function sessionPin(session) {
  return pinnedTabs.find((pin) => pinMatchesSession(pin, session)) || null;
}

// Pinned tabs sort by pinnedAt across hosts; reuse their timestamp slots so local
// drag order persists without moving pinned tabs on other connected hosts.
function reorderPinnedSession(session, beforeSession) {
  const moved = sessionPin(session);
  if (!moved || !pinnedTabs.includes(moved)) return false;
  const ordered = pinnedTabs.map((pin, index) => ({pin, index}))
    .sort((a, b) => (Number(a.pin.pinnedAt) || 0) - (Number(b.pin.pinnedAt) || 0) || a.index - b.index)
    .map(({pin}) => pin);
  const from = ordered.indexOf(moved);
  if (from < 0) return false;
  ordered.splice(from, 1);
  const beforePin = beforeSession ? sessionPin(beforeSession) : null;
  if (beforePin === moved) return false;
  const target = beforePin ? ordered.indexOf(beforePin) : -1;
  ordered.splice(target < 0 ? ordered.length : target, 0, moved);
  const slots = ordered.map((pin) => Number(pin.pinnedAt) || 0).sort((a, b) => a - b);
  let previous = 0;
  ordered.forEach((pin, index) => {
    const stamp = Math.max(slots[index], previous + 1, 1);
    pin.pinnedAt = stamp;
    previous = stamp;
  });
  pinnedTabs.splice(0, pinnedTabs.length, ...ordered);
  savePinnedTabs();
  return true;
}

function validPin(pin) {
  return Boolean(pin && ["codex", "claude", "agy", "shell"].includes(pin.kind)
    && ((typeof pin.id === "string" && pin.id) || (typeof pin.token === "string" && pin.token)));
}

// Remember the discovered session id and token so a pinned tab can be found again after restarts.
function syncPinIdentity() {
  let changed = false;
  for (const pin of pinnedTabs) {
    const session = [...openSessions.keys()].find((item) => pinMatchesSession(pin, item));
    if (!session) continue;
    const token = session.token || session.live || null;
    const title = session.title || kindName[session.kind] || "";
    if (!pin.id && session.id) { pin.id = session.id; changed = true; }
    if (token && pin.token !== token) { pin.token = token; changed = true; }
    if (title && pin.title !== title) { pin.title = title; changed = true; }
    if (session.attached && !pin.attached) { pin.attached = true; changed = true; }
  }
  if (changed) savePinnedTabs();
}

function savePinnedTabs() {
  if (!displayClient) {
    remember("bridge-pinned-tabs", pinnedTabs);
    return;
  }
  const client = displayClient;
  const tabs = pinnedTabs.map((pin) => ({...pin}));
  if (client === "windows") window.webkit?.messageHandlers?.workspacePins?.postMessage(tabs);
  pinSave = pinSave.then(async () => {
    try {
      await api("/api/pinned-tabs", {params: {client}, data: {tabs}});
    } catch (error) {
      if (client === "windows" && error.status === 400 && window.webkit?.messageHandlers?.workspacePins) return;
      notice(uiText("固定标签保存失败：") + error.message, true);
    }
  });
}

async function loadPinnedTabs() {
  if (!displayClient) {
    const saved = stored("bridge-pinned-tabs", []);
    pinnedTabs = Array.isArray(saved) ? saved.filter(validPin) : [];
    return;
  }
  try {
    const {tabs} = await api("/api/pinned-tabs", {params: {client: displayClient}});
    pinnedTabs = Array.isArray(tabs) ? tabs.filter(validPin) : [];
  } catch {
    // Servers released before Windows support reject this client ID.
    if (displayClient === "windows" && Array.isArray(window.windowsSavedPins)) {
      pinnedTabs = window.windowsSavedPins.filter(validPin);
    }
  }
}

// A remote pin is applied later, when its host reports the new state.
// Anchor only the tab clicked here, never a background host update.
let pendingPin = null;
function anchorPin(tab) {
  const strip = $("session-tabs");
  pendingPin = null;
  if (!(strip.clientWidth > 0 && strip.scrollWidth > strip.clientWidth)) return;
  const rect = tab.getBoundingClientRect();
  const left = rect.left - strip.getBoundingClientRect().left;
  pendingPin = {tab, current: state.current, left, scrollLeft: strip.scrollLeft,
    pressed: tab.querySelector(".session-tab-pin").getAttribute("aria-pressed")};
}

function restorePinPosition(strip) {
  if (!pendingPin) return;
  const {tab, current, left, pressed} = pendingPin;
  if (!strip.contains(tab) || state.current !== current) {
    pendingPin = null;
    return;
  }
  if (tab.querySelector(".session-tab-pin").getAttribute("aria-pressed") === pressed) return;
  pendingPin = null;
  const rect = tab.getBoundingClientRect();
  const target = Math.max(0, Math.min(left, strip.clientWidth - rect.width));
  const next = strip.scrollLeft + rect.left - strip.getBoundingClientRect().left - target;
  strip.scrollLeft = Math.max(0, Math.min(next, strip.scrollWidth - strip.clientWidth));
}

function togglePinnedSession(session) {
  const existing = pinnedTabs.findIndex((pin) => pinMatchesSession(pin, session));
  if (existing >= 0) pinnedTabs.splice(existing, 1);
  else pinnedTabs.push({
    kind: session.kind, id: session.id || null, token: session.token || session.live || null,
    title: session.title || kindName[session.kind] || "", cwd: session.cwd || "",
    attached: Boolean(session.attached), pinnedAt: Date.now(),
  });
  savePinnedTabs();
  renderSessionTabs();
}

// Reopen pinned sessions when the workbench starts (live terminals reattach, saved chats open history).
function restorePinnedTabs(lastTab = null) {
  const host = state.host;
  if (!host || !pinnedTabs.length || !state.catalog) return;
  const catalog = state.catalog;
  const ordered = pinnedTabs.map((pin, index) => ({pin, index}))
    .sort((a, b) => (a.pin.pinnedAt || 0) - (b.pin.pinnedAt || 0) || a.index - b.index)
    .map(({pin}) => pin);
  const stale = new Set();
  for (const pin of ordered) {
    const live = (catalog.live || []).find((item) => item.kind === pin.kind &&
      ((pin.token && item.token === pin.token) || (pin.id && item.id === pin.id)));
    const saved = (catalog.sessions || []).find((item) => item.kind === pin.kind && pin.id && item.id === pin.id);
    if (live) {
      openTerminal(live, host, pin.kind === "shell" ? true : Boolean(pin.attached));
    } else if (saved && saved.live && pin.attached) {
      openTerminal({...saved, token: saved.live}, host, true);
    } else if (saved) {
      openTerminal(saved, host, false);
    } else if (pin.id) {
      openTerminal({kind: pin.kind, id: pin.id, title: pin.title || "", cwd: pin.cwd || ""}, host, false);
    } else {
      stale.add(pin);
    }
  }
  // Keep the user's tab order, then focus the previous tab or a tab in this project.
  if (lastTab || state.path) {
    const tabs = [...openSessions.keys()].filter(s => s.host === host && sessionPin(s));
    const match = tabs.find(s => lastTab && [s.id, s.token, s.live].some(id => id && s.kind + ":" + id === lastTab));
    const target = match || (state.path && tabs.reverse().find(s => inDirectory(s.resolved_cwd || s.cwd)));
    if (target && target !== state.current) activateSession(target);
  }
  if (stale.size) {
    pinnedTabs = pinnedTabs.filter((pin) => !stale.has(pin));
    savePinnedTabs();
  }
}

function sessionConnection(session, view) {
  if (view.online) return "online";
  if (view.retryTimer || session.opening || view.connectScheduled || view.socket?.readyState === WebSocket.CONNECTING) return "connecting";
  return session.attached && (view.status === uiText("重连失败") || view.status === uiText("连接授权失效")) ? "failed" : "offline";
}

function tabSummaries() {
  return Array.from(openSessions, ([session, view]) => {
    const pin = sessionPin(session);
    const connection = sessionConnection(session, view);
    return {
      key: sessionTabKey(session), kind: session.kind, id: session.id || null,
      token: session.token || session.live || null, title: session.title || kindName[session.kind] || "",
      active: session === state.current, pinned: Boolean(pin), pinnedAt: pin?.pinnedAt || 0,
      connection, cwd: session.cwd || session.resolved_cwd || "", status: view.status || "",
    };
  });
}

function sendNativeTabs(message) {
  if (window.webkit?.messageHandlers?.workspaceTabs) window.webkit.messageHandlers.workspaceTabs.postMessage(message);
  else window.workspaceNative?.tabs?.(message);
}

function sendTabAction(action, tab) {
  sendNativeTabs(JSON.stringify({action, host: tab.host, key: tab.key}));
}

// Tell the native client which tabs this host has open so every host can show them.
function reportTabs() {
  if (!nativeClient || state.restoringPins) return;
  syncPinIdentity();
  const message = JSON.stringify({action: "sync", host: nativeHostKey, hostLabel: connectionLabel || "",
    pinned: pinnedTabs.length > 0, pinnedCount: pinnedTabs.length, tabs: tabSummaries()});
  if (message === lastTabReport) return;
  lastTabReport = message;
  window.workspaceStateChanged?.();
  sendNativeTabs(message);
}

window.workspaceForeignTabs = (tabs, hosts) => {
  if (Array.isArray(hosts)) window.workspaceUpdateHosts?.(hosts);
  foreignTabs = Array.isArray(tabs)
    ? tabs.filter((tab) => tab && typeof tab.host === "string" && tab.host && tab.host !== nativeHostKey && tab.key) : [];
  renderSessionTabs();
};
window.workspaceActivateTab = (key) => {
  const session = [...openSessions.keys()].find((item) => sessionTabKey(item) === key);
  if (!session) return false;
  activateSession(session);
  return true;
};
window.workspaceCloseTab = (key) => {
  const session = [...openSessions.keys()].find((item) => sessionTabKey(item) === key);
  if (!session) return false;
  closeSession(session);
  return true;
};
window.workspaceTogglePin = (key) => {
  const session = [...openSessions.keys()].find((item) => sessionTabKey(item) === key);
  if (!session) return false;
  togglePinnedSession(session);
  return true;
};

// Replacing even identical text nodes can temporarily shrink a WebKit flex
// strip to its button widths and clamp scrollLeft during a session switch.
function updateTabText(label, text) {
  if (label.textContent !== text) label.textContent = text;
}

function renderSessionTabs() {
  syncPinIdentity();
  const tabs = $("session-tabs");
  const scrollLeft = tabs.scrollLeft;
  const focused = document.activeElement;
  const keepFocus = tabs.contains(focused);
  const index = keepFocus ? [...tabs.children].indexOf(focused.parentElement) : -1;
  const focusClass = keepFocus && focused.classList.contains("session-tab-close") ? ".session-tab-close"
    : keepFocus && focused.classList.contains("session-tab-pin") ? ".session-tab-pin" : ".session-tab-label";
  const inList = mobileListVisible();
  const dock = $(inList ? "sidebar" : "viewbar");
  if (tabs.parentElement !== dock) {
    dock.insertBefore(tabs, inList ? dock.firstElementChild : dock.querySelector(".view-tools"));
  }
  const locals = Array.from(openSessions, ([session, view]) => {
    const title = session.title || kindName[session.kind];
    const pin = sessionPin(session);
    if (!view.tab) {
      view.tab = element("div", "session-tab");
      const label = button("", "session-tab-label", () => activateSession(session));
      const grip = element("span", "session-tab-grip");
      grip.setAttribute("aria-hidden", "true");
      label.append(grip, element("span"));
      label.setAttribute("aria-keyshortcuts", "Alt+ArrowLeft Alt+ArrowRight");
      view.tab.append(label,
        button("", "session-tab-pin", () => {
          anchorPin(view.tab);
          togglePinnedSession(session);
        }, "pin"),
        button("", "session-tab-close", () => closeSession(session), "close"));
    }
    const tab = view.tab;
    const [select, pinButton, close] = tab.children;
    const isActive = !inList && session === state.current;
    tab.classList.toggle("active", isActive);
    select.children[0].dataset.kind = kindName[session.kind] || "";
    updateTabText(select.lastElementChild, title);
    select.dataset.connection = sessionConnection(session, view);
    select.setAttribute("aria-pressed", String(isActive));
    tab.tabInfo = {title, host:hostLabel(session.host), agent:kindName[session.kind], cwd:session.cwd || session.resolved_cwd, status:view.status};
    const pinned = Boolean(pin);
    const pinAction = pinned ? uiText("取消固定标签页") : uiText("固定标签页");
    pinButton.setAttribute("aria-pressed", String(pinned));
    pinButton.setAttribute("aria-label", pinAction + " " + title);
    pinButton.title = pinAction + uiText("（重启后自动恢复）");
    close.setAttribute("aria-label", uiText("关闭 ") + title);
    close.title = uiText("关闭标签");
    return {pinned, pinnedAt: pin?.pinnedAt || 0, node: tab};
  });
  const remotes = foreignTabs.map((entry) => {
    const id = entry.host + "\n" + entry.key;
    let node = foreignTabNodes.get(id);
    if (!node) {
      node = element("div", "session-tab remote");
      const label = button("", "session-tab-label", () => sendTabAction("activate", entry));
      label.append(element("span", "session-tab-host", entry.hostLabel || entry.host), element("span"));
      node.append(label,
        button("", "session-tab-pin", () => {
          anchorPin(node);
          sendTabAction("pin", entry);
        }, "pin"),
        button("", "session-tab-close", () => sendTabAction("close", entry), "close"));
      foreignTabNodes.set(id, node);
    }
    const [select, pinButton, close] = node.children;
    const host = entry.hostLabel || entry.host;
    updateTabText(select.children[0], host);
    updateTabText(select.lastElementChild, entry.title || kindName[entry.kind] || "");
    select.dataset.connection = entry.connection || "offline";
    select.setAttribute("aria-pressed", "false");
    node.tabInfo = {title:select.lastElementChild.textContent, host, agent:kindName[entry.kind], cwd:entry.cwd, status:entry.status};
    const pinned = Boolean(entry.pinned);
    const pinAction = pinned ? uiText("取消固定标签页") : uiText("固定标签页");
    pinButton.setAttribute("aria-pressed", String(pinned));
    pinButton.setAttribute("aria-label", pinAction + " " + (entry.title || ""));
    pinButton.title = pinAction + uiText("（重启后自动恢复）");
    close.setAttribute("aria-label", uiText("关闭 ") + (entry.title || uiText("标签")));
    close.title = uiText("关闭标签");
    return {pinned, pinnedAt: entry.pinnedAt || 0, node};
  });
  // Pinned tabs sort first in pin order; the rest keep their local tab order.
  const ranked = [...locals, ...remotes].map((entry, order) => ({entry, order}))
    .sort((a, b) => (Number(b.entry.pinned) - Number(a.entry.pinned))
      || ((a.entry.pinnedAt || 0) - (b.entry.pinnedAt || 0)) || (a.order - b.order));
  const ordered = ranked.map(({entry}) => entry.node);
  // Keep the lone tab's close and pin controls accessible in the mobile list.
  const hideTabs = !inList && displayClient !== "windows" && mobileWorkspace.matches &&
    ordered.length <= 1 && !$("viewbar").closest?.(".focus-layout");
  tabs.hidden = ordered.length === 0 || hideTabs;
  const viewbar = $("viewbar");
  if (viewbar) viewbar.classList.toggle("tabs-hidden", tabs.hidden);
  reconcileNodes(tabs, ordered);
  for (const [id, node] of foreignTabNodes) {
    if (!node.isConnected) foreignTabNodes.delete(id);
  }
  if (keepFocus && focused.isConnected && focused !== document.activeElement) {
    focused.focus({preventScroll: true});
  } else if (keepFocus && !focused.isConnected && tabs.children.length) {
    const item = tabs.children[Math.min(Math.max(index, 0), tabs.children.length - 1)];
    const control = item.querySelector?.(focusClass) || item.children[0];
    control.focus({preventScroll: true});
  }
  // Real title changes and host syncs can still reflow the row. Restore its
  // offset before applying the more specific pin or activation adjustment.
  if (scrollLeft > 0 && tabs.scrollLeft < scrollLeft) tabs.scrollLeft = scrollLeft;
  restorePinPosition(tabs);
  reportTabs();
}

function prepareTerminal(item, host, attach) {
  const target = {...item, host, attached: Boolean(attach && item.token)};
  let session = [...openSessions.keys()].find((candidate) => sameSession(candidate, target));
  if (!session) {
    session = target;
    const view = newSessionView();
    view.nativeLocked = Boolean(session.blocked);
    view.status = session.opening ? uiText("正在后台启动终端…") : uiText("历史记录");
    if (session.kind === "shell") view.mode = "terminal";
    else view.mode = session.opening || session.id || (session.managed && session.kind !== "agy") ? "chat" : "terminal";
    openSessions.set(session, view);
  } else if (target.opening && openSessions.get(session).socket?.readyState !== WebSocket.OPEN) {
    session.opening = true;
    delete session.launchError;
    openSessions.get(session).status = uiText("正在后台启动终端…");
  } else if (target.attached && !session.attached) {
    Object.assign(session, target);
  }
  return session;
}

function openTerminal(item, host, attach = true, anchor = null) {
  const session = prepareTerminal(item, host, attach);
  activateSession(session, anchor);
  const view = openSessions.get(session);
  if (session.attached && !session.opening && !view.socket) connectInBackground(session);
  return session;
}

function activateSession(session, anchor = null, {show = true} = {}) {
  const view = openSessions.get(session);
  if (!view) return;
  const previous = state.current;
  if (previous && session !== previous && Conversation.session === previous) {
    activeView.reading = Conversation.readingState();
    if (Conversation.pendingBookmark) activeView.bookmark = Conversation.pendingBookmark;
    if (activeView.reading?.page?.messages?.length > 3 * HISTORY_BATCH) {
      const mark = Conversation.bookmark(previous, activeView.reading);
      if (mark || activeView.reading.scroll?.latest) {
        activeView.bookmark = mark;
        activeView.reading = null;
      }
    }
  }
  $("workspace").classList.toggle("show-terminal", show);
  $("terminal-view").hidden = false;
  $("placeholder").hidden = true;
  if (session !== previous) {
    if (previous) {
      SideChat.suspend(activeView);
      activeView.draft = $("message").value;
      if (activeView.screen) activeView.screen.hidden = true;
    }
    resetTerminalShift();
    Approval.reset();
    TerminalHistory.reset();
    activeView = view;
    state.current = session;
    ({terminal, fit, socket} = view);
    if (!previous && focusLayout) applyWorkspaceLayout();
    if (view.screen) view.screen.hidden = false;
    $("message").value = view.draft;
    composingMessage = false;
    resizeDraft();
    updateSessionHeading();
    updateTerminalPath();
    $("codex-update").hidden = !(view.codexUpdate && session.attached);
    terminalStatus(view.status, view.online);
    displayMode(view.mode, false);
    Conversation.open(session.kind === "shell" ? null : session, anchor, view.reading, view.bookmark);
    view.bookmark = null;
    view.reading = null;
    if (view.sendNotice) {
      notice(view.sendNotice, true);
      view.sendNotice = null;
    }
    if (terminal && socket?.readyState === WebSocket.OPEN && !view.terminalWrites) inspectScreen();
    fitTerminalFont();
  } else if (anchor) {
    Conversation.openAnchor(anchor);
  }
  if (FileBrowser.opened()) FileBrowser.sync();
  updateConnectionControls();
  render();
  if (show) {
    $("session-tabs").querySelector(".active")?.scrollIntoView({block: "nearest", inline: "nearest"});
    usableHeight();
    dimensions();
  }
  remember("bridge-terminal", session.attached ? session : null);
}

function updateTerminalPath() {
  const {host, kind, cwd} = state.current;
  $("terminal-path").textContent = [hostLabel(host), kindName[kind], cwd].filter(Boolean).join(" · ");
  $("terminal-path").title = $("terminal-path").textContent;
}

function connectInBackground(session) {
  const view = openSessions.get(session);
  if (!view || view.connectScheduled || (view.socket && view.socket.readyState < WebSocket.CLOSING)) return;
  view.nativeLocked = Boolean(session.blocked);
  view.connectScheduled = true;
  setTimeout(() => {
    view.connectScheduled = false;
    if (openSessions.get(session) !== view || !session.attached) return;
    if (view.socket && view.socket.readyState < WebSocket.CLOSING) return;
    if (!view.terminal) {
      view.screen = element("div", "terminal-session-screen");
      view.screen.hidden = state.current !== session;
      $("terminal").append(view.screen);
      view.terminal = new Terminal({...terminalAppearance, fontSize: terminalFontSize(),
        cursorBlink: true, allowProposedApi: false, scrollback: 15000});
      view.fit = new FitAddon.FitAddon();
      view.terminal.loadAddon(view.fit);
      view.terminal.open(view.screen);
      bindTerminalTextInput(view.terminal);
      TerminalClipboard.bind(view.terminal);
      view.terminal.onData((data) => { if (view.capturePaste) view.capturePaste(data); else if (state.current === session) inputBytes(data); });
      view.terminal.onBinary((data) => {
        if (state.current === session) inputBytes(Uint8Array.from(data, (c) => c.charCodeAt(0)));
      });
      view.terminal.onTitleChange((title) => {
        if (session.kind === "shell") return;
        view.terminalTitleAttention = /action required|approval required|waiting (?:for|on) (?:you|approval)/i.test(title);
        if (state.current === session) setAttention();
      });
      view.terminal.onResize(() => { if (state.current === session) TerminalHistory.reset(); });
      if (!historyUIReady) {
        TerminalHistory.init();
        new ResizeObserver(dimensions).observe($("terminal"));
        historyUIReady = true;
      }
    }
    if (state.current === session) ({terminal, fit} = view);
    connect(session);
  }, 0);
  showConnectionStatus(session, view.retries ? uiText("自动重连中") : uiText("连接中"));
}

function showConnectionStatus(session, text, online = false) {
  const view = openSessions.get(session);
  if (!view) return;
  view.status = text;
  view.online = online;
  if (state.current === session) {
    terminalStatus(text, online);
    updateConnectionControls();
  }
  if (mobileListVisible()) render();
  else renderSessionTabs();
}

function displayMode(mode, focus = true) {
  const shell = state.current?.kind === "shell";
  if (shell) mode = "terminal";
  activeView.mode = mode;
  const canAttach = Boolean(state.current?.attached);
  const full = shell || (mode === "terminal" && canAttach);
  const panel = mode === "command" && canAttach;
  const keepBottom = !$("chat-pane").hidden && Conversation.nearBottom();
  if (full && !$("chat-pane").hidden) Conversation.saveScroll();
  if (full && Approval.edit && !Approval.edit.busy) Approval.closeEdit();
  $("chat-pane").hidden = full;
  $("terminal-wrap").hidden = !(full || panel);
  $("terminal-wrap").classList.toggle("command-panel", panel);
  $("terminal-panel-controls").hidden = !panel;
  $("keys").hidden = !canAttach || !(full || panel) || displayClient === "mac" || displayClient === "windows";
  $("terminal-copy").hidden = !(full || panel);
  $("conversation-controls").hidden = shell;
  if (!(full || panel)) {
    resetTerminalShift();
    TerminalHistory.dismiss(false);
  }
  $("previous-anchor").hidden = full;
  $("next-anchor").hidden = full;
  $("view-conversation").setAttribute("aria-pressed", !full);
  $("view-terminal").setAttribute("aria-pressed", full);
  updateRefreshAction();
  AgentControls.toolbar();
  SideChat.render();
  placeChatHeader();
  setAttention();
  usableHeight();
  dimensions();
  if (full || panel) {
    requestAnimationFrame(() => TerminalHistory.preload());
    if (focus && !matchMedia("(max-width: 740px)").matches) terminal?.focus();
  }
  if (!full) {
    if (!Conversation.restoreScroll() && keepBottom) $("chat-scroll").scrollTop = $("chat-scroll").scrollHeight;
    Conversation.syncScroll();
    Conversation.renderLiveReply?.();
    if (focus && Conversation.session === state.current) void Conversation.readCodexTail();
  }
}

function placeChatHeader() {
  const scrollWithChat = matchMedia("(max-width: 740px)").matches
    && !$("chat-pane").hidden && $("terminal-wrap").hidden;
  const dock = $(scrollWithChat ? "chat-heading" : "terminal-heading-dock");
  if (dock.firstElementChild === $("terminal-heading")) return;
  dock.prepend($("terminal-heading"));
  dock.append($("session-lock"), $("codex-update"));
}

function useCompactLayout(key) {
  return compactWindows[key]?.matches && (key !== "project" || Boolean(state.current));
}

function layoutCollapsed(key) {
  if (key === "project" && PreviewTabs.compact) return !PreviewTabs.projectOpen;
  if (key === "info" && workspaceLayout.info == null && ["mac","windows"].includes(displayClient)) return true;
  return useCompactLayout(key) ? compactOverrides[key] ?? true : Boolean(workspaceLayout[key]);
}

function toggleWorkspacePanel(key) {
  if ($("workspace").classList.contains("focus-layout")) {
    $("workspace").classList.toggle("focus-" + key);
    applyWorkspaceLayout();
    return;
  }
  if (key === "project" && PreviewTabs.compact) {
    PreviewTabs.projectOpen = !PreviewTabs.projectOpen;
    applyWorkspaceLayout();
    return;
  }
  if (useCompactLayout(key)) {
    compactOverrides[key] = !layoutCollapsed(key);
    applyWorkspaceLayout();
    return;
  }
  workspaceLayout[key] = !layoutCollapsed(key);
  remember("bridge-layout", workspaceLayout);
  applyWorkspaceLayout();
  syncMacLayout();
}

function placeProjectToggle() {
  const workspace = $("workspace"), button = $("project-toggle");
  const classes = workspace.classList;
  const collapsed = classes.contains("project-collapsed") || classes.contains("files-open") || classes.contains("hosts-open");
  setLayoutToggle(button, collapsed, uiText("项目栏"));
  if (classes.contains("studio")) {
    const dock = classes.contains("focus-layout") ? $("viewbar") : $("studio-rail");
    if (button.parentElement !== dock) dock.prepend(button);
    return;
  }
  if (!classes.contains("merged-actions")) {
    if (button.parentElement !== $("files-toggle").parentElement) $("files-toggle").before(button);
    return;
  }

  // The favorites row scrolls away with the project controls. Keep the same
  // button reachable in the session header, or the tab strip in focus mode.
  const showFavorites = !collapsed && $("session-scroll").scrollTop <= 0;
  const dock = showFavorites ? $("favorites-heading")
    : classes.contains("session-info-collapsed") ? $("viewbar") : $("terminal-heading");
  if (button.parentElement === dock) return;
  const focused = document.activeElement === button;
  dock.prepend(button);
  if (focused) button.focus({preventScroll: true});
}

function setLayoutToggle(control, collapsed, label) {
  control.title = (collapsed ? uiText("展开") : uiText("收起")) + (uiLanguage.locale === "en" ? " " : "") + label;
  control.setAttribute("aria-label", control.title);
  control.setAttribute("aria-expanded", !collapsed);
}

function applyWorkspaceLayout() {
  const scroll = $("chat-scroll");
  const keepBottom = scroll.clientHeight && Conversation.nearBottom();
  const anchor = scroll.clientHeight && !keepBottom ? Conversation.firstVisible() : null;
  const top = anchor?.getBoundingClientRect().top;
  const workspace = $("workspace");
  const focused = focusLayout && Boolean(state.current);
  if (!focused) workspace.classList.remove("focus-project", "focus-info");
  const project = focused ? !workspace.classList.contains("focus-project") : layoutCollapsed("project");
  const info = workspace.classList.contains("studio") || (focused ? !workspace.classList.contains("focus-info") : layoutCollapsed("info"));
  workspace.classList.toggle("project-collapsed", project);
  workspace.classList.toggle("session-info-collapsed", info);
  // A sibling host can be focused before this window has any open sessions.
  if (displayClient === "windows" && workspace.classList.contains("focus-layout") !== focused) {
    window.webkit?.messageHandlers?.workspaceFocus?.postMessage(focused);
  }
  workspace.classList.toggle("focus-layout", focused);
  placeProjectToggle();
  $("focus-exit").hidden = !focused;
  $("focus-enter").hidden = focused;
  if (mobileWorkspace.matches && displayClient === "mac" && state.current) renderSessionTabs();
  setLayoutToggle($("session-info-toggle"), info, uiText("会话信息"));
  if (keepBottom) scroll.scrollTop = scroll.scrollHeight;
  else if (anchor) scroll.scrollTop += anchor.getBoundingClientRect().top - top;
  Conversation.syncScroll();
  dimensions();
}

function normalizeSharedLayout(layout) {
  if (!layout || typeof layout !== "object") return null;
  const normalized = {};
  if (typeof layout.project === "boolean") normalized.project = layout.project;
  if (typeof layout.info === "boolean") normalized.info = layout.info;
  if (Number.isFinite(layout.filesWidth)) normalized.filesWidth = Math.max(248, Math.round(layout.filesWidth));
  return normalized;
}

function applySharedWorkspaceLayout(payload) {
  if (typeof displayClient !== "string" || (displayClient !== "mac" && displayClient !== "windows") || !payload || typeof payload !== "object") return false;
  const next = normalizeSharedLayout(payload.layout);
  if (!next) return false;
  sharedLayoutAvailable = true;
  applyingSharedLayout = true;
  try {
    workspaceLayout = next;
    remember("bridge-layout", workspaceLayout);
    if (typeof payload.focusLayout === "boolean") {
      focusLayout = payload.focusLayout;
      if (displayClient !== "windows") window.webkit?.messageHandlers?.workspaceFocus?.postMessage(focusLayout);
      const width = $("size-chat-width");
      if (width?.options?.length) width.options[0].textContent = displayDefaultLabel("chat-width");
    }
    applyWorkspaceLayout();
    if (Number.isFinite(workspaceLayout.filesWidth)) {
      $("workspace").style.setProperty("--file-sidebar-width", workspaceLayout.filesWidth + "px");
    } else {
      $("workspace").style.removeProperty("--file-sidebar-width");
    }
    if (typeof payload.filesOpen === "boolean") {
      filesOpenShared = payload.filesOpen;
      if (filesOpenShared !== FileBrowser.opened()) {
        if (filesOpenShared) FileBrowser.open();
        else FileBrowser.close(false);
      }
    }
  } finally {
    applyingSharedLayout = false;
  }
  return true;
}

function setFocusLayout(enabled) {
  if (enabled === focusLayout || (enabled && !state.current)) return;
  if (enabled && $("workspace").classList.contains("hosts-open")) $("rail-hosts").click();
  focusLayout = enabled;
  $("size-chat-width").options[0].textContent = displayDefaultLabel("chat-width");
  applyWorkspaceLayout();
  if (displayClient !== "windows") window.webkit?.messageHandlers?.workspaceFocus?.postMessage(enabled);
  syncMacLayout();
}

window.workspaceLocation = () => ({host: state.host, path: state.path});
window.workspaceSeedSharedLayout = async () => {
  if (typeof displayClient !== "string" || (displayClient !== "mac" && displayClient !== "windows") || sharedLayoutAvailable) return;
  await window.workspaceReady;
  if (!state.host || sharedLayoutAvailable) return;
  sendNativeDisplaySettings({seedLayout: true});
};

const terminalRecovery = {count: 0, lastMs: 0, maxMs: 0};

function trackTerminalRecovery(session, startedAt) {
  const view = openSessions.get(session);
  if (!view || !session.attached || view.recoveryStarted != null) return;
  view.recoveryStarted = startedAt;
}

function recordTerminalRecovery(view) {
  if (view.recoveryStarted == null) return;
  const elapsed = Math.max(0, Date.now() - view.recoveryStarted);
  view.recoveryStarted = null;
  terminalRecovery.count += 1;
  terminalRecovery.lastMs = elapsed;
  terminalRecovery.maxMs = Math.max(terminalRecovery.maxMs, elapsed);
}

function pendingReceipt(view, draft) {
  const pending = view.submission;
  if (!pending?.committed && !pending?.requestId) return;
  if (!pending.requestId && (pending.text !== draft || pending.draftRevision !== view.draftRevision)) return;
  return {token: pending.token, id: pending.id, started: pending.started, committed: pending.committed,
    edited: pending.draftRevision !== view.draftRevision, detached: pending.detached,
    requestId: pending.requestId, stage: pending.stage, original: pending.text === draft ? undefined : pending.text,
    known: [...pending.known].slice(-128)};
}

// Notes and side questions are local to the current page and are not restored by snapshots.
function hasLocalEdits() {
  if ($("goal-dialog")?.open && !$("goal-editor").hidden && $("goal-input").value.trim()) return true;
  if (Conversation.noteEditor && $("anchor-note").value.trim() !== Conversation.noteEditor.previous) return true;
  for (const view of openSessions.values()) if (view.sideDraft) return true;
  return false;
}

window.workspaceHasUnsavedInput = () => {
  if (hasLocalEdits() || $("message").value || MarkdownEditor.dirty()) return true;
  for (const [session, view] of openSessions) {
    if ((session !== state.current && view.draft) || view.unconfirmed || view.submission) return true;
  }
  return false;
};

window.workspaceSnapshot = (limit) => {
  const editor = typeof MarkdownEditor !== "undefined" ? MarkdownEditor.draft?.() ?? null : null;
  const preview = !editor && typeof FilePreview !== "undefined" && FilePreview.current &&
    $("file-dialog")?.open ? FilePreview.windowState() : null;
  const snapshot = {
    host: state.host, path: state.path, descendants: $("descendants").checked,
    current: state.current && {...state.current, exitRequest: undefined, opening: undefined},
    tabs: Array.from(openSessions, ([session, view]) => ({
      session: {...session, exitRequest: undefined, opening: undefined},
      draft: session === state.current ? $("message").value : view.draft,
      bookmark: session === Conversation.session ? Conversation.bookmark?.() :
        view.bookmark || Conversation.bookmark?.(session, view.reading),
      receipt: pendingReceipt(view, session === state.current ? $("message").value : view.draft),
      unconfirmed: view.unconfirmed,
      mode: view.mode,
    })).filter(({session}) => session.id || session.token),
    draft: $("message").value, mode: $("terminal-wrap").hidden ? "chat" :
      $("terminal-wrap").classList.contains("command-panel") ? "command" : "terminal",
    filesOpen: FileBrowser.opened(),
    layout: workspaceLayout,
    focusLayout,
    editor,
    preview,
    recovery: {...terminalRecovery},
  };
  // A bounded client snapshot drops the optional editor and preview before unrelated drafts.
  if (limit && JSON.stringify(snapshot).length > limit) {
    snapshot.editor = null;
    if (JSON.stringify(snapshot).length > limit) snapshot.preview = null;
  }
  return snapshot;
};
window.workspaceRefreshSnapshot = (limit) => {
  if (hasLocalEdits()) return "unsaved";
  const snapshot = window.workspaceSnapshot(limit);
  if (typeof MarkdownEditor !== "undefined" && MarkdownEditor.dirty() && !snapshot.editor) return "unsaved";
  return JSON.parse(JSON.stringify(snapshot));
};
let foregroundRead = null;
function recordWakeStage(session, key) {
  const read = foregroundRead;
  if (!read || read.session !== session || state.current !== session || read.stats[key] != null) return;
  read.stats[key] = Math.max(0, Date.now() - read.start);
}
window.workspaceRecoveryStats = () => ({...terminalRecovery, ...foregroundRead?.stats});
window.workspaceRestore = async (snapshot) => {
  const restoreStarted = Date.now();
  await window.workspaceReady;
  if (snapshot.recovery && typeof snapshot.recovery === "object") {
    for (const key of ["count", "lastMs", "maxMs"]) {
      if (Number.isFinite(snapshot.recovery[key])) {
        terminalRecovery[key] = Math.max(terminalRecovery[key], Math.floor(snapshot.recovery[key]));
      }
    }
  }
  if (state.hosts.includes(snapshot.host)) await selectHost(snapshot.host, snapshot, false);
  for (const {session, draft, mode, receipt, bookmark, unconfirmed} of snapshot.tabs || []) {
    if (!state.hosts.includes(session.host)) continue;
    const restored = openTerminal(session, session.host, session.attached);
    $("message").value = draft || "";
    const view = openSessions.get(restored);
    view.unconfirmed = unconfirmed;
    view.mode = mode || "chat";
    if (bookmark && bookmark.key === JSON.stringify([restored.host, restored.kind, restored.id])) {
      view.bookmark = bookmark;
    }
    // Reconcile a pending Enter against history only. Never replay it on a fresh PTY.
    if ((receipt?.committed || receipt?.requestId) && (receipt.original || draft) && restored.attached && receipt.token === restored.token &&
        (!receipt.id || receipt.id === restored.id) && Array.isArray(receipt.known)) {
      view.submission = {...receipt, session: restored, text: receipt.original || draft, waiting: true,
        known: new Set(receipt.known), draftRevision: receipt.edited ? -1 : view.draftRevision};
      if (view === activeView) updateConnectionControls();
    } else if (receipt?.detached && receipt.original) view.unconfirmed = receipt.original;
    trackTerminalRecovery(restored, restoreStarted);
  }
  if ((snapshot.current?.id || snapshot.current?.token) && state.hosts.includes(snapshot.current.host)) {
    const restored = await openTerminal(snapshot.current, snapshot.current.host, snapshot.current.attached);
    $("message").value = snapshot.draft || "";
    resizeDraft();
    displayMode(snapshot.mode || "chat", false);
    const current = openSessions.get(restored);
    if (current?.bookmark && Conversation.session === restored) {
      Conversation.open(restored, null, null, current.bookmark);
      current.bookmark = null;
    }
    if (restored) trackTerminalRecovery(restored, restoreStarted);
  }
  if (typeof displayClient !== "string" || (displayClient !== "mac" && displayClient !== "windows")) {
    if (snapshot.layout) {
      workspaceLayout = snapshot.layout;
      remember("bridge-layout", workspaceLayout);
      applyWorkspaceLayout();
    }
    if (snapshot.focusLayout) setFocusLayout(true);
    if (snapshot.filesOpen) FileBrowser.open();
  }
  if (snapshot.editor && typeof MarkdownEditor !== "undefined" && typeof FilePreview !== "undefined") {
    const draft = snapshot.editor;
    if (state.hosts.includes(draft.host)) {
      try {
        await FilePreview.open({path: draft.path}, {host: draft.host, cwd: draft.cwd});
        MarkdownEditor.restore(draft);
      } catch {}
    }
  } else if (snapshot.preview && typeof FilePreview !== "undefined") {
    const preview = snapshot.preview;
    if (state.hosts.includes(preview.host) && preview.target?.path) {
      try { await FilePreview.open(preview.target, preview, undefined, preview); } catch {}
    }
  }
};
let resumeRequest, resumeController;
function suspendResume() {
  resumeController?.abort();
  resumeRequest = resumeController = foregroundRead = null;
}

window.workspaceReconnected = (newTransport = false) => {
  const mobile = typeof displayClient === "string" && ["android", "ios"].includes(displayClient);
  if (!newTransport && resumeRequest) return resumeRequest;
  // Visibility and the native tunnel check can finish a few frames apart.
  // A replacement tunnel must always take ownership, even during a probe.
  if (mobile && !newTransport && foregroundRead && foregroundRead.visible && foregroundRead.session === state.current &&
      foregroundRead.host === state.host && Date.now() - foregroundRead.readyAt < 1000) {
    return Promise.resolve(true);
  }
  resumeController?.abort();
  const controller = resumeController = new AbortController();
  const read = foregroundRead = mobile ? {host:state.host, session:state.current, start:Date.now(), stats:{}} : null;
  const timeout = setTimeout(() => controller.abort(), 4500);
  const job = resumeWorkspace(newTransport, controller.signal, read).finally(() => {
    clearTimeout(timeout);
    if (resumeRequest === job) resumeRequest = null;
  });
  resumeRequest = job;
  return job;
};

function resumeTerminal(session, view, read) {
  if (openSessions.get(session) !== view || !session.attached) return;
  const channel = view.socket;
  if (!channel || channel.readyState >= WebSocket.CLOSING) {
    view.retries = 0;
    trackTerminalRecovery(session, Date.now());
    connectInBackground(session);
  } else if (read && view.firstFrameTimer) {
    // A pre-suspend handshake can stall before the usual ping loop starts.
    // Give it a foreground grace period without changing normal cold starts.
    clearTimeout(view.wakeTimer);
    view.wakeTimer = setTimeout(() => {
      if (read !== foregroundRead || document.hidden || view.socket !== channel ||
          !view.firstFrameTimer || openSessions.get(session) !== view || !session.attached) return;
      trackTerminalRecovery(session, read.start);
      connect(session);
    }, 2500);
  } else if (channel.readyState === WebSocket.OPEN && !view.firstFrameTimer) {
    Delivery.wake(view, () => {
      if (openSessions.get(session) === view && session.attached && view.socket === channel) {
        trackTerminalRecovery(session, read?.start ?? Date.now());
        connect(session);
      }
    });
  }
}

async function resumeWorkspace(newTransport, signal, read) {
  const status = await api("/api/status", {signal});
  if (signal.aborted || !status.authenticated) return false;
  if (read) {
    read.visible = !document.hidden;
    read.readyAt = Date.now();
    recordWakeStage(read.session, "wakeStatusMs");
  }
  if ($("workspace").hidden || !state.host) await workspace();
  else {
    for (const [session, view] of openSessions) {
      if (!session.attached) continue;
      if (newTransport && view.socket) stopSocket(session);
      if (read && session !== state.current) {
        setTimeout(() => {
          if (read === foregroundRead) resumeTerminal(session, view, read);
        }, 250);
      } else resumeTerminal(session, view, read);
    }
    const session = Conversation.session;
    if (session) {
      const prioritizeTail = read && session.kind === "codex" && session.attached && session.id &&
        Conversation.page && !Conversation.page.pending_full;
      if (prioritizeTail) Conversation.tailPoll = null;
      const tail = Conversation.readCodexTail();
      if (prioritizeTail) {
        // A large fork chain should not compete with the first visible messages.
        // Start the index refresh after the tail, or after a bounded head start.
        let timer;
        const refresh = () => {
          if (!timer) return;
          clearTimeout(timer);
          timer = null;
          if (read === foregroundRead && session === Conversation.session) void Conversation.readLatest();
        };
        timer = setTimeout(refresh, 400);
        Promise.resolve(tail).then(refresh, refresh);
      } else void Conversation.readLatest();
    }
    const refreshList = () => {
      if (read && (read !== foregroundRead || state.host !== read.host)) return;
      loadCatalog(false, true);
      loadFavorites();
    };
    if (read && session) setTimeout(refreshList, 300);
    else refreshList();
  }
  return true;
}
function showSessionList() {
  const workspace = $("workspace");
  if (!workspace.classList.contains("show-terminal")) return false;
  Conversation.saveScroll();
  const editor = document.activeElement;
  if (editor === $("message") || $("terminal").contains(editor)) editor.blur();
  workspace.classList.remove("show-terminal");
  updateConnectionControls();
  usableHeight();
  render();
  return true;
}

function closeFocusProject() {
  if (!$("workspace").classList.contains("focus-project")) return false;
  $("workspace").classList.remove("focus-project");
  applyWorkspaceLayout();
  return true;
}

window.workspaceBack = () => {
  const dialog = $("diagram-dialog").open ? $("diagram-dialog") : document.querySelector("dialog[open]");
  if (dialog) {
    if (dialog === $("file-dialog")) return FilePreview.dismiss?.() ?? FilePreview.back();
    dialog.close();
    return true;
  }
  if (FileBrowser.close()) return true;
  if (closeFocusProject()) return true;
  if (focusLayout) {
    setFocusLayout(false);
    return true;
  }
  return showSessionList();
};
window.workspaceToggleFiles = () => {
  if (FileBrowser.opened()) FileBrowser.close();
  else FileBrowser.open();
  return true;
};
window.workspaceOpenDisplaySettings = () => {
  openDisplaySettings();
  return true;
};

window.workspaceOpenFileFromNative = async (message) => {
  let payload = message;
  if (typeof message === "string") {
    try { payload = JSON.parse(message); } catch { return false; }
  }
  if (!payload || typeof payload.path !== "string" || !payload.path) return false;
  try { await window.workspaceReady; } catch {}
  const target = {path: payload.path};
  if (Number.isInteger(payload.line)) target.line = payload.line;
  if (Number.isInteger(payload.page)) target.page = payload.page;
  if (typeof payload.fragment === "string" && payload.fragment) target.fragment = payload.fragment;
  const cwd = typeof payload.cwd === "string" && payload.cwd ? payload.cwd : "~";
  try {
    await FilePreview.open(target, {host: state.host || "local", cwd});
    if (payload.detached) FilePreview.popOut();
    return true;
  } catch (error) {
    notice(error?.message || uiText("在其他主机上打开文件失败。"), true);
    return false;
  }
};

function stopSocket(session = state.current) {
  const view = openSessions.get(session);
  if (!view) return;
  SideChat.reset(view);
  if (typeof AgentControls !== "undefined" && AgentControls.current?.view === view) AgentControls.close();
  if (typeof AgentControls !== "undefined" && AgentControls.exiting?.view === view) AgentControls.finishExit();
  view.agentModel = "";
  view.agentInfo = null;
  view.agentBusy = false;
  view.cancelGoal?.();
  clearTimeout(view.retryTimer);
  view.retryTimer = null;
  clearTimeout(view.firstFrameTimer);
  view.firstFrameTimer = null;
  clearTimeout(view.draftTimer);
  clearTimeout(view.receiptTimer);
  clearInterval(view.pulse);
  clearTimeout(view.wakeTimer);
  view.probe = null;
  if ((view.submission?.committed || view.submission?.requestId) && view.submission.token === session.token) view.submission.waiting = true;
  else {
    if (view.submission?.detached) view.unconfirmed = view.submission.text;
    view.submission = null;
  }
  Object.assign(view, {slashInFlight: false, codexPromptReady: false,
    codexUpdate: false, codexSide: "", codexQueuedCount: 0, observedCodexId: null, terminalWrites: 0});
  const old = view.socket;
  view.socket = null;
  old?.close();
  if (state.current === session) {
    socket = null;
    Conversation.clearLiveReply?.();
    resetTerminalShift();
    $("codex-update").hidden = true;
    Approval.reset();
    TerminalHistory.reset();
  }
}

function connect(session = state.current) {
  const view = openSessions.get(session);
  if (!session?.attached || !session.token || !view?.terminal) return;
  stopSocket(session);
  view.agyPromptReady = false;
  view.terminalTitleAttention = view.screenAttention = false;
  const term = view.terminal;
  if (!fitChatTerminal(session, view) && view.screen.clientWidth && view.screen.clientHeight) view.fit.fit();
  showConnectionStatus(session, view.nativeLocked ? uiText("会话占用") : view.retries ? uiText("自动重连中") : uiText("连接中"));
  const url = new URL("/api/pty/" + session.token, location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  url.search = new URLSearchParams({host: session.host, cols: term.cols, rows: term.rows});
  const opening = Delivery.sample(Delivery.connections);
  const connection = new WebSocket(url);
  view.sentCols = term.cols;
  view.sentRows = term.rows;
  view.socket = connection;
  let firstOutput = null;
  // A stale tunnel can accept the upgrade but never forward a PTY frame.
  view.firstFrameTimer = setTimeout(() => {
    if (view.socket !== connection || firstOutput !== null) return;
    terminalSocketClosed(session, view, connection, 1006, null);
    connection.close();
  }, 15000);
  if (state.current === session) {
    socket = connection;
    setAttention();
    updateConnectionControls();
  }
  connection.binaryType = "arraybuffer";
  connection.onopen = () => {
    if (view.socket !== connection) return;
    Delivery.mark(opening, "socket");
    Delivery.monitor(view, connection, () => terminalSocketClosed(session, view, connection, 1006, firstOutput));
    if (state.current !== session) return;
    updateConnectionControls();
    dimensions();
  };
  connection.onmessage = (event) => {
    if (view.socket !== connection) return;
    view.lastFrame = performance.now();
    view.probe = null;
    if (firstOutput !== null || typeof event.data !== "string") recordWakeStage(session, "wakeTerminalMs");
    if (typeof event.data === "string") return Delivery.receive(view, event.data);
    if (firstOutput === null) {
      firstOutput = Date.now();
      Delivery.mark(opening, "terminal");
      clearTimeout(view.firstFrameTimer);
      view.firstFrameTimer = null;
      if (state.current === session) updateConnectionControls();
      recordTerminalRecovery(view);
      term.reset();
      Delivery.connected(view);
      const starting = waitingForCodex(session, view) ? uiText("Codex 启动中") :
        waitingForAgy(session, view) ? uiText("AGY 启动中") : "";
      showConnectionStatus(session, view.nativeLocked ? uiText("会话占用") : starting || uiText("已连接"),
        !view.nativeLocked && !starting);
      if (state.current === session) {
        TerminalHistory.preload();
        render();
      }
    }
    if (state.current === session) TerminalHistory.revision++;
    view.terminalWrites++;
    term.write(new Uint8Array(event.data), () => {
      if (view.socket !== connection) return;
      if (--view.terminalWrites !== 0) {
        // A continuous PTY stream need not drain before the next paint.
        // Control keys and receipts still require a fully parsed screen.
        if (state.current === session && session.kind !== "shell") Conversation.observeTerminal?.(session, view);
        return;
      }
      if (state.current === session) inspectScreen();
      else if (session.kind === "codex" && view.submission) inspectCodexSubmission(view);
      else if (session.kind === "agy" && view.submission) inspectAgySubmission(view);
    });
  };
  connection.onclose = (event) => terminalSocketClosed(session, view, connection, event.code, firstOutput);
}

function terminalSocketClosed(session, view, connection, code, firstOutput) {
  if (view.socket !== connection) return;
  if (view.firstFrameTimer) clearTimeout(view.firstFrameTimer);
  view.firstFrameTimer = null;
  if (view.pulse) clearInterval(view.pulse);
  if (typeof AgentControls !== "undefined" && AgentControls.current?.view === view) AgentControls.close();
  if (typeof AgentControls !== "undefined" && AgentControls.exiting?.view === view) AgentControls.finishExit();
  view.probe = null;
  if (view.submission) Delivery.uncertain(view);
  if (code === 4004) {
    disconnectSession(true, session);
    if (session.host === state.host) loadCatalog(false, true);
    return;
  }
  view.socket = null;
  if (state.current === session) {
    socket = null;
    Approval.reset();
    Conversation.clearLiveReply?.();
  }
  if (firstOutput !== null && Date.now() - firstOutput >= 10000) view.retries = 0;
  if (code !== 1008 && view.retries < 3) {
    if (view.recoveryStarted == null) view.recoveryStarted = Date.now();
    view.retryTimer = setTimeout(() => {
      view.retryTimer = null;
      connectInBackground(session);
    }, 1000 * 2 ** view.retries++);
  } else {
    view.recoveryStarted = null;
  }
  showConnectionStatus(session, code === 1008 ? uiText("连接授权失效") : view.retryTimer ? uiText("自动重连中") : uiText("重连失败"));
  render();
}

function disconnectSession(exited = false, session = state.current) {
  if (!session?.attached) return;
  const view = openSessions.get(session);
  if (exited) {
    const token = session.token || session.live;
    if (token && state.catalog && state.host === session.host) {
      state.catalog.live = state.catalog.live.filter((item) => item.token !== token);
      for (const item of state.catalog.sessions) {
        if (item.live === token) {
          delete item.live;
          delete item.blocked;
        }
      }
    }
    session.token = null;
    delete session.live;
    delete session.blocked;
  }
  stopSocket(session);
  session.attached = false;
  Object.assign(view, {retries: 0, nativeLocked: false, screenAttention: false, terminalTitleAttention: false,
    recoveryStarted: null});
  showConnectionStatus(session, exited ? (session.kind === "shell" ? uiText("终端已退出") : uiText("已退出前台")) : uiText("已断开"));
  if (state.current === session) {
    remember("bridge-terminal", null);
    displayMode("chat", false);
  }
  render();
}

function clearSubmission(view, confirmed = false) {
  const pending = view.submission;
  if (!confirmed && pending?.detached) {
    // Keep both inputs if the user has already begun a new message.
    if (view === activeView ? $("message").value : view.draft) view.unconfirmed = pending.text;
    else if (view === activeView) {
      $("message").value = pending.text;
      resizeDraft();
    } else view.draft = pending.text;
  }
  clearTimeout(view.reconcileTimer);
  clearTimeout(view.draftTimer);
  clearTimeout(view.receiptTimer);
  view.submission = null;
  if (typeof Delivery !== "undefined") Delivery.changed();
}

function failSubmission(reason, view = activeView) {
  clearSubmission(view);
  if (view === activeView) {
    updateConnectionControls();
    notice(reason, true);
  } else view.sendNotice = reason;
}

function settleSubmission(view, pending, queued = false) {
  if (pending.requestId) Delivery.confirmed(view, pending, queued);
  clearSubmission(view, true);
  view.sendNotice = null;
  const sameDraft = !pending.detached && pending.draftRevision === view.draftRevision;
  if (view !== activeView) {
    if (sameDraft && view.draft === (pending.draftText ?? pending.text)) view.draft = "";
    return;
  }
  if (sameDraft && $("message").value === (pending.draftText ?? pending.text)) $("message").value = "";
  resizeDraft();
  updateConnectionControls();
}

function inspectCodexSubmission(view, lines = terminalScreen(view.terminal)) {
  const messages = codexQueuedMessages(lines);
  if (messages && view.codexQueuedCount !== messages.length) {
    view.codexQueuedCount = messages.length;
    if (view === activeView) updateConnectionControls();
  }
  const pending = view.submission;
  if (!pending?.committed || view.nativeLocked || view.codexSide || view.codexUpdate ||
      pending.token !== pending.session.token || pending.socket !== view.socket ||
      (pending.id && view.observedCodexId && pending.id !== view.observedCodexId)) return;
  const queued = messages && pending.queuedBefore != null &&
    terminalMessageMatches(messages, pending.text) > pending.queuedBefore;
  const frame = !queued && pending.submittedBefore != null
    ? codexSubmissionFrame(view.terminal, lines) : null;
  if (!queued && (!frame ||
      !terminalMessageMatches(frame.messages.slice(-1), pending.text) ||
      terminalMessageMatches(frame.messages, pending.text) <= pending.submittedBefore)) return;
  settleSubmission(view, pending, queued);
  if (view !== activeView) return;
  if (queued) notice(uiText("已排队，Codex 会在下一个工具调用后提交。"));
  else if (frame?.compacting) notice(uiText("已提交，Codex 正在压缩上下文。"));
}

function agySubmissionBaseline(view, text) {
  const messages = agySubmittedMessages(view.terminal, terminalScreen(view.terminal));
  if (messages) return {socket: view.socket, matches: terminalMessageMatches(messages, text)};
  return null;
}

function inspectAgySubmission(view, lines) {
  const pending = view.submission;
  const baseline = pending?.agyEcho;
  if (!pending?.committed || !baseline || baseline.socket !== view.socket || view.nativeLocked ||
      pending.token !== pending.session.token) return;
  const messages = agySubmittedMessages(view.terminal, lines ?? terminalScreen(view.terminal));
  if (messages && terminalMessageMatches(messages.slice(-1), pending.text) &&
      terminalMessageMatches(messages, pending.text) > baseline.matches) settleSubmission(view, pending);
}

function confirmSubmission(history, view = activeView, session = state.current) {
  if (session?.id && history.id !== session.id) return;
  const queued = history.queued || [];
  if (session?.kind === "claude" && view.claudeQueuedCount !== queued.length) {
    view.claudeQueuedCount = queued.length;
    if (view === activeView) updateConnectionControls();
  }
  const pending = view.submission;
  if (!pending?.committed || pending.session !== session || pending.token !== session.token ||
      (pending.id && history.id !== pending.id)) return;
  const normalize = value => value.trim().replace(/\s+/g, " ");
  const expected = normalize(pending.text);
  const characters = Array.from(expected);
  const preview = characters.slice(0, 250).join("");
  const earliest = (session.kind === "agy" ? pending.started : pending.committed) - (pending.requestId ? 0 : 1000);
  const matches = entry => {
    if (entry.question_reply || pending.known.has(entry.id) || (entry.queue_id && pending.known.has(entry.queue_id)) ||
        !(new Date(entry.time).getTime() >= earliest) || entry.text !== preview) return false;
    // The preview is a search hint. A long receipt needs the full user message.
    const body = entry.body ?? history.messages?.find(row => row.role === "user" && row.id === entry.id)?.text;
    return typeof body === "string" ? normalize(body) === expected : characters.length < 250;
  };
  const submitted = history.anchors?.find(matches) || history.receipts?.find(matches);
  const hit = submitted || queued.find(matches);
  if (!hit) return;
  view.recentReceipts = [...(view.recentReceipts || []), hit.id, hit.queue_id].filter(Boolean).slice(-128);
  settleSubmission(view, pending, !submitted);
  if (!submitted) {
    if (view === activeView) notice(uiText("已排队，Claude 会在当前处理允许时提交。"));
  }
}

function waitForSubmission(view, pending) {
  if (view.submission !== pending || !pending.committed) return;
  const {kind, id, host} = pending.session;
  if (view.socket?.readyState === WebSocket.OPEN) {
    if (kind === "codex") inspectCodexSubmission(view);
    else if (kind === "agy") inspectAgySubmission(view);
    if (view.submission === pending && id) {
      const params = kind === "codex" ? {kind, id, tail: 1} : {kind, id, complete: 1};
      api("/api/history", {host, params}).then(history => {
        if (view.submission === pending) confirmSubmission(history, view, pending.session);
      }).catch(() => {});
    }
  }
  if (view.submission !== pending) return;
  pending.waiting = true;
  if (view === activeView) updateConnectionControls();
}

function requiresTerminalInput(view, kind) {
  if (view === activeView) return view.terminalAttention || Boolean(Approval.current) || Boolean(Approval.edit);
  const lines = terminalScreen(view.terminal);
  return view.terminalTitleAttention || terminalPromptNeedsAttention(lines.slice(-22))
    || Boolean(readTerminalApproval(lines, kind, view.terminal));
}

function closeSession(session) {
  const view = openSessions.get(session);
  if (!view) return;
  if (pinnedTabs.some((pin) => pinMatchesSession(pin, session))) {
    pinnedTabs = pinnedTabs.filter((pin) => !pinMatchesSession(pin, session));
    savePinnedTabs();
  }
  stopSocket(session);
  view.terminal?.dispose();
  view.screen?.remove();
  openSessions.delete(session);
  if (state.current === session) {
    state.current = null;
    const next = [...openSessions.keys()].at(-1);
    if (next) activateSession(next, null, {show: !mobileListVisible()});
    else closeTerminal();
  } else render();
}

function closeTerminal(forget = true) {
  for (const [session, view] of openSessions) {
    stopSocket(session);
    view.terminal?.dispose();
    view.screen?.remove();
  }
  openSessions.clear();
  state.current = null;
  activeView = newSessionView();
  terminal = fit = socket = null;
  setFocusLayout(false);
  updateConnectionControls();
  if (forget) remember("bridge-terminal", null);
  $("workspace").classList.remove("show-terminal");
  if (FileBrowser.opened()) FileBrowser.sync();
  $("terminal-view").hidden = true;
  $("placeholder").hidden = false;
  usableHeight();
  Conversation.open(null);
  render();
}

function leaveCurrent(closeView = false) {
  if (closeView) closeSession(state.current);
  else disconnectSession();
}

function sendSlash(command, mustBeSuggested = false) {
  const view = activeView;
  if (view.slashInFlight) return false;
  const connection = socket;
  clearTimeout(view.draftTimer);
  if (!inputBytes("/")) return false;
  if (!command.trim()) return true;
  view.slashInFlight = true;
  updateConnectionControls();
  view.draftTimer = setTimeout(() => {
    if (view.socket !== connection || connection.readyState !== WebSocket.OPEN) {
      view.slashInFlight = false;
      return;
    }
    inputBytes(command, view);
    const deadline = performance.now() + 900;
    const submit = () => {
      if (view.socket !== connection || connection.readyState !== WebSocket.OPEN) {
        view.slashInFlight = false;
        if (view === activeView) updateConnectionControls();
        return;
      }
      const supported = !mustBeSuggested || (!view.terminalWrites &&
        terminalScreen(view.terminal).some((line) => /^\s*[›»❯>▶]?\s*\/fast\s+\S/i.test(line)));
      if (!supported && performance.now() < deadline) {
        view.draftTimer = setTimeout(submit, 70);
        return;
      }
      view.slashInFlight = false;
      if (view === activeView) updateConnectionControls();
      if (supported) {
        if (inputBytes("\r", view) && command.trim().toLowerCase() === "model"
            && view === activeView && !$("terminal-wrap").hidden && !document.querySelector("dialog[open]")) {
          view.terminal?.focus();
        }
      } else {
        const buffer = view.terminal.buffer.active;
        const row = buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true).trimEnd() || "";
        if (!view.terminalWrites && /^\s*[›»❯]\s+\/fast$/.test(row) && buffer.cursorX === row.length) {
          inputBytes("\x7f".repeat(5), view);
        }
        inputBytes(keys.Escape, view);
        if (view === activeView) notice(uiText("当前原生菜单未提供 Fast，未执行切换。"));
      }
    };
    view.draftTimer = setTimeout(submit, 220);
  }, 160);
  return true;
}

// Claude draws its own cursor (inverse video). tmux can park the hardware
// cursor on a different row. Only consider the editor between the last two rules.
function claudeComposer(term) {
  const lines = terminalScreen(term);
  const buffer = term.buffer.active;
  let end = lines.length - 1;
  while (end >= 0 && !terminalInputDivider.test(lines[end])) end--;
  let start = end - 1;
  while (start >= 0 && !terminalInputDivider.test(lines[start])) start--;
  if (start < 0 || end <= start + 1) return null;
  const first = start + 1;
  const prompt = /^\s*[❯>](?:\s|$)/u.exec(lines[first]);
  if (!prompt) return null;
  const column = prompt[0].trimEnd().length + 1;
  const cell = buffer.getLine(buffer.baseY + first)?.getCell(column);
  const cursor = (buffer.cursorY === first && buffer.cursorX === column) || cell?.isInverse();
  const text = [lines[first].slice(column), ...lines.slice(first + 1, end)].join("\n").trimEnd();
  return {text, empty: end === first + 1 && (!text || (cursor && cell?.isDim()))};
}

function emptyNativePrompt() {
  if (!state.current?.attached || socket?.readyState !== WebSocket.OPEN || activeView.nativeLocked || activeView.terminalAttention
      || activeView.codexUpdate || activeView.submission || activeView.slashInFlight || waitingForCodex() || activeView.terminalWrites) return false;
  if (state.current.kind === "claude") return Boolean(claudeComposer(terminal)?.empty);
  const buffer = terminal.buffer.active;
  const row = buffer.getLine(buffer.baseY + buffer.cursorY);
  const line = row?.translateToString(true).trimEnd() || "";
  const prompt = (state.current.kind === "agy" ? /^\s*[>❯]/ : /^\s*[›»❯]/).exec(line);
  if (!prompt) return false;
  const start = prompt[0].length + 1;
  return buffer.cursorX === start && (line === prompt[0] ||
    (line[start - 1] === " " && row.getCell(start)?.isDim()));
}

function runSessionShortcut(command, mode = "command") {
  if (command === "model" && state.current?.kind === "codex" && mode !== "terminal" && $("terminal-wrap").hidden) {
    AgentControls.open("model");
    return;
  }
  const ready = emptyNativePrompt() && !Approval.edit;
  if (mode === "terminal" || $("terminal-wrap").hidden) displayMode(mode, false);
  if (!ready) {
    notice(uiText("原生输入框空闲时可使用此快捷键，草稿已保留。"));
    return;
  }
  if (state.current?.kind === "codex" && command === "model") {
    submitCodexModel((error) => { if (error) notice(error, true); });
    return;
  }
  if (state.current?.kind === "codex" && command === "status") {
    const view = activeView;
    submitCodexCommand("/status", () => codexCommandAtCursor(view.terminal, "/status"),
      (error) => { if (error) notice(error, true); });
    return;
  }
  sendSlash(command, command === "fast");
}

function codexCommandAtCursor(term, command) {
  const buffer = term.buffer.active;
  const row = buffer.getLine(buffer.baseY + buffer.cursorY);
  const text = row?.translateToString(true, 0, buffer.cursorX) || "";
  const prompt = /^\s*[›»❯]\s+/.exec(text);
  return Boolean(prompt && text.slice(prompt[0].length) === command
    && !row.translateToString(true, buffer.cursorX).trim());
}

function submitCodexModel(finished) {
  const view = activeView;
  submitCodexCommand("/model", () => codexCommandAtCursor(view.terminal, "/model"), (error) => {
    if (!error && view === activeView && !$("terminal-wrap").hidden && !document.querySelector("dialog[open]")) {
      view.terminal?.focus();
    }
    finished(error);
  });
}

function codexGoalThreadId(session = state.current) {
  const view = openSessions.get(session) || (session === state.current ? activeView : null);
  return session?.id || view?.observedCodexId || (Conversation.session === session ? Conversation.page?.id : "") || "";
}

function parseCodexGoal(text) {
  const value = text.trim();
  if (!/^\/goal(?=\s|$)/.test(value)) return null;
  const rest = value.slice("/goal".length).trim();
  if (!rest) return {action: "panel"};
  const command = /^(clear|pause|resume|edit)(?=\s|$)/.exec(rest);
  const args = command ? rest.slice(command[1].length).trim() : "";
  if (command && command[1] === "edit") {
    return args ? {action: "edit", objective: args} : {error: uiText("请在 /goal edit 后输入新的目标内容。")};
  }
  if (command && !args) return {action: command[1]};
  return {action: "set", objective: rest};
}

function submitCodexGoal(action, objective, finished, expected) {
  const session = state.current;
  const id = codexGoalThreadId(session);
  if (!id) return finished(uiText("当前会话还没有可用的会话 ID，请等 Codex 就绪后重试。"));
  const view = activeView;
  const payload = {id, action};
  if (action === "set" || action === "edit") payload.objective = objective;
  if (expected !== undefined) payload.expected = expected;
  api("/api/codex-goal", {host: session.host || state.host, data: payload}).then(result => {
    view.goalCache = {id, goal: result.goal ?? null, at: Date.now()};
    notice(result.replaced ? uiText("已替换 Codex 目标并重新计时。") : {
      set: uiText("已设置 Codex 目标。"), edit: uiText("已更新 Codex 目标。"), pause: uiText("已暂停 Codex 目标。"),
      resume: uiText("已恢复 Codex 目标。"), clear: uiText("已清除 Codex 目标。"),
    }[action] || uiText("已更新 Codex 目标。"));
    if (Conversation.session === session) Conversation.readLatest(true);
    finished("", result);
  }, (error) => {
    if (view.goalCache?.id === id) delete view.goalCache.at;
    finished(error?.message || uiText("目标操作失败。"));
  });
}

function submitClaudeGoalCommand(command, finished) {
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(command)) return finished(uiText("目标含有控制字符，请检查粘贴内容。"));
  const objective = command.slice("/goal".length).trim().replace(/\r\n?/g, "\n");
  if (objective.length > 4000) return finished(uiText("Claude 目标内容不能超过 4000 个字符。"));
  const view = activeView;
  const session = state.current;
  const channel = socket;
  if (session?.kind !== "claude" || !session.attached || channel?.readyState !== WebSocket.OPEN ||
      view.submission || view.slashInFlight || Approval.edit || Approval.current) {
    return finished(uiText("请先连接 Claude 并处理当前请求。"));
  }
  // Claude folds a long paste into a placeholder. Type the command first so
  // the slash stays visible and only the objective can become a paste chip.
  let stage = "ready";
  const deadline = performance.now() + 5000;
  view.slashInFlight = true;
  updateConnectionControls();
  const finish = (error) => {
    clearTimeout(view.draftTimer);
    view.cancelGoal = null;
    view.slashInFlight = false;
    if (view === activeView) updateConnectionControls();
    if (!error) notice(uiText("已向 Claude 终端提交 /goal。"));
    finished(error);
  };
  view.cancelGoal = () => finish(uiText("提交已中止，请核对 Claude 输入框。目标已保留。"));
  const step = () => {
    if (view !== activeView || session !== state.current || view.socket !== channel ||
        channel.readyState !== WebSocket.OPEN || Approval.edit || Approval.current || view.nativeLocked) {
      return view.cancelGoal();
    }
    const editor = !view.terminalWrites && claudeComposer(view.terminal);
    if (performance.now() >= deadline) return finish(stage === "ready"
      ? uiText("未找到空闲的 Claude 输入框，请检查终端里的草稿或提示。")
      : uiText("未确认完整的 /goal，未按回车。请在终端核对，目标已保留。"));
    if (editor && !requiresTerminalInput(view, "claude")) {
      if (stage === "ready" && editor.empty) {
        if (!inputBytes(objective ? "/goal " : "/goal", view)) return view.cancelGoal();
        stage = objective ? "prefix" : "confirm";
      } else if (stage === "prefix" && /^\/goal(?:\s+\[<condition> \| clear\])?$/.test(editor.text)) {
        if (!inputBytes("\x1b[200~" + objective + "\x1b[201~", view)) return view.cancelGoal();
        stage = "confirm";
      } else if (stage === "confirm") {
        const echo = editor.text.match(/^\/goal(?:\s+([\s\S]+))?$/);
        const body = echo?.[1] || "";
        const compact = value => value.replace(/\s+/g, "");
        if (echo && (compact(body) === compact(objective) ||
            (objective && /^\[Pasted text #\d+(?: \+\d+ lines?)?\]$/.test(body)))) {
          if (!inputBytes(keys.Enter, view)) return view.cancelGoal();
          return finish("");
        }
      }
    }
    view.draftTimer = setTimeout(step, 70);
  };
  step();
}

function submitCodexCommand(command, atPrompt, finished) {
  const kind = "codex", name = "Codex";
  if (state.current?.kind !== kind || !emptyNativePrompt() || Approval.edit) {
    return finished(uiText("请等 {0} 回到空输入框，并处理完当前请求。", name));
  }
  const view = activeView;
  const channel = socket;
  // Paste the complete slash command. Enter may submit plain text if the paste was interrupted.
  if (!inputBytes("\x1b[200~" + command.trim().replace(/\r\n?/g, "\n") + "\x1b[201~")) {
    return finished(uiText("终端已断开，命令未确认。"));
  }
  view.slashInFlight = true;
  updateConnectionControls();
  const deadline = performance.now() + 5000;
  const finish = (error = "") => {
    view.slashInFlight = false;
    if (view === activeView) updateConnectionControls();
    finished(error);
  };
  const commit = () => {
    if (view.socket !== channel || channel.readyState !== WebSocket.OPEN) return finish(uiText("终端已断开，命令未确认。"));
    if (view.nativeLocked || requiresTerminalInput(view, kind)) {
      return finish(uiText("请先处理 {0} 的当前提示。", name));
    }
    if (!view.terminalWrites && atPrompt() && inputBytes(keys.Enter, view)) return finish();
    if (performance.now() >= deadline) return finish(uiText("未在 {0} 输入框中确认命令，请检查终端。", name));
    view.draftTimer = setTimeout(commit, 70);
  };
  view.draftTimer = setTimeout(commit, 350);
}

function interruptSession() {
  activeView.cancelGoal?.();
  clearTimeout(activeView.draftTimer);
  if (activeView.submission) failSubmission(uiText("已发送中断，尚未确认的输入已保留。"));
  activeView.slashInFlight = false;
  updateConnectionControls();
  inputBytes(keys.CtrlC);
}

function exitCurrentSession() {
  const current = state.current;
  if (!current?.attached || current.kind === "shell" || socket?.readyState !== WebSocket.OPEN) return;
  const channel = socket;
  function requestExit() {
    // A reconnect or a tab switch while the dialog is open invalidates consent.
    if (state.current !== current || socket !== channel || !current.attached || channel.readyState !== WebSocket.OPEN) return;
    const ready = emptyNativePrompt();
    displayMode("terminal", false);
    if (ready) sendSlash("exit");
    else notice(uiText("请等终端回到空输入框，再输入 /exit。"));
  }
  if ($("exit-confirm")) return;

  // Older workspaces supply their own index.html. Create the dialog on demand.
  const dialog = element("dialog");
  dialog.id = "exit-confirm";
  const heading = element("div", "dialog-heading");
  const title = element("h2", "", uiText("确定退出当前会话？"));
  title.id = "exit-confirm-title";
  dialog.setAttribute("aria-labelledby", title.id);
  heading.append(title);
  const body = element("div", "dialog-body");
  body.append(element("strong", "", [hostLabel(current.host), kindName[current.kind], current.title].filter(Boolean).join(" · ")),
    element("p", "", uiText("将向此会话发送 /exit，可能中断正在运行的任务。若想让任务继续运行，请取消并关闭会话标签。")));
  const footer = element("div", "dialog-footer");
  const cancel = button(uiText("取消"), "secondary", () => dialog.close());
  cancel.autofocus = true;
  footer.append(cancel, button(uiText("退出会话"), "danger", () => dialog.close("exit")));
  dialog.append(heading, body, footer);
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (dialog.returnValue === "exit") requestExit();
  }, {once: true});
  document.body.append(dialog);
  dialog.showModal();
}

const keys = { Escape: "\x1b", Tab: "\t", Up: "\x1b[A", Down: "\x1b[B", Left: "\x1b[D",
  Right: "\x1b[C", CtrlC: "\x03", CtrlD: "\x04", Enter: "\r" };
// Both CLIs bind Ctrl+J to newline, including on tmux versions that collapse Shift+Enter.
const shiftedKeys = { Tab: "\x1b[Z", Up: "\x1b[1;2A", Down: "\x1b[1;2B",
  Left: "\x1b[1;2D", Right: "\x1b[1;2C", Enter: "\n" };

const controlCodes = {"/": "\x1f", "7": "\x1f", "_": "\x1f", " ": "\x00", "@": "\x00",
  "[": "\x1b", "\\": "\x1c", "]": "\x1d", "^": "\x1e", "?": "\x7f"};
const controlArrows = {Up: "A", Down: "B", Right: "C", Left: "D"};

function controlCharacter(key) {
  if (/^[a-z]$/i.test(key)) return String.fromCharCode(key.toUpperCase().charCodeAt(0) - 64);
  return controlCodes[key];
}

function setTerminalControl(active) {
  $("terminal-ctrl").setAttribute("aria-pressed", String(active));
  $("terminal-ctrl-slash").hidden = !active;
}

function terminalControlActive() {
  return $("terminal-ctrl").getAttribute("aria-pressed") === "true";
}

function sendControlCharacter(key) {
  if (!terminalControlActive()) return false;
  const value = controlCharacter(key);
  if (value === undefined) return false;
  setTerminalControl(false);
  inputBytes(value);
  return true;
}

function codexSideState(lines) {
  const hint = lines.slice(-16).join(" ");
  if (/\bSide(?:\s+\d+\/\d+)?\s+from\s+(?:the\s+)?(?:main|parent)\b/i.test(hint)) return "active";
  if (/\bSide starting\.\.\.|Waiting for startup\b.{0,100}\besc\b.{0,30}\bcancel\b/i.test(hint)) return "starting";
  return "";
}

function showTerminalShift() {
  $("terminal-shift").setAttribute("aria-pressed", Boolean(shiftHeld || shiftLatched));
}

function resetTerminalShift() {
  setTerminalControl(false);
  shiftHeld = null;
  shiftLatched = false;
  showTerminalShift();
}

function sendTerminalKey(key, physicalShift) {
  if (key === "Shift") {
    shiftLatched = !shiftLatched;
  } else {
    const shifted = shiftHeld || shiftLatched || physicalShift;
    if (shiftHeld) shiftHeld.used = true;
    shiftLatched = false;
    const controlled = terminalControlActive();
    const arrow = controlArrows[key];
    setTerminalControl(false);
    inputBytes((controlled && arrow && `\x1b[1;${shifted ? 6 : 5}${arrow}`) ||
      (shifted && shiftedKeys[key]) || keys[key]);
  }
  showTerminalShift();
}

$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("login-error").textContent = "";
  const submit = event.currentTarget.querySelector("button");
  submit.disabled = true;
  try {
    await api("/api/login", {data: {key: $("access-key").value}});
    $("access-key").value = "";
    await workspace();
  } catch (error) { $("login-error").textContent = error.message; }
  finally { submit.disabled = false; }
});
$("rename-current").addEventListener("click", () => showSessionRename(state.current, state.current?.host));
$("rename-form").addEventListener("submit", renameSession);
$("rename-input").addEventListener("input", (event) => event.target.setCustomValidity(""));
// Native navigation delegates open external links in the system browser.
if (nativeClient) {
  $("logout-web").remove();
} else {
  $("logout-web").hidden = false;
  $("logout-web").addEventListener("click", async () => {
    try {
      await api("/api/logout", {data: {}});
      $("input-dialog").close();
      loginView();
    } catch (error) { notice(error.message, true); }
  });
}
$("refresh").addEventListener("click", () => loadCatalog(true));
$("search").addEventListener("input", searchInputs);
$("descendants").addEventListener("change", () => {
  saveWorkspaceLocation();
  render();
});
$("clear-path").addEventListener("click", () => setPath(""));
$("browse").addEventListener("click", () => showFolders());
$("favorite-current").addEventListener("click", toggleFavorite);
$("new-codex").addEventListener("click", () => start("codex", "new"));
$("new-claude").addEventListener("click", () => start("claude", "new"));
$("new-agy").addEventListener("click", () => start("agy", "new"));
$("new-shell").addEventListener("click", () => start("shell", "new"));
$("consult-launch").checked = state.consultMcp = stored("bridge-consult-launch", true);
$("consult-launch").onchange = () => {
  state.consultMcp = $("consult-launch").checked;
  remember("bridge-consult-launch", state.consultMcp);
};
function applyAgentVisibility(values) {
  hiddenAgents = agentKinds.filter(kind => Array.isArray(values) && values.includes(kind));
  remember("bridge-hidden-agents", hiddenAgents);
  const primary = agentKinds.find(kind => !hiddenAgents.includes(kind)) || "shell";
  for (const kind of [...agentKinds, "shell"]) {
    const hidden = hiddenAgents.includes(kind);
    const button = $("new-" + kind);
    button.hidden = hidden;
    button.classList.toggle("primary", kind === primary);
    button.classList.toggle("secondary", kind !== primary);
    $("filters").querySelector('[data-filter="' + kind + '"]').hidden = hidden;
    if (kind !== "shell") $("show-" + kind).checked = !hidden;
  }
  if (hiddenAgents.includes(state.filter)) updateFilter("all");
}

$("agent-visibility").addEventListener("change", () => {
  applyAgentVisibility(agentKinds.filter(kind => !$("show-" + kind).checked));
  sendNativeDisplaySettings();
});
function updateFilter(filter) {
  state.filter = filter;
  for (const node of $("filters").children) node.setAttribute("aria-pressed", node.dataset.filter === filter);
  render();
}
$("filters").addEventListener("click", (event) => {
  const filter = event.target.dataset.filter;
  if (filter) updateFilter(filter);
});
$("go-path").addEventListener("submit", (event) => { event.preventDefault(); navigateFolderSelection(); });
$("path-input").addEventListener("input", filterDirectory);
$("path-input").addEventListener("keydown", moveFolderHighlight);
$("folders").addEventListener("close", () => {
  clearTimeout(folderTimer);
  state.directoryLoad++;
});
$("up").addEventListener("click", () => openDirectory(state.directory?.parent || "/"));
$("home").addEventListener("click", () => openDirectory("~"));
$("hidden-folders").addEventListener("change", filterDirectory);
$("choose-directory").addEventListener("click", () => {
  if (!state.directory || $("choose-directory").disabled) return;
  const path = state.directory.path;
  setPath(path);
  $("folders").close();
  const next = state.nextKind;
  if (typeof next === "string") start(next, "new", null, path);
  else if (next) start(next.kind, next.mode, next.session, path, next.after);
});
for (const node of document.querySelectorAll("[data-close]")) node.addEventListener("click", () => $(node.dataset.close).close());
$("show-list").addEventListener("click", window.workspaceBack);
document.addEventListener("pointerdown", event => {
  if (!event.target.closest("#sidebar, #project-toggle, dialog")) closeFocusProject();
}, true);
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !document.querySelector("dialog[open]") && closeFocusProject()) {
    event.preventDefault();
    event.stopImmediatePropagation();
    $("project-toggle").focus({preventScroll: true});
  }
}, true);
window.workspaceToggleSidebar = () => {
  if (!$("workspace").hidden && !mobileWorkspace.matches && !$("workspace").classList.contains("focus-layout")
      && !document.querySelector("dialog[open]")) $("project-toggle").click();
};
$("project-toggle").addEventListener("click", () => {
  const classes = $("workspace").classList;
  const switched = classes.contains("hosts-open") || classes.contains("files-open");
  if (classes.contains("hosts-open")) $("rail-hosts").click();
  if (switched) {
    FileBrowser.close(false);
    if (!classes.contains("project-collapsed")) return;
  }
  toggleWorkspacePanel("project");
});
$("session-info-toggle").addEventListener("click", () => toggleWorkspacePanel("info"));
$("focus-enter").addEventListener("click", () => {
  setFocusLayout(true);
  if (!focusLayout) return;
  if (displayClient === "mac" || displayClient === "windows") {
    // Only a deliberate action enters a macOS Space, never restoring or syncing a tab.
    if (displayClient === "mac") window.webkit?.messageHandlers?.workspaceFocus?.postMessage("present");
    if ($("chat-pane").hidden) terminal?.focus();
    else $("chat-scroll").focus({preventScroll: true});
  } else $("focus-exit").focus({preventScroll: true});
});
$("focus-exit").addEventListener("click", () => {
  setFocusLayout(false);
  $("focus-enter").focus({preventScroll: true});
});
window.workspaceToggleFocus = () => {
  if (!document.querySelector("dialog[open]")) $(focusLayout ? "focus-exit" : "focus-enter").click();
};
window.workspaceExitFocus = () => setFocusLayout(false);
$("reconnect").addEventListener("click", () => {
  const session = state.current;
  if (!session) return;
  if (canRefreshConversation(session)) {
    if (Conversation.session === session) void Conversation.readLatest();
    return;
  }
  activeView.retries = 0;
  if (socket?.readyState === WebSocket.OPEN) connect();
  else primarySession(session);
});
$("view-conversation").addEventListener("click", () => displayMode("chat"));
$("view-terminal").addEventListener("click", () => displayMode("terminal"));
$("expand-terminal-panel").addEventListener("click", () => displayMode("terminal"));
$("collapse-terminal-panel").addEventListener("click", () => displayMode("chat"));
$("resume-current").addEventListener("click", () => {
  if (state.current) primarySession(state.current);
});
$("fork-current").addEventListener("click", () => {
  if (state.current?.id) start(state.current.kind, "fork", state.current);
});
// These panels stay attached to the action that opened them, even when
// switching between a compact keyboard and a full desktop layout.
let actionPanel;
function positionActionPanel() {
  if (!actionPanel?.dialog.open) return;
  const {dialog, anchor} = actionPanel;
  const rect = anchor.getBoundingClientRect();
  const viewport = window.visualViewport;
  const height = viewport?.height || innerHeight;
  const top = viewport?.offsetTop || 0;
  const room = rect.top - top - 14;
  const sheet = innerWidth <= 740 || room < 160;
  dialog.classList.toggle("bottom-sheet", sheet);
  dialog.style.left = Math.max(8, Math.min(innerWidth - dialog.offsetWidth - 8,
    (sheet ? innerWidth : rect.left + rect.right) / 2 - dialog.offsetWidth / 2)) + "px";
  dialog.style.bottom = Math.max(0, innerHeight - (sheet ? top + height : rect.top - 7)) + "px";
  dialog.style.maxHeight = Math.min(height * .8, sheet ? height : room) + "px";
}

function showActionPanel(dialog, anchor, dismiss) {
  if (actionPanel?.dialog.open && actionPanel.dialog !== dialog) actionPanel.dismiss();
  actionPanel = {dialog, anchor, dismiss};
  dialog.classList.add("action-panel");
  anchor.setAttribute("aria-expanded", "true");
  dialog.show();
  positionActionPanel();
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    anchor.setAttribute("aria-expanded", "false");
    if (actionPanel?.dialog === dialog) actionPanel = null;
  }, {once: true});
}

document.addEventListener("pointerdown", event => {
  if (actionPanel?.dialog.open && !actionPanel.dialog.contains(event.target) &&
      !actionPanel.anchor.contains(event.target)) actionPanel.dismiss();
}, true);
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || !actionPanel?.dialog.open || event.isComposing) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  actionPanel.dismiss();
}, true);
window.addEventListener("resize", positionActionPanel);
window.visualViewport?.addEventListener("resize", positionActionPanel);
$("footer-actions").addEventListener("scroll", positionActionPanel);
$("agent-more").addEventListener("click", () => AgentControls.open("more"));
$("agent-close").addEventListener("click", () => AgentControls.close(true));
$("agent-dialog").addEventListener("cancel", event => { event.preventDefault(); AgentControls.close(true); });
$("agent-dialog").addEventListener("close", () => { if (!$("agent-dialog").open) AgentControls.close(); });
$("shortcut-model").addEventListener("click", () => {
  if (!AgentControls.resumeCodexPicker()) AgentControls.open("model");
});
$("shortcut-effort").addEventListener("click", () => AgentControls.open("effort"));
$("shortcut-usage").addEventListener("click", () => AgentControls.open("usage"));
$("shortcut-agy-fork").addEventListener("click", () => runSessionShortcut("fork"));
$("shortcut-fast").addEventListener("click", () => AgentControls.open("fast"));
let goalPanel = null;

function goalDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const total = Math.floor(seconds);
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    .map(n => String(n).padStart(2, "0")).join(":");
}

function goalPanelCurrent(panel) {
  return panel === goalPanel && $("goal-dialog").open && panel.session === state.current &&
    (panel.claude || panel.id === codexGoalThreadId(panel.session));
}

function updateGoalClock(panel) {
  clearTimeout(panel.clock);
  if (!goalPanelCurrent(panel) || $("goal-current").hidden) return;
  const goal = panel.goal;
  const cache = activeView.goalCache;
  const running = goal.status === "active" && Number.isFinite(goal.timeUsedSeconds) &&
    goal.timeUsedSeconds >= 0 && cache?.goal === goal;
  const now = Date.now();
  const elapsed = running ? Math.max(0, now - (cache.clockAt ?? cache.at ?? now)) : 0;
  const seconds = running ? goal.timeUsedSeconds + elapsed / 1000 : goal.timeUsedSeconds;
  $("goal-elapsed").textContent = uiText("累计运行 {0}", goalDuration(seconds));
  if (!running) return;
  panel.clock = setTimeout(() => updateGoalClock(panel), 1000 - elapsed % 1000);
  // The RPC may start a temporary app-server. Only recheck a visible, idle summary.
  if (!document.hidden && panel.mode === "summary" && !panel.busy && !cache.pending &&
      now - (panel.lastCheck ?? cache.at) >= 30000) {
    panel.lastCheck = now;
    void readGoalPanel(panel, false, true);
  }
}

function renderGoalPanel(panel, mode, error = "") {
  if (!goalPanelCurrent(panel)) return;
  panel.mode = mode;
  const {goal, claude, busy} = panel;
  const compose = mode === "compose";
  const summary = mode === "summary";
  const clearing = mode === "clear";
  const paused = goal?.status === "paused";
  $("goal-heading").textContent = claude ? uiText("设置 Claude 目标") : uiText("Codex 目标");
  $("goal-error").textContent = error;
  $("goal-loading").hidden = mode !== "loading" && !panel.refreshing;
  $("goal-loading").textContent = panel.refreshing ? uiText("上次读取的目标 · 正在核对…") : uiText("正在读取目标…");
  $("goal-receipt").hidden = !summary || goal?.status !== "active" || panel.refreshing || Boolean(error);
  $("goal-refresh").hidden = claude || compose || clearing || mode === "loading";
  $("goal-current").hidden = !goal || compose || mode === "loading";
  updateGoalClock(panel);
  $("goal-management").hidden = !summary;
  $("goal-confirm").hidden = !clearing;
  $("goal-editor").hidden = !compose;
  $("goal-input").disabled = !compose || busy;
  $("goal-input-label").textContent = goal ? uiText("新目标") : uiText("目标内容");
  $("goal-replace-note").hidden = !goal;
  $("goal-submit").textContent = goal ? uiText("替换并重新计时") : uiText("发送目标");
  $("goal-back").textContent = goal ? uiText("返回") : uiText("取消");
  if (goal) {
    const statuses = {active: "进行中", paused: "已暂停", complete: "已完成", blocked: "受阻",
      usage_limited: "用量受限", budget_limited: "预算受限", failed: "无法完成"};
    $("goal-status").textContent = uiText(statuses[goal.status] || goal.status);
    const created = Number(goal.createdAt);
    $("goal-created").textContent = created > 0
      ? uiText("创建于 {0}", new Date(created < 1e11 ? created * 1000 : created).toLocaleString(uiLanguage.locale)) : "";
    if ($("goal-objective").textContent !== goal.objective) {
      $("goal-objective").textContent = goal.objective;
      $("goal-objective").scrollTop = 0;
    }
    $("goal-toggle").hidden = !paused && goal.status !== "active";
    $("goal-toggle").textContent = paused ? uiText("恢复目标") : uiText("暂停目标");
  }
  for (const control of $("goal-form").querySelectorAll("button")) control.disabled = busy;
  $("goal-submit").disabled = !compose || busy;
  $("goal-refresh").disabled = busy;
  positionActionPanel();
}

async function readGoalPanel(panel, reuse = false, background = false) {
  if (!goalPanelCurrent(panel) || panel.busy) return;
  const view = activeView;
  const cache = view.goalCache?.id === panel.id ? view.goalCache : (view.goalCache = {id: panel.id});
  if (reuse && cache.at && Date.now() - cache.at < 3000) {
    panel.goal = cache.goal;
    renderGoalPanel(panel, panel.goal ? "summary" : "compose");
    return;
  }
  if (!background) {
    panel.busy = true;
    panel.goal = cache.goal;
    panel.refreshing = Boolean(cache.goal);
    renderGoalPanel(panel, panel.refreshing ? "summary" : "loading");
  }
  try {
    if (!panel.id) throw new Error(uiText("当前会话还没有可用的会话 ID，请等 Codex 就绪后重试。"));
    cache.pending ??= api("/api/codex-goal", {host: panel.session.host || state.host, data: {id: panel.id, action: "get"}})
      .finally(() => { delete cache.pending; });
    const result = await cache.pending;
    if (background && (!goalPanelCurrent(panel) || panel.busy || panel.mode !== "summary" ||
        view.goalCache !== cache)) return;
    if (result?.goal !== null && (result?.goal?.threadId !== panel.id || !result.goal.revision)) {
      throw new Error(uiText("请升级远程工作台后再管理目标。"));
    }
    // A repeated server snapshot (often zero just after set) must not restart the clock.
    const at = Date.now();
    const unchanged = result.goal && cache.goal?.revision === result.goal.revision &&
      cache.goal.timeUsedSeconds === result.goal.timeUsedSeconds;
    cache.clockAt = unchanged ? cache.clockAt ?? cache.at ?? at : at;
    Object.assign(cache, {goal: result.goal, at});
    if (!goalPanelCurrent(panel)) return;
    panel.busy = panel.refreshing = false;
    panel.lastCheck = at;
    panel.goal = view.goalCache.goal;
    renderGoalPanel(panel, panel.goal ? "summary" : "compose");
  } catch (error) {
    if (background) return;
    delete cache.at;
    panel.busy = panel.refreshing = false;
    panel.goal = null;
    renderGoalPanel(panel, "error", error.message);
  }
}

function openGoalPanel() {
  const dialog = $("goal-dialog");
  if (dialog.open) return dialog.close();
  if (goalTarget !== state.current) $("goal-input").value = "";
  goalTarget = state.current;
  const claude = goalTarget.kind === "claude";
  const panel = goalPanel = {session: goalTarget, claude, busy: false, id: claude ? null : codexGoalThreadId(goalTarget)};
  $("goal-editor").hidden = !claude;
  $("goal-objective").textContent = "";
  showActionPanel(dialog, $("shortcut-goal"), () => dialog.close());
  if (claude) renderGoalPanel(panel, "compose");
  else void readGoalPanel(panel, true);
}

function changeGoal(action, objective) {
  const panel = goalPanel;
  if (!panel || panel.busy || !goalPanelCurrent(panel) || $("shortcut-goal").disabled) return;
  panel.busy = true;
  renderGoalPanel(panel, panel.mode);
  const finished = (error, result) => {
    if (!goalPanelCurrent(panel)) {
      if (error) notice(error, true);
      return;
    }
    panel.busy = false;
    if (error) {
      renderGoalPanel(panel, panel.mode, error);
      $("goal-refresh").hidden = panel.claude;
      return;
    }
    if (action === "set" && $("goal-input").value.trim() === objective) $("goal-input").value = "";
    if (!panel.claude && result?.goal) {
      panel.lastCheck = Date.now();
      panel.goal = result.goal;
      renderGoalPanel(panel, "summary");
    } else $("goal-dialog").close();
  };
  if (panel.claude) submitClaudeGoalCommand(`/goal ${objective}`, finished);
  else submitCodexGoal(action, objective, finished, panel.goal?.revision || "none");
}

$("shortcut-goal").addEventListener("click", openGoalPanel);
$("goal-dialog").addEventListener("close", () => {
  if ($("goal-dialog").open) return;
  clearTimeout(goalPanel?.clock);
  goalPanel = null;
  openSessions.get(goalTarget)?.cancelGoal?.();
});
function draftGoalReminder() {
  const panel = goalPanel;
  if (!panel || !goalPanelCurrent(panel) || panel.busy || panel.mode !== "summary" ||
      panel.goal?.status !== "active" || $("shortcut-goal").disabled) return;
  const message = $("message");
  if (message.value) {
    $("goal-error").textContent = uiText("输入框已有草稿，请先处理后再拟提醒。");
    return;
  }
  message.value = uiText("请核对当前目标，简要回复你理解的要求和接下来的安排。") + "\n\n" + panel.goal.objective;
  $("goal-dialog").close();
  resizeDraft();
  message.focus();
}

$("goal-remind").addEventListener("click", draftGoalReminder);
$("goal-refresh").addEventListener("click", () => readGoalPanel(goalPanel));
$("goal-toggle").addEventListener("click", () => changeGoal(goalPanel.goal.status === "paused" ? "resume" : "pause"));
$("goal-clear").addEventListener("click", () => renderGoalPanel(goalPanel, "clear"));
$("goal-clear-confirm").addEventListener("click", () => changeGoal("clear"));
$("goal-clear-cancel").addEventListener("click", () => renderGoalPanel(goalPanel, "summary"));
$("goal-replace").addEventListener("click", () => {
  renderGoalPanel(goalPanel, "compose");
  $("goal-input").focus();
});
$("goal-back").addEventListener("click", () => {
  if (goalPanel.goal) renderGoalPanel(goalPanel, "summary");
  else $("goal-dialog").close();
});
$("goal-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if ($("goal-submit").disabled) return;
  const input = $("goal-input");
  const objective = input.value.trim();
  if (goalTarget !== state.current) {
    $("goal-error").textContent = uiText("当前会话已切换，请回到原会话后发送。");
    return;
  }
  const claude = state.current?.kind === "claude";
  const management = claude
    ? /^(?:clear|stop|off|reset|none|cancel|edit|pause|resume)$/
    : /^(?:clear|edit|pause|resume)$/;
  if (!objective || management.test(objective)) {
    $("goal-error").textContent = objective ? uiText("请输入目标描述。管理命令可在对话输入框中发送。") : uiText("请输入目标内容。");
    return;
  }
  if (claude && objective.length > 4000) {
    $("goal-error").textContent = uiText("Claude 目标内容不能超过 4000 个字符。");
    return;
  }
  $("goal-error").textContent = "";
  changeGoal("set", objective);
});

$("terminal-ctrl").addEventListener("click", () => {
  const active = !terminalControlActive();
  setTerminalControl(active);
  if (active) terminal?.focus();
});
$("terminal-ctrl-slash").addEventListener("click", () => sendControlCharacter("/"));
SideChat.init();
$("terminal").addEventListener("keydown", (event) => {
  if (!event.isComposing && !event.metaKey && !event.altKey && !event.ctrlKey &&
      sendControlCharacter(event.key)) {
    event.preventDefault();
    event.stopPropagation();
  }
}, true);
$("terminal").addEventListener("beforeinput", (event) => {
  if (event.inputType === "insertText" && event.cancelable && sendControlCharacter(event.data || "")) {
    event.preventDefault();
    event.stopPropagation();
  }
}, true);
$("terminal-shift").addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || shiftHeld) return;
  shiftHeld = {pointer: event.pointerId, start: event.timeStamp, used: false};
  event.currentTarget.setPointerCapture(event.pointerId);
  showTerminalShift();
});
$("terminal-shift").addEventListener("pointerup", (event) => {
  if (shiftHeld?.pointer !== event.pointerId) return;
  shiftLatched = !shiftHeld.used && event.timeStamp - shiftHeld.start < 350 && !shiftLatched;
  shiftHeld = null;
  showTerminalShift();
});
$("terminal-shift").addEventListener("lostpointercapture", (event) => {
  if (shiftHeld?.pointer === event.pointerId) resetTerminalShift();
});
$("terminal-shift").addEventListener("contextmenu", (event) => event.preventDefault());
$("keys").addEventListener("pointerdown", (event) => {
  if (event.button === 0 && (keys[event.target.dataset.key] || event.target.id === "terminal-ctrl-slash") && document.activeElement === terminal?.textarea) {
    event.preventDefault();
  }
});
$("keys").addEventListener("pointerup", (event) => {
  const key = event.target.dataset.key;
  if (event.button !== 0 || !keys[key]) return;
  if (document.elementFromPoint(event.clientX, event.clientY) === event.target) {
    sendTerminalKey(key, event.shiftKey);
  }
});
$("keys").addEventListener("click", (event) => {
  const key = event.target.dataset.key;
  if (event.detail === 0 && (key === "Shift" || keys[key])) sendTerminalKey(key, event.shiftKey);
});
$("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  const message = $("message");
  const text = (typeof Collaboration !== "undefined" && Collaboration.wire()) || message.value;
  if (!text) return;
  if (activeView.firstFrameTimer) return notice(uiText("终端连接中，输入已保留。"));
  if (socket?.readyState !== WebSocket.OPEN) {
    notice(uiText("终端已断开，请重新连接。"), true);
    return;
  }
  if (activeView.sideChat) return;
  if (state.current?.kind === "shell") {
    terminal.paste(text);
    if (inputBytes("\r")) {
      message.value = "";
      resizeDraft();
    }
    return;
  }
  if (activeView.codexUpdate) {
    notice(uiText("Codex 正在等待更新选择，请在终端中处理。输入已保留。"));
    return;
  }
  if (waitingForCodex()) {
    notice(uiText("Codex 正在启动，输入已保留。看到已连接后即可发送。"));
    return;
  }
  if (waitingForAgy()) {
    notice(uiText("AGY 正在启动，输入已保留。"));
    return;
  }
  if (activeView.submission || activeView.slashInFlight || activeView.agentLock) return;
  if (activeView.nativeLocked) {
    displayMode("command");
    return;
  }
  const fromChat = $("terminal-wrap").hidden;
  const view = activeView;
  if (/^\/btw(?:\s|$)/i.test(text.trim())) {
    SideChat.open(text.trim().slice(4).trim(), text);
    return;
  }
  const codexGoal = state.current?.kind === "codex" ? parseCodexGoal(text) : null;
  const codexModel = text.trim() === "/model";
  if (state.current?.kind === "codex" && (codexGoal || codexModel)) {
    const finished = (error) => {
      if (error) notice(error, true);
      else if (view === activeView && message.value === text) {
        message.value = "";
        resizeDraft();
      } else if (view !== activeView && view.draft === text) view.draft = "";
    };
    if (codexModel && fromChat) {
      if (!AgentControls.resumeCodexPicker()) AgentControls.open("model");
      if (AgentControls.current?.command === "model" && !AgentControls.current.error) finished("");
    } else if (codexModel) submitCodexModel(finished);
    else if (codexGoal.error) finished(codexGoal.error);
    else if (codexGoal.action === "panel") { openGoalPanel(); finished(""); }
    else if (!view.goalSubmitting) {
      view.goalSubmitting = true;
      submitCodexGoal(codexGoal.action, codexGoal.objective, error => {
        view.goalSubmitting = false;
        finished(error);
      });
    }
    return;
  }
  if (state.current?.kind === "claude" && /^\/goal(?=\s|$)/.test(text.trim())) {
    const rest = text.trim().slice("/goal".length).trim();
    if (/^(?:edit|pause|resume)(?:\s|$)/.test(rest)) {
      notice(uiText("Claude 原生 /goal 不支持 pause/resume/edit；可发送 /goal <新目标> 替换，或用 /goal clear 清除。"), true);
      return;
    }
    const finished = (error) => {
      if (error) notice(error, true);
      else if (view === activeView && message.value === text) {
        message.value = "";
        resizeDraft();
      } else if (view !== activeView && view.draft === text) view.draft = "";
    };
    submitClaudeGoalCommand(text.trim(), finished);
    return;
  }
  const slash = text.trimStart().startsWith("/") && !text.includes("\n");
  if (fromChat && (activeView.terminalAttention || Approval.current || Approval.edit || agentMenu(terminalScreen(),state.current.kind))) {
    // Recover an existing picker without submitting the draft to the CLI.
    if (!AgentControls.resumeCodexPicker() && !Approval.current && !Approval.edit) {
      activeView.screenAttention = true;
      setAttention();
    }
    notice(uiText("请先处理当前请求，输入已保留。"));
    return;
  }
  const connection = socket;
  clearTimeout(view.draftTimer);
  if (slash) {
    if (fromChat) displayMode("command");
    sendSlash(text.trimStart().slice(1));
  } else {
    const pending = {
      session: state.current, token: state.current.token, id: state.current.id, text, draftText: message.value,
      socket: connection, draftRevision: view.draftRevision, started: Date.now() + serverClockOffset, committed: null,
      known: new Set([...(Conversation.page?.anchors || []), ...(Conversation.page?.queued || []),
        ...(Conversation.page?.receipts || []), ...(Conversation.codexTail?.receipts || [])].map((entry) => entry.id)),
    };
    if (pending.session.kind === "codex") {
      const lines = terminalScreen(view.terminal);
      pending.queuedBefore = terminalMessageMatches(codexQueuedMessages(lines) || [], text);
      const frame = codexSubmissionFrame(view.terminal, lines);
      pending.submittedBefore = frame ? terminalMessageMatches(frame.messages, text) : null;
    } else if (pending.session.kind === "agy") pending.agyEcho = agySubmissionBaseline(view, text);
    for (const key of view.recentReceipts || []) pending.known.add(key);
    Delivery.start(view, pending, fromChat);
    return;
  }
  message.value = "";
  resizeDraft();
});
$("receipt-dismiss").addEventListener("click", () => {
  activeView.unconfirmed = null;
  updateConnectionControls();
  Delivery.changed();
});
$("end-submission-wait").addEventListener("click", () => {
  if (!activeView.submission?.waiting) return;
  clearSubmission(activeView);
  updateConnectionControls();
  notice(uiText("已结束等待，原文保留。再次发送前请核对终端。"));
});
$("message").addEventListener("input", () => {
  activeView.draftRevision = (activeView.draftRevision || 0) + 1;
  resizeDraft();
});
$("message").addEventListener("compositionstart", () => { composingMessage = true; });
$("message").addEventListener("compositionend", () => { composingMessage = false; });
$("message").addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.shiftKey || event.repeat || event.isComposing
      || event.keyCode === 229 || composingMessage) return;
  const explicit = event.ctrlKey || event.metaKey;
  const macAgy = (displayClient === "mac" || displayClient === "windows") && state.current?.kind === "agy";
  if (!explicit && !macAgy && matchMedia("(max-width: 740px)").matches) return;
  event.preventDefault();
  $("composer").requestSubmit();
});
// This setting belongs to one Linux account, outside the native display
// preferences that are broadcast across hosts.
function bindAgentSettings() {
  const panel = $("agent-proxy"), fields = $("proxy-fields"), mode = $("proxy-mode");
  const ip = $("proxy-ip"), port = $("proxy-port"), status = $("proxy-status");
  const reload = $("proxy-reload");
  let request = 0, revision = null, commands = {}, loadedHost = null;
  function syncMode() {
    $("proxy-address").hidden = ip.disabled = port.disabled = mode.value !== "http";
  }
  function feedback(text, error = false) {
    status.classList.toggle("error", error);
    status.textContent = text;
  }
  async function exchange(data) {
    const generation = ++request, host = state.host;
    fields.disabled = true;
    reload.hidden = true;
    if ($("proxy-host").dataset) $("proxy-host").dataset.host = host;
    $("proxy-host").textContent = hostLabel(host) + uiText(" · 当前服务器账号的所有设备共享");
    feedback(data ? uiText("正在保存…") : uiText("正在读取…"));
    try {
      const saved = await api("/api/agent-settings", {host, data});
      if (generation !== request || host !== state.host) return;
      loadedHost = host;
      revision = saved.revision;
      const changed = data && agentKinds.some(kind => commands[kind] !== saved.commands[kind]);
      commands = saved.commands;
      for (const kind of agentKinds) $("launch-" + kind).value = commands[kind] || "";
      $("agent-commands").open = Object.keys(commands).length > 0;
      mode.value = saved.mode;
      ip.value = saved.ip || "127.0.0.1";
      port.value = saved.port || "";
      syncMode();
      fields.disabled = false;
      feedback(data ? uiText("已保存，新启动的 Agent 将使用此设置。") : "");
      if (changed) loadCatalog(true, true);
    } catch (error) {
      if (generation !== request || host !== state.host) return;
      const canEdit = data && error.status === 400;
      fields.disabled = !canEdit;
      reload.hidden = Boolean(canEdit);
      feedback(error.message, true);
    }
  }
  panel.addEventListener("toggle", () => {
    if (panel.open) exchange();
  });
  $("input-dialog").addEventListener("close", () => {
    if ($("input-dialog").open) return;
    request++;
    panel.open = false;
    fields.disabled = true;
  });
  reload.addEventListener("click", () => exchange());
  mode.addEventListener("change", syncMode);
  $("proxy-form").addEventListener("input", () => feedback(""));
  $("proxy-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (fields.disabled || revision === null || loadedHost !== state.host) return;
    const data = {mode: mode.value, revision, commands: {}};
    for (const kind of agentKinds) {
      const name = $("launch-" + kind).value.trim();
      if (name) data.commands[kind] = name;
    }
    if (mode.value === "http") {
      data.ip = ip.value.trim();
      data.port = Number(port.value);
    }
    exchange(data);
  });
}
bindAgentSettings();

function openDisplaySettings(scope) {
  if (scope !== "preview") {
    if (FileBrowser.opened() || mobileListVisible()) scope = "list";
    else if ($("chat-pane").hidden) scope = "terminal";
    else scope = state.current ? "conversation" : "list";
  }
  const dialog = $("input-dialog");
  $("agent-proxy").open = false;
  $("proxy-fields").disabled = true;
  for (const node of dialog.querySelectorAll("[data-scope]")) {
    node.hidden = !node.dataset.scope.split(" ").includes(scope);
  }
  dialog.dataset.scope = scope;
  $("input-title").textContent = uiText(scope === "preview" ? "文件预览设置" : "显示与输入设置");
  dialog.showModal();
}
$("input-settings").addEventListener("click", () => openDisplaySettings());
$("file-display-settings").addEventListener("click", () => openDisplaySettings("preview"));

function currentDefaultFontSize() {
  return displaySizes.base ?? defaultBaseFontSize;
}

function defaultTerminalFontSize() {
  const base = currentDefaultFontSize();
  return mobileWorkspace.matches ? Math.max(10, base - 4) : Math.max(10, base - 2);
}

function terminalFontSize() {
  return displaySizes.terminal ?? defaultTerminalFontSize();
}

function fitTerminalFont() {
  if (!terminal || terminal.options.fontSize === terminalFontSize()) return;
  terminal.options.fontSize = terminalFontSize();
  TerminalHistory.reset();
  dimensions();
  requestAnimationFrame(() => TerminalHistory.preload());
}

function applyDisplaySize(module) {
  const size = displaySizes[module];
  if (widthRanges[module]) displayOptions(module, displayChoices[module]);
  else $("size-" + module).value = size ?? "";
  if (module === "base") {
    for (const name of Object.keys(displayChoices)) refreshSizeButtons(name);
  } else refreshSizeButtons(module);
  if (module === "error-notice") return;
  if (module === "terminal") {
    fitTerminalFont();
    return;
  }
  const scroll = $("chat-scroll");
  const chatLayout = (widthRanges[module] || ["base", "chat", "table-column"].includes(module)) && scroll.clientHeight;
  const keepBottom = chatLayout && Conversation.nearBottom();
  const anchor = chatLayout && !keepBottom ? Conversation.firstVisible() : null;
  const top = anchor?.getBoundingClientRect().top;
  const prop = widthRanges[module] ? "--" + module : module === "pdf" ? "--pdf-zoom" : "--" + module + "-size";
  const css = document.documentElement.style;
  if (module === "base") {
    if (size === undefined) css.removeProperty("font-size");
    else css.setProperty("font-size", size + "px");
    refreshDefaultLabels();
    fitTerminalFont();
    resizeDraft();
  } else if (size === undefined) css.removeProperty(prop);
  else if (module === "chat-width" && size === 0) css.setProperty(prop, "100%");
  else css.setProperty(prop, module === "pdf" ? String(size / 100) : size + "px");
  if (module === "composer") resizeDraft();
  if (module === "pdf" && typeof FilePreview !== "undefined" && FilePreview.pdf) {
    FilePreview.pdf.scale((size ?? 100) / 100);
  }
  if (chatLayout) {
    if (keepBottom) scroll.scrollTop = scroll.scrollHeight;
    else if (anchor) scroll.scrollTop += anchor.getBoundingClientRect().top - top;
    Conversation.syncScroll();
  }
}

window.workspaceApplyDisplaySettings = (message) => {
  let payload = message;
  if (typeof payload === "string") {
    try { payload = JSON.parse(payload); } catch { return false; }
  }
  if (!payload || typeof payload !== "object") return false;
  if (payload.theme) workspaceTheme.receive(payload.theme);
  if (payload.sizes && typeof payload.sizes === "object") {
    const previous = {...displaySizes};
    if (payload.sizeDefaults) readSizeDefaults(payload);
    const sizes = payload.sizeDefaults && !receivedDisplay ? {...payload.sizes, ...pinnedSizes} : payload.sizes;
    if (typeof receivedDisplay !== "undefined") receivedDisplay = true;
    for (const [module, choices] of Object.entries(displayChoices)) {
      if (validDisplaySize(module, choices, sizes[module])) displaySizes[module] = sizes[module];
      else delete displaySizes[module];
    }
    displayRevision++;
    remember("bridge-display-settings", displaySizes);
    // The native bridge echoes the full set to every window, including the sender.
    for (const module of Object.keys(displayChoices)) {
      if (previous[module] === displaySizes[module]) continue;
      if (module === "pdf" && (previous.pdf ?? 100) === (displaySizes.pdf ?? 100)) continue;
      applyDisplaySize(module);
    }
  }
  if (Number.isInteger(payload.draftLines) && payload.draftLines !== draftLines &&
      Array.from($("input-lines").options).some((option) => Number(option.value) === payload.draftLines)) {
    draftLines = payload.draftLines;
    $("input-lines").value = String(draftLines);
    remember("bridge-draft-lines", draftLines);
    resizeDraft();
  }
  if (Array.isArray(payload.hiddenAgents)) applyAgentVisibility(payload.hiddenAgents);
  if (typeof payload.fileHost === "string") {
    fileDefaultHost = payload.fileHost;
    renderFileHostChoices();
  }
  if (typeof displayClient === "string" && (displayClient === "mac" || displayClient === "windows") && payload.layout && typeof payload.layout === "object") {
    applySharedWorkspaceLayout(payload);
  }
  return true;
};

async function restoreDisplaySizes() {
  if (!displayClient || nativeDisplayBridge()) return;
  const revision = displayRevision;
  try {
    await displaySave;
    const {sizes} = await api("/api/display-settings", {params: {client: displayClient}});
    if (revision !== displayRevision) return;
    displaySizes = Object.fromEntries(Object.entries(displayChoices)
      .filter(([module, choices]) => validDisplaySize(module, choices, sizes[module]))
      .map(([module]) => [module, sizes[module]]));
    remember("bridge-display-settings", displaySizes);
    for (const module of Object.keys(displayChoices)) applyDisplaySize(module);
  } catch {
    // Keep the local settings if the tunnel is unavailable.
  }
}

function inheritedSize(module) {
  return {
    "chat-width": focusLayout ? 0 : 880, "sidebar-width": Math.round(23.5 * currentDefaultFontSize()),
    "table-column": 112, terminal: defaultTerminalFontSize(), pdf: 100,
    "error-notice": defaultErrorNoticeSeconds, base: defaultBaseFontSize,
  }[module] ?? currentDefaultFontSize();
}

function displayDefaultLabel(module) {
  const size = inheritedSize(module);
  const value = size === 0 ? uiText("铺满可用宽度") :
    size + (module === "pdf" ? "%" : module === "error-notice" ? uiText(" 秒") : " px");
  return uiText("默认（{0}）", value);
}

function refreshDefaultLabels() {
  for (const module of Object.keys(displayChoices)) {
    const select = $("size-" + module);
    if (select?.options?.length) select.options[0].textContent = displayDefaultLabel(module);
  }
}

function renderFileHostChoices() {
  const select = $("file-default-host");
  if (!select) return;
  const choices = [...hostChoices];
  if (fileDefaultHost && !choices.some((choice) => choice.key === fileDefaultHost)) {
    choices.push({key: fileDefaultHost, label: fileDefaultHost});
  }
  select.replaceChildren(new Option(uiText("不固定（默认当前会话所在机器）"), ""),
    ...choices.map((choice) => new Option(choice.label, choice.key)));
  select.value = fileDefaultHost;
}

renderFileHostChoices();
$("file-default-host").addEventListener("change", () => {
  fileDefaultHost = $("file-default-host").value;
  sendNativeDisplaySettings();
});

function displayOptions(module, choices) {
  const select = $("size-" + module);
  const current = displaySizes[module];
  if (widthRanges[module] && current != null && !choices.includes(current)) {
    choices = [current, ...choices];
  }
  const unit = module === "pdf" ? "%" : module === "error-notice" ? uiText(" 秒") : " px";
  select.replaceChildren(new Option(displayDefaultLabel(module), ""),
    ...choices.map((size) => new Option(module === "chat-width" && size === 0 ? uiText("铺满可用宽度") : size + unit, size)));
  select.value = String(displaySizes[module] ?? "");
}

function refreshWorkspaceLanguage() {
  workspaceTheme.render();
  kindName.shell = uiText("终端");
  date = uiDate();
  const proxyHost = $("proxy-host").dataset.host;
  if (proxyHost) $("proxy-host").textContent = hostLabel(proxyHost) + uiText(" · 当前服务器账号的所有设备共享");
  for (const [module, choices] of Object.entries(displayChoices)) {
    displayOptions(module, choices);
    refreshSizeButtons(module);
  }
  renderFileHostChoices();
  if (!state.path) {
    $("folder-label").textContent = uiText("全部目录");
    $("browse").title = uiText("选择工作目录");
  }
  for (const view of openSessions.values()) view.status = uiStatus(view.status);
  if (state.current) {
    terminalStatus(activeView.status, activeView.online);
    updateSessionHeading();
    if (Conversation.session) Conversation.render();
  }
  renderFavorites();
  render();
  updateConnectionControls();
  resizeDraft();
}

function initWidthGrips() {
  const workspace = $("workspace"), scroll = $("chat-scroll"), sidebar = $("sidebar");
  const column = $("conversation-column"), files = $("file-sidebar"), preview = $("file-dialog");
  let drag = null;

  function bounds(panel) {
    if (panel === column) {
      const [min, limit] = widthRanges["chat-width"];
      return {min, max: Math.min(limit, scroll.clientWidth)};
    }
    const width = workspace.clientWidth;
    if (panel === preview) {
      const available = workspace.getBoundingClientRect().right - workspace.querySelector(".content").getBoundingClientRect().left;
      return {min:320, max:Math.floor(available - 355)};
    }
    if (workspace.classList.contains("studio")) {
      const split = preview.open && !preview.classList.contains("is-fullscreen") &&
        !workspace.classList.contains("focus-layout") && width >= 1040;
      return {min:248, max:Math.floor(Math.min(width * .45, width - (split ? 721 : 420)))};
    }
    const [min, limit] = panel === files ? [248, Infinity] : widthRanges["sidebar-width"];
    return {min, max: Math.floor(Math.min(limit, width * .68, width - (panel === files ? 330 : 360)))};
  }

  // Keep the paragraph under the reader's eyes in place even inside a long reply.
  function readingAnchor() {
    if (!scroll.clientHeight) return () => {};
    if (Conversation.nearBottom()) return () => { scroll.scrollTop = scroll.scrollHeight; };
    const edge = scroll.getBoundingClientRect().top;
    const first = Conversation.firstVisible();
    const anchor = first && (Array.from(first.querySelectorAll(".chat-body > *"))
      .find(node => node.getBoundingClientRect().bottom > edge) || first);
    const top = anchor?.getBoundingClientRect().top;
    return () => {
      if (anchor?.isConnected) scroll.scrollTop += anchor.getBoundingClientRect().top - top;
    };
  }

  function listAnchor() {
    const list = $("session-scroll"), controls = $("list-controls");
    if (list.scrollTop < $("sidebar-project-controls").offsetHeight - 1) return () => {};
    const edge = () => controls.getBoundingClientRect().bottom;
    const start = edge();
    const card = Array.from($("session-list").children).find(node => node.getBoundingClientRect().bottom > start);
    const offset = card?.getBoundingClientRect().top - start;
    return () => {
      if (card?.isConnected) list.scrollTop += card.getBoundingClientRect().top - edge() - offset;
    };
  }

  function point(grip, y) {
    grip.style.setProperty("--grip-y", (y - grip.getBoundingClientRect().top) + "px");
  }

  // Never change grid tracks or reflow the message history during a drag.
  // The guide spans the visible viewport, even for a many-screen reply.
  function guide(layer, rect, x) {
    const line = document.createElement("div");
    line.className = "width-guide";
    line.style.top = rect.top + "px";
    line.style.height = rect.height + "px";
    line.style.left = x + "px";
    layer.append(line);
    return line;
  }

  function draw(d) {
    const dx = (d.next - d.width) * (d.panel === preview ? -1 : 1);
    d.right.style.transform = `translate3d(${d.left ? dx / 2 : dx}px, 0, 0)`;
    if (d.left) d.left.style.transform = `translate3d(${-dx / 2}px, 0, 0)`;
  }

  function finish(save) {
    const d = drag;
    if (!d) return;
    drag = null;
    d.layer.remove();
    if (d.panel === files) FileBrowser.cancelResize = null;
    d.grip.classList.remove("resizing-width");
    if (d.grip.hasPointerCapture(d.id)) d.grip.releasePointerCapture(d.id);
    if (!save || d.next === d.width) return;
    // Capture the current reading position, including any scrolling during preview.
    const restoreReading = readingAnchor();
    const restoreList = d.panel === sidebar ? listAnchor() : null;
    d.commit(d.next);
    restoreList?.();
    restoreReading();
    Conversation.syncScroll();
    if (d.panel !== column) dimensions();
  }

  function bind(grip, panel, direction) {
    const module = panel === column ? "chat-width" : "sidebar-width";
    function commit(size) {
      const position = preview.open && FilePreview.current ? FilePreview.readingPosition() : null;
      if (panel === preview) {
        remember("bridge-preview-width", size);
        if (size === null) workspace.style.removeProperty("--preview-width");
        else workspace.style.setProperty("--preview-width", size + "px");
      } else if (panel === files && !workspace.classList.contains("studio")) FileBrowser.commitWidth(size);
      else commitDisplaySize(module, size);
      if (position && !FilePreview.pdf) FilePreview.restorePosition(position);
    }
    function updateRange() {
      if (!grip.getClientRects().length) return;
      const {min, max} = bounds(panel);
      grip.setAttribute("aria-valuemin", Math.min(min, max));
      grip.setAttribute("aria-valuemax", max);
      grip.setAttribute("aria-valuenow", panel.offsetWidth);
    }
    const observer = new ResizeObserver(updateRange);
    observer.observe(panel);
    observer.observe(panel === column ? scroll : workspace);
    grip.addEventListener("pointerdown", event => {
      if (drag || !event.isPrimary || event.button !== 0) return;
      const {min, max} = bounds(panel);
      if (max <= min) return;
      event.preventDefault();
      grip.setPointerCapture(event.pointerId);
      const width = panel.offsetWidth;
      const rect = panel.getBoundingClientRect();
      const viewport = panel === column ? scroll.getBoundingClientRect() : rect;
      // Changing inherited cursor/user-select on the workspace restyles the entire
      // transcript. Keep hit testing and both guides on a separate viewport layer.
      const layer = document.createElement("div");
      layer.id = "width-drag";
      drag = {grip, panel, commit, id: event.pointerId, x: event.clientX, width, next: width, min, max,
        layer, right: guide(layer, viewport, panel === preview ? rect.left : rect.right),
        left: panel === column ? guide(layer, viewport, rect.left) : null};
      document.body.append(layer);
      if (panel === files) {
        FileBrowser.hideNameTooltip();
        FileBrowser.cancelResize = () => finish(false);
      }
      grip.classList.add("resizing-width");
    });
    function move(event) {
      if (!drag) {
        if (panel !== files) point(grip, event.clientY);
        return;
      }
      if (drag.grip !== grip || drag.id !== event.pointerId) return;
      // The reading column is centered. Both edges move when either one is dragged.
      const width = drag.width + direction * (event.clientX - drag.x);
      const next = Math.max(drag.min, Math.min(drag.max, Math.round(width)));
      if (next === drag.next) return;
      drag.next = next;
      draw(drag); // Only write transforms, without waiting for a WebKit animation callback.
    }
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", event => {
      if (drag?.grip !== grip || drag.id !== event.pointerId) return;
      move(event);
      finish(true);
    });
    for (const type of ["pointercancel", "lostpointercapture"]) {
      grip.addEventListener(type, event => {
        if (drag?.grip === grip && drag.id === event.pointerId) finish(false);
      });
    }
    grip.addEventListener("dblclick", () => {
      if (panel !== files || workspace.classList.contains("studio")) commit(null);
    });
    grip.addEventListener("focus", () => {
      if (panel === files) return;
      const rect = (panel === sidebar ? workspace : scroll).getBoundingClientRect();
      point(grip, rect.top + rect.height / 2);
    });
    grip.addEventListener("keydown", event => {
      if (drag || event.altKey || event.metaKey || event.ctrlKey) return;
      const {min, max} = bounds(panel);
      const step = Math.sign(direction) * (event.shiftKey ? 1 : panel === files && !workspace.classList.contains("studio") ? 24 : 16);
      const target = {ArrowLeft: panel.offsetWidth - step, ArrowRight: panel.offsetWidth + step,
        Home: min, End: max}[event.key];
      if (!Number.isFinite(target) || max <= min) return;
      event.preventDefault();
      commit(Math.max(min, Math.min(max, target)));
    });
  }
  bind($("preview-resizer"), preview, -1);
  bind($("sidebar-resizer"), sidebar, 1);
  bind($("file-sidebar-resizer"), files, 1);
  bind($("chat-resizer-left"), column, -2);
  bind($("chat-resizer-right"), column, 2);
  window.addEventListener("keydown", event => {
    if (!drag || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    finish(false);
  }, true);
  window.addEventListener("resize", () => finish(false));
  window.addEventListener("blur", () => finish(false));
  mobileWorkspace.addEventListener("change", () => finish(false));
}

function commitDisplaySize(module, size) {
  receivedDisplay = true;
  if (size === null) delete displaySizes[module];
  else displaySizes[module] = size;
  displayRevision++;
  remember("bridge-display-settings", displaySizes);
  applyDisplaySize(module);
  if (nativeDisplayBridge()) sendNativeDisplaySettings();
  else if (displayClient) {
    displaySave = displaySave.then(async () => {
      const feedback = $("display-settings-error");
      try {
        await api("/api/display-settings", {params: {client: displayClient}, data: {module, size}});
        feedback.textContent = "";
      } catch (error) {
        feedback.textContent = uiText("当前窗口已应用，写入工作台失败。 ") + error.message;
      }
    });
  }
}

function adjacentSize(module, direction) {
  const current = displaySizes[module] ?? inheritedSize(module);
  const width = module === "chat-width";
  const rank = value => width && value === 0 ? Infinity : value;
  const steps = displayChoices[module];
  return direction > 0 ? steps.find(value => rank(value) > rank(current)) :
    [...steps].reverse().find(value => rank(value) < rank(current));
}

function refreshSizeButtons(module) {
  const row = $("size-" + module)?.closest(".size-controls");
  if (!row) return;
  const label = row.querySelector("select").labels[0].textContent;
  for (const control of row.querySelectorAll("button")) {
    const step = Number(control.dataset.step);
    if (step) control.disabled = adjacentSize(module, step) == null;
    const title = uiText(control.dataset.action);
    control.title = title;
    control.setAttribute("aria-label", label + " · " + title);
    if (!step && !control.dataset.restore) control.textContent = title;
  }
}

function sizePreset(module, save) {
  const bridge = nativeDisplayBridge();
  const key = "bridge-default-" + module;
  const size = displaySizes[module] ?? null;
  if (displayClient === "mac" && bridge && module !== "error-notice") {
    bridge(JSON.stringify({action: save ? "saveSize" : "restoreSize", module, size}));
  } else if (save) {
    if (bridge) {
      receivedDisplay = true;
      pinnedSizes[module] = size;
      sendNativeDisplaySettings();
    } else remember(key, size ?? "inherit");
  } else {
    const value = bridge ? pinnedSizes[module] : stored(key, null);
    commitDisplaySize(module, validDisplaySize(module, displayChoices[module], value) ? value : null);
  }
}

function bindSizeButtons(module, select) {
  const row = element("div", "size-controls " + select.className);
  row.dataset.scope = select.dataset.scope;
  select.before(row);
  function step(symbol, direction, action) {
    const control = button(symbol, "secondary", () => {
      const value = adjacentSize(module, direction);
      if (value != null) commitDisplaySize(module, value);
    });
    control.dataset.step = direction;
    control.dataset.action = action;
    return control;
  }
  const save = button("", "text-button size-save", () => {
    sizePreset(module, true);
    save.textContent = uiText("已保存");
    save.classList.add("saved");
    clearTimeout(save.feedback);
    save.feedback = setTimeout(() => {
      save.classList.remove("saved");
      refreshSizeButtons(module);
    }, 1200);
  });
  save.dataset.action = "设为默认";
  const reset = button("↺", "bare", () => sizePreset(module, false));
  reset.dataset.restore = "true";
  reset.dataset.action = "恢复此项默认值";
  row.append(step("−", -1, "减小"), select, step("+", 1, "增大"), save, reset);
}

for (const [module, choices] of Object.entries(displayChoices)) {
  const select = $("size-" + module);
  if (!validDisplaySize(module, choices, displaySizes[module])) delete displaySizes[module];
  bindSizeButtons(module, select);
  if (!nativeDisplayBridge()) {
    const saved = stored("bridge-default-" + module, undefined);
    if (saved === "inherit") delete displaySizes[module];
    else if (validDisplaySize(module, choices, saved)) displaySizes[module] = saved;
  }
  if (!widthRanges[module]) displayOptions(module, choices);
  applyDisplaySize(module);
  select.addEventListener("change", () => commitDisplaySize(module, select.value ? Number(select.value) : null));
}

$("input-lines").value = String(draftLines);
$("input-lines").addEventListener("change", () => {
  draftLines = Number($("input-lines").value);
  remember("bridge-draft-lines", draftLines);
  if (nativeDisplayBridge()) sendNativeDisplaySettings();
  resizeDraft();
});

function resizeDraft() {
  const draft = $("message");
  if (!draft.value && typeof Collaboration !== "undefined") Collaboration.showIntent();
  if (activeView && activeView.draft !== draft.value) {
    activeView.draft = draft.value;
    window.workspaceStateChanged?.();
  }
  if (!draft.offsetWidth) return;
  const css = getComputedStyle(draft);
  const padding = parseFloat(css.paddingTop) + parseFloat(css.paddingBottom);
  const borders = parseFloat(css.borderTopWidth) + parseFloat(css.borderBottomWidth);
  const line = parseFloat(css.lineHeight);
  const compact = $("workspace").classList.contains("terminal-keyboard");
  const limit = Math.min((compact ? Math.min(2, draftLines) : draftLines) * line + padding + borders,
    Math.max(line + padding + borders, (window.visualViewport?.height || innerHeight) * .36));
  const scroll = draft.scrollTop;
  draft.style.height = "auto";
  draft.style.height = Math.ceil(Math.min(limit, draft.scrollHeight + borders)) + "px";
  draft.scrollTop = scroll;
}

let viewportWidth = 0;
let largestViewportHeight = 0;
function usableHeight() {
  const workspace = $("workspace");
  const viewport = window.visualViewport;
  let compact = false;
  if (mobileWorkspace.matches) {
    const height = viewport?.height ?? innerHeight;
    document.documentElement.style.setProperty("--usable-height", height + "px");
    if (innerWidth !== viewportWidth) {
      viewportWidth = innerWidth;
      largestViewportHeight = 0;
    }
    // Android WebView can resize both viewports. Remember the height before the IME appeared.
    largestViewportHeight = Math.max(largestViewportHeight, innerHeight, height);
    const keyboard = (viewport?.scale ?? 1) <= 1.05 &&
      largestViewportHeight - height >= Math.max(100, largestViewportHeight * .17);
    const editor = document.activeElement;
    const terminalInput = editor === $("message") || editor?.classList.contains("xterm-helper-textarea");
    compact = keyboard && !mobileListVisible() && !$("terminal-wrap").hidden &&
      !document.querySelector("dialog[open]") &&
      (terminalInput || (editor === document.body && workspace.classList.contains("terminal-keyboard")));
  } else {
    largestViewportHeight = 0;
    document.documentElement.style.removeProperty("--usable-height");
  }
  workspace.classList.toggle("terminal-keyboard", compact);
  resizeDraft();
}
window.visualViewport?.addEventListener("resize", usableHeight);
window.addEventListener("resize", usableHeight);
document.addEventListener("focusin", usableHeight);
document.addEventListener("focusout", () => requestAnimationFrame(usableHeight));
for (const query of Object.values(compactWindows)) query.addEventListener("change", applyWorkspaceLayout);
if (singleWindowsBar) singleWindowsBar.addEventListener("change", updateConnectionControls);
mobileWorkspace.addEventListener("change", () => {
  $("size-terminal").options[0].textContent = displayDefaultLabel("terminal");
  placeChatHeader();
  updateConnectionControls();
  render();
  fitTerminalFont();
});
usableHeight();
Conversation.init();
initSessionTabControls();
initMacFooter();
document.addEventListener("visibilitychange", () => {
  if (!["android", "ios"].includes(displayClient)) return;
  if (document.hidden) {
    suspendResume();
    for (const view of openSessions.values()) {
      clearTimeout(view.wakeTimer);
      view.probe = null;
    }
  } else if (state.host) void window.workspaceReconnected().catch(() => {});
});
// Host windows publish their own cwd. Never infer a background tab's
// directory from the selected session, even if their titles are identical.
function tabProperties(tab) {
  const {title, host, agent, cwd, status} = tab.tabInfo;
  return {title, host, agent, cwd, status, line: [host, agent, cwd].filter(Boolean).join(" · ")};
}

function initTabProperties() {
  const tabs = $("session-tabs");
  const card = element("div", "tab-properties");
  card.hidden = true;
  document.body.append(card);
  let timer, owner, interactive = false;
  function close(restore = false) {
    clearTimeout(timer);
    card.hidden = true;
    if (restore && interactive) owner?.firstElementChild?.focus({preventScroll:true});
    interactive = false;
    owner = null;
  }
  function show(tab, pinned) {
    if (!tab.isConnected || !tab.tabInfo) return close();
    clearTimeout(timer);
    const data = tabProperties(tab);
    const rect = tab.getBoundingClientRect();
    owner = tab;
    interactive = pinned;
    card.classList.toggle("interactive", pinned);
    card.setAttribute("role", pinned ? "dialog" : "tooltip");
    card.setAttribute("aria-label", uiText("标签页属性"));
    card.replaceChildren(element("strong", "", data.title));
    if (data.status) card.append(element("small", "", data.status));
    if (!pinned) card.append(element("div", "tab-location", data.line));
    else {
      const result = element("small", "copy-result");
      result.setAttribute("role", "status");
      const copy = async value => {
        const ok = await copyPlainText(value, card);
        result.textContent = ok ? uiText("已复制") : uiText("复制失败，请选中文字复制");
      };
      for (const [name, value] of [[uiText("主机"), data.host], ["Agent", data.agent], [uiText("工作目录"), data.cwd]]) {
        if (!value) continue;
        const row = element("div", "tab-property");
        const action = button("", "icon-button bare", () => copy(value), "copy");
        action.title = uiText("复制") + " " + name;
        action.setAttribute("aria-label", action.title);
        row.append(element("small", "", name), element("span", "", value), action);
        card.append(row);
      }
      const footer = element("div", "properties-footer");
      if (tab.classList.contains("active") && !$("rename-current").hidden) {
        footer.append(button(uiText("重命名会话"), "quiet", () => {
          close();
          if (tab.classList.contains("active")) $("rename-current").click();
        }, "edit"));
      }
      footer.append(result, button(uiText("复制整行"),"secondary",()=>copy(data.line),"copy"));
      card.append(footer);
      const dismiss = button("", "icon-button bare", () => close(true), "close");
      dismiss.setAttribute("aria-label", uiText("关闭"));
      dismiss.classList.add("properties-close");
      card.append(dismiss);
    }
    card.hidden = false;
    card.style.left = Math.max(8, Math.min(rect.left, innerWidth - card.offsetWidth - 8)) + "px";
    card.style.top = Math.max(8, Math.min(rect.bottom + 6, innerHeight - card.offsetHeight - 8)) + "px";
    if (pinned) card.querySelector(".properties-footer .secondary").focus({preventScroll:true});
  }
  tabs.addEventListener("pointerover", e => {
    const tab = e.target.closest(".session-tab");
    if (e.pointerType !== "mouse" || e.buttons || interactive || !tab || tab.contains(e.relatedTarget)) return;
    close();
    timer = setTimeout(() => show(tab, false), 320);
  });
  tabs.addEventListener("pointerout", e => {
    const tab = e.target.closest(".session-tab");
    if (!interactive && tab && !tab.contains(e.relatedTarget)) close();
  });
  for (const type of ["contextmenu", "keydown"]) tabs.addEventListener(type, e => {
    if (type === "keydown" && !(e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) return;
    const tab = e.target.closest(".session-tab");
    if (!tab) return;
    e.preventDefault();
    show(tab, true);
  });
  document.addEventListener("pointerdown", e => { if (!card.contains(e.target)) close(); }, true);
  document.addEventListener("keydown", e => {
    if (e.key !== "Escape" || card.hidden) return;
    e.preventDefault(); e.stopImmediatePropagation(); close(true);
  }, true);
  tabs.addEventListener("scroll", () => close(), {passive:true});
  window.addEventListener("resize", () => close());
  window.addEventListener("blur", () => close());
  new MutationObserver(() => { if (owner && !tabs.contains(owner)) close(); }).observe(tabs,{childList:true});
}

function initStudio() {
  initTabProperties();
  if (!["mac","windows"].includes(displayClient) || FilePreview.detached) return;
  const workspace = $("workspace");
  const rail = element("nav", "studio-rail");
  rail.id = "studio-rail";
  function tool(id, name, glyph, run) {
    const b = button("", "icon-button bare", run, glyph);
    b.id = id;
    b.title = name;
    b.setAttribute("aria-label", name);
    rail.append(b);
    return b;
  }
  if (displayClient === "mac" && window.webkit?.messageHandlers?.workspaceTabs) {
    const pane = element("section", "studio-hosts");
    pane.id = "studio-hosts";
    const list = element("div", "studio-host-list");
    const pick = button(uiText("连接其他主机"), "secondary", () => sendNativeTabs(JSON.stringify({action:"hosts"})), "plus");
    pane.append(element("h2", "", uiText("切换主机")), list, pick);
    $("sidebar").prepend(pane);
    const toggle = tool("rail-hosts", uiText("切换主机"), "host", () => {
      const open = !workspace.classList.contains("hosts-open");
      if (open) FileBrowser.close(false);
      workspace.classList.toggle("hosts-open", open);
      toggle.setAttribute("aria-expanded", String(open));
      placeProjectToggle();
      dimensions();
    });
    toggle.setAttribute("aria-controls", pane.id);
    toggle.setAttribute("aria-expanded", "false");
    window.workspaceToggleHosts = () => {
      if (!workspace.classList.contains("studio") || workspace.classList.contains("focus-layout")) return false;
      toggle.click();
      return true;
    };
    let signature;
    window.workspaceUpdateHosts = hosts => {
      const next = JSON.stringify(hosts);
      if (signature === next) return;
      signature = next;
      list.replaceChildren();
      for (const {key, connected} of hosts) {
        const current = key === nativeHostKey;
        const row = button("", "quiet", () => {
          if (!current) sendNativeTabs(JSON.stringify({action:"switchHost", host:key}));
          toggle.click();
        }, "host");
        row.title = key;
        row.setAttribute("aria-current", String(current));
        row.append(element("span", "", key), element("small", "", current ? uiText("当前主机") :
          uiText(connected ? "已连接" : "未连接")));
        list.append(row);
      }
    };
    window.workspaceUpdateHosts([{key:nativeHostKey, connected:true}]);
  }
  tool("rail-settings",uiText("显示与输入设置"),"settings",()=>$("input-settings").click());
  workspace.prepend(rail);
  workspace.append($("file-dialog"), $("preview-resizer"));
  PreviewTabs.init();
  const foot = element("div", "studio-foot");
  const controls = $("list-controls"), panel = $("sidebar-project-controls");
  const actions = controls.querySelector(".list-heading-actions");
  const favorites = panel.querySelector(".favorites-panel");
  const projects = button(uiText("收藏项目"), "quiet studio-projects", () => {
    const open = panel.classList.toggle("show-projects");
    projects.setAttribute("aria-expanded", open);
  }, "star");
  projects.setAttribute("aria-expanded", "false");
  function resize() {
    const enabled = !mobileWorkspace.matches;
    if (!enabled && workspace.classList.contains("hosts-open")) $("rail-hosts").click();
    workspace.classList.toggle("studio", enabled);
    if (enabled) $("session-info-toggle").before($("reconnect"));
    else $("terminal-heading").append($("reconnect"));
    if (enabled) {
      $("sidebar").prepend(panel);
      $("session-scroll").before(controls);
      $("sidebar").append(foot);
      foot.append($("open-trash"), $("refresh"));
      panel.prepend(projects, favorites);
      rail.prepend($("files-toggle"));
      // Keep the main focus view identical to the compact tab strip.
    } else {
      $("session-scroll").prepend(panel,controls);
      actions.prepend($("open-trash"),$("refresh"));
      foot.remove(); projects.remove();
      workspace.querySelector(".brand").append($("files-toggle"));
    }
    placeProjectToggle();
  }
  mobileWorkspace.addEventListener("change", resize);
  resize();
}

initStudio();
initSessionListScroll();
if (displayClient === "mac" || displayClient === "windows") {
  // Older shells may still have a titlebar accessory from a previous page.
  window.webkit?.messageHandlers?.workspaceSidebar?.postMessage("hidden");
  const scroll = $("session-scroll");
  let atTop = true;
  scroll.addEventListener("scroll", () => {
    if (atTop === (scroll.scrollTop <= 0)) return;
    atTop = scroll.scrollTop <= 0;
    placeProjectToggle();
  }, {passive: true});
}
initWidthGrips();
TerminalClipboard.init();
FilePreview.init();
DiagramViewer.init();
FileBrowser.init();
Approval.init();
SessionTrash.init();
applyAgentVisibility(initialNativeDisplaySettings?.hiddenAgents ?? stored("bridge-hidden-agents", []));
$("workspace").classList.toggle("native-shell", nativeClient && clientParams.get("nativeBrand") === "1");
$("workspace").classList.toggle("mobile-client", displayClient === "ios" || displayClient === "android");
$("workspace").classList.toggle("android-shell", displayClient === "android" && clientParams.get("nativeBrand") === "1");
$("workspace").classList.toggle("windows-shell", displayClient === "windows");
$("workspace").classList.toggle("mac-layout", (displayClient === "mac" || displayClient === "windows"));
if (typeof displayClient === "string" && (displayClient === "mac" || displayClient === "windows") && initialNativeDisplaySettings) applySharedWorkspaceLayout(initialNativeDisplaySettings);
applyWorkspaceLayout();
requestNativeDisplaySettings();
setInterval(() => {
  if (!state.host || $("workspace").hidden || document.hidden) return;
  if (!state.busy && !$("refresh").disabled) loadCatalog(false, true);
  loadFavorites();
}, 20000);
const statusStarted = Date.now();
window.workspaceReady = api("/api/status").then((response) => {
  if (Number.isFinite(response.serverTime)) serverClockOffset = response.serverTime - (statusStarted + Date.now()) / 2;
  if (FilePreview.detached) return FilePreview.startDetached(response.authenticated);
  return response.authenticated ? workspace(response) : loginView();
}).then(() => {
  if (!$("workspace").hidden && !FilePreview.detached) Delivery.ready();
  if (typeof displayClient === "string" && (displayClient === "mac" || displayClient === "windows")) window.workspaceSeedSharedLayout?.();
}).catch((error) => {
  if (FilePreview.detached) return FilePreview.startDetached(false);
  loginView();
  $("login-error").textContent = error.message;
});
