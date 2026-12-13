import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginOpenScreenInput } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type {
  BotEntry,
  BotSessionSummary,
  GroupRoomSummary,
  RelaySnapshot,
} from "../../shared/types.js";
import { formatShortTimestamp } from "../models/chat-timeline.js";
import {
  filterBotSessions,
  filterGroupRooms,
  formatSessionDisplayTitle,
} from "../models/screen-view-models.js";
import {
  type AvatarStatusTone,
  BotAvatar,
  buildBotsByProfileMap,
  GroupAvatarStack,
} from "./BotAvatar.js";

export type SessionsSidebarMode =
  | {
      readonly kind: "bot";
      readonly profile: string;
      readonly sessions: readonly BotSessionSummary[];
      readonly activeSessionId: string | null;
      readonly onSelectSession: (sessionId: string) => void;
    }
  | {
      readonly kind: "group";
      readonly activeRoomId: string;
      readonly activeRoom: GroupRoomSummary | null;
    };

export interface SessionsSidebarRailProps {
  readonly snapshot: RelaySnapshot | null;
  readonly mode: SessionsSidebarMode;
  readonly openScreen: (input: PluginOpenScreenInput) => void;
  readonly theme: PluginTheme;
  readonly compact: boolean;
  readonly onCloseCompact?: () => void;
  readonly onCreateSession?: () => void;
  readonly creatingSession?: boolean;
  readonly canCreateSession?: boolean;
  readonly onOpenCreateGroup?: () => void;
  readonly canCreateGroup?: boolean;
}

function cleanSingleLine(value: string | null | undefined): string {
  return value?.replace(/\s+/g, " ").trim() ?? "";
}

function resolveBotStatusTone(bot: BotEntry | undefined): AvatarStatusTone | undefined {
  if (!bot) {
    return undefined;
  }
  if (!bot.served) {
    return "offline";
  }
  if (bot.waitingCount > 0) {
    return "waiting";
  }
  if (bot.isRunning) {
    return "running";
  }
  return "online";
}

function orderBotsForSwitcher(bots: readonly BotEntry[]): BotEntry[] {
  const served: BotEntry[] = [];
  const unserved: BotEntry[] = [];
  for (const bot of bots) {
    if (bot.served) {
      served.push(bot);
    } else {
      unserved.push(bot);
    }
  }
  return [...served, ...unserved];
}

function BotSwitcherStrip({
  bots,
  activeProfile,
  onSelectBot,
  theme,
}: {
  readonly bots: readonly BotEntry[];
  readonly activeProfile: string | null;
  readonly onSelectBot: (profile: string) => void;
  readonly theme: PluginTheme;
}) {
  if (bots.length === 0) {
    return null;
  }

  return (
    <View
      style={[
        styles.switcherStrip,
        {
          borderBottomColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        },
      ]}
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.switcherScroll}
        contentContainerStyle={styles.switcherRow}
      >
        {bots.map((bot) => {
          const isActive = activeProfile === bot.profile;
          const displayName = bot.title.trim() || bot.profile;
          const statusTone: AvatarStatusTone | undefined =
            bot.waitingCount > 0
              ? "waiting"
              : !bot.served
                ? "offline"
                : bot.isRunning
                  ? "running"
                  : undefined;

          return (
            <Pressable
              key={bot.profile}
              accessibilityRole="button"
              accessibilityLabel={`Switch to ${displayName} (@${bot.profile})`}
              accessibilityState={{ selected: isActive }}
              onPress={() => onSelectBot(bot.profile)}
              style={[
                styles.switcherAvatarRing,
                {
                  borderColor: isActive ? theme.colors.accent : "transparent",
                  opacity: bot.served ? 1 : 0.55,
                },
              ]}
            >
              <BotAvatar
                profile={bot.profile}
                title={displayName}
                avatarDataUrl={bot.avatarDataUrl}
                size={26}
                statusTone={statusTone}
                statusBorderColor={theme.colors.surface1}
                theme={theme}
              />
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

/** Collapsible in-screen sidebar rail rendering bot sessions or group rooms plus a top bot switcher. */
export function SessionsSidebarRail({
  snapshot,
  mode,
  openScreen,
  theme,
  compact,
  onCloseCompact,
  onCreateSession,
  creatingSession = false,
  canCreateSession = false,
  onOpenCreateGroup,
  canCreateGroup = true,
}: SessionsSidebarRailProps) {
  const [query, setQuery] = useState("");
  const targetKey = mode.kind === "bot" ? `bot:${mode.profile}` : "group";

  useEffect(() => {
    setQuery("");
  }, [targetKey]);

  const botsByProfile = buildBotsByProfileMap(snapshot?.bots);
  const orderedBots = snapshot ? orderBotsForSwitcher(snapshot.bots) : [];

  function handleSelectBot(profile: string) {
    openScreen({
      screenId: "bot-chat",
      params: { profile },
    });
    if (compact) {
      onCloseCompact?.();
    }
  }

  function handleSelectGroup(group: GroupRoomSummary) {
    openScreen({
      screenId: "group-chat",
      params: { roomId: group.roomId, roomName: group.name },
    });
    if (compact) {
      onCloseCompact?.();
    }
  }

  const activeBot = mode.kind === "bot" ? botsByProfile.get(mode.profile) : undefined;
  const activeBotTitle = activeBot?.title.trim() || (mode.kind === "bot" ? mode.profile : "");
  const cleanActiveRoomName =
    mode.kind === "group"
      ? mode.activeRoom?.name.trim().replace(/^#+/, "") || mode.activeRoomId || "Rooms"
      : "";

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.surface1,
          borderRightColor: compact ? "transparent" : theme.colors.border,
        },
      ]}
    >
      <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
        {mode.kind === "bot" ? (
          <View style={styles.headerIdentity}>
            <BotAvatar
              profile={mode.profile || "bot"}
              title={activeBotTitle || "Bot"}
              avatarDataUrl={activeBot?.avatarDataUrl}
              size={28}
              statusTone={resolveBotStatusTone(activeBot)}
              statusBorderColor={theme.colors.surface1}
              theme={theme}
            />
            <View style={styles.headerTextGroup}>
              <Text
                style={[styles.headerTitle, { color: theme.colors.foreground }]}
                numberOfLines={1}
              >
                {activeBotTitle ? `${activeBotTitle} Sessions` : "Sessions"}
              </Text>
              <Text
                style={[styles.headerSubtitle, { color: theme.colors.foregroundMuted }]}
                numberOfLines={1}
              >
                {mode.profile
                  ? `@${mode.profile} · ${mode.sessions.length} ${mode.sessions.length === 1 ? "thread" : "threads"}`
                  : "Loading bots..."}
              </Text>
            </View>
          </View>
        ) : (
          <View style={styles.headerIdentity}>
            <View
              style={[
                styles.groupHeaderBadge,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Icon name="Users" size={14} color={theme.colors.accent} />
            </View>
            <View style={styles.headerTextGroup}>
              <Text
                style={[styles.headerTitle, { color: theme.colors.foreground }]}
                numberOfLines={1}
              >
                Group Rooms
              </Text>
              <Text
                style={[styles.headerSubtitle, { color: theme.colors.foregroundMuted }]}
                numberOfLines={1}
              >
                {snapshot ? `${snapshot.groups.length} active` : "Loading rooms..."}
              </Text>
            </View>
          </View>
        )}

        {compact && onCloseCompact ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close sidebar"
            onPress={onCloseCompact}
            style={[
              styles.doneButton,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Text style={[styles.doneButtonText, { color: theme.colors.foreground }]}>
              Done
            </Text>
          </Pressable>
        ) : null}
      </View>

      <BotSwitcherStrip
        bots={orderedBots}
        activeProfile={mode.kind === "bot" ? mode.profile : null}
        onSelectBot={handleSelectBot}
        theme={theme}
      />

      {(mode.kind === "bot" && (onCreateSession || onOpenCreateGroup)) ||
      (mode.kind === "group" && onOpenCreateGroup) ? (
        <View style={styles.actionsBar}>
          {mode.kind === "bot" && onCreateSession ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                creatingSession ? "Creating session" : "New session"
              }
              disabled={!canCreateSession || creatingSession}
              onPress={onCreateSession}
              style={[
                styles.actionButton,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor:
                    canCreateSession && !creatingSession
                      ? theme.colors.accent
                      : theme.colors.border,
                  opacity: !canCreateSession || creatingSession ? 0.5 : 1,
                },
              ]}
            >
              <Icon
                name="SquarePen"
                size={13}
                color={
                  canCreateSession && !creatingSession
                    ? theme.colors.accent
                    : theme.colors.foregroundMuted
                }
              />
              <Text
                style={[styles.actionButtonText, { color: theme.colors.foreground }]}
                numberOfLines={1}
              >
                {creatingSession ? "Creating..." : "New Session"}
              </Text>
            </Pressable>
          ) : null}

          {onOpenCreateGroup ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="New group"
              disabled={!canCreateGroup}
              onPress={onOpenCreateGroup}
              style={[
                styles.actionButton,
                {
                  backgroundColor:
                    mode.kind === "group"
                      ? theme.colors.surface2
                      : theme.colors.surface0,
                  borderColor:
                    mode.kind === "group" && canCreateGroup
                      ? theme.colors.accent
                      : theme.colors.border,
                  opacity: canCreateGroup ? 1 : 0.5,
                },
              ]}
            >
              <Icon
                name={mode.kind === "group" ? "Plus" : "Users"}
                size={13}
                color={
                  mode.kind === "group" && canCreateGroup
                    ? theme.colors.accent
                    : theme.colors.foreground
                }
              />
              <Text
                style={[styles.actionButtonText, { color: theme.colors.foreground }]}
                numberOfLines={1}
              >
                New Group
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <View style={styles.searchWrap}>
        <View
          style={[
            styles.searchBox,
            {
              backgroundColor: theme.colors.surface0,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Icon name="Search" size={14} color={theme.colors.foregroundMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={
              mode.kind === "bot"
                ? `Filter @${mode.profile || "bot"} sessions...`
                : "Filter rooms or @members..."
            }
            placeholderTextColor={theme.colors.foregroundMuted}
            style={[styles.searchInput, { color: theme.colors.foreground }]}
          />
          {query.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              hitSlop={6}
              onPress={() => setQuery("")}
              style={styles.clearButton}
            >
              <Icon name="X" size={13} color={theme.colors.foregroundMuted} />
            </Pressable>
          ) : null}
        </View>
      </View>

      <ScrollView
        style={styles.listScroll}
        contentContainerStyle={styles.listContent}
      >
        {mode.kind === "bot" ? (
          <BotSessionsList
            sessions={filterBotSessions(mode.sessions, query)}
            totalSessionCount={mode.sessions.length}
            activeSessionId={mode.activeSessionId}
            activeBotWaitingCount={activeBot?.waitingCount ?? 0}
            profile={mode.profile}
            query={query}
            onSelectSession={(sessionId) => {
              mode.onSelectSession(sessionId);
              if (compact) {
                onCloseCompact?.();
              }
            }}
            theme={theme}
          />
        ) : (
          <GroupRoomsAndMembersList
            groups={filterGroupRooms(snapshot?.groups ?? [], query)}
            totalGroupCount={snapshot?.groups.length ?? 0}
            activeRoomId={mode.activeRoomId}
            activeRoom={mode.activeRoom}
            cleanActiveRoomName={cleanActiveRoomName}
            botsByProfile={botsByProfile}
            query={query}
            onSelectGroup={handleSelectGroup}
            onSelectMember={handleSelectBot}
            theme={theme}
          />
        )}
      </ScrollView>
    </View>
  );
}

function BotSessionsList({
  sessions,
  totalSessionCount,
  activeSessionId,
  activeBotWaitingCount,
  profile,
  query,
  onSelectSession,
  theme,
}: {
  readonly sessions: readonly BotSessionSummary[];
  readonly totalSessionCount: number;
  readonly activeSessionId: string | null;
  readonly activeBotWaitingCount: number;
  readonly profile: string;
  readonly query: string;
  readonly onSelectSession: (sessionId: string) => void;
  readonly theme: PluginTheme;
}) {
  if (sessions.length === 0) {
    const emptyText =
      totalSessionCount === 0
        ? `No chat sessions yet for @${profile || "this bot"}.`
        : `No sessions matching "${query.trim()}".`;

    return (
      <View style={styles.emptyBox}>
        <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
          {emptyText}
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.sectionList}>
      {sessions.map((session) => {
        const selected = session.sessionId === activeSessionId;
        const displayTitle = formatSessionDisplayTitle(session);
        const shortTime = formatShortTimestamp(session.updatedAt);
        const preview = cleanSingleLine(session.preview);
        const showWaiting = session.isCanonicalBotChat && activeBotWaitingCount > 0;

        return (
          <Pressable
            key={session.sessionId}
            accessibilityRole="button"
            accessibilityLabel={displayTitle}
            accessibilityState={{ selected }}
            onPress={() => onSelectSession(session.sessionId)}
            style={[
              styles.itemCard,
              {
                backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface0,
                borderColor: selected ? theme.colors.accent : theme.colors.border,
              },
            ]}
          >
            <View style={styles.itemTopRow}>
              <Text
                style={[
                  styles.itemTitle,
                  {
                    color: theme.colors.foreground,
                    fontWeight: selected ? "700" : "600",
                  },
                ]}
                numberOfLines={1}
              >
                {displayTitle}
              </Text>
              {session.isCanonicalBotChat ? (
                <View
                  style={[
                    styles.livePill,
                    { backgroundColor: theme.colors.accent },
                  ]}
                >
                  <Text
                    style={[
                      styles.livePillText,
                      { color: theme.colors.accentForeground },
                    ]}
                  >
                    LIVE
                  </Text>
                </View>
              ) : null}
              {session.isRunning ? (
                <View
                  style={[
                    styles.runningDot,
                    { backgroundColor: theme.colors.accent },
                  ]}
                />
              ) : null}
              {shortTime ? (
                <Text
                  style={[styles.timestampText, { color: theme.colors.foregroundMuted }]}
                  numberOfLines={1}
                >
                  {shortTime}
                </Text>
              ) : null}
            </View>

            {preview || session.unreadCount > 0 || showWaiting ? (
              <View style={styles.itemMetaRow}>
                <Text
                  style={[styles.previewText, { color: theme.colors.foregroundMuted }]}
                  numberOfLines={1}
                >
                  {preview || " "}
                </Text>
                {showWaiting ? (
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
                      {activeBotWaitingCount}
                    </Text>
                  </View>
                ) : null}
                {session.unreadCount > 0 ? (
                  <View
                    style={[
                      styles.countPill,
                      { backgroundColor: theme.colors.accent },
                    ]}
                  >
                    <Text
                      style={[
                        styles.countPillText,
                        { color: theme.colors.accentForeground },
                      ]}
                    >
                      {session.unreadCount}
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

function GroupRoomsAndMembersList({
  groups,
  totalGroupCount,
  activeRoomId,
  activeRoom,
  cleanActiveRoomName,
  botsByProfile,
  query,
  onSelectGroup,
  onSelectMember,
  theme,
}: {
  readonly groups: readonly GroupRoomSummary[];
  readonly totalGroupCount: number;
  readonly activeRoomId: string;
  readonly activeRoom: GroupRoomSummary | null;
  readonly cleanActiveRoomName: string;
  readonly botsByProfile: ReadonlyMap<string, BotEntry>;
  readonly query: string;
  readonly onSelectGroup: (group: GroupRoomSummary) => void;
  readonly onSelectMember: (profile: string) => void;
  readonly theme: PluginTheme;
}) {
  const members = activeRoom?.members ?? [];

  return (
    <View style={styles.sectionList}>
      {groups.length === 0 ? (
        <View style={styles.emptyBox}>
          <Text style={[styles.emptyText, { color: theme.colors.foregroundMuted }]}>
            {totalGroupCount === 0
              ? "No Hermes group rooms found."
              : `No group rooms matching "${query.trim()}".`}
          </Text>
        </View>
      ) : (
        groups.map((group) => {
          const selected = group.roomId === activeRoomId;
          const cleanName = group.name.trim().replace(/^#+/, "") || group.roomId;
          const shortTime = formatShortTimestamp(group.updatedAt);
          const snippet = cleanSingleLine(group.preview || group.topic);
          const memberSummary = group.members.map((m) => `@${m}`).join(" ");

          return (
            <Pressable
              key={group.roomId}
              accessibilityRole="button"
              accessibilityLabel={`#${cleanName}`}
              accessibilityState={{ selected }}
              onPress={() => onSelectGroup(group)}
              style={[
                styles.itemCard,
                {
                  backgroundColor: selected
                    ? theme.colors.surface2
                    : theme.colors.surface0,
                  borderColor: selected ? theme.colors.accent : theme.colors.border,
                },
              ]}
            >
              <View style={styles.itemTopRow}>
                <GroupAvatarStack
                  members={group.members}
                  botsByProfile={botsByProfile}
                  size={22}
                  stackBorderColor={
                    selected ? theme.colors.surface2 : theme.colors.surface0
                  }
                  theme={theme}
                />
                <Text
                  style={[
                    styles.itemTitle,
                    {
                      color: theme.colors.foreground,
                      fontWeight: selected ? "700" : "600",
                    },
                  ]}
                  numberOfLines={1}
                >
                  #{cleanName}
                </Text>
                {group.isRunning ? (
                  <View
                    style={[
                      styles.runningDot,
                      { backgroundColor: theme.colors.accent },
                    ]}
                  />
                ) : null}
                {shortTime ? (
                  <Text
                    style={[
                      styles.timestampText,
                      { color: theme.colors.foregroundMuted },
                    ]}
                    numberOfLines={1}
                  >
                    {shortTime}
                  </Text>
                ) : null}
              </View>

              {snippet ? (
                <Text
                  style={[styles.previewText, { color: theme.colors.foregroundMuted }]}
                  numberOfLines={1}
                >
                  {snippet}
                </Text>
              ) : null}

              <View style={styles.itemMetaRow}>
                <Text
                  style={[styles.membersLine, { color: theme.colors.foregroundMuted }]}
                  numberOfLines={1}
                >
                  {memberSummary || "No members"}
                </Text>
                {group.waitingCount > 0 ? (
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
                      {group.waitingCount} waiting
                    </Text>
                  </View>
                ) : group.unreadCount > 0 ? (
                  <View
                    style={[
                      styles.countPill,
                      { backgroundColor: theme.colors.accent },
                    ]}
                  >
                    <Text
                      style={[
                        styles.countPillText,
                        { color: theme.colors.accentForeground },
                      ]}
                    >
                      {group.unreadCount}
                    </Text>
                  </View>
                ) : null}
              </View>
            </Pressable>
          );
        })
      )}

      {members.length > 0 ? (
        <View style={styles.membersSection}>
          <Text
            style={[
              styles.sectionHeader,
              { color: theme.colors.foregroundMuted },
            ]}
            numberOfLines={1}
          >
            Members in #{cleanActiveRoomName}
          </Text>
          {members.map((member) => {
            const bot = botsByProfile.get(member);
            const displayName = bot?.title.trim() || member;

            return (
              <Pressable
                key={member}
                accessibilityRole="button"
                accessibilityLabel={`Open @${member} chat`}
                onPress={() => onSelectMember(member)}
                style={[
                  styles.memberRow,
                  {
                    backgroundColor: theme.colors.surface0,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <BotAvatar
                  profile={member}
                  title={displayName}
                  avatarDataUrl={bot?.avatarDataUrl}
                  size={22}
                  statusTone={resolveBotStatusTone(bot)}
                  statusBorderColor={theme.colors.surface0}
                  theme={theme}
                />
                <View style={styles.memberRowText}>
                  <Text
                    style={[
                      styles.memberRowName,
                      { color: theme.colors.foreground },
                    ]}
                    numberOfLines={1}
                  >
                    {displayName}
                  </Text>
                  <Text
                    style={[
                      styles.memberRowHandle,
                      { color: theme.colors.accent },
                    ]}
                    numberOfLines={1}
                  >
                    @{member}
                  </Text>
                </View>
                {bot && bot.waitingCount > 0 ? (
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
                      {bot.waitingCount}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    minHeight: 0,
    borderRightWidth: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  headerIdentity: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  groupHeaderBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTextGroup: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  headerTitle: {
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 17,
  },
  headerSubtitle: {
    fontSize: 11,
    lineHeight: 14,
  },
  doneButton: {
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  doneButtonText: {
    fontSize: 12,
    fontWeight: "600",
  },
  switcherStrip: {
    borderBottomWidth: 1,
    paddingVertical: 8,
  },
  switcherScroll: {
    flexGrow: 0,
  },
  switcherRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
  },
  switcherAvatarRing: {
    borderWidth: 2,
    borderRadius: 999,
    padding: 2,
  },
  actionsBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingTop: 10,
  },
  actionButton: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  actionButtonText: {
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 1,
  },
  searchWrap: {
    paddingHorizontal: 10,
    paddingTop: 10,
    paddingBottom: 6,
  },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 12,
    lineHeight: 16,
    paddingVertical: 0,
  },
  clearButton: {
    padding: 2,
  },
  listScroll: {
    flex: 1,
    minHeight: 0,
  },
  listContent: {
    paddingHorizontal: 10,
    paddingBottom: 14,
    paddingTop: 4,
  },
  sectionList: {
    gap: 6,
  },
  itemCard: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 4,
  },
  itemTopRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  itemTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    lineHeight: 17,
  },
  livePill: {
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  livePillText: {
    fontSize: 9,
    fontWeight: "700",
    letterSpacing: 0.4,
  },
  runningDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  timestampText: {
    fontSize: 11,
    lineHeight: 14,
  },
  itemMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  previewText: {
    flex: 1,
    minWidth: 0,
    fontSize: 12,
    lineHeight: 16,
  },
  membersLine: {
    flex: 1,
    minWidth: 0,
    fontSize: 11,
    lineHeight: 15,
  },
  countPill: {
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  countPillText: {
    fontSize: 10,
    fontWeight: "700",
    lineHeight: 14,
  },
  membersSection: {
    marginTop: 8,
    gap: 6,
  },
  sectionHeader: {
    fontSize: 11,
    fontWeight: "600",
    paddingHorizontal: 2,
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  memberRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  memberRowText: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  memberRowName: {
    fontSize: 12,
    fontWeight: "600",
    flexShrink: 1,
  },
  memberRowHandle: {
    fontSize: 11,
    fontWeight: "500",
  },
  emptyBox: {
    paddingVertical: 20,
    paddingHorizontal: 8,
    alignItems: "center",
  },
  emptyText: {
    fontSize: 12,
    lineHeight: 17,
    textAlign: "center",
  },
});
