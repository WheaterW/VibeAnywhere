"use strict";

const SessionTrash = {
  target: null,
  loading: 0,

  init() {
    $("open-trash").addEventListener("click", () => this.open());
    $("trash-review").addEventListener("click", () => {
      $("trash-title").textContent = uiText("确认结束终端");
      $("trash-review").hidden = true;
      $("trash-consent").hidden = false;
      $("trash-submit").hidden = false;
      $("trash-checked").focus();
    });
    $("trash-checked").addEventListener("change", () => {
      $("trash-submit").disabled = !$("trash-checked").checked;
    });
    $("trash-submit").addEventListener("click", () => this.remove());
  },

  confirm(session, host) {
    const shell = session.kind === "shell";
    this.target = {host, kind: session.kind, id: session.id, token: session.token || session.live};
    $("trash-title").textContent = shell ? uiText("删除终端") : uiText("移入回收站");
    $("trash-target").textContent = session.title || session.id;
    $("trash-location").textContent = [hostLabel(host), kindName[session.kind], session.cwd].filter(Boolean).join(" · ");
    $("trash-summary").textContent = shell
      ? uiText("这会结束该终端。终端内正在运行的任务可能中断，终端记录无法恢复。")
      : this.target.token || session.background
        ? uiText("确认后会自动断开本工作台里的连接并移入回收站，后台任务可继续运行。")
        : uiText("会话将移入工作台回收站，可随时恢复。");
    $("trash-submit").textContent = shell ? uiText("结束并删除") : uiText("移入回收站");
    $("trash-review").hidden = !shell;
    $("trash-consent").hidden = true;
    $("trash-submit").hidden = shell;
    $("trash-checked").checked = false;
    $("trash-submit").disabled = shell;
    $("trash-error").textContent = "";
    $("trash-confirm").showModal();
  },

  async remove() {
    const target = this.target;
    if (!target || (target.kind === "shell" && !$("trash-checked").checked) || $("trash-submit").disabled) return;
    $("trash-submit").disabled = true;
    $("trash-error").textContent = "";
    const {host, kind, id, token} = target;
    const shell = kind === "shell";
    const findOpen = () => [...openSessions.keys()].find((item) => sameSession(item, target));
    // Ending a running shell may clear the tab's token before the API responds.
    const open = findOpen();
    try {
      if (shell) {
        await api("/api/terminal-delete", {host, data: {token, confirmed: true}});
      } else {
        await api("/api/session-trash", {host, data: {action: "trash", kind, id, confirmed: true}});
        Conversation.cache.delete(Conversation.cacheKey(target));
      }
      if (state.host === host && state.catalog) {
        if (!shell) state.catalog.sessions = state.catalog.sessions.filter((item) => item.kind !== kind || item.id !== id);
        state.catalog.live = state.catalog.live.filter((item) => !sameSession({...item, host}, target));
        render();
        loadCatalog(false, true);
      }
      if (this.target === target && $("trash-confirm").open) $("trash-confirm").close();
      const tab = openSessions.has(open) ? open : findOpen();
      if (tab) closeSession(tab);
      notice(shell ? uiText("终端已删除") : uiText("已移入回收站"));
    } catch (error) {
      if (this.target === target) {
        $("trash-error").textContent = error.message;
        $("trash-submit").disabled = shell && !$("trash-checked").checked;
      }
    }
  },

  open() {
    const host = state.host;
    if (!host) return;
    $("trash-host").textContent = host;
    $("trash-dialog").showModal();
    this.load(host);
  },

  async load(host) {
    const request = ++this.loading;
    const list = $("trash-list");
    list.replaceChildren(element("p", "list-message", uiText("正在读取回收站…")));
    try {
      const {items} = await api("/api/session-trash", {host});
      if (!$("trash-dialog").open || request !== this.loading) return;
      list.replaceChildren(...(items.length ? items.map((item) => {
        const row = element("div", "trash-row");
        const info = element("div");
        info.append(element("strong", "", item.title), element("p", "session-path",
          [kindName[item.kind], item.cwd].filter(Boolean).join(" · ")));
        const restore = button(uiText("恢复"), "secondary", () => this.restore(restore, host, item));
        row.append(info, restore);
        return row;
      }) : [element("p", "list-message", uiText("回收站为空。"))]));
    } catch (error) {
      if (request === this.loading) list.replaceChildren(element("p", "list-message", error.message));
    }
  },

  async restore(button, host, item) {
    button.disabled = true;
    try {
      await api("/api/session-trash", {host, data: {action: "restore", kind: item.kind, id: item.id}});
      if (state.host === host) loadCatalog(false, true);
      if ($("trash-dialog").open && $("trash-host").textContent === host) this.load(host);
      notice(uiText("会话已恢复"));
    } catch (error) {
      button.disabled = false;
      notice(error.message, true);
    }
  },
};
