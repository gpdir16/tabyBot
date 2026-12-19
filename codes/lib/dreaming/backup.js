import fs from "node:fs";
import path from "node:path";
import { USER_DIR } from "../paths.js";
import { quarantineOne } from "../web/computer/trash.js";
import { defaultTimeZone, isValidTimeZone } from "../scheduling/time.js";
import { DREAMS_DIR } from "./state.js";

export { DREAMS_DIR };

export const SNAPSHOT_KEEP = 14;
const DATE_DIR_RE = /^\d{4}-\d{2}-\d{2}$/;

export function localDateKey(now = new Date(), timeZone = "") {
    const tz = isValidTimeZone(timeZone) ? timeZone : defaultTimeZone();
    try {
        const parts = new Intl.DateTimeFormat("en-US", {
            timeZone: tz,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
        }).formatToParts(now);
        const pick = (type) => parts.find((p) => p.type === type)?.value || "";
        return `${pick("year")}-${pick("month")}-${pick("day")}`;
    } catch {
        return now.toISOString().slice(0, 10);
    }
}

function copyFileIfExists(src, dest) {
    try {
        if (!fs.statSync(src).isFile()) return 0;
    } catch {
        return 0;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    return 1;
}

function copyMarkdownTree(srcDir, destDir) {
    let copied = 0;
    let entries;
    try {
        entries = fs.readdirSync(srcDir, { withFileTypes: true });
    } catch {
        return 0;
    }
    for (const entry of entries) {
        const src = path.join(srcDir, entry.name);
        const dest = path.join(destDir, entry.name);
        if (entry.isDirectory()) copied += copyMarkdownTree(src, dest);
        else if (entry.isFile() && entry.name.endsWith(".md")) {
            fs.mkdirSync(destDir, { recursive: true });
            fs.copyFileSync(src, dest);
            copied += 1;
        }
    }
    return copied;
}

function copyTree(srcDir, destDir) {
    let copied = 0;
    fs.mkdirSync(destDir, { recursive: true });
    let entries;
    try {
        entries = fs.readdirSync(srcDir, { withFileTypes: true });
    } catch {
        return 0;
    }
    for (const entry of entries) {
        const src = path.join(srcDir, entry.name);
        const dest = path.join(destDir, entry.name);
        if (entry.isDirectory()) copied += copyTree(src, dest);
        else if (entry.isFile()) {
            fs.copyFileSync(src, dest);
            copied += 1;
        }
    }
    return copied;
}

export async function pruneSnapshots(backupsRoot, keep = SNAPSHOT_KEEP, { trashDir = path.join(path.dirname(backupsRoot), "trash") } = {}) {
    let names;
    try {
        names = fs
            .readdirSync(backupsRoot, { withFileTypes: true })
            .filter((e) => e.isDirectory() && DATE_DIR_RE.test(e.name))
            .map((e) => e.name);
    } catch {
        return [];
    }
    names.sort();
    const drop = names.slice(0, Math.max(0, names.length - keep));
    for (const name of drop) {
        const full = path.join(backupsRoot, name);
        await quarantineOne(full, fs.lstatSync(full), { trashDir });
    }
    return drop;
}

export async function takeDailySnapshot({ userDir = USER_DIR, backupsDir = "", timeZone = "", now = new Date() } = {}) {
    const date = localDateKey(now, timeZone);
    const backupsRoot = backupsDir || path.join(userDir, "system", "backups");
    const dir = path.join(backupsRoot, date);
    if (fs.existsSync(dir)) return { skipped: true, date, dir, copied: 0 };

    fs.mkdirSync(dir, { recursive: true });
    let copied = 0;
    const agentsRoot = path.join(userDir, "agents");
    copied += copyFileIfExists(path.join(agentsRoot, "memory.md"), path.join(dir, "memory.md"));

    const agents = fs.existsSync(agentsRoot)
        ? fs
              .readdirSync(agentsRoot, { withFileTypes: true })
              .filter((e) => e.isDirectory())
              .map((e) => e.name)
        : [];
    for (const id of agents) {
        copied += copyFileIfExists(path.join(agentsRoot, id, "memory.md"), path.join(dir, "agents", id, "memory.md"));
        copied += copyMarkdownTree(path.join(agentsRoot, id, "work"), path.join(dir, "agents", id, "work"));
    }

    const skillsSrc = path.join(userDir, "skills");
    if (fs.existsSync(skillsSrc)) copied += copyTree(skillsSrc, path.join(dir, "skills"));

    const pruned = await pruneSnapshots(backupsRoot, SNAPSHOT_KEEP, { trashDir: path.join(userDir, "system", "trash") });
    return { skipped: false, date, dir, copied, pruned };
}
