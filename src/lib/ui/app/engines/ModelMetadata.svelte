<script lang="ts">
    import type { EngineError } from '#lib/app/engines/index.svelte.js';
    import {
        zModelMetadata,
        type ModelMetadata,
        type ModelMetadataOverrides,
    } from '#lib/app/engines/llm/model-metadata.js';
    import { scrubSecrets } from '#lib/app/events/sensitive.js';
    import { getUserPrefs } from '#lib/app/utils/di.js';
    import Field from '#lib/ui/common/form/Field.svelte';
    import type { Result } from 'neverthrow';
    import { untrack } from 'svelte';

    interface Props {
        modelId?: string;
        overrides?: ModelMetadataOverrides;
        autoLoad?: boolean;
        sourceId?: string;
        secrets?: readonly string[];
        loadMetadata?: (
            modelId: string,
            refresh?: boolean,
        ) => Promise<Result<ModelMetadata, EngineError>>;
    }

    let {
        modelId = '',
        overrides = $bindable(),
        autoLoad = false,
        sourceId = '',
        secrets = [],
        loadMetadata,
    }: Props = $props();

    const userPrefs = getUserPrefs();

    let providerMetadata: ModelMetadata | undefined = $state();
    let loadError: string | undefined = $state();
    let isLoading = $state(false);
    let open = $state(false);
    let requestVersion = 0;
    let lastAutomaticLookup: {
        model: string;
        sourceId: string;
        enabled: boolean;
    } | undefined;

    const model = $derived(modelId.trim());
    const override = $derived(model ? overrides?.[model] : undefined);
    const contextWindow = $derived(override?.contextWindow ?? providerMetadata?.contextWindow);

    $effect(() => {
        const requestedModel = model;
        const shouldAutoLoad = autoLoad;
        const requestedSourceId = sourceId;
        const loader = untrack(() => loadMetadata);
        if (
            lastAutomaticLookup?.model === requestedModel
            && lastAutomaticLookup.sourceId === requestedSourceId
            && lastAutomaticLookup.enabled === shouldAutoLoad
        ) return;
        lastAutomaticLookup = {
            model: requestedModel,
            sourceId: requestedSourceId,
            enabled: shouldAutoLoad,
        };

        const version = ++requestVersion;
        providerMetadata = undefined;
        loadError = undefined;
        isLoading = false;

        if (!requestedModel || !shouldAutoLoad || !loader) return;
        const timeout = window.setTimeout(
            () => void refresh(requestedModel, version, false, loader),
            650,
        );
        return () => window.clearTimeout(timeout);
    });

    async function refresh(
        requestedModel: string,
        version = ++requestVersion,
        bypassCache = false,
        loader = loadMetadata,
    ) {
        if (!requestedModel || !loader) return;
        isLoading = true;
        loadError = undefined;
        const result = await loader(requestedModel, bypassCache);
        if (version !== requestVersion || model !== requestedModel) return;

        if (result.isOk()) {
            providerMetadata = result.value;
        } else {
            providerMetadata = undefined;
            loadError = scrubSecrets(result.error.message, [...userPrefs.secrets, ...secrets]);
            open = true;
        }
        isLoading = false;
    }

    function refreshCurrentModel() {
        if (!model) return;
        void refresh(model, ++requestVersion, true);
    }

    function setContextWindow(value: number | undefined) {
        if (!model) return;
        const next = { ...overrides };
        if (
            value === undefined
            || !Number.isFinite(value)
            || value === providerMetadata?.contextWindow
        ) {
            delete next[model];
        } else {
            next[model] = { contextWindow: value };
        }
        overrides = Object.keys(next).length ? next : undefined;
    }

    function useProviderValue() {
        setContextWindow(undefined);
    }
</script>

<details class="details-box metadata-details" bind:open>
    <summary>
        <span>Model metadata</span>
        {#if override}
            <span class="badge source-badge override">Override</span>
        {:else if providerMetadata}
            <span class="badge source-badge">Provider</span>
        {/if}
    </summary>

    <div class="metadata-content">
        {#if !model}
            <p class="note">Enter a model ID to configure its metadata.</p>
        {:else}
            <Field
                schema={zModelMetadata.shape.contextWindow}
                bind:value={() => contextWindow, (value) => setContextWindow(value || undefined)}
                disabled={isLoading}
            />
            <p class="note">
                Maximum combined prompt and response size, in tokens. Editing this value overrides provider metadata for <code>{model}</code>.
            </p>

            {#if isLoading}
                <div class="metadata-skeleton" role="status" aria-label="Loading model metadata"></div>
            {:else if loadError}
                <p class="metadata-error" role="status">{loadError}</p>
            {/if}

            <div class="metadata-actions">
                {#if loadMetadata}
                    <button
                        type="button"
                        class="btn"
                        onclick={refreshCurrentModel}
                        disabled={isLoading}
                    >
                        {providerMetadata ? 'Refresh metadata' : 'Load metadata'}
                    </button>
                {/if}
                {#if override && providerMetadata}
                    <button
                        type="button"
                        class="btn"
                        onclick={useProviderValue}
                    >
                        Use provider value
                    </button>
                {/if}
            </div>
        {/if}
    </div>
</details>

<style lang="postcss">
    @reference "global.css";

    .source-badge {
        &.override {
            @apply text-src-actor;
            background-color: color-mix(in oklab, var(--color-src-actor) 18%, transparent);
        }
    }

    .metadata-content {
        @apply fcol-2;
    }

    code {
        @apply text-ink-1;
    }

    .metadata-actions {
        @apply frow-2 flex-wrap;
    }

    .metadata-error {
        @apply text-xs text-lvl-err;
    }

    .metadata-skeleton {
        @apply h-4 w-48 rounded bg-layer-4 animate-pulse;
    }

    @media (prefers-reduced-motion: reduce) {
        .metadata-skeleton {
            animation: none;
        }
    }
</style>
