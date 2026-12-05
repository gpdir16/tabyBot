((T) => {
    "use strict";

    const FENCE_OPEN_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;

    const MIN_CPS = 90;
    const CATCHUP_MS = 350;
    const MAX_WORD_STRETCH = 24;
    const FADE_MS = 280;

    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");

    function scanBlocks(text) {
        let fence = null;
        let blockStart = 0;
        let pos = 0;
        const lines = text.split("\n");
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const next = pos + line.length + 1;
            const last = i === lines.length - 1;
            if (fence) {
                const m = FENCE_OPEN_RE.exec(line);
                if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !line.slice(m[0].length).trim() && !last) {
                    fence = null;
                    blockStart = next;
                }
            } else {
                const m = FENCE_OPEN_RE.exec(line);
                if (m) {
                    fence = m[1];
                    blockStart = pos;
                } else if (!line.trim() && !last) {
                    blockStart = next;
                }
            }
            pos = next;
        }
        return { fence, blockStart: Math.min(blockStart, text.length) };
    }

    function dropDanglingLine(block) {
        const nl = block.lastIndexOf("\n");
        const line = block.slice(nl + 1);
        if (/^[ \t]*(?:[-*+]|\d{1,9}[.)]|#{1,6}|>|=+|-{2}|\|)[ \t]*$/.test(line)) return nl === -1 ? "" : block.slice(0, nl);
        return block;
    }

    function completeTable(block) {
        const lines = block.split("\n");
        const head = lines[0];
        if (!/^[ \t]*\|/.test(head)) return block;
        const cells = Math.max(1, head.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").length);
        const delim = `|${" --- |".repeat(cells)}`;
        if (lines.length === 1) return `${/\|[ \t]*$/.test(head) ? head : `${head} |`}\n${delim}`;
        if (/^[ \t]*\|?[ \t:|-]*$/.test(lines[1])) lines[1] = delim;
        return lines.join("\n");
    }

    function completeLinks(block) {
        let s = block.replace(/!\[[^\]\n]*(?:\](?:\([^)\s]*)?)?$/, "");
        s = s.replace(/\[([^\]\n]*)\]\([^)\s]*$/, "[$1](#)");
        s = s.replace(/\[([^\]\n]*)$/, "$1");
        return s;
    }

    const isSpace = (ch) => ch === undefined || /\s/.test(ch);
    const isWord = (ch) => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);

    function markAt(block, i) {
        for (const mark of ["**", "__", "~~"]) if (block.startsWith(mark, i)) return mark;
        return block[i] === "*" || block[i] === "_" ? block[i] : null;
    }

    function applyMark(stack, block, i, mark) {
        const before = block[i - 1];
        const after = block[i + mark.length];
        if (stack.at(-1)?.mark === mark && !isSpace(before)) {
            stack.pop();
            return;
        }
        if (isSpace(after) && after !== undefined) return;
        if (mark[0] === "_" && isWord(before)) return;
        stack.push({ mark, at: i });
    }

    function openMarks(block) {
        const stack = [];
        let i = 0;
        while (i < block.length) {
            if (block[i] === "\\") {
                i += 2;
                continue;
            }
            if (block[i] === "`") {
                let n = 1;
                while (block[i + n] === "`") n++;
                const close = block.indexOf("`".repeat(n), i + n);
                if (close === -1) {
                    stack.push({ mark: "`".repeat(n), at: i });
                    break;
                }
                i = close + n;
                continue;
            }
            const mark = markAt(block, i);
            if (mark) applyMark(stack, block, i, mark);
            i += mark ? mark.length : 1;
        }
        return stack;
    }

    function completeInline(block) {
        const stack = openMarks(block);
        let out = block;
        let closers = "";
        for (let k = stack.length - 1; k >= 0; k--) {
            const { mark, at } = stack[k];
            if (!closers && !out.slice(at + mark.length).trim()) {
                out = out.slice(0, at);
                continue;
            }
            closers += mark;
        }
        return closers ? out.replace(/\s+$/, "") + closers : out;
    }

    function complete(text) {
        const src = String(text || "");
        const { fence, blockStart } = scanBlocks(src);
        if (fence) {
            const tail = src.slice(blockStart);
            const body = tail.includes("\n") ? src : `${src.slice(0, blockStart)}${fence}`;
            return `${body}${body.endsWith("\n") ? "" : "\n"}${fence}`;
        }
        let block = src.slice(blockStart);
        block = dropDanglingLine(block);
        block = completeTable(block);
        block = completeLinks(block);
        block = completeInline(block);
        return src.slice(0, blockStart) + block;
    }

    function applyFade(root, base, reveals, now) {
        const active = reveals.filter((r) => now - r.at < FADE_MS);
        if (!active.length || reduceMotion?.matches) return;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const nodes = [];
        for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
        let offset = base;
        for (const node of nodes) {
            const s = node.nodeValue;
            const start = offset;
            const end = start + s.length;
            offset = end;
            const hits = active.filter((r) => r.to > start && r.from < end);
            if (!hits.length) continue;
            const frag = document.createDocumentFragment();
            let cur = start;
            for (const r of hits) {
                const a = Math.max(r.from, cur);
                const b = Math.min(r.to, end);
                if (a >= b) continue;
                if (a > cur) frag.append(s.slice(cur - start, a - start));
                const span = document.createElement("span");
                span.className = "stream-in";
                span.style.animationDelay = `-${Math.round(now - r.at)}ms`;
                span.textContent = s.slice(a - start, b - start);
                frag.append(span);
                cur = b;
            }
            if (cur < end) frag.append(s.slice(cur - start));
            node.replaceWith(frag);
        }
    }

    function create(host, { shown = 0, onRender, onProgress } = {}) {
        const stableEl = document.createElement("div");
        const tailEl = document.createElement("div");
        host.replaceChildren(stableEl, tailEl);
        let target = "";
        let visible = shown;
        let stableSrc = null;
        let stableLen = 0;
        let lastTotal = -1;
        let reveals = [];
        let raf = 0;
        let lastTick = 0;

        function reset() {
            visible = 0;
            stableSrc = null;
            stableLen = 0;
            lastTotal = -1;
            reveals = [];
            stableEl.replaceChildren();
            tailEl.replaceChildren();
        }

        function draw(now) {
            const src = target.slice(0, visible);
            const cut = scanBlocks(src).blockStart;
            const stable = src.slice(0, cut);
            if (stable !== stableSrc) {
                stableSrc = stable;
                const el = stable.trim() ? T.md.render(stable, { highlight: false }) : document.createElement("div");
                applyFade(el, 0, reveals, now);
                stableEl.replaceChildren(el);
                stableLen = el.textContent.length;
            }
            const tail = src.slice(cut);
            const el = tail.trim() ? T.md.render(complete(tail), { highlight: false }) : document.createElement("div");
            const total = stableLen + el.textContent.length;
            if (lastTotal >= 0 && total > lastTotal) reveals.push({ from: lastTotal, to: total, at: now });
            if (total !== lastTotal) lastTotal = total;
            reveals = reveals.filter((r) => now - r.at < FADE_MS);
            applyFade(el, stableLen, reveals, now);
            tailEl.replaceChildren(el);
            onRender?.();
        }

        function tick(now) {
            raf = 0;
            if (!host.isConnected) return;
            const dt = lastTick ? Math.min(now - lastTick, 100) : 16;
            lastTick = now;
            const backlog = target.length - visible;
            if (backlog > 0) {
                const budget = Math.max((MIN_CPS * dt) / 1000, (backlog * dt) / CATCHUP_MS);
                let next = Math.min(target.length, visible + Math.max(1, Math.ceil(budget)));
                const limit = Math.min(target.length, next + MAX_WORD_STRETCH);
                while (next < limit && !/\s/.test(target[next])) next++;
                visible = next;
                onProgress?.(visible);
                draw(now);
            }
            if (visible < target.length) raf = requestAnimationFrame(tick);
            else lastTick = 0;
        }

        function update(text) {
            const next = String(text || "");
            if (!next.startsWith(target.slice(0, visible))) {
                reset();
                onProgress?.(0);
            }
            const first = !target && visible > 0;
            target = next;
            if (visible > target.length) visible = target.length;
            if (first) draw(performance.now());
            if (!raf && visible < target.length) raf = requestAnimationFrame(tick);
            if (!target) {
                stableEl.replaceChildren();
                tailEl.replaceChildren();
                stableSrc = null;
                lastTotal = -1;
            }
        }

        return {
            update,
            get text() {
                return target.slice(0, visible);
            },
        };
    }

    T.mdStream = { create };
})(window.Taby);
