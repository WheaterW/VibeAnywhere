"use strict";

const FileActions = {
  selected: new Set(),
  anchor: null,
  choosing: false,

  init() {
    const tree = $("files-tree");
    $("files-select-mode").addEventListener("click", () => {
      if (this.choosing || this.selected.size) this.reset();
      else {
        this.choosing = true;
        this.update();
      }
    });
    for (const prefix of ["files-selection", "files-context"]) {
      $(prefix + "-pack").addEventListener("click", () => this.prepareArchive());
      $(prefix + "-rename").addEventListener("click", () => this.openMutation("rename"));
      $(prefix + "-delete").addEventListener("click", () => this.openMutation("delete"));
      $(prefix + "-download").addEventListener("click", (event) => {
        if (nativeClient && clientParams.get("fileDownload") !== "1") {
          event.preventDefault();
          notice(uiText("请更新会话工作台 App，启用文件下载。"), true);
        }
        this.closeMenu();
      });
    }
    tree.addEventListener("pointerdown", (event) => {
      const path = event.target.closest("[data-file-path]")?.dataset.filePath;
      this.controlClick = displayClient === "mac" && event.button === 0 && event.ctrlKey && path
        ? {path, handled: false, time: event.timeStamp} : null;
    });
    for (const surface of [tree, $("files-parents")]) {
      surface.addEventListener("contextmenu", (event) => {
        const row = event.target.closest("[data-file-path]");
        if (row && this.isControlClick(event, row.dataset.filePath)) {
          event.preventDefault();
          this.openFile(event, row.dataset.filePath, FileBrowser.context);
        } else this.openMenu(event, event.clientX, event.clientY);
      });
      surface.addEventListener("keydown", (event) => {
        if (!(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return;
        const rect = event.target.getBoundingClientRect();
        this.openMenu(event, rect.left + 12, rect.bottom);
      });
    }
    $("files-folder-pack").addEventListener("click", () => this.packFolder(FileBrowser.directoryDestination()));
    $("files-folder-actions").addEventListener("click", event => {
      const folder = FileBrowser.directoryDestination()?.folder;
      if (!folder) return;
      const rect = event.currentTarget.getBoundingClientRect();
      this.openMenu(event, rect.left, rect.bottom, folder.firstElementChild);
    });
    for (const action of ["rename", "delete"]) {
      $("files-folder-" + action).addEventListener("click", () => {
        const target = this.menuDestination;
        if (target?.folder && target.context === FileBrowser.context) this.openMutation(action, target);
      });
    }
    $("files-context-folder-pack").addEventListener("click", () => this.packFolder(this.menuDestination));
    $("folder-download-dialog").addEventListener("close", () => {
      if ($("folder-download-dialog").open) return;
      this.folderRequest?.abort();
      this.folderRequest = null;
    });
    $("folder-download-link").addEventListener("click", () => $("folder-download-dialog").close());
    $("files-context-copy").addEventListener("click", async () => {
      const path = this.menuPath;
      const target = this.menuRow;
      this.closeMenu();
      target?.focus({preventScroll: true});
      if (!path) return;
      const copied = await copyPlainText(path);
      notice(copied ? uiText("已复制路径") : uiText("复制路径失败"), !copied);
    });
    for (const [id, kind] of [["files-context-new-file", "markdown"], ["files-context-new-folder", "folder"]]) {
      $(id).addEventListener("click", () => {
        const target = this.menuRow;
        const destination = this.menuDestination;
        this.closeMenu();
        target?.focus({preventScroll: true});
        if (destination) FileBrowser.openNewEntry(kind, destination);
      });
    }
    document.addEventListener("pointerdown", (event) => {
      if (!$("files-context-menu").contains(event.target)) this.closeMenu();
    });
    $("files-context-menu").addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      this.menuRow?.focus({preventScroll: true});
      this.closeMenu();
    });
    tree.addEventListener("scroll", () => this.closeMenu(), {passive: true});
    window.addEventListener("resize", () => this.closeMenu());
    $("file-mutation-form").addEventListener("submit", (event) => this.mutate(event));
    this.update();
  },

  reset() {
    this.closeMenu();
    if (!this.selected.size && !this.choosing && !this.anchor) return;
    this.choosing = false;
    this.selected.clear();
    this.anchor = null;
    this.archive = null;
    $("files-action-status").textContent = "";
    this.update();
  },

  rows() {
    return Array.from($("files-tree").querySelectorAll("[data-file-path]"));
  },

  isControlClick(event, path) {
    return event.ctrlKey && this.controlClick?.path === path && event.timeStamp - this.controlClick.time < 1000;
  },

  openFile(event, path, context) {
    if (this.isControlClick(event, path)) {
      if (this.controlClick.handled) return;
      this.controlClick.handled = true;
    }
    const modifier = event.ctrlKey || event.metaKey;
    if (event.shiftKey) {
      const paths = this.rows().filter((row) => row.getClientRects().length).map((row) => row.dataset.filePath);
      const to = paths.indexOf(path);
      const from = paths.indexOf(this.anchor);
      const start = from < 0 ? to : from;
      if (!modifier) this.selected.clear();
      for (const item of paths.slice(Math.min(start, to), Math.max(start, to) + 1)) this.selected.add(item);
      if (from < 0) this.anchor = path;
    } else if (modifier || this.choosing) {
      if (this.selected.has(path)) this.selected.delete(path);
      else this.selected.add(path);
      this.anchor = path;
    } else {
      this.reset();
      this.anchor = path;
      FilePreview.open({path}, context);
      return;
    }
    this.changed();
  },

  changed() {
    this.archive = null;
    $("files-action-status").textContent = "";
    this.update();
  },

  update() {
    const count = this.selected.size;
    $("files-tools").classList.toggle("selecting", Boolean(this.choosing || count));
    $("files-select-mode").textContent = this.choosing ? uiText("退出多选") : count ? uiText("清除选择") : uiText("多选");
    $("files-select-mode").setAttribute("aria-pressed", String(this.choosing));
    for (const row of this.rows()) {
      const selected = this.selected.has(row.dataset.filePath);
      row.classList.toggle("file-selected", selected);
      if (count || this.choosing) row.setAttribute("aria-pressed", String(selected));
      else row.removeAttribute("aria-pressed");
    }
    $("files-selection-count").textContent = count ? uiText("已选 {0} 项", count) : "";
    $("files-folder-pack").hidden = Boolean(count || this.choosing);
    const path = count === 1 ? this.selected.values().next().value : this.archive;
    for (const prefix of ["files-selection", "files-context"]) {
      const link = $(prefix + "-download");
      link.hidden = !path;
      if (path) this.setDownload(link, path, count > 1);
      $(prefix + "-pack").hidden = count < 2 || Boolean(this.archive);
      $(prefix + "-pack").disabled = this.packing;
      $(prefix + "-pack").textContent = this.packing ? uiText("打包中…") : uiText("打包下载");
      $(prefix + "-rename").hidden = count !== 1;
      $(prefix + "-delete").hidden = !count;
    }
  },

  setDownload(link, path, archive) {
    link.textContent = archive ? uiText("下载 ZIP") : uiText("下载");
    link.href = "/api/file-download?" + new URLSearchParams({host: FileBrowser.context.host, path});
    if (!nativeClient) {
      link.download = path.split("/").pop();
      link.target = "_blank";
      link.rel = "noopener";
    }
  },

  openMenu(event, x, y, target = event.target) {
    const row = target.closest("[data-file-path]");
    const destination = FileBrowser.directoryDestination(target, false);
    const path = row?.dataset.filePath || destination?.path || FileBrowser.context?.directory;
    if (!path?.startsWith("/")) return;
    event.preventDefault();
    if (row && !this.selected.has(path)) {
      this.selected = new Set([path]);
      this.anchor = path;
      this.changed();
    }
    FileBrowser.hideNameTooltip();
    const menu = $("files-context-menu");
    this.menuRow = row || destination?.folder?.firstElementChild || destination?.crumb || $("files-parents");
    this.menuPath = path;
    this.menuDestination = row ? null : destination;
    $("files-context-create").hidden = !this.menuDestination;
    $("files-context-folder-pack").disabled = path === "/";
    $("files-context-copy").textContent = row || destination?.folder || destination?.crumb ? uiText("复制路径") : uiText("复制当前路径");
    $("files-context-actions").hidden = !row;
    // Only a concrete directory row can be changed, never a breadcrumb or blank area.
    $("files-folder-mutations").hidden = !!row || !destination?.folder || !target.closest("summary.files-row");
    menu.hidden = false;
    menu.style.left = Math.max(6, Math.min(x, innerWidth - menu.offsetWidth - 6)) + "px";
    menu.style.top = Math.max(6, Math.min(y, innerHeight - menu.offsetHeight - 6)) + "px";
    Array.from(menu.querySelectorAll("button:not(:disabled), a")).find(item => !item.closest("[hidden]"))?.focus({preventScroll: true});
  },

  closeMenu() {
    $("files-context-menu").hidden = true;
    this.menuRow = null;
    this.menuPath = null;
    this.menuDestination = null;
  },

  async packFolder(destination) {
    this.closeMenu();
    if (!destination || destination.context !== FileBrowser.context || destination.path === "/") return;
    if (nativeClient && clientParams.get("fileDownload") !== "1")
      return notice(uiText("请更新工作台应用以下载文件夹。"), true);
    const {context, path} = destination;
    const dialog = $("folder-download-dialog");
    const status = $("folder-download-status");
    const link = $("folder-download-link");
    $("folder-download-path").textContent = path;
    status.textContent = uiText("正在打包，包含隐藏文件，跳过符号链接和特殊文件…");
    link.hidden = true;
    link.removeAttribute("href");
    this.folderRequest?.abort();
    const request = this.folderRequest = new AbortController();
    dialog.showModal();
    try {
      const result = await api("/api/file-actions", {host: context.host, signal: request.signal,
        data: {action: "archive", paths: [path]}});
      if (this.folderRequest !== request || !dialog.open || context !== FileBrowser.context) return;
      this.setDownload(link, result.path, true);
      link.hidden = false;
      status.textContent = result.skipped
        ? uiText("已打包 {0} 个文件，包含隐藏文件，跳过 {1} 项链接、特殊文件或下载缓存。", result.files, result.skipped)
        : uiText("已打包 {0} 个文件，包含隐藏文件。", result.files);
    } catch (error) {
      if (this.folderRequest === request) status.textContent = error.message;
    }
  },

  async prepareArchive() {
    if (this.packing || this.selected.size < 2) return;
    this.closeMenu();
    const context = FileBrowser.context;
    const paths = [...this.selected];
    if (paths.length > 200) return notice(uiText("每次最多打包 200 个文件。"), true);
    const status = $("files-action-status");
    this.packing = true;
    status.textContent = uiText("正在准备 ZIP…");
    this.update();
    try {
      const result = await api("/api/file-actions", {host: context.host, data: {action: "archive", paths}});
      if (context !== FileBrowser.context || paths.length !== this.selected.size ||
          !paths.every((path) => this.selected.has(path))) return;
      this.archive = result.path;
      status.textContent = uiText("ZIP 已准备好");
    } catch (error) {
      if (context === FileBrowser.context) status.textContent = error.message;
    } finally {
      this.packing = false;
      this.update();
    }
  },

  openMutation(action, folder = null) {
    const context = FileBrowser.context;
    if (folder && (folder.context !== context || !folder.folder?.isConnected || folder.folder.dataset.directoryPath !== folder.path)) return;
    const paths = folder ? [folder.path] : [...this.selected];
    const dialog = $("file-mutation-dialog");
    if (!context || !paths.length || dialog.open || this.mutating) return;
    if (paths.length > 200) return notice(uiText("每次最多处理 200 个文件。"), true);
    this.closeMenu();
    this.mutation = {action, context, directory: context.directory, paths, folder};
    const rename = action === "rename";
    const field = $("file-mutation-name");
    const submit = $("file-mutation-submit");
    field.required = rename;
    field.value = rename ? paths[0].split("/").pop() : "";
    $("file-mutation-name-group").hidden = !rename;
    $("file-mutation-label").textContent = folder ? uiText("新文件夹名") : uiText("新文件名");
    $("file-mutation-title").textContent = folder ? (rename ? uiText("重命名文件夹") : uiText("删除文件夹")) :
      rename ? uiText("重命名文件") : uiText("删除 {0} 个文件", paths.length);
    const host = hostLabel(context.host);
    $("file-mutation-location").textContent = rename ? host + " · " + paths[0] :
      folder ? uiText("将从 {0} 永久删除以下文件夹及其全部内容（含隐藏文件）。", host) :
      uiText("将从 {0} 永久删除以下文件。", host);
    const list = $("file-mutation-paths");
    list.hidden = rename;
    list.replaceChildren(...(rename ? [] : paths.map((path) => element("li", "", path))));
    $("file-mutation-error").textContent = "";
    submit.textContent = rename ? uiText("保存名称") : uiText("确认删除");
    submit.className = rename ? "primary" : "danger";
    dialog.showModal();
    if (rename) {
      field.focus();
      const dot = field.value.lastIndexOf(".");
      field.setSelectionRange(0, !folder && dot > 0 ? dot : field.value.length);
    } else $("file-mutation-cancel").focus();
  },

  async mutate(event) {
    event.preventDefault();
    if (!this.mutation || this.mutating) return;
    const {action, paths, context, directory, folder} = this.mutation;
    const name = $("file-mutation-name").value.trim();
    const dialog = $("file-mutation-dialog");
    const submit = $("file-mutation-submit");
    const feedback = $("file-mutation-error");
    this.mutating = true;
    submit.disabled = true;
    feedback.textContent = "";
    try {
      if (context !== FileBrowser.context || directory !== context.directory || (folder && !folder.folder.isConnected))
        throw new Error(uiText("目录已变化，请重新选择。"));
      const result = await api("/api/file-actions", {host: context.host,
        data: {action, paths, name, confirmed: action === "delete", folder: !!folder}});
      if (result.favorites) {
        FileFavorites.entries = result.favorites;
        FileFavorites.render();
        FileFavorites.updateStar();
      }
      if (dialog.open) dialog.close();
      context.listings.clear();
      if (context === FileBrowser.context && directory === context.directory && FileBrowser.opened()) {
        const renamed = action === "rename" ? result.path.split("/").pop() : "";
        if (folder) {
          const parent = folder.folder.parentElement?.closest(".files-directory");
          if (folder.folder.contains(context.uploadFocus)) FileBrowser.focusUploadFolder(context, null);
          if (paths.some(path => [...this.selected].some(item => item.startsWith(path + "/")))) this.reset();
          const path = paths[0].slice(0, paths[0].lastIndexOf("/")) || "/";
          const row = await FileBrowser.refreshVisibleDirectory({context, folder:parent, path}, renamed);
          if (row) row.focus({preventScroll:true});
        } else {
          await FileBrowser.navigate(directory, paths[0].slice(0, paths[0].lastIndexOf("/")) === directory ? renamed : "");
        }
      }
      if (action === "rename") notice(uiText("已重命名"));
      else if (folder) notice(uiText("文件夹已删除"));
      else if (!result.failures.length) notice(uiText("已删除 {0} 个文件", result.deleted.length));
      else notice(uiText("已删除 {0} 个文件，{1} 个失败 · {2}", result.deleted.length, result.failures.length, uiError(result.failures[0].error)), true);
    } catch (error) {
      if (dialog.open) feedback.textContent = error.message;
      else notice(error.message, true);
    } finally {
      this.mutating = false;
      submit.disabled = false;
    }
  },
};
