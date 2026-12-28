import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir } from "../helpers/fs-fixture.js";

const ENV_KEYS = ["TABYBOT_MODE", "APP_ROOT"];
const HAS_DOCKERENV = fs.existsSync("/.dockerenv");

function dockerJudgements(t, probes) {
    const modulePath = fileURLToPath(new URL("../../codes/lib/install-paths.js", import.meta.url));
    const script = `
import fs from "node:fs";
const url = ${JSON.stringify(modulePath)};
const keys = ${JSON.stringify(ENV_KEYS)};
const original = fs.existsSync;
const results = [];
for (const probe of ${JSON.stringify(probes)}) {
    for (const key of keys) delete process.env[key];
    Object.assign(process.env, probe.env);
    fs.existsSync = probe.dockerenv ? (target) => target === "/.dockerenv" || original(target) : original;
    results.push((await import(url + "?case=" + results.length)).isDockerContainer());
}
process.stdout.write(JSON.stringify(results));
`;
    const env = { ...process.env };
    for (const key of ENV_KEYS) delete env[key];
    env.NODE_V8_COVERAGE = makeTempDir(t, "taby-cov-");
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8" });
    assert.equal(result.status, 0, `자식 프로세스 실패: ${result.stderr}`);
    return JSON.parse(result.stdout);
}

test("characterization: /.dockerenv와 환경 변수 조합별 판정", (t) => {
    const probes = [
        { env: {}, dockerenv: true, expected: true },
        { env: { TABYBOT_MODE: "docker", APP_ROOT: "/app" }, dockerenv: false, expected: true },
        { env: { TABYBOT_MODE: "  DOCKER  ", APP_ROOT: "  /app  " }, dockerenv: false, expected: true },
        { env: { TABYBOT_MODE: "docker", APP_ROOT: "/app/" }, dockerenv: false, expected: false },
        { env: { TABYBOT_MODE: "docker", APP_ROOT: "/app/lib" }, dockerenv: false, expected: false },
        { env: { TABYBOT_MODE: "local", APP_ROOT: "/app" }, dockerenv: false, expected: false },
        { env: { TABYBOT_MODE: "docker" }, dockerenv: false, expected: false },
        { env: { APP_ROOT: "/app" }, dockerenv: false, expected: false },
        { env: { TABYBOT_MODE: "   ", APP_ROOT: "/app" }, dockerenv: false, expected: false },
        { env: {}, dockerenv: false, expected: false },
    ];
    const results = dockerJudgements(t, probes);
    assert.equal(results.length, probes.length);
    for (let i = 0; i < probes.length; i++) {
        const { env, dockerenv, expected } = probes[i];
        assert.equal(results[i], HAS_DOCKERENV || expected, `환경=${JSON.stringify(env)} dockerenv=${dockerenv}`);
    }
});

test("isDockerContainer: /.dockerenv 검사가 던져도 무시하고 환경 변수로 판정하며, 결과를 캐시한다", async () => {
    const modulePath = fileURLToPath(new URL("../../codes/lib/install-paths.js", import.meta.url));
    const saved = { mode: process.env.TABYBOT_MODE, root: process.env.APP_ROOT };
    const original = fs.existsSync;
    process.env.TABYBOT_MODE = "docker";
    process.env.APP_ROOT = "/app";
    fs.existsSync = () => {
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    };
    try {
        const { isDockerContainer } = await import(`${modulePath}?cache=${Date.now()}`);
        assert.equal(isDockerContainer(), true);
        delete process.env.TABYBOT_MODE;
        process.env.APP_ROOT = "/nowhere";
        assert.equal(isDockerContainer(), true);
    } finally {
        fs.existsSync = original;
        if (saved.mode === undefined) delete process.env.TABYBOT_MODE;
        else process.env.TABYBOT_MODE = saved.mode;
        if (saved.root === undefined) delete process.env.APP_ROOT;
        else process.env.APP_ROOT = saved.root;
    }
});
