import assert from "node:assert/strict";
import test from "node:test";

function makeElement(tag) {
    const listeners = new Map();
    const classes = new Set();
    const attrs = new Map();
    const children = [];
    const el = {
        tagName: String(tag).toUpperCase(),
        dataset: {},
        style: {},
        textContent: "",
        scrollTop: 0,
        get hidden() {
            return el._hidden === true;
        },
        set hidden(v) {
            el._hidden = Boolean(v);
        },
        get children() {
            return children;
        },
        get parentNode() {
            return el._parent || null;
        },
        set parentNode(v) {
            el._parent = v;
        },
        get isConnected() {
            return Boolean(el._parent);
        },
        classList: {
            add(...names) {
                for (const name of names) classes.add(name);
            },
            remove(...names) {
                for (const name of names) classes.delete(name);
            },
            toggle(name, force) {
                const on = force === undefined ? !classes.has(name) : Boolean(force);
                if (on) classes.add(name);
                else classes.delete(name);
                return on;
            },
            contains(name) {
                return classes.has(name);
            },
        },
        setAttribute(key, value) {
            attrs.set(key, String(value));
        },
        getAttribute(key) {
            return attrs.get(key) ?? null;
        },
        removeAttribute(key) {
            attrs.delete(key);
        },
        toggleAttribute(key, force) {
            const on = force === undefined ? !attrs.has(key) : Boolean(force);
            if (on) attrs.set(key, "");
            else attrs.delete(key);
            return on;
        },
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        removeEventListener: () => undefined,
        append(...nodes) {
            for (const node of nodes) el.insertBefore(node, null);
        },
        prepend(...nodes) {
            for (const node of [...nodes].reverse()) el.insertBefore(node, el.children[0] || null);
        },
        replaceChildren(...nodes) {
            for (const node of [...children]) node.parentNode = null;
            children.length = 0;
            el.append(...nodes);
        },
        insertBefore(node, before) {
            if (!node) return;
            if (node.parentNode) node.remove();
            const at = before ? children.indexOf(before) : -1;
            if (at < 0) children.push(node);
            else children.splice(at, 0, node);
            node.parentNode = el;
        },
        remove() {
            if (!el.parentNode) return;
            const at = el.parentNode.children.indexOf(el);
            if (at >= 0) el.parentNode.children.splice(at, 1);
            el.parentNode = null;
        },
        contains(node) {
            for (let cur = node; cur; cur = cur.parentNode) if (cur === el) return true;
            return false;
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        matches: () => false,
        closest: () => null,
        focus: () => undefined,
        blur: () => undefined,
        getBoundingClientRect() {
            return { left: 0, top: 0, width: 380, height: 800, right: 380, bottom: 800 };
        },
        get offsetLeft() {
            const at = el.parentNode ? el.parentNode.children.indexOf(el) : -1;
            return at > 0 ? 56 + at * 380 : 56;
        },
        get offsetWidth() {
            return 380;
        },
    };
    return el;
}

function makeDom() {
    const ids = new Map();
    const panes = new Map();
    const getById = (id) => {
        if (!ids.has(id)) ids.set(id, makeElement("div"));
        return ids.get(id);
    };
    const body = makeElement("body");
    const document = {
        activeElement: null,
        body,
        getElementById: getById,
        querySelector(sel) {
            if (sel === "#spaces .space-bar") return makeElement("div");
            if (sel.startsWith(".pane[data-pane=")) {
                const id = sel.slice(18, -2);
                if (!panes.has(id)) panes.set(id, makeElement("section"));
                return panes.get(id);
            }
            return null;
        },
        createElement: (tag) => makeElement(tag),
    };
    return { document, ids, panes };
}

const dom = makeDom();
const loc = { pathname: "/s", search: "", hash: "", origin: "http://test" };
const historyState = { state: null, stack: [] };

function syncFromUrl(url) {
    const u = new URL(url, loc.origin);
    loc.pathname = u.pathname;
    loc.search = u.search;
    loc.hash = u.hash;
}

globalThis.window = {
    Taby: {},
    matchMedia: () => ({ matches: false, addEventListener: () => undefined }),
    addEventListener: () => undefined,
};
globalThis.document = dom.document;
globalThis.location = loc;
globalThis.history = {
    get state() {
        return historyState.state;
    },
    replaceState(state, _title, url) {
        historyState.state = state;
        if (url) syncFromUrl(url);
    },
    pushState(state, _title, url) {
        historyState.state = state;
        if (url) syncFromUrl(url);
    },
    back() {
        historyState.state = null;
    },
};
globalThis.requestAnimationFrame = (fn) => {
    fn(0);
    return 1;
};
// 창 모듈의 열림 정산을 즉시 끝내기 위한 타이머이다.
globalThis.setTimeout = (fn) => {
    fn();
    return 1;
};
globalThis.clearTimeout = () => undefined;

const T = window.Taby;
T.h = (tag, attrs = {}, children = []) => {
    const el = makeElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
        if (value == null || value === false) continue;
        if (key === "class") el.classList.add(...String(value).split(/\s+/).filter(Boolean));
        else if (key === "text") el.textContent = value;
        else if (key === "dataset") Object.assign(el.dataset, value);
        else if (key === "hidden") el.hidden = Boolean(value);
        else el.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children || []) if (child != null && child !== false) el.append(child);
    return el;
};
T.icon = () => makeElement("svg");
T.i18n = { t: (key) => key, onChange: () => undefined };
const emitted = new Map();
const listeners = new Map();
T.state = {
    state: {},
    on(topic, fn) {
        if (!listeners.has(topic)) listeners.set(topic, []);
        listeners.get(topic).push(fn);
    },
    emit(topic) {
        emitted.set(topic, (emitted.get(topic) || 0) + 1);
        for (const fn of listeners.get(topic) || []) fn();
    },
};
T.util = {
    pushUrl(url) {
        globalThis.history.pushState(null, "", T.windows ? T.windows.urlWith(url) : url);
    },
    replaceUrl(url, state) {
        globalThis.history.replaceState(state, "", T.windows ? T.windows.urlWith(url) : url);
    },
};
T.spaces = {
    space: () => "settings",
    hasMain: () => false,
    paneOf: (id) => dom.document.querySelector(`.pane[data-pane=${id}]`),
};
await import("../../codes/public/assets/js/ui/windows.js");

T.windows.define("s", () => ({
    title: () => "Settings",
    on: ["settings"],
    build(body) {
        body.append(T.h("div", { text: "root" }));
    },
}));
T.windows.define("s.model", () => ({
    title: () => "Model",
    on: ["settings"],
    build(body) {
        body.append(T.h("div", { text: "model" }));
    },
}));
T.windows.define("s.profile-add", () => ({
    title: () => "Add provider",
    build(body) {
        body.append(T.h("div", { text: "add" }));
    },
}));
T.windows.define("s.profile", () => ({
    title: () => "Provider",
    on: ["settings"],
    build(body) {
        body.append(T.h("div", { text: "profile" }));
    },
}));

T.windows.restore();

function resetStack(ids) {
    for (const w of T.windows.list()) void T.windows.close(w, { force: true, instant: true });
    for (const id of ids) T.windows.open(id, { anim: false });
}

test("불변 조건: 자식 창 교체 뒤에도 최상단 두 창이 보인다", () => {
    loc.pathname = "/s";
    loc.search = "";
    syncFromUrl("/s");
    resetStack(["s", "s.model"]);
    const add = T.windows.open("s.profile-add", { from: "s.model" });
    assert.ok(add);
    assert.deepEqual(
        T.windows.list().map((w) => [w.id, w.el.hidden]),
        [
            ["s", true],
            ["s.model", false],
            ["s.profile-add", false],
        ],
    );

    T.windows.get("s.profile-add").replace("s.profile");

    const list = T.windows.list();
    assert.deepEqual(
        list.map((w) => w.id),
        ["s", "s.model", "s.profile"],
    );
    assert.deepEqual(
        list.map((w) => w.el.hidden),
        [true, false, false],
    );
    assert.match(loc.search, /s\.profile/);
});

test("불변 조건: 자식 창을 닫아도 남은 최상단 창들이 보인다", () => {
    loc.pathname = "/s";
    loc.search = "";
    syncFromUrl("/s");
    resetStack(["s", "s.model"]);
    T.windows.open("s.profile-add", { from: "s.model" });
    T.windows.get("s.profile-add").replace("s.profile");
    void T.windows.close("s.profile", { force: true, instant: true });

    assert.deepEqual(
        T.windows.list().map((w) => [w.id, w.el.hidden]),
        [
            ["s", false],
            ["s.model", false],
        ],
    );
    assert.equal(loc.search.includes("profile"), false);
});
