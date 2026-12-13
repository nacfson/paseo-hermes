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
import type { ChatMessage } from "../../shared/types.js";
import { DecisionCard } from "../components/DecisionCards.js";
import { RelayPane } from "../components/RelayPane.js";
import {
  ChatComposer,
  ConnectionPill,
  ErrorBanner,
  RelaySplitLayout,
  RelayToggleButton,
} from "../components/ScreenChrome.js";
import { useBotSessionStream, useRelaySnapshot } from "../hooks/useRelayState.js";
import { filterWorkersForScope } from "../models/relay-view-models.js";
import {
  appendMentionToDraft,
  type BotSessionManualSelection,
  buildBotMentionChips,
  resolveBotScreenSelection,
} from "../models/screen-view-models.js";

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNearScrollBottom(event: NativeSyntheticEvent<NativeScrollEvent>): boolean {
  const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
  return contentOffset.y + layoutMeasurement.height >= contentSize.height - 48;
}

function toolStatusColor(
  status: Extract<ChatMessage, { kind: "tool" }>["status"],
  theme: PluginTheme,
): string {
  switch (status) {
    case "running":
      return theme.colors.accent;
    case "completed":
      return theme.colors.statusSuccess;
    case "failed":
      return theme.colors.statusDanger;
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

function BotMessageRow({
  message,
  profile,
  theme,
}: {
  readonly message: ChatMessage;
  readonly profile: string;
  readonly theme: PluginTheme;
}) {
  switch (message.kind) {
    case "user":
      return (
        <View
          style={[
            styles.messageCard,
            styles.userCard,
            {
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Text style={[styles.senderLabel, { color: theme.colors.foregroundMuted }]}>
            {message.senderLabel?.trim() || "You"}
          </Text>
          <Markdown>{message.text}</Markdown>
        </View>
      );

    case "assistant":
      return (
        <View
          style={[
            styles.messageCard,
            {
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <View style={styles.messageHeaderRow}>
            <Text style={[styles.senderLabel, { color: theme.colors.accent }]}>
              @{profile}
            </Text>
            {message.streaming ? (
              <Text style={[styles.streamingLabel, { color: theme.colors.accent }]}>
                Streaming...
              </Text>
            ) : null}
          </View>
          <Markdown>{message.text}</Markdown>
        </View>
      );

    case "handoff":
      return (
        <View
          style={[
            styles.bannerCard,
            {
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.accent,
            },
          ]}
        >
          <View style={styles.messageHeaderRow}>
            <View
              style={[
                styles.kindPill,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.accent,
                },
              ]}
            >
              <Text style={[styles.kindPillText, { color: theme.colors.accent }]}>
                Bot Handoff · @{message.fromBot}
              </Text>
            </View>
          </View>
          <Markdown>{message.text}</Markdown>
        </View>
      );

    case "relay_sync":
      return (
        <View
          style={[
            styles.bannerCard,
            {
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.statusSuccess,
            },
          ]}
        >
          <View style={styles.messageHeaderRow}>
            <View
              style={[
                styles.kindPill,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.statusSuccess,
                },
              ]}
            >
              <Text
                style={[styles.kindPillText, { color: theme.colors.statusSuccess }]}
              >
                {message.agentId
                  ? `Paseo Relay Sync · ${message.agentId}`
                  : "Paseo Relay Sync"}
              </Text>
            </View>
          </View>
          <Markdown>{message.text}</Markdown>
        </View>
      );

    case "system":
      return (
        <View
          style={[
            styles.systemCard,
            {
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Markdown>{message.text}</Markdown>
        </View>
      );

    case "tool": {
      const badgeColor = toolStatusColor(message.status, theme);
      return (
        <View
          style={[
            styles.toolCard,
            {
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <View style={styles.messageHeaderRow}>
            <Text style={[styles.toolName, { color: theme.colors.foreground }]}>
              {message.toolName}
            </Text>
            <Text style={[styles.toolStatus, { color: badgeColor }]}>
              {message.status}
            </Text>
          </View>
          {message.summary.trim().length > 0 ? (
            <Text style={[styles.toolSummary, { color: theme.colors.foregroundMuted }]}>
              {message.summary}
            </Text>
          ) : null}
        </View>
      );
    }

    default: {
      const _exhaustive: never = message;
      return _exhaustive;
    }
  }
}

/** Full-screen Bot Chat surface with session picker, streaming Markdown, `@mention` composer, and Paseo Relay. */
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
  const [relayVisible, setRelayVisible] = useState(!layout.compact);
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
    pinnedToBottomRef.current = true;
  }, [requestedProfile, requestedSessionId]);

  const selection = resolveBotScreenSelection({
    snapshot,
    requestedProfile,
    requestedSessionId,
    manualSelection,
  });

  const stream = useBotSessionStream(selection.profile, selection.activeSessionId);
  const linkedWorkers =
    snapshot && selection.profile
      ? filterWorkersForScope(snapshot, { kind: "bot", profile: selection.profile })
      : [];
  const pendingWorkerCount = linkedWorkers.reduce(
    (sum, worker) => sum + worker.pendingCount,
    0,
  );
  const mentionHandles = buildBotMentionChips(
    snapshot?.bots ?? [],
    selection.profile,
  );

  const lastMessage = stream.messages[stream.messages.length - 1];
  const scrollSignal = `${selection.profile}:${selection.activeSessionId ?? ""}:${stream.messages.length}:${lastMessage?.kind === "assistant" ? lastMessage.text.length : 0}:${stream.pendingPrompts.length}`;

  useEffect(() => {
    if (pinnedToBottomRef.current) {
      transcriptRef.current?.scrollToEnd({ animated: false });
    }
  }, [scrollSignal]);

  const isRunning = stream.isRunning || (selection.bot?.isRunning ?? false);
  const botTitle = selection.bot?.title.trim() || selection.profile || "Bot Chat";
  const connectionHostLabel = selection.bot?.connectionId || "Hermes";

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
          <View style={styles.identityGroup}>
            <Text style={[styles.headerTitle, { color: theme.colors.foreground }]} numberOfLines={1}>
              {botTitle}
            </Text>
            {selection.profile ? (
              <Text style={[styles.profileHandle, { color: theme.colors.accent }]}>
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

          <View style={styles.headerActions}>
            <ConnectionPill
              status={snapshot?.connection}
              hostLabel={connectionHostLabel}
              theme={theme}
            />
            <RelayToggleButton
              relayVisible={relayVisible}
              pendingCount={pendingWorkerCount}
              onToggle={() => setRelayVisible((prev) => !prev)}
              theme={theme}
            />
          </View>
        </View>

        {selection.sessions.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.sessionPickerScroll}
            contentContainerStyle={styles.sessionPickerRow}
          >
            {selection.sessions.map((session) => {
              const selected = session.sessionId === selection.activeSessionId;
              const label = session.isCanonicalBotChat
                ? "Bot Chat"
                : session.title.trim() || session.sessionId;
              return (
                <Pressable
                  key={session.sessionId}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => {
                    pinnedToBottomRef.current = true;
                    setManualSelection({
                      profile: selection.profile,
                      sessionId: session.sessionId,
                    });
                  }}
                  style={[
                    styles.sessionChip,
                    {
                      backgroundColor: selected
                        ? theme.colors.accent
                        : theme.colors.surface2,
                      borderColor: selected
                        ? theme.colors.accent
                        : theme.colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.sessionChipText,
                      {
                        color: selected
                          ? theme.colors.accentForeground
                          : theme.colors.foreground,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {label}
                  </Text>
                  {session.unreadCount > 0 ? (
                    <Text
                      style={[
                        styles.sessionMetaText,
                        {
                          color: selected
                            ? theme.colors.accentForeground
                            : theme.colors.statusWarning,
                        },
                      ]}
                    >
                      {session.unreadCount}
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}
      </View>

      <RelaySplitLayout
        compact={layout.compact}
        relayVisible={relayVisible}
        relayPane={
          <RelayPane
            snapshot={snapshot}
            scope={{ kind: "bot", profile: selection.profile }}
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
          ref={transcriptRef}
          onScroll={(event) => {
            pinnedToBottomRef.current = isNearScrollBottom(event);
          }}
          scrollEventThrottle={100}
          style={styles.transcriptScroll}
          contentContainerStyle={[
            styles.transcriptContent,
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
          ) : stream.messages.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
                No messages in this session yet. Send a prompt below to begin.
              </Text>
            </View>
          ) : (
            stream.messages.map((message) => (
              <BotMessageRow
                key={message.id}
                message={message}
                profile={selection.profile}
                theme={theme}
              />
            ))
          )}

          {stream.pendingPrompts.length > 0 ? (
            <View style={styles.pendingPromptsSection}>
              {stream.pendingPrompts.map((prompt) => (
                <DecisionCard
                  key={prompt.id}
                  item={prompt}
                  theme={theme}
                  compact={layout.compact}
                  showNavigation={false}
                />
              ))}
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
            selection.canSend
              ? `Message @${selection.profile}...`
              : "Read-only profile"
          }
          disabled={!selection.canSend}
          sending={sending}
          errorText={sendError}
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
  identityGroup: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    flexShrink: 1,
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: "600",
  },
  profileHandle: {
    fontSize: 13,
    fontWeight: "600",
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
  sessionPickerScroll: {
    flexGrow: 0,
  },
  sessionPickerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  sessionChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 5,
    maxWidth: 220,
  },
  sessionChipText: {
    fontSize: 12,
    fontWeight: "600",
  },
  sessionMetaText: {
    fontSize: 11,
    fontWeight: "700",
  },
  transcriptScroll: {
    flex: 1,
  },
  transcriptContent: {
    gap: 10,
  },
  messageCard: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
    gap: 6,
  },
  userCard: {
    marginLeft: 24,
  },
  bannerCard: {
    borderWidth: 1,
    borderLeftWidth: 3,
    borderRadius: 10,
    padding: 12,
    gap: 6,
  },
  systemCard: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  toolCard: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 4,
  },
  messageHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  senderLabel: {
    fontSize: 12,
    fontWeight: "600",
  },
  streamingLabel: {
    fontSize: 11,
    fontWeight: "600",
  },
  kindPill: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  kindPillText: {
    fontSize: 11,
    fontWeight: "600",
  },
  toolName: {
    fontSize: 12,
    fontWeight: "600",
  },
  toolStatus: {
    fontSize: 11,
    fontWeight: "600",
  },
  toolSummary: {
    fontSize: 12,
    lineHeight: 17,
  },
  noticeBox: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
  },
  noticeText: {
    fontSize: 13,
    lineHeight: 18,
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
  pendingPromptsSection: {
    gap: 8,
    marginTop: 4,
  },
});
