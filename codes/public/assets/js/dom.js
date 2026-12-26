((T) => {
    "use strict";

    function applyAttr(el, key, value) {
        if (key === "class") el.className = value;
        else if (key === "text") el.textContent = value;
        else if (key === "html") throw new Error("HTML 속성은 XSS 방지를 위해 지원하지 않는다. 마크다운 파이프라인을 사용한다.");
        else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
        else if (key === "dataset") Object.assign(el.dataset, value);
        else if (key === "style") el.style.cssText = value;
        else el.setAttribute(key, value === true ? "" : value);
    }

    function h(tag, attrs, children) {
        const el = document.createElement(tag);
        for (const key in attrs) {
            const value = attrs[key];
            if (value != null && value !== false) applyAttr(el, key, value);
        }
        for (const child of children || []) {
            if (child != null && child !== false) el.append(child);
        }
        return el;
    }

    const SVG_NS = "http://www.w3.org/2000/svg";
    function icon(name, extraClass) {
        const svg = document.createElementNS(SVG_NS, "svg");
        svg.setAttribute("class", `icon${extraClass ? ` ${extraClass}` : ""}`);
        svg.setAttribute("aria-hidden", "true");
        const use = document.createElementNS(SVG_NS, "use");
        use.setAttribute("href", `#i-${name}`);
        svg.appendChild(use);
        return svg;
    }

    function initial(name) {
        return ([...String(name || "?").trim()][0] || "?").toUpperCase();
    }

    function avatarFace(el, who) {
        const photo = who?.avatar && who.uuid ? T.api.avatarHref(who.uuid, who.avatar) : "";
        el.classList.toggle("has-img", Boolean(photo));
        if (photo) {
            el.style.backgroundColor = "";
            const img = h("img", { class: "avatar-img", alt: "", draggable: "false" });
            if (T.transport?.isActive())
                T.api
                    .mediaUrl(photo)
                    .then((url) => {
                        if (url) img.src = url;
                    })
                    .catch(() => {
                        /* 화면 표시를 건너뛴다 */
                    });
            else img.src = photo;
            el.replaceChildren(img);
            return el;
        }
        el.textContent = initial(who?.name);
        el.style.backgroundColor = T.util.safeColor(who?.color);
        return el;
    }

    function groupAvatar(members, extraClass) {
        const list = (members || []).filter(Boolean);
        const n = Math.min(list.length, 4);
        const wrap = h("span", { class: `group-avatar ga-${Math.max(n, 2)}${extraClass ? ` ${extraClass}` : ""}`, "aria-hidden": "true" });
        if (!list.length) {
            wrap.classList.add("ga-empty");
            wrap.append(icon("users", "icon-sm"));
            return wrap;
        }
        const shown = list.length > 4 ? list.slice(0, 3) : list.slice(0, 4);
        for (const m of shown) wrap.append(avatarFace(h("span", { class: "ga-dot" }), m));
        if (list.length > 4) wrap.append(h("span", { class: "ga-dot ga-more", text: `+${list.length - 3}` }));
        return wrap;
    }

    function chatAvatar(chat, cls = "bot-avatar") {
        if (chat?.isGroup && !chat.avatar) return h("span", { class: `${cls} group-wrap` }, [groupAvatar(T.state.groupMembers(chat))]);
        return avatarFace(h("span", { class: cls }), chat);
    }

    function copyText(text) {
        try {
            if (navigator.clipboard && window.isSecureContext !== false) {
                return navigator.clipboard.writeText(text).then(
                    () => true,
                    () => fallbackCopy(text),
                );
            }
        } catch (_) {
            /* 폴백으로 진행 */
        }
        return Promise.resolve(fallbackCopy(text));
    }
    function fallbackCopy(text) {
        try {
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.style.cssText = "position:fixed;opacity:0";
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand("copy");
            ta.remove();
            return ok;
        } catch (_) {
            return false;
        }
    }

    function visibleHeight() {
        return Math.min(window.innerHeight, window.visualViewport?.height || Infinity);
    }

    T.h = h;
    T.icon = icon;
    T.initial = initial;
    T.avatarFace = avatarFace;
    T.groupAvatar = groupAvatar;
    T.chatAvatar = chatAvatar;
    T.copyText = copyText;
    T.visibleHeight = visibleHeight;
})(window.Taby);
