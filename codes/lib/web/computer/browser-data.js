import fs from "node:fs";
import path from "node:path";
import { USER_DIR } from "../../paths.js";
import { camofoxUser } from "../../computer/camofox-user.js";
import { clear as clearTabLedger, reconcile } from "../../computer/browser-tabs.js";
import { camofoxApi, camofoxProfilesDir, camofoxUserTabs, saveTabSnapshot } from "./camofox.js";
import { browserWindowOpen, setBrowserWindowOpen } from "../../computer/browser-window-state.js";
import { isDockerRuntime } from "../../runtime.js";

function pathsOf(user) {
    const downloads = process.env.CAMOFOX_DOWNLOADS_DIR || path.join(USER_DIR, "camofox", "downloads");
    const traces = process.env.CAMOFOX_TRACES_DIR || path.join(USER_DIR, "camofox", "traces");
    const cookies = process.env.CAMOFOX_COOKIES_DIR || path.join(USER_DIR, "camofox", "cookies");
    return {
        profile: path.join(camofoxProfilesDir(), user),
        downloads: path.join(downloads, encodeURIComponent(user)),
        traces,
        cookies: path.join(cookies, user),
    };
}

export function browserPaths() {
    return pathsOf(camofoxUser());
}

function dirSize(dir) {
    let total = 0;
    const stack = [dir];
    while (stack.length) {
        const dirPath = stack.pop();
        let entries;
        try {
            entries = fs.readdirSync(dirPath, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (entry.isSymbolicLink()) continue;
            const full = path.join(dirPath, entry.name);
            if (entry.isDirectory()) {
                stack.push(full);
                continue;
            }
            if (!entry.isFile()) continue;
            try {
                total += fs.statSync(full).size;
            } catch {
                // 읽는 사이 사라진 파일은 크기에서 뺀다
            }
        }
    }
    return total;
}

function removePath(target) {
    try {
        fs.rmSync(target, { recursive: true, force: true });
        return true;
    } catch {
        return false;
    }
}

async function liveTabs(user) {
    const tabs = await camofoxUserTabs(user);
    if (!tabs) return null;
    reconcile(tabs.map((t) => t.tabId || t.targetId).filter(Boolean));
    return tabs;
}

async function liveState(user) {
    const health = await camofoxApi("/health", { timeoutMs: 3_000 }).catch(() => null);
    const serverUp = Boolean(health?.ok);
    const cached = isDockerRuntime() ? browserWindowOpen() : null;
    const windowOpen = cached === null ? serverUp : cached;
    const tabs = windowOpen ? await liveTabs(user) : null;
    return { running: windowOpen, tabs: tabs ? tabs.length : 0 };
}

async function summary(user) {
    const p = pathsOf(user);
    const live = await liveState(user);
    return {
        ok: true,
        profile: user,
        running: live.running,
        tabs: live.tabs,
        sizes: {
            profile: dirSize(p.profile),
            downloads: dirSize(p.downloads),
        },
    };
}

export function browserDataSummary() {
    return summary(camofoxUser());
}

export async function browserTabsSummary() {
    const live = await liveState(camofoxUser());
    return { ok: true, running: live.running, tabs: live.tabs };
}

async function closeAllTabs(user) {
    for (const tab of (await camofoxUserTabs(user)) || []) {
        const tabId = tab.tabId || tab.targetId;
        if (!tabId) continue;
        await camofoxApi(`/tabs/${encodeURIComponent(tabId)}`, {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ userId: user }),
            timeoutMs: 10_000,
        }).catch(() => null);
    }
    clearTabLedger();
    saveTabSnapshot(user, []);
}

export async function clearBrowserData(target) {
    const user = camofoxUser();
    const p = pathsOf(user);
    let removed = false;

    if (target === "tabs") {
        await closeAllTabs(user);
        removed = true;
    } else if (target === "downloads") {
        removed = removePath(p.downloads);
    } else if (target === "profile") {
        // 로그인과 쿠키를 지우려면 먼저 브라우저 컨텍스트를 닫아 프로필 파일을 놓게 한다.
        await closeAllTabs(user);
        await camofoxApi(`/sessions/${encodeURIComponent(user)}`, { method: "DELETE", timeoutMs: 15_000 }).catch(() => null);
        setBrowserWindowOpen(false);
        removePath(p.profile);
        removePath(p.cookies);
        removed = true;
    } else if (target === "all") {
        await closeAllTabs(user);
        await camofoxApi(`/sessions/${encodeURIComponent(user)}`, { method: "DELETE", timeoutMs: 15_000 }).catch(() => null);
        setBrowserWindowOpen(false);
        removePath(p.downloads);
        removePath(p.traces);
        removePath(p.profile);
        removePath(p.cookies);
        removed = true;
    } else {
        return { error: "unknown_target" };
    }

    return { ...(await summary(user)), cleared: target, removed };
}
