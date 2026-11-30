// 시크릿 금고 도구: 값을 요청하고(secret_request), 라벨을 바꾸고(secret_rename), 지운다(secret_delete).
// 값은 모델에 절대 전달하지 않는다. 지우기처럼 되돌릴 수 없는 작업은 사용자 확인을 받은 뒤에만 한다.
import { askUser, attachAskToToolCall, cancelPendingAsk } from "../agent/user-ask.js";
import { loadUserConfig } from "../config-loader.js";
import { t } from "../i18n.js";
import { SecretError, deleteSecret, findSecretIdByName, updateSecret } from "../secrets/store.js";

const SECRET_REQUEST_DESCRIPTION = [
    "Ask the user to provide a secret (password, API key, token) that you need but is not in the Stored secrets list.",
    "The user types it into a masked field and it goes straight into the encrypted vault. You never receive the value, only whether it was saved and its {{secret:ID}} placeholder.",
    "Use this for website logins too: request the username and password here, then type their placeholders into the page with browser_type. Do not ask the user to open the browser and sign in; it belongs to the agents, not the user, so they cannot type in it.",
    "Never ask the user to type a secret into the chat.",
].join(" ");

const SECRET_DELETE_DESCRIPTION = [
    "Delete a stored secret by the label shown in the Stored secrets list.",
    "The system asks the user to confirm in the app and the secret is removed only if they approve; anything else leaves it untouched.",
    "Use it when the user asks to remove a credential or a stored value is obsolete. You never see or pass the value.",
].join(" ");

const SECRET_RENAME_DESCRIPTION = [
    "Rename a stored secret's label. Its value and placeholders keep working (placeholders carry the id, not the name).",
    "Use it to fix an unclear label or when the user asks to rename one.",
].join(" ");

const MAX_NAME = 60;

function cleanName(value) {
    return String(value ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, MAX_NAME);
}

export const secretToolDefinitions = [
    {
        type: "function",
        function: {
            name: "secret_request",
            description: SECRET_REQUEST_DESCRIPTION,
            parameters: {
                type: "object",
                properties: {
                    name: {
                        type: "string",
                        description:
                            "Plain-language label the user sees, in the user's language, e.g. 'GitHub token' or 'Netflix password'. If a secret with this label already exists, its value is replaced.",
                    },
                    once: {
                        type: "boolean",
                        description:
                            "Set true for one-time values such as login or verification codes and OTPs. The value is usable only for the rest of this turn, then deleted from the vault, so it never clutters the Stored secrets list.",
                    },
                },
                required: ["name"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "secret_delete",
            description: SECRET_DELETE_DESCRIPTION,
            parameters: {
                type: "object",
                properties: {
                    name: { type: "string", description: "Label of the stored secret to delete, exactly as listed." },
                    reason: {
                        type: "string",
                        description: "Optional one-line reason shown to the user in the confirmation, in the user's language.",
                    },
                },
                required: ["name"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "secret_rename",
            description: SECRET_RENAME_DESCRIPTION,
            parameters: {
                type: "object",
                properties: {
                    name: { type: "string", description: "Current label of the stored secret." },
                    newName: { type: "string", description: "New label, in the user's language." },
                },
                required: ["name", "newName"],
            },
        },
    },
];

// 질문을 띄우고 답을 기다린다. 턴이 중단되면 질문을 거둔다.
function askWithAbort({ ctx, question, options = [], secret = null, confirm = false }) {
    const askPromise = askUser({
        sessionKey: ctx.sessionKey,
        question,
        options,
        todoId: ctx.todoId || null,
        secret,
        confirm,
        onCreate: (ask) => attachAskToToolCall(ctx, ask),
    });

    const signal = ctx?.signal;
    if (!signal) return askPromise;

    return new Promise((resolve) => {
        const onAbort = () => {
            cancelPendingAsk(ctx.sessionKey, "aborted");
            resolve({ error: "aborted" });
        };
        if (signal.aborted) {
            onAbort();
            return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
        askPromise.then(
            (r) => {
                signal.removeEventListener("abort", onAbort);
                resolve(r);
            },
            (err) => {
                signal.removeEventListener("abort", onAbort);
                resolve({ error: err?.message || String(err) });
            },
        );
    });
}

export function executeSecretRequest(_name, args, ctx) {
    if (!ctx?.sessionKey) return { error: "No active session. secret_request only works during a user message turn" };

    const name = cleanName(args?.name);
    if (!name) return { error: "name is required (a short label, up to 60 characters)" };

    return askWithAbort({
        ctx,
        question: name,
        secret: { name, once: args?.once === true },
    });
}

export async function executeSecretDelete(_name, args, ctx) {
    if (!ctx?.sessionKey) return { error: "No active session. secret_delete only works during a user message turn" };

    const name = cleanName(args?.name);
    if (!name) return { error: "name is required (the stored secret's label)" };

    const id = findSecretIdByName(name);
    if (!id) return { error: `No stored secret named "${name}".` };

    const lang = loadUserConfig().language || "en";
    const yes = t("secret_delete_yes", lang);
    const reason = cleanName(args?.reason);
    const question = reason ? `${t("secret_delete_ask", lang, { name })}\n\n${reason}` : t("secret_delete_ask", lang, { name });

    const answer = await askWithAbort({ ctx, question, options: [yes, t("secret_delete_no", lang)], confirm: true });
    if (answer?.error) return { ok: false, cancelled: true, error: answer.error };
    if (answer?.text !== yes) return { ok: false, cancelled: true, note: "The user did not confirm, so nothing was deleted." };

    return deleteSecret(id) ? { ok: true, deleted: name } : { error: `No stored secret named "${name}".` };
}

export function executeSecretRename(_name, args, ctx) {
    void ctx;
    const name = cleanName(args?.name);
    const newName = cleanName(args?.newName);
    if (!name) return { error: "name is required (the current label)" };
    if (!newName) return { error: "newName is required" };

    const id = findSecretIdByName(name);
    if (!id) return { error: `No stored secret named "${name}".` };
    // 같은 이름이 다른 시크릿에 이미 있으면 라벨이 겹쳐 이후 호출이 어느 쪽인지 알 수 없다.
    const clash = findSecretIdByName(newName);
    if (clash && clash !== id) return { error: `A secret named "${newName}" already exists.` };

    try {
        updateSecret(id, { name: newName });
    } catch (err) {
        return { error: err instanceof SecretError ? err.code : err?.message || String(err) };
    }
    return { ok: true, name: newName, note: "Only the label changed. The value and its placeholder are unchanged." };
}
