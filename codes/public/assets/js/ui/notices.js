((T) => {
    "use strict";

    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);

    const root = document.getElementById("overlayRoot");
    const LEVEL_ICON = { info: "info", warn: "warn", error: "error" };
    const ALERT_OUT_MS = 180;
    const ALERT_GAP_MS = 120;

    let items = [];
    let tasks = [];
    let loaded = false;
    let reqSeq = 0;
    let modal = null;
    let swapTimer = 0;
    let locals = [];
    let localSeq = 0;
    let busyUntil = 0;
    let refreshTimer = 0;
    let snoozed = null;

    function apply(payload) {
        items = Array.isArray(payload?.notices) ? payload.notices : [];
        if (Array.isArray(payload?.tasks)) tasks = payload.tasks;
        loaded = true;
        state.emit("notices");
        syncModal();
    }

    function refresh() {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(async () => {
            if (state.state.offline) return;
            const seq = ++reqSeq;
            try {
                const r = await T.api.notices();
                if (seq === reqSeq) apply(r);
            } catch (_) {
                /* 다음 이벤트/재접속에서 다시 받는다 */
            }
        }, 80);
    }

    function markRead(ids) {
        const only = ids ? new Set(ids) : null;
        const touched = items.filter((n) => !n.read && (!only || only.has(n.id)));
        if (!touched.length) return;
        for (const n of touched) n.read = true;
        state.emit("notices");
        syncModal();
        const seq = ++reqSeq;
        T.api
            .readNotices(ids || null)
            .then((r) => {
                if (seq === reqSeq) apply(r);
            })
            .catch(() => {
                /* 읽음 표시 실패는 다음 알림 이벤트에서 서버 기준으로 바로잡힌다 */
            });
    }

    function clearAll() {
        const seq = ++reqSeq;
        return T.api.clearNotices().then((r) => {
            if (seq === reqSeq) apply(r);
        });
    }

    function textOf(n) {
        if (n.type === "todo_due") return T.todosUI?.describeDue?.({ ...n, at: n.dueAt }) || n.text || n.title || "";
        return String(n.text || "");
    }

    function timeOf(n) {
        const ms = Date.parse(n.createdAt || "");
        if (!Number.isFinite(ms)) return "";
        const lang = T.i18n.getLang();
        const loc = lang === "ko" ? "ko-KR" : lang === "ja" ? "ja-JP" : "en-US";
        try {
            return T.time.format(new Date(ms), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }, loc);
        } catch (_) {
            return "";
        }
    }

    function go(path) {
        snoozed = new Set(items.filter((n) => !n.read).map((n) => n.id));
        closeModal();
        if (location.pathname !== path) T.util.pushUrl(path);
        T.app?.renderRoute?.();
    }

    function runCompress(action) {
        void T.api
            .compressAllSessions(action.chatIds)
            .then((r) => {
                const n = Number(r?.compressed) || 0;
                const f = Number(r?.failed) || 0;
                if (f) T.toast.show("warn", t("compressAllPartial", { n, f }));
                else if (!n) T.toast.show("info", t("compressAllNone"));
                else T.toast.show("info", t("compressAllDone", { n }));
            })
            .catch((err) => T.toast.show("error", T.api.errorText(err, t("compressAllFailed"))));
    }

    const compressConfirm = () => ({
        title: t("compressAllConfirmTitle"),
        text: t("compressAllNowDesc"),
        confirmLabel: t("compressAllConfirmButton"),
    });

    function actionsFor(n) {
        const out = [];
        if (n.action?.kind === "compress_sessions")
            out.push({ label: t("noticeCompress"), confirm: compressConfirm, run: () => runCompress(n.action) });
        if (n.type === "todo_due" && n.url) out.push({ label: t("noticeOpenTodo"), run: () => go(n.url) });
        if (n.conversationId && state.chatByUuid(n.conversationId)) {
            out.push({ label: t("noticeOpenChat"), run: () => go(`/a/${n.conversationId}`) });
        }
        return out;
    }

    function runAction(n, action) {
        markRead([n.id]);
        action.run();
    }

    function buildRow(n) {
        const level = LEVEL_ICON[n.level] ? n.level : "info";
        const actions = actionsFor(n).map((a) =>
            T.h("button", {
                class: "btn ghost btn-sm",
                type: "button",
                text: a.label,
                async onclick() {
                    if (a.confirm && !(await T.confirm(a.confirm()))) return;
                    runAction(n, a);
                },
            }),
        );
        return T.h("div", { class: `nt-row ${level}${n.read ? " read" : ""}` }, [
            T.icon(LEVEL_ICON[level], "nt-icon"),
            T.h("div", { class: "nt-body" }, [
                T.md.render(textOf(n), { extraClass: "nt-text", highlight: false }),
                T.h("div", { class: "nt-time", text: timeOf(n) }),
                actions.length ? T.h("div", { class: "nt-actions" }, actions) : null,
            ]),
        ]);
    }

    const TASK_LABEL = {
        session_compress: "taskSessionCompress",
        dream_sweep: "siDreaming",
        session_review: "siReview",
        update_check: "updateCheck",
    };

    function buildTask(task) {
        const total = Number(task.total) || 0;
        const done = Math.min(Number(task.done) || 0, total);
        const label = TASK_LABEL[task.kind] ? t(TASK_LABEL[task.kind]) : String(task.kind || "");
        const bar = T.h("div", { class: `nt-bar${total ? "" : " busy"}`, role: "progressbar", "aria-label": label }, [T.h("i")]);
        if (total) {
            bar.setAttribute("aria-valuemin", "0");
            bar.setAttribute("aria-valuemax", String(total));
            bar.setAttribute("aria-valuenow", String(done));
            bar.firstChild.style.width = `${(done / total) * 100}%`;
        }
        return T.h("div", { class: "nt-task" }, [
            T.h("div", { class: "nt-task-head" }, [
                T.h("span", { class: "nt-task-name", text: task.name ? `${label} (${task.name})` : label }),
                total ? T.h("span", { class: "nt-task-count", text: `${done} / ${total}` }) : null,
            ]),
            bar,
        ]);
    }

    function titleOf(n) {
        if (n.type === "todo_due") return t("todos");
        return (n.conversationId && state.chatByUuid(n.conversationId)?.name) || "tabyBot";
    }

    function closeModal() {
        if (!modal) return;
        const el = modal.el;
        modal = null;
        el.classList.add("out");
        busyUntil = Date.now() + ALERT_OUT_MS + ALERT_GAP_MS;
        setTimeout(() => el.remove(), ALERT_OUT_MS);
    }

    function describe(n) {
        return {
            id: n.id,
            title: titleOf(n),
            text: textOf(n),
            conversationId: n.conversationId || null,
            reply: Boolean(n.conversationId && state.chatByUuid(n.conversationId)),
            actions: actionsFor(n).map((a) => ({ label: a.label, run: () => runAction(n, a) })),
            dismiss: () => markRead([n.id]),
        };
    }

    function newClientId() {
        if (window.crypto?.randomUUID) return window.crypto.randomUUID();
        const bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }

    function buildReplyRow(d) {
        const input = T.h("input", {
            class: "nt-reply-input",
            type: "text",
            placeholder: t("noticeReplyPlaceholder"),
            autocomplete: "off",
            onkeydown(e) {
                e.stopPropagation();
                if (e.key === "Escape") d.dismiss();
                else if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) {
                    e.preventDefault();
                    void send();
                }
            },
        });
        const button = T.h(
            "button",
            {
                class: "nt-reply-send",
                type: "button",
                "aria-label": t("send"),
                "data-tip": t("send"),
            },
            [T.icon("send", "icon-sm")],
        );
        let busy = false;
        async function send() {
            const text = input.value.trim();
            if (!text || busy) return;
            busy = true;
            button.disabled = true;
            input.disabled = true;
            try {
                await T.api.sendMessage(d.conversationId, text, [], newClientId());
                input.value = "";
                d.dismiss();
            } catch (err) {
                busy = false;
                button.disabled = false;
                input.disabled = false;
                T.toast.show("error", T.api.errorText(err, t("sendFailed")));
                input.focus();
            }
        }
        button.addEventListener("click", send);
        return T.h("div", { class: "nt-reply" }, [input, button]);
    }

    function alert(opt) {
        const id = `local:${opt.key || ++localSeq}`;
        const text = String(opt.text || "");
        if (locals.some((a) => a.id === id || a.text === text)) return;
        const drop = () => {
            locals = locals.filter((a) => a.id !== id);
            syncModal();
        };
        locals.push({
            id,
            title: opt.title || "tabyBot",
            text,
            conversationId: opt.conversationId || null,
            reply: Boolean(opt.conversationId && state.chatByUuid(opt.conversationId)),
            actions: (opt.actions || []).map((a) => ({
                label: a.label,
                run() {
                    drop();
                    a.run();
                },
            })),
            dismiss: drop,
        });
        syncModal();
    }

    function dismiss(key) {
        const id = `local:${key}`;
        if (!locals.some((a) => a.id === id)) return;
        locals = locals.filter((a) => a.id !== id);
        syncModal();
    }

    function openModal(d) {
        const actions = d.actions;
        const dismiss = T.h("button", {
            class: `nt-btn${actions.length ? "" : " strong"}`,
            type: "button",
            text: t(actions.length ? "close" : "noticeOk"),
            onclick: d.dismiss,
        });
        const buttons = [
            dismiss,
            ...actions.map((a, i) =>
                T.h("button", {
                    class: `nt-btn${i === actions.length - 1 ? " strong" : ""}`,
                    type: "button",
                    text: a.label,
                    onclick: a.run,
                }),
            ),
        ];
        const alertChildren = [
            T.h("div", { class: "nt-alert-body" }, [
                T.h("h2", { id: "ntTitle", class: "nt-alert-title", text: d.title }),
                T.md.render(d.text, { extraClass: "nt-alert-text", highlight: false }),
            ]),
        ];
        if (d.reply && d.conversationId) alertChildren.push(buildReplyRow(d));
        alertChildren.push(T.h("div", { class: `nt-alert-btns${buttons.length > 2 ? " stack" : ""}` }, buttons));
        const el = T.h(
            "div",
            { class: "nt-modal", role: "alertdialog", "aria-modal": "true", "aria-labelledby": "ntTitle", "aria-describedby": "ntText" },
            [T.h("div", { class: "nt-alert" }, alertChildren)],
        );
        el.querySelector(".nt-alert-text").id = "ntText";
        el.addEventListener("keydown", (e) => {
            e.stopPropagation();
            if (e.key === "Escape") d.dismiss();
        });
        T.touchPick(
            el,
            ".nt-btn",
            (btn) => btn.click(),
            (e) => !e.target.closest(".nt-alert-body"),
        );
        root.append(el);
        modal = { el, id: d.id };
        el.tabIndex = -1;
        el.focus({ preventScroll: true });
    }

    function syncModal() {
        const unread = items.filter((n) => !n.read).reverse();
        if (snoozed && unread.some((n) => !snoozed.has(n.id))) snoozed = null;
        if (!unread.length) snoozed = null;
        const next = locals[0] || (!snoozed && unread[0] ? describe(unread[0]) : null);
        if (modal && next && modal.id === next.id) return;
        clearTimeout(swapTimer);
        closeModal();
        if (!next) return;
        const wait = busyUntil - Date.now();
        if (wait > 0) swapTimer = setTimeout(syncModal, wait);
        else openModal(next);
    }

    function init() {
        T.i18n.onChange(() => {
            if (modal) {
                closeModal();
                syncModal();
            }
        });
    }

    T.notices = {
        init,
        refresh,
        alert,
        dismiss,
        clearAll,
        buildRow,
        buildTask,
        items: () => items,
        tasks: () => tasks,
        loaded: () => loaded,
    };
})(window.Taby);
