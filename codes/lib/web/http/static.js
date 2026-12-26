import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { COMPRESSIBLE, MIN_COMPRESS_BYTES, compress, etagMatches, pickEncoding } from "./response.js";
import { sendJson } from "./response.js";

const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
};

const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";
const ASSET_REF = /\b(src|href)="\/?(assets\/[^"?#]+)"/g;

const BUNDLES = [
    {
        path: "assets/bundle.js",
        run: /(?:[ \t]*<script src="assets\/js\/[^"]+"><\/script>\n)+/,
        item: /<script src="(assets\/js\/[^"]+)"><\/script>/g,
        tag: (href) => `        <script src="${href}"></script>\n`,
    },
];
const BUNDLING_ENABLED = process.env.TABYBOT_NO_BUNDLE !== "1";

export function headOnly(res) {
    const realEnd = res.end.bind(res);
    res.write = () => true;
    res.end = (a, b, c) => {
        const cb = [a, b, c].find((x) => typeof x === "function");
        return realEnd(cb);
    };
    return res;
}

export function createStaticServer({ publicDir }) {
    const staticCache = new Map();
    let indexCache = null;
    const bundleFiles = new Map();
    const bundleCache = new Map();
    let bundleMapVersion = null;

    function loadStatic(filePath, stat) {
        const hit = staticCache.get(filePath);
        if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit;
        const body = fs.readFileSync(filePath);
        const entry = {
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            version: crypto.createHash("sha1").update(body).digest("hex").slice(0, 12),
            body,
            encoded: new Map(),
        };
        staticCache.set(filePath, entry);
        return entry;
    }

    function sendBuffer(req, res, { body, encoded, etag, type, cacheControl }) {
        const headers = { "Content-Type": type, "Cache-Control": cacheControl, ETag: etag };
        const compressible = COMPRESSIBLE.test(type) && body.length >= MIN_COMPRESS_BYTES;
        if (compressible) headers.Vary = "Accept-Encoding";
        if (etagMatches(req, etag)) {
            res.writeHead(304, headers);
            res.end();
            return;
        }
        let payload = body;
        const encoding = compressible ? pickEncoding(req) : "";
        if (encoding) {
            payload = encoded.get(encoding);
            if (!payload) {
                payload = compress(body, encoding);
                encoded.set(encoding, payload);
            }
            headers["Content-Encoding"] = encoding;
        }
        headers["Content-Length"] = payload.length;
        res.writeHead(200, headers);
        res.end(payload);
    }

    function extractBundles(html) {
        let out = html;
        bundleFiles.clear();
        if (!BUNDLING_ENABLED) return out;
        for (const bundle of BUNDLES) {
            const run = bundle.run.exec(out);
            if (!run) continue;
            bundleFiles.set(
                bundle.path,
                [...run[0].matchAll(bundle.item)].map((m) => m[1]),
            );
            out = out.replace(run[0], bundle.tag(bundle.path));
        }
        return out;
    }

    function bundleVersion(bundlePath) {
        let signature = "";
        for (const rel of bundleFiles.get(bundlePath) || []) {
            const assetPath = path.join(publicDir, rel);
            signature += `${loadStatic(assetPath, fs.statSync(assetPath)).version}|`;
        }
        return crypto.createHash("sha1").update(signature).digest("hex").slice(0, 12);
    }

    function buildBundle(bundlePath, version) {
        const hit = bundleCache.get(bundlePath);
        if (hit?.version === version) return hit;
        const parts = [];
        for (const rel of bundleFiles.get(bundlePath) || []) {
            const assetPath = path.join(publicDir, rel);
            parts.push(loadStatic(assetPath, fs.statSync(assetPath)).body.toString("utf8"));
        }
        const entry = { version, body: Buffer.from(`${parts.join("\n")}\n`, "utf8"), encoded: new Map() };
        bundleCache.set(bundlePath, entry);
        return entry;
    }

    function ensureBundleFiles() {
        const indexPath = path.join(publicDir, "index.html");
        const source = loadStatic(indexPath, fs.statSync(indexPath));
        if (bundleMapVersion === source.version) return;
        bundleFiles.clear();
        extractBundles(source.body.toString("utf8"));
        bundleMapVersion = source.version;
    }

    function buildIndex() {
        const indexPath = path.join(publicDir, "index.html");
        const stat = fs.statSync(indexPath);
        const source = loadStatic(indexPath, stat);
        ensureBundleFiles();
        const sourceHtml = extractBundles(source.body.toString("utf8"));
        const versions = new Map();
        for (const bundlePath of bundleFiles.keys()) versions.set(bundlePath, bundleVersion(bundlePath));
        let signature = source.version;
        for (const [bundlePath, version] of versions) signature += `|${bundlePath}:${version}`;
        for (const match of sourceHtml.matchAll(ASSET_REF)) {
            const rel = match[2];
            if (versions.has(rel)) continue;
            let version = "";
            try {
                const assetPath = path.join(publicDir, rel);
                version = loadStatic(assetPath, fs.statSync(assetPath)).version;
            } catch {
                // 없는 에셋은 버전 없이 둔다
            }
            versions.set(rel, version);
            signature += `|${version}`;
        }
        if (indexCache?.signature === signature) return indexCache;
        const html = sourceHtml.replace(ASSET_REF, (_, attr, rel) => `${attr}="/${rel}${versions.get(rel) ? `?v=${versions.get(rel)}` : ""}"`);
        const body = Buffer.from(html, "utf8");
        indexCache = {
            signature,
            body,
            encoded: new Map(),
            etag: `"${crypto.createHash("sha1").update(body).digest("base64url").slice(0, 16)}"`,
        };
        return indexCache;
    }

    function serveIndex(req, res) {
        const index = buildIndex();
        sendBuffer(req, res, { body: index.body, encoded: index.encoded, etag: index.etag, type: MIME[".html"], cacheControl: "no-cache" });
    }

    function serveBundle(req, res, url, bundlePath) {
        ensureBundleFiles();
        if (!bundleFiles.has(bundlePath)) {
            sendJson(res, 404, { error: "not_found" });
            return;
        }
        const entry = buildBundle(bundlePath, bundleVersion(bundlePath));
        const versioned = url.searchParams.get("v") === entry.version;
        sendBuffer(req, res, {
            body: entry.body,
            encoded: entry.encoded,
            etag: `"${entry.version}"`,
            type: MIME[path.extname(bundlePath)],
            cacheControl: versioned ? IMMUTABLE_CACHE : "no-cache",
        });
    }

    return function serveStatic(req, res, url) {
        let urlPath = url.pathname;
        try {
            urlPath = decodeURIComponent(urlPath);
        } catch {
            // 풀 수 없는 주소는 그대로 쓴다
        }
        const normalizedAsset = urlPath.match(/^\/(?:[^/]+\/)+?(assets\/.+)$/);
        const assetPath = normalizedAsset ? `/${normalizedAsset[1]}` : null;
        if (!assetPath && (urlPath === "/" || urlPath === "/index.html" || !path.extname(urlPath))) {
            serveIndex(req, res);
            return;
        }
        const rel = assetPath ? assetPath.slice(1) : urlPath.replace(/^\/+/, "");
        if (BUNDLING_ENABLED && BUNDLES.some((bundle) => bundle.path === rel)) {
            serveBundle(req, res, url, rel);
            return;
        }
        const filePath = path.resolve(publicDir, rel);
        if (!filePath.startsWith(path.resolve(publicDir) + path.sep) && filePath !== path.resolve(publicDir)) {
            sendJson(res, 403, { error: "forbidden" });
            return;
        }
        let stat;
        try {
            stat = fs.statSync(filePath);
        } catch {
            // 새로고침 대응: 확장자 없는 경로도 앱으로 보낸다
            if (!path.extname(rel)) {
                serveIndex(req, res);
                return;
            }
            sendJson(res, 404, { error: "not_found" });
            return;
        }
        if (!stat.isFile()) {
            sendJson(res, 404, { error: "not_found" });
            return;
        }
        const ext = path.extname(filePath).toLowerCase();
        const entry = loadStatic(filePath, stat);
        const versioned = url.searchParams.get("v") === entry.version;
        sendBuffer(req, res, {
            body: entry.body,
            encoded: entry.encoded,
            etag: `"${entry.version}"`,
            type: MIME[ext] || "application/octet-stream",
            cacheControl: versioned ? IMMUTABLE_CACHE : "no-cache",
        });
    };
}
