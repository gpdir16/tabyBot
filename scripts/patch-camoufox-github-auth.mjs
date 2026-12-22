import fs from "node:fs";
import path from "node:path";

const TARGET_PATH = ["dist", "pkgman.js"];
const SOURCE = "response = await fetch(this.apiUrl);";
const TOKEN = ["$", "{process.env.GITHUB_TOKEN}"].join("");
const PATCHED = `response = await fetch(this.apiUrl, process.env.GITHUB_TOKEN ? { headers: { Authorization: \`Bearer ${TOKEN}\` } } : undefined);`;

function fail(reason) {
    console.error(`patch-camoufox-github-auth: ${reason}`);
    process.exit(1);
}

const [root] = process.argv.slice(2);
if (!root) fail("usage: patch-camoufox-github-auth.mjs <camoufox-js dir>");

const file = path.join(root, ...TARGET_PATH);
let source;
try {
    source = fs.readFileSync(file, "utf8");
} catch (err) {
    fail(`cannot read ${file}: ${err.message}`);
}

if (source.includes(PATCHED)) {
    console.log("patch-camoufox-github-auth: already patched");
    process.exit(0);
}

const matches = source.split(SOURCE).length - 1;
if (matches !== 1) fail(`expected one fetch call in ${file}, found ${matches}`);

fs.writeFileSync(file, source.replace(SOURCE, PATCHED));
console.log("patch-camoufox-github-auth: pkgman.js patched");
