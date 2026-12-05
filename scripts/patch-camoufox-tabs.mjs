// Camoufox 릴리스가 바뀌어 juggler 코드 모양이 달라지면 패치가 브라우저 안에서 조용히 실패하고 페이지마다 창이 다시 뜬다.
// 그래서 붙이기 전에 omni.ja에서 기대하는 코드를 확인하고 다르면 빌드를 멈춘다.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const ENTRY = "modules/juggler/TargetRegistry.js";
const EXPECTED = [
    "export class TargetRegistry",
    "export class PageTarget",
    "async _newPageInternal({browserContextId})",
    "this._browserToTarget.get(browser)",
    "browserContext.userContextId",
    "hasFailedToOverrideTimezone()",
    "'TabOpen'",
    "async updateViewportSize()",
    "this._window.resizeTo(",
];
const MARKER = "tabyBot: 새 페이지를 새 창이 아니라";

function fail(reason) {
    console.error(`patch-camoufox-tabs: ${reason}`);
    process.exit(1);
}

const [installDir] = process.argv.slice(2);
if (!installDir) fail("usage: patch-camoufox-tabs.mjs <camoufox dir>");

function readJarEntry(file, name) {
    const buf = fs.readFileSync(file);
    const nameBuf = Buffer.from(name);
    for (let i = buf.indexOf(nameBuf); i >= 0; i = buf.indexOf(nameBuf, i + 1)) {
        const header = i - 30;
        if (header < 0 || buf.readUInt32LE(header) !== 0x04034b50 || buf.readUInt16LE(header + 26) !== nameBuf.length) continue;
        // 크기가 데이터 뒤에 따로 적히는 형식이면 로컬 헤더의 크기가 0이라 읽을 수 없다
        if (buf.readUInt16LE(header + 6) & 0x08) fail(`${name} uses a data descriptor`);
        const method = buf.readUInt16LE(header + 8);
        const size = buf.readUInt32LE(header + 18);
        const start = header + 30 + nameBuf.length + buf.readUInt16LE(header + 28);
        const data = buf.subarray(start, start + size);
        if (method === 0) return data.toString("utf8");
        if (method === 8) return zlib.inflateRawSync(data).toString("utf8");
        fail(`${name} uses unsupported compression ${method}`);
    }
    fail(`${name} not found in ${file}`);
}

const source = readJarEntry(path.join(installDir, "omni.ja"), ENTRY);
const missing = EXPECTED.filter((snippet) => !source.includes(snippet));
if (missing.length) fail(`juggler changed, update camoufox-tabs.cfg (missing: ${missing.join(" | ")})`);

const cfgFile = path.join(installDir, "camoufox.cfg");
const cfg = fs.readFileSync(cfgFile, "utf8");
if (cfg.includes(MARKER)) {
    console.log("patch-camoufox-tabs: already applied");
} else {
    fs.appendFileSync(cfgFile, fs.readFileSync(new URL("./camoufox-tabs.cfg", import.meta.url), "utf8"));
    console.log("patch-camoufox-tabs: applied");
}
