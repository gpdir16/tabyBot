// 대화, 실시간 이벤트(SSE)·알림 기록, 업로드/파일, 웹 푸시 API.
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

// ── 대화와 질문(user_ask) 응답 API. ──

const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,80}$/;

function resolveConversationMeta(id) {
    return conversationsStore.getConversationMeta(id) || conversationsStore.ensureConversation(id);
}

function registerConversationsRoutes(router) {
    router.add("GET", "/api/conversations", (ctx) => {
        ctx.json200({ conversations: conversationsStore.listConversations() });
    });

    router.add("GET", "/api/conversations/:id", (ctx) => {
        const id = ctx.params.id;
        if (!conversationsStore.getConversationMeta(id)) resolveConversationMeta(id);
        // 검색 점프·턴 상세처럼 전체 인덱스가 필요한 드문 경우에만 전체를 보낸다.
        if (ctx.query.full === "1") {
            const detail = conversationsStore.getConversationDetail(id);
            if (!detail) return ctx.json404();
            ctx.json200(detail);
            return;
        }
        const detail = conversationsStore.getConversationWindow(id, {
            limit: ctx.query.limit,
            before: ctx.query.before,
            around: ctx.query.around,
        });
        if (!detail) return ctx.json404();
        const etag = `"${detail.etag}"`;
        delete detail.etag;
        ctx.res.setHeader("ETag", etag);
        ctx.res.setHeader("Cache-Control", "no-store");
        if (etagMatches(ctx.req, etag)) {
            ctx.res.writeHead(304, { "Cache-Control": "no-store" });
            ctx.res.end();
            return;
        }
        ctx.json200(detail);
    });

    // 활동 창의 턴 목록: 자동 실행처럼 화면에 말풍선이 없는 턴도 포함한다.
    router.add("GET", "/api/conversations/:id/activity", (ctx) => {
        if (!conversationsStore.getConversationMeta(ctx.params.id)) resolveConversationMeta(ctx.params.id);
        const detail = conversationsStore.getActivityWindow(ctx.params.id, {
            limit: ctx.query.limit,
            before: ctx.query.before,
        });
        if (!detail) return ctx.json404();
        ctx.res.setHeader("Cache-Control", "no-store");
        ctx.json200(detail);
    });

    // 턴 상세: 기본은 화면용 턴 목록의 index, raw=1이면 활동 창의 원본 턴 index다.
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
        // 클라이언트가 붙인 id: 낙관적으로 그린 버블과 기록의 메시지를 같은 것으로 맞추고, 재전송을 걸러 낸다.
        const clientId = typeof body.clientId === "string" && CLIENT_ID_RE.test(body.clientId) ? body.clientId : null;
        const dispatched = isGroupId(id)
            ? dispatchGroupMessage({ groupId: id, id: clientId, userText: text, attachments: stored })
            : dispatchMessage({
                  sessionKey: id,
                  agentId: meta.agentId,
                  id: clientId,
                  userText: text,
                  attachments: stored,
              });
        // 멀티탭 동기화: 다른 클라이언트에도 사용자 메시지를 즉시 반영
        if (!dispatched.duplicate) {
            emit({
                type: "user_message",
                conversationId: id,
                messageId: dispatched.id,
                text,
                attachments: published,
            });
        }
        ctx.json200({ ok: true, id: dispatched.id });
    });

    // 아직 모델에 전달되지 않은 메시지 수정과 취소. 그룹 방은 별도 경로라 지원하지 않는다.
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

    // 읽음 처리: 다른 기기의 배지도 지워지게 목록 변경을 알린다.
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
            // 시크릿 질문에서 값이 금고 규칙(길이 등)에 맞지 않을 때
            if (err instanceof SecretError) return ctx.json400(err.code);
            throw err;
        }
        if (answer === null) return ctx.json404();
        ctx.json200({ ok: true, answer });
    });
}

// ── 실시간 이벤트(SSE)와 시스템 알림 기록 API. ──

// 알림 탭이 한 번에 받는 것: 알림 기록과 지금 돌고 있는 시스템 작업.
function noticesPayload() {
    return { ...listNotices(), tasks: listTasks() };
}

function registerEventsRoutes(router) {
    // 진행 중인 턴은 대화 목록·상세의 running 값으로 알린다. 접속할 때마다 상태 이벤트를
    // 전체에 뿌리면 이미 보고 있던 다른 화면의 진행 단계까지 처음으로 되돌아간다.
    router.add("GET", "/api/events", (ctx) => {
        ctx.sse();
    });
    router.add("GET", "/api/events/poll", (ctx) => {
        ctx.json200(eventsSince(ctx.query.since, ctx.query.recentMs));
    });

    router.add("GET", "/api/notices", (ctx) => {
        ctx.json200(noticesPayload());
    });

    // body.ids가 없으면 전부 읽음 처리. 다른 기기에 떠 있는 알림 모달도 닫히게 변경을 알린다.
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

// ── 업로드/파일 API. ──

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

    // 미리보기 뷰어의 iframe이 inline 렌더를 요청할 때 허용하는 타입만 연다.
    // 스크립트 실행 가능한 형식(svg/html 등)은 절대 inline으로 서빙하지 않는다.
    const INLINE_PREVIEW_MIME = /^(video\/|audio\/|application\/pdf$)/i;
    // svg는 image/*지만 스크립트를 실행할 수 있어 직접 탭에서 열면 같은 오리진의
    // 토큰이 털릴 수 있다. <img> 임베드는 실행되지 않아 안전하므로 다운로드로만보낸다.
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

// ── push.js ──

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

    // 이 기기가 화면에 있는지 알린다. 화면에 있는 동안은 이 구독으로 푸시를 보내지 않는다.
    router.add("POST", "/api/push/presence", async (ctx) => {
        const body = await ctx.json();
        if (!setForeground(body?.endpoint, body?.clientId, body?.visible === true)) return ctx.json400("invalid_presence");
        ctx.json200({ ok: true });
    });

    // 설정 화면의 "테스트 알림": 이 기기로만 보내고 결과를 돌려준다.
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
