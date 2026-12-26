import { maybePush } from "./push.js";
import { isNoticeEvent, recordNotice } from "./notices.js";
import { parseMemberKey } from "../groups-store.js";
import { recordLiveEvent } from "./live-state.js";

const subscribers = new Set();
const eventLog = [];
let nextEventSeq = 1;
const MAX_EVENT_LOG = 2000;

export function subscribe(handler) {
    subscribers.add(handler);
    return () => subscribers.delete(handler);
}

export function eventsSince(since = 0, recentMs = 0) {
    const cursor = Number.isFinite(Number(since)) ? Number(since) : 0;
    const latest = nextEventSeq - 1;
    const cutoff = Number.isFinite(Number(recentMs)) && Number(recentMs) > 0 ? Date.now() - Number(recentMs) : 0;
    const oldest = eventLog.length ? eventLog[0].seq : latest + 1;
    const gap = !cutoff && cursor > 0 && cursor < oldest - 1;
    if (cursor > latest) {
        return {
            events: [{ type: "hello", at: new Date().toISOString(), seq: 0 }, ...eventLog],
            cursor: latest,
            gap: false,
        };
    }
    return {
        events: eventLog.filter((event) => event.seq > cursor && (!cutoff || (event.loggedAt || 0) >= cutoff)),
        cursor: latest,
        gap,
    };
}

export function currentSeq() {
    return nextEventSeq - 1;
}

function toVisibleConversation(event) {
    const member = event?.conversationId ? parseMemberKey(event.conversationId) : null;
    return member ? { ...event, conversationId: member.groupId, speaker: member.agentUuid } : event;
}

export function emit(sourceEvent) {
    const rawEvent = toVisibleConversation(sourceEvent);
    const event = isNoticeEvent(rawEvent) ? { ...rawEvent, noticeId: recordNotice(rawEvent).id } : rawEvent;
    const item = { ...event, at: event.at || new Date().toISOString(), loggedAt: Date.now(), seq: nextEventSeq++ };
    eventLog.push(item);
    if (eventLog.length > MAX_EVENT_LOG) eventLog.splice(0, eventLog.length - MAX_EVENT_LOG);
    recordLiveEvent(item);
    const payload = JSON.stringify(item);
    for (const handler of [...subscribers]) {
        try {
            handler(payload);
        } catch {
            // 개별 구독자(SSE 연결) 실패가 다른 구독자에 영향 주지 않도록 무시
        }
    }
    void maybePush(event).catch((err) => console.error("tabyBot: push delivery failed:", err?.message || err));
}
