function isAbortError(err) {
    return err?.name === "AbortError" || err?.code === "ABORT_ERR";
}

function normalizeErrorText(err) {
    return String(err?.message || err || "")
        .toLowerCase()
        .trim();
}

const TRANSIENT_MARKERS = [
    "premature close",
    "socket hang up",
    "fetch failed",
    "network error",
    "connection reset",
    "connection terminated",
    "econnreset",
    "etimedout",
    "eai_again",
    "und_err_socket",
    "terminated",
];

function isTransientTransportError(err) {
    const text = normalizeErrorText(err);
    if (!text) return false;
    return TRANSIENT_MARKERS.some((marker) => text.includes(marker));
}

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const RETRYABLE_MARKERS = ["rate limit", "rate_limit", "too many requests", "overloaded", "temporarily unavailable", "try again"];
const RETRY_DELAY_BASE_MS = 400;
const RETRY_DELAY_MAX_MS = 4000;

export function isRetryableError(err) {
    if (isTransientTransportError(err)) return true;
    const status = Number(err?.status ?? err?.statusCode ?? err?.response?.status);
    if (RETRYABLE_STATUS.has(status)) return true;
    const text = normalizeErrorText(err);
    if (!text) return false;
    if (RETRYABLE_MARKERS.some((marker) => text.includes(marker))) return true;
    return /\b(?:status|error|http)\D{0,16}(408|425|429|5\d\d)\b/.test(text);
}

function retryDelayMs(attempt) {
    return Math.min(RETRY_DELAY_MAX_MS, RETRY_DELAY_BASE_MS * 2 ** attempt);
}

function delay(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(stoppedError());
            return;
        }
        const onAbort = () => {
            clearTimeout(timer);
            reject(stoppedError());
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

export function stoppedError(partialText) {
    const err = new Error("Stopped by user.");
    err.name = "AbortError";
    if (partialText !== undefined) err.partialText = partialText;
    return err;
}

export function throwIfAborted(signal) {
    if (signal?.aborted) throw stoppedError();
}

function wasStopped(signal, err) {
    return Boolean(signal?.aborted || isAbortError(err));
}

export async function requestWithRetry(signal, request, { attempts = 2 } = {}) {
    const tries = Math.max(1, Number(attempts) || 1);
    for (let attempt = 0; ; attempt += 1) {
        try {
            return await request();
        } catch (err) {
            if (wasStopped(signal, err)) throw stoppedError();
            if (attempt >= tries - 1 || !isRetryableError(err)) throw err;
            await delay(retryDelayMs(attempt), signal);
        }
    }
}

export async function streamWithFallback({ signal, runStream, runFallback, attempts = 2 }) {
    const tries = Math.max(1, Number(attempts) || 1);
    const streamTries = Math.max(1, tries - 1);
    let lastErr = null;
    for (let attempt = 0; attempt < streamTries; attempt += 1) {
        const partial = { text: "" };
        try {
            return await runStream(partial);
        } catch (err) {
            if (wasStopped(signal, err)) throw stoppedError(partial.text);
            lastErr = err;
            if (!isRetryableError(err)) throw err;
            if (attempt < streamTries - 1) await delay(retryDelayMs(attempt), signal);
        }
    }

    if (streamTries < tries) {
        try {
            return await runFallback();
        } catch (fallbackErr) {
            if (wasStopped(signal, fallbackErr)) throw stoppedError();
            throw lastErr || fallbackErr;
        }
    }
    throw lastErr;
}

export function parseJwtClaims(token) {
    if (typeof token !== "string") return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    try {
        return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    } catch {
        return null;
    }
}

export function sleep(ms, signal) {
    return delay(ms, signal).catch((err) => {
        if (err?.name === "AbortError") throw new Error("Login cancelled.");
        throw err;
    });
}
