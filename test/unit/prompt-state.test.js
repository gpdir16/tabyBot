import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { VOLATILE_PROMPT_SECTIONS } from "../../codes/lib/agent/prompt-sections.js";
import { baseForSession, pickVolatileVars, resolvePromptState } from "../../codes/lib/agent/prompt-state.js";
import { makeTempDir, readJson, writeFile, writeJson } from "../helpers/fs-fixture.js";

const KEYS = VOLATILE_PROMPT_SECTIONS.map(({ key }) => key);

function varsWith(values = {}) {
    const out = {};
    for (const key of KEYS) out[key] = values[key] ?? "";
    return out;
}

test("pickVolatileVars: 등록된 키만 문자열로 뽑는다", () => {
    const vars = { ...varsWith({ MEMORY: "memo" }), FILESYSTEM_BLOCK: "fs", AUTONOMY_LINE: "a" };
    const picked = pickVolatileVars(vars);
    assert.deepEqual(Object.keys(picked).sort(), [...KEYS].sort());
    assert.equal(picked.MEMORY, "memo");
    assert.equal(picked.TODO_LIST, "");
});

test("pickVolatileVars: 값이 없으면 빈 문자열", () => {
    const picked = pickVolatileVars({});
    for (const key of KEYS) assert.equal(picked[key], "");
});

test("baseForSession: 세션 id나 파일 경로가 없으면 null", (t) => {
    const dir = makeTempDir(t);
    assert.equal(baseForSession("", path.join(dir, "base.json"), varsWith()), null);
    assert.equal(baseForSession("s1", "", varsWith()), null);
});

test("baseForSession: 고정한 가변 절을 파일에 남긴다", (t) => {
    const dir = makeTempDir(t);
    const filePath = path.join(dir, "prompt-base.json");
    const base = baseForSession("s1", filePath, varsWith({ MEMORY: "처음" }));

    assert.equal(base.sessionId, "s1");
    assert.equal(base.vars.MEMORY, "처음");
    assert.equal(typeof base.id, "string");
    const saved = readJson(dir, "prompt-base.json");
    assert.equal(saved.id, base.id);
    assert.equal(saved.vars.MEMORY, "처음");
});

test("baseForSession: 저장된 base를 그대로 다시 쓴다", (t) => {
    const dir = makeTempDir(t);
    writeJson(dir, "saved/prompt-base.json", {
        sessionId: "s1",
        id: "saved-id",
        at: "2026-01-01T00:00:00.000Z",
        vars: varsWith({ MEMORY: "저장됨" }),
    });
    const base = baseForSession("s1", path.join(dir, "saved", "prompt-base.json"), varsWith({ MEMORY: "새 값" }));
    assert.equal(base.id, "saved-id");
    assert.equal(base.vars.MEMORY, "저장됨");
});

test("baseForSession: 다른 세션의 base는 새로 만든다", (t) => {
    const dir = makeTempDir(t);
    const filePath = path.join(dir, "prompt-base.json");
    const first = baseForSession("s1", filePath, varsWith({ MEMORY: "첫 세션" }));
    const second = baseForSession("s2", filePath, varsWith({ MEMORY: "둘째 세션" }));
    assert.notEqual(second.id, first.id);
    assert.equal(second.sessionId, "s2");
    assert.equal(second.vars.MEMORY, "둘째 세션");
});

test("불변 조건: base를 저장할 수 없어도 세션 동안 같은 base를 쓴다", (t) => {
    const warn = t.mock.method(console, "warn", () => undefined);
    const dir = makeTempDir(t);
    const blocker = writeFile(dir, "blocker", "파일이면 하위 경로를 만들 수 없다");
    const filePath = path.join(blocker, "prompt-base.json");

    const first = baseForSession("s1", filePath, varsWith({ MEMORY: "처음" }));
    const second = baseForSession("s1", filePath, varsWith({ MEMORY: "바뀜" }));

    assert.equal(second.id, first.id);
    assert.equal(second.vars.MEMORY, "처음");
    assert.equal(warn.mock.callCount(), 1);
});

test("resolvePromptState: 대화로 해석되지 않으면 현재 값을 그대로 쓴다", () => {
    const vars = varsWith({ MEMORY: "지금" });
    const result = resolvePromptState("not-a-conversation", vars, []);
    assert.deepEqual(result.systemVars, vars);
    assert.equal(result.stateUpdate, null);
});
