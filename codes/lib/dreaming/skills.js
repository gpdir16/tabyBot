import fs from "node:fs";
import path from "node:path";
import { SKILLS_DIR, TRASH_DIR } from "../paths.js";
import { writeFileAtomic } from "../atomic-file.js";
import { readSkillSummary } from "../skills-catalog.js";
import { quarantineOne } from "../web/computer/trash.js";

export const SKILL_OP_TEXT_MAX = 20000;

function safeName(name) {
    const s = String(name || "").trim();
    if (!s || s === "." || s === ".." || s.includes("/") || s.includes("\\") || s.includes("\0")) return null;
    return s;
}

function skillDirs(root) {
    let entries = [];
    try {
        entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
        return [];
    }
    return entries
        .filter((e) => e.isDirectory() && !e.name.startsWith("."))
        .map((e) => e.name)
        .sort();
}

function countOccurrences(haystack, needle) {
    if (!needle) return 0;
    let count = 0;
    let idx = haystack.indexOf(needle);
    while (idx !== -1) {
        count += 1;
        idx = haystack.indexOf(needle, idx + needle.length);
    }
    return count;
}

export function listUserSkills({ skillsDir = SKILLS_DIR } = {}) {
    const list = [];
    for (const slug of skillDirs(skillsDir)) {
        const dir = path.join(skillsDir, slug);
        const file = path.join(dir, "SKILL.md");
        const stat = fs.existsSync(file) ? fs.statSync(file) : null;
        const hasSkill = Boolean(stat?.isFile());
        const summary = hasSkill ? readSkillSummary(dir) : null;
        list.push({
            slug,
            dir,
            file,
            hasSkill,
            summary: summary?.summary || "",
            updatedAt: stat?.mtime || null,
        });
    }
    return list;
}

export async function removeOrphanSkillDirs({ skillsDir = SKILLS_DIR, trashDir = TRASH_DIR } = {}) {
    const removed = [];
    for (const slug of skillDirs(skillsDir)) {
        const dir = path.join(skillsDir, slug);
        let stat;
        try {
            stat = fs.lstatSync(dir);
            if (!stat.isDirectory()) continue;
        } catch {
            continue;
        }
        if (fs.existsSync(path.join(dir, "SKILL.md"))) continue;
        await quarantineOne(dir, stat, { trashDir });
        removed.push(slug);
    }
    return removed;
}

function safeSkillDir(skillsDir, slug) {
    const name = safeName(slug);
    if (!name) return null;
    const dir = path.join(skillsDir, name);
    try {
        if (!fs.lstatSync(dir).isDirectory()) return null;
    } catch {
        return null;
    }
    return dir;
}

export async function applySkillOps(ops, { skillsDir = SKILLS_DIR, trashDir = TRASH_DIR } = {}) {
    const results = [];
    for (const op of Array.isArray(ops) ? ops : []) {
        const kind = String(op?.op || "");
        if (!["remove", "replace", "append"].includes(kind)) {
            results.push({ op, ok: false, detail: `unknown op: ${kind}` });
            continue;
        }
        const slug = String(op?.skill || "");
        const dir = safeSkillDir(skillsDir, slug);
        if (!dir) {
            results.push({ op, ok: false, detail: `unknown skill: ${slug}` });
            continue;
        }
        if (kind === "remove") {
            await quarantineOne(dir, fs.lstatSync(dir), { trashDir });
            results.push({ op, ok: true, detail: slug });
            continue;
        }

        const file = path.join(dir, "SKILL.md");
        let content;
        try {
            content = fs.readFileSync(file, "utf8");
        } catch {
            results.push({ op, ok: false, detail: "SKILL.md missing" });
            continue;
        }
        const text = String(op?.text ?? "");
        if (!text.trim()) {
            results.push({ op, ok: false, detail: "empty text" });
            continue;
        }
        if (text.length > SKILL_OP_TEXT_MAX) {
            results.push({ op, ok: false, detail: "text too long" });
            continue;
        }
        if (kind === "replace") {
            const find = String(op?.find ?? "");
            if (!find) {
                results.push({ op, ok: false, detail: "replace needs find" });
                continue;
            }
            if (countOccurrences(content, find) !== 1) {
                results.push({ op, ok: false, detail: "find not unique or not found" });
                continue;
            }
            writeFileAtomic(
                file,
                content.replace(find, () => text),
            );
        } else {
            const sep = content.endsWith("\n") ? "\n" : "\n\n";
            writeFileAtomic(file, `${content}${sep}${text.trim()}\n`);
        }
        results.push({ op, ok: true, detail: slug });
    }
    return results;
}

export function describeSkillOp(op) {
    const kind = String(op?.op || "");
    const slug = String(op?.skill || "");
    const detail =
        kind === "replace"
            ? `"${String(op?.find || "").slice(0, 60)}"`
            : `"${String(op?.text || "")
                  .trim()
                  .slice(0, 60)}"`;
    return `${kind} skill ${slug} ${detail}`;
}
