import type { PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useRelaySnapshot } from "../hooks/useRelayState.js";
import {
  resolveWorkspaceOwnerBadge,
  type WorkspaceOwnerBadge,
} from "../models/relay-view-models.js";
import { getBotIconComponent } from "./BotAvatar.js";

/** Workspace sidebar badge showing the owning Hermes bot and attention warning state. */
export function HermesWorkspaceBadge({
  host,
  theme,
  workspaceId,
}: PluginWorkspaceRowBadgeItemProps) {
  const { snapshot } = useRelaySnapshot(host.id);
  if (!snapshot) {
    return null;
  }

  const badge = resolveWorkspaceOwnerBadge(snapshot, workspaceId);
  if (!badge) {
    return null;
  }

  const ownerBot = snapshot.bots.find((bot) => bot.profile === badge.label);
  const icon = badge.ownerAvatarDataUrl
    ? getBotIconComponent({
        profile: badge.label,
        title: ownerBot?.title ?? badge.label,
        avatarDataUrl: badge.ownerAvatarDataUrl,
        surfaceColor: theme.colors.surface2,
        borderColor: theme.colors.border,
        foregroundColor: theme.colors.foreground,
        accentColor: theme.colors.accent,
      })
    : "Bot";

  return (
    <WorkspaceRowBadge
      icon={icon}
      label={badge.label}
      tone={badge.tone}
      accessibilityLabel={`Owner bot ${badge.label}`}
    />
  );
}

export { resolveWorkspaceOwnerBadge, type WorkspaceOwnerBadge };
