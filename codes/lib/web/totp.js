// TOTP(RFC 6238, SHA-1, 6자리, 30초)와 base32(RFC 4648) 인코딩.
// 인증 앱(Google Authenticator, 1Password, Aegis 등)과 호환되도록 표준 매개변수만 쓴다.
import crypto from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export const DEFAULT_DIGITS = 6;
export const DEFAULT_PERIOD = 30;
export const DEFAULT_WINDOW = 1; // 앞뒤 한 단계(±30초)까지 시계 오차 허용

export function base32Encode(buf) {
    let bits = 0;
    let value = 0;
    let out = "";
    for (const byte of buf) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            out += ALPHABET[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
    return out;
}

// 패딩(=), 공백, 하이픈은 무시한다. 잘못된 문자나 길이가 애매하면 null.
export function base32Decode(text) {
    const clean = String(text ?? "")
        .toUpperCase()
        .replace(/[\s=-]/g, "");
    if (!clean || /[^A-Z2-7]/.test(clean)) return null;
    let bits = 0;
    let value = 0;
    const out = [];
    for (const ch of clean) {
        value = (value << 5) | ALPHABET.indexOf(ch);
        bits += 5;
        if (bits >= 8) {
            out.push((value >>> (bits - 8)) & 0xff);
            bits -= 8;
        }
    }
    return Buffer.from(out);
}

export function generateSecret(bytes = 20) {
    return base32Encode(crypto.randomBytes(bytes));
}

function hotp(key, counter, digits) {
    const buf = Buffer.alloc(8);
    buf.writeBigUInt64BE(BigInt(counter));
    const mac = crypto.createHmac("sha1", key).update(buf).digest();
    const offset = mac[mac.length - 1] & 0x0f;
    const num = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
    return String(num % 10 ** digits).padStart(digits, "0");
}

// 코드에서 공백만 걷어 낸다. 서버와 클라이언트가 같은 규칙을 쓴다.
export function normalizeTotpCode(code) {
    return String(code ?? "").replace(/\s+/g, "");
}

export function totpCode(secret, { time = Date.now(), period = DEFAULT_PERIOD, digits = DEFAULT_DIGITS } = {}) {
    const key = typeof secret === "string" ? base32Decode(secret) : secret;
    if (!key?.length) return "";
    return hotp(key, Math.floor(time / 1000 / period), digits);
}

// 맞는 코드가 있으면 그 코드의 시간 단계(step)를, 없으면 null을 돌려준다.
// step은 재사용(같은 코드로 두 번 로그인)을 막는 데 쓰인다.
export function verifyTotp(secret, code, { time = Date.now(), period = DEFAULT_PERIOD, digits = DEFAULT_DIGITS, window = DEFAULT_WINDOW } = {}) {
    const normalized = normalizeTotpCode(code);
    if (normalized.length !== digits || !/^\d+$/.test(normalized)) return null;
    const key = typeof secret === "string" ? base32Decode(secret) : secret;
    if (!key?.length) return null;
    const current = Math.floor(time / 1000 / period);
    const given = Buffer.from(normalized);
    let matched = null;
    for (let i = -window; i <= window; i++) {
        const step = current + i;
        const expected = Buffer.from(hotp(key, step, digits));
        if (given.length === expected.length && crypto.timingSafeEqual(given, expected)) matched = step;
    }
    return matched;
}

// 인증 앱이 QR로 읽는 주소. issuer와 계정 이름은 표시용이다.
export function otpauthUri({ secret, account, issuer = "tabyBot", digits = DEFAULT_DIGITS, period = DEFAULT_PERIOD } = {}) {
    const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account || "")}`;
    const params = new URLSearchParams({
        secret: String(secret || ""),
        issuer,
        algorithm: "SHA1",
        digits: String(digits),
        period: String(period),
    });
    return `otpauth://totp/${label}?${params.toString()}`;
}
