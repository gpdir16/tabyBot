import crypto from "node:crypto";
import { WEB_AUTH_PATH } from "../paths.js";
import { readJsonFile, writeJsonAtomic } from "../atomic-file.js";
import { DEFAULT_DIGITS, DEFAULT_PERIOD, generateSecret, otpauthUri, verifyTotp } from "./totp.js";

let authFile = WEB_AUTH_PATH;

export function useAuthFile(filePath) {
    authFile = filePath || WEB_AUTH_PATH;
    store = null;
}

function authFilePath() {
    return authFile;
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_REFRESH_MS = SESSION_TTL_MS / 2;
const MAX_SESSIONS = 50;
const TWO_FA_FLOW_TTL_MS = 5 * 60 * 1000;
const PENDING_TOTP_TTL_MS = 10 * 60 * 1000;
const TWO_FA_MAX_ATTEMPTS = 5;
const TWO_FA_MAX_FLOWS = 200;
const TWO_FA_FAILURE_WINDOW_MS = 10 * 60 * 1000;
const TWO_FA_MAX_FAILURES = 10;
const PENDING_TOTP_MAX = 100;
const USERNAME_MAX = 64;
const PASSWORD_MIN = 4;
const PASSWORD_MAX = 256;

const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_INFLIGHT = 3;
const LOGIN_DELAY_STEP_MS = 2000;
const LOGIN_DELAY_MAX_MS = 30_000;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

let store = null;
const attempts = new Map();
const pendingTotp = new Map();
const twoFaFlows = new Map();
const twoFaFailures = new Map();

function load() {
    if (store) return store;
    const data = readJsonFile(authFilePath(), null, { label: "auth file" });
    store = {
        account: data?.account && typeof data.account === "object" ? data.account : null,
        sessions: Array.isArray(data?.sessions) ? data.sessions.filter((s) => s && typeof s.id === "string") : [],
    };
    return store;
}

function persist() {
    if (!store) return;
    try {
        writeJsonAtomic(authFilePath(), store, { mode: 0o600 });
    } catch (err) {
        console.error("tabyBot: failed to write web-auth.json:", err?.message || err);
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
    while (s.length > MAX_SESSIONS) {
        let oldest = 0;
        for (let i = 1; i < s.length; i += 1) {
            if ((Date.parse(s[i].expiresAt) || 0) < (Date.parse(s[oldest].expiresAt) || 0)) oldest = i;
        }
        s.splice(oldest, 1);
    }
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

export function revokeAllSessions() {
    const s = load();
    if (s.sessions.length) {
        s.sessions = [];
        persist();
    }
    notifyRevoked();
}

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
    if (a.inflight >= LOGIN_MAX_INFLIGHT) return { error: "too_many_attempts", retryAfter: 10 };
    a.inflight++;
    try {
        const account = load().account;
        const uname = String(username ?? "").trim();
        const passwordOk = account ? verifyPassword(password, account.password) : false;
        const ok = Boolean(account && uname === account.username && passwordOk);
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
    if (Number.isFinite(totp.lastStep) && step <= totp.lastStep) return { ok: false, reused: true };
    totp.lastStep = step;
    return { ok: true };
}

export async function completeTwoFactor({ flow, code } = {}) {
    const now = Date.now();
    sweepTwoFaFlows(now);
    const f = twoFaFlows.get(String(flow || ""));
    if (!f) return { error: "flow_expired" };
    if (f.expiresAt <= now) {
        twoFaFlows.delete(f.id);
        return { error: "flow_expired" };
    }
    const account = load().account;
    if (!account || account.username !== f.username || (account.totp?.enabledAt || null) !== f.totpAt) {
        twoFaFlows.delete(f.id);
        return { error: "flow_expired" };
    }
    const failure = twoFaFailures.get(account.username);
    if (failure && now - failure.first < TWO_FA_FAILURE_WINDOW_MS && failure.count >= TWO_FA_MAX_FAILURES) {
        const retryAfter = Math.max(1, Math.ceil((failure.first + TWO_FA_FAILURE_WINDOW_MS - now) / 1000));
        return { error: "too_many_attempts", retryAfter };
    }
    if (failure && now - failure.first >= TWO_FA_FAILURE_WINDOW_MS) twoFaFailures.delete(account.username);
    f.attempts = (f.attempts || 0) + 1;
    const result = consumeTotp(account, code);
    if (!result.ok) {
        const current = twoFaFailures.get(account.username);
        if (current) current.count += 1;
        else twoFaFailures.set(account.username, { first: now, count: 1 });
        await sleep(Math.min(f.attempts * 400, 2000));
        if (f.attempts >= TWO_FA_MAX_ATTEMPTS) twoFaFlows.delete(f.id);
        return { error: result.reused ? "code_reused" : "invalid_code" };
    }
    twoFaFailures.delete(account.username);
    twoFaFlows.delete(f.id);
    return { account: accountInfo(), session: createSession() };
}

export function startTotpSetup({ password, session } = {}) {
    const a = load().account;
    if (!a) return { error: "no_account" };
    if (!session) return { error: "unauthorized" };
    if (!verifyPassword(password, a.password)) return { error: "wrong_password" };
    if (a.totp) return { error: "totp_enabled" };
    const now = Date.now();
    sweepPendingTotp(now);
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
        lastStep: step - 1,
    };
    const keep = keepToken ? sessionId(keepToken) : "";
    const s = load();
    const before = s.sessions.length;
    s.sessions = s.sessions.filter((x) => x.id === keep);
    const changed = s.sessions.length !== before;
    persist();
    if (changed) notifyRevoked();
    return { twoFactor: twoFactorSummary(a) };
}

export function disableTotp({ password } = {}) {
    const a = load().account;
    if (!a) return { error: "no_account" };
    if (!verifyPassword(password, a.password)) return { error: "wrong_password" };
    if (!a.totp) return { error: "totp_disabled" };
    delete a.totp;
    persist();
    return { twoFactor: twoFactorSummary(a) };
}
