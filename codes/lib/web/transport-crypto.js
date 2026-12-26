import crypto from "node:crypto";
import { loadUserConfig } from "../config-loader.js";

export const TRANSPORT_LABEL = "tabybot-transport-v1";
export const TRANSPORT_VERSION = 1;
export const TRANSPORT_INFO = {
    version: TRANSPORT_VERSION,
    kex: ["ml-kem-1024", "x25519"],
    kdf: "hkdf-sha512",
    aead: "aes-256-gcm",
};

const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MAX_SESSIONS = 512;
const REPLAY_WINDOW = 2048;
const MLKEM_PUBLIC_LEN = 1568;
const X25519_LEN = 32;
const FRAME_HEADER_LEN = 12;
const TAG_LEN = 16;
const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
const MLKEM_SPKI_PREFIX = Buffer.from("30820632300b06096086480165030404030382062100", "hex");

const sessions = new Map();

export function transportEnabled() {
    return loadUserConfig().transportEncryption === true;
}

export function encodeB64u(buf) {
    return Buffer.from(buf).toString("base64url");
}

export function decodeB64u(text) {
    if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text)) return null;
    try {
        return Buffer.from(text, "base64url");
    } catch {
        return null;
    }
}

function rawX25519Public(keyObject) {
    const der = keyObject.export({ format: "der", type: "spki" });
    return Buffer.from(der.subarray(der.length - X25519_LEN));
}

function x25519PublicFromRaw(raw) {
    return crypto.createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
}

function transcriptSalt(pkXClient, pkMClient, pkXServer, ctM) {
    return crypto
        .createHash("sha512")
        .update(Buffer.from(TRANSPORT_LABEL, "ascii"))
        .update(pkXClient)
        .update(pkMClient)
        .update(pkXServer)
        .update(ctM)
        .digest();
}

export function deriveSessionKeys({ ssX, ssM, pkXClient, pkMClient, pkXServer, ctM }) {
    const ikm = Buffer.concat([ssM, ssX]);
    const salt = transcriptSalt(pkXClient, pkMClient, pkXServer, ctM);
    const okm = Buffer.from(crypto.hkdfSync("sha512", ikm, salt, Buffer.from(`${TRANSPORT_LABEL}-keys`, "ascii"), 64));
    return { c2sKey: okm.subarray(0, 32), s2cKey: okm.subarray(32, 64) };
}

function newDirection(key) {
    return { key, tx: 0, rxMax: -1, rxWindow: new Uint8Array(REPLAY_WINDOW / 8) };
}

function pruneSessions(now) {
    for (const [sid, session] of sessions) {
        if (now - session.lastSeen > SESSION_TTL_MS) {
            closeSessionClosers(session);
            sessions.delete(sid);
        }
    }
    while (sessions.size > MAX_SESSIONS) {
        const oldest = [...sessions.values()].sort((a, b) => a.lastSeen - b.lastSeen)[0];
        closeSessionClosers(oldest);
        sessions.delete(oldest.sid);
    }
}

function closeSessionClosers(session) {
    for (const close of [...session.closers]) {
        try {
            close();
        } catch {
            // 이미 닫힌 연결은 무시한다
        }
    }
    session.closers.clear();
}

export function createHandshake(body) {
    if (!body || body.v !== TRANSPORT_VERSION) return { error: "bad_version" };
    const pkXClient = decodeB64u(body.pkX);
    const pkMClient = decodeB64u(body.pkM);
    if (!pkXClient || pkXClient.length !== X25519_LEN) return { error: "bad_key" };
    if (!pkMClient || pkMClient.length !== MLKEM_PUBLIC_LEN) return { error: "bad_key" };

    const serverX = crypto.generateKeyPairSync("x25519");
    let ssX;
    try {
        ssX = crypto.diffieHellman({ privateKey: serverX.privateKey, publicKey: x25519PublicFromRaw(pkXClient) });
    } catch {
        return { error: "bad_key" };
    }
    let encapsulated;
    try {
        const clientKey = crypto.createPublicKey({ key: Buffer.concat([MLKEM_SPKI_PREFIX, pkMClient]), format: "der", type: "spki" });
        encapsulated = crypto.encapsulate(clientKey);
    } catch {
        return { error: "bad_key" };
    }
    const ctM = Buffer.from(encapsulated.ciphertext);
    const ssM = Buffer.from(encapsulated.sharedKey);
    const pkXServer = rawX25519Public(serverX.publicKey);
    const keys = deriveSessionKeys({ ssX, ssM, pkXClient, pkMClient, pkXServer, ctM });

    const now = Date.now();
    pruneSessions(now);
    const sid = encodeB64u(crypto.randomBytes(18));
    sessions.set(sid, {
        sid,
        createdAt: now,
        lastSeen: now,
        c2s: newDirection(keys.c2sKey),
        s2c: newDirection(keys.s2cKey),
        token: "",
        closers: new Set(),
    });
    return { v: TRANSPORT_VERSION, sid, pkX: encodeB64u(pkXServer), ctM: encodeB64u(ctM) };
}

export function getSession(sid) {
    if (typeof sid !== "string" || !sid) return null;
    const session = sessions.get(sid);
    if (!session) return null;
    const now = Date.now();
    if (now - session.lastSeen > SESSION_TTL_MS) {
        closeSessionClosers(session);
        sessions.delete(sid);
        return null;
    }
    session.lastSeen = now;
    return session;
}

export function dropSession(session) {
    if (!session) return;
    closeSessionClosers(session);
    sessions.delete(session.sid);
}

export function dropUnauthorizedSessions(verify) {
    for (const [sid, session] of [...sessions]) {
        if (session.token && !verify(session.token)) {
            closeSessionClosers(session);
            sessions.delete(sid);
        }
    }
}

function aadFor(session, dir) {
    return Buffer.concat([Buffer.from(TRANSPORT_LABEL, "ascii"), Buffer.from(dir, "ascii"), Buffer.from(session.sid, "ascii")]);
}

function sealWith(direction, session, dir, plaintext) {
    if (direction.tx > Number.MAX_SAFE_INTEGER) throw new Error("nonce overflow");
    const counter = direction.tx;
    direction.tx += 1;
    const nonce = Buffer.alloc(FRAME_HEADER_LEN);
    nonce.writeBigUInt64BE(BigInt(counter), 4);
    const cipher = crypto.createCipheriv("aes-256-gcm", direction.key, nonce);
    cipher.setAAD(aadFor(session, dir));
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([nonce, body, cipher.getAuthTag()]);
}

export function sealFrame(session, dir, plaintext) {
    const direction = dir === "c2s" ? session.c2s : session.s2c;
    return sealWith(direction, session, dir, plaintext);
}

function replayCheck(direction, counter) {
    if (counter > direction.rxMax) return true;
    const offset = direction.rxMax - counter;
    if (offset >= REPLAY_WINDOW) return false;
    return (direction.rxWindow[Math.floor(offset / 8)] & (1 << (offset % 8))) === 0;
}

function shiftWindowUp(window, delta) {
    if (delta >= REPLAY_WINDOW) {
        window.fill(0);
        return;
    }
    const byteShift = Math.floor(delta / 8);
    const bitShift = delta % 8;
    for (let i = window.length - 1; i >= 0; i -= 1) {
        const from = i - byteShift;
        let value = from >= 0 ? window[from] << bitShift : 0;
        if (bitShift && from - 1 >= 0) value |= window[from - 1] >>> (8 - bitShift);
        window[i] = value & 0xff;
    }
}

function replayRecord(direction, counter) {
    if (counter > direction.rxMax) {
        shiftWindowUp(direction.rxWindow, counter - direction.rxMax);
        direction.rxMax = counter;
        direction.rxWindow[0] |= 1;
        return;
    }
    const offset = direction.rxMax - counter;
    direction.rxWindow[Math.floor(offset / 8)] |= 1 << (offset % 8);
}

export function openFrame(session, dir, frame) {
    if (!Buffer.isBuffer(frame) || frame.length < FRAME_HEADER_LEN + TAG_LEN) return null;
    const direction = dir === "c2s" ? session.c2s : session.s2c;
    const nonce = frame.subarray(0, FRAME_HEADER_LEN);
    const high = nonce.readUInt32BE(0);
    if (high !== 0) return null;
    const counter = Number(nonce.readBigUInt64BE(4));
    if (!Number.isSafeInteger(counter)) return null;
    if (!replayCheck(direction, counter)) return null;
    const body = frame.subarray(FRAME_HEADER_LEN, frame.length - TAG_LEN);
    const tag = frame.subarray(frame.length - TAG_LEN);
    try {
        const decipher = crypto.createDecipheriv("aes-256-gcm", direction.key, nonce);
        decipher.setAAD(aadFor(session, dir));
        decipher.setAuthTag(tag);
        const plaintext = Buffer.concat([decipher.update(body), decipher.final()]);
        replayRecord(direction, counter);
        return plaintext;
    } catch {
        return null;
    }
}
