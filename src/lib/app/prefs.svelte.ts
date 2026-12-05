import z, { ZodError } from "zod";
import { zOpenRouterPrefs } from "./engines/llm/openrouter.svelte";
import { zOpenAIPrefs } from "./engines/llm/openai.svelte";
import { zRandyPrefs, ENGINE_ID as RANDY_ID } from "./engines/randy.svelte";
import { toast } from "svelte-sonner";
import { APP_VERSION, formatZodError, jsonParse, safeParse, LogLevel } from "./utils";
import { migrate, moveField, type Migration } from "./utils/migrations";
import { err, ok, type Result } from "neverthrow";
import type { EventDef } from "./events";
import { sensitiveStrings } from "./events/sensitive";
import { EVENT_BUS } from "./events/bus";

export const USER_PREFS = "userPrefs";

export class UserPrefs {
    #data: UserPrefsData;
    #saveTimer: ReturnType<typeof setTimeout> | undefined;
    #pendingSave: string | null = null;

    loadError: string | null = $state(null);

    constructor(loadRes: Result<UserPrefsData, string>) {
        this.#data = $state(null!);
        // data gets set before effect runs (we don't save defaults over)
        if (loadRes.isErr()) {
            this.loadError = loadRes.error;
            this.setData(zUserPrefs.decode({}));
        } else {
            this.setData(zUserPrefs.decode(loadRes.value));
        }

        if (typeof addEventListener === "function") {
            addEventListener("pagehide", () => this.flushSave());
        }
        $effect(() => {
            if (this.loadError) {
                EVENT_BUS.emit('app/prefs/save/cancelled_due_to_load_error');
                return;
            }
            // Read #data synchronously inside the effect so Svelte tracks all nested fields.
            this.#scheduleSave(JSON.stringify(this.#data));
        });
    }
    /** A **non-reactive deep copy** of the current data. */
    get data() {
        return structuredClone($state.snapshot(this.#data));
    }
    get app() {
        return this.#data.app;
    }
    get api() {
        return this.#data.api;
    }
    get engines() {
        return this.#data.engines;
    }
    get dev() {
        return this.#data.dev;
    }
    /** Configured secrets such as API keys, to scrub from anything that leaves the app. */
    get secrets() {
        return sensitiveStrings(zUserPrefs, this.#data);
    }

    static async loadData(): Promise<Result<UserPrefsData, string>> {
        const dataStr = localStorage.getItem(USER_PREFS) ?? "{}";
        const lsRes = jsonParse(dataStr);
        if (lsRes.isErr()) {
            return err(`JSON failed: ${lsRes.error}`);
        }
        const data = lsRes.value;

        const migrated = migrate(APP_VERSION, data, MIGRATIONS);
        if (migrated.isErr() && migrated.error.error === "stepFailed") {
            return err(`Migration to ${migrated.error.version} failed: ${migrated.error.reason}`);
        }

        const parsed = zUserPrefs.safeParse(migrated.unwrapOr(data));
        // most fields have defaults, so this should only fail in extreme cases
        if (!parsed.success) {
            const zodError = parsed.error;
            const errorMessage = `Validation failed:\n${formatZodError(zodError).join("\n")}`;

            EVENT_BUS.emit("app/prefs/load/parse_failed", { error: zodError });

            return err(errorMessage);
        }

        EVENT_BUS.emit("app/prefs/load/success");

        // TODO: dedicated thing for fixups
        if (!Reflect.has(parsed.data.engines, parsed.data.app.selectedEngine)) {
            EVENT_BUS.emit("app/prefs/fixups/selected_engine_not_found", { engineId: parsed.data.app.selectedEngine });

            parsed.data.app.selectedEngine = RANDY_ID;
            toast.warning("Selected engine not found, defaulting to Randy", {
                dismissable: true,
                closeButton: true,
                id: "prefs-selected-engine-not-found",
                position: "top-center",
                action: {
                    label: "OK",
                    onClick: () => {
                        toast.dismiss("prefs-selected-engine-not-found");
                    }
                }
            });
        }
        return ok(parsed.data);
    }

    #scheduleSave(serialized: string) {
        this.#pendingSave = serialized;
        clearTimeout(this.#saveTimer);
        this.#saveTimer = setTimeout(() => this.flushSave(), 250);
    }

    flushSave() {
        clearTimeout(this.#saveTimer);
        this.#saveTimer = undefined;
        if (this.#pendingSave === null) return;
        const contents = this.#pendingSave;
        this.#pendingSave = null;
        if (this.loadError) return;
        this.write(contents);
        EVENT_BUS.emit('app/prefs/save/success');
    }

    async save() {
        if (this.loadError) {
            EVENT_BUS.emit('app/prefs/save/cancelled_due_to_load_error');
            return;
        }
        clearTimeout(this.#saveTimer);
        this.#saveTimer = undefined;
        this.#pendingSave = null;
        this.write(JSON.stringify(this.#data));
        EVENT_BUS.emit('app/prefs/save/success');
    }

    private async write(contents: string) {
        localStorage.setItem(USER_PREFS, contents);
    }

    public getGamePrefs(game: string) {
        return this.api.games[game] ??= zGamePrefs.decode({});
    }

    public setAutoActIntervals(data: unknown) {
        return safeParse(zAutoActPrefs, data)
            .andTee(intervals => this.app.autoAct = intervals);
    }

    public importData(data: unknown) {
        if (typeof data !== "object" || data === null) return err(`Validation failed: Must be a JSON object`);

        const migrated = migrate(APP_VERSION, data as Record<string, unknown>, MIGRATIONS);
        if (migrated.isErr() && migrated.error.error === "stepFailed") {
            return err(`Migration to ${migrated.error.version} failed: ${migrated.error.reason}`);
        }

        return safeParse(zUserPrefs, migrated.unwrapOr(data as Record<string, unknown>))
            .map(d => this.setData(d))
            .mapErr(e => `Validation failed. Errors:\n\t${formatZodError(e).join("\n\t")}`)
            .andTee(() => this.loadError = null);
    }

    private setData(data: UserPrefsData) {
        this.#data = data;
    }
}

// Keep delays within the timer's signed 32-bit range.
const zAutoActInterval = z.number().int().positive().max(2_147_483_647);
export const zAutoActPrefs = z.strictObject({
    tryInterval: zAutoActInterval.prefault(5000),
    forceInterval: zAutoActInterval.prefault(30000),
}).refine(data => data.forceInterval >= data.tryInterval, {
    message: "Force interval must be at least the try interval",
    path: ["forceInterval"],
});

export const zUpdatePrefs = z.strictObject({
    skipUpdateVersion: z.string().nullish(),
    autoCheckInterval: z.enum([
        // all automatic update checks are done once on launch
        "everyLaunch", "daily", "weekly", "monthly", "off"
    ]).fallback("daily").field({
        title: "Automatically check for updates on app launch",
        options: { everyLaunch: "Every launch", daily: "Daily", weekly: "Weekly", monthly: "Monthly", off: "Never" },
    }),
    lastCheckedAt: z.number().nullish(),
    channel: z.enum(["stable", "prerelease"]).fallback("stable").field({
        title: "Update channel",
        options: { stable: "Stable", prerelease: "Pre-release" },
    }),
});

export const zAppPrefs = z.strictObject({
    theme: z.enum(["system", "light", "dark"]).fallback("system"),
    selectedEngine: z.string().fallback(RANDY_ID),
    ctxInputSilent: z.boolean().fallback(false),
    manualSendSchemaCollapsed: z.boolean().fallback(true),
    hideSensitiveInfo: z.boolean().fallback(true).field({
        title: "Hide sensitive info",
        description: "Blur potentially sensitive event data in the event log",
    }),
    batterySaver: z.boolean().fallback(false).field({
        title: "Battery saver",
        description: "Reduces animations and visual effects to help save battery power.",
    }),
    autoAct: zAutoActPrefs.prefault({}),
    actionListDensity: z.enum(["default", "compact"]).fallback("default").field({
        title: "Action list density",
        options: { default: "Default", compact: "Compact" },
    }),
    rawSendSelectedPreset: z.enum(["empty", "action", "actions/reregister_all", "shutdown/graceful", "shutdown/immediate"]).fallback("empty"),
    character: z.strictObject({
        characterId: z.string().fallback("gary"),
        displayName: z.string().fallback("Gary"),
    }).prefault({}),
    dashboard: z.strictObject({
        sidebars: z.strictObject({
            leftCollapsed: z.boolean().fallback(false),
            rightCollapsed: z.boolean().fallback(false),
        }).prefault({}),
    }).prefault({}),
    systemPrompt: z.string().nullish(),
    joyless: z.boolean().fallback(false),
    garyGoldMembershipEndsAfter: z.number().nullish(),
    updates: zUpdatePrefs.prefault({}),
});

/** Overrides for developing and screenshotting the app. Settings shows them only in dev builds. */
export const zDevPrefs = z.strictObject({
    aprilFools: z.enum(["auto", "on", "off"]).fallback("auto").field({
        title: "April Fools",
        options: { auto: "Default", on: "Always", off: "Never" },
    }),
    platform: z.enum(["auto", "windows", "linux"]).fallback("auto").field({
        title: "Platform",
        description: "Draws the window controls of this platform instead of the one Gary runs on.",
        options: { auto: "Default", windows: "Windows", linux: "Linux" },
    }),
});

export const zGamePrefs = z.strictObject({
    diagnostics: z.strictObject({
        suppressions: z.array(z.string()).prefault([]),
    }).prefault({}),
}).prefault({});

export const zApiCompatibilityPrefs = z.strictObject({
    sendV1ReregisterAll: z.boolean().fallback(true),
}).prefault({});

export const zServerPrefs = z.strictObject({
    port: z.coerce.number().int().min(1024).max(65535).fallback(8000).field({
        title: "Port",
        placeholder: "Port (default 8000)",
    }),
    bindAllInterfaces: z.boolean().fallback(false).field({
        title: "Allow connections from other devices",
        description: "Lets integrations outside this computer connect to Gary. Use this computer's network address and port. Only enable this on networks you trust.",
    }),
    startOnLaunch: z.boolean().fallback(false).field({
        title: "Start server on launch",
    }),
    // TODO: server behavior toggles (e.g. conflict resolution)
});

export const zApiPrefs = z.strictObject({
    server: zServerPrefs.prefault({}),
    compatibility: zApiCompatibilityPrefs,
    games: z.record(z.string(), zGamePrefs.optional()).prefault({}),
});

// TODO: $env:MY_ENV_VAR

export const zUserPrefs = z.strictObject({
    version: z.string().prefault(APP_VERSION),
    app: zAppPrefs.prefault({}),
    api: zApiPrefs.prefault({}),
    dev: zDevPrefs.prefault({}),
    engines: z.object({
        randy: zRandyPrefs.prefault({}),
        openRouter: zOpenRouterPrefs.prefault({})
    })
    .catchall(zOpenAIPrefs) // all others are OpenAI-compatible
    // first-time defaults
    .prefault(() => ({
        ollama: zOpenAIPrefs.decode({
            name: "Ollama",
            serverUrl: "http://localhost:11434/v1",
            apiKey: "",
        }),
        lmstudio: zOpenAIPrefs.decode({
            name: "LMStudio",
            serverUrl: "http://localhost:1234/v1",
            apiKey: "",
        }),
    })),
});

export type UserPrefsData = z.infer<typeof zUserPrefs>;
export type AppPrefs = z.infer<typeof zAppPrefs>;
export type ApiPrefs = z.infer<typeof zApiPrefs>;

export const LOCAL_SERVER_HOST = "127.0.0.1";
export const ALL_INTERFACES_SERVER_HOST = "0.0.0.0";

export function getServerBindHost(serverPrefs: ApiPrefs["server"]): string {
    return serverPrefs.bindAllInterfaces ? ALL_INTERFACES_SERVER_HOST : LOCAL_SERVER_HOST;
}

const MIGRATIONS: Migration[] = [
    {
        version: "1.0.0-beta.2",
        description: "created .api and moved .server into it (.server.port -> .api.server.port)",
        migrate(data) {
            return moveField(data, "server", "api.server");
        }
    },
];

export const EVENTS = [
    {
        key: 'app/prefs/load/parse_failed',
        dataSchema: z.object({
            error: z.instanceof(ZodError).transform(e => e as ZodError<UserPrefsData>),
        }),
        description: "User prefs failed validation during load",
        level: LogLevel.Error,
    },
    {
        key: 'app/prefs/load/success',
        description: "User prefs loaded successfully",
        level: LogLevel.Debug,
    },
    {
        key: 'app/prefs/fixups/selected_engine_not_found',
        dataSchema: z.object({
            engineId: z.string(),
        }),
        description: "Saved 'selected engine ID' not found, defaulting to Randy",
        level: LogLevel.Warning,
    },
    {
        key: 'app/prefs/save/cancelled_due_to_load_error',
        description: "Backed out of saving due to current load error",
        level: LogLevel.Info,
    },
    {
        key: 'app/prefs/save/success',
        description: "User prefs saved successfully",
        level: LogLevel.Debug,
    },
    {
        key: 'app/prefs/import/failed',
        description: "User prefs import failed",
        level: LogLevel.Error,
    },
] as const satisfies EventDef<'app/prefs'>[];
