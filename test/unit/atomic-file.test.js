import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { readJsonFile, writeFileAtomic, writeJsonAtomic } from "../../codes/lib/atomic-file.js";
import { makeTempDir } from "../helpers/fs-fixture.js";
import { arrayGen, forAll, intGen, recordGen, textGen } from "../helpers/property.js";

// writeFileAtomic이 쓰는 임시 파일 이름. 이 규칙 자체를 시험에서 고정한다.
const tmpNameFor = (filePath) => `${filePath}.tmp-${process.pid}`;
const modeOf = (filePath) => fs.statSync(filePath).mode & 0o777;
const DEFAULT_MODE = 0o666 & ~process.umask();

// 경고 호출만 기록하고 실제로는 콘솔에 쓰지 않게 한다.
function spyConsoleError(t) {
    return t.mock.method(console, "error", () => {
        // 실제 출력은 하지 않는다
    });
}

test("characterization: writeFileAtomic는 중첩 디렉터리를 만들고 내용을 그대로 쓴다", (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, "a", "b", "c.json");
    writeFileAtomic(file, "본문\n");
    assert.equal(fs.readFileSync(file, "utf8"), "본문\n");
    // 임시 파일이 남지 않아야 한다.
    assert.deepEqual(fs.readdirSync(path.join(dir, "a", "b")), ["c.json"]);
});

test("writeFileAtomic: Buffer는 바이트 그대로 쓴다", (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, "raw.bin");
    const bytes = Buffer.from([0x00, 0x01, 0x7f, 0x80, 0xff]);
    writeFileAtomic(file, bytes);
    assert.deepEqual(fs.readFileSync(file), bytes);
});

test("characterization: 임시 파일 이름은 <경로>.tmp-<pid>이고, 쓰기가 실패하면 기존 파일은 그대로다", (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, "config.json");
    fs.writeFileSync(file, "OLD");
    // 임시 파일 경로를 디렉터리로 선점한다. 코드가 다른 이름을 쓴다면 쓰기가 성공해 버려 이 시험이 실패한다.
    fs.mkdirSync(tmpNameFor(file));
    assert.throws(() => writeFileAtomic(file, "NEW"), { code: "EISDIR" });
    assert.equal(fs.readFileSync(file, "utf8"), "OLD", "실패한 쓰기가 기존 파일을 바꿨다");
});

test("characterization: writeFileAtomic는 기존 파일의 권한을 임시 파일 권한으로 덮어쓴다", (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, "x.json");
    fs.writeFileSync(file, "old", { mode: 0o600 });
    assert.equal(modeOf(file), 0o600);
    writeFileAtomic(file, "new");
    assert.equal(modeOf(file), DEFAULT_MODE, `umask=${process.umask().toString(8)} 기본 권한이어야 한다`);
});

test("writeFileAtomic: mode를 주면 그 권한으로 만든다", (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, "x.json");
    writeFileAtomic(file, "a", { mode: 0o640 });
    assert.equal(modeOf(file), 0o640);
    writeFileAtomic(file, "b", { mode: 0o444 });
    assert.equal(modeOf(file), 0o444);
    // mode가 없으면(빈 옵션) 기본 권한으로 돌아간다.
    writeFileAtomic(file, "c", {});
    assert.equal(modeOf(file), DEFAULT_MODE);
});

test("반례: writeFileAtomic가 실패하면 임시 파일이 디스크에 남는다", (t) => {
    const dir = makeTempDir(t);
    // 대상이 디렉터리면 rename 단계에서 EISDIR로 실패한다.
    const target = path.join(dir, "asdir");
    fs.mkdirSync(target);
    assert.throws(() => writeFileAtomic(target, "x"), { code: "EISDIR" });
    assert.ok(fs.statSync(target).isDirectory(), "대상 디렉터리는 그대로여야 한다");
    assert.deepEqual(fs.readdirSync(dir), ["asdir", `asdir.tmp-${process.pid}`], "임시 파일이 정리되지 않는다");
});

test("characterization: writeJsonAtomic는 2칸 들여쓰기와 끝 개행을 쓴다", (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, "nested", "data.json");
    writeJsonAtomic(file, { b: [1, 2], a: '가"나' });
    assert.equal(fs.readFileSync(file, "utf8"), '{\n  "b": [\n    1,\n    2\n  ],\n  "a": "가\\"나"\n}\n');
});

test("writeJsonAtomic: JSON 스칼라와 빈 컨테이너도 그대로 직렬화한다", (t) => {
    const dir = makeTempDir(t);
    const cases = [
        [null, "null\n"],
        [0, "0\n"],
        [false, "false\n"],
        ["s", '"s"\n'],
        [[], "[]\n"],
        [{}, "{}\n"],
        [{ a: null, b: true }, '{\n  "a": null,\n  "b": true\n}\n'],
    ];
    for (const [value, expected] of cases) {
        const file = path.join(dir, `v-${JSON.stringify(value)}.json`);
        writeJsonAtomic(file, value);
        assert.equal(fs.readFileSync(file, "utf8"), expected, `입력=${JSON.stringify(value)}`);
    }
});

test("반례: writeJsonAtomic(file, undefined)는 JSON이 아닌 'undefined\\n'을 쓴다", (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, "u.json");
    writeJsonAtomic(file, undefined);
    assert.equal(fs.readFileSync(file, "utf8"), "undefined\n");
    // 그래서 다시 읽으면 파싱에 실패해 fallback이 나온다.
    assert.deepEqual(readJsonFile(file, { fallback: true }), { fallback: true });
});

test("writeJsonAtomic: mode 옵션을 그대로 전달한다", (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, "secret.json");
    writeJsonAtomic(file, { a: 1 }, { mode: 0o600 });
    assert.equal(modeOf(file), 0o600);
});

test("readJsonFile: 경로가 비어 있으면 fallback", () => {
    const fallback = { f: 1 };
    for (const empty of [null, undefined, "", 0]) {
        assert.equal(readJsonFile(empty, fallback), fallback, `입력=${JSON.stringify(empty)}`);
    }
});

test("readJsonFile: 기본 fallback은 null", () => {
    assert.equal(readJsonFile(""), null);
});

test("readJsonFile: 파일이 없으면 조용히 fallback(ENOENT는 경고하지 않는다)", (t) => {
    const dir = makeTempDir(t);
    const spy = spyConsoleError(t);
    const fallback = { f: 1 };
    assert.equal(readJsonFile(path.join(dir, "없음.json"), fallback, { label: "user config" }), fallback);
    assert.equal(spy.mock.callCount(), 0, "ENOENT에는 console.error를 부르면 안 된다");
});

test("readJsonFile: 깨진 JSON은 label과 함께 console.error로 알리고 fallback", (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, "broken.json");
    fs.writeFileSync(file, "{ nope");
    const spy = spyConsoleError(t);
    const fallback = { f: 2 };
    assert.equal(readJsonFile(file, fallback, { label: "JSON in /x/broken.json" }), fallback);
    assert.equal(spy.mock.callCount(), 1);
    const args = spy.mock.calls[0].arguments;
    assert.equal(args[0], "tabyBot: invalid JSON in /x/broken.json:");
    assert.equal(typeof args[1], "string");
    assert.match(args[1], /JSON/, `두 번째 인자: ${args[1]}`);
});

test("readJsonFile: label이 없으면 깨진 JSON도 조용히 fallback", (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, "broken.json");
    fs.writeFileSync(file, "{ nope");
    const spy = spyConsoleError(t);
    assert.equal(readJsonFile(file, "FB"), "FB");
    assert.equal(readJsonFile(file, "FB", {}), "FB");
    assert.equal(spy.mock.callCount(), 0);
});

test("readJsonFile: 디렉터리를 읽으면 EISDIR이라 경고 후 fallback", (t) => {
    const dir = makeTempDir(t);
    const spy = spyConsoleError(t);
    assert.equal(readJsonFile(dir, "FB", { label: `JSON in ${dir}` }), "FB");
    assert.equal(spy.mock.callCount(), 1);
    assert.equal(spy.mock.calls[0].arguments[0], `tabyBot: invalid JSON in ${dir}:`);
});

test("readJsonFile: 빈 파일과 BOM 붙은 파일은 fallback", (t) => {
    const dir = makeTempDir(t);
    const empty = path.join(dir, "empty.json");
    fs.writeFileSync(empty, "");
    assert.equal(readJsonFile(empty, "FB"), "FB");

    const bom = path.join(dir, "bom.json");
    fs.writeFileSync(bom, '\uFEFF{"a":1}');
    const spy = spyConsoleError(t);
    assert.equal(readJsonFile(bom, "FB", { label: "bom" }), "FB", "BOM은 JSON.parse가 거부한다");
    assert.equal(spy.mock.callCount(), 1);
});

test("characterization: readJsonFile는 fallback과 JSON null을 구분한다", (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, "null.json");
    fs.writeFileSync(file, "null");
    assert.equal(readJsonFile(file, "FB"), null, "파일에 null이 있으면 fallback이 아니라 null");
});

test("readJsonFile: 타입을 보존한다", (t) => {
    const dir = makeTempDir(t);
    const cases = [
        ["1", 1],
        ['"text"', "text"],
        ["false", false],
        ["[1,2]", [1, 2]],
        ['{"가":["나"]}', { 가: ["나"] }],
    ];
    for (const [text, expected] of cases) {
        const file = path.join(dir, "t.json");
        fs.writeFileSync(file, text);
        assert.deepEqual(readJsonFile(file, "FB"), expected, `입력=${text}`);
    }
});

test("readJsonFile: fallback 객체를 복사하지 않고 그대로 돌려준다", (t) => {
    const dir = makeTempDir(t);
    const fallback = { f: 1 };
    const out = readJsonFile(path.join(dir, "없음.json"), fallback);
    assert.equal(out, fallback, "동일 참조여야 한다");
});

test("불변 조건: readJsonFile는 어떤 파일 내용에도 예외를 던지지 않는다", (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, "prop.json");
    const SENTINEL = Symbol("fallback");
    forAll(
        textGen({ maxLen: 24 }),
        (text) => {
            fs.writeFileSync(file, text);
            let parsed;
            let parseable = true;
            try {
                parsed = JSON.parse(text);
            } catch {
                parseable = false;
            }
            const out = readJsonFile(file, SENTINEL);
            if (!parseable) return out === SENTINEL;
            return JSON.stringify(out) === JSON.stringify(parsed);
        },
        { runs: 150, label: "readJsonFile" },
    );
});

test("불변 조건: writeJsonAtomic와 readJsonFile는 값을 왕복한다", (t) => {
    const dir = makeTempDir(t);
    const file = path.join(dir, "roundtrip", "value.json");
    const valueGen = recordGen({ s: textGen({ maxLen: 20 }), n: intGen(-1000, 1000), list: arrayGen(intGen(0, 9), { maxLen: 3 }) });
    forAll(
        valueGen,
        (value) => {
            writeJsonAtomic(file, value);
            const out = readJsonFile(file, "FB");
            assert.deepEqual(out, value, `왕복 실패: ${JSON.stringify(value)}`);
            return true;
        },
        { runs: 100, label: "writeJsonAtomic/readJsonFile" },
    );
});
