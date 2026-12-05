const WORD_CHAR = 24;
const SPACE_CHAR = 12;
const PUNCT_CHAR = 70;
const WIDE_CHAR = 80;
const ASTRAL_CHAR = 100;
const SCALE = 100;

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
            const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
            if (next >= 0xdc00 && next <= 0xdfff) i++;
        } else {
            n += WIDE_CHAR;
        }
    }
    return Math.ceil(n / SCALE);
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
