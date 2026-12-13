import type { PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useRelaySnapshot } from "../hooks/useRelayState.js";
import {
  resolveWorkspaceOwnerBadge,
  type WorkspaceOwnerBadge,
} from "../models/relay-view-models.js";

/** Workspace sidebar badge showing the owning Hermes bot and attention warning state. */
export function HermesWorkspaceBadge({
  host,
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

  return (
    <WorkspaceRowBadge
      icon="Bot"
      label={badge.label}
      tone={badge.tone}
      accessibilityLabel={`Owner bot ${badge.label}`}
    />
  );
}

export { resolveWorkspaceOwnerBadge, type WorkspaceOwnerBadge };
