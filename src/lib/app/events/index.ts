import type z from "zod";
import { LogLevel, type UnwrapZod } from "#lib/app/utils/index.js";
import type { ToastOptions } from "#lib/app/utils/reporting.js";
import { EVENTS as WS_SERVER_EVENTS, DISPLAY as WS_SERVER_DISPLAY } from "#lib/app/server-manager.svelte.js";
import { EVENTS as PREFS_EVENTS } from "#lib/app/prefs.svelte.js";
import { EVENTS as SESSION_EVENTS, DISPLAY as SESSION_DISPLAY } from "#lib/app/session.svelte.js";
import { EVENTS as CONN_EVENTS, DISPLAY as CONN_DISPLAY } from "#lib/api/connection.js";
import { EVENTS as CLIENT_GAME_EVENTS, DISPLAY as CLIENT_GAME_DISPLAY } from "#lib/api/client-game.js";
import { EVENTS as DIAG_EVENTS, DISPLAY as DIAG_DISPLAY } from "#lib/api/game-diagnostics.svelte.js";
import { EVENTS as GAME_EVENTS, DISPLAY as GAME_DISPLAY } from "#lib/api/game.svelte.js";
import { EVENTS as REGISTRY_EVENTS, DISPLAY as REGISTRY_DISPLAY } from "#lib/api/registry.svelte.js";
import { EVENTS as MIGRATIONS_EVENTS } from "#lib/app/utils/migrations.js";
import { ACT_EVENTS } from "#lib/app/engines/index.svelte.js";
import { EVENTS as SCHED_EVENTS, DISPLAY as SCHED_PRESENT } from "#lib/app/scheduler.svelte.js";
import { EVENTS as UPDATER_EVENTS, DISPLAY as UPDATER_DISPLAY } from "#lib/app/updater.svelte.js";
import { EVENTS as LLM_EVENTS } from "#lib/app/engines/llm/openai.svelte.js";
import { EVENTS as UI_EVENTS, DISPLAY as UI_DISPLAY } from "#lib/ui/events.js";
import { redactSensitiveData, scrubSecrets } from "./sensitive";
export { hasSensitiveSchemaField } from "./sensitive";

export interface EventDef<Prefix extends string = ''> {
    /** Unique key signifying the event type.
     * Convention is to format it like a tree path, e.g. `app/scheduler/idle/poke`.
    */
    key: Prefix extends '' ? string : `${Prefix}/${string}`;
    /** Schema for the event's data.  
     * This can be either a `z.object({...})` or `{} as MyType` (a type system trick).  
     * We only really care about the type (it's defined `as const` for inference)
     * so in simple situations `{} as MyType` will work fine.  
     * Use zod if you need to annotate fields (e.g. `.default()` or `.sensitive()`).
    */
    dataSchema?: z.ZodType | any;
    description?: string;
    /** Log level for the event, fixed or computed from its data. Used for display (toasts, event log). */
    level?: LogLevel | ((data: any) => LogLevel); // default Info
    /** The reporter never toasts this event: the emitter shows its own toast, or it happens too often to toast. */
    silent?: boolean;
}

// if not defined, defaults to eventDescription
export type EventPresenter<K extends EventKey> = (data: EventData<K>) => ToastOptions;

export type Keys<E extends EventDef[]> = E[number]['key'];
export type PresentDefs<K extends EventKey> = {
    [k in K]?: EventPresenter<k>
};

export const EVENTS = [
    {
        key: 'test1',
        dataSchema: null,
        level: LogLevel.Verbose,
    },
    {
        key: 'test2',
        level: LogLevel.Verbose,
    },
    {
        key: 'test3',
        dataSchema: {} as never,
        level: LogLevel.Verbose,
    },
    ...WS_SERVER_EVENTS,
    ...PREFS_EVENTS,
    ...SESSION_EVENTS,
    ...CONN_EVENTS,
    ...CLIENT_GAME_EVENTS,
    ...DIAG_EVENTS,
    ...GAME_EVENTS,
    ...REGISTRY_EVENTS,
    ...MIGRATIONS_EVENTS,
    ...SCHED_EVENTS,
    ...ACT_EVENTS,
    ...UPDATER_EVENTS,
    ...LLM_EVENTS,
    ...UI_EVENTS,
] as const satisfies EventDef[];

export type Events = typeof EVENTS[number];
export type EventKey = Events['key'];

export const EVENTS_BY_KEY = Object.fromEntries(
    EVENTS.map(d => [d.key, d]) as [EventKey, EventDef][]
) as { [K in EventKey]: EventByKey<K> };

export type EventByKey<K extends EventKey> = Extract<Events, { key: K }>;

export function eventLevel(event: EventInstance<EventKey>): LogLevel {
    const level = (EVENTS_BY_KEY[event.key] as EventDef).level ?? LogLevel.Info;
    return typeof level === "function" ? level(event.data) : level;
}

export type EventData<K extends EventKey> = 'dataSchema' extends keyof EventByKey<K>
    ? UnwrapZod<EventByKey<K>['dataSchema']>
    : never;

export type DatalessKey = Extract<Events, { key: EventKey, dataSchema?: never }>['key'];
export type HasDataKey = Exclude<EventKey, DatalessKey>;

export type EventInstances = {
    [K in EventKey]: {
        readonly id: string,
        readonly timestamp: number,
        readonly key: K,
        readonly data: EventData<K>,
    }
}[EventKey];

export type EventInstance<K extends EventKey> = Extract<EventInstances, { key: K }>;

/** A copy of the event that is safe to export (clipboard, MCP): sensitive fields are redacted. */
export function redactEvent<E extends EventInstance<EventKey>>(event: E): E {
    return { ...event, data: redactSensitiveData((EVENTS_BY_KEY[event.key] as EventDef).dataSchema, event.data) };
}

/** `JSON.stringify` replacer for exported event data: keeps error details and scrubs `secrets` from strings. */
export function exportReplacer(secrets: readonly string[]) {
    return (_key: string, value: unknown) => {
        if (value instanceof Error) {
            return {
                name: value.name,
                message: value.message,
                stack: value.stack,
            };
        }
        if (typeof value === "string") return scrubSecrets(value, secrets);
        return value;
    };
}

export const EVENTS_DISPLAY = {
    ...WS_SERVER_DISPLAY,
    ...SESSION_DISPLAY,
    ...CONN_DISPLAY,
    ...CLIENT_GAME_DISPLAY,
    ...DIAG_DISPLAY,
    ...GAME_DISPLAY,
    ...REGISTRY_DISPLAY,
    ...SCHED_PRESENT,
    ...UPDATER_DISPLAY,
    ...UI_DISPLAY,
} as PresentDefs<EventKey>;
