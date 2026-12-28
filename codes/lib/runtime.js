import { isDockerContainer } from "./install-paths.js";

const IS_DOCKER = isDockerContainer();

export function isDockerRuntime() {
    return IS_DOCKER;
}

export function assertSupportedRuntime({ docker = IS_DOCKER, env = process.env } = {}) {
    if (docker) return;
    if (env.TABYBOT_MODE?.trim().toLowerCase() === "local") {
        throw new Error("Local install mode was removed. Use Docker, or run from a development checkout.");
    }
    if (env.NODE_ENV !== "production") return;
    throw new Error("tabyBot local runtime is available only in development mode. Use Docker in production.");
}
