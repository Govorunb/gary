<script lang="ts">
    import type { Action } from "#lib/api/v1/spec.js";
    import type { Game } from "#lib/api/game.svelte.js";
    import Dialog from '#lib/ui/common/Dialog.svelte';
    import CodeMirror from '#lib/ui/common/CodeMirror.svelte';
    import ShiftIndicator from '#lib/ui/common/ShiftIndicator.svelte';
    import { Send, ChevronLeft, ChevronRight, Dice6 } from "@lucide/svelte";
    import TeachingTooltip from "#lib/ui/common/TeachingTooltip.svelte";
    import Hotkey from "#lib/ui/common/Hotkey.svelte";
    import { getScheduler, getSession, getUserPrefs } from "#lib/app/utils/di.js";
    import Ajv, { type ValidateFunction } from "ajv";
    import { emptyValueFromJsonSchema, generateFromJsonSchema, parseError, tooltip } from "#lib/app/utils/index.js";
    import { boolAttr, PressedKeys } from "runed";
    import { EVENT_BUS } from "#lib/app/events/bus.js";
    import type { JsonSchema } from "json-schema-faker";
    import { onCommandKeys } from "#lib/app/utils/hotkeys.svelte.js";
    import { UI_COMMANDS, keysLabel } from "#lib/ui/commands.js";
    import { COMMANDS, canRun } from "#lib/app/commands.js";

    type Props = {
        open: boolean;
        action: Action;
        game: Game;
    };

    let { open = $bindable(), action, game }: Props = $props();
    const userPrefs = getUserPrefs();
    const scheduler = getScheduler();
    const session = getSession();
    const busy = $derived(scheduler.busy);
    const canSend = $derived(canRun(session, COMMANDS.sendAction));
    const ajv = new Ajv({ validateFormats: false, allErrors: true });
    const keys = new PressedKeys();
    const shiftPressed = $derived(keys.has("Shift"));
    onCommandKeys(keys, UI_COMMANDS.sendManual, sendAction);
    onCommandKeys(keys, UI_COMMANDS.randomizeManual, reroll);

    const currentAction = $derived(game.getAction(action.name, false) ?? action);
    const evtData = $derived({gameId: game.id, actionName: currentAction.name});

    let jsonContent = $state("");
    let validationErrors = $state<string[] | null>(null);
    let latestGenerationRequest = 0;
    const isValid = $derived(!validationErrors);
    const sendTip = $derived.by(() => {
        if (busy) return "Engine busy (Shift to stop)";
        if (isValid) return `Send (${keysLabel(UI_COMMANDS.sendManual)})`;
        return shiftPressed ? "Send invalid data?" : "Hold shift to bypass validation";
    });
    const schemaCollapsed = $derived(userPrefs.app.manualSendSchemaCollapsed);
    const schemaOpen = $derived(!schemaCollapsed);

    function toggleCollapsed() {
        userPrefs.app.manualSendSchemaCollapsed = !userPrefs.app.manualSendSchemaCollapsed;
    }

    const validate = $derived((currentAction.schema && ajv.compile(currentAction.schema)) as ValidateFunction);
    const schemaJson = $derived(currentAction.schema && JSON.stringify(currentAction.schema, null, 2));

    function initialJson(actionToGenerate: Action) {
        if (!actionToGenerate.schema) return "";
        return JSON.stringify(emptyValueFromJsonSchema(actionToGenerate.schema as JsonSchema), null, 2);
    }

    async function randomJson(actionToGenerate: Action) {
        if (!actionToGenerate.schema) return "";
        return JSON.stringify(await generateFromJsonSchema(actionToGenerate.schema as JsonSchema), null, 2);
    }

    $effect(() => {
        validateJSON();
    })

    $effect(() => {
        const actionForDialog = currentAction;
        void populateInitialJson(actionForDialog);
    });

    async function populateInitialJson(actionToGenerate: Action) {
        const request = ++latestGenerationRequest;
        try {
            const initialJsonContent = initialJson(actionToGenerate);
            jsonContent = initialJsonContent;

            if (!actionToGenerate.schema || isValidJsonForAction(initialJsonContent, actionToGenerate)) {
                return;
            }

            const generatedJson = await randomJson(actionToGenerate);
            if (request === latestGenerationRequest) {
                jsonContent = generatedJson;
            }
        } catch (e) {
            EVENT_BUS.emit('ui/game/user_act/generate_error', { ...evtData, error: parseError(e) });
        }
    }

    async function populateRandomJson(actionToGenerate: Action) {
        const request = ++latestGenerationRequest;
        try {
            const nextJson = await randomJson(actionToGenerate);
            if (request === latestGenerationRequest) {
                jsonContent = nextJson;
            }
        } catch (e) {
            EVENT_BUS.emit('ui/game/user_act/generate_error', { ...evtData, error: parseError(e) });
        }
    }

    function reroll() {
        void populateRandomJson(currentAction);
    }

    function handleCodeChange(newCode: string) {
        jsonContent = newCode;
    }

    function isValidJsonForAction(json: string, actionToValidate: Action) {
        if (!actionToValidate.schema) return true;
        try {
            return ajv.compile(actionToValidate.schema)(JSON.parse(json));
        } catch {
            return false;
        }
    }

    function validateJSON() {
        if (!currentAction.schema) {
            validationErrors = null;
            return;
        }
        try {
            const parsed = JSON.parse(jsonContent);

            const valid = validate(parsed);

            if (!valid && validate.errors) {
                const errorMessages = validate.errors.map(err =>
                    `${err.instancePath || '(root)'}: ${err.message}`
                );
                validationErrors = errorMessages;
                return;
            }

            validationErrors = null;
        } catch (e) {
            validationErrors = [e instanceof Error ? e.message : 'Invalid JSON'];
        }
    }

    function closeDialog() {
        open = false;
    }

    async function sendAction() {
        if (!canSend) return;
        if (!isValid && !shiftPressed) return;

        const res = await session.run(COMMANDS.sendAction, { game: game.id, action: currentAction.name, rawData: jsonContent });
        if (res.isErr()) return;
        closeDialog();
    }
</script>

<Dialog bind:open>
    {#snippet title()}
        <h3>Manual Send ({currentAction.name})</h3>
        <div class="header-actions">
            <ShiftIndicator />
            <TeachingTooltip>
                {#if schemaJson}
                    <p><Hotkey>{keysLabel(UI_COMMANDS.randomizeManual)}</Hotkey> to use random data. (May not always be valid)</p>
                {/if}
                <p><Hotkey>{keysLabel(UI_COMMANDS.sendManual)}</Hotkey> to send action.</p>
                {#if schemaJson}
                    <p>Hold <Hotkey>Shift</Hotkey> to bypass validation.</p>
                {/if}
            </TeachingTooltip>
        </div>
    {/snippet}
    {#snippet body()}
        <div class="action-info">
            <p class="text-sm">{currentAction.description}</p>
        </div>
        {#if schemaJson}
            <div class="editor-section">
                <div class="editor-header">
                    <div class="editor-label">Action Data</div>
                    <button
                        class="btn"
                        onclick={toggleCollapsed}
                        {@attach tooltip(schemaCollapsed ? "Show schema" : "Hide schema")}
                    >
                        Schema
                        {#if schemaCollapsed}
                            <ChevronRight class="size-4" />
                        {:else}
                            <ChevronLeft class="size-4" />
                        {/if}
                    </button>
                </div>
                <div class="editor-split" class:schema-collapsed={schemaCollapsed}>
                    <div class="editor-panel">
                        <CodeMirror
                            code={jsonContent}
                            {open}
                            focusOnOpen
                            onChange={handleCodeChange}
                            minHeight="12rem"
                            maxHeight="24rem"
                        />
                        {#if validationErrors}
                            <div class="callout err error-message">
                                {#each validationErrors as error}
                                    <span class="text-xs">{error}</span>
                                {/each}
                            </div>
                        {/if}
                    </div>
                    <div class="editor-panel" class:hidden={schemaCollapsed}>
                        {#if schemaJson}
                            <CodeMirror
                                code={schemaJson}
                                open={schemaOpen}
                                readonly
                                minHeight="12rem"
                                maxHeight="24rem"
                            />
                        {/if}
                    </div>
                </div>
            </div>
        {/if}
    {/snippet}
    {#snippet footer()}
        <div class="frow-2">
            {#if schemaJson}
                <button class="btn"
                    onclick={reroll}
                    {@attach tooltip(`Replace editor contents with random data (${keysLabel(UI_COMMANDS.randomizeManual)})`)}
                >
                    <Dice6 class="size-4" />
                    Randomize
                </button>
            {/if}
        </div>
        <div class="frow-2">
            <button class="btn" onclick={closeDialog}>Cancel</button>
            <button
                class="btn btn-primary send-btn"
                onclick={sendAction}
                disabled={!canSend || (!isValid && !shiftPressed)}
                data-bypass={boolAttr(canSend && !isValid && shiftPressed)}
                {@attach tooltip(sendTip)}
            >
                <Send class="size-4" />
                Send
            </button>
        </div>
    {/snippet}
</Dialog>

<style lang="postcss">
    @reference "global.css";

    .action-info {
        @apply text-ink-2 whitespace-pre-line;
    }

    .editor-section {
        @apply fcol-2 flex-1 overflow-hidden;
    }

    .editor-header {
        @apply flex items-center justify-between;
        @apply pb-2;
    }

    .editor-split {
        @apply frow-3;
        @apply flex-1 overflow-hidden;
    }

    .editor-split.schema-collapsed {
        @apply gap-0;
    }

    .editor-panel {
        @apply fcol-2 flex-1 overflow-hidden;
    }

    .editor-split.schema-collapsed .editor-panel:first-child {
        @apply flex-none w-full;
    }

    .editor-split.schema-collapsed .editor-panel:last-child {
        @apply hidden;
    }

    .editor-label {
        @apply text-sm font-semibold self-end text-ink-0;
    }

    .error-message {
        @apply fcol-1 p-2 text-lvl-err;
    }

    .send-btn[data-bypass],
    .send-btn[data-bypass]:hover:not(:disabled) {
        @apply bg-lvl-warn;
    }
</style>
