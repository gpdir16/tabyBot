import assert from "node:assert/strict";
import test from "node:test";
import { assertSupportedRuntime } from "../../codes/lib/runtime.js";

test("불변 조건: 로컬 런타임은 개발 모드에서만 허용한다", () => {
    assert.doesNotThrow(() => assertSupportedRuntime({ docker: false, env: {} }));
    assert.doesNotThrow(() => assertSupportedRuntime({ docker: false, env: { NODE_ENV: "development" } }));
    assert.doesNotThrow(() => assertSupportedRuntime({ docker: true, env: { NODE_ENV: "production" } }));
    assert.doesNotThrow(() => assertSupportedRuntime({ docker: true, env: { TABYBOT_MODE: "local" } }));
    assert.throws(
        () => assertSupportedRuntime({ docker: false, env: { NODE_ENV: "production" } }),
        /local runtime is available only in development mode/,
    );
    assert.throws(() => assertSupportedRuntime({ docker: false, env: { TABYBOT_MODE: "local" } }), /Local install mode was removed/);
});
