<script lang="ts">
    import { basicSetup, EditorView } from "codemirror";
    import { EditorState, Prec } from "@codemirror/state";
    import { keymap } from "@codemirror/view";
    import { json } from "@codemirror/lang-json";

    type Props = {
        code: string;
        open?: boolean;
        readonly?: boolean;
        focusOnOpen?: boolean;
        lineWrap?: boolean;
        minHeight?: string;
        maxHeight?: string;
        onChange?: (code: string) => void;
    };

    let {
        code,
        open = false,
        readonly = false,
        focusOnOpen = false,
        lineWrap = true,
        minHeight,
        maxHeight,
        onChange,
    }: Props = $props();

    let editorEl = $state<HTMLDivElement>();
    let view: EditorView | null = null;

    $effect(() => {
        if (!open) {
            view?.destroy();
            view = null;
            return;
        }

        if (!view) {
            const extensions = [
                basicSetup,
                // Dialogs bind Ctrl/Cmd+Enter to send; suppress CodeMirror's default insertBlankLine so it doesn't mutate the payload first.
                Prec.highest(keymap.of([{ key: "Mod-Enter", run: () => true }])),
                EditorView.contentAttributes.of({ "aria-label": "Code editor" }),
                json(),
                lineWrap ? EditorView.lineWrapping : [],
                ...(readonly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []),
            ];

            if (onChange) {
                extensions.push(
                    EditorView.updateListener.of((update) => {
                        if (update.docChanged && view) {
                            onChange(view.state.doc.toString());
                        }
                    })
                );
            }

            view = new EditorView({
                parent: editorEl,
                doc: code,
                extensions,
            });
            if (focusOnOpen && !readonly) {
                requestAnimationFrame(() => view?.focus());
            }
        } else {
            const currentDoc = view.state.doc.toString();
            if (currentDoc !== code) {
                view.dispatch({
                    changes: { from: 0, to: view.state.doc.length, insert: code },
                });
            }
        }
    });
</script>

<div class="codemirror-container"
    style:min-height={minHeight}
    style:max-height={maxHeight}
    bind:this={editorEl}
></div>

<style lang="postcss">
    @reference "global.css";

    .codemirror-container {
        @apply flex-1 overflow-auto;
        @apply rounded-lg ring-1 ring-inset ring-edge bg-layer-0;
        @apply text-xs;
        & :global(.cm-editor) {
            @apply h-full;
        }
    }
</style>
