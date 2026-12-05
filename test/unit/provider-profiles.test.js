import assert from "node:assert/strict";
import test from "node:test";
import {
    activateProfile,
    activeProfile,
    addProfile,
    ensureProfiles,
    normalizeProfileName,
    removeProfile,
    syncActiveProfile,
    uniqueProfileName,
} from "../../codes/lib/provider-profiles.js";

// ensureProfiles가 요구하는 헬퍼. labelOf는 실제 라우트에서 온다.
const HELPERS = {
    isCustom: (provider) => provider?.id === "custom" || provider?.custom === true,
    labelOf: (profile) => profile?.name || profile?.provider?.id || "initial",
};

test("normalizeProfileName: 공백 정리 후 60자", () => {
    assert.equal(normalizeProfileName("  a   b  "), "a b");
    assert.equal(normalizeProfileName(null), "");
    assert.equal(normalizeProfileName("가".repeat(100)).length, 60);
});

test("uniqueProfileName: 겹치면 2, 3을 붙인다", () => {
    assert.equal(uniqueProfileName([], "main"), "main");
    assert.equal(uniqueProfileName([{ name: "main" }], "main"), "main 2");
    assert.equal(uniqueProfileName([{ name: "main" }, { name: "main 2" }], "main"), "main 3");
    assert.equal(uniqueProfileName([{ name: "main 2" }], "main"), "main");
});

test("uniqueProfileName: 공백만 다른 이름도 같은 이름으로 본다", () => {
    assert.equal(uniqueProfileName([{ name: "  main  " }], "main"), "main 2");
    assert.equal(uniqueProfileName([{ name: "main" }], "  main  "), "main 2");
});

test("uniqueProfileName: 붙인 이름도 60자를 넘지 않는다", () => {
    const long = "가".repeat(60);
    const name = uniqueProfileName([{ name: long }], long);
    assert.equal(name.length, 60);
    assert.equal(name.endsWith(" 2"), true);
    assert.equal(normalizeProfileName(name), name);
});

test("ensureProfiles: 빈 설정이면 initial 프로필을 만들고 활성화한다", () => {
    const config = { provider: { id: "default", model: "m" } };
    assert.equal(ensureProfiles(config, HELPERS), true);
    assert.equal(config.providerProfiles.length, 1);
    assert.equal(config.providerProfiles[0].uid, "initial");
    assert.equal(config.activeProviderProfile, "initial");
    assert.equal(config.providerProfiles[0].name, "default");
});

test("ensureProfiles: 커스텀 프로필은 custom 표시", () => {
    const config = { provider: { id: "custom" } };
    ensureProfiles(config, HELPERS);
    assert.equal(config.providerProfiles[0].custom, true);
});

test("ensureProfiles: uid 없는 항목을 걸러낸다", () => {
    const config = {
        providerProfiles: [{ uid: "a", name: "A", provider: { id: "x" } }, { name: "uid없음" }, null, "문자열"],
        activeProviderProfile: "a",
    };
    assert.equal(ensureProfiles(config, HELPERS), true);
    assert.equal(config.providerProfiles.length, 1);
    assert.equal(config.providerProfiles[0].uid, "a");
});

test("ensureProfiles: 이름이 비면 채우고 중복을 피한다", () => {
    const config = {
        providerProfiles: [
            { uid: "a", name: "", provider: { id: "openai", model: "m" } },
            { uid: "b", name: "", provider: { id: "openai", model: "m" } },
        ],
        activeProviderProfile: "a",
    };
    ensureProfiles(config, HELPERS);
    assert.equal(config.providerProfiles[0].name, "openai");
    assert.equal(config.providerProfiles[1].name, "openai 2");
});

test("ensureProfiles: 활성 프로필이 없으면 첫 프로필로 맞춘다", () => {
    const config = {
        providerProfiles: [
            { uid: "a", name: "A", provider: { id: "p1", model: "m1" } },
            { uid: "b", name: "B", provider: { id: "p2", model: "m2" } },
        ],
        activeProviderProfile: "없음",
        provider: { id: "p2", model: "m2" },
    };
    assert.equal(ensureProfiles(config, HELPERS), true);
    assert.equal(config.activeProviderProfile, "a");
    assert.deepEqual(config.provider, { id: "p1", model: "m1" });
});

test("ensureProfiles: provider가 객체가 아니면 기본값으로 복구", () => {
    const config = {
        providerProfiles: [{ uid: "a", name: "A", provider: null }],
        activeProviderProfile: "a",
    };
    assert.equal(ensureProfiles(config, HELPERS), true);
    assert.deepEqual(config.providerProfiles[0].provider, { id: "default", model: "" });
});

test("ensureProfiles: 정상 설정은 변경 없음(false)", () => {
    const config = {
        providerProfiles: [{ uid: "a", name: "A", provider: { id: "p", model: "m" } }],
        activeProviderProfile: "a",
        provider: { id: "p", model: "m" },
    };
    assert.equal(ensureProfiles(config, HELPERS), false);
});

test("불변 조건: ensureProfiles는 멱등이다", () => {
    const config = { providerProfiles: [{ uid: "a", name: "", provider: { id: "openai" } }], activeProviderProfile: "없음" };
    ensureProfiles(config, HELPERS);
    const snapshot = JSON.parse(JSON.stringify(config));
    assert.equal(ensureProfiles(config, HELPERS), false);
    assert.deepEqual(config, snapshot);
});

test("불변 조건: ensureProfiles 후 활성 프로필이 항상 존재한다", () => {
    const cases = [
        {},
        { providerProfiles: [] },
        { providerProfiles: [{ uid: "x", name: "X", provider: { id: "i" } }], activeProviderProfile: "zzz" },
        { providerProfiles: [{ uid: "x", name: "X", provider: { id: "i" } }], activeProviderProfile: null },
    ];
    for (const config of cases) {
        ensureProfiles(config, HELPERS);
        assert.ok(
            config.providerProfiles.some((p) => p.uid === config.activeProviderProfile),
            `실패: ${JSON.stringify(config)}`,
        );
    }
});

test("불변 조건: ensureProfiles는 저장된 중복 이름을 고친다", () => {
    const config = {
        providerProfiles: [
            { uid: "a", name: "같은이름", provider: { id: "x" } },
            { uid: "b", name: "같은이름", provider: { id: "y" } },
            { uid: "c", name: "같은이름 2", provider: { id: "z" } },
        ],
        activeProviderProfile: "a",
    };
    assert.equal(ensureProfiles(config, HELPERS), true);
    assert.deepEqual(
        config.providerProfiles.map((p) => p.name),
        ["같은이름", "같은이름 3", "같은이름 2"],
    );
    const snapshot = JSON.parse(JSON.stringify(config));
    assert.equal(ensureProfiles(config, HELPERS), false);
    assert.deepEqual(config, snapshot);
});

test("불변 조건: ensureProfiles 후 프로필 이름은 모두 다르다", () => {
    const config = {
        providerProfiles: [
            { uid: "a", name: "", provider: { id: "openai" } },
            { uid: "b", name: "", provider: { id: "openai" } },
            { uid: "c", name: "dup", provider: { id: "openai" } },
            { uid: "d", name: "dup", provider: { id: "openai" } },
        ],
        activeProviderProfile: "a",
    };
    ensureProfiles(config, HELPERS);
    const names = config.providerProfiles.map((p) => p.name);
    assert.equal(new Set(names).size, names.length, `이름=${JSON.stringify(names)}`);
    assert.deepEqual(names, ["openai", "openai 2", "dup", "dup 2"]);
});

test("activeProfile: 없으면 null", () => {
    assert.equal(activeProfile({}), null);
    assert.equal(activeProfile({ providerProfiles: [] }), null);
    assert.equal(activeProfile({ providerProfiles: [{ uid: "a" }], activeProviderProfile: "a" }).uid, "a");
});

test("syncActiveProfile: 활성 프로필에 현재 provider를 복사한다", () => {
    const config = {
        providerProfiles: [{ uid: "a", name: "A", provider: { id: "old" } }],
        activeProviderProfile: "a",
        provider: { id: "new", model: "m" },
    };
    syncActiveProfile(config);
    assert.equal(config.providerProfiles[0].provider.id, "new");
});

test("불변 조건: 프로필 provider는 config.provider와 참조를 공유하지 않는다", () => {
    const config = {
        providerProfiles: [{ uid: "a", name: "A", provider: { id: "p", model: "m" } }],
        activeProviderProfile: "a",
        provider: { id: "p", model: "m" },
    };
    syncActiveProfile(config);
    config.provider.model = "바뀜";
    assert.equal(config.providerProfiles[0].provider.model, "m", "깊은 복사가 깨짐");
});

test("activateProfile: 없는 uid는 false", () => {
    const config = { providerProfiles: [{ uid: "a", name: "A", provider: { id: "p" } }], activeProviderProfile: "a", provider: { id: "p" } };
    assert.equal(activateProfile(config, "없음"), false);
    assert.equal(config.activeProviderProfile, "a");
});

test("activateProfile: 전환 시 이전 provider를 저장하고 새 provider를 불러온다", () => {
    const config = {
        providerProfiles: [
            { uid: "a", name: "A", provider: { id: "p1", model: "m1" } },
            { uid: "b", name: "B", provider: { id: "p2", model: "m2" } },
        ],
        activeProviderProfile: "a",
        provider: { id: "p1", model: "수정됨" },
    };
    assert.equal(activateProfile(config, "b"), true);
    assert.equal(config.activeProviderProfile, "b");
    assert.deepEqual(config.provider, { id: "p2", model: "m2" });
    assert.deepEqual(config.providerProfiles[0].provider, { id: "p1", model: "수정됨" }, "떠나는 프로필에 편집 내용 저장");
});

test("addProfile: uid를 만들고 custom 표시", () => {
    const config = { providerProfiles: [] };
    const profile = addProfile(config, { name: "N", provider: { id: "p" }, custom: true });
    assert.equal(config.providerProfiles.length, 1);
    assert.ok(profile.uid);
    assert.equal(profile.custom, true);
    assert.equal(profile.name, "N");
});

test("addProfile: provider를 깊은 복사한다", () => {
    const config = { providerProfiles: [] };
    const provider = { id: "p", nested: { v: 1 } };
    const profile = addProfile(config, { name: "N", provider });
    provider.nested.v = 99;
    assert.equal(profile.provider.nested.v, 1);
});

test("removeProfile: 마지막 프로필은 지울 수 없다", () => {
    const config = { providerProfiles: [{ uid: "only" }], activeProviderProfile: "only" };
    assert.deepEqual(removeProfile(config, "only"), { error: "last_profile" });
});

test("removeProfile: 없는 uid는 not_found", () => {
    const config = { providerProfiles: [{ uid: "a" }, { uid: "b" }] };
    assert.deepEqual(removeProfile(config, "zzz"), { error: "not_found" });
});

test("removeProfile: 비활성 프로필을 지우면 nextUid는 null", () => {
    const config = { providerProfiles: [{ uid: "a" }, { uid: "b" }], activeProviderProfile: "a" };
    assert.deepEqual(removeProfile(config, "b"), { nextUid: null });
});

// 불변 조건: 활성 프로필을 지우면 다음 프로필로 즉시 옮겨간다.
test("불변 조건: removeProfile 후 활성 프로필이 존재한다", () => {
    for (let i = 0; i < 3; i++) {
        const config = {
            providerProfiles: [
                { uid: "a", provider: { id: "pa" } },
                { uid: "b", provider: { id: "pb" } },
                { uid: "c", provider: { id: "pc" } },
            ],
            activeProviderProfile: "a",
            provider: { id: "pa" },
        };
        const target = config.providerProfiles[i].uid;
        removeProfile(config, target);
        assert.ok(
            config.providerProfiles.some((p) => p.uid === config.activeProviderProfile),
            `i=${i}`,
        );
        assert.notEqual(config.activeProviderProfile, target);
        assert.deepEqual(config.provider, config.providerProfiles.find((p) => p.uid === config.activeProviderProfile).provider);
    }
});

test("removeProfile: 비활성 프로필 삭제는 활성 상태를 건드리지 않는다", () => {
    const config = {
        providerProfiles: [
            { uid: "a", provider: { id: "pa" } },
            { uid: "b", provider: { id: "pb" } },
        ],
        activeProviderProfile: "a",
        provider: { id: "pa" },
    };
    assert.deepEqual(removeProfile(config, "b"), { nextUid: null });
    assert.equal(config.activeProviderProfile, "a");
    assert.deepEqual(config.provider, { id: "pa" });
});

test("characterization: 활성 프로필을 지우면 바로 뒤 프로필로 옮긴다", () => {
    const config = {
        providerProfiles: [
            { uid: "a", name: "A", provider: { id: "pa" } },
            { uid: "b", name: "B", provider: { id: "pb" } },
            { uid: "c", name: "C", provider: { id: "pc" } },
        ],
        activeProviderProfile: "a",
        provider: { id: "pa" },
    };
    removeProfile(config, "a");
    assert.equal(config.activeProviderProfile, "b", "min(idx, length-1) 규칙");
    assert.deepEqual(config.provider, { id: "pb" });
});
