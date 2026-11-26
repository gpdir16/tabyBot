// 브라우저는 모든 에이전트가 함께 쓰는 하나다. camofox 프로필 이름도 하나뿐이라
// 봇마다 프로필(로그인, 쿠키)을 따로 만들지 않는다. 웹 컴퓨터 뷰, 에이전트의 terminal_run,
// 웹 터미널(PTY), browser_* 도구가 모두 이 값을 공유해야 같은 브라우저를 본다.
// 탭마다 누가 열었는지는 computer/browser-tabs.js 장부에 따로 적는다.
export const CAMOFOX_SHARED_PROFILE = "tabybot";

export function camofoxUser() {
    return CAMOFOX_SHARED_PROFILE;
}

// camofox 서버는 CLI가 필요할 때 자동으로 띄우고 그 환경을 그대로 물려받는다.
// 기본 세션/유휴 타임아웃이 30분이라 화면 조작(xdotool)처럼 API를 안 타는
// 사용 중에도 브라우저가 죽는다. 브라우저 세션은 앱이 살아 있는 동안 만료되면 안 되므로
// 사실상 무기한(100년) 값을 심어 둔다.
const CAMOFOX_NO_EXPIRY_MS = "3153600000000"; // 100년: 타임아웃은 Date.now() 비교식이라 오버플로 없음
export function camofoxEnv(env) {
    return {
        ...env,
        CAMOFOX_IDLE_TIMEOUT_MS: env.CAMOFOX_IDLE_TIMEOUT_MS || CAMOFOX_NO_EXPIRY_MS,
        CAMOFOX_IDLE_EXIT_TIMEOUT_MS: env.CAMOFOX_IDLE_EXIT_TIMEOUT_MS || CAMOFOX_NO_EXPIRY_MS,
        CAMOFOX_SESSION_TIMEOUT: env.CAMOFOX_SESSION_TIMEOUT || CAMOFOX_NO_EXPIRY_MS,
    };
}
