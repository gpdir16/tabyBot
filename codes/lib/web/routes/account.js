import { isDockerRuntime } from "../../runtime.js";
import { loadUserConfig } from "../../config-loader.js";
import { isConfigReady } from "../../onboarding.js";
import { getRunningVersion } from "../../update/store.js";
import { DEFAULT_AGENT_NAME, firstAgent } from "../../agents-store.js";
import * as accountAuth from "../auth.js";
import { clearCodexTokens, hasCodexAuth, pollDeviceFlow, startDeviceFlow } from "../../llm/codex-tokens.js";
import { clearGrokTokens, hasGrokAuth, pollGrokDeviceFlow, startGrokDeviceFlow } from "../../llm/grok-tokens.js";
import {
    clearGithubCopilotTokens,
    hasGithubCopilotAuth,
    pollGithubCopilotDeviceFlow,
    startGithubCopilotDeviceFlow,
} from "../../llm/github-copilot-tokens.js";
import { getClaudeAuthStatus } from "../../llm/claude-agent-client.js";
import { cancelClaudeLogin, startClaudeLogin, submitClaudeLoginCode } from "../../llm/claude-login.js";
import { emit } from "../bus.js";
import { removeAllSubscriptions } from "../push.js";

function registerBootstrapRoutes(router) {
    router.add("GET", "/api/bootstrap", (ctx) => {
        const config = loadUserConfig();
        ctx.json200({
            version: getRunningVersion() || process.env.TABYBOT_VERSION || "dev",
            dockerRuntime: isDockerRuntime(),
            configured: isConfigReady(),
            language: config.language || "en",
            agentName: firstAgent()?.name || DEFAULT_AGENT_NAME,
            authRequired: accountAuth.hasAccount(),
            account: accountAuth.accountInfo()?.username || null,
        });
    });
}

// 로그인 스로틀의 출발지 키. X-Forwarded-For는 loopback 프록시에서 온 요청에만 신뢰한다.
function clientKey(req) {
    const remote = String(req.socket?.remoteAddress || "");
    const localProxy = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
    const xff = String(req.headers["x-forwarded-for"] || "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
        .at(-1);
    return (localProxy && xff) || remote || "unknown";
}

function respond(ctx, result) {
    if (!result.error) return ctx.json200(result);
    const status = result.error === "unauthorized" || result.error === "no_account" ? 401 : 400;
    return ctx.sendJson(status, { error: result.error });
}

function registerLoginRoutes(router) {
    router.add("GET", "/api/account/state", (ctx) => {
        const has = accountAuth.hasAccount();
        const authed = has ? Boolean(accountAuth.resolveSession(ctx.token)) : true;
        const info = authed ? accountAuth.accountInfo() : null;
        ctx.json200({
            hasAccount: has,
            authed,
            username: info?.username || null,
            createdAt: info?.createdAt || null,
            sessionCount: info?.sessions ?? null,
            twoFactor: info?.twoFactor || null,
        });
    });

    router.add("POST", "/api/account/setup", async (ctx) => {
        const body = await ctx.json(8192);
        const result = accountAuth.createAccount({ username: body.username, password: body.password });
        if (result.error === "account_exists") return ctx.json409("account_exists");
        if (result.error) return ctx.json400(result.error);
        const session = accountAuth.createSession();
        ctx.json200({ ok: true, username: result.account.username, ...session });
    });

    router.add("POST", "/api/account/login", async (ctx) => {
        const body = await ctx.json(8192);
        const result = await accountAuth.login({ key: clientKey(ctx.req), username: body.username, password: body.password });
        if (result.error === "too_many_attempts") {
            ctx.res.setHeader("Retry-After", String(result.retryAfter));
            return ctx.sendJson(429, { error: "too_many_attempts", retryAfter: result.retryAfter });
        }
        if (result.error) return ctx.json400(result.error);
        if (result.twoFactorRequired) {
            return ctx.json200({
                ok: true,
                twoFactorRequired: true,
                flow: result.flow,
                username: result.username,
                expiresAt: result.expiresAt,
            });
        }
        ctx.json200({ ok: true, username: result.account.username, ...result.session });
    });

    router.add("POST", "/api/account/login/2fa", async (ctx) => {
        const body = await ctx.json(8192);
        const result = await accountAuth.completeTwoFactor({ flow: body.flow, code: body.code });
        if (result.error === "too_many_attempts") {
            ctx.res.setHeader("Retry-After", String(result.retryAfter || 60));
            return ctx.sendJson(429, { error: "too_many_attempts", retryAfter: result.retryAfter || 60 });
        }
        if (result.error) return ctx.json400(result.error);
        ctx.json200({ ok: true, username: result.account.username, ...result.session });
    });

    router.add("POST", "/api/account/logout", (ctx) => {
        accountAuth.revokeSession(ctx.token);
        ctx.json200({ ok: true });
    });

    router.add("POST", "/api/account/logout-all", (ctx) => {
        accountAuth.revokeAllSessions();
        removeAllSubscriptions();
        ctx.json200({ ok: true });
    });

    router.add("PUT", "/api/account", async (ctx) => {
        const body = await ctx.json(8192);
        const result = accountAuth.updateAccount({
            currentPassword: body.currentPassword,
            username: body.username,
            password: body.password,
            keepToken: ctx.token,
        });
        if (result.error) return ctx.json400(result.error);
        if (typeof body.password === "string" && body.password.length > 0) removeAllSubscriptions();
        ctx.json200({ ok: true, account: result.account });
    });

    router.add("POST", "/api/account/2fa/totp/start", async (ctx) => {
        const body = await ctx.json(8192);
        respond(ctx, accountAuth.startTotpSetup({ password: body.password, session: accountAuth.resolveSession(ctx.token) }));
    });

    router.add("POST", "/api/account/2fa/totp/enable", async (ctx) => {
        const body = await ctx.json(8192);
        respond(ctx, accountAuth.enableTotp({ code: body.code, session: accountAuth.resolveSession(ctx.token), keepToken: ctx.token }));
    });

    router.add("POST", "/api/account/2fa/totp/disable", async (ctx) => {
        const body = await ctx.json(8192);
        respond(ctx, accountAuth.disableTotp({ password: body.password }));
    });
}

function registerOauthRoutes(router) {
    router.add("GET", "/api/auth/status", (ctx) => {
        ctx.json200({ codex: hasCodexAuth(), grok: hasGrokAuth(), "github-copilot": hasGithubCopilotAuth() });
    });

    router.add("GET", "/api/auth/claude/status", async (ctx) => {
        ctx.json200(await getClaudeAuthStatus());
    });

    router.add("POST", "/api/auth/claude/login/start", async (ctx) => {
        try {
            const done = (result) => emit({ type: "oauth_done", kind: "claude", ok: result.ok, detail: result.detail });
            ctx.json200(await startClaudeLogin({ onDone: done }));
        } catch (err) {
            ctx.json400(err?.message || String(err));
        }
    });

    router.add("POST", "/api/auth/claude/login/code", async (ctx) => {
        try {
            const body = await ctx.json();
            ctx.json200(await submitClaudeLoginCode(body?.code));
        } catch (err) {
            ctx.json400(err?.message || String(err));
        }
    });

    router.add("POST", "/api/auth/claude/login/cancel", (ctx) => {
        cancelClaudeLogin();
        ctx.json200({ ok: true });
    });

    router.add("POST", "/api/auth/:kind/start", async (ctx) => {
        const kind = ctx.params.kind;
        if (kind !== "codex" && kind !== "grok" && kind !== "github-copilot") return ctx.json404();
        try {
            ctx.json200(await startOauthLogin(kind));
        } catch (err) {
            ctx.json400(err?.message || String(err));
        }
    });

    router.add("POST", "/api/auth/:kind/cancel", (ctx) => {
        const kind = ctx.params.kind;
        if (kind !== "codex" && kind !== "grok" && kind !== "github-copilot") return ctx.json404();
        cancelOauthLogin(kind);
        ctx.json200({ ok: true });
    });
}

const activeOauthLogins = new Map();

async function startOauthLogin(kind) {
    const prev = activeOauthLogins.get(kind);
    if (prev) prev.abort.abort();
    if (kind === "codex") clearCodexTokens();
    else if (kind === "grok") clearGrokTokens();
    else clearGithubCopilotTokens();

    const flow = kind === "codex" ? await startDeviceFlow() : kind === "grok" ? await startGrokDeviceFlow() : await startGithubCopilotDeviceFlow();

    const abort = new AbortController();
    activeOauthLogins.set(kind, { abort });

    const poller =
        kind === "codex"
            ? pollDeviceFlow({ deviceAuthId: flow.deviceAuthId, userCode: flow.userCode, intervalMs: flow.intervalMs, signal: abort.signal })
            : kind === "grok"
              ? pollGrokDeviceFlow({ deviceCode: flow.deviceCode, intervalMs: flow.intervalMs, expiresAt: flow.expiresAt, signal: abort.signal })
              : pollGithubCopilotDeviceFlow({
                    deviceCode: flow.deviceCode,
                    intervalMs: flow.intervalMs,
                    expiresAt: flow.expiresAt,
                    signal: abort.signal,
                });
    poller
        .then(() => emit({ type: "oauth_done", kind, ok: true }))
        .catch((err) => {
            if (!abort.signal.aborted) emit({ type: "oauth_done", kind, ok: false, detail: err?.message || String(err) });
        })
        .finally(() => {
            if (activeOauthLogins.get(kind)?.abort === abort) activeOauthLogins.delete(kind);
        });

    return { userCode: flow.userCode, deviceUrl: flow.deviceUrl };
}

function cancelOauthLogin(kind) {
    const prev = activeOauthLogins.get(kind);
    if (prev) prev.abort.abort();
    activeOauthLogins.delete(kind);
}

export function registerAccountRoutes(router) {
    registerBootstrapRoutes(router);
    registerLoginRoutes(router);
    registerOauthRoutes(router);
}
