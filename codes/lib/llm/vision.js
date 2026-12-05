import fs from "node:fs";
import path from "node:path";
import { sanitizeTextForLlm } from "./sanitize-messages.js";
import { estimateTextTokens } from "./token-estimate.js";

const IMAGE_MIMES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif"]);

export function isVisionImageMime(mimeType) {
    return IMAGE_MIMES.has(
        String(mimeType || "")
            .toLowerCase()
            .split(";")[0]
            .trim(),
    );
}

const EXT_MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

// data URI는 base64로 약 1.4배가 된다. 메모리와 요청 크기를 막으려 상한을 둔다.
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export function visionImagePart(imagePath, mime) {
    try {
        if (!imagePath || !fs.existsSync(imagePath)) return null;
        const stat = fs.statSync(imagePath);
        if (!stat.isFile() || !stat.size) return null;
        if (stat.size > MAX_IMAGE_BYTES) {
            return {
                type: "text",
                text: `[Image too large to send inline: ${path.basename(imagePath)} (${Math.round(stat.size / 1048576)} MB)]`,
            };
        }
        const useMime =
            String(mime || "image/png")
                .toLowerCase()
                .split(";")[0]
                .trim() || "image/png";
        const buf = fs.readFileSync(imagePath);
        return {
            type: "image_url",
            image_url: { url: `data:${useMime};base64,${buf.toString("base64")}`, detail: "high" },
        };
    } catch {
        return null;
    }
}

export function buildToolResultContent(text, imagePath, { visionEnabled = false } = {}) {
    const safeText = sanitizeTextForLlm(String(text || ""));
    if (!visionEnabled) return safeText;
    const ext = path.extname(imagePath || "").toLowerCase();
    const part = imagePath ? visionImagePart(imagePath, EXT_MIME[ext] || "image/png") : null;
    const parts = [];
    if (safeText) parts.push({ type: "text", text: safeText });
    if (part) parts.push(part);
    if (!parts.length) return safeText;
    if (parts.length === 1 && parts[0].type === "text") return parts[0].text;
    if (!parts.some((p) => p.type === "text")) parts.unshift({ type: "text", text: safeText });
    return parts;
}

export function estimateContentTokens(content) {
    if (typeof content === "string") return estimateTextTokens(content);
    if (!Array.isArray(content)) return 0;
    let n = 0;
    for (const part of content) {
        if (part.type === "text") n += estimateTextTokens(part.text);
        if (part.type === "image_url") n += 1100;
    }
    return n;
}
