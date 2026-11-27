// 공유 브라우저 창 열기, 복원, 정리. 모든 에이전트와 사용자가 camofox 프로필(tabybot) 하나와
// 브라우저 창 하나를 함께 쓴다. 탭마다 누가 열었는지는 browser-tabs 장부에 적는다.
import * as display from "../../computer/display.js";
import { killSession } from "../../computer/pty.js";
import { isDockerRuntime } from "../../runtime.js";
import { USER_DIR } from "../../paths.js";
import { agentOwner, entryOf, forgetTab, setOwner, USER_OWNER } from "../../computer/browser-tabs.js";
import { setBrowserWindowOpen } from "../../computer/browser-window-state.js";
import { camofoxUser, camofoxEnv } from "../../computer/camofox-user.js";
import {
    DEFAULT_URL,
    blog,
    camofoxApi,
    camofoxUserTabs,
    ensureCamofoxServer,
    ensureProfilePrefs,
    hasCamofox,
    normalizeUrl,
    readTabSnapshot,
    runFile,
} from "./camofox.js";

// 사람이 컴퓨터 뷰에서 페이지를 열 때. 탭이 이미 있으면 그 탭에서 열고, 없으면 새로 연다.
// 사용자가 연 탭은 장부에 사용자 소유로 적는다(에이전트가 함부로 닫지 않게).
export async function openBrowser(url) {
    if (!isDockerRuntime()) return { error: "docker_only" };
    if (!(await hasCamofox())) return { error: "camofox_missing" };
    const r = await display.ensureSession();
    if (r.error) return r;
    const sess = r.sess;
    process.env.DISPLAY = `:${sess.display}`;
    const env = camofoxEnv({ ...process.env, DISPLAY: `:${sess.display}`, HOME: USER_DIR });
    const user = camofoxUser();
    ensureProfilePrefs(user); // 창이 새로 뜨기 전에 프로필을 맞춘다
    const target = normalizeUrl(url);
    if (target && /^-/.test(target)) return { error: "bad_url" };

    let out = null;
    const tabs = await camofoxUserTabs(user);
    if (tabs?.length) {
        // 탭이 이미 있는데 URL을 안 받으면 그대로 둔다. 빈 URL로 기본 페이지를
        // 덮어쓰면 보고 있던 탭이 "교체된" 것처럼 보인다.
        if (!target) return { ok: true, user, display: sess.display, output: tabs[tabs.length - 1].url || "" };
        const last = tabs[tabs.length - 1];
        const nav = await camofoxApi(`/tabs/${encodeURIComponent(last.tabId || last.targetId)}/navigate`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ userId: user, url: target }),
            timeoutMs: 30_000,
        }).catch(() => null);
        if (nav?.ok) out = { ok: true, stdout: JSON.stringify(nav.json || {}) };
    }
    if (!out) {
        const created = await camofoxApi("/tabs", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ userId: user, sessionKey: "default", url: target || DEFAULT_URL }),
            timeoutMs: 45_000,
        }).catch(() => null);
        if (created?.ok && created.json?.tabId) setOwner(created.json.tabId, USER_OWNER);
        out = { ok: !!created?.ok, stdout: JSON.stringify(created?.json || {}), stderr: created?.ok ? "" : `status ${created?.status}` };
    }
    blog("openBrowser", { user, target, ok: out.ok, hadTabs: tabs?.length ?? null });
    if (!out.ok) {
        // API 경로가 실패하면 CLI로 한 번 더 시도한다. 서버가 아예 안 떠 있을 때 CLI가 기동한다.
        out = await runFile("camofox", ["open", target || DEFAULT_URL, "--user", user, "--format", "json"], env);
    }
    // Firefox가 기억한 마지막 창 위치가 화면 밖일 수 있어 공유 화면 안으로 맞춘다.
    await fitBrowserWindow(sess.display, display.geometryDims(sess.geometry));
    setBrowserWindowOpen(true);
    return {
        ok: out.ok,
        user,
        display: sess.display,
        output: (out.stdout || out.stderr || "").slice(0, 4000),
    };
}

// 공유 디스플레이에 뜬 camoufox 창들. 탭 툴팁처럼 작은 창도 같은 클래스로 잡히므로
// 제목과 크기를 함께 읽어 진짜 브라우저 창을 가려낸다.
async function camoufoxWindows(displayNum) {
    const env = { ...process.env, DISPLAY: `:${displayNum}` };
    const found = await runFile("xdotool", ["search", "--onlyvisible", "--class", "camoufox"], env, 8_000);
    if (!found.stdout.trim()) {
        if (found.code === -1 || found.stderr.trim()) return null; // 판별 불가
        return []; // 창 없음
    }
    const windows = [];
    for (const id of found.stdout
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)) {
        const [name, geo] = await Promise.all([
            runFile("xdotool", ["getwindowname", id], env, 5_000),
            runFile("xdotool", ["getwindowgeometry", "--shell", id], env, 5_000),
        ]);
        const read = (key) => Number(new RegExp(`^${key}=(-?\\d+)$`, "m").exec(geo.stdout)?.[1]);
        const w = read("WIDTH");
        const h = read("HEIGHT");
        if (!w || !h) continue;
        windows.push({ id, title: name.stdout.trim(), x: read("X"), y: read("Y"), w, h, area: w * h });
    }
    return windows;
}

// 진짜 브라우저 창: 페이지 제목이 붙은 창(제목 뒤에 Camoufox가 붙는 창) 중 가장 큰 창.
// 제목이 아직 없는 페이지라면 충분히 큰 창(가로 150, 세로 100 이상) 중 가장 큰 창을 쓴다.
function mainBrowserWindow(windows) {
    if (!windows?.length) return null;
    const titled = windows.filter((w) => /[—-] Camoufox$/.test(w.title));
    const pool = titled.length ? titled : windows.filter((w) => w.w >= 150 && w.h >= 100);
    return pool.sort((a, b) => b.area - a.area)[0] || null;
}

// 브라우저 창이 실제로 떠 있는지. 툴팁만 있으면 없는 것으로 본다.
async function browserWindowVisible(displayNum) {
    const windows = await camoufoxWindows(displayNum);
    if (windows === null) return null;
    return Boolean(mainBrowserWindow(windows));
}

// 브라우저 창을 공유 화면 안쪽 (0,0)에 맞춘다. Firefox는 마지막 창 위치와 크기를 프로필에 기억해
// 화면 밖(오른쪽 아래 등)에 열리는 경우가 있는데, 그러면 탭은 열려 있는데 창이 안 보여 "닫힌 것"처럼 된다.
// 같은 클래스로 잡히는 탭 툴팁 창은 건드리지 않는다.
export async function fitBrowserWindow(displayNum, dims) {
    const env = { ...process.env, DISPLAY: `:${displayNum}` };
    // Firefox는 시작 직후에 프로필에 기억한 마지막 창 위치를 다시 적용한다. 한 번 옮긴 뒤
    // 잠깐 기다렸다가 확인하고, 되돌아갔으면 다시 옮긴다.
    for (let attempt = 0; attempt < 4; attempt++) {
        let win = null;
        for (let i = 0; i < 12 && !win; i++) {
            win = mainBrowserWindow(await camoufoxWindows(displayNum));
            if (!win) await display.sleep(250);
        }
        if (!win) return false;
        const needsMove = win.x !== 0 || win.y !== 0;
        const needsSize = Boolean(dims?.w && dims?.h) && (win.w !== dims.w || win.h !== dims.h);
        if (!needsMove && !needsSize) return true;
        if (needsMove) await runFile("xdotool", ["windowmove", win.id, "0", "0"], env, 5_000);
        if (needsSize) await runFile("xdotool", ["windowsize", win.id, String(dims.w), String(dims.h)], env, 5_000);
        await display.sleep(500);
    }
    return true;
}

// 화면을 열 때 빈 데스크톱이 보이지 않게 브라우저 창을 띄운다.
// 화면에 이미 창이 떠 있으면(사용자가 무엇을 열어 두었든) 건드리지 않는다.
let browserInflight = false;

export async function ensureBrowserWindow() {
    if (browserInflight) return;
    browserInflight = true;
    try {
        if (!(await hasCamofox())) {
            setBrowserWindowOpen(false);
            return;
        }
        const sess = display.loadSession();
        if (!sess) {
            setBrowserWindowOpen(false);
            return;
        }
        const dims = display.geometryDims(sess.geometry);
        const visible = await browserWindowVisible(sess.display);
        setBrowserWindowOpen(visible);
        // 창이 이미 보이면 fit을 다시 하지 않는다(3초마다 xdotool을 부르던 비용 제거).
        if (visible === true) return;
        // 판정은 전부 직접 HTTP로 한다. camofox health CLI 출력은 파싱 실패 여지가 있다.
        const user = camofoxUser();
        const health = await ensureCamofoxServer(sess.display);
        // 세션은 살아있는데 화면에 창이 없다. 창만 닫혔거나 세션이 다른
        // 디스플레이에 묶인 경우다. 같은 컨텍스트에 탭을 하나 열어 창을 되살린다.
        if ((health?.activeUserIds || []).includes(user) || (await camofoxUserTabs(user))?.length) {
            const made = await camofoxApi("/tabs", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ userId: user, sessionKey: "default" }),
                timeoutMs: 30_000,
            }).catch(() => null);
            blog("ensureBrowserWindow: reopen window", { user, ok: !!made?.ok });
            await fitBrowserWindow(sess.display, dims);
            setBrowserWindowOpen(true);
            return;
        }
        blog("ensureBrowserWindow: launch", { user, serverUp: !!health, snap: readTabSnapshot(user).length });
        ensureProfilePrefs(user);
        // 탭 스냅샷이 있으면 빈 탭 트리거로 브라우저만 띄워 그 URL을 다시 연다.
        // 새로 만든 빈 탭은 안에서 바로 닫는다.
        if (readTabSnapshot(user).length && (await restoreBrowserSession())) {
            await fitBrowserWindow(sess.display, dims);
            setBrowserWindowOpen(true);
            return;
        }
        await openBrowser("");
        await fitBrowserWindow(sess.display, dims);
        setBrowserWindowOpen(true);
    } finally {
        browserInflight = false;
    }
}

// URL 없는 탭 생성으로 브라우저만 띄우고 저장해 둔 스냅샷 URL을 다시 연다.
// 같은 URL 탭이 여럿이어도(사용자와 에이전트가 각각 연 경우 등) 모두 다시 연다.
// 마지막에 트리거용 빈 탭은 닫아 복원된 탭만 남기고, 소유자도 스냅샷에서 되살린다.
async function restoreBrowserSession() {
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

// 에이전트를 지울 때 그 에이전트가 연 탭만 닫고 PTY를 정리한다.
// 모두가 함께 쓰는 프로필(로그인, 쿠키)은 건드리지 않는다.
export async function purgeAgentComputer(agentId) {
    killSession(agentId);
    const owner = agentOwner(agentId);
    const user = camofoxUser();
    let closed = 0;
    for (const tab of (await camofoxUserTabs(user)) || []) {
        const tabId = tab.tabId || tab.targetId;
        if (!tabId || entryOf(tabId)?.owner !== owner) continue;
        const r = await camofoxApi(`/tabs/${encodeURIComponent(tabId)}`, {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ userId: user }),
            timeoutMs: 10_000,
        }).catch(() => null);
        if (!r?.ok) continue;
        forgetTab(tabId);
        closed += 1;
    }
    blog("purgeAgentComputer", { agentId, owner, closed });
}
