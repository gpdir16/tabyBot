import * as display from "../computer/display.js";
import { evaluate, locateTabWindow, tabScreenshot, xdo } from "../web/computer/windows.js";

const CHALLENGE_RE = /Performing security verification|Verify you are human|Just a moment\.\.\.|challenges\.cloudflare\.com/i;
const CHALLENGE_HINT =
    'This tab is showing a Cloudflare security check. Reopening the URL or calling the API again will not get past it. Click the checkbox now by calling the `browser_click` tool with `target: "turnstile"` (no coordinates needed), then check the returned title and screenshot.';

export function withChallengeHint(result) {
    if (!result || typeof result !== "object" || !CHALLENGE_RE.test(JSON.stringify(result))) return result;
    return { ...result, hint: CHALLENGE_HINT };
}

export function withTerminalChallengeHint(args, result) {
    const command = String(args?.command || result?.cmd || "");
    return /\bcamofox\b/.test(command) ? withChallengeHint(result) : result;
}

const LOCATE_TURNSTILE = `(() => {
    const shown = (r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    const box = (r, via) => ({ left: r.left, top: r.top, width: r.width, height: r.height, via });
    for (const f of document.querySelectorAll("iframe")) {
        const r = f.getBoundingClientRect();
        if (/challenges\\.cloudflare\\.com|turnstile/i.test(f.src || "") && shown(r)) return box(r, "iframe");
    }
    for (const input of document.querySelectorAll('input[name="cf-turnstile-response"], input[id^="cf-chl-widget"]')) {
        for (let el = input.parentElement; el && el !== document.body; el = el.parentElement) {
            const r = el.getBoundingClientRect();
            if (r.height >= 50 && r.height <= 90 && r.width >= 250 && shown(r)) return box(r, "response");
        }
    }
    if (![...document.scripts].some((s) => /challenges\\.cloudflare\\.com|turnstile/i.test(s.src || ""))) return null;
    let found = null;
    for (const el of document.querySelectorAll("div, span, label")) {
        const r = el.getBoundingClientRect();
        if (r.width >= 280 && r.width <= 320 && r.height >= 60 && r.height <= 80 && shown(r)) found = box(r, "box");
    }
    return found;
})()`;
const TURNSTILE_CHECKBOX_X = 24;
const SETTLE_MS = 1500;

async function pointerAt(displayNum) {
    const r = await xdo(displayNum, ["getmouselocation", "--shell"], { stdout: true });
    const x = Number(r.stdout.match(/X=(\d+)/)?.[1]);
    const y = Number(r.stdout.match(/Y=(\d+)/)?.[1]);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

async function glideTo(displayNum, to) {
    const from = (await pointerAt(displayNum)) || { x: Math.max(0, to.x - 120), y: Math.max(0, to.y + 80) };
    const steps = 12;
    for (let i = 1; i <= steps; i++) {
        const t = 1 - (1 - i / steps) ** 3;
        const jitter = i < steps ? Math.round((Math.random() - 0.5) * 3) : 0;
        await xdo(displayNum, [
            "mousemove",
            String(Math.round(from.x + (to.x - from.x) * t) + jitter),
            String(Math.round(from.y + (to.y - from.y) * t) + jitter),
        ]);
        await display.sleep(15 + Math.round(Math.random() * 15));
    }
}

let queue = Promise.resolve();

export function clickAtPoint(user, tabs, args) {
    const run = queue.then(() => clickOnce(user, tabs, args || {}));
    queue = run.catch(() => {
        // 실패한 클릭이 다음 클릭을 막지 않게 한다
    });
    return run;
}

async function findTurnstile(user, tabs) {
    for (const tab of tabs) {
        const widget = await evaluate(user, tab.tabId, LOCATE_TURNSTILE).catch(() => null);
        if (widget) return { tab, widget };
    }
    return null;
}

async function clickOnce(user, tabs, args) {
    const target = args.target === "turnstile" ? "turnstile" : "";
    let x = Number(args.x);
    let y = Number(args.y);
    if (!target && (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0)) {
        return { error: 'Pass ref, selector, numeric x and y (>= 0), or target: "turnstile".' };
    }
    const sess = display.loadSession();
    if (!sess) return { error: "The shared display is not running." };

    let tab = tabs[0];
    let widget = null;
    if (target) {
        const found = await findTurnstile(user, tabs);
        if (!found) {
            return {
                error: "No Cloudflare checkbox is visible on any open tab. If the page already passed, continue with it. Otherwise take browser_screenshot and pass x and y.",
                tabs: tabs.map((t) => ({ tab_id: t.tabId, url: t.url })),
            };
        }
        ({ tab, widget } = found);
    }
    const win = await locateTabWindow(user, tab.tabId, sess.display);
    if (win.error) return win;
    if (widget) {
        x = Math.round((widget.left + Math.min(TURNSTILE_CHECKBOX_X, widget.width / 2)) * win.scale);
        y = Math.round((widget.top + widget.height / 2) * win.scale);
    }

    const { w: screenW, h: screenH } = display.geometryDims(sess.geometry);
    let screenX = Math.round(win.left * win.scale + x);
    let screenY = Math.round(win.top * win.scale + y);
    const shiftX = screenX >= screenW ? screenX - Math.round(screenW / 2) : 0;
    const shiftY = screenY >= screenH ? screenY - Math.round(screenH / 2) : 0;
    await xdo(sess.display, ["windowraise", win.windowId]);
    let origin = null;
    if (shiftX || shiftY) {
        const geo = await xdo(sess.display, ["getwindowgeometry", "--shell", win.windowId], { stdout: true });
        origin = { x: Number(geo.stdout.match(/X=(-?\d+)/)?.[1]) || 0, y: Number(geo.stdout.match(/Y=(-?\d+)/)?.[1]) || 0 };
        await xdo(sess.display, ["windowmove", win.windowId, String(origin.x - shiftX), String(origin.y - shiftY)]);
        screenX -= shiftX;
        screenY -= shiftY;
    }
    await display.sleep(150);

    const button = [1, 2, 3].includes(Number(args.button)) ? String(args.button) : "1";
    await glideTo(sess.display, { x: screenX, y: screenY });
    await display.sleep(60 + Math.round(Math.random() * 80));
    const clicks = args.double ? 2 : 1;
    let ok = true;
    for (let i = 0; i < clicks; i++) {
        const down = await xdo(sess.display, ["mousedown", button]);
        await display.sleep(50 + Math.round(Math.random() * 60));
        const up = await xdo(sess.display, ["mouseup", button]);
        ok = ok && down.ok && up.ok;
        if (i + 1 < clicks) await display.sleep(90);
    }

    await display.sleep(SETTLE_MS);
    if (origin) await xdo(sess.display, ["windowmove", win.windowId, String(origin.x), String(origin.y)]);
    const result = { ok, tab_id: tab.tabId, x, y };
    if (target) result.target = target;
    const title = await evaluate(user, tab.tabId, "document.title").catch(() => null);
    if (typeof title === "string") result.title = title;
    const shot = await tabScreenshot(user, tab.tabId);
    if (shot) {
        result.__image = shot;
        result.screenshot_path = shot;
    }
    return result;
}
