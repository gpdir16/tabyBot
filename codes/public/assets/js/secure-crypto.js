((root) => {
    "use strict";

    const NONCE_BYTES = 24;
    const TAG_BYTES = 16;
    const BLOCK_BYTES = 64;

    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    function utf8Encode(text) {
        return encoder.encode(String(text));
    }

    function utf8Decode(bytes) {
        return decoder.decode(bytes);
    }

    function concat(...parts) {
        let total = 0;
        for (const part of parts) total += part.length;
        const out = new Uint8Array(total);
        let offset = 0;
        for (const part of parts) {
            out.set(part, offset);
            offset += part.length;
        }
        return out;
    }

    function randomBytes(length) {
        const out = new Uint8Array(length);
        if (!root.crypto?.getRandomValues) throw new Error("secure random source unavailable");
        for (let offset = 0; offset < length; offset += 0x10000) {
            root.crypto.getRandomValues(out.subarray(offset, Math.min(length, offset + 0x10000)));
        }
        return out;
    }

    function b64urlEncode(bytes) {
        if (typeof bytes.toBase64 === "function") {
            return bytes.toBase64({ alphabet: "base64url", omitPadding: true });
        }
        let binary = "";
        for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + 0x8000)));
        }
        return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }

    function b64urlDecode(text) {
        const value = String(text || "");
        if (typeof Uint8Array.fromBase64 === "function") {
            return Uint8Array.fromBase64(value, { alphabet: "base64url" });
        }
        const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
        const binary = atob(padded);
        const out = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
        return out;
    }

    function readU32BE(bytes, offset) {
        return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
    }

    function writeU32BE(bytes, offset, value) {
        bytes[offset] = (value >>> 24) & 0xff;
        bytes[offset + 1] = (value >>> 16) & 0xff;
        bytes[offset + 2] = (value >>> 8) & 0xff;
        bytes[offset + 3] = value & 0xff;
    }

    function readU32LE(bytes, offset) {
        return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
    }

    function writeU32LE(bytes, offset, value) {
        bytes[offset] = value & 0xff;
        bytes[offset + 1] = (value >>> 8) & 0xff;
        bytes[offset + 2] = (value >>> 16) & 0xff;
        bytes[offset + 3] = (value >>> 24) & 0xff;
    }

    function rotr(value, bits) {
        return (value >>> bits) | (value << (32 - bits));
    }

    function rotl(value, bits) {
        return (value << bits) | (value >>> (32 - bits));
    }

    const SHA256_K = new Uint32Array([
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be,
        0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa,
        0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85,
        0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
        0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
        0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ]);

    const SHA256_INIT = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);

    function sha256Compress(state, block, offset, schedule) {
        const w = schedule;
        for (let i = 0; i < 16; i += 1) w[i] = readU32BE(block, offset + i * 4);
        for (let i = 16; i < 64; i += 1) {
            const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
            const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let a = state[0];
        let b = state[1];
        let c = state[2];
        let d = state[3];
        let e = state[4];
        let f = state[5];
        let g = state[6];
        let h = state[7];
        for (let i = 0; i < 64; i += 1) {
            const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            const ch = (e & f) ^ (~e & g);
            const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
            const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (s0 + maj) >>> 0;
            h = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }
        state[0] = (state[0] + a) >>> 0;
        state[1] = (state[1] + b) >>> 0;
        state[2] = (state[2] + c) >>> 0;
        state[3] = (state[3] + d) >>> 0;
        state[4] = (state[4] + e) >>> 0;
        state[5] = (state[5] + f) >>> 0;
        state[6] = (state[6] + g) >>> 0;
        state[7] = (state[7] + h) >>> 0;
    }

    function sha256(bytes) {
        const state = new Uint32Array(SHA256_INIT);
        const schedule = new Uint32Array(64);
        let offset = 0;
        while (offset + BLOCK_BYTES <= bytes.length) {
            sha256Compress(state, bytes, offset, schedule);
            offset += BLOCK_BYTES;
        }
        const rest = bytes.subarray(offset);
        const tail = new Uint8Array(BLOCK_BYTES + BLOCK_BYTES);
        tail.set(rest);
        tail[rest.length] = 0x80;
        const total = rest.length + 1 + 8 <= BLOCK_BYTES ? BLOCK_BYTES : BLOCK_BYTES * 2;
        const bits = BigInt(bytes.length) * 8n;
        writeU32BE(tail, total - 8, Number((bits >> 32n) & 0xffffffffn));
        writeU32BE(tail, total - 4, Number(bits & 0xffffffffn));
        sha256Compress(state, tail, 0, schedule);
        if (total > BLOCK_BYTES) sha256Compress(state, tail, BLOCK_BYTES, schedule);
        const out = new Uint8Array(32);
        for (let i = 0; i < 8; i += 1) writeU32BE(out, i * 4, state[i]);
        return out;
    }

    function stateBytes(state) {
        const out = new Uint8Array(32);
        for (let i = 0; i < 8; i += 1) writeU32BE(out, i * 4, state[i]);
        return out;
    }

    function hmacBase(key) {
        const k = key.length > BLOCK_BYTES ? sha256(key) : key;
        const ipad = new Uint8Array(BLOCK_BYTES);
        const opad = new Uint8Array(BLOCK_BYTES);
        ipad.set(k);
        opad.set(k);
        for (let i = 0; i < BLOCK_BYTES; i += 1) {
            ipad[i] ^= 0x36;
            opad[i] ^= 0x5c;
        }
        const schedule = new Uint32Array(64);
        const inner = new Uint32Array(SHA256_INIT);
        const outer = new Uint32Array(SHA256_INIT);
        sha256Compress(inner, ipad, 0, schedule);
        sha256Compress(outer, opad, 0, schedule);
        return { inner, outer };
    }

    function hmacFinish(base, message) {
        const schedule = new Uint32Array(64);
        let state = new Uint32Array(base.inner);
        let offset = 0;
        while (offset + BLOCK_BYTES <= message.length) {
            sha256Compress(state, message, offset, schedule);
            offset += BLOCK_BYTES;
        }
        const rest = message.subarray(offset);
        const innerTail = new Uint8Array(BLOCK_BYTES * 2);
        innerTail.set(rest);
        innerTail[rest.length] = 0x80;
        const innerTotal = rest.length + 1 + 8 <= BLOCK_BYTES ? BLOCK_BYTES : BLOCK_BYTES * 2;
        const innerBits = BigInt(BLOCK_BYTES + message.length) * 8n;
        writeU32BE(innerTail, innerTotal - 8, Number((innerBits >> 32n) & 0xffffffffn));
        writeU32BE(innerTail, innerTotal - 4, Number(innerBits & 0xffffffffn));
        sha256Compress(state, innerTail, 0, schedule);
        if (innerTotal > BLOCK_BYTES) sha256Compress(state, innerTail, BLOCK_BYTES, schedule);
        const innerDigest = stateBytes(state);

        state = new Uint32Array(base.outer);
        const outerTail = new Uint8Array(BLOCK_BYTES * 2);
        outerTail.set(innerDigest);
        outerTail[32] = 0x80;
        const outerBits = BigInt(BLOCK_BYTES + 32) * 8n;
        writeU32BE(outerTail, 56, Number((outerBits >> 32n) & 0xffffffffn));
        writeU32BE(outerTail, 60, Number(outerBits & 0xffffffffn));
        sha256Compress(state, outerTail, 0, schedule);
        return stateBytes(state);
    }

    function hmacSha256(key, message) {
        const base = hmacBase(key);
        return hmacFinish(base, message);
    }

    function pbkdf2Sha256(password, salt, iterations, dkLen = 32) {
        const base = hmacBase(password);
        const blocks = Math.ceil(dkLen / 32);
        const out = new Uint8Array(blocks * 32);
        const schedule = new Uint32Array(64);
        for (let blockIndex = 1; blockIndex <= blocks; blockIndex += 1) {
            const counter = new Uint8Array(4);
            writeU32BE(counter, 0, blockIndex);
            let u = hmacFinish(base, concat(salt, counter));
            const t = new Uint8Array(u);
            for (let iter = 1; iter < iterations; iter += 1) {
                const innerBlock = new Uint8Array(BLOCK_BYTES);
                innerBlock.set(u);
                innerBlock[32] = 0x80;
                writeU32BE(innerBlock, 60, 768);
                const inner = new Uint32Array(base.inner);
                sha256Compress(inner, innerBlock, 0, schedule);
                const digest = stateBytes(inner);
                const outerBlock = new Uint8Array(BLOCK_BYTES);
                outerBlock.set(digest);
                outerBlock[32] = 0x80;
                writeU32BE(outerBlock, 60, 768);
                const outer = new Uint32Array(base.outer);
                sha256Compress(outer, outerBlock, 0, schedule);
                u = stateBytes(outer);
                for (let i = 0; i < 32; i += 1) t[i] ^= u[i];
            }
            out.set(t, (blockIndex - 1) * 32);
        }
        return out.slice(0, dkLen);
    }

    async function deriveKey(password, salt, iterations) {
        const pwBytes = typeof password === "string" ? utf8Encode(password) : password;
        const saltBytes = typeof salt === "string" ? b64urlDecode(salt) : salt;
        const subtle = root.crypto?.subtle;
        if (subtle) {
            const baseKey = await subtle.importKey("raw", pwBytes, "PBKDF2", false, ["deriveBits"]);
            const bits = await subtle.deriveBits(
                { name: "PBKDF2", hash: "SHA-256", salt: saltBytes, iterations: Number(iterations) || 1 },
                baseKey,
                256,
            );
            return new Uint8Array(bits);
        }
        return pbkdf2Sha256(pwBytes, saltBytes, Number(iterations) || 1, 32);
    }

    function chachaQuarterRound(s, a, b, c, d) {
        s[a] = (s[a] + s[b]) >>> 0;
        s[d] = rotl(s[d] ^ s[a], 16) >>> 0;
        s[c] = (s[c] + s[d]) >>> 0;
        s[b] = rotl(s[b] ^ s[c], 12) >>> 0;
        s[a] = (s[a] + s[b]) >>> 0;
        s[d] = rotl(s[d] ^ s[a], 8) >>> 0;
        s[c] = (s[c] + s[d]) >>> 0;
        s[b] = rotl(s[b] ^ s[c], 7) >>> 0;
    }

    function chachaRounds(state) {
        for (let i = 0; i < 10; i += 1) {
            chachaQuarterRound(state, 0, 4, 8, 12);
            chachaQuarterRound(state, 1, 5, 9, 13);
            chachaQuarterRound(state, 2, 6, 10, 14);
            chachaQuarterRound(state, 3, 7, 11, 15);
            chachaQuarterRound(state, 0, 5, 10, 15);
            chachaQuarterRound(state, 1, 6, 11, 12);
            chachaQuarterRound(state, 2, 7, 8, 13);
            chachaQuarterRound(state, 3, 4, 9, 14);
        }
    }

    function chachaState(key, counter, nonce12) {
        const state = new Uint32Array(16);
        state[0] = 0x61707865;
        state[1] = 0x3320646e;
        state[2] = 0x79622d32;
        state[3] = 0x6b206574;
        for (let i = 0; i < 8; i += 1) state[4 + i] = readU32LE(key, i * 4);
        state[12] = counter >>> 0;
        for (let i = 0; i < 3; i += 1) state[13 + i] = readU32LE(nonce12, i * 4);
        return state;
    }

    function hchacha20(key, nonce16) {
        const state = new Uint32Array(16);
        state[0] = 0x61707865;
        state[1] = 0x3320646e;
        state[2] = 0x79622d32;
        state[3] = 0x6b206574;
        for (let i = 0; i < 8; i += 1) state[4 + i] = readU32LE(key, i * 4);
        for (let i = 0; i < 4; i += 1) state[12 + i] = readU32LE(nonce16, i * 4);
        chachaRounds(state);
        const out = new Uint8Array(32);
        for (let i = 0; i < 4; i += 1) writeU32LE(out, i * 4, state[i]);
        for (let i = 0; i < 4; i += 1) writeU32LE(out, 16 + i * 4, state[12 + i]);
        return out;
    }

    function chacha20Block(key, counter, nonce12) {
        const initial = chachaState(key, counter, nonce12);
        const working = new Uint32Array(initial);
        chachaRounds(working);
        for (let i = 0; i < 16; i += 1) working[i] = (working[i] + initial[i]) >>> 0;
        const out = new Uint8Array(64);
        for (let i = 0; i < 16; i += 1) writeU32LE(out, i * 4, working[i]);
        return out;
    }

    function chacha20Xor(key, nonce12, data, counterStart = 1) {
        const length = data.length;
        const out = new Uint8Array(length);
        if (!length) return out;
        const initial = new Uint32Array(16);
        initial[0] = 0x61707865;
        initial[1] = 0x3320646e;
        initial[2] = 0x79622d32;
        initial[3] = 0x6b206574;
        for (let i = 0; i < 8; i += 1) initial[4 + i] = readU32LE(key, i * 4);
        for (let i = 0; i < 3; i += 1) initial[13 + i] = readU32LE(nonce12, i * 4);
        const working = new Uint32Array(16);
        let counter = counterStart >>> 0;
        for (let offset = 0; offset < length; offset += 64) {
            working.set(initial);
            working[12] = counter;
            chachaRounds(working);
            for (let i = 0; i < 16; i += 1) {
                working[i] = (working[i] + (i === 12 ? counter : initial[i])) >>> 0;
            }
            const end = Math.min(64, length - offset);
            if (end === 64) {
                for (let i = 0; i < 16; i += 1) {
                    const word = working[i];
                    const pos = offset + (i << 2);
                    out[pos] = data[pos] ^ word;
                    out[pos + 1] = data[pos + 1] ^ (word >>> 8);
                    out[pos + 2] = data[pos + 2] ^ (word >>> 16);
                    out[pos + 3] = data[pos + 3] ^ (word >>> 24);
                }
            } else {
                for (let i = 0; i < end; i += 1) {
                    out[offset + i] = data[offset + i] ^ (working[i >> 2] >>> ((i & 3) * 8));
                }
            }
            counter = (counter + 1) >>> 0;
        }
        return out;
    }

    function leToBigInt(bytes) {
        let value = 0n;
        for (let i = bytes.length - 1; i >= 0; i -= 1) value = (value << 8n) | BigInt(bytes[i]);
        return value;
    }

    function bigIntToLe(value, length) {
        const out = new Uint8Array(length);
        let v = value;
        for (let i = 0; i < length; i += 1) {
            out[i] = Number(v & 0xffn);
            v >>= 8n;
        }
        return out;
    }

    function poly1305(message, key) {
        const r = leToBigInt(key.subarray(0, 16)) & 0x0ffffffc0ffffffc0ffffffc0fffffffn;
        const s = leToBigInt(key.subarray(16, 32));
        const prime = (1n << 130n) - 5n;
        const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
        let acc = 0n;
        let offset = 0;
        while (offset + 16 <= message.length) {
            const low = view.getBigUint64(offset, true);
            const high = view.getBigUint64(offset + 8, true);
            const block = low | (high << 64n) | (1n << 128n);
            acc = ((acc + block) * r) % prime;
            offset += 16;
        }
        if (offset < message.length) {
            const rest = message.subarray(offset);
            const block = leToBigInt(rest) + (1n << BigInt(rest.length * 8));
            acc = ((acc + block) * r) % prime;
        }
        acc = (acc + s) & ((1n << 128n) - 1n);
        return bigIntToLe(acc, 16);
    }

    function pad16(bytes) {
        const rem = bytes.length % 16;
        return rem === 0 ? bytes : concat(bytes, new Uint8Array(16 - rem));
    }

    function polyData(aad, ciphertext) {
        const lengths = new Uint8Array(16);
        const dataView = new DataView(lengths.buffer);
        dataView.setBigUint64(0, BigInt(aad.length), true);
        dataView.setBigUint64(8, BigInt(ciphertext.length), true);
        return concat(pad16(aad), pad16(ciphertext), lengths);
    }

    function xchachaSetup(key, nonce24) {
        const subkey = hchacha20(key, nonce24.subarray(0, 16));
        const nonce12 = new Uint8Array(12);
        nonce12.set(nonce24.subarray(16, 24), 4);
        return { subkey, nonce12 };
    }

    function seal(key, plaintext, aad = new Uint8Array(0)) {
        const nonce = randomBytes(NONCE_BYTES);
        const { subkey, nonce12 } = xchachaSetup(key, nonce);
        const polyKey = chacha20Block(subkey, 0, nonce12).subarray(0, 32);
        const ciphertext = chacha20Xor(subkey, nonce12, plaintext, 1);
        const tag = poly1305(polyData(aad, ciphertext), polyKey);
        return concat(nonce, ciphertext, tag);
    }

    function open(key, sealed, aad = new Uint8Array(0)) {
        if (!(sealed instanceof Uint8Array) || sealed.length < NONCE_BYTES + TAG_BYTES) throw new Error("invalid ciphertext");
        const nonce = sealed.subarray(0, NONCE_BYTES);
        const ciphertext = sealed.subarray(NONCE_BYTES, sealed.length - TAG_BYTES);
        const tag = sealed.subarray(sealed.length - TAG_BYTES);
        const { subkey, nonce12 } = xchachaSetup(key, nonce);
        const polyKey = chacha20Block(subkey, 0, nonce12).subarray(0, 32);
        const expected = poly1305(polyData(aad, ciphertext), polyKey);
        let diff = 0;
        for (let i = 0; i < TAG_BYTES; i += 1) diff |= tag[i] ^ expected[i];
        if (diff !== 0) throw new Error("authentication failed");
        return chacha20Xor(subkey, nonce12, ciphertext, 1);
    }

    function sha256Hex(bytes) {
        return [...sha256(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
    }

    root.TabySecureCrypto = {
        NONCE_BYTES,
        TAG_BYTES,
        utf8Encode,
        utf8Decode,
        concat,
        randomBytes,
        b64urlEncode,
        b64urlDecode,
        sha256,
        sha256Hex,
        hmacSha256,
        pbkdf2Sha256,
        deriveKey,
        seal,
        open,
    };
})(typeof globalThis !== "undefined" ? globalThis : self);
