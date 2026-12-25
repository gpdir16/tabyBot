((T) => {
    "use strict";

    T.sidebarCtx ??= {};
    const C = T.sidebarCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);
    const listEl = document.getElementById("botList");

    function snippet(text) {
        const strip = T.md?.stripPreview;
        const out = strip
            ? strip(text)
            : String(text || "")
                  .replace(/\s+/g, " ")
                  .trim();
        return out;
    }

    function previewFromTurns(turns) {
        for (let i = (turns || []).length - 1; i >= 0; i--) {
            const messages = turns[i]?.messages || [];
            for (let j = messages.length - 1; j >= 0; j--) {
                const m = messages[j];
                if (m?.role !== "user" && m?.role !== "assistant") continue;
                const text = snippet(m.content);
                if (text) return text;
            }
        }
        return "";
    }

    function previewOf(bot) {
        const c = state.conv(bot.uuid);
        const pending = c?.pending || [];
        for (let i = pending.length - 1; i >= 0; i--) {
            const text = snippet(pending[i]?.text);
            if (text) return text;
        }
        const live = c?.live;
        const inter = live?.intermediate || [];
        for (let i = inter.length - 1; i >= 0; i--) {
            const text = snippet(inter[i]);
            if (text) return text;
        }
        const liveText = live?.automated ? "" : snippet(live?.text);
        if (liveText) return liveText;
        const fromMeta = snippet(c?.meta?.preview);
        if (fromMeta) return fromMeta;
        const fromBot = snippet(bot.preview);
        if (fromBot) return fromBot;
        const fromTurns = previewFromTurns(c?.turns);
        if (fromTurns) return fromTurns;
        return "";
    }

    const hydrated = new Set();

    async function hydratePreviews() {
        if (state.state.offline) return;
        for (const bot of state.chats()) {
            const id = bot.uuid;
            if (!id || hydrated.has(id) || previewOf(bot)) continue;
            if (id === state.state.currentId || state.conv(id).fetchedAt) continue;
            hydrated.add(id);
            try {
                await state.refreshTurns(id);
                render();
            } catch {
                hydrated.delete(id);
            }
        }
    }

    function unreadOf(bot) {
        if (T.chat?.isViewing?.(bot.uuid)) return 0;
        return Number(state.state.convs.get(bot.uuid)?.meta?.unread) || 0;
    }

    const unreadText = (n) => (n > 99 ? "99+" : String(n));

    function locale() {
        const lang = T.i18n.getLang();
        return lang === "ko" ? "ko-KR" : lang === "ja" ? "ja-JP" : "en-US";
    }

    function listTime(at) {
        const ms = Date.parse(at || "");
        if (!Number.isFinite(ms)) return "";
        const d = new Date(ms);
        const now = new Date();
        const days = T.time.dayDiff(now, d);
        try {
            if (days <= 0) return T.time.format(d, { hour: "numeric", minute: "2-digit" }, locale());
            if (days < 7) return T.time.format(d, { weekday: "short" }, locale());
            const sameYear = T.time.parts(d).y === T.time.parts(now).y;
            return T.time.format(
                d,
                sameYear ? { month: "numeric", day: "numeric" } : { year: "2-digit", month: "numeric", day: "numeric" },
                locale(),
            );
        } catch {
            return "";
        }
    }

    function buildRow(bot, inGroup = false) {
        const live = state.conv(bot.uuid)?.live;
        const preview = previewOf(bot);
        const unread = unreadOf(bot);
        const empty = !preview;
        const previewText = empty ? t(bot.isGroup ? "groupNoMessages" : "botNoJob") : preview;
        const time = empty ? "" : listTime(recencyOf(bot));
        const row = T.h(
            "div",
            {
                class: `bot-row${inGroup ? " in-group" : ""}${state.state.currentId === bot.uuid ? " active" : ""}`,
                "aria-current": state.state.currentId === bot.uuid ? "true" : null,
                role: "button",
                "aria-label": `${bot.name}. ${T.md.previewPlain(previewText)}`.trim(),
                tabindex: "0",
            },
            [
                T.chatAvatar(bot),
                T.h("span", { class: "bot-meta" }, [
                    T.h("span", { class: "bot-line" }, [
                        T.h("span", { class: "bot-name" }, [
                            T.h("span", { class: "bot-name-text", text: bot.name }),
                            live ? T.h("span", { class: "live-dot", role: "status", "aria-label": T.i18n.t("runningState") }) : null,
                        ]),
                        time ? T.h("span", { class: "bot-time", text: time }) : null,
                    ]),
                    T.h("span", { class: "bot-line" }, [
                        T.h("span", { class: `bot-persona${live ? " is-live" : ""}` }, T.md.previewNodes(previewText)),
                        unread
                            ? T.h("span", {
                                  class: "bot-unread",
                                  text: unreadText(unread),
                                  "aria-label": t("unreadCount", { n: unread }),
                              })
                            : null,
                    ]),
                ]),
            ],
        );
        T.ctxmenu.attach(row, () => (bot.isGroup ? groupMenuItems(bot) : botMenuItems(bot)));
        row.addEventListener(
            "pointerdown",
            () => {
                if (state.state.offline || state.conv(bot.uuid).fetchedAt) return;
                state.refreshTurns(bot.uuid).catch(() => {
                    /* 미리 받기 실패는 열 때 다시 시도한다 */
                });
            },
            { passive: true },
        );
        row.addEventListener("click", () => C.openBot(bot));
        row.addEventListener("keydown", (e) => {
            if ((e.key === "Enter" || e.key === " ") && !e.isComposing) {
                e.preventDefault();
                C.openBot(bot);
            }
        });
        return row;
    }

    function botMenuItems(bot) {
        return [
            { label: t("botSettings"), icon: "settings", defer: true, onSelect: () => T.settingsUI.open({ agentId: bot.id }) },
            folderMenuItem(bot),
        ];
    }

    function groupMenuItems(group) {
        return [{ label: t("groupInfo"), icon: "settings", defer: true, onSelect: () => T.chatInfo.open(group) }, folderMenuItem(group)];
    }

    function folderMenuItem(chat) {
        const newFolder = () => T.settingsUI.open({ tab: "folders", folderNew: true, folderChat: chat.uuid });
        return (state.state.folders || []).length
            ? { label: t("folderAdd"), icon: "folder", children: () => folderPickItems(chat, newFolder) }
            : { label: t("folderAdd"), icon: "folder", defer: true, onSelect: newFolder };
    }

    function folderPickItems(chat, newFolder) {
        const current = C.folderOf(chat);
        return [
            ...(state.state.folders || []).map((f) => ({
                label: f.name,
                checked: f.id === current,
                onSelect: () => void C.assignChatFolder(chat, f.id === current ? "" : f.id),
            })),
            { sep: true },
            { label: t("folderNew"), icon: "plus", defer: true, onSelect: newFolder },
        ];
    }

    function tabMenuItems(folderId) {
        return [
            {
                label: t(folderId ? "folderEdit" : "folderManage"),
                icon: "settings",
                defer: true,
                onSelect: () => T.settingsUI.open({ tab: "folders", folderId: folderId || null }),
            },
        ];
    }

    function recencyOf(bot) {
        return state.state.convs.get(bot.uuid)?.meta?.updatedAt || "";
    }

    function renderConn() {
        const lost = state.state.conn === "disconnected" && !state.state.offline;
        const label = t("connectionLost");
        const spaceBtn = document.querySelector("#spaces .space[data-conn]");
        const dot = spaceBtn?.querySelector(".conn-dot") || null;
        if (dot) {
            dot.hidden = !lost;
            dot.setAttribute("aria-hidden", "true");
            if (lost) dot.setAttribute("title", label);
            else dot.removeAttribute("title");
        }
        spaceBtn?.setAttribute("aria-label", lost ? `${t("settings")}, ${label}` : t("settings"));
    }

    function folderEntries(bots) {
        const folders = state.state.folders || [];
        const groups = folders.map((folder) => {
            const members = bots.filter((b) => C.folderOf(b) === folder.id);
            let at = "";
            for (const bot of members) {
                const time = recencyOf(bot);
                if (time > at) at = time;
            }
            return { folder, members, at };
        });
        const loose = bots.filter((b) => !C.folderOf(b)).map((bot) => ({ bot, at: recencyOf(bot) }));
        return [...groups, ...loose].sort((a, b) => b.at.localeCompare(a.at));
    }

    function botRows(bots, active) {
        if (!active && C.foldersInList()) {
            const rows = [];
            for (const entry of folderEntries(bots)) {
                if (entry.bot) {
                    rows.push(buildRow(entry.bot));
                    continue;
                }
                rows.push(C.buildFolderHeader(entry.folder, entry.members));
                if (!C.isFolderCollapsed(entry.folder.id)) for (const bot of entry.members) rows.push(buildRow(bot, true));
            }
            return rows;
        }
        const shown = active ? bots.filter((b) => C.folderOf(b) === active) : C.allExcludesFoldered() ? bots.filter((b) => !C.folderOf(b)) : bots;
        return shown.map((bot) => buildRow(bot));
    }

    function listRows(active) {
        const rows = [];
        const bots = state.chats();
        bots.sort((a, b) => recencyOf(b).localeCompare(recencyOf(a)));
        rows.push(...botRows(bots, active));
        if (!rows.length) rows.push(T.h("div", { class: "sb-empty", text: t("noBots") }));
        return rows;
    }

    C.listTouching = false;

    C.renderPending = false;

    function render(force) {
        if (!listEl) return;
        if (C.listTouching && !force) {
            C.renderPending = true;
            return;
        }
        C.renderPending = false;
        C.renderTabs();
        listEl.replaceChildren(...listRows(C.activeFolderId()));
    }

    C.hydratePreviews = hydratePreviews;
    C.unreadOf = unreadOf;
    C.unreadText = unreadText;
    C.tabMenuItems = tabMenuItems;
    C.renderConn = renderConn;
    C.listRows = listRows;
    C.render = render;
})(window.Taby);
