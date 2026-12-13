import type { PluginCleanup } from "@getpaseo/plugin";
import type {
  PluginClientContext,
  PluginScreenParams,
} from "@getpaseo/plugin/client";
import { HermesSidebarRows } from "./client/components/SidebarRows.js";
import { HermesWorkspaceBadge } from "./client/components/WorkspaceBadge.js";
import { BotChatScreen } from "./client/screens/BotChatScreen.js";
import { GroupChatScreen } from "./client/screens/GroupChatScreen.js";
import { NeedsYouScreen } from "./client/screens/NeedsYouScreen.js";
import { SettingsScreen } from "./client/screens/SettingsScreen.js";

function botScreenTitle(params: PluginScreenParams): string {
  const profile = params.profile?.trim();
  return profile ? `@${profile}` : "Bot Chat";
}

function groupScreenTitle(params: PluginScreenParams): string {
  const roomName = params.roomName?.trim().replace(/^#+/, "");
  if (roomName) {
    return `#${roomName}`;
  }
  const roomId = params.roomId?.trim();
  return roomId ? `#${roomId}` : "Group Chat";
}

/** Paseo plugin client entry point registering sidebar rows, screens, workspace badges, and settings. */
export default function contribute(client: PluginClientContext): PluginCleanup {
  const disposers: PluginCleanup[] = [
    client.addSidebarHeaderItem({
      id: "hermes-bots",
      title: "Hermes Bots",
      Component: HermesSidebarRows,
    }),
    client.addScreen({
      id: "bot-chat",
      title: botScreenTitle,
      Component: BotChatScreen,
    }),
    client.addScreen({
      id: "group-chat",
      title: groupScreenTitle,
      Component: GroupChatScreen,
    }),
    client.addScreen({
      id: "needs-you",
      title: "Needs You",
      Component: NeedsYouScreen,
    }),
    client.addWorkspaceRowBadgeItem({
      id: "hermes-owner",
      title: "Hermes Owner",
      icon: "Bot",
      Component: HermesWorkspaceBadge,
    }),
    client.addSettingsScreen({
      id: "hermes-settings",
      title: "Hermes Relay",
      icon: "Bot",
      Component: SettingsScreen,
    }),
  ];

  let cleanedUp = false;
  return () => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;

    const pending: Promise<void>[] = [];
    for (let i = disposers.length - 1; i >= 0; i -= 1) {
      const result = disposers[i]?.();
      if (result instanceof Promise) {
        pending.push(result);
      }
    }
    if (pending.length > 0) {
      return Promise.all(pending).then(() => undefined);
    }
  };
}
