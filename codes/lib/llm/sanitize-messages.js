import { redactText } from "../secrets/vault.js";
import { defaultTimeZone } from "../scheduling/time.js";
import { formatStateUpdate } from "../agent/prompt-sections.js";

const ANGLE_SPECIAL_TOKEN = /<\|[^|\n]{1,128}\|>/g;

const UNESCAPED_LLAMA_CHAT_MARKERS = /(?<!\[)(?:\[INST\]|\[\/INST\]|<<\/?SYS>>)/g;

export function sanitizeTextForLlm(text) {
    if (typeof text !== "string" || text.length === 0) return text;

    let out = redactText(text).replace(ANGLE_SPECIAL_TOKEN, (match) => {
        const inner = match.slice(2, -2);
        return `⟨${inner}⟩`;
    });

    out = out.replace(UNESCAPED_LLAMA_CHAT_MARKERS, (m) => `[${m}]`);
    return out;
}

const stampFormatters = new Map();

function stampFormatter(timeZone) {
    if (!stampFormatters.has(timeZone)) {
        stampFormatters.set(
            timeZone,
            new Intl.DateTimeFormat("en-US", {
                timeZone,
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
                weekday: "short",
                hour: "2-digit",
                minute: "2-digit",
                hourCycle: "h23",
                timeZoneName: "longOffset",
            }),
        );
    }
    return stampFormatters.get(timeZone);
}

function formatMessageStamp(at, timeZone = defaultTimeZone()) {
    const date = new Date(at);
    if (typeof at !== "string" || Number.isNaN(date.getTime())) return "";
    try {
        const parts = Object.fromEntries(
            stampFormatter(timeZone)
                .formatToParts(date)
                .map((part) => [part.type, part.value]),
        );
        return `[${parts.year}-${parts.month}-${parts.day} ${parts.weekday} ${parts.hour}:${parts.minute} ${parts.timeZoneName} ${timeZone}]`;
    } catch {
        return "";
    }
}

function replyContextLine(replyTo) {
    if (!replyTo || typeof replyTo !== "object") return "";
    const text = String(replyTo.text ?? "")
        .replace(/\s+/g, " ")
        .trim();
    if (!text) return "";
    const name =
        String(replyTo.name ?? "")
            .replace(/\s+/g, " ")
            .trim() || (replyTo.role === "assistant" ? "assistant" : "user");
    return `[Replying to ${name}: ${text}]`;
}

function userMessageHeader(m) {
    const lines = [];
    const stamp = formatMessageStamp(m.at);
    if (stamp) lines.push(stamp);
    const reply = replyContextLine(m.replyTo);
    if (reply) lines.push(reply);
    for (const file of Array.isArray(m.attachments) ? m.attachments : []) {
        if (file?.id) lines.push(`[attached file: ${file.name || "file"} (${file.mime || "file"}) id=${file.id}]`);
        else if (file?.name) lines.push(`[attached file: ${file.name} (${file.mime || "file"})]`);
    }
    const update = formatStateUpdate(m.stateUpdate);
    if (update) lines.push(lines.length ? `\n${update}` : update);
    return lines.join("\n");
}

function withHeaderBlock(content, header) {
    let parts = [];
    if (typeof content === "string") parts = content ? [{ type: "text", text: content }] : [];
    else if (Array.isArray(content)) parts = content;
    return [{ type: "text", text: header }, ...parts];
}

const MAX_IMAGES = 50; // API 상한은 60장. 여유를 두고 50장까지만 보낸다.

function trimImages(messages) {
    let imageCount = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (!Array.isArray(m.content)) continue;
        let removed = false;
        for (let j = 0; j < m.content.length; j++) {
            const part = m.content[j];
            if (part?.type === "image_url") {
                imageCount++;
                if (imageCount > MAX_IMAGES) {
                    m.content[j] = { type: "text", text: "[screenshot removed to stay under API image limit]" };
                    removed = true;
                }
            }
        }
        if (removed && !m.content.some((p) => p.type === "image_url")) {
            const text = m.content.map((p) => p.text || "").join("");
            if (text) m.content = text;
        }
    }
    return messages;
}
export function sanitizeMessagesForApi(messages) {
    if (!Array.isArray(messages)) return messages;

    const sanitized = messages.map((m) => {
        const out = { ...m };
        delete out.at;
        delete out.id;
        delete out.queued;
        delete out.attachments;
        delete out.replyTo;
        delete out.stateUpdate;

        if (typeof out.content === "string") {
            out.content = sanitizeTextForLlm(out.content);
        } else if (Array.isArray(out.content)) {
            out.content = out.content.map((part) => {
                if (part?.type === "text" && typeof part.text === "string") {
                    return { ...part, text: sanitizeTextForLlm(part.text) };
                }
                return part;
            });
        }

        const header = out.role === "user" ? sanitizeTextForLlm(userMessageHeader(m)) : "";
        if (header) out.content = withHeaderBlock(out.content, header);

        if (out.tool_calls?.length) {
            out.tool_calls = out.tool_calls.map((tc) => {
                // ask는 화면 이력용 메타다. provider가 모르는 필드라 모델에는 보내지 않는다.
                const clean = { ...tc };
                delete clean.ask;
                return {
                    ...clean,
                    function: tc.function
                        ? {
                              ...tc.function,
                              arguments:
                                  typeof tc.function.arguments === "string" ? sanitizeTextForLlm(tc.function.arguments) : tc.function.arguments,
                          }
                        : tc.function,
                };
            });
        }

        return out;
    });

    return trimImages(sanitized);
}
