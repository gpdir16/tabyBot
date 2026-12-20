import crypto from "node:crypto";
import { createWsServer } from "../ws.js";
import * as display from "../../computer/display.js";
import { attachTerminal, killAllSessions, terminalEnabled } from "../../computer/pty.js";
import { isDockerRuntime } from "../../runtime.js";
import { getAgent, getAgentByUuid, listAgents } from "../../agents-store.js";
import { hasRunningAgentSessions } from "../../agent/session.js";
import { agentIdOf, agentOwner, ownerOf } from "../../computer/browser-tabs.js";
import { camofoxUser } from "../../computer/camofox-user.js";
import { ensureBrowserWindow, openBrowser } from "./browser.js";
import { browserIdleMs, camofoxServerUp, startTabSnapshotter, stopCamofoxServer, touchBrowserActivity } from "./camofox.js";
import { setBrowserWindowOpen } from "../../computer/browser-window-state.js";
import { registerComputerFileRoutes } from "./files.js";
import { browserDataSummary, browserTabsSummary, clearBrowserData } from "./browser-data.js";
import { listOpenTabs, raiseTabWindow } from "./windows.js";

const FRAME_TARGET_MS = 90;

const FRAME_MIN_GAP_MS = 30;

const MAX_INPUT_MSG_BYTES = 64 * 1024;
const BROWSER_IDLE_STOP_MS = 10 * 60 * 1000;

let wsServer = null;

const screen = { clients: new Set(), timer: null, busy: false, lastHash: "" };

async function screenTick() {
    if (!screen.clients.size) return;
    if (screen.busy) return;
    const sess = display.loadSession();
    if (!sess) {
        for (const conn of [...screen.clients]) conn.sendJson({ type: "inactive" });
        return;
    }
    screen.busy = true;
    const r = await display.screenshotJpegBuf(sess, 72);
    screen.busy = false;
    if (!r.ok || !r.jpeg?.length) return;
    const hash = crypto.createHash("md5").update(r.jpeg).digest("hex");
    if (hash === screen.lastHash) return;
    screen.lastHash = hash;
    for (const conn of [...screen.clients]) {
        try {
            conn.send(r.jpeg);
        } catch {
            // 연결이 이미 끊겼으면 보낼 곳이 없으므로 무시한다
        }
    }
}

async function screenLoop() {
    while (screen.clients.size) {
        const t0 = Date.now();
        await screenTick();
        const wait = Math.max(FRAME_MIN_GAP_MS, FRAME_TARGET_MS - (Date.now() - t0));
        await new Promise((res) => setTimeout(res, wait));
    }
    screen.timer = null;
}

async function handleScreenConn(conn) {
    if (!isDockerRuntime()) {
        conn.sendJson({ type: "error", error: "docker_only" });
        conn.close();
        return;
    }
    const r = await display.ensureSession();
    if (r.error) {
        conn.sendJson({ type: "error", error: r.error });
        conn.close();
        return;
    }
    const sess = r.sess;
    process.env.DISPLAY = `:${sess.display}`;
    const dims = display.geometryDims(sess.geometry);
    conn.sendJson({ type: "ready", display: sess.display, width: dims.w, height: dims.h });
    screen.clients.add(conn);
    screen.lastHash = "";
    touchBrowserActivity();
    if (!screen.timer) {
        screen.timer = true;
        void screenLoop();
    }
    void ensureBrowserWindow();

    const inputQueue = [];
    let inputBusy = false;
    async function pumpInput() {
        if (inputBusy) return;
        inputBusy = true;
        try {
            while (inputQueue.length) {
                let msg = inputQueue.shift();
                if (msg.type === "move") while (inputQueue.length && inputQueue[0].type === "move") msg = inputQueue.shift();
                const cur = display.loadSession();
                if (!cur) {
                    inputQueue.length = 0;
                    return;
                }
                await display.sendInput(cur, msg);
                screen.lastHash = "";
            }
        } finally {
            inputBusy = false;
        }
        void screenTick();
    }
    conn.on("message", (data, isBinary) => {
        if (isBinary || !data || data.length > MAX_INPUT_MSG_BYTES) return;
        let msg;
        try {
            msg = JSON.parse(data);
        } catch {
            return;
        }
        inputQueue.push(msg);
        void pumpInput();
    });
    conn.on("close", () => {
        screen.clients.delete(conn);
        touchBrowserActivity();
    });
}

function handleTerminalConn(conn, url) {
    const id = url.searchParams.get("agent") || "";
    const agent = getAgent(id) || getAgentByUuid(id);
    if (!agent) {
        conn.sendJson({ type: "error", error: "unknown_agent" });
        conn.close(1008);
        return;
    }
    attachTerminal(agent.id, conn);
}

export function initComputerWs(auth) {
    wsServer = createWsServer({ auth });
    wsServer.add("/ws/computer/screen", (conn, _req, _url) => void handleScreenConn(conn));
    wsServer.add("/ws/computer/terminal", (conn, _req, url) => handleTerminalConn(conn, url));
    return wsServer;
}

export function handleComputerUpgrade(req, socket, head) {
    wsServer.handleUpgrade(req, socket, head);
}

export function dropRevokedComputerConns() {
    wsServer?.dropRevoked();
}

export function shutdownComputer() {
    killAllSessions();
}

function statusPayload() {
    const sess = display.loadSession();
    const dims = display.geometryDims(sess?.geometry);
    return {
        docker: isDockerRuntime(),
        screen: sess ? { active: true, display: sess.display, width: dims.w, height: dims.h, apps: (sess.apps || []).length } : { active: false },
        terminal: terminalEnabled(),
    };
}

let browserKeepTimer = null;

export function shouldStopIdleBrowser({ clientCount, agentRunning, idleMs }) {
    return clientCount === 0 && !agentRunning && idleMs >= BROWSER_IDLE_STOP_MS;
}

function startBrowserKeepAlive() {
    if (browserKeepTimer) return;
    const check = async () => {
        if (!isDockerRuntime()) return;
        if (!(await camofoxServerUp())) {
            setBrowserWindowOpen(false);
            return;
        }
        if (
            shouldStopIdleBrowser({
                clientCount: screen.clients.size,
                agentRunning: hasRunningAgentSessions(),
                idleMs: browserIdleMs(),
            })
        ) {
            if (await stopCamofoxServer()) setBrowserWindowOpen(false);
            return;
        }
        await ensureBrowserWindow();
    };
    browserKeepTimer = setInterval(() => void check(), 5_000);
    browserKeepTimer.unref?.();
    void check();
}

export function registerComputerRoutes(router) {
    startTabSnapshotter();
    startBrowserKeepAlive();
    registerComputerFileRoutes(router);
    router.add("GET", "/api/computer/status", (ctx) => {
        ctx.json200(statusPayload());
    });

    router.add("POST", "/api/computer/screen/start", async (ctx) => {
        if (!isDockerRuntime()) return ctx.json400("docker_only");
        const body = await ctx.json().catch(() => ({}));
        const r = await display.ensureSession(body?.geometry);
        if (r.error) return ctx.json400(r.error);
        process.env.DISPLAY = `:${r.sess.display}`;
        ctx.json200(statusPayload());
    });

    router.add("POST", "/api/computer/screen/stop", async (ctx) => {
        await display.closeSession();
        ctx.json200(statusPayload());
    });

    router.add("GET", "/api/computer/windows", async (ctx) => {
        const tabs = (await listOpenTabs(camofoxUser())) || [];
        const shared = camofoxUser();
        const names = new Map(listAgents().map((a) => [agentOwner(a.id), a.name || a.id]));
        const profiles = new Map();
        for (const tab of tabs) {
            if (!profiles.has(tab.user)) profiles.set(tab.user, { user: tab.user, name: tab.user === shared ? "" : tab.user, tabs: [] });
            const owner = tab.user === shared ? ownerOf(tab.tabId) : "legacy";
            profiles.get(tab.user).tabs.push({
                tabId: tab.tabId,
                title: tab.title,
                url: tab.url,
                owner,
                ownerName: tab.user === shared ? names.get(owner) || agentIdOf(owner) : tab.user,
            });
        }
        ctx.json200({ profiles: [...profiles.values()] });
    });

    router.add("POST", "/api/computer/windows/raise", async (ctx) => {
        if (!isDockerRuntime()) return ctx.json400("docker_only");
        const body = await ctx.json().catch(() => ({}));
        const user = String(body?.user || "");
        const tabId = String(body?.tabId || "");
        if (!(await listOpenTabs(camofoxUser()))?.some((t) => t.user === user && t.tabId === tabId)) return ctx.json404();
        const r = await raiseTabWindow(user, tabId);
        if (r.error) return ctx.json400(r.error);
        ctx.json200(r);
    });

    router.add("POST", "/api/computer/browser/open", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        const r = await openBrowser(body?.url);
        if (r.error === "docker_only") return ctx.json400("docker_only");
        if (r.error === "camofox_missing") return ctx.json400("camofox_missing");
        if (r.error) return ctx.json400(typeof r.error === "string" ? r.error : "browser_open_failed");
        ctx.json200(r);
    });

    router.add("GET", "/api/browser/data", async (ctx) => {
        ctx.json200(await browserDataSummary());
    });

    router.add("GET", "/api/browser/tabs", async (ctx) => {
        ctx.json200(await browserTabsSummary());
    });

    router.add("POST", "/api/browser/data/clear", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        const r = await clearBrowserData(String(body?.target || ""));
        if (r.error) return ctx.json400(r.error);
        ctx.json200(r);
    });
}
