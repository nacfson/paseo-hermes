import type { PluginTheme } from "@getpaseo/plugin";
import { ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { ConnectionStatus } from "../../shared/types.js";
import { describeConnectionStatus } from "../models/screen-view-models.js";

function toneColor(
  tone: "success" | "warning" | "danger" | "muted",
  theme: PluginTheme,
): string {
  switch (tone) {
    case "success":
      return theme.colors.statusSuccess;
    case "warning":
      return theme.colors.statusWarning;
    case "danger":
      return theme.colors.statusDanger;
    case "muted":
      return theme.colors.foregroundMuted;
    default: {
      const _exhaustive: never = tone;
      return _exhaustive;
    }
  }
}

/** Compact live connection pill rendering Hermes gateway status. */
export function ConnectionPill({
  status,
  hostLabel,
  theme,
}: {
  readonly status: ConnectionStatus | undefined;
  readonly hostLabel?: string;
  readonly theme: PluginTheme;
}) {
  const info = describeConnectionStatus(status);
  const color = toneColor(info.tone, theme);

  return (
    <View
      style={[
        styles.pill,
        {
          backgroundColor: theme.colors.surface2,
          borderColor: info.tone === "danger" ? color : theme.colors.border,
        },
      ]}
    >
      <View style={[styles.dot, { backgroundColor: color }]} />
      <Text style={[styles.pillText, { color: theme.colors.foreground }]} numberOfLines={1}>
        {hostLabel ? `${hostLabel} · ${info.label}` : info.label}
      </Text>
    </View>
  );
}

/** Header toggle button for docking or expanding the Paseo Relay pane. */
export function RelayToggleButton({
  relayVisible,
  pendingCount,
  onToggle,
  theme,
}: {
  readonly relayVisible: boolean;
  readonly pendingCount: number;
  readonly onToggle: () => void;
  readonly theme: PluginTheme;
}) {
  const baseLabel = relayVisible ? "Hide Relay" : "Show Relay";
  const label = pendingCount > 0 ? `${baseLabel} (${pendingCount})` : baseLabel;
  const highlightPending = pendingCount > 0 && !relayVisible;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onToggle}
      style={[
        styles.toggleButton,
        {
          backgroundColor: highlightPending
            ? theme.colors.statusWarning
            : theme.colors.surface2,
          borderColor: highlightPending
            ? theme.colors.statusWarning
            : theme.colors.border,
        },
      ]}
    >
      <Text
        style={[
          styles.toggleButtonText,
          {
            color: highlightPending
              ? theme.colors.accentForeground
              : theme.colors.foreground,
          },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** Inline error banner with an optional retry button. */
export function ErrorBanner({
  message,
  theme,
  onRetry,
  retryLabel = "Retry",
}: {
  readonly message: string;
  readonly theme: PluginTheme;
  readonly onRetry?: () => void;
  readonly retryLabel?: string;
}) {
  return (
    <View
      style={[
        styles.errorBanner,
        {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.statusDanger,
        },
      ]}
    >
      <Text style={[styles.errorBannerText, { color: theme.colors.statusDanger }]}>
        {message}
      </Text>
      {onRetry ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={retryLabel}
          onPress={onRetry}
          style={[
            styles.retryButton,
            {
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.border,
            },
          ]}
        >
          <Text style={[styles.retryButtonText, { color: theme.colors.foreground }]}>
            {retryLabel}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Horizontal `@mention` chip strip that inserts handles into a chat composer. */
export function MentionChipBar({
  handles,
  onInsert,
  disabled,
  theme,
}: {
  readonly handles: readonly string[];
  readonly onInsert: (handle: string) => void;
  readonly disabled?: boolean;
  readonly theme: PluginTheme;
}) {
  if (handles.length === 0) {
    return null;
  }

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.mentionScroll}
      contentContainerStyle={styles.mentionRow}
    >
      {handles.map((handle) => (
        <Pressable
          key={handle}
          accessibilityRole="button"
          accessibilityLabel={`Mention @${handle}`}
          disabled={disabled}
          onPress={() => onInsert(handle)}
          style={[
            styles.mentionChip,
            {
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.border,
              opacity: disabled ? 0.5 : 1,
            },
          ]}
        >
          <Text style={[styles.mentionChipText, { color: theme.colors.accent }]}>
            @{handle}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

/** Shared chat composer with `@mention` chips, multiline input, and send button. */
export function ChatComposer({
  handles,
  draft,
  onChangeDraft,
  onInsertMention,
  onSend,
  placeholder,
  disabled,
  sending,
  errorText,
  compact,
  theme,
}: {
  readonly handles: readonly string[];
  readonly draft: string;
  readonly onChangeDraft: (text: string) => void;
  readonly onInsertMention: (handle: string) => void;
  readonly onSend: () => void;
  readonly placeholder: string;
  readonly disabled: boolean;
  readonly sending: boolean;
  readonly errorText: string | null;
  readonly compact: boolean;
  readonly theme: PluginTheme;
}) {
  const sendDisabled = disabled || sending || draft.trim().length === 0;

  return (
    <View
      style={[
        styles.composerBox,
        {
          backgroundColor: theme.colors.surface1,
          borderTopColor: theme.colors.border,
          paddingHorizontal: compact ? 12 : 16,
        },
      ]}
    >
      <MentionChipBar
        handles={handles}
        onInsert={onInsertMention}
        disabled={disabled || sending}
        theme={theme}
      />

      {errorText ? (
        <Text style={[styles.composerErrorText, { color: theme.colors.statusDanger }]}>
          {errorText}
        </Text>
      ) : null}

      <View style={styles.composerInputRow}>
        <TextInput
          multiline
          value={draft}
          onChangeText={onChangeDraft}
          placeholder={placeholder}
          placeholderTextColor={theme.colors.foregroundMuted}
          editable={!disabled && !sending}
          style={[
            styles.textInput,
            {
              color: theme.colors.foreground,
              backgroundColor: theme.colors.surface0,
              borderColor: theme.colors.border,
            },
          ]}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Send"
          disabled={sendDisabled}
          onPress={onSend}
          style={[
            styles.sendButton,
            {
              backgroundColor: theme.colors.accent,
              opacity: sendDisabled ? 0.5 : 1,
            },
          ]}
        >
          <Text style={[styles.sendButtonText, { color: theme.colors.accentForeground }]}>
            {sending ? "Sending..." : "Send"}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

/** Updates `pinnedRef` when user scrolls while ignoring zero-sized hidden layout events. */
export function updatePinnedScrollState(
  event: NativeSyntheticEvent<NativeScrollEvent>,
  pinnedRef: { current: boolean },
): void {
  const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
  if (layoutMeasurement.height <= 0 || contentSize.height <= 0) {
    return;
  }
  pinnedRef.current =
    contentOffset.y + layoutMeasurement.height >= contentSize.height - 48;
}

/** Responsive split container keeping chat mounted across compact Relay drawer toggles. */
export function RelaySplitLayout({
  compact,
  relayVisible,
  relayPane,
  children,
}: {
  readonly compact: boolean;
  readonly relayVisible: boolean;
  readonly relayPane: ReactNode;
  readonly children: ReactNode;
}) {
  const compactDrawerOpen = compact && relayVisible;

  return (
    <View style={styles.bodySplit}>
      <View
        style={[styles.chatColumn, compactDrawerOpen ? styles.hidden : null]}
        accessibilityElementsHidden={compactDrawerOpen}
        importantForAccessibility={compactDrawerOpen ? "no-hide-descendants" : "auto"}
        aria-hidden={compactDrawerOpen}
      >
        {children}
      </View>
      {relayVisible ? (
        <View
          style={compact ? styles.compactRelayWrapper : styles.wideRelayColumn}
        >
          {relayPane}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 4,
    maxWidth: 220,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  pillText: {
    fontSize: 12,
    fontWeight: "500",
  },
  toggleButton: {
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  toggleButtonText: {
    fontSize: 12,
    fontWeight: "600",
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  errorBannerText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  retryButton: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  retryButtonText: {
    fontSize: 12,
    fontWeight: "600",
  },
  mentionScroll: {
    flexGrow: 0,
  },
  mentionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 2,
  },
  mentionChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  mentionChipText: {
    fontSize: 12,
    fontWeight: "600",
  },
  composerBox: {
    borderTopWidth: 1,
    paddingVertical: 10,
    gap: 8,
  },
  composerErrorText: {
    fontSize: 12,
    lineHeight: 16,
  },
  composerInputRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
  },
  textInput: {
    flex: 1,
    minHeight: 40,
    maxHeight: 120,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
    lineHeight: 18,
  },
  sendButton: {
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    justifyContent: "center",
    alignItems: "center",
  },
  sendButtonText: {
    fontSize: 13,
    fontWeight: "600",
  },
  compactRelayWrapper: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  hidden: {
    display: "none",
  },
  bodySplit: {
    flex: 1,
    flexDirection: "row",
    minHeight: 0,
  },
  chatColumn: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  wideRelayColumn: {
    width: 380,
    minWidth: 300,
    maxWidth: "42%",
    minHeight: 0,
  },
});
