import type { PluginTheme } from "@getpaseo/plugin";
import type {
  PluginOpenScreenInput,
  PluginScreenProps,
} from "@getpaseo/plugin/client";
import { AgentChat, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { RelaySnapshot, WorkerLink } from "../../shared/types.js";
import {
  filterWorkersForScope,
  type RelayScope,
  selectWorkerDecisions,
} from "../models/relay-view-models.js";
import { BotAvatar, buildBotsByProfileMap } from "./BotAvatar.js";
import { DecisionCard } from "./DecisionCards.js";

export interface RelayPaneProps {
  readonly snapshot: RelaySnapshot | null;
  readonly scope: RelayScope;
  readonly theme: PluginTheme;
  readonly hostId: string;
  readonly compact?: boolean;
  readonly navigation?: PluginScreenProps["navigation"];
  readonly openScreen?: (input: PluginOpenScreenInput) => void;
  readonly onClose?: () => void;
}

function workerStatusStyle(
  status: WorkerLink["status"],
  theme: PluginTheme,
): { readonly label: string; readonly color: string } {
  switch (status) {
    case "running":
      return { label: "Running", color: theme.colors.accent };
    case "idle":
      return { label: "Idle", color: theme.colors.statusSuccess };
    case "initializing":
      return { label: "Starting", color: theme.colors.statusWarning };
    case "error":
      return { label: "Error", color: theme.colors.statusDanger };
    case "closed":
      return { label: "Closed", color: theme.colors.foregroundMuted };
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

/** Right-hand Paseo Relay pane showing linked coding workers, inline decisions, and single-worker `AgentChat`. */
export function RelayPane({
  snapshot,
  scope,
  theme,
  hostId,
  compact = false,
  navigation,
  openScreen,
  onClose,
}: RelayPaneProps) {
  const [focusedAgentId, setFocusedAgentId] = useState<string | null>(null);
  const supportsInlineAgentChat = typeof AgentChat === "function";
  const canOpenWorkspaceTab = typeof navigation?.openAgent === "function";

  const scopeKey =
    scope.kind === "bot" ? `bot:${scope.profile}` : `group:${scope.roomId}`;

  useEffect(() => {
    setFocusedAgentId(null);
  }, [scopeKey]);

  const workers = snapshot ? filterWorkersForScope(snapshot, scope) : [];
  const botsByProfile = buildBotsByProfileMap(snapshot?.bots);
  const focusedWorker =
    focusedAgentId !== null
      ? (workers.find((worker) => worker.agentId === focusedAgentId) ?? null)
      : null;

  if (focusedAgentId !== null) {
    const headerTitle =
      focusedWorker?.title?.trim() ||
      focusedWorker?.branch?.trim() ||
      focusedAgentId;

    return (
      <View
        style={[
          styles.container,
          {
            backgroundColor: theme.colors.surface0,
            borderColor: theme.colors.border,
          },
        ]}
      >
        <View
          style={[
            styles.headerBar,
            {
              backgroundColor: theme.colors.surface1,
              borderBottomColor: theme.colors.border,
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back to workers"
            onPress={() => setFocusedAgentId(null)}
            style={[
              styles.headerButton,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Text style={[styles.headerButtonText, { color: theme.colors.foreground }]}>
              Back to workers
            </Text>
          </Pressable>

          <Text
            style={[styles.focusedTitle, { color: theme.colors.foreground }]}
            numberOfLines={1}
          >
            {headerTitle}
          </Text>

          {canOpenWorkspaceTab && navigation ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open Workspace Tab"
              onPress={() =>
                navigation.openAgent({
                  agentId: focusedAgentId,
                  ...(hostId ? { serverId: hostId } : {}),
                })
              }
              style={[
                styles.headerButton,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Text style={[styles.headerButtonText, { color: theme.colors.accent }]}>
                Open Workspace Tab
              </Text>
            </Pressable>
          ) : null}
        </View>

        {supportsInlineAgentChat ? (
          <View style={styles.agentChatBody}>
            <AgentChat agentId={focusedAgentId} hostId={hostId} />
          </View>
        ) : (
          <View style={styles.emptyBox}>
            <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
              Inline AgentChat requires a newer Paseo client.
            </Text>
          </View>
        )}
      </View>
    );
  }

  const totalPending = workers.reduce((sum, worker) => sum + worker.pendingCount, 0);

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.surface0,
          borderColor: theme.colors.border,
        },
      ]}
    >
      <View
        style={[
          styles.headerBar,
          {
            backgroundColor: theme.colors.surface1,
            borderBottomColor: theme.colors.border,
          },
        ]}
      >
        <View style={styles.headerTitleGroup}>
          <Text style={[styles.headerTitle, { color: theme.colors.foreground }]}>
            Paseo Relay
          </Text>
          <View
            style={[
              styles.countPill,
              { backgroundColor: theme.colors.surface2 },
            ]}
          >
            <Text style={[styles.countPillText, { color: theme.colors.foregroundMuted }]}>
              {workers.length}
            </Text>
          </View>
          {totalPending > 0 ? (
            <View
              style={[
                styles.countPill,
                { backgroundColor: theme.colors.statusWarning },
              ]}
            >
              <Text
                style={[
                  styles.countPillText,
                  { color: theme.colors.accentForeground },
                ]}
              >
                {totalPending} waiting
              </Text>
            </View>
          ) : null}
        </View>

        {onClose ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close Relay"
            onPress={onClose}
            style={[
              styles.headerButton,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Text style={[styles.headerButtonText, { color: theme.colors.foreground }]}>
              Close
            </Text>
          </Pressable>
        ) : null}
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { padding: compact ? 10 : 12 },
        ]}
      >
        {!snapshot ? (
          <View style={styles.emptyBox}>
            <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
              Loading linked Paseo workers...
            </Text>
          </View>
        ) : workers.length === 0 ? (
          <View style={styles.emptyBox}>
            <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
              {scope.kind === "bot"
                ? `No active Paseo workers linked to @${scope.profile}.`
                : "No active Paseo workers linked to members of this room."}
            </Text>
          </View>
        ) : (
          workers.map((worker) => {
            const statusInfo = workerStatusStyle(worker.status, theme);
            const decisions = selectWorkerDecisions(snapshot, worker.agentId);
            const workerTitle = worker.title?.trim() || worker.agentId;
            const workerBot = botsByProfile.get(worker.botProfile);

            return (
              <View
                key={worker.agentId}
                style={[
                  styles.workerCard,
                  {
                    backgroundColor: theme.colors.surface1,
                    borderColor:
                      worker.pendingCount > 0
                        ? theme.colors.statusWarning
                        : theme.colors.border,
                  },
                ]}
              >
                <View style={styles.workerHeader}>
                  <Text
                    style={[styles.workerTitle, { color: theme.colors.foreground }]}
                    numberOfLines={2}
                  >
                    {workerTitle}
                  </Text>
                  <View
                    style={[
                      styles.statusBadge,
                      {
                        backgroundColor: theme.colors.surface2,
                        borderColor: statusInfo.color,
                      },
                    ]}
                  >
                    <Text style={[styles.statusBadgeText, { color: statusInfo.color }]}>
                      {statusInfo.label}
                    </Text>
                  </View>
                </View>

                <View style={styles.metaRow}>
                  <View style={styles.botMetaBadge}>
                    <BotAvatar
                      profile={worker.botProfile}
                      title={workerBot?.title ?? worker.botProfile}
                      avatarDataUrl={workerBot?.avatarDataUrl ?? null}
                      size={18}
                      theme={theme}
                    />
                    <Text style={[styles.metaChip, { color: theme.colors.accent }]}>
                      @{worker.botProfile}
                    </Text>
                  </View>
                  {worker.branch ? (
                    <Text
                      style={[styles.metaChip, { color: theme.colors.foregroundMuted }]}
                      numberOfLines={1}
                    >
                      {worker.branch}
                    </Text>
                  ) : null}
                  {worker.model ? (
                    <Text
                      style={[styles.metaChip, { color: theme.colors.foregroundMuted }]}
                      numberOfLines={1}
                    >
                      {worker.model}
                    </Text>
                  ) : null}
                  {worker.diffStat ? (
                    <View style={styles.diffRow}>
                      <Text
                        style={[styles.diffAdd, { color: theme.colors.statusSuccess }]}
                      >
                        +{worker.diffStat.additions}
                      </Text>
                      <Text
                        style={[styles.diffDel, { color: theme.colors.statusDanger }]}
                      >
                        -{worker.diffStat.deletions}
                      </Text>
                    </View>
                  ) : null}
                </View>

                {decisions.length > 0 ? (
                  <View style={styles.decisionsList}>
                    {decisions.map((decision) => (
                      <DecisionCard
                        key={decision.id}
                        item={decision}
                        botsByProfile={botsByProfile}
                        theme={theme}
                        compact={compact}
                        openScreen={openScreen}
                        showNavigation={false}
                      />
                    ))}
                  </View>
                ) : null}

                <View style={styles.workerActions}>
                  {supportsInlineAgentChat ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Show Live AgentChat"
                      onPress={() => setFocusedAgentId(worker.agentId)}
                      style={[
                        styles.primaryButton,
                        { backgroundColor: theme.colors.accent },
                      ]}
                    >
                      <Text
                        style={[
                          styles.primaryButtonText,
                          { color: theme.colors.accentForeground },
                        ]}
                      >
                        Show Live AgentChat
                      </Text>
                    </Pressable>
                  ) : null}

                  {canOpenWorkspaceTab && navigation ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Open Workspace Tab"
                      onPress={() =>
                        navigation.openAgent({
                          agentId: worker.agentId,
                          ...(hostId ? { serverId: hostId } : {}),
                        })
                      }
                      style={[
                        styles.secondaryButton,
                        {
                          backgroundColor: theme.colors.surface2,
                          borderColor: theme.colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.secondaryButtonText,
                          { color: theme.colors.foreground },
                        ]}
                      >
                        Open Workspace Tab
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            );
          })
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    minHeight: 0,
    borderLeftWidth: 1,
  },
  headerBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  headerTitleGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 1,
  },
  headerTitle: {
    fontSize: 14,
    fontWeight: "600",
  },
  focusedTitle: {
    flex: 1,
    fontSize: 13,
    fontWeight: "600",
  },
  countPill: {
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  countPillText: {
    fontSize: 11,
    fontWeight: "600",
  },
  headerButton: {
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  headerButtonText: {
    fontSize: 12,
    fontWeight: "600",
  },
  agentChatBody: {
    flex: 1,
    minHeight: 0,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    gap: 10,
  },
  emptyBox: {
    padding: 16,
    alignItems: "center",
  },
  emptyText: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
  },
  workerCard: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    gap: 8,
  },
  workerHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
  },
  workerTitle: {
    flex: 1,
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 19,
  },
  statusBadge: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: "600",
  },
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  botMetaBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  metaChip: {
    fontSize: 12,
    lineHeight: 16,
  },
  diffRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  diffAdd: {
    fontSize: 12,
    fontWeight: "600",
  },
  diffDel: {
    fontSize: 12,
    fontWeight: "600",
  },
  decisionsList: {
    gap: 8,
  },
  workerActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  primaryButton: {
    borderRadius: 7,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  primaryButtonText: {
    fontSize: 12,
    fontWeight: "600",
  },
  secondaryButton: {
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  secondaryButtonText: {
    fontSize: 12,
    fontWeight: "600",
  },
});

export {
  filterWorkersForScope,
  selectWorkerDecisions,
  type RelayScope,
};
