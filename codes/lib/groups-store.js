import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { SESSION_DIR, USER_DIR } from "./paths.js";
import { readJsonFile, writeJsonAtomic } from "./atomic-file.js";
import { removeAvatar } from "./avatars-store.js";
import { getAgentByUuid, listAgents, listFolders } from "./agents-store.js";

const GROUPS_PATH = path.join(USER_DIR, "groups.json");
const GROUPS_ROOT = path.join(SESSION_DIR, "groups");

const MAX_GROUPS = 20;
const MAX_NAME = 32;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MEMBER_KEY_RE = /^group:([0-9a-f-]{36}):([0-9a-f-]{36})$/;

let cache = null;
let cacheMtime = -1;

function statMtime() {
    try {
        return fs.statSync(GROUPS_PATH).mtimeMs;
    } catch {
        return -1;
    }
}

function normalizeName(name) {
    return String(name ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, MAX_NAME);
}

function normalizeMembers(raw) {
    const alive = new Set(listAgents().map((a) => a.uuid));
    const out = [];
    for (const uuid of Array.isArray(raw) ? raw : []) {
        const id = String(uuid || "");
        if (alive.has(id) && !out.includes(id)) out.push(id);
    }
    return out;
}

function readAll() {
    const mtime = statMtime();
    if (cache && mtime === cacheMtime) return cache;
    const raw = readJsonFile(GROUPS_PATH, { groups: [] });
    cache = (Array.isArray(raw?.groups) ? raw.groups : []).filter((g) => g && UUID_RE.test(String(g.id || "")));
    cacheMtime = mtime;
    return cache;
}

function writeAll(groups) {
    writeJsonAtomic(GROUPS_PATH, { groups });
    cache = groups;
    cacheMtime = statMtime();
}

function publicShape(g) {
    const folder = String(g.folder || "");
    return {
        id: g.id,
        name: g.name,
        members: normalizeMembers(g.members),
        folder: folder && listFolders().some((f) => f.id === folder) ? folder : "",
        createdAt: g.createdAt || null,
        avatar: typeof g.avatar === "string" ? g.avatar : "",
        cursors: g.cursors && typeof g.cursors === "object" ? { ...g.cursors } : {},
    };
}

export function listGroups() {
    return readAll().map(publicShape);
}

export function getGroup(id) {
    const g = readAll().find((x) => x.id === id);
    return g ? publicShape(g) : null;
}

export function isGroupId(id) {
    return typeof id === "string" && UUID_RE.test(id) && readAll().some((g) => g.id === id);
}

export function addGroup({ name, members }) {
    const groups = readAll().slice();
    if (groups.length >= MAX_GROUPS) return { error: "too_many_groups" };
    const clean = normalizeName(name);
    if (!clean) return { error: "name_required" };
    const list = normalizeMembers(members);
    if (list.length < 2) return { error: "need_two_members" };
    const group = { id: crypto.randomUUID(), name: clean, members: list, createdAt: new Date().toISOString(), cursors: {} };
    groups.push(group);
    writeAll(groups);
    return { group: publicShape(group) };
}

export function updateGroup(id, patch) {
    const groups = readAll().slice();
    const idx = groups.findIndex((g) => g.id === id);
    if (idx < 0) return { error: "not_found" };
    const next = { ...groups[idx] };
    if (patch.name !== undefined) {
        const clean = normalizeName(patch.name);
        if (!clean) return { error: "name_required" };
        next.name = clean;
    }
    if (patch.members !== undefined) {
        const list = normalizeMembers(patch.members);
        if (list.length < 2) return { error: "need_two_members" };
        next.members = list;
    }
    if (patch.folder !== undefined) {
        const folderId = String(patch.folder || "");
        if (folderId && !listFolders().some((f) => f.id === folderId)) return { error: "folder_not_found" };
        next.folder = folderId;
    }
    if (patch.avatar !== undefined) {
        if (patch.avatar) next.avatar = String(patch.avatar);
        else delete next.avatar;
    }
    groups[idx] = next;
    writeAll(groups);
    return { group: publicShape(next) };
}

export function removeGroup(id) {
    const groups = readAll();
    if (!groups.some((g) => g.id === id)) return { error: "not_found" };
    writeAll(groups.filter((g) => g.id !== id));
    removeAvatar(id);
    return { ok: true };
}

export function dropAgentFromGroups(agentUuid) {
    const groups = readAll().slice();
    const touched = [];
    const next = [];
    for (const g of groups) {
        const members = Array.isArray(g.members) ? g.members : [];
        if (!members.includes(agentUuid)) {
            next.push(g);
            continue;
        }
        const cursors = { ...(g.cursors || {}) };
        delete cursors[agentUuid];
        const updated = { ...g, members: members.filter((uuid) => uuid !== agentUuid), cursors };
        const remaining = normalizeMembers(updated.members).length;
        touched.push({ id: g.id, remaining, removed: remaining === 0 });
        if (remaining > 0) next.push(updated);
        fs.rmSync(memberDir(g.id, agentUuid), { recursive: true, force: true });
        if (remaining === 0) removeAvatar(g.id);
    }
    if (touched.length) writeAll(next);
    return touched;
}

export function setGroupCursor(id, agentUuid, count) {
    const groups = readAll().slice();
    const idx = groups.findIndex((g) => g.id === id);
    if (idx < 0) return;
    groups[idx] = { ...groups[idx], cursors: { ...(groups[idx].cursors || {}), [agentUuid]: count } };
    writeAll(groups);
}

export function memberSessionKey(groupId, agentUuid) {
    return `group:${groupId}:${agentUuid}`;
}

export function parseMemberKey(key) {
    const m = MEMBER_KEY_RE.exec(String(key || ""));
    if (!m || !isGroupId(m[1]) || !getAgentByUuid(m[2])) return null;
    return { groupId: m[1], agentUuid: m[2] };
}

export function listMemberSessionKeys() {
    return listGroups().flatMap((g) => g.members.map((uuid) => memberSessionKey(g.id, uuid)));
}

export function sessionOwnerUuid(key) {
    return parseMemberKey(key)?.agentUuid || key;
}

export function groupDir(groupId) {
    return path.join(GROUPS_ROOT, groupId);
}

export function memberDir(groupId, agentUuid) {
    return path.join(GROUPS_ROOT, groupId, "members", agentUuid);
}

export function groupsOfAgent(agentUuid) {
    return listGroups().filter((g) => g.members.includes(agentUuid));
}
