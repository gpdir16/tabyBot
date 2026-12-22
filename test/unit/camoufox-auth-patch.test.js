import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { makeTempDir, writeFile } from "../helpers/fs-fixture.js";

const SCRIPT = path.resolve("scripts/patch-camoufox-github-auth.mjs");
const ORIGINAL = "class GitHubDownloader {\n    async getAsset() {\n        response = await fetch(this.apiUrl);\n    }\n}\n";
const TOKEN = ["$", "{process.env.GITHUB_TOKEN}"].join("");
const PATCHED = ORIGINAL.replace(
    "        response = await fetch(this.apiUrl);\n",
    `        response = await fetch(this.apiUrl, process.env.GITHUB_TOKEN ? { headers: { Authorization: \`Bearer ${TOKEN}\` } } : undefined);\n`,
);

test("camoufox 인증 패치: GitHub API 요청에 토큰 헤더를 붙이고 두 번 실행해도 같다", (t) => {
    const root = makeTempDir(t);
    writeFile(root, "dist/pkgman.js", ORIGINAL);
    execFileSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });
    const first = fs.readFileSync(path.join(root, "dist/pkgman.js"), "utf8");
    assert.equal(first, PATCHED);
    execFileSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });
    assert.equal(fs.readFileSync(path.join(root, "dist/pkgman.js"), "utf8"), first);
});

test("camoufox 인증 패치: 대상 코드 모양이 다르면 실패한다", (t) => {
    const root = makeTempDir(t);
    writeFile(root, "dist/pkgman.js", "const fetch = other;\n");
    const result = spawnSync(process.execPath, [SCRIPT, root], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /expected one fetch call/);
});
