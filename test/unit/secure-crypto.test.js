import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SOURCE = fs.readFileSync(path.join(ROOT, "codes/public/assets/js/secure-crypto.js"), "utf8");

function load() {
    const sandbox = {
        crypto: globalThis.crypto,
        TextEncoder,
        TextDecoder,
        btoa,
        atob,
    };
    vm.createContext(sandbox);
    vm.runInContext(SOURCE, sandbox);
    return sandbox.TabySecureCrypto;
}

const C = load();
const bytes = (hex) => Uint8Array.from(Buffer.from(hex, "hex"));
const hex = (value) => Buffer.from(value).toString("hex");

test("SHA-256: 표준 시험 벡터", () => {
    assert.equal(C.sha256Hex(C.utf8Encode("")), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    assert.equal(C.sha256Hex(C.utf8Encode("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    assert.equal(
        C.sha256Hex(C.utf8Encode("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")),
        "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
});

test("HMAC-SHA256: RFC 4231 시험 벡터", () => {
    assert.equal(
        hex(C.hmacSha256(C.utf8Encode("Jefe"), C.utf8Encode("what do ya want for nothing?"))),
        "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    );
    assert.equal(
        hex(C.hmacSha256(bytes("0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b"), C.utf8Encode("Hi There"))),
        "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
    );
});

test("PBKDF2-HMAC-SHA256: RFC 7914 시험 벡터", async () => {
    const salt = C.utf8Encode("salt");
    const password = C.utf8Encode("password");
    assert.equal(hex(C.pbkdf2Sha256(password, salt, 1, 32)), "120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b");
    assert.equal(hex(C.pbkdf2Sha256(password, salt, 2, 32)), "ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43");
    assert.equal(hex(C.pbkdf2Sha256(password, salt, 4096, 32)), "c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a");
    assert.equal(
        hex(C.pbkdf2Sha256(password, salt, 1, 64)),
        "120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b4dbf3a2f3dad3377264bb7b8e8330d4efc7451418617dabef683735361cdc18c",
    );
    assert.equal(hex(await C.deriveKey("password", "c2FsdA", 4096)), "c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a");
    assert.equal(hex(await C.deriveKey("password", salt, 4096)), "c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a");
});

test("XChaCha20-Poly1305: 라운드트립과 변조 거절", () => {
    const key = C.randomBytes(32);
    const aad = C.utf8Encode("domain");
    const plain = C.utf8Encode("사용자 데이터 secret");
    const sealed = C.seal(key, plain, aad);
    assert.equal(sealed.length, plain.length + C.NONCE_BYTES + C.TAG_BYTES);
    assert.deepEqual([...C.open(key, sealed, aad)], [...plain]);

    const badTag = sealed.slice();
    badTag[badTag.length - 1] ^= 1;
    assert.throws(() => C.open(key, badTag, aad), /authentication failed/);

    const badBody = sealed.slice();
    badBody[C.NONCE_BYTES] ^= 1;
    assert.throws(() => C.open(key, badBody, aad), /authentication failed/);

    assert.throws(() => C.open(key, sealed, C.utf8Encode("other")), /authentication failed/);
    assert.throws(() => C.open(C.randomBytes(32), sealed, aad), /authentication failed/);
    assert.throws(() => C.open(key, new Uint8Array(10), aad), /invalid ciphertext/);
});

test("XChaCha20-Poly1305: 고정 논스 교차 구현 시험 벡터", () => {
    const nonce = Uint8Array.from({ length: 24 }, (_, i) => i);
    const sandbox = {
        crypto: {
            getRandomValues(arr) {
                arr.set(nonce.subarray(0, arr.length));
                return arr;
            },
        },
        TextEncoder,
        TextDecoder,
        btoa,
        atob,
    };
    vm.createContext(sandbox);
    vm.runInContext(SOURCE, sandbox);
    const key = Uint8Array.from({ length: 32 }, (_, i) => i);
    const sealed = sandbox.TabySecureCrypto.seal(
        key,
        sandbox.TabySecureCrypto.utf8Encode("hello world XChaCha"),
        sandbox.TabySecureCrypto.utf8Encode("domain"),
    );
    assert.equal(
        hex(sealed),
        "000102030405060708090a0b0c0d0e0f1011121314151617f6a76313fff2fac1412842ee9311c089082f49713603191b4d42c38cef26fd6eb416b0",
    );
});

test("XChaCha20-Poly1305: 같은 값도 매번 다른 암호문이 된다", () => {
    const key = C.randomBytes(32);
    const a = C.seal(key, C.utf8Encode("same"));
    const b = C.seal(key, C.utf8Encode("same"));
    assert.notDeepEqual([...a], [...b]);
    assert.equal(C.utf8Decode(C.open(key, a)), "same");
    assert.equal(C.utf8Decode(C.open(key, b)), "same");
});

test("base64url: URL 안전 알파벳과 패딩 없음", () => {
    const raw = Uint8Array.from([0, 251, 255, 1, 2, 3]);
    const encoded = C.b64urlEncode(raw);
    assert.equal(/^[A-Za-z0-9_-]+$/.test(encoded), true);
    assert.equal(encoded.includes("="), false);
    assert.deepEqual([...C.b64urlDecode(encoded)], [...raw]);
    assert.deepEqual([...C.b64urlDecode(C.b64urlEncode(C.utf8Encode("가나다 마바사")))], [...C.utf8Encode("가나다 마바사")]);
});

test("randomBytes: 65536바이트 경계를 넘겨도 모두 채운다", () => {
    const out = C.randomBytes(65537);
    assert.equal(out.length, 65537);
    assert.ok(out.some((b) => b !== 0));
    assert.equal(C.randomBytes(0).length, 0);
});

test("randomBytes: getRandomValues가 없으면 실패한다", () => {
    const sandbox = { TextEncoder, TextDecoder, btoa, atob, crypto: {} };
    vm.createContext(sandbox);
    vm.runInContext(SOURCE, sandbox);
    assert.throws(() => sandbox.TabySecureCrypto.randomBytes(4), /secure random source unavailable/);
});
