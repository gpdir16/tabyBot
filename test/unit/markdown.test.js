import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const sandbox = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(ROOT, "codes/public/assets/vendor/marked.umd.min.js"), "utf8"), sandbox);

function fakeElement(tag, attrs) {
    return {
        tagName: String(tag).toUpperCase(),
        className: attrs?.class || "",
        innerHTML: "",
        textContent: "",
        children: [],
        append: () => undefined,
        querySelectorAll: () => [],
    };
}

const T = {
    i18n: { t: (key) => key },
    copyText: () => true,
    icon: () => fakeElement("span"),
    h: fakeElement,
};

globalThis.window = { Taby: T };
globalThis.marked = sandbox.marked;
globalThis.DOMPurify = {
    addHook: () => undefined,
    sanitize: (html) => html,
};

await import("../../codes/public/assets/js/markdown.js");

test("반례: 구분선 없는 파이프 표를 표로 렌더링한다", () => {
    const md = ["| 기능 | 요청 수 | 청구액 |", "| 케이스 유지 핑 | 1,517 | $4.05 |", "| 6시간 자동 체크인 | 447 | $3.66 |"].join("\n");
    const html = T.md.render(md).innerHTML;
    assert.match(html, /<table>/);
    assert.equal(html.match(/<tr>/g)?.length, 3);
    assert.match(html, /<th>기능<\/th>/);
    assert.match(html, /<td>케이스 유지 핑<\/td>/);
    assert.match(html, /<td>6시간 자동 체크인<\/td>/);
    assert.doesNotMatch(html, /---/);
});

test("불변 조건: 구분선이 있는 표는 그대로 표 하나로 렌더링한다", () => {
    const md = ["| a | b |", "| --- | --- |", "| 1 | 2 |", "| 3 | 4 |"].join("\n");
    const html = T.md.render(md).innerHTML;
    assert.equal(html.match(/<table>/g)?.length, 1);
    assert.equal(html.match(/<tr>/g)?.length, 3);
    assert.match(html, /<th>a<\/th>/);
    assert.match(html, /<td>4<\/td>/);
    assert.doesNotMatch(html, /---/);
});

test("불변 조건: 코드 블록 안의 파이프 줄은 표로 바꾸지 않는다", () => {
    const md = ["```", "| a | b |", "| 1 | 2 |", "```"].join("\n");
    const html = T.md.render(md).innerHTML;
    assert.doesNotMatch(html, /<table>/);
    assert.match(html, /<pre><code>\| a \| b \|/);
});

test("불변 조건: 미리보기에서도 구분선 없는 표를 표로 처리한다", () => {
    const md = ["| a | b |", "| 1 | 2 |"].join("\n");
    assert.equal(T.md.stripPreview(md), "\uE000");
});
