// LLM 클라이언트가 공유하는 전송 오류 판별·재시도 흐름과 OAuth 로그인 도우미.

// ── LLM 클라이언트가 공유하는 전송 오류 판별과 재시도 흐름. ──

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

// 재시도해 볼 만한 일시적 네트워크 오류인가.
function isTransientTransportError(err) {
    const text = normalizeErrorText(err);
    if (!text) return false;
    return TRANSIENT_MARKERS.some((marker) => text.includes(marker));
}

// 재시도해 볼 만한 오류: 일시적 네트워크 오류, 레이트 리밋, 서버 과부하와 5xx.
// 인증·잘못된 요청(4xx)은 다시 보내도 같은 답이라 바로 실패한다.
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
    // 업체가 오류 본문 문자열로만 상태 코드를 주는 경우("Codex API error: 429 ...").
    return /\b(?:status|error|http)\D{0,16}(408|425|429|5\d\d)\b/.test(text);
}

// 재시도 대기: 시도가 늘수록 늘리되 상한을 둔다.
function retryDelayMs(attempt) {
    return Math.min(RETRY_DELAY_MAX_MS, RETRY_DELAY_BASE_MS * 2 ** attempt);
}

// 중단 신호를 따르는 대기.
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

// 사용자가 중단했을 때 던지는 오류. partialText는 중단 전까지 받은 본문.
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

// 스트리밍 없이 한 번 요청한다. 중단으로 끊긴 오류는 "사용자 중단" 오류로 바꾼다.
export async function requestOnce(signal, request) {
    try {
        return await request();
    } catch (err) {
        if (wasStopped(signal, err)) throw stoppedError();
        throw err;
    }
}

// 스트리밍 없이 요청을 재시도한다. attempts는 총 시도 횟수(재시도 + 1).
// 이 횟수를 다 쓰고도 실패해야 오류가 올라간다.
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

// 스트리밍 요청을 attempts번(총 예산) 안에서 시도한다. 일시적 오류면 잠시 기다렸다 다시 스트리밍하고,
// 마지막 한 번은 스트리밍 없이(runFallback) 시도한다. 재시도 횟수가 0이면 스트리밍 한 번만 하고 폴백도 없다.
// runStream(partial)은 받은 본문을 partial.text에 기록해 두면 중단 오류가 그것을 실어 보낸다.
export async function streamWithFallback({ signal, runStream, runFallback, attempts = 2 }) {
    const tries = Math.max(1, Number(attempts) || 1);
    // 스트리밍은 마지막 한 번을 폴백에 내준다. 예산이 1이면 스트리밍 한 번뿐이다.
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

    // 예산이 남았으면(재시도가 있으면) 스트리밍 없이 마지막으로 한 번 더 시도한다.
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

// ── OAuth 로그인 모듈(Codex, Grok, GitHub Copilot)이 같이 쓰는 도우미. ──

// JWT 본문(claims)을 서명 검증 없이 읽는다. 계정 id 같은 표시용 값을 꺼낼 때만 쓴다.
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

// 폴링 간격 대기. signal이 중단되면 "Login cancelled."로 거절한다.
export function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new Error("Login cancelled."));
            return;
        }
        const onAbort = () => {
            clearTimeout(timer);
            reject(new Error("Login cancelled."));
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}
