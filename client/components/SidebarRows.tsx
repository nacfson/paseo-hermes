import type { PluginTheme } from "@getpaseo/plugin";
import type {
  PluginOpenScreenInput,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { Icon, SidebarRow, SidebarSeparator } from "@getpaseo/plugin/client/ui";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { ConnectionStatus } from "../../shared/types.js";
import { useRelaySnapshot } from "../hooks/useRelayState.js";
import {
  buildSidebarModel,
  getSidebarConnectionFallback,
  type SidebarBotItem,
  type SidebarConnectionFallback,
  type SidebarGroupItem,
  type SidebarModel,
  type SidebarNeedsYouItem,
  type SidebarRowModel,
} from "../models/relay-view-models.js";
import { uiPrefsStore, useUiPrefs } from "../models/ui-prefs-store.js";
import {
  buildBotsByProfileMap,
  getBotIconComponent,
  getGroupIconComponent,
} from "./BotAvatar.js";

function renderCountBadge(
  count: number,
  tone: "warning" | "accent" | "muted",
  theme: PluginTheme,
) {
  const backgroundColor =
    tone === "warning"
      ? theme.colors.statusWarning
      : tone === "accent"
        ? theme.colors.accent
        : theme.colors.surface2;
  const textColor =
    tone === "muted"
      ? theme.colors.foregroundMuted
      : theme.colors.accentForeground;

  return (
    <View style={[styles.badge, { backgroundColor }]}>
      <Text style={[styles.badgeText, { color: textColor }]}>{count}</Text>
    </View>
  );
}

function renderStatusDot(color: string) {
  return <View style={[styles.dot, { backgroundColor: color }]} />;
}

function connectionDotColor(
  connection: ConnectionStatus,
  theme: PluginTheme,
): string | null {
  switch (connection.kind) {
    case "connected":
      return null;
    case "connecting":
      return theme.colors.statusWarning;
    case "disconnected":
      return theme.colors.foregroundMuted;
    case "error":
      return theme.colors.statusDanger;
    default: {
      const _exhaustive: never = connection;
      return _exhaustive;
    }
  }
}

function renderNeedsYouTrailing(
  model: SidebarModel,
  theme: PluginTheme,
) {
  const dotColor = connectionDotColor(model.connection, theme);
  const countBadge =
    model.needsYou.totalCount > 0
      ? renderCountBadge(model.needsYou.totalCount, "warning", theme)
      : renderCountBadge(0, "muted", theme);

  if (!dotColor) {
    return countBadge;
  }

  return (
    <View style={styles.trailingCluster}>
      {renderStatusDot(dotColor)}
      {countBadge}
    </View>
  );
}

function renderGroupTrailing(group: SidebarGroupItem, theme: PluginTheme) {
  if (group.waitingCount > 0) {
    return renderCountBadge(group.waitingCount, "warning", theme);
  }
  if (group.isRunning) {
    return renderStatusDot(theme.colors.accent);
  }
  if (group.unreadCount > 0) {
    return renderCountBadge(group.unreadCount, "muted", theme);
  }
  return undefined;
}

function renderBotTrailing(bot: SidebarBotItem, theme: PluginTheme) {
  if (!bot.served) {
    return (
      <Text style={[styles.offlineLabel, { color: theme.colors.foregroundMuted }]}>
        offline
      </Text>
    );
  }
  if (bot.waitingCount > 0) {
    return renderCountBadge(bot.waitingCount, "warning", theme);
  }
  if (bot.isRunning) {
    return renderStatusDot(theme.colors.accent);
  }
  if (bot.unreadCount > 0) {
    return renderCountBadge(bot.unreadCount, "muted", theme);
  }
  return undefined;
}

export interface HermesChatsSummary {
  readonly iconBot: SidebarBotItem | null;
  readonly targetScreen: PluginOpenScreenInput;
  readonly collapsedWaitingCount: number;
  readonly fallback: SidebarConnectionFallback | null;
}

/** Resolves the collapsible Hermes Chats header row target, icon bot, collapsed badge count, and fallback state. */
export function resolveHermesChatsSummary(
  model: SidebarModel,
  paseoSidebarExpanded: boolean,
): HermesChatsSummary {
  const fallback = getSidebarConnectionFallback(model);
  const primaryServed = model.servedBots[0] ?? null;
  const primaryBot = primaryServed ?? model.bots[0] ?? null;
  const iconBot = primaryServed?.avatarDataUrl?.trim() ? primaryServed : null;
  const targetScreen: PluginOpenScreenInput = primaryBot
    ? { screenId: "bot-chat", params: { profile: primaryBot.profile } }
    : { screenId: "needs-you", params: {} };
  const collapsedWaitingCount = paseoSidebarExpanded
    ? 0
    : model.groups.reduce((sum, group) => sum + group.waitingCount, 0) +
      model.servedBots.reduce((sum, bot) => sum + bot.waitingCount, 0);

  return {
    iconBot,
    targetScreen,
    collapsedWaitingCount,
    fallback,
  };
}

function renderFallbackStatus(
  fallback: SidebarConnectionFallback,
  theme: PluginTheme,
) {
  const dotColor =
    fallback.tone === "danger"
      ? theme.colors.statusDanger
      : fallback.tone === "warning"
        ? theme.colors.statusWarning
        : null;
  return (
    <>
      {dotColor ? renderStatusDot(dotColor) : null}
      <Text style={[styles.offlineLabel, { color: theme.colors.foregroundMuted }]}>
        {fallback.statusText}
      </Text>
    </>
  );
}

function renderExpandChevron(expanded: boolean, theme: PluginTheme) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        expanded ? "Collapse Hermes chats" : "Expand Hermes chats"
      }
      accessibilityState={{ expanded }}
      hitSlop={6}
      onPress={() => uiPrefsStore.togglePaseoSidebar()}
      style={styles.chevronButton}
    >
      <Icon
        name={expanded ? "ChevronDown" : "ChevronRight"}
        size={14}
        color={theme.colors.foregroundMuted}
      />
    </Pressable>
  );
}

/** Pinned sidebar header contribution rendering Needs You, collapsible Hermes Chats, groups, and bots. */
export function HermesSidebarRows({
  host,
  theme,
  currentScreen,
  openScreen,
}: PluginSidebarItemProps) {
  const { snapshot, error } = useRelaySnapshot(host.id);
  const { paseoSidebarExpanded } = useUiPrefs();

  if (!snapshot) {
    return (
      <View>
        <SidebarRow
          id="needs-you"
          icon="Bell"
          label="Needs You"
          active={currentScreen?.screenId === "needs-you"}
          onPress={() => openScreen({ screenId: "needs-you", params: {} })}
          trailing={
            error ? (
              renderStatusDot(theme.colors.statusDanger)
            ) : (
              <Text style={[styles.offlineLabel, { color: theme.colors.foregroundMuted }]}>
                ...
              </Text>
            )
          }
        />
        <SidebarRow
          id="hermes-chats"
          icon="Bot"
          label="Hermes Chats"
          active={false}
          onPress={() => openScreen({ screenId: "needs-you", params: {} })}
          trailing={
            <View style={styles.trailingCluster}>
              {error
                ? renderStatusDot(theme.colors.statusDanger)
                : renderStatusDot(theme.colors.statusWarning)}
              <Text style={[styles.offlineLabel, { color: theme.colors.foregroundMuted }]}>
                {error ? "offline" : "connecting"}
              </Text>
              {renderExpandChevron(paseoSidebarExpanded, theme)}
            </View>
          }
        />
      </View>
    );
  }

  const model = buildSidebarModel(snapshot);
  const summary = resolveHermesChatsSummary(model, paseoSidebarExpanded);
  const botsByProfile = buildBotsByProfileMap(snapshot.bots);
  const iconColors = {
    surfaceColor: theme.colors.surface2,
    borderColor: theme.colors.border,
    foregroundColor: theme.colors.foreground,
    accentColor: theme.colors.accent,
  };
  const hermesChatsIcon = summary.iconBot
    ? getBotIconComponent({
        profile: summary.iconBot.profile,
        title: summary.iconBot.title,
        avatarDataUrl: summary.iconBot.avatarDataUrl,
        ...iconColors,
      })
    : "Bot";
  const isChatScreenActive =
    currentScreen?.screenId === "bot-chat" ||
    currentScreen?.screenId === "group-chat";

  function renderBotRow(bot: SidebarBotItem) {
    return (
      <SidebarRow
        key={`bot:${bot.profile}`}
        id={`bot-${bot.profile}`}
        icon={getBotIconComponent({
          profile: bot.profile,
          title: bot.title,
          avatarDataUrl: bot.avatarDataUrl,
          ...iconColors,
        })}
        label={bot.title}
        active={
          currentScreen?.screenId === "bot-chat" &&
          currentScreen.params.profile === bot.profile
        }
        onPress={() =>
          openScreen({
            screenId: "bot-chat",
            params: { profile: bot.profile },
          })
        }
        trailing={renderBotTrailing(bot, theme)}
      />
    );
  }

  return (
    <View>
      <SidebarRow
        id="needs-you"
        icon="Bell"
        label="Needs You"
        active={currentScreen?.screenId === "needs-you"}
        onPress={() => openScreen({ screenId: "needs-you", params: {} })}
        trailing={renderNeedsYouTrailing(model, theme)}
      />

      <SidebarRow
        id="hermes-chats"
        icon={hermesChatsIcon}
        label="Hermes Chats"
        active={!paseoSidebarExpanded && isChatScreenActive}
        onPress={() => openScreen(summary.targetScreen)}
        trailing={
          <View style={styles.trailingCluster}>
            {summary.fallback
              ? renderFallbackStatus(summary.fallback, theme)
              : summary.collapsedWaitingCount > 0
                ? renderCountBadge(summary.collapsedWaitingCount, "warning", theme)
                : null}
            {renderExpandChevron(paseoSidebarExpanded, theme)}
          </View>
        }
      />

      {paseoSidebarExpanded ? (
        <>
          {model.groups.length > 0 ? <SidebarSeparator /> : null}
          {model.groups.map((group) => (
            <SidebarRow
              key={`group:${group.roomId}`}
              id={`group-${group.roomId}`}
              icon={getGroupIconComponent({
                members: group.members,
                botsByProfile,
                ...iconColors,
              })}
              label={group.label}
              active={
                currentScreen?.screenId === "group-chat" &&
                currentScreen.params.roomId === group.roomId
              }
              onPress={() =>
                openScreen({
                  screenId: "group-chat",
                  params: { roomId: group.roomId, roomName: group.name },
                })
              }
              trailing={renderGroupTrailing(group, theme)}
            />
          ))}

          {model.bots.length > 0 ? <SidebarSeparator /> : null}
          {model.servedBots.map(renderBotRow)}
          {model.unservedBots.map((bot) => (
            <View key={`bot:${bot.profile}`} style={styles.dimmedRow}>
              {renderBotRow(bot)}
            </View>
          ))}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  trailingCluster: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  chevronButton: {
    padding: 2,
    borderRadius: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  badge: {
    minWidth: 20,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "600",
    lineHeight: 15,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  offlineLabel: {
    fontSize: 11,
    lineHeight: 15,
  },
  dimmedRow: {
    opacity: 0.5,
  },
});

export {
  buildSidebarModel,
  getSidebarConnectionFallback,
  type SidebarBotItem,
  type SidebarConnectionFallback,
  type SidebarGroupItem,
  type SidebarModel,
  type SidebarNeedsYouItem,
  type SidebarRowModel,
};
