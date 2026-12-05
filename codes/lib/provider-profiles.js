import crypto from "node:crypto";

const MAX_NAME = 60;

function clone(value) {
    return JSON.parse(JSON.stringify(value ?? {}));
}

export function normalizeProfileName(name) {
    return String(name ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, MAX_NAME);
}

export function uniqueProfileName(profiles, base) {
    const taken = new Set(profiles.map((p) => p.name));
    if (!taken.has(base)) return base;
    for (let n = 2; ; n++) {
        const name = `${base} ${n}`;
        if (!taken.has(name)) return name;
    }
}

export function ensureProfiles(config, { isCustom, labelOf }) {
    let changed = false;
    if (!Array.isArray(config.providerProfiles)) config.providerProfiles = [];
    const profiles = config.providerProfiles.filter((p) => p && typeof p === "object" && p.uid);
    if (profiles.length !== config.providerProfiles.length) changed = true;
    config.providerProfiles = profiles;
    if (!profiles.length) {
        const provider = clone(config.provider || { id: "default", model: "" });
        const profile = { uid: "initial", name: "", provider };
        if (isCustom(provider)) profile.custom = true;
        profile.name = labelOf(profile);
        profiles.push(profile);
        config.activeProviderProfile = profile.uid;
        return true;
    }
    for (const p of profiles) {
        if (!p.provider || typeof p.provider !== "object") {
            p.provider = { id: "default", model: "" };
            changed = true;
        }
        if (!normalizeProfileName(p.name)) {
            p.name = uniqueProfileName(
                profiles.filter((o) => o !== p),
                labelOf(p),
            );
            changed = true;
        }
    }
    if (!profiles.some((p) => p.uid === config.activeProviderProfile)) {
        config.activeProviderProfile = profiles[0].uid;
        config.provider = clone(profiles[0].provider);
        changed = true;
    }
    return changed;
}

export function activeProfile(config) {
    return (config.providerProfiles || []).find((p) => p.uid === config.activeProviderProfile) || null;
}

export function syncActiveProfile(config) {
    const profile = activeProfile(config);
    if (profile) profile.provider = clone(config.provider);
}

export function activateProfile(config, uid) {
    const target = (config.providerProfiles || []).find((p) => p.uid === uid);
    if (!target) return false;
    syncActiveProfile(config);
    config.activeProviderProfile = uid;
    config.provider = clone(target.provider);
    return true;
}

export function addProfile(config, { name, provider, custom }) {
    const profile = { uid: crypto.randomUUID(), name, provider: clone(provider) };
    if (custom) profile.custom = true;
    config.providerProfiles.push(profile);
    return profile;
}

export function removeProfile(config, uid) {
    const profiles = config.providerProfiles || [];
    const idx = profiles.findIndex((p) => p.uid === uid);
    if (idx < 0) return { error: "not_found" };
    if (profiles.length <= 1) return { error: "last_profile" };
    const wasActive = config.activeProviderProfile === uid;
    profiles.splice(idx, 1);
    if (!wasActive) return { nextUid: null };
    // 지운 프로필이 활성 상태였으면 여기서 바로 다음 프로필로 옮긴다. 그렇지 않으면
    // activeProviderProfile이 없는 uid를 가리키는 상태가 남는다.
    const next = profiles[Math.min(idx, profiles.length - 1)];
    config.activeProviderProfile = next.uid;
    config.provider = clone(next.provider);
    return { nextUid: next.uid };
}
