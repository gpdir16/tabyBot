// camofox 브라우저 서버 연동: 프로필·탭 스냅샷·REST 호출.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { writeFileAtomic } from "../../atomic-file.js";
import * as display from "../../computer/display.js";
import { camofoxEnv, camofoxUser } from "../../computer/camofox-user.js";
import { USER_DIR } from "../../paths.js";
import { USER_OWNER, ownerOf, reconcile } from "../../computer/browser-tabs.js";
import { isDockerRuntime } from "../../runtime.js";

let camofoxBin; // "yes" | null | undefined(미확인)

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

// camofox는 http(s)만 허용한다. 빈 창(about:blank)은 차단되므로 기본 페이지를 둔다.
export const DEFAULT_URL = "https://start.duckduckgo.com/";

export function camofoxBase() {
    return `http://${process.env.CAMOFOX_HOST || "127.0.0.1"}:${process.env.CAMOFOX_PORT || "9377"}`;
}

export function camofoxProfilesDir() {
    return process.env.CAMOFOX_PROFILES_DIR || path.join(USER_DIR, "camofox", "profiles");
}

// 브라우저를 띄우기 전에 프로필을 맞춘다.
export function ensureProfilePrefs(user) {
    resetSessionRestorePrefs(user);
    upgradeProfileCompat(user);
    ensureDarkTheme(user);
    ensureExtensionPrefs(user);
    ensureAddons(user);
}

/* ── 기본 확장: 모두가 함께 쓰는 프로필에 uBlock Origin을 넣는다.
   Firefox는 프로필 extensions/의 <애드온 id>.xpi를 사이드로드하고, 첫 실행 때 자동으로 끄는 것이
   기본값이라(autoDisableScopes=15) 그 값을 0으로 내려 바로 켜지게 한다. ── */
const ADDONS_DIR = "/opt/tabybot-addons";
const UBLOCK_ID = "uBlock0@raymondhill.net";
const EXTENSION_PREFS = ['user_pref("extensions.autoDisableScopes", 0);', 'user_pref("extensions.enabledScopes", 15);'];

function ensureExtensionPrefs(user) {
    const file = path.join(camofoxProfilesDir(), user, "user.js");
    const current = readText(file);
    const missing = EXTENSION_PREFS.filter((line) => !current.includes(line));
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

// GTK 다크 테마 없이도 브라우저 UI와 페이지가 어둡게 뜨게, 프로필에 다크 설정을 넣는다.
// 시스템이 다크면 Firefox가 prefers-color-scheme을 다크로 답하므로 다크 모드를 지원하는
// 사이트는 스스로 어두워진다. 지원하지 않는 사이트는 그 사이트 색을 그대로 쓴다.
// 색을 강제(document_color_use=2)하면 글꼴·색이 깨지는 사이트가 생겨 쓰지 않는다.
const DARK_PREFS = [
    'user_pref("browser.theme.content-theme", "dark");',
    'user_pref("layout.css.prefers-color-scheme.content-override", 0);',
    'user_pref("ui.systemUsesDarkTheme", 1);',
];

function ensureDarkTheme(user) {
    const file = path.join(camofoxProfilesDir(), user, "user.js");
    const current = readText(file);
    const missing = DARK_PREFS.filter((line) => !current.includes(line));
    if (!missing.length) return;
    try {
        writeFileAtomic(file, `${current}${current && !current.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`);
    } catch {
        // user.js를 쓸 수 없으면 다음 기동 때 다시 맞춘다
    }
}

/* ── Firefox 세션 복원 끄기: 예전에는 user.js로 browser.startup.page=3과 resume_from_crash를 켰다.
   camofox(Playwright)는 브라우저를 띄울 때 첫 페이지의 load를 기다리는데, 세션 복원이 켜져 있으면
   그 load가 오지 않아 새 프로필도, 크래시 뒤 다시 띄울 때도 3분 동안 멈춘 뒤 실패한다(2026-10-29 재현).
   그 값은 prefs.js에도 남아 user.js만 지워서는 안 꺼지므로, 한 번 켰던 프로필은 user.js로 Camoufox
   기본값을 다시 덮는다. 다시 띄울 때 탭은 탭 스냅샷(아래)으로 연다. ── */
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
        // 덮지 못하면 이 프로필은 예전처럼 띄울 때 멈출 수 있지만 다른 프로필은 계속 맞춘다
    }
}

/* ── 프로필 버전 표시: camofox-browser는 프로필 폴더의 compatibility.json에 만든 Camoufox 버전을
   적어 두고, 설치된 버전과 다르면 그 프로필(로그인 포함)을 통째로 거부한다. 밖에서는
   "Internal server error"로만 보여 브라우저 전체가 고장 난 것처럼 된다. 이미지를 다시 빌드하면
   Camoufox가 최신으로 받아지므로 업데이트할 때마다 이 일이 생긴다. Firefox 프로필은 상위 버전으로는
   스스로 옮겨 가므로, 올라간 경우에만 표시를 현재 버전으로 고쳐 로그인을 살린다. ── */
function camoufoxCacheDirs() {
    const homes = [...new Set([process.env.HOME, os.homedir(), USER_DIR].filter(Boolean))];
    return homes.map((home) => {
        if (process.platform === "darwin") return path.join(home, "Library", "Caches", "camoufox");
        if (process.platform === "win32") return path.join(home, "AppData", "Local", "camoufox", "camoufox", "Cache");
        return path.join(home, ".cache", "camoufox");
    });
}

// camofox-browser가 비교하는 형식("156.0.1-beta.39")과 같게 만든다. 못 읽으면 "".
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

// 부팅 때 모든 프로필을 맞춘다. 에이전트의 terminal_run은 이 모듈을 거치지 않고 camofox CLI를 바로 부른다.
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

/* ── 탭 스냅샷: Firefox 세션 복원은 쓸 수 없으므로(위)
   마지막으로 열려 있던 URL을 직접 저장해 재기동 때 다시 연다 ── */
export function tabSnapshotFile(user) {
    return path.join(USER_DIR, "camofox", "last-tabs", `${user}.json`);
}

export function readTabSnapshot(user) {
    try {
        const raw = JSON.parse(fs.readFileSync(tabSnapshotFile(user), "utf8"));
        if (!Array.isArray(raw)) return [];
        // 예전 형식(URL 배열)과 지금 형식({url, owner})을 모두 읽는다.
        return raw
            .map((item) => (typeof item === "string" ? { url: item, owner: USER_OWNER } : { url: item?.url, owner: item?.owner || USER_OWNER }))
            .filter((item) => typeof item.url === "string" && /^https?:\/\//.test(item.url));
    } catch {
        return [];
    }
}

// 탭 스냅샷. 브라우저 창을 닫아도 마지막 목록을 남겨 두었다가 다시 띄울 때 복원한다.
// (탭을 직접 모두 닫았을 때만 빈 목록이 된다.)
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

// 브라우저 결정 경로는 전부 로그를 남긴다. 세션이 언제/왜 재생성됐는지 추적용.
export function blog(msg, extra) {
    console.log(`[computer] ${msg}${extra ? ` ${JSON.stringify(extra)}` : ""}`);
}

// 서버/세션 상태를 직접 HTTP로 판정한다. CLI 출력 파싱은 경고 문구·타임아웃에 취약하다.
export async function camofoxServerUp() {
    const h = await camofoxApi("/health", { timeoutMs: 4_000 }).catch(() => null);
    return h?.ok ? h.json || null : null;
}

// 서버가 죽어 있으면 띄우고 health를 돌려준다. 이 경로로 뜬 서버는 무기한 타임아웃 env를 물려받는다.
// displayNum이 없으면(로컬 설치의 headless 브라우저) 화면 없이 띄운다.
export async function ensureCamofoxServer(displayNum) {
    // 일시 타임아웃을 서버 다운으로 오인해 재기동하면 살아있는 세션이 날아간다. 한 번 더 확인한다.
    const health = (await camofoxServerUp()) || (await camofoxServerUp());
    if (health) return health;
    // terminal_run의 camofox CLI와 같은 HOME을 써야 같은 서버 설정과 로그 위치를 본다
    const env = camofoxEnv({ ...process.env, HOME: isDockerRuntime() ? USER_DIR : process.env.HOME || USER_DIR });
    if (displayNum != null) env.DISPLAY = `:${displayNum}`;
    const started = await runFile("camofox", ["server", "start", "--background"], env, 20_000);
    blog("camofox server start", { ok: started.ok, err: (started.stderr || "").slice(0, 200) });
    return await camofoxServerUp();
}

export async function camofoxUserTabs(user) {
    const t = await camofoxApi(`/tabs?userId=${encodeURIComponent(user)}`, { timeoutMs: 6_000 }).catch(() => null);
    return t?.ok && Array.isArray(t.json?.tabs) ? t.json.tabs : null;
}

// 브라우저가 살아있는 동안 탭 목록을 주기적으로 저장한다. 소유자까지 적어 두어
// 앱을 다시 띄우고 탭을 복원해도 누가 연 탭인지 유지된다.
// GUI로 탭을 닫거나 직접 연 경우도 여기서 따라잡는다.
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
                // 공유 프로필의 탭만 장부에 적는다. 에이전트가 CLI로 직접 띄운 예전 프로필 탭은 장부와 무관하다.
                reconcile(tabs.map((x) => x.tabId || x.targetId).filter(Boolean));
                saveTabSnapshot(
                    user,
                    tabs.map((x) => ({ url: x.url, owner: ownerOf(x.tabId || x.targetId) })),
                );
            } else if (tabs.length) {
                // 예전에 봇별로 쓰던 프로필이 아직 떠 있으면 그 탭도 스냅샷에 남긴다.
                saveTabSnapshot(
                    user,
                    tabs.map((x) => ({ url: x.url, owner: USER_OWNER })),
                );
            }
        }
        // 공유 브라우저가 activeUserIds에 없으면 창이 닫힌 것이다. 이때는 스냅샷을 지우지 않고
        // 마지막 목록을 남겨 두었다가, 다음에 창을 띄울 때 그대로 복원한다.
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
