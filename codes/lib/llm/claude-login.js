import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { buildClaudeEnv, invalidateClaudeInfo } from "./claude-agent-client.js";

const require = createRequire(import.meta.url);
const SDK_PACKAGE = "@anthropic-ai/claude-agent-sdk";
const URL_TIMEOUT_MS = 20_000;
const LOGIN_TIMEOUT_MS = 10 * 60_000;
const CODE_REPLY_MS = 10_000;

let active = null;

function claudeBinary() {
    const { platform, arch } = process;
    const ext = platform === "win32" ? ".exe" : "";
    const musl = platform === "linux" && process.report?.getReport?.().header?.glibcVersionRuntime === undefined;
    const names =
        platform === "linux" ? (musl ? [`linux-${arch}-musl`, `linux-${arch}`] : [`linux-${arch}`, `linux-${arch}-musl`]) : [`${platform}-${arch}`];
    for (const name of names) {
        try {
            return require.resolve(`${SDK_PACKAGE}-${name}/claude${ext}`);
        } catch {
            // 이 플랫폼용 패키지가 없으면 다음 후보를 본다
        }
    }
    throw new Error("Claude CLI binary not found. Reinstall dependencies (npm install).");
}

function lastLine(text) {
    return text.trim().split("\n").filter(Boolean).pop() || "";
}

export function startClaudeLogin({ onDone, envOverride } = {}) {
    cancelClaudeLogin();
    const child = spawn(claudeBinary(), ["auth", "login"], {
        env: { ...buildClaudeEnv(envOverride), TERM: "dumb", NO_COLOR: "1" },
        stdio: ["pipe", "pipe", "pipe"],
    });
    const login = { child, stderr: "", cancelled: false, onStderr: null };
    active = login;
    const timer = setTimeout(() => child.kill(), LOGIN_TIMEOUT_MS);

    return new Promise((resolve, reject) => {
        let stdout = "";
        let settled = false;
        const urlTimer = setTimeout(() => fail(new Error("Claude CLI did not print a sign-in link.")), URL_TIMEOUT_MS);
        function fail(err) {
            if (settled) return;
            settled = true;
            clearTimeout(urlTimer);
            login.cancelled = true;
            child.kill();
            reject(err);
        }
        child.stdout.on("data", (chunk) => {
            stdout += chunk;
            const url = /visit:\s*(https:\/\/\S+)\s*\n/.exec(stdout)?.[1];
            if (!url || settled) return;
            settled = true;
            clearTimeout(urlTimer);
            resolve({ url });
        });
        child.stderr.on("data", (chunk) => {
            login.stderr = (login.stderr + chunk).slice(-2000);
            login.onStderr?.();
        });
        child.on("error", fail);
        child.on("exit", (code) => {
            clearTimeout(timer);
            if (active === login) active = null;
            invalidateClaudeInfo();
            login.onExit?.();
            if (!settled) return fail(new Error(lastLine(login.stderr) || "Claude CLI exited before sign-in started."));
            if (login.cancelled) return;
            onDone?.(code === 0 ? { ok: true } : { ok: false, detail: lastLine(login.stderr) || `claude auth login exited with code ${code}` });
        });
    });
}

export function submitClaudeLoginCode(code) {
    const login = active;
    const line = String(code || "")
        .replace(/\p{Cc}/gu, "")
        .trim()
        .slice(0, 4096);
    if (!login) throw new Error("No sign-in in progress. Start again.");
    if (!line) throw new Error("Code is empty.");

    login.stderr = "";
    return new Promise((resolve, reject) => {
        const done = (fn, value) => {
            clearTimeout(timer);
            login.onStderr = null;
            login.onExit = null;
            fn(value);
        };
        const timer = setTimeout(() => done(resolve, { ok: true, pending: true }), CODE_REPLY_MS);
        login.onStderr = () => done(reject, new Error(lastLine(login.stderr)));
        login.onExit = () => done(resolve, { ok: true, pending: false });
        login.child.stdin.write(`${line}\n`);
    });
}

export function cancelClaudeLogin() {
    if (!active) return;
    active.cancelled = true;
    active.child.kill();
    active = null;
}
