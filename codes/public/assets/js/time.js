((T) => {
    "use strict";

    const zoneCache = new Map();
    const formatterCache = new Map();
    const partsFormatterCache = new Map();
    let browserZoneCache = null;

    function browserZone() {
        if (browserZoneCache) return browserZoneCache;
        try {
            browserZoneCache = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
        } catch (_) {
            browserZoneCache = "UTC";
        }
        return browserZoneCache;
    }

    function validZone(tz) {
        if (!tz) return "";
        if (zoneCache.has(tz)) return zoneCache.get(tz);
        let valid = "";
        try {
            new Intl.DateTimeFormat("en-US", { timeZone: tz });
            valid = tz;
        } catch (_) {
            valid = "";
        }
        zoneCache.set(tz, valid);
        return valid;
    }

    function zone() {
        return validZone(T.state?.state?.settings?.serverTimezone) || browserZone();
    }

    function locale() {
        const lang = T.i18n.getLang();
        return lang === "ko" ? "ko-KR" : lang === "ja" ? "ja-JP" : "en-US";
    }

    function partsFormatter(tz) {
        let fmt = partsFormatterCache.get(tz);
        if (!fmt) {
            fmt = new Intl.DateTimeFormat("en-US", {
                timeZone: tz,
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
            });
            partsFormatterCache.set(tz, fmt);
        }
        return fmt;
    }

    function parts(date, tz = zone()) {
        const p = Object.fromEntries(
            partsFormatter(tz)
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
        const tz = zone();
        const key = `${loc}|${tz}|${JSON.stringify(opts || {})}`;
        let fmt = formatterCache.get(key);
        if (!fmt) {
            fmt = new Intl.DateTimeFormat(loc, { timeZone: tz, ...opts });
            formatterCache.set(key, fmt);
        }
        return fmt.format(date);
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
