import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    detectInstallHome,
    isDockerContainer,
    isManagedInstallEntry,
    managedInstallPathEnv,
    parseEnvValue,
    resolveManagedInstallHome,
} from "../../codes/lib/install-paths.js";
import { makeTempDir, writeFile } from "../helpers/fs-fixture.js";
import { forAll, textGen } from "../helpers/property.js";

const ENV_KEYS = ["TABYBOT_HOME", "TABYBOT_MODE", "APP_ROOT", "CODES_DIR", "HOME"];
// 도커 안에서 테스트를 돌리면 /.dockerenv 검사 때문에 isDockerContainer가 항상 참이 된다. 기대값을 환경에 맞춘다.
const HAS_DOCKERENV = fs.existsSync("/.dockerenv");

// 지정한 키들을 모두 지운 뒤 patch를 적용하고, 테스트가 끝나면 원래 값으로 되돌린다.
function useEnv(t, patch) {
    const saved = new Map();
    for (const key of ENV_KEYS) {
        saved.set(key, Object.hasOwn(process.env, key) ? process.env[key] : undefined);
        delete process.env[key];
    }
    for (const [key, value] of Object.entries(patch)) process.env[key] = value;
    t.after(() => {
        for (const [key, value] of saved) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
}

// process.argv[1]을 바꾼다. 테스트 하나에서 한 번만 부른다(복구 훅이 겹치지 않게).
function useArgv1(t, value) {
    const saved = process.argv.slice();
    process.argv[1] = value;
    t.after(() => {
        process.argv.length = 0;
        process.argv.push(...saved);
    });
}

// isDockerContainer는 모듈 수준 캐시를 쓴다. 한 프로세스 안에서는 첫 호출 결과가 그 프로세스에 고정되므로,
// 조합별 판정은 자식 프로세스에서 각각 새 모듈 인스턴스로 확인한다.
// 자식은 fs.existsSync를 잠시 바꿔 /.dockerenv가 있는 환경도 흉내 낸다.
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
    // 자식의 V8 커버리지를 임시 디렉터리로 돌려, 이 파일의 커버리지 보고서에 자식 인스턴스가 섞이지 않게 한다.
    env.NODE_V8_COVERAGE = makeTempDir(t, "taby-cov-");
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8" });
    assert.equal(result.status, 0, `자식 프로세스 실패: ${result.stderr}`);
    return JSON.parse(result.stdout);
}

// .env에 TABYBOT_MODE와 TABYBOT_HOME을 적어 둔 관리 설치 홈을 만든다.
function managedHome(t, mode = "local") {
    const home = makeTempDir(t);
    writeFile(home, ".env", `TABYBOT_MODE=${mode}\nTABYBOT_HOME=${home}\n`);
    return home;
}

// ── parseEnvValue ───────────────────────────────────────

test("parseEnvValue: 앞뒤 공백을 지우고 문자열로 만든다", () => {
    assert.equal(parseEnvValue("  abc  "), "abc");
    assert.equal(parseEnvValue("\t abc \n"), "abc");
    assert.equal(parseEnvValue("a b"), "a b");
    assert.equal(parseEnvValue(""), "");
    assert.equal(parseEnvValue("   "), "");
    assert.equal(parseEnvValue(null), "");
    assert.equal(parseEnvValue(undefined), "");
    assert.equal(parseEnvValue(0), "0");
    assert.equal(parseEnvValue(false), "false");
});

test("parseEnvValue: 값 전체를 감싼 따옴표만 벗긴다", () => {
    assert.equal(parseEnvValue('"a b"'), "a b");
    assert.equal(parseEnvValue("'a b'"), "a b");
    // 공백 제거가 먼저다.
    assert.equal(parseEnvValue('  "a"  '), "a");
    assert.equal(parseEnvValue('""'), "");
    assert.equal(parseEnvValue("''"), "");
    // 짝이 맞지 않으면 그대로 둔다.
    assert.equal(parseEnvValue('"a'), '"a');
    assert.equal(parseEnvValue("a'"), "a'");
    assert.equal(parseEnvValue("'a\""), "'a\"");
    assert.equal(parseEnvValue("a'b'"), "a'b'");
});

test("characterization: parseEnvValue는 역슬래시 이스케이프 세 가지만 푼다", () => {
    assert.equal(parseEnvValue("a\\\\b"), "a\\b");
    assert.equal(parseEnvValue('a\\"b'), 'a"b');
    assert.equal(parseEnvValue("a\\$b"), "a$b");
    // 나머지 역슬래시는 그대로 둔다.
    assert.equal(parseEnvValue("a\\nb"), "a\\nb");
    assert.equal(parseEnvValue("a\\'b"), "a\\'b");
    assert.equal(parseEnvValue("a\\"), "a\\");
    // 따옴표 제거가 이스케이프 해제보다 먼저다.
    assert.equal(parseEnvValue('"a\\$b"'), "a$b");
    assert.equal(parseEnvValue('"a\\"b"'), 'a"b');
});

test("characterization: parseEnvValue는 한 글자 따옴표도 벗겨 빈 문자열이 된다", () => {
    assert.equal(parseEnvValue('"'), "");
    assert.equal(parseEnvValue("'"), "");
});

test("불변 조건: 따옴표와 역슬래시가 없는 값은 trim 말고는 바뀌지 않는다", () => {
    const gen = textGen({ maxLen: 20, alphabet: ["a", "Z", "0", " ", "\t", "\n", "가", "$", "{", "}", "/"] });
    forAll(gen, (value) => parseEnvValue(value) === value.trim(), { runs: 100, label: "parseEnvValue" });
});

// ── managedInstallPathEnv ───────────────────────────────

test("managedInstallPathEnv: 홈에서 다섯 경로를 정확히 만든다", () => {
    assert.deepEqual(managedInstallPathEnv("/opt/tabybot"), {
        TABYBOT_HOME: "/opt/tabybot",
        APP_ROOT: "/opt/tabybot/app",
        USER_DIR: "/opt/tabybot/user",
        CODES_DIR: "/opt/tabybot/app/codes",
        CONFIG_DIR: "/opt/tabybot/app/codes/config",
    });
});

test("characterization: managedInstallPathEnv는 홈은 그대로, 파생 경로는 path.join으로 정리한다", () => {
    assert.deepEqual(managedInstallPathEnv("rel"), {
        TABYBOT_HOME: "rel",
        APP_ROOT: "rel/app",
        USER_DIR: "rel/user",
        CODES_DIR: "rel/app/codes",
        CONFIG_DIR: "rel/app/codes/config",
    });
    // 끝 슬래시는 TABYBOT_HOME에만 남고, path.join이 만드는 값에서는 사라진다.
    assert.deepEqual(managedInstallPathEnv("/opt/tabybot/"), {
        TABYBOT_HOME: "/opt/tabybot/",
        APP_ROOT: "/opt/tabybot/app",
        USER_DIR: "/opt/tabybot/user",
        CODES_DIR: "/opt/tabybot/app/codes",
        CONFIG_DIR: "/opt/tabybot/app/codes/config",
    });
});

test("불변 조건: managedInstallPathEnv는 항상 같은 다섯 키와 유도 관계를 만든다", () => {
    const gen = textGen({ maxLen: 16, alphabet: ["a", "b", "/", ".", "-", "가"] });
    forAll(
        gen,
        (home) => {
            const env = managedInstallPathEnv(home);
            assert.deepEqual(Object.keys(env), ["TABYBOT_HOME", "APP_ROOT", "USER_DIR", "CODES_DIR", "CONFIG_DIR"], `입력=${home}`);
            assert.equal(env.TABYBOT_HOME, home, `입력=${home}`);
            assert.equal(path.dirname(env.CODES_DIR), env.APP_ROOT, `입력=${home}`);
            assert.equal(env.CONFIG_DIR, path.join(env.CODES_DIR, "config"), `입력=${home}`);
            assert.equal(env.USER_DIR, path.join(home, "user"), `입력=${home}`);
            return true;
        },
        { runs: 100, label: "managedInstallPathEnv" },
    );
});

// ── resolveManagedInstallHome ───────────────────────────

test("characterization: resolveManagedInstallHome는 .tabybot/app/codes 접두사에서 홈을 뽑는다", () => {
    const cases = [
        ["/home/u/.tabybot/app/codes/index.js", "/home/u/.tabybot"],
        ["/home/u/.tabybot/app/codes/lib/atomic-file.js", "/home/u/.tabybot"],
        ["/home/u/.tabybot/app/codes", "/home/u/.tabybot"],
        ["/home/u/.tabybot/app/codes/", "/home/u/.tabybot"],
    ];
    for (const [entry, expected] of cases) {
        assert.equal(resolveManagedInstallHome(entry, ""), expected, `입력=${entry}`);
    }
});

test("resolveManagedInstallHome: .tabybot이 없는 app/codes 레이아웃도 홈을 뽑는다", () => {
    const cases = [
        ["/srv/taby/app/codes/index.js", "/srv/taby"],
        ["/srv/taby/app/codes", "/srv/taby"],
        ["/srv/taby/app/codes/", "/srv/taby"],
        ["/srv/taby/app/codes/lib/x.js", "/srv/taby"],
    ];
    for (const [entry, expected] of cases) {
        assert.equal(resolveManagedInstallHome(entry, ""), expected, `입력=${entry}`);
    }
});

test("resolveManagedInstallHome: 상대 경로는 cwd 기준으로 절대화한다", () => {
    assert.equal(resolveManagedInstallHome(".tabybot/app/codes/x.js", ""), path.join(process.cwd(), ".tabybot"));
    assert.equal(resolveManagedInstallHome("app/codes/x.js", ""), process.cwd());
});

test("resolveManagedInstallHome: 두 번째 인자(codesDir)는 entry가 비었을 때만 쓰인다", () => {
    assert.equal(resolveManagedInstallHome("", "/opt/a/.tabybot/app/codes"), "/opt/a/.tabybot");
    assert.equal(resolveManagedInstallHome(null, "/opt/a/.tabybot/app/codes"), "/opt/a/.tabybot");
    assert.equal(resolveManagedInstallHome("/x/.tabybot/app/codes", "/y/.tabybot/app/codes"), "/x/.tabybot", "entry가 이긴다");
});

test("resolveManagedInstallHome: 맞는 레이아웃이 없으면 null", () => {
    const cases = ["/usr/local/bin/node", "/srv/app", "/srv/app/codesman", "/srv/codes", "index.js", "/"];
    for (const entry of cases) {
        assert.equal(resolveManagedInstallHome(entry, ""), null, `입력=${entry}`);
    }
    assert.equal(resolveManagedInstallHome("", ""), null);
    assert.equal(resolveManagedInstallHome(null, null), null);
});

test("반례: resolveManagedInstallHome는 구분자 없는 접두사만 보므로 codes-old도 관리 설치로 본다", () => {
    assert.equal(resolveManagedInstallHome("/x/.tabybot/app/codes-old/index.js", ""), "/x/.tabybot");
    assert.equal(resolveManagedInstallHome("/x/.tabybot/app/codesx", ""), "/x/.tabybot");
});

test("resolveManagedInstallHome: 인자를 생략하면 process.argv[1]과 CODES_DIR을 쓴다", (t) => {
    useEnv(t, { CODES_DIR: "/opt/c/.tabybot/app/codes/x.js" });
    useArgv1(t, "/home/u/.tabybot/app/codes/index.js");
    assert.equal(resolveManagedInstallHome(), "/home/u/.tabybot", "기본 entry는 argv[1]이다");
    assert.equal(resolveManagedInstallHome("/plain/entry.js"), "/opt/c/.tabybot", "기본 codesDir는 CODES_DIR이다");
});

// ── detectInstallHome ───────────────────────────────────

test("detectInstallHome: 레이아웃이 TABYBOT_HOME보다 우선한다", (t) => {
    useEnv(t, { TABYBOT_HOME: "/opt/from-env" });
    assert.equal(detectInstallHome("/home/u/.tabybot/app/codes/index.js"), "/home/u/.tabybot");
    assert.equal(detectInstallHome("/srv/taby/app/codes/index.js"), "/srv/taby");
});

test("detectInstallHome: 레이아웃이 없으면 TABYBOT_HOME을 절대화해서 쓴다", (t) => {
    useEnv(t, { TABYBOT_HOME: "  /opt/from-env  " });
    assert.equal(detectInstallHome("/usr/local/bin/node"), "/opt/from-env");
    process.env.TABYBOT_HOME = "relative/home";
    assert.equal(detectInstallHome("/usr/local/bin/node"), path.resolve("relative/home"));
});

test("detectInstallHome: 둘 다 없으면 HOME/.tabybot이고, HOME이 비면 /tmp/.tabybot", (t) => {
    const home = makeTempDir(t);
    useEnv(t, { HOME: home });
    assert.equal(detectInstallHome("/usr/local/bin/node"), path.join(home, ".tabybot"));
    // 공백뿐인 TABYBOT_HOME은 없는 것으로 본다.
    process.env.TABYBOT_HOME = "   ";
    assert.equal(detectInstallHome("/usr/local/bin/node"), path.join(home, ".tabybot"));
    // HOME이 빈 문자열이면 os.homedir()도 빈 문자열이라 /tmp로 떨어진다.
    process.env.HOME = "";
    assert.equal(detectInstallHome("/usr/local/bin/node"), path.join("/tmp", ".tabybot"));
    // HOME이 아예 없으면 passwd 홈을 쓰는 os.homedir()로 간다.
    delete process.env.HOME;
    assert.equal(detectInstallHome("/usr/local/bin/node"), path.join(os.homedir(), ".tabybot"));
});

test("detectInstallHome: 인자를 생략하면 process.argv[1]을 쓴다", (t) => {
    useEnv(t, {});
    useArgv1(t, "/home/u/.tabybot/app/codes/index.js");
    assert.equal(detectInstallHome(), "/home/u/.tabybot");
});

// ── isManagedInstallEntry ───────────────────────────────

test("isManagedInstallEntry: 진입 경로가 없으면 false", (t) => {
    useEnv(t, {});
    assert.equal(isManagedInstallEntry(""), false);
    assert.equal(isManagedInstallEntry(null), false);
});

test("isManagedInstallEntry: TABYBOT_HOME 아래 app/codes 진입만 관리 설치로 본다", (t) => {
    const home = managedHome(t);
    useEnv(t, { TABYBOT_HOME: home });
    const codes = path.join(home, "app", "codes");
    assert.equal(isManagedInstallEntry(path.join(codes, "index.js")), true);
    assert.equal(isManagedInstallEntry(codes), true);
    assert.equal(isManagedInstallEntry(`${codes}${path.sep}`), true);
    assert.equal(isManagedInstallEntry(path.join(codes, "lib", "atomic-file.js")), true);
    assert.equal(isManagedInstallEntry(path.join(home, "app", "index.js")), false, "app 바로 아래는 아니다");
    assert.equal(isManagedInstallEntry(path.join(home, "x.js")), false);
    assert.equal(isManagedInstallEntry(path.join(home, "app", "codes-old", "x.js")), false, "codes-old는 접두사만 비슷하다");
});

test("isManagedInstallEntry: 마커가 있는 다른 홈의 app/codes 레이아웃도 인정한다", (t) => {
    const envHome = managedHome(t);
    const otherHome = managedHome(t);
    useEnv(t, { TABYBOT_HOME: envHome });
    assert.equal(isManagedInstallEntry(path.join(otherHome, "app", "codes", "index.js")), true);
    assert.equal(isManagedInstallEntry(path.join(otherHome, "app", "codes")), true);
});

test("isManagedInstallEntry: .env의 TABYBOT_MODE가 docker/local일 때만 인정한다", (t) => {
    useEnv(t, {});
    const cases = [
        ["TABYBOT_MODE=local", true],
        ["TABYBOT_MODE=docker", true],
        ["TABYBOT_MODE=Docker", true],
        ["TABYBOT_MODE=  local  ", true],
        ['TABYBOT_MODE="local"', true],
        ["TABYBOT_MODE=local\r\n", true],
        ["# 주석\r\nTABYBOT_MODE=local", true],
        ["TABYBOT_MODE=production", false],
        ["TABYBOT_MODE=", false],
        ["OTHER=1", false],
        ["# TABYBOT_MODE=local", false],
        ["", false],
    ];
    for (const [envText, expected] of cases) {
        const home = makeTempDir(t);
        writeFile(home, ".env", envText);
        writeFile(home, "app/codes/index.js", "// 진입점\n");
        process.env.TABYBOT_HOME = home;
        assert.equal(isManagedInstallEntry(path.join(home, "app", "codes", "index.js")), expected, `.env=${JSON.stringify(envText)}`);
    }
});

test("characterization: .env의 TABYBOT_HOME이 홈과 다르면 app/codes/index.js 유무로 판정한다", (t) => {
    useEnv(t, {});

    const withIndex = makeTempDir(t);
    writeFile(withIndex, ".env", "TABYBOT_MODE=local\nTABYBOT_HOME=/다른/홈\n");
    writeFile(withIndex, "app/codes/index.js", "// 진입점\n");
    process.env.TABYBOT_HOME = withIndex;
    assert.equal(isManagedInstallEntry(path.join(withIndex, "app", "codes", "x.js")), true, "index.js가 있으면 마커다");

    const withoutIndex = makeTempDir(t);
    writeFile(withoutIndex, ".env", "TABYBOT_MODE=local\nTABYBOT_HOME=/다른/홈\n");
    process.env.TABYBOT_HOME = withoutIndex;
    assert.equal(isManagedInstallEntry(path.join(withoutIndex, "app", "codes", "x.js")), false, "홈도 다르고 index.js도 없으면 마커가 아니다");

    const quoted = makeTempDir(t);
    writeFile(quoted, ".env", `TABYBOT_MODE=local\nTABYBOT_HOME="${quoted}/"\n`);
    process.env.TABYBOT_HOME = quoted;
    assert.equal(isManagedInstallEntry(path.join(quoted, "app", "codes", "x.js")), true, "따옴표와 끝 슬래시를 정리해 비교해야 한다");
});

test("isManagedInstallEntry: .env가 없거나 읽히지 않으면 마커가 아니다", (t) => {
    useEnv(t, {});

    const noEnv = makeTempDir(t);
    writeFile(noEnv, "app/codes/index.js", "// 진입점\n");
    process.env.TABYBOT_HOME = noEnv;
    assert.equal(isManagedInstallEntry(path.join(noEnv, "app", "codes", "x.js")), false, ".env가 없으면 마커가 아니다");

    const envIsDir = makeTempDir(t);
    fs.mkdirSync(path.join(envIsDir, ".env"));
    process.env.TABYBOT_HOME = envIsDir;
    assert.equal(isManagedInstallEntry(path.join(envIsDir, "app", "codes", "x.js")), false, ".env가 디렉터리면 읽기에서 던진다");
});

test("isManagedInstallEntry: 홈 레이아웃(~/.tabybot)은 마커가 있으면 관리 설치다", (t) => {
    const base = makeTempDir(t);
    const home = path.join(base, ".tabybot");
    writeFile(home, ".env", `TABYBOT_MODE=local\nTABYBOT_HOME=${home}\n`);
    useEnv(t, { HOME: base });
    assert.equal(isManagedInstallEntry(path.join(home, "app", "codes", "index.js")), true);
    assert.equal(isManagedInstallEntry(path.join(home, "app", "codes", "lib", "x.js")), true);
});

test("characterization: 마커가 없으면 .tabybot 경로도 관리 설치가 아니다", (t) => {
    const base = makeTempDir(t);
    const home = path.join(base, ".tabybot");
    useEnv(t, { HOME: base });
    // 이 경로가 마지막 fallback 분기(detectInstallHome로 마커 재확인)를 실행한다.
    assert.equal(isManagedInstallEntry(path.join(home, "app", "codes", "index.js")), false);
    assert.equal(isManagedInstallEntry(path.join(home, "app", "codes")), false);
    // .tabybot만 있고 app/codes가 없으면 fallback 분기에 닿지도 않는다.
    assert.equal(isManagedInstallEntry(path.join(home, "x.js")), false);
});

test("isManagedInstallEntry: 인자를 생략하면 process.argv[1]을 쓴다", (t) => {
    const home = managedHome(t);
    useEnv(t, { TABYBOT_HOME: home });
    useArgv1(t, path.join(home, "app", "codes", "index.js"));
    assert.equal(isManagedInstallEntry(), true);
});

// ── isDockerContainer ───────────────────────────────────

// 이 파일에서 isDockerContainer를 처음 부르는 테스트다. 모듈 수준 캐시 때문에 파일마다 방향을 한 번만 정할 수 있고,
// 앞 테스트가 먼저 부르면 여기서 바로 드러난다.
test("isDockerContainer: /.dockerenv 검사가 던져도 무시하고 환경 변수로 판정하며, 결과를 캐시한다", (t) => {
    useEnv(t, { TABYBOT_MODE: "docker", APP_ROOT: "/app" });
    const original = fs.existsSync;
    // 루트 권한이 없으면 /.dockerenv 검사가 EACCES로 던지는 경우를 흉내 낸다.
    fs.existsSync = () => {
        throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    };
    try {
        assert.equal(isDockerContainer(), true);
    } finally {
        fs.existsSync = original;
    }
    // 환경을 바꿔도 캐시된 값을 그대로 돌려준다.
    delete process.env.TABYBOT_MODE;
    process.env.APP_ROOT = "/nowhere";
    assert.equal(isDockerContainer(), true, "두 번째 호출은 캐시된 값을 그대로 돌려줘야 한다");
});

test("characterization: /.dockerenv와 환경 변수 조합별 판정", (t) => {
    useEnv(t, {});
    const probes = [
        { env: {}, dockerenv: true, expected: true },
        { env: { TABYBOT_MODE: "local", APP_ROOT: "/nope" }, dockerenv: true, expected: true },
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
    // 실제로 도커 안에서 돌면 /.dockerenv가 항상 참이라 모든 경우가 참이 된다.
    const results = dockerJudgements(t, probes);
    assert.equal(results.length, probes.length, "자식 프로세스 결과 개수");
    for (let i = 0; i < probes.length; i++) {
        const { env, dockerenv, expected } = probes[i];
        assert.equal(results[i], HAS_DOCKERENV || expected, `환경=${JSON.stringify(env)} dockerenv=${dockerenv}`);
    }
});

// ── 전역 상태 되돌림 ────────────────────────────────────

const INITIAL_ENV = Object.fromEntries(ENV_KEYS.map((key) => [key, Object.hasOwn(process.env, key) ? process.env[key] : undefined]));
const INITIAL_ARGV = process.argv.slice();

test("불변 조건: 앞선 시험들이 process.env와 process.argv를 되돌려 놓았다", () => {
    for (const key of ENV_KEYS) {
        const current = Object.hasOwn(process.env, key) ? process.env[key] : undefined;
        assert.equal(current, INITIAL_ENV[key], `환경 변수 ${key}가 남아 있다`);
    }
    assert.deepEqual(process.argv, INITIAL_ARGV, "process.argv가 바뀐 채로 남아 있다");
});
