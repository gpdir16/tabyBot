#!/usr/bin/env node
// 테스트 커버리지 밀도 보고기.
// Node 테스트 러너의 lcov 출력을 읽어 "로드조차 되지 않은 파일"을 0%로 채워 전체 그림을 보여준다.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCAN_DIRS = ["codes/lib", "codes"];
const IGNORE = [/node_modules/, /codes\/public\//, /\.test\.js$/];

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
    const hit = argv.find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.split("=").slice(1).join("=") : fallback;
};
const MIN_LINES = Number(flag("min-lines", "0"));
const MIN_FILES = Number(flag("min-files", "0"));
const SHOW = Number(flag("show", "25"));
const JSON_OUT = flag("json", "");

function walk(dir, exts, acc = []) {
    if (!fs.existsSync(dir)) return acc;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === "node_modules" || entry.name === "public") continue;
            walk(full, exts, acc);
        } else if (exts.some((ext) => entry.name.endsWith(ext))) {
            acc.push(full);
        }
    }
    return acc;
}

const sourceFiles = [];
for (const dir of SCAN_DIRS) {
    for (const file of walk(path.join(ROOT, dir), [".js", ".mjs"])) {
        if (IGNORE.some((re) => re.test(file))) continue;
        if (!sourceFiles.includes(file)) sourceFiles.push(file);
    }
}
sourceFiles.sort();

const lcovPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "taby-cov-")), "lcov.info");
const result = spawnSync(
    process.execPath,
    [
        "--test",
        "--experimental-test-coverage",
        "--test-reporter=spec",
        "--test-reporter-destination=stdout",
        "--test-reporter=lcov",
        `--test-reporter-destination=${lcovPath}`,
        "test/",
    ],
    { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
);

if (result.status !== 0) {
    process.stderr.write(result.stdout || "");
    process.stderr.write(result.stderr || "");
    console.error("\n테스트가 실패했습니다. 커버리지를 계산하지 않습니다.");
    process.exit(result.status || 1);
}

const lcov = fs.existsSync(lcovPath) ? fs.readFileSync(lcovPath, "utf8") : "";
const measured = new Map();
for (const block of lcov.split("end_of_record")) {
    const pick = (tag) => {
        const hit = block.match(new RegExp(`^${tag}:(.+)$`, "m"));
        return hit ? hit[1].trim() : null;
    };
    const sf = pick("SF");
    if (!sf) continue;
    const toNum = (value) => (value == null ? 0 : Number(value));
    const lf = toNum(pick("LF"));
    const lh = toNum(pick("LH"));
    const brf = toNum(pick("BRF"));
    const brh = toNum(pick("BRH"));
    const fnf = toNum(pick("FNF"));
    const fnh = toNum(pick("FNH"));
    measured.set(path.resolve(ROOT, sf), {
        lines: lf ? (lh / lf) * 100 : 100,
        branches: brf ? (brh / brf) * 100 : 100,
        funcs: fnf ? (fnh / fnf) * 100 : 100,
        lf,
        lh,
        loaded: true,
    });
}

const rows = sourceFiles.map((file) => {
    const hit = measured.get(file);
    return {
        rel: path.relative(ROOT, file),
        lines: hit ? hit.lines : 0,
        branches: hit ? hit.branches : 0,
        funcs: hit ? hit.funcs : 0,
        loaded: Boolean(hit),
        lf: hit?.lf || 0,
    };
});

const loaded = rows.filter((r) => r.loaded);
const totalLines = rows.reduce((sum, r) => sum + (r.loaded ? r.lf : 0), 0);
const coveredLines = loaded.reduce((sum, r) => sum + (r.lines / 100) * r.lf, 0);

const pct = (n) => `${n.toFixed(1).padStart(5)}%`;
const pad = (text, width) => String(text).padStart(width);

console.log("");
console.log(`소스 파일 ${rows.length}개 중 테스트가 로드하는 파일 ${loaded.length}개 (${((loaded.length / rows.length) * 100).toFixed(1)}%)`);
console.log(`줄 커버리지 ${pct((coveredLines / Math.max(1, totalLines)) * 100)}  (측정된 파일 기준)`);
console.log("");

console.log(`커버리지 낮은 순 상위 ${SHOW}개`);
console.log(`${pad("줄", 7)} ${pad("분기", 7)} ${pad("함수", 7)}  파일`);
for (const row of [...rows].sort((a, b) => a.lines - b.lines || a.rel.localeCompare(b.rel)).slice(0, SHOW)) {
    const label = row.loaded ? `${pct(row.lines)} ${pct(row.branches)} ${pct(row.funcs)}` : "  미로드   미로드   미로드";
    console.log(`${label}  ${row.rel}`);
}

const untested = rows.filter((r) => !r.loaded);
if (untested.length) {
    console.log("");
    console.log(`테스트가 한 번도 로드하지 않는 파일 ${untested.length}개`);
    for (const row of untested.slice(0, SHOW)) console.log(`  ${row.rel}`);
    if (untested.length > SHOW) console.log(`  ... 외 ${untested.length - SHOW}개`);
}

if (JSON_OUT) {
    fs.writeFileSync(JSON_OUT, `${JSON.stringify({ rows, loaded: loaded.length, total: rows.length }, null, 2)}\n`);
    console.log("");
    console.log(`JSON 저장: ${JSON_OUT}`);
}

const fileRatio = (loaded.length / rows.length) * 100;
const lineRatio = (coveredLines / Math.max(1, totalLines)) * 100;
let failed = false;
if (MIN_FILES && fileRatio < MIN_FILES) {
    console.error(`\n파일 커버리지 ${fileRatio.toFixed(1)}% < 목표 ${MIN_FILES}%`);
    failed = true;
}
if (MIN_LINES && lineRatio < MIN_LINES) {
    console.error(`\n줄 커버리지 ${lineRatio.toFixed(1)}% < 목표 ${MIN_LINES}%`);
    failed = true;
}
process.exit(failed ? 1 : 0);
