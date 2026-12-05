// OpenRouter 별칭(~작성자/...-latest)은 서빙 프로바이더 목록을 비워 준다. 실제 모델은 응답의 model 값으로 알게 된다.
import path from "node:path";
import { readJsonFile, writeJsonAtomic } from "../atomic-file.js";
import { USER_DIR } from "../paths.js";

const FILE = path.join(USER_DIR, "temp", "openrouter-aliases.json");

let cache = null;

function load() {
    if (!cache) {
        const raw = readJsonFile(FILE, {});
        cache = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    }
    return cache;
}

export function isOpenRouterAlias(model) {
    return String(model || "").startsWith("~");
}

export function resolvedOpenRouterModel(alias) {
    return String(load()[alias]?.model || "");
}

export function recordOpenRouterAlias(alias, model) {
    const target = String(model || "").trim();
    if (!isOpenRouterAlias(alias) || !target || isOpenRouterAlias(target)) return;
    const all = load();
    if (all[alias]?.model === target) return;
    cache = { ...all, [alias]: { model: target, at: new Date().toISOString() } };
    writeJsonAtomic(FILE, cache);
}
