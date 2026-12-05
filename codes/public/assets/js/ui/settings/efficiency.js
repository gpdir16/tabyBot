((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);

    function compact(n) {
        return new Intl.NumberFormat(T.time.locale(), { notation: "compact", maximumFractionDigits: 1 }).format(n);
    }

    const percent = (part, whole) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "-");

    function durationText(ms) {
        const minutes = Math.round(ms / 60000);
        if (minutes < 60) return t("cacheKeepAliveMinutes", { n: minutes });
        return t("cacheKeepAliveHours", { n: Math.round((minutes / 60) * 10) / 10 });
    }

    function usageOf(days, n) {
        const recent = (days || []).slice(-n);
        const sum = () => ({ calls: 0, input: 0, cached: 0, written: 0, output: 0, pings: 0, pingInput: 0 });
        const total = sum();
        const models = new Map();
        const daily = recent.map(({ date, models: rows }) => {
            const day = sum();
            for (const [id, row] of Object.entries(rows || {})) {
                const m = models.get(id) || sum();
                for (const k of Object.keys(day)) {
                    const v = row[k] || 0;
                    day[k] += v;
                    total[k] += v;
                    m[k] += v;
                }
                models.set(id, m);
            }
            return { date, ...day };
        });
        return { total, daily, models };
    }

    function buildEfficiency(body, win) {
        const s = state.state.settings;
        if (!s) {
            body.append(T.h("div", { class: "empty-note", text: t("offlineNote") }));
            return;
        }
        const sec = T.h("div", { class: "set-section" });
        body.append(sec);
        const week = usageOf(s.usage?.days, 7).total;
        sec.append(
            C.fieldLabel(t("usageLastWeek")),
            T.h("div", { class: "set-group eff-metrics" }, [
                metric(percent(week.cached, week.input), t("usageHitRate")),
                metric(week.calls ? compact(week.input + week.output) : "-", t("usageTokens")),
            ]),
            C.navRow(t("usageStatsMore"), "", () => win.open("s.stats")),
        );
        const list = Array.isArray(s.modelPresets) ? s.modelPresets : [];
        if (list.length > 1) {
            sec.append(
                C.fieldLabel(t("cacheKeepAlive")),
                ...list.map((p) => C.navRow(C.modelPresetName(p), modeLabel(p.cacheKeepAlive), () => win.open(`s.cache:${p.uid}`))),
            );
        } else {
            const only = list[0];
            sec.append(
                C.navRow(t("cacheKeepAlive"), modeLabel(only ? only.cacheKeepAlive : s.cacheKeepAlive), () =>
                    win.open(only ? `s.cache:${only.uid}` : "s.cache"),
                ),
            );
        }
    }

    function modeLabel(ka) {
        if (!ka) return t("cacheKeepAliveOff");
        return t({ auto: "cacheKeepAliveAuto", custom: "cacheKeepAliveCustom", off: "cacheKeepAliveOff" }[ka.mode] || "cacheKeepAliveAuto");
    }

    function metric(value, label) {
        return T.h("div", { class: "eff-metric" }, [
            T.h("span", { class: "eff-metric-val", text: value }),
            T.h("span", { class: "eff-metric-label", text: label }),
        ]);
    }

    T.windows.define("s.stats", (arg) => {
        if (arg != null) return null;
        let range = 7;
        return {
            title: () => t("usageStats"),
            on: ["settings"],
            build(body, win) {
                const s = state.state.settings;
                if (!s) {
                    body.append(T.h("div", { class: "empty-note", text: t("offlineNote") }));
                    return;
                }
                const sec = T.h("div", { class: "set-section" });
                body.append(sec);
                statsView(sec, s, range, (n) => {
                    range = n;
                    win.rebuild();
                });
            },
        };
    });

    function statsView(sec, s, range, setRange) {
        const { total, daily, models } = usageOf(s.usage?.days, range);
        sec.append(
            C.labeledRow(
                t("usageRange"),
                C.settingSelect(
                    [7, 30, 90].map((n) => ({ value: String(n), label: t("usageDays", { n }) })),
                    String(range),
                    (v) => setRange(Number(v)),
                    t("usageRange"),
                ),
            ),
        );
        if (!total.calls && !total.pings) {
            sec.append(T.h("div", { class: "set-desc", text: t("usageEmpty") }));
            return;
        }
        sec.append(chart(daily));

        sec.append(
            C.fieldLabel(t("usageTotals")),
            C.valueRow(t("usageCalls"), t("usageTimes", { n: total.calls.toLocaleString(T.time.locale()) })),
            C.valueRow(t("usageInput"), compact(total.input)),
            C.valueRow(t("usageCached"), `${compact(total.cached)} (${percent(total.cached, total.input)})`),
        );
        if (total.written) sec.append(C.valueRow(t("usageWritten"), compact(total.written)));
        sec.append(C.valueRow(t("usageOutput"), compact(total.output)));
        if (total.pings) sec.append(C.valueRow(t("usagePings"), t("usageTimes", { n: total.pings.toLocaleString(T.time.locale()) })));

        const modelRow = (id, m) => {
            const [pid, ...rest] = id.split("|");
            const provider = s.providers?.find((p) => p.id === pid)?.label || pid;
            return T.h("div", { class: "set-row eff-model" }, [
                T.h("span", { class: "eff-model-name" }, [
                    T.h("span", { class: "set-label", text: rest.join("|") || provider }),
                    T.h("span", { class: "eff-model-sub", text: provider }),
                ]),
                T.h("span", {
                    class: "eff-model-val",
                    text: t("usageModelValue", { tokens: compact(m.input + m.output), pct: percent(m.cached, m.input) }),
                }),
            ]);
        };
        const rows = [...models.entries()].filter(([, m]) => m.calls).sort((a, b) => b[1].input + b[1].output - (a[1].input + a[1].output));
        if (rows.length) {
            sec.append(C.fieldLabel(t("usageByModel")));
            for (const [id, m] of rows) {
                sec.append(modelRow(id, m));
            }
        }
        sec.append(T.h("div", { class: "set-desc", text: t("usageNote") }));
    }

    function chart(daily) {
        const max = Math.max(1, ...daily.map((d) => d.input));
        const fmt = new Intl.DateTimeFormat(T.time.locale(), { month: "numeric", day: "numeric", timeZone: "UTC" });
        const dateText = (date) => fmt.format(new Date(`${date}T00:00:00Z`));
        const bars = daily.map((d) => {
            const fresh = d.input - d.cached;
            return T.h(
                "div",
                {
                    class: "eff-bar",
                    title: `${dateText(d.date)}: ${t("usageInput")} ${compact(d.input)}, ${t("usageCached")} ${compact(d.cached)}`,
                },
                [
                    T.h("span", { class: "eff-bar-fresh", style: `height:${(fresh / max) * 100}%` }),
                    T.h("span", { class: "eff-bar-cached", style: `height:${(d.cached / max) * 100}%` }),
                ],
            );
        });
        const swatch = (cls, label) => T.h("span", { class: "eff-legend-item" }, [T.h("span", { class: `eff-swatch ${cls}` }), label]);
        return T.h("div", { class: "set-group eff-chart" }, [
            T.h("div", { class: "eff-chart-max", text: compact(max) }),
            T.h("div", { class: "eff-bars" }, bars),
            T.h("div", { class: "eff-chart-axis" }, [
                T.h("span", { text: dateText(daily[0].date) }),
                T.h("span", { text: dateText(daily[daily.length - 1].date) }),
            ]),
            T.h("div", { class: "eff-legend" }, [swatch("eff-bar-cached", t("usageCached")), swatch("eff-bar-fresh", t("usageFresh"))]),
        ]);
    }

    T.windows.define("s.cache", (uid) => {
        const presetOf = (s) => (uid ? (s.modelPresets || []).find((p) => p.uid === uid) || null : null);
        return {
            title() {
                const s = state.state.settings;
                const preset = s && s.modelPresets?.length > 1 ? presetOf(s) : null;
                return preset ? C.modelPresetName(preset) : t("cacheKeepAlive");
            },
            on: ["settings"],
            gone: () => Boolean(uid && state.state.settings && !presetOf(state.state.settings)),
            build(body, win) {
                const s = state.state.settings;
                if (!s) {
                    body.append(T.h("div", { class: "empty-note", text: t("offlineNote") }));
                    return;
                }
                const sec = T.h("div", { class: "set-section" });
                body.append(sec);
                cacheView(sec, s, presetOf(s), win);
            },
        };
    });

    function cacheView(sec, s, preset, win) {
        sec.append(T.h("div", { class: "set-desc", text: t("cacheKeepAliveDesc") }));
        const ka = preset ? preset.cacheKeepAlive : s.cacheKeepAlive;
        if (!ka) {
            sec.append(T.h("div", { class: "set-desc", text: t("cacheKeepAliveUnsupported") }));
            return;
        }
        cacheKeepAliveRows(sec, ka, preset?.uid || "", win);
        if (ka.mode === "auto" && ka.pattern) patternRows(sec, ka.pattern);
    }

    function cacheKeepAliveRows(sec, ka, presetUid, win) {
        const save = (value) => C.put({ cacheKeepAlive: value, ...(presetUid ? { cacheKeepAlivePreset: presetUid } : {}) }).then(() => win.rebuild());
        const custom = (patch) => save({ mode: "custom", ttlMinutes: ka.ttlMinutes || 60, keepHours: ka.keepHours || 3, ...patch });
        sec.append(
            C.labeledRow(
                t("cacheKeepAliveMode"),
                C.settingSelect(
                    [
                        { value: "auto", label: t("cacheKeepAliveAuto") },
                        { value: "custom", label: t("cacheKeepAliveCustom") },
                        { value: "off", label: t("cacheKeepAliveOff") },
                    ],
                    ka.mode,
                    (mode) => (mode === "custom" ? custom({}) : save({ mode })),
                    t("cacheKeepAliveMode"),
                ),
            ),
        );
        if (ka.mode === "off") return;
        if (ka.mode === "custom") {
            const ttlLabel = (n) => durationText(n * 60000);
            const keepLabel = (n) => durationText(n * 3600000);
            sec.append(
                C.labeledRow(
                    t("cacheKeepAliveTtl"),
                    C.settingSelect(
                        C.presetOptions(
                            [5, 30, 60].map((n) => ({ value: String(n), label: ttlLabel(n) })),
                            String(ka.ttlMinutes),
                            ttlLabel(ka.ttlMinutes),
                        ),
                        String(ka.ttlMinutes),
                        (v) => custom({ ttlMinutes: Number(v) }),
                        t("cacheKeepAliveTtl"),
                    ),
                ),
                C.labeledRow(
                    t("cacheKeepAliveKeep"),
                    C.settingSelect(
                        C.presetOptions(
                            [0.5, 1, 3, 6, 12, 24].map((n) => ({ value: String(n), label: keepLabel(n) })),
                            String(ka.keepHours),
                            keepLabel(ka.keepHours),
                        ),
                        String(ka.keepHours),
                        (v) => custom({ keepHours: Number(v) }),
                        t("cacheKeepAliveKeep"),
                    ),
                ),
            );
            return;
        }
        if (!ka.pattern) return;
        sec.append(
            C.valueRow(t("cacheKeepAliveTtl"), durationText(ka.ttlMs)),
            C.valueRow(
                t("cacheKeepAliveKeep"),
                !ka.cachedSeen ? t("cacheKeepAliveWaiting") : ka.keepMs ? durationText(ka.keepMs) : t("cacheKeepAliveNotWorth"),
            ),
        );
    }

    function patternRows(sec, pattern) {
        sec.append(
            T.h("hr", { class: "divider" }),
            C.fieldLabel(t("cacheKeepAlivePattern")),
            C.valueRow(t("cacheKeepAliveOwnRecords"), t("cacheKeepAliveCount", { n: pattern.own })),
            C.valueRow(t("cacheKeepAliveBaseRecords"), t("cacheKeepAliveCount", { n: pattern.base })),
            C.valueRow(t("cacheKeepAliveOwnWeight"), `${pattern.ownShare}%`),
            T.h("div", { class: "set-desc", text: t("cacheKeepAlivePatternDesc") }),
            T.h("hr", { class: "divider" }),
            C.fieldLabel(t("cacheKeepAliveReturns")),
        );
        let from = 0;
        for (const bucket of pattern.returns || []) {
            const label =
                bucket.underMinutes === null
                    ? t("cacheKeepAliveOver", { d: durationText(from * 60000) })
                    : from === 0
                      ? t("cacheKeepAliveUnder", { d: durationText(bucket.underMinutes * 60000) })
                      : `${durationText(from * 60000)} ~ ${durationText(bucket.underMinutes * 60000)}`;
            sec.append(C.valueRow(label, `${bucket.percent}%`));
            from = bucket.underMinutes ?? from;
        }
    }

    C.defineTab("efficiency", { build: buildEfficiency });
})(window.Taby);
