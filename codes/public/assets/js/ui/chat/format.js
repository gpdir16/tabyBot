((T) => {
    "use strict";

    T.chatCtx ??= {};
    const C = T.chatCtx;

    function i18nLocale() {
        return T.i18n.getLang() === "ko" ? "ko-KR" : T.i18n.getLang() === "ja" ? "ja-JP" : "en-US";
    }

    function fmtMsgTime(at) {
        const ms = Date.parse(at || "");
        if (!Number.isFinite(ms)) return "";
        try {
            return T.time.format(new Date(ms), { hour: "numeric", minute: "2-digit" }, i18nLocale());
        } catch (_) {
            return "";
        }
    }

    function fmtMsgTitle(at) {
        const ms = Date.parse(at || "");
        if (!Number.isFinite(ms)) return "";
        try {
            return T.time.format(new Date(ms), { dateStyle: "medium", timeStyle: "medium" }, i18nLocale());
        } catch (_) {
            return "";
        }
    }

    function dayKeyOf(at) {
        const ms = Date.parse(at || "");
        if (!Number.isFinite(ms)) return "";
        const p = T.time.parts(new Date(ms));
        return `${p.y}-${p.m}-${p.d}`;
    }

    function fmtMsgDate(at) {
        const ms = Date.parse(at || "");
        if (!Number.isFinite(ms)) return "";
        try {
            const d = new Date(ms);
            const opts =
                T.time.parts(d).y === T.time.parts(new Date()).y
                    ? { month: "long", day: "numeric" }
                    : { year: "numeric", month: "long", day: "numeric" };
            return T.time.format(d, opts, i18nLocale());
        } catch (_) {
            return "";
        }
    }

    function msgTimeEl(at) {
        const label = fmtMsgTime(at);
        if (!label) return null;
        return T.h("span", { class: "msg-time", text: label, title: fmtMsgTitle(at) });
    }

    function placeTime(time, stack, bubble) {
        if (!time) return;
        const lastBlock = bubble?.querySelector(":scope > .md")?.lastElementChild;
        if (lastBlock?.tagName === "P") lastBlock.append(time);
        else if (lastBlock) bubble.append(time);
        else stack.append(time);
    }

    function setThumbSrc(img, pathOrUrl) {
        if (!pathOrUrl) return;
        if (T.transport?.isActive() && pathOrUrl.startsWith("/api/")) {
            T.api
                .mediaUrl(pathOrUrl)
                .then((url) => {
                    if (url) img.src = url;
                })
                .catch(() => {
                    /* 화면 표시를 건너뛴다 */
                });
            return;
        }
        if (pathOrUrl.startsWith("blob:") || pathOrUrl.startsWith("data:") || pathOrUrl.includes("?token=") || !T.api.getToken()) {
            img.src = pathOrUrl;
            return;
        }
        if (pathOrUrl.startsWith("/api/files/")) {
            img.src = T.api.fileHref(pathOrUrl.split("/").pop().split("?")[0]);
            return;
        }
        img.src = pathOrUrl;
    }

    C.dayKeyOf = dayKeyOf;
    C.fmtMsgDate = fmtMsgDate;
    C.msgTimeEl = msgTimeEl;
    C.placeTime = placeTime;
    C.setThumbSrc = setThumbSrc;
})(window.Taby);
