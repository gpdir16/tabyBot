/* tabyBot 웹 클라이언트: 창. 설정, 할 일 상세, 대화 정보가 모두 같은 창이다.

   창 종류는 define(kind, factory)로 등록한다. id는 "kind" 또는 "kind:arg"다.
   factory(arg, data)는 화면 { title(), build(body, win), cls?, on?, gone?(), beforeClose?(win), dirty?() }을 돌려준다(못 열면 null).
   열린 창은 주소의 ?w=<id>,<id> 하나에 담기므로 새로 고쳐도 같다. */
((T) => {
    "use strict";

    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);
    const mobileMq = window.matchMedia("(max-width: 860px)");
    const isMobile = () => mobileMq.matches;
    const VIEW_MS = 420;
    const COL_MS = 220;

    const kinds = new Map();
    const stacks = new Map();
    const hosts = new Map();
    let restored = false;
    let skipPop = false;
    let shownPath = location.pathname;
    let settleTimer = 0;
    let settleFn = null;
    const topics = new Set();

    const slot = { action: null, dirty: null };

    function splitId(id) {
        const i = id.indexOf(":");
        return i < 0 ? [id, null] : [id.slice(0, i), id.slice(i + 1)];
    }

    function idOf(kind, arg) {
        return arg == null || arg === "" ? kind : `${kind}:${arg}`;
    }

    function stackOf(space) {
        const id = space || T.spaces?.space?.() || "chat";
        if (!stacks.has(id)) stacks.set(id, []);
        return stacks.get(id);
    }

    function allWins() {
        const out = [];
        for (const list of stacks.values()) out.push(...list);
        return out;
    }

    // URLSearchParams는 %2C를 쉼표로 풀어 버려 쓰지 않는다.
    function rawParam(search) {
        const m = /[?&]w=([^&#]*)/.exec(search || "");
        return m ? m[1] : "";
    }

    function idsFrom(search) {
        const raw = rawParam(search);
        if (!raw) return [];
        const ids = [];
        for (const part of raw.split(",")) {
            const id = decodeParam(part);
            if (id && !ids.includes(id)) ids.push(id);
        }
        return ids;
    }

    function decodeParam(part) {
        try {
            return decodeURIComponent(part);
        } catch {
            return null;
        }
    }

    function encodeIds(ids) {
        return ids.map((id) => encodeURIComponent(id)).join(",");
    }

    function belongsTo(pathname, id) {
        const space = T.spaces?.spaceOfPath?.(pathname) || "chat";
        return T.spaces?.ownsWindow ? T.spaces.ownsWindow(id, space) : true;
    }

    function urlWith(url, ids) {
        const u = new URL(url, location.origin);
        const all = ids || (restored ? stackOf(T.spaces?.spaceOfPath?.(u.pathname)).map((w) => w.id) : idsFrom(location.search));
        const list = all.filter((id) => belongsTo(u.pathname, id));
        const params = new URLSearchParams(u.search);
        params.delete("w");
        const rest = params.toString();
        const w = list.length ? `w=${encodeIds(list)}` : "";
        const query = [rest, w].filter(Boolean).join("&");
        return u.pathname + (query ? `?${query}` : "") + u.hash;
    }

    const here = () => location.pathname + location.search + location.hash;

    function syncUrl(mode = "replace") {
        if (mode === "push") T.util.pushUrl(here(), { tbWin: true, depth: stackOf().length });
        else T.util.replaceUrl(here(), history.state);
    }

    // 모바일로 새 폭이 좁아졌을 때 뒤로 가기가 창을 하나씩 닫도록 기록 칸을 채운다.
    function stackHistory() {
        const ids = stackOf().map((w) => w.id);
        const d = history.state?.tbWin ? Math.min(Number(history.state.depth) || 0, ids.length) : 0;
        if (d >= ids.length) return;
        try {
            history.replaceState(d ? { tbWin: true, depth: d } : null, "", urlWith(here(), ids.slice(0, d)));
            for (let k = d + 1; k <= ids.length; k++) history.pushState({ tbWin: true, depth: k }, "", urlWith(here(), ids.slice(0, k)));
        } catch {
            return;
        }
    }

    function dropEntry() {
        if (history.state?.tbWin) {
            skipPop = true;
            history.back();
        } else {
            syncUrl();
        }
    }

    function groupRows(root) {
        for (const box of [root, ...root.querySelectorAll(".set-section, .agent-editor")]) {
            let run = null;
            for (const el of [...box.children]) {
                if (el.matches(".set-row, .ext-row")) {
                    if (!run) {
                        run = T.h("div", { class: "set-group" });
                        el.before(run);
                    }
                    run.append(el);
                } else {
                    run = null;
                }
            }
        }
    }

    function closeButton(win) {
        const mobile = isMobile();
        return T.h(
            "button",
            {
                type: "button",
                class: "btn-icon sp-back",
                "aria-label": t(mobile ? "back" : "close"),
                "data-tip": mobile ? null : t("close"),
                onclick: () => void close(win),
            },
            [T.icon(mobile ? "chevron-left" : "x")],
        );
    }

    function render(win) {
        const top = win.body?.scrollTop || 0;
        const title = T.h("div", { class: "sp-title", text: win.screen.title() });
        const head = T.h("header", { class: "sp-head" }, [
            T.h(
                "div",
                { class: "pblur", "aria-hidden": "true" },
                Array.from({ length: 8 }, () => T.h("i")),
            ),
        ]);
        if (!win.screen.noClose) head.append(closeButton(win));
        head.append(title);
        const body = T.h("div", { class: "sp-body" });
        const saved = { ...slot };
        slot.action = null;
        slot.dirty = null;
        win.screen.build(body, win);
        groupRows(body);
        const { action, dirty } = slot;
        Object.assign(slot, saved);
        if (action) {
            head.append(action);
            action.sync = () => {
                if (!action.busy) action.disabled = !!dirty && !dirty();
            };
            for (const type of ["input", "change", "click"]) body.addEventListener(type, action.sync);
            action.sync();
        }
        win.dirtyFn = dirty || null;
        win.el.replaceChildren(head, body);
        win.head = head;
        win.body = body;
        if (top) body.scrollTop = top;
    }

    function makeWin(id, data) {
        const [kind, arg] = splitId(id);
        const factory = kinds.get(kind);
        if (!factory) return null;
        const screen = factory(arg, data);
        if (!screen) return null;
        for (const topic of screen.on || []) subscribe(topic);
        const win = {
            id,
            kind,
            arg,
            space: T.spaces?.space?.() || "chat",
            screen,
            el: T.h("div", { class: `sp-view win${screen.cls ? ` ${screen.cls}` : ""}`, dataset: { win: id } }),
            head: null,
            body: null,
            dirtyFn: null,
        };
        win.rebuild = () => render(win);
        win.close = (o) => close(win, o);
        win.open = (next, o) => open(next, { ...o, from: win });
        win.replace = (next, o) => replace(win, next, o);
        win.isDirty = () => !!(win.dirtyFn?.() || screen.dirty?.());
        render(win);
        return win;
    }

    function hostFor(space) {
        const id = space || T.spaces?.space?.() || "chat";
        let host = hosts.get(id);
        if (!host) {
            host = T.h("div", { class: "win-host", dataset: { space: id } });
            host.addEventListener("keydown", (e) => {
                e.stopPropagation();
                if (e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
                const el = e.target.closest?.(".win");
                const list = stackOf(id);
                const win = list.find((w) => w.el === el) || list[list.length - 1];
                if (!win) return;
                e.preventDefault();
                void close(win);
            });
            hosts.set(id, host);
        }
        const pane = T.spaces?.paneOf?.(id) || document.body;
        if (host.parentNode !== pane) pane.append(host);
        return host;
    }

    function restack() {
        for (const list of stacks.values()) {
            list.forEach((w, i) => {
                w.el.style.zIndex = String(i + 1);
            });
        }
        document.body.classList.toggle("win-open", stackOf().length > 0);
        state.emit("windows");
    }

    function showOnlyTop() {
        for (const [space, list] of stacks) {
            const keep = isMobile() || T.spaces?.hasMain?.(space) ? 1 : 2;
            list.forEach((w, i) => {
                w.el.hidden = i < list.length - keep;
            });
        }
    }

    function settleNow() {
        clearTimeout(settleTimer);
        const fn = settleFn;
        settleFn = null;
        fn?.();
    }

    function afterView(fn) {
        settleNow();
        settleFn = fn;
        settleTimer = setTimeout(settleNow, VIEW_MS);
    }

    const MOVE = ["sp-in-right", "sp-in-left", "sp-out-left", "sp-out-right", "sp-leaving"];

    function reduceMotion() {
        return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    }

    function columnIn(el, onDone) {
        setTimeout(() => {
            el.classList.remove("col-in");
            onDone?.();
        }, COL_MS);
    }

    function widthsOf(host) {
        const m = new Map();
        for (const el of host.children) if (!el.hidden) m.set(el, el.getBoundingClientRect().width);
        return m;
    }

    function animateWidths(host, skip, before) {
        if (isMobile() || reduceMotion()) return;
        for (const el of host.children) {
            if (el === skip) continue;
            const old = before.get(el);
            if (old === undefined) continue;
            const now = el.getBoundingClientRect().width;
            if (Math.abs(now - old) < 0.5) continue;
            el.style.transition = "none";
            el.style.flex = "0 0 auto";
            el.style.width = `${old}px`;
            void el.offsetWidth;
            el.style.transition = `width ${COL_MS}ms cubic-bezier(0.25, 0.1, 0.25, 1)`;
            el.style.width = `${now}px`;
            const done = () => {
                el.style.transition = "";
                el.style.flex = "";
                el.style.width = "";
            };
            el.addEventListener("transitionend", done, { once: true });
            setTimeout(() => {
                if (el.isConnected && el.style.width) done();
            }, COL_MS + 120);
        }
    }

    function animateHostWidth(host, from) {
        if (isMobile() || reduceMotion() || !host) return false;
        host.style.width = "";
        const to = host.offsetWidth;
        if (Math.abs(to - from) < 0.5) return false;
        host.style.width = `${from}px`;
        void host.offsetWidth;
        host.style.transition = `width ${COL_MS}ms cubic-bezier(0.25, 0.1, 0.25, 1)`;
        host.style.width = `${to}px`;
        const done = () => {
            host.style.transition = "";
            host.style.width = "";
        };
        host.addEventListener("transitionend", done, { once: true });
        setTimeout(done, COL_MS + 120);
        return true;
    }

    function mount(win, anim) {
        const host = hostFor(win.space);
        const list = stackOf(win.space);
        const i = list.indexOf(win);
        const next = list.slice(i + 1).find((w) => w.el.parentNode === host);
        const animIn = !!anim && !reduceMotion() && !isMobile();
        const before = animIn ? widthsOf(host) : null;
        const hostW = animIn ? host.offsetWidth : 0;
        host.insertBefore(win.el, next ? next.el : null);
        restack();
        if (isMobile()) {
            const prev = list[i - 1];
            if (!anim || reduceMotion() || i !== list.length - 1) {
                showOnlyTop();
                return;
            }
            settleNow();
            win.el.hidden = false;
            win.el.classList.add("sp-in-right");
            prev?.el.classList.add("sp-leaving", "sp-out-left");
            afterView(() => {
                for (const el of [win.el, prev?.el]) el?.classList.remove(...MOVE);
                showOnlyTop();
            });
            return;
        }
        // 창이 넘치면 맨 왼쪽 창이 자리를 비켜 준다. 설 스페이스에서는 왼쪽으로 밀려 나가고,
        // 한 장만 띄우는 스페이스에서는 제자리에 그대로 남아 새 창이 그 위로 들어온다.
        const main = !!T.spaces?.hasMain?.(win.space);
        const keep = main ? 1 : 2;
        const leaving = animIn ? list.slice(0, Math.max(0, list.length - keep)) : [];
        showOnlyTop();
        for (const w of leaving) w.el.hidden = false;
        if (!animIn) {
            reveal(win);
            return;
        }
        if (main) for (const w of leaving) lift(w.el);
        animateWidths(host, win.el, before);
        if (!animateHostWidth(host, hostW)) win.el.classList.add("col-in");
        if (!main) for (const w of leaving) w.el.classList.add("col-away");
        columnIn(win.el, () => {
            reveal(win);
            for (const w of leaving) {
                if (main) unlift(w.el);
                else w.el.classList.remove("col-away");
                w.el.hidden = true;
            }
        });
    }

    function unmount(win, instant) {
        const el = win.el;
        const list = stackOf(win.space);
        const wasTop = list[list.length - 1] === win;
        const at = list.indexOf(win);
        if (at >= 0) list.splice(at, 1);
        restack();
        if (el.contains(document.activeElement)) document.activeElement.blur();
        if (instant || reduceMotion() || !el.isConnected) {
            if (isMobile()) instantLayer();
            el.remove();
            showOnlyTop();
            return;
        }
        if (isMobile()) {
            settleNow();
            if (!wasTop) {
                el.remove();
                showOnlyTop();
                return;
            }
            const under = list[list.length - 1];
            if (under) {
                under.el.hidden = false;
                under.el.classList.add("sp-in-left");
            }
            el.classList.remove(...MOVE);
            el.style.zIndex = String(list.length + 1);
            el.classList.add("sp-leaving", "sp-out-right");
            afterView(() => {
                el.remove();
                under?.el.classList.remove(...MOVE);
                showOnlyTop();
            });
            return;
        }
        el.classList.remove("col-in");
        const host = el.parentNode;
        const rect = el.getBoundingClientRect();
        const oldLeft = el.offsetLeft;
        const hostW = host.offsetWidth;
        const before = widthsOf(host);
        const wasVisible = [...host.children].filter((e) => !e.hidden && e !== el).length;
        el.style.position = "absolute";
        el.style.top = "0";
        el.style.bottom = "0";
        el.style.left = `${oldLeft}px`;
        el.style.width = `${rect.width}px`;
        showOnlyTop();
        const nowVisible = [...host.children].filter((e) => !e.hidden && e !== el).length;
        const shifted = [];
        if (nowVisible > wasVisible && !T.spaces?.hasMain?.(win.space))
            for (const e of host.children)
                if (!e.hidden && e !== el) {
                    e.classList.add("col-shift");
                    shifted.push(e);
                }
        let filled = null;
        if (win.space === "settings") {
            const rest = [...host.children].filter((e) => e !== el);
            filled = rest[rest.length - 1] || null;
            filled?.classList.add("col-fill");
        }
        animateWidths(host, el, before);
        const hostMoves = animateHostWidth(host, hostW);
        el.style.zIndex = "9";
        if (!hostMoves) el.classList.add("col-out");
        const done = (e) => {
            if (e && e.target !== el) return;
            el.remove();
            for (const s of shifted) s.classList.remove("col-shift");
            filled?.classList.remove("col-fill");
            host.style.transition = "";
            host.style.width = "";
            showOnlyTop();
        };
        el.addEventListener("animationend", done);
        setTimeout(() => {
            if (el.isConnected) done();
        }, COL_MS + 200);
    }

    function instantLayer() {
        document.body.classList.add("mobile-route-sync");
        requestAnimationFrame(() => document.body.classList.remove("mobile-route-sync"));
    }

    // 브라우저의 부드러운 스크롤은 그사이 포커스가 옮겨지거나 창을 다시 그리면 멈추므로 직접 움직인다.
    let revealRaf = 0;
    function reveal(win) {
        const el = win?.el;
        const app = el?.closest?.(".pane");
        if (isMobile() || !app || !el.isConnected) return;
        cancelAnimationFrame(revealRaf);
        const a = app.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        const right = r.right;
        const left = r.left;
        let delta = 0;
        if (right > a.right) delta = right - a.right;
        if (left - delta < a.left) delta = left - a.left;
        if (Math.abs(delta) < 1) return;
        const from = app.scrollLeft;
        if (reduceMotion()) {
            app.scrollLeft = from + delta;
            return;
        }
        const t0 = performance.now();
        const stop = () => cancelAnimationFrame(revealRaf);
        app.addEventListener("wheel", stop, { once: true, passive: true });
        const step = (now) => {
            const p = Math.min(1, (now - t0) / VIEW_MS);
            app.scrollLeft = from + delta * (1 - (1 - p) ** 4);
            if (p < 1) revealRaf = requestAnimationFrame(step);
            else app.removeEventListener("wheel", stop);
        };
        revealRaf = requestAnimationFrame(step);
    }

    function get(id) {
        return allWins().find((w) => w.id === id) || null;
    }

    function winOf(from) {
        if (!from) return null;
        if (typeof from === "string") return get(from);
        const all = allWins();
        if (all.includes(from)) return from;
        const el = from.closest?.(".win");
        return all.find((w) => w.el === el) || null;
    }

    function childrenOf(win) {
        const list = stackOf(win.space);
        const at = list.indexOf(win);
        return at < 0 ? [] : list.slice(at + 1);
    }

    function open(id, o = {}) {
        const have = get(id);
        if (have) {
            bringUp(have);
            return have;
        }
        const space = T.spaces?.space?.() || "chat";
        const list = stackOf(space);
        // 설정처럼 창을 둘까지 띄우는 스페이스에서 어디서 열었는지 모를 때는 기본 화면을 부모로 본다.
        const from = winOf(o.from) || (!isMobile() && !T.spaces?.hasMain?.(space) && list.length > 1 ? list[0] : null);
        if (from && !isMobile() && from.space === space && childrenOf(from).length) {
            void replaceChild(from, id, o);
            return null;
        }
        return spawn(id, o, from);
    }

    function spawn(id, o, from) {
        const win = makeWin(id, o.data);
        if (!win) return null;
        const list = stackOf(win.space);
        const at = isMobile() ? list.length : from ? list.indexOf(from) + 1 : list.length;
        list.splice(at, 0, win);
        mount(win, o.anim !== false);
        syncUrl(isMobile() ? "push" : "replace");
        return win;
    }

    // 부모 창에서 다른 창을 열면 그 창의 기존 자식은 닫고 새 자식만 남긴다.
    // 저장하지 않은 자식이 있으면 한 번만 물어보고, 고친 것을 저장하는 창이면 저장까지 끝낸 뒤 바꾼다.
    // 새 자식이 먼저 그 자리에 들어간 뒤, 나가는 자식이 그 위에서 오른쪽으로 빠져 새 자식이 드러난다.
    async function replaceChild(from, id, o) {
        const stale = childrenOf(from).reverse();
        if (!(await confirmDiscard(stale))) return null;
        const passing = [];
        for (const w of stale) {
            if (w.screen.beforeClose && !(await w.screen.beforeClose(w))) return null;
            detach(w, passing);
        }
        const list = stackOf(from.space);
        const win = spawn(id, { ...o, anim: false }, list.includes(from) ? from : null);
        for (const el of passing) slideOut(el);
        return win;
    }

    // 나가는 창을 스택에서 빼고 제자리에 남겨 둔다. 자리는 새 창이 바로 차지한다.
    function detach(win, keep) {
        const el = win.el;
        const list = stackOf(win.space);
        const at = list.indexOf(win);
        if (at >= 0) list.splice(at, 1);
        win.screen.onClose?.(win);
        if (!el.isConnected || el.hidden || reduceMotion()) {
            el.remove();
            return;
        }
        if (el.contains(document.activeElement)) document.activeElement.blur();
        lift(el);
        el.style.zIndex = "9";
        keep.push(el);
    }

    // 창을 제자리에 그대로 둔 채 흐름에서만 빼둔다. 뒤에 오는 창은 그 자리로 들어온다.
    function lift(el) {
        const rect = el.getBoundingClientRect();
        const left = el.offsetLeft;
        el.style.position = "absolute";
        el.style.top = "0";
        el.style.bottom = "0";
        el.style.left = `${left}px`;
        el.style.width = `${rect.width}px`;
    }

    function unlift(el) {
        el.style.position = "";
        el.style.top = "";
        el.style.bottom = "";
        el.style.left = "";
        el.style.width = "";
    }

    function slideOut(el) {
        el.classList.add("col-out");
        const done = () => el.remove();
        el.addEventListener("animationend", done, { once: true });
        setTimeout(done, COL_MS + 120);
    }

    function bringUp(win) {
        if (!isMobile()) {
            reveal(win);
            return;
        }
        const list = stackOf(win.space);
        if (list[list.length - 1] === win) return;
        const at = list.indexOf(win);
        if (at >= 0) list.splice(at, 1);
        list.push(win);
        mount(win, true);
        syncUrl("push");
    }

    async function confirmDiscard(list) {
        if (!list.some((w) => w.isDirty())) return true;
        const ok = await T.confirm({ title: t("unsavedTitle"), text: t("unsavedText"), confirmLabel: t("unsavedDiscard"), danger: true });
        if (ok) for (const w of list) w.dirtyFn = null;
        return ok;
    }

    async function close(target, o = {}) {
        const win = typeof target === "string" ? get(target) : target;
        if (!win || !stackOf(win.space).includes(win)) return true;
        const down = childrenOf(win);
        if (!o.force) {
            const ok = win.screen.beforeClose ? await win.screen.beforeClose(win) : await confirmDiscard([win, ...down]);
            if (!ok) return false;
            if (!stackOf(win.space).includes(win)) return true;
            for (const w of down) if (w.screen.beforeClose && !(await w.screen.beforeClose(w))) return false;
        }
        // 자식은 부모 없이 남지 않는다. 닫히는 부모와 같은 순간에 사라진다.
        for (const w of childrenOf(win)) await close(w, { force: true, instant: true, fromPop: true });
        const list = stackOf(win.space);
        const wasTop = list[list.length - 1] === win;
        unmount(win, o.instant);
        win.screen.onClose?.(win);
        for (const w of allWins()) if (w.screen.gone?.()) unmount(w, true);
        if (!o.fromPop) {
            if (wasTop && history.state?.tbWin) dropEntry();
            else syncUrl();
        }
        return true;
    }

    function replace(win, next, o = {}) {
        const opened = open(next, { ...o, from: win });
        if (opened && opened !== win) void close(win, { force: true, instant: true });
        return opened;
    }

    function closeWhere(pred, o = {}) {
        const list = allWins().filter(pred);
        for (const w of list) void close(w, { force: true, instant: o.instant, fromPop: true });
        if (list.length) syncUrl();
    }

    function typing(win) {
        const ae = document.activeElement;
        return !!ae && win.el.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName);
    }

    function refresh(pred = () => true, o = {}) {
        for (const win of allWins()) {
            if (!pred(win)) continue;
            if (win.screen.gone?.()) {
                void close(win, { force: true });
                continue;
            }
            if (!o.force && (win.isDirty() || typing(win))) continue;
            render(win);
        }
    }

    function subscribe(topic) {
        if (topics.has(topic)) return;
        topics.add(topic);
        state.on(topic, () => refresh((w) => !!w.screen.on?.includes(topic)));
    }

    function restore() {
        if (restored) return;
        const space = T.spaces?.spaceOfPath?.(location.pathname) || "chat";
        const ids = idsFrom(location.search).filter((id) => belongsTo(location.pathname, id));
        restored = true;
        for (const id of ids) {
            if (get(id)) continue;
            const win = makeWin(id);
            if (!win) continue;
            stackOf(space).push(win);
            mount(win, false);
        }
        syncUrl();
        if (isMobile()) stackHistory();
    }

    async function applyUrl() {
        const want = idsFrom(location.search);
        const list = stackOf();
        const extra = list.filter((w) => !want.includes(w.id));
        if (extra.length) {
            if (!(await confirmDiscard(extra))) {
                syncUrl("push");
                return;
            }
            for (const w of extra.reverse()) await close(w, { force: true, fromPop: true });
        }
        for (const id of want) {
            if (get(id)) continue;
            const win = makeWin(id);
            if (!win) continue;
            stackOf().push(win);
            mount(win, true);
        }
        syncUrl();
    }

    function underLayer() {
        return document.getElementById(document.body.classList.contains("mobile-chat") ? "main" : "sidebar");
    }

    const gesture = {
        host: () => hostFor(),
        canPop: () => isMobile() && stackOf().length > 0,
        begin() {
            settleNow();
            const list = stackOf();
            const win = list[list.length - 1];
            const below = list[list.length - 2] || null;
            if (below) below.el.hidden = false;
            return { top: win.el, under: below ? below.el : underLayer(), win, below };
        },
        end(commit, { win, below }) {
            if (!commit) {
                showOnlyTop();
                return;
            }
            void close(win, { instant: true }).then((ok) => {
                if (!ok && below) showOnlyTop();
            });
        },
    };

    window.addEventListener("popstate", (e) => {
        if (skipPop) {
            skipPop = false;
            e.stopImmediatePropagation();
            syncUrl();
            return;
        }
        const want = idsFrom(location.search);
        const bodyMoved = location.pathname !== shownPath;
        shownPath = location.pathname;
        if (
            !restored ||
            want.join(",") ===
                stackOf()
                    .map((w) => w.id)
                    .join(",")
        )
            return;
        if (isMobile() || !bodyMoved) {
            e.stopImmediatePropagation();
            void applyUrl();
            return;
        }
        syncUrl();
    });

    mobileMq.addEventListener("change", () => {
        if (hosts.size === 0) return;
        settleNow();
        for (const host of hosts.values()) {
            for (const el of host.querySelectorAll(".col-out")) el.remove();
        }
        for (const w of allWins()) {
            w.el.classList.remove(...MOVE, "col-in", "col-out");
            render(w);
            hostFor(w.space).append(w.el);
        }
        restack();
        showOnlyTop();
        if (isMobile()) stackHistory();
    });

    T.i18n?.onChange?.(() => refresh());

    T.windows = {
        define: (kind, factory) => kinds.set(kind, factory),
        idOf,
        open,
        close,
        closeWhere,
        get,
        list: () => allWins(),
        count: (space) => stackOf(space).length,
        refresh,
        restore,
        urlWith,
        noteUrl: () => {
            shownPath = location.pathname;
        },
        idsFrom,
        reveal,
        groupRows,
        confirmDiscard,
        slot,
        gesture,
        isMobile,
        spaceChanged() {
            restack();
            showOnlyTop();
        },
    };
})(window.Taby);
