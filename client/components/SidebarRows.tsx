import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow, SidebarSeparator } from "@getpaseo/plugin/client/ui";
import { StyleSheet, Text, View } from "react-native";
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

function renderFallbackTrailing(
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
    <View style={styles.trailingCluster}>
      {dotColor ? renderStatusDot(dotColor) : null}
      <Text style={[styles.offlineLabel, { color: theme.colors.foregroundMuted }]}>
        {fallback.statusText}
      </Text>
    </View>
  );
}

/** Pinned sidebar header contribution rendering Needs You, Hermes groups, and served/unserved bots. */
export function HermesSidebarRows({
  host,
  theme,
  currentScreen,
  openScreen,
}: PluginSidebarItemProps) {
  const { snapshot, error } = useRelaySnapshot(host.id);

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
          id="hermes-status"
          icon="Bot"
          label="Hermes Bots"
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
            </View>
          }
        />
      </View>
    );
  }

  const model = buildSidebarModel(snapshot);
  const fallback = getSidebarConnectionFallback(model);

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

      {fallback ? (
        <SidebarRow
          id="hermes-status"
          icon="Bot"
          label={fallback.label}
          active={false}
          onPress={() => openScreen({ screenId: "needs-you", params: {} })}
          trailing={renderFallbackTrailing(fallback, theme)}
        />
      ) : null}

      {model.groups.length > 0 ? <SidebarSeparator /> : null}
      {model.groups.map((group) => (
        <SidebarRow
          key={`group:${group.roomId}`}
          id={`group-${group.roomId}`}
          icon="Users"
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
      {model.servedBots.map((bot) => (
        <SidebarRow
          key={`bot:${bot.profile}`}
          id={`bot-${bot.profile}`}
          icon="Bot"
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
      ))}
      {model.unservedBots.map((bot) => (
        <View key={`bot:${bot.profile}`} style={styles.dimmedRow}>
          <SidebarRow
            id={`bot-${bot.profile}`}
            icon="Bot"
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
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  trailingCluster: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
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
