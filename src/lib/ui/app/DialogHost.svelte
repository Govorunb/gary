<script lang="ts">
    import { getUIState, getUpdater } from "#lib/app/utils/di.js";
    import { clearLocalStorage } from "#lib/app/utils/index.js";
    import Dialog from "#lib/ui/common/Dialog.svelte";
    import DiagnosticsDialog from "./DiagnosticsDialog.svelte";
    import HotkeysDialog from "./HotkeysDialog.svelte";
    import ManualSendDialog from "./ManualSendDialog.svelte";
    import RawMessageDialog from "./RawMessageDialog.svelte";
    import SettingsDialog from "./SettingsDialog.svelte";
    import UpdateDialog from "./UpdateDialog.svelte";

    const dialogs = getUIState().dialogs;
    const updater = getUpdater();
    const activeDialog = $derived(dialogs.activeDialog);
</script>

{#if activeDialog?.type === "manualSend"}
    <ManualSendDialog
        action={activeDialog.action}
        game={activeDialog.game}
        bind:open={() => true, (open) => !open && dialogs.closeDialog("manualSend")}
    />
{:else if activeDialog?.type === "rawMessage"}
    <RawMessageDialog
        game={activeDialog.game}
        bind:open={() => true, (open) => !open && dialogs.closeDialog("rawMessage")}
    />
{:else if activeDialog?.type === "diagnostics"}
    <DiagnosticsDialog
        game={activeDialog.game}
        bind:open={() => true, (open) => !open && dialogs.closeDialog("diagnostics")}
    />
{:else if activeDialog?.type === "update" && updater.update}
    <UpdateDialog bind:open={() => true, (open) => !open && dialogs.closeDialog("update")} />
{:else if activeDialog?.type === "settings"}
    <SettingsDialog bind:open={() => true, (open) => !open && dialogs.closeDialog("settings")} />
{:else if activeDialog?.type === "hotkeys"}
    <HotkeysDialog bind:open={() => true, (open) => !open && dialogs.closeDialog("hotkeys")} />
{:else if activeDialog?.type === "resetPrefs"}
    <Dialog open={true} onOpenChange={(d) => { if (!d.open) dialogs.closeDialog("resetPrefs"); }} class="attention">
        {#snippet title()}
            <h3>Reset app preferences</h3>
        {/snippet}
        {#snippet body()}
            <p>Proceeding will delete your saved preferences and reload the app.</p>
            <p class="note">There will be no going back.</p>
        {/snippet}
        {#snippet footer()}
            <div class="flex-1"></div>
            <div class="frow-2">
                <button class="btn" onclick={() => dialogs.closeDialog("resetPrefs")}>Cancel</button>
                <button class="btn btn-danger" onclick={clearLocalStorage}>Reset preferences</button>
            </div>
        {/snippet}
    </Dialog>
{/if}
