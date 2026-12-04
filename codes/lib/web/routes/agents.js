// 에이전트, 폴더, 그룹 방, 프로필 사진 API.
import fs from "node:fs";
import { loadUserConfig } from "../../config-loader.js";
import { getCompressOnModelChange } from "../../user-settings.js";
import {
    listAgents,
    addAgent,
    updateAgent as storeUpdateAgent,
    removeAgent,
    getAgent,
    listFolders,
    addFolder,
    updateFolder,
    removeFolder,
    setFoldersOrder,
    getAgentByUuid,
} from "../../agents-store.js";
import { purgeAgentTodos } from "../../todos/store.js";
import { emit } from "../bus.js";
import { purgeAgentComputer } from "../computer.js";
import { requestAgentStop } from "../../agent/session.js";
import { cancelQueuedAgentWork } from "../../agent-queue.js";
import { askSessionCompression, publicAgent } from "./settings.js";
import { addGroup, dropAgentFromGroups, getGroup, listGroups, removeGroup, updateGroup } from "../../groups-store.js";
import { MAX_AVATAR_BYTES, avatarFile, listAvatarPresets, removeAvatar, saveAvatar } from "../../avatars-store.js";
import { ensureConversation, getConversationMeta } from "../conversations.js";
import { afterAgentRemoved, prepareAgentRemoval, stopGroup } from "../group-turns.js";

// 그룹 방을 클라이언트에 내려줄 때의 공개 모양. 읽은 위치(cursors)는 서버 내부용이다.
function publicGroup(g) {
    const meta = getConversationMeta(g.id);
    return {
        id: g.id,
        name: g.name,
        members: g.members,
        folder: g.folder,
        avatar: g.avatar,
        createdAt: g.createdAt,
        preview: typeof meta?.preview === "string" ? meta.preview : "",
    };
}

export function registerAgentsRoutes(router) {
    const agentsPayload = () => ({ agents: listAgents().map(publicAgent), folders: listFolders(), groups: listGroups().map(publicGroup) });

    router.add("GET", "/api/agents", (ctx) => {
        ctx.json200(agentsPayload());
    });

    router.add("POST", "/api/agents", async (ctx) => {
        const body = await ctx.json();
        const result = addAgent({
            name: body.name,
            persona: body.persona,
            personaMode: body.personaMode,
            personaDetails: body.personaDetails,
            verificationMode: body.verificationMode,
            modelPreset: body.modelPreset,
            model: body.model,
            thinkingLevel: body.thinkingLevel,
            color: body.color,
            backgroundTasks: body.backgroundTasks,
        });
        if (result.error) return ctx.json400(result.error);
        ctx.json200({ ...agentsPayload(), agent: publicAgent(result.agent) });
    });

    router.add("PATCH", "/api/agents/:id", async (ctx) => {
        const body = await ctx.json();
        // 쓰는 모델은 프리셋과 예전 모델 오버라이드로 정해진다. 둘 중 하나라도 바뀌면 모델이 바뀐 것이다.
        const modelOf = (a) => `${a?.modelPreset || ""}|${String(a?.model || "").trim()}`;
        const prevModel = modelOf(getAgent(ctx.params.id));
        const result = storeUpdateAgent(ctx.params.id, {
            name: body.name,
            persona: body.persona,
            personaMode: body.personaMode,
            personaDetails: body.personaDetails,
            verificationMode: body.verificationMode,
            modelPreset: body.modelPreset,
            model: body.model,
            thinkingLevel: body.thinkingLevel,
            color: body.color,
            backgroundTasks: body.backgroundTasks,
            folder: body.folder,
        });
        if (result.error) return ctx.json400(result.error);
        // 봇별 모델 오버라이드가 바뀌면 그 봇의 세션 압축 여부를 묻는다.
        const userConfig = loadUserConfig();
        if (
            (body.model !== undefined || body.modelPreset !== undefined) &&
            modelOf(result.agent) !== prevModel &&
            result.agent?.uuid &&
            getCompressOnModelChange(userConfig)
        ) {
            askSessionCompression(userConfig.language || "en", [result.agent.uuid]);
        }
        ctx.json200({ ...agentsPayload(), agent: publicAgent(result.agent) });
    });

    router.add("DELETE", "/api/agents/:id", (ctx) => {
        // 마지막으로 남은 봇은 삭제할 수 없다.
        const target = getAgent(ctx.params.id);
        if (!target) return ctx.json404();
        if (listAgents().length <= 1) return ctx.json400("last_agent");
        // 그룹 방에서 지금 답하고 있으면 그 차례만 멈추고 남은 차례에서 뺀다. 방은 다른 멤버로 이어간다.
        if (target.uuid) prepareAgentRemoval(target.uuid);
        const result = removeAgent(ctx.params.id);
        if (result.error === "last_agent") return ctx.json400("last_agent");
        if (result.error) return ctx.json404();
        if (result.agent?.uuid) {
            try {
                cancelQueuedAgentWork(result.agent.uuid);
                requestAgentStop(result.agent.uuid);
            } catch (err) {
                console.error(`tabyBot: stopping deleted agent failed (${result.agent.uuid}):`, err?.message || err);
            }
            // 그룹 방에서 빼고(멤버, 읽은 위치, 방 안의 자기 세션), 남은 방에는 나갔다는 안내를 남긴다.
            // 멤버가 하나도 남지 않은 방은 지운다. 한 명만 남은 방은 둔다(그 에이전트와 계속 쓰거나 멤버를 더 넣을 수 있다).
            try {
                afterAgentRemoved(result.agent.name, dropAgentFromGroups(result.agent.uuid));
            } catch (err) {
                console.error(`tabyBot: removing deleted agent from groups failed (${result.agent.uuid}):`, err?.message || err);
            }
        }
        // 삭제된 봇의 컴퓨터 자원(브라우저 세션·프로필·PTY)을 해제한다.
        void purgeAgentComputer(ctx.params.id).catch((err) =>
            console.error(`tabyBot: agent computer purge failed (${ctx.params.id}):`, err?.message || err),
        );
        if (purgeAgentTodos(ctx.params.id).changed) emit({ type: "todos_changed" });
        emit({ type: "conversations_changed" });
        ctx.json200(agentsPayload());
    });

    // 그룹 방: 이름과 멤버(에이전트 uuid, 둘 이상). 멤버 순서가 멘션 없을 때 답하는 순서다.
    router.add("POST", "/api/groups", async (ctx) => {
        const body = await ctx.json();
        const result = addGroup({ name: body.name, members: body.members });
        if (result.error) return ctx.json400(result.error);
        ensureConversation(result.group.id);
        emit({ type: "conversations_changed" });
        ctx.json200({ ...agentsPayload(), group: publicGroup(result.group) });
    });

    router.add("PATCH", "/api/groups/:id", async (ctx) => {
        const body = await ctx.json();
        const result = updateGroup(ctx.params.id, { name: body.name, members: body.members, folder: body.folder });
        if (result.error === "not_found") return ctx.json404();
        if (result.error) return ctx.json400(result.error);
        emit({ type: "conversations_changed" });
        ctx.json200({ ...agentsPayload(), group: publicGroup(result.group) });
    });

    router.add("DELETE", "/api/groups/:id", (ctx) => {
        stopGroup(ctx.params.id);
        const result = removeGroup(ctx.params.id);
        if (result.error) return ctx.json404();
        emit({ type: "conversations_changed" });
        ctx.json200(agentsPayload());
    });

    router.add("POST", "/api/folders", async (ctx) => {
        const body = await ctx.json();
        const result = addFolder({ name: body.name });
        if (result.error) return ctx.json400(result.error);
        ctx.json200({ ...agentsPayload(), folder: result.folder });
    });

    router.add("PATCH", "/api/folders/:id", async (ctx) => {
        const body = await ctx.json();
        const result = updateFolder(ctx.params.id, { name: body.name });
        if (result.error === "not_found") return ctx.json404();
        if (result.error) return ctx.json400(result.error);
        ctx.json200(agentsPayload());
    });

    router.add("DELETE", "/api/folders/:id", (ctx) => {
        const result = removeFolder(ctx.params.id);
        if (result.error) return ctx.json404();
        ctx.json200(agentsPayload());
    });

    // 폴더 표시 순서를 통째로 바꾼다. 사이드바 드래그/▲▼ 이동이 여기로 쓴다.
    router.add("POST", "/api/folders/order", async (ctx) => {
        const body = await ctx.json();
        const result = setFoldersOrder(body.ids);
        if (result.error) return ctx.json400(result.error);
        ctx.json200(agentsPayload());
    });

    // 프로필 사진: key는 에이전트 uuid나 그룹 방 id다. 본문은 이미지 바이트 그대로다.
    const avatarOwner = (key) => {
        const agent = getAgentByUuid(key);
        if (agent) return { setVersion: (avatar) => storeUpdateAgent(agent.id, { avatar }) };
        if (getGroup(key)) return { setVersion: (avatar) => updateGroup(key, { avatar }) };
        return null;
    };

    // 미리 준비해 둔 사진 목록. 웹 화면은 처음 한 번만 받아 둔다.
    router.add("GET", "/api/avatar-presets", (ctx) => {
        ctx.json200({ presets: listAvatarPresets() });
    });

    router.add("PUT", "/api/avatars/:key", async (ctx) => {
        const owner = avatarOwner(ctx.params.key);
        if (!owner) return ctx.json404();
        const saved = saveAvatar(ctx.params.key, await ctx.raw(MAX_AVATAR_BYTES));
        if (saved.error) return ctx.json400(saved.error);
        const result = owner.setVersion(saved.version);
        if (result.error) return ctx.json400(result.error);
        emit({ type: "conversations_changed" });
        ctx.json200(agentsPayload());
    });

    router.add("DELETE", "/api/avatars/:key", (ctx) => {
        const owner = avatarOwner(ctx.params.key);
        if (!owner) return ctx.json404();
        removeAvatar(ctx.params.key);
        const result = owner.setVersion("");
        if (result.error) return ctx.json400(result.error);
        emit({ type: "conversations_changed" });
        ctx.json200(agentsPayload());
    });

    // 주소에 버전(?v=)이 붙어 사진이 바뀌면 주소도 바뀐다. 그래서 오래 캐시해도 된다.
    router.add("GET", "/api/avatars/:key", (ctx) => {
        const found = avatarFile(ctx.params.key);
        if (!found) return ctx.json404();
        ctx.res.writeHead(200, {
            "Content-Type": found.mime,
            "Content-Length": found.size,
            "Cache-Control": "private, max-age=31536000, immutable",
            "X-Content-Type-Options": "nosniff",
        });
        fs.createReadStream(found.file)
            .on("error", () => ctx.res.destroy())
            .pipe(ctx.res);
    });
}
