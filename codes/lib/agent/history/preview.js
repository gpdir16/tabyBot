import { loadManifest, saveManifest } from "./files.js";
import {
    isInternalStoredMessage,
    isScheduledTurnText,
    isSilentMarkedText,
    sayTextsFromMessage,
    stripAttachedFiles,
    stripMessageBreaks,
} from "./messages.js";

const PREVIEW_TABLE = "\uE000";

const PREVIEW_CODE = "\uE001";

const PREVIEW_IMAGE = "\uE002";

const TABLE_CELL = "[ \\t]*:?-+:?[ \\t]*";

const TABLE_DELIM = `(?:\\|${TABLE_CELL}(?:\\|${TABLE_CELL})*\\|?|${TABLE_CELL}(?:\\|${TABLE_CELL})+\\|?)`;

const PREVIEW_TABLE_RE = new RegExp(`(^|\\n)[ \\t]*[^\\n]*\\|[^\\n]*\\n[ \\t]*${TABLE_DELIM}[ \\t]*(?=\\n|$)(?:\\n[ \\t]*[^\\n]*\\|[^\\n]*)*`, "g");
const PREVIEW_PIPE_TABLE_RE = /(^|\n)[ \t]*\|[^\n]*\|[ \t]*(?=\n[ \t]*\|[^\n]*\|)(?:\n[ \t]*\|[^\n]*\|[ \t]*)+/g;

export function stripMarkdownForPreview(text) {
    let s = stripMessageBreaks(text);
    if (!s) return "";
    s = s.replace(/(^|\n)[ \t]*```[\s\S]*?(\n[ \t]*```|$)/g, `$1 ${PREVIEW_CODE} `);
    s = s.replace(PREVIEW_TABLE_RE, `$1 ${PREVIEW_TABLE} `);
    s = s.replace(PREVIEW_PIPE_TABLE_RE, `$1 ${PREVIEW_TABLE} `);
    s = s.replace(/\|[^\n]*\|[ \t]*:?-{2,}:?[ \t]*\|[^\n]*/g, ` ${PREVIEW_TABLE} `);
    s = s.replace(/`([^`]+)`/g, "$1");
    s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ` ${PREVIEW_IMAGE} `);
    s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
    s = s.replace(/(\*\*|__)([^*_\n]+)\1/g, "$2");
    s = s.replace(/([*_])([^*_\n]+)\1/g, "$2");
    s = s.replace(/~~(.*?)~~/g, "$1");
    s = s.replace(/(^|\s)#{1,6}\s+/g, "$1");
    s = s.replace(/(^|\s)>\s+/g, "$1");
    s = s.replace(/(^|\s)[-*+]\s+/g, "$1");
    s = s.replace(/(^|\s)\d+\.\s+/g, "$1");
    return s.replace(/\s+/g, " ").trim();
}

function previewTextFromMessage(message) {
    if (!message || (message.role !== "user" && message.role !== "assistant")) return "";
    if (isInternalStoredMessage(message)) return "";
    if (message.role === "assistant" && message.tool_calls?.length) {
        const said = sayTextsFromMessage(message)
            .filter((t) => !isSilentMarkedText(t))
            .at(-1);
        return said ? stripMarkdownForPreview(said) : "";
    }
    if (typeof message.content !== "string") return "";
    if (message.role === "assistant" && isSilentMarkedText(message.content)) return "";
    if (message.role === "user" && isScheduledTurnText(message.content)) return "";
    if (message.role === "user" && Array.isArray(message.queued)) {
        const last = message.queued.at(-1);
        return stripMarkdownForPreview(last?.text || "") || last?.attachments?.[0]?.name || "";
    }
    const text = stripAttachedFiles(message.content);
    if (text) return stripMarkdownForPreview(text);
    return message.attachments?.[0]?.name || "";
}

export function previewSnippetFromTurns(turns) {
    for (let i = (turns || []).length - 1; i >= 0; i--) {
        const messages = turns[i]?.messages || [];
        for (let j = messages.length - 1; j >= 0; j--) {
            const text = previewTextFromMessage(messages[j]);
            if (text) return text.slice(0, 120);
        }
    }
    return "";
}

export function lastActivityAtFromTurns(turns) {
    for (let i = (turns || []).length - 1; i >= 0; i--) {
        const messages = turns[i]?.messages || [];
        for (let j = messages.length - 1; j >= 0; j--) {
            if (messages[j]?.at) return messages[j].at;
        }
        if (turns[i]?.at) return turns[i].at;
    }
    return "";
}

function unreadCountFromTurns(turns, readAt) {
    let count = 0;
    for (const turn of turns || []) {
        for (const m of turn?.messages || []) {
            if (m?.role !== "assistant") continue;
            const at = String(m.at || turn.at || "");
            if (!at || at <= readAt) continue;
            if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
                count += sayTextsFromMessage(m).filter((text) => !isSilentMarkedText(text)).length;
                continue;
            }
            const text = typeof m.content === "string" ? m.content.trim() : "";
            if ((text && !isSilentMarkedText(text)) || m.attachments?.length) count += 1;
        }
    }
    return count;
}

export function writePreview(chatId, turns) {
    try {
        const manifest = loadManifest(chatId);
        if (!manifest) return;
        if (typeof manifest.readAt !== "string") manifest.readAt = manifest.lastActivityAt || lastActivityAtFromTurns(turns) || "";
        const text = previewSnippetFromTurns(turns);
        if (text) manifest.preview = text;
        else delete manifest.preview;
        const lastAt = lastActivityAtFromTurns(turns);
        if (lastAt) manifest.lastActivityAt = lastAt;
        manifest.unread = unreadCountFromTurns(turns, manifest.readAt);
        saveManifest(chatId, manifest);
    } catch (err) {
        console.error(`tabyBot: preview write failed (${chatId}):`, err?.message || err);
    }
}

export function markChatRead(chatId) {
    const manifest = loadManifest(chatId);
    if (!manifest) return false;
    const had = Number(manifest.unread) > 0;
    const now = new Date().toISOString();
    manifest.readAt = manifest.lastActivityAt && manifest.lastActivityAt > now ? manifest.lastActivityAt : now;
    manifest.unread = 0;
    saveManifest(chatId, manifest);
    return had;
}
