import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../atomic-file.js";
import { countRequestTokens, countTokens, getContextWindow } from "../agent/context.js";
import { tokenScale } from "../llm/token-estimate.js";
import { resolveExistingAgentPath } from "../paths.js";
import { filePathParamDescription, filePatchDescription, fileReadDescription } from "../path-labels.js";
import { isSecretStorePath } from "../secrets/store.js";

function getMaxFileReadTokens(ctx) {
    const window = getContextWindow(ctx.modelMeta);
    const used = ctx.contextTokens ? ctx.contextTokens() : countRequestTokens(ctx.messages || [], { model: ctx.modelMeta?.model });
    const remaining = Math.max(0, window - used);
    const half = Math.floor(remaining * 0.5);
    return Math.max(0, half - 1);
}

const fileReadCache = new Map();

const MAX_READ_BYTES = 8 * 1024 * 1024;

const VIEWABLE_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
// Claude API가 받는 이미지 한 장의 상한(5MB)에 맞춘다.
const MAX_VIEW_IMAGE_BYTES = 5 * 1024 * 1024;

function readImageFile(resolved, stat, ctx) {
    if (ctx?.modelMeta?.supportsVision !== true) return { error: "The current model cannot view images.", path: resolved };
    if (stat.size > MAX_VIEW_IMAGE_BYTES) {
        return {
            error: `image too large to view (${(stat.size / 1048576).toFixed(1)} MB > 5 MB). Take a viewport screenshot instead of a full-page one, or shrink it first.`,
            path: resolved,
        };
    }
    return { ok: true, path: resolved, imageBytes: stat.size, note: "The image is attached right after this result.", __image: resolved };
}

function splitLines(text) {
    if (!text) return [];
    const lines = text.split("\n");
    if (text.endsWith("\n") && lines.length > 0) lines.pop();
    return lines;
}

function joinLines(lines, { trailingNewline = false } = {}) {
    if (!lines.length) return trailingNewline ? "\n" : "";
    let out = lines.join("\n");
    if (trailingNewline) out += "\n";
    return out;
}

function formatLineNumbered(lines, startLine) {
    const width = String(startLine + lines.length - 1).length;
    return lines.map((line, i) => `${String(startLine + i).padStart(width, " ")}|${line}`).join("\n");
}

function sliceByLineRange(lines, startLine, endLine) {
    const start = Math.max(1, startLine ?? 1);
    const end = endLine == null ? lines.length : Math.min(lines.length, endLine);
    if (start > lines.length) return { start, end: start - 1, slice: [] };
    return { start, end, slice: lines.slice(start - 1, end) };
}

function truncateToTokenBudget(text, maxTokens, scale = 1) {
    const count = (chunk) => Math.ceil(countTokens(chunk) * scale);
    if (maxTokens <= 0) {
        return { text: "", tokens: 0, truncated: true };
    }
    const lines = text.split("\n");
    let lo = 0;
    let hi = lines.length;
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        const chunk = lines.slice(0, mid).join("\n");
        if (count(chunk) <= maxTokens) lo = mid;
        else hi = mid - 1;
    }
    const kept = lines.slice(0, lo).join("\n");
    return {
        text: kept,
        tokens: count(kept),
        truncated: lo < lines.length,
    };
}

const nullableInteger = (description) => ({
    description,
    anyOf: [{ type: "integer" }, { type: "null" }],
});

export const fileToolDefinitions = [
    {
        type: "function",
        function: {
            name: "file_read",
            description: fileReadDescription(),
            strict: true,
            parameters: {
                type: "object",
                additionalProperties: false,
                properties: {
                    path: {
                        type: "string",
                        description: filePathParamDescription(),
                    },
                    startLine: nullableInteger("First line to read (1-based). Null if unused."),
                    endLine: nullableInteger("Last line to read (1-based, inclusive). Null if unused."),
                    limit: nullableInteger("Number of lines from startLine. Null if unused."),
                },
                required: ["path", "startLine", "endLine", "limit"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "file_patch",
            description: filePatchDescription(),
            strict: true,
            parameters: {
                type: "object",
                additionalProperties: false,
                properties: {
                    path: {
                        type: "string",
                        description: filePathParamDescription(),
                    },
                    diff: {
                        type: "string",
                        description: "Unified diff (---/+++/@@ hunks). Use context lines, lines to remove (-), and lines to add (+).",
                    },
                },
                required: ["path", "diff"],
            },
        },
    },
];

export function executeFileRead(args, ctx = {}) {
    const resolved = resolveExistingAgentPath(args?.path, ctx.agentId);
    if (!resolved) return { error: "path is required" };
    if (isSecretStorePath(resolved)) return { error: "The secret vault files are off limits. Use {{secret:ID}} placeholders instead." };
    if (!fs.existsSync(resolved)) return { error: "file not found", path: resolved };
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return { error: "not a file", path: resolved };
    if (VIEWABLE_IMAGE_EXTS.has(path.extname(resolved).toLowerCase())) return readImageFile(resolved, stat, ctx);
    if (stat.size > MAX_READ_BYTES) {
        return {
            error: `file too large for file_read (${(stat.size / 1048576).toFixed(1)} MB > 8 MB). Use terminal_run with 'sed -n "START,ENDp" <path>' or head/tail to page through it.`,
            path: resolved,
        };
    }

    const maxTokens = getMaxFileReadTokens(ctx);
    if (maxTokens <= 0) {
        return {
            error: "No context budget left for file_read (must stay under 50% of remaining window)",
            maxTokens: 0,
        };
    }

    const startLine = args?.startLine;
    let endLine = args?.endLine;
    const limit = args?.limit;
    if (limit != null && startLine != null) {
        endLine = startLine + Math.max(0, limit) - 1;
    } else if (limit != null) {
        endLine = limit;
    }

    const cacheKey = `${resolved}:${startLine ?? 1}:${endLine ?? "end"}:${stat.mtimeMs}`;
    if (fileReadCache.has(cacheKey)) {
        const prev = fileReadCache.get(cacheKey);
        return {
            path: resolved,
            startLine: prev.start,
            endLine: prev.end,
            totalLines: prev.totalLines,
            content: `[Already read in this turn. Content suppressed to save context. Re-read with a different startLine/endLine if you need it again, or use the previous result.]`,
            deduped: true,
        };
    }

    const head = Buffer.alloc(Math.min(8000, stat.size));
    const fd = fs.openSync(resolved, "r");
    try {
        fs.readSync(fd, head, 0, head.length, 0);
    } finally {
        fs.closeSync(fd);
    }
    if (head.includes(0)) {
        return { error: "not a text file", path: resolved };
    }

    const content = fs.readFileSync(resolved, "utf8");
    ctx.fileSnapshots?.set(resolved, content);

    const lines = splitLines(content);
    const totalLines = lines.length;
    const requestedStart = Math.max(1, startLine ?? 1);
    const requestedEnd = endLine == null ? totalLines : Math.min(totalLines, endLine);

    const { start, end, slice } = sliceByLineRange(lines, requestedStart, requestedEnd);
    const joined = formatLineNumbered(slice, start);

    const { text, tokens, truncated } = truncateToTokenBudget(joined, maxTokens, tokenScale(ctx.modelMeta?.model));
    const returnedLineCount = text ? text.split("\n").length : 0;

    const notes = [];
    if (truncated)
        notes.push(
            `Output truncated to fit context budget (${totalLines} total lines). Use startLine=${start + returnedLineCount} to read the next page.`,
        );

    fileReadCache.set(cacheKey, { start, end, totalLines });

    return {
        path: resolved,
        startLine: start,
        endLine: truncated && returnedLineCount > 0 ? start + returnedLineCount - 1 : end,
        totalLines,
        content: text,
        tokens,
        maxTokens,
        truncated,
        ...(notes.length ? { note: notes.join(" ") } : {}),
    };
}

export function clearFileReadCache() {
    fileReadCache.clear();
}

function parseUnifiedDiff(diffText) {
    const lines = diffText.replace(/\r\n/g, "\n").split("\n");
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    const hunks = [];
    let currentHunk = null;
    for (const line of lines) {
        if (line.startsWith("@@")) {
            if (currentHunk) hunks.push(currentHunk);
            const m = line.match(/@@\s*-(\d+)(?:,\d+)?\s*\+\d+(?:,\d+)?\s*@@/);
            currentHunk = { oldStart: m ? parseInt(m[1], 10) : null, lines: [] };
        } else if (currentHunk) {
            if (line === "\\ No newline at end of file") continue;
            if (line === "") {
                currentHunk.lines.push(" ");
                continue;
            }
            const prefix = line[0];
            if (prefix !== " " && prefix !== "+" && prefix !== "-") continue;
            currentHunk.lines.push(line);
        }
    }
    if (currentHunk) hunks.push(currentHunk);
    return hunks;
}

const LINE_NUMBER_PREFIX = /^\s*\d+\|/;

function findBlock(fileLines, block, sameLine) {
    const found = [];
    for (let i = 0; i + block.length <= fileLines.length; i++) {
        let ok = true;
        for (let j = 0; j < block.length; j++) {
            if (!sameLine(fileLines[i + j], block[j])) {
                ok = false;
                break;
            }
        }
        if (ok) found.push(i);
    }
    return found;
}

const exactLine = (a, b) => a === b;
const looseLine = (a, b) => a.trimEnd() === b.trimEnd();

function previewLines(lines) {
    const shown = lines.slice(0, 3).map((l) => JSON.stringify(l.length > 120 ? `${l.slice(0, 120)}…` : l));
    return shown.join(", ") + (lines.length > 3 ? ` … (${lines.length} lines)` : "");
}

function applyHunk(fileLines, hunk, index, offset) {
    let oldLines = hunk.lines.filter((l) => l.startsWith(" ") || l.startsWith("-")).map((l) => l.slice(1));
    let newLines = hunk.lines.filter((l) => l.startsWith(" ") || l.startsWith("+")).map((l) => l.slice(1));
    const expected = hunk.oldStart == null ? null : Math.max(0, hunk.oldStart - 1 + offset);

    if (!oldLines.length) {
        const at = Math.min(fileLines.length, expected ?? fileLines.length);
        return { ok: true, result: [...fileLines.slice(0, at), ...newLines, ...fileLines.slice(at)], offset: offset + newLines.length };
    }

    let found = findBlock(fileLines, oldLines, exactLine);
    if (!found.length) found = findBlock(fileLines, oldLines, looseLine);
    if (!found.length && oldLines.every((l) => l === "" || LINE_NUMBER_PREFIX.test(l))) {
        const strip = (l) => l.replace(LINE_NUMBER_PREFIX, "");
        oldLines = oldLines.map(strip);
        newLines = newLines.map(strip);
        found = findBlock(fileLines, oldLines, exactLine);
        if (!found.length) found = findBlock(fileLines, oldLines, looseLine);
    }
    if (!found.length) {
        return {
            ok: false,
            error: `Hunk ${index + 1}: its context/removed lines were not found in the file: ${previewLines(oldLines)}. Copy them exactly from the latest file_read, without the "N|" line-number prefix, and include a few unchanged lines around the change.`,
        };
    }
    if (found.length > 1 && expected == null) {
        return {
            ok: false,
            error: `Hunk ${index + 1}: its lines match ${found.length} places in the file. Add more unchanged context lines or a "@@ -LINE" header so the place is unique.`,
        };
    }
    const at = expected == null ? found[0] : found.reduce((best, i) => (Math.abs(i - expected) < Math.abs(best - expected) ? i : best));
    const result = [...fileLines.slice(0, at), ...newLines, ...fileLines.slice(at + oldLines.length)];
    return { ok: true, result, offset: offset + (at - (expected ?? at)) + newLines.length - oldLines.length };
}

export function executeFilePatch(args, ctx = {}) {
    const resolved = resolveExistingAgentPath(args?.path, ctx.agentId);
    if (!resolved) return { error: "path is required" };
    if (isSecretStorePath(resolved)) return { error: "The secret vault files are off limits. Use {{secret:ID}} placeholders instead." };
    if (!fs.existsSync(resolved)) return { error: "file not found", path: resolved };

    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return { error: "not a file", path: resolved };

    const snapshot = ctx.fileSnapshots?.get(resolved);
    if (snapshot === undefined) {
        return { error: "Must file_read this path in this turn before patching." };
    }

    const currentContent = fs.readFileSync(resolved, "utf8");
    if (currentContent !== snapshot) {
        return { error: "File changed since last read. Re-read it before patching." };
    }

    const hunks = parseUnifiedDiff(args?.diff || "");
    if (!hunks.length) return { error: "No valid hunks in diff" };

    const fileLines = splitLines(currentContent);
    let resultLines = fileLines;
    let offset = 0;
    const sorted = hunks.some((h) => h.oldStart == null) ? hunks : [...hunks].sort((a, b) => a.oldStart - b.oldStart);
    for (const [index, hunk] of sorted.entries()) {
        const applied = applyHunk(resultLines, hunk, index, offset);
        if (!applied.ok) return applied;
        resultLines = applied.result;
        offset = applied.offset;
    }
    const newContent = joinLines(resultLines, { trailingNewline: currentContent.endsWith("\n") });
    writeFileAtomic(resolved, newContent);
    ctx.fileSnapshots?.set(resolved, newContent);

    return {
        ok: true,
        path: resolved,
        linesWritten: resultLines.length,
    };
}
