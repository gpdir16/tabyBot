import assert from "node:assert/strict";
import test from "node:test";

function makeElement() {
    const listeners = new Map();
    const classes = new Set();
    const el = {
        listeners,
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
        },
        style: {
            props: {},
            setProperty(key, value) {
                el.style.props[key] = value;
            },
        },
        setAttribute: () => undefined,
        removeAttribute: () => undefined,
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        setPointerCapture: () => undefined,
        getBoundingClientRect: () => ({ left: 56 }),
    };
    return el;
}

const ids = {
    btnCollapse: makeElement(),
    sbResize: makeElement(),
    sidebar: makeElement(),
    main: makeElement(),
    btnMenu: makeElement(),
    sbScrim: makeElement(),
};
const body = makeElement();
const store = new Map();

globalThis.document = {
    body,
    documentElement: makeElement(),
    getElementById: (id) => ids[id] || null,
};
globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
};
globalThis.window = {
    Taby: { sidebarCtx: {}, i18n: { t: (key) => key } },
    matchMedia: () => ({ matches: false, addEventListener: () => undefined }),
    addEventListener: () => undefined,
};

await import("../../codes/public/assets/js/ui/sidebar/layout.js");

const C = globalThis.window.Taby.sidebarCtx;
C.isMobile = () => false;
C.setMobileOpen = () => undefined;
C.setMobileChatFromRoute = () => undefined;
C.syncMobileNavigation = () => undefined;
C.initResize();

test("불변 조건: 사이드바 폭 계산은 왼쪽 스페이스 레일 폭을 뺀다", () => {
    ids.sbResize.listeners.get("pointerdown")[0]({ pointerId: 1 });
    ids.sbResize.listeners.get("pointermove")[0]({ clientX: 300 });
    assert.equal(ids.sidebar.style.props["--sb-w"], "244px");
    assert.equal(document.documentElement.style.props["--sidebar-w"], "244px");
});

test("불변 조건: 사이드바 폭은 최소 240 최대 460으로 제한된다", () => {
    ids.sbResize.listeners.get("pointermove")[0]({ clientX: 100 });
    assert.equal(ids.sidebar.style.props["--sb-w"], "240px");
    ids.sbResize.listeners.get("pointermove")[0]({ clientX: 1000 });
    assert.equal(ids.sidebar.style.props["--sb-w"], "460px");
    ids.sbResize.listeners.get("pointerup")[0]({});
});
