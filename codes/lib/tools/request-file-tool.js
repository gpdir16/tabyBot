import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { agentWorkDir } from "../paths.js";
import { getFile } from "../web/files.js";

export const requestFileToolDefinitions = [
    {
        type: "function",
        function: {
            name: "request_file",
            description:
                "Copy a user-uploaded file (or any stored file attachment) into this agent's workspace. Pass the id shown in an [attached file: name (type) id=<id>] line. Returns the file name in the workspace; use file_read or terminal_run on that relative path. Existing identical copies are reused without overwriting.",
            parameters: {
                type: "object",
                properties: {
                    id: { type: "string", description: "Attachment id from the [attached file: ... id=<id>] line" },
                },
                required: ["id"],
            },
        },
    },
];

function digest(filePath) {
    return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function sameFile(a, b) {
    if (fs.statSync(a).size !== fs.statSync(b).size) return false;
    return digest(a) === digest(b);
}

function safeName(name) {
    const base = path.basename(String(name || "file").replace(/\\/g, "/"));
    const cleaned = base
        .replace(/[^\p{L}\p{N}._\- ()[\]]+/gu, "_")
        .replace(/^\.+$/, "")
        .slice(0, 120)
        .trim();
    return cleaned || "file";
}

export function executeRequestFileTool(_name, args, ctx = {}) {
    const agentId = ctx.agentId;
    if (!agentId) return { error: "no agent in this turn" };
    const id = String(args?.id || "").trim();
    const source = getFile(id);
    if (!source) return { error: `Unknown file id: ${id || "(empty)"}` };

    const workDir = agentWorkDir(agentId);
    fs.mkdirSync(workDir, { recursive: true });
    const original = safeName(source.name);
    const ext = path.extname(original);
    const stem = ext ? original.slice(0, -ext.length) : original;
    let name = original;
    for (let i = 2; i < 1000; i += 1) {
        const dest = path.join(workDir, name);
        if (!fs.existsSync(dest)) {
            fs.copyFileSync(source.filePath, dest);
            return { ok: true, id, file: name, size: fs.statSync(dest).size, reused: false };
        }
        if (fs.statSync(dest).isFile() && sameFile(source.filePath, dest)) {
            return { ok: true, id, file: name, size: fs.statSync(dest).size, reused: true };
        }
        name = `${stem} (${i})${ext}`;
    }
    return { error: `Could not find a free name in the workspace for ${original}` };
}
