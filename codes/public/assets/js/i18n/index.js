/* tabyBot 웹 클라이언트: i18n 코어(언어 결정, t(), 정적 DOM 번역). 사전은 i18n/{en,ko,ja}.js가 채운다. */
((T) => {
    "use strict";

    const DICT = T.i18nDict;

    let lang = "en";
    const listeners = [];

    function t(key, vars) {
        let s = DICT[lang]?.[key] || DICT.en[key] || key;
        if (vars) {
            for (const k in vars) s = s.split(`{${k}}`).join(String(vars[k]));
        }
        return s;
    }

    function getLang() {
        return lang;
    }

    function applyStatic() {
        document.querySelectorAll("[data-i18n]").forEach((el) => {
            el.textContent = t(el.getAttribute("data-i18n"));
        });
        document.querySelectorAll("[data-i18n-ph]").forEach((el) => {
            el.placeholder = t(el.getAttribute("data-i18n-ph"));
        });
        document.querySelectorAll("[data-i18n-aria]").forEach((el) => {
            const key = el.getAttribute("data-i18n-aria");
            if (t(key) !== key) el.setAttribute("aria-label", t(key));
        });
        document.querySelectorAll("[data-i18n-tip]").forEach((el) => {
            const key = el.getAttribute("data-i18n-tip");
            if (t(key) !== key) el.setAttribute("data-tip", t(key));
        });
    }

    function setLang(requested) {
        const l = DICT[requested] ? requested : "en";
        lang = l;
        document.documentElement.lang = l;
        applyStatic();
        listeners.forEach((fn) => {
            try {
                fn(l);
            } catch {
                // 구독자 하나의 오류가 다른 구독자 호출을 막지 않게 한다
            }
        });
    }

    function init(server) {
        const nav = (navigator.language || "en").slice(0, 2).toLowerCase();
        const cand = server || (["ko", "ja"].indexOf(nav) > -1 ? nav : "en");
        setLang(cand);
    }

    function onChange(fn) {
        listeners.push(fn);
    }

    T.i18n = { t, getLang, setLang, init, applyStatic, onChange };
})(window.Taby);
