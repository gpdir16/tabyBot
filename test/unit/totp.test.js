import assert from "node:assert/strict";
import test from "node:test";
import crypto from "node:crypto";
import {
    base32Decode,
    base32Encode,
    DEFAULT_DIGITS,
    DEFAULT_PERIOD,
    DEFAULT_WINDOW,
    generateSecret,
    normalizeTotpCode,
    otpauthUri,
    verifyTotp,
} from "../../codes/lib/web/totp.js";

// RFC 6238 부록 B의 SHA-1 시험 벡터. 비밀키는 ASCII "12345678901234567890"이다.
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890", "ascii"));

test("상수는 표준 매개변수다", () => {
    assert.equal(DEFAULT_DIGITS, 6);
    assert.equal(DEFAULT_PERIOD, 30);
    assert.equal(DEFAULT_WINDOW, 1);
});

// ── base32 (RFC 4648 §10) ────────────────────────────────

test("characterization: base32Encode는 RFC 4648 시험 벡터와 일치한다(패딩 없음)", () => {
    const vectors = [
        ["", ""],
        ["f", "MY"],
        ["fo", "MZXQ"],
        ["foo", "MZXW6"],
        ["foob", "MZXW6YQ"],
        ["fooba", "MZXW6YTB"],
        ["foobar", "MZXW6YTBOI"],
    ];
    for (const [plain, encoded] of vectors) {
        assert.equal(base32Encode(Buffer.from(plain, "ascii")), encoded, `인코딩 실패: ${plain}`);
    }
});

test("characterization: base32Decode는 RFC 4648 시험 벡터와 일치한다", () => {
    const vectors = [
        ["MY======", "f"],
        ["MZXQ====", "fo"],
        ["MZXW6===", "foo"],
        ["MZXW6YQ=", "foob"],
        ["MZXW6YTB", "fooba"],
        ["MZXW6YTBOI======", "foobar"],
    ];
    for (const [encoded, plain] of vectors) {
        const out = base32Decode(encoded);
        assert.ok(out, `디코딩 실패: ${encoded}`);
        assert.equal(out.toString("ascii"), plain);
    }
});

test("base32Decode: 대소문자, 공백, 등호, 하이픈을 무시한다", () => {
    for (const variant of ["mzxw6ytboi", "MZXW 6YTB OI", "MZXW6YTBOI======", "MZXW-6YTB-OI"]) {
        assert.equal(base32Decode(variant).toString("ascii"), "foobar", variant);
    }
});

test("base32Decode: 잘못된 입력은 null", () => {
    for (const bad of ["", "   ", "MZXW1", "MZXW8", "!!!!", "MZXW6YTBOI!"]) {
        assert.equal(base32Decode(bad), null, `통과하면 안 됨: ${JSON.stringify(bad)}`);
    }
    assert.equal(base32Decode(null), null);
    assert.equal(base32Decode(undefined), null);
    assert.equal(base32Decode(12345), null);
});

test("불변 조건: base32 왕복은 입력 바이트를 보존한다", () => {
    // 빈 입력은 인코딩하면 ""가 되고 디코딩하면 null이다(빈 base32는 유효하지 않다). 그래서 1바이트부터 확인한다.
    assert.equal(base32Encode(Buffer.alloc(0)), "");
    assert.equal(base32Decode(""), null);
    for (let len = 1; len <= 40; len++) {
        const buf = crypto.randomBytes(len);
        const decoded = base32Decode(base32Encode(buf));
        assert.ok(decoded, `len=${len}`);
        assert.deepEqual(decoded, buf, `len=${len}`);
    }
});

test("generateSecret: 20바이트 기본값, 지정 길이 존중, 매번 다름", () => {
    const a = generateSecret();
    const b = generateSecret();
    assert.equal(a.length, 32, "20바이트는 base32 32자");
    assert.notEqual(a, b);
    assert.equal(base32Decode(a).length, 20);
    for (const bytes of [10, 32, 64]) {
        assert.equal(base32Decode(generateSecret(bytes)).length, bytes);
    }
});

// ── normalizeTotpCode ───────────────────────────────────

test("normalizeTotpCode: 모든 공백을 제거한다", () => {
    assert.equal(normalizeTotpCode("123456"), "123456");
    assert.equal(normalizeTotpCode("123 456"), "123456");
    assert.equal(normalizeTotpCode(" 1 2 3 4 5 6 "), "123456");
    assert.equal(normalizeTotpCode("12\t34\n56"), "123456");
    assert.equal(normalizeTotpCode(null), "");
    assert.equal(normalizeTotpCode(undefined), "");
    assert.equal(normalizeTotpCode(123456), "123456");
});

// ── verifyTotp (RFC 6238 부록 B) ────────────────────────

test("characterization: RFC 6238 SHA-1 시험 벡터를 통과시킨다", () => {
    const vectors = [
        [59, "94287082", 1],
        [1111111109, "07081804", 37037036],
        [1111111111, "14050471", 37037037],
        [1234567890, "89005924", 41152263],
        [2000000000, "69279037", 66666666],
        [20000000000, "65353130", 666666666],
    ];
    for (const [seconds, code, step] of vectors) {
        assert.equal(verifyTotp(RFC_SECRET, code, { time: seconds * 1000, digits: 8, window: 0 }), step, `t=${seconds}`);
    }
});

test("verifyTotp: 6자리 기본 설정에서도 같은 스텝을 찾는다", () => {
    // 8자리 벡터의 하위 6자리와 비교한다(RFC는 8자리 기준).
    const code8 = "94287082";
    const code6 = code8.slice(-6);
    assert.equal(verifyTotp(RFC_SECRET, code6, { time: 59_000, window: 0 }), 1);
});

test("verifyTotp: window가 앞뒤 스텝을 허용한다", () => {
    const code = "94287082"; // 스텝 1의 코드
    const atStep2 = 89_000; // floor(89000/1000/30) = 2
    assert.equal(verifyTotp(RFC_SECRET, code, { time: atStep2, digits: 8, window: 0 }), null, "window 0은 스텝 1을 못 본다");
    assert.equal(verifyTotp(RFC_SECRET, code, { time: atStep2, digits: 8, window: 1 }), 1, "window 1은 스텝 1을 본다");
    assert.equal(verifyTotp(RFC_SECRET, code, { time: atStep2, digits: 8, window: 2 }), 1);
});

test("verifyTotp: 허용 창 밖의 코드는 거부한다", () => {
    const code = "94287082"; // 스텝 1
    assert.equal(verifyTotp(RFC_SECRET, code, { time: 149_000, digits: 8, window: 1 }), null, "스텝 4에서는 거부");
});

test("verifyTotp: 형식이 틀리면 null", () => {
    const opts = { time: 59_000, window: 1 };
    assert.equal(verifyTotp(RFC_SECRET, "", opts), null);
    assert.equal(verifyTotp(RFC_SECRET, "12345", opts), null);
    assert.equal(verifyTotp(RFC_SECRET, "1234567", opts), null);
    assert.equal(verifyTotp(RFC_SECRET, "12345a", opts), null);
    assert.equal(verifyTotp(RFC_SECRET, "      ", opts), null);
    assert.equal(verifyTotp(RFC_SECRET, null, opts), null);
});

test("verifyTotp: 비밀키가 없거나 비어 있으면 null", () => {
    assert.equal(verifyTotp("", "123456", { time: 59_000 }), null);
    assert.equal(verifyTotp(null, "123456", { time: 59_000 }), null);
    assert.equal(verifyTotp("!!!!", "123456", { time: 59_000 }), null);
    assert.equal(verifyTotp(Buffer.alloc(0), "123456", { time: 59_000 }), null);
});

test("verifyTotp: Buffer 비밀키도 받는다", () => {
    const key = base32Decode(RFC_SECRET);
    assert.equal(verifyTotp(key, "94287082", { time: 59_000, digits: 8, window: 0 }), 1);
});

test("verifyTotp: 기간을 바꾸면 스텝 계산이 따라간다", () => {
    // period 60이면 59000ms는 스텝 0이다.
    assert.equal(verifyTotp(RFC_SECRET, "94287082", { time: 59_000, digits: 8, window: 0, period: 60 }), null);
});

test("불변 조건: 시간이 같은 스텝 안에 있으면 결과가 같다", () => {
    const code = "94287082";
    const stepMs = DEFAULT_PERIOD * 1000;
    for (const offset of [0, 1, 999, 29_999]) {
        const time = 30_000 + offset; // 모두 스텝 1
        assert.equal(verifyTotp(RFC_SECRET, code, { time, digits: 8, window: 0 }), 1, `offset=${offset}`);
    }
    assert.equal(verifyTotp(RFC_SECRET, code, { time: 30_000 + stepMs, digits: 8, window: 0 }), null, "다음 스텝은 거부");
});

test("verifyTotp: 창 안에 여러 스텝이 맞아도 마지막으로 맞은 스텝을 돌려준다", () => {
    // 스텝 1의 코드만 넣으면 스텝 1에서만 맞는다.
    const result = verifyTotp(RFC_SECRET, "94287082", { time: 60_000, digits: 8, window: 2 });
    assert.equal(result, 1);
});

// ── otpauthUri ──────────────────────────────────────────

test("characterization: otpauthUri는 표준 형식이다", () => {
    assert.equal(
        otpauthUri({ secret: "JBSWY3DPEHPK3PXP", account: "alice@example.com" }),
        "otpauth://totp/tabyBot:alice%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=tabyBot&algorithm=SHA1&digits=6&period=30",
    );
});

test("otpauthUri: 발급자와 계정을 각각 인코딩한다", () => {
    const uri = otpauthUri({ secret: "S", account: "김 철수", issuer: "내 앱" });
    assert.match(uri, /^otpauth:\/\/totp\/%EB%82%B4%20%EC%95%B1:%EA%B9%80%20%EC%B2%A0%EC%88%98\?/);
    assert.match(uri, /[?&]issuer=%EB%82%B4\+%EC%95%B1/);
});

test("otpauthUri: 계정이 없으면 빈 문자열로 둔다", () => {
    const uri = otpauthUri({ secret: "S" });
    assert.match(uri, /^otpauth:\/\/totp\/tabyBot:\?/);
});

test("otpauthUri: digits와 period를 반영한다", () => {
    const uri = otpauthUri({ secret: "S", account: "a", digits: 8, period: 60 });
    assert.match(uri, /digits=8/);
    assert.match(uri, /period=60/);
});

test("otpauthUri: secret이 없으면 빈 값으로 넣는다", () => {
    assert.match(otpauthUri({ account: "a" }), /secret=&/);
});

test("불변 조건: 발급자나 계정에 특수문자가 있어도 uri가 깨지지 않는다", () => {
    for (const value of ["a&b", "a?b", "a#b", "a/b", "a b", "%", "+"]) {
        const uri = otpauthUri({ secret: "S", account: value });
        const parsed = new URL(uri.replace("otpauth://", "https://"));
        assert.equal(parsed.searchParams.get("secret"), "S");
        assert.ok(parsed.pathname.includes(":"));
    }
});
