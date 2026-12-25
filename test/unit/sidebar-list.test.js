import assert from "node:assert/strict";
import test from "node:test";

function makeElement(tag) {
    const listeners = new Map();
    const el = {
        tagName: String(tag).toUpperCase(),
        className: "",
        textContent: "",
        children: [],
        dataset: {},
        style: {},
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        },
        replaceChildren(...nodes) {
            el.children = [...nodes];
        },
        append(...nodes) {
            el.children.push(...nodes);
        },
        querySelector: () => null,
        querySelectorAll: () => [],
    };
    return el;
}

const listEl = makeElement("nav");

function textOf(el) {
    if (!el) return "";
    let out = el.textContent || "";
    for (const child of el.children || []) out += ` ${textOf(child)}`;
    return out;
}

const T = {
    sidebarCtx: {},
    i18n: { t: (key) => key, getLang: () => "en" },
    time: { dayDiff: () => 0, format: () => "", parts: () => ({ y: 2026 }) },
    md: { stripPreview: (s) => s, previewPlain: (s) => s, previewNodes: (s) => s },
    chatAvatar: () => makeElement("span"),
    ctxmenu: { attach: () => undefined },
};
T.h = (tag, attrs = {}, children = []) => {
    const el = makeElement(tag);
    if (attrs.class) el.className = attrs.class;
    if (attrs.text != null) el.textContent = attrs.text;
    for (const child of children || []) if (child) el.append(child);
    return el;
};

const convs = new Map();
const bots = [
    { uuid: "a", id: "a", name: "A" },
    { uuid: "b", id: "b", name: "B" },
    { uuid: "c", id: "c", name: "C" },
];
const folders = [
    { id: "f1", name: "Folder1" },
    { id: "f2", name: "Folder2" },
];
const folderOf = { a: "f1", c: "f2" };

T.state = {
    state: {
        settings: { foldersInList: true },
        folders,
        convs,
        currentId: null,
        offline: true,
    },
    chats: () => [...bots],
    conv: (id) => convs.get(id) || { meta: {} },
    on: () => undefined,
    emit: () => undefined,
};
for (const [id, at] of [
    ["a", "2026-01-01T10:00:00.000Z"],
    ["b", "2026-01-01T11:00:00.000Z"],
    ["c", "2026-01-01T12:00:00.000Z"],
]) {
    convs.set(id, { meta: { id, updatedAt: at, preview: `msg-${id}` } });
}

globalThis.document = {
    getElementById: (id) => (id === "botList" ? listEl : null),
    querySelector: () => null,
    addEventListener: () => undefined,
};
globalThis.window = { Taby: T, matchMedia: () => ({ matches: false, addEventListener: () => undefined }) };

await import("../../codes/public/assets/js/ui/sidebar/list.js");

const C = T.sidebarCtx;
C.foldersInList = () => true;
C.folderOf = (bot) => folderOf[bot.uuid] || "";
C.isFolderCollapsed = () => false;
C.buildFolderHeader = (folder) => T.h("div", { class: "sb-group", text: folder.name });
C.activeFolderId = () => "";
C.openBot = () => undefined;

test("불변 조건: 목록 안 폴더 표시에서도 최근 대화 순서가 유지된다", () => {
    const rows = C.listRows("");
    const order = rows.map((row) => (row.className.includes("sb-group") ? row.textContent : textOf(row).trim().split(/\s+/)[0]));
    assert.deepEqual(order, ["Folder2", "C", "B", "Folder1", "A"]);
});
