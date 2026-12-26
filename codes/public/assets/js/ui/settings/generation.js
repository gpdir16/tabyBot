((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);

    const ACTION_FIELDS = ["payments", "deletion", "outbound", "other"];
    const ACTION_LABELS = {
        payments: "approvalPayments",
        deletion: "approvalDeletion",
        outbound: "approvalOutbound",
        other: "approvalOther",
    };
    const ACTION_MODE_LABELS = { ask: "actionAsk", allow: "actionAllow", deny: "actionDeny" };
    const NSFW_LABELS = { strict: "nsfwStrict", moderate: "nsfwModerate", explicit: "nsfwExplicit" };
    const VERIFICATION_LABELS = { off: "verificationOff", work: "verificationWork", always: "verificationAlways" };

    function desc(textKey) {
        return T.h("div", { class: "set-desc", text: t(textKey) });
    }

    function group(body, titleKey, descKey) {
        body.append(C.fieldLabel(t(titleKey)));
        if (descKey) body.append(desc(descKey));
    }

    function row(body, labelKey, control, descKey) {
        body.append(T.h("div", { class: "set-row" }, [T.h("div", { class: "set-label", text: t(labelKey) }), control]));
        if (descKey) body.append(desc(descKey));
    }

    function modeSelect(settings, field) {
        return C.settingSelect(
            settings.actionApprovalModes.map((v) => ({ value: v, label: t(ACTION_MODE_LABELS[v]) })),
            settings.actionApproval[field],
            (v) => C.put({ actionApproval: { ...settings.actionApproval, [field]: v } }),
            t(ACTION_LABELS[field]),
        );
    }

    function buildGeneration(body, win) {
        const settings = state.state.settings;
        if (!settings) {
            body.append(T.h("div", { class: "empty-note", text: t("offlineNote") }));
            return;
        }
        const sec = T.h("div", { class: "set-section" });
        sec.append(desc("generationPolicyDesc"));

        group(sec, "groupBypass");
        sec.append(T.h("div", { class: "set-warn", text: t("bypassWarning") }));
        row(
            sec,
            "bypassEthicalRefusal",
            C.switchEl(settings.bypassEthicalRefusal, (v) => C.put({ bypassEthicalRefusal: v }), t("bypassEthicalRefusal")),
            "bypassEthicalRefusalDesc",
        );
        row(
            sec,
            "bypassCaptcha",
            C.switchEl(settings.bypassCaptcha, (v) => C.put({ bypassCaptcha: v }), t("bypassCaptcha")),
            "bypassCaptchaDesc",
        );

        group(sec, "groupContent");
        row(
            sec,
            "nsfwLevel",
            C.settingSelect(
                settings.nsfwLevels.map((v) => ({ value: v, label: t(NSFW_LABELS[v]) })),
                settings.nsfwLevel,
                (v) => C.put({ nsfwLevel: v }),
                t("nsfwLevel"),
            ),
            "nsfwDesc",
        );

        group(sec, "groupActions", "actionApprovalDesc");
        for (const field of ACTION_FIELDS) row(sec, ACTION_LABELS[field], modeSelect(settings, field));

        group(sec, "groupVerification", "verificationDesc");
        row(
            sec,
            "verificationMode",
            C.settingSelect(
                (settings.verificationModes || ["off", "work", "always"]).map((v) => ({ value: v, label: t(VERIFICATION_LABELS[v]) })),
                settings.verificationMode,
                (v) => C.put({ verificationMode: v }),
                t("verificationMode"),
            ),
            "verificationModeDesc",
        );

        group(sec, "groupSecurity");
        const toggleInjectionDefense = async (enabled) => {
            if (!enabled) {
                const ok = await T.confirm({
                    title: t("promptInjectionDefenseOffTitle"),
                    text: t("promptInjectionDefenseOffText"),
                    confirmLabel: t("promptInjectionDefenseOffConfirm"),
                    danger: true,
                });
                if (!ok) {
                    win?.rebuild();
                    return;
                }
            }
            await C.put({ promptInjectionDefense: enabled });
            win?.rebuild();
        };
        row(
            sec,
            "promptInjectionDefense",
            C.switchEl(settings.promptInjectionDefense, toggleInjectionDefense, t("promptInjectionDefense")),
            "promptInjectionDefenseDesc",
        );
        if (!settings.promptInjectionDefense) sec.append(T.h("div", { class: "set-warn", text: t("promptInjectionDefenseOffWarn") }));
        row(
            sec,
            "highSecurityMode",
            C.switchEl(settings.highSecurityMode, (v) => C.put({ highSecurityMode: v }), t("highSecurityMode")),
            "highSecurityModeDesc",
        );

        body.append(sec);
    }

    C.defineTab("generation", { on: ["settings"], build: buildGeneration });
})(window.Taby);
