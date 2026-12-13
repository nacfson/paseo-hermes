import type { PluginTheme } from "@getpaseo/plugin";
import { Icon, type PluginIconProps } from "@getpaseo/plugin/client/ui";
import { type ComponentType, useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import type { BotEntry } from "../../shared/types.js";

export type AvatarStatusTone = "online" | "running" | "waiting" | "offline";

export interface BotAvatarProps {
  readonly profile: string;
  readonly title?: string | null;
  readonly avatarDataUrl?: string | null;
  readonly size: number;
  readonly statusTone?: AvatarStatusTone;
  readonly statusBorderColor?: string;
  readonly theme: PluginTheme;
}

export interface GroupAvatarStackProps {
  readonly members: readonly string[];
  readonly botsByProfile: ReadonlyMap<string, BotEntry>;
  readonly size: number;
  readonly stackBorderColor?: string;
  readonly theme: PluginTheme;
}

export interface BotIconInput {
  readonly profile: string;
  readonly title: string;
  readonly avatarDataUrl: string | null | undefined;
  readonly surfaceColor: string;
  readonly borderColor: string;
  readonly foregroundColor: string;
  readonly accentColor: string;
}

export interface GroupIconInput {
  readonly members: readonly string[];
  readonly botsByProfile: ReadonlyMap<string, BotEntry>;
  readonly surfaceColor: string;
  readonly borderColor: string;
  readonly foregroundColor: string;
  readonly accentColor: string;
}

interface AvatarCircleProps {
  readonly profile: string;
  readonly title?: string | null;
  readonly avatarDataUrl?: string | null;
  readonly size: number;
  readonly surfaceColor: string;
  readonly borderColor: string;
  readonly textColor: string;
  readonly statusColor?: string;
  readonly statusBorderColor?: string;
}

interface ResolvedMemberCircle {
  readonly profile: string;
  readonly title: string;
  readonly avatarDataUrl: string | null;
  readonly borderColor: string;
  readonly textColor: string;
}

const MAX_ICON_CACHE = 128;
const iconCache = new Map<string, ComponentType<PluginIconProps>>();

function findFirstAlphanumeric(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  const match = value.match(/[\p{L}\p{N}]/u);
  return match ? match[0].toUpperCase() : null;
}

function resolveDisplayLabel(
  title: string | null | undefined,
  profile: string | null | undefined,
): string {
  return title?.trim() || profile?.trim() || "Bot";
}

/** Returns the uppercase first alphanumeric character from `title` or `profile`, falling back to `"B"`. */
export function getAvatarInitial(
  title: string | null | undefined,
  profile: string | null | undefined,
): string {
  return findFirstAlphanumeric(title) ?? findFirstAlphanumeric(profile) ?? "B";
}

/** Indexes bot entries by `profile` for avatar lookups across cards, groups, and badges. */
export function buildBotsByProfileMap(
  bots: readonly BotEntry[] | undefined,
): ReadonlyMap<string, BotEntry> {
  const map = new Map<string, BotEntry>();
  if (!bots) {
    return map;
  }
  for (const bot of bots) {
    map.set(bot.profile, bot);
  }
  return map;
}

function normalizeAvatarUri(avatarDataUrl: string | null | undefined): string | null {
  if (typeof avatarDataUrl !== "string") {
    return null;
  }
  const trimmed = avatarDataUrl.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeGroupMembers(members: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of members) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    normalized.push(trimmed);
  }
  return normalized;
}

function hashAvatarSeed(seed: string): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function pickThemeTintColor(
  profile: string,
  title: string | null | undefined,
  theme: PluginTheme,
): string {
  const palette: readonly [string, ...string[]] = [
    theme.colors.accent,
    theme.colors.statusSuccess,
    theme.colors.statusWarning,
    theme.colors.statusDanger,
  ];
  const seed = profile.trim() || title?.trim() || "bot";
  return palette[hashAvatarSeed(seed) % palette.length] ?? theme.colors.accent;
}

function resolveStatusDotColor(tone: AvatarStatusTone, theme: PluginTheme): string {
  switch (tone) {
    case "online":
      return theme.colors.statusSuccess;
    case "running":
      return theme.colors.accent;
    case "waiting":
      return theme.colors.statusWarning;
    case "offline":
      return theme.colors.foregroundMuted;
    default: {
      const _exhaustive: never = tone;
      return _exhaustive;
    }
  }
}

function getOrCreateCachedIcon(
  key: string,
  factory: () => ComponentType<PluginIconProps>,
): ComponentType<PluginIconProps> {
  const existing = iconCache.get(key);
  if (existing) {
    iconCache.delete(key);
    iconCache.set(key, existing);
    return existing;
  }

  const created = factory();
  if (iconCache.size >= MAX_ICON_CACHE) {
    const oldestKey = iconCache.keys().next().value;
    if (oldestKey !== undefined) {
      iconCache.delete(oldestKey);
    }
  }
  iconCache.set(key, created);
  return created;
}

function AvatarCircle({
  profile,
  title,
  avatarDataUrl,
  size,
  surfaceColor,
  borderColor,
  textColor,
  statusColor,
  statusBorderColor,
}: AvatarCircleProps) {
  const normalizedUri = normalizeAvatarUri(avatarDataUrl);
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const showImage = normalizedUri !== null && failedUri !== normalizedUri;

  const displayLabel = resolveDisplayLabel(title, profile);
  const initial = getAvatarInitial(title, profile);
  const fontSize = Math.max(8, Math.round(size * 0.46));
  const dotSize = Math.max(6, Math.round(size * 0.3));

  return (
    <View style={[styles.avatarWrap, { width: size, height: size }]}>
      {showImage ? (
        <Image
          source={{ uri: normalizedUri }}
          resizeMode="cover"
          accessibilityLabel={`${displayLabel} avatar`}
          onError={() => setFailedUri(normalizedUri)}
          style={{
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: surfaceColor,
          }}
        />
      ) : (
        <View
          accessibilityLabel={`${displayLabel} avatar`}
          style={[
            styles.fallbackCircle,
            {
              width: size,
              height: size,
              borderRadius: size / 2,
              backgroundColor: surfaceColor,
              borderColor,
            },
          ]}
        >
          <Text
            style={[
              styles.initialText,
              {
                color: textColor,
                fontSize,
              },
            ]}
            numberOfLines={1}
          >
            {initial}
          </Text>
        </View>
      )}
      {statusColor ? (
        <View
          style={[
            styles.statusDot,
            {
              width: dotSize,
              height: dotSize,
              borderRadius: dotSize / 2,
              backgroundColor: statusColor,
              borderColor: statusBorderColor ?? surfaceColor,
            },
          ]}
        />
      ) : null}
    </View>
  );
}

function GroupAvatarStackVisual({
  first,
  second,
  size,
  surfaceColor,
  stackBorderColor,
}: {
  readonly first: ResolvedMemberCircle;
  readonly second: ResolvedMemberCircle;
  readonly size: number;
  readonly surfaceColor: string;
  readonly stackBorderColor: string;
}) {
  const circleSize = Math.max(10, Math.round(size * 0.68));
  const frontRingSize = circleSize + 2;

  return (
    <View style={[styles.stackContainer, { width: size, height: size }]}>
      <View style={styles.stackBack}>
        <AvatarCircle
          profile={first.profile}
          title={first.title}
          avatarDataUrl={first.avatarDataUrl}
          size={circleSize}
          surfaceColor={surfaceColor}
          borderColor={first.borderColor}
          textColor={first.textColor}
        />
      </View>
      <View
        style={[
          styles.stackFront,
          {
            width: frontRingSize,
            height: frontRingSize,
            borderRadius: frontRingSize / 2,
            backgroundColor: stackBorderColor,
          },
        ]}
      >
        <AvatarCircle
          profile={second.profile}
          title={second.title}
          avatarDataUrl={second.avatarDataUrl}
          size={circleSize}
          surfaceColor={surfaceColor}
          borderColor={second.borderColor}
          textColor={second.textColor}
        />
      </View>
    </View>
  );
}

/** Circular Hermes bot avatar displaying the synced profile image with deterministic initial fallback. */
export function BotAvatar({
  profile,
  title,
  avatarDataUrl,
  size,
  statusTone,
  statusBorderColor,
  theme,
}: BotAvatarProps) {
  const tintColor = pickThemeTintColor(profile, title, theme);
  const statusColor = statusTone
    ? resolveStatusDotColor(statusTone, theme)
    : undefined;

  return (
    <AvatarCircle
      profile={profile}
      title={title}
      avatarDataUrl={avatarDataUrl}
      size={size}
      surfaceColor={theme.colors.surface2}
      borderColor={tintColor}
      textColor={tintColor}
      statusColor={statusColor}
      statusBorderColor={statusBorderColor ?? theme.colors.surface0}
    />
  );
}

function resolveMemberDisplay(
  profile: string,
  botsByProfile: ReadonlyMap<string, BotEntry>,
): {
  readonly profile: string;
  readonly title: string;
  readonly avatarDataUrl: string | null;
} {
  const bot = botsByProfile.get(profile);
  return {
    profile,
    title: bot?.title?.trim() || profile,
    avatarDataUrl: normalizeAvatarUri(bot?.avatarDataUrl),
  };
}

/** Overlapping two-avatar stack for group rooms with 2+ members, falling back for 1 or 0 members. */
export function GroupAvatarStack({
  members,
  botsByProfile,
  size,
  stackBorderColor,
  theme,
}: GroupAvatarStackProps) {
  const uniqueMembers = normalizeGroupMembers(members);
  const ringColor = stackBorderColor ?? theme.colors.surface0;

  if (uniqueMembers.length === 0) {
    return (
      <View
        style={[
          styles.emptyGroupCircle,
          {
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: theme.colors.surface2,
            borderColor: stackBorderColor ?? theme.colors.border,
          },
        ]}
      >
        <Icon
          name="Users"
          size={Math.max(10, Math.round(size * 0.56))}
          color={theme.colors.foregroundMuted}
        />
      </View>
    );
  }

  if (uniqueMembers.length === 1) {
    const sole = resolveMemberDisplay(uniqueMembers[0], botsByProfile);
    return (
      <BotAvatar
        profile={sole.profile}
        title={sole.title}
        avatarDataUrl={sole.avatarDataUrl}
        size={size}
        statusBorderColor={ringColor}
        theme={theme}
      />
    );
  }

  const first = resolveMemberDisplay(uniqueMembers[0], botsByProfile);
  const second = resolveMemberDisplay(uniqueMembers[1], botsByProfile);
  const firstTint = pickThemeTintColor(first.profile, first.title, theme);
  const secondTint = pickThemeTintColor(second.profile, second.title, theme);

  return (
    <GroupAvatarStackVisual
      first={{
        ...first,
        borderColor: firstTint,
        textColor: firstTint,
      }}
      second={{
        ...second,
        borderColor: secondTint,
        textColor: secondTint,
      }}
      size={size}
      surfaceColor={theme.colors.surface2}
      stackBorderColor={ringColor}
    />
  );
}

/** Returns a referentially stable `PluginIcon` component for identical bot avatar and color inputs. */
export function getBotIconComponent(
  input: BotIconInput,
): ComponentType<PluginIconProps> {
  const normalizedUri = normalizeAvatarUri(input.avatarDataUrl);
  const displayLabel = resolveDisplayLabel(input.title, input.profile);
  const cacheKey = JSON.stringify([
    "bot",
    input.profile,
    displayLabel,
    normalizedUri ?? "",
    input.surfaceColor,
    input.borderColor,
    input.foregroundColor,
    input.accentColor,
  ]);

  return getOrCreateCachedIcon(cacheKey, () => {
    const profile = input.profile;
    const title = input.title;
    const surfaceColor = input.surfaceColor;
    const borderColor = input.borderColor;
    const accentColor = input.accentColor;

    return function MemoizedBotIcon({ size }: PluginIconProps) {
      return (
        <AvatarCircle
          profile={profile}
          title={title}
          avatarDataUrl={normalizedUri}
          size={size}
          surfaceColor={surfaceColor}
          borderColor={borderColor}
          textColor={accentColor}
        />
      );
    };
  });
}

/** Returns a referentially stable `PluginIcon` component for a group's leading member avatar pair. */
export function getGroupIconComponent(
  input: GroupIconInput,
): ComponentType<PluginIconProps> {
  const pair = normalizeGroupMembers(input.members).slice(0, 2);

  if (pair.length === 0) {
    const emptyKey = JSON.stringify([
      "group:0",
      input.surfaceColor,
      input.borderColor,
      input.foregroundColor,
      input.accentColor,
    ]);
    return getOrCreateCachedIcon(emptyKey, () => {
      const fallbackColor = input.foregroundColor;
      return function MemoizedEmptyGroupIcon({ size, color }: PluginIconProps) {
        return (
          <Icon
            name="Users"
            size={size}
            color={color || fallbackColor}
          />
        );
      };
    });
  }

  if (pair.length === 1) {
    const sole = resolveMemberDisplay(pair[0], input.botsByProfile);
    return getBotIconComponent({
      profile: sole.profile,
      title: sole.title,
      avatarDataUrl: sole.avatarDataUrl,
      surfaceColor: input.surfaceColor,
      borderColor: input.borderColor,
      foregroundColor: input.foregroundColor,
      accentColor: input.accentColor,
    });
  }

  const first = resolveMemberDisplay(pair[0], input.botsByProfile);
  const second = resolveMemberDisplay(pair[1], input.botsByProfile);
  const firstDisplayLabel = resolveDisplayLabel(first.title, first.profile);
  const secondDisplayLabel = resolveDisplayLabel(second.title, second.profile);

  const pairKey = JSON.stringify([
    "group:2",
    first.profile,
    firstDisplayLabel,
    first.avatarDataUrl ?? "",
    second.profile,
    secondDisplayLabel,
    second.avatarDataUrl ?? "",
    input.surfaceColor,
    input.borderColor,
    input.foregroundColor,
    input.accentColor,
  ]);

  return getOrCreateCachedIcon(pairKey, () => {
    const firstCircle: ResolvedMemberCircle = {
      ...first,
      borderColor: input.borderColor,
      textColor: input.accentColor,
    };
    const secondCircle: ResolvedMemberCircle = {
      ...second,
      borderColor: input.borderColor,
      textColor: input.foregroundColor,
    };
    const surfaceColor = input.surfaceColor;

    return function MemoizedGroupIcon({ size }: PluginIconProps) {
      return (
        <GroupAvatarStackVisual
          first={firstCircle}
          second={secondCircle}
          size={size}
          surfaceColor={surfaceColor}
          stackBorderColor={surfaceColor}
        />
      );
    };
  });
}

export function clearAvatarIconCacheForTests(): void {
  iconCache.clear();
}

export function getAvatarIconCacheSizeForTests(): number {
  return iconCache.size;
}

const styles = StyleSheet.create({
  avatarWrap: {
    position: "relative",
    alignItems: "center",
    justifyContent: "center",
  },
  fallbackCircle: {
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  initialText: {
    fontWeight: "700",
    textAlign: "center",
  },
  statusDot: {
    position: "absolute",
    right: -1,
    bottom: -1,
    borderWidth: 1.5,
  },
  emptyGroupCircle: {
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  stackContainer: {
    position: "relative",
  },
  stackBack: {
    position: "absolute",
    top: 0,
    left: 0,
    zIndex: 1,
  },
  stackFront: {
    position: "absolute",
    right: 0,
    bottom: 0,
    zIndex: 2,
    alignItems: "center",
    justifyContent: "center",
  },
});
