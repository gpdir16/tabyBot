import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { writeFileAtomic } from "../../atomic-file.js";
import * as display from "../../computer/display.js";
import { camofoxEnv, camofoxUser } from "../../computer/camofox-user.js";
import { CAMOFOX_DIR, USER_DIR } from "../../paths.js";
import { USER_OWNER, forgetTab, ownerOf, reconcile, setOwner } from "../../computer/browser-tabs.js";
import { isDockerRuntime } from "../../runtime.js";

let camofoxBin;

export function runFile(file, args, env, timeoutMs = 45_000) {
    return new Promise((resolve) => {
        execFile(file, args, { env, timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
            resolve({
                ok: !err,
                code: err && typeof err.code === "number" ? err.code : err ? -1 : 0,
                stdout: (stdout || "").toString(),
                stderr: (stderr || "").toString(),
            });
        });
    });
}

export async function hasCamofox() {
    if (camofoxBin === undefined) {
        const r = await display.run("command -v camofox", { timeout: 5_000 });
        camofoxBin = r.ok && r.stdout.trim() ? true : null;
    }
    return camofoxBin === true;
}

export function normalizeUrl(url) {
    const u = String(url || "").trim();
    if (!u) return "";
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(u)) return u;
    return `https://${u}`;
}

export const DEFAULT_URL = "https://start.duckduckgo.com/";

export function camofoxBase() {
    return `http://${process.env.CAMOFOX_HOST || "127.0.0.1"}:${process.env.CAMOFOX_PORT || "9377"}`;
}

export function camofoxProfilesDir() {
    return process.env.CAMOFOX_PROFILES_DIR || path.join(CAMOFOX_DIR, "profiles");
}

export function ensureProfilePrefs(user) {
    resetSessionRestorePrefs(user);
    upgradeProfileCompat(user);
    appendUserPrefs(user, DARK_PREFS);
    appendUserPrefs(user, EXTENSION_PREFS);
    ensureAddons(user);
}

const ADDONS_DIR = "/opt/tabybot-addons";
const UBLOCK_ID = "uBlock0@raymondhill.net";
const EXTENSION_PREFS = ['user_pref("extensions.autoDisableScopes", 0);', 'user_pref("extensions.enabledScopes", 15);'];

function appendUserPrefs(user, prefs) {
    const file = path.join(camofoxProfilesDir(), user, "user.js");
    const current = readText(file);
    const missing = prefs.filter((line) => !current.includes(line));
    if (!missing.length) return;
    try {
        writeFileAtomic(file, `${current}${current && !current.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`);
    } catch {
        // user.js를 쓸 수 없으면 다음 기동 때 다시 맞춘다
    }
}

function ensureAddons(user) {
    const source = path.join(ADDONS_DIR, `${UBLOCK_ID}.xpi`);
    try {
        if (!fs.existsSync(source)) return;
        const dir = path.join(camofoxProfilesDir(), user, "extensions");
        fs.mkdirSync(dir, { recursive: true });
        const dest = path.join(dir, `${UBLOCK_ID}.xpi`);
        const from = fs.statSync(source);
        const current = fs.existsSync(dest) ? fs.statSync(dest) : null;
        if (current && current.size === from.size) return;
        fs.copyFileSync(source, dest);
        blog("browser addon installed", { user, addon: UBLOCK_ID });
    } catch {
        // 확장을 설치하지 못해도 브라우징은 계속된다
    }
}

const DARK_PREFS = [
    'user_pref("browser.theme.content-theme", "dark");',
    'user_pref("layout.css.prefers-color-scheme.content-override", 0);',
    'user_pref("ui.systemUsesDarkTheme", 1);',
];

const RESTORE_PREF_RE = /"browser\.(startup\.page|sessionstore\.resume_from_crash)"/;
const RESET_RESTORE_PREFS = ['user_pref("browser.startup.page", 0);', 'user_pref("browser.sessionstore.resume_from_crash", false);', ""].join("\n");

function readText(file) {
    try {
        return fs.readFileSync(file, "utf8");
    } catch {
        return "";
    }
}

function resetSessionRestorePrefs(user) {
    const dir = path.join(camofoxProfilesDir(), user);
    const file = path.join(dir, "user.js");
    const current = readText(file);
    if (current === RESET_RESTORE_PREFS) return;
    if (!RESTORE_PREF_RE.test(current) && !RESTORE_PREF_RE.test(readText(path.join(dir, "prefs.js")))) return;
    try {
        writeFileAtomic(file, RESET_RESTORE_PREFS);
        blog("profile restore prefs reset", { user });
    } catch {
        // 쓰지 못하면 다음 기동 때 다시 맞춘다
    }
}

function camoufoxCacheDirs() {
    const homes = [...new Set([process.env.HOME, os.homedir(), USER_DIR].filter(Boolean))];
    return homes.map((home) => {
        if (process.platform === "darwin") return path.join(home, "Library", "Caches", "camoufox");
        if (process.platform === "win32") return path.join(home, "AppData", "Local", "camoufox", "camoufox", "Cache");
        return path.join(home, ".cache", "camoufox");
    });
}

function installedCamoufoxVersion() {
    for (const dir of camoufoxCacheDirs()) {
        try {
            const v = JSON.parse(fs.readFileSync(path.join(dir, "version.json"), "utf8"));
            if (v?.version && v?.release) return `${v.version}-${v.release}`;
        } catch {
            // 이 경로에 설치돼 있지 않으면 다음 후보를 본다
        }
    }
    return "";
}

function isNewerVersion(a, b) {
    const x = String(a).match(/\d+/g)?.map(Number) || [];
    const y = String(b).match(/\d+/g)?.map(Number) || [];
    for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
        if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    }
    return false;
}

function upgradeProfileCompat(user, current = installedCamoufoxVersion()) {
    if (!current) return;
    const file = path.join(camofoxProfilesDir(), user, "compatibility.json");
    try {
        const envelope = JSON.parse(fs.readFileSync(file, "utf8"));
        const from = envelope?.data?.camoufoxVersion;
        if (envelope?.version !== 1 || !from || !isNewerVersion(current, from)) return;
        const data = { ...envelope.data, camoufoxVersion: current, upgradedFrom: from, upgradedAt: new Date().toISOString() };
        writeFileAtomic(file, JSON.stringify({ ...envelope, data }, null, 2));
        blog("profile compat upgraded", { user, from, to: current });
    } catch {
        // 표시 파일이 없으면 camofox가 처음 열 때 만들고, 깨졌으면 camofox가 직접 오류를 낸다
    }
}

export function prepareAllProfiles() {
    const current = installedCamoufoxVersion();
    let users = [];
    try {
        users = fs
            .readdirSync(camofoxProfilesDir(), { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name);
    } catch {
        // 프로필 폴더가 아직 없으면 맞출 것도 없다
    }
    for (const user of users) {
        resetSessionRestorePrefs(user);
        upgradeProfileCompat(user, current);
    }
}

function tabSnapshotFile(user) {
    return path.join(CAMOFOX_DIR, "last-tabs", `${user}.json`);
}

export function readTabSnapshot(user) {
    try {
        const raw = JSON.parse(fs.readFileSync(tabSnapshotFile(user), "utf8"));
        if (!Array.isArray(raw)) return [];
        return raw
            .map((item) => (typeof item === "string" ? { url: item, owner: USER_OWNER } : { url: item?.url, owner: item?.owner || USER_OWNER }))
            .filter((item) => typeof item.url === "string" && /^https?:\/\//.test(item.url));
    } catch {
        return [];
    }
}

export function saveTabSnapshot(user, entries) {
    try {
        const file = tabSnapshotFile(user);
        const body = JSON.stringify(entries.map((e) => ({ url: e.url, owner: e.owner })));
        if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === body) return;
        writeFileAtomic(file, body);
    } catch {
        // 탭 스냅샷은 복원 편의용이라 저장하지 못해도 계속 진행한다
    }
}

export async function camofoxApi(apiPath, opts = {}) {
    const res = await fetch(`${camofoxBase()}${apiPath}`, {
        ...opts,
        signal: AbortSignal.timeout(opts.timeoutMs || 15_000),
    });
    return { ok: res.ok, status: res.status, json: await res.json().catch(() => null) };
}

export function blog(msg, extra) {
    console.log(`[computer] ${msg}${extra ? ` ${JSON.stringify(extra)}` : ""}`);
}

export async function camofoxServerUp() {
    const h = await camofoxApi("/health", { timeoutMs: 4_000 }).catch(() => null);
    return h?.ok ? h.json || null : null;
}

let lastBrowserActivityAt = Date.now();

export function touchBrowserActivity(at = Date.now()) {
    lastBrowserActivityAt = at;
}

export function browserIdleMs(now = Date.now()) {
    return now - lastBrowserActivityAt;
}

async function startCamofoxServer(displayNum) {
    const env = camofoxEnv({ ...process.env, HOME: isDockerRuntime() ? USER_DIR : process.env.HOME || USER_DIR });
    if (displayNum != null) env.DISPLAY = `:${displayNum}`;
    const started = await runFile("camofox", ["server", "start", "--background"], env, 20_000);
    blog("camofox server start", { ok: started.ok, err: (started.stderr || "").slice(0, 200) });
    const up = await camofoxServerUp();
    if (!up) return up;
    touchBrowserActivity();
    ensureProfilePrefs(camofoxUser());
    if (readTabSnapshot(camofoxUser()).length) await restoreBrowserSession();
    return up;
}

let camofoxStarting = null;

export async function ensureCamofoxServer(displayNum) {
    const health = (await camofoxServerUp()) || (await camofoxServerUp());
    if (health) return health;
    if (camofoxStarting) return await camofoxStarting;
    camofoxStarting = startCamofoxServer(displayNum).finally(() => {
        camofoxStarting = null;
    });
    return await camofoxStarting;
}

export async function stopCamofoxServer() {
    const env = camofoxEnv({ ...process.env, HOME: isDockerRuntime() ? USER_DIR : process.env.HOME || USER_DIR });
    const stopped = await runFile("camofox", ["server", "stop"], env, 20_000);
    blog("camofox server stop", { ok: stopped.ok, err: (stopped.stderr || "").slice(0, 200) });
    return stopped.ok;
}

export async function restoreBrowserSession() {
    const user = camofoxUser();
    try {
        const created = await camofoxApi("/tabs", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ userId: user, sessionKey: "default" }),
            timeoutMs: 30_000,
        });
        if (!created.ok || !created.json?.tabId) {
            blog("restore: trigger tab failed", { user, status: created.status });
            return false;
        }
        const triggerId = created.json.tabId;
        const reopened = [];
        for (const entry of readTabSnapshot(user)) {
            const made = await camofoxApi("/tabs", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ userId: user, sessionKey: "default", url: entry.url }),
                timeoutMs: 30_000,
            });
            if (made?.ok && made.json?.tabId) setOwner(made.json.tabId, entry.owner);
            reopened.push(entry.url);
        }
        await camofoxApi(`/tabs/${triggerId}`, {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ userId: user }),
            timeoutMs: 10_000,
        });
        forgetTab(triggerId);
        blog("restore: done", { user, tabs: reopened.length });
        return true;
    } catch (e) {
        blog("restore: error", { user, err: String(e).slice(0, 200) });
        return false;
    }
}

export async function camofoxUserTabs(user) {
    const t = await camofoxApi(`/tabs?userId=${encodeURIComponent(user)}`, { timeoutMs: 6_000 }).catch(() => null);
    return t?.ok && Array.isArray(t.json?.tabs) ? t.json.tabs : null;
}

async function snapshotAllTabs() {
    try {
        const h = await camofoxApi("/health", { timeoutMs: 5_000 });
        const users = h.json?.activeUserIds;
        if (!Array.isArray(users)) return;
        const shared = camofoxUser();
        for (const user of users) {
            const t = await camofoxApi(`/tabs?userId=${encodeURIComponent(user)}`, { timeoutMs: 5_000 });
            const tabs = (t.json?.tabs || []).filter((x) => x.url && /^https?:\/\//.test(x.url));
            if (user === shared) {
                reconcile(tabs.map((x) => x.tabId || x.targetId).filter(Boolean));
                saveTabSnapshot(
                    user,
                    tabs.map((x) => ({ url: x.url, owner: ownerOf(x.tabId || x.targetId) })),
                );
            } else if (tabs.length) {
                saveTabSnapshot(
                    user,
                    tabs.map((x) => ({ url: x.url, owner: USER_OWNER })),
                );
            }
        }
    } catch {
        // camofox가 응답하지 않으면 정리할 세션을 알 수 없어 건너뛴다
    }
}

let tabSnapTimer = null;

export function startTabSnapshotter() {
    if (tabSnapTimer) return;
    tabSnapTimer = setInterval(() => void snapshotAllTabs(), 5_000);
    tabSnapTimer.unref?.();
    void snapshotAllTabs();
}
