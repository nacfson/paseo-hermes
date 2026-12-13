import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import {
  type ScrollView as NativeScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  type AvatarStatusTone,
  BotAvatar,
  buildBotsByProfileMap,
} from "../components/BotAvatar.js";
import { BotTimelineFeed } from "../components/ChatTimeline.js";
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
import { useBotSessionStream, useRelaySnapshot } from "../hooks/useRelayState.js";
import { filterWorkersForScope } from "../models/relay-view-models.js";
import {
  appendMentionToDraft,
  type BotSessionManualSelection,
  buildBotMentionChips,
  formatSessionDisplayTitle,
  resolveBotScreenSelection,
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

/** Full-screen Bot Chat messenger surface with collapsible sessions rail, timeline, floating composer, and Workers drawer. */
export function BotChatScreen({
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
  const [manualSelection, setManualSelection] =
    useState<BotSessionManualSelection | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const transcriptRef = useRef<NativeScrollView>(null);
  const pinnedToBottomRef = useRef(true);

  const requestedProfile = params.profile?.trim();
  const requestedSessionId = params.sessionId?.trim();

  useEffect(() => {
    setManualSelection(null);
    setDraft("");
    setSendError(null);
    setCompactPane("chat");
    pinnedToBottomRef.current = true;
  }, [requestedProfile, requestedSessionId]);

  const selection = resolveBotScreenSelection({
    snapshot,
    requestedProfile,
    requestedSessionId,
    manualSelection,
  });

  const stream = useBotSessionStream(
    selection.profile,
    selection.activeSessionId,
    snapshot?.connection,
  );
  const botsByProfile = buildBotsByProfileMap(snapshot?.bots);
  const linkedWorkers =
    snapshot && selection.profile
      ? filterWorkersForScope(snapshot, { kind: "bot", profile: selection.profile })
      : [];
  const pendingWorkerCount = linkedWorkers.reduce(
    (sum, worker) => sum + worker.pendingCount,
    0,
  );
  const inlineDecisions = selection.profile
    ? selectInlineDecisionsForScope(snapshot, {
        kind: "bot",
        profile: selection.profile,
      })
    : [];
  const mentionHandles = buildBotMentionChips(
    snapshot?.bots ?? [],
    selection.profile,
  );

  const paneVisibility = resolveMessengerPaneVisibility({
    compact: layout.compact,
    sessionsRailVisibleWide: prefs.sessionsRailVisibleWide,
    workersDrawerOpenWide: prefs.workersDrawerOpenWide,
    compactPane,
  });
  const chatHidden = !paneVisibility.showChat;

  const lastMessage = stream.messages[stream.messages.length - 1];
  const scrollSignal = `${selection.profile}:${selection.activeSessionId ?? ""}:${stream.messages.length}:${lastMessage?.kind === "assistant" ? lastMessage.text.length : 0}:${stream.pendingPrompts.length}:${inlineDecisions.length}`;

  useEffect(() => {
    if (!chatHidden && pinnedToBottomRef.current) {
      transcriptRef.current?.scrollToEnd({ animated: false });
    }
  }, [scrollSignal, chatHidden]);

  const isRunning = stream.isRunning || (selection.bot?.isRunning ?? false);
  const botTitle = selection.bot?.title.trim() || selection.profile || "Bot Chat";
  const connectionHostLabel = selection.bot?.connectionId || "Hermes";
  const showConnectionPill = snapshot?.connection.kind !== "connected";
  const activeSession = selection.activeSessionId
    ? (selection.sessions.find(
        (candidate) => candidate.sessionId === selection.activeSessionId,
      ) ?? null)
    : null;
  const sessionSubtitle = activeSession
    ? formatSessionDisplayTitle(activeSession)
    : selection.activeSessionId
      ? selection.activeSessionId
      : "No active session";

  const avatarStatusTone: AvatarStatusTone | undefined = !selection.bot
    ? undefined
    : !selection.bot.served
      ? "offline"
      : selection.bot.waitingCount > 0 ||
          stream.pendingPrompts.length > 0 ||
          inlineDecisions.length > 0
        ? "waiting"
        : isRunning
          ? "running"
          : "online";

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
    if (!clean || !selection.canSend || sending) {
      return;
    }
    setSending(true);
    setSendError(null);
    pinnedToBottomRef.current = true;
    try {
      await stream.sendMessage(clean);
      setDraft("");
    } catch (error) {
      const message = toErrorMessage(error);
      setSendError(message);
      toast.error(message);
    } finally {
      setSending(false);
    }
  }

  const hasTimelineContent =
    stream.messages.length > 0 ||
    stream.pendingPrompts.length > 0 ||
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

          <BotAvatar
            profile={selection.profile || "bot"}
            title={botTitle}
            avatarDataUrl={selection.bot?.avatarDataUrl}
            size={32}
            statusTone={avatarStatusTone}
            statusBorderColor={theme.colors.surface1}
            theme={theme}
          />

          <View style={styles.identityBlock}>
            <View style={styles.identityTopRow}>
              <Text
                style={[styles.headerTitle, { color: theme.colors.foreground }]}
                numberOfLines={1}
              >
                {botTitle}
              </Text>
              {selection.profile ? (
                <Text
                  style={[styles.profileHandle, { color: theme.colors.accent }]}
                  numberOfLines={1}
                >
                  @{selection.profile}
                </Text>
              ) : null}
              {isRunning ? (
                <View
                  style={[
                    styles.statusChip,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.accent,
                    },
                  ]}
                >
                  <Text style={[styles.statusChipText, { color: theme.colors.accent }]}>
                    Running
                  </Text>
                </View>
              ) : null}
              {selection.bot && !selection.bot.served ? (
                <View
                  style={[
                    styles.statusChip,
                    {
                      backgroundColor: theme.colors.surface2,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.statusChipText,
                      { color: theme.colors.foregroundMuted },
                    ]}
                  >
                    Offline
                  </Text>
                </View>
              ) : null}
            </View>
            <Text
              style={[styles.sessionSubtitle, { color: theme.colors.foregroundMuted }]}
              numberOfLines={1}
            >
              {sessionSubtitle}
            </Text>
          </View>
        </View>

        <View style={styles.headerActions}>
          {showConnectionPill ? (
            <ConnectionPill
              status={snapshot?.connection}
              hostLabel={connectionHostLabel}
              theme={theme}
            />
          ) : null}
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
              kind: "bot",
              profile: selection.profile,
              sessions: selection.sessions,
              activeSessionId: selection.activeSessionId,
              onSelectSession: (sessionId) => {
                pinnedToBottomRef.current = true;
                setSendError(null);
                setManualSelection({
                  profile: selection.profile,
                  sessionId,
                });
              },
            }}
            openScreen={openScreen}
            theme={theme}
            compact={layout.compact}
            onCloseCompact={() => setCompactPane("chat")}
          />
        }
        relayPane={
          <RelayPane
            snapshot={snapshot}
            scope={{ kind: "bot", profile: selection.profile }}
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
          ref={transcriptRef}
          onScroll={(event) => updatePinnedScrollState(event, pinnedToBottomRef)}
          scrollEventThrottle={100}
          style={styles.transcriptScroll}
          contentContainerStyle={[
            styles.transcriptContent,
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

          {selection.bot && !selection.bot.served ? (
            <View
              style={[
                styles.noticeBox,
                {
                  backgroundColor: theme.colors.surface1,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Text style={[styles.noticeText, { color: theme.colors.foregroundMuted }]}>
                Profile @{selection.profile} is not served by the shared Hermes gateway and is read-only.
              </Text>
            </View>
          ) : null}

          {!snapshot && snapshotStatus === "connecting" ? (
            <View style={styles.emptyBox}>
              <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
                Connecting to Hermes bots...
              </Text>
            </View>
          ) : !selection.profile ? (
            <View style={styles.emptyBox}>
              <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
                No Hermes bots discovered on this gateway yet.
              </Text>
            </View>
          ) : !selection.activeSessionId ? (
            <View style={styles.emptyBox}>
              <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
                No active chat session available for @{selection.profile}.
              </Text>
            </View>
          ) : !stream.hasLoaded && !stream.error ? (
            <View style={styles.emptyBox}>
              <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
                Loading session transcript...
              </Text>
            </View>
          ) : !hasTimelineContent ? (
            <View style={styles.emptyBox}>
              <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
                No messages in this session yet. Send a prompt below to begin.
              </Text>
            </View>
          ) : (
            <BotTimelineFeed
              targetKey={`${selection.profile}:${selection.activeSessionId ?? ""}`}
              profile={selection.profile}
              bot={selection.bot}
              botsByProfile={botsByProfile}
              messages={stream.messages}
              pendingPrompts={stream.pendingPrompts}
              inlineDecisions={inlineDecisions}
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
            selection.canSend
              ? `Message @${selection.profile}...`
              : selection.bot && !selection.bot.served
                ? "Read-only profile"
                : "Waiting for bot connection..."
          }
          disabled={!selection.canSend}
          sending={sending}
          errorText={sendError}
          compact={layout.compact}
          theme={theme}
        />
      </MessengerShell>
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
  identityBlock: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  identityTopRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 7,
  },
  headerTitle: {
    fontSize: 15,
    fontWeight: "600",
    flexShrink: 1,
  },
  profileHandle: {
    fontSize: 12,
    fontWeight: "600",
  },
  sessionSubtitle: {
    fontSize: 12,
    lineHeight: 16,
  },
  statusChip: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  statusChipText: {
    fontSize: 11,
    fontWeight: "600",
  },
  headerActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  transcriptScroll: {
    flex: 1,
  },
  transcriptContent: {
    gap: 10,
    alignItems: "center",
  },
  noticeBox: {
    width: "100%",
    maxWidth: 780,
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
  },
  noticeText: {
    fontSize: 13,
    lineHeight: 18,
  },
  emptyBox: {
    width: "100%",
    maxWidth: 780,
    paddingVertical: 28,
    paddingHorizontal: 16,
    alignItems: "center",
  },
  emptyText: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
});
