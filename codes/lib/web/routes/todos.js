// 할 일 API.
import { getAgent } from "../../agents-store.js";
import { getUserTodosEnabled } from "../../user-settings.js";
import {
    acceptHandoff,
    addTodo,
    approveSuggestion,
    clearAssignee,
    completeTodo,
    getTodo,
    listTodos,
    reopenTodo,
    rejectSuggestion,
    removeTodo,
    updateTodo,
} from "../../todos/store.js";
import { queueTodoNow } from "../../todos/scheduler.js";
import { emit } from "../bus.js";

export function registerTodosRoutes(router) {
    function todoPayload() {
        const payload = listTodos();
        // 직접 할 일이 꺼져 있으면 목록·제안 모두 자동화만 남긴다(UI도 이 응답을 그대로 쓴다).
        if (getUserTodosEnabled()) return payload;
        return {
            ...payload,
            items: (payload.items || []).filter((row) => (row.list || "user") !== "user"),
            suggestions: [],
        };
    }

    // 대상이 사용자 할 일인데 기능이 꺼져 있으면 true(호출자는 400을 돌려준다).
    function disabledUserTodo(id) {
        if (getUserTodosEnabled()) return false;
        const item = getTodo(id);
        return (item?.list || "user") === "user";
    }

    function emitTodos() {
        emit({ type: "todos_changed" });
    }

    router.add("GET", "/api/todos", (ctx) => {
        ctx.json200(todoPayload());
    });

    router.add("POST", "/api/todos", async (ctx) => {
        const body = await ctx.json().catch(() => null);
        if (body == null || typeof body !== "object" || Array.isArray(body)) return ctx.json400("invalid_json");
        if (!getUserTodosEnabled() && (body.list || "user") === "user") return ctx.json400("user_todos_disabled");
        const result = addTodo({ ...body, createdBy: "user" });
        if (result.error) return ctx.json400(result.error);
        emitTodos();
        ctx.json200({ ...todoPayload(), item: result.item });
    });

    router.add("PATCH", "/api/todos/:todoId", async (ctx) => {
        if (disabledUserTodo(ctx.params.todoId)) return ctx.json400("user_todos_disabled");
        const body = await ctx.json().catch(() => null);
        if (body == null || typeof body !== "object" || Array.isArray(body)) return ctx.json400("invalid_json");
        const result = updateTodo(ctx.params.todoId, body);
        if (result.error === "not_found") return ctx.json404();
        if (result.error === "conflict") return ctx.json409("conflict");
        if (result.error) return ctx.json400(result.error);
        emitTodos();
        ctx.json200({ ...todoPayload(), item: result.item });
    });

    router.add("DELETE", "/api/todos/:todoId", (ctx) => {
        if (disabledUserTodo(ctx.params.todoId)) return ctx.json400("user_todos_disabled");
        const result = removeTodo(ctx.params.todoId);
        if (result.error) return ctx.json404();
        emitTodos();
        ctx.json200(todoPayload());
    });

    router.add("POST", "/api/todos/:todoId/complete", (ctx) => {
        if (disabledUserTodo(ctx.params.todoId)) return ctx.json400("user_todos_disabled");
        const result = completeTodo(ctx.params.todoId);
        if (result.error === "not_found") return ctx.json404();
        if (result.error) return ctx.json400(result.error);
        emitTodos();
        ctx.json200({ ...todoPayload(), item: result.item });
    });

    router.add("POST", "/api/todos/:todoId/reopen", (ctx) => {
        if (disabledUserTodo(ctx.params.todoId)) return ctx.json400("user_todos_disabled");
        const result = reopenTodo(ctx.params.todoId);
        if (result.error === "not_found") return ctx.json404();
        if (result.error) return ctx.json400(result.error);
        emitTodos();
        ctx.json200({ ...todoPayload(), item: result.item });
    });

    router.add("POST", "/api/todos/suggestions/:id/approve", async (ctx) => {
        if (!getUserTodosEnabled()) return ctx.json400("user_todos_disabled");
        const body = await ctx.json().catch(() => null);
        const result = approveSuggestion(ctx.params.id, { fallbackTimeZone: body?.timezone });
        if (result.error === "not_found") return ctx.json404();
        if (result.error) return ctx.json400(result.error);
        emitTodos();
        ctx.json200({ ...todoPayload(), ...result });
    });

    router.add("POST", "/api/todos/suggestions/:id/reject", (ctx) => {
        if (!getUserTodosEnabled()) return ctx.json400("user_todos_disabled");
        const result = rejectSuggestion(ctx.params.id);
        if (result.error) return ctx.json404();
        emitTodos();
        ctx.json200(todoPayload());
    });

    router.add("POST", "/api/todos/:todoId/handoff/:agentId", (ctx) => {
        if (disabledUserTodo(ctx.params.todoId)) return ctx.json400("user_todos_disabled");
        const result = acceptHandoff(ctx.params.todoId, ctx.params.agentId);
        if (result.error === "not_found") return ctx.json404();
        if (result.error === "offer_not_found") return ctx.json400("offer_not_found");
        if (result.error) return ctx.json400(result.error);
        emitTodos();
        ctx.json200({ ...todoPayload(), item: result.item });
    });

    router.add("POST", "/api/todos/:todoId/unassign", (ctx) => {
        if (disabledUserTodo(ctx.params.todoId)) return ctx.json400("user_todos_disabled");
        const result = clearAssignee(ctx.params.todoId);
        if (result.error) return ctx.json404();
        emitTodos();
        ctx.json200({ ...todoPayload(), item: result.item });
    });

    router.add("POST", "/api/todos/:todoId/run", (ctx) => {
        if (disabledUserTodo(ctx.params.todoId)) return ctx.json400("user_todos_disabled");
        const item = getTodo(ctx.params.todoId);
        if (!item) return ctx.json404();
        if (item.status !== "open") return ctx.json400("not_open");
        const agent = item.executor?.id ? getAgent(item.executor.id) : null;
        if (!agent) return ctx.json400("not_assigned");
        const queued = queueTodoNow(agent, item);
        if (queued.error) return ctx.json400(queued.error);
        ctx.json200({ ok: true, ...todoPayload() });
    });
}
