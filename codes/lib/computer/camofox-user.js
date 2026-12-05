export function camofoxUser() {
    return "tabybot";
}

// camofox 기본 세션/유휴 타임아웃(30분)은 화면 조작 중에도 브라우저를 죽인다. 앱이 사는 동안 만료되면 안 되므로 사실상 무기한 값을 심는다.
const CAMOFOX_NO_EXPIRY_MS = "3153600000000"; // 100년. 비교식이 Date.now()라 오버플로 없음
export function camofoxEnv(env) {
    return {
        ...env,
        CAMOFOX_IDLE_TIMEOUT_MS: env.CAMOFOX_IDLE_TIMEOUT_MS || CAMOFOX_NO_EXPIRY_MS,
        CAMOFOX_IDLE_EXIT_TIMEOUT_MS: env.CAMOFOX_IDLE_EXIT_TIMEOUT_MS || CAMOFOX_NO_EXPIRY_MS,
        CAMOFOX_SESSION_TIMEOUT: env.CAMOFOX_SESSION_TIMEOUT || CAMOFOX_NO_EXPIRY_MS,
    };
}
