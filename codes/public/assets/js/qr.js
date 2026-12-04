/* tabyBot 웹 클라이언트: QR 코드 생성(바이트 모드, 오류 정정 M, 버전 1~10).
   인증 앱 등록 주소처럼 짧은 UTF-8 문자열만 다룬다. 외부 라이브러리 없이 그린다. */
((T) => {
    "use strict";

    // [오류 정정 코드워드 수, [[블록 수, 블록 전체 코드워드 수], ...]]
    const BLOCKS_M = {
        1: [10, [[1, 26]]],
        2: [16, [[1, 44]]],
        3: [26, [[1, 70]]],
        4: [18, [[2, 50]]],
        5: [24, [[2, 67]]],
        6: [16, [[4, 43]]],
        7: [18, [[4, 49]]],
        8: [
            22,
            [
                [2, 60],
                [2, 61],
            ],
        ],
        9: [
            22,
            [
                [3, 58],
                [2, 59],
            ],
        ],
        10: [
            26,
            [
                [4, 69],
                [1, 70],
            ],
        ],
    };

    const ALIGN = {
        1: [],
        2: [6, 18],
        3: [6, 22],
        4: [6, 26],
        5: [6, 30],
        6: [6, 34],
        7: [6, 22, 38],
        8: [6, 24, 42],
        9: [6, 26, 46],
        10: [6, 28, 50],
    };

    // GF(256) 지수, 로그 표(다항식 0x11d).
    const EXP = new Array(512);
    const LOG = new Array(256);
    (() => {
        let x = 1;
        for (let i = 0; i < 255; i++) {
            EXP[i] = x;
            LOG[x] = i;
            x <<= 1;
            if (x & 0x100) x ^= 0x11d;
        }
        for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
    })();

    const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

    function generatorPoly(degree) {
        let poly = [1];
        for (let i = 0; i < degree; i++) {
            const next = new Array(poly.length + 1).fill(0);
            for (let j = 0; j < poly.length; j++) {
                next[j] ^= poly[j];
                next[j + 1] ^= mul(poly[j], EXP[i]);
            }
            poly = next;
        }
        return poly;
    }

    function rsRemainder(data, degree) {
        const gen = generatorPoly(degree);
        const rem = new Array(degree).fill(0);
        for (const byte of data) {
            const factor = byte ^ rem.shift();
            rem.push(0);
            for (let i = 0; i < degree; i++) rem[i] ^= mul(gen[i + 1], factor);
        }
        return rem;
    }

    function pushBits(bits, value, length) {
        for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
    }

    function dataCapacity(version) {
        const [ecLen, groups] = BLOCKS_M[version];
        let total = 0;
        for (const [count, size] of groups) total += count * (size - ecLen);
        return total;
    }

    function chooseVersion(length) {
        for (let v = 1; v <= 10; v++) {
            const lenBits = v <= 9 ? 8 : 16;
            const need = 4 + lenBits + length * 8;
            if (need <= dataCapacity(v) * 8) return v;
        }
        return 0;
    }

    function makeCodewords(version, bytes) {
        const capacity = dataCapacity(version);
        const bits = [];
        pushBits(bits, 0b0100, 4); // 바이트 모드
        pushBits(bits, bytes.length, version <= 9 ? 8 : 16);
        for (const byte of bytes) pushBits(bits, byte, 8);
        const total = capacity * 8;
        // 종료자 + 바이트 경계 정렬
        bits.push(...new Array(Math.min(4, total - bits.length)).fill(0));
        while (bits.length % 8) bits.push(0);
        const data = [];
        for (let i = 0; i < bits.length; i += 8) {
            let byte = 0;
            for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
            data.push(byte);
        }
        for (let pad = 0; data.length < capacity; pad++) data.push(pad % 2 === 0 ? 0xec : 0x11);

        const [ecLen, groups] = BLOCKS_M[version];
        const blocks = [];
        let offset = 0;
        for (const [count, size] of groups) {
            const dataLen = size - ecLen;
            for (let i = 0; i < count; i++) {
                const chunk = data.slice(offset, offset + dataLen);
                offset += dataLen;
                blocks.push({ data: chunk, ec: rsRemainder(chunk, ecLen) });
            }
        }
        // 데이터와 오류 정정 코드워드를 블록 단위로 번갈아 놓는다.
        const out = [];
        const maxData = Math.max(...blocks.map((b) => b.data.length));
        for (let i = 0; i < maxData; i++) {
            for (const b of blocks) if (i < b.data.length) out.push(b.data[i]);
        }
        for (let i = 0; i < ecLen; i++) {
            for (const b of blocks) out.push(b.ec[i]);
        }
        return out;
    }

    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: QR 행렬의 기능 패턴 배치를 한 곳에서 그린다
    function makeMatrix(version, codewords) {
        const size = version * 4 + 17;
        const modules = Array.from({ length: size }, () => new Array(size).fill(false));
        const fn = Array.from({ length: size }, () => new Array(size).fill(false));

        const setFn = (x, y, dark) => {
            if (x < 0 || y < 0 || x >= size || y >= size) return;
            modules[y][x] = Boolean(dark);
            fn[y][x] = true;
        };

        // 타이밍 패턴
        for (let i = 0; i < size; i++) {
            setFn(6, i, i % 2 === 0);
            setFn(i, 6, i % 2 === 0);
        }

        // 파인더 패턴(중심 좌표) + 분리자
        const finder = (cx, cy) => {
            for (let dy = -4; dy <= 4; dy++) {
                for (let dx = -4; dx <= 4; dx++) {
                    const dist = Math.max(Math.abs(dx), Math.abs(dy));
                    setFn(cx + dx, cy + dy, dist !== 2 && dist !== 4);
                }
            }
        };
        finder(3, 3);
        finder(size - 4, 3);
        finder(3, size - 4);

        // 얼라인먼트 패턴(중심 좌표)
        const align = ALIGN[version];
        const alignAt = (cx, cy) => {
            for (let dy = -2; dy <= 2; dy++) {
                for (let dx = -2; dx <= 2; dx++) setFn(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
            }
        };
        for (let i = 0; i < align.length; i++) {
            for (let j = 0; j < align.length; j++) {
                const corner = (i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0);
                if (!corner) alignAt(align[i], align[j]);
            }
        }

        // 포맷 정보 자리(값은 마스크를 고른 뒤 채운다)와 다크 모듈
        for (let i = 0; i <= 8; i++) {
            if (i !== 6) {
                setFn(8, i, false);
                setFn(i, 8, false);
            }
        }
        for (let i = 0; i < 8; i++) {
            setFn(size - 1 - i, 8, false);
            setFn(8, size - 1 - i, false);
        }
        setFn(8, size - 8, true);

        // 버전 정보(v7 이상)
        if (version >= 7) {
            let rem = version;
            for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
            const bits = (version << 12) | rem;
            for (let i = 0; i < 18; i++) {
                const bit = (bits >>> i) & 1;
                const a = size - 11 + (i % 3);
                const b = Math.floor(i / 3);
                setFn(a, b, bit);
                setFn(b, a, bit);
            }
        }

        // 데이터 배치(오른쪽 아래에서 위로 지그재그, 6번 열은 건너뜀)
        let bitIndex = 0;
        for (let right = size - 1; right >= 1; right -= 2) {
            if (right === 6) right = 5;
            for (let vert = 0; vert < size; vert++) {
                for (let j = 0; j < 2; j++) {
                    const x = right - j;
                    const upward = ((right + 1) & 2) === 0;
                    const y = upward ? size - 1 - vert : vert;
                    if (fn[y][x]) continue;
                    const bit = bitIndex < codewords.length * 8 ? (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1 : 0;
                    modules[y][x] = Boolean(bit);
                    bitIndex++;
                }
            }
        }

        // 마스크를 골라 적용한다.
        let best = 0;
        let bestScore = Number.POSITIVE_INFINITY;
        for (let mask = 0; mask < 8; mask++) {
            applyMask(modules, fn, size, mask);
            drawFormat(modules, size, mask);
            const score = penalty(modules, size);
            if (score < bestScore) {
                bestScore = score;
                best = mask;
            }
            applyMask(modules, fn, size, mask); // XOR이라 같은 마스크로 되돌린다
        }
        applyMask(modules, fn, size, best);
        drawFormat(modules, size, best);
        return modules;
    }

    function applyMask(modules, fn, size, mask) {
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                if (fn[y][x]) continue;
                if (maskBit(mask, x, y)) modules[y][x] = !modules[y][x];
            }
        }
    }

    function maskBit(mask, x, y) {
        switch (mask) {
            case 0:
                return (x + y) % 2 === 0;
            case 1:
                return y % 2 === 0;
            case 2:
                return x % 3 === 0;
            case 3:
                return (x + y) % 3 === 0;
            case 4:
                return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
            case 5:
                return ((x * y) % 2) + ((x * y) % 3) === 0;
            case 6:
                return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
            default:
                return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
        }
    }

    function drawFormat(modules, size, mask) {
        // 오류 정정 M(00) + 마스크(3비트) + BCH(10비트), 0x5412와 XOR.
        const data = mask;
        let rem = data;
        for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
        const bits = ((data << 10) | rem) ^ 0x5412;
        const bit = (i) => ((bits >>> i) & 1) === 1;

        for (let i = 0; i <= 5; i++) modules[i][8] = bit(i);
        modules[7][8] = bit(6);
        modules[8][8] = bit(7);
        modules[8][7] = bit(8);
        for (let i = 9; i < 15; i++) modules[8][14 - i] = bit(i);
        for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = bit(i);
        for (let i = 8; i < 15; i++) modules[size - 15 + i][8] = bit(i);
        modules[size - 8][8] = true;
    }

    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: QR 페널티 규칙 4개를 순서대로 계산한다
    function penalty(modules, size) {
        let score = 0;
        const at = (y, x) => modules[y][x];

        // 규칙 1: 같은 색 5개 이상 연속
        for (let y = 0; y < size; y++) {
            let run = 1;
            for (let x = 1; x < size; x++) {
                if (at(y, x) === at(y, x - 1)) {
                    run++;
                    if (run === 5) score += 3;
                    else if (run > 5) score += 1;
                } else run = 1;
            }
        }
        for (let x = 0; x < size; x++) {
            let run = 1;
            for (let y = 1; y < size; y++) {
                if (at(y, x) === at(y - 1, x)) {
                    run++;
                    if (run === 5) score += 3;
                    else if (run > 5) score += 1;
                } else run = 1;
            }
        }

        // 규칙 2: 2×2 같은 색
        for (let y = 0; y < size - 1; y++) {
            for (let x = 0; x < size - 1; x++) {
                const c = at(y, x);
                if (c === at(y, x + 1) && c === at(y + 1, x) && c === at(y + 1, x + 1)) score += 3;
            }
        }

        // 규칙 3: 파인더 모양과 닮은 1:1:3:1:1 패턴(양옆 4칸 흰색)
        const A = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
        const B = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
        const hits = (get) => {
            for (let i = 0; i <= size - 11; i++) {
                let matchA = true;
                let matchB = true;
                for (let j = 0; j < 11; j++) {
                    const v = get(i + j) ? 1 : 0;
                    if (v !== A[j]) matchA = false;
                    if (v !== B[j]) matchB = false;
                }
                if (matchA) score += 40;
                if (matchB) score += 40;
            }
        };
        for (let y = 0; y < size; y++) hits((x) => modules[y][x]);
        for (let x = 0; x < size; x++) hits((y) => modules[y][x]);

        // 규칙 4: 검은 모듈 비율
        let dark = 0;
        for (const row of modules) for (const cell of row) if (cell) dark++;
        const percent = (dark * 100) / (size * size);
        score += Math.floor(Math.abs(percent - 50) / 5) * 10;
        return score;
    }

    function encode(text) {
        const bytes = Array.from(new TextEncoder().encode(String(text)));
        const version = chooseVersion(bytes.length);
        if (!version) throw new Error("qr_too_long");
        return makeMatrix(version, makeCodewords(version, bytes));
    }

    // 화면에 그릴 SVG. 여백(quiet zone)은 4모듈이 표준이다.
    function svg(text, { margin = 4, label = "QR code" } = {}) {
        const matrix = encode(text);
        const size = matrix.length;
        const span = size + margin * 2;
        let path = "";
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                if (matrix[y][x]) path += `M${x + margin} ${y + margin}h1v1h-1z`;
            }
        }
        const NS = "http://www.w3.org/2000/svg";
        const el = document.createElementNS(NS, "svg");
        el.setAttribute("class", "qr-svg");
        el.setAttribute("viewBox", `0 0 ${span} ${span}`);
        el.setAttribute("role", "img");
        el.setAttribute("aria-label", label);
        el.setAttribute("shape-rendering", "crispEdges");
        const bg = document.createElementNS(NS, "rect");
        bg.setAttribute("width", String(span));
        bg.setAttribute("height", String(span));
        bg.setAttribute("fill", "#fff");
        const fg = document.createElementNS(NS, "path");
        fg.setAttribute("d", path);
        fg.setAttribute("fill", "#000");
        el.append(bg, fg);
        return el;
    }

    T.qr = { encode, svg };
})(window.Taby);
