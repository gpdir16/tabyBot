((T) => {
    "use strict";

    function browserZone() {
        try {
            return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
        } catch (_) {
            return "UTC";
        }
    }

    function validZone(tz) {
        if (!tz) return "";
        try {
            new Intl.DateTimeFormat("en-US", { timeZone: tz });
            return tz;
        } catch (_) {
            return "";
        }
    }

    function zone() {
        return validZone(T.state?.state?.settings?.serverTimezone) || browserZone();
    }

    function locale() {
        const lang = T.i18n.getLang();
        return lang === "ko" ? "ko-KR" : lang === "ja" ? "ja-JP" : "en-US";
    }

    function parts(date, tz = zone()) {
        const p = Object.fromEntries(
            new Intl.DateTimeFormat("en-US", {
                timeZone: tz,
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
            })
                .formatToParts(date)
                .map((x) => [x.type, x.value]),
        );
        return { y: +p.year, m: +p.month, d: +p.day, hh: Number(p.hour) % 24, mm: +p.minute };
    }

    function dayDiff(a, b = new Date(), tz = zone()) {
        const pa = parts(a, tz);
        const pb = parts(b, tz);
        return Math.round((Date.UTC(pa.y, pa.m - 1, pa.d) - Date.UTC(pb.y, pb.m - 1, pb.d)) / 86400000);
    }

    function format(date, opts, loc = locale()) {
        return new Intl.DateTimeFormat(loc, { timeZone: zone(), ...opts }).format(date);
    }

    function onChange(fn) {
        let last = zone();
        T.state.on("settings", () => {
            const next = zone();
            if (next === last) return;
            last = next;
            fn(next);
        });
    }

    T.time = { validZone, zone, locale, parts, dayDiff, format, onChange };
})(window.Taby);
