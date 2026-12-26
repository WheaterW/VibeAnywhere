// Installed once, in the authenticated top-level page after workspaceReady.
// No keystrokes are replayed. Receipts are reconciled against the original session.
async function installAnywhere(previous) {
  if (!window.workspaceReady) return false;
  await window.workspaceReady;
  if (document.getElementById("workspace")?.hidden !== false) return false;

  if (previous.tabs) await window.workspaceRestore(previous);
  const send = (name, value) => window.webkit.messageHandlers[name].postMessage(value);
  let scheduled;
  function checkpoint() {
    clearTimeout(scheduled);
    scheduled = null;
    return JSON.stringify(window.workspaceSnapshot());
  }
  window.anywhereCheckpoint = checkpoint;
  const save = () => send("workspaceCheckpoint", checkpoint());
  const soon = () => { scheduled ??= setTimeout(save, 300); };
  // A background tab can settle without changing the visible queue label.
  // Only monitor while a submission is in flight.
  let pendingTimer;
  function watchSubmissions() {
    if (typeof openSessions === "undefined") return;
    clearTimeout(pendingTimer);
    if (Array.from(openSessions.values()).some(view => view.submission)) {
      pendingTimer = setTimeout(() => { save(); watchSubmissions(); }, 1200);
    }
  }
  const status = document.getElementById("session-queue-status");
  // Includes background sessions and phases with an unchanged visible label.
  if (window.workspaceReceiptEvents) window.addEventListener("workspace-receipt", soon);
  else if (status) new MutationObserver(() => { save(); watchSubmissions(); }).observe(status, {childList: true, characterData: true, subtree: true});
  if (window.workspaceStateEvents) {
    window.addEventListener("workspace-state", soon);
  } else {
    // Older workspaces have no explicit tab or draft events.
    const tabs = document.getElementById("session-tabs");
    if (tabs) new MutationObserver(soon).observe(tabs, {childList: true, subtree: true, attributes: true,
      attributeFilter: ["aria-pressed", "data-connection"]});
    document.addEventListener("input", soon, true);
    document.addEventListener("click", soon, true);
  }
  document.addEventListener("visibilitychange", save);
  window.addEventListener("pagehide", save);
  window.addEventListener("resize", () => requestAnimationFrame(() => {
    if (typeof usableHeight === "function") usableHeight();
    if (typeof dimensions === "function") dimensions();
  }));
  // Recheck pending receipts once the restored socket is open, including background tabs.
  // Never simulate Enter or paste on reconnect.
  if (!window.workspaceStateEvents && typeof openSessions !== "undefined" && typeof waitForSubmission === "function") {
    for (const view of openSessions.values()) {
      const pending = view.submission;
      if (!pending?.waiting || !pending.committed) continue;
      for (const delay of [1000, 4000, 12000]) setTimeout(() => {
        if (pending === view.submission && view.socket?.readyState === WebSocket.OPEN) {
          waitForSubmission(view, pending);
          soon();
        }
      }, delay);
    }
  }
  // WebKit already handles drops inside the file panel. Route an external Files
  // drop on the rest of the workspace to the same uploader and conflict checks.
  // Capture each file handle during "drop". WebKit revokes dataTransfer
  // access as soon as the handler returns, before a cold directory has loaded.
  const accepts = event => event.dataTransfer && Array.from(event.dataTransfer.types).includes("Files")
    && !event.target.closest("#file-sidebar,dialog,input,textarea,[contenteditable=true]")
    && !document.querySelector("dialog[open]") && typeof FileBrowser !== "undefined";
  document.addEventListener("dragover", event => {
    if (!accepts(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });
  document.addEventListener("drop", async event => {
    if (!accepts(event) || event.defaultPrevented) return;
    event.preventDefault();
    const files = Array.from(event.dataTransfer.files || []);
    const items = Array.from(event.dataTransfer.items || []).filter(item => item.kind === "file")
      .map(item => item.webkitGetAsEntry?.() || item.getAsFile()).filter(Boolean)
      .map(entry => ({kind: "file", webkitGetAsEntry: () => entry}));
    if (!FileBrowser.opened()) FileBrowser.open();
    const context = FileBrowser.context;
    const request = FileBrowser.request;
    const failed = () => send("workspaceDropFailed", "");
    if (!context || FileBrowser.uploading || !(items.length || files.length)) return failed();
    if (!context.uploadDirectory) {
      try { await FileBrowser.list(context, context.directory); } catch { return failed(); }
    }
    const destination = FileBrowser.directoryDestination();
    if (context !== FileBrowser.context || request !== FileBrowser.request ||
        !FileBrowser.opened() || !destination || FileBrowser.uploading) return failed();
    await FileBrowser.uploadDrop({files, items}, destination);
  });
  const chat = document.getElementById("chat-scroll");
  let start;
  chat?.addEventListener("touchstart", event => {
    const point = event.touches[0];
    start = event.touches.length === 1 && point.clientX > 24 && point.clientX < 76 &&
      matchMedia("(max-width: 740px)").matches && !event.target.closest("a,button,pre,table,code")
      ? {x: point.clientX, y: point.clientY, time: Date.now()} : null;
  }, {passive: true});
  chat?.addEventListener("touchcancel", () => { start = null; });
  chat?.addEventListener("touchend", event => {
    const point = event.changedTouches[0];
    if (start && !event.touches.length && Date.now() - start.time < 550 &&
        point.clientX - start.x > 90 && Math.abs(point.clientY - start.y) < 35 &&
        !window.getSelection()?.toString()) window.workspaceBack?.();
    start = null;
  }, {passive: true});
  // Avoid automatic zoom on focus without interfering with preview gestures.
  for (const field of document.querySelectorAll("input,textarea,select")) {
    if (!field.closest(".xterm") && parseFloat(getComputedStyle(field).fontSize) < 16)
      field.style.fontSize = "max(16px, 1rem)";
  }
  document.getElementById("file-popout")?.setAttribute("hidden", "");
  save();
  if (!window.workspaceReceiptEvents) watchSubmissions();
  return true;
}
