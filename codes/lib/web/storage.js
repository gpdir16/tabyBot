import fs from "node:fs/promises";
import path from "node:path";
import { CAMOFOX_DIR, SESSION_DIR, TEMP_DIR as SYSTEM_TEMP_DIR, UPLOADS_DIR, USER_DIR } from "../paths.js";
import { camofoxUser } from "../computer/camofox-user.js";
import { browserPaths, browserTabsSummary, clearBrowserData } from "./computer/browser-data.js";

const CACHE_MS = 20_000;
const BROWSER_TARGETS = new Set(["tabs", "downloads", "profile", "all"]);

const SESSION_PREFIX = path.resolve(SESSION_DIR) + path.sep;
const CAMOFOX_PREFIX = path.resolve(CAMOFOX_DIR) + path.sep;
const UPLOAD_PREFIX = path.resolve(UPLOADS_DIR) + path.sep;
const TEMP_PREFIX = path.resolve(SYSTEM_TEMP_DIR) + path.sep;

let cached = null;
let walking = null;

async function walkDir(dir, onFile) {
    let entries;
    try {
        entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
        return;
    }
    const nextDirs = [];
    let cursor = 0;
    const workers = new Array(Math.min(16, entries.length)).fill(0).map(async () => {
        while (cursor < entries.length) {
            const entry = entries[cursor++];
            const full = path.join(dir, entry.name);
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) {
                nextDirs.push(full);
                continue;
            }
            if (!entry.isFile()) continue;
            try {
                const st = await fs.stat(full);
                onFile(full, st.size);
            } catch {
                // 읽는 사이 사라진 파일은 크기에서 뺀다
            }
        }
    });
    await Promise.all(workers);
    await Promise.all(nextDirs.map((sub) => walkDir(sub, onFile)));
}

async function measureUserDir() {
    const browserPathsByKey = browserPaths();
    const prefixes = Object.entries(browserPathsByKey).map(([key, dir]) => [key, path.resolve(dir) + path.sep]);
    const sizes = { session: 0, uploads: 0, cache: 0, camofox: 0, files: 0 };
    const browser = Object.fromEntries(Object.keys(browserPathsByKey).map((key) => [key, 0]));
    let total = 0;
    await walkDir(USER_DIR, (full, size) => {
        total += size;
        if (full.startsWith(SESSION_PREFIX)) sizes.session += size;
        else if (full.startsWith(CAMOFOX_PREFIX)) sizes.camofox += size;
        else if (full.startsWith(UPLOAD_PREFIX)) sizes.uploads += size;
        else if (full.startsWith(TEMP_PREFIX)) sizes.cache += size;
        else sizes.files += size;
        for (const [key, prefix] of prefixes) {
            if (full.startsWith(prefix)) browser[key] += size;
        }
    });
    return { total, sizes, browser };
}

function sizes() {
    if (cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached);
    if (walking) return walking;
    walking = measureUserDir()
        .then((value) => {
            cached = { at: Date.now(), ...value };
            return cached;
        })
        .finally(() => {
            walking = null;
        });
    return walking;
}

async function diskInfo() {
    try {
        const st = await fs.statfs(USER_DIR);
        const total = st.bsize * st.blocks;
        const free = st.bsize * st.bavail;
        return { total, free, used: total - free };
    } catch {
        return null;
    }
}

const ITEM_KEYS = ["session", "uploads", "camofox", "cache", "files"];

export async function storageSummary() {
    const [sizeInfo, disk, live] = await Promise.all([sizes(), diskInfo(), browserTabsSummary().catch(() => null)]);
    return {
        ok: true,
        disk,
        total: sizeInfo.total,
        items: ITEM_KEYS.map((key) => ({ key, size: sizeInfo.sizes[key] || 0 })),
        browser: {
            profile: camofoxUser(),
            running: Boolean(live?.running),
            tabs: Number(live?.tabs || 0),
            sizes: sizeInfo.browser,
        },
    };
}

export async function clearBrowserStorage(target) {
    if (!BROWSER_TARGETS.has(target)) return { error: "unknown_target" };
    const r = await clearBrowserData(target);
    if (r.error) return { error: r.error };
    cached = null;
    return { ...(await storageSummary()), cleared: target };
}
