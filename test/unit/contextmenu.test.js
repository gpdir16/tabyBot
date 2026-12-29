import assert from "node:assert/strict";
import test from "node:test";

function matches(el, selector) {
    for (const raw of selector.split(",")) {
        const part = raw.trim();
        if (!part) continue;
        const attr = /^([a-z]+)?\[([^\]]+)\]$/.exec(part);
        if (attr) {
            if (attr[1] && el.tagName !== attr[1].toUpperCase()) continue;
            if (Object.hasOwn(el.attrs, attr[2])) return true;
            continue;
        }
        if (part.startsWith(".")) {
            if (
                String(el.className || "")
                    .split(/\s+/)
                    .includes(part.slice(1))
            )
                return true;
            continue;
        }
        if (el.tagName === part.toUpperCase()) return true;
    }
    return false;
}

class FakeElement {
    constructor(tag, { className = "", attrs = {} } = {}) {
        this.tagName = tag.toUpperCase();
        this.className = className;
        this.attrs = { ...attrs };
        this.parentElement = null;
        this.children = [];
        this.textContent = "";
        this.disabled = false;
        this.readOnly = false;
        this.selectionStart = 0;
        this.selectionEnd = 0;
        this.href = attrs.href || "";
    }

    append(...children) {
        for (const child of children) {
            child.parentElement = this;
            this.children.push(child);
        }
        return this;
    }

    closest(selector) {
        for (let el = this; el; el = el.parentElement) {
            if (matches(el, selector)) return el;
        }
        return null;
    }

    querySelector(selector) {
        for (const child of this.children) {
            if (matches(child, selector)) return child;
            const found = child.querySelector(selector);
            if (found) return found;
        }
        return null;
    }

    querySelectorAll() {
        return [];
    }

    getAttribute(name) {
        return this.attrs[name] ?? null;
    }

    cloneNode() {
        const copy = new FakeElement(this.tagName, { className: this.className, attrs: this.attrs });
        copy.textContent = this.textContent;
        return copy;
    }
}

let selectionText = "";
const opened = [];
const closed = [];
const listeners = new Map();
const body = new FakeElement("body");

const T = {
    ctxCtx: {
        EDITABLE: "input, textarea, [contenteditable]",
        attached: new WeakMap(),
        providers: [],
        LONG_PRESS_MS: 400,
        PRESS_FEEDBACK_MS: 110,
        LONG_PRESS_MOVE_PX: 10,
        ANDROID_DUP_MS: 1200,
        layer: null,
        openedByPress: false,
        openedAt: 0,
    },
    i18n: { t: (key) => key },
    copyText: () => undefined,
};

globalThis.Element = FakeElement;
globalThis.window = {
    Taby: T,
    getSelection: () => ({ toString: () => selectionText }),
    addEventListener: () => undefined,
    innerWidth: 1280,
    innerHeight: 800,
};
globalThis.document = {
    body,
    addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
    },
    removeEventListener: () => undefined,
    querySelector: () => null,
};

await import("../../codes/public/assets/js/ui/contextmenu/providers.js");
await import("../../codes/public/assets/js/ui/contextmenu/gesture.js");
const C = T.ctxCtx;
T.ctxmenu.init();

function reset() {
    selectionText = "";
    C.attached = new WeakMap();
    C.providers = [];
    C.resolve = resolve;
    C.open = (spec) => {
        opened.push(spec);
        return true;
    };
    C.close = (instant) => {
        closed.push(instant);
    };
    C.layer = null;
    C.openedByPress = false;
    C.openedAt = 0;
    C.lastPointerType = "";
    opened.length = 0;
    closed.length = 0;
}
const resolve = C.resolve;

function fireContext(event = {}) {
    let prevented = 0;
    const ev = {
        defaultPrevented: false,
        pointerType: "mouse",
        clientX: 12,
        clientY: 34,
        target: new FakeElement("div"),
        preventDefault() {
            prevented += 1;
            this.defaultPrevented = true;
        },
        ...event,
    };
    for (const fn of listeners.get("contextmenu") || []) fn(ev);
    return prevented;
}

test("불변 조건: 첨부된 행의 이미지는 행 사용자 메뉴를 연다", () => {
    reset();
    const row = new FakeElement("div", { className: "bot-row" });
    const avatar = new FakeElement("img", { className: "avatar-img" });
    row.append(avatar);
    C.attached.set(row, () => [{ label: "custom" }]);
    assert.deepEqual(C.resolve(avatar, false), { source: row, items: [{ label: "custom" }] });
});

test("불변 조건: 데스크톱에서는 입력창과 선택한 글에 브라우저 메뉴를 쓴다", () => {
    reset();
    const input = new FakeElement("input");
    assert.equal(C.resolve(input, false), null);
    assert.deepEqual(
        C.resolve(input, true).items.map((it) => it.label),
        ["paste", "selectAll"],
    );
    selectionText = "선택한 글";
    assert.equal(C.resolve(new FakeElement("div"), false), null);
});

test("불변 조건: 데스크톱에서는 링크와 미디어에 브라우저 메뉴를 쓴다", () => {
    reset();
    const link = new FakeElement("a", { attrs: { href: "https://example.com/docs" } });
    assert.equal(C.resolve(link, false), null);
    assert.equal(C.resolve(link, true).items[0].label, "copyLink");
    assert.equal(C.resolve(new FakeElement("img"), false), null);
});

test("불변 조건: 메시지 본문의 문맥 메뉴는 데스크톱에서 유지한다", () => {
    reset();
    const row = new FakeElement("div", { className: "msg-row" });
    const bubble = new FakeElement("div", { className: "bubble" });
    const md = new FakeElement("div", { className: "md" });
    md.textContent = "메시지";
    bubble.append(md);
    row.append(bubble);
    const spec = C.resolve(md, false);
    assert.deepEqual(
        spec.items.map((it) => it.label || (it.sep ? "sep" : "")),
        ["reply", "sep", "copyMessage", "selectText"],
    );
    assert.equal(spec.source, bubble);
});

test("불변 조건: 여러 버블 중 상호작용한 버블을 답장 대상으로 삼는다", () => {
    reset();
    let picked = null;
    T.composer = {
        startReply(reply) {
            picked = reply;
        },
    };
    const row = new FakeElement("div", { className: "msg-row assistant" });
    const first = new FakeElement("div", { className: "bubble" });
    const firstText = new FakeElement("div", { className: "md" });
    firstText.textContent = "첫째";
    first.append(firstText);
    const second = new FakeElement("div", { className: "bubble" });
    const secondText = new FakeElement("div", { className: "md" });
    secondText.textContent = "둘째";
    second.append(secondText);
    row.append(first, second);
    const spec = C.resolve(secondText, false);
    spec.items.find((it) => it.label === "reply").onSelect();
    assert.equal(picked.text, "둘째");
    assert.equal(picked.role, "assistant");
});

test("반례: 본문이 없는 첨부 메시지도 답장 대상이 된다", () => {
    reset();
    let picked = null;
    T.composer = {
        startReply(reply) {
            picked = reply;
        },
    };
    const row = new FakeElement("div", { className: "msg-row user" });
    const bubble = new FakeElement("div", { className: "bubble" });
    const atts = new FakeElement("div", { className: "msg-atts" });
    bubble.append(atts);
    row.append(bubble);
    const spec = C.resolve(atts, false);
    spec.items.find((it) => it.label === "reply").onSelect();
    assert.equal(picked.role, "user");
    assert.equal(picked.text, "imagePlaceholder");
});

test("불변 조건: 데스크톱 우클릭에 사용자 메뉴가 없으면 브라우저 메뉴를 막지 않는다", () => {
    reset();
    C.resolve = () => null;
    C.lastPointerType = "mouse";
    assert.equal(fireContext(), 0);
    assert.equal(opened.length, 0);
    assert.deepEqual(closed, [true]);
});

test("불변 조건: 데스크톱 사용자 메뉴는 위치를 유지해 연다", () => {
    reset();
    C.resolve = () => ({ items: [{ label: "custom" }] });
    C.lastPointerType = "mouse";
    assert.equal(fireContext(), 1);
    assert.equal(opened.length, 1);
    assert.equal(opened[0].x, 12);
    assert.equal(opened[0].y, 34);
    assert.equal(opened[0].touch, false);
});

test("characterization: 터치에서는 사용자 메뉴가 없어도 브라우저 메뉴를 막는다", () => {
    reset();
    C.resolve = () => null;
    C.lastPointerType = "touch";
    assert.equal(fireContext({ pointerType: "" }), 1);
    assert.equal(opened.length, 0);
});

test("characterization: 길게 눌러 연 메뉴 뒤 중복 문맥 메뉴는 막는다", () => {
    reset();
    C.resolve = () => ({ items: [{ label: "custom" }] });
    C.layer = {};
    C.openedByPress = true;
    C.openedAt = Date.now();
    assert.equal(fireContext(), 1);
    assert.equal(opened.length, 0);
});

test("characterization: 이미 막힌 문맥 메뉴는 다시 건드리지 않는다", () => {
    reset();
    C.resolve = () => ({ items: [{ label: "custom" }] });
    assert.equal(fireContext({ defaultPrevented: true }), 0);
    assert.equal(opened.length, 0);
});
