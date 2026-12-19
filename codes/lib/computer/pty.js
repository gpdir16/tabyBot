import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { USER_DIR, CODES_DIR, agentWorkDir } from "../paths.js";
import { isDockerRuntime } from "../runtime.js";
import { loadAgentConfig } from "../config-loader.js";
import { camofoxUser, camofoxEnv } from "./camofox-user.js";

const BRIDGE = path.join(CODES_DIR, "lib", "computer", "pty-bridge.py");
const BACKLOG_CAP = 256 * 1024;
const sessions = new Map(); // agentId → session

function pickShell() {
    if (process.env.SHELL && fs.existsSync(process.env.SHELL)) return process.env.SHELL;
    for (const sh of ["/bin/bash", "/bin/zsh", "/bin/sh"]) {
        if (fs.existsSync(sh)) return sh;
    }
    return "/bin/sh";
}

function buildEnv() {
    return camofoxEnv({
        ...process.env,
        HOME: isDockerRuntime() ? USER_DIR : process.env.HOME || USER_DIR,
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
        CAMOFOX_CLI_USER: camofoxUser(),
    });
}

function appendBacklog(sess, chunk) {
    sess.backlog.push(chunk);
    sess.backlogSize += chunk.length;
    while (sess.backlogSize > BACKLOG_CAP && sess.backlog.length) sess.backlogSize -= sess.backlog.shift().length;
}

function broadcast(sess, data) {
    for (const conn of [...sess.clients]) {
        try {
            conn.send(data);
        } catch {
            // 연결이 이미 끊겼으면 보낼 곳이 없으므로 무시한다
        }
    }
}

function broadcastJson(sess, obj) {
    for (const conn of [...sess.clients]) {
        try {
            conn.sendJson(obj);
        } catch {
            // 연결이 이미 끊겼으면 보낼 곳이 없으므로 무시한다
        }
    }
}

function spawnSession(sess) {
    const env = buildEnv();
    const cwd = sess.cwd;
    fs.mkdirSync(cwd, { recursive: true });

    let proc = null;
    if (fs.existsSync(BRIDGE)) {
        proc = spawn("python3", [BRIDGE, sess.shell, cwd, String(sess.cols), String(sess.rows)], {
            stdio: ["pipe", "pipe", "pipe", "pipe"],
            env,
        });
        sess.ctrl = proc.stdio[3];
        sess.mode = "pty";
    }
    if (!proc) {
        const args = process.platform === "darwin" ? ["-q", "/dev/null", sess.shell] : ["-qefc", sess.shell, "/dev/null"];
        proc = spawn("script", args, { stdio: ["pipe", "pipe", "pipe"], env, cwd });
        sess.ctrl = null;
        sess.mode = "script";
    }
    sess.proc = proc;
    sess.dead = false;
    sess.exitCode = null;

    proc.stdout.on("data", (chunk) => {
        if (sess.proc !== proc) return;
        appendBacklog(sess, chunk);
        broadcast(sess, chunk);
    });
    proc.stderr.on("data", (chunk) => {
        const msg = chunk.toString().trim();
        if (msg) console.error(`tabyBot pty(${sess.agentId}): ${msg.slice(0, 300)}`);
    });
    proc.on("error", (err) => {
        if (sess.proc !== proc) return;
        if (sess.mode === "pty" && err?.code === "ENOENT" && !sess.everHadData) {
            sess.mode = null;
            sess.proc = null;
            spawnSessionFallback(sess, env);
            return;
        }
        sess.dead = true;
        broadcastJson(sess, { type: "exit", detail: String(err?.message || err) });
    });
    proc.on("close", (code) => {
        if (sess.proc !== proc) return;
        sess.dead = true;
        sess.exitCode = code;
        broadcastJson(sess, { type: "exit", code });
    });
}

function spawnSessionFallback(sess, env) {
    const args = process.platform === "darwin" ? ["-q", "/dev/null", sess.shell] : ["-qefc", sess.shell, "/dev/null"];
    const proc = spawn("script", args, { stdio: ["pipe", "pipe", "pipe"], env, cwd: sess.cwd });
    sess.proc = proc;
    sess.ctrl = null;
    sess.mode = "script";
    sess.dead = false;
    proc.stdout.on("data", (chunk) => {
        if (sess.proc !== proc) return;
        appendBacklog(sess, chunk);
        broadcast(sess, chunk);
    });
    proc.on("close", (code) => {
        if (sess.proc !== proc) return;
        sess.dead = true;
        sess.exitCode = code;
        broadcastJson(sess, { type: "exit", code });
    });
    proc.on("error", (err) => {
        if (sess.proc !== proc) return;
        sess.dead = true;
        broadcastJson(sess, { type: "exit", detail: String(err?.message || err) });
    });
}

function getSession(agentId) {
    const key = String(agentId || "main");
    let sess = sessions.get(key);
    if (!sess) {
        sess = {
            agentId: key,
            shell: pickShell(),
            cwd: agentWorkDir(key),
            cols: 80,
            rows: 24,
            clients: new Set(),
            backlog: [],
            backlogSize: 0,
            proc: null,
            ctrl: null,
            dead: true,
            exitCode: null,
            mode: null,
            everHadData: false,
        };
        sessions.set(key, sess);
    }
    return sess;
}

function writeRaw(sess, data) {
    const proc = sess.proc;
    if (!proc || sess.dead || !proc.stdin?.writable) return;
    try {
        proc.stdin.write(data);
        sess.everHadData = true;
    } catch {
        // 연결이 이미 끊겼으면 보낼 곳이 없으므로 무시한다
    }
}

function writeCtrl(sess, obj) {
    if (sess.ctrl?.writable) {
        try {
            sess.ctrl.write(`${JSON.stringify(obj)}\n`);
            return true;
        } catch {
            // 연결이 이미 끊겼으면 보낼 곳이 없으므로 무시한다
        }
    }
    return false;
}

function resize(sess, requestedCols, requestedRows) {
    const cols = Math.max(2, Math.min(500, Math.round(requestedCols)));
    const rows = Math.max(1, Math.min(500, Math.round(requestedRows)));
    sess.cols = cols;
    sess.rows = rows;
    if (sess.dead) return;
    if (!writeCtrl(sess, { type: "resize", cols, rows })) {
        writeRaw(sess, `stty rows ${rows} cols ${cols}\n`);
    }
}

export function terminalEnabled() {
    return loadAgentConfig().terminalEnabled !== false;
}

export function attachTerminal(agentId, conn) {
    if (!terminalEnabled()) {
        conn.sendJson({ type: "error", error: "terminal_disabled" });
        conn.close(1008);
        return;
    }
    const sess = getSession(agentId);
    sess.clients.add(conn);

    if (sess.dead) spawnSession(sess);

    conn.sendJson({ type: "ready", cols: sess.cols, rows: sess.rows, shell: sess.shell, mode: sess.mode });
    for (const chunk of sess.backlog) {
        try {
            conn.send(chunk);
        } catch {
            // 연결이 이미 끊겼으면 보낼 곳이 없으므로 무시한다
        }
    }
    if (sess.dead && sess.exitCode != null) conn.sendJson({ type: "exit", code: sess.exitCode });

    conn.on("message", (data, isBinary) => {
        if (isBinary) {
            writeRaw(sess, data);
            return;
        }
        let msg;
        try {
            msg = JSON.parse(data);
        } catch {
            return;
        }
        if (msg?.type === "resize" && Number.isFinite(Number(msg.cols)) && Number.isFinite(Number(msg.rows))) {
            resize(sess, Number(msg.cols), Number(msg.rows));
        } else if (msg?.type === "input" && typeof msg.data === "string") {
            writeRaw(sess, msg.data);
        } else if (msg?.type === "restart") {
            killSession(sess.agentId);
            const fresh = getSession(sess.agentId);
            fresh.backlog = [];
            fresh.backlogSize = 0;
            fresh.clients.add(conn);
            spawnSession(fresh);
            conn.sendJson({ type: "ready", cols: fresh.cols, rows: fresh.rows, shell: fresh.shell, mode: fresh.mode });
        }
    });
    conn.on("close", () => {
        sess.clients.delete(conn);
    });
}

export function killSession(agentId) {
    const sess = sessions.get(String(agentId));
    if (!sess) return;
    sess.dead = true;
    for (const conn of [...sess.clients]) {
        try {
            conn.sendJson({ type: "exit" });
        } catch {
            // 연결이 이미 끊겼으면 보낼 곳이 없으므로 무시한다
        }
    }
    try {
        sess.proc?.kill("SIGHUP");
    } catch {
        // 이미 닫혔거나 정리된 대상이면 무시한다
    }
    const oldProc = sess.proc;
    setTimeout(() => {
        try {
            oldProc?.kill("SIGKILL");
        } catch {
            // 이미 닫혔거나 정리된 대상이면 무시한다
        }
    }, 1500);
}

export function killAllSessions() {
    for (const key of [...sessions.keys()]) killSession(key);
    sessions.clear();
}
