import { v4 as uuid4 } from "uuid";
import * as z from 'zod';
import { zConst } from "#lib/app/utils/index.js";

export const zAction = z.strictObject({
    name: z.string().nonempty(),
    description: z.string().optional(),
    schema: z.record(z.string(), z.any()).nullish(),
});

export type Action = z.infer<typeof zAction>;

export const FORCE_PRIORITY = {
    low: 0,
    medium: 1,
    high: 2,
    critical: 3,
} as const;

export type ForcePriority = keyof typeof FORCE_PRIORITY;

export const zGameMessageBase = z.strictObject({
    game: z.string().nonempty(),
    // *technically* an error to include this in dataless messages, but we ball
    // (e.g. Abandoned Pub sends `startup` with `data: {}`)
    data: z.object().nullish(),
});

export const zStartup = z.strictObject({
    ...zGameMessageBase.shape,
    command: zConst("startup"),
});

export const zContext = z.strictObject({
    ...zGameMessageBase.shape,
    command: zConst("context"),
    data: z.strictObject({
        message: z.string(),
        silent: z.boolean(),
    }),
});

export const zSpeechStarted = z.strictObject({
    ...zGameMessageBase.shape,
    command: zConst("speech/started"),
    data: z.strictObject({
        id: z.string().nonempty().max(256),
        speaker: z.string().max(200),
        text: z.string().max(4000).optional(),
        expected_duration_ms: z.int().min(0).max(600_000).optional(),
        reply: z.enum(["never", "maybe", "always"]).default("maybe"),
        responder: z.string().optional(),
    }),
});

export const zSpeechEnded = z.strictObject({
    ...zGameMessageBase.shape,
    command: zConst("speech/ended"),
    data: z.strictObject({
        id: z.string().nonempty().max(256),
    }),
});

export const zRegisterActions = z.strictObject({
    ...zGameMessageBase.shape,
    command: zConst("actions/register"),
    data: z.strictObject({
        actions: z.array(zAction),
    }),
});

export const zUnregisterActions = z.strictObject({
    ...zGameMessageBase.shape,
    command: zConst("actions/unregister"),
    data: z.strictObject({
        action_names: z.array(z.string()),
    }),
});

export const zForceAction = z.strictObject({
    ...zGameMessageBase.shape,
    command: zConst("actions/force"),
    data: z.strictObject({
        state: z.string().optional(),
        query: z.string(),
        ephemeral_context: z.boolean().optional(), // default false
        action_names: z.array(z.string()),
        priority: z.enum(["low", "medium", "high", "critical"]).fallback("low"), // theoretically optional (default "low") but spec doesn't say so
    }),
});

export const zActionResult = z.strictObject({
    ...zGameMessageBase.shape,
    command: zConst("action/result"),
    data: z.strictObject({
        id: z.string(),
        success: z.boolean(),
        message: z.string().optional(),
    }),
});

export const zShutdownReady = z.strictObject({
    ...zGameMessageBase.shape,
    command: zConst("shutdown/ready"),
});

export const zGameMessage = z.discriminatedUnion("command", [
    zStartup,
    zContext,
    zSpeechStarted,
    zSpeechEnded,
    zRegisterActions,
    zUnregisterActions,
    zForceAction,
    zActionResult,
    zShutdownReady,
]);

export type Startup = z.infer<typeof zStartup>;
export type Context = z.infer<typeof zContext>;
export type SpeechStarted = z.infer<typeof zSpeechStarted>;
export type SpeechEnded = z.infer<typeof zSpeechEnded>;
export type RegisterActions = z.infer<typeof zRegisterActions>;
export type UnregisterActions = z.infer<typeof zUnregisterActions>;
export type ForceAction = z.infer<typeof zForceAction>;
export type ActionResult = z.infer<typeof zActionResult>;
export type ShutdownReady = z.infer<typeof zShutdownReady>;

export type GameMessage = z.infer<typeof zGameMessage>;

// Neuro messages

export const zStartupAck = z.strictObject({
    command: zConst("startup"),
    data: z.strictObject({
        session: z.strictObject({
            sessionId: z.string(),
            characterId: z.string(),
            displayName: z.string(),
        }),
    }),
});

export const zActData = z.strictObject({
    id: z.string().default(uuid4),
    name: z.string().nonempty(),
    data: z.string().nullish(),
});
export const zAct = z.strictObject({
    command: zConst("action"),
    data: zActData,
});

export const zReregisterAll = z.strictObject({
    command: zConst("actions/reregister_all"),
})

export const zSpeechFinished = z.strictObject({
    command: zConst("speech_finished"),
    data: z.strictObject({
        isFinal: z.boolean(),
        cancelled: z.boolean().optional(),
        reason: z.string().optional(),
    }),
});

export const zNeuroMessage = z.discriminatedUnion("command", [
    zStartupAck,
    zAct,
    zReregisterAll,
    zSpeechFinished,
])

export type StartupAck = z.infer<typeof zStartupAck>;
export type Act = z.infer<typeof zAct>;
export type ActData = z.infer<typeof zActData>;
export type ReregisterAll = z.infer<typeof zReregisterAll>;
export type SpeechFinished = z.infer<typeof zSpeechFinished>;
export type NeuroMessage = z.infer<typeof zNeuroMessage>;
