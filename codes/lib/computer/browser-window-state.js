// 브라우저 창 상태 캐시. 설정 화면이 몇 초마다 물어볼 때마다 xdotool을 부르지 않도록,
// 창 유지 루프(stream.js)와 창 열기 경로(browser.js)가 이 값을 갱신한다.
let windowOpen = null;

export function setBrowserWindowOpen(open) {
    windowOpen = open === null || open === undefined ? null : Boolean(open);
}

// null이면 아직 확인 전이다. 부르는 쪽이 서버 상태로 대신 판단한다.
export function browserWindowOpen() {
    return windowOpen;
}
