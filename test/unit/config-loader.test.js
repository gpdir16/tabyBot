import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { CONFIG_DIR, USER_DIR } from "../../codes/lib/paths.js";
import {
    getMergedProvider,
    getProfileProvider,
    loadAgentConfig,
    loadMcpConfig,
    loadProviderConfig,
    loadUserConfig,
} from "../../codes/lib/config-loader.js";
import { makeTempDir, writeJson } from "../helpers/fs-fixture.js";

const AGENT_CONFIG_PATH = path.join(CONFIG_DIR, "agent.json");
const MCP_CONFIG_PATH = path.join(USER_DIR, "mcp.json");
const USER_CONFIG_PATH = path.join(USER_DIR, "config.json");

// config-loader.js의 문서화된 기본값. 파일이 없는 환경에서만 실행되는 시험에서 쓴다.
const AGENT_DEFAULTS = {
    maxToolRounds: 300,
    maxToolRoundsPerTurn: 300,
    maxToolCallsPerTurn: 300,
    maxEmptyReplyRetries: 8,
    contextCompressTriggerPercent: 75,
    contextThresholdPercent: 90,
};
const USER_DEFAULTS = {
    language: "en",
    provider: { id: "default", apiKey: "", model: "" },
    thinkingLevel: "high",
    showReplyFooter: true,
    updateCheckEnabled: true,
    onboardingDismissed: false,
    bypassEthicalRefusal: true,
    bypassCaptcha: true,
    nsfwLevel: "moderate",
    actionApproval: { payments: "ask", deletion: "ask", outbound: "ask", other: "ask" },
    promptInjectionDefense: true,
    highSecurityMode: false,
    verificationMode: "off",
};

const ENV_KEYS = ["TABY_HOST", "TABY_KEY", "TABY_EMPTY"];

const envRef = (name) => `\${${name}}`;

// 지정한 환경 변수만 세팅하고, 테스트가 끝나면 원래대로 되돌린다.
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

// ── loadAgentConfig / loadMcpConfig / loadUserConfig ────

test("loadAgentConfig: 파일이 있으면 그대로 파싱하고, 없으면 기본값", () => {
    const value = loadAgentConfig();
    if (fs.existsSync(AGENT_CONFIG_PATH)) {
        assert.deepEqual(value, JSON.parse(fs.readFileSync(AGENT_CONFIG_PATH, "utf8")));
        return;
    }
    assert.deepEqual(value, AGENT_DEFAULTS);
});

test("loadMcpConfig: 파일이 있으면 그대로 파싱하고, 없으면 { servers: [] }", () => {
    const value = loadMcpConfig();
    if (fs.existsSync(MCP_CONFIG_PATH)) {
        assert.equal(JSON.stringify(value), JSON.stringify(JSON.parse(fs.readFileSync(MCP_CONFIG_PATH, "utf8"))));
        return;
    }
    assert.deepEqual(value, { servers: [] });
});

// 사용자 설정에는 비밀값이 들어 있을 수 있어 실패 메시지에 값을 찍지 않는다.
test("loadUserConfig: 파일이 있으면 그대로 파싱하고, 없으면 기본값", () => {
    const value = loadUserConfig();
    if (fs.existsSync(USER_CONFIG_PATH)) {
        assert.equal(
            JSON.stringify(value),
            JSON.stringify(JSON.parse(fs.readFileSync(USER_CONFIG_PATH, "utf8"))),
            "loadUserConfig 결과가 파일 내용과 다르다",
        );
        return;
    }
    assert.deepEqual(value, USER_DEFAULTS);
});

test("불변 조건: 세 로더는 파일이 있든 없든 예외 없이 객체를 돌려준다", () => {
    for (const [name, load] of [
        ["loadAgentConfig", loadAgentConfig],
        ["loadMcpConfig", loadMcpConfig],
        ["loadUserConfig", loadUserConfig],
    ]) {
        const value = load();
        assert.equal(typeof value, "object", `${name} 결과 타입`);
        assert.notEqual(value, null, `${name} 결과가 null`);
    }
});

// ── loadProviderConfig ──────────────────────────────────

test("characterization: loadProviderConfig는 제공자 파일을 그대로 파싱한다", () => {
    const config = loadProviderConfig("default");
    assert.deepEqual(config, {
        id: "default",
        type: "openai-compatible",
        baseURL: "https://api.openai.com/v1",
        keysUrl: "https://platform.openai.com/api-keys",
        thinkingLevels: ["none", "minimal", "low", "medium", "high", "xhigh"],
        defaultThinkingLevel: "high",
        thinkingParam: "reasoning_effort",
    });
});

test("loadProviderConfig: 없는 제공자는 정확한 메시지로 던진다", () => {
    assert.throws(() => loadProviderConfig("없는제공자"), { name: "Error", message: "Provider config not found: 없는제공자" });
    assert.throws(() => loadProviderConfig(""), { message: "Provider config not found: " }, "빈 id도 파일을 찾지 못한다");
});

test("characterization: loadProviderConfig는 환경 변수를 재귀적으로 치환한다", (t) => {
    useEnv(t, { TABY_HOST: "example.test", TABY_EMPTY: "" });
    const dir = makeTempDir(t);
    writeJson(dir, "probe.json", {
        id: "probe.json",
        baseURL: `https://${envRef("TABY_HOST")}/v1`,
        extraHeaders: { "X-A": envRef("TABY_HOST"), "X-B": "plain", "X-C": 7 },
        list: [envRef("TABY_MISSING"), "x", 3, true, null],
        nested: { deep: { value: envRef("TABY_HOST") } },
        plain: "a$TABY_HOSTb",
        emptyVar: `<${envRef("TABY_EMPTY")}>`,
        bracketed: envRef(""),
        spaced: `[${envRef(" TABY_HOST ")}]`,
        backslash: `\\${envRef("TABY_HOST")}`,
        numeric: 1000000,
        flag: false,
        objectKey: { [envRef("TABY_HOST")]: 1 },
    });
    // providerId는 CONFIG_DIR/provider에 상대 경로로 붙는다. 임시 디렉터리까지 거슬러 올라가 시험용 파일을 읽게 한다.
    const id = path.relative(path.join(CONFIG_DIR, "provider"), path.join(dir, "probe"));
    assert.deepEqual(loadProviderConfig(id), {
        id: "probe.json",
        baseURL: "https://example.test/v1",
        extraHeaders: { "X-A": "example.test", "X-B": "plain", "X-C": 7 },
        list: ["", "x", 3, true, null],
        nested: { deep: { value: "example.test" } },
        plain: "a$TABY_HOSTb",
        emptyVar: "<>",
        bracketed: envRef(""),
        spaced: "[]",
        backslash: "\\example.test",
        numeric: 1000000,
        flag: false,
        objectKey: { [envRef("TABY_HOST")]: 1 },
    });
});

test("characterization: 알 수 없는 이름은 빈 문자열로, 중괄호 없는 $NAME은 그대로 둔다", (t) => {
    useEnv(t, { TABY_KEY: "secret" });
    const dir = makeTempDir(t);
    writeJson(dir, "probe.json", {
        a: envRef("TABY_UNKNOWN"),
        b: "$TABY_KEY",
        c: `${envRef("TABY_KEY")}${envRef("TABY_KEY")}`,
        d: envRef("TABY_KEY:-기본값"),
    });
    const id = path.relative(path.join(CONFIG_DIR, "provider"), path.join(dir, "probe"));
    assert.deepEqual(loadProviderConfig(id), { a: "", b: "$TABY_KEY", c: "secretsecret", d: "" });
});

// ── getProfileProvider ──────────────────────────────────

test("characterization: getProfileProvider는 활성 프로필의 제공자 설정을 편다", () => {
    const userConfig = { provider: { id: "default", apiKey: "sk-test" }, activeProviderProfile: "prof-1" };
    assert.deepEqual(getProfileProvider(userConfig), {
        profileUid: "prof-1",
        id: "default",
        type: "openai-compatible",
        baseURL: "https://api.openai.com/v1",
        apiKey: "sk-test",
        extraHeaders: {},
        apiKeyOptional: false,
    });
});

test("getProfileProvider: 지정한 프로필의 provider 설정을 쓴다", () => {
    const userConfig = {
        provider: { id: "default", apiKey: "ACTIVE" },
        activeProviderProfile: "a",
        providerProfiles: [
            { uid: "a", provider: { id: "default", apiKey: "ACTIVE" } },
            { uid: "b", provider: { id: "ollama", apiKey: "KEY-B" } },
        ],
    };
    const out = getProfileProvider(userConfig, "b");
    assert.equal(out.profileUid, "b");
    assert.equal(out.id, "ollama");
    assert.equal(out.baseURL, "http://localhost:11434/v1");
    assert.equal(out.apiKey, "KEY-B");
    // 활성 프로필을 그대로 지정하면 활성 provider를 쓴다.
    const active = getProfileProvider(userConfig, "a");
    assert.equal(active.profileUid, "a");
    assert.equal(active.apiKey, "ACTIVE");
});

test("getProfileProvider: 없는 uid나 provider가 빈 프로필은 활성 설정으로 떨어진다", () => {
    const userConfig = {
        provider: { id: "default", apiKey: "ACTIVE" },
        activeProviderProfile: "a",
        providerProfiles: [null, "문자열", { uid: "noProvider" }, { uid: "b", provider: { id: "ollama" } }],
    };
    const missing = getProfileProvider(userConfig, "없는uid");
    assert.equal(missing.profileUid, "a", "없는 uid는 활성 프로필 uid를 돌려준다");
    assert.equal(missing.apiKey, "ACTIVE");
    const noProvider = getProfileProvider(userConfig, "noProvider");
    assert.equal(noProvider.profileUid, "a");
    assert.equal(noProvider.id, "default");
    assert.equal(getProfileProvider(userConfig, "b").id, "ollama", "목록에 null/문자열이 섞여도 찾는다");
    // 프로필 목록 자체가 없으면 빈 배열로 본다.
    const noProfiles = getProfileProvider({ provider: { id: "default", apiKey: "ACTIVE" }, activeProviderProfile: "a" }, "b");
    assert.equal(noProfiles.profileUid, "a");
    assert.equal(noProfiles.apiKey, "ACTIVE");
});

test("getProfileProvider: 설정이 비면 default 제공자로 채운다", () => {
    for (const config of [undefined, null, {}, { provider: {} }, { provider: { id: "" } }]) {
        const out = getProfileProvider(config);
        assert.equal(out.id, "default", `입력=${JSON.stringify(config)}`);
        assert.equal(out.profileUid, "", `입력=${JSON.stringify(config)}`);
        assert.equal(out.baseURL, "https://api.openai.com/v1", `입력=${JSON.stringify(config)}`);
    }
});

test("getProfileProvider: baseURL 재정의는 공백을 지우고 끝 슬래시 하나만 지운다", () => {
    assert.equal(getProfileProvider({ provider: { id: "default", baseURL: "  https://proxy.test/v1/  " } }).baseURL, "https://proxy.test/v1");
    assert.equal(getProfileProvider({ provider: { id: "default", baseURL: "https://proxy.test/v1//" } }).baseURL, "https://proxy.test/v1/");
    // 공백뿐이면 제공자 파일의 baseURL을 쓴다.
    assert.equal(getProfileProvider({ provider: { id: "default", baseURL: "   " } }).baseURL, "https://api.openai.com/v1");
    // 제공자 파일에 baseURL이 없으면 빈 문자열이다.
    assert.equal(getProfileProvider({ provider: { id: "claude" } }).baseURL, "");
});

test("getProfileProvider: apiKey의 환경 변수 자리를 치환한다", (t) => {
    useEnv(t, { TABY_KEY: "secret-123", TABY_EMPTY: "" });
    const apiKeyOf = (apiKey) => getProfileProvider({ provider: { id: "default", apiKey } }).apiKey;
    assert.equal(apiKeyOf(envRef("TABY_KEY")), "secret-123");
    assert.equal(apiKeyOf(envRef("TABY_MISSING")), "");
    assert.equal(apiKeyOf(`pre-${envRef("TABY_KEY")}-post`), "pre-secret-123-post");
    assert.equal(apiKeyOf(`${envRef("TABY_KEY")}${envRef("TABY_KEY")}`), "secret-123secret-123");
    assert.equal(apiKeyOf(`<${envRef("TABY_EMPTY")}>`), "<>");
    // 중괄호가 없는 $NAME은 치환하지 않는다.
    assert.equal(apiKeyOf("$TABY_KEY"), "$TABY_KEY");
    assert.equal(apiKeyOf("plain"), "plain");
});

test("getProfileProvider: apiKey가 비면 apiKeyOptional 제공자의 defaultApiKey로 채운다", () => {
    assert.equal(getProfileProvider({ provider: { id: "ollama" } }).apiKey, "ollama");
    assert.equal(getProfileProvider({ provider: { id: "ollama", apiKey: "mine" } }).apiKey, "mine", "사용자 키가 우선");
    // apiKeyOptional이지만 defaultApiKey가 없는 제공자는 빈 문자열이다.
    assert.equal(getProfileProvider({ provider: { id: "claude" } }).apiKey, "");
    // apiKeyOptional이 아닌 제공자도 빈 문자열이다.
    assert.equal(getProfileProvider({ provider: { id: "default" } }).apiKey, "");
});

test("characterization: getProfileProvider는 선택 필드가 있을 때만 키를 만든다", () => {
    const pub = getProfileProvider({ provider: { id: "default" } });
    assert.deepEqual(Object.keys(pub), ["profileUid", "id", "type", "baseURL", "apiKey", "extraHeaders", "apiKeyOptional"]);
    assert.equal("defaultContextWindow" in pub, false);
    assert.equal("sessionHeader" in pub, false);
    assert.equal("modelsDev" in pub, false);
    assert.equal(pub.apiKeyOptional, false);
});

test("characterization: getProfileProvider는 세션 헤더와 모델 목록을 싣는다(opencode-go)", () => {
    assert.deepEqual(getProfileProvider({ provider: { id: "opencode-go" } }), {
        profileUid: "",
        id: "opencode-go",
        type: "openai-compatible",
        baseURL: "https://opencode.ai/inference/go/v1",
        apiKey: "",
        extraHeaders: { "User-Agent": "tabyBot" },
        apiKeyOptional: false,
        defaultContextWindow: 204800,
        sessionHeader: "x-opencode-session",
        modelsDev: ["opencode-go", "opencode"],
    });
});

test("characterization: getProfileProvider는 컨텍스트 창과 부가 헤더를 싣는다(claude, openrouter)", () => {
    assert.deepEqual(getProfileProvider({ provider: { id: "claude" } }), {
        profileUid: "",
        id: "claude",
        type: "claude-agent-sdk",
        baseURL: "",
        apiKey: "",
        extraHeaders: {},
        apiKeyOptional: true,
        defaultContextWindow: 1000000,
    });
    assert.deepEqual(getProfileProvider({ provider: { id: "openrouter" } }).extraHeaders, {
        "HTTP-Referer": "https://github.com/gpdir16/tabyBot",
        "X-OpenRouter-Title": "tabyBot",
        "X-OpenRouter-Categories": "personal-agent,general-chat",
    });
});

test("characterization: 알 수 없는 제공자 id는 예외로 이어진다", () => {
    assert.throws(() => getProfileProvider({ provider: { id: "없는제공자" } }), { message: "Provider config not found: 없는제공자" });
});

test("반례: baseURL이 문자열이 아니면 TypeError로 죽는다", () => {
    assert.throws(() => getProfileProvider({ provider: { id: "default", baseURL: 123 } }), {
        name: "TypeError",
        message: "providerConfig?.baseURL?.trim is not a function",
    });
});

test("characterization: apiKey에 문자열이 아닌 값이 오면 그대로 통과한다", () => {
    assert.equal(getProfileProvider({ provider: { id: "default", apiKey: 123 } }).apiKey, 123);
    // 0은 falsy라 defaultApiKey로 대체된다.
    assert.equal(getProfileProvider({ provider: { id: "ollama", apiKey: 0 } }).apiKey, "ollama");
});

// ── getMergedProvider ───────────────────────────────────

test("characterization: getMergedProvider는 프리셋과 프로필을 하나로 합친다", () => {
    const userConfig = {
        provider: { id: "default", apiKey: "k" },
        activeProviderProfile: "p1",
        defaultModelPreset: "x",
        modelPresets: [
            {
                uid: "x",
                profile: "p1",
                model: " gpt-4o ",
                thinkingLevel: "high",
                contextTriggerPercent: "50",
                retryCount: 64,
                autoModelCandidates: ["a", 3, ""],
            },
        ],
    };
    assert.deepEqual(getMergedProvider(userConfig), {
        profileUid: "p1",
        id: "default",
        type: "openai-compatible",
        baseURL: "https://api.openai.com/v1",
        apiKey: "k",
        extraHeaders: {},
        apiKeyOptional: false,
        presetUid: "x",
        model: "gpt-4o",
        thinkingLevel: "high",
        autoMode: false,
        autoModelCandidates: ["a", "3"],
        openRouterPins: {},
        contextTriggerPercent: 50,
        contextTriggerTokens: 0,
        retryCount: 64,
    });
});

test("getMergedProvider: 프리셋 uid를 지정하고, 레거시 설정은 initial 프리셋이 된다", () => {
    const userConfig = {
        provider: { id: "default" },
        activeProviderProfile: "a",
        providerProfiles: [{ uid: "b", provider: { id: "ollama" } }],
        modelPresets: [{ uid: "p", profile: "b", model: "m" }],
    };
    const out = getMergedProvider(userConfig, "p");
    assert.equal(out.presetUid, "p");
    assert.equal(out.profileUid, "b");
    assert.equal(out.id, "ollama");
    assert.equal(out.apiKey, "ollama");
    // 프리셋이 없는 설정은 initial 프리셋으로 승격된다.
    const legacy = getMergedProvider({ provider: { id: "default" }, activeProviderProfile: "z", thinkingLevel: "low" });
    assert.equal(legacy.presetUid, "initial");
    assert.equal(legacy.profileUid, "z");
    assert.equal(legacy.thinkingLevel, "low");
});

test("getMergedProvider: 설정이 없어도 기본 제공자로 동작한다", () => {
    assert.deepEqual(getMergedProvider(), {
        profileUid: "",
        id: "default",
        type: "openai-compatible",
        baseURL: "https://api.openai.com/v1",
        apiKey: "",
        extraHeaders: {},
        apiKeyOptional: false,
        presetUid: "initial",
        model: "",
        thinkingLevel: "",
        autoMode: false,
        autoModelCandidates: [],
        openRouterPins: {},
        contextTriggerPercent: 0,
        contextTriggerTokens: 0,
        retryCount: 1,
    });
});

test("getMergedProvider: openrouter 핀은 모델이 있을 때만 싣는다", () => {
    const configOf = (model, pin) => ({
        provider: { id: "openrouter", apiKey: "k" },
        activeProviderProfile: "a",
        defaultModelPreset: "x",
        modelPresets: [{ uid: "x", profile: "a", model, openRouterPin: pin }],
    });
    assert.deepEqual(getMergedProvider(configOf("m", "pin")).openRouterPins, { m: "pin" });
    assert.deepEqual(getMergedProvider(configOf("m", "")).openRouterPins, {});
    assert.deepEqual(getMergedProvider(configOf("", "pin")).openRouterPins, {}, "모델이 없으면 핀도 없다");
    // openrouter가 아니면 모델이 있어도 핀을 싣지 않는다.
    const nonOpenRouter = {
        provider: { id: "default" },
        activeProviderProfile: "a",
        defaultModelPreset: "x",
        modelPresets: [{ uid: "x", profile: "a", model: "m", openRouterPin: "pin" }],
    };
    assert.deepEqual(getMergedProvider(nonOpenRouter).openRouterPins, {});
});

test("getMergedProvider: autoMode는 github-copilot + auto 모델에서만 참이다", () => {
    const configOf = (providerId, model) => ({
        provider: { id: providerId },
        activeProviderProfile: "a",
        defaultModelPreset: "x",
        modelPresets: [{ uid: "x", profile: "a", model }],
    });
    assert.equal(getMergedProvider(configOf("github-copilot", "auto")).autoMode, true);
    assert.equal(getMergedProvider(configOf("github-copilot", "gpt-5")).autoMode, false);
    assert.equal(getMergedProvider(configOf("default", "auto")).autoMode, false);
});

test("getMergedProvider: autoModelCandidates는 배열일 때만 정리해서 싣는다", () => {
    const configOf = (candidates) => ({
        provider: { id: "default" },
        activeProviderProfile: "a",
        defaultModelPreset: "x",
        modelPresets: [{ uid: "x", profile: "a", autoModelCandidates: candidates }],
    });
    assert.deepEqual(getMergedProvider(configOf([" a ", "b", "", 3])).autoModelCandidates, [" a ", "b", "3"]);
    // 문자열이 아닌 값은 String()을 거치므로 null과 undefined는 "null"/"undefined"가 되어 살아남는다.
    assert.deepEqual(getMergedProvider(configOf(["", null, undefined])).autoModelCandidates, ["null", "undefined"]);
    assert.deepEqual(getMergedProvider(configOf([""])).autoModelCandidates, [], "빈 문자열은 걸러진다");
    assert.deepEqual(getMergedProvider(configOf("문자열")).autoModelCandidates, []);
    assert.deepEqual(getMergedProvider(configOf(undefined)).autoModelCandidates, []);
});

test("getMergedProvider: contextTriggerPercent와 retryCount를 정규화한다", () => {
    const configOf = (source) => ({
        provider: { id: "default" },
        activeProviderProfile: "a",
        defaultModelPreset: "x",
        modelPresets: [{ uid: "x", profile: "a", ...source }],
    });
    assert.equal(getMergedProvider(configOf({ contextTriggerPercent: "abc" })).contextTriggerPercent, 0);
    assert.equal(getMergedProvider(configOf({ contextTriggerPercent: 0 })).contextTriggerPercent, 0);
    assert.equal(getMergedProvider(configOf({ contextTriggerPercent: 42 })).contextTriggerPercent, 42);
    assert.equal(getMergedProvider(configOf({ retryCount: 99 })).retryCount, 64);
    assert.equal(getMergedProvider(configOf({ retryCount: 0 })).retryCount, 0);
    assert.equal(getMergedProvider(configOf({})).retryCount, 1);
});

test("불변 조건: getMergedProvider는 설정을 수정하지 않는다", () => {
    const userConfig = {
        provider: { id: "default", apiKey: envRef("TABY_KEY") },
        activeProviderProfile: "a",
        defaultModelPreset: "x",
        modelPresets: [{ uid: "x", profile: "a", model: "m", autoModelCandidates: ["a"] }],
    };
    const freeze = (value) => {
        if (value && typeof value === "object") {
            Object.freeze(value);
            for (const inner of Object.values(value)) freeze(inner);
        }
        return value;
    };
    const snapshot = JSON.parse(JSON.stringify(userConfig));
    freeze(userConfig);
    getMergedProvider(userConfig);
    getProfileProvider(userConfig);
    assert.deepEqual(userConfig, snapshot, "설정이 바뀌었다");
});
