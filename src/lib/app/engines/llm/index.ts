import { engineActionSet } from "../actions";
import type { Action } from "#lib/api/v1/spec.js";
import type { ActorContextEvent } from "#lib/app/context.svelte.js";
import type { EngineContext } from "../index.svelte";
import { jsonParse } from "#lib/app/utils/index.js";
import type {
    ChatCompletionFunctionTool,
    ChatCompletionToolChoiceOption,
} from "openai/resources/chat/completions";
import type { JSONSchema } from "openai/lib/jsonschema";
import { err, errAsync, ok, type Result, ResultAsync } from "neverthrow";
import z from "zod";
import {
    COMPACTION_LIVE_EDGE_MS,
    COMPACTION_LIVE_EDGE_UNITS,
    COMPACTION_TRIGGER_RATIO,
    completionReserve,
    estimateRequestTokens,
    INITIAL_TOKENS_PER_BYTE,
    reportedPromptTokens,
    requestByteLength,
    type ContextBudget,
    type ContextDiagnostics,
} from "./context-window";
import { modelMetadataOverride, zModelMetadataOverrides } from "./model-metadata";
import {
    buildCallableActions,
    buildCloserMessage,
    buildForceMessage,
    buildHistoryUnits,
    buildSystemPrompt,
    DEFAULT_SYSTEM_PROMPT,
    mergeUserTurns,
    STRUCTURED_OUTPUT_SYSTEM_PROMPT,
    structuredOutputSchemaForActions,
    TOOL_SYSTEM_PROMPT,
    WAIT_TOOL,
    WAIT_TOOL_NAME,
    type CallableAction,
    type ForceContext,
    type HistoryUnit,
    type OpenAIContext,
    type OpenAIMessage,
} from "./prompts";
import {
    Engine,
    EngineError,
    type EngineAct,
    type EngineActError,
    type EngineActResult,
} from "../index.svelte";

export {
    DEFAULT_SYSTEM_PROMPT,
    STRUCTURED_OUTPUT_SYSTEM_PROMPT,
    TOOL_SYSTEM_PROMPT,
    type ForceContext,
    type OpenAIContext,
    type OpenAIMessage,
};

export const zLLMOptions = z.strictObject({
    /** Approximates the model getting distracted calling other unrelated tools. */
    allowDoNothing: z.boolean().fallback(false).field({
        title: "Allow to do nothing",
        description: "Let the model choose to skip acting (if not forced)",
    }),
    /** Let the model trauma dump about its horrid life circumstances instead of doing something useful to society. Approximates realistic human behavior. */
    allowYapping: z.boolean().fallback(false).field({
        title: "Allow yapping",
        description: "Let the model choose to speak instead of acting (unless forced)",
    }),
    allowUnregisteredActions: z.boolean().fallback(false).field({
        title: "Allow unregistered actions",
        description: "Send actions the game has unregistered, or that a forced action doesn't offer, instead of asking the model to pick again. Useful for testing how the game rejects them.",
    }),
    /** How actions and optional commands are constrained in model responses. */
    promptingStrategy: z.enum(["json", "tools"]).fallback("json").field({
        title: "Response method",
        options: { json: "Structured output", tools: "Tool calling (beta)" },
        description: "Choose how the model returns actions. Structured output works with more providers.",
    }),
    /** User-edited model metadata, keyed by the configured model identifier. */
    modelMetadata: zModelMetadataOverrides.optional(),
});

export type CommonLLMOptions = z.infer<typeof zLLMOptions>;
export type LLMToolCall = {
    id: string;
    name: string;
    arguments: string;
};
export type LLMGeneration = {
    text: string;
    toolCalls: LLMToolCall[];
    metadata?: {
        reasoning?: unknown;
        usage?: unknown;
        response?: unknown;
        context?: ContextDiagnostics;
    };
};
export type LLMRequest = {
    messages: OpenAIContext;
    tools?: ChatCompletionFunctionTool[];
    toolChoice?: ChatCompletionToolChoiceOption;
    responseSchema?: JSONSchema;
    maxTokens?: number;
};

const MAX_INVALID_TOOL_CALL_RETRIES = 1;

export abstract class LLMEngine<TOptions extends CommonLLMOptions> extends Engine<TOptions> {
    abstract name: string;
    private readonly tokensPerByte = new Map<string, number>();

    override get allowsUnregisteredActions() {
        return this.options.allowUnregisteredActions;
    }

    tryAct(session: EngineContext, actions?: Action[], signal?: AbortSignal): ResultAsync<EngineActResult, EngineActError> {
        return new ResultAsync(this.actCore(session, actions, false, signal));
    }

    forceAct(
        session: EngineContext,
        actions?: Action[],
        signal?: AbortSignal,
        forceContext?: ForceContext,
    ): ResultAsync<EngineAct, EngineActError> {
        return new ResultAsync(this.actCore(session, actions, true, signal, forceContext))
            .andThen(act => isEngineAct(act) ? ok(act) : err(new EngineError("Force act did not act")));
    }

    private async actCore(
        session: EngineContext,
        actions: Action[] | undefined,
        isForce: boolean,
        signal?: AbortSignal,
        forceContext?: ForceContext,
    ): Promise<Result<EngineActResult, EngineActError>> {
        const resolvedActions = this.resolveActions(session, actions);
        if (isForce && !resolvedActions.length) {
            return err(new EngineError("Tried to force act with no available actions"));
        }
        if (!resolvedActions.length && !this.options.allowYapping) {
            return this.options.allowDoNothing
                ? ok("skip")
                : err(new ConfigError("No actions are available, and this engine is configured to neither skip nor speak"));
        }

        const catalog = new Map(engineActionSet(session.registry.games).actions.map(action => [action.name, action]));
        // Explicit action sets may come from callers outside the registry.
        for (const action of resolvedActions) catalog.set(action.name, action);
        const promptActions = Array.from(catalog.values());
        const promptTools = this.options.promptingStrategy === "tools"
            ? buildCallableActions(promptActions)
            : [];
        const callableActions = promptTools.filter(({ action }) =>
            resolvedActions.some(current => current.name === action.name)
        );
        const budgetResult = await this.resolveContextBudget();
        if (budgetResult.isErr()) return err(budgetResult.error);

        let feedback: string | undefined;
        for (let attempts = 0; ; attempts++) {
            const prepared = this.prepareRequest(
                session,
                promptTools,
                promptActions,
                this.closerMessage(resolvedActions, callableActions, isForce),
                isForce,
                forceContext,
                budgetResult.value,
                feedback,
            );
            if (prepared.isErr()) return err(prepared.error);

            const { request, diagnostics, calibrationKey } = prepared.value;
            const genRes = await this.generate(request, signal);
            if (genRes.isErr()) {
                return err(genRes.error);
            }

            const generation = this.recordContextUsage(genRes.value, request, diagnostics, calibrationKey);
            if (this.options.promptingStrategy === "json") {
                const result = this.parseStructuredOutput(generation, this.allowsUnregisteredActions ? promptActions : resolvedActions, isForce);
                if (result.isOk() || !(result.error instanceof ToolCallError)
                    || attempts >= MAX_INVALID_TOOL_CALL_RETRIES) return result;
                feedback = result.error.feedback;
                continue;
            }

            const [toolCall, additionalToolCall] = generation.toolCalls;
            if (toolCall) {
                const toolResult = additionalToolCall
                    ? err(new ToolCallError(
                        "Model returned multiple tool calls",
                        "Only one tool call is allowed per response. Choose one tool and call it once.",
                    ))
                    : this.parseToolCall(toolCall, generation, this.allowsUnregisteredActions ? promptTools : callableActions, isForce);
                if (toolResult.isOk()) return toolResult;
                this.eventBus.emit("api/actor/tool_error", {
                    engineId: this.id,
                    text: generation.text,
                    toolCalls: generation.toolCalls,
                    message: toolResult.error.feedback,
                });
                if (attempts >= MAX_INVALID_TOOL_CALL_RETRIES) return err(toolResult.error);
                continue;
            }

            const text = generation.text.trim();
            if (!text) {
                return this.options.allowDoNothing && !isForce
                    ? ok("skip")
                    : err(new EngineError("Model returned no tool call or text", undefined, true));
            }
            if (isForce || !this.options.allowYapping) {
                return err(new EngineError("Model returned text when speaking was not allowed"));
            }
            this.eventBus.emit("api/actor/generated", {
                engineId: this.id,
                text,
                metadata: generation.metadata,
            });
            return ok({ say: text, notify: false });
        }
    }

    private parseToolCall(
        toolCall: LLMToolCall,
        generation: LLMGeneration,
        callableActions: CallableAction[],
        isForce: boolean,
    ): Result<EngineActResult, ToolCallError> {
        if (toolCall.name === WAIT_TOOL_NAME) {
            if (isForce || !this.options.allowDoNothing) {
                return err(new ToolCallError(
                    "Model called wait when waiting was not allowed",
                    `The '${WAIT_TOOL_NAME}' tool is not available on this turn. Choose another permitted response.`,
                ));
            }
            return ok("skip");
        }
        const callable = callableActions.find(({ tool }) => tool.function.name === toolCall.name);
        if (!callable) {
            return err(new ToolCallError(
                `Model called unknown tool '${toolCall.name}'`,
                `Tool '${toolCall.name}' is not available on this turn. Use one of the currently available tools.`,
            ));
        }
        const args = jsonParse(toolCall.arguments)
            .mapErr(e => new ToolCallError(
                `Failed to parse tool arguments: ${e}`,
                `Tool arguments must be valid JSON: ${e}`,
                e,
            ));
        if (args.isErr()) return err(args.error);
        const wrappedData = callable.action.schema
            ? z.strictObject({ data: z.unknown() }).safeParse(args.value)
            : null;
        if (wrappedData && !wrappedData.success) {
            return err(new ToolCallError(
                `Failed to parse tool arguments: ${wrappedData.error}`,
                "Arguments must be an object containing exactly one property named 'data'. Put the action arguments inside 'data'.",
                wrappedData.error,
            ));
        }
        this.eventBus.emit("api/actor/generated", {
            engineId: this.id,
            text: generation.text,
            toolCall,
            metadata: generation.metadata,
        });
        return ok({
            name: callable.action.name,
            data: wrappedData ? JSON.stringify(wrappedData.data.data) : null,
            toolCallId: toolCall.id,
        });
    }

    private parseStructuredOutput(
        generation: LLMGeneration,
        actions: Action[],
        isForce: boolean,
    ): Result<EngineActResult, EngineActError> {
        const text = generation.text.trim();
        if (!text) {
            return err(new EngineError("Model returned no structured output", undefined, true));
        }
        this.eventBus.emit("api/actor/generated", {
            engineId: this.id,
            text,
            metadata: generation.metadata,
        });
        const parsed = jsonParse(text)
            .mapErr(error => new EngineError(`Failed to parse JSON: ${error}`, error));
        if (parsed.isErr()) return err(parsed.error);

        const envelope = z.strictObject({ command: z.unknown() }).safeParse(parsed.value);
        if (!envelope.success) {
            return err(new EngineError(`Failed to parse structured output: ${envelope.error}`, envelope.error));
        }
        const wait = zWait.safeParse(envelope.data.command).success;
        const say = zSay.safeParse(envelope.data.command);
        if (isForce && (wait || say.success)) {
            return err(new ToolCallError(`Model ${wait ? "waited" : "spoke"} during a forced action`,
                "This turn is forced. Execute one of the currently available actions."));
        }
        if (wait) return ok("skip");
        if (say.success) return ok(say.data);
        const actionCommand = zActionCommand.safeParse(envelope.data.command);
        if (!actionCommand.success) {
            return err(new EngineError(`Failed to parse structured command: ${actionCommand.error}`, actionCommand.error));
        }
        const action = actions.find(candidate => candidate.name === actionCommand.data.action);
        if (!action) {
            return err(new ToolCallError(
                `Model selected unavailable action '${actionCommand.data.action}'`,
                `Action '${actionCommand.data.action}' is not available on this turn. Choose from the currently available actions.`,
            ));
        }
        if (action.schema && actionCommand.data.data === undefined) {
            return err(new EngineError(`Model omitted data for action '${action.name}'`));
        }
        return ok({
            name: action.name,
            data: action.schema ? JSON.stringify(actionCommand.data.data) : null,
        });
    }

    protected abstract modelId(): string | undefined;

    protected resolveProviderContextWindow(model: string): ResultAsync<number, EngineActError> {
        return errAsync(new ConfigError(
            `${this.name} needs a context window for model '${model}'`,
            ["modelMetadata", model, "contextWindow"],
        ));
    }

    protected abstract generate(request: LLMRequest, signal?: AbortSignal): ResultAsync<LLMGeneration, EngineActError>;

    private async resolveContextBudget(): Promise<Result<ContextBudget, EngineActError>> {
        const model = this.modelId()?.trim();
        if (!model) {
            return err(new ConfigError(`${this.name} is missing a model ID`));
        }
        const override = modelMetadataOverride(this.options.modelMetadata, model);
        if (override) {
            return ok({
                contextWindow: override.contextWindow,
                source: "override",
                model,
            });
        }
        const discovered = await this.resolveProviderContextWindow(model);
        return discovered.map(contextWindow => ({
            contextWindow,
            source: "provider" as const,
            model,
        }));
    }

    private prepareRequest(
        session: EngineContext,
        callableActions: CallableAction[],
        promptActions: Action[],
        closer: OpenAIMessage,
        isForce: boolean,
        forceContext: ForceContext | undefined,
        budget: ContextBudget,
        feedback?: string,
    ): Result<{
        request: LLMRequest;
        diagnostics: ContextDiagnostics;
        calibrationKey: string;
    }, EngineActError> {
        const events = session.context.actorView;
        const units = buildHistoryUnits(events, this.options.promptingStrategy);
        const reserve = completionReserve(budget.contextWindow);
        const promptBudget = budget.contextWindow - reserve;
        const compactionThreshold = Math.floor(promptBudget * COMPACTION_TRIGGER_RATIO);
        const calibrationKey = budget.model;
        const density = this.tokensPerByte.get(calibrationKey) ?? INITIAL_TOKENS_PER_BYTE;
        let retainedStart = 0;

        const render = (start: number): LLMRequest => {
            const messages: OpenAIMessage[] = [{
                role: this.shouldFirstMessageBeSystemRoleOrDeveloperRoleOrMaybeOpenAIWillMakeUpAnotherNewRoleTomorrowWhoKnowsILoveSoftware(),
                content: this.systemPrompt(session, callableActions, promptActions),
            }];
            for (let i = start; i < units.length; i++) {
                messages.push(...units[i].messages);
            }
            if (forceContext?.ephemeral_context) {
                messages.push(buildForceMessage(forceContext));
            }
            messages.push(closer);
            if (feedback) messages.push({ role: "user", content: feedback });

            if (this.options.promptingStrategy === "json") {
                return {
                    messages: this.mergeUserTurns(messages),
                    responseSchema: structuredOutputSchemaForActions(promptActions, this.options),
                    maxTokens: reserve,
                };
            }

            const tools = callableActions.map(({ tool }) => tool);
            if (this.options.allowDoNothing) tools.push(WAIT_TOOL);
            return {
                messages: this.mergeUserTurns(messages),
                ...(tools.length ? { tools } : {}),
                ...(tools.length ? {
                    toolChoice: isForce || !this.options.allowYapping ? "required" : "auto",
                } : {}),
                maxTokens: reserve,
            };
        };

        let request = render(retainedStart);
        const estimatedBefore = estimateRequestTokens(request, density);
        let estimated = estimatedBefore;

        if (estimated > compactionThreshold && units.length) {
            retainedStart = this.liveEdgeStart(events, units, retainedStart);
            request = render(retainedStart);
            estimated = estimateRequestTokens(request, density);

            while (estimated > promptBudget && retainedStart < units.length - 1) {
                retainedStart++;
                request = render(retainedStart);
                estimated = estimateRequestTokens(request, density);
            }
        }

        if (estimated > promptBudget) {
            return err(new ConfigError(
                `${this.name}'s instructions, actions, or newest context exceed the ${budget.contextWindow}-token context window`,
            ));
        }
        if (retainedStart > 0) {
            const firstRetainedIndex = Math.min(...units[retainedStart].indexes);
            session.context.trimActorBefore(events[firstRetainedIndex].id);
        }

        const diagnostics: ContextDiagnostics = {
            ...budget,
            completionReserve: reserve,
            promptBudget,
            estimatedPromptTokensBefore: estimatedBefore,
            estimatedPromptTokens: estimated,
            removedHistoryUnits: retainedStart,
        };
        if (retainedStart > 0) {
            this.eventBus.emit("app/engines/llm/context_trimmed", {
                engineId: this.id,
                ...diagnostics,
            });
        }
        return ok({ request, diagnostics, calibrationKey });
    }

    private liveEdgeStart(
        events: ActorContextEvent[],
        units: HistoryUnit[],
        currentStart: number,
    ): number {
        const newestTimestamp = Math.max(
            ...units.at(-1)!.indexes.map(index => events[index].timestamp),
        );
        const oldestLiveTimestamp = newestTimestamp - COMPACTION_LIVE_EDGE_MS;
        const countStart = Math.max(currentStart, units.length - COMPACTION_LIVE_EDGE_UNITS);
        let timeStart = currentStart;
        while (
            timeStart < units.length - 1
            && Math.max(...units[timeStart].indexes.map(index => events[index].timestamp))
                < oldestLiveTimestamp
        ) {
            timeStart++;
        }
        return Math.max(countStart, timeStart);
    }

    private recordContextUsage(
        generation: LLMGeneration,
        request: LLMRequest,
        diagnostics: ContextDiagnostics,
        calibrationKey: string,
    ): LLMGeneration {
        const promptTokens = reportedPromptTokens(generation.metadata?.usage);
        if (promptTokens) {
            this.tokensPerByte.set(
                calibrationKey,
                promptTokens / requestByteLength(request),
            );
        }
        return {
            ...generation,
            metadata: {
                ...generation.metadata,
                context: {
                    ...diagnostics,
                    ...(promptTokens ? { reportedPromptTokens: promptTokens } : {}),
                },
            },
        };
    }

    protected systemPrompt(session: EngineContext, callableActions: CallableAction[], actions: Action[]): string {
        return buildSystemPrompt(session, callableActions, actions, this.options.promptingStrategy);
    }

    protected shouldFirstMessageBeSystemRoleOrDeveloperRoleOrMaybeOpenAIWillMakeUpAnotherNewRoleTomorrowWhoKnowsILoveSoftware(): "system" | "developer" {
        return "system";
    }

    /** An ephemeral reminder at the end of context. */
    protected closerMessage(actions: Action[], callableActions: CallableAction[], isForce: boolean): OpenAIMessage {
        return buildCloserMessage(actions, callableActions, isForce, this.options);
    }

    protected mergeUserTurns(msgs: OpenAIMessage[]): OpenAIMessage[] {
        return mergeUserTurns(msgs);
    }
}

function isEngineAct(result: EngineActResult): result is EngineAct {
    return typeof result === "object" && "name" in result;
}

class ToolCallError extends EngineError {
    constructor(message: string, public readonly feedback: string, cause?: Error) {
        super(message, cause);
    }
}

const zWait = z.literal("wait");
const zSay = z.strictObject({
    say: z.string(),
    notify: z.boolean().default(false),
});
const zActionCommand = z.strictObject({
    action: z.string(),
    data: z.unknown().optional(),
});

/** Error indicating a configuration issue. */
export class ConfigError extends EngineError {
    constructor(public readonly message: string, public readonly configPath?: string[]) {
        super(message, undefined, false);
    }
}
