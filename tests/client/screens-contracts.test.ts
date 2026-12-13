import type { PluginClientContext } from "@getpaseo/plugin/client";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { TextInputKeyPressEvent } from "react-native";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../../shared/contracts.js";
import type { BotEntry, GroupRoomSummary, RelaySnapshot } from "../../shared/types.js";

vi.mock("react-native", () => ({
  Image: () => null,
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

vi.mock("@getpaseo/plugin/client/ui", () => {
  const Modal = Object.assign(() => null, { Content: () => null });
  return {
    AgentChat: () => null,
    Icon: () => null,
    Markdown: () => null,
    Modal,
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
  };
});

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

  it("backfills missing canonical Bot Chat entry with bot preview and lastActiveAt", async () => {
    const { resolveBotScreenSelection } = await import("../../client/models/screen-view-models.js");

    const snapshot = makeSnapshot({
      bots: [
        makeBot({
          profile: "pr-bot",
          canonicalSessionId: "sess-pr-canonical",
          preview: "Latest canonical message",
          lastActiveAt: "2026-12-13T10:15:00Z",
          sessions: [],
        }),
      ],
    });

    const selection = resolveBotScreenSelection({
      snapshot,
      requestedProfile: "pr-bot",
      requestedSessionId: undefined,
      manualSelection: null,
    });

    expect(selection.sessions[0]).toMatchObject({
      sessionId: "sess-pr-canonical",
      title: "Bot Chat",
      isCanonicalBotChat: true,
      preview: "Latest canonical message",
      updatedAt: "2026-12-13T10:15:00Z",
    });
  });

  it("formats session display titles from canonical flag, title, truncated single-line preview, or sessionId", async () => {
    const { formatSessionDisplayTitle } = await import("../../client/models/screen-view-models.js");

    expect(
      formatSessionDisplayTitle({
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "sess-1",
        title: "Custom Canonical Title",
        isCanonicalBotChat: true,
        updatedAt: "2026-12-13T08:00:00Z",
        isRunning: false,
        unreadCount: 0,
      }),
    ).toBe("Bot Chat");

    expect(
      formatSessionDisplayTitle({
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "sess-2",
        title: "  Investigate build failure  ",
        isCanonicalBotChat: false,
        updatedAt: "2026-12-13T08:00:00Z",
        isRunning: false,
        unreadCount: 0,
        preview: "Ignored preview",
      }),
    ).toBe("Investigate build failure");

    expect(
      formatSessionDisplayTitle({
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "sess-oneshot-short",
        title: "   ",
        isCanonicalBotChat: false,
        updatedAt: "2026-12-13T08:00:00Z",
        isRunning: false,
        unreadCount: 0,
        preview: "  Check\n\nCI   logs  ",
      }),
    ).toBe("Check CI logs");

    const longPreviewTitle = formatSessionDisplayTitle({
      connectionId: "zotDebian",
      profile: "poteto",
      sessionId: "sess-oneshot-long",
      title: "",
      isCanonicalBotChat: false,
      updatedAt: "2026-12-13T08:00:00Z",
      isRunning: false,
      unreadCount: 0,
      preview:
        "Please audit every single flaky integration test in the repository and summarize root causes",
    });
    expect(longPreviewTitle.endsWith("…")).toBe(true);
    expect(longPreviewTitle.length).toBeLessThanOrEqual(60);
    expect(longPreviewTitle).not.toContain("\n");

    expect(
      formatSessionDisplayTitle({
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "sess-fallback-id",
        title: "",
        isCanonicalBotChat: false,
        updatedAt: "2026-12-13T08:00:00Z",
        isRunning: false,
        unreadCount: 0,
        preview: "   ",
      }),
    ).toBe("sess-fallback-id");
  });

  it("filters bot sessions and group rooms case-insensitively", async () => {
    const {
      filterBotSessions,
      filterGroupRooms,
    } = await import("../../client/models/screen-view-models.js");

    const sessions = [
      {
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "sess-canonical",
        title: "",
        isCanonicalBotChat: true,
        updatedAt: "2026-12-13T09:00:00Z",
        isRunning: false,
        unreadCount: 0,
        preview: "Main DM",
      },
      {
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "sess-deploy",
        title: "Release Checklist",
        isCanonicalBotChat: false,
        updatedAt: "2026-12-13T08:30:00Z",
        isRunning: false,
        unreadCount: 0,
        preview: "Tag v1.4.0",
      },
      {
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "sess-oneshot",
        title: "",
        isCanonicalBotChat: false,
        updatedAt: "2026-12-13T08:00:00Z",
        isRunning: false,
        unreadCount: 0,
        preview: "Audit Vitest failures",
      },
      {
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "sess-orphan-42",
        title: "",
        isCanonicalBotChat: false,
        updatedAt: "2026-12-13T07:30:00Z",
        isRunning: false,
        unreadCount: 0,
      },
    ];

    expect(filterBotSessions(sessions, "   ").map((s) => s.sessionId)).toEqual([
      "sess-canonical",
      "sess-deploy",
      "sess-oneshot",
      "sess-orphan-42",
    ]);
    expect(filterBotSessions(sessions, "CHECKLIST").map((s) => s.sessionId)).toEqual([
      "sess-deploy",
    ]);
    expect(filterBotSessions(sessions, "vitest").map((s) => s.sessionId)).toEqual([
      "sess-oneshot",
    ]);
    expect(filterBotSessions(sessions, "bot chat").map((s) => s.sessionId)).toEqual([
      "sess-canonical",
    ]);
    expect(filterBotSessions(sessions, "ORPHAN-42").map((s) => s.sessionId)).toEqual([
      "sess-orphan-42",
    ]);

    const groups = [
      makeGroup({
        roomId: "rm-eng",
        name: "eng-delivery",
        members: ["poteto", "pr-bot"],
        preview: "Shipped hotfix",
      }),
      makeGroup({
        roomId: "rm-sec",
        name: "security-triage",
        members: ["sec-bot"],
        preview: "Rotate deploy keys",
      }),
    ];

    expect(filterGroupRooms(groups, "").map((g) => g.roomId)).toEqual(["rm-eng", "rm-sec"]);
    expect(filterGroupRooms(groups, "#ENG").map((g) => g.roomId)).toEqual(["rm-eng"]);
    expect(filterGroupRooms(groups, "rotate").map((g) => g.roomId)).toEqual(["rm-sec"]);
    expect(filterGroupRooms(groups, "@PR-BOT").map((g) => g.roomId)).toEqual(["rm-eng"]);
    expect(filterGroupRooms(groups, "@")).toEqual([]);
  });

  it("selects inline Paseo decisions for bot or group scope while excluding unrelated and non-Paseo items", async () => {
    const { selectInlineDecisionsForScope } = await import("../../client/models/screen-view-models.js");

    const snapshot = makeSnapshot({
      groups: [makeGroup({ roomId: "rm-eng", members: ["poteto", "pr-bot"] })],
      needsYou: [
        {
          id: "perm-poteto",
          kind: "paseo_permission",
          agentId: "ag-1",
          workspaceId: "ws-1",
          requestId: "req-1",
          botProfile: "poteto",
          title: "Run tests",
          commandOrDetail: "npm test",
          actions: [{ id: "allow", label: "Allow", behavior: "allow" }],
          createdAt: "2026-12-13T08:01:00Z",
        },
        {
          id: "ques-pr",
          kind: "paseo_question",
          agentId: "ag-2",
          workspaceId: "ws-2",
          requestId: "req-2",
          botProfile: "pr-bot",
          title: "Target branch",
          questions: [
            {
              question: "Which branch?",
              options: [{ label: "main" }],
              multiSelect: false,
            },
          ],
          createdAt: "2026-12-13T08:02:00Z",
        },
        {
          id: "plan-poteto",
          kind: "paseo_plan",
          agentId: "ag-3",
          workspaceId: "ws-3",
          requestId: "req-3",
          botProfile: "poteto",
          title: "Refactor plan",
          planMarkdown: "- step 1",
          actions: [{ id: "approve", label: "Approve", behavior: "allow" }],
          createdAt: "2026-12-13T08:03:00Z",
        },
        {
          id: "perm-other",
          kind: "paseo_permission",
          agentId: "ag-4",
          workspaceId: "ws-4",
          requestId: "req-4",
          botProfile: "ops-bot",
          title: "Unrelated",
          commandOrDetail: "ls",
          actions: [{ id: "allow", label: "Allow", behavior: "allow" }],
          createdAt: "2026-12-13T08:04:00Z",
        },
        {
          id: "hermes-1",
          kind: "hermes_prompt",
          connectionId: "zotDebian",
          profile: "poteto",
          sessionId: "sess-1",
          promptId: "p-1",
          promptKind: "approval",
          summary: "git push",
          createdAt: "2026-12-13T08:05:00Z",
        },
        {
          id: "ga-1",
          kind: "group_approval",
          connectionId: "zotDebian",
          roomId: "rm-eng",
          roomName: "eng-delivery",
          approvalId: "ap-1",
          memberProfile: "poteto",
          taskId: "t-1",
          executionGeneration: 1,
          commandOrDetail: "git status",
          createdAt: "2026-12-13T08:06:00Z",
        },
        {
          id: "esc-1",
          kind: "group_escalation",
          connectionId: "zotDebian",
          roomId: "rm-eng",
          roomName: "eng-delivery",
          seq: 1,
          sender: "poteto",
          summary: "@user check",
          createdAt: "2026-12-13T08:07:00Z",
        },
      ],
    });

    expect(selectInlineDecisionsForScope(null, { kind: "bot", profile: "poteto" })).toEqual([]);
    expect(
      selectInlineDecisionsForScope(snapshot, { kind: "bot", profile: "poteto" }).map(
        (item) => item.id,
      ),
    ).toEqual(["perm-poteto", "plan-poteto"]);
    expect(
      selectInlineDecisionsForScope(snapshot, {
        kind: "group",
        roomId: "rm-eng",
        members: ["poteto", "pr-bot"],
      }).map((item) => item.id),
    ).toEqual(["perm-poteto", "ques-pr", "plan-poteto"]);
    expect(
      selectInlineDecisionsForScope(snapshot, {
        kind: "group",
        roomId: "rm-eng",
      }).map((item) => item.id),
    ).toEqual(["perm-poteto", "ques-pr", "plan-poteto"]);
  });
});

describe("ui prefs store and messenger pane visibility", () => {
  it("provides defaults, notifies subscribers on state changes, and resolves compact vs wide visibility", async () => {
    const {
      createUiPrefsStore,
      resolveMessengerPaneVisibility,
      uiPrefsStore,
      useUiPrefs,
    } = await import("../../client/models/ui-prefs-store.js");

    expect(typeof useUiPrefs).toBe("function");
    expect(uiPrefsStore.getState()).toEqual({
      paseoSidebarExpanded: true,
      sessionsRailVisibleWide: true,
      workersDrawerOpenWide: false,
    });

    const store = createUiPrefsStore();
    expect(store.getState()).toEqual({
      paseoSidebarExpanded: true,
      sessionsRailVisibleWide: true,
      workersDrawerOpenWide: false,
    });

    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.setPaseoSidebarExpanded(true);
    expect(listener).not.toHaveBeenCalled();

    store.togglePaseoSidebar();
    expect(store.getState().paseoSidebarExpanded).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);

    store.toggleSessionsRailWide();
    expect(store.getState().sessionsRailVisibleWide).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);

    store.setSessionsRailWide(true);
    expect(store.getState().sessionsRailVisibleWide).toBe(true);
    expect(listener).toHaveBeenCalledTimes(3);

    store.toggleWorkersDrawerWide();
    expect(store.getState().workersDrawerOpenWide).toBe(true);
    expect(listener).toHaveBeenCalledTimes(4);

    store.setWorkersDrawerWide(false);
    expect(store.getState().workersDrawerOpenWide).toBe(false);
    expect(listener).toHaveBeenCalledTimes(5);

    unsubscribe();
    unsubscribe();
    store.togglePaseoSidebar();
    expect(listener).toHaveBeenCalledTimes(5);

    expect(
      resolveMessengerPaneVisibility({
        compact: true,
        sessionsRailVisibleWide: true,
        workersDrawerOpenWide: true,
        compactPane: "chat",
      }),
    ).toEqual({
      showSessions: false,
      showChat: true,
      showWorkers: false,
    });
    expect(
      resolveMessengerPaneVisibility({
        compact: true,
        sessionsRailVisibleWide: false,
        workersDrawerOpenWide: false,
        compactPane: "sessions",
      }),
    ).toEqual({
      showSessions: true,
      showChat: false,
      showWorkers: false,
    });
    expect(
      resolveMessengerPaneVisibility({
        compact: true,
        sessionsRailVisibleWide: false,
        workersDrawerOpenWide: false,
        compactPane: "workers",
      }),
    ).toEqual({
      showSessions: false,
      showChat: false,
      showWorkers: true,
    });

    expect(
      resolveMessengerPaneVisibility({
        compact: false,
        sessionsRailVisibleWide: true,
        workersDrawerOpenWide: false,
        compactPane: "workers",
      }),
    ).toEqual({
      showSessions: true,
      showChat: true,
      showWorkers: false,
    });
    expect(
      resolveMessengerPaneVisibility({
        compact: false,
        sessionsRailVisibleWide: false,
        workersDrawerOpenWide: true,
        compactPane: "sessions",
      }),
    ).toEqual({
      showSessions: false,
      showChat: true,
      showWorkers: true,
    });
  });
});

describe("MessengerShell and floating composer contracts", () => {
  it("renders 3-zone wide layout and keeps center chat mounted with display:none across compact drawers", async () => {
    const { isValidElement } = await import("react");
    const { MessengerShell } = await import("../../client/components/MessengerShell.js");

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
    ): { readonly style?: unknown; readonly accessibilityElementsHidden?: boolean } | null {
      if (Array.isArray(node)) {
        for (const item of node) {
          const hit = findElementWithChild(item, target);
          if (hit) return hit;
        }
        return null;
      }
      if (!isValidElement<{ children?: unknown; style?: unknown; accessibilityElementsHidden?: boolean }>(node)) {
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

    const wideTree = MessengerShell({
      compact: false,
      sessionsRailVisibleWide: true,
      workersDrawerOpenWide: false,
      compactPane: "workers",
      sessionsRail: "SESSIONS_RAIL",
      relayPane: "WORKERS_PANE",
      children: "CHAT_CENTER",
    });

    expect(containsValue(wideTree, "SESSIONS_RAIL")).toBe(true);
    expect(containsValue(wideTree, "CHAT_CENTER")).toBe(true);
    expect(containsValue(wideTree, "WORKERS_PANE")).toBe(false);

    const compactSessionsTree = MessengerShell({
      compact: true,
      sessionsRailVisibleWide: false,
      workersDrawerOpenWide: false,
      compactPane: "sessions",
      sessionsRail: "SESSIONS_RAIL",
      relayPane: "WORKERS_PANE",
      children: "CHAT_CENTER",
    });

    expect(containsValue(compactSessionsTree, "SESSIONS_RAIL")).toBe(true);
    expect(containsValue(compactSessionsTree, "CHAT_CENTER")).toBe(true);
    expect(containsValue(compactSessionsTree, "WORKERS_PANE")).toBe(false);
    const sessionsHiddenChat = findElementWithChild(compactSessionsTree, "CHAT_CENTER");
    expect(flattenStyle(sessionsHiddenChat?.style).display).toBe("none");
    expect(sessionsHiddenChat?.accessibilityElementsHidden).toBe(true);

    const compactWorkersTree = MessengerShell({
      compact: true,
      sessionsRailVisibleWide: true,
      workersDrawerOpenWide: false,
      compactPane: "workers",
      sessionsRail: "SESSIONS_RAIL",
      relayPane: "WORKERS_PANE",
      children: "CHAT_CENTER",
    });

    expect(containsValue(compactWorkersTree, "SESSIONS_RAIL")).toBe(false);
    expect(containsValue(compactWorkersTree, "CHAT_CENTER")).toBe(true);
    expect(containsValue(compactWorkersTree, "WORKERS_PANE")).toBe(true);
    const workersHiddenChat = findElementWithChild(compactWorkersTree, "CHAT_CENTER");
    expect(flattenStyle(workersHiddenChat?.style).display).toBe("none");
  });

  it("submits on desktop unmodified Enter only and triggers onKeyPress send without inserting newline", async () => {
    const { isValidElement } = await import("react");
    const {
      ChatComposer,
      shouldSubmitComposerKeyPress,
    } = await import("../../client/components/ScreenChrome.js");

    function makeKeyEvent(
      fields: Record<string, unknown>,
      preventDefault = vi.fn(),
    ): TextInputKeyPressEvent {
      return {
        nativeEvent: fields,
        preventDefault,
      } as unknown as TextInputKeyPressEvent;
    }

    expect(shouldSubmitComposerKeyPress(makeKeyEvent({ key: "Enter" }), "web")).toBe(true);
    expect(shouldSubmitComposerKeyPress(makeKeyEvent({ key: "Enter", shiftKey: false }), "macos")).toBe(true);
    expect(shouldSubmitComposerKeyPress(makeKeyEvent({ key: "Enter", shiftKey: true }), "web")).toBe(false);
    expect(shouldSubmitComposerKeyPress(makeKeyEvent({ key: "Enter", altKey: true }), "web")).toBe(false);
    expect(shouldSubmitComposerKeyPress(makeKeyEvent({ key: "Enter", isComposing: true }), "web")).toBe(false);
    expect(shouldSubmitComposerKeyPress(makeKeyEvent({ key: "a" }), "web")).toBe(false);
    expect(shouldSubmitComposerKeyPress(makeKeyEvent({ key: "Enter" }), "ios")).toBe(false);
    expect(shouldSubmitComposerKeyPress(makeKeyEvent({ key: "Enter" }), "android")).toBe(false);

    const onSend = vi.fn();
    const theme = {
      colors: {
        surface0: "#101216",
        surface1: "#181b21",
        surface2: "#22262e",
        border: "#2d323d",
        foreground: "#f5f7fa",
        foregroundMuted: "#9aa3b2",
        accent: "#3b82f6",
        accentForeground: "#ffffff",
        statusSuccess: "#22c55e",
        statusWarning: "#f59e0b",
        statusDanger: "#ef4444",
      },
    };

    const composerTree = ChatComposer({
      handles: ["poteto"],
      draft: "Hello",
      onChangeDraft: () => undefined,
      onInsertMention: () => undefined,
      onSend,
      placeholder: "Message...",
      disabled: false,
      sending: false,
      errorText: null,
      compact: false,
      theme,
    });

    function findOnKeyPress(
      node: unknown,
    ): ((event: TextInputKeyPressEvent) => unknown) | null {
      if (Array.isArray(node)) {
        for (const item of node) {
          const hit = findOnKeyPress(item);
          if (hit) return hit;
        }
        return null;
      }
      if (!isValidElement<{ children?: unknown; onKeyPress?: (event: TextInputKeyPressEvent) => unknown }>(node)) {
        return null;
      }
      if (typeof node.props.onKeyPress === "function") {
        return node.props.onKeyPress;
      }
      return findOnKeyPress(node.props.children);
    }

    const onKeyPress = findOnKeyPress(composerTree);
    expect(onKeyPress).not.toBeNull();

    const preventShift = vi.fn();
    onKeyPress?.(makeKeyEvent({ key: "Enter", shiftKey: true }, preventShift));
    expect(preventShift).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();

    const preventEnter = vi.fn();
    onKeyPress?.(makeKeyEvent({ key: "Enter", shiftKey: false }, preventEnter));
    expect(preventEnter).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("builds validated CreateGroup payloads and defaults room names from selected bots", async () => {
    const {
      buildCreateGroupPayload,
      getDefaultSelectedGroupProfiles,
    } = await import("../../client/components/CreateGroupModal.js");

    const bots = [
      makeBot({ profile: "poteto", title: "Poteto", served: true }),
      makeBot({ profile: "pr-bot", title: "PR Bot", served: true }),
      makeBot({ profile: "researcher", title: "Researcher", served: true }),
      makeBot({ profile: "offline", title: "Offline", served: false }),
    ];

    expect(getDefaultSelectedGroupProfiles(bots, "poteto")).toEqual(["poteto"]);
    expect(getDefaultSelectedGroupProfiles(bots, "offline")).toEqual([]);
    expect(getDefaultSelectedGroupProfiles(bots, undefined)).toEqual([]);

    expect(
      buildCreateGroupPayload({
        name: "   ",
        selectedProfiles: ["poteto", "pr-bot", "POTETO"],
        bots,
      }),
    ).toEqual({
      ok: true,
      name: "Poteto, PR Bot",
      members: ["poteto", "pr-bot"],
    });

    expect(
      buildCreateGroupPayload({
        name: "  eng-delivery  ",
        selectedProfiles: ["poteto", "researcher"],
        bots,
      }),
    ).toEqual({
      ok: true,
      name: "eng-delivery",
      members: ["poteto", "researcher"],
    });

    expect(
      buildCreateGroupPayload({
        name: "",
        selectedProfiles: ["poteto"],
        bots,
      }).ok,
    ).toBe(false);

    expect(
      buildCreateGroupPayload({
        name: "Invalid",
        selectedProfiles: ["poteto", "offline"],
        bots,
      }).ok,
    ).toBe(false);

    expect(
      buildCreateGroupPayload({
        name: "Reserved",
        selectedProfiles: ["poteto", "all"],
        bots,
      }).ok,
    ).toBe(false);
  });

  it("passes Paseo client DOM/HTML audit across all Task 6 client files", () => {
    const auditPattern =
      /document\.|window\.|localStorage|navigator\.|<(div|span|p|a|button|input|textarea|select|option|form|label|img|svg|path|canvas|video|audio|ul|ol|li|h[1-6]|table|thead|tbody|tr|td|th|section|article|header|footer|main|nav|aside|pre|code|strong|em|br|hr)[ />]|<\/[a-z]+>|className=|onClick=/;

    const files = [
      "client/components/CreateGroupModal.tsx",
      "client/components/SessionsSidebarRail.tsx",
      "client/components/ChatTimeline.tsx",
      "client/components/MessengerShell.tsx",
      "client/components/ScreenChrome.tsx",
      "client/screens/BotChatScreen.tsx",
      "client/screens/GroupChatScreen.tsx",
      "client/screens/NeedsYouScreen.tsx",
      "client/components/RelayPane.tsx",
    ];

    for (const relPath of files) {
      const content = readFileSync(resolve(process.cwd(), relPath), "utf8");
      expect(content, `${relPath} failed Paseo client DOM/HTML audit`).not.toMatch(
        auditPattern,
      );
    }
  });
});
