// Camoufox는 OS 위장용으로 윈도우, 맥, 리눅스 폰트를 2GB 넘게 싣는다. 지문 OS가 리눅스면 readBy.lin 그룹과 camoufox-js 허용 목록만 페이지에 보인다.
// 전체, 리눅스 그룹만, 허용 목록만 남긴 세 경우의 화면이 픽셀 단위로 같아서 나머지를 지운다.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const [installDir, camoufoxJsDir] = process.argv.slice(2);
const fontsDir = path.join(installDir || "", "fonts");

function skip(reason) {
    console.warn(`prune-camoufox-fonts: skipped (${reason})`);
    process.exit(0);
}

if (!installDir || !camoufoxJsDir) skip("usage: prune-camoufox-fonts.mjs <camoufox dir> <camoufox-js dir>");

let groups;
let allowed;
try {
    groups = JSON.parse(fs.readFileSync(path.join(fontsDir, "groups.json"), "utf8"));
    const config = await import(pathToFileURL(path.join(camoufoxJsDir, "dist", "mappings", "fonts.config.js")).href);
    // 허용 목록은 언어별 선택지일 뿐, fontconfig 기본 글꼴과 대체 글꼴은 담고 있지 않다.
    // 같이 남기지 않으면 sans-serif가 엉뚱한 언어 글꼴로 잡혀 라틴 문자와 한글이 깨진다.
    const required = [
        "Noto Sans",
        "Noto Serif",
        "Noto Sans UI",
        "Noto Sans Mono",
        "DejaVu Sans",
        "DejaVu Sans Mono",
        "Droid Sans Fallback",
        "Z003",
        "Noto Sans CJK JP",
        "Noto Sans CJK KR",
        "Noto Sans CJK SC",
        "Noto Sans CJK TC",
        "Noto Sans CJK HK",
        "Noto Serif CJK JP",
        "Noto Serif CJK KR",
        "Noto Serif CJK SC",
        "Noto Serif CJK TC",
        "Noto Serif CJK HK",
    ];
    allowed = new Set([...(config.default?.lin || []), ...required]);
    // Camoufox 내부 화이트리스트도 같은 글꼴을 허용해야 한다. 파일만 남기면 기본 글꼴과 대체 글꼴이 다시 차단된다.
    const missing = required.filter((name) => !(config.default?.lin || []).includes(name));
    if (missing.length) {
        const configFile = path.join(camoufoxJsDir, "dist", "mappings", "fonts.config.js");
        const source = fs.readFileSync(configFile, "utf8");
        const marker = "    lin: [";
        if (!source.includes(marker)) skip("linux allow list marker not found");
        const additions = missing.map((name) => `        ${JSON.stringify(name)},`).join("\n");
        fs.writeFileSync(configFile, source.replace(marker, `${marker}\n${additions}`), "utf8");
    }
} catch (err) {
    skip(err.message);
}
const linGroups = new Set(groups?.readBy?.lin || []);
if (!linGroups.size || !allowed.size) skip("no linux font groups or allow list");

function families(file) {
    const out = execFileSync("fc-scan", ["--format", "%{family}\n", file], { encoding: "utf8" });
    return out
        .split(/[\n,]/)
        .map((name) => name.trim())
        .filter(Boolean);
}

function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? walk(full) : [full];
    });
}

// fc-scan이 도중에 실패하면 아무것도 지우지 않도록 지울 목록을 먼저 다 만든 뒤 지운다.
const drop = [];
const keep = [];
try {
    for (const group of groups.groups || []) {
        const dir = path.join(fontsDir, group);
        if (!fs.existsSync(dir)) continue;
        if (!linGroups.has(group)) {
            drop.push(dir);
            continue;
        }
        for (const file of walk(dir)) {
            (families(file).some((name) => allowed.has(name)) ? keep : drop).push(file);
        }
    }
} catch (err) {
    skip(`fc-scan failed: ${err.message}`);
}
if (!keep.length) skip("no font file matched the allow list");

let freed = 0;
const sizeOf = (target) => (fs.statSync(target).isDirectory() ? walk(target).reduce((n, f) => n + fs.statSync(f).size, 0) : fs.statSync(target).size);
for (const target of drop) {
    freed += sizeOf(target);
    fs.rmSync(target, { recursive: true, force: true });
}
console.log(`prune-camoufox-fonts: kept ${keep.length} files, freed ${(freed / 1048576).toFixed(0)} MB`);
