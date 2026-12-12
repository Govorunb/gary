import type { Session } from "#lib/app/session.svelte.js";
import { clamp, isApril1st, LogLevel } from "#lib/app/utils/index.js";
import { SvelteSet } from "svelte/reactivity";
import { DialogManager } from "./dialog-manager.svelte";
// Type-only: event-filter pulls in the event registry, and this module loads before it.
import type { EventLogFilter } from "./workspace/event-filter";

export type DashboardSidebarSide = "left" | "right";

export class UIState {
    selectedGameTab: number = $state(0);
    mobileOpenSidebar: DashboardSidebarSide | null = $state(null);
    eventLogFilter: EventLogFilter = $state({ selectedOnly: false, minimumLevel: LogLevel.Warning });
    /** Events acknowledged while the event log was open, regardless of filters or scroll position. */
    readonly seenEvents = new SvelteSet<string>();
    /** Expanded event rows, keyed by event ID so state survives virtualization. */
    readonly expandedEvents = new SvelteSet<string>();
    /** Expanded actions per game, keyed by `${gameConnId}\0${actionName}`. */
    readonly expandedActions = new SvelteSet<string>();
    /** Event the log should scroll to once it is open. Consumed by the event log. */
    eventLogScrollTarget: string | null = $state(null);
    readonly dialogs = new DialogManager();
    aprilFools: boolean;

    get anyDialogOpen() {
        return this.dialogs.anyDialogOpen;
    }

    constructor(private readonly session: Session) {
        $effect(() => {
            const gameIds = new Set(session.registry.games.map((g) => g.conn.id));
            this.selectedGameTab = clamp(this.selectedGameTab, 0, session.registry.games.length - 1);
            for (const key of this.expandedActions) {
                const gameId = key.slice(0, key.indexOf("\0"));
                if (!gameIds.has(gameId)) this.expandedActions.delete(key);
            }
            const active = this.dialogs.activeDialog;
            if (active && "game" in active && (!gameIds.has(active.game.conn.id) || active.game.conn.closed)) {
                this.dialogs.closeDialog();
            }
        });
        $effect(() => {
            this.dialogs.setPrefsLoadErrorOpen(!!session.userPrefs.loadError);
        });
        this.aprilFools = $derived.by(() => {
            const { userPrefs } = this.session;
            if (userPrefs.dev.aprilFools !== "auto") return userPrefs.dev.aprilFools === "on";
            return isApril1st()
                && !userPrefs.app.joyless
                && userPrefs.app.garyGoldMembershipEndsAfter !== new Date().getFullYear();
        });
    }

    devToggleAprilFools() {
        this.session.userPrefs.dev.aprilFools = this.aprilFools ? "off" : "on";
    }

    isSidebarCollapsed(side: DashboardSidebarSide) {
        switch (side) {
            case "left":
                return this.session.userPrefs.app.dashboard.sidebars.leftCollapsed;
            case "right":
                return this.session.userPrefs.app.dashboard.sidebars.rightCollapsed;
        }
    }

    setSidebarCollapsed(side: DashboardSidebarSide, collapsed: boolean) {
        switch (side) {
            case "left":
                this.session.userPrefs.app.dashboard.sidebars.leftCollapsed = collapsed;
                break;
            case "right":
                this.session.userPrefs.app.dashboard.sidebars.rightCollapsed = collapsed;
                break;
        }
    }

    toggleSidebar(side: DashboardSidebarSide) {
        this.setSidebarCollapsed(side, !this.isSidebarCollapsed(side));
    }

    isMobileSidebarOpen(side: DashboardSidebarSide) {
        return this.mobileOpenSidebar === side;
    }

    openMobileSidebar(side: DashboardSidebarSide) {
        this.mobileOpenSidebar = side;
    }

    closeMobileSidebar() {
        this.mobileOpenSidebar = null;
    }

    /** Opens the event log (as a drawer on narrow viewports) scrolled to the given event. */
    revealEvent(eventId: string, narrowViewport: boolean) {
        this.eventLogScrollTarget = eventId;
        if (narrowViewport) {
            this.openMobileSidebar("right");
        } else {
            this.setSidebarCollapsed("right", false);
        }
    }

    selectGameTab(gameId: string) {
        const i = this.session.registry.games.findIndex((g) => g.conn.id === gameId);
        if (i === -1) return;
        this.selectedGameTab = i;
    }

    isActionExpanded(gameConnId: string, actionName: string) {
        return this.expandedActions.has(`${gameConnId}\0${actionName}`);
    }

    setActionExpanded(gameConnId: string, actionName: string, open: boolean) {
        const key = `${gameConnId}\0${actionName}`;
        if (open) this.expandedActions.add(key);
        else this.expandedActions.delete(key);
    }
}
