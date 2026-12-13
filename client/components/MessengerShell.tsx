import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import {
  type CompactPane,
  resolveMessengerPaneVisibility,
} from "../models/ui-prefs-store.js";

export interface MessengerShellProps {
  readonly compact: boolean;
  readonly sessionsRailVisibleWide: boolean;
  readonly workersDrawerOpenWide: boolean;
  readonly compactPane: CompactPane;
  readonly sessionsRail: ReactNode;
  readonly relayPane: ReactNode;
  readonly children: ReactNode;
}

/** Responsive 3-zone messenger shell keeping center chat mounted across compact drawer toggles. */
export function MessengerShell({
  compact,
  sessionsRailVisibleWide,
  workersDrawerOpenWide,
  compactPane,
  sessionsRail,
  relayPane,
  children,
}: MessengerShellProps) {
  const visibility = resolveMessengerPaneVisibility({
    compact,
    sessionsRailVisibleWide,
    workersDrawerOpenWide,
    compactPane,
  });
  const chatHidden = !visibility.showChat;

  return (
    <View style={styles.root}>
      {visibility.showSessions ? (
        <View
          style={compact ? styles.compactPaneWrapper : styles.wideSessionsColumn}
        >
          {sessionsRail}
        </View>
      ) : null}

      <View
        style={[styles.chatColumn, chatHidden ? styles.hidden : null]}
        accessibilityElementsHidden={chatHidden}
        importantForAccessibility={chatHidden ? "no-hide-descendants" : "auto"}
        aria-hidden={chatHidden}
      >
        {children}
      </View>

      {visibility.showWorkers ? (
        <View
          style={compact ? styles.compactPaneWrapper : styles.wideRelayColumn}
        >
          {relayPane}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    flexDirection: "row",
    minHeight: 0,
  },
  wideSessionsColumn: {
    width: 274,
    minWidth: 230,
    maxWidth: "32%",
    minHeight: 0,
  },
  chatColumn: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  wideRelayColumn: {
    width: 356,
    minWidth: 290,
    maxWidth: "38%",
    minHeight: 0,
  },
  compactPaneWrapper: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  hidden: {
    display: "none",
  },
});
