import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BotEntry,
  ChatMessage,
  GroupLogEntry,
  GroupRoomSummary,
  RelaySnapshot,
} from "../../shared/types.js";
import type {
  BotSessionStreamHookState,
  GroupRoomStreamHookState,
  RelaySnapshotState,
} from "../../client/hooks/useRelayState.js";
import type { GroupApprovalItem } from "../../client/models/relay-view-models.js";

interface HookSlot {
  value: unknown;
  deps?: readonly unknown[];
}

interface MountedTree {
  type: unknown;
  props: Record<string, unknown>;
  children: MountedNode[];
}

type MountedNode = MountedTree | string | number | boolean | null | undefined;

const hookState = {
  slots: [] as HookSlot[],
  cursor: 0,
  pendingEffects: [] as Array<{ fn: () => unknown; deps?: readonly unknown[]; slotIndex: number }>,
};

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (!prev || !next || prev.length !== next.length) {
    return true;
  }
  return prev.some((item, index) => !Object.is(item, next[index]));
}

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useState: <T>(initial: T | (() => T)) => {
      const idx = hookState.cursor++;
      if (!hookState.slots[idx]) {
        const initValue =
          typeof initial === "function" ? (initial as () => T)() : initial;
        hookState.slots[idx] = { value: initValue };
      }
      const slot = hookState.slots[idx]!;
      const setState = (next: T | ((prev: T) => T)) => {
        slot.value =
          typeof next === "function"
            ? (next as (prev: T) => T)(slot.value as T)
            : next;
      };
      return [slot.value as T, setState] as const;
    },
    useRef: <T>(initial: T) => {
      const idx = hookState.cursor++;
      if (!hookState.slots[idx]) {
        hookState.slots[idx] = { value: { current: initial } };
      }
      return hookState.slots[idx]!.value as { current: T };
    },
    useMemo: <T>(factory: () => T, deps?: readonly unknown[]) => {
      const idx = hookState.cursor++;
      const prev = hookState.slots[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        const computed = factory();
        hookState.slots[idx] = { value: computed, deps };
        return computed;
      }
      return prev.value as T;
    },
    useCallback: <T extends (...args: never[]) => unknown>(
      fn: T,
      deps?: readonly unknown[],
    ) => {
      const idx = hookState.cursor++;
      const prev = hookState.slots[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        hookState.slots[idx] = { value: fn, deps };
        return fn;
      }
      return prev.value as T;
    },
    useEffect: (fn: () => unknown, deps?: readonly unknown[]) => {
      const idx = hookState.cursor++;
      const prev = hookState.slots[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        hookState.pendingEffects.push({ fn, deps, slotIndex: idx });
      }
    },
    useSyncExternalStore: <T>(
      _subscribe: (onStoreChange: () => void) => () => void,
      getSnapshot: () => T,
    ) => getSnapshot(),
  };
});

function makeHostComponent(tag: string) {
  function HostComponent(props: Record<string, unknown>) {
    return { type: tag, props, $$typeof: Symbol.for("react.transitional.element") };
  }
  Object.defineProperty(HostComponent, "displayName", { value: tag });
  return HostComponent;
}

const ViewHost = makeHostComponent("View");
const TextHost = makeHostComponent("Text");
const ImageHost = makeHostComponent("Image");
const PressableHost = makeHostComponent("Pressable");
const ScrollViewHost = makeHostComponent("ScrollView");
const TextInputHost = makeHostComponent("TextInput");
const IconHost = makeHostComponent("Icon");
const MarkdownHost = makeHostComponent("Markdown");
const ModalContentHost = makeHostComponent("Modal.Content");
const ModalHost = Object.assign(makeHostComponent("Modal"), {
  Content: ModalContentHost,
});

const rpcMockHandlers = new Map<string, (input: unknown) => Promise<unknown>>();

vi.mock("react-native", () => ({
  Image: ImageHost,
  Platform: { OS: "web" },
  Pressable: PressableHost,
  ScrollView: ScrollViewHost,
  StyleSheet: {
    create: <T extends Record<string, unknown>>(styles: T): T => styles,
  },
  Text: TextHost,
  TextInput: TextInputHost,
  View: ViewHost,
}));

vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => async (input: unknown) => {
    const handler = rpcMockHandlers.get(contract.name);
    if (handler) {
      return handler(input);
    }
    return {};
  },
  useSettings: () => ({
    status: "ready",
    saving: false,
    saveError: null,
    save: async () => true,
    reset: async () => true,
    reload: async () => undefined,
  }),
  useSubscription: () => ({ status: "live", data: undefined }),
}));

vi.mock("@getpaseo/plugin/client/ui", () => ({
  AgentChat: makeHostComponent("AgentChat"),
  Icon: IconHost,
  Markdown: MarkdownHost,
  Modal: ModalHost,
  ScrollView: ScrollViewHost,
  SettingsAction: makeHostComponent("SettingsAction"),
  SettingsCard: makeHostComponent("SettingsCard"),
  SettingsInput: makeHostComponent("SettingsInput"),
  SettingsSection: makeHostComponent("SettingsSection"),
  SettingsSelect: makeHostComponent("SettingsSelect"),
  SettingsSwitch: makeHostComponent("SettingsSwitch"),
  SidebarRow: makeHostComponent("SidebarRow"),
  SidebarSeparator: makeHostComponent("SidebarSeparator"),
  TextInput: TextInputHost,
  WorkspaceRowBadge: makeHostComponent("WorkspaceRowBadge"),
  useToast: () => ({ show: () => undefined, error: () => undefined }),
}));

const mockState: {
  relaySnapshot: RelaySnapshotState;
  botStream: BotSessionStreamHookState;
  groupStream: GroupRoomStreamHookState;
} = {
  relaySnapshot: {
    snapshot: null,
    status: "live",
    error: null,
    isLoading: false,
    isRefreshing: false,
    refresh: async () => null,
  },
  botStream: {
    profile: "poteto",
    sessionId: "sess-1",
    requestedSessionId: "sess-1",
    revision: 1,
    isRunning: false,
    messages: [],
    pendingPrompts: [],
    hasLoaded: true,
    status: "live",
    error: null,
    retry: () => undefined,
    sendMessage: async () => ({ ok: true, submissionId: "sub-1" }),
  },
  groupStream: {
    roomId: "rm-eng",
    room: null,
    entries: [],
    approvals: [],
    escalation: null,
    hasLoaded: true,
    status: "live",
    error: null,
    retry: () => undefined,
    sendMessage: async () => ({ ok: true, eventId: "ev-1" }),
    stop: async () => ({ ok: true }),
    continueDiscussion: async () => ({ ok: true }),
  },
};

vi.mock("../../client/hooks/useRelayState.js", () => ({
  useRelaySnapshot: () => mockState.relaySnapshot,
  useBotSessionStream: () => mockState.botStream,
  useGroupRoomStream: () => mockState.groupStream,
}));

const THEME: PluginTheme = {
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

function resetHookState(): void {
  hookState.slots = [];
  hookState.cursor = 0;
  hookState.pendingEffects = [];
}

function expandNode(node: unknown): MountedNode | MountedNode[] {
  if (
    node === null ||
    node === undefined ||
    typeof node === "string" ||
    typeof node === "number" ||
    typeof node === "boolean"
  ) {
    return node;
  }
  if (Array.isArray(node)) {
    return node.flatMap((child) => {
      const expanded = expandNode(child);
      return Array.isArray(expanded) ? expanded : [expanded];
    });
  }
  if (typeof node === "object" && "type" in node && "props" in node) {
    const element = node as { type: unknown; props: Record<string, unknown> };
    if (typeof element.type === "function") {
      const fn = element.type as (props: Record<string, unknown>) => unknown;
      if (fn === ModalHost) {
        if (!element.props.open) {
          return null;
        }
        const expanded = expandNode(element.props.children);
        return {
          type: fn,
          props: element.props,
          children: Array.isArray(expanded) ? expanded : [expanded],
        };
      }
      if (
        fn === ViewHost ||
        fn === TextHost ||
        fn === ImageHost ||
        fn === PressableHost ||
        fn === ScrollViewHost ||
        fn === TextInputHost ||
        fn === IconHost ||
        fn === MarkdownHost ||
        fn === ModalContentHost
      ) {
        const rawChildren = element.props.children;
        const expanded = expandNode(rawChildren);
        return {
          type: fn,
          props: element.props,
          children: Array.isArray(expanded) ? expanded : [expanded],
        };
      }
      const next = fn(element.props);
      return expandNode(next);
    }
  }
  return null;
}

function renderWithHooks(renderFn: () => unknown): MountedTree {
  hookState.cursor = 0;
  hookState.pendingEffects = [];
  const raw = renderFn();
  const tree = expandNode(raw);
  for (const effect of hookState.pendingEffects) {
    hookState.slots[effect.slotIndex] = { value: undefined, deps: effect.deps };
    effect.fn();
  }
  if (!tree || Array.isArray(tree) || typeof tree !== "object") {
    throw new Error("Expected mounted tree root");
  }
  return tree;
}

function findNodes(
  node: MountedNode | MountedNode[],
  predicate: (tree: MountedTree) => boolean,
): MountedTree[] {
  if (!node) return [];
  if (Array.isArray(node)) {
    return node.flatMap((child) => findNodes(child, predicate));
  }
  if (typeof node !== "object") return [];
  const matches = predicate(node) ? [node] : [];
  return [...matches, ...findNodes(node.children, predicate)];
}

function collectText(node: MountedNode | MountedNode[]): string {
  if (node === null || node === undefined || typeof node === "boolean") {
    return "";
  }
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(collectText).join(" ");
  }
  if (node.type === TextHost) {
    return node.children.map(collectText).join("");
  }
  return collectText(node.children);
}

function flattenStyle(style: unknown): Record<string, unknown> {
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.map(flattenStyle));
  }
  if (style && typeof style === "object") {
    return { ...style };
  }
  return {};
}

function makeBot(overrides: Partial<BotEntry> = {}): BotEntry {
  return {
    connectionId: "zotDebian",
    profile: "poteto",
    title: "Poteto",
    served: true,
    canonicalSessionId: "sess-1",
    isRunning: false,
    unreadCount: 0,
    waitingCount: 0,
    sessions: [
      {
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "sess-1",
        title: "Bot Chat",
        isCanonicalBotChat: true,
        updatedAt: "2026-12-13T09:00:00Z",
        isRunning: false,
        unreadCount: 0,
      },
      {
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "sess-2",
        title: "Second thread",
        isCanonicalBotChat: false,
        updatedAt: "2026-12-13T08:00:00Z",
        isRunning: false,
        unreadCount: 0,
      },
    ],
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
    updatedAt: "2026-12-13T09:00:00Z",
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<RelaySnapshot> = {}): RelaySnapshot {
  return {
    connection: { kind: "connected", connectedAt: "2026-12-13T09:00:00Z" },
    bots: [makeBot()],
    groups: [makeGroup()],
    workers: [],
    needsYou: [],
    ...overrides,
  };
}

function makeScreenProps(
  params: Record<string, string> = {},
  compact = true,
): PluginScreenProps {
  return {
    host: { id: "zotDebian", label: "zotDebian" },
    theme: THEME,
    layout: { compact, platform: "web" },
    params,
    openScreen: vi.fn(),
  };
}

describe("Final review fix wave component behavior", () => {
  beforeEach(() => {
    resetHookState();
    rpcMockHandlers.clear();
    const snapshot = makeSnapshot();
    mockState.relaySnapshot = {
      snapshot,
      status: "live",
      error: null,
      isLoading: false,
      isRefreshing: false,
      refresh: async () => snapshot,
    };
    mockState.botStream = {
      profile: "poteto",
      sessionId: "sess-1",
      requestedSessionId: "sess-1",
      revision: 1,
      isRunning: false,
      messages: [],
      pendingPrompts: [],
      hasLoaded: true,
      status: "live",
      error: null,
      retry: () => undefined,
      sendMessage: async () => ({ ok: true, submissionId: "sub-1" }),
    };
    mockState.groupStream = {
      roomId: "rm-eng",
      room: makeGroup(),
      entries: [],
      approvals: [],
      escalation: null,
      hasLoaded: true,
      status: "live",
      error: null,
      retry: () => undefined,
      sendMessage: async () => ({ ok: true, eventId: "ev-1" }),
      stop: async () => ({ ok: true }),
      continueDiscussion: async () => ({ ok: true }),
    };
  });

  it("keeps positive minWidth: 200 on headerLeft while preserving flex: 1, minWidth: 0 on title blocks in GroupChatScreen and BotChatScreen", async () => {
    const { GroupChatScreen } = await import("../../client/screens/GroupChatScreen.js");
    const { BotChatScreen } = await import("../../client/screens/BotChatScreen.js");

    const groupTree = renderWithHooks(() =>
      GroupChatScreen(makeScreenProps({ roomId: "rm-eng" })),
    );
    const groupHeaderLeft = findNodes(
      groupTree,
      (node) =>
        node.type === ViewHost &&
        flattenStyle(node.props.style).minWidth === 200 &&
        collectText(node).includes("#eng-delivery"),
    );
    expect(groupHeaderLeft).toHaveLength(1);
    const groupTitleBlock = findNodes(
      groupHeaderLeft[0]!,
      (node) =>
        node.type === ViewHost &&
        flattenStyle(node.props.style).flex === 1 &&
        flattenStyle(node.props.style).minWidth === 0 &&
        collectText(node).includes("#eng-delivery"),
    );
    expect(groupTitleBlock.length).toBeGreaterThanOrEqual(1);

    resetHookState();

    const botTree = renderWithHooks(() =>
      BotChatScreen(makeScreenProps({ profile: "poteto", sessionId: "sess-1" })),
    );
    const botHeaderLeft = findNodes(
      botTree,
      (node) =>
        node.type === ViewHost &&
        flattenStyle(node.props.style).minWidth === 200 &&
        collectText(node).includes("Poteto"),
    );
    expect(botHeaderLeft).toHaveLength(1);
    const botIdentityBlock = findNodes(
      botHeaderLeft[0]!,
      (node) =>
        node.type === ViewHost &&
        flattenStyle(node.props.style).flex === 1 &&
        flattenStyle(node.props.style).minWidth === 0 &&
        collectText(node).includes("Poteto"),
    );
    expect(botIdentityBlock.length).toBeGreaterThanOrEqual(1);
  });

  it("keeps unresolved group approvals older than 80 items actionable at the bottom and avoids duplicating on Load earlier", async () => {
    const { GroupTimelineFeed } = await import("../../client/components/ChatTimeline.js");
    const { buildBotsByProfileMap } = await import("../../client/components/BotAvatar.js");

    const oldApproval: GroupApprovalItem = {
      id: "need:appr-old",
      kind: "group_approval",
      connectionId: "zotDebian",
      roomId: "rm-eng",
      roomName: "eng-delivery",
      approvalId: "appr-old",
      memberProfile: "poteto",
      taskId: "task-1",
      executionGeneration: 1,
      commandOrDetail: "rm -rf build",
      createdAt: "2026-12-13T14:00:00.000Z",
    };

    const entries: GroupLogEntry[] = [
      {
        id: "e-appr-old",
        roomId: "rm-eng",
        seq: 1,
        kind: "approval_request",
        approvalId: "appr-old",
        memberProfile: "poteto",
        taskId: "task-1",
        executionGeneration: 1,
        commandOrDetail: "rm -rf build",
        resolved: false,
        createdAt: "2026-12-13T14:00:00.000Z",
      },
      ...Array.from({ length: 82 }, (_, index): GroupLogEntry => ({
        id: `e-msg-${index + 1}`,
        roomId: "rm-eng",
        seq: index + 2,
        kind: "message",
        sender: "poteto",
        senderRole: "bot",
        text: `Group message ${index + 1}`,
        mentions: [],
        isUserEscalation: false,
        createdAt: `2026-12-13T14:${String(1 + Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}.000Z`,
      })),
    ];

    const inlineApprovalsById = new Map([[oldApproval.approvalId, oldApproval]]);
    const botsByProfile = buildBotsByProfileMap([makeBot()]);

    const renderFeed = () =>
      GroupTimelineFeed({
        targetKey: "rm-eng",
        entries,
        inlineApprovalsById,
        trailingApprovals: [],
        escalation: null,
        inlineDecisions: [],
        botsByProfile,
        compact: false,
        theme: THEME,
      });

    const initialTree = renderWithHooks(renderFeed);
    const approveOnceButtons = findNodes(
      initialTree,
      (node) =>
        node.type === PressableHost &&
        node.props.accessibilityLabel === "Allow Once",
    );
    expect(approveOnceButtons).toHaveLength(1);
    expect(collectText(initialTree)).toContain("rm -rf build");

    const loadMoreBtn = findNodes(
      initialTree,
      (node) =>
        node.type === PressableHost &&
        typeof node.props.accessibilityLabel === "string" &&
        node.props.accessibilityLabel.startsWith("Load earlier messages"),
    );
    expect(loadMoreBtn).toHaveLength(1);
    (loadMoreBtn[0]!.props.onPress as () => void)();

    const expandedTree = renderWithHooks(renderFeed);
    const approveButtonsAfterExpand = findNodes(
      expandedTree,
      (node) =>
        node.type === PressableHost &&
        node.props.accessibilityLabel === "Allow Once",
    );
    expect(approveButtonsAfterExpand).toHaveLength(1);
  });

  it("ungroups the first visible message after tail slicing in both BotTimelineFeed and GroupTimelineFeed", async () => {
    const { BotTimelineFeed, GroupTimelineFeed } = await import(
      "../../client/components/ChatTimeline.js"
    );
    const { buildBotsByProfileMap } = await import("../../client/components/BotAvatar.js");

    const botsByProfile = buildBotsByProfileMap([
      makeBot({ profile: "poteto", title: "Poteto", avatarDataUrl: "data:image/png;base64,AAA" }),
    ]);

    const botMessages: ChatMessage[] = Array.from({ length: 85 }, (_, index) => ({
      id: `bm-${index + 1}`,
      kind: "assistant",
      text: `Bot line ${index + 1}`,
      createdAt: `2026-12-13T14:00:${String(index % 60).padStart(2, "0")}.000Z`,
    }));

    const botTree = renderWithHooks(() =>
      BotTimelineFeed({
        targetKey: "poteto:sess-1",
        profile: "poteto",
        bot: makeBot({ title: "Poteto", avatarDataUrl: "data:image/png;base64,AAA" }),
        botsByProfile,
        messages: botMessages,
        pendingPrompts: [],
        inlineDecisions: [],
        compact: false,
        theme: THEME,
      }),
    );

    const botAvatars = findNodes(
      botTree,
      (node) =>
        node.type === ImageHost && node.props.accessibilityLabel === "Poteto avatar",
    );
    expect(botAvatars.length).toBeGreaterThanOrEqual(1);
    expect(collectText(botTree)).toContain("Poteto");

    resetHookState();

    const groupEntries: GroupLogEntry[] = Array.from({ length: 85 }, (_, index) => ({
      id: `ge-${index + 1}`,
      roomId: "rm-eng",
      seq: index + 1,
      kind: "message",
      sender: "poteto",
      senderRole: "bot",
      text: `Group line ${index + 1}`,
      mentions: [],
      isUserEscalation: false,
      createdAt: `2026-12-13T14:00:${String(index % 60).padStart(2, "0")}.000Z`,
    }));

    const groupTree = renderWithHooks(() =>
      GroupTimelineFeed({
        targetKey: "rm-eng",
        entries: groupEntries,
        inlineApprovalsById: new Map(),
        trailingApprovals: [],
        escalation: null,
        inlineDecisions: [],
        botsByProfile,
        compact: false,
        theme: THEME,
      }),
    );

    const groupAvatars = findNodes(
      groupTree,
      (node) =>
        node.type === ImageHost && node.props.accessibilityLabel === "Poteto avatar",
    );
    expect(groupAvatars.length).toBeGreaterThanOrEqual(1);
    expect(collectText(groupTree)).toContain("Poteto");
  });

  it("renders mention chips on grouped user messages without repeating sender label", async () => {
    const { GroupTimelineFeed } = await import("../../client/components/ChatTimeline.js");
    const { buildBotsByProfileMap } = await import("../../client/components/BotAvatar.js");

    const entries: GroupLogEntry[] = [
      {
        id: "u-1",
        roomId: "rm-eng",
        seq: 1,
        kind: "message",
        sender: "Alice",
        senderRole: "user",
        text: "First note",
        mentions: [],
        isUserEscalation: false,
        createdAt: "2026-12-13T14:00:00.000Z",
      },
      {
        id: "u-2",
        roomId: "rm-eng",
        seq: 2,
        kind: "message",
        sender: "Alice",
        senderRole: "user",
        text: "Second grouped note",
        mentions: ["poteto"],
        isUserEscalation: false,
        createdAt: "2026-12-13T14:00:20.000Z",
      },
    ];

    const tree = renderWithHooks(() =>
      GroupTimelineFeed({
        targetKey: "rm-eng",
        entries,
        inlineApprovalsById: new Map(),
        trailingApprovals: [],
        escalation: null,
        inlineDecisions: [],
        botsByProfile: buildBotsByProfileMap([makeBot()]),
        compact: false,
        theme: THEME,
      }),
    );

    const fullText = collectText(tree);
    expect(fullText).toContain("@poteto");
    expect(fullText.match(/Alice/g)).toHaveLength(1);
  });

  it("clears stale sendError when switching sessions via onSelectSession in BotChatScreen", async () => {
    const { BotChatScreen } = await import("../../client/screens/BotChatScreen.js");

    mockState.botStream = {
      ...mockState.botStream,
      sendMessage: async () => {
        throw new Error("Gateway rejected message");
      },
    };

    const renderBot = () =>
      BotChatScreen(makeScreenProps({ profile: "poteto", sessionId: "sess-1" }, false));

    const initialTree = renderWithHooks(renderBot);
    const sendBtn = findNodes(
      initialTree,
      (node) =>
        node.type === PressableHost && node.props.accessibilityLabel === "Send",
    );
    const input = findNodes(
      initialTree,
      (node) => node.type === TextInputHost && typeof node.props.onChangeText === "function",
    );
    expect(sendBtn).toHaveLength(1);
    expect(input.length).toBeGreaterThanOrEqual(1);

    (input[input.length - 1]!.props.onChangeText as (value: string) => void)("hello");
    const afterDraftTree = renderWithHooks(renderBot);
    const activeSendBtn = findNodes(
      afterDraftTree,
      (node) =>
        node.type === PressableHost && node.props.accessibilityLabel === "Send",
    );
    await (activeSendBtn[0]!.props.onPress as () => Promise<void>)();

    const errorTree = renderWithHooks(renderBot);
    expect(collectText(errorTree)).toContain("Gateway rejected message");

    const sessionTwoBtn = findNodes(
      errorTree,
      (node) =>
        node.type === PressableHost && node.props.accessibilityLabel === "Second thread",
    );
    expect(sessionTwoBtn.length).toBeGreaterThanOrEqual(1);
    (sessionTwoBtn[0]!.props.onPress as () => void)();

    const switchedTree = renderWithHooks(renderBot);
    expect(collectText(switchedTree)).not.toContain("Gateway rejected message");
  });

  it("updates AvatarCircle accessibilityLabel through getBotIconComponent when title changes with same initial", async () => {
    const { clearAvatarIconCacheForTests, getBotIconComponent } = await import(
      "../../client/components/BotAvatar.js"
    );
    clearAvatarIconCacheForTests();

    const firstIcon = getBotIconComponent({
      profile: "poteto",
      title: "Poteto",
      avatarDataUrl: "data:image/png;base64,AAA",
      surfaceColor: THEME.colors.surface2,
      borderColor: THEME.colors.border,
      foregroundColor: THEME.colors.foreground,
      accentColor: THEME.colors.accent,
    });
    const renamedIcon = getBotIconComponent({
      profile: "poteto",
      title: "Poteto Prime",
      avatarDataUrl: "data:image/png;base64,AAA",
      surfaceColor: THEME.colors.surface2,
      borderColor: THEME.colors.border,
      foregroundColor: THEME.colors.foreground,
      accentColor: THEME.colors.accent,
    });

    const firstMounted = renderWithHooks(() =>
      createElement(firstIcon, { size: 20, color: THEME.colors.foreground }),
    );
    resetHookState();
    const renamedMounted = renderWithHooks(() =>
      createElement(renamedIcon, { size: 20, color: THEME.colors.foreground }),
    );

    const firstImg = findNodes(firstMounted, (n) => n.type === ImageHost)[0];
    const renamedImg = findNodes(renamedMounted, (n) => n.type === ImageHost)[0];
    expect(firstImg?.props.accessibilityLabel).toBe("Poteto avatar");
    expect(renamedImg?.props.accessibilityLabel).toBe("Poteto Prime avatar");
  });

  it("creates a new bot session from the sidebar button and creates a new group room from the modal", async () => {
    const { BotChatScreen } = await import("../../client/screens/BotChatScreen.js");
    const {
      RPC_CREATE_BOT_SESSION,
      RPC_CREATE_GROUP,
    } = await import("../../shared/contracts.js");

    const prBot = makeBot({
      profile: "pr-bot",
      title: "PR Bot",
      canonicalSessionId: "sess-pr",
      sessions: [],
    });
    const snapshot = makeSnapshot({
      bots: [makeBot(), prBot],
    });
    mockState.relaySnapshot = {
      ...mockState.relaySnapshot,
      snapshot,
    };

    const createSessionCalls: unknown[] = [];
    const createGroupCalls: unknown[] = [];
    rpcMockHandlers.set(RPC_CREATE_BOT_SESSION.name, async (input) => {
      createSessionCalls.push(input);
      return {
        session: {
          connectionId: "zotDebian",
          profile: "poteto",
          sessionId: "sess-created-42",
          title: "New chat",
          isCanonicalBotChat: false,
          updatedAt: "2026-12-13T10:00:00Z",
          isRunning: false,
          unreadCount: 0,
          messageCount: 0,
        },
      };
    });
    rpcMockHandlers.set(RPC_CREATE_GROUP.name, async (input) => {
      createGroupCalls.push(input);
      return {
        room: {
          connectionId: "zotDebian",
          roomId: "rm-new-7",
          name: "Poteto, PR Bot",
          members: ["poteto", "pr-bot"],
          isRunning: false,
          unreadCount: 0,
          waitingCount: 0,
          updatedAt: "2026-12-13T10:01:00Z",
        },
      };
    });

    const props = makeScreenProps({ profile: "poteto", sessionId: "sess-1" }, false);
    const renderBot = () => BotChatScreen(props);

    const tree1 = renderWithHooks(renderBot);
    const newSessionBtn = findNodes(
      tree1,
      (node) =>
        node.type === PressableHost && node.props.accessibilityLabel === "New session",
    );
    expect(newSessionBtn.length).toBeGreaterThanOrEqual(1);
    (newSessionBtn[0]!.props.onPress as () => void)();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(createSessionCalls).toEqual([{ profile: "poteto" }]);
    const tree2 = renderWithHooks(renderBot);
    expect(collectText(tree2)).toContain("sess-created-42");

    // Open New Group modal, pick @pr-bot (@poteto is pre-selected via open effect), and submit.
    const newGroupBtn = findNodes(
      tree2,
      (node) =>
        node.type === PressableHost && node.props.accessibilityLabel === "New group",
    );
    expect(newGroupBtn.length).toBeGreaterThanOrEqual(1);
    (newGroupBtn[0]!.props.onPress as () => void)();

    // First render triggers the modal open effect that pre-selects @poteto.
    renderWithHooks(renderBot);
    const modalOpenTree = renderWithHooks(renderBot);
    const prCheckbox = findNodes(
      modalOpenTree,
      (node) =>
        node.type === PressableHost &&
        node.props.accessibilityLabel === "Select PR Bot (@pr-bot)",
    );
    expect(prCheckbox).toHaveLength(1);
    (prCheckbox[0]!.props.onPress as () => void)();

    const modalReadyTree = renderWithHooks(renderBot);
    const createGroupSubmit = findNodes(
      modalReadyTree,
      (node) =>
        node.type === PressableHost && node.props.accessibilityLabel === "Create group",
    );
    expect(createGroupSubmit).toHaveLength(1);
    expect(createGroupSubmit[0]!.props.disabled).toBe(false);
    (createGroupSubmit[0]!.props.onPress as () => void)();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(createGroupCalls).toEqual([
      { name: "Poteto, PR Bot", members: ["poteto", "pr-bot"] },
    ]);
    expect(props.openScreen).toHaveBeenCalledWith({
      screenId: "group-chat",
      params: { roomId: "rm-new-7", roomName: "Poteto, PR Bot" },
    });
  });
});
