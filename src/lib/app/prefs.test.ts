import { afterEach, describe, expect, test, vi } from "vitest";
import { migrate } from "./utils/migrations";
import { UserPrefs, zUserPrefs } from "./prefs.svelte";
import { ok } from "neverthrow";

describe("migrate", () => {
    const migrations = [
        { version: "1.1.0", migrate(data: any) { data.order.push("first"); } },
        { version: "1.5.0", migrate(data: any) { data.order.push("second"); } },
        { version: "2.0.0", migrate(data: any) { data.order.push("third"); } },
    ];

    test("applies the required migration chain in version order", () => {
        const reversed = migrations.toReversed();
        const result = migrate("2.0.0", { version: "1.0.0", order: [] }, reversed);

        expect(result._unsafeUnwrap()).toStrictEqual({
            version: "2.0.0",
            order: ["first", "second", "third"],
        });
        expect(reversed.map(m => m.version)).toStrictEqual(["2.0.0", "1.5.0", "1.1.0"]);
    });

    test("starts after the persisted version and stops at the target version", () => {
        const result = migrate("1.5.0", { version: "1.1.0", order: [] }, migrations);

        expect(result._unsafeUnwrap()).toStrictEqual({ version: "1.5.0", order: ["second"] });
    });

    test("does not mutate persisted data", () => {
        const data = { version: "1.0.0", order: [] as string[] };

        const result = migrate("1.1.0", data, migrations)._unsafeUnwrap();

        expect(result).not.toBe(data);
        expect(data).toStrictEqual({ version: "1.0.0", order: [] });
    });

    test("returns typed errors for absent, unversioned, or newer data", () => {
        expect(migrate("2.0.0", null, migrations)._unsafeUnwrapErr()).toStrictEqual({ error: "noData" });
        expect(migrate("2.0.0", undefined, migrations)._unsafeUnwrapErr()).toStrictEqual({ error: "noData" });
        expect(migrate("2.0.0", { order: [] }, migrations)._unsafeUnwrapErr()).toStrictEqual({ error: "noVersion" });
        expect(migrate("2.0.0", { version: "invalid", order: [] }, migrations)._unsafeUnwrapErr())
            .toStrictEqual({ error: "noVersion" });
        expect(migrate("1.0.0", { version: "2.0.0", order: [] }, migrations)._unsafeUnwrapErr())
            .toStrictEqual({ error: "noMigrateDownwards", from: "2.0.0", to: "1.0.0" });
    });
});

describe("auto-act preferences", () => {
    afterEach(() => vi.unstubAllGlobals());

    test("loads preferences saved before auto-act intervals existed", async () => {
        vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ version: "1.0.0-beta.1", app: { theme: "dark" } }) });
        expect((await UserPrefs.loadData()).isOk()).toBe(true);
    });

    test.each([
        { tryInterval: 0, forceInterval: 30000 },
        { tryInterval: -1, forceInterval: 30000 },
        { tryInterval: 1000, forceInterval: 0 },
        { tryInterval: 1000, forceInterval: -1 },
        { tryInterval: 5000, forceInterval: 4999 },
        { tryInterval: 0.5, forceInterval: 30000 },
        { tryInterval: 5000, forceInterval: 2_147_483_648 },
    ])("rejects invalid intervals through edits, imports, and loads: %j", async intervals => {
        const prefs = new UserPrefs(ok(zUserPrefs.decode({})));
        const before = prefs.data;
        const imported = { ...before, app: { ...before.app, autoAct: intervals } };
        vi.stubGlobal("localStorage", { getItem: () => JSON.stringify(imported) });

        expect(prefs.setAutoActIntervals(intervals).isErr()).toBe(true);
        expect(prefs.importData(imported).isErr()).toBe(true);
        expect((await UserPrefs.loadData()).isErr()).toBe(true);
        expect(prefs.data).toEqual(before);
    });
});
