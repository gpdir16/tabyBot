/* tabyBot 웹 클라이언트: REST 클라이언트. 세션 토큰은 Authorization 헤더로 보낸다. */
((T) => {
    "use strict";

    const TOKEN_KEY = "tabybot.web.token";

    function getToken() {
        try {
            return localStorage.getItem(TOKEN_KEY) || "";
        } catch (_) {
            return "";
        }
    }
    function setToken(v) {
        try {
            if (v) localStorage.setItem(TOKEN_KEY, v);
            else localStorage.removeItem(TOKEN_KEY);
        } catch {
            // 저장소를 쓸 수 없는 환경(사생활 보호 모드 등)에서는 저장하지 않고 넘어간다
        }
    }

    class ApiError extends Error {
        constructor(status, payload, network) {
            super(network ? "network error" : `API error ${status}`);
            this.status = status || 0;
            this.payload = payload;
            this.network = !!network;
        }
    }

    function errorDetail(err) {
        if (err?.network) return T.i18n?.t("networkError") || "Network request failed. Check the server connection.";
        const payload = err?.payload;
        if (payload?.error === "not_configured") {
            const key = payload.reason === "model_missing" ? "modelRequired" : "providerRequired";
            return T.i18n?.t(key) || (key === "modelRequired" ? "Choose a model in Settings." : "Connect the selected provider in Settings.");
        }
        const detail =
            (typeof payload === "string" && payload) ||
            (typeof payload?.error === "string" && payload.error) ||
            payload?.error?.message ||
            payload?.message ||
            payload?.detail ||
            (err?.status ? `HTTP ${err.status}` : "");
        if (detail) return String(detail).replace(/\s+/g, " ").trim().slice(0, 500);
        if (err?.message && !/^API error \d+$/.test(err.message)) return String(err.message).slice(0, 500);
        return "Unknown error";
    }

    function errorText(err, fallback) {
        const detail = errorDetail(err);
        return detail ? `${fallback}: ${detail}` : fallback;
    }

    function enc(s) {
        return encodeURIComponent(String(s));
    }

    async function readBody(res) {
        const txt = await res.text();
        if (!txt) return null;
        try {
            return JSON.parse(txt);
        } catch (_) {
            return txt;
        }
    }

    async function rawBytes(o) {
        if (o.json !== undefined) return new TextEncoder().encode(JSON.stringify(o.json));
        if (o.raw == null) return null;
        if (typeof o.raw.arrayBuffer === "function") return new Uint8Array(await o.raw.arrayBuffer());
        if (o.raw instanceof ArrayBuffer) return new Uint8Array(o.raw);
        if (ArrayBuffer.isView(o.raw)) return new Uint8Array(o.raw.buffer, o.raw.byteOffset, o.raw.byteLength);
        if (typeof o.raw === "string") return new TextEncoder().encode(o.raw);
        return null;
    }

    async function transportFetch(method, path, headers, o, tk) {
        if (!T.transport?.ensure) return null;
        let active = false;
        try {
            active = await T.transport.ensure();
        } catch (err) {
            throw new ApiError(err?.status || 0, { error: err?.code || "transport_failed" });
        }
        if (!active) return null;
        try {
            return await T.transport.rpc(method, path, {
                token: tk,
                headers: o.etag ? { "If-None-Match": o.etag } : {},
                body: await rawBytes(o),
                contentType: headers["Content-Type"] || "",
                fileName: headers["X-File-Name"] || "",
            });
        } catch (err) {
            if (err?.code === "transport_disabled") return null;
            if (err?.status) throw new ApiError(err.status, { error: err.code || "transport_failed" });
            throw new ApiError(0, null, true);
        }
    }

    async function plainFetch(method, path, headers, body, o, tk) {
        let res;
        try {
            res = await fetch(path, { method, headers, body, keepalive: Boolean(o.keepalive) });
        } catch (_) {
            throw new ApiError(0, null, true);
        }
        if (res.status !== 426 || !T.transport?.detect) return res;
        try {
            const info = await T.transport.detect(true);
            if (!info?.enabled) return res;
            return (await transportFetch(method, path, headers, o, tk)) || res;
        } catch (_) {
            return res;
        }
    }

    async function request(path, opt) {
        const o = opt || {};
        const method = o.method || "GET";
        const headers = { Accept: "application/json" };
        let body;
        if (o.json !== undefined) {
            body = JSON.stringify(o.json);
            headers["Content-Type"] = "application/json";
        } else if (o.raw != null) {
            body = o.raw; // 업로드: 파일 원본 바디
            headers["Content-Type"] = o.rawType || "application/octet-stream";
            if (o.rawName) headers["X-File-Name"] = encodeURIComponent(o.rawName);
        }
        const tk = getToken();
        if (tk) headers.Authorization = `Bearer ${tk}`;
        if (o.etag) headers["If-None-Match"] = o.etag;

        let res = await transportFetch(method, path, headers, o, tk);
        if (!res) res = await plainFetch(method, path, headers, body, o, tk);
        if (res.status === 401) T.app?.handleUnauthorized?.();
        if (o.meta) {
            const etag = res.headers.get("etag") || "";
            if (res.status === 304) return { notModified: true, etag };
            const data = await readBody(res);
            if (!res.ok) throw new ApiError(res.status, data);
            return { data, etag };
        }
        const data = await readBody(res);
        if (!res.ok) throw new ApiError(res.status, data);
        return data;
    }

    const api = {
        ApiError,
        errorDetail,
        errorText,
        getToken,
        setToken,
        mediaUrl: async (href) => {
            if (!T.transport?.mediaUrl) return href;
            try {
                return await T.transport.mediaUrl(href);
            } catch (_) {
                return "";
            }
        },

        bootstrap: () => request("/api/bootstrap"),

        accountState: () => request("/api/account/state"),
        accountSetup: (b) => request("/api/account/setup", { method: "POST", json: b }),
        accountLogin: (b) => request("/api/account/login", { method: "POST", json: b }),
        accountTwoFactor: (b) => request("/api/account/login/2fa", { method: "POST", json: b }),
        accountTotpStart: (b) => request("/api/account/2fa/totp/start", { method: "POST", json: b }),
        accountTotpEnable: (b) => request("/api/account/2fa/totp/enable", { method: "POST", json: b }),
        accountTotpDisable: (b) => request("/api/account/2fa/totp/disable", { method: "POST", json: b }),
        accountLogout: () => request("/api/account/logout", { method: "POST", json: {} }),
        accountLogoutAll: () => request("/api/account/logout-all", { method: "POST", json: {} }),
        accountUpdate: (b) => request("/api/account", { method: "PUT", json: b }),

        migrationState: () => request("/api/migration/state"),
        migrationApply: () => request("/api/migration/apply", { method: "POST", json: {} }),

        conversations: () => request("/api/conversations"),
        conversation: (id, opt = {}) => {
            const qs = new URLSearchParams();
            if (opt.full) qs.set("full", "1");
            else {
                qs.set("limit", String(opt.limit || 40));
                if (opt.around != null) qs.set("around", String(opt.around));
                else qs.set("before", String(opt.before || 0));
            }
            const query = qs.toString();
            return request(`/api/conversations/${enc(id)}${query ? `?${query}` : ""}`, { meta: true, etag: opt.etag });
        },
        activity: (id) => request(`/api/conversations/${enc(id)}/activity`),
        turnDetail: (id, index, raw) => request(`/api/conversations/${enc(id)}/turn/${Number(index)}${raw ? "?raw=1" : ""}`),

        sendMessage: (id, text, attachmentIds, clientId, replyTo) => {
            const body = { text };
            if (clientId) body.clientId = clientId;
            if (Array.isArray(attachmentIds) && attachmentIds.length) body.attachmentIds = attachmentIds;
            if (replyTo) body.replyTo = replyTo;
            return request(`/api/conversations/${enc(id)}/messages`, { method: "POST", json: body });
        },
        markRead: (id) => request(`/api/conversations/${enc(id)}/read`, { method: "POST", json: {} }),
        stopConversation: (id) => request(`/api/conversations/${enc(id)}/stop`, { method: "POST", json: {} }),
        editPendingMessage: (id, messageId, text) =>
            request(`/api/conversations/${enc(id)}/messages/${enc(messageId)}`, { method: "PATCH", json: { text } }),
        cancelPendingMessage: (id, messageId) => request(`/api/conversations/${enc(id)}/messages/${enc(messageId)}`, { method: "DELETE" }),
        searchMessages: (q) => request(`/api/search/messages?q=${enc(q || "")}`),
        eventsPoll: (since, recentMs) => request(`/api/events/poll?since=${enc(since || 0)}${recentMs ? `&recentMs=${enc(recentMs)}` : ""}`),

        upload: (file) =>
            request("/api/uploads", {
                method: "POST",
                raw: file,
                rawType: file.type || "application/octet-stream",
                rawName: file.name,
            }),

        models: (payload) => request("/api/models/fetch", { method: "POST", json: payload || {} }),
        openRouterProviders: (model, profile) =>
            request(`/api/providers/openrouter/endpoints?model=${enc(model || "")}${profile ? `&profile=${enc(profile)}` : ""}`),

        getSettings: () => request("/api/settings"),
        putSettings: async (patch) => {
            const s = await request("/api/settings", { method: "PUT", json: patch });
            if (patch && Object.hasOwn(patch, "transportEncryption") && T.transport?.detect) {
                try {
                    await T.transport.detect(true);
                } catch (_) {
                    /* 다음 요청에서 다시 확인한다 */
                }
            }
            return s;
        },
        addProviderProfile: (providerId) => request("/api/provider-profiles", { method: "POST", json: { providerId } }),
        updateProviderProfile: (uid, body) => request(`/api/provider-profiles/${enc(uid)}`, { method: "PUT", json: body }),
        deleteProviderProfile: (uid) => request(`/api/provider-profiles/${enc(uid)}`, { method: "DELETE" }),
        createModelPreset: (body) => request("/api/model-presets", { method: "POST", json: body }),
        updateModelPreset: (uid, body) => request(`/api/model-presets/${enc(uid)}`, { method: "PUT", json: body }),
        defaultModelPreset: (uid) => request(`/api/model-presets/${enc(uid)}/default`, { method: "POST", json: {} }),
        deleteModelPreset: (uid) => request(`/api/model-presets/${enc(uid)}`, { method: "DELETE" }),
        compressAllSessions: (chatIds) =>
            request("/api/sessions/compress-all", { method: "POST", json: Array.isArray(chatIds) && chatIds.length ? { chatIds } : {} }),
        restartAllSessions: () => request("/api/sessions/restart-all", { method: "POST", json: {} }),

        agents: () => request("/api/agents"),
        createAgent: (b) => request("/api/agents", { method: "POST", json: b }),
        updateAgent: (id, b) => request(`/api/agents/${enc(id)}`, { method: "PATCH", json: b }),
        deleteAgent: (id) => request(`/api/agents/${enc(id)}`, { method: "DELETE" }),

        skills: () => request("/api/skills"),
        skill: (name, source) => request(`/api/skills/${enc(name)}${source ? `?source=${enc(source)}` : ""}`),
        createSkill: (b) => request("/api/skills", { method: "POST", json: b }),
        updateSkill: (name, b) => request(`/api/skills/${enc(name)}`, { method: "PUT", json: b }),
        deleteSkill: (name, source) => request(`/api/skills/${enc(name)}${source ? `?source=${enc(source)}` : ""}`, { method: "DELETE" }),

        mcpServers: () => request("/api/mcp"),
        createMcpServer: (b) => request("/api/mcp", { method: "POST", json: b }),
        updateMcpServer: (name, b) => request(`/api/mcp/${enc(name)}`, { method: "PUT", json: b }),
        deleteMcpServer: (name) => request(`/api/mcp/${enc(name)}`, { method: "DELETE" }),

        secrets: () => request("/api/secrets"),
        createSecret: (b) => request("/api/secrets", { method: "POST", json: b }),
        updateSecret: (id, b) => request(`/api/secrets/${enc(id)}`, { method: "PUT", json: b }),
        deleteSecret: (id) => request(`/api/secrets/${enc(id)}`, { method: "DELETE" }),

        createFolder: (b) => request("/api/folders", { method: "POST", json: b }),
        updateFolder: (id, b) => request(`/api/folders/${enc(id)}`, { method: "PATCH", json: b }),
        deleteFolder: (id) => request(`/api/folders/${enc(id)}`, { method: "DELETE" }),
        orderFolders: (ids) => request("/api/folders/order", { method: "POST", json: { ids } }),
        createGroup: (b) => request("/api/groups", { method: "POST", json: b }),
        updateGroup: (id, b) => request(`/api/groups/${enc(id)}`, { method: "PATCH", json: b }),
        deleteGroup: (id) => request(`/api/groups/${enc(id)}`, { method: "DELETE" }),
        setAvatar: (key, blob) => request(`/api/avatars/${enc(key)}`, { method: "PUT", raw: blob, rawType: blob.type || "application/octet-stream" }),
        removeAvatar: (key) => request(`/api/avatars/${enc(key)}`, { method: "DELETE" }),
        avatarPresets: () => request("/api/avatar-presets"),

        todos: () => request("/api/todos"),
        createTodo: (b) => request("/api/todos", { method: "POST", json: b }),
        updateTodo: (todoId, b) => request(`/api/todos/${enc(todoId)}`, { method: "PATCH", json: b }),
        deleteTodo: (todoId) => request(`/api/todos/${enc(todoId)}`, { method: "DELETE" }),
        completeTodo: (todoId) => request(`/api/todos/${enc(todoId)}/complete`, { method: "POST", json: {} }),
        reopenTodo: (todoId) => request(`/api/todos/${enc(todoId)}/reopen`, { method: "POST", json: {} }),
        approveTodo: (id, b) => request(`/api/todos/suggestions/${enc(id)}/approve`, { method: "POST", json: b || {} }),
        rejectTodo: (id) => request(`/api/todos/suggestions/${enc(id)}/reject`, { method: "POST", json: {} }),
        acceptHandoff: (todoId, agentId) => request(`/api/todos/${enc(todoId)}/handoff/${enc(agentId)}`, { method: "POST", json: {} }),
        unassignTodo: (todoId) => request(`/api/todos/${enc(todoId)}/unassign`, { method: "POST", json: {} }),
        runTodo: (todoId) => request(`/api/todos/${enc(todoId)}/run`, { method: "POST", json: {} }),

        notices: () => request("/api/notices"),
        readNotices: (ids) => request("/api/notices/read", { method: "POST", json: Array.isArray(ids) ? { ids } : {} }),
        clearNotices: () => request("/api/notices", { method: "DELETE" }),

        pendingAsks: () => request("/api/asks"),
        answerAsk: (askId, body) => request(`/api/asks/${enc(askId)}/answer`, { method: "POST", json: body }),

        computerStatus: () => request("/api/computer/status"),
        computerScreenStart: (geometry) => request("/api/computer/screen/start", { method: "POST", json: geometry ? { geometry } : {} }),
        computerScreenStop: () => request("/api/computer/screen/stop", { method: "POST", json: {} }),
        computerBrowserOpen: (url) => request("/api/computer/browser/open", { method: "POST", json: { url } }),
        computerWindows: () => request("/api/computer/windows"),
        browserTabs: () => request("/api/browser/tabs"),
        storageData: () => request("/api/storage/data"),
        storageClear: (target) => request("/api/storage/clear", { method: "POST", json: { target } }),
        computerRaiseWindow: (user, tabId) => request("/api/computer/windows/raise", { method: "POST", json: { user, tabId } }),
        containerFiles: (path, opt = {}) => {
            const qs = new URLSearchParams({ path: String(path || "") });
            if (opt.hidden) qs.set("hidden", "1");
            if (opt.sort) qs.set("sort", opt.sort);
            if (opt.order) qs.set("order", opt.order);
            return request(`/api/computer/files?${qs.toString()}`);
        },
        containerRoots: () => request("/api/computer/files/roots"),
        containerMkdir: (path, name) => request("/api/computer/files/mkdir", { method: "POST", json: { path, name } }),
        containerRename: (path, name) => request("/api/computer/files/rename", { method: "POST", json: { path, name } }),
        containerTransfer: (paths, dest, mode) =>
            request("/api/computer/files/copy", { method: "POST", json: { paths, dest, mode: mode || "copy" } }),
        containerWriteText: (path, text, mtime) => request("/api/computer/files/write", { method: "POST", json: { path, text, mtime } }),
        containerUpload: (dir, file) =>
            request(`/api/computer/files/upload?path=${enc(dir || "")}`, {
                method: "POST",
                raw: file,
                rawType: file.type || "application/octet-stream",
                rawName: file.name,
            }),
        containerTrash: (paths) => request("/api/computer/files/trash", { method: "POST", json: { paths } }),
        containerTrashList: () => request("/api/computer/files/trash"),
        containerRestore: (ids) => request("/api/computer/files/trash/restore", { method: "POST", json: { ids } }),
        containerPurge: (ids, all) => request("/api/computer/files/trash/purge", { method: "POST", json: all ? { all: true } : { ids } }),
        containerFileText: (path) => request(`/api/computer/files/text?path=${enc(path || "")}`),
        resolveContainerPaths: (paths) => request("/api/computer/files/resolve", { method: "POST", json: { paths: paths || [] } }),
        containerFileHref: (path, inline) => {
            const qs = new URLSearchParams({ path: String(path || "") });
            if (inline) qs.set("inline", "1");
            const tk = getToken();
            if (tk) qs.set("token", tk);
            return `/api/computer/files/raw?${qs.toString()}`;
        },

        authStatus: () => request("/api/auth/status"),
        claudeAuthStatus: () => request("/api/auth/claude/status"),
        startClaudeLogin: () => request("/api/auth/claude/login/start", { method: "POST", json: {} }),
        submitClaudeLoginCode: (code) => request("/api/auth/claude/login/code", { method: "POST", json: { code } }),
        cancelClaudeLogin: () => request("/api/auth/claude/login/cancel", { method: "POST", json: {} }),
        startOauth: (kind) => request(`/api/auth/${enc(kind)}/start`, { method: "POST", json: {} }),
        cancelOauth: (kind) => request(`/api/auth/${enc(kind)}/cancel`, { method: "POST", json: {} }),

        pushConfig: () => request("/api/push/config"),
        pushSubscribe: (sub) => request("/api/push/subscribe", { method: "POST", json: sub }),
        pushUnsubscribe: (sub) => request("/api/push/unsubscribe", { method: "POST", json: sub }),
        pushPresence: (endpoint, clientId, visible) =>
            request("/api/push/presence", { method: "POST", json: { endpoint, clientId, visible }, keepalive: true }),
        pushTest: (endpoint) => request("/api/push/test", { method: "POST", json: { endpoint } }),

        fileHref: (id) => {
            const path = `/api/files/${enc(id)}`;
            const tk = getToken();
            return tk ? `${path}?token=${encodeURIComponent(tk)}` : path;
        },
        avatarHref: (key, version) => {
            const qs = new URLSearchParams({ v: String(version || "") });
            const tk = getToken();
            if (tk) qs.set("token", tk);
            return `/api/avatars/${enc(key)}?${qs.toString()}`;
        },
    };

    T.api = api;
})(window.Taby);
