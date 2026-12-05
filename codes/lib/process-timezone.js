// 도커 기본 시간대가 UTC라 설정 시간대를 프로세스 TZ로 쓴다. 자식 프로세스도 이 값을 물려받는다.
// 불러오는 시점에 시간대를 읽는 모듈보다 먼저 실행되도록 index.js 맨 앞에서 import한다.
import { loadUserConfig } from "./config-loader.js";
import { isValidTimeZone } from "./scheduling/time.js";

const SYSTEM_TZ = process.env.TZ;

export function applyConfiguredTimeZone(tz = loadUserConfig().timezone) {
    const next = tz && isValidTimeZone(tz) ? tz : SYSTEM_TZ;
    if (next) process.env.TZ = next;
    else delete process.env.TZ;
}

applyConfiguredTimeZone();
