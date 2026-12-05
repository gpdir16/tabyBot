// 파일 시스템에 의존하는 모듈을 테스트할 때 쓰는 임시 디렉터리 헬퍼.
// 테스트가 끝나면 반드시 정리한다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function makeTempDir(t, prefix = "taby-test-") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    t.after(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });
    return dir;
}

export function writeFile(dir, rel, content) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    return full;
}

export function writeJson(dir, rel, value) {
    return writeFile(dir, rel, `${JSON.stringify(value, null, 4)}\n`);
}

export function readJson(dir, rel) {
    return JSON.parse(fs.readFileSync(path.join(dir, rel), "utf8"));
}
