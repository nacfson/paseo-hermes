import type {
  OwnedSubscription,
  PaseoAgent,
  PaseoAgentListOptions,
  PaseoAgentListResult,
  PaseoApi,
  PaseoWorkspace,
  PaseoWorkspaceListOptions,
  PaseoWorkspaceListResult,
} from "@getpaseo/client";
import type {
  PluginRpcContract,
  PluginSubscriptionContract,
  SettingsDefinition,
} from "@getpaseo/plugin";
import type {
  PluginHandlerContext,
  PluginHookContext,
  PluginHookPayload,
  PluginHookResult,
  PluginHooks,
  PluginServerContext,
  PluginSettings,
  PluginSettingsState,
  PluginSubscriptionContext,
} from "@getpaseo/plugin/server";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import type { ProjectPlacementPayload } from "@getpaseo/protocol/messages";
import { describe, expect, it, vi } from "vitest";
import type { ZodType, input as ZodInput, output as ZodOutput } from "zod";
import contribute, { createServerPlugin, type HermesClientLike } from "../../../index.server.js";
import type { HermesClientConfig, HermesGatewayEvent } from "../../../server/hermes/client.js";
import { RelayCoordinator, type SyncNotifier } from "../../../server/relay/coordinator.js";
import {
  isAllowOnceResolution,
  PaseoRelayBridge,
} from "../../../server/relay/paseo-bridge.js";
import {
  DEFAULT_SETTINGS,
  RELAY_SETTINGS,
  RPC_ANSWER_PASEO_QUESTION,
  RPC_CREATE_BOT_SESSION,
  RPC_CREATE_GROUP,
  RPC_DISMISS_ESCALATION,
  RPC_GET_SNAPSHOT,
  RPC_GROUP_CONTROL,
  RPC_RECONNECT_HERMES,
  RPC_RESOLVE_GROUP_APPROVAL,
  RPC_RESOLVE_HERMES_PROMPT,
  RPC_RESOLVE_PASEO_PERMISSION,
  RPC_SEND_BOT_MESSAGE,
  RPC_SEND_GROUP_MESSAGE,
  SUB_BOT_SESSION,
  SUB_GROUP_ROOM,
  SUB_RELAY_STATE,
} from "../../../shared/contracts.js";
import type {
  BotEntry,
  ConnectionStatus,
  GroupLogEntry,
  GroupRoomSummary,
  NeedsYouItem,
  PluginSettingsValues,
} from "../../../shared/types.js";

function notImplemented(name: string): never {
  throw new Error(`Not implemented in mock: ${name}`);
}

function makeAgentSnapshot(overrides: Partial<PaseoAgent> = {}): PaseoAgent {
  return {
    id: "agent-1",
    provider: "antigravity",
    cwd: "/srv/repo/worktrees/feat-relay",
    workspaceId: "ws-1",
    model: "gemini-3-pro",
    createdAt: "2026-12-13T08:00:00.000Z",
    updatedAt: "2026-12-13T08:05:00.000Z",
    lastUserMessageAt: "2026-12-13T08:04:00.000Z",
    status: "running",
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: "default",
    availableModes: [{ id: "default", label: "Default" }],
    pendingPermissions: [],
    persistence: null,
    title: "Implement relay bridge",
    labels: {},
    ...overrides,
  };
}

function makeWorkspace(overrides: Partial<PaseoWorkspace> = {}): PaseoWorkspace {
  return {
    id: "ws-1",
    projectId: "proj-1",
    projectDisplayName: "paseo-hermes",
    projectRootPath: "/srv/repo",
    workspaceDirectory: "/srv/repo/worktrees/feat-relay",
    projectKind: "git",
    workspaceKind: "worktree",
    name: "feat-relay",
    branch: "feat/relay",
    archivingAt: null,
    status: "running",
    statusEnteredAt: "2026-12-13T08:00:00.000Z",
    activityAt: "2026-12-13T08:05:00.000Z",
    diffStat: { additions: 42, deletions: 7 },
    scripts: [],
    gitRuntime: {
      currentBranch: "feat/relay",
      remoteUrl: null,
      isPaseoOwnedWorktree: true,
      isDirty: true,
    },
    githubRuntime: null,
    ...overrides,
  };
}

function makeProjectPlacement(branch: string | null = "feat/relay"): ProjectPlacementPayload {
  return {
    projectKey: "proj-1",
    projectName: "paseo-hermes",
    workspaceName: "feat-relay",
    checkout:
      branch === null
        ? {
            cwd: "/srv/repo",
            isGit: false,
            currentBranch: null,
            remoteUrl: null,
            worktreeRoot: null,
            isPaseoOwnedWorktree: false,
            mainRepoRoot: null,
          }
        : {
            cwd: "/srv/repo/worktrees/feat-relay",
            isGit: true,
            currentBranch: branch,
            remoteUrl: null,
            worktreeRoot: "/srv/repo/worktrees/feat-relay",
            isPaseoOwnedWorktree: true,
            mainRepoRoot: "/srv/repo",
          },
  };
}

interface MockPaseoHarness {
  readonly api: PaseoApi;
  readonly agents: Map<string, PaseoAgent>;
  readonly workspaces: Map<string, PaseoWorkspace>;
  readonly respondToPermissionMock: ReturnType<
    typeof vi.fn<
      (
        agentId: string,
        opts: Parameters<ReturnType<PaseoApi["agents"]["ref"]>["respondToPermission"]>[0],
      ) => Promise<void>
    >
  >;
  readonly sendPromptMock: ReturnType<
    typeof vi.fn<(agentId: string, text: string) => Promise<void>>
  >;
}

function createMockPaseoApi(initial?: {
  agents?: readonly PaseoAgent[];
  workspaces?: readonly PaseoWorkspace[];
}): MockPaseoHarness {
  const agents = new Map<string, PaseoAgent>(
    (initial?.agents ?? []).map((agent) => [agent.id, agent]),
  );
  const workspaces = new Map<string, PaseoWorkspace>(
    (initial?.workspaces ?? []).map((workspace) => [workspace.id, workspace]),
  );

  const respondToPermissionMock = vi.fn<
    (
      agentId: string,
      opts: Parameters<ReturnType<PaseoApi["agents"]["ref"]>["respondToPermission"]>[0],
    ) => Promise<void>
  >(async () => undefined);
  const sendPromptMock = vi.fn<(agentId: string, text: string) => Promise<void>>(
    async () => undefined,
  );

  const makeAgentHandle = (
    agentOrId: string | PaseoAgent,
  ): ReturnType<PaseoApi["agents"]["ref"]> => {
    const id = typeof agentOrId === "string" ? agentOrId : agentOrId.id;
    return {
      id,
      address: { serverId: "srv_test", agentId: id },
      get workspaceId() {
        return agents.get(id)?.workspaceId ?? null;
      },
      get cwd() {
        return agents.get(id)?.cwd ?? null;
      },
      get status() {
        return agents.get(id)?.status ?? null;
      },
      get capabilities() {
        return agents.get(id)?.capabilities ?? null;
      },
      get availableModes() {
        return agents.get(id)?.availableModes ?? null;
      },
      get pendingPermissions() {
        return agents.get(id)?.pendingPermissions ?? null;
      },
      get activeTurn() {
        return agents.get(id)?.activeTurn ?? null;
      },
      get lastUsage() {
        return agents.get(id)?.lastUsage ?? null;
      },
      get lastError() {
        return agents.get(id)?.lastError ?? null;
      },
      get features() {
        return agents.get(id)?.features ?? null;
      },
      get options() {
        return agents.get(id)?.options ?? null;
      },
      get controls() {
        return agents.get(id)?.controls ?? null;
      },
      get metadata() {
        return agents.get(id)?.metadata ?? null;
      },
      get runtimeInfo() {
        return agents.get(id)?.runtimeInfo ?? null;
      },
      get archivedAt() {
        return agents.get(id)?.archivedAt ?? null;
      },
      timeline: {
        append: async () => ({ seq: 1, epoch: "e1" }),
        refetch: () => notImplemented("timeline.refetch"),
        subscribe: () => notImplemented("timeline.subscribe"),
      },
      backgroundWork: {
        stop: async () => undefined,
        list: async () => [],
        subscribe: () => () => undefined,
      },
      queue: {
        list: () => notImplemented("queue.list"),
        withdraw: () => notImplemented("queue.withdraw"),
        promote: () => notImplemented("queue.promote"),
        subscribe: () => () => undefined,
      },
      current: () => agents.get(id) ?? null,
      refresh: async () => {
        const agent = agents.get(id);
        if (!agent) {
          return null;
        }
        const ws = agent.workspaceId ? workspaces.get(agent.workspaceId) : undefined;
        return {
          agent,
          project: makeProjectPlacement(ws?.gitRuntime?.currentBranch ?? ws?.branch ?? null),
        };
      },
      reload: async () => null,
      send: async (text) => sendPromptMock(id, text),
      respondToPermission: async (opts) => respondToPermissionMock(id, opts),
      setOptions: async () => undefined,
      setMetadata: async () => undefined,
      run: () => notImplemented("agent.run"),
      waitForFinish: () => notImplemented("agent.waitForFinish"),
      commands: () => notImplemented("agent.commands"),
      archive: async () => ({ archivedAt: new Date().toISOString() }),
      detach: async () => undefined,
      subscribe: () => () => undefined,
    };
  };

  const makeWorkspaceHandle = (
    workspaceOrId: string | PaseoWorkspace,
  ): ReturnType<PaseoApi["workspaces"]["ref"]> => {
    const id = typeof workspaceOrId === "string" ? workspaceOrId : workspaceOrId.id;
    return {
      id,
      get projectId() {
        return workspaces.get(id)?.projectId ?? null;
      },
      get directory() {
        return workspaces.get(id)?.workspaceDirectory ?? null;
      },
      get name() {
        return workspaces.get(id)?.name ?? null;
      },
      get status() {
        return workspaces.get(id)?.status ?? null;
      },
      get metadata() {
        return workspaces.get(id)?.metadata ?? null;
      },
      agents: {
        create: async () => makeAgentHandle(id),
      },
      terminals: {
        create: () => notImplemented("workspace.terminals.create"),
        list: () => notImplemented("workspace.terminals.list"),
      },
      current: () => workspaces.get(id) ?? null,
      refresh: async () => workspaces.get(id) ?? null,
      setTitle: async (title) => ({ title }),
      setMetadata: async () => undefined,
      setPinned: async () => ({ pinnedAt: null }),
      setLabel: async () => ({ labels: [] }),
      setBaseBranch: async ({ baseRef }) => ({ baseRef }),
      archive: async () => ({
        requestId: "r1",
        workspaceId: id,
        archivedAt: null,
        error: null,
      }),
      subscribe: () => () => undefined,
    };
  };

  function listWorkspaces(
    options: PaseoWorkspaceListOptions & { subscribe: {} },
  ): Promise<
    PaseoWorkspaceListResult & {
      subscriptionId: string;
      subscription: OwnedSubscription<PaseoWorkspaceListResult>;
    }
  >;
  function listWorkspaces(options?: PaseoWorkspaceListOptions): Promise<PaseoWorkspaceListResult>;
  function listWorkspaces(
    options?: PaseoWorkspaceListOptions & { subscribe?: {} },
  ): Promise<PaseoWorkspaceListResult> {
    if (options?.subscribe) {
      return notImplemented("workspaces.list(subscribe)");
    }
    return Promise.resolve({
      requestId: "ws-list",
      entries: [...workspaces.values()],
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
  }

  function listAgents(
    options: PaseoAgentListOptions & { subscribe: {} },
  ): Promise<
    PaseoAgentListResult & {
      subscriptionId: string;
      subscription: OwnedSubscription<PaseoAgentListResult>;
    }
  >;
  function listAgents(options?: PaseoAgentListOptions): Promise<PaseoAgentListResult>;
  function listAgents(
    options?: PaseoAgentListOptions & { subscribe?: {} },
  ): Promise<PaseoAgentListResult> {
    if (options?.subscribe) {
      return notImplemented("agents.list(subscribe)");
    }
    return Promise.resolve({
      requestId: "agent-list",
      entries: [...agents.values()].map((agent) => {
        const ws = agent.workspaceId ? workspaces.get(agent.workspaceId) : undefined;
        return {
          agent,
          project: makeProjectPlacement(ws?.gitRuntime?.currentBranch ?? ws?.branch ?? null),
        };
      }),
      pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
    });
  }

  const api: PaseoApi = {
    hosts: {
      list: () => notImplemented("hosts.list"),
      observe: () => notImplemented("hosts.observe"),
      add: () => notImplemented("hosts.add"),
      update: () => notImplemented("hosts.update"),
      remove: () => notImplemented("hosts.remove"),
      client: () => notImplemented("hosts.client"),
    },
    dispose: async () => undefined,
    observeEvents: () => notImplemented("observeEvents"),
    terminals: {
      create: () => notImplemented("terminals.create"),
      list: () => notImplemented("terminals.list"),
      ref: () => notImplemented("terminals.ref"),
    },
    workspaces: {
      list: listWorkspaces,
      ref: makeWorkspaceHandle,
      open: async () => makeWorkspaceHandle("ws-1"),
      create: async () => makeWorkspaceHandle("ws-1"),
      archive: async (ws) => ({
        requestId: "r1",
        workspaceId: typeof ws === "string" ? ws : ws.id,
        archivedAt: null,
        error: null,
      }),
      subscribe: () => () => undefined,
    },
    projects: {
      list: async () => ({ requestId: "proj-list", projects: [] }),
      subscribe: () => () => undefined,
    },
    agents: {
      list: listAgents,
      ref: makeAgentHandle,
      create: async () => makeAgentHandle("agent-1"),
      subscribe: () => () => undefined,
    },
    providers: {
      listModels: () => notImplemented("providers.listModels"),
      listModes: () => notImplemented("providers.listModes"),
      listControls: () => notImplemented("providers.listControls"),
      listFeatures: () => notImplemented("providers.listFeatures"),
      listAvailable: () => notImplemented("providers.listAvailable"),
      snapshot: () => notImplemented("providers.snapshot"),
      waitForReady: () => notImplemented("providers.waitForReady"),
      refresh: () => notImplemented("providers.refresh"),
      diagnostic: () => notImplemented("providers.diagnostic"),
      listUsage: () => notImplemented("providers.listUsage"),
      subscribe: () => () => undefined,
    },
    config: {
      get: () => notImplemented("config.get"),
      patch: () => notImplemented("config.patch"),
    },
  };

  return {
    api,
    agents,
    workspaces,
    respondToPermissionMock,
    sendPromptMock,
  };
}

type StoredHookInvoker = (payload: unknown, context: PluginHookContext) => Promise<unknown>;
type StoredRpcInvoker = (input: unknown, context: PluginHandlerContext) => Promise<unknown>;
type StoredSubscriptionInvoker = (
  input: unknown,
  context: {
    paseo: PaseoApi;
    push: (event: unknown) => Promise<void>;
    signal: AbortSignal;
  },
) => void | Promise<void>;

type HookHandler<Name extends keyof PluginHooks> = (
  payload: PluginHookPayload<Name>,
  context: PluginHookContext,
) => Promise<PluginHookResult<Name>>;

interface MockServerHarness {
  readonly server: PluginServerContext;
  readonly hookDisposers: Array<{ readonly name: string; readonly disposed: boolean }>;
  readonly rpcHandlers: Map<string, StoredRpcInvoker>;
  readonly subscriptionHandlers: Map<string, StoredSubscriptionInvoker>;
  readonly registeredSettingsIds: string[];
  emitHook<Name extends keyof PluginHooks>(
    name: Name,
    payload: PluginHookPayload<Name>,
    paseo?: PaseoApi,
  ): Promise<void>;
  invokeRpc<I extends ZodType, O extends ZodType>(
    contract: PluginRpcContract<I, O>,
    input: ZodInput<I>,
    paseo?: PaseoApi,
  ): Promise<ZodOutput<O>>;
  startSubscription<I extends ZodType, E extends ZodType>(
    contract: PluginSubscriptionContract<I, E>,
    input: ZodInput<I>,
    paseo?: PaseoApi,
  ): {
    events: Array<ZodOutput<E>>;
    close: () => void;
    closed: Promise<void>;
    waitForEventCount: (count: number) => Promise<void>;
  };
  updateSettings(next: PluginSettingsValues): Promise<void>;
}

function createMockServerContext(
  defaultPaseo: PaseoApi,
  initialSettings: PluginSettingsValues = DEFAULT_SETTINGS,
): MockServerHarness {
  let currentSettings = { ...initialSettings };
  let revision = 1;
  const settingsListeners = new Set<
    (values: PluginSettingsValues, rev: string) => void | Promise<void>
  >();
  const registeredSettingsIds: string[] = [];

  const hooksByName = new Map<string, Set<StoredHookInvoker>>();
  const hookDisposers: Array<{ name: string; disposed: boolean }> = [];
  const rpcHandlers = new Map<string, StoredRpcInvoker>();
  const subscriptionHandlers = new Map<string, StoredSubscriptionInvoker>();

  function registerSettings<Schema extends ZodType>(
    definition: SettingsDefinition<Schema>,
  ): PluginSettings<Schema> {
    registeredSettingsIds.push(definition.id);
    return {
      read: async () => ({
        status: "ready",
        revision: `rev-${revision}`,
        values: definition.schema.parse(currentSettings),
      }),
      subscribe: (listener) => {
        const wrapper = (values: PluginSettingsValues, rev: string) => {
          const parsed = definition.schema.safeParse(values);
          if (parsed.success) {
            return listener({ status: "ready", revision: rev, values: parsed.data });
          }
          return listener({
            status: "invalid",
            revision: rev,
            error: parsed.error.message,
          });
        };
        settingsListeners.add(wrapper);
        return () => {
          settingsListeners.delete(wrapper);
        };
      },
    };
  }

  function addHook<Name extends keyof PluginHooks>(
    name: Name,
    handler: HookHandler<Name>,
  ): () => void {
    const key = String(name);
    let set = hooksByName.get(key);
    if (!set) {
      set = new Set();
      hooksByName.set(key, set);
    }
    const invoker: StoredHookInvoker = (payload, context) =>
      Promise.resolve(Reflect.apply(handler, undefined, [payload, context]));
    set.add(invoker);
    const tracker = { name: key, disposed: false };
    hookDisposers.push(tracker);
    return () => {
      tracker.disposed = true;
      set?.delete(invoker);
    };
  }

  function handle<InputSchema extends ZodType, EventSchema extends ZodType>(
    contract: PluginSubscriptionContract<InputSchema, EventSchema>,
    handler: (
      input: ZodOutput<InputSchema>,
      context: PluginSubscriptionContext<ZodInput<EventSchema>>,
    ) => void | Promise<void>,
  ): void;
  function handle<InputSchema extends ZodType, OutputSchema extends ZodType>(
    contract: PluginRpcContract<InputSchema, OutputSchema>,
    handler: (
      input: ZodOutput<InputSchema>,
      context: PluginHandlerContext,
    ) => ZodInput<OutputSchema> | Promise<ZodInput<OutputSchema>>,
  ): void;
  function handle<InputSchema extends ZodType, PayloadSchema extends ZodType>(
    contract:
      | PluginSubscriptionContract<InputSchema, PayloadSchema>
      | PluginRpcContract<InputSchema, PayloadSchema>,
    handler:
      | ((
          input: ZodOutput<InputSchema>,
          context: PluginSubscriptionContext<ZodInput<PayloadSchema>>,
        ) => void | Promise<void>)
      | ((
          input: ZodOutput<InputSchema>,
          context: PluginHandlerContext,
        ) => ZodInput<PayloadSchema> | Promise<ZodInput<PayloadSchema>>),
  ): void {
    if ("event" in contract) {
      subscriptionHandlers.set(contract.name, async (rawInput, context) => {
        const parsedInput = contract.input.parse(rawInput);
        await Promise.resolve(
          Reflect.apply(handler, undefined, [
            parsedInput,
            {
              paseo: context.paseo,
              signal: context.signal,
              push: async (event: unknown) => {
                contract.event.parse(event);
                await context.push(event);
              },
            },
          ]),
        );
      });
      return;
    }

    rpcHandlers.set(contract.name, async (rawInput, context) => {
      const parsedInput = contract.input.parse(rawInput);
      const result = await Promise.resolve(
        Reflect.apply(handler, undefined, [parsedInput, context]),
      );
      return contract.output.parse(result);
    });
  }

  const server: PluginServerContext = {
    registerSettings,
    addHook,
    on: () => () => undefined,
    before: () => () => undefined,
    handle,
    registerProvider: () => undefined,
    registerUsageSource: () => undefined,
    registerWorktreeManager: () => () => undefined,
    registerTunnelProvider: () => () => undefined,
    notifications: {
      send: async () => ({ status: "sent", notificationId: "notif-1" }),
    },
  };

  return {
    server,
    hookDisposers,
    rpcHandlers,
    subscriptionHandlers,
    registeredSettingsIds,
    async emitHook<Name extends keyof PluginHooks>(
      name: Name,
      payload: PluginHookPayload<Name>,
      paseo: PaseoApi = defaultPaseo,
    ): Promise<void> {
      const listeners = [...(hooksByName.get(String(name)) ?? [])];
      const controller = new AbortController();
      for (const listener of listeners) {
        await listener(payload, { paseo, signal: controller.signal });
      }
    },
    async invokeRpc<I extends ZodType, O extends ZodType>(
      contract: PluginRpcContract<I, O>,
      input: ZodInput<I>,
      paseo: PaseoApi = defaultPaseo,
    ): Promise<ZodOutput<O>> {
      const invoker = rpcHandlers.get(contract.name);
      if (!invoker) {
        throw new Error(`RPC not registered: ${contract.name}`);
      }
      const rawOutput = await invoker(input, { paseo });
      return contract.output.parse(rawOutput);
    },
    startSubscription<I extends ZodType, E extends ZodType>(
      contract: PluginSubscriptionContract<I, E>,
      input: ZodInput<I>,
      paseo: PaseoApi = defaultPaseo,
    ) {
      const invoker = subscriptionHandlers.get(contract.name);
      if (!invoker) {
        throw new Error(`Subscription not registered: ${contract.name}`);
      }
      const controller = new AbortController();
      const events: Array<ZodOutput<E>> = [];
      const waiters: Array<() => void> = [];
      const notify = () => {
        for (const waiter of [...waiters]) {
          waiter();
        }
      };
      const push = async (rawEvent: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        const parsed = contract.event.parse(rawEvent);
        events.push(parsed);
        notify();
      };
      const result = Promise.resolve(
        invoker(input, { paseo, push, signal: controller.signal }),
      );
      return {
        events,
        close: () => {
          controller.abort();
        },
        closed: result.then(() => undefined),
        waitForEventCount: (count: number) =>
          new Promise<void>((resolve, reject) => {
            if (events.length >= count) {
              resolve();
              return;
            }
            const timer = setTimeout(() => {
              reject(new Error(`Timed out waiting for ${count} events (got ${events.length})`));
            }, 2000);
            const check = () => {
              if (events.length >= count) {
                clearTimeout(timer);
                const idx = waiters.indexOf(check);
                if (idx >= 0) {
                  waiters.splice(idx, 1);
                }
                resolve();
              }
            };
            waiters.push(check);
          }),
      };
    },
    async updateSettings(next) {
      currentSettings = { ...next };
      revision += 1;
      const rev = `rev-${revision}`;
      for (const listener of [...settingsListeners]) {
        await listener(next, rev);
      }
    },
  };
}

interface FakeHermesClientController {
  readonly config: HermesClientConfig;
  readonly client: HermesClientLike;
  readonly disconnectCalls: number;
  readonly reconnectCalls: number;
  readonly submitPromptMock: ReturnType<typeof vi.fn<HermesClientLike["submitPrompt"]>>;
  readonly respondPromptMock: ReturnType<typeof vi.fn<HermesClientLike["respondPrompt"]>>;
  readonly sendGroupMessageMock: ReturnType<typeof vi.fn<HermesClientLike["sendGroupMessage"]>>;
  readonly stopGroupMock: ReturnType<typeof vi.fn<HermesClientLike["stopGroup"]>>;
  readonly continueGroupMock: ReturnType<typeof vi.fn<HermesClientLike["continueGroup"]>>;
  readonly approveGroupRequestMock: ReturnType<typeof vi.fn<HermesClientLike["approveGroupRequest"]>>;
  readonly unwatchSessionMock: ReturnType<typeof vi.fn<HermesClientLike["unwatchSession"]>>;
  emitStatus(status: ConnectionStatus): void;
  emitEvent(event: HermesGatewayEvent): void;
  setBots(bots: BotEntry[]): void;
  setGroups(groups: GroupRoomSummary[]): void;
  setGroupLog(
    roomId: string,
    log: {
      entries: GroupLogEntry[];
      approvals: Extract<NeedsYouItem, { kind: "group_approval" }>[];
      escalation: Extract<NeedsYouItem, { kind: "group_escalation" }> | null;
    },
  ): void;
}

function createFakeHermesClient(config: HermesClientConfig): FakeHermesClientController {
  const statusListeners = new Set<(status: ConnectionStatus) => void>();
  const eventListeners = new Set<(event: HermesGatewayEvent) => void>();
  let status: ConnectionStatus = { kind: "disconnected" };
  let bots: BotEntry[] = [
    {
      connectionId: config.connectionId,
      profile: "poteto",
      title: "Poteto",
      served: true,
      canonicalSessionId: "bot-chat-poteto",
      isRunning: false,
      unreadCount: 0,
      waitingCount: 0,
      sessions: [
        {
          connectionId: config.connectionId,
          profile: "poteto",
          sessionId: "bot-chat-poteto",
          title: "Bot Chat",
          isCanonicalBotChat: true,
          updatedAt: "2026-12-13T08:00:00.000Z",
          isRunning: false,
          unreadCount: 0,
        },
      ],
    },
  ];
  let groups: GroupRoomSummary[] = [
    {
      connectionId: config.connectionId,
      roomId: "rm1",
      name: "eng-delivery",
      members: ["poteto", "pr-bot"],
      isRunning: false,
      unreadCount: 0,
      waitingCount: 0,
      updatedAt: "2026-12-13T08:00:00.000Z",
      activeDiscussionEventId: "disc-1",
    },
  ];
  const groupLogs = new Map<
    string,
    {
      entries: GroupLogEntry[];
      approvals: Extract<NeedsYouItem, { kind: "group_approval" }>[];
      escalation: Extract<NeedsYouItem, { kind: "group_escalation" }> | null;
    }
  >();

  let disconnectCalls = 0;
  let reconnectCalls = 0;

  const submitPromptMock = vi.fn<HermesClientLike["submitPrompt"]>(async () => undefined);
  const respondPromptMock = vi.fn<HermesClientLike["respondPrompt"]>(async () => undefined);
  const sendGroupMessageMock = vi.fn<HermesClientLike["sendGroupMessage"]>(async () => undefined);
  const stopGroupMock = vi.fn<HermesClientLike["stopGroup"]>(async () => undefined);
  const continueGroupMock = vi.fn<HermesClientLike["continueGroup"]>(async () => undefined);
  const approveGroupRequestMock = vi.fn<HermesClientLike["approveGroupRequest"]>(
    async () => undefined,
  );
  const unwatchSessionMock = vi.fn<HermesClientLike["unwatchSession"]>(() => undefined);

  const setStatus = (next: ConnectionStatus) => {
    status = next;
    for (const listener of [...statusListeners]) {
      listener(next);
    }
  };

  const client: HermesClientLike = {
    connect: async () => {
      setStatus({ kind: "connected", connectedAt: "2026-12-13T08:10:00.000Z" });
    },
    disconnect: async () => {
      disconnectCalls += 1;
      setStatus({ kind: "disconnected" });
    },
    reconnect: async () => {
      reconnectCalls += 1;
      setStatus({ kind: "connected", connectedAt: "2026-12-13T08:11:00.000Z" });
    },
    getStatus: () => status,
    onStatus: (listener) => {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    onEvent: (listener) => {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    unwatchSession: unwatchSessionMock,
    listProfiles: async () => bots,
    listSessions: async (profile) => bots.find((b) => b.profile === profile)?.sessions ?? [],
    resumeSession: async (profile, sessionId) => ({
      sessionId,
      revision: 3,
      isRunning: false,
      messages: [
        {
          id: "m-1",
          kind: "assistant",
          text: `Ready in ${profile}`,
          createdAt: "2026-12-13T08:00:00.000Z",
        },
      ],
      pendingPrompts: [],
    }),
    submitPrompt: submitPromptMock,
    respondPrompt: respondPromptMock,
    listGroups: async () => groups,
    getGroupLog: async (roomId) =>
      groupLogs.get(roomId) ?? { entries: [], approvals: [], escalation: null },
    sendGroupMessage: sendGroupMessageMock,
    stopGroup: stopGroupMock,
    continueGroup: continueGroupMock,
    approveGroupRequest: approveGroupRequestMock,
  };

  return {
    config,
    client,
    get disconnectCalls() {
      return disconnectCalls;
    },
    get reconnectCalls() {
      return reconnectCalls;
    },
    submitPromptMock,
    respondPromptMock,
    sendGroupMessageMock,
    stopGroupMock,
    continueGroupMock,
    approveGroupRequestMock,
    unwatchSessionMock,
    emitStatus: setStatus,
    emitEvent: (event) => {
      for (const listener of [...eventListeners]) {
        listener(event);
      }
    },
    setBots: (next) => {
      bots = next;
    },
    setGroups: (next) => {
      groups = next;
    },
    setGroupLog: (roomId, log) => {
      groupLogs.set(roomId, log);
    },
  };
}

describe("PaseoRelayBridge", () => {
  it("hydrates existing active agents headlessly on start() before any client subscribes", async () => {
    const reqPending: AgentPermissionRequest = {
      id: "req-hydrated-1",
      provider: "antigravity",
      name: "Bash",
      kind: "tool",
      title: "Shell",
      detail: { type: "shell", command: "npm test" },
      actions: [
        { id: "allow_once", label: "Allow Once", behavior: "allow" },
        { id: "deny", label: "Deny", behavior: "deny" },
      ],
    };

    const paseo = createMockPaseoApi({
      workspaces: [
        makeWorkspace({
          id: "ws-untagged",
          branch: "feat/untagged",
          gitRuntime: {
            currentBranch: "feat/untagged",
            remoteUrl: null,
            isPaseoOwnedWorktree: true,
            isDirty: false,
          },
          diffStat: { additions: 18, deletions: 4 },
        }),
        makeWorkspace({
          id: "ws-labeled",
          branch: "pr/42",
          gitRuntime: {
            currentBranch: "pr/42",
            remoteUrl: null,
            isPaseoOwnedWorktree: true,
            isDirty: true,
          },
          diffStat: { additions: 5, deletions: 1 },
        }),
      ],
      agents: [
        makeAgentSnapshot({
          id: "a-untagged",
          workspaceId: "ws-untagged",
          title: "Untagged worker",
          model: "gemini-3-pro",
          status: "running",
          labels: {},
          pendingPermissions: [reqPending],
        }),
        makeAgentSnapshot({
          id: "a-labeled",
          workspaceId: "ws-labeled",
          title: "PR reviewer",
          model: "claude-opus",
          status: "idle",
          labels: { "hermes-bot": "pr-bot" },
          pendingPermissions: [],
        }),
        makeAgentSnapshot({
          id: "a-bg",
          workspaceId: "ws-untagged",
          title: "Background helper",
          background: true,
        }),
      ],
    });

    const serverHarness = createMockServerContext(paseo.api);
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat: vi.fn(async () => undefined) },
    });

    const bridge = new PaseoRelayBridge({
      server: serverHarness.server,
      paseo: paseo.api,
      coordinator,
    });

    const stop = await bridge.start();
    const snapshot = coordinator.getSnapshot();

    expect(snapshot.workers).toHaveLength(2);
    expect(snapshot.workers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          agentId: "a-untagged",
          workspaceId: "ws-untagged",
          botProfile: "poteto",
          linkSource: "default_fallback",
          branch: "feat/untagged",
          diffStat: { additions: 18, deletions: 4 },
          pendingCount: 1,
        }),
        expect.objectContaining({
          agentId: "a-labeled",
          workspaceId: "ws-labeled",
          botProfile: "pr-bot",
          linkSource: "label",
          branch: "pr/42",
          diffStat: { additions: 5, deletions: 1 },
          pendingCount: 0,
        }),
      ]),
    );
    expect(snapshot.needsYou).toHaveLength(1);
    expect(snapshot.needsYou[0]).toMatchObject({
      kind: "paseo_permission",
      agentId: "a-untagged",
      requestId: "req-hydrated-1",
      botProfile: "poteto",
    });

    expect(serverHarness.hookDisposers.map((h) => h.name).sort()).toEqual([
      "agent.archive.after",
      "agent.close.after",
      "agent.create.after",
      "agent.permission.after",
      "agent.permission.before",
      "agent.turn.after",
      "agent.turn.before",
    ]);

    stop();
    expect(serverHarness.hookDisposers.every((h) => h.disposed)).toBe(true);
  });

  it("populates needsYou immediately on agent.permission.before and syncs once on agent.permission.after", async () => {
    const notifyBotCanonicalChat = vi.fn<SyncNotifier["notifyBotCanonicalChat"]>(
      async () => undefined,
    );
    const agent = makeAgentSnapshot({
      id: "a-live",
      workspaceId: "ws-1",
      title: "Fix auth",
      labels: { "hermes-bot": "poteto" },
    });
    const paseo = createMockPaseoApi({
      agents: [agent],
      workspaces: [makeWorkspace({ id: "ws-1", branch: "fix/auth" })],
    });
    const serverHarness = createMockServerContext(paseo.api);
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat },
    });

    const bridge = new PaseoRelayBridge({
      server: serverHarness.server,
      paseo: paseo.api,
      coordinator,
    });
    const stop = await bridge.start();

    const request: AgentPermissionRequest = {
      id: "req-native-1",
      provider: "antigravity",
      name: "Bash",
      kind: "tool",
      title: "Shell",
      detail: { type: "shell", command: "git status" },
      actions: [{ id: "allow_once", label: "Allow Once", behavior: "allow" }],
    };

    await serverHarness.emitHook("agent.permission.before", {
      agent: {
        id: "a-live",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "antigravity",
        cwd: "/srv/repo/worktrees/feat-relay",
        title: "Fix auth",
        background: false,
        metadata: {},
      },
      request,
    });

    expect(coordinator.getSnapshot().needsYou).toHaveLength(1);
    expect(coordinator.getSnapshot().needsYou[0]).toMatchObject({
      kind: "paseo_permission",
      requestId: "req-native-1",
      commandOrDetail: "git status",
    });

    await serverHarness.emitHook("agent.permission.after", {
      agent: {
        id: "a-live",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "antigravity",
        cwd: "/srv/repo/worktrees/feat-relay",
        title: "Fix auth",
        background: false,
        metadata: {},
      },
      requestId: "req-native-1",
      resolution: { behavior: "allow", selectedActionId: "allow_once" },
    });

    expect(coordinator.getSnapshot().needsYou).toHaveLength(0);
    expect(notifyBotCanonicalChat).toHaveBeenCalledTimes(1);
    expect(notifyBotCanonicalChat).toHaveBeenCalledWith(
      "poteto",
      expect.stringContaining("Allow (allow_once)"),
    );

    stop();
  });

  it("tracks create, turn lifecycle diffStat updates, and archive cleanup via hooks", async () => {
    const paseo = createMockPaseoApi({
      workspaces: [makeWorkspace({ id: "ws-dyn", branch: "feat/dyn", diffStat: { additions: 1, deletions: 0 } })],
    });
    const serverHarness = createMockServerContext(paseo.api);
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat: vi.fn(async () => undefined) },
    });

    const bridge = new PaseoRelayBridge({
      server: serverHarness.server,
      paseo: paseo.api,
      coordinator,
    });
    const stop = await bridge.start();

    const hookAgent = {
      id: "a-dyn",
      workspaceId: "ws-dyn",
      parentAgentId: null,
      provider: "antigravity",
      cwd: "/srv/repo",
      title: "Dynamic worker",
      background: false,
      metadata: {},
    };

    paseo.agents.set(
      "a-dyn",
      makeAgentSnapshot({
        id: "a-dyn",
        workspaceId: "ws-dyn",
        title: "Dynamic worker",
        status: "initializing",
        labels: { "hermes-bot": "pr-bot" },
      }),
    );
    await serverHarness.emitHook("agent.create.after", { agent: hookAgent });
    expect(coordinator.getSnapshot().workers).toEqual([
      expect.objectContaining({
        agentId: "a-dyn",
        botProfile: "pr-bot",
        linkSource: "label",
        status: "initializing",
        diffStat: { additions: 1, deletions: 0 },
      }),
    ]);

    paseo.agents.set(
      "a-dyn",
      makeAgentSnapshot({
        id: "a-dyn",
        workspaceId: "ws-dyn",
        title: "Dynamic worker",
        status: "idle",
        labels: { "hermes-bot": "pr-bot" },
      }),
    );
    paseo.workspaces.set(
      "ws-dyn",
      makeWorkspace({ id: "ws-dyn", branch: "feat/dyn", diffStat: { additions: 25, deletions: 6 } }),
    );
    await serverHarness.emitHook("agent.turn.after", {
      agent: hookAgent,
      turnId: "t1",
      outcome: { kind: "completed" },
    });
    expect(coordinator.getSnapshot().workers[0]).toMatchObject({
      status: "idle",
      diffStat: { additions: 25, deletions: 6 },
    });

    await serverHarness.emitHook("agent.permission.before", {
      agent: hookAgent,
      request: {
        id: "req-arch",
        provider: "antigravity",
        name: "Bash",
        kind: "tool",
      },
    });
    expect(coordinator.getSnapshot().needsYou).toHaveLength(1);

    await serverHarness.emitHook("agent.archive.after", {
      agent: hookAgent,
      archivedAt: "2026-12-13T09:00:00.000Z",
    });
    expect(coordinator.getSnapshot().workers).toEqual([]);
    expect(coordinator.getSnapshot().needsYou).toEqual([]);

    stop();
  });

  it("resolvePermission forwards selectedActionId, deduplicates with agent.permission.after, and respects syncAllowOnce", async () => {
    const notifyBotCanonicalChat = vi.fn<SyncNotifier["notifyBotCanonicalChat"]>(
      async () => undefined,
    );
    const agent = makeAgentSnapshot({ id: "a-1", workspaceId: "ws-1", title: "Worker A" });
    const paseo = createMockPaseoApi({
      agents: [agent],
      workspaces: [makeWorkspace({ id: "ws-1", branch: "feat/a" })],
    });
    const serverHarness = createMockServerContext(paseo.api);
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat },
    });

    const bridge = new PaseoRelayBridge({
      server: serverHarness.server,
      paseo: paseo.api,
      coordinator,
    });
    const stop = await bridge.start();

    await serverHarness.emitHook("agent.permission.before", {
      agent: {
        id: "a-1",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "antigravity",
        cwd: "/srv/repo",
        title: "Worker A",
        background: false,
        metadata: {},
      },
      request: {
        id: "req-ui-1",
        provider: "antigravity",
        name: "ExitPlanMode",
        kind: "plan",
        title: "Plan review",
        detail: { type: "plan", text: "# Plan" },
        actions: [{ id: "implement", label: "Implement", behavior: "allow", intent: "implement" }],
      },
    });

    const result = await bridge.resolvePermission({
      agentId: "a-1",
      requestId: "req-ui-1",
      behavior: "allow",
      selectedActionId: "implement",
    });

    expect(result).toEqual({ synced: true });
    expect(paseo.respondToPermissionMock).toHaveBeenCalledWith("a-1", {
      requestId: "req-ui-1",
      response: { behavior: "allow", selectedActionId: "implement" },
    });

    await serverHarness.emitHook("agent.permission.after", {
      agent: {
        id: "a-1",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "antigravity",
        cwd: "/srv/repo",
        title: "Worker A",
        background: false,
        metadata: {},
      },
      requestId: "req-ui-1",
      resolution: { behavior: "allow", selectedActionId: "implement" },
    });

    expect(notifyBotCanonicalChat).toHaveBeenCalledTimes(1);
    expect(notifyBotCanonicalChat).toHaveBeenCalledWith(
      "poteto",
      expect.stringContaining("Allow (implement)"),
    );

    coordinator.updateSettings({ ...DEFAULT_SETTINGS, syncAllowOnce: false });
    await serverHarness.emitHook("agent.permission.before", {
      agent: {
        id: "a-1",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "antigravity",
        cwd: "/srv/repo",
        title: "Worker A",
        background: false,
        metadata: {},
      },
      request: {
        id: "req-once-skip",
        provider: "antigravity",
        name: "Bash",
        kind: "tool",
        actions: [{ id: "allow_once", label: "Allow Once", behavior: "allow" }],
      },
    });

    expect(
      await bridge.resolvePermission({
        agentId: "a-1",
        requestId: "req-once-skip",
        behavior: "allow",
        selectedActionId: "allow_once",
      }),
    ).toEqual({ synced: false });
    expect(notifyBotCanonicalChat).toHaveBeenCalledTimes(1);

    stop();
  });

  it("answerQuestion skips fallback when agent.turn.before fires within turnStartGraceMs", async () => {
    const notifyBotCanonicalChat = vi.fn<SyncNotifier["notifyBotCanonicalChat"]>(
      async () => undefined,
    );
    const agent = makeAgentSnapshot({ id: "a-q-ok", workspaceId: "ws-1", title: "Question OK" });
    const paseo = createMockPaseoApi({
      agents: [agent],
      workspaces: [makeWorkspace({ id: "ws-1" })],
    });
    const serverHarness = createMockServerContext(paseo.api);
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat },
    });

    paseo.respondToPermissionMock.mockImplementationOnce(async () => {
      setTimeout(() => {
        void serverHarness.emitHook("agent.turn.before", {
          agent: {
            id: "a-q-ok",
            workspaceId: "ws-1",
            parentAgentId: null,
            provider: "antigravity",
            cwd: "/srv/repo",
            title: "Question OK",
            background: false,
            metadata: {},
          },
          turnId: "turn-2",
        });
      }, 5);
    });

    const bridge = new PaseoRelayBridge({
      server: serverHarness.server,
      paseo: paseo.api,
      coordinator,
      turnStartGraceMs: 50,
    });
    const stop = await bridge.start();

    await serverHarness.emitHook("agent.permission.before", {
      agent: {
        id: "a-q-ok",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "antigravity",
        cwd: "/srv/repo",
        title: "Question OK",
        background: false,
        metadata: {},
      },
      request: {
        id: "req-q-ok",
        provider: "antigravity",
        name: "ask_question",
        kind: "question",
        input: {
          questions: [
            {
              header: "DB",
              question: "Which DB?",
              options: [{ label: "Postgres" }, { label: "SQLite" }],
            },
          ],
        },
      },
    });

    const res = await bridge.answerQuestion({
      agentId: "a-q-ok",
      requestId: "req-q-ok",
      answers: [{ selectedOptions: ["Postgres"] }],
    });

    expect(res).toEqual({ synced: true });
    expect(paseo.respondToPermissionMock).toHaveBeenCalledTimes(1);
    expect(paseo.respondToPermissionMock).toHaveBeenCalledWith("a-q-ok", {
      requestId: "req-q-ok",
      response: {
        behavior: "allow",
        updatedInput: {
          questions: [
            {
              header: "DB",
              question: "Which DB?",
              options: [{ label: "Postgres" }, { label: "SQLite" }],
            },
          ],
          answers: {
            DB: "Postgres",
            "Which DB?": "Postgres",
          },
        },
      },
    });
    expect(paseo.sendPromptMock).not.toHaveBeenCalled();
    expect(notifyBotCanonicalChat).toHaveBeenCalledTimes(1);
    expect(notifyBotCanonicalChat).toHaveBeenCalledWith(
      "poteto",
      expect.stringContaining("Answer:"),
    );

    stop();
  });

  it("answerQuestion skips fallback when worker stays running or finishes turn via agent.turn.after, and falls back when idle, still pending, or throwing", async () => {
    const notifyBotCanonicalChat = vi.fn<SyncNotifier["notifyBotCanonicalChat"]>(
      async () => undefined,
    );
    const agentRunning = makeAgentSnapshot({
      id: "a-midturn",
      workspaceId: "ws-1",
      title: "Midturn Worker",
      status: "running",
      pendingPermissions: [],
    });
    const agentStall = makeAgentSnapshot({
      id: "a-stall",
      workspaceId: "ws-1",
      title: "Antigravity",
      status: "idle",
      pendingPermissions: [],
    });
    const paseo = createMockPaseoApi({
      agents: [agentRunning, agentStall],
      workspaces: [makeWorkspace({ id: "ws-1" })],
    });
    const serverHarness = createMockServerContext(paseo.api);
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat },
    });

    const bridge = new PaseoRelayBridge({
      server: serverHarness.server,
      paseo: paseo.api,
      coordinator,
      turnStartGraceMs: 20,
    });
    const stop = await bridge.start();

    const runningHookAgent = {
      id: "a-midturn",
      workspaceId: "ws-1",
      parentAgentId: null,
      provider: "claude",
      cwd: "/srv/repo",
      title: "Midturn Worker",
      background: false,
      metadata: {},
    };
    const stallHookAgent = {
      id: "a-stall",
      workspaceId: "ws-1",
      parentAgentId: null,
      provider: "antigravity",
      cwd: "/srv/repo",
      title: "Antigravity",
      background: false,
      metadata: {},
    };

    // Case (a): worker stays "running" with cleared pendingPermissions inside the same turn -> NO duplicate deny + send.
    await serverHarness.emitHook("agent.permission.before", {
      agent: runningHookAgent,
      request: {
        id: "req-q-midturn",
        provider: "claude",
        name: "ask_question",
        kind: "question",
        input: { questions: [{ question: "Keep going?", options: [{ label: "Yes" }] }] },
      },
    });
    await bridge.answerQuestion({
      agentId: "a-midturn",
      requestId: "req-q-midturn",
      answers: [{ selectedOptions: ["Yes"] }],
    });
    expect(paseo.respondToPermissionMock).toHaveBeenCalledTimes(1);
    expect(paseo.respondToPermissionMock).toHaveBeenCalledWith("a-midturn", {
      requestId: "req-q-midturn",
      response: expect.objectContaining({ behavior: "allow" }),
    });
    expect(paseo.sendPromptMock).not.toHaveBeenCalled();

    // Case (a2): agent.turn.after fires within grace window -> skips fallback even if agent is now idle.
    paseo.respondToPermissionMock.mockImplementationOnce(async () => {
      paseo.agents.set(
        "a-midturn",
        makeAgentSnapshot({ id: "a-midturn", workspaceId: "ws-1", status: "idle" }),
      );
      setTimeout(() => {
        void serverHarness.emitHook("agent.turn.after", {
          agent: runningHookAgent,
          turnId: "turn-done",
          outcome: { kind: "completed" },
        });
      }, 5);
    });
    await serverHarness.emitHook("agent.permission.before", {
      agent: runningHookAgent,
      request: {
        id: "req-q-turn-after",
        provider: "claude",
        name: "ask_question",
        kind: "question",
        input: { questions: [{ question: "Finish?" }] },
      },
    });
    await bridge.answerQuestion({
      agentId: "a-midturn",
      requestId: "req-q-turn-after",
      answers: [{ selectedOptions: [], customText: "Yes" }],
    });
    expect(paseo.respondToPermissionMock).toHaveBeenCalledTimes(2);
    expect(paseo.sendPromptMock).not.toHaveBeenCalled();

    // Case (b1): worker is "idle" after grace window -> DOES trigger deny + send fallback.
    paseo.respondToPermissionMock.mockClear();
    paseo.respondToPermissionMock.mockImplementationOnce(async () => {
      await serverHarness.emitHook("agent.permission.after", {
        agent: stallHookAgent,
        requestId: "req-q-stall",
        resolution: { behavior: "allow" },
      });
    });

    await serverHarness.emitHook("agent.permission.before", {
      agent: stallHookAgent,
      request: {
        id: "req-q-stall",
        provider: "antigravity",
        name: "ask_question",
        kind: "question",
        input: { questions: [{ question: "Target environment?", options: [{ label: "staging" }] }] },
      },
    });

    await bridge.answerQuestion({
      agentId: "a-stall",
      requestId: "req-q-stall",
      answers: [{ selectedOptions: ["staging"], customText: "use dry-run" }],
    });

    expect(paseo.respondToPermissionMock).toHaveBeenNthCalledWith(1, "a-stall", {
      requestId: "req-q-stall",
      response: expect.objectContaining({ behavior: "allow" }),
    });
    expect(paseo.respondToPermissionMock).toHaveBeenNthCalledWith(2, "a-stall", {
      requestId: "req-q-stall",
      response: {
        behavior: "deny",
        message: "Target environment?: staging; use dry-run",
      },
    });
    expect(paseo.sendPromptMock).toHaveBeenCalledWith(
      "a-stall",
      "Target environment?: staging; use dry-run",
    );
    expect(notifyBotCanonicalChat).toHaveBeenCalledTimes(3);
    expect(notifyBotCanonicalChat).toHaveBeenLastCalledWith(
      "poteto",
      expect.stringContaining("Target environment?: staging; use dry-run"),
    );

    // Case (b2): respondToPermission throws -> DOES trigger deny + send fallback.
    paseo.respondToPermissionMock.mockRejectedValueOnce(new Error("updatedInput unsupported"));
    await serverHarness.emitHook("agent.permission.before", {
      agent: stallHookAgent,
      request: {
        id: "req-q-throw",
        provider: "antigravity",
        name: "ask_question",
        kind: "question",
        input: { questions: [{ question: "Proceed?" }] },
      },
    });

    await bridge.answerQuestion({
      agentId: "a-stall",
      requestId: "req-q-throw",
      answers: [{ selectedOptions: [], customText: "yes proceed" }],
    });

    expect(paseo.respondToPermissionMock).toHaveBeenLastCalledWith("a-stall", {
      requestId: "req-q-throw",
      response: { behavior: "deny", message: "Proceed?: yes proceed" },
    });
    expect(paseo.sendPromptMock).toHaveBeenLastCalledWith("a-stall", "Proceed?: yes proceed");
    expect(notifyBotCanonicalChat).toHaveBeenCalledTimes(4);

    // Case (b3): worker stays "running" but requestId is still pending after grace -> DOES trigger fallback.
    const stuckQuestionReq: AgentPermissionRequest = {
      id: "req-q-still-pending",
      provider: "antigravity",
      name: "ask_question",
      kind: "question",
      input: { questions: [{ question: "Retry?" }] },
    };
    paseo.agents.set(
      "a-midturn",
      makeAgentSnapshot({
        id: "a-midturn",
        workspaceId: "ws-1",
        status: "running",
        pendingPermissions: [stuckQuestionReq],
      }),
    );
    await serverHarness.emitHook("agent.permission.before", {
      agent: runningHookAgent,
      request: stuckQuestionReq,
    });
    await bridge.answerQuestion({
      agentId: "a-midturn",
      requestId: "req-q-still-pending",
      answers: [{ selectedOptions: [], customText: "yes retry" }],
    });
    expect(paseo.sendPromptMock).toHaveBeenLastCalledWith("a-midturn", "Retry?: yes retry");

    stop();
  });

  it("retries failed initial hydration and prevents resurrecting permissions settled mid-hydration", async () => {
    const notifyBotCanonicalChat = vi.fn<SyncNotifier["notifyBotCanonicalChat"]>(
      async () => undefined,
    );
    const reqMid: AgentPermissionRequest = {
      id: "req-mid",
      provider: "antigravity",
      name: "Bash",
      kind: "tool",
      title: "Shell",
    };
    const paseo = createMockPaseoApi({
      agents: [
        makeAgentSnapshot({
          id: "a-mid",
          workspaceId: "ws-1",
          labels: { "hermes-bot": "pr-bot" },
          pendingPermissions: [reqMid],
        }),
      ],
      workspaces: [makeWorkspace({ id: "ws-1" })],
    });

    const originalList = paseo.api.agents.list;
    let releaseSecondCall!: () => void;
    const secondCallGate = new Promise<void>((resolve) => {
      releaseSecondCall = resolve;
    });
    let callCount = 0;

    function gatedList(
      options: PaseoAgentListOptions & { subscribe: {} },
    ): Promise<
      PaseoAgentListResult & {
        subscriptionId: string;
        subscription: OwnedSubscription<PaseoAgentListResult>;
      }
    >;
    function gatedList(options?: PaseoAgentListOptions): Promise<PaseoAgentListResult>;
    function gatedList(
      options?: PaseoAgentListOptions & { subscribe?: {} },
    ): Promise<PaseoAgentListResult> {
      if (options?.subscribe) {
        return notImplemented("agents.list(subscribe)");
      }
      callCount += 1;
      if (callCount === 1) {
        return Promise.reject(new Error("daemon warming up"));
      }
      if (callCount === 2) {
        return secondCallGate.then(() => originalList(options));
      }
      return originalList(options);
    }

    const gatedApi: PaseoApi = {
      ...paseo.api,
      agents: {
        ...paseo.api.agents,
        list: gatedList,
      },
    };

    const serverHarness = createMockServerContext(gatedApi);
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat },
    });

    const bridge = new PaseoRelayBridge({
      server: serverHarness.server,
      paseo: gatedApi,
      coordinator,
    });

    await expect(bridge.start()).rejects.toThrow("daemon warming up");

    const retryPromise = bridge.ensureHydrated(gatedApi);
    const afterPromise = serverHarness.emitHook("agent.permission.after", {
      agent: {
        id: "a-mid",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "antigravity",
        cwd: "/srv/repo",
        title: "Worker",
        background: false,
        metadata: {},
      },
      requestId: "req-mid",
      resolution: { behavior: "allow" },
    });
    releaseSecondCall();
    await Promise.all([retryPromise, afterPromise]);

    expect(coordinator.getSnapshot().workers).toHaveLength(1);
    expect(coordinator.getSnapshot().needsYou).toEqual([]);
    expect(notifyBotCanonicalChat).toHaveBeenCalledTimes(1);
    expect(notifyBotCanonicalChat).toHaveBeenCalledWith(
      "pr-bot",
      expect.stringContaining("Allow: Shell"),
    );
  });

  it("joins in-flight hydration in resolvePermission and answerQuestion so hydrated worker labels and requests are used", async () => {
    const notifyBotCanonicalChat = vi.fn<SyncNotifier["notifyBotCanonicalChat"]>(
      async () => undefined,
    );
    const reqPerm: AgentPermissionRequest = {
      id: "req-join-perm",
      provider: "antigravity",
      name: "Bash",
      kind: "tool",
      title: "Run deploy",
    };
    const reqQuestion: AgentPermissionRequest = {
      id: "req-join-q",
      provider: "antigravity",
      name: "ask_question",
      kind: "question",
      input: { questions: [{ question: "Region?" }] },
    };
    const paseo = createMockPaseoApi({
      agents: [
        makeAgentSnapshot({
          id: "a-join",
          workspaceId: "ws-1",
          title: "Join worker",
          status: "running",
          labels: { "hermes-bot": "pr-bot" },
          pendingPermissions: [reqPerm, reqQuestion],
        }),
      ],
      workspaces: [makeWorkspace({ id: "ws-1", branch: "feat/join" })],
    });

    let releaseHydration!: () => void;
    const hydrationGate = new Promise<void>((resolve) => {
      releaseHydration = resolve;
    });
    const origList = paseo.api.agents.list;
    function gatedList(
      options: PaseoAgentListOptions & { subscribe: {} },
    ): Promise<
      PaseoAgentListResult & {
        subscriptionId: string;
        subscription: OwnedSubscription<PaseoAgentListResult>;
      }
    >;
    function gatedList(options?: PaseoAgentListOptions): Promise<PaseoAgentListResult>;
    function gatedList(
      options?: PaseoAgentListOptions & { subscribe?: {} },
    ): Promise<PaseoAgentListResult> {
      if (options?.subscribe) {
        return notImplemented("agents.list(subscribe)");
      }
      return hydrationGate.then(() => origList(options));
    }

    const origRef = paseo.api.agents.ref.bind(paseo.api.agents);
    const gatedApi: PaseoApi = {
      ...paseo.api,
      agents: {
        ...paseo.api.agents,
        list: gatedList,
        ref: (agentOrId) => {
          const handle = origRef(agentOrId);
          return {
            ...handle,
            // Force refresh() to return null so labels/requests can ONLY come from joining hydrationPromise.
            refresh: async () => null,
            current: () => null,
          };
        },
      },
    };

    const serverHarness = createMockServerContext(gatedApi);
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat },
    });
    const bridge = new PaseoRelayBridge({
      server: serverHarness.server,
      coordinator,
      turnStartGraceMs: 10,
    });
    const stop = await bridge.start();

    const hydrationPromise = bridge.ensureHydrated(gatedApi);
    const permPromise = bridge.resolvePermission(
      {
        agentId: "a-join",
        requestId: "req-join-perm",
        behavior: "allow",
        selectedActionId: "allow_once",
      },
      gatedApi,
    );
    const questionPromise = bridge.answerQuestion(
      {
        agentId: "a-join",
        requestId: "req-join-q",
        answers: [{ selectedOptions: [], customText: "us-east" }],
      },
      gatedApi,
    );

    releaseHydration();
    const [permRes, qRes] = await Promise.all([permPromise, questionPromise, hydrationPromise]);
    expect(permRes).toEqual({ synced: true });
    expect(qRes).toEqual({ synced: true });
    expect(notifyBotCanonicalChat).toHaveBeenCalledTimes(2);
    expect(notifyBotCanonicalChat).toHaveBeenNthCalledWith(
      1,
      "pr-bot",
      expect.stringContaining("Allow (allow_once): Run deploy"),
    );
    expect(notifyBotCanonicalChat).toHaveBeenNthCalledWith(
      2,
      "pr-bot",
      expect.stringContaining("Answer: Region?: us-east"),
    );

    stop();
  });

  it("ignores background agents on agent.permission.after without sending sync messages", async () => {
    const notifyBotCanonicalChat = vi.fn<SyncNotifier["notifyBotCanonicalChat"]>(
      async () => undefined,
    );
    const paseo = createMockPaseoApi();
    const serverHarness = createMockServerContext(paseo.api);
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat },
    });

    const bridge = new PaseoRelayBridge({
      server: serverHarness.server,
      paseo: paseo.api,
      coordinator,
    });
    const stop = await bridge.start();

    await serverHarness.emitHook("agent.permission.after", {
      agent: {
        id: "a-bg-helper",
        workspaceId: "ws-bg",
        parentAgentId: "a-parent",
        provider: "antigravity",
        cwd: "/srv/repo",
        title: "Background helper",
        background: true,
        metadata: {},
      },
      requestId: "req-bg-after",
      resolution: { behavior: "allow", selectedActionId: "allow_once" },
    });

    expect(notifyBotCanonicalChat).not.toHaveBeenCalled();
    expect(coordinator.getSnapshot().workers).toEqual([]);
    expect(coordinator.getSnapshot().needsYou).toEqual([]);

    stop();
  });

  it("recognizes underscore-delimited allow_all as non-allow-once, updates closed workers on agent.close.after, and prevents stale turn refreshes from clobbering newer turns", async () => {
    expect(
      isAllowOnceResolution(undefined, { behavior: "allow", selectedActionId: "allow_all" }),
    ).toBe(false);
    expect(
      isAllowOnceResolution(undefined, { behavior: "allow", selectedActionId: "allow_all_tools" }),
    ).toBe(false);
    expect(
      isAllowOnceResolution(
        {
          id: "r1",
          provider: "claude",
          name: "Bash",
          kind: "tool",
          actions: [{ id: "opt1", label: "Allow All", behavior: "allow" }],
        },
        { behavior: "allow", selectedActionId: "opt1" },
      ),
    ).toBe(false);
    expect(
      isAllowOnceResolution(undefined, { behavior: "allow", selectedActionId: "allow_once" }),
    ).toBe(true);
    expect(
      isAllowOnceResolution(undefined, { behavior: "allow", selectedActionId: "allow" }),
    ).toBe(true);

    const paseo = createMockPaseoApi({
      agents: [
        makeAgentSnapshot({
          id: "a-close",
          workspaceId: "ws-1",
          title: "Closeable worker",
          status: "running",
        }),
      ],
      workspaces: [makeWorkspace({ id: "ws-1" })],
    });

    let releaseFirstRefresh!: () => void;
    const firstRefreshGate = new Promise<void>((resolve) => {
      releaseFirstRefresh = resolve;
    });
    let refreshCount = 0;
    const origRef = paseo.api.agents.ref.bind(paseo.api.agents);
    const wrappedApi: PaseoApi = {
      ...paseo.api,
      agents: {
        ...paseo.api.agents,
        ref: (agentOrId) => {
          const handle = origRef(agentOrId);
          return {
            ...handle,
            refresh: async () => {
              refreshCount += 1;
              if (refreshCount === 1) {
                await firstRefreshGate;
                return {
                  agent: makeAgentSnapshot({
                    id: "a-close",
                    workspaceId: "ws-1",
                    title: "Closeable worker",
                    status: "running",
                  }),
                  project: makeProjectPlacement("feat/relay"),
                };
              }
              return handle.refresh();
            },
          };
        },
      },
    };

    const serverHarness = createMockServerContext(wrappedApi);
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat: vi.fn(async () => undefined) },
    });
    const bridge = new PaseoRelayBridge({
      server: serverHarness.server,
      paseo: wrappedApi,
      coordinator,
    });
    const stop = await bridge.start();

    const hookAgent = {
      id: "a-close",
      workspaceId: "ws-1",
      parentAgentId: null,
      provider: "antigravity",
      cwd: "/srv/repo",
      title: "Closeable worker",
      background: false,
      metadata: {},
    };

    // Start slow agent.turn.before refresh, then finish turn via agent.turn.after (bumping epoch).
    const slowBefore = serverHarness.emitHook("agent.turn.before", {
      agent: hookAgent,
      turnId: "t-1",
    });
    paseo.agents.set(
      "a-close",
      makeAgentSnapshot({
        id: "a-close",
        workspaceId: "ws-1",
        title: "Closeable worker",
        status: "idle",
      }),
    );
    await serverHarness.emitHook("agent.turn.after", {
      agent: hookAgent,
      turnId: "t-1",
      outcome: { kind: "completed" },
    });
    expect(coordinator.getSnapshot().workers[0]?.status).toBe("idle");

    // Releasing the stale turn.before refresh must NOT overwrite "idle" back to "running".
    releaseFirstRefresh();
    await slowBefore;
    expect(coordinator.getSnapshot().workers[0]?.status).toBe("idle");

    // Add a pending permission, then fire agent.close.after (without archiving).
    await serverHarness.emitHook("agent.permission.before", {
      agent: hookAgent,
      request: {
        id: "req-before-close",
        provider: "antigravity",
        name: "Bash",
        kind: "tool",
      },
    });
    expect(coordinator.getSnapshot().needsYou).toHaveLength(1);

    await serverHarness.emitHook("agent.close.after", { agent: hookAgent });
    expect(coordinator.getSnapshot().workers).toHaveLength(1);
    expect(coordinator.getSnapshot().workers[0]?.status).toBe("closed");
    expect(coordinator.getSnapshot().needsYou).toEqual([]);

    stop();
  });
});

describe("index.server.ts createServerPlugin", () => {
  it("registers RELAY_SETTINGS, all RPCs, and all subscriptions, handles settings restarts, Paseo/Hermes RPCs, and cleans up", async () => {
    const paseo = createMockPaseoApi({
      agents: [
        makeAgentSnapshot({ id: "a-1", workspaceId: "ws-1", title: "Worker 1", labels: {} }),
      ],
      workspaces: [makeWorkspace({ id: "ws-1", branch: "feat/one" })],
    });
    const serverHarness = createMockServerContext(paseo.api);
    const createdClients: FakeHermesClientController[] = [];

    const cleanup = createServerPlugin(serverHarness.server, {
      refreshIntervalMs: 0,
      turnStartGraceMs: 15,
      createHermesClient: (config) => {
        const fake = createFakeHermesClient(config);
        fake.setGroupLog("rm1", {
          entries: [
            {
              id: "e-1",
              roomId: "rm1",
              seq: 1,
              kind: "message",
              sender: "pr-bot",
              senderRole: "bot",
              text: "@user ready for review",
              mentions: ["user"],
              isUserEscalation: true,
              createdAt: "2026-12-13T08:05:00.000Z",
            },
          ],
          approvals: [],
          escalation: {
            id: "esc-1",
            kind: "group_escalation",
            connectionId: config.connectionId,
            roomId: "rm1",
            roomName: "eng-delivery",
            seq: 1,
            sender: "pr-bot",
            summary: "@user ready for review",
            createdAt: "2026-12-13T08:05:00.000Z",
          },
        });
        createdClients.push(fake);
        return fake.client;
      },
    });

    expect(serverHarness.registeredSettingsIds).toEqual(["relay"]);
    expect([...serverHarness.rpcHandlers.keys()].sort()).toEqual(
      [
        RPC_GET_SNAPSHOT.name,
        RPC_SEND_BOT_MESSAGE.name,
        RPC_CREATE_BOT_SESSION.name,
        RPC_CREATE_GROUP.name,
        RPC_SEND_GROUP_MESSAGE.name,
        RPC_GROUP_CONTROL.name,
        RPC_RESOLVE_PASEO_PERMISSION.name,
        RPC_ANSWER_PASEO_QUESTION.name,
        RPC_RESOLVE_HERMES_PROMPT.name,
        RPC_RESOLVE_GROUP_APPROVAL.name,
        RPC_DISMISS_ESCALATION.name,
        RPC_RECONNECT_HERMES.name,
      ].sort(),
    );
    expect([...serverHarness.subscriptionHandlers.keys()].sort()).toEqual(
      [SUB_RELAY_STATE.name, SUB_BOT_SESSION.name, SUB_GROUP_ROOM.name].sort(),
    );

    await vi.waitFor(() => {
      expect(createdClients).toHaveLength(1);
      expect(createdClients[0]?.client.getStatus().kind).toBe("connected");
    });

    // Hydrates via context.paseo on first RPC_GET_SNAPSHOT even without deps.paseo.
    const initialSnapshot = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
    expect(initialSnapshot.connection.kind).toBe("connected");
    expect(initialSnapshot.bots[0]?.profile).toBe("poteto");
    expect(initialSnapshot.workers[0]?.agentId).toBe("a-1");
    expect(initialSnapshot.needsYou).toEqual([
      expect.objectContaining({ kind: "group_escalation", roomId: "rm1", seq: 1 }),
    ]);

    // SUB_RELAY_STATE pushes initial snapshot and live updates until aborted.
    const relaySub = serverHarness.startSubscription(SUB_RELAY_STATE, {});
    await relaySub.waitForEventCount(1);
    expect(relaySub.events[0]?.needsYou).toHaveLength(1);

    // RPC_SEND_GROUP_MESSAGE immediately clears active group_escalation for roomId.
    const sendGroupRes = await serverHarness.invokeRpc(RPC_SEND_GROUP_MESSAGE, {
      roomId: "rm1",
      text: "Looks good, ship it",
      eventId: "ev-user-1",
    });
    expect(sendGroupRes).toEqual({ ok: true, eventId: "ev-user-1" });
    expect(createdClients[0]?.sendGroupMessageMock).toHaveBeenCalledWith(
      "rm1",
      "Looks good, ship it",
      "ev-user-1",
    );
    await relaySub.waitForEventCount(2);
    expect(relaySub.events.at(-1)?.needsYou).toEqual([]);
    relaySub.close();

    // RPC_RESOLVE_PASEO_PERMISSION & RPC_ANSWER_PASEO_QUESTION sync once to canonical Bot Chat.
    await serverHarness.emitHook("agent.permission.before", {
      agent: {
        id: "a-1",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "antigravity",
        cwd: "/srv/repo",
        title: "Worker 1",
        background: false,
        metadata: {},
      },
      request: {
        id: "req-rpc-perm",
        provider: "antigravity",
        name: "Bash",
        kind: "tool",
        title: "Shell",
        actions: [{ id: "allow_once", label: "Allow Once", behavior: "allow" }],
      },
    });
    expect(
      await serverHarness.invokeRpc(RPC_RESOLVE_PASEO_PERMISSION, {
        agentId: "a-1",
        requestId: "req-rpc-perm",
        behavior: "allow",
        selectedActionId: "allow_once",
      }),
    ).toEqual({ ok: true, synced: true });
    expect(createdClients[0]?.submitPromptMock).toHaveBeenCalledWith(
      "poteto",
      "bot-chat-poteto",
      expect.stringContaining("Allow (allow_once)"),
    );

    await serverHarness.emitHook("agent.permission.before", {
      agent: {
        id: "a-1",
        workspaceId: "ws-1",
        parentAgentId: null,
        provider: "antigravity",
        cwd: "/srv/repo",
        title: "Worker 1",
        background: false,
        metadata: {},
      },
      request: {
        id: "req-rpc-q",
        provider: "antigravity",
        name: "ask_question",
        kind: "question",
        input: { questions: [{ question: "Deploy target?" }] },
      },
    });
    paseo.agents.set(
      "a-1",
      makeAgentSnapshot({
        id: "a-1",
        workspaceId: "ws-1",
        title: "Worker 1",
        status: "idle",
        labels: {},
      }),
    );
    expect(
      await serverHarness.invokeRpc(RPC_ANSWER_PASEO_QUESTION, {
        agentId: "a-1",
        requestId: "req-rpc-q",
        answers: [{ selectedOptions: [], customText: "canary" }],
      }),
    ).toEqual({ ok: true, synced: true });
    expect(paseo.sendPromptMock).toHaveBeenCalledWith("a-1", "Deploy target?: canary");

    // RPC_SEND_BOT_MESSAGE, RPC_GROUP_CONTROL, RPC_RESOLVE_HERMES_PROMPT, RPC_RESOLVE_GROUP_APPROVAL, RPC_DISMISS_ESCALATION.
    expect(
      await serverHarness.invokeRpc(RPC_SEND_BOT_MESSAGE, {
        profile: "poteto",
        sessionId: "bot-chat-poteto",
        text: "Status?",
        submissionId: "sub-1",
      }),
    ).toEqual({ ok: true, submissionId: "sub-1" });
    expect(createdClients[0]?.submitPromptMock).toHaveBeenCalledWith(
      "poteto",
      "bot-chat-poteto",
      "Status?",
      "sub-1",
    );

    await serverHarness.invokeRpc(RPC_GROUP_CONTROL, { action: "stop", roomId: "rm1" });
    expect(createdClients[0]?.stopGroupMock).toHaveBeenCalledWith("rm1", undefined);
    await serverHarness.invokeRpc(RPC_GROUP_CONTROL, { action: "continue", roomId: "rm1" });
    expect(createdClients[0]?.continueGroupMock).toHaveBeenCalledWith("rm1", "disc-1");

    await serverHarness.invokeRpc(RPC_RESOLVE_HERMES_PROMPT, {
      promptKind: "clarify",
      profile: "poteto",
      sessionId: "bot-chat-poteto",
      promptId: "hp-2",
      answer: "Use staging",
    });
    expect(createdClients[0]?.respondPromptMock).toHaveBeenCalledWith(
      "poteto",
      "bot-chat-poteto",
      "hp-2",
      "clarify",
      { answer: "Use staging" },
    );

    await serverHarness.invokeRpc(RPC_RESOLVE_GROUP_APPROVAL, {
      roomId: "rm1",
      memberId: "poteto",
      taskId: "t1",
      executionGeneration: 2,
      requestId: "ap-1",
      choice: "once",
    });
    expect(createdClients[0]?.approveGroupRequestMock).toHaveBeenCalledWith({
      roomId: "rm1",
      memberId: "poteto",
      taskId: "t1",
      executionGeneration: 2,
      requestId: "ap-1",
      choice: "once",
    });

    await serverHarness.invokeRpc(RPC_DISMISS_ESCALATION, { roomId: "rm1", seq: 5 });

    // SUB_BOT_SESSION attaches resumeSession, updates botPrompts, forwards matching events, and unwatches only on last close.
    const botSub1 = serverHarness.startSubscription(SUB_BOT_SESSION, {
      profile: "poteto",
      sessionId: "bot-chat-poteto",
    });
    const botSub2 = serverHarness.startSubscription(SUB_BOT_SESSION, {
      profile: "poteto",
      sessionId: "bot-chat-poteto",
    });
    await botSub1.waitForEventCount(1);
    await botSub2.waitForEventCount(1);
    expect(botSub1.events[0]).toMatchObject({
      kind: "snapshot",
      profile: "poteto",
      sessionId: "bot-chat-poteto",
    });

    createdClients[0]?.emitEvent({
      kind: "session_event",
      profile: "poteto",
      sessionId: "bot-chat-poteto",
      event: {
        kind: "prompt_pending",
        profile: "poteto",
        sessionId: "bot-chat-poteto",
        prompt: {
          id: "hp-live-id",
          kind: "hermes_prompt",
          connectionId: "zotDebian",
          profile: "poteto",
          sessionId: "bot-chat-poteto",
          promptId: "hp-live",
          promptKind: "approval",
          summary: "Run pytest",
          createdAt: "2026-12-13T08:06:00.000Z",
        },
      },
    });
    expect(
      (await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {})).needsYou.some(
        (item) => item.kind === "hermes_prompt" && item.promptId === "hp-live",
      ),
    ).toBe(true);

    createdClients[0]?.emitEvent({
      kind: "session_event",
      profile: "poteto",
      sessionId: "other-session",
      event: {
        kind: "text_delta",
        profile: "poteto",
        sessionId: "other-session",
        messageId: "m-other",
        delta: "ignored",
      },
    });
    createdClients[0]?.emitEvent({
      kind: "session_event",
      profile: "poteto",
      sessionId: "bot-chat-poteto",
      event: {
        kind: "text_delta",
        profile: "poteto",
        sessionId: "bot-chat-poteto",
        messageId: "m-live",
        delta: "hello",
      },
    });
    await botSub1.waitForEventCount(3);
    await botSub2.waitForEventCount(3);
    expect(botSub1.events[2]).toMatchObject({ kind: "text_delta", delta: "hello" });

    botSub1.close();
    await botSub1.closed;
    expect(createdClients[0]?.unwatchSessionMock).not.toHaveBeenCalled();

    botSub2.close();
    await botSub2.closed;
    expect(createdClients[0]?.unwatchSessionMock).toHaveBeenCalledWith(
      "poteto",
      "bot-chat-poteto",
    );

    // SUB_GROUP_ROOM pushes snapshot then live entries_append on groups_changed.
    const groupSub = serverHarness.startSubscription(SUB_GROUP_ROOM, { roomId: "rm1" });
    await groupSub.waitForEventCount(1);
    expect(groupSub.events[0]).toMatchObject({ kind: "snapshot", roomId: "rm1" });

    createdClients[0]?.setGroupLog("rm1", {
      entries: [
        {
          id: "e-1",
          roomId: "rm1",
          seq: 1,
          kind: "message",
          sender: "pr-bot",
          senderRole: "bot",
          text: "@user ready for review",
          mentions: ["user"],
          isUserEscalation: true,
          createdAt: "2026-12-13T08:05:00.000Z",
        },
        {
          id: "e-2",
          roomId: "rm1",
          seq: 2,
          kind: "message",
          sender: "poteto",
          senderRole: "bot",
          text: "Merged PR #12",
          mentions: [],
          isUserEscalation: false,
          createdAt: "2026-12-13T08:06:00.000Z",
        },
      ],
      approvals: [],
      escalation: null,
    });
    createdClients[0]?.emitEvent({ kind: "groups_changed", roomIds: ["rm1"] });
    await groupSub.waitForEventCount(2);
    expect(groupSub.events[1]).toMatchObject({
      kind: "entries_append",
      roomId: "rm1",
      entries: [expect.objectContaining({ id: "e-2", seq: 2 })],
    });
    groupSub.close();

    // Settings change affecting host/mode restarts Hermes client.
    await serverHarness.updateSettings({
      ...DEFAULT_SETTINGS,
      transportMode: "local",
      sshHost: "localhost",
    });
    await vi.waitFor(() => {
      expect(createdClients).toHaveLength(2);
      expect(createdClients[0]?.disconnectCalls).toBe(1);
      expect(createdClients[1]?.config.mode).toBe("local");
      expect(createdClients[1]?.client.getStatus().kind).toBe("connected");
    });

    const reconnectRes = await serverHarness.invokeRpc(RPC_RECONNECT_HERMES, {});
    expect(reconnectRes.status.kind).toBe("connected");
    expect(createdClients[1]?.reconnectCalls).toBe(1);

    // RPC_DISMISS_ESCALATION clears escalation live on an open SUB_GROUP_ROOM stream.
    createdClients[1]?.setGroupLog("rm1", {
      entries: [
        {
          id: "e-esc",
          roomId: "rm1",
          seq: 10,
          kind: "message",
          sender: "pr-bot",
          senderRole: "bot",
          text: "@user check CI",
          mentions: ["user"],
          isUserEscalation: true,
          createdAt: "2026-12-13T08:12:00.000Z",
        },
      ],
      approvals: [],
      escalation: {
        id: "esc-10",
        kind: "group_escalation",
        connectionId: "local",
        roomId: "rm1",
        roomName: "eng-delivery",
        seq: 10,
        sender: "pr-bot",
        summary: "@user check CI",
        createdAt: "2026-12-13T08:12:00.000Z",
      },
    });
    const liveGroupSub = serverHarness.startSubscription(SUB_GROUP_ROOM, { roomId: "rm1" });
    await liveGroupSub.waitForEventCount(1);
    expect(liveGroupSub.events[0]).toMatchObject({
      kind: "snapshot",
      escalation: expect.objectContaining({ seq: 10 }),
    });
    await serverHarness.invokeRpc(RPC_DISMISS_ESCALATION, { roomId: "rm1", seq: 10 });
    await liveGroupSub.waitForEventCount(2);
    expect(liveGroupSub.events[1]).toMatchObject({
      kind: "entries_append",
      entries: [],
      escalation: null,
    });
    liveGroupSub.close();

    // Active SUB_BOT_SESSION re-attaches seamlessly on transport settings change.
    const liveBotSub = serverHarness.startSubscription(SUB_BOT_SESSION, {
      profile: "poteto",
      sessionId: "bot-chat-poteto",
    });
    await liveBotSub.waitForEventCount(1);
    await serverHarness.updateSettings({
      ...DEFAULT_SETTINGS,
      transportMode: "ssh",
      sshHost: "zotDebian-2",
    });
    await liveBotSub.waitForEventCount(2);
    expect(liveBotSub.events[1]).toMatchObject({
      kind: "snapshot",
      profile: "poteto",
      sessionId: "bot-chat-poteto",
    });
    liveBotSub.close();
    await liveBotSub.closed;

    await cleanup();
    expect(createdClients[2]?.disconnectCalls).toBe(1);
    expect(serverHarness.hookDisposers.every((h) => h.disposed)).toBe(true);
  });

  it("default contribute(server) export returns a synchronous PluginCleanup and registers everything", async () => {
    const paseo = createMockPaseoApi();
    const serverHarness = createMockServerContext(paseo.api, {
      ...DEFAULT_SETTINGS,
      transportMode: "local",
      sshHost: "127.0.0.1",
      hermesCommand: "false",
    });

    const cleanup = contribute(serverHarness.server);
    expect(typeof cleanup).toBe("function");
    expect(serverHarness.registeredSettingsIds).toEqual(["relay"]);
    expect(serverHarness.hookDisposers).toHaveLength(7);

    await cleanup();
    expect(serverHarness.hookDisposers.every((h) => h.disposed)).toBe(true);
  });

  it("hydrates pre-existing labeled workers headlessly on agent.permission.after and permission/question RPCs before snapshot or subscription calls", async () => {
    const reqNative: AgentPermissionRequest = {
      id: "req-native-headless",
      provider: "antigravity",
      name: "Bash",
      kind: "tool",
      title: "Run lint",
      detail: { type: "shell", command: "npm run lint" },
      actions: [{ id: "allow_once", label: "Allow Once", behavior: "allow" }],
    };
    const reqRpc: AgentPermissionRequest = {
      id: "req-rpc-headless",
      provider: "antigravity",
      name: "Bash",
      kind: "tool",
      title: "Run tests",
      detail: { type: "shell", command: "npm test" },
      actions: [{ id: "allow_once", label: "Allow Once", behavior: "allow" }],
    };
    const reqQuestion: AgentPermissionRequest = {
      id: "req-q-headless",
      provider: "antigravity",
      name: "ask_question",
      kind: "question",
      input: { questions: [{ header: "Env", question: "Target env?" }] },
    };

    const twoBots = (connectionId: string): BotEntry[] => [
      {
        connectionId,
        profile: "poteto",
        title: "Poteto",
        served: true,
        canonicalSessionId: "bot-chat-poteto",
        isRunning: false,
        unreadCount: 0,
        waitingCount: 0,
        sessions: [
          {
            connectionId,
            profile: "poteto",
            sessionId: "bot-chat-poteto",
            title: "Bot Chat",
            isCanonicalBotChat: true,
            updatedAt: "2026-12-13T08:00:00.000Z",
            isRunning: false,
            unreadCount: 0,
          },
        ],
      },
      {
        connectionId,
        profile: "pr-bot",
        title: "PR Bot",
        served: true,
        canonicalSessionId: "bot-chat-pr-bot",
        isRunning: false,
        unreadCount: 0,
        waitingCount: 0,
        sessions: [
          {
            connectionId,
            profile: "pr-bot",
            sessionId: "bot-chat-pr-bot",
            title: "Bot Chat",
            isCanonicalBotChat: true,
            updatedAt: "2026-12-13T08:00:00.000Z",
            isRunning: false,
            unreadCount: 0,
          },
        ],
      },
    ];

    // Sub-case A: native agent.permission.after arrives before any snapshot or subscription RPC.
    const paseoNative = createMockPaseoApi({
      workspaces: [
        makeWorkspace({
          id: "ws-pr",
          branch: "pr/42",
          gitRuntime: {
            currentBranch: "pr/42",
            remoteUrl: null,
            isPaseoOwnedWorktree: true,
            isDirty: false,
          },
        }),
      ],
      agents: [
        makeAgentSnapshot({
          id: "a-pr-native",
          workspaceId: "ws-pr",
          title: "PR reviewer",
          labels: { "hermes-bot": "pr-bot" },
          pendingPermissions: [reqNative],
        }),
      ],
    });
    const harnessNative = createMockServerContext(paseoNative.api);
    const nativeClients: FakeHermesClientController[] = [];
    const cleanupNative = createServerPlugin(harnessNative.server, {
      refreshIntervalMs: 0,
      createHermesClient: (config) => {
        const fake = createFakeHermesClient(config);
        fake.setBots(twoBots(config.connectionId));
        nativeClients.push(fake);
        return fake.client;
      },
    });
    await vi.waitFor(() => {
      expect(nativeClients[0]?.client.getStatus().kind).toBe("connected");
    });

    await harnessNative.emitHook("agent.permission.after", {
      agent: {
        id: "a-pr-native",
        workspaceId: "ws-pr",
        parentAgentId: null,
        provider: "antigravity",
        cwd: "/srv/repo",
        title: "PR reviewer",
        background: false,
        metadata: {},
      },
      requestId: "req-native-headless",
      resolution: { behavior: "allow", selectedActionId: "allow_once" },
    });

    expect(nativeClients[0]?.submitPromptMock).toHaveBeenCalledTimes(1);
    expect(nativeClients[0]?.submitPromptMock).toHaveBeenCalledWith(
      "pr-bot",
      "bot-chat-pr-bot",
      expect.stringMatching(/PR reviewer.*branch: pr\/42.*Allow \(allow_once\): Run lint/),
    );
    await cleanupNative();

    // Sub-case B: RPC_RESOLVE_PASEO_PERMISSION and RPC_ANSWER_PASEO_QUESTION arrive before any snapshot or subscription.
    const paseoRpc = createMockPaseoApi({
      workspaces: [
        makeWorkspace({
          id: "ws-pr-rpc",
          branch: "pr/99",
          gitRuntime: {
            currentBranch: "pr/99",
            remoteUrl: null,
            isPaseoOwnedWorktree: true,
            isDirty: false,
          },
        }),
      ],
      agents: [
        makeAgentSnapshot({
          id: "a-pr-rpc",
          workspaceId: "ws-pr-rpc",
          title: "PR gatekeeper",
          labels: { "hermes-bot": "pr-bot" },
          pendingPermissions: [reqRpc, reqQuestion],
        }),
      ],
    });
    const harnessRpc = createMockServerContext(paseoRpc.api);
    const rpcClients: FakeHermesClientController[] = [];
    const cleanupRpc = createServerPlugin(harnessRpc.server, {
      refreshIntervalMs: 0,
      turnStartGraceMs: 15,
      createHermesClient: (config) => {
        const fake = createFakeHermesClient(config);
        fake.setBots(twoBots(config.connectionId));
        rpcClients.push(fake);
        return fake.client;
      },
    });
    await vi.waitFor(() => {
      expect(rpcClients[0]?.client.getStatus().kind).toBe("connected");
    });

    const rpcPermRes = await harnessRpc.invokeRpc(RPC_RESOLVE_PASEO_PERMISSION, {
      agentId: "a-pr-rpc",
      requestId: "req-rpc-headless",
      behavior: "allow",
      selectedActionId: "allow_once",
    });
    expect(rpcPermRes).toEqual({ ok: true, synced: true });
    expect(rpcClients[0]?.submitPromptMock).toHaveBeenNthCalledWith(
      1,
      "pr-bot",
      "bot-chat-pr-bot",
      expect.stringMatching(/PR gatekeeper.*branch: pr\/99.*Allow \(allow_once\): Run tests/),
    );

    const rpcQuestionRes = await harnessRpc.invokeRpc(RPC_ANSWER_PASEO_QUESTION, {
      agentId: "a-pr-rpc",
      requestId: "req-q-headless",
      answers: [{ selectedOptions: ["staging"] }],
    });
    expect(rpcQuestionRes).toEqual({ ok: true, synced: true });
    expect(rpcClients[0]?.submitPromptMock).toHaveBeenNthCalledWith(
      2,
      "pr-bot",
      "bot-chat-pr-bot",
      expect.stringMatching(/PR gatekeeper.*branch: pr\/99.*Answer: Target env\?: staging/),
    );

    await cleanupRpc();

    // Sub-case C: non-permission lifecycle hooks kick off headless hydration for all pre-existing workers.
    const paseoHook = createMockPaseoApi({
      workspaces: [
        makeWorkspace({
          id: "ws-other",
          branch: "feat/existing",
          gitRuntime: {
            currentBranch: "feat/existing",
            remoteUrl: null,
            isPaseoOwnedWorktree: true,
            isDirty: false,
          },
        }),
      ],
      agents: [
        makeAgentSnapshot({
          id: "a-preexisting",
          workspaceId: "ws-other",
          title: "Existing PR agent",
          labels: { "hermes-bot": "pr-bot" },
          pendingPermissions: [],
        }),
        makeAgentSnapshot({
          id: "a-active-turn",
          workspaceId: "ws-other",
          title: "Active turn agent",
          labels: {},
          pendingPermissions: [],
        }),
      ],
    });
    const listAgentsSpy = vi.spyOn(paseoHook.api.agents, "list");
    const harnessHook = createMockServerContext(paseoHook.api);
    const cleanupHook = createServerPlugin(harnessHook.server, {
      refreshIntervalMs: 0,
      createHermesClient: (config) => createFakeHermesClient(config).client,
    });

    await harnessHook.emitHook("agent.turn.before", {
      agent: {
        id: "a-active-turn",
        workspaceId: "ws-other",
        parentAgentId: null,
        provider: "antigravity",
        cwd: "/srv/repo",
        title: "Active turn agent",
        background: false,
        metadata: {},
      },
      turnId: "turn-1",
    });

    await vi.waitFor(() => {
      expect(listAgentsSpy).toHaveBeenCalledTimes(1);
    });
    const snapshotAfterHook = await harnessHook.invokeRpc(RPC_GET_SNAPSHOT, {});
    expect(snapshotAfterHook.workers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ agentId: "a-preexisting", botProfile: "pr-bot", branch: "feat/existing" }),
        expect.objectContaining({ agentId: "a-active-turn" }),
      ]),
    );
    expect(listAgentsSpy).toHaveBeenCalledTimes(1);
    await cleanupHook();
  });

  it("keeps SUB_RELAY_STATE and RPC_GET_SNAPSHOT alive on transient agents.list() failure, fans out RPC_RESOLVE_HERMES_PROMPT, swaps SUB_GROUP_ROOM on host change, and unwatches aborted SUB_BOT_SESSION swaps", async () => {
    const paseo = createMockPaseoApi();
    let failAgentsList = true;
    const origList = paseo.api.agents.list;
    function flakyList(
      options: PaseoAgentListOptions & { subscribe: {} },
    ): Promise<
      PaseoAgentListResult & {
        subscriptionId: string;
        subscription: OwnedSubscription<PaseoAgentListResult>;
      }
    >;
    function flakyList(options?: PaseoAgentListOptions): Promise<PaseoAgentListResult>;
    function flakyList(
      options?: PaseoAgentListOptions & { subscribe?: {} },
    ): Promise<PaseoAgentListResult> {
      if (options?.subscribe) {
        return notImplemented("agents.list(subscribe)");
      }
      if (failAgentsList) {
        return Promise.reject(new Error("transient daemon list error"));
      }
      return origList(options);
    }
    const flakyApi: PaseoApi = {
      ...paseo.api,
      agents: {
        ...paseo.api.agents,
        list: flakyList,
      },
    };

    const serverHarness = createMockServerContext(flakyApi);
    const createdClients: FakeHermesClientController[] = [];
    let delayThirdClientResume = false;
    let releaseDelayedResume!: () => void;
    const delayedResumeGate = new Promise<void>((resolve) => {
      releaseDelayedResume = resolve;
    });

    const cleanup = createServerPlugin(serverHarness.server, {
      refreshIntervalMs: 0,
      createHermesClient: (config) => {
        const fake = createFakeHermesClient(config);
        const index = createdClients.length;
        if (index === 0) {
          fake.setGroupLog("rm1", {
            entries: [
              {
                id: "host1-e50",
                roomId: "rm1",
                seq: 50,
                kind: "message",
                sender: "pr-bot",
                senderRole: "bot",
                text: "@user check host1",
                mentions: ["user"],
                isUserEscalation: true,
                createdAt: "2026-12-13T08:05:00.000Z",
              },
            ],
            approvals: [],
            escalation: {
              id: "esc-host1",
              kind: "group_escalation",
              connectionId: config.connectionId,
              roomId: "rm1",
              roomName: "eng-delivery",
              seq: 50,
              sender: "pr-bot",
              summary: "@user check host1",
              createdAt: "2026-12-13T08:05:00.000Z",
            },
          });
        } else if (index === 1) {
          fake.setGroupLog("rm1", {
            entries: [
              {
                id: "host2-e1",
                roomId: "rm1",
                seq: 1,
                kind: "message",
                sender: "poteto",
                senderRole: "bot",
                text: "Fresh room on host2",
                mentions: [],
                isUserEscalation: false,
                createdAt: "2026-12-13T09:00:00.000Z",
              },
            ],
            approvals: [],
            escalation: null,
          });
        } else if (index === 2 && delayThirdClientResume) {
          const origResume = fake.client.resumeSession;
          fake.client.resumeSession = async (profile, sessionId) => {
            await delayedResumeGate;
            return origResume(profile, sessionId);
          };
        }
        createdClients.push(fake);
        return fake.client;
      },
    });

    await vi.waitFor(() => {
      expect(createdClients[0]?.client.getStatus().kind).toBe("connected");
    });

    // 1. Transient agents.list() error must NOT kill SUB_RELAY_STATE or reject RPC_GET_SNAPSHOT.
    const snap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
    expect(snap.connection.kind).toBe("connected");
    const relaySub = serverHarness.startSubscription(SUB_RELAY_STATE, {});
    await relaySub.waitForEventCount(1);
    expect(relaySub.events[0]?.connection.kind).toBe("connected");
    relaySub.close();
    await relaySub.closed;
    failAgentsList = false;

    // 2. RPC_RESOLVE_HERMES_PROMPT immediately pushes prompt_resolved to open SUB_BOT_SESSION streams.
    const botSub = serverHarness.startSubscription(SUB_BOT_SESSION, {
      profile: "poteto",
      sessionId: "bot-chat-poteto",
    });
    await botSub.waitForEventCount(1);
    createdClients[0]?.emitEvent({
      kind: "session_event",
      profile: "poteto",
      sessionId: "bot-chat-poteto",
      event: {
        kind: "prompt_pending",
        profile: "poteto",
        sessionId: "bot-chat-poteto",
        prompt: {
          id: "hp-rpc-clear-id",
          kind: "hermes_prompt",
          connectionId: "zotDebian",
          profile: "poteto",
          sessionId: "bot-chat-poteto",
          promptId: "hp-rpc-clear",
          promptKind: "approval",
          summary: "git push",
          createdAt: "2026-12-13T08:06:00.000Z",
        },
      },
    });
    await botSub.waitForEventCount(2);
    await serverHarness.invokeRpc(RPC_RESOLVE_HERMES_PROMPT, {
      promptKind: "approval",
      profile: "poteto",
      sessionId: "bot-chat-poteto",
      promptId: "hp-rpc-clear",
      choice: "once",
    });
    await botSub.waitForEventCount(3);
    expect(botSub.events[2]).toEqual({
      kind: "prompt_resolved",
      profile: "poteto",
      sessionId: "bot-chat-poteto",
      promptId: "hp-rpc-clear",
    });

    // 3. Open SUB_GROUP_ROOM immediately receives attention_sync after RPC_SEND_GROUP_MESSAGE and fresh snapshot on host swap.
    const groupSub = serverHarness.startSubscription(SUB_GROUP_ROOM, { roomId: "rm1" });
    await groupSub.waitForEventCount(1);
    expect(groupSub.events[0]).toMatchObject({
      kind: "snapshot",
      escalation: expect.objectContaining({ seq: 50 }),
    });

    // Delay getGroupLog so we verify the immediate attention_sync arrives BEFORE refreshSingleRoom finishes.
    let releaseRefreshLog!: () => void;
    const refreshLogGate = new Promise<void>((resolve) => {
      releaseRefreshLog = resolve;
    });
    const origGetGroupLog = createdClients[0]!.client.getGroupLog;
    createdClients[0]!.client.getGroupLog = async (roomId, roomName, sinceSeq) => {
      await refreshLogGate;
      return origGetGroupLog(roomId, roomName, sinceSeq);
    };

    await serverHarness.invokeRpc(RPC_SEND_GROUP_MESSAGE, {
      roomId: "rm1",
      text: "On it!",
      eventId: "ev-clear-esc",
    });
    await groupSub.waitForEventCount(2);
    expect(groupSub.events[1]).toMatchObject({
      kind: "entries_append",
      entries: [],
      escalation: null,
    });
    releaseRefreshLog();

    // Switch host in Settings: SUB_GROUP_ROOM must reset lastSeq (from 50 to 1) and push a fresh snapshot from host2.
    await serverHarness.updateSettings({
      ...DEFAULT_SETTINGS,
      transportMode: "ssh",
      sshHost: "host2",
    });
    await vi.waitFor(() => {
      const host2Snap = groupSub.events.find(
        (evt) => evt.kind === "snapshot" && evt.entries[0]?.id === "host2-e1",
      );
      expect(host2Snap).toBeDefined();
    });
    // Subsequent groups_changed on host2 with seq 2 (still < old host1's seq 50!) must append cleanly.
    createdClients[1]?.setGroupLog("rm1", {
      entries: [
        {
          id: "host2-e1",
          roomId: "rm1",
          seq: 1,
          kind: "message",
          sender: "poteto",
          senderRole: "bot",
          text: "Fresh room on host2",
          mentions: [],
          isUserEscalation: false,
          createdAt: "2026-12-13T09:00:00.000Z",
        },
        {
          id: "host2-e2",
          roomId: "rm1",
          seq: 2,
          kind: "message",
          sender: "pr-bot",
          senderRole: "bot",
          text: "Follow-up on host2",
          mentions: [],
          isUserEscalation: false,
          createdAt: "2026-12-13T09:01:00.000Z",
        },
      ],
      approvals: [],
      escalation: null,
    });
    createdClients[1]?.emitEvent({ kind: "groups_changed", roomIds: ["rm1"] });
    await vi.waitFor(() => {
      const appended = groupSub.events.find(
        (evt) =>
          evt.kind === "entries_append" &&
          evt.entries.some((entry) => entry.id === "host2-e2"),
      );
      expect(appended).toBeDefined();
    });
    groupSub.close();
    await groupSub.closed;

    // 4. Aborting SUB_BOT_SESSION while onClientSwap's resumeSession is in flight calls unwatchSession on nextClient.
    delayThirdClientResume = true;
    await serverHarness.updateSettings({
      ...DEFAULT_SETTINGS,
      transportMode: "ssh",
      sshHost: "host3",
    });
    await vi.waitFor(() => {
      expect(createdClients).toHaveLength(3);
    });
    botSub.close();
    await botSub.closed;
    releaseDelayedResume();
    await vi.waitFor(() => {
      expect(createdClients[2]?.unwatchSessionMock).toHaveBeenCalledWith(
        "poteto",
        "bot-chat-poteto",
      );
    });

    await cleanup();
  });

  it("caches bot avatars per client (5m TTL, 60s error retry, hasAvatar: false skip) and clears on reconnect or client swap", async () => {
    const paseo = createMockPaseoApi();
    const serverHarness = createMockServerContext(paseo.api);
    let nowMs = 1_000_000;
    let listProfilesCalls = 0;
    const avatarCallsByProfile = new Map<string, number>();
    let failPrBot = true;
    let potetoAvatarVersion = 1;
    const createdClients: FakeHermesClientController[] = [];

    const cleanup = createServerPlugin(serverHarness.server, {
      refreshIntervalMs: 0,
      now: () => nowMs,
      avatarCacheTtlMs: 300_000,
      avatarErrorRetryMs: 60_000,
      createHermesClient: (config) => {
        const clientIndex = createdClients.length;
        const fake = createFakeHermesClient(config);
        fake.setBots([
          {
            connectionId: config.connectionId,
            profile: "poteto",
            title: "Poteto",
            served: true,
            canonicalSessionId: "canon-poteto",
            hasAvatar: true,
            isRunning: false,
            unreadCount: 0,
            waitingCount: 0,
            sessions: [],
          },
          {
            connectionId: config.connectionId,
            profile: "pr-bot",
            title: "PR Bot",
            served: false,
            canonicalSessionId: null,
            hasAvatar: true,
            isRunning: false,
            unreadCount: 0,
            waitingCount: 0,
            sessions: [],
          },
          {
            connectionId: config.connectionId,
            profile: "no-avatar",
            title: "No Avatar",
            served: true,
            canonicalSessionId: "canon-no-avatar",
            hasAvatar: false,
            isRunning: false,
            unreadCount: 0,
            waitingCount: 0,
            sessions: [],
          },
        ]);
        const origListProfiles = fake.client.listProfiles.bind(fake.client);
        fake.client.listProfiles = async () => {
          listProfilesCalls += 1;
          return origListProfiles();
        };
        fake.client.getProfileAsset = async (profile, asset) => {
          expect(asset).toBe("avatar");
          avatarCallsByProfile.set(profile, (avatarCallsByProfile.get(profile) ?? 0) + 1);
          if (profile === "pr-bot" && failPrBot) {
            throw new Error("transient avatar rpc failure");
          }
          if (profile === "poteto") {
            return `data:image/png;base64,POTETO_C${clientIndex}_V${potetoAvatarVersion}`;
          }
          if (profile === "pr-bot") {
            return `data:image/png;base64,PRBOT_C${clientIndex}`;
          }
          return null;
        };
        createdClients.push(fake);
        return fake.client;
      },
    });

    await vi.waitFor(async () => {
      const snap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
      expect(snap.bots).toHaveLength(3);
    });

    let snap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
    expect(snap.bots.find((b) => b.profile === "poteto")?.avatarDataUrl).toBe(
      "data:image/png;base64,POTETO_C0_V1",
    );
    expect(snap.bots.find((b) => b.profile === "pr-bot")?.avatarDataUrl).toBeNull();
    expect(snap.bots.find((b) => b.profile === "no-avatar")?.avatarDataUrl).toBeNull();
    expect(avatarCallsByProfile.get("poteto")).toBe(1);
    expect(avatarCallsByProfile.get("pr-bot")).toBe(1);
    expect(avatarCallsByProfile.get("no-avatar")).toBeUndefined();

    // Within 5m TTL and 60s error backoff: 0 extra getProfileAsset calls.
    nowMs += 30_000;
    const callsBeforeHit = listProfilesCalls;
    createdClients[0]?.emitEvent({ kind: "sessions_changed", profiles: null });
    await vi.waitFor(() => {
      expect(listProfilesCalls).toBe(callsBeforeHit + 1);
    });
    expect(avatarCallsByProfile.get("poteto")).toBe(1);
    expect(avatarCallsByProfile.get("pr-bot")).toBe(1);

    // At 60s error retry threshold: pr-bot retries and recovers, poteto stays cached.
    nowMs += 30_000;
    failPrBot = false;
    const callsBeforeRetry = listProfilesCalls;
    createdClients[0]?.emitEvent({ kind: "sessions_changed", profiles: null });
    await vi.waitFor(async () => {
      expect(listProfilesCalls).toBe(callsBeforeRetry + 1);
      const next = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
      expect(next.bots.find((b) => b.profile === "pr-bot")?.avatarDataUrl).toBe(
        "data:image/png;base64,PRBOT_C0",
      );
    });
    expect(avatarCallsByProfile.get("poteto")).toBe(1);
    expect(avatarCallsByProfile.get("pr-bot")).toBe(2);

    // At 5m TTL for poteto (1_000_000 + 300_000): poteto refreshes, pr-bot (fetched at +60s) stays cached.
    nowMs += 240_000;
    potetoAvatarVersion = 2;
    const callsBeforeTtl = listProfilesCalls;
    createdClients[0]?.emitEvent({ kind: "sessions_changed", profiles: null });
    await vi.waitFor(async () => {
      expect(listProfilesCalls).toBe(callsBeforeTtl + 1);
      const next = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
      expect(next.bots.find((b) => b.profile === "poteto")?.avatarDataUrl).toBe(
        "data:image/png;base64,POTETO_C0_V2",
      );
    });
    expect(avatarCallsByProfile.get("poteto")).toBe(2);
    expect(avatarCallsByProfile.get("pr-bot")).toBe(2);

    // Reconnect clears cache even without advancing nowMs.
    potetoAvatarVersion = 3;
    await serverHarness.invokeRpc(RPC_RECONNECT_HERMES, {});
    snap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
    expect(snap.bots.find((b) => b.profile === "poteto")?.avatarDataUrl).toBe(
      "data:image/png;base64,POTETO_C0_V3",
    );
    expect(avatarCallsByProfile.get("poteto")).toBe(3);

    // Status drop -> connected (auto-reconnect) clears cache even without advancing nowMs.
    potetoAvatarVersion = 4;
    createdClients[0]?.emitStatus({
      kind: "error",
      message: "ws drop",
      retryAt: null,
    });
    createdClients[0]?.emitStatus({
      kind: "connected",
      connectedAt: "2026-12-13T09:00:00.000Z",
    });
    await vi.waitFor(async () => {
      const next = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
      expect(next.bots.find((b) => b.profile === "poteto")?.avatarDataUrl).toBe(
        "data:image/png;base64,POTETO_C0_V4",
      );
    });
    expect(avatarCallsByProfile.get("poteto")).toBe(4);

    // Client swap (settings change) clears cache even without advancing nowMs.
    potetoAvatarVersion = 5;
    await serverHarness.updateSettings({
      ...DEFAULT_SETTINGS,
      transportMode: "local",
      sshHost: "localhost",
    });
    await vi.waitFor(async () => {
      const next = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
      expect(next.bots.find((b) => b.profile === "poteto")?.avatarDataUrl).toBe(
        "data:image/png;base64,POTETO_C1_V5",
      );
    });
    expect(avatarCallsByProfile.get("poteto")).toBe(5);
    expect(avatarCallsByProfile.get("no-avatar")).toBeUndefined();

    await cleanup();
  });

  it("preserves canonical Bot Chat summary with preview and lastActiveAt when listSessions returns 30 non-cron oneshot sessions", async () => {
    const paseo = createMockPaseoApi();
    const serverHarness = createMockServerContext(paseo.api);
    const createdClients: FakeHermesClientController[] = [];

    const oneshotSessions = Array.from({ length: 30 }, (_, index) => ({
      connectionId: "zotDebian",
      profile: "poteto",
      sessionId: `oneshot-${index + 1}`,
      title: "",
      isCanonicalBotChat: false,
      updatedAt: `2026-12-13T08:${String(index).padStart(2, "0")}:00.000Z`,
      isRunning: false,
      unreadCount: 0,
      preview: `Oneshot ${index + 1}`,
      messageCount: 2,
    }));

    const cleanup = createServerPlugin(serverHarness.server, {
      refreshIntervalMs: 0,
      createHermesClient: (config) => {
        const fake = createFakeHermesClient(config);
        fake.setBots([
          {
            connectionId: config.connectionId,
            profile: "poteto",
            title: "Poteto",
            served: true,
            canonicalSessionId: "canon-poteto",
            isRunning: false,
            unreadCount: 1,
            waitingCount: 0,
            preview: "Latest reply in Bot Chat",
            lastActiveAt: "2026-12-13T09:15:00.000Z",
            sessions: [],
          },
        ]);
        fake.client.listSessions = async () => oneshotSessions;
        createdClients.push(fake);
        return fake.client;
      },
    });

    await vi.waitFor(async () => {
      const snap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
      expect(snap.bots[0]?.sessions).toHaveLength(31);
    });

    const snap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
    const poteto = snap.bots[0];
    expect(poteto?.canonicalSessionId).toBe("canon-poteto");
    expect(poteto?.sessions[0]).toMatchObject({
      connectionId: "zotDebian",
      profile: "poteto",
      sessionId: "canon-poteto",
      title: "Bot Chat",
      isCanonicalBotChat: true,
      preview: "Latest reply in Bot Chat",
      updatedAt: "2026-12-13T09:15:00.000Z",
      unreadCount: 1,
    });

    // When listSessions already includes canon-poteto, refreshBots does not duplicate it.
    createdClients[0]!.client.listSessions = async () => [
      {
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "canon-poteto",
        title: "Bot Chat",
        isCanonicalBotChat: true,
        updatedAt: "2026-12-13T09:20:00.000Z",
        isRunning: false,
        unreadCount: 0,
        preview: "Fresh canonical preview",
      },
      oneshotSessions[0]!,
    ];
    createdClients[0]?.emitEvent({ kind: "sessions_changed", profiles: ["poteto"] });
    await vi.waitFor(async () => {
      const next = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
      expect(next.bots[0]?.sessions).toHaveLength(2);
      expect(next.bots[0]?.sessions[0]?.preview).toBe("Fresh canonical preview");
    });

    await cleanup();
  });

  it("populates group.preview and newer updatedAt from latest kind=message entry in groups.log on refreshGroups and refreshSingleRoom", async () => {
    const paseo = createMockPaseoApi();
    const serverHarness = createMockServerContext(paseo.api);
    const createdClients: FakeHermesClientController[] = [];
    const longBody = `Line one\nLine   two ${"x".repeat(130)}`;

    const cleanup = createServerPlugin(serverHarness.server, {
      refreshIntervalMs: 0,
      createHermesClient: (config) => {
        const fake = createFakeHermesClient(config);
        fake.setGroupLog("rm1", {
          entries: [
            {
              id: "e-1",
              roomId: "rm1",
              seq: 1,
              kind: "message",
              sender: "poteto",
              senderRole: "bot",
              text: "Earlier note",
              mentions: [],
              isUserEscalation: false,
              createdAt: "2026-12-13T08:01:00.000Z",
            },
            {
              id: "e-2",
              roomId: "rm1",
              seq: 2,
              kind: "message",
              sender: "pr-bot",
              senderRole: "bot",
              text: longBody,
              mentions: [],
              isUserEscalation: false,
              createdAt: "2026-12-13T08:05:00.000Z",
            },
            {
              id: "e-3",
              roomId: "rm1",
              seq: 3,
              kind: "status",
              sender: "system",
              text: "Discussion paused",
              createdAt: "2026-12-13T08:06:00.000Z",
            },
          ],
          approvals: [],
          escalation: null,
        });
        createdClients.push(fake);
        return fake.client;
      },
    });

    await vi.waitFor(async () => {
      const snap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
      expect(snap.groups[0]?.preview).toBeDefined();
    });

    const initialSnap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
    const initialGroup = initialSnap.groups[0];
    expect(initialGroup?.preview).toMatch(/^@pr-bot: Line one Line two x+…$/);
    expect(initialGroup?.preview?.length).toBe(120);
    expect(initialGroup?.updatedAt).toBe("2026-12-13T08:05:00.000Z");

    createdClients[0]?.setGroupLog("rm1", {
      entries: [
        {
          id: "e-4",
          roomId: "rm1",
          seq: 4,
          kind: "message",
          sender: "user",
          senderRole: "user",
          text: "Ship\n  it now",
          mentions: [],
          isUserEscalation: false,
          createdAt: "2026-12-13T08:07:00.000Z",
        },
      ],
      approvals: [],
      escalation: null,
    });

    await serverHarness.invokeRpc(RPC_SEND_GROUP_MESSAGE, {
      roomId: "rm1",
      text: "Ship\n  it now",
      eventId: "ev-user-preview",
    });

    await vi.waitFor(async () => {
      const snap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
      expect(snap.groups[0]?.preview).toBe("You: Ship it now");
      expect(snap.groups[0]?.updatedAt).toBe("2026-12-13T08:07:00.000Z");
    });

    await cleanup();
  });

  it("formats system group message previews without an @ prefix", async () => {
    const paseo = createMockPaseoApi();
    const serverHarness = createMockServerContext(paseo.api);
    const createdClients: FakeHermesClientController[] = [];

    const cleanup = createServerPlugin(serverHarness.server, {
      refreshIntervalMs: 0,
      createHermesClient: (config) => {
        const fake = createFakeHermesClient(config);
        fake.setGroupLog("rm1", {
          entries: [
            {
              id: "e-sys",
              roomId: "rm1",
              seq: 1,
              kind: "message",
              sender: "system",
              senderRole: "system",
              text: "Poteto joined the room",
              mentions: [],
              isUserEscalation: false,
              createdAt: "2026-12-13T08:01:00.000Z",
            },
          ],
          approvals: [],
          escalation: null,
        });
        createdClients.push(fake);
        return fake.client;
      },
    });

    await vi.waitFor(async () => {
      const snap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
      expect(snap.groups[0]?.preview).toBe("Poteto joined the room");
    });

    createdClients[0]?.setGroupLog("rm1", {
      entries: [
        {
          id: "e-sys-named",
          roomId: "rm1",
          seq: 2,
          kind: "message",
          sender: "Hermes",
          senderRole: "system",
          text: "Room topic updated",
          mentions: [],
          isUserEscalation: false,
          createdAt: "2026-12-13T08:02:00.000Z",
        },
      ],
      approvals: [],
      escalation: null,
    });
    createdClients[0]?.emitEvent({ kind: "groups_changed", roomIds: ["rm1"] });

    await vi.waitFor(async () => {
      const snap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
      expect(snap.groups[0]?.preview).toBe("Hermes: Room topic updated");
      expect(snap.groups[0]?.preview?.startsWith("@")).toBe(false);
    });

    await cleanup();
  });

  it("treats an empty listSessions response as authoritative while preserving bot.sessions fallback on failure", async () => {
    const paseo = createMockPaseoApi();
    const serverHarness = createMockServerContext(paseo.api);
    const createdClients: FakeHermesClientController[] = [];
    let shouldFailListSessions = false;

    const cleanup = createServerPlugin(serverHarness.server, {
      refreshIntervalMs: 0,
      createHermesClient: (config) => {
        const fake = createFakeHermesClient(config);
        fake.setBots([
          {
            connectionId: config.connectionId,
            profile: "poteto",
            title: "Poteto",
            served: true,
            canonicalSessionId: "bot-chat-poteto",
            isRunning: false,
            unreadCount: 0,
            waitingCount: 0,
            sessions: [
              {
                connectionId: config.connectionId,
                profile: "poteto",
                sessionId: "bot-chat-poteto",
                title: "Bot Chat",
                isCanonicalBotChat: true,
                updatedAt: "2026-12-13T08:00:00.000Z",
                isRunning: false,
                unreadCount: 0,
              },
              {
                connectionId: config.connectionId,
                profile: "poteto",
                sessionId: "stale-oneshot",
                title: "Stale thread",
                isCanonicalBotChat: false,
                updatedAt: "2026-12-13T07:50:00.000Z",
                isRunning: false,
                unreadCount: 0,
              },
            ],
          },
        ]);
        fake.client.listSessions = async () => {
          if (shouldFailListSessions) {
            throw new Error("listSessions unavailable");
          }
          return [];
        };
        createdClients.push(fake);
        return fake.client;
      },
    });

    await vi.waitFor(async () => {
      const snap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
      expect(snap.bots).toHaveLength(1);
      expect(snap.bots[0]?.sessions.map((s) => s.sessionId)).toEqual(["bot-chat-poteto"]);
    });

    shouldFailListSessions = true;
    createdClients[0]?.emitEvent({ kind: "sessions_changed", profiles: ["poteto"] });
    await vi.waitFor(async () => {
      const snap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
      expect(snap.bots[0]?.sessions.map((s) => s.sessionId)).toEqual([
        "bot-chat-poteto",
        "stale-oneshot",
      ]);
    });

    await cleanup();
  });

  it("drops stale slow bot and group refreshes behind newer event-driven refreshes", async () => {
    const paseo = createMockPaseoApi();
    const serverHarness = createMockServerContext(paseo.api);
    const createdClients: FakeHermesClientController[] = [];

    let releaseSlowProfiles!: () => void;
    const slowProfilesGate = new Promise<void>((resolve) => {
      releaseSlowProfiles = resolve;
    });
    let releaseSlowGroups!: () => void;
    const slowGroupsGate = new Promise<void>((resolve) => {
      releaseSlowGroups = resolve;
    });
    let profileCalls = 0;
    let groupCalls = 0;

    const cleanup = createServerPlugin(serverHarness.server, {
      refreshIntervalMs: 0,
      createHermesClient: (config) => {
        const fake = createFakeHermesClient(config);
        fake.client.listProfiles = async () => {
          profileCalls += 1;
          const call = profileCalls;
          if (call === 1) {
            await slowProfilesGate;
            return [
              {
                connectionId: config.connectionId,
                profile: "poteto",
                title: "Stale Poteto",
                served: false,
                canonicalSessionId: null,
                isRunning: false,
                unreadCount: 0,
                waitingCount: 0,
                sessions: [],
              },
            ];
          }
          return [
            {
              connectionId: config.connectionId,
              profile: "poteto",
              title: "Fresh Poteto",
              served: false,
              canonicalSessionId: null,
              isRunning: false,
              unreadCount: 0,
              waitingCount: 0,
              sessions: [],
            },
          ];
        };
        fake.client.listGroups = async () => {
          groupCalls += 1;
          const call = groupCalls;
          if (call === 1) {
            await slowGroupsGate;
            return [
              {
                connectionId: config.connectionId,
                roomId: "rm1",
                name: "stale-room",
                members: ["poteto"],
                isRunning: false,
                unreadCount: 0,
                waitingCount: 0,
                updatedAt: "2026-12-13T08:00:00.000Z",
              },
            ];
          }
          return [
            {
              connectionId: config.connectionId,
              roomId: "rm1",
              name: "fresh-room",
              members: ["poteto", "pr-bot"],
              isRunning: true,
              unreadCount: 0,
              waitingCount: 0,
              updatedAt: "2026-12-13T08:05:00.000Z",
            },
          ];
        };
        createdClients.push(fake);
        return fake.client;
      },
    });

    await vi.waitFor(() => {
      expect(profileCalls).toBe(1);
      expect(groupCalls).toBe(1);
    });

    createdClients[0]?.emitEvent({ kind: "sessions_changed", profiles: ["poteto"] });
    createdClients[0]?.emitEvent({ kind: "groups_changed", roomIds: ["rm1"] });

    await vi.waitFor(async () => {
      const snap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
      expect(snap.bots[0]?.title).toBe("Fresh Poteto");
      expect(snap.groups[0]?.name).toBe("fresh-room");
    });

    releaseSlowProfiles();
    releaseSlowGroups();
    await new Promise((resolve) => setTimeout(resolve, 25));

    const finalSnap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
    expect(finalSnap.bots[0]?.title).toBe("Fresh Poteto");
    expect(finalSnap.groups[0]?.name).toBe("fresh-room");

    await cleanup();
  });

  it("handles RPC_CREATE_BOT_SESSION with empty-session retention across refreshes and RPC_CREATE_GROUP", async () => {
    const paseo = createMockPaseoApi();
    const serverHarness = createMockServerContext(paseo.api);
    const createdClients: FakeHermesClientController[] = [];

    let listedSessions = [
      {
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "sess-canonical",
        title: "Bot Chat",
        isCanonicalBotChat: true,
        updatedAt: "2026-12-13T08:00:00.000Z",
        isRunning: false,
        unreadCount: 0,
      },
    ];
    let listedGroups: GroupRoomSummary[] = [];
    const createGroupCalls: Array<{
      readonly name: string;
      readonly members: ReadonlyArray<{ readonly profile: string; readonly displayName?: string }>;
    }> = [];

    const cleanup = createServerPlugin(serverHarness.server, {
      refreshIntervalMs: 0,
      createHermesClient: (config) => {
        const fake = createFakeHermesClient(config);
        fake.client.listProfiles = async () => [
          {
            connectionId: config.connectionId,
            profile: "poteto",
            title: "Poteto",
            served: true,
            canonicalSessionId: "sess-canonical",
            isRunning: false,
            unreadCount: 0,
            waitingCount: 0,
            sessions: [],
          },
          {
            connectionId: config.connectionId,
            profile: "pr-bot",
            title: "PR Bot",
            served: true,
            canonicalSessionId: "sess-pr",
            isRunning: false,
            unreadCount: 0,
            waitingCount: 0,
            sessions: [],
          },
          {
            connectionId: config.connectionId,
            profile: "offline-bot",
            title: "Offline Bot",
            served: false,
            canonicalSessionId: null,
            isRunning: false,
            unreadCount: 0,
            waitingCount: 0,
            sessions: [],
          },
        ];
        fake.client.listSessions = async (profile) =>
          profile === "poteto" ? [...listedSessions] : [];
        fake.client.listGroups = async () => [...listedGroups];
        fake.client.getGroupLog = async () => ({
          entries: [],
          approvals: [],
          escalation: null,
        });
        fake.client.createSession = async (profile, title) => ({
          connectionId: config.connectionId,
          profile,
          sessionId: "sess-fresh-empty",
          title: title ?? "New chat",
          isCanonicalBotChat: false,
          updatedAt: "2026-12-13T09:00:00.000Z",
          isRunning: false,
          unreadCount: 0,
          messageCount: 0,
        });
        fake.client.createGroup = async (input) => {
          createGroupCalls.push({ name: input.name, members: input.members });
          const created: GroupRoomSummary = {
            connectionId: config.connectionId,
            roomId: "rm-created-1",
            name: input.name,
            members: input.members.map((m) => m.profile),
            isRunning: false,
            unreadCount: 0,
            waitingCount: 0,
            updatedAt: "2026-12-13T09:05:00.000Z",
          };
          listedGroups = [created, ...listedGroups];
          return created;
        };
        createdClients.push(fake);
        return fake.client;
      },
    });

    await vi.waitFor(async () => {
      const snap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
      expect(snap.bots).toHaveLength(3);
    });

    // Unserved bot cannot create a session.
    await expect(
      serverHarness.invokeRpc(RPC_CREATE_BOT_SESSION, { profile: "offline-bot" }),
    ).rejects.toThrow("not served");

    // Creating a new empty session immediately appears in the snapshot.
    const createdSessionRes = await serverHarness.invokeRpc(RPC_CREATE_BOT_SESSION, {
      profile: "poteto",
    });
    expect(createdSessionRes.session.sessionId).toBe("sess-fresh-empty");

    const afterCreateSnap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
    expect(
      afterCreateSnap.bots.find((b) => b.profile === "poteto")?.sessions.map((s) => s.sessionId),
    ).toEqual(["sess-canonical", "sess-fresh-empty"]);

    // Survives a refreshBots cycle while /api/sessions (min_messages=1) omits the 0-message session.
    createdClients[0]?.emitEvent({ kind: "sessions_changed", profiles: ["poteto"] });
    await new Promise((resolve) => setTimeout(resolve, 25));
    const afterEmptyRefreshSnap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
    expect(
      afterEmptyRefreshSnap.bots
        .find((b) => b.profile === "poteto")
        ?.sessions.map((s) => s.sessionId),
    ).toEqual(["sess-canonical", "sess-fresh-empty"]);

    // Once Hermes returns the persisted session with a real title/preview, it replaces the local entry.
    listedSessions = [
      ...listedSessions,
      {
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "sess-fresh-empty",
        title: "First question",
        isCanonicalBotChat: false,
        updatedAt: "2026-12-13T09:02:00.000Z",
        isRunning: false,
        unreadCount: 0,
      },
    ];
    createdClients[0]?.emitEvent({ kind: "sessions_changed", profiles: ["poteto"] });
    await vi.waitFor(async () => {
      const snap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
      const poteto = snap.bots.find((b) => b.profile === "poteto");
      expect(poteto?.sessions.find((s) => s.sessionId === "sess-fresh-empty")?.title).toBe(
        "First question",
      );
    });

    // RPC_CREATE_GROUP rejects offline member profiles and insufficient unique handles.
    await expect(
      serverHarness.invokeRpc(RPC_CREATE_GROUP, {
        name: "Bad group",
        members: ["poteto", "offline-bot"],
      }),
    ).rejects.toThrow("not served");
    await expect(
      serverHarness.invokeRpc(RPC_CREATE_GROUP, {
        name: "Dup group",
        members: ["poteto", "POTETO"],
      }),
    ).rejects.toThrow("between 2 and 6");

    // RPC_CREATE_GROUP enriches displayName from bots and updates snapshot immediately.
    const createdGroupRes = await serverHarness.invokeRpc(RPC_CREATE_GROUP, {
      name: "Release Crew",
      members: ["poteto", "pr-bot"],
    });
    expect(createdGroupRes.room).toMatchObject({
      roomId: "rm-created-1",
      name: "Release Crew",
      members: ["poteto", "pr-bot"],
    });
    expect(createGroupCalls).toEqual([
      {
        name: "Release Crew",
        members: [
          { profile: "poteto", displayName: "Poteto" },
          { profile: "pr-bot", displayName: "PR Bot" },
        ],
      },
    ]);

    const afterGroupSnap = await serverHarness.invokeRpc(RPC_GET_SNAPSHOT, {});
    expect(afterGroupSnap.groups.map((g) => g.roomId)).toContain("rm-created-1");

    await cleanup();
  });
});
