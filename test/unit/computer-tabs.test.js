import assert from "node:assert/strict";
import test from "node:test";

function makeElement(tag) {
    const listeners = new Map();
    const classes = new Set();
    const attrs = new Map();
    const el = {
        tagName: String(tag).toUpperCase(),
        children: [],
        dataset: {},
        style: {},
        value: "",
        textContent: "",
        disabled: false,
        scrollTop: 0,
        scrollLeft: 0,
        clientWidth: 1280,
        clientHeight: 800,
        offsetWidth: 1280,
        offsetHeight: 800,
        classList: {
            add(...names) {
                for (const name of names) classes.add(name);
                el.className = [...classes].join(" ");
            },
            remove(...names) {
                for (const name of names) classes.delete(name);
                el.className = [...classes].join(" ");
            },
            toggle(name, force) {
                const on = force === undefined ? !classes.has(name) : Boolean(force);
                if (on) classes.add(name);
                else classes.delete(name);
                el.className = [...classes].join(" ");
                return on;
            },
            contains(name) {
                return classes.has(name);
            },
        },
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        removeEventListener: () => undefined,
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
        focus: () => undefined,
        blur: () => undefined,
        append(...nodes) {
            el.children.push(...nodes);
        },
        prepend(...nodes) {
            el.children.unshift(...nodes);
        },
        replaceChildren(...nodes) {
            el.children = [...nodes];
        },
        insertBefore(node) {
            el.children.push(node);
        },
        after: () => undefined,
        querySelector() {
            return null;
        },
        querySelectorAll() {
            return [];
        },
        closest() {
            return null;
        },
        contains() {
            return false;
        },
        getBoundingClientRect() {
            return { left: 0, top: 0, width: 1280, height: 800, right: 1280, bottom: 800 };
        },
        fire(type, event = {}) {
            for (const fn of listeners.get(type) || []) fn(event);
        },
    };
    return el;
}

function makeDom() {
    const ids = new Map();
    const getById = (id) => {
        if (!ids.has(id)) ids.set(id, makeElement("div"));
        return ids.get(id);
    };
    const bar = makeElement("div");
    const document = {
        activeElement: null,
        title: "",
        body: makeElement("body"),
        getElementById: getById,
        querySelector(sel) {
            if (sel === "#spaces .space-bar") return bar;
            return null;
        },
        createElement: (tag) => makeElement(tag),
    };
    return { document, ids, bar };
}

const dom = makeDom();
const loc = { pathname: "/a/conv-1", search: "", hash: "", origin: "http://test" };
globalThis.window = {
    Taby: { computerCtx: {} },
    matchMedia: () => ({ matches: false, addEventListener: () => undefined }),
};
globalThis.document = dom.document;
globalThis.location = loc;

const T = window.Taby;
T.h = (tag, attrs = {}, children = []) => {
    const el = makeElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
        if (value == null || value === false) continue;
        if (key === "class") el.classList.add(...String(value).split(/\s+/).filter(Boolean));
        else if (key === "text") el.textContent = value;
        else if (key === "dataset") Object.assign(el.dataset, value);
        else if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2), value);
        else el.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children || []) if (child != null && child !== false) el.append(child);
    return el;
};
T.icon = () => makeElement("svg");
T.i18n = { t: (key) => key };
function applyUrl(url) {
    const u = new URL(url, loc.origin);
    loc.pathname = u.pathname;
    loc.search = u.search;
    loc.hash = u.hash;
}
const spaceRouteCalls = [];
T.util = {
    pushUrl: (url) => {
        spaceRouteCalls.push(["push", url]);
        applyUrl(url);
        return true;
    },
    replaceUrl: (url) => {
        spaceRouteCalls.push(["replace", url]);
        applyUrl(url);
        return true;
    },
};
const fileState = { loaded: true, mode: "browse", dir: "/work", selection: new Set() };
const fileCalls = { show: [], route: [], readOnly: [] };
T.compFiles = {
    state: fileState,
    create: () => makeElement("div"),
    show: (path) => fileCalls.show.push(path),
    route: (route) => fileCalls.route.push(route),
    setReadOnly: (on) => fileCalls.readOnly.push(on),
};
T.api = {
    computerStatus: async () => ({ docker: true, terminal: true }),
};
T.state = {
    state: { currentId: null, bots: [] },
    chatByUuid: () => null,
    on: () => undefined,
};
T.sidebar = { syncRoute: () => undefined };

await import("../../codes/public/assets/js/ui/spaces/main.js");
await import("../../codes/public/assets/js/ui/computer/page.js");
await import("../../codes/public/assets/js/ui/computer/main.js");

const C = T.computerCtx;
C.setTouchMode = () => undefined;
C.bindScreenInput = () => undefined;
C.buildTermKeys = () => makeElement("div");
T.computerUI.init();
C.page = dom.ids.get("computerPage");
C.connectScreen = () => {
    C.screenConnects = (C.screenConnects || 0) + 1;
};
C.connectTerminal = () => {
    C.termConnects = (C.termConnects || 0) + 1;
};
dom.ids.get("spaceHost").querySelector = () => makeElement("section");

function reset() {
    loc.pathname = "/a/conv-1";
    loc.search = "";
    loc.hash = "";
    fileState.loaded = true;
    fileState.mode = "browse";
    fileState.dir = "/work";
    fileCalls.show.length = 0;
    fileCalls.route.length = 0;
    fileCalls.readOnly.length = 0;
    C.pendingFilePath = null;
    C.pendingRoute = null;
    C.screenConnects = 0;
    C.termConnects = 0;
}

function computerSpaceButton() {
    return dom.bar.children.find((el) => el.dataset?.space === "computer");
}

test("채팅에서 파일 경로를 열면 컴퓨터 파일 탭에서 그 경로를 보여 준다", () => {
    reset();
    T.spaces.go("chat");
    fileCalls.show.length = 0;
    T.computerUI.openFile("/work/report.md");
    assert.equal(T.spaces.space(), "computer");
    assert.equal(C.activeTab, "files");
    assert.deepEqual(fileCalls.show, ["/work/report.md"], "파일 탭에 넘긴 경로가 파일 관리자에 전달되지 않았다");
});

test("파일 탭을 떠났다가 돌아오면 보던 탭과 폴더를 복원한다", () => {
    reset();
    T.spaces.go("chat");
    T.computerUI.openFile("/work/report.md");
    fileState.dir = "/work/docs";
    C.activeTab = "files";
    T.spaces.go("chat");
    assert.equal(T.spaces.space(), "chat");
    computerSpaceButton().fire("click");
    assert.equal(T.spaces.space(), "computer");
    assert.equal(C.activeTab, "files");
    const search = new URLSearchParams(loc.search);
    assert.equal(search.get("c"), "files");
    assert.equal(search.get("p"), "/work/docs");
    assert.deepEqual(fileCalls.route.at(-1), { tab: "files", path: "/work/docs", trash: false });
});

test("휴지통을 보던 파일 탭은 탭 전환과 복원 뒤에도 휴지통에 남는다", () => {
    reset();
    T.computerUI.openFile("/work/report.md");
    fileState.mode = "trash";
    C.activeTab = "files";
    fileCalls.route.length = 0;
    C.setTab("screen");
    C.setTab("files");
    assert.equal(fileState.mode, "trash");
    assert.equal(new URLSearchParams(loc.search).get("t"), "1");
    assert.deepEqual(fileCalls.route, [], "탭을 다시 열 때 휴지통 상태를 덮어쓰는 경로 이동이 생겼다");
    T.spaces.go("chat");
    computerSpaceButton().fire("click");
    assert.equal(C.activeTab, "files");
    assert.equal(new URLSearchParams(loc.search).get("t"), "1");
    assert.deepEqual(fileCalls.route.at(-1), { tab: "files", path: "", trash: true });
});

test("에이전트가 없어도 브라우저 탭을 열면 화면 스트림에 연결한다", () => {
    reset();
    T.spaces.go("chat");
    T.computerUI.openFile("/work/report.md");
    C.termAgent = null;
    C.screenConnects = 0;
    C.setTab("screen");
    assert.equal(C.activeTab, "screen");
    assert.equal(C.screenConnects, 1);
});
