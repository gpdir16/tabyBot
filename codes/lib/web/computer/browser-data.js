// 설정 > 브라우저의 데이터 관리. 모두가 함께 쓰는 camofox 프로필(로그인, 쿠키)과 다운로드의
// 크기를 보여 주고, 요청한 데이터를 실제로 삭제한다. 탭 수는 장부가 아니라 브라우저에서 직접 읽는다.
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

// 설정 > 저장공간이 쓸 경로들(프로필·다운로드·추적·쿠키).
export function browserPaths() {
    return pathsOf(camofoxUser());
}

// 디렉터리 전체 크기. 읽는 사이 사라진 파일과 심볼릭 링크는 건너뛴다.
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

// 사용자가 설정에서 비우기를 확인했으므로 되돌리지 않고 삭제한다.
function removePath(target) {
    try {
        fs.rmSync(target, { recursive: true, force: true });
        return true;
    } catch {
        return false;
    }
}

// 브라우저에서 지금 열려 있는 탭. 장부에 남은 값과 실제 탭이 다르면(GUI로 닫았거나 직접 열었거나)
// 이 조회가 장부를 실제 상태로 맞춘다.
async function liveTabs(user) {
    const tabs = await camofoxUserTabs(user);
    if (!tabs) return null;
    reconcile(tabs.map((t) => t.tabId || t.targetId).filter(Boolean));
    return tabs;
}

// 지금 브라우저가 실제로 창을 띄우고 있는지. camofox 서버가 살아 있어도 창이 닫혀 있으면
// 세션에 남은 탭을 "열린 탭"으로 세지 않는다. 그 탭은 창을 다시 띄울 때 복원된다.
async function liveState(user) {
    const health = await camofoxApi("/health", { timeoutMs: 3_000 }).catch(() => null);
    const serverUp = Boolean(health?.ok);
    // 도커에서는 창 유지 루프가 갱신한 캐시를 쓴다. 여기서 xdotool을 부르지 않는다.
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

// 설정 화면이 몇 초마다 물어보는 가벼운 상태(디렉터리 크기는 세지 않는다).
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
    // 닫은 탭이 다음 앱 시작 때 다시 열리지 않게 스냅샷도 비운다.
    saveTabSnapshot(user, []);
}

// target: "tabs" | "downloads" | "profile" | "all"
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
        removePath(p.traces); // 화면에는 없지만 전체 초기화에는 디버그 추적도 포함한다.
        removePath(p.profile);
        removePath(p.cookies);
        removed = true;
    } else {
        return { error: "unknown_target" };
    }

    return { ...(await summary(user)), cleared: target, removed };
}
