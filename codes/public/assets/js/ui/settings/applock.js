((T) => {
    "use strict";

    T.settingsCtx ??= {};
    const C = T.settingsCtx;
    const t = (k, v) => T.i18n.t(k, v);
    const PIN_LENGTH = 6;

    function refreshWindows() {
        T.windows.refresh((w) => w.kind === "s.local" || w.kind === "s.lock", { force: true });
    }

    function errorLine() {
        const el = T.h("p", { class: "pin-error", role: "alert" });
        return {
            el,
            set(text) {
                el.textContent = text || "";
                el.classList.toggle("show", Boolean(text));
            },
        };
    }

    function pinView(labelText, onComplete, { onChange } = {}) {
        const labelEl = T.h("p", { class: "pin-step-label", text: labelText });
        const err = errorLine();
        const pad = T.pinPad({ length: PIN_LENGTH, label: labelText, onComplete, onChange });
        const dotsWrap = T.h("div", { class: "pin-dots-wrap" }, [pad.dots, err.el]);
        const el = T.h("div", { class: "pin-flow" }, [labelEl, dotsWrap, pad.keypad]);
        bindKeyboard(el, pad);
        return {
            el,
            pad,
            err,
            setLabel(text) {
                labelEl.textContent = text;
            },
            clear() {
                pad.clear();
            },
        };
    }

    function bindKeyboard(el, pad) {
        const onKey = (event) => {
            if (!el.isConnected) {
                document.removeEventListener("keydown", onKey);
                return;
            }
            if (document.querySelector(".nt-modal")) return;
            if ([...document.querySelectorAll(".pin-flow")].at(-1) !== el) return;
            if (event.metaKey || event.ctrlKey || event.altKey) return;
            const target = event.target;
            if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
            if (/^\d$/.test(event.key)) {
                event.preventDefault();
                pad.press(event.key);
            } else if (event.key === "Backspace") {
                event.preventDefault();
                pad.press("delete");
            }
        };
        document.addEventListener("keydown", onKey);
    }

    function buildOverview(body, win) {
        const sec = T.h("div", { class: "set-section" });
        body.append(sec);

        if (!T.secureStorage.isLockEnabled()) {
            sec.append(T.h("div", { class: "set-group" }, [C.navRow(t("lockTitle"), t("securityOff"), () => win.open("s.lock:enable"))]));
            return;
        }

        sec.append(
            T.h("div", { class: "set-group" }, [
                C.valueRow(t("lockTitle"), t("securityOn")),
                C.navRow(t("lockChange"), "", () => win.open("s.lock:change")),
                C.actionRow(t("lockNow"), () => {
                    T.secureStorage.lockNow();
                }),
            ]),
            T.h("div", { class: "set-group" }, [C.actionRow(t("lockDisable"), () => win.open("s.lock:disable"), { danger: true })]),
        );
    }

    function buildEnable(body, win) {
        let first = "";
        let stage = "new";
        let busy = false;
        const view = pinView(t("lockPrompt"), handle);
        body.append(view.el);

        async function handle(value) {
            if (busy) return;
            view.err.set("");
            if (stage === "new") {
                first = value;
                view.clear();
                stage = "confirm";
                view.setLabel(t("lockConfirm"));
                return;
            }
            if (value !== first) {
                first = "";
                stage = "new";
                view.clear();
                view.setLabel(t("lockPrompt"));
                view.err.set(t("lockMismatch"));
                return;
            }
            busy = true;
            view.pad.setDisabled(true);
            try {
                await T.secureStorage.enableLock(first);
                refreshWindows();
                void win.close({ force: true });
                T.toast.show("info", t("lockEnabledToast"));
            } catch (e) {
                busy = false;
                view.pad.setDisabled(false);
                view.clear();
                first = "";
                stage = "new";
                view.setLabel(t("lockPrompt"));
                view.err.set(T.secureStorage.lockErrorText(e));
            }
        }
    }

    function buildChange(body, win) {
        if (!T.secureStorage.isPinLock()) {
            legacyCurrentView(body, {
                label: t("lockCurrentPassword"),
                verify: (password) => T.secureStorage.verifyLockPassword(password),
                onVerified: (current) => {
                    body.replaceChildren();
                    buildPinChange(body, win, current);
                },
            });
            return;
        }
        buildPinChange(body, win, null);
    }

    function buildPinChange(body, win, knownCurrent) {
        let stage = knownCurrent ? "next" : "current";
        let current = knownCurrent || "";
        let next = "";
        let busy = false;
        const view = pinView(stage === "next" ? t("lockPrompt") : t("lockCurrentPassword"), handle);
        body.append(view.el);

        async function handle(value) {
            if (busy) return;
            view.err.set("");
            if (stage === "current") {
                busy = true;
                view.pad.setDisabled(true);
                try {
                    await T.secureStorage.verifyLockPassword(value);
                } catch (e) {
                    busy = false;
                    view.pad.setDisabled(false);
                    view.clear();
                    if (e?.code === "lock_wrong_password") view.pad.shake();
                    else view.err.set(T.secureStorage.lockErrorText(e));
                    return;
                }
                busy = false;
                view.pad.setDisabled(false);
                view.clear();
                current = value;
                stage = "next";
                view.setLabel(t("lockPrompt"));
                return;
            }
            if (stage === "next") {
                next = value;
                view.clear();
                stage = "confirm";
                view.setLabel(t("lockConfirm"));
                return;
            }
            if (value !== next) {
                next = "";
                stage = "next";
                view.clear();
                view.setLabel(t("lockPrompt"));
                view.err.set(t("lockMismatch"));
                return;
            }
            busy = true;
            view.pad.setDisabled(true);
            try {
                await T.secureStorage.changeLockPassword(current, next);
                refreshWindows();
                void win.close({ force: true });
                T.toast.show("info", t("lockChangedToast"));
            } catch (e) {
                busy = false;
                view.pad.setDisabled(false);
                view.clear();
                if (e?.code === "lock_wrong_password" && !knownCurrent) {
                    current = "";
                    stage = "current";
                    view.setLabel(t("lockCurrentPassword"));
                } else {
                    next = "";
                    stage = "next";
                    view.setLabel(t("lockPrompt"));
                }
                if (e?.code === "lock_wrong_password") view.pad.shake();
                else view.err.set(T.secureStorage.lockErrorText(e));
            }
        }
    }

    function buildDisable(body, win) {
        if (!T.secureStorage.isPinLock()) {
            legacyCurrentView(body, {
                label: t("lockCurrentPassword"),
                verify: (password) => T.secureStorage.disableLock(password),
                onVerified: () => {
                    refreshWindows();
                    void win.close({ force: true });
                    T.toast.show("info", t("lockDisabledToast"));
                },
            });
            return;
        }
        let busy = false;
        const view = pinView(t("lockCurrentPassword"), handle);
        body.append(view.el);

        async function handle(value) {
            if (busy) return;
            view.err.set("");
            busy = true;
            view.pad.setDisabled(true);
            try {
                await T.secureStorage.disableLock(value);
                refreshWindows();
                void win.close({ force: true });
                T.toast.show("info", t("lockDisabledToast"));
            } catch (e) {
                busy = false;
                view.pad.setDisabled(false);
                view.clear();
                if (e?.code === "lock_wrong_password") view.pad.shake();
                else view.err.set(T.secureStorage.lockErrorText(e));
            }
        }
    }

    function legacyCurrentView(body, { label, verify, onVerified }) {
        let attemptSeq = 0;
        let busy = false;
        let timer = 0;
        const view = pinView(label, (value) => run(value, true), { onChange: (value) => schedule(value) });
        body.append(view.el);

        function schedule(value) {
            clearTimeout(timer);
            if (busy || view.pad.value !== value) return;
            if (value.length === 4 || value.length === 5) {
                timer = setTimeout(() => {
                    if (!busy && view.pad.value === value) void run(value);
                }, 450);
            }
        }

        async function run(value, final = false) {
            if (busy) return;
            const candidate = String(value || "");
            if (!candidate) return;
            const seq = ++attemptSeq;
            if (final) {
                busy = true;
                view.pad.setDisabled(true);
            }
            view.err.set("");
            try {
                await verify(candidate);
                busy = false;
                onVerified(candidate);
            } catch (e) {
                if (seq !== attemptSeq) return;
                if (view.pad.value !== candidate) return;
                busy = false;
                view.pad.setDisabled(false);
                view.clear();
                if (e?.code === "lock_wrong_password") view.pad.shake();
                else view.err.set(T.secureStorage.lockErrorText(e));
            }
        }
    }

    T.windows.define("s.lock", (arg) => {
        if (arg === "enable") return { title: () => t("lockTitle"), build: buildEnable };
        if (arg === "change") return { title: () => t("lockChange"), build: buildChange };
        if (arg === "disable") return { title: () => t("lockDisable"), build: buildDisable };
        return { title: () => t("lockTitle"), build: buildOverview };
    });
})(window.Taby);
