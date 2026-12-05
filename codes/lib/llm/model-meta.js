import fs from "node:fs";
import path from "node:path";
import { USER_DIR } from "../paths.js";
import { loadProviderConfig } from "../config-loader.js";
import { fetchProviderModelsDetailed, findModelContextWindow, findModelVisionSupport } from "./models.js";
import { writeJsonAtomic } from "../atomic-file.js";

const META_PATH = path.join(USER_DIR, "temp", "model-meta.json");
const DEFAULT_CONTEXT = 128000;
const GUESSED_RETRY_MS = 60 * 60 * 1000;

export function loadModelMeta() {
    if (!fs.existsSync(META_PATH)) {
        return { contextWindow: DEFAULT_CONTEXT, model: null, supportsVision: false };
    }
    try {
        return JSON.parse(fs.readFileSync(META_PATH, "utf8"));
    } catch (err) {
        console.error(`tabyBot: invalid model meta cache:`, err.message);
        return { contextWindow: DEFAULT_CONTEXT, model: null, supportsVision: false };
    }
}

function saveModelMeta(meta) {
    writeJsonAtomic(META_PATH, meta);
}

export function rememberContextWindow(meta, contextWindow) {
    if (!(contextWindow > 0) || meta.contextWindow === contextWindow) return;
    meta.contextWindow = contextWindow;
    const cached = loadModelMeta();
    if (cached.model === meta.model) saveModelMeta({ ...cached, contextWindow, guessed: false });
}

export async function ensureModelMeta(provider) {
    let defaultContext = DEFAULT_CONTEXT;
    try {
        const p = loadProviderConfig(provider.id);
        if (p.defaultContextWindow) defaultContext = p.defaultContextWindow;
    } catch {
        // 설정이 없으면 기본값을 쓴다
    }

    const cached = loadModelMeta();
    const retryGuess = cached.guessed && !(Date.now() - Date.parse(cached.fetchedAt || 0) < GUESSED_RETRY_MS);
    if (
        cached.model === provider.model &&
        cached.providerId === provider.id &&
        cached.contextWindow != null &&
        cached.supportsVision != null &&
        !retryGuess
    ) {
        return cached;
    }

    let contextWindow = defaultContext;
    let guessed = true;
    // Copilot "auto"는 모델 목록에 없는 가상 라우팅 id다. false로 두면 첨부와 스크린샷이 조용히 버려진다.
    let supportsVision = provider.model === "auto" ? true : findModelVisionSupport(null, provider.model);
    try {
        const { models } = await fetchProviderModelsDetailed(provider);
        const fromList = findModelContextWindow(models, provider.model);
        if (fromList) {
            contextWindow = fromList;
            guessed = false;
        }
        supportsVision = provider.model === "auto" ? models.some((m) => m?.supportsVision !== false) : findModelVisionSupport(models, provider.model);
    } catch {
        // 목록을 못 받으면 기본값을 쓴다
    }

    const meta = {
        model: provider.model,
        providerId: provider.id,
        contextWindow,
        supportsVision,
        fetchedAt: new Date().toISOString(),
    };
    if (guessed) meta.guessed = true;
    saveModelMeta(meta);
    return meta;
}
