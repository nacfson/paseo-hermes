import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import {
  type ScrollView as NativeScrollView,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  buildBotsByProfileMap,
  GroupAvatarStack,
} from "../components/BotAvatar.js";
import { GroupTimelineFeed } from "../components/ChatTimeline.js";
import { CreateGroupModal } from "../components/CreateGroupModal.js";
import { MessengerShell } from "../components/MessengerShell.js";
import { RelayPane } from "../components/RelayPane.js";
import {
  ChatComposer,
  ConnectionPill,
  ErrorBanner,
  SidebarToggleButton,
  updatePinnedScrollState,
  WorkersToggleButton,
} from "../components/ScreenChrome.js";
import { SessionsSidebarRail } from "../components/SessionsSidebarRail.js";
import { useGroupRoomStream, useRelaySnapshot } from "../hooks/useRelayState.js";
import { filterWorkersForScope } from "../models/relay-view-models.js";
import {
  appendMentionToDraft,
  buildGroupMentionChips,
  resolveGroupScreenState,
  selectInlineDecisionsForScope,
} from "../models/screen-view-models.js";
import {
  type CompactPane,
  resolveMessengerPaneVisibility,
  uiPrefsStore,
  useUiPrefs,
} from "../models/ui-prefs-store.js";

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Full-screen Hermes Group Chat messenger surface with collapsible rooms rail, timeline, floating composer, and Workers drawer. */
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
  const prefs = useUiPrefs();
  const [compactPane, setCompactPane] = useState<CompactPane>("chat");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [busyControl, setBusyControl] = useState<"stop" | "continue" | null>(null);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const logRef = useRef<NativeScrollView>(null);
  const pinnedToBottomRef = useRef(true);

  const requestedRoomId = params.roomId?.trim();
  const activeRoomId = requestedRoomId || snapshot?.groups[0]?.roomId || "";

  useEffect(() => {
    setDraft("");
    setActionError(null);
    setCompactPane("chat");
    pinnedToBottomRef.current = true;
  }, [activeRoomId]);

  const stream = useGroupRoomStream(activeRoomId, snapshot?.connection);
  const resolved = resolveGroupScreenState({
    snapshot,
    requestedRoomId,
    streamRoom: stream.room,
    entries: stream.entries,
    approvals: stream.approvals,
  });

  const room = resolved.room;
  const members = room?.members ?? [];
  const botsByProfile = buildBotsByProfileMap(snapshot?.bots);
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
  const inlineDecisions = resolved.roomId
    ? selectInlineDecisionsForScope(snapshot, {
        kind: "group",
        roomId: resolved.roomId,
        members,
      })
    : [];
  const mentionHandles = buildGroupMentionChips(members);

  const paneVisibility = resolveMessengerPaneVisibility({
    compact: layout.compact,
    sessionsRailVisibleWide: prefs.sessionsRailVisibleWide,
    workersDrawerOpenWide: prefs.workersDrawerOpenWide,
    compactPane,
  });
  const chatHidden = !paneVisibility.showChat;

  const lastSeq = stream.entries[stream.entries.length - 1]?.seq ?? 0;
  const scrollSignal = `${resolved.roomId}:${stream.entries.length}:${lastSeq}:${resolved.trailingApprovals.length}:${stream.escalation ? 1 : 0}:${inlineDecisions.length}`;

  useEffect(() => {
    if (!chatHidden && pinnedToBottomRef.current) {
      logRef.current?.scrollToEnd({ animated: false });
    }
  }, [scrollSignal, chatHidden]);

  const cleanRoomName =
    room?.name.trim().replace(/^#+/, "") || resolved.roomId || "Group Chat";
  const isConnected = snapshot?.connection.kind === "connected";
  const canCreateGroup = isConnected;
  const showConnectionPill = !isConnected;
  const memberCountLabel = `${members.length} ${members.length === 1 ? "member" : "members"}`;
  const roomSubtitle = room?.topic?.trim()
    ? `${memberCountLabel} · ${room.topic.trim()}`
    : memberCountLabel;

  function handleToggleSessions() {
    if (layout.compact) {
      setCompactPane((prev) => (prev === "sessions" ? "chat" : "sessions"));
    } else {
      uiPrefsStore.toggleSessionsRailWide();
    }
  }

  function handleToggleWorkers() {
    if (layout.compact) {
      setCompactPane((prev) => (prev === "workers" ? "chat" : "workers"));
    } else {
      uiPrefsStore.toggleWorkersDrawerWide();
    }
  }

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

  const hasTimelineContent =
    stream.entries.length > 0 ||
    resolved.trailingApprovals.length > 0 ||
    stream.escalation !== null ||
    inlineDecisions.length > 0;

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
        <View style={styles.headerLeft}>
          <SidebarToggleButton
            open={paneVisibility.showSessions}
            onToggle={handleToggleSessions}
            theme={theme}
          />

          <GroupAvatarStack
            members={members}
            botsByProfile={botsByProfile}
            size={32}
            stackBorderColor={theme.colors.surface1}
            theme={theme}
          />

          <View style={styles.titleBlock}>
            <View style={styles.titleTopRow}>
              <Text
                style={[styles.roomTitle, { color: theme.colors.foreground }]}
                numberOfLines={1}
              >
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
            <Text
              style={[styles.roomSubtitle, { color: theme.colors.foregroundMuted }]}
              numberOfLines={1}
            >
              {roomSubtitle}
            </Text>
          </View>
        </View>

        <View style={styles.controlsCluster}>
          {showConnectionPill ? (
            <ConnectionPill
              status={snapshot?.connection}
              hostLabel={room?.connectionId || "Hermes"}
              theme={theme}
            />
          ) : null}

          {!paneVisibility.showSessions ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="New group"
              disabled={!canCreateGroup}
              onPress={() => setCreateGroupOpen(true)}
              style={[
                styles.headerActionButton,
                {
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                  opacity: canCreateGroup ? 1 : 0.5,
                },
              ]}
            >
              <Icon name="Plus" size={14} color={theme.colors.foreground} />
            </Pressable>
          ) : null}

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
            <Icon
              name="Square"
              size={11}
              color={
                room?.isRunning
                  ? theme.colors.statusDanger
                  : theme.colors.foreground
              }
            />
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
            <Icon
              name="Play"
              size={11}
              color={
                room?.activeDiscussionEventId
                  ? theme.colors.accentForeground
                  : theme.colors.foreground
              }
            />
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

          <WorkersToggleButton
            open={paneVisibility.showWorkers}
            workerCount={linkedWorkers.length}
            pendingCount={pendingWorkerCount}
            onToggle={handleToggleWorkers}
            theme={theme}
          />
        </View>
      </View>

      <MessengerShell
        compact={layout.compact}
        sessionsRailVisibleWide={prefs.sessionsRailVisibleWide}
        workersDrawerOpenWide={prefs.workersDrawerOpenWide}
        compactPane={compactPane}
        sessionsRail={
          <SessionsSidebarRail
            snapshot={snapshot}
            mode={{
              kind: "group",
              activeRoomId: resolved.roomId,
              activeRoom: room,
            }}
            openScreen={openScreen}
            theme={theme}
            compact={layout.compact}
            onCloseCompact={() => setCompactPane("chat")}
            onOpenCreateGroup={() => setCreateGroupOpen(true)}
            canCreateGroup={canCreateGroup}
          />
        }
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
            onClose={() => {
              if (layout.compact) {
                setCompactPane("chat");
              } else {
                uiPrefsStore.setWorkersDrawerWide(false);
              }
            }}
          />
        }
      >
        <ScrollView
          ref={logRef}
          onScroll={(event) => updatePinnedScrollState(event, pinnedToBottomRef)}
          scrollEventThrottle={100}
          style={styles.logScroll}
          contentContainerStyle={[
            styles.logContent,
            { padding: layout.compact ? 12 : 20 },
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
            <ErrorBanner
              message={stream.error}
              theme={theme}
              onRetry={stream.retry}
            />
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
              {canCreateGroup ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Create group"
                  onPress={() => setCreateGroupOpen(true)}
                  style={[
                    styles.emptyCtaButton,
                    { backgroundColor: theme.colors.accent },
                  ]}
                >
                  <Icon
                    name="Plus"
                    size={14}
                    color={theme.colors.accentForeground}
                  />
                  <Text
                    style={[
                      styles.emptyCtaText,
                      { color: theme.colors.accentForeground },
                    ]}
                  >
                    New Group
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : !stream.hasLoaded && !stream.error ? (
            <View style={styles.emptyBox}>
              <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
                Loading group transcript...
              </Text>
            </View>
          ) : !hasTimelineContent ? (
            <View style={styles.emptyBox}>
              <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
                No messages in #{cleanRoomName} yet.
              </Text>
            </View>
          ) : (
            <GroupTimelineFeed
              targetKey={resolved.roomId}
              entries={stream.entries}
              inlineApprovalsById={resolved.inlineApprovalsById}
              trailingApprovals={resolved.trailingApprovals}
              escalation={stream.escalation}
              inlineDecisions={inlineDecisions}
              botsByProfile={botsByProfile}
              openScreen={openScreen}
              compact={layout.compact}
              theme={theme}
            />
          )}
        </ScrollView>

        <ChatComposer
          handles={mentionHandles}
          botsByProfile={botsByProfile}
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
      </MessengerShell>

      <CreateGroupModal
        open={createGroupOpen}
        onOpenChange={setCreateGroupOpen}
        bots={snapshot?.bots ?? []}
        openScreen={openScreen}
        theme={theme}
        onCreated={() => {
          if (layout.compact) {
            setCompactPane("chat");
          }
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    minHeight: 0,
  },
  header: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    borderBottomWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  headerLeft: {
    flex: 1,
    minWidth: 200,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  titleBlock: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  titleTopRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  roomTitle: {
    fontSize: 15,
    fontWeight: "600",
    flexShrink: 1,
  },
  roomSubtitle: {
    fontSize: 12,
    lineHeight: 16,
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
  headerActionButton: {
    width: 32,
    height: 32,
    borderWidth: 1,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  controlButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  controlButtonText: {
    fontSize: 12,
    fontWeight: "600",
  },
  logScroll: {
    flex: 1,
  },
  logContent: {
    gap: 10,
    alignItems: "center",
  },
  emptyBox: {
    width: "100%",
    maxWidth: 780,
    paddingVertical: 28,
    paddingHorizontal: 16,
    alignItems: "center",
    gap: 12,
  },
  emptyText: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
  emptyCtaButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 9,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  emptyCtaText: {
    fontSize: 13,
    fontWeight: "600",
  },
});
