import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import test from "node:test";
import zlib from "node:zlib";
import {
    COMPRESSIBLE,
    compress,
    createSse,
    etagMatches,
    MIN_COMPRESS_BYTES,
    pickEncoding,
    readJsonBody,
    readRawBody,
    sendJson,
} from "../../codes/lib/web/http/response.js";
import { arrayGen, forAll, intGen, mulberry32 } from "../helpers/property.js";

// ── 테스트용 가짜 객체 ──────────────────────────────────
// 실제 소켓을 열지 않고 writeHead/write/end 호출만 기록한다.

function fakeRes() {
    const res = new EventEmitter();
    res.destroyed = false;
    res.headersSent = false;
    res.heads = [];
    res.writes = [];
    res.ends = [];
    res.writeHead = (status, headers) => {
        res.headersSent = true;
        res.heads.push({ status, headers: { ...headers } });
    };
    res.write = (chunk) => {
        res.writes.push(chunk);
        return true;
    };
    res.end = (chunk) => {
        res.ends.push(chunk);
    };
    return res;
}

// 본문을 읽는 코드는 async iterable이면 충분하다. Readable.from이 실제 스트림을 만들어 준다.
function fakeRequest(chunks = [], headers = {}) {
    const req = Readable.from(chunks);
    req.headers = headers;
    return req;
}

function httpReq(headers = {}, method = "GET") {
    return { method, headers };
}

function onlyHeaders(res) {
    assert.equal(res.heads.length, 1);
    return res.heads[0].headers;
}

// ── 상수 ────────────────────────────────────────────────

test("상수: 압축 임계값은 1024바이트다", () => {
    assert.equal(MIN_COMPRESS_BYTES, 1024);
});

test("COMPRESSIBLE: 텍스트, JSON, 자바스크립트, 매니페스트, SVG를 압축 대상으로 본다", () => {
    const yes = [
        "text/html",
        "text/plain",
        "text/plain; charset=utf-8",
        "text/event-stream",
        "application/json",
        "application/javascript",
        "application/manifest+json",
        "image/svg+xml",
        "image/svg+xml; charset=utf-8",
    ];
    for (const type of yes) assert.equal(COMPRESSIBLE.test(type), true, `압축 대상이어야 함: ${type}`);

    const no = ["image/png", "font/woff2", "application/octet-stream", "application/xml", "IMAGE/SVG+XML", "", "video/mp4"];
    for (const type of no) assert.equal(COMPRESSIBLE.test(type), false, `압축 대상이 아니어야 함: ${type}`);
});

test("반례: COMPRESSIBLE은 끝이 고정되지 않은 접두사 정규식이라 엉뚱한 타입도 통과한다", () => {
    // static.js는 이 정규식으로 Content-Encoding을 붙이므로, 뒤에 글자가 붙은 타입도 압축된다.
    assert.equal(COMPRESSIBLE.test("application/jsonx"), true);
    assert.equal(COMPRESSIBLE.test("application/javascript.map"), true);
    assert.equal(COMPRESSIBLE.test("text/htmlx"), true);
});

// ── pickEncoding ────────────────────────────────────────

test("pickEncoding: 헤더가 없거나 비어 있으면 빈 문자열", () => {
    const cases = [undefined, {}, { headers: {} }, { headers: { "accept-encoding": "" } }, { headers: { "accept-encoding": null } }];
    for (const req of cases) {
        assert.equal(pickEncoding(req), "", `req=${JSON.stringify(req)}`);
    }
});

test("pickEncoding: 인코딩을 골라낸다(br 우선, gzip 차선, 나머지는 없음)", () => {
    const cases = [
        ["gzip", "gzip"],
        ["br", "br"],
        ["deflate, gzip", "gzip"],
        ["gzip, deflate, br", "br"],
        ["br, gzip", "br"],
        ["gzip, br", "br"],
        ["identity", ""],
        ["deflate", ""],
        ["zstd", ""],
        ["", ""],
        ["gzip,", "gzip"],
        ["*", ""],
        ["identity;q=0.5, gzip", "gzip"],
    ];
    for (const [header, expected] of cases) {
        assert.equal(pickEncoding(httpReq({ "accept-encoding": header })), expected, `accept-encoding=${header}`);
    }
});

test("pickEncoding: 단어 경계를 지켜 부분 문자열은 무시한다", () => {
    const cases = [
        ["xbr", ""],
        ["brotli", ""],
        ["notgzip", ""],
        ["brz", ""],
        ["GZIP", ""],
        ["BR", ""],
        ["gzip;q=0.8, br;q=0.1", "br"],
    ];
    for (const [header, expected] of cases) {
        assert.equal(pickEncoding(httpReq({ "accept-encoding": header })), expected, `accept-encoding=${header}`);
    }
});

test("pickEncoding: 헤더 이름은 소문자여야 하고, 비문자열 값은 문자열로 바꿔 본다", () => {
    assert.equal(pickEncoding(httpReq({ "Accept-Encoding": "br" })), "");
    assert.equal(pickEncoding(httpReq({ "accept-encoding": ["gzip", "br"] })), "br");
    assert.equal(pickEncoding(httpReq({ "accept-encoding": 42 })), "");
});

test("반례: pickEncoding은 q=0과 와일드카드를 무시하고 br을 최우선한다", () => {
    // RFC 9110대로라면 q=0은 "받지 않음"이고 *는 아무 인코딩이나 가능하다는 뜻이지만 구현은 무시한다.
    assert.equal(pickEncoding(httpReq({ "accept-encoding": "gzip;q=0" })), "gzip", "q=0인 gzip을 고른다");
    assert.equal(pickEncoding(httpReq({ "accept-encoding": "br;q=0" })), "br", "q=0인 br을 고른다");
    assert.equal(pickEncoding(httpReq({ "accept-encoding": "br;q=0.1, gzip;q=1.0" })), "br", "품질값과 무관하게 br");
    assert.equal(pickEncoding(httpReq({ "accept-encoding": "*" })), "", "와일드카드는 인코딩 없음으로 떨어진다");
});

// ── compress ────────────────────────────────────────────

test("compress: br은 brotli로, gzip은 gzip으로 왕복된다", () => {
    const input = Buffer.from("가나다라마바사".repeat(200), "utf8");
    const brotli = compress(input, "br");
    const gzip = compress(input, "gzip");
    assert.ok(brotli.length < input.length, `brotli 길이=${brotli.length}`);
    assert.ok(gzip.length < input.length, `gzip 길이=${gzip.length}`);
    assert.deepEqual(zlib.brotliDecompressSync(brotli), input);
    assert.deepEqual(zlib.gunzipSync(gzip), input);
});

test("compress: 빈 버퍼도 왕복된다", () => {
    assert.deepEqual(zlib.brotliDecompressSync(compress(Buffer.alloc(0), "br")), Buffer.alloc(0));
    assert.deepEqual(zlib.gunzipSync(compress(Buffer.alloc(0), "gzip")), Buffer.alloc(0));
});

test("반례: compress는 모르는 인코딩도 gzip으로 압축한다", () => {
    const input = Buffer.from("payload");
    for (const encoding of ["", "deflate", "identity", "zstd", undefined]) {
        const out = compress(input, encoding);
        assert.deepEqual(zlib.gunzipSync(out), input, `encoding=${encoding}은 gzip이어야 함`);
        assert.throws(() => zlib.brotliDecompressSync(out), undefined, `encoding=${encoding}: brotli가 아니어야 함`);
    }
});

test("characterization: compress의 매개변수는 gzip level 6, brotli quality 5 + size hint로 고정되어 있다", () => {
    const input = Buffer.from("tabyBot ".repeat(300));
    assert.deepEqual(compress(input, "gzip"), zlib.gzipSync(input, { level: 6 }));
    assert.deepEqual(compress(input, "deflate"), zlib.gzipSync(input, { level: 6 }));
    assert.deepEqual(
        compress(input, "br"),
        zlib.brotliCompressSync(input, {
            params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: input.length },
        }),
    );
});

test("compress: 시드 고정 난수 64KiB도 원본 그대로 복원된다", () => {
    const rng = mulberry32(2024);
    const input = Buffer.alloc(64 * 1024);
    for (let i = 0; i < input.length; i++) input[i] = Math.floor(rng() * 256);
    assert.deepEqual(zlib.brotliDecompressSync(compress(input, "br")), input);
    assert.deepEqual(zlib.gunzipSync(compress(input, "gzip")), input);
});

test("불변 조건: compress는 어떤 바이트열도 손실 없이 왕복한다", () => {
    for (const encoding of ["br", "gzip"]) {
        forAll(
            arrayGen(intGen(0, 255), { maxLen: 512 }),
            (bytes) => {
                const input = Buffer.from(bytes);
                const out = compress(input, encoding);
                const restored = encoding === "br" ? zlib.brotliDecompressSync(out) : zlib.gunzipSync(out);
                assert.deepEqual(restored, input, `encoding=${encoding}, len=${input.length}`);
                return true;
            },
            { seed: 11, label: `compress(${encoding}) 왕복` },
        );
    }
});

// ── etagMatches ─────────────────────────────────────────

test("etagMatches: 따옴표, 약한 검증자, 목록, 공백을 처리한다", () => {
    const cases = [
        ['"abc"', '"abc"', true],
        ["abc", "abc", true],
        ['"abc"', 'W/"abc"', true],
        ['"abc"', '"a", "abc"', true],
        ['"abc"', '"abc","def"', true],
        ['"abc"', '  "abc"  ', true],
        ['"abc"', '"ABC"', false],
        ['"abc"', '"abcd"', false],
        ['"abc"', '"def"', false],
        ['"abc"', "", false],
        ['"abc"', "*", false],
        ["*", "*", true],
    ];
    for (const [etag, header, expected] of cases) {
        const req = httpReq({ "if-none-match": header });
        assert.equal(etagMatches(req, etag), expected, `etag=${etag}, if-none-match=${JSON.stringify(header)}`);
    }
});

test("반례: etagMatches는 따옴표를 정규화하지 않는다", () => {
    assert.equal(etagMatches(httpReq({ "if-none-match": "abc" }), '"abc"'), false);
    assert.equal(etagMatches(httpReq({ "if-none-match": '"abc"' }), "abc"), false);
});

test("반례: etagMatches는 If-None-Match: * 를 지원하지 않는다", () => {
    // RFC 9110은 *를 "현재 표현이 있으면 일치"로 정의하지만 구현은 문자열 비교만 한다.
    assert.equal(etagMatches(httpReq({ "if-none-match": "*" }), '"v1"'), false);
});

test("반례: etagMatches는 인자로 받은 etag의 W/ 접두사를 떼지 않는다", () => {
    assert.equal(etagMatches(httpReq({ "if-none-match": 'W/"abc"' }), 'W/"abc"'), false);
    assert.equal(etagMatches(httpReq({ "if-none-match": '"abc"' }), 'W/"abc"'), false);
});

test("etagMatches: 소문자 w/는 약한 검증자로 보지 않는다", () => {
    assert.equal(etagMatches(httpReq({ "if-none-match": 'w/"abc"' }), '"abc"'), false);
});

test("etagMatches: 헤더가 없으면 거짓이고 비교도 하지 않는다", () => {
    assert.equal(etagMatches(undefined, '"abc"'), false);
    assert.equal(etagMatches({}, '"abc"'), false);
    assert.equal(etagMatches({ headers: {} }, '"abc"'), false);
    assert.equal(etagMatches({ headers: { "if-none-match": null } }, '"abc"'), false);
});

test("etagMatches: 배열 헤더도 쉼표로 이어 붙여 본다", () => {
    assert.equal(etagMatches(httpReq({ "if-none-match": ['"a"', '"b"'] }), '"b"'), true);
    assert.equal(etagMatches(httpReq({ "if-none-match": ['"a"', '"c"'] }), '"b"'), false);
});

test("불변 조건: 목록에 같은 태그가 있으면 참이다(W/ 접두사는 제외)", () => {
    const tagGen = {
        gen: (rng) => {
            const alphabet = ["a", "b", "0", '"', "W", "/", "-"];
            const len = 1 + Math.floor(rng() * 6);
            let out = "";
            for (let i = 0; i < len; i++) out += alphabet[Math.floor(rng() * alphabet.length)];
            return out;
        },
        shrink: (value) => (value.length > 1 ? [value.slice(0, -1), value.slice(0, Math.trunc(value.length / 2))] : []),
    };
    forAll(
        tagGen,
        (tag) => {
            const header = ['"other"', tag, '"tail"'].join(" , ");
            // W/ 접두사는 비교 전에 떼어내므로, W/로 시작하는 etag는 자기 자신과 일치하지 않는다.
            const expected = !tag.startsWith("W/");
            assert.equal(etagMatches(httpReq({ "if-none-match": header }), tag), expected, `tag=${JSON.stringify(tag)}`);
            return true;
        },
        { seed: 7, label: "etagMatches 목록 일치" },
    );
});

// ── sendJson ────────────────────────────────────────────

test("characterization: sendJson은 상태, JSON 헤더, 바이트 길이, 본문을 쓴다", () => {
    const res = fakeRes();
    sendJson(res, 200, { ok: true });
    assert.deepEqual(res.heads, [
        {
            status: 200,
            headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store",
                "Content-Length": 11,
            },
        },
    ]);
    assert.equal(res.ends.length, 1);
    assert.ok(Buffer.isBuffer(res.ends[0]));
    assert.deepEqual(res.ends[0], Buffer.from('{"ok":true}', "utf8"));
});

test("sendJson: Content-Length는 문자 수가 아니라 UTF-8 바이트 수다", () => {
    const res = fakeRes();
    sendJson(res, 200, { name: "안녕" });
    const json = '{"name":"안녕"}';
    assert.equal(Buffer.byteLength(json, "utf8"), 17);
    assert.equal([...json].length, 13, "문자 수는 13이다");
    assert.equal(onlyHeaders(res)["Content-Length"], 17);
    assert.deepEqual(res.ends[0], Buffer.from(json, "utf8"));
});

test("sendJson: 이모지(4바이트)도 바이트 수로 센다", () => {
    const res = fakeRes();
    sendJson(res, 200, { e: "😀" });
    const payload = res.ends[0];
    const text = payload.toString("utf8");
    assert.equal(text, '{"e":"😀"}');
    assert.equal(text.length, 10, "UTF-16 코드 단위는 10");
    assert.equal([...text].length, 9, "코드 포인트는 9");
    assert.equal(payload.length, 12, "UTF-8 바이트는 12");
    assert.equal(onlyHeaders(res)["Content-Length"], 12);
});

test("sendJson: 제어문자는 JSON 이스케이프된 형태로 나간다", () => {
    const res = fakeRes();
    sendJson(res, 200, { s: "a\nb\tc" });
    assert.deepEqual(res.ends[0], Buffer.from('{"s":"a\\nb\\tc"}', "utf8"));
    assert.equal(onlyHeaders(res)["Content-Length"], 15);
});

test("sendJson: 상태 코드를 그대로 넘기고 JSON 스칼라도 직렬화한다", () => {
    const cases = [
        [201, null, "null"],
        [404, "missing", '"missing"'],
        [500, 42, "42"],
        [200, [1, 2], "[1,2]"],
        [200, false, "false"],
        [200, Number.NaN, "null"],
        [200, Number.POSITIVE_INFINITY, "null"],
    ];
    for (const [status, body, expected] of cases) {
        const res = fakeRes();
        sendJson(res, status, body);
        assert.equal(res.heads[0].status, status, `status=${status}`);
        assert.equal(res.ends[0].toString("utf8"), expected, `body=${String(body)}`);
        assert.equal(onlyHeaders(res)["Content-Length"], Buffer.byteLength(expected, "utf8"));
    }
});

test("반례: sendJson은 본문이 undefined이거나 직렬화할 수 없으면 TypeError를 던지고 아무것도 쓰지 않는다", () => {
    for (const body of [undefined, () => 1, { big: 1n }]) {
        const res = fakeRes();
        assert.throws(() => sendJson(res, 200, body), TypeError);
        assert.deepEqual(res.heads, [], `body=${String(body)}`);
        assert.deepEqual(res.ends, [], `body=${String(body)}`);
    }
});

test("sendJson: 순환 참조는 TypeError로 거부된다", () => {
    const body = {};
    body.self = body;
    const res = fakeRes();
    assert.throws(() => sendJson(res, 200, body), TypeError);
    assert.deepEqual(res.heads, []);
});

test("sendJson: 임계값 1023바이트는 압축하지 않고 1024바이트는 압축한다", () => {
    const below = { s: "a".repeat(1015) };
    const at = { s: "a".repeat(1016) };
    assert.equal(Buffer.byteLength(JSON.stringify(below)), 1023);
    assert.equal(Buffer.byteLength(JSON.stringify(at)), 1024);

    const resBelow = fakeRes();
    sendJson(resBelow, 200, below, httpReq({ "accept-encoding": "br" }));
    assert.deepEqual(onlyHeaders(resBelow), {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Length": 1023,
    });
    assert.deepEqual(resBelow.ends[0], Buffer.from(JSON.stringify(below), "utf8"));

    const resAt = fakeRes();
    sendJson(resAt, 200, at, httpReq({ "accept-encoding": "br" }));
    assert.equal(onlyHeaders(resAt)["Content-Encoding"], "br");
});

test("sendJson: br로 압축하면 헤더와 본문이 함께 바뀐다", () => {
    const body = { s: "a".repeat(1016) };
    const json = JSON.stringify(body);
    const res = fakeRes();
    sendJson(res, 200, body, httpReq({ "accept-encoding": "gzip, br" }));
    const headers = onlyHeaders(res);
    assert.deepEqual(Object.keys(headers).sort(), ["Cache-Control", "Content-Encoding", "Content-Length", "Content-Type", "Vary"]);
    assert.equal(headers["Content-Encoding"], "br");
    assert.equal(headers.Vary, "Accept-Encoding");
    assert.equal(headers["Content-Type"], "application/json; charset=utf-8");
    assert.equal(headers["Cache-Control"], "no-store");
    assert.equal(headers["Content-Length"], res.ends[0].length);
    assert.notEqual(headers["Content-Length"], Buffer.byteLength(json), "압축된 길이는 원본 바이트 수와 달라야 한다");
    assert.deepEqual(zlib.brotliDecompressSync(res.ends[0]), Buffer.from(json, "utf8"));
});

test("sendJson: gzip으로 압축하고 원본으로 복원된다", () => {
    const body = { s: "b".repeat(4000) };
    const json = JSON.stringify(body);
    const res = fakeRes();
    sendJson(res, 200, body, httpReq({ "accept-encoding": "gzip" }));
    const headers = onlyHeaders(res);
    assert.equal(headers["Content-Encoding"], "gzip");
    assert.equal(headers.Vary, "Accept-Encoding");
    assert.equal(headers["Content-Length"], res.ends[0].length);
    assert.deepEqual(zlib.gunzipSync(res.ends[0]), Buffer.from(json, "utf8"));
});

test("sendJson: 큰 본문이라도 인코딩을 고를 수 없으면 압축하지 않는다", () => {
    const body = { s: "c".repeat(5000) };
    const cases = [null, httpReq({}), httpReq({ "accept-encoding": "deflate" }), httpReq({ "accept-encoding": "*" })];
    for (const req of cases) {
        const res = fakeRes();
        sendJson(res, 200, body, req);
        assert.deepEqual(Object.keys(onlyHeaders(res)).sort(), ["Cache-Control", "Content-Length", "Content-Type"], `req=${JSON.stringify(req)}`);
        assert.deepEqual(res.ends[0], Buffer.from(JSON.stringify(body), "utf8"), `req=${JSON.stringify(req)}`);
    }
});

test("반례: sendJson은 HEAD에서도 본문을 쓴다", () => {
    // 라우터는 정적 파일에만 headOnly를 씌우고, JSON 응답에는 HEAD 처리가 없다.
    const res = fakeRes();
    sendJson(res, 200, { ok: true }, httpReq({}, "HEAD"));
    assert.equal(onlyHeaders(res)["Content-Length"], 11);
    assert.deepEqual(res.ends[0], Buffer.from('{"ok":true}', "utf8"));
});

test("반례: sendJson은 204와 304에도 본문을 쓴다", () => {
    for (const status of [204, 304]) {
        const res = fakeRes();
        sendJson(res, status, { ok: true });
        assert.equal(res.heads[0].status, status);
        assert.equal(onlyHeaders(res)["Content-Length"], 11, `status=${status}`);
        assert.deepEqual(res.ends[0], Buffer.from('{"ok":true}', "utf8"), `status=${status}`);
    }
});

// ── readRawBody ─────────────────────────────────────────

test("readRawBody: 선언된 content-length가 한도보다 크면 본문을 읽기 전에 거부한다", async () => {
    let readStarted = false;
    const source = function* () {
        readStarted = true;
        yield Buffer.from("x");
    };
    const req = fakeRequest(source(), { "content-length": "6" });
    await assert.rejects(readRawBody(req, 5), (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, "payload too large");
        assert.equal(err.code, undefined);
        return true;
    });
    assert.equal(readStarted, false, "본문을 읽으면 안 된다");
});

test("readRawBody: 경계값 limit-1, limit은 통과하고 limit+1은 거부한다", async () => {
    for (const [size, shouldPass] of [
        [3, true],
        [4, true],
        [5, false],
    ]) {
        const body = Buffer.from("a".repeat(size));
        const req = fakeRequest([body], { "content-length": String(size) });
        if (shouldPass) {
            const out = await readRawBody(req, 4);
            assert.deepEqual(out, body, `size=${size}`);
        } else {
            await assert.rejects(readRawBody(req, 4), { message: "payload too large" }, `size=${size}`);
        }
    }
});

test("readRawBody: 청크를 합쳐 크기를 세고, 여러 청크의 합이 한도를 넘으면 거부한다", async () => {
    const ok = await readRawBody(fakeRequest([Buffer.from("ab"), Buffer.alloc(0), Buffer.from("cd")], { "content-length": "4" }), 4);
    assert.deepEqual(ok, Buffer.from("abcd"));

    await assert.rejects(readRawBody(fakeRequest([Buffer.from("ab"), Buffer.from("cd")], {}), 3), {
        message: "payload too large",
    });
});

test("readRawBody: 선언된 content-length가 실제 본문보다 커도 거부한다", async () => {
    const req = fakeRequest([Buffer.from("abc")], { "content-length": "500" });
    await assert.rejects(readRawBody(req, 4), { message: "payload too large" });
});

test("readRawBody: 숫자 아닌 content-length는 무시하고 실제 크기로 판단한다", async () => {
    const out = await readRawBody(fakeRequest([Buffer.from("abc")], { "content-length": "abc" }), 3);
    assert.deepEqual(out, Buffer.from("abc"));
    await assert.rejects(readRawBody(fakeRequest([Buffer.from("abcd")], { "content-length": "" }), 3), {
        message: "payload too large",
    });
});

test("readRawBody: headers가 아예 없어도 동작한다", async () => {
    const req = Readable.from([Buffer.from("hi")]);
    assert.deepEqual(await readRawBody(req, 2), Buffer.from("hi"));
});

test("readRawBody: 크기는 문자 수가 아니라 바이트 수로 센다", async () => {
    const korean = Buffer.from("가", "utf8");
    assert.equal(korean.length, 3);
    assert.deepEqual(await readRawBody(fakeRequest([korean], {}), 3), korean);
    await assert.rejects(readRawBody(fakeRequest([korean], {}), 2), { message: "payload too large" });
});

test("readRawBody: 빈 본문은 길이 0 버퍼, 한도 0도 허용한다", async () => {
    assert.deepEqual(await readRawBody(fakeRequest([], {}), 0), Buffer.alloc(0));
    assert.deepEqual(await readRawBody(fakeRequest([Buffer.alloc(0)], { "content-length": "0" }), 0), Buffer.alloc(0));
});

// ── readJsonBody ────────────────────────────────────────

test("readJsonBody: 빈 본문과 공백만 있는 본문은 빈 객체", async () => {
    for (const chunks of [[], [Buffer.from("   \n\t ")]]) {
        const out = await readJsonBody(fakeRequest(chunks, {}), 100);
        assert.deepEqual(out, {}, `chunks=${chunks.length}`);
    }
});

test("readJsonBody: JSON 값을 그대로 돌려주고 앞뒤 공백을 잘라낸다", async () => {
    const cases = [
        ['{"a":1}', { a: 1 }],
        ['  {"a":1}\n\t', { a: 1 }],
        ["[1,2,3]", [1, 2, 3]],
        ["null", null],
        ["0", 0],
        ["false", false],
        ['"text"', "text"],
        ['{"이름":"김 철수"}', { 이름: "김 철수" }],
    ];
    for (const [text, expected] of cases) {
        const out = await readJsonBody(fakeRequest([Buffer.from(text, "utf8")], {}), 1024);
        assert.deepEqual(out, expected, `입력=${JSON.stringify(text)}`);
    }
});

test("readJsonBody: BOM은 trim이 지워 주므로 파싱된다", async () => {
    const out = await readJsonBody(fakeRequest([Buffer.from('\uFEFF{"a":1}', "utf8")], {}), 100);
    assert.deepEqual(out, { a: 1 });
});

test("readJsonBody: 잘못된 JSON은 BAD_JSON 코드를 붙인 SyntaxError로 던진다", async () => {
    for (const bad of ["{", "{'a':1}", '{"a":}']) {
        await assert.rejects(readJsonBody(fakeRequest([Buffer.from(bad)], {}), 1024), (err) => {
            assert.ok(err instanceof SyntaxError, `입력=${bad}: SyntaxError여야 함`);
            assert.equal(err.code, "BAD_JSON", `입력=${bad}`);
            assert.match(err.message, /JSON/, `입력=${bad}`);
            return true;
        });
    }
});

test("readJsonBody: 한도 초과 오류는 그대로 전파되고 BAD_JSON 코드가 붙지 않는다", async () => {
    await assert.rejects(readJsonBody(fakeRequest([Buffer.from('{"a":1}')], {}), 4), (err) => {
        assert.equal(err.message, "payload too large");
        assert.equal(err.code, undefined);
        return true;
    });
});

test("readJsonBody: 기본 한도는 20MiB이고 경계에서 갈린다", async () => {
    const limit = 20 * 1024 * 1024;
    assert.equal(limit, 20971520);

    const over = fakeRequest([], { "content-length": String(limit + 1) });
    await assert.rejects(readJsonBody(over), { message: "payload too large" });

    const at = fakeRequest([], { "content-length": String(limit) });
    assert.deepEqual(await readJsonBody(at), {});
});

test("readJsonBody: 한도 경계는 readRawBody와 같다", async () => {
    const json = '{"a":1}'; // 7바이트
    assert.equal(Buffer.byteLength(json), 7);
    assert.deepEqual(await readJsonBody(fakeRequest([Buffer.from(json)], {}), 7), { a: 1 });
    await assert.rejects(readJsonBody(fakeRequest([Buffer.from(json)], {}), 6), { message: "payload too large" });
});

// ── createSse ───────────────────────────────────────────

function fakeSseReq() {
    const req = new EventEmitter();
    const socket = {
        keepAlive: [],
        timeouts: [],
        setKeepAlive(value) {
            socket.keepAlive.push(value);
        },
        setTimeout(value) {
            socket.timeouts.push(value);
        },
    };
    req.socket = socket;
    return req;
}

function useFakeInterval(t) {
    t.mock.timers.enable({ apis: ["setInterval"] });
}

test("openSse: SSE 헤더, 소켓 설정, hello 프레임을 쓴다", (t) => {
    useFakeInterval(t);
    const sse = createSse();
    sse.setSeqNow(() => 7);
    const req = fakeSseReq();
    const res = fakeRes();
    const close = sse.openSse(req, res, "tok");

    assert.deepEqual(res.heads, [
        {
            status: 200,
            headers: {
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-store",
                Connection: "keep-alive",
                "X-Accel-Buffering": "no",
            },
        },
    ]);
    assert.deepEqual(req.socket.keepAlive, [true]);
    assert.deepEqual(req.socket.timeouts, [0]);
    assert.deepEqual(res.writes, ['data: {"type":"hello","seq":7}\n\n']);
    assert.equal(typeof close, "function");
    close();
});

test("openSse: setSeqNow가 없거나 함수가 아니면 seq는 0", (t) => {
    useFakeInterval(t);
    const sse = createSse();

    const first = fakeRes();
    const closeFirst = sse.openSse(fakeSseReq(), first, null);
    assert.deepEqual(first.writes, ['data: {"type":"hello","seq":0}\n\n']);

    sse.setSeqNow(() => 5);
    const second = fakeRes();
    const closeSecond = sse.openSse(fakeSseReq(), second, null);
    assert.deepEqual(second.writes, ['data: {"type":"hello","seq":5}\n\n']);

    sse.setSeqNow(42);
    const third = fakeRes();
    const closeThird = sse.openSse(fakeSseReq(), third, null);
    assert.deepEqual(third.writes, ['data: {"type":"hello","seq":0}\n\n'], "함수가 아닌 값은 0으로 초기화한다");

    closeFirst();
    closeSecond();
    closeThird();
});

test("openSse: 연결마다 seqNow를 새로 부른다", (t) => {
    useFakeInterval(t);
    const sse = createSse();
    let seq = 0;
    sse.setSeqNow(() => ++seq);
    const first = fakeRes();
    const second = fakeRes();
    const closeFirst = sse.openSse(fakeSseReq(), first, "a");
    const closeSecond = sse.openSse(fakeSseReq(), second, "b");
    assert.deepEqual(first.writes, ['data: {"type":"hello","seq":1}\n\n']);
    assert.deepEqual(second.writes, ['data: {"type":"hello","seq":2}\n\n']);
    closeFirst();
    closeSecond();
});

test("openSse: 구독자에게 이벤트를 그대로 data 프레임으로 보낸다", (t) => {
    useFakeInterval(t);
    const sse = createSse();
    const listeners = [];
    sse.setSseSubscribe((callback) => {
        listeners.push(callback);
        return () => listeners.splice(listeners.indexOf(callback), 1);
    });
    const res = fakeRes();
    sse.openSse(fakeSseReq(), res, "tok");
    assert.equal(listeners.length, 1);

    listeners[0]('{"type":"message","text":"hi"}');
    assert.deepEqual(res.writes.at(-1), 'data: {"type":"message","text":"hi"}\n\n');

    listeners[0]("a\nb");
    assert.deepEqual(res.writes.at(-1), "data: a\nb\n\n", "여러 줄 페이로드는 쪼개지 않고 그대로 붙인다");
});

test("openSse: close는 구독을 해제하고 연결을 정리하며, 두 번 불러도 한 번만 끝낸다", (t) => {
    useFakeInterval(t);
    const sse = createSse();
    const listeners = [];
    sse.setSseSubscribe((callback) => {
        listeners.push(callback);
        return () => listeners.splice(listeners.indexOf(callback), 1);
    });
    const res = fakeRes();
    const close = sse.openSse(fakeSseReq(), res, "tok");

    close();
    assert.equal(listeners.length, 0);
    assert.deepEqual(res.ends, [undefined], "end()는 인자 없이 한 번만");
    close();
    close();
    assert.equal(res.ends.length, 1);
    assert.equal(listeners.length, 0);
});

test("openSse: 응답 close 이벤트가 정리를 촉발한다", (t) => {
    useFakeInterval(t);
    const sse = createSse();
    const listeners = [];
    sse.setSseSubscribe((callback) => {
        listeners.push(callback);
        return () => listeners.splice(listeners.indexOf(callback), 1);
    });
    const res = fakeRes();
    sse.openSse(fakeSseReq(), res, "tok");
    res.emit("close");
    assert.deepEqual(res.ends, [undefined]);
    assert.equal(listeners.length, 0);
    res.emit("close");
    assert.equal(res.ends.length, 1, "두 번째 close는 무시한다");
});

test("openSse: 요청 close 이벤트도 정리를 촉발한다", (t) => {
    useFakeInterval(t);
    const sse = createSse();
    const req = fakeSseReq();
    const res = fakeRes();
    sse.openSse(req, res, "tok");
    req.emit("close");
    assert.deepEqual(res.ends, [undefined]);
});

test("openSse: 이미 destroyed인 응답은 end를 부르지 않지만 구독은 해제한다", (t) => {
    useFakeInterval(t);
    const sse = createSse();
    const listeners = [];
    sse.setSseSubscribe((callback) => {
        listeners.push(callback);
        return () => listeners.splice(listeners.indexOf(callback), 1);
    });
    const res = fakeRes();
    const close = sse.openSse(fakeSseReq(), res, "tok");
    res.destroyed = true;
    close();
    assert.deepEqual(res.ends, []);
    assert.equal(listeners.length, 0);
    t.mock.timers.tick(15_000);
    assert.equal(res.writes.length, 1, "heartbeat도 멈춘다");
});

test("openSse: 오류 이벤트는 삼키고 연결을 닫지 않는다", (t) => {
    useFakeInterval(t);
    const sse = createSse();
    const req = fakeSseReq();
    const res = fakeRes();
    sse.openSse(req, res, "tok");
    assert.equal(res.emit("error", new Error("boom")), true, "res error 리스너가 있어야 한다");
    assert.equal(req.emit("error", new Error("boom")), true, "req error 리스너가 있어야 한다");
    assert.deepEqual(res.ends, []);
});

test("openSse: 15초마다 ping을 쓰고 close 뒤에는 쓰지 않는다", (t) => {
    useFakeInterval(t);
    const sse = createSse();
    const res = fakeRes();
    const close = sse.openSse(fakeSseReq(), res, "tok");

    t.mock.timers.tick(14_999);
    assert.equal(res.writes.length, 1, "아직 hello 하나뿐이다");
    t.mock.timers.tick(1);
    assert.deepEqual(res.writes, ['data: {"type":"hello","seq":0}\n\n', 'data: {"type":"ping"}\n\n']);
    t.mock.timers.tick(15_000);
    assert.equal(res.writes.length, 3);
    assert.deepEqual(res.writes.at(-1), 'data: {"type":"ping"}\n\n');

    close();
    t.mock.timers.tick(60_000);
    assert.equal(res.writes.length, 3, "close 뒤에는 ping이 없어야 한다");
});

test("openSse: destroyed 상태면 ping을 건너뛴다", (t) => {
    useFakeInterval(t);
    const sse = createSse();
    const res = fakeRes();
    sse.openSse(fakeSseReq(), res, "tok");
    res.destroyed = true;
    t.mock.timers.tick(15_000);
    assert.deepEqual(res.writes, ['data: {"type":"hello","seq":0}\n\n']);
});

test("openSse: 구독 함수가 없어도 열고 닫을 수 있다", (t) => {
    useFakeInterval(t);
    const sse = createSse();
    const res = fakeRes();
    const close = sse.openSse(fakeSseReq(), res, "tok");
    assert.equal(res.writes.length, 1);
    close();
    assert.deepEqual(res.ends, [undefined]);
});

test("closeWhere: 조건에 맞는 연결만 닫는다", (t) => {
    useFakeInterval(t);
    const sse = createSse();
    const byToken = new Map();
    for (const token of ["a", "b", null]) {
        const res = fakeRes();
        byToken.set(token, res);
        sse.openSse(fakeSseReq(), res, token);
    }

    sse.closeWhere((token) => token === "a");
    assert.deepEqual(
        [...byToken].map(([token, res]) => [token, res.ends.length]),
        [
            ["a", 1],
            ["b", 0],
            [null, 0],
        ],
    );

    sse.closeWhere((token) => !token);
    assert.deepEqual(
        [...byToken].map(([token, res]) => [token, res.ends.length]),
        [
            ["a", 1],
            ["b", 0],
            [null, 1],
        ],
    );

    sse.closeWhere(() => false);
    assert.deepEqual(
        [...byToken].map(([token, res]) => [token, res.ends.length]),
        [
            ["a", 1],
            ["b", 0],
            [null, 1],
        ],
    );
});

test("closeWhere: 모든 연결을 닫아도 집합을 순회하다 빠뜨리지 않는다", (t) => {
    useFakeInterval(t);
    const sse = createSse();
    const responses = [];
    const closes = [];
    for (let i = 0; i < 5; i++) {
        const res = fakeRes();
        responses.push(res);
        closes.push(sse.openSse(fakeSseReq(), res, `t${i}`));
    }
    sse.closeWhere(() => true);
    assert.deepEqual(
        responses.map((res) => res.ends.length),
        [1, 1, 1, 1, 1],
    );
    // 반환받은 close를 직접 불러도 멱등이라 두 번 끝나지 않는다
    for (const close of closes) close();
    assert.deepEqual(
        responses.map((res) => res.ends.length),
        [1, 1, 1, 1, 1],
    );
    // 두 번째 호출은 이미 닫힌 연결을 다시 끝내지 않는다
    sse.closeWhere(() => true);
    assert.deepEqual(
        responses.map((res) => res.ends.length),
        [1, 1, 1, 1, 1],
    );
});
