<script lang="ts">
    import { getCurrentWindow } from "@tauri-apps/api/window";
    import { isTauri } from "@tauri-apps/api/core";
    import { Minus, Square, Copy, X } from "@lucide/svelte";
    import { boolAttr } from "runed";
    import { onMount } from "svelte";
    import { on } from "svelte/events";
    import { getUserPrefs } from "#lib/app/utils/di.js";

    // Caption buttons for the frameless window. The browser (dev) build shows inert ones, so it lays out like the app.
    // Windows gets the flat full-height caption look; everything else gets round buttons like GTK apps.
    const win = isTauri() ? getCurrentWindow() : null;
    const userPrefs = getUserPrefs();
    const platform = $derived(userPrefs.dev.platform === "auto"
        ? (navigator.userAgent.includes("Windows") ? "windows" : "linux")
        : userPrefs.dev.platform);
    const style = $derived(platform === "windows" ? "windows" : "gtk");
    let maximized = $state(false);
    let focused = $state(typeof document === "undefined" ? true : document.hasFocus());

    onMount(() => {
        if (!win) {
            const offFocus = on(window, "focus", () => focused = true);
            const offBlur = on(window, "blur", () => focused = false);
            return () => {
                offFocus();
                offBlur();
            };
        }
        const linux = navigator.userAgent.includes("Linux");
        const sync = async () => {
            maximized = await win.isMaximized();
            if (linux) {
                const fullscreen = await win.isFullscreen();
                document.documentElement.toggleAttribute("data-rounded-window", !maximized && !fullscreen);
            }
        };
        void sync();
        void win.isFocused().then((f) => focused = f);
        const unlistenResize = win.onResized(sync);
        const unlistenFocus = win.onFocusChanged(({ payload }) => focused = payload);
        return () => {
            document.documentElement.removeAttribute("data-rounded-window");
            void unlistenResize.then((fn) => fn());
            void unlistenFocus.then((fn) => fn());
        };
    });
</script>

<div id="window-controls" class="window-controls" data-style={style} data-unfocused={boolAttr(!focused)}>
    <button class="caption-btn minimize" onclick={() => win?.minimize()} title="Minimize" aria-label="Minimize">
        <Minus />
    </button>
    <button class="caption-btn" onclick={() => win?.toggleMaximize()} title={maximized ? "Restore" : "Maximize"} aria-label={maximized ? "Restore" : "Maximize"}>
        {#if maximized}
            <Copy class="size-3!" />
        {:else}
            <Square class="size-3!" />
        {/if}
    </button>
    <button class="caption-btn close" onclick={() => win?.close()} title="Close" aria-label="Close">
        <X />
    </button>
</div>

<style lang="postcss">
    @reference "global.css";

    /* Above dialog backdrops, so the window can still be minimized or closed with a dialog open. */
    .window-controls {
        @apply relative layer-window-controls frow-0 items-center self-stretch;
    }
    .caption-btn {
        @apply inline-flex items-center justify-center text-ink-1 transition-colors;
        & > :global(svg) { @apply size-4; }
        &:focus-visible {
            @apply outline-none ring-2 ring-inset ring-accent;
        }
    }

    [data-style="windows"] {
        @apply -my-2 -mr-2.5 ml-1;
        & .caption-btn {
            @apply w-11 h-full;
            &:hover {
                @apply text-ink-0;
                background-color: var(--color-bar-control);
            }
            &.close:hover {
                @apply text-white bg-lvl-err;
            }
        }
    }

    [data-style="gtk"] {
        @apply gap-2 ml-2;
        & .caption-btn {
            @apply size-6 rounded-full text-ink-0;
            background-color: color-mix(in oklab, var(--color-ink-0) 12%, transparent);
            & > :global(svg) { @apply size-3.5; }
            &.minimize > :global(svg) { transform: translateY(3px); }
            &:hover {
                @apply text-ink-0;
                background-color: color-mix(in oklab, var(--color-ink-0) 22%, transparent);
            }
            &:active {
                @apply text-ink-0;
                background-color: color-mix(in oklab, var(--color-ink-0) 30%, transparent);
            }
        }
        &[data-unfocused] .caption-btn {
            @apply text-ink-2;
            background-color: color-mix(in oklab, var(--color-ink-0) 6%, transparent);
            &:hover {
                @apply text-ink-0;
                background-color: color-mix(in oklab, var(--color-ink-0) 22%, transparent);
            }
            &:active {
                @apply text-ink-0;
                background-color: color-mix(in oklab, var(--color-ink-0) 30%, transparent);
            }
        }
    }
</style>
