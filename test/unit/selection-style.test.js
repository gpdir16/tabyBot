import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

test("불변 조건: 텍스트 선택 색상을 브라우저 기본값에 맡긴다", () => {
    const css = fs.readFileSync(new URL("../../codes/public/assets/css/app.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(css, /::(?:-moz-)?selection\b/);
});
