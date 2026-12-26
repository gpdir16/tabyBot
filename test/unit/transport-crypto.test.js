import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { ml_kem1024 } from "@noble/post-quantum/ml-kem.js";
import { createHandshake, getSession, openFrame, sealFrame, TRANSPORT_LABEL, TRANSPORT_VERSION } from "../../codes/lib/web/transport-crypto.js";

const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");

function b64u(buf) {
    return Buffer.from(buf).toString("base64url");
}

function clientKeys(reply) {
    const serverPkX = Buffer.from(reply.pkX, "base64url");
    const ctM = Buffer.from(reply.ctM, "base64url");
    const serverPub = crypto.createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, serverPkX]), format: "der", type: "spki" });
    return { serverPkX, ctM, serverPub };
}

function deriveClientSide({ clientPrivX, clientPkX, clientPkM, clientSecretM, reply }) {
    const { serverPkX, ctM, serverPub } = clientKeys(reply);
    const ssX = crypto.diffieHellman({ privateKey: clientPrivX, publicKey: serverPub });
    const ssM = Buffer.from(ml_kem1024.decapsulate(ctM, clientSecretM));
    const transcript = crypto
        .createHash("sha512")
        .update(Buffer.from(TRANSPORT_LABEL, "ascii"))
        .update(clientPkX)
        .update(clientPkM)
        .update(serverPkX)
        .update(ctM)
        .digest();
    const okm = Buffer.from(crypto.hkdfSync("sha512", Buffer.concat([ssM, ssX]), transcript, Buffer.from(`${TRANSPORT_LABEL}-keys`, "ascii"), 64));
    return { c2sKey: okm.subarray(0, 32), s2cKey: okm.subarray(32, 64), sid: reply.sid };
}

function sealManual(key, sid, dir, counter, plaintext) {
    const nonce = Buffer.alloc(12);
    nonce.writeBigUInt64BE(BigInt(counter), 4);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.concat([Buffer.from(TRANSPORT_LABEL, "ascii"), Buffer.from(dir, "ascii"), Buffer.from(sid, "ascii")]));
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([nonce, body, cipher.getAuthTag()]);
}

function openManual(key, sid, dir, frame) {
    const nonce = frame.subarray(0, 12);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce);
    decipher.setAAD(Buffer.concat([Buffer.from(TRANSPORT_LABEL, "ascii"), Buffer.from(dir, "ascii"), Buffer.from(sid, "ascii")]));
    decipher.setAuthTag(frame.subarray(frame.length - 16));
    return Buffer.concat([decipher.update(frame.subarray(12, frame.length - 16)), decipher.final()]);
}

function setup() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
    const der = publicKey.export({ format: "der", type: "spki" });
    const clientPkX = Buffer.from(der.subarray(der.length - 32));
    const clientKem = ml_kem1024.keygen();
    const reply = createHandshake({ v: TRANSPORT_VERSION, pkX: b64u(clientPkX), pkM: b64u(clientKem.publicKey) });
    const keys = deriveClientSide({
        clientPrivX: privateKey,
        clientPkX,
        clientPkM: Buffer.from(clientKem.publicKey),
        clientSecretM: clientKem.secretKey,
        reply,
    });
    return { reply, keys, session: getSession(reply.sid) };
}

test("교차 구현: 브라우저 noble ML-KEM과 Node ML-KEM이 같은 세션 키를 만든다", () => {
    const { reply, keys, session } = setup();
    assert.equal(reply.v, TRANSPORT_VERSION);
    assert.equal(Buffer.from(reply.pkX, "base64url").length, 32);
    assert.equal(Buffer.from(reply.ctM, "base64url").length, 1568);
    assert.ok(session);

    const serverFrame = sealFrame(session, "s2c", Buffer.from("hello from server"));
    assert.equal(openManual(keys.s2cKey, reply.sid, "s2c", serverFrame).toString(), "hello from server");

    const clientFrame = sealManual(keys.c2sKey, reply.sid, "c2s", 0, Buffer.from("hello from client"));
    assert.equal(openFrame(session, "c2s", clientFrame).toString(), "hello from client");
});

test("반례: 변조된 프레임은 열리지 않는다", () => {
    const { keys, session } = setup();
    const frame = sealManual(keys.c2sKey, session.sid, "c2s", 0, Buffer.from("data"));
    const tampered = Buffer.from(frame);
    tampered[20] ^= 1;
    assert.equal(openFrame(session, "c2s", tampered), null);
    assert.equal(openFrame(session, "c2s", frame).toString(), "data");
});

test("반례: 같은 프레임을 두 번 열 수 없다", () => {
    const { keys, session } = setup();
    const frame = sealManual(keys.c2sKey, session.sid, "c2s", 0, Buffer.from("once"));
    assert.equal(openFrame(session, "c2s", frame).toString(), "once");
    assert.equal(openFrame(session, "c2s", frame), null);
});

test("재전송 창: 순서가 바뀐 프레임은 받고 오래된 프레임은 거절한다", () => {
    const { keys, session } = setup();
    const frames = [0, 1, 2, 3].map((i) => sealManual(keys.c2sKey, session.sid, "c2s", i, Buffer.from(`m${i}`)));
    assert.equal(openFrame(session, "c2s", frames[2]).toString(), "m2");
    assert.equal(openFrame(session, "c2s", frames[0]).toString(), "m0");
    assert.equal(openFrame(session, "c2s", frames[1]).toString(), "m1");
    assert.equal(openFrame(session, "c2s", frames[3]).toString(), "m3");
    assert.equal(openFrame(session, "c2s", frames[2]), null);
});

test("반례: 다른 세션의 프레임은 열리지 않는다", () => {
    const a = setup();
    const b = setup();
    const frame = sealManual(a.keys.c2sKey, a.reply.sid, "c2s", 0, Buffer.from("a"));
    assert.equal(openFrame(b.session, "c2s", frame), null);
});

test("반례: 방향이 바뀐 프레임은 열리지 않는다", () => {
    const { keys, session } = setup();
    const frame = sealManual(keys.c2sKey, session.sid, "s2c", 0, Buffer.from("dir"));
    assert.equal(openFrame(session, "c2s", frame), null);
});

test("반례: 잘못된 핸드셰이크 입력은 거절한다", () => {
    assert.deepEqual(createHandshake({ v: 99, pkX: b64u(Buffer.alloc(32)), pkM: b64u(Buffer.alloc(1568)) }), { error: "bad_version" });
    assert.deepEqual(createHandshake({ v: TRANSPORT_VERSION, pkX: "short", pkM: b64u(Buffer.alloc(1568)) }), { error: "bad_key" });
    assert.deepEqual(createHandshake({ v: TRANSPORT_VERSION, pkX: b64u(Buffer.alloc(31)), pkM: b64u(Buffer.alloc(1568)) }), {
        error: "bad_key",
    });
    assert.deepEqual(createHandshake(null), { error: "bad_version" });
});

test("세션 조회: 모르는 세션과 빈 값은 null이다", () => {
    assert.equal(getSession("missing"), null);
    assert.equal(getSession(""), null);
    assert.equal(getSession(undefined), null);
});
