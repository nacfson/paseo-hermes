import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginOpenScreenInput } from "@getpaseo/plugin/client";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type {
  BotEntry,
  ChatMessage,
  GroupLogEntry,
  NeedsYouItem,
} from "../../shared/types.js";
import {
  buildBotTimelineItems,
  buildGroupTimelineItems,
  collectUnrenderedGroupApprovals,
  DEFAULT_TIMELINE_WINDOW_SIZE,
  sliceTimelineWindow,
  type ToolClusterItem,
  ungroupLeadingTimelineItem,
} from "../models/chat-timeline.js";
import type {
  GroupApprovalItem,
  GroupEscalationItem,
  HermesPromptItem,
  PaseoNeedsYouItem,
} from "../models/relay-view-models.js";
import { BotAvatar } from "./BotAvatar.js";
import { DecisionCard } from "./DecisionCards.js";

export interface BotTimelineFeedProps {
  readonly targetKey: string;
  readonly profile: string;
  readonly bot: BotEntry | null;
  readonly botsByProfile: ReadonlyMap<string, BotEntry>;
  readonly messages: readonly ChatMessage[];
  readonly pendingPrompts: readonly HermesPromptItem[];
  readonly inlineDecisions: readonly PaseoNeedsYouItem[];
  readonly openScreen?: (input: PluginOpenScreenInput) => void;
  readonly compact: boolean;
  readonly theme: PluginTheme;
}

export interface GroupTimelineFeedProps {
  readonly targetKey: string;
  readonly entries: readonly GroupLogEntry[];
  readonly inlineApprovalsById: ReadonlyMap<string, GroupApprovalItem>;
  readonly trailingApprovals: readonly GroupApprovalItem[];
  readonly escalation: GroupEscalationItem | null;
  readonly inlineDecisions: readonly PaseoNeedsYouItem[];
  readonly botsByProfile: ReadonlyMap<string, BotEntry>;
  readonly openScreen?: (input: PluginOpenScreenInput) => void;
  readonly compact: boolean;
  readonly theme: PluginTheme;
}

function cleanSingleLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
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

function LoadEarlierButton({
  hiddenCount,
  onLoadMore,
  theme,
}: {
  readonly hiddenCount: number;
  readonly onLoadMore: () => void;
  readonly theme: PluginTheme;
}) {
  if (hiddenCount <= 0) {
    return null;
  }

  return (
    <View style={styles.loadEarlierWrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Load earlier messages (${hiddenCount} older)`}
        onPress={onLoadMore}
        style={[
          styles.loadEarlierButton,
          {
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.border,
          },
        ]}
      >
        <Text style={[styles.loadEarlierText, { color: theme.colors.accent }]}>
          Load earlier messages ({hiddenCount} older)
        </Text>
      </Pressable>
    </View>
  );
}

function DateDivider({
  label,
  theme,
}: {
  readonly label: string;
  readonly theme: PluginTheme;
}) {
  return (
    <View style={styles.dateDividerRow}>
      <View style={[styles.dateRule, { backgroundColor: theme.colors.border }]} />
      <View
        style={[
          styles.datePill,
          {
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.border,
          },
        ]}
      >
        <Text style={[styles.datePillText, { color: theme.colors.foregroundMuted }]}>
          {label}
        </Text>
      </View>
      <View style={[styles.dateRule, { backgroundColor: theme.colors.border }]} />
    </View>
  );
}

function ToolClusterRow({
  cluster,
  expanded,
  onToggle,
  theme,
}: {
  readonly cluster: ToolClusterItem;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly theme: PluginTheme;
}) {
  const iconColor =
    cluster.runningCount > 0
      ? theme.colors.accent
      : cluster.failedCount > 0
        ? theme.colors.statusDanger
        : theme.colors.foregroundMuted;
  const labelColor =
    cluster.runningCount > 0
      ? theme.colors.accent
      : cluster.failedCount > 0
        ? theme.colors.statusDanger
        : theme.colors.foregroundMuted;

  return (
    <View style={styles.toolClusterWrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={cluster.summaryLabel}
        accessibilityState={{ expanded }}
        onPress={onToggle}
        style={[
          styles.toolClusterPill,
          {
            backgroundColor: theme.colors.surface1,
            borderColor:
              cluster.failedCount > 0
                ? theme.colors.statusDanger
                : cluster.runningCount > 0
                  ? theme.colors.accent
                  : theme.colors.border,
          },
        ]}
      >
        <Icon name="Wrench" size={13} color={iconColor} />
        <Text style={[styles.toolClusterLabel, { color: labelColor }]}>
          {cluster.summaryLabel}
        </Text>
        <Icon
          name={expanded ? "ChevronDown" : "ChevronRight"}
          size={14}
          color={theme.colors.foregroundMuted}
        />
      </Pressable>

      {expanded ? (
        <View
          style={[
            styles.toolListCard,
            {
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
            },
          ]}
        >
          {cluster.tools.map((tool) => {
            const statusColor = toolStatusColor(tool.status, theme);
            const summary = cleanSingleLine(tool.summary);
            return (
              <View key={tool.id} style={styles.toolEntryRow}>
                <View style={styles.toolEntryHeader}>
                  <View style={styles.toolEntryNameGroup}>
                    <View
                      style={[styles.toolDot, { backgroundColor: statusColor }]}
                    />
                    <Text
                      style={[
                        styles.toolNameText,
                        { color: theme.colors.foreground },
                      ]}
                      numberOfLines={1}
                    >
                      {tool.toolName}
                    </Text>
                  </View>
                  <Text style={[styles.toolStatusText, { color: statusColor }]}>
                    {tool.status}
                  </Text>
                </View>
                {summary ? (
                  <Text
                    style={[
                      styles.toolSummaryText,
                      { color: theme.colors.foregroundMuted },
                    ]}
                  >
                    {summary}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

function UserMessageBubble({
  text,
  senderLabel,
  clockLabel,
  grouped,
  compact,
  mentions,
  theme,
}: {
  readonly text: string;
  readonly senderLabel: string | null;
  readonly clockLabel: string | null;
  readonly grouped: boolean;
  readonly compact: boolean;
  readonly mentions?: readonly string[];
  readonly theme: PluginTheme;
}) {
  const hasMentions = Boolean(mentions && mentions.length > 0);
  const showMeta =
    (!grouped && (Boolean(senderLabel) || Boolean(clockLabel))) || hasMentions;

  return (
    <View style={styles.userRow}>
      {showMeta ? (
        <View style={styles.userMetaRow}>
          {hasMentions && mentions ? (
            <MentionTags mentions={mentions} theme={theme} />
          ) : null}
          {!grouped && senderLabel ? (
            <Text style={[styles.metaLabel, { color: theme.colors.foregroundMuted }]}>
              {senderLabel}
            </Text>
          ) : null}
          {!grouped && clockLabel ? (
            <Text style={[styles.clockText, { color: theme.colors.foregroundMuted }]}>
              {clockLabel}
            </Text>
          ) : null}
        </View>
      ) : null}
      <View
        style={[
          styles.userBubble,
          {
            backgroundColor: theme.colors.accent,
            maxWidth: compact ? "88%" : "78%",
          },
        ]}
      >
        <Text
          selectable
          style={[styles.userBubbleText, { color: theme.colors.accentForeground }]}
        >
          {text}
        </Text>
      </View>
    </View>
  );
}

function MentionTags({
  mentions,
  theme,
}: {
  readonly mentions: readonly string[];
  readonly theme: PluginTheme;
}) {
  if (mentions.length === 0) {
    return null;
  }

  return (
    <View style={styles.mentionsCluster}>
      {mentions.map((mention, index) => {
        const isUser = mention.toLowerCase() === "user";
        return (
          <View
            key={`${mention}:${index}`}
            style={[
              styles.mentionTag,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: isUser ? theme.colors.statusDanger : theme.colors.border,
              },
            ]}
          >
            <Text
              style={[
                styles.mentionTagText,
                {
                  color: isUser ? theme.colors.statusDanger : theme.colors.accent,
                },
              ]}
            >
              @{mention}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

function BotAvatarBubble({
  profile,
  displayName,
  avatarDataUrl,
  text,
  grouped,
  clockLabel,
  streaming,
  isUserEscalation,
  mentions,
  theme,
}: {
  readonly profile: string;
  readonly displayName: string;
  readonly avatarDataUrl: string | null | undefined;
  readonly text: string;
  readonly grouped: boolean;
  readonly clockLabel: string | null;
  readonly streaming?: boolean;
  readonly isUserEscalation?: boolean;
  readonly mentions?: readonly string[];
  readonly theme: PluginTheme;
}) {
  const showHeader =
    !grouped || Boolean(streaming) || Boolean(isUserEscalation) || (mentions && mentions.length > 0);

  return (
    <View style={styles.botRow}>
      <View style={styles.avatarColumn}>
        {!grouped ? (
          <BotAvatar
            profile={profile}
            title={displayName}
            avatarDataUrl={avatarDataUrl}
            size={32}
            theme={theme}
          />
        ) : (
          <View style={styles.avatarSpacer} />
        )}
      </View>

      <View style={styles.botContentColumn}>
        {showHeader ? (
          <View style={styles.botHeaderRow}>
            <View style={styles.botIdentityRow}>
              {!grouped ? (
                <Text style={[styles.botSenderName, { color: theme.colors.foreground }]}>
                  {displayName}
                </Text>
              ) : null}
              {!grouped && clockLabel ? (
                <Text style={[styles.clockText, { color: theme.colors.foregroundMuted }]}>
                  {clockLabel}
                </Text>
              ) : null}
              {streaming ? (
                <Text style={[styles.streamingText, { color: theme.colors.accent }]}>
                  Streaming...
                </Text>
              ) : null}
              {isUserEscalation ? (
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
                    Needs @user
                  </Text>
                </View>
              ) : null}
            </View>
            {mentions && mentions.length > 0 ? (
              <MentionTags mentions={mentions} theme={theme} />
            ) : null}
          </View>
        ) : null}

        <View
          style={[
            styles.botBubble,
            {
              backgroundColor: theme.colors.surface1,
              borderColor: isUserEscalation
                ? theme.colors.statusDanger
                : theme.colors.border,
            },
          ]}
        >
          <Markdown>{text || (streaming ? "…" : "")}</Markdown>
        </View>
      </View>
    </View>
  );
}

function DecisionStack({
  items,
  botsByProfile,
  openScreen,
  compact,
  theme,
}: {
  readonly items: readonly NeedsYouItem[];
  readonly botsByProfile: ReadonlyMap<string, BotEntry>;
  readonly openScreen?: (input: PluginOpenScreenInput) => void;
  readonly compact: boolean;
  readonly theme: PluginTheme;
}) {
  if (items.length === 0) {
    return null;
  }

  return (
    <View style={styles.decisionsStack}>
      {items.map((item) => (
        <DecisionCard
          key={item.id}
          item={item}
          botsByProfile={botsByProfile}
          openScreen={openScreen}
          compact={compact}
          showNavigation={false}
          theme={theme}
        />
      ))}
    </View>
  );
}

/** Windowed messenger timeline for BotChatScreen with date dividers, tool clusters, synced avatars, and inline decisions. */
export function BotTimelineFeed({
  targetKey,
  profile,
  bot,
  botsByProfile,
  messages,
  pendingPrompts,
  inlineDecisions,
  openScreen,
  compact,
  theme,
}: BotTimelineFeedProps) {
  const [visibleCount, setVisibleCount] = useState(DEFAULT_TIMELINE_WINDOW_SIZE);
  const [expandedToolClusterIds, setExpandedToolClusterIds] = useState<Set<string>>(
    () => new Set(),
  );

  useEffect(() => {
    setVisibleCount(DEFAULT_TIMELINE_WINDOW_SIZE);
    setExpandedToolClusterIds(new Set());
  }, [targetKey]);

  const timelineItems = useMemo(
    () => buildBotTimelineItems(messages),
    [messages],
  );
  const { visibleItems, hiddenCount } = useMemo(() => {
    const sliced = sliceTimelineWindow(timelineItems, visibleCount);
    return {
      visibleItems: ungroupLeadingTimelineItem(sliced.visibleItems),
      hiddenCount: sliced.hiddenCount,
    };
  }, [timelineItems, visibleCount]);

  function toggleCluster(clusterId: string) {
    setExpandedToolClusterIds((prev) => {
      const next = new Set(prev);
      if (next.has(clusterId)) {
        next.delete(clusterId);
      } else {
        next.add(clusterId);
      }
      return next;
    });
  }

  const botDisplayName = bot?.title.trim() || `@${profile}`;
  const allInlineItems: NeedsYouItem[] = [...pendingPrompts, ...inlineDecisions];

  return (
    <View style={styles.feedRoot}>
      <View style={styles.feedInner}>
        <LoadEarlierButton
          hiddenCount={hiddenCount}
          onLoadMore={() =>
            setVisibleCount((prev) => prev + DEFAULT_TIMELINE_WINDOW_SIZE)
          }
          theme={theme}
        />

        {visibleItems.map((item) => {
          switch (item.kind) {
            case "date_divider":
              return (
                <DateDivider
                  key={item.id}
                  label={item.label}
                  theme={theme}
                />
              );

            case "tool_cluster":
              return (
                <ToolClusterRow
                  key={item.id}
                  cluster={item}
                  expanded={expandedToolClusterIds.has(item.id)}
                  onToggle={() => toggleCluster(item.id)}
                  theme={theme}
                />
              );

            case "message": {
              const message = item.message;
              switch (message.kind) {
                case "user":
                  return (
                    <UserMessageBubble
                      key={item.id}
                      text={message.text}
                      senderLabel={
                        message.senderLabel?.trim() &&
                        message.senderLabel.trim() !== "You"
                          ? message.senderLabel.trim()
                          : null
                      }
                      clockLabel={item.clockLabel}
                      grouped={item.grouped}
                      compact={compact}
                      theme={theme}
                    />
                  );

                case "assistant":
                  return (
                    <BotAvatarBubble
                      key={item.id}
                      profile={profile}
                      displayName={botDisplayName}
                      avatarDataUrl={bot?.avatarDataUrl}
                      text={message.text}
                      grouped={item.grouped}
                      clockLabel={item.clockLabel}
                      streaming={message.streaming}
                      theme={theme}
                    />
                  );

                case "handoff": {
                  const fromBot = botsByProfile.get(message.fromBot);
                  return (
                    <View
                      key={item.id}
                      style={[
                        styles.handoffCard,
                        {
                          backgroundColor: theme.colors.surface1,
                          borderColor: theme.colors.border,
                          borderLeftColor: theme.colors.accent,
                        },
                      ]}
                    >
                      <View style={styles.handoffHeader}>
                        <View style={styles.handoffIdentity}>
                          <BotAvatar
                            profile={message.fromBot}
                            title={fromBot?.title ?? message.fromBot}
                            avatarDataUrl={fromBot?.avatarDataUrl}
                            size={20}
                            theme={theme}
                          />
                          <Text
                            style={[
                              styles.handoffBadgeText,
                              { color: theme.colors.accent },
                            ]}
                          >
                            Bot Handoff · @{message.fromBot}
                          </Text>
                        </View>
                        {item.clockLabel ? (
                          <Text
                            style={[
                              styles.clockText,
                              { color: theme.colors.foregroundMuted },
                            ]}
                          >
                            {item.clockLabel}
                          </Text>
                        ) : null}
                      </View>
                      <Markdown>{message.text}</Markdown>
                    </View>
                  );
                }

                case "relay_sync": {
                  const singleLine = cleanSingleLine(message.text);
                  const prefix = message.agentId
                    ? `Synced · ${message.agentId}`
                    : "Synced";
                  const label = singleLine ? `${prefix}: ${singleLine}` : prefix;

                  return (
                    <View key={item.id} style={styles.syncPillRow}>
                      <View
                        style={[
                          styles.syncPill,
                          {
                            backgroundColor: theme.colors.surface1,
                            borderColor: theme.colors.statusSuccess,
                          },
                        ]}
                      >
                        <Icon
                          name="CheckCircle2"
                          size={13}
                          color={theme.colors.statusSuccess}
                        />
                        <Text
                          style={[
                            styles.syncPillText,
                            { color: theme.colors.statusSuccess },
                          ]}
                          numberOfLines={2}
                        >
                          {label}
                        </Text>
                        {item.clockLabel ? (
                          <Text
                            style={[
                              styles.clockText,
                              { color: theme.colors.foregroundMuted },
                            ]}
                          >
                            {item.clockLabel}
                          </Text>
                        ) : null}
                      </View>
                    </View>
                  );
                }

                case "system":
                  return (
                    <View key={item.id} style={styles.quietRow}>
                      <Text
                        style={[
                          styles.quietText,
                          { color: theme.colors.foregroundMuted },
                        ]}
                      >
                        {cleanSingleLine(message.text)}
                      </Text>
                    </View>
                  );

                default: {
                  const _exhaustive: never = message;
                  return _exhaustive;
                }
              }
            }

            default: {
              const _exhaustive: never = item;
              return _exhaustive;
            }
          }
        })}

        <DecisionStack
          items={allInlineItems}
          botsByProfile={botsByProfile}
          openScreen={openScreen}
          compact={compact}
          theme={theme}
        />
      </View>
    </View>
  );
}

/** Windowed messenger timeline for GroupChatScreen with date dividers, synced member avatars, and inline decisions. */
export function GroupTimelineFeed({
  targetKey,
  entries,
  inlineApprovalsById,
  trailingApprovals,
  escalation,
  inlineDecisions,
  botsByProfile,
  openScreen,
  compact,
  theme,
}: GroupTimelineFeedProps) {
  const [visibleCount, setVisibleCount] = useState(DEFAULT_TIMELINE_WINDOW_SIZE);

  useEffect(() => {
    setVisibleCount(DEFAULT_TIMELINE_WINDOW_SIZE);
  }, [targetKey]);

  const timelineItems = useMemo(
    () => buildGroupTimelineItems(entries, inlineApprovalsById),
    [entries, inlineApprovalsById],
  );
  const { visibleItems, hiddenCount } = useMemo(() => {
    const sliced = sliceTimelineWindow(timelineItems, visibleCount);
    return {
      visibleItems: ungroupLeadingTimelineItem(sliced.visibleItems),
      hiddenCount: sliced.hiddenCount,
    };
  }, [timelineItems, visibleCount]);

  const unrenderedApprovals = useMemo(
    () =>
      collectUnrenderedGroupApprovals(
        visibleItems,
        inlineApprovalsById,
        trailingApprovals,
      ),
    [visibleItems, inlineApprovalsById, trailingApprovals],
  );

  const trailingItems: NeedsYouItem[] = [
    ...unrenderedApprovals,
    ...trailingApprovals,
    ...(escalation ? [escalation] : []),
    ...inlineDecisions,
  ];

  return (
    <View style={styles.feedRoot}>
      <View style={styles.feedInner}>
        <LoadEarlierButton
          hiddenCount={hiddenCount}
          onLoadMore={() =>
            setVisibleCount((prev) => prev + DEFAULT_TIMELINE_WINDOW_SIZE)
          }
          theme={theme}
        />

        {visibleItems.map((item) => {
          if (item.kind === "date_divider") {
            return (
              <DateDivider key={item.id} label={item.label} theme={theme} />
            );
          }

          const entry = item.entry;
          switch (entry.kind) {
            case "message":
              switch (entry.senderRole) {
                case "user":
                  return (
                    <UserMessageBubble
                      key={item.id}
                      text={entry.text}
                      senderLabel={
                        entry.sender.trim() && entry.sender.trim() !== "You"
                          ? entry.sender.trim()
                          : null
                      }
                      clockLabel={item.clockLabel}
                      grouped={item.grouped}
                      compact={compact}
                      mentions={entry.mentions}
                      theme={theme}
                    />
                  );

                case "system":
                  return (
                    <View key={item.id} style={styles.quietRow}>
                      <Text
                        style={[
                          styles.quietText,
                          { color: theme.colors.foregroundMuted },
                        ]}
                      >
                        {cleanSingleLine(entry.text)}
                      </Text>
                    </View>
                  );

                case "bot": {
                  const senderBot = botsByProfile.get(entry.sender);
                  const displayName =
                    senderBot?.title.trim() || `@${entry.sender}`;

                  return (
                    <BotAvatarBubble
                      key={item.id}
                      profile={entry.sender}
                      displayName={displayName}
                      avatarDataUrl={senderBot?.avatarDataUrl}
                      text={entry.text}
                      grouped={item.grouped}
                      clockLabel={item.clockLabel}
                      isUserEscalation={entry.isUserEscalation}
                      mentions={entry.mentions}
                      theme={theme}
                    />
                  );
                }

                default: {
                  const _exhaustiveRole: never = entry.senderRole;
                  return _exhaustiveRole;
                }
              }

            case "approval_request":
              if (item.inlineApproval && !entry.resolved) {
                return (
                  <DecisionCard
                    key={item.id}
                    item={item.inlineApproval}
                    botsByProfile={botsByProfile}
                    openScreen={openScreen}
                    compact={compact}
                    showNavigation={false}
                    theme={theme}
                  />
                );
              }

              return (
                <View
                  key={item.id}
                  style={[
                    styles.resolvedApprovalCard,
                    {
                      backgroundColor: theme.colors.surface1,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <View style={styles.resolvedApprovalHeader}>
                    <Text
                      style={[
                        styles.resolvedApprovalTitle,
                        { color: theme.colors.statusWarning },
                      ]}
                    >
                      @{entry.memberProfile} · Approval
                    </Text>
                    <Text
                      style={[
                        styles.resolvedApprovalState,
                        { color: theme.colors.foregroundMuted },
                      ]}
                    >
                      {entry.resolved || !item.inlineApproval
                        ? "Resolved"
                        : "Pending"}
                    </Text>
                  </View>
                  <Text
                    style={[
                      styles.resolvedApprovalDetail,
                      { color: theme.colors.foregroundMuted },
                    ]}
                  >
                    {entry.commandOrDetail}
                  </Text>
                </View>
              );

            case "status":
              return (
                <View key={item.id} style={styles.quietRow}>
                  <Text
                    style={[
                      styles.quietText,
                      { color: theme.colors.foregroundMuted },
                    ]}
                  >
                    {entry.sender}: {cleanSingleLine(entry.text)}
                  </Text>
                </View>
              );

            default: {
              const _exhaustive: never = entry;
              return _exhaustive;
            }
          }
        })}

        <DecisionStack
          items={trailingItems}
          botsByProfile={botsByProfile}
          openScreen={openScreen}
          compact={compact}
          theme={theme}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  feedRoot: {
    width: "100%",
    alignItems: "center",
  },
  feedInner: {
    width: "100%",
    maxWidth: 780,
    gap: 10,
  },
  loadEarlierWrap: {
    alignItems: "center",
    paddingVertical: 4,
  },
  loadEarlierButton: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  loadEarlierText: {
    fontSize: 12,
    fontWeight: "600",
  },
  dateDividerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 6,
  },
  dateRule: {
    flex: 1,
    height: 1,
  },
  datePill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 2,
  },
  datePillText: {
    fontSize: 11,
    fontWeight: "600",
  },
  toolClusterWrap: {
    alignItems: "flex-start",
    gap: 6,
    paddingLeft: 42,
  },
  toolClusterPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  toolClusterLabel: {
    fontSize: 12,
    fontWeight: "600",
  },
  toolListCard: {
    width: "100%",
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
  },
  toolEntryRow: {
    gap: 2,
  },
  toolEntryHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  toolEntryNameGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  toolDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  toolNameText: {
    fontSize: 12,
    fontWeight: "600",
    flex: 1,
    minWidth: 0,
  },
  toolStatusText: {
    fontSize: 11,
    fontWeight: "600",
  },
  toolSummaryText: {
    fontSize: 12,
    lineHeight: 16,
    paddingLeft: 12,
  },
  userRow: {
    alignItems: "flex-end",
    gap: 4,
  },
  userMetaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
  },
  metaLabel: {
    fontSize: 11,
    fontWeight: "600",
  },
  userBubble: {
    borderRadius: 18,
    borderBottomRightRadius: 4,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  userBubbleText: {
    fontSize: 14,
    lineHeight: 20,
  },
  botRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  avatarColumn: {
    width: 32,
    alignItems: "center",
    paddingTop: 2,
  },
  avatarSpacer: {
    width: 32,
    height: 1,
  },
  botContentColumn: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  botHeaderRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  botIdentityRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  botSenderName: {
    fontSize: 12,
    fontWeight: "600",
  },
  clockText: {
    fontSize: 11,
  },
  streamingText: {
    fontSize: 11,
    fontWeight: "600",
  },
  escalationPill: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  escalationPillText: {
    fontSize: 10,
    fontWeight: "700",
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
    fontSize: 10,
    fontWeight: "600",
  },
  botBubble: {
    borderWidth: 1,
    borderRadius: 18,
    borderBottomLeftRadius: 4,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  handoffCard: {
    borderWidth: 1,
    borderLeftWidth: 3,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
  },
  handoffHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  handoffIdentity: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  handoffBadgeText: {
    fontSize: 12,
    fontWeight: "600",
  },
  syncPillRow: {
    alignItems: "flex-start",
    paddingLeft: 42,
  },
  syncPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
    maxWidth: "100%",
  },
  syncPillText: {
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 1,
  },
  quietRow: {
    alignItems: "center",
    paddingVertical: 2,
    paddingHorizontal: 12,
  },
  quietText: {
    fontSize: 12,
    lineHeight: 16,
    textAlign: "center",
  },
  resolvedApprovalCard: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 4,
  },
  resolvedApprovalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  resolvedApprovalTitle: {
    fontSize: 12,
    fontWeight: "600",
  },
  resolvedApprovalState: {
    fontSize: 11,
    fontWeight: "600",
  },
  resolvedApprovalDetail: {
    fontFamily: "monospace",
    fontSize: 12,
    lineHeight: 17,
  },
  decisionsStack: {
    gap: 8,
    marginTop: 4,
  },
});
