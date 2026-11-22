/* tabyBot 웹 클라이언트: 작업 진행 표시.
   모델이 report_progress로 선언한 단계가 있으면 실제 N/M 진행바와 체크리스트를
   말풍선(.bubble 재질)으로 보여 주고, 없으면 아무것도 띄우지 않는다(●●● 거품이 폴백).
   카드는 갱신 때마다 다시 만들지 않고 재사용한다 — 막대 폭이 CSS 전이로 부드럽게 차오르게. */
((T) => {
    "use strict";

    const FADE_LAYERS = 8;

    function buildFades() {
        // pf-bottom에 flip 클래스를 붙이면 입력창용 .pblur.flip의 inset:-10px이
        // 목록 영역까지 물려들어와 위치가 틀어진다. transform만 우리 규칙(.pf-bottom)으로 둔다.
        const layer = () => T.h("i");
        const top = T.h("div", { class: "pblur pf-top" }, Array.from({ length: FADE_LAYERS }, layer));
        const bottom = T.h("div", { class: "pblur pf-bottom" }, Array.from({ length: FADE_LAYERS }, layer));
        return [top, bottom];
    }

    // 넘치는 만큼만 가장자리 페이드를 보여 준다. 콘텐츠 자체의 마스크도 여기서 토글해서
    // 넘치지 않을 땐 글자가 선명하고, 양끝(제일 위/아래)에선 해당 끝만 선명하게 남는다.
    function updateFades(card) {
        const list = card.querySelector(".progress-steps");
        const top = card.querySelector(".pf-top");
        const bottom = card.querySelector(".pf-bottom");
        if (!list || !top || !bottom) return;
        const over = list.scrollHeight > list.clientHeight + 1;
        const atTop = list.scrollTop <= 2;
        const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 2;
        list.classList.toggle("overflowing", over);
        list.classList.toggle("at-top", !over || atTop);
        list.classList.toggle("at-bottom", !over || atBottom);
        top.style.display = over && !atTop ? "" : "none";
        bottom.style.display = over && !atBottom ? "" : "none";
    }

    function buildCard() {
        const card = T.h("div", { class: "bubble progress-bubble" });
        card.append(
            T.h("div", { class: "progress-head" }, [
                T.h("div", { class: "nt-bar progress-flow" }, [T.h("i")]),
                T.h("span", { class: "progress-count" }),
            ]),
        );
        const viewport = T.h("div", { class: "progress-viewport" });
        viewport.append(T.h("div", { class: "progress-steps" }));
        viewport.append(...buildFades());
        card.append(viewport);
        card.querySelector(".progress-steps").addEventListener("scroll", () => updateFades(card), { passive: true });
        return card;
    }

    function render(el, live) {
        const steps = Array.isArray(live.progress) ? live.progress : [];
        // 단계 선언이 없으면 표시하지 않는다 — 이때는 기존 ●●● 타이핑 거품이 폴백 인디케이터다.
        if (!steps.length) {
            el._pCard = null;
            el.replaceChildren();
            el.classList.add("hidden");
            return;
        }
        const t = (k, p) => T.i18n.t(k, p);

        // 카드를 재사용한다. 새로 만들 때마다 갈아 끼우면 막대 폭 전이가 애니메이션되지 않는다.
        let card = el._pCard && el.contains(el._pCard) ? el._pCard : null;
        if (!card) {
            el.replaceChildren();
            card = buildCard();
            el.append(card);
            el._pCard = card;
            el.classList.remove("hidden");
        }

        const done = steps.filter((s) => s.done).length;
        const pct = Math.round((done / steps.length) * 100);
        card.querySelector(".nt-bar > i").style.width = `${pct}%`;
        card.querySelector(".progress-count").textContent = t("progressCount", { done, total: steps.length });

        const list = card.querySelector(".progress-steps");
        let currentShown = false;
        list.replaceChildren(
            ...steps.map((s) => {
                let cls = "todo";
                let mark;
                if (s.done) {
                    cls = "done";
                    // 세 마커 모두 같은 14px 아이콘 박스로 정렬을 맞춘다(텍스트 글리프 금지).
                    mark = T.icon("check", "prog-mark");
                } else if (!currentShown) {
                    cls = "current";
                    currentShown = true;
                    mark = T.icon("circle-fill", "prog-mark");
                } else {
                    mark = T.icon("circle", "prog-mark");
                }
                return T.h("div", { class: `progress-row ${cls}` }, [mark, T.h("span", { class: "prog-name", text: s.title || "?" })]);
            }),
        );

        // 현재 단계가 보이는 위치로 부드럽게 맞춘다.
        const cur = list.querySelector(".progress-row.current");
        if (cur) {
            const target = cur.offsetTop - list.offsetTop - list.clientHeight / 2 + cur.offsetHeight / 2;
            if (Math.abs(list.scrollTop - target) > 2) list.scrollTo({ top: target, behavior: "smooth" });
        }
        updateFades(card);
    }

    T.progressUI = { render };
})(window.Taby);
