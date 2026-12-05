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

export async function openBrowser(url) {
    if (!isDockerRuntime()) return { error: "docker_only" };
    if (!(await hasCamofox())) return { error: "camofox_missing" };
    const r = await display.ensureSession();
    if (r.error) return r;
    const sess = r.sess;
    process.env.DISPLAY = `:${sess.display}`;
    const env = camofoxEnv({ ...process.env, DISPLAY: `:${sess.display}`, HOME: USER_DIR });
    const user = camofoxUser();
    ensureProfilePrefs(user);
    const target = normalizeUrl(url);
    if (target && /^-/.test(target)) return { error: "bad_url" };

    let out = null;
    const tabs = await camofoxUserTabs(user);
    if (tabs?.length) {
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
        out = await runFile("camofox", ["open", target || DEFAULT_URL, "--user", user, "--format", "json"], env);
    }
    await fitBrowserWindow(sess.display, display.geometryDims(sess.geometry));
    setBrowserWindowOpen(true);
    return {
        ok: out.ok,
        user,
        display: sess.display,
        output: (out.stdout || out.stderr || "").slice(0, 4000),
    };
}

async function camoufoxWindows(displayNum) {
    const env = { ...process.env, DISPLAY: `:${displayNum}` };
    const found = await runFile("xdotool", ["search", "--onlyvisible", "--class", "camoufox"], env, 8_000);
    if (!found.stdout.trim()) {
        if (found.code === -1 || found.stderr.trim()) return null;
        return [];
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

function mainBrowserWindow(windows) {
    if (!windows?.length) return null;
    const titled = windows.filter((w) => /[—-] Camoufox$/.test(w.title));
    const pool = titled.length ? titled : windows.filter((w) => w.w >= 150 && w.h >= 100);
    return pool.sort((a, b) => b.area - a.area)[0] || null;
}

async function browserWindowVisible(displayNum) {
    const windows = await camoufoxWindows(displayNum);
    if (windows === null) return null;
    return Boolean(mainBrowserWindow(windows));
}

// Firefox는 마지막 창 위치와 크기를 프로필에 기억해 화면 밖에 열리는 경우가 있다.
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
        if (visible === true) return;
        const user = camofoxUser();
        const health = await ensureCamofoxServer(sess.display);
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
