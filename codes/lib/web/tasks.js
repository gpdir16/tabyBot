import crypto from "node:crypto";
import { emit } from "./bus.js";

const tasks = new Map();

function changed() {
    emit({ type: "notices_changed" });
}

export function listTasks() {
    return [...tasks.values()];
}

function startTask(kind, { total = 0, name = "" } = {}) {
    const task = { id: crypto.randomBytes(6).toString("hex"), kind, name, startedAt: new Date().toISOString(), done: 0, total };
    tasks.set(task.id, task);
    changed();
    return {
        progress(done, nextTotal = task.total) {
            if (!tasks.has(task.id) || (task.done === done && task.total === nextTotal)) return;
            task.done = done;
            task.total = nextTotal;
            changed();
        },
        end() {
            if (tasks.delete(task.id)) changed();
        },
    };
}

export async function trackTask(kind, fn, opts) {
    const task = startTask(kind, opts);
    try {
        return await fn(task.progress);
    } finally {
        task.end();
    }
}
