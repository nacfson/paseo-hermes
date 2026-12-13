import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Markdown, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  type ScrollView as NativeScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { GroupLogEntry } from "../../shared/types.js";
import { DecisionCard } from "../components/DecisionCards.js";
import { RelayPane } from "../components/RelayPane.js";
import {
  ChatComposer,
  ConnectionPill,
  ErrorBanner,
  RelaySplitLayout,
  RelayToggleButton,
} from "../components/ScreenChrome.js";
import { useGroupRoomStream, useRelaySnapshot } from "../hooks/useRelayState.js";
import {
  filterWorkersForScope,
  type GroupApprovalItem,
} from "../models/relay-view-models.js";
import {
  appendMentionToDraft,
  buildGroupMentionChips,
  resolveGroupScreenState,
} from "../models/screen-view-models.js";

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNearScrollBottom(event: NativeSyntheticEvent<NativeScrollEvent>): boolean {
  const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
  return contentOffset.y + layoutMeasurement.height >= contentSize.height - 48;
}

function formatSpeakerLabel(entry: Extract<GroupLogEntry, { kind: "message" }>): string {
  return entry.senderRole === "bot" ? `@${entry.sender}` : entry.sender;
}

function speakerColor(
  senderRole: Extract<GroupLogEntry, { kind: "message" }>["senderRole"],
  theme: PluginTheme,
): string {
  switch (senderRole) {
    case "bot":
      return theme.colors.accent;
    case "user":
      return theme.colors.statusSuccess;
    case "system":
      return theme.colors.foregroundMuted;
    default: {
      const _exhaustive: never = senderRole;
      return _exhaustive;
    }
  }
}

function GroupLogEntryRow({
  entry,
  inlineApproval,
  compact,
  theme,
}: {
  readonly entry: GroupLogEntry;
  readonly inlineApproval: GroupApprovalItem | undefined;
  readonly compact: boolean;
  readonly theme: PluginTheme;
}) {
  switch (entry.kind) {
    case "message": {
      const borderColor = entry.isUserEscalation
        ? theme.colors.statusDanger
        : theme.colors.border;

      return (
        <View
          style={[
            styles.entryCard,
            {
              backgroundColor: theme.colors.surface1,
              borderColor,
              borderLeftWidth: entry.isUserEscalation ? 3 : 1,
            },
          ]}
        >
          <View style={styles.entryHeaderRow}>
            <View style={styles.speakerCluster}>
              <Text
                style={[
                  styles.speakerLabel,
                  { color: speakerColor(entry.senderRole, theme) },
                ]}
              >
                {formatSpeakerLabel(entry)}
              </Text>
              {entry.isUserEscalation ? (
                <View
                  style={[
                    styles.escalationPill,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.statusDanger,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.escalationPillText,
                      { color: theme.colors.statusDanger },
                    ]}
                  >
                    @user escalation
                  </Text>
                </View>
              ) : null}
            </View>

            {entry.mentions.length > 0 ? (
              <View style={styles.mentionsCluster}>
                {entry.mentions.map((mention) => (
                  <View
                    key={`${entry.id}:mention:${mention}`}
                    style={[
                      styles.mentionTag,
                      {
                        backgroundColor: theme.colors.surface2,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.mentionTagText,
                        {
                          color:
                            mention.toLowerCase() === "user"
                              ? theme.colors.statusDanger
                              : theme.colors.accent,
                        },
                      ]}
                    >
                      @{mention}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}
          </View>

          <Markdown>{entry.text}</Markdown>
        </View>
      );
    }

    case "approval_request":
      if (inlineApproval && !entry.resolved) {
        return (
          <DecisionCard
            item={inlineApproval}
            theme={theme}
            compact={compact}
            showNavigation={false}
          />
        );
      }
      return (
        <View
          style={[
            styles.statusRowCard,
            {
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <View style={styles.entryHeaderRow}>
            <Text style={[styles.speakerLabel, { color: theme.colors.statusWarning }]}>
              @{entry.memberProfile} · Approval
            </Text>
            <Text style={[styles.resolvedTag, { color: theme.colors.foregroundMuted }]}>
              {entry.resolved ? "Resolved" : "Pending"}
            </Text>
          </View>
          <Text style={[styles.monoDetail, { color: theme.colors.foreground }]}>
            {entry.commandOrDetail}
          </Text>
        </View>
      );

    case "status":
      return (
        <View
          style={[
            styles.statusRowCard,
            {
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Text style={[styles.statusLineText, { color: theme.colors.foregroundMuted }]}>
            {entry.sender}: {entry.text}
          </Text>
        </View>
      );

    default: {
      const _exhaustive: never = entry;
      return _exhaustive;
    }
  }
}

/** Full-screen Hermes Group Chat surface with room controls, live log, inline approvals, and member Relay pane. */
export function GroupChatScreen({
  host,
  theme,
  layout,
  navigation,
  params,
  openScreen,
}: PluginScreenProps) {
  const toast = useToast();
  const { snapshot, status: snapshotStatus, error: snapshotError, refresh } =
    useRelaySnapshot(host.id);
  const [relayVisible, setRelayVisible] = useState(!layout.compact);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [busyControl, setBusyControl] = useState<"stop" | "continue" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const logRef = useRef<NativeScrollView>(null);
  const pinnedToBottomRef = useRef(true);

  const requestedRoomId = params.roomId?.trim();
  const activeRoomId = requestedRoomId || snapshot?.groups[0]?.roomId || "";

  useEffect(() => {
    setDraft("");
    setActionError(null);
    pinnedToBottomRef.current = true;
  }, [activeRoomId]);

  const stream = useGroupRoomStream(activeRoomId);
  const resolved = resolveGroupScreenState({
    snapshot,
    requestedRoomId,
    streamRoom: stream.room,
    entries: stream.entries,
    approvals: stream.approvals,
  });

  const room = resolved.room;
  const members = room?.members ?? [];
  const linkedWorkers =
    snapshot && resolved.roomId
      ? filterWorkersForScope(snapshot, {
          kind: "group",
          roomId: resolved.roomId,
          members,
        })
      : [];
  const pendingWorkerCount = linkedWorkers.reduce(
    (sum, worker) => sum + worker.pendingCount,
    0,
  );
  const mentionHandles = buildGroupMentionChips(members);

  const lastSeq = stream.entries[stream.entries.length - 1]?.seq ?? 0;
  const scrollSignal = `${resolved.roomId}:${stream.entries.length}:${lastSeq}:${resolved.trailingApprovals.length}`;

  useEffect(() => {
    if (pinnedToBottomRef.current) {
      logRef.current?.scrollToEnd({ animated: false });
    }
  }, [scrollSignal]);

  const cleanRoomName =
    room?.name.trim().replace(/^#+/, "") || resolved.roomId || "Group Chat";

  async function handleSend() {
    const clean = draft.trim();
    if (!clean || !resolved.roomId || sending) {
      return;
    }
    setSending(true);
    setActionError(null);
    pinnedToBottomRef.current = true;
    try {
      await stream.sendMessage(clean);
      setDraft("");
    } catch (error) {
      const message = toErrorMessage(error);
      setActionError(message);
      toast.error(message);
    } finally {
      setSending(false);
    }
  }

  async function handleControl(action: "stop" | "continue") {
    if (!resolved.roomId || busyControl !== null) {
      return;
    }
    setBusyControl(action);
    setActionError(null);
    try {
      if (action === "stop") {
        await stream.stop();
      } else {
        await stream.continueDiscussion(
          room?.activeDiscussionEventId ?? undefined,
        );
      }
    } catch (error) {
      const message = toErrorMessage(error);
      setActionError(message);
      toast.error(message);
    } finally {
      setBusyControl(null);
    }
  }

  return (
    <View style={[styles.screen, { backgroundColor: theme.colors.surface0 }]}>
      <View
        style={[
          styles.header,
          {
            backgroundColor: theme.colors.surface1,
            borderBottomColor: theme.colors.border,
          },
        ]}
      >
        <View style={styles.headerTopRow}>
          <View style={styles.titleCluster}>
            <Text style={[styles.roomTitle, { color: theme.colors.foreground }]}>
              #{cleanRoomName}
            </Text>
            {room?.isRunning ? (
              <View
                style={[
                  styles.runningBadge,
                  {
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.accent,
                  },
                ]}
              >
                <Text style={[styles.runningBadgeText, { color: theme.colors.accent }]}>
                  Running
                </Text>
              </View>
            ) : null}
          </View>

          <View style={styles.controlsCluster}>
            <ConnectionPill
              status={snapshot?.connection}
              hostLabel={room?.connectionId || "Hermes"}
              theme={theme}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Stop"
              disabled={!resolved.roomId || busyControl !== null}
              onPress={() => void handleControl("stop")}
              style={[
                styles.controlButton,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: room?.isRunning
                    ? theme.colors.statusDanger
                    : theme.colors.border,
                  opacity: !resolved.roomId || busyControl !== null ? 0.5 : 1,
                },
              ]}
            >
              <Text
                style={[
                  styles.controlButtonText,
                  {
                    color: room?.isRunning
                      ? theme.colors.statusDanger
                      : theme.colors.foreground,
                  },
                ]}
              >
                {busyControl === "stop" ? "Stopping..." : "Stop"}
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Continue"
              disabled={!resolved.roomId || busyControl !== null}
              onPress={() => void handleControl("continue")}
              style={[
                styles.controlButton,
                {
                  backgroundColor: room?.activeDiscussionEventId
                    ? theme.colors.accent
                    : theme.colors.surface2,
                  borderColor: room?.activeDiscussionEventId
                    ? theme.colors.accent
                    : theme.colors.border,
                  opacity: !resolved.roomId || busyControl !== null ? 0.5 : 1,
                },
              ]}
            >
              <Text
                style={[
                  styles.controlButtonText,
                  {
                    color: room?.activeDiscussionEventId
                      ? theme.colors.accentForeground
                      : theme.colors.foreground,
                  },
                ]}
              >
                {busyControl === "continue" ? "Continuing..." : "Continue"}
              </Text>
            </Pressable>

            <RelayToggleButton
              relayVisible={relayVisible}
              pendingCount={pendingWorkerCount}
              onToggle={() => setRelayVisible((prev) => !prev)}
              theme={theme}
            />
          </View>
        </View>

        {members.length > 0 || room?.topic ? (
          <View style={styles.metaRow}>
            {members.map((member) => (
              <View
                key={member}
                style={[
                  styles.memberPill,
                  {
                    backgroundColor: theme.colors.surface2,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <Text style={[styles.memberPillText, { color: theme.colors.foreground }]}>
                  @{member}
                </Text>
              </View>
            ))}
            {room?.topic ? (
              <Text
                style={[styles.topicText, { color: theme.colors.foregroundMuted }]}
                numberOfLines={1}
              >
                {room.topic}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>

      <RelaySplitLayout
        compact={layout.compact}
        relayVisible={relayVisible}
        relayPane={
          <RelayPane
            snapshot={snapshot}
            scope={{
              kind: "group",
              roomId: resolved.roomId,
              members,
            }}
            theme={theme}
            hostId={host.id}
            compact={layout.compact}
            navigation={navigation}
            openScreen={openScreen}
            onClose={layout.compact ? () => setRelayVisible(false) : undefined}
          />
        }
      >
        <ScrollView
          ref={logRef}
          onScroll={(event) => {
            pinnedToBottomRef.current = isNearScrollBottom(event);
          }}
          scrollEventThrottle={100}
          style={styles.logScroll}
          contentContainerStyle={[
            styles.logContent,
            { padding: layout.compact ? 12 : 16 },
          ]}
        >
          {snapshotError ? (
            <ErrorBanner
              message={snapshotError}
              theme={theme}
              onRetry={() => void refresh()}
            />
          ) : null}

          {stream.error ? (
            <ErrorBanner message={stream.error} theme={theme} />
          ) : null}

          {!snapshot && snapshotStatus === "connecting" ? (
            <View style={styles.emptyBox}>
              <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
                Connecting to Hermes rooms...
              </Text>
            </View>
          ) : !resolved.roomId ? (
            <View style={styles.emptyBox}>
              <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
                No Hermes group rooms found.
              </Text>
            </View>
          ) : !stream.hasLoaded && !stream.error ? (
            <View style={styles.emptyBox}>
              <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
                Loading group transcript...
              </Text>
            </View>
          ) : stream.entries.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
                No messages in #{cleanRoomName} yet.
              </Text>
            </View>
          ) : (
            stream.entries.map((entry) => (
              <GroupLogEntryRow
                key={entry.id}
                entry={entry}
                inlineApproval={
                  entry.kind === "approval_request"
                    ? resolved.inlineApprovalsById.get(entry.approvalId)
                    : undefined
                }
                compact={layout.compact}
                theme={theme}
              />
            ))
          )}

          {resolved.trailingApprovals.length > 0 || stream.escalation ? (
            <View style={styles.attentionCards}>
              {resolved.trailingApprovals.map((approval) => (
                <DecisionCard
                  key={approval.id}
                  item={approval}
                  theme={theme}
                  compact={layout.compact}
                  showNavigation={false}
                />
              ))}
              {stream.escalation ? (
                <DecisionCard
                  item={stream.escalation}
                  theme={theme}
                  compact={layout.compact}
                  showNavigation={false}
                />
              ) : null}
            </View>
          ) : null}
        </ScrollView>

        <ChatComposer
          handles={mentionHandles}
          draft={draft}
          onChangeDraft={setDraft}
          onInsertMention={(handle) =>
            setDraft((current) => appendMentionToDraft(current, handle))
          }
          onSend={() => void handleSend()}
          placeholder={
            resolved.roomId ? `Message #${cleanRoomName}...` : "No room selected"
          }
          disabled={!resolved.roomId}
          sending={sending}
          errorText={actionError}
          compact={layout.compact}
          theme={theme}
        />
      </RelaySplitLayout>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    minHeight: 0,
  },
  header: {
    borderBottomWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 8,
  },
  headerTopRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  titleCluster: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 1,
  },
  roomTitle: {
    fontSize: 16,
    fontWeight: "600",
  },
  runningBadge: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  runningBadgeText: {
    fontSize: 11,
    fontWeight: "600",
  },
  controlsCluster: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  controlButton: {
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  controlButtonText: {
    fontSize: 12,
    fontWeight: "600",
  },
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  memberPill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  memberPillText: {
    fontSize: 11,
    fontWeight: "500",
  },
  topicText: {
    fontSize: 12,
    flexShrink: 1,
  },
  logScroll: {
    flex: 1,
  },
  logContent: {
    gap: 10,
  },
  entryCard: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    gap: 6,
  },
  entryHeaderRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  speakerCluster: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  speakerLabel: {
    fontSize: 12,
    fontWeight: "600",
  },
  escalationPill: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  escalationPillText: {
    fontSize: 11,
    fontWeight: "600",
  },
  mentionsCluster: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
  },
  mentionTag: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  mentionTagText: {
    fontSize: 11,
    fontWeight: "600",
  },
  statusRowCard: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 4,
  },
  resolvedTag: {
    fontSize: 11,
    fontWeight: "600",
  },
  monoDetail: {
    fontFamily: "monospace",
    fontSize: 12,
    lineHeight: 17,
  },
  statusLineText: {
    fontSize: 12,
    lineHeight: 17,
  },
  emptyBox: {
    paddingVertical: 28,
    paddingHorizontal: 16,
    alignItems: "center",
  },
  emptyText: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
  attentionCards: {
    gap: 8,
    marginTop: 4,
  },
});
