import { err, ok, type Result } from "neverthrow";
import type { EventDef } from "../events";
import { LogLevel } from ".";
import { compare as semverCompare, valid as semverParse } from "semver";
import { EVENT_BUS } from "../events/bus";

export type Migration = {
    version: string;
    description?: string;
    migrate(data: Record<string, any>): Result<void, string> | void;
}

export type MigrationError =
    | { error: "noData" }
    | { error: "noVersion" }
    | { error: "noMigrateDownwards"; from: string; to: string }
    | { error: "stepFailed"; version: string; reason: string };

export function migrate(
    toVersion: string,
    data: Record<string, any> | null | undefined,
    migrations: readonly Migration[],
): Result<Record<string, any>, MigrationError> {
    if (!data) return err({ error: "noData" });
    const result = structuredClone(data);

    let currVersion = semverParse(data.version);
    if (!currVersion) {
        EVENT_BUS.emit('app/migrations/cannot_migrate', { reason: "version_not_found" });
        return err({ error: "noVersion" });
    }
    if (semverCompare(currVersion, toVersion) > 0) {
        EVENT_BUS.emit('app/migrations/cannot_migrate', { reason: "downwards", from: currVersion, to: toVersion });
        return err({ error: "noMigrateDownwards", from: currVersion, to: toVersion });
    }

    for (const migration of migrations.toSorted((a, b) => semverCompare(a.version, b.version))) {
        const evtData = { from: currVersion, to: migration.version, migration };
        EVENT_BUS.emit('app/migrations/check', evtData);

        if (semverCompare(migration.version, currVersion) <= 0) continue;
        if (semverCompare(migration.version, toVersion) > 0) break;

        EVENT_BUS.emit('app/migrations/apply', evtData);
        const stepRes = migration.migrate(result);
        if (stepRes?.isErr()) {
            return err({ error: "stepFailed", version: migration.version, reason: stepRes.error });
        }
        currVersion = migration.version;
    }
    EVENT_BUS.emit('app/migrations/migrated', {
        from: data.version,
        to: toVersion,
    });
    result.version = toVersion;
    return ok(result);
}


export type FieldPath = string;
export type MoveOptions = {
    createIntermediate: boolean;
};

export function moveField(
    data: Record<string, any>,
    fromPath: FieldPath,
    toPath: FieldPath,
    opts?: MoveOptions
): Result<void, string> {
    const fromParts = fromPath.split(".");
    const toParts = toPath.split(".");
    const fromKey = fromParts.pop()!;
    const toKey = toParts.pop()!;
    EVENT_BUS.emit('app/migrations/field_move', { fromPath, toPath });

    const fromParent = navigate(data, fromParts);
    if (!fromParent || !(fromKey in fromParent)) {
        EVENT_BUS.emit('app/migrations/field_move_skipped', { fromPath, toPath, reason: "source_not_found" });
        return ok();
    }

    const createIntermediate = opts?.createIntermediate ?? true;
    let toParent: Record<string, any>;
    if (createIntermediate) {
        toParent = ensurePath(data, toParts);
    } else {
        const parent = navigate(data, toParts);
        if (!parent) {
            return err(`Cannot rename to '${toPath}': parent path does not exist, and createIntermediate was specified as false.`);
        }
        toParent = parent;
    }
    if (toKey in toParent) {
        return err(`Cannot rename to '${toPath}': destination already exists`);
    }

    toParent[toKey] = fromParent[fromKey];
    delete fromParent[fromKey];
    return ok();
}

export function deleteField(data: Record<string, any>, path: FieldPath): void {
    const parts = path.split(".");
    const key = parts.pop()!;

    const parent = navigate(data, parts);
    if (!parent || !(key in parent)) {
        EVENT_BUS.emit('app/migrations/field_delete_skipped', { path, reason: "path_not_found" });
        return;
    }

    delete parent[key];
}

function navigate(obj: any, pathParts: string[]): Record<string, any> | null {
    let current = obj;
    for (const part of pathParts) {
        if (typeof current !== "object" || current === null || !(part in current)) {
            return null;
        }
        current = current[part];
    }
    return current;
}

function ensurePath(obj: any, pathParts: string[]): Record<string, any> {
    let current = obj;
    for (const part of pathParts) {
        if (typeof current !== "object" || current === null) {
            current = {};
        }
        if (!(part in current)) {
            current[part] = {};
        }
        current = current[part];
    }
    return current;
}

type CommonData = {from: string, to: string};
type MoveFieldData = { fromPath: FieldPath; toPath: FieldPath };

export const EVENTS = [
    {
        key: 'app/migrations/cannot_migrate',
        dataSchema: {} as { reason: "version_not_found" } | (CommonData & { reason: "downwards" }),
        description: "Cannot migrate preferences",
        level: LogLevel.Warning,
    },
    {
        key: 'app/migrations/migrated',
        dataSchema: {} as CommonData,
        description: 'Finished migrating',
        level: LogLevel.Debug,
    },
    {
        key: 'app/migrations/check',
        dataSchema: {} as CommonData & { migration: Migration },
        description: 'Checking migration',
        level: LogLevel.Debug,
    },
    {
        key: 'app/migrations/apply',
        dataSchema: {} as CommonData & { migration: Migration },
        description: 'Applying migration',
        level: LogLevel.Debug,
    },
    {
        key: 'app/migrations/field_move',
        dataSchema: {} as MoveFieldData,
        description: 'Moving migration field',
        level: LogLevel.Verbose,
    },
    {
        key: 'app/migrations/field_move_skipped',
        dataSchema: {} as MoveFieldData & { reason: "source_not_found" },
        description: 'Skipped migration field move',
        level: LogLevel.Debug,
    },
    {
        key: 'app/migrations/field_delete_skipped',
        dataSchema: {} as { path: FieldPath; reason: "path_not_found" },
        description: 'Skipped migration field delete',
        level: LogLevel.Debug,
    },
] as const satisfies EventDef<'app/migrations'>[];
