let lastActivityAt = 0;

export const DEFAULT_IDLE_REQUIRED_MS = 30 * 60 * 1000;

export function markUserActivity(at = Date.now()) {
    lastActivityAt = at;
}

export function isUserIdle(requiredMs = DEFAULT_IDLE_REQUIRED_MS) {
    if (!lastActivityAt) return true;
    return Date.now() - lastActivityAt >= requiredMs;
}
