// 설정 > 저장공간: 이 앱이 서버 디스크에서 쓰는 공간을 항목별로 세어 보여 준다.
// 여기서는 아무것도 지우지 않는다. 업로드·전송한 파일은 사용자 파일이므로 보존 대상이다.
// 브라우저 데이터 정리는 computer/browser-data.js가 맡고, 저장공간 화면은 그 결과만 받아 보여 준다.
import fs from "node:fs/promises";
import path from "node:path";
import { USER_DIR } from "../paths.js";
import { camofoxUser } from "../computer/camofox-user.js";
import { browserPaths, browserTabsSummary, clearBrowserData } from "./computer/browser-data.js";

// 크기 계산은 사용자 폴더 전체를 훑는다(수만 개 파일). 설정 창을 여닫을 때마다 다시 세지 않게 잠깐 재사용한다.
const CACHE_MS = 20_000;
const BROWSER_TARGETS = new Set(["tabs", "downloads", "profile", "all"]);

// 사용자 폴더 안에서 따로 세는 하위 경로. 이 밖의 최상위 항목은 "files"로 합친다.
const UPLOAD_DIR = path.join(USER_DIR, "temp", "web-files");
const TEMP_DIR = path.join(USER_DIR, "temp");

let cached = null; // { at, total, sizes, browser }
let walking = null;

// 파일 크기를 모으며 훑는다. 심볼릭 링크는 따라가지 않는다(업로드 폴더가 저장소를 가리킨다).
async function walkDir(dir, onFile) {
    let entries;
    try {
        entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
            await walkDir(full, onFile);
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
}

// 한 번의 폴더 순회로 항목별 크기와 브라우저 하위 크기를 함께 모은다.
// (프로필은 수 GB라 따로 또 세면 그만큼 느려진다.)
async function measureUserDir() {
    const browserPathsByKey = browserPaths();
    const prefixes = Object.entries(browserPathsByKey).map(([key, dir]) => [key, path.resolve(dir) + path.sep]);
    const uploadPrefix = path.resolve(UPLOAD_DIR) + path.sep;
    const tempPrefix = path.resolve(TEMP_DIR) + path.sep;
    const sizes = { session: 0, uploads: 0, cache: 0, camofox: 0, files: 0 };
    const browser = Object.fromEntries(Object.keys(browserPathsByKey).map((key) => [key, 0]));
    let total = 0;
    await walkDir(USER_DIR, (full, size) => {
        total += size;
        const top = path.relative(USER_DIR, full).split(path.sep)[0];
        if (top === "session") sizes.session += size;
        else if (top === "camofox") sizes.camofox += size;
        else if (full.startsWith(uploadPrefix)) sizes.uploads += size;
        else if (full.startsWith(tempPrefix)) sizes.cache += size;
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

// 사용자 폴더가 있는 볼륨의 전체·여유 공간. 도커에서는 볼륨 용량이 곧 한도다.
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

// 화면에 보이는 항목. 업로드한 파일·보낸 파일은 지우면 안 되는 사용자 파일이라 따로 보여 준다.
// 브라우저 데이터는 아래 브라우저 절에서 하위 크기를 함께 보여 주지만 합계에는 들어가야 하므로 여기에도 둔다.
const ITEM_KEYS = ["session", "uploads", "camofox", "cache", "files"];

function items(sizesOf) {
    return ITEM_KEYS.map((key) => ({ key, size: sizesOf[key] || 0 }));
}

export async function storageSummary() {
    const [sizeInfo, disk, live] = await Promise.all([sizes(), diskInfo(), browserTabsSummary().catch(() => null)]);
    return {
        ok: true,
        disk,
        total: sizeInfo.total,
        items: items(sizeInfo.sizes),
        browser: {
            profile: camofoxUser(),
            running: Boolean(live?.running),
            tabs: Number(live?.tabs || 0),
            sizes: sizeInfo.browser,
        },
    };
}

// 브라우저 데이터 비우기. 사용자가 화면에서 확인한 뒤에만 부르며, 지운 뒤의 크기를 다시 세어 돌려준다.
export async function clearBrowserStorage(target) {
    if (!BROWSER_TARGETS.has(target)) return { error: "unknown_target" };
    const r = await clearBrowserData(target);
    if (r.error) return { error: r.error };
    cached = null;
    return { ...(await storageSummary()), cleared: target };
}
