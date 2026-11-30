/* tabyBot 웹 클라이언트: 검색(⌘K). 화면 이름, 대화, 메시지 본문을 한 자리에서 찾는다.

   판이 아니라 오버레이다. 열려 있는 화면과 입력, 열린 창은 그대로 두고 위에 얹기만 한다.
   결과는 세 묶음(메시지, 채팅, 화면)이고, ↑↓로 고르고 Enter로 연다. 메시지는 서버가 찾는다. */
((T) => {
    "use strict";

    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);
    const root = document.getElementById("overlayRoot");
    const LIST_ID = "spotList";
    const OPT_PREFIX = "spotOpt";

    let scrim = null;
    let box = null;
    let input = null;
    let list = null;
    let items = [];
    let selected = "";
    let hits = null;
    let loading = false;
    let seq = 0;
    let lastFocus = null;

    const isOpen = () => !!scrim && !scrim.hidden;

    function build() {
        list = T.h("div", { class: "spot-list", role: "listbox", id: LIST_ID, "aria-label": t("search") });
        input = T.h("input", {
            type: "text",
            class: "spot-input",
            placeholder: t("spotPlaceholder"),
            role: "combobox",
            "aria-label": t("search"),
            "aria-controls": LIST_ID,
            "aria-expanded": "true",
            "aria-autocomplete": "list",
            autocomplete: "off",
            spellcheck: "false",
            oninput: () => {
                selected = "";
                void searchMessages();
            },
            onkeydown: onKey,
        });
        box = T.h("div", { class: "spot-box", role: "dialog", "aria-modal": "true", "aria-label": t("search") }, [
            T.h("div", { class: "spot-field" }, [T.icon("search", "icon-sm"), input, T.h("kbd", { class: "spot-kbd", text: "esc" })]),
            list,
        ]);
        // 결과 줄은 탭 순서에서 빼고 화살표로만 오간다. 탭은 입력란에 머문다.
        box.addEventListener("keydown", (e) => {
            if (e.key !== "Tab") return;
            e.preventDefault();
            input.focus();
        });
        scrim = T.h("div", { class: "spot", hidden: true, onclick: (e) => e.target === scrim && close() }, [box]);
        root.append(scrim);
    }

    function open() {
        if (!scrim) build();
        if (isOpen()) {
            input.select();
            return;
        }
        lastFocus = document.activeElement;
        hits = null;
        loading = false;
        selected = "";
        input.value = "";
        scrim.hidden = false;
        fit();
        window.visualViewport?.addEventListener("resize", fit);
        window.visualViewport?.addEventListener("scroll", fit);
        input.focus();
        render();
    }

    // 키보드가 올라오면 iOS도 고정 요소를 줄여 주지 않는다. 보이는 영역에 맞춰 패널이 잘리지 않게 한다.
    function fit() {
        if (!isOpen()) return;
        const vv = window.visualViewport;
        if (!vv) return;
        scrim.style.top = `${Math.round(vv.offsetTop)}px`;
        scrim.style.height = `${Math.round(vv.height)}px`;
    }

    function close() {
        if (!isOpen()) return;
        scrim.hidden = true;
        seq += 1;
        window.visualViewport?.removeEventListener("resize", fit);
        window.visualViewport?.removeEventListener("scroll", fit);
        scrim.style.top = "";
        scrim.style.height = "";
        if (lastFocus?.isConnected) lastFocus.focus();
        else input.blur();
    }

    function toggle() {
        if (isOpen()) close();
        else open();
    }

    function query() {
        return input ? input.value.trim() : "";
    }

    function onKey(e) {
        if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close();
            return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            step(e.key === "ArrowDown" ? 1 : -1);
            return;
        }
        if (e.key === "Enter" && !e.isComposing) {
            e.preventDefault();
            const item = items.find((x) => x.key === selected) || items[0];
            if (item) run(item);
        }
    }

    function step(delta) {
        if (!items.length) return;
        const at = items.findIndex((x) => x.key === selected);
        const next = at < 0 ? (delta > 0 ? 0 : items.length - 1) : (at + delta + items.length) % items.length;
        selected = items[next].key;
        paint();
        revealRow(items[next].el);
    }

    // scrollIntoView는 뒤 화면까지 같이 스크롤한다. 목록 상자만 움직인다.
    function revealRow(el) {
        const box = list.getBoundingClientRect();
        const row = el.getBoundingClientRect();
        if (row.top < box.top) list.scrollTop -= box.top - row.top;
        else if (row.bottom > box.bottom) list.scrollTop += row.bottom - box.bottom;
    }

    function match(text, q) {
        return String(text || "")
            .toLowerCase()
            .includes(q);
    }

    function recency(chat) {
        return String(state.state.convs.get(chat.uuid)?.meta?.updatedAt || "");
    }

    function screenItems(q) {
        const out = [];
        const spaces = [
            { id: "chat", label: t("chats"), icon: "chat" },
            { id: "todos", label: t("todos"), icon: "list" },
            { id: "computer", label: t("computer"), icon: "monitor" },
            { id: "settings", label: t("settings"), icon: "settings" },
        ];
        for (const s of spaces) {
            if (!match(s.label, q)) continue;
            out.push({ key: `space:${s.id}`, title: s.label, icon: s.icon, run: () => T.spaces.go(s.id) });
        }
        for (const tab of T.settingsCtx?.tabItems?.() || []) {
            if (!q || !match(tab.label, q)) continue;
            out.push({
                key: `tab:${tab.id}`,
                title: tab.label,
                sub: t("settings"),
                icon: tab.icon || "settings",
                run: () => T.settingsUI.open({ tab: tab.id }),
            });
        }
        return out;
    }

    function chatItems(q, limit) {
        return state
            .chats()
            .filter((c) => !q || match(c.name, q) || match(c.persona, q))
            .sort((a, b) => recency(b).localeCompare(recency(a)))
            .slice(0, limit)
            .map((c) => ({
                key: `chat:${c.uuid}`,
                title: c.name || "",
                avatar: c,
                run: () => {
                    T.util.pushUrl(`/a/${encodeURIComponent(c.uuid)}`);
                    T.sidebar.showChat();
                    T.app?.renderRoute?.();
                },
            }));
    }

    function hitItems() {
        if (!query() || !hits?.length) return [];
        return hits.map((hit) => {
            const chat = state.chatByUuid(hit.conversationId);
            return {
                key: `msg:${hit.conversationId}:${hit.turnIndex}:${hit.messageIndex}`,
                title: chat?.name || "",
                snippet: hit.snippet,
                avatar: chat,
                run: () => {
                    void T.chat.openMessageTarget?.(hit.conversationId, hit.turnIndex, hit.messageIndex);
                    T.sidebar.showChat();
                },
            };
        });
    }

    async function searchMessages() {
        const q = query();
        seq += 1;
        hits = null;
        if (!q || state.state.offline) {
            loading = false;
            render();
            return;
        }
        const mine = seq;
        loading = true;
        render();
        try {
            const r = await T.api.searchMessages(q);
            if (mine !== seq) return;
            hits = r?.results || [];
        } catch {
            if (mine !== seq) return;
            hits = [];
        }
        loading = false;
        render();
    }

    function snippetEl(item) {
        const text = String(item.snippet || "");
        const q = query().toLowerCase();
        const at = q ? text.toLowerCase().indexOf(q) : -1;
        const el = T.h("span", { class: "spot-sub" });
        if (at < 0) {
            el.textContent = text;
            return el;
        }
        el.append(
            document.createTextNode(text.slice(0, at)),
            T.h("mark", { text: text.slice(at, at + q.length) }),
            document.createTextNode(text.slice(at + q.length)),
        );
        return el;
    }

    function row(item) {
        const lead = item.avatar ? T.chatAvatar(item.avatar) : T.h("span", { class: "spot-icon" }, [T.icon(item.icon || "search")]);
        const text = T.h("span", { class: "spot-text" }, [T.h("span", { class: "spot-title", text: item.title })]);
        if (item.snippet != null) text.append(snippetEl(item));
        else if (item.sub) text.append(T.h("span", { class: "spot-sub", text: item.sub }));
        const el = T.h("button", { type: "button", class: "spot-row", role: "option", tabindex: "-1", dataset: { key: item.key } }, [lead, text]);
        el.addEventListener("click", () => run(item));
        el.addEventListener("pointermove", () => {
            if (selected === item.key) return;
            selected = item.key;
            paint();
        });
        item.el = el;
        return el;
    }

    function group(title, rows) {
        if (!rows.length) return null;
        return T.h("div", { class: "spot-group", role: "group", "aria-label": title }, [
            T.h("div", { class: "spot-head", text: title, "aria-hidden": "true" }),
            ...rows.map(row),
        ]);
    }

    function render() {
        if (!isOpen()) return;
        const q = query().toLowerCase();
        const msgs = hitItems();
        const chats = chatItems(q, q ? 20 : 5);
        const screens = screenItems(q);
        items = [...chats, ...msgs, ...screens];
        const parts = [group(t("chats"), chats), group(t("searchMsgs"), msgs), group(t("spotScreens"), screens)].filter(Boolean);
        if (!parts.length) parts.push(T.h("div", { class: "spot-empty", text: q && loading ? t("searching") : t("spotNone") }));
        list.replaceChildren(...parts);
        items.forEach((item, i) => {
            item.el.id = OPT_PREFIX + i;
        });
        if (!items.some((x) => x.key === selected)) selected = items[0]?.key || "";
        paint();
    }

    function paint() {
        let active = null;
        for (const item of items) {
            const on = item.key === selected;
            item.el.classList.toggle("on", on);
            item.el.setAttribute("aria-selected", String(on));
            if (on) active = item.el.id;
        }
        if (active) input.setAttribute("aria-activedescendant", active);
        else input.removeAttribute("aria-activedescendant");
    }

    function run(item) {
        close();
        item.run();
    }

    function onShortcut(e) {
        if (e.key === "k" && (e.metaKey || e.ctrlKey) && !e.altKey) {
            e.preventDefault();
            toggle();
            return;
        }
        if (e.key === "Escape" && isOpen() && !e.defaultPrevented) {
            e.preventDefault();
            close();
        }
    }

    function init() {
        if (!root) return;
        build();
        document.getElementById("btnSearch")?.addEventListener("click", () => toggle());
        // 창 안에서 Esc가 먼저 창을 닫는 자리가 있으므로, 캡처 대신 기본 동작이 없는 경우만 처리한다.
        document.addEventListener("keydown", onShortcut);
        T.i18n.onChange?.(() => {
            input.placeholder = t("spotPlaceholder");
            input.setAttribute("aria-label", t("search"));
            box.setAttribute("aria-label", t("search"));
            list.setAttribute("aria-label", t("search"));
            if (isOpen()) render();
        });
    }

    T.search = { init, open, close, toggle, isOpen };
})(window.Taby);
