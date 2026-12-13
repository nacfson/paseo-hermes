import type { PluginIconProps } from "@getpaseo/plugin/client/ui";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type ComponentType,
  type FunctionComponent,
  isValidElement,
} from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SidebarModel } from "../../client/models/relay-view-models.js";
import type { BotEntry, NeedsYouItem } from "../../shared/types.js";

const MockImage = () => null;
const MockIcon = () => null;

vi.mock("react-native", () => ({
  Image: MockImage,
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
  useSubscription: () => ({ status: "connecting" }),
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  Icon: MockIcon,
  Markdown: () => null,
  SidebarRow: () => null,
  SidebarSeparator: () => null,
  TextInput: () => null,
  WorkspaceRowBadge: () => null,
  useToast: () => ({ show: () => undefined, error: () => undefined }),
}));

function isFunctionIcon(
  component: ComponentType<PluginIconProps>,
): component is FunctionComponent<PluginIconProps> {
  return (
    typeof component === "function" &&
    !(
      typeof component.prototype === "object" &&
      component.prototype !== null &&
      "isReactComponent" in component.prototype
    )
  );
}

function invokeIconComponent(
  component: ComponentType<PluginIconProps>,
  props: PluginIconProps,
): unknown {
  if (isFunctionIcon(component)) {
    return component(props);
  }
  throw new Error("Expected function icon component");
}

function makeBot(overrides: Partial<BotEntry> = {}): BotEntry {
  return {
    connectionId: "zotDebian",
    profile: "poteto",
    title: "Poteto",
    served: true,
    canonicalSessionId: "sess-poteto",
    isRunning: false,
    unreadCount: 0,
    waitingCount: 0,
    avatarDataUrl: "data:image/png;base64,cG90ZXRv",
    sessions: [],
    ...overrides,
  };
}

const COLORS = {
  surfaceColor: "#1f2430",
  borderColor: "#313846",
  foregroundColor: "#f0f4f8",
  accentColor: "#63b3ed",
} as const;

describe("BotAvatar helpers and bounded icon cache", () => {
  beforeEach(async () => {
    const { clearAvatarIconCacheForTests } = await import(
      "../../client/components/BotAvatar.js"
    );
    clearAvatarIconCacheForTests();
  });

  it("extracts uppercase first alphanumeric initial from title then profile with B fallback", async () => {
    const { getAvatarInitial } = await import("../../client/components/BotAvatar.js");

    expect(getAvatarInitial("Poteto", "poteto")).toBe("P");
    expect(getAvatarInitial("", "pr-bot")).toBe("P");
    expect(getAvatarInitial("  @ops-bot ", "fallback")).toBe("O");
    expect(getAvatarInitial("🤖", "zeta-bot")).toBe("Z");
    expect(getAvatarInitial("7bot", "bot")).toBe("7");
    expect(getAvatarInitial("---", "***")).toBe("B");
    expect(getAvatarInitial("", "")).toBe("B");
    expect(getAvatarInitial(null, undefined)).toBe("B");
  });

  it("builds a lookup map keyed by bot profile", async () => {
    const { buildBotsByProfileMap } = await import("../../client/components/BotAvatar.js");

    expect(buildBotsByProfileMap(undefined).size).toBe(0);

    const poteto = makeBot({ profile: "poteto" });
    const prBot = makeBot({ profile: "pr-bot", title: "PR Bot", avatarDataUrl: null });
    const map = buildBotsByProfileMap([poteto, prBot]);

    expect(map.size).toBe(2);
    expect(map.get("poteto")).toBe(poteto);
    expect(map.get("pr-bot")).toBe(prBot);
    expect(map.get("missing")).toBeUndefined();
  });

  it("memoizes getBotIconComponent across unchanged calls, invalidates on avatarDataUrl change, and bounds cache at 128", async () => {
    const {
      clearAvatarIconCacheForTests,
      getAvatarIconCacheSizeForTests,
      getBotIconComponent,
    } = await import("../../client/components/BotAvatar.js");

    const first = getBotIconComponent({
      profile: "poteto",
      title: "Poteto",
      avatarDataUrl: "data:image/png;base64,AAA",
      ...COLORS,
    });
    const second = getBotIconComponent({
      profile: "poteto",
      title: "Poteto",
      avatarDataUrl: "data:image/png;base64,AAA",
      ...COLORS,
    });
    expect(second).toBe(first);

    const changedAvatar = getBotIconComponent({
      profile: "poteto",
      title: "Poteto",
      avatarDataUrl: "data:image/png;base64,BBB",
      ...COLORS,
    });
    expect(changedAvatar).not.toBe(first);

    const clearedAvatar = getBotIconComponent({
      profile: "poteto",
      title: "Poteto",
      avatarDataUrl: null,
      ...COLORS,
    });
    expect(clearedAvatar).not.toBe(changedAvatar);

    const changedColor = getBotIconComponent({
      profile: "poteto",
      title: "Poteto",
      avatarDataUrl: "data:image/png;base64,AAA",
      ...COLORS,
      accentColor: "#ff9900",
    });
    expect(changedColor).not.toBe(first);

    const trimmedSameTitle = getBotIconComponent({
      profile: "poteto",
      title: "  Poteto  ",
      avatarDataUrl: "data:image/png;base64,AAA",
      ...COLORS,
    });
    expect(trimmedSameTitle).toBe(first);

    const renamedSameInitial = getBotIconComponent({
      profile: "poteto",
      title: "Poteto Prime",
      avatarDataUrl: "data:image/png;base64,AAA",
      ...COLORS,
    });
    expect(renamedSameInitial).not.toBe(first);
    const renderedRenamed = invokeIconComponent(renamedSameInitial, {
      size: 18,
      color: "#ffffff",
    });
    expect(isValidElement(renderedRenamed)).toBe(true);
    if (isValidElement<{ title?: string }>(renderedRenamed)) {
      expect(renderedRenamed.props.title).toBe("Poteto Prime");
    }

    const renderedWithImage = invokeIconComponent(first, {
      size: 18,
      color: "#ffffff",
    });
    expect(isValidElement(renderedWithImage)).toBe(true);
    if (isValidElement<{ avatarDataUrl?: string | null; size?: number }>(renderedWithImage)) {
      expect(renderedWithImage.props.avatarDataUrl).toBe("data:image/png;base64,AAA");
      expect(renderedWithImage.props.size).toBe(18);
    }

    for (let i = 0; i < 200; i += 1) {
      getBotIconComponent({
        profile: `synthetic-${i}`,
        title: `Synthetic ${i}`,
        avatarDataUrl: `data:image/png;base64,img-${i}`,
        ...COLORS,
      });
    }
    expect(getAvatarIconCacheSizeForTests()).toBeLessThanOrEqual(128);
    expect(getAvatarIconCacheSizeForTests()).toBe(128);

    clearAvatarIconCacheForTests();
    expect(getAvatarIconCacheSizeForTests()).toBe(0);
  });

  it("memoizes getGroupIconComponent for identical member avatar pairs and handles 0, 1, and 2+ members", async () => {
    const {
      buildBotsByProfileMap,
      getGroupIconComponent,
    } = await import("../../client/components/BotAvatar.js");

    const mapA = buildBotsByProfileMap([
      makeBot({ profile: "poteto", title: "Poteto", avatarDataUrl: "data:image/png;base64,p1" }),
      makeBot({ profile: "pr-bot", title: "PR Bot", avatarDataUrl: "data:image/png;base64,p2" }),
      makeBot({ profile: "ops-bot", title: "Ops", avatarDataUrl: "data:image/png;base64,o1" }),
    ]);

    const mapB = buildBotsByProfileMap([
      makeBot({ profile: "poteto", title: "Poteto", avatarDataUrl: "data:image/png;base64,p1" }),
      makeBot({ profile: "pr-bot", title: "PR Bot", avatarDataUrl: "data:image/png;base64,p2" }),
      makeBot({ profile: "ops-bot", title: "Ops", avatarDataUrl: "data:image/png;base64,o2" }),
    ]);

    const pairA = getGroupIconComponent({
      members: ["poteto", "pr-bot", "ops-bot"],
      botsByProfile: mapA,
      ...COLORS,
    });
    const pairB = getGroupIconComponent({
      members: ["poteto", "pr-bot", "ops-bot"],
      botsByProfile: mapB,
      ...COLORS,
    });
    expect(pairB).toBe(pairA);

    const mapUpdatedFirstMember = buildBotsByProfileMap([
      makeBot({ profile: "poteto", title: "Poteto", avatarDataUrl: "data:image/png;base64,p1-new" }),
      makeBot({ profile: "pr-bot", title: "PR Bot", avatarDataUrl: "data:image/png;base64,p2" }),
    ]);
    const pairUpdated = getGroupIconComponent({
      members: ["poteto", "pr-bot"],
      botsByProfile: mapUpdatedFirstMember,
      ...COLORS,
    });
    expect(pairUpdated).not.toBe(pairA);

    const mapRenamedSameInitial = buildBotsByProfileMap([
      makeBot({ profile: "poteto", title: "Poteto Prime", avatarDataUrl: "data:image/png;base64,p1" }),
      makeBot({ profile: "pr-bot", title: "PR Bot", avatarDataUrl: "data:image/png;base64,p2" }),
    ]);
    const pairRenamed = getGroupIconComponent({
      members: ["poteto", "pr-bot"],
      botsByProfile: mapRenamedSameInitial,
      ...COLORS,
    });
    expect(pairRenamed).not.toBe(pairA);
    const renderedPairRenamed = invokeIconComponent(pairRenamed, {
      size: 18,
      color: "#abc",
    });
    expect(isValidElement(renderedPairRenamed)).toBe(true);
    if (isValidElement<{ first?: { title: string } }>(renderedPairRenamed)) {
      expect(renderedPairRenamed.props.first?.title).toBe("Poteto Prime");
    }

    const emptyGroupIcon = getGroupIconComponent({
      members: [],
      botsByProfile: mapA,
      ...COLORS,
    });
    const emptyGroupIconRepeat = getGroupIconComponent({
      members: ["   "],
      botsByProfile: mapA,
      ...COLORS,
    });
    expect(emptyGroupIconRepeat).toBe(emptyGroupIcon);

    const renderedEmpty = invokeIconComponent(emptyGroupIcon, {
      size: 16,
      color: "#abc",
    });
    expect(isValidElement(renderedEmpty)).toBe(true);
    if (isValidElement<{ name?: string; size?: number }>(renderedEmpty)) {
      expect(renderedEmpty.type).toBe(MockIcon);
      expect(renderedEmpty.props.name).toBe("Users");
      expect(renderedEmpty.props.size).toBe(16);
    }

    const singleGroupIcon = getGroupIconComponent({
      members: ["poteto"],
      botsByProfile: mapA,
      ...COLORS,
    });
    const singleGroupRepeat = getGroupIconComponent({
      members: ["poteto", "poteto"],
      botsByProfile: mapB,
      ...COLORS,
    });
    expect(singleGroupRepeat).toBe(singleGroupIcon);

    const renderedSingle = invokeIconComponent(singleGroupIcon, {
      size: 20,
      color: "#abc",
    });
    expect(isValidElement(renderedSingle)).toBe(true);
    if (isValidElement<{ profile?: string; avatarDataUrl?: string | null; size?: number }>(renderedSingle)) {
      expect(renderedSingle.props.profile).toBe("poteto");
      expect(renderedSingle.props.avatarDataUrl).toBe("data:image/png;base64,p1");
      expect(renderedSingle.props.size).toBe(20);
    }

    const renderedPair = invokeIconComponent(pairA, {
      size: 18,
      color: "#abc",
    });
    expect(isValidElement(renderedPair)).toBe(true);
    if (isValidElement<{ size?: number; first?: { profile: string }; second?: { profile: string } }>(renderedPair)) {
      expect(renderedPair.props.size).toBe(18);
      expect(renderedPair.props.first?.profile).toBe("poteto");
      expect(renderedPair.props.second?.profile).toBe("pr-bot");
    }
  });
});

describe("DecisionCards owner profile resolution", () => {
  it("resolves owning bot or member profile across all 6 NeedsYouItem variants", async () => {
    const { resolveDecisionOwnerProfile } = await import(
      "../../client/components/DecisionCards.js"
    );

    const samples: NeedsYouItem[] = [
      {
        id: "1",
        kind: "paseo_permission",
        agentId: "ag-1",
        workspaceId: "ws-1",
        requestId: "req-1",
        botProfile: "poteto",
        title: "Shell",
        commandOrDetail: "npm test",
        actions: [],
        createdAt: "2026-12-13T08:00:00Z",
      },
      {
        id: "2",
        kind: "paseo_question",
        agentId: "ag-2",
        workspaceId: "ws-2",
        requestId: "req-2",
        botProfile: "pr-bot",
        title: "Question",
        questions: [],
        createdAt: "2026-12-13T08:00:00Z",
      },
      {
        id: "3",
        kind: "paseo_plan",
        agentId: "ag-3",
        workspaceId: "ws-3",
        requestId: "req-3",
        botProfile: "ops-bot",
        title: "Plan",
        planMarkdown: "- step",
        actions: [],
        createdAt: "2026-12-13T08:00:00Z",
      },
      {
        id: "4",
        kind: "hermes_prompt",
        connectionId: "zotDebian",
        profile: "hermes-bot",
        sessionId: "sess-1",
        promptId: "p-1",
        promptKind: "approval",
        summary: "git push",
        createdAt: "2026-12-13T08:00:00Z",
      },
      {
        id: "5",
        kind: "group_approval",
        connectionId: "zotDebian",
        roomId: "rm-1",
        roomName: "eng",
        approvalId: "ap-1",
        memberProfile: "sec-bot",
        taskId: "t-1",
        executionGeneration: 1,
        commandOrDetail: "npm publish",
        createdAt: "2026-12-13T08:00:00Z",
      },
      {
        id: "6",
        kind: "group_escalation",
        connectionId: "zotDebian",
        roomId: "rm-1",
        roomName: "eng",
        seq: 4,
        sender: "triage-bot",
        summary: "@user check PR",
        createdAt: "2026-12-13T08:00:00Z",
      },
    ];

    expect(samples.map(resolveDecisionOwnerProfile)).toEqual([
      "poteto",
      "pr-bot",
      "ops-bot",
      "hermes-bot",
      "sec-bot",
      "triage-bot",
    ]);
  });
});

describe("SidebarRows Hermes Chats summary", () => {
  it("computes target screen, avatar icon bot, fallback, and collapsed waiting counts", async () => {
    const { resolveHermesChatsSummary } = await import(
      "../../client/components/SidebarRows.js"
    );

    const populatedModel: SidebarModel = {
      connection: { kind: "connected", connectedAt: "2026-12-13T08:00:00Z" },
      needsYou: { totalCount: 3, activeTone: "warning" },
      groups: [
        {
          roomId: "rm-eng",
          name: "eng-delivery",
          label: "#eng-delivery",
          members: ["poteto", "pr-bot"],
          isRunning: false,
          waitingCount: 2,
          unreadCount: 0,
          memberCount: 2,
        },
      ],
      servedBots: [
        {
          profile: "poteto",
          title: "Poteto",
          avatarDataUrl: "data:image/png;base64,cG90ZXRv",
          served: true,
          dimmed: false,
          canonicalSessionId: "sess-1",
          isRunning: false,
          waitingCount: 1,
          unreadCount: 0,
        },
      ],
      unservedBots: [],
      bots: [
        {
          profile: "poteto",
          title: "Poteto",
          avatarDataUrl: "data:image/png;base64,cG90ZXRv",
          served: true,
          dimmed: false,
          canonicalSessionId: "sess-1",
          isRunning: false,
          waitingCount: 1,
          unreadCount: 0,
        },
      ],
      rows: [],
    };

    const expanded = resolveHermesChatsSummary(populatedModel, true);
    expect(expanded.iconBot?.profile).toBe("poteto");
    expect(expanded.targetScreen).toEqual({
      screenId: "bot-chat",
      params: { profile: "poteto" },
    });
    expect(expanded.collapsedWaitingCount).toBe(0);
    expect(expanded.fallback).toBeNull();

    const collapsed = resolveHermesChatsSummary(populatedModel, false);
    expect(collapsed.collapsedWaitingCount).toBe(3);

    const emptyModel: SidebarModel = {
      connection: { kind: "connecting", attempt: 1 },
      needsYou: { totalCount: 0, activeTone: "muted" },
      groups: [],
      servedBots: [],
      unservedBots: [],
      bots: [],
      rows: [],
    };
    const emptyCollapsed = resolveHermesChatsSummary(emptyModel, false);
    expect(emptyCollapsed.iconBot).toBeNull();
    expect(emptyCollapsed.targetScreen).toEqual({
      screenId: "needs-you",
      params: {},
    });
    expect(emptyCollapsed.fallback).toEqual({
      label: "Hermes Bots",
      statusText: "connecting",
      tone: "warning",
    });
  });
});

describe("Paseo client DOM/HTML audit", () => {
  it("contains zero HTML tags, DOM globals, className, or onClick in Task 5 component files", () => {
    const auditPattern =
      /document\.|window\.|localStorage|navigator\.|<(div|span|p|a|button|input|textarea|select|option|form|label|img|svg|path|canvas|video|audio|ul|ol|li|h[1-6]|table|thead|tbody|tr|td|th|section|article|header|footer|main|nav|aside|pre|code|strong|em|br|hr)[ />]|<\/[a-z]+>|className=|onClick=/;

    const files = [
      "client/components/BotAvatar.tsx",
      "client/components/SidebarRows.tsx",
      "client/components/WorkspaceBadge.tsx",
      "client/components/DecisionCards.tsx",
    ];

    for (const relPath of files) {
      const content = readFileSync(resolve(process.cwd(), relPath), "utf8");
      expect(content, `${relPath} failed Paseo client DOM/HTML audit`).not.toMatch(
        auditPattern,
      );
    }
  });
});
