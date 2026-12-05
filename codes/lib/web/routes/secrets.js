import { SecretError, createSecret, deleteSecret, listSecrets, updateSecret } from "../../secrets/store.js";

const secretsPayload = () => ({ secrets: listSecrets() });

function respondOnSecretError(ctx, fn) {
    try {
        fn();
    } catch (err) {
        if (!(err instanceof SecretError)) throw err;
        return err.code === "not_found" ? ctx.json404() : ctx.json400(err.code);
    }
    ctx.json200(secretsPayload());
}

const optionalText = (v) => (typeof v === "string" && v !== "" ? v : undefined);

export function registerSecretsRoutes(router) {
    router.add("GET", "/api/secrets", (ctx) => {
        ctx.json200(secretsPayload());
    });

    router.add("POST", "/api/secrets", async (ctx) => {
        const body = await ctx.json();
        respondOnSecretError(ctx, () => createSecret({ name: body?.name, value: body?.value }));
    });

    router.add("PUT", "/api/secrets/:id", async (ctx) => {
        const body = await ctx.json();
        respondOnSecretError(ctx, () => updateSecret(ctx.params.id, { name: optionalText(body?.name), value: optionalText(body?.value) }));
    });

    router.add("DELETE", "/api/secrets/:id", (ctx) => {
        if (!deleteSecret(ctx.params.id)) return ctx.json404();
        ctx.json200(secretsPayload());
    });
}
