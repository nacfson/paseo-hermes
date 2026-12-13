import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  type TextInputKeyPressEvent,
  View,
} from "react-native";
import type { BotEntry, ConnectionStatus } from "../../shared/types.js";
import { describeConnectionStatus } from "../models/screen-view-models.js";
import { BotAvatar } from "./BotAvatar.js";

interface DesktopKeyEventFields {
  readonly key?: string;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly isComposing?: boolean;
}

/** Returns true when a desktop/web key press is an unmodified Enter that should submit the draft. */
export function shouldSubmitComposerKeyPress(
  event: TextInputKeyPressEvent,
  platformOs: string = Platform.OS,
): boolean {
  if (platformOs === "ios" || platformOs === "android") {
    return false;
  }
  const fields: DesktopKeyEventFields = event.nativeEvent;
  if (fields.key !== "Enter") {
    return false;
  }
  return (
    fields.shiftKey !== true &&
    fields.altKey !== true &&
    fields.isComposing !== true
  );
}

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

/** Header button toggling the collapsible in-screen Chat Sessions / Group Rooms rail. */
export function SidebarToggleButton({
  open,
  onToggle,
  theme,
}: {
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly theme: PluginTheme;
}) {
  const label = open ? "Hide sessions sidebar" : "Show sessions sidebar";

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }}
      onPress={onToggle}
      style={[
        styles.iconToggleButton,
        {
          backgroundColor: open ? theme.colors.surface2 : theme.colors.surface0,
          borderColor: theme.colors.border,
        },
      ]}
    >
      <Icon
        name={open ? "PanelLeftClose" : "PanelLeft"}
        size={16}
        color={theme.colors.foreground}
      />
    </Pressable>
  );
}

/** Header button toggling the right-hand Paseo Relay Workers drawer with pending warning highlight. */
export function WorkersToggleButton({
  open,
  workerCount,
  pendingCount,
  onToggle,
  theme,
}: {
  readonly open: boolean;
  readonly workerCount: number;
  readonly pendingCount: number;
  readonly onToggle: () => void;
  readonly theme: PluginTheme;
}) {
  const highlightPending = pendingCount > 0 && !open;
  const label =
    pendingCount > 0
      ? `Workers (${pendingCount} waiting)`
      : workerCount > 0
        ? `Workers (${workerCount})`
        : "Workers";
  const foregroundColor = highlightPending
    ? theme.colors.accentForeground
    : theme.colors.foreground;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open }}
      onPress={onToggle}
      style={[
        styles.workersButton,
        {
          backgroundColor: highlightPending
            ? theme.colors.statusWarning
            : open
              ? theme.colors.surface2
              : theme.colors.surface0,
          borderColor: highlightPending
            ? theme.colors.statusWarning
            : open
              ? theme.colors.accent
              : theme.colors.border,
        },
      ]}
    >
      <Icon name="PanelRight" size={15} color={foregroundColor} />
      <Text style={[styles.workersButtonText, { color: foregroundColor }]}>
        Workers
      </Text>
      {pendingCount > 0 || workerCount > 0 ? (
        <View
          style={[
            styles.workersCountBadge,
            {
              backgroundColor: highlightPending
                ? theme.colors.surface0
                : theme.colors.surface2,
            },
          ]}
        >
          <Text
            style={[
              styles.workersCountText,
              {
                color: highlightPending
                  ? theme.colors.statusWarning
                  : theme.colors.foregroundMuted,
              },
            ]}
          >
            {pendingCount > 0 ? `${pendingCount}!` : workerCount}
          </Text>
        </View>
      ) : null}
    </Pressable>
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
  botsByProfile,
  onInsert,
  disabled,
  theme,
}: {
  readonly handles: readonly string[];
  readonly botsByProfile?: ReadonlyMap<string, BotEntry>;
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
      {handles.map((handle) => {
        const bot = botsByProfile?.get(handle);
        return (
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
            {bot ? (
              <BotAvatar
                profile={bot.profile}
                title={bot.title}
                avatarDataUrl={bot.avatarDataUrl}
                size={14}
                theme={theme}
              />
            ) : null}
            <Text style={[styles.mentionChipText, { color: theme.colors.accent }]}>
              @{handle}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** Floating rounded pill chat composer with `@mention` chips, Enter-to-send, and circular send action. */
export function ChatComposer({
  handles,
  botsByProfile,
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
  readonly botsByProfile?: ReadonlyMap<string, BotEntry>;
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

  function handleKeyPress(event: TextInputKeyPressEvent) {
    if (!shouldSubmitComposerKeyPress(event, Platform.OS)) {
      return;
    }
    if (typeof event.preventDefault === "function") {
      event.preventDefault();
    }
    if (!sendDisabled) {
      onSend();
    }
  }

  return (
    <View
      style={[
        styles.composerOuter,
        {
          backgroundColor: theme.colors.surface0,
          paddingHorizontal: compact ? 10 : 16,
          paddingBottom: compact ? 10 : 14,
        },
      ]}
    >
      <View
        style={[
          styles.composerPill,
          {
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.border,
          },
        ]}
      >
        {errorText ? (
          <Text style={[styles.composerErrorText, { color: theme.colors.statusDanger }]}>
            {errorText}
          </Text>
        ) : null}

        <TextInput
          multiline
          value={draft}
          onChangeText={onChangeDraft}
          onKeyPress={handleKeyPress}
          placeholder={placeholder}
          placeholderTextColor={theme.colors.foregroundMuted}
          editable={!disabled && !sending}
          style={[
            styles.textInput,
            {
              color: theme.colors.foreground,
            },
          ]}
        />

        <View style={styles.composerToolbar}>
          <View style={styles.mentionToolbarSlot}>
            <MentionChipBar
              handles={handles}
              botsByProfile={botsByProfile}
              onInsert={onInsertMention}
              disabled={disabled || sending}
              theme={theme}
            />
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={sending ? "Sending" : "Send"}
            disabled={sendDisabled}
            onPress={onSend}
            style={[
              styles.sendCircleButton,
              {
                backgroundColor: sendDisabled
                  ? theme.colors.surface2
                  : theme.colors.accent,
                opacity: sending ? 0.65 : 1,
              },
            ]}
          >
            <Icon
              name="ArrowUp"
              size={16}
              color={
                sendDisabled
                  ? theme.colors.foregroundMuted
                  : theme.colors.accentForeground
              }
            />
          </Pressable>
        </View>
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
  iconToggleButton: {
    width: 32,
    height: 32,
    borderWidth: 1,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  workersButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  workersButtonText: {
    fontSize: 12,
    fontWeight: "600",
  },
  workersCountBadge: {
    borderRadius: 999,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  workersCountText: {
    fontSize: 10,
    fontWeight: "700",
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
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  mentionChipText: {
    fontSize: 12,
    fontWeight: "600",
  },
  composerOuter: {
    paddingTop: 6,
    alignItems: "center",
  },
  composerPill: {
    width: "100%",
    maxWidth: 780,
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 8,
  },
  composerErrorText: {
    fontSize: 12,
    lineHeight: 16,
  },
  textInput: {
    minHeight: 34,
    maxHeight: 140,
    paddingHorizontal: 2,
    paddingVertical: 2,
    fontSize: 14,
    lineHeight: 20,
  },
  composerToolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  mentionToolbarSlot: {
    flex: 1,
    minWidth: 0,
  },
  sendCircleButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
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
