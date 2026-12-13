import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { buildBotsByProfileMap } from "../components/BotAvatar.js";
import { DecisionCard } from "../components/DecisionCards.js";
import { ConnectionPill, ErrorBanner } from "../components/ScreenChrome.js";
import { useRelaySnapshot } from "../hooks/useRelayState.js";

/** Full-width unified Needs You inbox across Paseo coding workers, Hermes bots, and group rooms. */
export function NeedsYouScreen({
  host,
  theme,
  layout,
  openScreen,
}: PluginScreenProps) {
  const { snapshot, error, isLoading, isRefreshing, refresh } =
    useRelaySnapshot(host.id);
  const items = snapshot?.needsYou ?? [];
  const botsByProfile = buildBotsByProfileMap(snapshot?.bots);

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
        <View style={styles.titleRow}>
          <Text style={[styles.title, { color: theme.colors.foreground }]}>
            Needs You
          </Text>
          <View
            style={[
              styles.countBadge,
              {
                backgroundColor:
                  items.length > 0
                    ? theme.colors.statusWarning
                    : theme.colors.surface2,
              },
            ]}
          >
            <Text
              style={[
                styles.countBadgeText,
                {
                  color:
                    items.length > 0
                      ? theme.colors.accentForeground
                      : theme.colors.foregroundMuted,
                },
              ]}
            >
              {items.length} waiting
            </Text>
          </View>
        </View>

        <View style={styles.headerActions}>
          <ConnectionPill status={snapshot?.connection} theme={theme} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refresh"
            disabled={isRefreshing}
            onPress={() => void refresh()}
            style={[
              styles.refreshButton,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
                opacity: isRefreshing ? 0.5 : 1,
              },
            ]}
          >
            <Text style={[styles.refreshButtonText, { color: theme.colors.foreground }]}>
              {isRefreshing ? "Refreshing..." : "Refresh"}
            </Text>
          </Pressable>
        </View>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { padding: layout.compact ? 12 : 20 },
        ]}
      >
        {error ? (
          <ErrorBanner
            message={error}
            theme={theme}
            onRetry={() => void refresh()}
          />
        ) : null}

        {isLoading && !snapshot ? (
          <View style={styles.emptyBox}>
            <Text style={[styles.emptyTitle, { color: theme.colors.foreground }]}>
              Loading pending items...
            </Text>
          </View>
        ) : items.length === 0 ? (
          <View
            style={[
              styles.emptyCard,
              {
                backgroundColor: theme.colors.surface1,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Text style={[styles.emptyTitle, { color: theme.colors.foreground }]}>
              All clear
            </Text>
            <Text style={[styles.emptyBody, { color: theme.colors.foregroundMuted }]}>
              No Paseo permissions, questions, plans, Hermes prompts, room approvals, or @user escalations are waiting.
            </Text>
          </View>
        ) : (
          items.map((item) => (
            <DecisionCard
              key={item.id}
              item={item}
              botsByProfile={botsByProfile}
              theme={theme}
              openScreen={openScreen}
              compact={layout.compact}
              showNavigation
            />
          ))
        )}
      </ScrollView>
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
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  title: {
    fontSize: 17,
    fontWeight: "600",
  },
  countBadge: {
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  countBadgeText: {
    fontSize: 12,
    fontWeight: "600",
  },
  headerActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  refreshButton: {
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  refreshButtonText: {
    fontSize: 12,
    fontWeight: "600",
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    gap: 12,
  },
  emptyBox: {
    paddingVertical: 32,
    alignItems: "center",
  },
  emptyCard: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 20,
    gap: 6,
    alignItems: "center",
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: "600",
  },
  emptyBody: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
});
