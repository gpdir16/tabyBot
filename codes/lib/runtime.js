import { isDockerContainer } from "./install-paths.js";

const IS_DOCKER = isDockerContainer();

export function isDockerRuntime() {
    return IS_DOCKER;
}
