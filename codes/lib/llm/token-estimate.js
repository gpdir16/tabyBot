const WORD_CHAR = 0.24; // 영문자와 숫자는 4~5글자가 토큰 하나
const SPACE_CHAR = 0.12;
const PUNCT_CHAR = 0.7;
const WIDE_CHAR = 0.8; // 한글, 한자, 가나 등 ASCII 밖 글자
const ASTRAL_CHAR = 1; // 이모지 등 서로게이트 쌍(두 코드 유닛)

export function estimateTextTokens(text) {
    if (!text) return 0;
    let n = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c < 128) {
            if ((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122)) n += WORD_CHAR;
            else if (c === 32 || c === 10 || c === 9 || c === 13) n += SPACE_CHAR;
            else n += PUNCT_CHAR;
        } else if (c >= 0xd800 && c <= 0xdbff) {
            n += ASTRAL_CHAR;
            i++;
        } else {
            n += WIDE_CHAR;
        }
    }
    return Math.ceil(n);
}

const MIN_LEARN_TOKENS = 20_000;
const tokenScales = new Map();

export function learnTokenScale(model, estimated, actual) {
    if (!model || !(estimated >= MIN_LEARN_TOKENS) || !(actual > 0)) return;
    const ratio = Math.min(3, Math.max(0.5, actual / estimated));
    const prev = tokenScales.get(model);
    tokenScales.set(model, prev ? prev * 0.7 + ratio * 0.3 : ratio);
}

export function tokenScale(model) {
    return tokenScales.get(model) ?? 1;
}
