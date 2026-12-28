import fs from "node:fs";
import path from "node:path";
import { agentWorkDir } from "../paths.js";
import { listAgents } from "../agents-store.js";
import { executeSessionSearchTool, sessionSearchToolDefinitions } from "../tools/session-search.js";
import { listUserSkills } from "./skills.js";

function readText(filePath) {
    try {
        return fs.readFileSync(filePath, "utf8");
    } catch {
        return "";
    }
}

function sectionList(content) {
    return [...content.matchAll(/^##\s+(.+?)\s*$/gm)].map((m) => m[1].trim());
}

function findSection(content, name) {
    const wanted = String(name || "")
        .trim()
        .replace(/^#+\s*/, "")
        .toLowerCase();
    if (!wanted) return null;
    for (const match of content.matchAll(/^##\s+(.+?)\s*$/gm)) {
        if (match[1].trim().toLowerCase() !== wanted) continue;
        const bodyStart = match.index + match[0].length;
        const next = /^##\s/m.exec(content.slice(bodyStart));
        const end = next ? bodyStart + next.index : content.length;
        return { start: match.index, end, heading: match[1].trim() };
    }
    return null;
}

export function memoryIndex(targets) {
    return targets.map((target) => {
        const content = readText(target.filePath);
        return {
            target: target.target,
            label: target.label,
            chars: content.length,
            sections: sectionList(content),
        };
    });
}

export function formatMemoryIndex(targets) {
    const parts = [];
    for (const entry of memoryIndex(targets)) {
        const heading =
            entry.target === "shared"
                ? `### target "shared" (file "memory.md", basic user facts shared by every agent only)`
                : `### target "${entry.target}" (private memory, file "memory.md", only this agent's context)`;
        const lines = [`${heading} (${entry.chars} chars)`];
        if (!entry.sections.length) lines.push("- (no sections)");
        for (const section of entry.sections) lines.push(`- ## ${section}`);
        parts.push(lines.join("\n"));
    }
    return parts.join("\n\n");
}

export function formatSkillIndex(skills) {
    const usable = (skills || []).filter((skill) => skill.hasSkill !== false);
    if (!usable.length) return "(none)";
    return usable
        .map((skill) => {
            const updated = skill.updatedAt ? new Date(skill.updatedAt).toISOString().slice(0, 10) : "";
            return `- ${skill.slug} | updated ${updated} | ${readText(skill.file).length} chars | ${skill.summary}`;
        })
        .join("\n");
}

function readMemory(args, targets) {
    const targetName = String(args?.target || "").trim();
    const target = targets.find((entry) => entry.target === targetName);
    if (!target) {
        return { error: `unknown target: ${targetName}; available: ${targets.map((entry) => entry.target).join(", ")}` };
    }
    let content;
    try {
        content = fs.readFileSync(target.filePath, "utf8");
    } catch {
        return { error: `memory file not found: ${target.label}` };
    }
    const section = String(args?.section || "").trim();
    if (!section) return { target: targetName, label: target.label, chars: content.length, content };
    const bounds = findSection(content, section);
    if (!bounds) {
        const available = sectionList(content);
        return { error: `section not found: ${section}; available: ${available.join(", ") || "(none)"}` };
    }
    return {
        target: targetName,
        label: target.label,
        section: bounds.heading,
        content: content.slice(bounds.start, bounds.end).trimEnd(),
    };
}

function readSkill(args, skillsDir) {
    const slug = String(args?.skill || "").trim();
    const skills = listUserSkills({ skillsDir });
    const skill = skills.find((entry) => entry.slug === slug && entry.hasSkill);
    if (!skill) {
        const available = skills
            .filter((entry) => entry.hasSkill)
            .map((entry) => entry.slug)
            .join(", ");
        return { error: `unknown skill: ${slug}; available: ${available || "(none)"}` };
    }
    let content;
    try {
        content = fs.readFileSync(skill.file, "utf8");
    } catch {
        return { error: `SKILL.md not readable for: ${slug}` };
    }
    return { skill: slug, chars: content.length, content };
}

function findAgent(agents, query) {
    const wanted = String(query || "").trim();
    if (!wanted) return null;
    return agents.find((agent) => agent?.id === wanted || agent?.name === wanted || agent?.uuid === wanted) || null;
}

function workspaceRoot(ctx, agent) {
    if (typeof ctx.workDirFor === "function") return path.resolve(ctx.workDirFor(agent));
    return path.resolve(agentWorkDir(agent.id));
}

function resolveWorkspaceFile(root, rawPath) {
    const raw = String(rawPath || "").trim();
    if (!raw) return { error: "path is required" };
    let candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
    if (candidate !== root && !candidate.startsWith(`${root}${path.sep}`)) {
        return { error: "path must stay inside the agent workspace" };
    }
    if (!fs.existsSync(candidate)) {
        for (const form of ["NFC", "NFD"]) {
            const alt = candidate.normalize(form);
            if (alt !== candidate && fs.existsSync(alt)) {
                candidate = alt;
                break;
            }
        }
    }
    if (!fs.existsSync(candidate)) return { error: "file not found" };
    let realRoot;
    let real;
    try {
        realRoot = fs.realpathSync(root);
        real = fs.realpathSync(candidate);
    } catch {
        return { error: "file not found" };
    }
    if (real !== realRoot && !real.startsWith(`${realRoot}${path.sep}`)) {
        return { error: "path must stay inside the agent workspace" };
    }
    let stat;
    try {
        stat = fs.statSync(real);
    } catch {
        return { error: "file not found" };
    }
    if (!stat.isFile()) return { error: "not a file" };
    return { path: real, relative: path.relative(realRoot, real) };
}

function listWorkspace(root) {
    const files = [];
    if (!fs.existsSync(root)) return files;
    const walk = (dir) => {
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            if (entry.name === ".git" || entry.name === "node_modules") continue;
            const full = path.join(dir, entry.name);
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) {
                walk(full);
                continue;
            }
            if (!entry.isFile()) continue;
            let bytes = 0;
            try {
                bytes = fs.statSync(full).size;
            } catch {
                continue;
            }
            files.push({ path: path.relative(root, full), bytes });
        }
    };
    walk(root);
    return files;
}

export const sweepToolDefinitions = [
    {
        type: "function",
        function: {
            name: "sweep_list_memory",
            description: "List memory files available to this sweep with their target names, labels, character counts, and section headings.",
            parameters: { type: "object", properties: {} },
        },
    },
    {
        type: "function",
        function: {
            name: "sweep_read_memory",
            description:
                "Read one memory file in full, or one ## section of it. Read the exact content before copying a find substring into a replace, remove, or move op.",
            parameters: {
                type: "object",
                properties: {
                    target: { type: "string", description: 'Memory target: "shared" or an agent id from sweep_list_memory' },
                    section: { type: "string", description: "Optional ## section heading to read only that section" },
                },
                required: ["target"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "sweep_read_skill",
            description: "Read the full SKILL.md of one user skill. Read it before proposing a replace or append op for that skill.",
            parameters: {
                type: "object",
                properties: {
                    skill: { type: "string", description: "User skill slug from the skills index" },
                },
                required: ["skill"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "sweep_list_workspace",
            description: "List files in an agent's workspace folder. Use this to find documents that may clarify memory or skill changes.",
            parameters: {
                type: "object",
                properties: {
                    agent: { type: "string", description: "Agent id or name" },
                },
                required: ["agent"],
            },
        },
    },
    {
        type: "function",
        function: {
            name: "sweep_read_workspace",
            description: "Read a text document from an agent's workspace folder. Only files inside that agent's workspace can be read.",
            parameters: {
                type: "object",
                properties: {
                    agent: { type: "string", description: "Agent id or name" },
                    path: { type: "string", description: "Path relative to the agent workspace folder" },
                },
                required: ["agent", "path"],
            },
        },
    },
    ...sessionSearchToolDefinitions,
];

export function executeSweepTool(name, args, ctx = {}) {
    const safeArgs = args && typeof args === "object" ? args : {};
    const targets = Array.isArray(ctx.targets) ? ctx.targets : [];
    const agents = Array.isArray(ctx.agents) ? ctx.agents : listAgents();
    const skillsDir = ctx.skillsDir;

    if (name === "sweep_list_memory") return { targets: memoryIndex(targets) };
    if (name === "sweep_read_memory") return readMemory(safeArgs, targets);
    if (name === "sweep_read_skill") return readSkill(safeArgs, skillsDir);
    if (name === "sweep_list_workspace") {
        const agent = findAgent(agents, safeArgs.agent);
        if (!agent) return { error: `unknown agent: ${safeArgs.agent}` };
        const root = workspaceRoot(ctx, agent);
        return { agent: agent.id, files: listWorkspace(root) };
    }
    if (name === "sweep_read_workspace") {
        const agent = findAgent(agents, safeArgs.agent);
        if (!agent) return { error: `unknown agent: ${safeArgs.agent}` };
        const root = workspaceRoot(ctx, agent);
        if (!fs.existsSync(root)) return { error: "workspace folder not found" };
        const resolved = resolveWorkspaceFile(root, safeArgs.path);
        if (resolved.error) return resolved;
        let buffer;
        try {
            buffer = fs.readFileSync(resolved.path);
        } catch {
            return { error: "file not readable" };
        }
        if (buffer.includes(0)) return { error: "binary file cannot be read as text" };
        const content = buffer.toString("utf8");
        return { agent: agent.id, path: resolved.relative, chars: content.length, content };
    }
    if (name === "session_search" || name === "session_read") {
        const defaultAgentId = ctx.defaultSessionAgentId || agents.find((agent) => agent.id === "main")?.id || agents[0]?.id || "main";
        return executeSessionSearchTool(name, safeArgs, { agentId: defaultAgentId });
    }
    return { error: `Unknown tool: ${name}` };
}
