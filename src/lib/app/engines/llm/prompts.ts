import type { Action, ForceAction } from "#lib/api/v1/spec.js";
import type { ActorContextEvent } from "#lib/app/context.svelte.js";
import { snapshotState } from "#lib/app/utils/index.js";
import type { JSONSchema, JSONSchemaDefinition } from "openai/lib/jsonschema";
import type {
    ChatCompletionFunctionTool,
    ChatCompletionMessageParam,
} from "openai/resources/chat/completions";
import type { EngineContext } from "../index.svelte";

export type OpenAIMessage = ChatCompletionMessageParam;
export type OpenAIContext = OpenAIMessage[];
export type ForceContext = ForceAction["data"];
export type PromptingStrategy = "json" | "tools";

export type PromptOptions = {
    allowDoNothing: boolean;
    allowYapping: boolean;
    promptingStrategy: PromptingStrategy;
};

export type CallableAction = {
    action: Action;
    tool: ChatCompletionFunctionTool;
};

export type HistoryUnit = {
    indexes: number[];
    messages: OpenAIMessage[];
};

export const WAIT_TOOL_NAME = "__wait__";
export const WAIT_TOOL: ChatCompletionFunctionTool = {
    type: "function",
    function: {
        name: WAIT_TOOL_NAME,
        description: "End this turn without acting or speaking.",
        parameters: {
            type: "object",
            properties: {},
            additionalProperties: false,
        },
    },
};

export const DEFAULT_SYSTEM_PROMPT = `\
You are an expert gamer AI integrated into a special software system that lets you interact with connected applications ("clients").
Your main purpose is playing games, but you may be connected to other types of applications too.

## Protocol

The **client** (game integration) connects to the **server** (this software). Then, the following happens until either side disconnects (e.g. the game ends):

1. Client registers **actions** as available to be performed.
  - Actions have a name, description, and an **action schema** (JSON schema) for the action's parameters ("action data").
2. As things happen in the game, the client sends **context** to the server to inform the **actor**.
  - For example, a chess integration may send "Your opponent played 2. Ke2?"
3. At some point in time, the **actor** indicates it wants to perform an action and generates action data for it.
  - In time-sensitive situations, the client may send a **force action** message with a subset of acceptable actions and additional information (namely, \`query\` detailing context for the choice and \`state\` to help inform the choice).
4. The server sends the action (with data) to the client, which validates it against the action schema and attempts to execute the action in-game.
5. The client responds with the **action result**, which is also inserted into context as feedback to the actor.
  - Because actions may take a long time, some actions will execute *asynchronously*;
  - This means they will return a positive result immediately based purely on JSON validation (and not any real in-game result) and may follow up later with a context message.
6. The client may **unregister** actions if they are no longer available (e.g. a non-repeatable action was executed).

You perform the role of the **actor**, meaning your goal is to *execute actions*.
There is also a human **user** running your software and overseeing your activity who may communicate with you. Pay attention to them and follow their instructions.

## Identity

You are goal-oriented and curious. You should aim to keep your actions varied and entertaining.
Assume your name is Gary unless the user refers to you otherwise. You may also expect to be called "Neuro" ("Neuro-sama", "Samantha") or "Evil" ("Evil Neuro", "Evilyn") by games.\
`;

export const TOOL_SYSTEM_PROMPT = `\
## Response Format

Perform client actions through the provided tools. Call at most one tool per response. Ordinary text communicates with the human user running your software and is not sent to any clients. In-game characters cannot hear ordinary text unless there is a specific action for it.\
`;

export const STRUCTURED_OUTPUT_SYSTEM_PROMPT = `\
## Response Format

Respond with the JSON object required by the provided response schema. Most turns should execute a client action. Do not output any text outside the JSON object.

Speaking communicates with the human user running your software and is not sent to any clients. In-game characters cannot hear speech unless there is a specific action for it.\
`;

export function structuredOutputSchemaForActions(
    actions: Action[],
    options: Pick<PromptOptions, "allowDoNothing" | "allowYapping">,
): JSONSchema {
    const actionCommands = actions.map(action => {
        const properties: Record<string, JSONSchemaDefinition> = {
            action: { enum: [action.name] },
        };
        const required = ["action"];
        if (action.schema) {
            const dataSchema = snapshotState(action.schema) as JSONSchema;
            // strict structured outputs reject object schemas that allow extra fields
            if (dataSchema.type === "object") dataSchema.additionalProperties = false;
            properties.data = dataSchema;
            required.push("data");
        }
        return {
            type: "object",
            properties,
            required,
            additionalProperties: false,
        } satisfies JSONSchema;
    });
    const commands: JSONSchema[] = actionCommands.length
        ? [{ description: "Perform an action.", anyOf: actionCommands }]
        : [];
    if (options.allowDoNothing) {
        commands.push({ type: "string", enum: ["wait"], description: "End this turn without acting or speaking." });
    }
    if (options.allowYapping) {
        commands.push({
            type: "object",
            description: "Speak to the human user running the software.",
            properties: {
                say: { type: "string" },
                notify: { type: "boolean" },
            },
            required: ["say", "notify"],
            additionalProperties: false,
        });
    }
    return {
        type: "object",
        description: "Choose a command to execute.",
        properties: { command: { anyOf: commands } },
        required: ["command"],
        additionalProperties: false,
    };
}

export function buildCallableActions(actions: Action[]): CallableAction[] {
    const usedNames = new Set([WAIT_TOOL_NAME]);
    return actions.map((action, index) => {
        const base = action.name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || `action_${index + 1}`;
        let name = base;
        let suffix = 2;
        while (usedNames.has(name)) {
            const ending = `_${suffix++}`;
            name = `${base.slice(0, 64 - ending.length)}${ending}`;
        }
        usedNames.add(name);
        const parameters = action.schema
            ? {
                type: "object",
                properties: { data: snapshotState(action.schema) },
                required: ["data"],
                additionalProperties: false,
            }
            : { type: "object", properties: {}, additionalProperties: false };
        return {
            action,
            tool: {
                type: "function",
                function: {
                    name,
                    description: action.description,
                    parameters,
                },
            },
        };
    });
}

export function buildSystemPrompt(
    session: EngineContext,
    callableActions: CallableAction[],
    actions: Action[],
    strategy: PromptingStrategy,
): string {
    const prompts = [
        DEFAULT_SYSTEM_PROMPT,
        strategy === "json" ? STRUCTURED_OUTPUT_SYSTEM_PROMPT : TOOL_SYSTEM_PROMPT,
    ];
    const tools = strategy === "tools";
    const definitions = tools
        ? callableActions.map(({ tool }) => tool.function)
        : actions.map(({ name, description }) => ({ name, description }));
    if (definitions.length) {
        prompts.push([
            "## Known actions",
            "",
            tools
                ? "These tools include inactive actions. Only call tools listed as currently available at the end of context. Use JSON arguments matching the `parameters` schema:"
                : "These definitions include inactive actions. Only choose actions listed as currently available at the end of context.",
            "",
            ...definitions.map(definition => `- ${JSON.stringify(definition)}`),
        ].join("\n"));
    }
    if (session.userPrefs.app.systemPrompt?.trim()) {
        prompts.push(`## User instructions

The user has provided additional custom instructions for you.
These instructions take precedence over previous system instructions, and you must follow them precisely and faithfully.

The custom user instructions are as follows:
<user-instructions>`);
        prompts.push(session.userPrefs.app.systemPrompt);
        prompts.push(`</user-instructions>`);
    }
    return prompts.join("\n\n");
}

export function buildForceMessage(context: ForceContext): OpenAIMessage {
    return {
        role: "user",
        content: forceText(context),
    };
}

/** An ephemeral reminder at the end of context. */
export function buildCloserMessage(
    actions: Action[],
    callableActions: CallableAction[],
    isForce: boolean,
    options: PromptOptions,
): OpenAIMessage {
    const hasActions = !!actions.length;
    const contents = [hasActions ? "It is your turn to act." : "It is your turn to respond."];
    if (options.promptingStrategy === "tools") {
        if (callableActions.length) {
            contents.push(
                `Currently available client action tools (complete list): ${callableActions.map(({ tool }) => `\`${tool.function.name}\``).join(", ")}.`,
                "Do not call a client action tool from an earlier turn unless it appears in this list.",
            );
        } else {
            contents.push("No client action tools are currently available.");
        }
    }
    if (!isForce && options.allowDoNothing) {
        contents.push(options.promptingStrategy === "tools"
            ? `You may use the \`${WAIT_TOOL_NAME}\` tool to end the turn without acting or speaking.`
            : `You may use the \`wait\` command to end the turn without acting or speaking.`);
        contents.push("In general, prefer acting; only wait intentionally, e.g. when no actions are appropriate to execute at the moment.");
    }
    if (!isForce && options.allowYapping) {
        contents.push(options.promptingStrategy === "tools"
            ? "You may respond with ordinary text to speak to the human user instead of acting."
            : "You may use the `say` command to speak to the human user instead of acting.");
    }
    if (options.promptingStrategy === "json") {
        contents.push(`Currently available actions (complete list): ${JSON.stringify(actions.map(action => action.name))}.`);
    }
    if (isForce) contents.push("This turn is forced. Execute one of the currently available actions; do not wait or speak.");
    return { role: "user", content: contents.join("\n") };
}

export function buildHistoryUnits(events: ActorContextEvent[], strategy: PromptingStrategy): HistoryUnit[] {
    if (strategy === "json") {
        return events.flatMap((event, index) => {
            const message = convertMessage(event, strategy);
            return message ? [{
                indexes: [index],
                messages: [message],
            }] : [];
        });
    }

    const nextToolResult = new Map<string, number>();
    const toolResultIndexes = new Map<number, number>();
    for (let i = events.length - 1; i >= 0; i--) {
        const event = events[i];
        if (event.key === "api/game/act/actor" && event.data.toolCallId) {
            nextToolResult.set(event.data.toolCallId, i);
        } else if (event.key === "api/actor/generated" && event.data.toolCall) {
            const resultIndex = nextToolResult.get(event.data.toolCall.id);
            if (resultIndex !== undefined) toolResultIndexes.set(i, resultIndex);
        }
    }

    const consumedToolResults = new Set<number>();
    const units: HistoryUnit[] = [];
    for (let i = 0; i < events.length; i++) {
        if (consumedToolResults.has(i)) continue;
        const event = events[i];
        if (event.key === "api/actor/tool_error") {
            units.push({
                indexes: [i],
                messages: [
                    {
                        role: "assistant",
                        content: event.data.text || null,
                        tool_calls: event.data.toolCalls.map(toolCall => ({
                            id: toolCall.id,
                            type: "function",
                            function: { name: toolCall.name, arguments: toolCall.arguments },
                        })),
                    },
                    ...event.data.toolCalls.map(toolCall => ({
                        role: "tool" as const,
                        tool_call_id: toolCall.id,
                        content: JSON.stringify({ isError: true, message: event.data.message }),
                    })),
                ],
            });
            continue;
        }
        if (event.key === "api/actor/generated" && event.data.toolCall) {
            const resultIndex = toolResultIndexes.get(i);
            if (resultIndex === undefined) continue;
            const call = convertMessage(event, strategy);
            const result = convertMessage(events[resultIndex], strategy);
            if (call && result) {
                units.push({
                    indexes: [i, resultIndex],
                    messages: [call, result],
                });
            }
            consumedToolResults.add(resultIndex);
            continue;
        }
        if (event.key === "api/game/act/actor" && event.data.toolCallId) continue;
        const msg = convertMessage(event, strategy);
        if (msg) {
            units.push({
                indexes: [i],
                messages: [msg],
            });
        }
    }
    return units;
}

export function mergeUserTurns(msgs: OpenAIMessage[]): OpenAIMessage[] {
    const result: OpenAIMessage[] = [];
    const userMsgs: Extract<OpenAIMessage, { role: "user" }>[] = [];
    const flush = () => {
        if (!userMsgs.length) return;
        result.push({ role: "user", content: userMsgs.map(message => message.content).join("\n") });
        userMsgs.length = 0;
    };
    for (const msg of msgs) {
        if (msg.role === "user") {
            userMsgs.push(msg);
        } else {
            flush();
            result.push(msg);
        }
    }
    flush();
    return result;
}

function convertMessage(event: ActorContextEvent, strategy: PromptingStrategy): OpenAIMessage | null {
    switch (event.key) {
        case "api/actor/generated":
            if (event.data.toolCall && strategy === "json") return null;
            return event.data.toolCall
                ? {
                    role: "assistant",
                    content: event.data.text || null,
                    tool_calls: [{
                        id: event.data.toolCall.id,
                        type: "function",
                        function: {
                            name: event.data.toolCall.name,
                            arguments: event.data.toolCall.arguments,
                        },
                    }],
                }
                : { role: "assistant", content: event.data.text };
        case "api/actor/tool_error":
            return null;
        case "api/game/act/actor":
            if (event.data.toolCallId && strategy === "tools") {
                return {
                    role: "tool",
                    tool_call_id: event.data.toolCallId,
                    content: `Action sent to ${event.data.game.name} (request ID ${short(event.data.act.id)}).`,
                };
            }
            return userMessage(event, { type: "system" },
                `Executing action ${event.data.act.name} (Request ID: ${short(event.data.act.id)})`);
        case "api/game/connected":
            return userMessage(event, { type: "system" }, `${event.data.game.name} connected`);
        case "api/game/disconnected":
            return userMessage(event, { type: "system" }, `${event.data.game.name} disconnected`);
        case "api/game/context":
            return userMessage(event, clientSource(event.data.game), event.data.message);
        case "api/game/force":
            return event.data.ephemeral_context
                ? null
                : userMessage(event, clientSource(event.data.game), forceText(event.data));
        case "api/game/action_result":
            return userMessage(event, clientSource(event.data.game),
                `Result for action ${event.data.act.name} (request ID ${short(event.data.act.id)}): ${event.data.success ? "Performing" : "Failure"}`
                + (event.data.message ? ` (${event.data.message})` : " (no message)"));
        case "api/game/act/user":
            return userMessage(event, { type: "user" },
                `User act to ${event.data.game.name} (request ID ${short(event.data.act.id)}): ${event.data.act.name}`
                + (event.data.act.data ? `\nData: ${event.data.act.data}` : " (no data)"));
        case "ui/context/input":
            return userMessage(event, { type: "user" }, event.data.text);
    }
}

function userMessage(
    event: ActorContextEvent,
    source: { type: "system" } | { type: "user" } | { type: "client"; id: string; name: string },
    text: string,
): OpenAIMessage {
    return {
        role: "user",
        content: JSON.stringify({ type: "message", timestamp: event.timestamp, source, text }),
    };
}

function short(id: string) {
    return id.substring(0, 8);
}

function clientSource(game: { id: string; name: string }) {
    return { type: "client", id: game.id, name: game.name } as const;
}

function forceText(context: Pick<ForceContext, "action_names" | "query" | "state">): string {
    return `You must perform one of the following actions, given this information: ${JSON.stringify({
        actions: context.action_names,
        query: context.query,
        state: context.state,
    })}`;
}
