import { useSyncExternalStore } from "react";

export interface UiPrefsState {
  readonly paseoSidebarExpanded: boolean;
  readonly sessionsRailVisibleWide: boolean;
  readonly workersDrawerOpenWide: boolean;
}

export type CompactPane = "chat" | "sessions" | "workers";

export interface MessengerPaneVisibility {
  readonly showSessions: boolean;
  readonly showChat: boolean;
  readonly showWorkers: boolean;
}

export interface UiPrefsStore {
  getState(): UiPrefsState;
  subscribe(listener: () => void): () => void;
  togglePaseoSidebar(): void;
  setPaseoSidebarExpanded(expanded: boolean): void;
  toggleSessionsRailWide(): void;
  setSessionsRailWide(visible: boolean): void;
  toggleWorkersDrawerWide(): void;
  setWorkersDrawerWide(open: boolean): void;
}

const DEFAULT_UI_PREFS: UiPrefsState = {
  paseoSidebarExpanded: true,
  sessionsRailVisibleWide: true,
  workersDrawerOpenWide: false,
};

/** Creates an external store for UI layout toggle preferences compatible with `useSyncExternalStore`. */
export function createUiPrefsStore(initial?: Partial<UiPrefsState>): UiPrefsStore {
  let state: UiPrefsState = {
    paseoSidebarExpanded:
      initial?.paseoSidebarExpanded ?? DEFAULT_UI_PREFS.paseoSidebarExpanded,
    sessionsRailVisibleWide:
      initial?.sessionsRailVisibleWide ?? DEFAULT_UI_PREFS.sessionsRailVisibleWide,
    workersDrawerOpenWide:
      initial?.workersDrawerOpenWide ?? DEFAULT_UI_PREFS.workersDrawerOpenWide,
  };
  const listeners = new Set<() => void>();

  function update(patch: Partial<UiPrefsState>): void {
    const next: UiPrefsState = {
      paseoSidebarExpanded: patch.paseoSidebarExpanded ?? state.paseoSidebarExpanded,
      sessionsRailVisibleWide:
        patch.sessionsRailVisibleWide ?? state.sessionsRailVisibleWide,
      workersDrawerOpenWide: patch.workersDrawerOpenWide ?? state.workersDrawerOpenWide,
    };
    if (
      next.paseoSidebarExpanded === state.paseoSidebarExpanded &&
      next.sessionsRailVisibleWide === state.sessionsRailVisibleWide &&
      next.workersDrawerOpenWide === state.workersDrawerOpenWide
    ) {
      return;
    }
    state = next;
    for (const listener of [...listeners]) {
      listener();
    }
  }

  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    togglePaseoSidebar: () => {
      update({ paseoSidebarExpanded: !state.paseoSidebarExpanded });
    },
    setPaseoSidebarExpanded: (expanded: boolean) => {
      update({ paseoSidebarExpanded: expanded });
    },
    toggleSessionsRailWide: () => {
      update({ sessionsRailVisibleWide: !state.sessionsRailVisibleWide });
    },
    setSessionsRailWide: (visible: boolean) => {
      update({ sessionsRailVisibleWide: visible });
    },
    toggleWorkersDrawerWide: () => {
      update({ workersDrawerOpenWide: !state.workersDrawerOpenWide });
    },
    setWorkersDrawerWide: (open: boolean) => {
      update({ workersDrawerOpenWide: open });
    },
  };
}

/** Shared UI preferences store for sidebar and messenger pane toggles. */
export const uiPrefsStore: UiPrefsStore = createUiPrefsStore();

/** Subscribes a React component to `uiPrefsStore` via `useSyncExternalStore`. */
export function useUiPrefs(): UiPrefsState {
  return useSyncExternalStore(
    uiPrefsStore.subscribe,
    uiPrefsStore.getState,
    uiPrefsStore.getState,
  );
}

/** Resolves pane visibility so compact panes never overlap while wide mode honors independent toggles. */
export function resolveMessengerPaneVisibility(input: {
  readonly compact: boolean;
  readonly sessionsRailVisibleWide: boolean;
  readonly workersDrawerOpenWide: boolean;
  readonly compactPane: CompactPane;
}): MessengerPaneVisibility {
  if (input.compact) {
    switch (input.compactPane) {
      case "chat":
        return { showSessions: false, showChat: true, showWorkers: false };
      case "sessions":
        return { showSessions: true, showChat: false, showWorkers: false };
      case "workers":
        return { showSessions: false, showChat: false, showWorkers: true };
      default: {
        const _exhaustive: never = input.compactPane;
        return _exhaustive;
      }
    }
  }

  return {
    showSessions: input.sessionsRailVisibleWide,
    showChat: true,
    showWorkers: input.workersDrawerOpenWide,
  };
}
