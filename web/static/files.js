"use strict";

const FileFavorites = {
  entries: null,
  loading: null,
  saving: null,

  init() {
    $("files-favorites").addEventListener("click", () => this.open());
    $("file-favorite").addEventListener("click", () => this.toggle());
  },

  load() {
    if (this.loading) return this.loading;
    if (this.saving) return this.saving.catch(() => {}).then(() => this.load());
    this.loading = api("/api/file-favorites").then(({favorites}) => {
      this.entries = favorites;
      this.render();
    }).finally(() => {
      this.loading = null;
      this.updateStar();
    });
    this.updateStar();
    return this.loading;
  },

  async open() {
    const dialog = $("file-favorites-dialog");
    if (!dialog.open) dialog.showModal();
    $("file-favorites-error").textContent = "";
    $("file-favorites-list").replaceChildren(element("li", "list-message", uiText("正在读取收藏…")));
    try {
      await this.load();
    } catch (error) {
      const retry = button(uiText("重试"), "text-button", () => this.open());
      const message = element("li", "list-message", error.message);
      message.append(" ", retry);
      $("file-favorites-list").replaceChildren(message);
    }
  },

  updateStar() {
    const file = FilePreview.current;
    const star = $("file-favorite");
    star.hidden = !file?.path;
    star.disabled = Boolean(this.saving || this.loading);
    const selected = Boolean(file?.path && this.entries?.some(
      (item) => item.host === file.host && item.path === file.path));
    star.setAttribute("aria-pressed", String(selected));
    star.title = selected ? uiText("取消收藏文件") : uiText("收藏文件");
    star.setAttribute("aria-label", star.title);
  },

  async toggle() {
    const file = FilePreview.current;
    if (!file?.path || this.saving) return;
    try {
      if (!this.entries) await this.load();
      if (file !== FilePreview.current || this.saving) return;
      const selected = this.entries.some((item) => item.host === file.host && item.path === file.path);
      await this.change(file, selected ? "remove" : "add");
    } catch (error) {
      if (file === FilePreview.current) FilePreview.downloadStatus(uiText("收藏更新失败：") + error.message, true);
    }
  },

  change({host, path}, action) {
    if (this.saving) return this.saving;
    this.saving = api("/api/file-favorites", {data: {host, path, action}}).then(({favorites}) => {
      this.entries = favorites;
      this.render();
    }).finally(() => {
      this.saving = null;
      this.updateStar();
    });
    this.updateStar();
    return this.saving;
  },

  render() {
    const dialog = $("file-favorites-dialog");
    if (!dialog.open || !this.entries) return;
    const rows = this.entries.map((item) => {
      const row = element("li", "file-favorite-row");
      const name = item.path.split("/").pop();
      const location = item.host + " · " + item.path;
      const open = button("", "file-favorite-open", () => {
        dialog.close();
        FilePreview.open({path: item.path}, {host: item.host});
      });
      open.title = location;
      open.append(element("strong", "", name), element("span", "", location));
      const remove = button(uiText("取消收藏"), "text-button", async () => {
        if (this.saving) return;
        $("file-favorites-error").textContent = "";
        try {
          await this.change(item, "remove");
          dialog.querySelector(".file-favorite-open, .list-message")?.focus();
        } catch (error) {
          $("file-favorites-error").textContent = uiText("取消收藏失败：") + error.message;
        }
      });
      remove.setAttribute("aria-label", uiText("取消收藏 ") + name);
      row.append(open, remove);
      return row;
    });
    if (!rows.length) {
      const empty = element("li", "list-message", uiText("还没有收藏。打开文件预览后，点星标即可收藏。"));
      empty.tabIndex = -1;
      rows.push(empty);
    }
    $("file-favorites-list").replaceChildren(...rows);
  },
};

const PathOpener = {
  loading: false,
  request: 0,

  init() {
    $("files-path-form").addEventListener("submit", (event) => {
      event.preventDefault();
      this.submit();
    });
  },

  status(text, error = false) {
    const node = $("files-path-status");
    node.textContent = text;
    node.classList.toggle("error", Boolean(error) && Boolean(text));
  },

  async submit() {
    if (this.loading) return;
    const input = $("files-path-input");
    const query = input.value.trim();
    if (!query) {
      this.status(uiText("请输入要打开的文件路径。"), true);
      input.focus();
      return;
    }
    const scope = FileBrowser.scope();
    const context = FileBrowser.context;
    const host = context?.host || scope.host;
    if (!host) {
      this.status(uiText("请先连接主机。"), true);
      return;
    }
    const cwd = scope.path || "";
    const directory = context?.host === host ? context?.directory || "" : "";
    const request = ++this.request;
    this.loading = true;
    $("files-path-submit").disabled = true;
    this.status(uiText("正在定位文件…"));
    try {
      const result = await api("/api/resolve-path", {host, params: {path: query, cwd, directory}});
      if (request !== this.request) return;
      this.finish(query, host, cwd, result);
    } catch (error) {
      if (request === this.request) this.status(error?.message || uiText("定位文件失败。"), true);
    } finally {
      if (request === this.request) {
        this.loading = false;
        $("files-path-submit").disabled = false;
      }
    }
  },

  finish(query, host, cwd, result) {
    if (result?.directory) {
      this.status("");
      $("files-path-input").value = "";
      FileBrowser.show();
      FileBrowser.locate(host, result.directory.replace(/\/?$/, "/"));
      return;
    }
    const matches = result?.matches || [];
    if (!matches.length) {
      this.status(uiText("找不到匹配的文件：{0}", query), true);
      return;
    }
    if (result.exact || matches.length === 1) {
      this.open(matches[0], host, cwd);
      return;
    }
    this.choose(query, matches, host, cwd, Boolean(result.truncated));
  },

  open(match, host, cwd) {
    if (FilePreview.open({path: match.path}, {host, cwd: cwd || "/"}) === undefined) return;
    this.status("");
    $("files-path-input").value = "";
    FileBrowser.locate(host, match.path);
  },

  choose(query, matches, host, cwd, truncated) {
    $("path-open-query").textContent = query;
    const note = $("path-open-note");
    note.textContent = truncated ? uiText("搜索超出时间限制，仅列出部分匹配结果。") : "";
    note.hidden = !truncated;
    const rows = matches.map((match) => {
      const row = element("li", "file-favorite-row");
      const open = button("", "file-favorite-open", () => {
        $("path-open-dialog").close();
        this.open(match, host, cwd);
      });
      open.title = match.path;
      const display = match.relative || match.path;
      const slash = display.lastIndexOf("/");
      open.append(element("strong", "", match.name || display.slice(slash + 1)),
        element("span", "", slash >= 0 ? display.slice(0, slash) : display));
      row.append(open);
      return row;
    });
    $("path-open-list").replaceChildren(...rows);
    const dialog = $("path-open-dialog");
    if (!dialog.open) dialog.showModal();
    $("path-open-list").querySelector(".file-favorite-open")?.focus();
  },
};

const FileBrowser = {
  context: null,
  request: 0,
  branchLoads: new WeakMap(),

  init() {
    FileFavorites.init();
    FileActions.init();
    PathOpener.init();
    this.initUpload();
    this.initNameTooltip();
    this.initResize();
    $("files-new-entry").addEventListener("click", () => this.openNewEntry());
    $("new-entry-kind").addEventListener("change", () => this.updateNewEntry());
    $("new-entry-form").addEventListener("submit", (event) => this.createEntry(event));
    $("new-entry-dialog").addEventListener("close", (event) => {
      if (!event.target.open) this.newEntryTarget = null;
    });
    this.toggles = document.querySelectorAll('button[aria-controls="file-sidebar"]');
    for (const toggle of this.toggles) {
      toggle.addEventListener("click", () => this.opened() ? this.close() : this.open());
    }
    $("files-close").addEventListener("click", () => this.close());
    $("files-backdrop").addEventListener("click", () => this.close());
    $("files-refresh").addEventListener("click", () => {
      if (!this.context) return;
      this.context.listings.clear();
      this.navigate(this.context.directory);
    });
  },

  openNewEntry(kind = "markdown", destination = this.directoryDestination()) {
    const dialog = $("new-entry-dialog");
    if (!destination || destination.context !== this.context || dialog.open || this.creatingEntry) return;
    this.newEntryTarget = destination;
    $("new-entry-directory").textContent = [hostLabel(destination.context.host), destination.path].join(" · ");
    $("new-entry-form").reset();
    $("new-entry-kind").value = kind;
    this.updateNewEntry();
    dialog.showModal();
    $("new-entry-name").focus();
  },

  updateNewEntry() {
    const folder = $("new-entry-kind").value === "folder";
    $("new-entry-title").textContent = folder ? uiText("新建文件夹") : uiText("新建 Markdown");
    $("new-entry-name-label").textContent = folder ? uiText("文件夹名") : uiText("文件名");
    $("new-entry-name").placeholder = folder ? uiText("例如 实验记录") : uiText("例如 实验记录.md");
    $("new-entry-submit").textContent = folder ? uiText("创建") : uiText("创建并编辑");
    $("new-entry-error").textContent = "";
  },

  async createEntry(event) {
    event.preventDefault();
    const destination = this.newEntryTarget;
    if (!destination || this.creatingEntry) return;

    const kind = $("new-entry-kind");
    const isFolder = kind.value === "folder";
    const label = isFolder ? uiText("文件夹名") : uiText("文件名");
    const field = $("new-entry-name");
    const error = $("new-entry-error");
    const name = field.value.trim();
    if (!name || name === "." || name === ".." || /[/\\\x00-\x1f\x7f]/.test(name)) {
      error.textContent = uiText("请输入有效的{0}。", label);
      field.focus();
      return;
    }
    const entryName = isFolder || /\.(?:md|markdown|mdown|mdx)$/i.test(name) ? name : name + ".md";
    if (encoder.encode(entryName).length > 255) {
      error.textContent = uiText("{0}过长，请缩短后重试。", label);
      field.focus();
      return;
    }

    const {context, path} = destination;
    const request = this.request;
    const dialog = $("new-entry-dialog");
    const submit = $("new-entry-submit");
    this.creatingEntry = true;
    kind.disabled = field.disabled = submit.disabled = true;
    submit.textContent = uiText("创建中…");
    error.textContent = "";
    try {
      if (isFolder) await api("/api/folder-create", {host: context.host, params: {path}, data: {name: entryName}});
      else await this.uploadFile(context.host, path, new File([], entryName), () => {});
    } catch (failure) {
      const message = failure.message || (isFolder ? uiText("新建文件夹失败") : uiText("新建文件失败"));
      if (dialog.open) {
        field.disabled = false;
        error.textContent = message;
        field.focus();
      } else notice(message, true);
      return;
    } finally {
      this.creatingEntry = false;
      kind.disabled = field.disabled = submit.disabled = false;
      submit.textContent = isFolder ? uiText("创建") : uiText("创建并编辑");
    }
    const visible = dialog.open && this.context === context && this.request === request && this.opened();
    if (dialog.open) dialog.close();
    this.refreshVisibleDirectory(destination, entryName).then((row) => {
      if (isFolder && row?.isConnected) row.scrollIntoView({block: "nearest"});
    }).catch((failure) => {
      notice(uiText("已创建 {0}，目录刷新失败。{1}", entryName, failure.message), true);
    });
    if (isFolder || !visible) {
      notice(uiText("已新建 ") + entryName);
      return;
    }
    const target = {path: folderJoin(path, entryName)};
    await FilePreview.open(target, context);
    if (FilePreview.current?.target === target && $("file-dialog").open) {
      MarkdownEditor.open();
      if (MarkdownEditor.session?.current === FilePreview.current) $("markdown-source-text").focus({preventScroll: true});
    }
  },

  initNameTooltip() {
    const tree = $("files-tree");
    tree.addEventListener("pointerover", (event) => {
      if (event.pointerType === "touch" || this.resizeDrag) return;
      const row = event.target.closest(".files-row");
      if (row === this.nameTooltipRow) return;
      this.hideNameTooltip();
      const name = row?.querySelector("span");
      if (!name || name.scrollWidth <= name.clientWidth) return;
      this.nameTooltipRow = row;
      this.nameTooltipTimer = setTimeout(() => {
        if (!row.isConnected || !this.opened() || name.scrollWidth <= name.clientWidth) return;
        const tip = $("files-name-tooltip");
        const rect = name.getBoundingClientRect();
        tip.textContent = name.textContent;
        tip.hidden = false;
        const left = Math.max(8, Math.min(rect.left, innerWidth - tip.offsetWidth - 8));
        const below = rect.bottom + 7;
        const top = below + tip.offsetHeight <= innerHeight - 8 ? below : rect.top - tip.offsetHeight - 7;
        Object.assign(tip.style, {left: left + "px", top: Math.max(8, top) + "px"});
      }, 400);
    });
    tree.addEventListener("pointerout", (event) => {
      if (!this.nameTooltipRow?.contains(event.relatedTarget)) this.hideNameTooltip();
    });
    tree.addEventListener("scroll", () => this.hideNameTooltip(), {passive: true});
    tree.addEventListener("click", () => this.hideNameTooltip());
    tree.addEventListener("keydown", (event) => {
      if (event.key === "Escape") this.hideNameTooltip();
    });
    window.addEventListener("resize", () => this.hideNameTooltip());
  },

  hideNameTooltip() {
    clearTimeout(this.nameTooltipTimer);
    this.nameTooltipRow = null;
    $("files-name-tooltip").hidden = true;
  },

  initResize() {
    const divider = $("file-sidebar-resizer");
    const panel = $("file-sidebar");
    divider.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      this.hideNameTooltip();
      this.resizeDrag = {id: event.pointerId, start: event.clientX, width: panel.offsetWidth};
      divider.setPointerCapture(event.pointerId);
      $("workspace").classList.add("files-resizing");
    });
    divider.addEventListener("pointermove", (event) => {
      const drag = this.resizeDrag;
      if (drag?.id === event.pointerId) this.setWidth(drag.width + event.clientX - drag.start);
    });
    const end = (event) => {
      if (this.resizeDrag?.id !== event.pointerId) return;
      this.finishResize();
    };
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) divider.addEventListener(type, end);
    divider.addEventListener("keydown", (event) => {
      const width = panel.offsetWidth;
      const target = {ArrowLeft: width - 24, ArrowRight: width + 24, Home: 248, End: this.maxWidth()}[event.key];
      if (target === undefined) return;
      event.preventDefault();
      this.setWidth(target);
      this.finishResize();
    });
    new ResizeObserver(() => {
      if (!panel.offsetWidth || !divider.getClientRects().length) return;
      divider.setAttribute("aria-valuemax", this.maxWidth());
      divider.setAttribute("aria-valuenow", panel.offsetWidth);
    }).observe(panel);
  },

  maxWidth() {
    const width = $("workspace").clientWidth;
    return Math.max(248, Math.floor(Math.min(width * .68, width - 330)));
  },

  setWidth(width) {
    const next = Math.max(248, Math.min(this.maxWidth(), Math.round(width)));
    workspaceLayout.filesWidth = next;
    $("workspace").style.setProperty("--file-sidebar-width", next + "px");
  },

  finishResize() {
    const drag = this.resizeDrag;
    this.resizeDrag = null;
    $("workspace").classList.remove("files-resizing");
    const divider = $("file-sidebar-resizer");
    if (drag && divider.hasPointerCapture(drag.id)) divider.releasePointerCapture(drag.id);
    remember("bridge-layout", workspaceLayout);
    syncMacLayout();
  },

  directoryDestination(node, useSelection = true) {
    const context = this.context;
    if (!context?.uploadDirectory) return null;
    const tree = $("files-tree");
    const crumb = node?.closest("#files-parents [data-directory-path]");
    const hovered = node && tree.contains(node) ? node.closest(".files-directory") : null;
    const focus = context.uploadFocus;
    const folder = crumb ? null : hovered || (useSelection && focus?.getClientRects().length && tree.contains(focus) ? focus : null);
    return {context, folder, crumb, path: crumb?.dataset.directoryPath || folder?.dataset.directoryPath || context.uploadDirectory};
  },

  focusUploadFolder(context, folder) {
    if (this.context !== context) return;
    context.uploadFocus?.firstElementChild.removeAttribute("aria-current");
    context.uploadFocus = folder;
    folder?.firstElementChild.setAttribute("aria-current", "location");
    this.updateUploadDestination();
  },

  updateUploadDestination(destination = this.directoryDestination(), verb = uiText("已选目录")) {
    const active = this.directoryDestination();
    const hint = $("files-upload-destination");
    hint.hidden = !destination;
    const path = destination?.path;
    const current = destination?.context.uploadDirectory;
    const prefix = current === "/" ? "/" : current + "/";
    const label = path?.startsWith(prefix) && path !== current
      ? path.slice(prefix.length)
      : path?.split("/").filter(Boolean).at(-1) || path;
    const text = $("files-upload-target");
    text.textContent = path ? verb + " " + label : "";
    text.title = path || "";
    $("files-upload-root").hidden = !active?.folder;
    const upload = $("files-upload");
    const create = $("files-new-entry");
    create.disabled = !active;
    create.title = active ? uiText("新建于 {0}", active.path) : uiText("新建文件或文件夹");
    const pack = $("files-folder-pack");
    pack.disabled = !active || active.path === "/";
    pack.title = active ? uiText("下载 ") + active.path + uiText(" 为 ZIP") : uiText("下载文件夹");
    upload.disabled = !active || this.uploading;
    upload.title = active ? uiText("上传到 ") + active.path : uiText("上传到当前目录");
    $("files-upload-folder").disabled = upload.disabled;
  },

  highlightDrop(destination = null, moving = false) {
    const folder = destination?.folder || null;
    const crumb = destination?.crumb || null;
    if (this.dropFolder !== folder) {
      clearTimeout(this.dropExpandTimer);
      this.dropFolder?.classList.remove("files-drop-folder");
      folder?.classList.add("files-drop-folder");
      this.dropFolder = folder;
      if (folder && !folder.open) {
        this.dropExpandTimer = setTimeout(() => {
          if (this.dropFolder === folder && folder.isConnected) folder.open = true;
        }, 600);
      }
    }
    if (this.dropCrumb !== crumb) {
      this.dropCrumb?.classList.remove("files-drop-crumb");
      crumb?.classList.add("files-drop-crumb");
      this.dropCrumb = crumb;
    }
    $("file-sidebar").classList.toggle("files-dragging", Boolean(destination && !folder && !crumb));
    this.updateUploadDestination(destination || this.directoryDestination(), moving ? uiText("移动到") : destination ? uiText("拖放到") : uiText("已选目录"));
  },

  async refreshVisibleDirectory(destination, selected) {
    const {context, folder, path} = destination;
    this.invalidateDirectory(context, path);
    if (!this.opened() || this.context !== context) return;
    const tree = $("files-tree");
    if (folder && tree.contains(folder)) {
      folder.open = true;
      return this.loadBranch(context, folder, selected, true);
    } else if (path === context.uploadDirectory) {
      const request = this.request;
      const listing = await this.list(context, path, selected.startsWith("."));
      if (this.context === context && request === this.request) return this.render(context, listing, tree, selected);
    }
  },

  async loadBranch(context, entry, selected = "", refresh = false) {
    const active = this.branchLoads.get(entry);
    if (!refresh && (active?.loading || active?.loaded)) return;
    const state = {loading: true, loaded: false};
    this.branchLoads.set(entry, state);
    const branch = entry.lastElementChild;
    if (!active?.loaded) branch.replaceChildren(element("p", "list-message", uiText("正在读取…")));
    try {
      const listing = await this.list(context, entry.dataset.directoryPath, selected.startsWith("."));
      if (this.context !== context || !entry.isConnected || this.branchLoads.get(entry) !== state) return;
      const row = this.render(context, listing, branch, selected);
      state.loaded = true;
      return row;
    } catch (error) {
      if (entry.isConnected && this.branchLoads.get(entry) === state) {
        branch.replaceChildren(element("p", "list-message", error.message));
      }
    } finally { state.loading = false; }
  },

  startFileDrag(event) {
    const row = event.target.closest("[data-file-path]");
    if (!row) return;
    if (!this.context?.uploadDirectory || this.movingFiles) {
      event.preventDefault();
      return;
    }
    const path = row.dataset.filePath;
    const paths = FileActions.selected.has(path) ? [...FileActions.selected] : [path];
    this.draggedFiles = {context: this.context, paths};
    this.hideNameTooltip();
    FileActions.closeMenu();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-workspace-files", "move");
    row.classList.add("file-drag-source");
  },

  finishFileDrag() {
    this.draggedFiles = null;
    $("files-tree").querySelector(".file-drag-source")?.classList.remove("file-drag-source");
    this.highlightDrop();
  },

  async moveFiles(drag, destination) {
    if (this.movingFiles || drag.context !== destination.context) return;
    const path = destination.path;
    const paths = drag.paths.filter((file) => this.parentDirectory(file) !== path);
    if (!paths.length) return;
    if (paths.length > 200) return notice(uiText("每次最多移动 200 个文件。"), true);
    const context = drag.context;
    const status = $("files-action-status");
    this.movingFiles = true;
    status.textContent = uiText("正在移动文件…");
    try {
      const result = await api("/api/file-actions", {
        host: context.host, data: {action: "move", paths, destination: path},
      });
      if (result.favorites) {
        FileFavorites.entries = result.favorites;
        FileFavorites.render();
        FileFavorites.updateStar();
      }
      if (result.moved.length) {
        this.invalidateDirectory(context, path);
        for (const item of result.moved) this.invalidateDirectory(context, this.parentDirectory(item.source));
        if (this.context === context) {
          const moved = new Set(result.moved.map((item) => item.source));
          for (const row of FileActions.rows()) {
            if (!moved.has(row.dataset.filePath)) continue;
            const parent = row.parentElement;
            row.remove();
            if (!parent.firstElementChild) parent.append(element("p", "list-message", uiText("目录为空。")));
          }
          for (const source of moved) FileActions.selected.delete(source);
          if (moved.has(FileActions.anchor)) FileActions.anchor = null;
          FileActions.changed();
          await this.refreshVisibleDirectory(destination, result.moved[0].path.split("/").pop());
        }
      }
      if (this.context === context) {
        const failures = result.failures.map((item) => `${item.path.split("/").pop()}（${uiError(item.error)}）`);
        status.textContent = [result.moved.length ? uiText("已移动 {0} 个文件", result.moved.length) : "",
          failures.length ? uiText("失败：{0}", failures.join(uiText("、"))) : ""].filter(Boolean).join(uiText("。")) || uiText("文件已在目标目录");
      }
    } catch (error) {
      if (this.context === context) status.textContent = error.message;
      else notice(error.message, true);
    } finally {
      this.movingFiles = false;
    }
  },

  parentDirectory(path) {
    return path.slice(0, path.lastIndexOf("/")) || "/";
  },

  dropDestination(node, drag) {
    const destination = this.directoryDestination(node);
    if (!drag) return this.uploading ? null : destination;
    return destination?.context === drag.context && !this.movingFiles &&
      drag.paths.some((path) => this.parentDirectory(path) !== destination.path) ? destination : null;
  },

  initUpload() {
    const input = $("files-upload-input");
    const folderInput = $("files-upload-folder-input");
    const panel = $("file-sidebar");
    $("files-upload-folder").hidden = displayClient === "android" || !("webkitdirectory" in folderInput);
    for (const [buttonId, picker] of [["files-upload", input], ["files-upload-folder", folderInput]]) {
      $(buttonId).addEventListener("click", () => {
        const destination = this.directoryDestination();
        if (!destination || this.uploading) return;
        this.pickerDestination = destination;
        picker.click();
      });
      picker.addEventListener("change", () => {
        const files = Array.from(picker.files || []);
        picker.value = "";
        const destination = this.pickerDestination;
        this.pickerDestination = null;
        this.uploadFiles(files, destination);
      });
    }
    $("files-upload-root").addEventListener("click", () => this.focusUploadFolder(this.context, null));
    $("files-tree").addEventListener("dragstart", (event) => this.startFileDrag(event));
    $("files-tree").addEventListener("dragend", () => this.finishFileDrag());
    panel.addEventListener("dragover", (event) => {
      const transfer = event.dataTransfer;
      const drag = transfer.types.includes("application/x-workspace-files") && this.draggedFiles;
      if (!drag && !transfer.types.includes("Files")) return;
      event.preventDefault();
      this.hideNameTooltip();
      const destination = this.dropDestination(event.target, drag);
      transfer.dropEffect = destination ? (drag ? "move" : "copy") : "none";
      this.highlightDrop(destination, Boolean(drag && destination));
    });
    panel.addEventListener("dragleave", (event) => {
      if (!panel.contains(event.relatedTarget)) this.highlightDrop();
    });
    panel.addEventListener("drop", (event) => {
      const transfer = event.dataTransfer;
      const drag = transfer.types.includes("application/x-workspace-files") && this.draggedFiles;
      if (!drag && !transfer.types.includes("Files")) return;
      event.preventDefault();
      const destination = this.dropDestination(event.target, drag);
      this.finishFileDrag();
      if (!destination) return;
      if (drag) {
        this.moveFiles(drag, destination);
        return;
      }
      this.focusUploadFolder(destination.context, destination.folder);
      this.uploadDrop(transfer, destination);
    });
  },

  async uploadDrop(transfer, destination) {
    if (this.uploading || !destination) return;
    // Capture the entries synchronously while the browser grants drop access.
    const items = Array.from(transfer.items || []).filter((item) => item.kind === "file")
      .map((item) => item.webkitGetAsEntry?.() || item.getAsFile()).filter(Boolean);
    const files = Array.from(transfer.files);
    const directories = [];
    const dropped = [];
    const paths = new Map();
    async function visit(item, parent) {
      if (item.isDirectory) {
        const relative = parent ? parent + "/" + item.name : item.name;
        const reader = item.createReader();
        let empty = true;
        for (;;) {
          const children = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
          if (!children.length) break;
          empty = false;
          for (const child of children) await visit(child, relative);
        }
        if (empty) directories.push(relative);
        return;
      }
      const file = item.isFile ? await new Promise((resolve, reject) => item.file(resolve, reject)) : item;
      dropped.push(file);
      paths.set(file, parent ? parent + "/" + file.name : file.name);
    }
    this.uploading = true;
    this.updateUploadDestination();
    $("files-upload-status").textContent = uiText("正在读取拖入的文件…");
    try {
      for (const item of items.length ? items : files) await visit(item, "");
    } catch (error) {
      $("files-upload-status").textContent = uiText("无法读取拖入的文件夹。") + (error.message || "");
      return;
    } finally {
      this.uploading = false;
      this.updateUploadDestination();
    }
    await this.uploadFiles(dropped, destination, {directories, paths});
  },

  uploadFile(host, path, file, progress, subdir = "") {
    return new Promise((resolve, reject) => {
      const upload = new XMLHttpRequest();
      const query = new URLSearchParams({host, path, name: file.name});
      if (subdir) query.set("subdir", subdir);
      upload.open("POST", "/api/file-write?" + query);
      upload.setRequestHeader("Content-Type", "application/octet-stream");
      upload.upload.onprogress = ({loaded}) => progress(loaded);
      upload.onload = () => upload.status >= 200 && upload.status < 300 ? resolve() :
        reject(new Error(uiError(upload.responseText) || uiText("上传失败")));
      upload.onerror = () => reject(new Error(uiText("连接中断")));
      upload.send(file);
    });
  },

  async uploadFiles(files, destination, {directories = [], paths = new Map()} = {}) {
    const count = files.length + directories.length;
    if (!count || this.uploading || !destination) return;
    const {context, path} = destination;
    const control = $("files-upload");
    const status = $("files-upload-status");
    const meter = $("files-upload-progress");
    this.uploading = true;
    control.disabled = true;
    this.updateUploadDestination();
    const failures = [];
    const saved = [];
    const changed = new Set([path]);
    const total = files.reduce((sum, file) => sum + file.size, 0);
    let completed = 0;
    let createdFolders = 0;
    const markPath = (relative) => {
      let parent = path;
      for (const part of relative.split("/").filter(Boolean)) {
        parent = folderJoin(parent, part);
        changed.add(parent);
      }
    };
    meter.hidden = false;
    meter.max = total || count;
    meter.value = 0;
    for (const file of files) {
      const relative = paths.get(file) || file.webkitRelativePath || file.name;
      const subdir = relative.split("/").slice(0, -1).join("/");
      status.textContent = uiText("上传 {0}/{1} · {2}", saved.length + failures.length + 1, count, relative);
      try {
        if (file.size > 256 * 1024 * 1024) throw new Error(uiText("超过 256 MiB"));
        await this.uploadFile(context.host, path, file, (bytes) => {
          meter.value = completed + bytes;
        }, subdir);
        markPath(subdir);
        saved.push(relative);
      } catch (error) {
        failures.push(`${relative}（${error.message}）`);
      }
      completed += total ? file.size : 1;
      meter.value = completed;
    }
    for (const subdir of directories) {
      status.textContent = uiText("创建文件夹 · ") + subdir;
      try {
        await api("/api/folder-upload", {host: context.host, params: {path}, data: {subdir}});
        markPath(subdir);
        createdFolders++;
      } catch (error) {
        failures.push(`${subdir}（${error.message}）`);
      }
      if (!total) meter.value += 1;
    }
    meter.hidden = true;
    this.uploading = false;
    this.updateUploadDestination();
    status.textContent = [saved.length ? uiText("已上传 {0} 个文件", saved.length) : "",
      createdFolders ? uiText("已创建 {0} 个空文件夹", createdFolders) : "",
      failures.length ? uiText("失败：{0}", failures.join(uiText("、"))) : ""].filter(Boolean).join(uiText("。"));
    if (saved.length || createdFolders) {
      try {
        for (const directory of changed) this.invalidateDirectory(context, directory);
        const selected = (saved[0] || directories[0]).split("/")[0];
        await this.refreshVisibleDirectory(destination, selected);
        if (this.context === context && this.opened()) {
          for (const folder of $("files-tree").querySelectorAll(".files-directory[open]")) {
            const directory = folder.dataset.directoryPath;
            if (directory !== path && changed.has(directory)) await this.loadBranch(context, folder, "", true);
          }
        }
      }
      catch (error) { notice(error.message, true); }
    }
  },

  invalidateDirectory(context, path) {
    context.listings.delete(this.listingKey(path, false));
    context.listings.delete(this.listingKey(path, true));
  },

  opened() { return !$("file-sidebar").hidden; },

  scope() {
    const current = $("workspace").classList.contains("show-terminal") ? state.current : null;
    const host = current?.host || state.host;
    const cwd = current?.resolved_cwd || current?.cwd;
    const project = host === state.host && state.path;
    const includes = project && (!cwd || project === "/" || cwd === project || cwd.startsWith(project + "/"));
    return {host, path: includes ? project : cwd || project || "~"};
  },

  sync() {
    const scope = this.scope();
    if (!scope.host || (this.context?.host === scope.host && this.context.path === scope.path)) return;
    this.context = {...scope, directory: scope.path, listings: new Map()};
    $("files-host").textContent = scope.host;
    this.navigate(scope.path);
  },

  open() {
    if (!this.scope().host) return;
    this.show();
    this.sync();
  },

  show() {
    if (Number.isFinite(workspaceLayout.filesWidth)) {
      $("workspace").style.setProperty("--file-sidebar-width", workspaceLayout.filesWidth + "px");
    }
    $("file-sidebar").hidden = false;
    $("files-backdrop").hidden = false;
    for (const toggle of this.toggles) toggle.setAttribute("aria-expanded", "true");
    $("workspace").classList.add("files-open");
    this.updateUploadDestination();
    $("files-close").focus({preventScroll: true});
    syncMacLayout();
  },

  locate(host, path) {
    const split = path.lastIndexOf("/");
    const parent = path.slice(0, split) || "/";
    const name = path.slice(split + 1);
    if (this.context?.host !== host) {
      const scope = this.scope();
      this.context = {host, path: scope.host === host ? scope.path : parent, listings: new Map()};
      $("files-host").textContent = host;
    }
    this.show();
    const hidden = name.startsWith(".");
    this.context.listings.delete(this.listingKey(parent, hidden));
    return this.navigate(parent, name);
  },

  close(returnFocus = true) {
    if (!this.opened()) return false;
    FileActions.reset();
    this.hideNameTooltip();
    this.finishFileDrag();
    if (this.resizeDrag) this.finishResize();
    $("file-sidebar").hidden = true;
    $("files-backdrop").hidden = true;
    for (const toggle of this.toggles) toggle.setAttribute("aria-expanded", "false");
    $("workspace").classList.remove("files-open");
    if (returnFocus) {
      const visibleToggle = Array.from(this.toggles).find((toggle) => toggle.getClientRects().length);
      visibleToggle?.focus({preventScroll: true});
    }
    syncMacLayout();
    return true;
  },

  listingKey(path, hidden) { return hidden ? "\0" + path : path; },

  list(context, path, hidden = false) {
    const key = this.listingKey(path, hidden);
    if (!context.listings.has(key)) {
      const loading = api("/api/directories", {host: context.host, params: {path, files: "1", hidden: hidden ? "1" : "0"}})
        .catch((error) => {
          if (context.listings.get(key) === loading) context.listings.delete(key);
          throw error;
        });
      context.listings.set(key, loading);
    }
    return context.listings.get(key);
  },

  async navigate(path, selected = "") {
    const context = this.context;
    const request = ++this.request;
    context.directory = path;
    context.uploadDirectory = null;
    context.uploadFocus = null;
    this.highlightDrop();
    const tree = $("files-tree");
    this.hideNameTooltip();
    FileActions.reset();
    this.breadcrumbs(path);
    tree.replaceChildren(element("p", "list-message", uiText("正在读取文件目录…")));
    try {
      const listing = await this.list(context, path, selected.startsWith("."));
      if (this.context !== context || this.request !== request) return;
      context.directory = listing.path;
      context.uploadDirectory = listing.path;
      this.updateUploadDestination();
      this.breadcrumbs(listing.path);
      tree.scrollTop = 0;
      const file = this.render(context, listing, tree, selected);
      if (file && this.opened()) {
        file.focus({preventScroll: true});
        file.scrollIntoView({block: "nearest"});
      } else if (selected && this.opened()) notice(uiText("已打开文件所在目录，当前列表找不到该文件。"), true);
    } catch (error) {
      if (this.context === context && this.request === request) {
        tree.replaceChildren(element("p", "list-message", error.message));
      }
    }
  },

  breadcrumbs(path) {
    const steps = path.startsWith("/") ? [["/", "/"]] : [[path, path]];
    if (path.startsWith("/")) {
      let resolved = "";
      for (const segment of path.split("/").filter(Boolean)) {
        resolved += "/" + segment;
        steps.push([segment, resolved]);
      }
    }
    const nodes = [];
    for (const [label, directory] of steps) {
      if (directory === path) {
        const current = element("span", "", label);
        current.setAttribute("aria-current", "page");
        current.dataset.directoryPath = directory;
        nodes.push(current);
      } else {
        const parent = button(label, "text-button", () => this.navigate(directory));
        parent.title = directory;
        parent.dataset.directoryPath = directory;
        nodes.push(parent);
      }
      const separator = element("span", "files-separator", "›");
      separator.setAttribute("aria-hidden", "true");
      nodes.push(separator);
    }
    nodes.pop();
    $("files-parents").replaceChildren(...nodes);
  },

  render(context, listing, tree, selected) {
    const existingFolders = new Map(Array.from(tree.children)
      .filter((node) => node.matches(".files-directory"))
      .map((node) => [node.dataset.directoryPath, node]));
    const children = document.createDocumentFragment();
    let revealed;
    for (const name of listing.directories) {
      const path = folderJoin(listing.path, name);
      if (existingFolders.has(path)) {
        const entry = existingFolders.get(path);
        if (name === selected) revealed = entry.firstElementChild;
        children.append(entry);
        continue;
      }
      const entry = element("details", "files-directory");
      entry.dataset.directoryPath = path;
      const title = element("summary", "files-row");
      const arrow = element("i", "files-arrow");
      arrow.setAttribute("aria-hidden", "true");
      title.append(arrow, icon("folder"), element("span", "", name));
      const branch = element("div", "files-branch");
      title.addEventListener("click", () => this.focusUploadFolder(context, entry));
      entry.addEventListener("toggle", () => {
        if (entry.open) this.loadBranch(context, entry);
        else if (branch.contains(context.uploadFocus)) this.focusUploadFolder(context, entry);
      });
      entry.append(title, branch);
      if (name === selected) revealed = title;
      children.append(entry);
    }
    for (const name of listing.files || []) {
      const path = folderJoin(listing.path, name);
      const file = button("", "files-row", (event) => FileActions.openFile(event, path, context), "file");
      file.dataset.filePath = path;
      file.draggable = true;
      if (name === selected) {
        revealed = file;
        file.setAttribute("aria-current", "true");
      }
      file.append(element("span", "", name));
      children.append(file);
    }
    tree.replaceChildren(children.childNodes.length ? children : element("p", "list-message", uiText("目录为空。")));
    FileActions.update();
    return revealed;
  },
};
