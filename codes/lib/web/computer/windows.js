import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import * as display from "../../computer/display.js";
import { camofoxApi, camofoxBase, camofoxUserTabs } from "./camofox.js";

const SHOTS_DIR = "/tmp/tabybot-xvfb/screenshots";

export function xdo(displayNum, args, { stdout = false } = {}) {
    return new Promise((resolve) => {
        execFile("xdotool", args, { env: { ...process.env, DISPLAY: `:${displayNum}` }, timeout: 10_000 }, (err, out, stderr) => {
            resolve({ ok: !err, stdout: stdout ? String(out || "") : "", stderr: String(stderr || "") });
        });
    });
}

export async function evaluate(user, tabId, expression) {
    const r = await camofoxApi(`/tabs/${encodeURIComponent(tabId)}/evaluate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId: user, expression }),
        timeoutMs: 10_000,
    });
    if (!r.ok || r.json?.ok === false) throw new Error(r.json?.error || `evaluate failed (status ${r.status})`);
    return r.json?.result;
}

export async function tabScreenshot(user, tabId) {
    try {
        const res = await fetch(`${camofoxBase()}/tabs/${encodeURIComponent(tabId)}/screenshot?userId=${encodeURIComponent(user)}`, {
            signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) return null;
        fs.mkdirSync(SHOTS_DIR, { recursive: true });
        const file = path.join(SHOTS_DIR, `tab-${Date.now()}.png`);
        fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
        return file;
    } catch {
        return null;
    }
}

export async function listOpenTabs(ownUser = "") {
    const health = await camofoxApi("/health", { timeoutMs: 5_000 }).catch(() => null);
    const users = new Set([ownUser, ...(Array.isArray(health?.json?.activeUserIds) ? health.json.activeUserIds : [])].filter(Boolean));
    let reachable = Boolean(health?.ok);
    const tabs = [];
    for (const user of users) {
        const list = await camofoxUserTabs(user);
        if (!list) continue;
        reachable = true;
        for (const t of list) {
            const tabId = t.tabId || t.targetId;
            if (tabId) tabs.push({ user, tabId, url: t.url || "", title: t.title || "" });
        }
    }
    return reachable ? tabs : null;
}

export async function locateTabWindow(user, tabId, displayNum) {
    const marker = `tabybot-click-${crypto.randomBytes(6).toString("hex")}`;
    const info = await evaluate(
        user,
        tabId,
        `(() => { window.focus(); const title = document.title; document.title = ${JSON.stringify(marker)}; return { title, left: window.mozInnerScreenX, top: window.mozInnerScreenY, scale: window.devicePixelRatio || 1 }; })()`,
    );
    let windowId = "";
    try {
        for (let i = 0; i < 10 && !windowId; i++) {
            const ids = (await xdo(displayNum, ["search", "--class", "camoufox"], { stdout: true })).stdout.split("\n").filter(Boolean);
            for (const id of ids) {
                const name = await xdo(displayNum, ["getwindowname", id], { stdout: true });
                if (name.stdout.includes(marker)) {
                    windowId = id;
                    break;
                }
            }
            if (!windowId) await display.sleep(150);
        }
    } finally {
        await evaluate(user, tabId, `document.title = ${JSON.stringify(info?.title ?? "")}`).catch(() => {
            // 제목을 못 되돌려도 다음 페이지 이동 때 원래대로 바뀐다
        });
    }
    if (!windowId) return { error: "Could not find this tab's window on the shared display." };
    return { windowId: windowId.trim(), left: Number(info?.left) || 0, top: Number(info?.top) || 0, scale: Number(info?.scale) || 1 };
}

async function activateTab(user, tabId) {
    const r = await camofoxApi(`/tabs/${encodeURIComponent(tabId)}/activate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId: user }),
        timeoutMs: 15_000,
    }).catch(() => null);
    return Boolean(r?.ok && r.json?.ok !== false);
}

async function activeCamoufoxWindow(displayNum) {
    const active = (await xdo(displayNum, ["getactivewindow"], { stdout: true })).stdout.trim();
    if (!active) return "";
    const ids = (await xdo(displayNum, ["search", "--class", "camoufox"], { stdout: true })).stdout.split("\n").map((s) => s.trim());
    return ids.includes(active) ? active : "";
}

export async function raiseTabWindow(user, tabId) {
    const sess = display.loadSession();
    if (!sess) return { error: "screen_off" };
    const activated = await activateTab(user, tabId);
    const win = await locateTabWindow(user, tabId, sess.display).catch(() => null);
    let windowId = win?.windowId || "";
    if (!windowId && activated) windowId = await activeCamoufoxWindow(sess.display);
    if (!windowId) return { error: "window_not_found" };
    await xdo(sess.display, ["windowraise", windowId]);
    await xdo(sess.display, ["windowfocus", windowId]);
    return { ok: true };
}
