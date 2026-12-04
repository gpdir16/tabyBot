// 단일 계정 인증: user/auth.json에 계정(scrypt 해시)과 세션을 영속화한다.
// 세션 토큰은 sha256으로 해시해 저장한다. 파일이 유출돼도 원본 토큰은 모른다.
import crypto from "node:crypto";
import path from "node:path";
import { USER_DIR } from "../paths.js";
import { readJsonFile, writeJsonAtomic } from "../atomic-file.js";
import { DEFAULT_DIGITS, DEFAULT_PERIOD, generateSecret, otpauthUri, verifyTotp } from "./totp.js";

const AUTH_FILE = path.join(USER_DIR, "auth.json");

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30일
const SESSION_REFRESH_MS = SESSION_TTL_MS / 2; // 절반 이하로 남으면 롤링 연장
const MAX_SESSIONS = 50;
const TWO_FA_FLOW_TTL_MS = 5 * 60 * 1000;
const PENDING_TOTP_TTL_MS = 10 * 60 * 1000;
const TWO_FA_MAX_ATTEMPTS = 5;
const TWO_FA_MAX_FLOWS = 200;
const PENDING_TOTP_MAX = 100;
const USERNAME_MAX = 64;
const PASSWORD_MIN = 4;
const PASSWORD_MAX = 256;

// 로그인 스로틀(인메모리, IP 키별): 실패가 쌓일수록 실패 응답을 지연하고
// 동시 진행 로그인 수를 제한한다. 잠금은 없다. 성공은 항상 즉시 통과하므로
// 제3자가 부정 시도로 계정 주인의 접속을 막을 수 없다.
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_INFLIGHT = 3;
const LOGIN_DELAY_STEP_MS = 2000;
const LOGIN_DELAY_MAX_MS = 30_000;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

let store = null;
// key(보통 클라이언트 IP) → { fails: 실패 시각[], inflight: 진행 중 로그인 수 }
const attempts = new Map();
// 세션 id → { secret, username, expiresAt }. 인증 앱 등록을 마치기 전의 임시 비밀.
const pendingTotp = new Map();
// 로그인 flow → 비밀번호 확인 뒤 2단계 인증을 기다리는 상태.
const twoFaFlows = new Map();

function load() {
    if (store) return store;
    const data = readJsonFile(AUTH_FILE, null, { label: "auth file" });
    store = {
        account: data?.account && typeof data.account === "object" ? data.account : null,
        sessions: Array.isArray(data?.sessions) ? data.sessions.filter((s) => s && typeof s.id === "string") : [],
    };
    return store;
}

function persist() {
    if (!store) return;
    try {
        writeJsonAtomic(AUTH_FILE, store, { mode: 0o600 });
    } catch (err) {
        console.error("tabyBot: failed to write auth.json:", err?.message || err);
    }
}

function iso(ms) {
    return new Date(ms).toISOString();
}

function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const key = crypto.scryptSync(String(password), salt, 32, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
    return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64")}$${key.toString("base64")}`;
}

function verifyPassword(password, encoded) {
    const parts = String(encoded || "").split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") return false;
    const [N, r, p] = parts.slice(1, 4).map(Number);
    const salt = Buffer.from(parts[4], "base64");
    const expected = Buffer.from(parts[5], "base64");
    if (!salt.length || !expected.length) return false;
    let actual;
    try {
        actual = crypto.scryptSync(String(password), salt, expected.length, { N, r, p });
    } catch {
        return false;
    }
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function sessionId(token) {
    return crypto.createHash("sha256").update(String(token)).digest("hex");
}

export function hasAccount() {
    return Boolean(load().account);
}

export function accountInfo() {
    const s = load();
    const a = s.account;
    if (!a) return null;
    const now = Date.now();
    return {
        username: a.username,
        createdAt: a.createdAt || null,
        sessions: s.sessions.filter((x) => Date.parse(x.expiresAt || "") > now).length,
        twoFactor: twoFactorSummary(a),
    };
}

function twoFactorSummary(account) {
    const enabled = Boolean(account?.totp);
    return { enabled, totp: enabled };
}

// password === undefined면 비밀번호 규칙은 건너뛴다(이름만 바꿀 때).
function validate(username, password) {
    if (!username) return "username_required";
    if (username.length > USERNAME_MAX) return "username_too_long";
    if (password !== undefined) {
        const len = String(password).length;
        if (len < PASSWORD_MIN) return "password_too_short";
        if (len > PASSWORD_MAX) return "password_too_long";
    }
    return null;
}

export function createAccount({ username, password } = {}) {
    const s = load();
    if (s.account) return { error: "account_exists" };
    const uname = String(username ?? "").trim();
    const err = validate(uname, password);
    if (err) return { error: err };
    const now = iso(Date.now());
    s.account = { username: uname, password: hashPassword(password), createdAt: now, updatedAt: now };
    persist();
    return { account: accountInfo() };
}

// 현재 비밀번호 확인 후 이름/비밀번호를 갱신한다. 비밀번호를 바꾸면
// 현재 세션(keepToken)만 남기고 나머지를 전부 폐기한다.
export function updateAccount({ currentPassword, username, password, keepToken } = {}) {
    const s = load();
    if (!s.account) return { error: "no_account" };
    if (!verifyPassword(currentPassword, s.account.password)) return { error: "wrong_password" };
    const changing = typeof password === "string" && password.length > 0;
    const uname = username !== undefined ? String(username).trim() : s.account.username;
    const err = validate(uname, changing ? password : undefined);
    if (err) return { error: err };
    s.account.username = uname;
    if (changing) {
        s.account.password = hashPassword(password);
        const keep = keepToken ? sessionId(keepToken) : "";
        s.sessions = s.sessions.filter((x) => x.id === keep);
    }
    s.account.updatedAt = iso(Date.now());
    persist();
    if (changing) notifyRevoked();
    return { account: accountInfo() };
}

function pruneSessions(now) {
    const s = load();
    const before = s.sessions.length;
    s.sessions = s.sessions.filter((x) => {
        const exp = Date.parse(x.expiresAt);
        return Number.isFinite(exp) && exp > now;
    });
    if (s.sessions.length !== before) persist();
}

export function createSession() {
    const now = Date.now();
    pruneSessions(now);
    const token = crypto.randomBytes(32).toString("base64url");
    load().sessions.push({ id: sessionId(token), createdAt: iso(now), expiresAt: iso(now + SESSION_TTL_MS) });
    const s = load().sessions;
    if (s.length > MAX_SESSIONS) s.splice(0, s.length - MAX_SESSIONS);
    persist();
    return { token, expiresAt: iso(now + SESSION_TTL_MS) };
}

export function resolveSession(token) {
    if (!token) return null;
    const id = sessionId(token);
    const sess = load().sessions.find((x) => x.id === id);
    if (!sess) return null;
    const now = Date.now();
    const exp = Date.parse(sess.expiresAt);
    if (!Number.isFinite(exp) || exp <= now) {
        pruneSessions(now);
        return null;
    }
    if (exp - now < SESSION_REFRESH_MS) {
        sess.expiresAt = iso(now + SESSION_TTL_MS);
        persist();
    }
    return sess;
}

export function revokeSession(token) {
    if (!token) return;
    const s = load();
    const id = sessionId(token);
    const before = s.sessions.length;
    s.sessions = s.sessions.filter((x) => x.id !== id);
    if (s.sessions.length !== before) persist();
    notifyRevoked();
}

// 이 기기를 포함해 모든 세션을 끊는다.
export function revokeAllSessions() {
    const s = load();
    if (s.sessions.length) {
        s.sessions = [];
        persist();
    }
    notifyRevoked();
}

// 세션이 끊길 때 열려 있는 실시간 연결(SSE, 웹소켓)을 정리하도록 알린다.
const revokedListeners = new Set();

export function onSessionsRevoked(fn) {
    revokedListeners.add(fn);
}

function notifyRevoked() {
    for (const fn of revokedListeners) {
        try {
            fn();
        } catch (err) {
            console.error("tabyBot: closing revoked connections failed:", err?.stack || err);
        }
    }
}

const ATTEMPTS_MAX_KEYS = 10_000;

function attemptEntry(key) {
    let a = attempts.get(key);
    if (a) return a;
    // 많은 출발지가 한 번씩만 건드려도 Map이 영원히 커지지 않게
    // 새 키를 만들 때 상한을 넘으면 유휴 항목을 쓸어낸다.
    if (attempts.size >= ATTEMPTS_MAX_KEYS) {
        const cutoff = Date.now() - LOGIN_WINDOW_MS;
        for (const [k, v] of attempts) {
            if (!v.inflight && v.fails.every((t) => t <= cutoff)) attempts.delete(k);
        }
    }
    a = { fails: [], inflight: 0 };
    attempts.set(key, a);
    return a;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function login({ key = "", username, password } = {}) {
    const k = key || "unknown";
    const a = attemptEntry(k);
    const now = Date.now();
    while (a.fails.length && a.fails[0] <= now - LOGIN_WINDOW_MS) a.fails.shift();
    // 같은 출발지가 슬롯을 독점하지 못하게 한다. 지연 중에도 슬롯을 잡으므로
    // 이 상한이 브루트포스의 실질 처리량을 정한다.
    if (a.inflight >= LOGIN_MAX_INFLIGHT) return { error: "too_many_attempts", retryAfter: 10 };
    a.inflight++;
    try {
        const account = load().account;
        const uname = String(username ?? "").trim();
        const ok = account && uname === account.username && verifyPassword(password, account.password);
        if (!ok) {
            a.fails.push(Date.now());
            await sleep(Math.min(a.fails.length * LOGIN_DELAY_STEP_MS, LOGIN_DELAY_MAX_MS));
            return { error: "invalid_credentials" };
        }
        a.fails.length = 0;
        if (account.totp) {
            sweepTwoFaFlows(now);
            const id = crypto.randomBytes(24).toString("base64url");
            twoFaFlows.set(id, {
                id,
                username: account.username,
                totpAt: account.totp.enabledAt || null,
                createdAt: now,
                expiresAt: now + TWO_FA_FLOW_TTL_MS,
                attempts: 0,
            });
            return {
                account: accountInfo(),
                twoFactorRequired: true,
                flow: id,
                username: account.username,
                expiresAt: iso(now + TWO_FA_FLOW_TTL_MS),
            };
        }
        return { account: accountInfo(), session: createSession() };
    } finally {
        a.inflight--;
        if (!a.inflight && !a.fails.length) attempts.delete(k);
    }
}

function sweepTwoFaFlows(now = Date.now()) {
    for (const [id, f] of twoFaFlows) if (f.expiresAt <= now) twoFaFlows.delete(id);
    if (twoFaFlows.size > TWO_FA_MAX_FLOWS) {
        let drop = twoFaFlows.size - TWO_FA_MAX_FLOWS;
        for (const id of twoFaFlows.keys()) {
            twoFaFlows.delete(id);
            if (--drop <= 0) break;
        }
    }
}

function sweepPendingTotp(now = Date.now()) {
    for (const [id, p] of pendingTotp) if (p.expiresAt <= now) pendingTotp.delete(id);
    if (pendingTotp.size > PENDING_TOTP_MAX) {
        let drop = pendingTotp.size - PENDING_TOTP_MAX;
        for (const id of pendingTotp.keys()) {
            pendingTotp.delete(id);
            if (--drop <= 0) break;
        }
    }
}

function consumeTotp(account, code) {
    const totp = account?.totp;
    if (!totp?.secret) return { ok: false };
    const step = verifyTotp(totp.secret, code, {
        digits: totp.digits || DEFAULT_DIGITS,
        period: totp.period || DEFAULT_PERIOD,
    });
    if (step == null) return { ok: false };
    // 같은 코드(같은 시간 단계)의 재사용을 막는다.
    if (Number.isFinite(totp.lastStep) && step <= totp.lastStep) return { ok: false, reused: true };
    totp.lastStep = step;
    return { ok: true };
}

// 로그인 두 번째 단계. 비밀번호가 맞은 뒤 발급한 flow와 인증 앱 코드를 받는다.
export async function completeTwoFactor({ flow, code } = {}) {
    const now = Date.now();
    sweepTwoFaFlows(now);
    const f = twoFaFlows.get(String(flow || ""));
    if (!f) return { error: "flow_expired" };
    if (f.expiresAt <= now) {
        twoFaFlows.delete(f.id);
        return { error: "flow_expired" };
    }
    f.attempts = (f.attempts || 0) + 1;
    const account = load().account;
    // 인증 앱을 다시 등록해 비밀이 바뀌면 이전 흐름으로는 로그인할 수 없다.
    if (!account || account.username !== f.username || (account.totp?.enabledAt || null) !== f.totpAt) {
        twoFaFlows.delete(f.id);
        return { error: "flow_expired" };
    }
    const result = consumeTotp(account, code);
    if (!result.ok) {
        await sleep(Math.min(f.attempts * 400, 2000));
        if (f.attempts >= TWO_FA_MAX_ATTEMPTS) twoFaFlows.delete(f.id);
        return { error: result.reused ? "code_reused" : "invalid_code" };
    }
    twoFaFlows.delete(f.id);
    // consumeTotp가 바꾼 lastStep은 createSession의 persist로 함께 저장된다.
    return { account: accountInfo(), session: createSession() };
}

// 로그인한 상태에서 인증 앱을 등록한다. 아직 2단계 인증은 꺼져 있다.
export function startTotpSetup({ password, session } = {}) {
    const a = load().account;
    if (!a) return { error: "no_account" };
    if (!session) return { error: "unauthorized" };
    if (!verifyPassword(password, a.password)) return { error: "wrong_password" };
    if (a.totp) return { error: "totp_enabled" };
    const now = Date.now();
    sweepPendingTotp(now);
    // 같은 세션에서 등록을 다시 열어도 이미 보여 준 비밀을 그대로 쓴다.
    const existing = pendingTotp.get(session.id);
    if (existing && existing.expiresAt > now && existing.username === a.username) {
        return {
            secret: existing.secret,
            otpauth: otpauthUri({ secret: existing.secret, account: a.username }),
            digits: DEFAULT_DIGITS,
            period: DEFAULT_PERIOD,
            account: a.username,
        };
    }
    const secret = generateSecret();
    pendingTotp.set(session.id, { secret, username: a.username, expiresAt: now + PENDING_TOTP_TTL_MS });
    return {
        secret,
        otpauth: otpauthUri({ secret, account: a.username }),
        digits: DEFAULT_DIGITS,
        period: DEFAULT_PERIOD,
        account: a.username,
    };
}

// 등록 중인 비밀과 코드를 확인해 2단계 인증을 켠다.
export function enableTotp({ code, session, keepToken = "" } = {}) {
    const a = load().account;
    if (!a) return { error: "no_account" };
    const pending = session ? pendingTotp.get(session.id) : null;
    if (!pending || pending.expiresAt <= Date.now() || pending.username !== a.username) {
        if (session) pendingTotp.delete(session.id);
        return { error: "setup_expired" };
    }
    const step = verifyTotp(pending.secret, code);
    if (step == null) return { error: "invalid_code" };
    pendingTotp.delete(session.id);
    a.totp = {
        secret: pending.secret,
        digits: DEFAULT_DIGITS,
        period: DEFAULT_PERIOD,
        algorithm: "SHA1",
        enabledAt: iso(Date.now()),
        // 등록에 쓴 코드를 로그인할 때 한 번 더 쓸 수 있게 남겨 둔다.
        // 등록 직후 같은 코드로 로그인하려다 거절되는 혼동을 막는다.
        lastStep: step - 1,
    };
    // 2단계 인증 전에 만든 세션이 남아 있으면 2단계 인증을 건너뛴 채 계속 쓸 수 있다.
    // 지금 세션만 남기고 나머지는 끊는다.
    const keep = keepToken ? sessionId(keepToken) : "";
    const s = load();
    const before = s.sessions.length;
    s.sessions = s.sessions.filter((x) => x.id === keep);
    const changed = s.sessions.length !== before;
    persist();
    if (changed) notifyRevoked();
    return { twoFactor: twoFactorSummary(a) };
}

// 비밀번호를 확인하고 2단계 인증을 끈다.
export function disableTotp({ password } = {}) {
    const a = load().account;
    if (!a) return { error: "no_account" };
    if (!verifyPassword(password, a.password)) return { error: "wrong_password" };
    if (!a.totp) return { error: "totp_disabled" };
    delete a.totp;
    persist();
    return { twoFactor: twoFactorSummary(a) };
}
