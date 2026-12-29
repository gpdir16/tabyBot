((T) => {
    "use strict";

    T.chatCtx ??= {};
    const C = T.chatCtx;
    const { state } = T;
    const t = (k, v) => T.i18n.t(k, v);
    const thread = document.getElementById("thread");
    C.askOverlay ??= new Map();

    function askErrorKey(error) {
        if (error === "timeout") return "askExpired";
        if (error === "user_sent_message" || error === "aborted" || error === "superseded") return "askUnanswered";
        return "";
    }

    function isTallBubble(el) {
        const cs = getComputedStyle(el);
        let line = parseFloat(cs.lineHeight);
        if (!Number.isFinite(line)) line = (parseFloat(cs.fontSize) || 15) * 1.5;
        const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
        const inner = el.clientHeight - pad;
        const block = el.querySelector("img, pre, table, ul, ol, h1, h2, h3, h4, blockquote, .thumb, .codeblock");
        return !!block || inner > line + 2;
    }

    function fitBubbles(els) {
        const list = els.filter(Boolean);
        const tall = list.map(isTallBubble);
        list.forEach((el, i) => {
            if (el.classList.contains("tall") !== tall[i]) el.classList.toggle("tall", tall[i]);
        });
    }

    function fitBubbleRadius(el) {
        fitBubbles([el]);
    }

    function fitBubblesIn(root) {
        fitBubbles([...(root || thread).querySelectorAll(".bubble")]);
    }

    C.bubbleRo = null;

    function watchBubble(el) {
        if (!el) return;
        if (!window.ResizeObserver) {
            fitBubbleRadius(el);
            return;
        }
        if (!C.bubbleRo) {
            C.bubbleRo = new ResizeObserver((entries) => {
                fitBubbles(entries.map((entry) => entry.target));
            });
        }
        C.bubbleRo.observe(el);
    }

    function buildAttachmentTile(attachment) {
        const src = attachment.objUrl || (attachment.id ? T.api.fileHref(attachment.id) : attachment.url || "");
        const name = attachment.name || t("file");
        const openViewer = (resolved) => {
            if (T.viewer) T.viewer.open({ name, mime: attachment.mime, url: resolved || src }, { inChat: true });
        };
        if (attachment.mime?.startsWith("image/") || attachment.mime === "image/*") {
            const img = T.h("img", { class: "thumb", alt: name });
            C.setThumbSrc(img, src);
            img.addEventListener("click", () => openViewer(img.src));
            return img;
        }
        const meta = `${T.util.fileType(attachment.mime, name)}${T.util.formatSize(attachment.size) ? ` · ${T.util.formatSize(attachment.size)}` : ""}`;
        const link = T.h("a", {
            class: "file-attachment",
            href: src || "#",
            download: name,
            title: name,
            rel: "noopener",
            onclick(e) {
                if (!T.viewer) return;
                e.preventDefault();
                openViewer(src);
            },
        });
        link.append(T.h("strong", { class: "file-name", text: name }), T.h("span", { class: "file-meta", text: meta }));
        return link;
    }

    function buildMessageAttachments(items) {
        return items?.length ? T.h("div", { class: "msg-atts" }, items.map(buildAttachmentTile)) : null;
    }

    function replyAuthor(replyTo) {
        if (replyTo.role === "user") return t("you");
        return String(replyTo.name || "").trim() || t("assistant");
    }

    function buildReplyQuote(replyTo) {
        const text = String(replyTo?.text || "").trim();
        if (!text) return null;
        return T.h("div", { class: "reply-quote" }, [
            T.h("span", { class: "reply-quote-name", text: replyAuthor(replyTo) }),
            T.h("span", { class: "reply-quote-text", text }),
        ]);
    }

    function buildUserMessage(text, imageUrl, optimistic, attachments, at, replyTo) {
        const items = attachments?.length ? attachments : imageUrl ? [{ objUrl: imageUrl, mime: "image/*" }] : [];
        const visibleText = T.util.displayUserText(text);
        const stack = T.h("div", { class: "msg-user-stack" });
        const quote = buildReplyQuote(replyTo);
        if (quote) stack.append(quote);
        const atts = buildMessageAttachments(items);
        if (atts) stack.append(atts);
        if (visibleText) {
            const bubble = T.h("div", { class: "bubble" }, [T.md.render(visibleText)]);
            enhanceFileLinks(bubble);
            bubble.querySelectorAll("img").forEach((img) => {
                img.addEventListener("load", () => fitBubbleRadius(bubble));
            });
            stack.append(bubble);
        }
        C.placeTime(C.msgTimeEl(at), stack, stack.querySelector(".bubble"));
        return T.h("div", { class: `msg-row user${optimistic ? " optimistic" : ""}` }, [stack]);
    }

    C.filePathCache ??= new Map();
    const FILE_PATH_MISS_TTL_MS = 30_000;

    function pathCandidate(text) {
        const s = String(text || "").trim();
        if (!s || s.length > 512 || s.includes("\n") || s.includes("://") || s.startsWith("#")) return null;
        if (s.includes("{{") || /^\d+(?:\.\d+)+$/.test(s)) return null;
        const absolute = /^(?:~\/|\/|\.{1,2}\/)/.test(s);
        const relative = /^[^\s/]+\/[^\s]*$/.test(s) && !/[<>{}$`*?"|]/.test(s);
        const bare = /^[^\s/]+\.[A-Za-z0-9]{1,16}$/.test(s);
        return absolute || relative || bare ? s : null;
    }

    const ABS_PATH_RE = /(?:~\/|\/)[^\s<>"'`]+/g;

    function plainPathNodes(root) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const p = node.parentElement;
                if (!p || p.closest("code, a, pre, script, style, .file-path-link")) return NodeFilter.FILTER_REJECT;
                return node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
            },
        });
        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        return nodes;
    }

    function cleanPlainPath(text) {
        return String(text || "").replace(/[.,;:!?)\]}]+$/, "");
    }

    function collectPlainPaths(root, pending) {
        for (const node of plainPathNodes(root)) {
            const text = node.nodeValue;
            ABS_PATH_RE.lastIndex = 0;
            let m = ABS_PATH_RE.exec(text);
            while (m) {
                const path = cleanPlainPath(m[0]);
                if (!path || path.length > 512) {
                    m = ABS_PATH_RE.exec(text);
                    continue;
                }
                const before = text[m.index - 1] || "";
                if (before === ":" || before === "/") {
                    m = ABS_PATH_RE.exec(text);
                    continue;
                }
                const cached = C.filePathCache.get(path);
                if (cached !== true && (cached == null || Date.now() - cached > FILE_PATH_MISS_TTL_MS)) pending.add(path);
                m = ABS_PATH_RE.exec(text);
            }
        }
    }

    function wrapPlainPaths(root) {
        for (const node of plainPathNodes(root)) {
            const text = node.nodeValue;
            let last = 0;
            let frag = null;
            ABS_PATH_RE.lastIndex = 0;
            let m = ABS_PATH_RE.exec(text);
            while (m) {
                const path = cleanPlainPath(m[0]);
                const before = text[m.index - 1] || "";
                if (!path || path.length > 512 || C.filePathCache.get(path) !== true || before === ":" || before === "/") {
                    m = ABS_PATH_RE.exec(text);
                    continue;
                }
                frag ??= document.createDocumentFragment();
                if (m.index > last) frag.append(text.slice(last, m.index));
                const span = T.h("span", { text: path });
                markFilePath(span, path);
                frag.append(span);
                last = m.index + path.length;
                m = ABS_PATH_RE.exec(text);
            }
            if (!frag) continue;
            frag.append(text.slice(last));
            node.replaceWith(frag);
        }
    }

    function markFilePath(el, path) {
        if (el.classList.contains("file-path-link")) return;
        el.classList.add("file-path-link");
        el.setAttribute("role", "link");
        el.tabIndex = 0;
        el.title = t("openInComputer");
        const open = (e) => {
            e.preventDefault();
            e.stopPropagation();
            T.computerUI?.openFile?.(path);
        };
        el.addEventListener("click", open);
        el.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") open(e);
        });
    }

    function enhanceFileLinks(root) {
        if (!root) return;
        const els = [...root.querySelectorAll("code:not([data-file-link])")].filter((el) => !el.closest("pre"));
        const pending = new Set();
        for (const el of els) {
            const path = pathCandidate(el.textContent);
            if (!path) continue;
            el.dataset.fileLink = path;
            const cached = C.filePathCache.get(path);
            if (cached === true) markFilePath(el, path);
            else if (cached == null || Date.now() - cached > FILE_PATH_MISS_TTL_MS) pending.add(path);
        }
        collectPlainPaths(root, pending);
        wrapPlainPaths(root);
        if (!pending.size) return;
        void T.api
            .resolveContainerPaths([...pending])
            .then((r) => {
                for (const item of r?.results || []) C.filePathCache.set(item.path, item.exists === true ? true : Date.now());
                for (const el of root.querySelectorAll("code[data-file-link]")) {
                    if (el.isConnected && C.filePathCache.get(el.dataset.fileLink) === true) markFilePath(el, el.dataset.fileLink);
                }
                wrapPlainPaths(root);
            })
            .catch(() => {
                /* 해석에 실패하면 링크 없이 둔다 */
            });
    }

    function buildSpeakerLabel(uuid, fallbackName = "") {
        const bot = T.state.botByUuid(uuid);
        const name = bot?.name || fallbackName || "";
        const face = T.h("span", { class: "msg-speaker-avatar", "aria-hidden": "true" });
        if (bot) T.avatarFace(face, bot);
        else face.textContent = T.initial(name);
        return T.h("div", { class: "msg-speaker" }, [face, T.h("span", { class: "msg-speaker-name", text: name })]);
    }

    function buildVerificationBadge(verification) {
        if (!verification || !["passed", "failed", "error"].includes(verification.status)) return null;
        const passed = verification.status === "passed";
        const error = verification.status === "error";
        const label = t(passed ? "verificationPassed" : error ? "verificationError" : "verificationFailed");
        const mark = T.h("span", { class: "verify-label" }, [T.icon(passed ? "check" : "warn", "icon-sm"), T.h("span", { text: label })]);
        if (passed || error) return T.h("div", { class: `verify ${verification.status}` }, [mark]);
        const details = T.h("details", { class: "verify failed" }, [T.h("summary", { class: "verify-sum" }, [mark])]);
        const issues = (Array.isArray(verification.issues) ? verification.issues : []).filter((issue) => issue?.summary);
        if (issues.length)
            details.append(
                T.h(
                    "ul",
                    { class: "verify-issues" },
                    issues.map((issue) => T.h("li", { text: issue.summary })),
                ),
            );
        return details;
    }

    const MESSAGE_BREAK_RE = /<message_break\s*\/>/gi;

    function splitBubbles(text) {
        return String(text || "")
            .split(MESSAGE_BREAK_RE)
            .map((part) => part.trim())
            .filter(Boolean);
    }

    function buildAssistant(text, opt) {
        const o = opt || {};
        const parts = splitBubbles(text);
        const bubbles = (parts.length ? parts : [""]).map((part, i, list) => {
            const bubble = T.h("div", { class: "bubble" }, part ? [T.md.render(part)] : []);
            if (i === list.length - 1) bubble.classList.add("bubble-end");
            enhanceFileLinks(bubble);
            bubble.querySelectorAll("img").forEach((img) => {
                img.addEventListener("load", () => fitBubbleRadius(bubble));
            });
            return bubble;
        });

        const stack = T.h("div", { class: "msg-stack" }, bubbles);
        if (o.speaker) stack.prepend(buildSpeakerLabel(o.speaker, o.speakerName));
        const atts = buildMessageAttachments(o.attachments);
        if (atts) stack.append(atts);
        const verify = buildVerificationBadge(o.verification);
        if (verify) stack.append(verify);
        C.placeTime(C.msgTimeEl(o.at), stack, bubbles[bubbles.length - 1]);
        return T.h("div", { class: "msg-row assistant" }, [stack]);
    }

    function appendAnswerSummary(card, ask) {
        let text = "";
        if (ask.answer) {
            if (ask.answer.secretSaved === true) {
                text = t("secretSaved");
            } else if (ask.answer.choiceIndex != null && ask.options[ask.answer.choiceIndex] != null) {
                text = ask.options[ask.answer.choiceIndex];
            } else if (ask.answer.text != null) {
                text = ask.answer.text;
            }
        }
        if (text) card.append(T.h("div", { class: "ask-answer", text }));
    }

    function askOptionButtons(ask, onPick) {
        const opts = T.h("div", { class: "ask-opts" });
        ask.options.forEach((label, i) => {
            opts.append(
                T.h("button", {
                    class: `ask-opt${ask.answer && ask.answer.choiceIndex === i ? " selected" : ""}`,
                    text: label,
                    onclick() {
                        onPick({ choiceIndex: i });
                    },
                }),
            );
        });
        return opts;
    }

    function askInputRow(ask, sendText) {
        const secret = Boolean(ask.secret);
        const input = T.h("input", {
            class: `ask-input${secret ? " secret-masked" : ""}`,
            type: "text",
            name: secret ? "secret-value" : null,
            autocomplete: "off",
            autocapitalize: "off",
            autocorrect: "off",
            spellcheck: secret ? "false" : null,
            "data-lpignore": secret ? "true" : null,
            "data-1p-ignore": secret ? "true" : null,
            "data-bwignore": secret ? "true" : null,
            "data-protonpass-ignore": secret ? "true" : null,
            "data-form-type": secret ? "other" : null,
            placeholder: secret ? t("secretAskPlaceholder") : t("askInputPlaceholder"),
            onkeydown(e) {
                e.stopPropagation();
                if (e.key === "Enter") sendText();
            },
        });
        const sendBtn = T.h(
            "button",
            {
                class: "ask-send",
                "data-tip": t("send"),
                "aria-label": t("send"),
                onclick() {
                    sendText();
                },
            },
            [T.icon("send")],
        );
        return { row: T.h("div", { class: "ask-row" }, [input, sendBtn]), input };
    }

    function buildAskCard(original) {
        const overlay = original.askId ? C.askOverlay.get(original.askId) : null;
        const ask = overlay ? { ...original, ...overlay } : original;
        const card = T.h("div", { class: `ask-card${ask.confirm ? " confirm" : ""}`, dataset: { askId: ask.askId, expires: ask.expiresAt || "" } });
        const q = T.h("div", { class: "ask-q" });
        if (ask.secret) {
            q.textContent = ask.question;
        } else {
            q.append(T.md.render(ask.question, { extraClass: "ask-md" }));
            enhanceFileLinks(q);
        }
        card.append(q);

        const done = () => ask.answer != null || ask.resolved || !!ask.error;

        if (!done() && ask.askId) {
            if (ask.options.length) card.append(askOptionButtons(ask, answer));
            if (!ask.confirm) {
                const { row, input } = askInputRow(ask, sendText);
                card.append(row);
                if (ask.secret) card.append(T.h("div", { class: "ask-hint", text: t("secretAskHint") }));
                card._input = input;
            }
        } else {
            card.classList.add("done");
            appendAnswerSummary(card, ask);
        }

        const status = T.h("span", {});
        const time = T.h("span", { class: "ask-time" });
        const foot = T.h("div", { class: "ask-foot" }, [status, time]);
        card.append(foot);
        card._status = status;
        card._foot = foot;
        card._ask = ask;

        async function answer(body) {
            if (done()) return;
            const optimistic = ask.secret ? { text: "••••••••" } : body;
            const liveAsk = state.currentConv()?.live?.asks.find((a) => a.askId === ask.askId);
            if (liveAsk) {
                liveAsk.answer = optimistic;
                liveAsk.resolved = true;
            }
            C.askOverlay.set(ask.askId, { resolved: true, answer: optimistic });
            C.requestSync();
            card.replaceWith(buildAskCard(original));
            try {
                await T.api.answerAsk(ask.askId, body);
            } catch (err) {
                C.askOverlay.delete(ask.askId);
                if (liveAsk) {
                    liveAsk.answer = null;
                    liveAsk.resolved = false;
                }
                C.requestSync();
                document.querySelector(`.ask-card[data-ask-id="${ask.askId}"]`)?.replaceWith(buildAskCard(original));
                const secretKey = {
                    value_too_long: "secretValueTooLong",
                    invalid_value: "secretInvalidValue",
                }[err?.payload?.error || ""];
                T.toast.show("error", secretKey ? t(secretKey) : T.api.errorText(err, t("errorPrefix")));
            }
        }
        function sendText() {
            const raw = card._input?.value || "";
            const v = ask.secret ? raw : raw.trim();
            if (v) answer({ text: v });
        }

        tickAsk(card, ask, status, time);
        return card;
    }

    function tickAsk(card, ask, status, time) {
        let statusText = "";
        let timeText = "";
        let urgent = false;
        if (ask.resolved || ask.answer != null || ask.error) {
            const errorKey = askErrorKey(ask.error);
            statusText = errorKey ? t(errorKey) : "";
        } else if (!ask.askId) {
            statusText = t("askUnanswered");
        } else {
            const exp = Date.parse(card.dataset.expires || "");
            if (!Number.isNaN(exp)) {
                const left = Math.max(0, Math.round((exp - Date.now()) / 1000));
                if (left <= 0) {
                    statusText = t("askExpired");
                    card.classList.add("done", "expired");
                    card.querySelectorAll(".ask-opt,.ask-input,.ask-send").forEach((el) => {
                        el.disabled = true;
                    });
                } else {
                    timeText = t("askTimeLeft", { n: left });
                    urgent = left <= 10;
                }
            }
        }
        status.textContent = statusText;
        time.textContent = timeText;
        time.classList.toggle("urgent", urgent);
        card._foot.classList.toggle("hidden", !statusText && !timeText);
    }

    setInterval(() => {
        const c = state.currentConv();
        const asks = c?.live?.asks;
        if (!asks?.some((a) => !a.resolved && a.answer == null)) return;
        thread.querySelectorAll(".ask-card:not(.done)").forEach((card) => {
            const id = card.dataset.askId;
            const ask = asks.find((a) => a.askId === id) || card._ask;
            if (ask) tickAsk(card, ask, card._status, card.querySelector(".ask-time"));
        });
    }, 1000);

    function buildEmptyState() {
        const bot = T.state.currentChat();
        if (bot?.isGroup) {
            const names = bot.members.map((uuid) => T.state.botByUuid(uuid)?.name).filter(Boolean);
            return T.h("div", { class: "thread-intro" }, [T.h("span", { text: t("groupThreadIntro", { names: names.join(", ") }) })]);
        }
        const name = bot?.name || "tabyBot";
        return T.h("div", { class: "thread-intro" }, [T.h("span", { text: t("botThreadIntro", { name }) })]);
    }

    C.fitBubbleRadius = fitBubbleRadius;
    C.fitBubblesIn = fitBubblesIn;
    C.watchBubble = watchBubble;
    C.buildUserMessage = buildUserMessage;
    C.buildAssistant = buildAssistant;
    C.splitBubbles = splitBubbles;
    C.buildSpeakerLabel = buildSpeakerLabel;
    C.buildAskCard = buildAskCard;
    C.buildEmptyState = buildEmptyState;
    C.enhanceFileLinks = enhanceFileLinks;
})(window.Taby);
