import type { PluginClientContext } from "@getpaseo/plugin/client";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../shared/contracts.js";
import type { BotEntry, GroupRoomSummary, RelaySnapshot } from "../../shared/types.js";

vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  Pressable: () => null,
  StyleSheet: {
    create: <T extends Record<string, unknown>>(styles: T): T => styles,
  },
  Text: () => null,
  View: () => null,
}));

vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: () => async () => ({}),
  useSettings: () => ({
    status: "loading",
    saving: false,
    saveError: null,
    save: async () => false,
    reset: async () => false,
    reload: async () => undefined,
  }),
  useSubscription: () => ({ status: "connecting" }),
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  AgentChat: () => null,
  Markdown: () => null,
  ScrollView: () => null,
  SettingsAction: () => null,
  SettingsCard: () => null,
  SettingsInput: () => null,
  SettingsSection: () => null,
  SettingsSelect: () => null,
  SettingsSwitch: () => null,
  SidebarRow: () => null,
  SidebarSeparator: () => null,
  TextInput: () => null,
  WorkspaceRowBadge: () => null,
  useToast: () => ({ show: () => undefined, error: () => undefined }),
}));

function makeBot(overrides: Partial<BotEntry> = {}): BotEntry {
  return {
    connectionId: "zotDebian",
    profile: "poteto",
    title: "Poteto",
    served: true,
    canonicalSessionId: "sess-bot-chat",
    isRunning: false,
    unreadCount: 0,
    waitingCount: 0,
    sessions: [],
    ...overrides,
  };
}

function makeGroup(overrides: Partial<GroupRoomSummary> = {}): GroupRoomSummary {
  return {
    connectionId: "zotDebian",
    roomId: "rm-eng",
    name: "eng-delivery",
    members: ["poteto", "pr-bot"],
    isRunning: false,
    unreadCount: 0,
    waitingCount: 0,
    updatedAt: "2026-12-13T08:00:00Z",
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<RelaySnapshot> = {}): RelaySnapshot {
  return {
    connection: { kind: "connected", connectedAt: "2026-12-13T08:00:00Z" },
    bots: [],
    groups: [],
    workers: [],
    needsYou: [],
    ...overrides,
  };
}

describe("index.client.tsx registration contract", () => {
  it("registers sidebar header item, 3 screens, workspace badge, settings screen, avoids addSidebarView, and cleans up idempotently", async () => {
    const { default: contribute } = await import("../../index.client.js");

    const disposers = {
      sidebarHeader: vi.fn(),
      botChat: vi.fn(),
      groupChat: vi.fn(),
      needsYou: vi.fn(),
      workspaceBadge: vi.fn(),
      settings: vi.fn(),
    };

    const sidebarHeaderItems: Array<{ id: string; title: unknown; Component: unknown }> = [];
    const screens: Array<{ id: string; title: unknown; Component: unknown }> = [];
    const workspaceBadges: Array<{
      id: string;
      title: unknown;
      icon: unknown;
      Component: unknown;
    }> = [];
    const settingsScreens: Array<{
      id: string;
      title: unknown;
      icon: unknown;
      Component: unknown;
    }> = [];

    const addSidebarView = vi.fn(() => vi.fn());
    const addSidebarHeaderItem = vi.fn((contribution: { id: string; title: unknown; Component: unknown }) => {
      sidebarHeaderItems.push(contribution);
      return disposers.sidebarHeader;
    });
    const addScreen = vi.fn((contribution: { id: string; title: unknown; Component: unknown }) => {
      screens.push(contribution);
      if (contribution.id === "bot-chat") return disposers.botChat;
      if (contribution.id === "group-chat") return disposers.groupChat;
      if (contribution.id === "needs-you") return disposers.needsYou;
      return vi.fn();
    });
    const addWorkspaceRowBadgeItem = vi.fn(
      (contribution: { id: string; title: unknown; icon: unknown; Component: unknown }) => {
        workspaceBadges.push(contribution);
        return disposers.workspaceBadge;
      },
    );
    const addSettingsScreen = vi.fn(
      (contribution: { id: string; title: unknown; icon: unknown; Component: unknown }) => {
        settingsScreens.push(contribution);
        return disposers.settings;
      },
    );

    const mockClient = {
      addSidebarHeaderItem,
      addSidebarView,
      addScreen,
      addWorkspaceRowBadgeItem,
      addSettingsScreen,
    } as unknown as PluginClientContext;

    const cleanup = contribute(mockClient);

    expect(addSidebarView).not.toHaveBeenCalled();
    expect(sidebarHeaderItems).toHaveLength(1);
    expect(sidebarHeaderItems[0]?.id).toBe("hermes-bots");
    expect(sidebarHeaderItems[0]?.title).toBe("Hermes Bots");
    expect(typeof sidebarHeaderItems[0]?.Component).toBe("function");

    expect(screens.map((entry) => entry.id)).toEqual(["bot-chat", "group-chat", "needs-you"]);
    for (const screen of screens) {
      expect(typeof screen.Component).toBe("function");
    }

    const botScreen = screens.find((entry) => entry.id === "bot-chat");
    const groupScreen = screens.find((entry) => entry.id === "group-chat");
    const needsYouScreen = screens.find((entry) => entry.id === "needs-you");

    expect(
      typeof botScreen?.title === "function"
        ? botScreen.title({ profile: "poteto" })
        : botScreen?.title,
    ).toBe("@poteto");
    expect(
      typeof botScreen?.title === "function" ? botScreen.title({}) : botScreen?.title,
    ).toBe("Bot Chat");

    expect(
      typeof groupScreen?.title === "function"
        ? groupScreen.title({ roomId: "rm-eng", roomName: "eng-delivery" })
        : groupScreen?.title,
    ).toBe("#eng-delivery");
    expect(
      typeof groupScreen?.title === "function"
        ? groupScreen.title({ roomId: "rm-eng" })
        : groupScreen?.title,
    ).toBe("#rm-eng");
    expect(needsYouScreen?.title).toBe("Needs You");

    expect(workspaceBadges).toHaveLength(1);
    expect(workspaceBadges[0]?.id).toBe("hermes-owner");
    expect(workspaceBadges[0]?.icon).toBe("Bot");
    expect(typeof workspaceBadges[0]?.Component).toBe("function");

    expect(settingsScreens).toHaveLength(1);
    expect(settingsScreens[0]?.id).toBe("hermes-settings");
    expect(settingsScreens[0]?.icon).toBe("Bot");
    expect(typeof settingsScreens[0]?.Component).toBe("function");

    await cleanup();
    await cleanup();

    expect(disposers.sidebarHeader).toHaveBeenCalledTimes(1);
    expect(disposers.botChat).toHaveBeenCalledTimes(1);
    expect(disposers.groupChat).toHaveBeenCalledTimes(1);
    expect(disposers.needsYou).toHaveBeenCalledTimes(1);
    expect(disposers.workspaceBadge).toHaveBeenCalledTimes(1);
    expect(disposers.settings).toHaveBeenCalledTimes(1);
  });
});

describe("screen view models", () => {
  it("resolves default served bot and pins Bot Chat first ahead of newest past sessions", async () => {
    const { resolveBotScreenSelection } = await import("../../client/models/screen-view-models.js");

    const snapshot = makeSnapshot({
      bots: [
        makeBot({
          profile: "offline-bot",
          title: "Offline Bot",
          served: false,
          canonicalSessionId: null,
        }),
        makeBot({
          profile: "poteto",
          title: "Poteto",
          served: true,
          canonicalSessionId: "sess-canonical",
          sessions: [
            {
              connectionId: "zotDebian",
              profile: "poteto",
              sessionId: "sess-old",
              title: "Older debug",
              isCanonicalBotChat: false,
              updatedAt: "2026-12-13T07:00:00Z",
              isRunning: false,
              unreadCount: 0,
            },
            {
              connectionId: "zotDebian",
              profile: "poteto",
              sessionId: "sess-canonical",
              title: "Bot Chat",
              isCanonicalBotChat: true,
              updatedAt: "2026-12-13T07:30:00Z",
              isRunning: false,
              unreadCount: 1,
            },
            {
              connectionId: "zotDebian",
              profile: "poteto",
              sessionId: "sess-new",
              title: "PR review",
              isCanonicalBotChat: false,
              updatedAt: "2026-12-13T09:00:00Z",
              isRunning: true,
              unreadCount: 0,
            },
          ],
        }),
      ],
    });

    const selection = resolveBotScreenSelection({
      snapshot,
      requestedProfile: undefined,
      requestedSessionId: undefined,
      manualSelection: null,
    });

    expect(selection.profile).toBe("poteto");
    expect(selection.activeSessionId).toBe("sess-canonical");
    expect(selection.canSend).toBe(true);
    expect(selection.sessions.map((session) => session.sessionId)).toEqual([
      "sess-canonical",
      "sess-new",
      "sess-old",
    ]);

    const overrideSelection = resolveBotScreenSelection({
      snapshot,
      requestedProfile: "poteto",
      requestedSessionId: "sess-old",
      manualSelection: { profile: "poteto", sessionId: "sess-new" },
    });
    expect(overrideSelection.activeSessionId).toBe("sess-new");

    const crossProfileSelection = resolveBotScreenSelection({
      snapshot,
      requestedProfile: "offline-bot",
      requestedSessionId: undefined,
      manualSelection: { profile: "poteto", sessionId: "sess-new" },
    });
    expect(crossProfileSelection.profile).toBe("offline-bot");
    expect(crossProfileSelection.canSend).toBe(false);
    expect(crossProfileSelection.activeSessionId).toBeNull();
  });

  it("synthesizes missing canonical Bot Chat entry when canonicalSessionId is present", async () => {
    const { resolveBotScreenSelection } = await import("../../client/models/screen-view-models.js");

    const snapshot = makeSnapshot({
      bots: [
        makeBot({
          profile: "pr-bot",
          canonicalSessionId: "sess-pr-canonical",
          sessions: [
            {
              connectionId: "zotDebian",
              profile: "pr-bot",
              sessionId: "sess-side",
              title: "Side task",
              isCanonicalBotChat: false,
              updatedAt: "2026-12-13T08:00:00Z",
              isRunning: false,
              unreadCount: 0,
            },
          ],
        }),
      ],
    });

    const selection = resolveBotScreenSelection({
      snapshot,
      requestedProfile: "pr-bot",
      requestedSessionId: undefined,
      manualSelection: null,
    });

    expect(selection.sessions.map((s) => s.sessionId)).toEqual(["sess-pr-canonical", "sess-side"]);
    expect(selection.sessions[0]?.isCanonicalBotChat).toBe(true);
    expect(selection.activeSessionId).toBe("sess-pr-canonical");
  });

  it("builds deduplicated mention chips and inserts mentions cleanly into composer drafts", async () => {
    const {
      appendMentionToDraft,
      buildBotMentionChips,
      buildGroupMentionChips,
    } = await import("../../client/models/screen-view-models.js");

    const bots = [
      makeBot({ profile: "poteto", served: true }),
      makeBot({ profile: "pr-bot", served: true }),
      makeBot({ profile: "legacy", served: false }),
    ];

    expect(buildBotMentionChips(bots, "poteto")).toEqual(["pr-bot", "legacy"]);
    expect(buildGroupMentionChips(["poteto", "pr-bot", "poteto", "user"])).toEqual([
      "user",
      "poteto",
      "pr-bot",
    ]);

    expect(appendMentionToDraft("", "poteto")).toBe("@poteto ");
    expect(appendMentionToDraft("Please check", "pr-bot")).toBe("Please check @pr-bot ");
    expect(appendMentionToDraft("Please check ", "pr-bot")).toBe("Please check @pr-bot ");
  });

  it("partitions inline and trailing group approvals without duplicating unresolved cards", async () => {
    const { resolveGroupScreenState } = await import("../../client/models/screen-view-models.js");

    const snapshot = makeSnapshot({
      groups: [makeGroup({ roomId: "rm-eng", activeDiscussionEventId: "disc-1", isRunning: true })],
    });

    const state = resolveGroupScreenState({
      snapshot,
      requestedRoomId: "rm-eng",
      streamRoom: null,
      entries: [
        {
          id: "e1",
          roomId: "rm-eng",
          seq: 1,
          kind: "approval_request",
          approvalId: "appr-1",
          memberProfile: "poteto",
          taskId: "task-1",
          executionGeneration: 1,
          commandOrDetail: "git status",
          resolved: false,
          createdAt: "2026-12-13T08:01:00Z",
        },
      ],
      approvals: [
        {
          id: "group_approval:rm-eng:appr-1",
          kind: "group_approval",
          connectionId: "zotDebian",
          roomId: "rm-eng",
          roomName: "eng-delivery",
          approvalId: "appr-1",
          memberProfile: "poteto",
          taskId: "task-1",
          executionGeneration: 1,
          commandOrDetail: "git status",
          createdAt: "2026-12-13T08:01:00Z",
        },
        {
          id: "group_approval:rm-eng:appr-2",
          kind: "group_approval",
          connectionId: "zotDebian",
          roomId: "rm-eng",
          roomName: "eng-delivery",
          approvalId: "appr-2",
          memberProfile: "pr-bot",
          taskId: "task-2",
          executionGeneration: 2,
          commandOrDetail: "npm test",
          createdAt: "2026-12-13T08:02:00Z",
        },
      ],
    });

    expect(state.roomId).toBe("rm-eng");
    expect(state.inlineApprovalsById.get("appr-1")?.approvalId).toBe("appr-1");
    expect(state.trailingApprovals.map((a) => a.approvalId)).toEqual(["appr-2"]);
  });

  it("validates settings drafts against PluginSettingsSchema and detects changes", async () => {
    const {
      hasSettingsDraftChanges,
      validateSettingsDraft,
    } = await import("../../client/models/screen-view-models.js");

    const invalid = validateSettingsDraft({
      ...DEFAULT_SETTINGS,
      sshHost: "   ",
      defaultOwnerBot: "",
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.fieldErrors.sshHost).toBeTruthy();
      expect(invalid.fieldErrors.defaultOwnerBot).toBeTruthy();
    }

    const valid = validateSettingsDraft({
      ...DEFAULT_SETTINGS,
      sshHost: "  my-host  ",
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.values.sshHost).toBe("my-host");
    }

    expect(hasSettingsDraftChanges(DEFAULT_SETTINGS, DEFAULT_SETTINGS)).toBe(false);
    expect(
      hasSettingsDraftChanges(DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, syncAllowOnce: false }),
    ).toBe(true);
  });

  it("allows session switching and deep-linking on unserved bots while keeping canSend false when unserved or missing", async () => {
    const { resolveBotScreenSelection } = await import("../../client/models/screen-view-models.js");

    const snapshot = makeSnapshot({
      bots: [
        makeBot({
          profile: "offline-bot",
          title: "Offline Bot",
          served: false,
          canonicalSessionId: null,
          sessions: [
            {
              connectionId: "zotDebian",
              profile: "offline-bot",
              sessionId: "sess-older",
              title: "Older log",
              isCanonicalBotChat: false,
              updatedAt: "2026-12-13T07:00:00Z",
              isRunning: false,
              unreadCount: 0,
            },
            {
              connectionId: "zotDebian",
              profile: "offline-bot",
              sessionId: "sess-newer",
              title: "Newer log",
              isCanonicalBotChat: false,
              updatedAt: "2026-12-13T09:00:00Z",
              isRunning: false,
              unreadCount: 0,
            },
          ],
        }),
      ],
    });

    const manualSwitch = resolveBotScreenSelection({
      snapshot,
      requestedProfile: "offline-bot",
      requestedSessionId: undefined,
      manualSelection: { profile: "offline-bot", sessionId: "sess-older" },
    });
    expect(manualSwitch.activeSessionId).toBe("sess-older");
    expect(manualSwitch.canSend).toBe(false);

    const deepLinkedOffline = resolveBotScreenSelection({
      snapshot,
      requestedProfile: "offline-bot",
      requestedSessionId: "sess-older",
      manualSelection: null,
    });
    expect(deepLinkedOffline.activeSessionId).toBe("sess-older");
    expect(deepLinkedOffline.canSend).toBe(false);

    const unknownBot = resolveBotScreenSelection({
      snapshot,
      requestedProfile: "missing-bot",
      requestedSessionId: "sess-x",
      manualSelection: null,
    });
    expect(unknownBot.bot).toBeNull();
    expect(unknownBot.activeSessionId).toBe("sess-x");
    expect(unknownBot.canSend).toBe(false);

    const loadingDeepLink = resolveBotScreenSelection({
      snapshot: null,
      requestedProfile: "poteto",
      requestedSessionId: "sess-1",
      manualSelection: null,
    });
    expect(loadingDeepLink.bot).toBeNull();
    expect(loadingDeepLink.canSend).toBe(false);
  });

  it("keeps chat children mounted and hidden via display:none when compact Relay drawer opens", async () => {
    const { isValidElement } = await import("react");
    const { RelaySplitLayout } = await import("../../client/components/ScreenChrome.js");

    function flattenStyle(style: unknown): Record<string, unknown> {
      if (Array.isArray(style)) {
        return Object.assign({}, ...style.map(flattenStyle));
      }
      if (style && typeof style === "object") {
        return { ...style };
      }
      return {};
    }

    function containsValue(node: unknown, target: string): boolean {
      if (node === target) {
        return true;
      }
      if (Array.isArray(node)) {
        return node.some((item) => containsValue(item, target));
      }
      if (isValidElement<{ children?: unknown }>(node)) {
        return containsValue(node.props.children, target);
      }
      return false;
    }

    function findElementWithChild(
      node: unknown,
      target: string,
    ): { readonly style?: unknown } | null {
      if (Array.isArray(node)) {
        for (const item of node) {
          const hit = findElementWithChild(item, target);
          if (hit) return hit;
        }
        return null;
      }
      if (!isValidElement<{ children?: unknown; style?: unknown }>(node)) {
        return null;
      }
      const directChildren = node.props.children;
      if (
        directChildren === target ||
        (Array.isArray(directChildren) && directChildren.includes(target))
      ) {
        return node.props;
      }
      return findElementWithChild(directChildren, target);
    }

    const closedTree = RelaySplitLayout({
      compact: true,
      relayVisible: false,
      relayPane: "RELAY_PANE",
      children: "CHAT_SCROLL_VIEW",
    });

    const openTree = RelaySplitLayout({
      compact: true,
      relayVisible: true,
      relayPane: "RELAY_PANE",
      children: "CHAT_SCROLL_VIEW",
    });

    expect(isValidElement(closedTree)).toBe(true);
    expect(isValidElement(openTree)).toBe(true);
    expect(containsValue(openTree, "CHAT_SCROLL_VIEW")).toBe(true);
    expect(containsValue(openTree, "RELAY_PANE")).toBe(true);

    if (isValidElement<{ children?: unknown; style?: unknown }>(closedTree) && isValidElement<{ children?: unknown; style?: unknown }>(openTree)) {
      expect(openTree.type).toBe(closedTree.type);
      expect(flattenStyle(openTree.props.style)).toEqual(flattenStyle(closedTree.props.style));
    }

    const closedChatWrapper = findElementWithChild(closedTree, "CHAT_SCROLL_VIEW");
    const openChatWrapper = findElementWithChild(openTree, "CHAT_SCROLL_VIEW");
    expect(openChatWrapper).not.toBeNull();
    expect(flattenStyle(closedChatWrapper?.style).display).not.toBe("none");
    expect(flattenStyle(openChatWrapper?.style).display).toBe("none");
  });
});
