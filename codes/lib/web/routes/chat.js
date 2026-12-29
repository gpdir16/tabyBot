import { getConfigIssue } from "../../onboarding.js";
import * as conversationsStore from "../conversations.js";
import { EmptyUploadError, MAX_UPLOAD_BYTES, UploadTooLargeError, getFile, publicAttachment, saveUploadStream, storedAttachment } from "../files.js";
import { emit, eventsSince } from "../bus.js";
import { cancelPendingMessage, dispatchMessage, editPendingMessage, stopConversation } from "../turns.js";
import { dispatchGroupMessage, stopGroup } from "../group-turns.js";
import { isGroupId } from "../../groups-store.js";
import { listPendingAsks, resolvePendingAskByAskId } from "../../agent/user-ask.js";
import { SecretError } from "../../secrets/store.js";
import { clearNotices, listNotices, markNoticesRead } from "../notices.js";
import { listTasks } from "../tasks.js";
import fs from "node:fs";
import { getVapidPublicKey, removeSubscription, saveSubscription, sendTest, setForeground } from "../push.js";
import { etagMatches } from "../http/response.js";

const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;
const REPLY_TEXT_MAX = 500;
const REPLY_NAME_MAX = 80;

function normalizeReplyTo(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const text = String(raw.text ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, REPLY_TEXT_MAX);
    if (!text) return null;
    const id = typeof raw.id === "string" && CLIENT_ID_RE.test(raw.id) ? raw.id : null;
    const name = String(raw.name ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, REPLY_NAME_MAX);
    const speaker = typeof raw.speaker === "string" && CLIENT_ID_RE.test(raw.speaker) ? raw.speaker : null;
    return {
        ...(id ? { id } : {}),
        role: raw.role === "assistant" ? "assistant" : "user",
        ...(name ? { name } : {}),
        ...(speaker ? { speaker } : {}),
        text,
    };
}

function resolveConversationMeta(id) {
    return conversationsStore.getConversationMeta(id) || conversationsStore.ensureConversation(id);
}

function registerConversationsRoutes(router) {
    router.add("GET", "/api/conversations", (ctx) => {
        ctx.json200({ conversations: conversationsStore.listConversations() });
    });

    router.add("GET", "/api/conversations/:id", (ctx) => {
        const id = ctx.params.id;
        const meta = resolveConversationMeta(id);
        if (!meta) return ctx.json404();
        if (ctx.query.full === "1") {
            const detail = conversationsStore.getConversationDetail(id, meta);
            if (!detail) return ctx.json404();
            ctx.json200(detail);
            return;
        }
        const detail = conversationsStore.getConversationWindow(
            id,
            {
                limit: ctx.query.limit,
                before: ctx.query.before,
                around: ctx.query.around,
            },
            meta,
        );
        if (!detail) return ctx.json404();
        const etag = `"${detail.etag}"`;
        delete detail.etag;
        ctx.res.setHeader("ETag", etag);
        ctx.res.setHeader("Cache-Control", "no-store");
        if (detail.running !== true && etagMatches(ctx.req, etag)) {
            ctx.res.writeHead(304, { "Cache-Control": "no-store" });
            ctx.res.end();
            return;
        }
        ctx.json200(detail);
    });

    router.add("GET", "/api/conversations/:id/activity", (ctx) => {
        const meta = resolveConversationMeta(ctx.params.id);
        if (!meta) return ctx.json404();
        const detail = conversationsStore.getActivityWindow(
            ctx.params.id,
            {
                limit: ctx.query.limit,
                before: ctx.query.before,
            },
            meta,
        );
        if (!detail) return ctx.json404();
        ctx.res.setHeader("Cache-Control", "no-store");
        ctx.json200(detail);
    });

    router.add("GET", "/api/conversations/:id/turn/:index", (ctx) => {
        const detail = conversationsStore.getTurnDetail(ctx.params.id, ctx.params.index, { raw: ctx.query.raw === "1" });
        if (!detail) return ctx.json404();
        ctx.res.setHeader("Cache-Control", "no-store");
        ctx.json200(detail);
    });

    router.add("POST", "/api/conversations/:id/messages", async (ctx) => {
        const id = ctx.params.id;
        const meta = resolveConversationMeta(id);
        if (!meta) return ctx.json404();
        const configIssue = getConfigIssue();
        if (configIssue) return ctx.json409("not_configured", { reason: configIssue });

        const body = await ctx.json();
        const text = String(body.text ?? "").trim();
        const attachmentIds = Array.isArray(body.attachmentIds) ? body.attachmentIds.map(String) : [];
        if (!text && !attachmentIds.length) return ctx.json400("empty_message");
        if (text.length > 32_000) return ctx.json400("message_too_long");

        const stored = [];
        for (const fid of attachmentIds) {
            const file = getFile(fid);
            if (!file) continue;
            stored.push(storedAttachment(file));
        }
        if (!text && !stored.length) return ctx.json400("empty_message");

        const published = stored.map(publicAttachment);
        const clientId = typeof body.clientId === "string" && CLIENT_ID_RE.test(body.clientId) ? body.clientId : null;
        const replyTo = normalizeReplyTo(body.replyTo);
        const dispatched = isGroupId(id)
            ? dispatchGroupMessage({ groupId: id, id: clientId, userText: text, attachments: stored, replyTo })
            : dispatchMessage({
                  sessionKey: id,
                  agentId: meta.agentId,
                  id: clientId,
                  userText: text,
                  attachments: stored,
                  replyTo,
              });
        if (!dispatched.duplicate) {
            emit({
                type: "user_message",
                conversationId: id,
                messageId: dispatched.id,
                text,
                attachments: published,
                ...(replyTo ? { replyTo } : {}),
            });
        }
        ctx.json200({ ok: true, id: dispatched.id });
    });

    router.add("PATCH", "/api/conversations/:id/messages/:messageId", async (ctx) => {
        const id = ctx.params.id;
        const messageId = String(ctx.params.messageId || "");
        if (isGroupId(id)) return ctx.json400("not_supported");
        if (!CLIENT_ID_RE.test(messageId)) return ctx.json400("invalid_message_id");
        if (!conversationsStore.getConversationMeta(id)) return ctx.json404();
        const body = await ctx.json().catch(() => ({}));
        const text = String(body?.text ?? "").trim();
        if (text.length > 32_000) return ctx.json400("message_too_long");
        const result = editPendingMessage({ sessionKey: id, messageId, text });
        if (result.error === "not_found") return ctx.json404();
        if (result.error === "already_delivered") return ctx.json409("already_delivered");
        if (result.error) return ctx.json400(result.error);
        ctx.json200({ ok: true, id: messageId });
    });

    router.add("DELETE", "/api/conversations/:id/messages/:messageId", (ctx) => {
        const id = ctx.params.id;
        const messageId = String(ctx.params.messageId || "");
        if (isGroupId(id)) return ctx.json400("not_supported");
        if (!CLIENT_ID_RE.test(messageId)) return ctx.json400("invalid_message_id");
        if (!conversationsStore.getConversationMeta(id)) return ctx.json404();
        const result = cancelPendingMessage({ sessionKey: id, messageId });
        if (result.error === "not_found") return ctx.json404();
        if (result.error === "already_delivered") return ctx.json409("already_delivered");
        if (result.error) return ctx.json400(result.error);
        ctx.json200({ ok: true, id: messageId });
    });

    router.add("POST", "/api/conversations/:id/read", (ctx) => {
        const changed = conversationsStore.markConversationRead(ctx.params.id);
        if (changed) emit({ type: "conversations_changed" });
        ctx.json200({ ok: true });
    });

    router.add("POST", "/api/conversations/:id/stop", (ctx) => {
        ctx.json200({ ok: isGroupId(ctx.params.id) ? stopGroup(ctx.params.id) : stopConversation(ctx.params.id) });
    });

    router.add("GET", "/api/search/messages", (ctx) => {
        const q = String(ctx.query.q || "");
        if (!q.trim()) return ctx.json200({ results: [] });
        ctx.json200({ results: conversationsStore.searchMessages(q) });
    });
    router.add("GET", "/api/asks", (ctx) => {
        ctx.json200({ asks: listPendingAsks() });
    });
    router.add("POST", "/api/asks/:askId/answer", async (ctx) => {
        const body = await ctx.json();
        let answer;
        try {
            answer = resolvePendingAskByAskId(ctx.params.askId, {
                choiceIndex: Number.isInteger(body.choiceIndex) ? body.choiceIndex : null,
                text: String(body.text ?? ""),
            });
        } catch (err) {
            if (err instanceof SecretError) return ctx.json400(err.code);
            throw err;
        }
        if (answer === null) return ctx.json404();
        ctx.json200({ ok: true, answer });
    });
}

function noticesPayload() {
    return { ...listNotices(), tasks: listTasks() };
}

function registerEventsRoutes(router) {
    router.add("GET", "/api/events", (ctx) => {
        ctx.sse();
    });
    router.add("GET", "/api/events/poll", (ctx) => {
        ctx.json200(eventsSince(ctx.query.since, ctx.query.recentMs));
    });

    router.add("GET", "/api/notices", (ctx) => {
        ctx.json200(noticesPayload());
    });

    router.add("POST", "/api/notices/read", async (ctx) => {
        const body = await ctx.json().catch(() => ({}));
        if (markNoticesRead(Array.isArray(body?.ids) ? body.ids : null)) emit({ type: "notices_changed" });
        ctx.json200(noticesPayload());
    });

    router.add("DELETE", "/api/notices", (ctx) => {
        if (clearNotices()) emit({ type: "notices_changed" });
        ctx.json200(noticesPayload());
    });
}

function registerFilesRoutes(router) {
    router.add("POST", "/api/uploads", async (ctx) => {
        const mime = String(ctx.req.headers["content-type"] || "application/octet-stream")
            .split(";")[0]
            .trim();
        let originalName = "";
        try {
            originalName = decodeURIComponent(String(ctx.req.headers["x-file-name"] || ""));
        } catch {
            originalName = String(ctx.req.headers["x-file-name"] || "");
        }
        try {
            const entry = await saveUploadStream(ctx.req, mime, originalName);
            ctx.json200({
                id: entry.id,
                kind: entry.mime.startsWith("image/") ? "image" : "file",
                url: `/api/files/${entry.id}`,
                name: entry.name,
                mime: entry.mime,
                size: entry.size,
            });
        } catch (err) {
            if (err instanceof UploadTooLargeError || err?.code === "UPLOAD_TOO_LARGE") {
                return ctx.json413("upload_too_large", { maxBytes: MAX_UPLOAD_BYTES });
            }
            if (err instanceof EmptyUploadError || err?.code === "EMPTY_UPLOAD") {
                return ctx.json400("empty_upload");
            }
            throw err;
        }
    });

    const INLINE_PREVIEW_MIME = /^(video\/|audio\/|application\/pdf$)/i;
    // svg는 스크립트를 실행할 수 있어 inline으로 내보내지 않는다.
    const INLINE_IMAGE_MIME = /^image\/(?!svg)/i;
    router.add("GET", "/api/files/:id", (ctx) => {
        const file = getFile(ctx.params.id);
        if (!file) return ctx.json404();
        const stat = fs.statSync(file.filePath);
        const inline = INLINE_IMAGE_MIME.test(file.mime) || (ctx.query.inline === "1" && INLINE_PREVIEW_MIME.test(file.mime));
        ctx.res.writeHead(200, {
            "Content-Type": file.mime,
            "Content-Length": stat.size,
            "Content-Disposition": inline ? "inline" : `attachment; filename="${encodeURIComponent(file.name)}"`,
            "Cache-Control": "private, max-age=3600",
        });
        fs.createReadStream(file.filePath)
            .on("error", () => ctx.res.destroy())
            .pipe(ctx.res);
    });
}

function registerPushRoutes(router) {
    router.add("GET", "/api/push/config", (ctx) => {
        ctx.json200({ publicKey: getVapidPublicKey() });
    });

    router.add("POST", "/api/push/subscribe", async (ctx) => {
        const body = await ctx.json();
        if (!saveSubscription(body)) return ctx.json400("invalid_subscription");
        ctx.json200({ ok: true });
    });

    router.add("POST", "/api/push/unsubscribe", async (ctx) => {
        const body = await ctx.json();
        removeSubscription(body);
        ctx.json200({ ok: true });
    });

    router.add("POST", "/api/push/presence", async (ctx) => {
        const body = await ctx.json();
        if (!setForeground(body?.endpoint, body?.clientId, body?.visible === true)) return ctx.json400("invalid_presence");
        ctx.json200({ ok: true });
    });

    router.add("POST", "/api/push/test", async (ctx) => {
        const body = await ctx.json();
        const result = await sendTest(body?.endpoint);
        if (result.reason === "no_subscription") return ctx.json400("no_subscription");
        ctx.json200(result);
    });
}

export function registerChatRoutes(router) {
    registerConversationsRoutes(router);
    registerEventsRoutes(router);
    registerFilesRoutes(router);
    registerPushRoutes(router);
}
