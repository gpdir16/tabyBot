import fs from "node:fs";
import path from "node:path";
import { SKILLS_DIR } from "../../paths.js";
import { writeFileAtomic } from "../../atomic-file.js";
import { collectAvailableSkills, resolveSkillPath } from "../../skills-catalog.js";
import { loadMcpConfig } from "../../config-loader.js";
import { addMcpServer, mcpPayload, removeMcpServer, updateMcpServer } from "../../mcp/config-ops.js";
import { quarantineOne } from "../computer/trash.js";

function registerSkillsRoutes(router) {
    const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

    function skillsPayload() {
        return {
            skills: collectAvailableSkills().map((s) => ({
                name: s.name,
                summary: s.summary,
                source: s.source,
                builtin: s.source === "system",
            })),
        };
    }

    router.add("GET", "/api/skills", (ctx) => {
        ctx.json200(skillsPayload());
    });

    router.add("GET", "/api/skills/:name", (ctx) => {
        const name = ctx.params.name;
        if (!SKILL_NAME_RE.test(name)) return ctx.json400("invalid_skill_name");
        const found = resolveSkillPath(name, ctx.query.source || null);
        if (!found) return ctx.json404();
        let content = "";
        try {
            content = fs.readFileSync(found.skillFile, "utf8");
        } catch (err) {
            return ctx.json400(err?.message || String(err));
        }
        ctx.json200({ name, source: found.source, builtin: found.source === "system", content });
    });

    router.add("POST", "/api/skills", async (ctx) => {
        const body = await ctx.json();
        const name = String(body?.name || "").trim();
        const content = String(body?.content ?? "");
        if (!SKILL_NAME_RE.test(name)) return ctx.json400("invalid_skill_name");
        if (!content.trim()) return ctx.json400("empty_skill");
        if (resolveSkillPath(name, null)) return ctx.json409("skill_exists");
        try {
            writeFileAtomic(path.join(SKILLS_DIR, name, "SKILL.md"), content);
        } catch (err) {
            return ctx.json400(err?.message || String(err));
        }
        ctx.json200({ ...skillsPayload(), skill: { name, source: "user" } });
    });

    router.add("PUT", "/api/skills/:name", async (ctx) => {
        const name = ctx.params.name;
        if (!SKILL_NAME_RE.test(name)) return ctx.json400("invalid_skill_name");
        const body = await ctx.json();
        const found = resolveSkillPath(name, body?.source || null);
        if (!found) return ctx.json404();
        if (found.source === "system") return ctx.json400("skill_builtin");
        const content = String(body?.content ?? "");
        if (!content.trim()) return ctx.json400("empty_skill");
        try {
            writeFileAtomic(found.skillFile, content);
        } catch (err) {
            return ctx.json400(err?.message || String(err));
        }
        ctx.json200({ ...skillsPayload(), skill: { name, source: found.source } });
    });

    router.add("DELETE", "/api/skills/:name", async (ctx) => {
        const name = ctx.params.name;
        if (!SKILL_NAME_RE.test(name)) return ctx.json400("invalid_skill_name");
        const found = resolveSkillPath(name, ctx.query.source || null);
        if (!found) return ctx.json404();
        if (found.source === "system") return ctx.json400("skill_builtin");
        try {
            const dir = path.dirname(found.skillFile);
            await quarantineOne(dir, fs.lstatSync(dir));
        } catch (err) {
            return ctx.json400(err?.message || String(err));
        }
        ctx.json200(skillsPayload());
    });
}

function registerMcpRoutes(router) {
    router.add("GET", "/api/mcp", (ctx) => {
        ctx.json200(mcpPayload());
    });

    router.add("POST", "/api/mcp", async (ctx) => {
        const body = await ctx.json();
        const result = addMcpServer(body, loadMcpConfig());
        if (result.error === "mcp_exists") return ctx.json409(result.error);
        if (result.error) return ctx.json400(result.error);
        ctx.json200(mcpPayload());
    });

    router.add("PUT", "/api/mcp/:name", async (ctx) => {
        const body = await ctx.json();
        const result = updateMcpServer(ctx.params.name, body, loadMcpConfig());
        if (result.error === "not_found") return ctx.json404();
        if (result.error) return ctx.json400(result.error);
        ctx.json200(mcpPayload());
    });

    router.add("DELETE", "/api/mcp/:name", (ctx) => {
        const result = removeMcpServer(ctx.params.name, loadMcpConfig());
        if (result.error === "not_found") return ctx.json404();
        if (result.error) return ctx.json400(result.error);
        ctx.json200(mcpPayload());
    });
}

export function registerLibraryRoutes(router) {
    registerSkillsRoutes(router);
    registerMcpRoutes(router);
}
