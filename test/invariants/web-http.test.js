import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { CODES_DIR, USER_DIR } from "../../codes/lib/paths.js";
import { assertWritable } from "../../codes/lib/web/computer/files-base.js";
import { createAuthGate } from "../../codes/lib/web/http/auth.js";
import { createStaticServer } from "../../codes/lib/web/http/static.js";
import { sendJson } from "../../codes/lib/web/http/response.js";
import { makeTempDir, writeFile } from "../helpers/fs-fixture.js";

function fakeRes() {
    const res = {
        status: null,
        headers: null,
        chunks: [],
        writeHead(status, headers) {
            res.status = status;
            res.headers = { ...headers };
        },
        write() {
            return true;
        },
        end(chunk) {
            if (chunk !== undefined) res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        },
    };
    return res;
}

test("불변 조건: 인증이 켜지면 /api 아래 요청은 공개 경로가 아닌 이상 토큰이 필요하다", () => {
    const gate = createAuthGate({
        enabled: () => true,
        verify: (token) => token === "good",
    });
    const urlOf = (pathname) => new URL(`http://localhost${pathname}`);
    const reqOf = (method, headers = {}) => ({ method, headers });

    for (const pathname of ["/api", "/api/", "/api/events", "/api/foo/bar", "/api/foo/bar?x=1"]) {
        const url = urlOf(pathname);
        for (const method of ["GET", "HEAD", "POST", "PUT", "DELETE"]) {
            assert.equal(gate(url, reqOf(method)), false, `토큰 없이 ${method} ${pathname}`);
            assert.equal(gate(url, reqOf(method, { authorization: "Bearer bad" })), false, `잘못된 토큰 ${method} ${pathname}`);
            assert.equal(gate(url, reqOf(method, { authorization: "Bearer good" })), true, `맞는 토큰 ${method} ${pathname}`);
        }
        assert.equal(gate(url, reqOf("GET", { "x-tabybot-token": "good" })), true, `헤더 토큰 GET ${pathname}`);
    }
    for (const pathname of ["/apix", "/assets/app.js", "/"]) {
        assert.equal(gate(urlOf(pathname), reqOf("GET")), true, `API 밖 GET ${pathname}`);
    }
});

test("불변 조건: 쓰기 요청은 URL 쿼리의 토큰을 인정하지 않는다", () => {
    const gate = createAuthGate({
        enabled: () => true,
        verify: (token) => token === "good",
    });
    const url = new URL("http://localhost/api/settings?token=good");
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        assert.equal(gate(url, { method, headers: {} }), false, `${method} 쿼리 토큰`);
    }
    assert.equal(gate(url, { method: "GET", headers: {} }), true, "GET 쿼리 토큰");
});

test("불변 조건: 정적 서버는 publicDir 밖의 파일을 제공하지 않는다", (t) => {
    const dir = makeTempDir(t, "taby-static-");
    const publicDir = path.join(dir, "public");
    writeFile(dir, "secret.txt", "TOP-SECRET");
    writeFile(dir, "public/ok.txt", "ok");
    const serve = createStaticServer({ publicDir });
    const cases = [
        ["/ok.txt", 200, "ok"],
        ["/%2e%2e/secret.txt", null, null],
        ["/..%2fsecret.txt", null, null],
        ["/foo/assets/%2e%2e/%2e%2e/secret.txt", null, null],
        ["/assets/%2e%2e/%2e%2e/secret.txt", null, null],
        ["/foo/assets/../../secret.txt", null, null],
        ["/%252e%252e/secret.txt", null, null],
    ];
    for (const [urlPath, expectedStatus, expectedBody] of cases) {
        const res = fakeRes();
        serve({ method: "GET", headers: {} }, res, new URL(urlPath, "http://localhost"));
        if (expectedStatus === null) assert.ok([403, 404].includes(res.status), `${urlPath}: ${res.status}`);
        else assert.equal(res.status, expectedStatus, urlPath);
        const body = Buffer.concat(res.chunks).toString("utf8");
        assert.equal(body.includes("TOP-SECRET"), false, `${urlPath} 본문에 비밀 파일이 있다`);
        if (expectedBody !== null) assert.equal(body, expectedBody, urlPath);
    }
});

test("불변 조건: HEAD와 본문 없는 상태 코드 응답은 본문을 보내지 않는다", () => {
    for (const status of [204, 304]) {
        const res = fakeRes();
        sendJson(res, status, { ok: true });
        assert.equal(res.status, status);
        assert.equal(res.chunks.length, 0, `status=${status}`);
        assert.equal(res.headers["Content-Length"], undefined, `status=${status}`);
    }
    const head = fakeRes();
    sendJson(head, 200, { ok: true }, { method: "HEAD", headers: {} });
    assert.equal(head.status, 200);
    assert.equal(head.chunks.length, 0);
    assert.equal(head.headers["Content-Length"], 11);
});

test("불변 조건: 심볼릭 링크를 지나 보호 경로에 쓰지 않는다", (t) => {
    const dir = makeTempDir(t, "taby-link-");
    const link = path.join(dir, "codes-link");
    fs.symlinkSync(CODES_DIR, link);
    assert.throws(() => assertWritable(path.join(link, "index.js")), { code: "OP_PROTECTED_PATH" });
    assert.throws(() => assertWritable(link), { code: "OP_PROTECTED_PATH" });
    assert.throws(() => assertWritable(path.join(USER_DIR, "..", "codes", "index.js")), { code: "OP_PROTECTED_PATH" });
});
