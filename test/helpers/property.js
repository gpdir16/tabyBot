// 시드 고정 난수 + 축소(shrink)를 지원하는 미니 속성 테스트 도구.
// 외부 의존성을 늘리지 않으려고 직접 구현했다. 실패하면 시드와 축소된 반례를 함께 던진다.

export function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function pickIndex(rng, length) {
    return Math.floor(rng() * length);
}

export function constGen(value) {
    return { gen: () => value, shrink: () => [] };
}

export function intGen(min, max) {
    return {
        gen: (rng) => min + pickIndex(rng, max - min + 1),
        shrink: (value) => {
            const out = [];
            if (value > 0) out.push(0);
            if (min <= 0 && min < value) out.push(min);
            if (value > min) out.push(min);
            const half = Math.trunc(value / 2);
            if (half !== value && half >= min && half <= max) out.push(half);
            if (value - 1 >= min) out.push(value - 1);
            if (value + 1 <= max) out.push(value + 1);
            return [...new Set(out)].filter((v) => v >= min && v <= max && v !== value);
        },
    };
}

export const BOOLEAN_GEN = {
    gen: (rng) => rng() < 0.5,
    shrink: (value) => (value ? [] : []),
};

export function textGen({ maxLen = 40, alphabet = null } = {}) {
    const defaultAlphabet = ["a", "b", "Z", "0", " ", "\n", "\t", "가", "나", "漢", "😀", "⟨", "|", ">", "-", "/", "*", "@", ".", ","];
    const chars = alphabet || defaultAlphabet;
    return {
        gen: (rng) => {
            const len = pickIndex(rng, maxLen + 1);
            let out = "";
            for (let i = 0; i < len; i++) out += chars[pickIndex(rng, chars.length)];
            return out;
        },
        shrink: (value) => {
            const out = [];
            if (value.length > 1) out.push(value.slice(0, Math.trunc(value.length / 2)));
            if (value.length > 1) out.push(value.slice(Math.trunc(value.length / 2)));
            if (value.length > 0) out.push(value.slice(0, -1));
            if (value.length > 0) out.push(value.slice(1));
            if (value.length > 0) out.push("");
            return [...new Set(out)].filter((v) => v !== value && v.length <= maxLen);
        },
    };
}

export function arrayGen(elemGen, { maxLen = 6 } = {}) {
    return {
        gen: (rng) => {
            const len = pickIndex(rng, maxLen + 1);
            const out = [];
            for (let i = 0; i < len; i++) out.push(elemGen.gen(rng));
            return out;
        },
        shrink: (value) => {
            const out = [];
            if (value.length > 1) out.push(value.slice(0, Math.trunc(value.length / 2)));
            if (value.length > 1) out.push(value.slice(Math.trunc(value.length / 2)));
            if (value.length > 0) out.push(value.slice(1));
            if (value.length > 0) out.push([]);
            for (let i = 0; i < value.length; i++) {
                for (const smaller of elemGen.shrink(value[i])) {
                    const copy = value.slice();
                    copy[i] = smaller;
                    out.push(copy);
                }
            }
            return out;
        },
    };
}

export function oneOfGen(...gens) {
    return {
        gen: (rng) => gens[pickIndex(rng, gens.length)].gen(rng),
        shrink: (value) => gens.flatMap((g) => g.shrink(value)).slice(0, 12),
    };
}

// 필드별로 축소하는 레코드 생성기. spec은 { 필드이름: 생성기 } 형태다.
export function recordGen(spec) {
    const keys = Object.keys(spec);
    return {
        gen: (rng) => {
            const out = {};
            for (const key of keys) out[key] = spec[key].gen(rng);
            return out;
        },
        shrink: (value) => {
            const out = [];
            for (const key of keys) {
                for (const smaller of spec[key].shrink(value[key])) {
                    out.push({ ...value, [key]: smaller });
                }
            }
            return out.slice(0, 20);
        },
    };
}

function describeValue(value) {
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}

/**
 * gen으로 표본을 만들면서 predicate를 검사한다. predicate가 false를 돌려주거나 예외를 던지면 실패다.
 * 실패하면 greedy 축소로 작은 반례를 찾고, 시드와 함께 Error를 던진다.
 */
export function forAll(gen, predicate, { runs = 200, seed = 1, label = "property" } = {}) {
    for (let i = 0; i < runs; i++) {
        const rng = mulberry32(seed + i * 7919);
        const sample = gen.gen(rng);
        const failure = check(predicate, sample);
        if (!failure) continue;

        let minimal = sample;
        let minimalFailure = failure;
        let improved = true;
        for (let round = 0; round < 200 && improved; round++) {
            improved = false;
            for (const candidate of gen.shrink(minimal)) {
                const candidateFailure = check(predicate, candidate);
                if (!candidateFailure) continue;
                minimal = candidate;
                minimalFailure = candidateFailure;
                improved = true;
                break;
            }
        }

        const detail = minimalFailure instanceof Error ? minimalFailure.message : `predicate returned ${describeValue(minimalFailure)}`;
        throw new Error(
            `${label} 실패 (seed=${seed}, run=${i})\n  반례: ${describeValue(minimal)}\n  원인: ${detail}\n  원래 표본: ${describeValue(sample)}`,
        );
    }
}

function check(predicate, sample) {
    try {
        const result = predicate(sample);
        return result === false ? "false" : null;
    } catch (error) {
        return error instanceof Error ? error : new Error(String(error));
    }
}
