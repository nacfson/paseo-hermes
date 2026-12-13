import { randomUUID } from "node:crypto";
import type { PaseoApi } from "@getpaseo/client";
import type { PluginCleanup } from "@getpaseo/plugin";
import type {
  PluginServerContext,
  PluginSettingsState,
} from "@getpaseo/plugin/server";
import {
  HermesGatewayClient,
  type CreateGroupInput,
  type HermesClientConfig,
  type HermesGatewayEvent,
} from "./server/hermes/client.js";
import { BOT_CHAT_TITLE } from "./server/hermes/protocol.js";
import { RelayCoordinator } from "./server/relay/coordinator.js";
import { PaseoRelayBridge } from "./server/relay/paseo-bridge.js";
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
} from "./shared/contracts.js";
import type {
  BotEntry,
  BotSessionSummary,
  ChatMessage,
  ConnectionStatus,
  GroupLogEntry,
  GroupRoomSummary,
  GroupStreamEvent,
  NeedsYouItem,
  PluginSettingsValues,
  RelaySnapshot,
  SessionStreamEvent,
} from "./shared/types.js";

const DEFAULT_REFRESH_INTERVAL_MS = 30_000;
const DEFAULT_AVATAR_CACHE_TTL_MS = 300_000;
const DEFAULT_AVATAR_ERROR_RETRY_MS = 60_000;
const MAX_GROUP_PREVIEW_CHARS = 120;
const MAX_RECENTLY_CREATED_SESSIONS_PER_PROFILE = 20;
const MIN_GROUP_MEMBERS = 2;
const MAX_GROUP_MEMBERS = 6;
const RESERVED_GROUP_HANDLES = new Set(["all", "everyone"]);
const EPOCH_ISO = new Date(0).toISOString();

type HermesPromptItem = Extract<NeedsYouItem, { kind: "hermes_prompt" }>;
type GroupApprovalItem = Extract<NeedsYouItem, { kind: "group_approval" }>;
type GroupEscalationItem = Extract<NeedsYouItem, { kind: "group_escalation" }>;

export interface HermesGroupLogResult {
  readonly entries: GroupLogEntry[];
  readonly approvals: GroupApprovalItem[];
  readonly escalation: GroupEscalationItem | null;
}

export interface HermesSessionResumeResult {
  readonly sessionId: string;
  readonly revision: number;
  readonly messages: ChatMessage[];
  readonly isRunning: boolean;
  readonly pendingPrompts: HermesPromptItem[];
}

export interface HermesClientLike {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  reconnect(): Promise<void>;
  getStatus(): ConnectionStatus;
  onStatus(listener: (status: ConnectionStatus) => void): () => void;
  onEvent(listener: (event: HermesGatewayEvent) => void): () => void;
  unwatchSession(profile: string, sessionId: string): void;
  listProfiles(): Promise<BotEntry[]>;
  listSessions(profile: string): Promise<BotSessionSummary[]>;
  getProfileAsset?(profile: string, asset?: string): Promise<string | null>;
  createSession?(profile: string, title?: string): Promise<BotSessionSummary>;
  resumeSession(profile: string, sessionId: string): Promise<HermesSessionResumeResult>;
  submitPrompt(
    profile: string,
    sessionId: string,
    text: string,
    submissionId?: string,
  ): Promise<void>;
  respondPrompt(
    profile: string,
    sessionId: string,
    promptId: string,
    kind: "approval" | "clarify",
    payload: { choice?: string; answer?: string },
  ): Promise<void>;
  listGroups(): Promise<GroupRoomSummary[]>;
  createGroup?(input: CreateGroupInput): Promise<GroupRoomSummary>;
  getGroupLog(
    roomId: string,
    roomName: string,
    sinceSeq?: number,
  ): Promise<HermesGroupLogResult>;
  sendGroupMessage(roomId: string, text: string, eventId?: string): Promise<void>;
  stopGroup(roomId: string, cancelId?: string): Promise<void>;
  continueGroup(roomId: string, discussionEventId: string): Promise<void>;
  approveGroupRequest(params: {
    roomId: string;
    memberId: string;
    taskId: string;
    executionGeneration: number;
    requestId: string;
    choice: "once" | "session" | "always" | "deny";
  }): Promise<void>;
}

export interface ServerPluginDependencies {
  readonly paseo?: PaseoApi;
  readonly createHermesClient?: (config: HermesClientConfig) => HermesClientLike;
  readonly turnStartGraceMs?: number;
  readonly refreshIntervalMs?: number;
  readonly now?: () => number;
  readonly avatarCacheTtlMs?: number;
  readonly avatarErrorRetryMs?: number;
}

interface AvatarCacheEntry {
  readonly dataUrl: string | null;
  readonly fetchedAt: number;
  readonly hadAvatar: boolean;
  readonly isError: boolean;
}

type RoomUpdatePayload =
  | {
      readonly kind: "log";
      readonly client: HermesClientLike;
      readonly room: GroupRoomSummary | null;
      readonly log: HermesGroupLogResult;
    }
  | {
      readonly kind: "attention_sync";
    }
  | {
      readonly kind: "error";
      readonly client: HermesClientLike;
      readonly message: string;
    };

function nonEmpty(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function toHermesClientConfig(settings: PluginSettingsValues): HermesClientConfig {
  const connectionId = settings.transportMode === "local" ? "local" : settings.sshHost;
  return {
    connectionId,
    mode: settings.transportMode,
    sshHost: settings.sshHost,
    ...(nonEmpty(settings.sshCommand) ? { sshCommand: nonEmpty(settings.sshCommand) } : {}),
    ...(nonEmpty(settings.hermesCommand)
      ? { hermesCommand: nonEmpty(settings.hermesCommand) }
      : {}),
  };
}

function isSameTransportConfig(a: HermesClientConfig | null, b: HermesClientConfig): boolean {
  if (!a) {
    return false;
  }
  return (
    a.connectionId === b.connectionId &&
    a.mode === b.mode &&
    a.sshHost === b.sshHost &&
    (a.sshCommand ?? "") === (b.sshCommand ?? "") &&
    (a.hermesCommand ?? "") === (b.hermesCommand ?? "")
  );
}

function sessionPromptKey(profile: string, sessionId: string): string {
  return `${profile}\0${sessionId}`;
}

function waitForAbort(signal: AbortSignal, pluginSignal: AbortSignal): Promise<void> {
  if (signal.aborted || pluginSignal.aborted) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      pluginSignal.removeEventListener("abort", onAbort);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    pluginSignal.addEventListener("abort", onAbort, { once: true });
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatGroupPreviewText(
  entry: Extract<GroupLogEntry, { kind: "message" }>,
  collapsedText: string,
): string {
  switch (entry.senderRole) {
    case "user":
      return `You: ${collapsedText}`;
    case "bot": {
      const handle = entry.sender.trim().replace(/^@+/, "") || "bot";
      return `@${handle}: ${collapsedText}`;
    }
    case "system": {
      const sender = entry.sender.trim();
      if (!sender || sender.toLowerCase() === "system") {
        return collapsedText;
      }
      return `${sender}: ${collapsedText}`;
    }
    default: {
      const _exhaustive: never = entry.senderRole;
      return _exhaustive;
    }
  }
}

function extractGroupPreview(
  entries: readonly GroupLogEntry[],
): { preview: string | null; updatedAt?: string } {
  let latest: Extract<GroupLogEntry, { kind: "message" }> | null = null;
  let latestCollapsed = "";
  for (const entry of entries) {
    if (entry.kind !== "message") {
      continue;
    }
    const collapsed = entry.text.replace(/\s+/g, " ").trim();
    if (!collapsed) {
      continue;
    }
    if (!latest || entry.seq >= latest.seq) {
      latest = entry;
      latestCollapsed = collapsed;
    }
  }
  if (!latest) {
    return { preview: null };
  }
  const full = formatGroupPreviewText(latest, latestCollapsed);
  const preview =
    full.length > MAX_GROUP_PREVIEW_CHARS
      ? `${full.slice(0, MAX_GROUP_PREVIEW_CHARS - 1)}…`
      : full;
  return { preview, updatedAt: latest.createdAt };
}

function ensureCanonicalSession(
  bot: BotEntry,
  sessions: readonly BotSessionSummary[],
  canonicalSessionId: string | null,
): BotSessionSummary[] {
  if (!canonicalSessionId) {
    return [...sessions];
  }
  if (sessions.some((session) => session.sessionId === canonicalSessionId)) {
    return [...sessions];
  }
  const existingFromBot = bot.sessions.find(
    (session) => session.sessionId === canonicalSessionId || session.isCanonicalBotChat,
  );
  const canonicalEntry: BotSessionSummary = existingFromBot
    ? {
        ...existingFromBot,
        sessionId: canonicalSessionId,
        title: existingFromBot.title || BOT_CHAT_TITLE,
        isCanonicalBotChat: true,
        updatedAt: bot.lastActiveAt ?? existingFromBot.updatedAt,
        ...(bot.preview !== undefined
          ? { preview: bot.preview }
          : existingFromBot.preview !== undefined
            ? { preview: existingFromBot.preview }
            : {}),
      }
    : {
        connectionId: bot.connectionId,
        profile: bot.profile,
        sessionId: canonicalSessionId,
        title: BOT_CHAT_TITLE,
        isCanonicalBotChat: true,
        updatedAt: bot.lastActiveAt ?? EPOCH_ISO,
        isRunning: bot.isRunning,
        unreadCount: bot.unreadCount,
        ...(bot.preview !== undefined ? { preview: bot.preview } : {}),
      };
  return [canonicalEntry, ...sessions];
}

/** Wires settings, Hermes gateway client, Paseo daemon bridge, coordinator, RPCs, and live subscriptions. */
export function createServerPlugin(
  server: PluginServerContext,
  deps: ServerPluginDependencies = {},
): PluginCleanup {
  const createHermesClient =
    deps.createHermesClient ?? ((config: HermesClientConfig) => new HermesGatewayClient(config));
  const refreshIntervalMs = deps.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS;
  const now = deps.now ?? Date.now;
  const avatarCacheTtlMs = Math.max(0, deps.avatarCacheTtlMs ?? DEFAULT_AVATAR_CACHE_TTL_MS);
  const avatarErrorRetryMs = Math.max(0, deps.avatarErrorRetryMs ?? DEFAULT_AVATAR_ERROR_RETRY_MS);
  const pluginAbort = new AbortController();

  let disposed = false;
  let activeClient: HermesClientLike | null = null;
  let activeClientConfig: HermesClientConfig | null = null;
  let activeClientUnsubs: Array<() => void> = [];
  let inFlightRefreshByClient = new WeakMap<HermesClientLike, Promise<void>>();
  let lifecycleQueue: Promise<void> = Promise.resolve();
  let avatarCacheGeneration = 0;
  let botRefreshGeneration = 0;
  let groupRefreshGeneration = 0;
  const roomLogGenerations = new Map<string, number>();

  const avatarCache = new Map<string, AvatarCacheEntry>();
  const recentlyCreatedSessions = new Map<string, BotSessionSummary[]>();

  const sessionPrompts = new Map<string, HermesPromptItem[]>();
  const sessionEventListeners = new Set<
    (profile: string, sessionId: string, event: SessionStreamEvent) => void
  >();
  const clientSwapListeners = new Set<(client: HermesClientLike) => void>();
  const roomUpdateListeners = new Map<string, Set<(update: RoomUpdatePayload) => void>>();
  const watchedSessionCounts = new Map<
    HermesClientLike,
    Map<string, number>
  >();
  const disconnectPromiseByClient = new WeakMap<HermesClientLike, Promise<void>>();

  function disconnectClientOnce(client: HermesClientLike): Promise<void> {
    const existing = disconnectPromiseByClient.get(client);
    if (existing) {
      return existing;
    }
    const promise = client.disconnect().catch(() => undefined);
    disconnectPromiseByClient.set(client, promise);
    return promise;
  }

  const coordinator = new RelayCoordinator({
    syncNotifier: {
      notifyBotCanonicalChat: async (profile, text) => {
        const client = await ensureConnectedClient();
        const canonicalSessionId = await resolveCanonicalSessionId(client, profile);
        await client.submitPrompt(profile, canonicalSessionId, text);
      },
    },
  });

  const bridge = new PaseoRelayBridge({
    server,
    coordinator,
    ...(deps.paseo ? { paseo: deps.paseo } : {}),
    ...(deps.turnStartGraceMs !== undefined ? { turnStartGraceMs: deps.turnStartGraceMs } : {}),
  });

  const settingsStore = server.registerSettings(RELAY_SETTINGS);

  function enqueueLifecycle<T>(work: () => Promise<T>): Promise<T> {
    const run = lifecycleQueue.then(work, work);
    lifecycleQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function applySessionPrompts(
    profile: string,
    sessionId: string,
    prompts: readonly HermesPromptItem[],
  ): void {
    const key = sessionPromptKey(profile, sessionId);
    if (prompts.length === 0) {
      sessionPrompts.delete(key);
    } else {
      sessionPrompts.set(key, [...prompts]);
    }
    coordinator.setBotPrompts(profile, sessionId, prompts);
  }

  function addSessionPrompt(
    profile: string,
    sessionId: string,
    prompt: HermesPromptItem,
  ): void {
    const key = sessionPromptKey(profile, sessionId);
    const existing = sessionPrompts.get(key) ?? [];
    const next = existing.filter((item) => item.promptId !== prompt.promptId);
    next.push(prompt);
    applySessionPrompts(profile, sessionId, next);
  }

  function removeSessionPrompt(profile: string, sessionId: string, promptId: string): void {
    const key = sessionPromptKey(profile, sessionId);
    const existing = sessionPrompts.get(key);
    if (!existing) {
      return;
    }
    const next = existing.filter((item) => item.promptId !== promptId);
    applySessionPrompts(profile, sessionId, next);
  }

  function emitRoomUpdate(roomId: string, update: RoomUpdatePayload): void {
    const listeners = roomUpdateListeners.get(roomId);
    if (!listeners) {
      return;
    }
    for (const listener of [...listeners]) {
      listener(update);
    }
  }

  async function resolveCanonicalSessionId(
    client: HermesClientLike,
    profile: string,
  ): Promise<string> {
    const fromSnapshot = coordinator.getSnapshot().bots.find((bot) => bot.profile === profile);
    const cachedId =
      fromSnapshot?.canonicalSessionId ??
      fromSnapshot?.sessions.find((session) => session.isCanonicalBotChat)?.sessionId;
    if (cachedId) {
      return cachedId;
    }

    try {
      const profiles = await client.listProfiles();
      const matched = profiles.find((bot) => bot.profile === profile);
      if (matched?.canonicalSessionId) {
        return matched.canonicalSessionId;
      }
      const fromProfileSessions = matched?.sessions.find(
        (session) => session.isCanonicalBotChat,
      )?.sessionId;
      if (fromProfileSessions) {
        return fromProfileSessions;
      }
    } catch {
      // Fall back to direct session listing below.
    }

    const sessions = await client.listSessions(profile);
    const canonical = sessions.find((session) => session.isCanonicalBotChat)?.sessionId;
    if (!canonical) {
      throw new Error(`No canonical Bot Chat session found for profile ${profile}`);
    }
    return canonical;
  }

  function clearAvatarCache(): void {
    avatarCache.clear();
    avatarCacheGeneration += 1;
  }

  async function resolveBotAvatar(
    client: HermesClientLike,
    bot: BotEntry,
  ): Promise<string | null | undefined> {
    if (bot.hasAvatar === false) {
      avatarCache.set(bot.profile, {
        dataUrl: null,
        fetchedAt: now(),
        hadAvatar: false,
        isError: false,
      });
      return null;
    }
    if (!client.getProfileAsset) {
      return bot.avatarDataUrl;
    }

    const expectedHadAvatar = bot.hasAvatar ?? true;
    const cached = avatarCache.get(bot.profile);
    const currentNow = now();
    if (cached && cached.hadAvatar === expectedHadAvatar) {
      const ttl = cached.isError ? avatarErrorRetryMs : avatarCacheTtlMs;
      if (currentNow - cached.fetchedAt < ttl) {
        return cached.dataUrl;
      }
    }

    const generation = avatarCacheGeneration;
    try {
      const dataUrl = await client.getProfileAsset(bot.profile, "avatar");
      const settledAt = now();
      if (!disposed && activeClient === client && avatarCacheGeneration === generation) {
        avatarCache.set(bot.profile, {
          dataUrl,
          fetchedAt: settledAt,
          hadAvatar: expectedHadAvatar,
          isError: false,
        });
      }
      return dataUrl;
    } catch {
      const failedAt = now();
      const fallbackDataUrl = cached?.dataUrl ?? null;
      if (!disposed && activeClient === client && avatarCacheGeneration === generation) {
        avatarCache.set(bot.profile, {
          dataUrl: fallbackDataUrl,
          fetchedAt: failedAt,
          hadAvatar: expectedHadAvatar,
          isError: true,
        });
      }
      return fallbackDataUrl;
    }
  }

  function syncGroupLogToCoordinator(roomId: string, log: HermesGroupLogResult): void {
    const { preview, updatedAt } = extractGroupPreview(log.entries);
    coordinator.setGroupPreview(roomId, preview, updatedAt);
    coordinator.setGroupAttention(roomId, log.approvals, log.escalation);
  }

  function recordRecentlyCreatedSession(
    profile: string,
    session: BotSessionSummary,
  ): void {
    const existing = recentlyCreatedSessions.get(profile) ?? [];
    const next = [
      session,
      ...existing.filter((item) => item.sessionId !== session.sessionId),
    ].slice(0, MAX_RECENTLY_CREATED_SESSIONS_PER_PROFILE);
    recentlyCreatedSessions.set(profile, next);
  }

  function mergeRecentlyCreatedSessions(
    profile: string,
    sessions: readonly BotSessionSummary[],
    fetchedSessionIds: ReadonlySet<string> | null,
  ): BotSessionSummary[] {
    const stored = recentlyCreatedSessions.get(profile);
    if (!stored || stored.length === 0) {
      return [...sessions];
    }

    let remaining = stored;
    if (fetchedSessionIds) {
      remaining = stored.filter((item) => !fetchedSessionIds.has(item.sessionId));
      if (remaining.length === 0) {
        recentlyCreatedSessions.delete(profile);
        return [...sessions];
      }
      if (remaining.length !== stored.length) {
        recentlyCreatedSessions.set(profile, remaining);
      }
    }

    const existingIds = new Set(sessions.map((item) => item.sessionId));
    const missing = remaining.filter((item) => !existingIds.has(item.sessionId));
    if (missing.length === 0) {
      return [...sessions];
    }

    const canonical: BotSessionSummary[] = [];
    const regular: BotSessionSummary[] = [];
    for (const item of [...sessions, ...missing]) {
      if (item.isCanonicalBotChat) {
        canonical.push(item);
      } else {
        regular.push(item);
      }
    }
    regular.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return [...canonical, ...regular];
  }

  async function refreshBots(client: HermesClientLike): Promise<void> {
    if (disposed || activeClient !== client || client.getStatus().kind !== "connected") {
      return;
    }
    const generation = (botRefreshGeneration += 1);
    const profiles = await client.listProfiles();
    if (disposed || activeClient !== client || botRefreshGeneration !== generation) {
      return;
    }
    const enrichedResults = await Promise.all(
      profiles.map(
        async (
          bot,
        ): Promise<{
          readonly bot: BotEntry;
          readonly fetchedSessionIds: ReadonlySet<string> | null;
        }> => {
          try {
            const [sessionsResult, avatarResult] = await Promise.allSettled([
              bot.served
                ? client.listSessions(bot.profile)
                : Promise.resolve<BotSessionSummary[] | null>(null),
              resolveBotAvatar(client, bot),
            ]);
            const fetchedSessions =
              sessionsResult.status === "fulfilled" ? sessionsResult.value : null;
            const baseSessions = fetchedSessions !== null ? fetchedSessions : bot.sessions;
            const canonicalSessionId =
              bot.canonicalSessionId ??
              baseSessions.find((session) => session.isCanonicalBotChat)?.sessionId ??
              null;
            const sessions = bot.served
              ? ensureCanonicalSession(bot, baseSessions, canonicalSessionId)
              : baseSessions;
            const avatarDataUrl =
              avatarResult.status === "fulfilled" ? avatarResult.value : undefined;
            return {
              bot: {
                ...bot,
                canonicalSessionId,
                sessions,
                ...(avatarDataUrl !== undefined ? { avatarDataUrl } : {}),
              },
              fetchedSessionIds:
                fetchedSessions !== null
                  ? new Set(fetchedSessions.map((session) => session.sessionId))
                  : null,
            };
          } catch {
            return { bot, fetchedSessionIds: null };
          }
        },
      ),
    );
    if (disposed || activeClient !== client || botRefreshGeneration !== generation) {
      return;
    }
    const enriched = enrichedResults.map(({ bot, fetchedSessionIds }) =>
      bot.served
        ? {
            ...bot,
            sessions: mergeRecentlyCreatedSessions(
              bot.profile,
              bot.sessions,
              fetchedSessionIds,
            ),
          }
        : bot,
    );
    coordinator.setBots(enriched);
  }

  async function fetchAndSyncRoomLog(
    client: HermesClientLike,
    roomId: string,
    roomName: string,
    fallbackRoom: GroupRoomSummary | null,
  ): Promise<void> {
    const roomGeneration = (roomLogGenerations.get(roomId) ?? 0) + 1;
    roomLogGenerations.set(roomId, roomGeneration);
    try {
      const log = await client.getGroupLog(roomId, roomName);
      if (
        disposed ||
        activeClient !== client ||
        roomLogGenerations.get(roomId) !== roomGeneration
      ) {
        return;
      }
      syncGroupLogToCoordinator(roomId, log);
      const mergedRoom =
        coordinator.getSnapshot().groups.find((entry) => entry.roomId === roomId) ??
        fallbackRoom;
      emitRoomUpdate(roomId, { kind: "log", client, room: mergedRoom, log });
    } catch (error) {
      if (
        !disposed &&
        activeClient === client &&
        roomLogGenerations.get(roomId) === roomGeneration
      ) {
        emitRoomUpdate(roomId, { kind: "error", client, message: errorMessage(error) });
      }
    }
  }

  async function refreshGroups(
    client: HermesClientLike,
    targetRoomIds?: readonly string[] | null,
  ): Promise<void> {
    if (disposed || activeClient !== client || client.getStatus().kind !== "connected") {
      return;
    }
    const generation = (groupRefreshGeneration += 1);
    const groups = await client.listGroups();
    if (disposed || activeClient !== client) {
      return;
    }
    const isLatestGroupList = groupRefreshGeneration === generation;
    if (isLatestGroupList) {
      coordinator.setGroups(groups);
    }

    const targetSet =
      targetRoomIds && targetRoomIds.length > 0 ? new Set(targetRoomIds) : null;
    if (!targetSet && !isLatestGroupList) {
      return;
    }
    const activeGroups = isLatestGroupList ? groups : coordinator.getSnapshot().groups;
    const roomsToRefresh = targetSet
      ? activeGroups.filter((group) => targetSet.has(group.roomId))
      : activeGroups;

    await Promise.allSettled(
      roomsToRefresh.map((group) =>
        fetchAndSyncRoomLog(client, group.roomId, group.name, group),
      ),
    );
  }

  async function refreshSingleRoom(client: HermesClientLike, roomId: string): Promise<void> {
    if (disposed || activeClient !== client || client.getStatus().kind !== "connected") {
      return;
    }
    const existingGroup =
      coordinator.getSnapshot().groups.find((group) => group.roomId === roomId) ?? null;
    const roomName = existingGroup?.name ?? roomId;
    await fetchAndSyncRoomLog(client, roomId, roomName, existingGroup);
  }

  function refreshHermesState(client: HermesClientLike): Promise<void> {
    if (disposed || activeClient !== client || client.getStatus().kind !== "connected") {
      return Promise.resolve();
    }
    const existing = inFlightRefreshByClient.get(client);
    if (existing) {
      return existing;
    }
    const run = Promise.allSettled([refreshBots(client), refreshGroups(client)]).then(
      () => undefined,
      () => undefined,
    );
    const wrapped = run.finally(() => {
      if (inFlightRefreshByClient.get(client) === wrapped) {
        inFlightRefreshByClient.delete(client);
      }
    });
    inFlightRefreshByClient.set(client, wrapped);
    return wrapped;
  }

  async function disposeActiveClient(): Promise<void> {
    for (const unsub of activeClientUnsubs) {
      unsub();
    }
    activeClientUnsubs = [];
    const client = activeClient;
    activeClient = null;
    activeClientConfig = null;
    sessionPrompts.clear();
    recentlyCreatedSessions.clear();
    clearAvatarCache();
    botRefreshGeneration += 1;
    groupRefreshGeneration += 1;
    roomLogGenerations.clear();
    if (client) {
      watchedSessionCounts.delete(client);
      await disconnectClientOnce(client);
    }
    coordinator.setBots([]);
    coordinator.setGroups([]);
  }

  function handleGatewayEvent(client: HermesClientLike, event: HermesGatewayEvent): void {
    if (disposed || activeClient !== client) {
      return;
    }
    switch (event.kind) {
      case "session_event": {
        if (event.event.kind === "snapshot") {
          applySessionPrompts(event.profile, event.sessionId, event.event.pendingPrompts);
        } else if (event.event.kind === "prompt_pending") {
          addSessionPrompt(event.profile, event.sessionId, event.event.prompt);
        } else if (event.event.kind === "prompt_resolved") {
          removeSessionPrompt(event.profile, event.sessionId, event.event.promptId);
        }
        for (const listener of [...sessionEventListeners]) {
          listener(event.profile, event.sessionId, event.event);
        }
        return;
      }
      case "groups_changed": {
        void refreshGroups(client, event.roomIds).catch(() => undefined);
        return;
      }
      case "sessions_changed": {
        void refreshBots(client).catch(() => undefined);
        return;
      }
      default: {
        const _exhaustive: never = event;
        void _exhaustive;
      }
    }
  }

  async function applySettingsValues(values: PluginSettingsValues): Promise<void> {
    if (disposed) {
      return;
    }
    coordinator.updateSettings(values);
    const nextConfig = toHermesClientConfig(values);
    if (activeClient && isSameTransportConfig(activeClientConfig, nextConfig)) {
      return;
    }

    await disposeActiveClient();
    if (disposed) {
      return;
    }

    const client = createHermesClient(nextConfig);
    activeClient = client;
    activeClientConfig = nextConfig;
    watchedSessionCounts.set(client, new Map());

    let previousStatusKind: ConnectionStatus["kind"] = client.getStatus().kind;
    coordinator.setConnectionStatus(client.getStatus());

    activeClientUnsubs = [
      client.onStatus((status) => {
        if (disposed || activeClient !== client) {
          return;
        }
        const becameConnected =
          status.kind === "connected" && previousStatusKind !== "connected";
        previousStatusKind = status.kind;
        coordinator.setConnectionStatus(status);
        if (becameConnected) {
          clearAvatarCache();
          inFlightRefreshByClient.delete(client);
          void refreshHermesState(client);
        }
      }),
      client.onEvent((event) => {
        handleGatewayEvent(client, event);
      }),
    ];

    try {
      await client.connect();
    } catch (error) {
      if (!disposed && activeClient === client && client.getStatus().kind !== "error") {
        coordinator.setConnectionStatus({
          kind: "error",
          message: errorMessage(error),
          retryAt: null,
        });
      }
      return;
    }

    if (!disposed && activeClient === client && client.getStatus().kind === "connected") {
      await refreshHermesState(client);
      for (const listener of [...clientSwapListeners]) {
        listener(client);
      }
    }
  }

  async function ensureConnectedClient(): Promise<HermesClientLike> {
    await startupReady;
    await lifecycleQueue;
    const client = activeClient;
    if (!client) {
      throw new Error("Hermes gateway client is unavailable");
    }
    if (client.getStatus().kind === "connecting") {
      await client.connect();
    } else if (client.getStatus().kind === "disconnected") {
      await client.connect();
    }
    if (client.getStatus().kind !== "connected") {
      throw new Error("Hermes gateway client is not connected");
    }
    return client;
  }

  function incrementWatchedSession(
    client: HermesClientLike,
    profile: string,
    sessionId: string,
  ): () => void {
    let counts = watchedSessionCounts.get(client);
    if (!counts) {
      counts = new Map();
      watchedSessionCounts.set(client, counts);
    }
    const key = sessionPromptKey(profile, sessionId);
    counts.set(key, (counts.get(key) ?? 0) + 1);

    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      const currentCounts = watchedSessionCounts.get(client);
      if (!currentCounts) {
        return;
      }
      const next = (currentCounts.get(key) ?? 1) - 1;
      if (next <= 0) {
        currentCounts.delete(key);
        client.unwatchSession(profile, sessionId);
      } else {
        currentCounts.set(key, next);
      }
    };
  }

  function currentRoomEscalation(roomId: string): GroupEscalationItem | null {
    for (const item of coordinator.getSnapshot().needsYou) {
      if (item.kind === "group_escalation" && item.roomId === roomId) {
        return item;
      }
    }
    return null;
  }

  function currentRoomApprovals(roomId: string): GroupApprovalItem[] {
    const approvals: GroupApprovalItem[] = [];
    for (const item of coordinator.getSnapshot().needsYou) {
      if (item.kind === "group_approval" && item.roomId === roomId) {
        approvals.push(item);
      }
    }
    return approvals;
  }

  // Register RPC and subscription handlers synchronously before startup awaits settle.
  server.handle(RPC_GET_SNAPSHOT, async (_input, context) => {
    await bridge.ensureHydrated(context.paseo).catch(() => undefined);
    return coordinator.getSnapshot();
  });

  server.handle(RPC_SEND_BOT_MESSAGE, async (input) => {
    const client = await ensureConnectedClient();
    const submissionId = nonEmpty(input.submissionId) ?? randomUUID();
    await client.submitPrompt(input.profile, input.sessionId, input.text, submissionId);
    const ok: true = true;
    return { ok, submissionId };
  });

  server.handle(RPC_CREATE_BOT_SESSION, async (input) => {
    const client = await ensureConnectedClient();
    if (!client.createSession) {
      throw new Error("Hermes gateway client does not support creating sessions");
    }
    const knownBot = coordinator
      .getSnapshot()
      .bots.find((bot) => bot.profile === input.profile);
    if (knownBot && !knownBot.served) {
      throw new Error(
        `Profile @${input.profile} is not served by the shared Hermes gateway`,
      );
    }
    const session = await client.createSession(input.profile, input.title);
    if (!disposed && activeClient === client) {
      recordRecentlyCreatedSession(input.profile, session);
      const currentBots = coordinator.getSnapshot().bots;
      let matchedBot = false;
      const nextBots = currentBots.map((bot) => {
        if (bot.profile !== input.profile) {
          return bot;
        }
        matchedBot = true;
        return {
          ...bot,
          sessions: mergeRecentlyCreatedSessions(input.profile, bot.sessions, null),
        };
      });
      if (matchedBot) {
        coordinator.setBots(nextBots);
      } else {
        void refreshBots(client).catch(() => undefined);
      }
    }
    return { session };
  });

  server.handle(RPC_CREATE_GROUP, async (input) => {
    const client = await ensureConnectedClient();
    if (!client.createGroup) {
      throw new Error("Hermes gateway client does not support creating groups");
    }
    const botsByProfile = new Map(
      coordinator.getSnapshot().bots.map((bot) => [bot.profile, bot]),
    );
    const seenHandles = new Set<string>();
    const memberInputs: Array<{ readonly profile: string; readonly displayName?: string }> = [];

    for (const rawMember of input.members) {
      const profile = rawMember.trim();
      if (!profile) {
        continue;
      }
      const handleKey = profile.toLowerCase();
      if (RESERVED_GROUP_HANDLES.has(handleKey)) {
        throw new Error(`Profile "@${profile}" cannot be used as a group member`);
      }
      if (seenHandles.has(handleKey)) {
        continue;
      }
      const knownBot = botsByProfile.get(profile);
      if (knownBot && !knownBot.served) {
        throw new Error(
          `Profile @${profile} is not served by the shared Hermes gateway`,
        );
      }
      seenHandles.add(handleKey);
      const displayName = nonEmpty(knownBot?.title);
      memberInputs.push({
        profile,
        ...(displayName ? { displayName } : {}),
      });
    }

    if (
      memberInputs.length < MIN_GROUP_MEMBERS ||
      memberInputs.length > MAX_GROUP_MEMBERS
    ) {
      throw new Error(
        `Group rooms require between ${MIN_GROUP_MEMBERS} and ${MAX_GROUP_MEMBERS} unique members`,
      );
    }

    const room = await client.createGroup({
      name: input.name,
      members: memberInputs,
    });
    if (!disposed && activeClient === client) {
      const currentGroups = coordinator.getSnapshot().groups;
      coordinator.setGroups([
        room,
        ...currentGroups.filter((existing) => existing.roomId !== room.roomId),
      ]);
      void refreshGroups(client, [room.roomId]).catch(() => undefined);
    }
    return { room };
  });

  server.handle(RPC_SEND_GROUP_MESSAGE, async (input) => {
    const client = await ensureConnectedClient();
    const eventId = nonEmpty(input.eventId) ?? randomUUID();
    await client.sendGroupMessage(input.roomId, input.text, eventId);
    coordinator.clearGroupEscalation(input.roomId);
    emitRoomUpdate(input.roomId, { kind: "attention_sync" });
    void refreshSingleRoom(client, input.roomId);
    const ok: true = true;
    return { ok, eventId };
  });

  server.handle(RPC_GROUP_CONTROL, async (input) => {
    const client = await ensureConnectedClient();
    if (input.action === "stop") {
      await client.stopGroup(input.roomId, input.cancelId);
      void refreshGroups(client, [input.roomId]);
      const ok: true = true;
      return { ok };
    }

    let discussionEventId = nonEmpty(input.discussionEventId);
    if (!discussionEventId) {
      const fromSnapshot = coordinator
        .getSnapshot()
        .groups.find((group) => group.roomId === input.roomId)?.activeDiscussionEventId;
      discussionEventId = nonEmpty(fromSnapshot ?? undefined);
    }
    if (!discussionEventId) {
      const generation = (groupRefreshGeneration += 1);
      const groups = await client.listGroups();
      if (!disposed && activeClient === client && groupRefreshGeneration === generation) {
        coordinator.setGroups(groups);
      }
      discussionEventId = nonEmpty(
        groups.find((group) => group.roomId === input.roomId)?.activeDiscussionEventId ?? undefined,
      );
    }
    if (!discussionEventId) {
      throw new Error(`No active discussion event ID for room ${input.roomId}`);
    }
    await client.continueGroup(input.roomId, discussionEventId);
    void refreshGroups(client, [input.roomId]);
    const ok: true = true;
    return { ok };
  });

  server.handle(RPC_RESOLVE_PASEO_PERMISSION, async (input, context) => {
    const { synced } = await bridge.resolvePermission(input, context.paseo);
    const ok: true = true;
    return { ok, synced };
  });

  server.handle(RPC_ANSWER_PASEO_QUESTION, async (input, context) => {
    const { synced } = await bridge.answerQuestion(input, context.paseo);
    const ok: true = true;
    return { ok, synced };
  });

  server.handle(RPC_RESOLVE_HERMES_PROMPT, async (input) => {
    const client = await ensureConnectedClient();
    if (input.promptKind === "approval") {
      await client.respondPrompt(input.profile, input.sessionId, input.promptId, "approval", {
        choice: input.choice,
      });
    } else {
      await client.respondPrompt(input.profile, input.sessionId, input.promptId, "clarify", {
        answer: input.answer,
      });
    }
    removeSessionPrompt(input.profile, input.sessionId, input.promptId);
    const resolvedEvent: SessionStreamEvent = {
      kind: "prompt_resolved",
      profile: input.profile,
      sessionId: input.sessionId,
      promptId: input.promptId,
    };
    for (const listener of [...sessionEventListeners]) {
      listener(input.profile, input.sessionId, resolvedEvent);
    }
    const ok: true = true;
    return { ok };
  });

  server.handle(RPC_RESOLVE_GROUP_APPROVAL, async (input) => {
    const client = await ensureConnectedClient();
    await client.approveGroupRequest({
      roomId: input.roomId,
      memberId: input.memberId,
      taskId: input.taskId,
      executionGeneration: input.executionGeneration,
      requestId: input.requestId,
      choice: input.choice,
    });
    void refreshSingleRoom(client, input.roomId);
    const ok: true = true;
    return { ok };
  });

  server.handle(RPC_DISMISS_ESCALATION, async (input) => {
    coordinator.dismissEscalation(input.roomId, input.seq);
    emitRoomUpdate(input.roomId, { kind: "attention_sync" });
    const ok: true = true;
    return { ok };
  });

  server.handle(RPC_RECONNECT_HERMES, async () => {
    await startupReady;
    return enqueueLifecycle(async () => {
      if (!activeClient) {
        const state = await settingsStore.read().catch(() => null);
        const values = state && state.status === "ready" ? state.values : DEFAULT_SETTINGS;
        await applySettingsValues(values);
      } else {
        clearAvatarCache();
        inFlightRefreshByClient.delete(activeClient);
        await activeClient.reconnect().catch(() => undefined);
        if (!disposed && activeClient) {
          coordinator.setConnectionStatus(activeClient.getStatus());
          if (activeClient.getStatus().kind === "connected") {
            await refreshHermesState(activeClient);
          }
        }
      }
      return { status: coordinator.getSnapshot().connection };
    });
  });

  server.handle(SUB_RELAY_STATE, async (_input, context) => {
    if (context.signal.aborted || pluginAbort.signal.aborted) {
      return;
    }
    await bridge.ensureHydrated(context.paseo).catch(() => undefined);
    if (context.signal.aborted || pluginAbort.signal.aborted) {
      return;
    }

    let pushChain: Promise<void> = Promise.resolve();
    const enqueuePush = (snapshot: RelaySnapshot) => {
      if (context.signal.aborted || pluginAbort.signal.aborted) {
        return;
      }
      pushChain = pushChain
        .then(() =>
          context.signal.aborted || pluginAbort.signal.aborted
            ? undefined
            : context.push(snapshot),
        )
        .catch(() => undefined);
    };

    const unsubscribe = coordinator.subscribe(enqueuePush);
    try {
      enqueuePush(coordinator.getSnapshot());
      await waitForAbort(context.signal, pluginAbort.signal);
    } finally {
      unsubscribe();
    }
  });

  server.handle(SUB_BOT_SESSION, async (input, context) => {
    if (context.signal.aborted || pluginAbort.signal.aborted) {
      return;
    }
    const client = await ensureConnectedClient();
    if (context.signal.aborted || pluginAbort.signal.aborted) {
      return;
    }

    let currentClient = client;
    const snapshot = await currentClient.resumeSession(input.profile, input.sessionId);
    const resolvedSessionId = snapshot.sessionId;
    if (context.signal.aborted || pluginAbort.signal.aborted) {
      const counts = watchedSessionCounts.get(currentClient);
      const count = counts?.get(sessionPromptKey(input.profile, resolvedSessionId)) ?? 0;
      if (count === 0) {
        currentClient.unwatchSession(input.profile, resolvedSessionId);
      }
      return;
    }

    let activeSessionId = resolvedSessionId;
    applySessionPrompts(input.profile, activeSessionId, snapshot.pendingPrompts);
    let releaseWatch = incrementWatchedSession(currentClient, input.profile, activeSessionId);

    let pushChain: Promise<void> = Promise.resolve();
    const enqueuePush = (event: SessionStreamEvent) => {
      if (context.signal.aborted || pluginAbort.signal.aborted) {
        return;
      }
      pushChain = pushChain
        .then(() =>
          context.signal.aborted || pluginAbort.signal.aborted
            ? undefined
            : context.push(event),
        )
        .catch(() => undefined);
    };

    const listener = (profile: string, sessionId: string, event: SessionStreamEvent) => {
      if (
        profile === input.profile &&
        (sessionId === activeSessionId || sessionId === input.sessionId)
      ) {
        enqueuePush(event);
      }
    };

    const onClientSwap = (nextClient: HermesClientLike) => {
      if (context.signal.aborted || pluginAbort.signal.aborted || nextClient === currentClient) {
        return;
      }
      releaseWatch();
      currentClient = nextClient;
      void nextClient
        .resumeSession(input.profile, activeSessionId)
        .then((nextSnapshot) => {
          if (context.signal.aborted || pluginAbort.signal.aborted || currentClient !== nextClient) {
            const counts = watchedSessionCounts.get(nextClient);
            const count =
              counts?.get(sessionPromptKey(input.profile, nextSnapshot.sessionId)) ?? 0;
            if (count === 0) {
              nextClient.unwatchSession(input.profile, nextSnapshot.sessionId);
            }
            return;
          }
          activeSessionId = nextSnapshot.sessionId;
          applySessionPrompts(input.profile, activeSessionId, nextSnapshot.pendingPrompts);
          releaseWatch = incrementWatchedSession(nextClient, input.profile, activeSessionId);
          enqueuePush({
            kind: "snapshot",
            profile: input.profile,
            sessionId: activeSessionId,
            revision: nextSnapshot.revision,
            isRunning: nextSnapshot.isRunning,
            messages: nextSnapshot.messages,
            pendingPrompts: nextSnapshot.pendingPrompts,
          });
        })
        .catch((error) => {
          if (context.signal.aborted || pluginAbort.signal.aborted || currentClient !== nextClient) {
            return;
          }
          enqueuePush({
            kind: "error",
            profile: input.profile,
            sessionId: activeSessionId,
            message: errorMessage(error),
          });
        });
    };

    sessionEventListeners.add(listener);
    clientSwapListeners.add(onClientSwap);
    try {
      enqueuePush({
        kind: "snapshot",
        profile: input.profile,
        sessionId: activeSessionId,
        revision: snapshot.revision,
        isRunning: snapshot.isRunning,
        messages: snapshot.messages,
        pendingPrompts: snapshot.pendingPrompts,
      });
      await waitForAbort(context.signal, pluginAbort.signal);
    } finally {
      sessionEventListeners.delete(listener);
      clientSwapListeners.delete(onClientSwap);
      releaseWatch();
    }
  });

  server.handle(SUB_GROUP_ROOM, async (input, context) => {
    if (context.signal.aborted || pluginAbort.signal.aborted) {
      return;
    }
    const client = await ensureConnectedClient();
    if (context.signal.aborted || pluginAbort.signal.aborted) {
      return;
    }

    let room =
      coordinator.getSnapshot().groups.find((entry) => entry.roomId === input.roomId) ?? null;
    if (!room) {
      const groups = await client.listGroups();
      coordinator.setGroups(groups);
      room = groups.find((entry) => entry.roomId === input.roomId) ?? null;
    }
    if (context.signal.aborted || pluginAbort.signal.aborted) {
      return;
    }

    const roomName = room?.name ?? input.roomId;
    const initialLog = await client.getGroupLog(input.roomId, roomName);
    if (context.signal.aborted || pluginAbort.signal.aborted) {
      return;
    }
    syncGroupLogToCoordinator(input.roomId, initialLog);
    room = coordinator.getSnapshot().groups.find((entry) => entry.roomId === input.roomId) ?? room;

    let activeStreamClient = client;
    let targetClient = client;
    let swapSeq = 0;

    let lastSeq = initialLog.entries.reduce((max, entry) => Math.max(max, entry.seq), -1);
    let lastRoom = room;
    let lastApprovals = initialLog.approvals;
    const initialEscalation = currentRoomEscalation(input.roomId);
    let lastStateFingerprint = JSON.stringify({
      room: lastRoom,
      approvals: lastApprovals,
      escalation: initialEscalation,
    });

    let pushChain: Promise<void> = Promise.resolve();
    const enqueuePush = (event: GroupStreamEvent) => {
      if (context.signal.aborted || pluginAbort.signal.aborted) {
        return;
      }
      pushChain = pushChain
        .then(() =>
          context.signal.aborted || pluginAbort.signal.aborted
            ? undefined
            : context.push(event),
        )
        .catch(() => undefined);
    };

    const listener = (update: RoomUpdatePayload) => {
      if (update.kind === "error") {
        if (update.client !== activeStreamClient) {
          return;
        }
        enqueuePush({
          kind: "error",
          roomId: input.roomId,
          message: update.message,
        });
        return;
      }

      if (update.kind === "attention_sync") {
        const escalation = currentRoomEscalation(input.roomId);
        lastApprovals = currentRoomApprovals(input.roomId);
        const nextFingerprint = JSON.stringify({
          room: lastRoom,
          approvals: lastApprovals,
          escalation,
        });
        if (nextFingerprint === lastStateFingerprint) {
          return;
        }
        lastStateFingerprint = nextFingerprint;
        enqueuePush({
          kind: "entries_append",
          roomId: input.roomId,
          room: lastRoom,
          entries: [],
          approvals: lastApprovals,
          escalation,
        });
        return;
      }

      if (update.client !== activeStreamClient) {
        return;
      }

      lastRoom = update.room;
      lastApprovals = update.log.approvals;
      const deltaEntries = update.log.entries.filter((entry) => entry.seq > lastSeq);
      for (const entry of deltaEntries) {
        lastSeq = Math.max(lastSeq, entry.seq);
      }

      const escalation = currentRoomEscalation(input.roomId);
      const nextFingerprint = JSON.stringify({
        room: lastRoom,
        approvals: lastApprovals,
        escalation,
      });
      if (deltaEntries.length === 0 && nextFingerprint === lastStateFingerprint) {
        return;
      }
      lastStateFingerprint = nextFingerprint;

      enqueuePush({
        kind: "entries_append",
        roomId: input.roomId,
        room: lastRoom,
        entries: deltaEntries,
        approvals: lastApprovals,
        escalation,
      });
    };

    const onClientSwap = (nextClient: HermesClientLike) => {
      if (context.signal.aborted || pluginAbort.signal.aborted || nextClient === targetClient) {
        return;
      }
      targetClient = nextClient;
      const mySwap = ++swapSeq;
      void (async () => {
        try {
          let nextRoom =
            coordinator.getSnapshot().groups.find((entry) => entry.roomId === input.roomId) ?? null;
          if (!nextRoom) {
            const groups = await nextClient.listGroups();
            if (
              context.signal.aborted ||
              pluginAbort.signal.aborted ||
              targetClient !== nextClient ||
              swapSeq !== mySwap
            ) {
              return;
            }
            if (activeClient === nextClient) {
              coordinator.setGroups(groups);
            }
            nextRoom = groups.find((entry) => entry.roomId === input.roomId) ?? null;
          }
          const nextRoomName = nextRoom?.name ?? input.roomId;
          const nextLog = await nextClient.getGroupLog(input.roomId, nextRoomName);
          if (
            context.signal.aborted ||
            pluginAbort.signal.aborted ||
            targetClient !== nextClient ||
            swapSeq !== mySwap
          ) {
            return;
          }
          if (activeClient === nextClient) {
            syncGroupLogToCoordinator(input.roomId, nextLog);
            nextRoom =
              coordinator.getSnapshot().groups.find((entry) => entry.roomId === input.roomId) ??
              nextRoom;
          }
          activeStreamClient = nextClient;
          lastSeq = nextLog.entries.reduce((max, entry) => Math.max(max, entry.seq), -1);
          lastRoom = nextRoom;
          lastApprovals = nextLog.approvals;
          const nextEscalation = currentRoomEscalation(input.roomId);
          lastStateFingerprint = JSON.stringify({
            room: lastRoom,
            approvals: lastApprovals,
            escalation: nextEscalation,
          });
          enqueuePush({
            kind: "snapshot",
            roomId: input.roomId,
            room: nextRoom,
            entries: nextLog.entries,
            approvals: nextLog.approvals,
            escalation: nextEscalation,
          });
        } catch (error) {
          if (
            context.signal.aborted ||
            pluginAbort.signal.aborted ||
            targetClient !== nextClient ||
            swapSeq !== mySwap
          ) {
            return;
          }
          enqueuePush({
            kind: "error",
            roomId: input.roomId,
            message: errorMessage(error),
          });
        }
      })();
    };

    let listeners = roomUpdateListeners.get(input.roomId);
    if (!listeners) {
      listeners = new Set();
      roomUpdateListeners.set(input.roomId, listeners);
    }
    listeners.add(listener);
    clientSwapListeners.add(onClientSwap);

    try {
      enqueuePush({
        kind: "snapshot",
        roomId: input.roomId,
        room,
        entries: initialLog.entries,
        approvals: initialLog.approvals,
        escalation: initialEscalation,
      });
      await waitForAbort(context.signal, pluginAbort.signal);
    } finally {
      clientSwapListeners.delete(onClientSwap);
      const currentSet = roomUpdateListeners.get(input.roomId);
      if (currentSet) {
        currentSet.delete(listener);
        if (currentSet.size === 0) {
          roomUpdateListeners.delete(input.roomId);
        }
      }
    }
  });

  // Start bridge hooks synchronously before awaiting settings/connection.
  const bridgeStartPromise = bridge
    .start()
    .then((stop) => {
      if (disposed) {
        stop();
      }
    })
    .catch(() => undefined);

  const handleSettingsState = (state: PluginSettingsState<typeof RELAY_SETTINGS.schema>) => {
    if (disposed) {
      return;
    }
    const values = state.status === "ready" ? state.values : DEFAULT_SETTINGS;
    void enqueueLifecycle(() => applySettingsValues(values));
  };

  const settingsUnsub = settingsStore.subscribe((state) => {
    handleSettingsState(state);
  });

  const startupReady = enqueueLifecycle(async () => {
    await bridgeStartPromise;
    if (disposed) {
      return;
    }
    const initialState = await settingsStore.read().catch(() => null);
    if (disposed) {
      return;
    }
    const values =
      initialState && initialState.status === "ready" ? initialState.values : DEFAULT_SETTINGS;
    await applySettingsValues(values);
  });

  const refreshTimer =
    refreshIntervalMs > 0
      ? setInterval(() => {
          if (!disposed && activeClient && activeClient.getStatus().kind === "connected") {
            void refreshHermesState(activeClient);
          }
        }, refreshIntervalMs)
      : null;
  refreshTimer?.unref?.();

  return async () => {
    if (disposed) {
      return;
    }
    disposed = true;
    if (refreshTimer) {
      clearInterval(refreshTimer);
    }
    settingsUnsub();
    pluginAbort.abort();
    bridge.stop();
    const inFlightClient = activeClient;
    if (inFlightClient) {
      void disconnectClientOnce(inFlightClient);
    }
    await enqueueLifecycle(async () => {
      await disposeActiveClient();
    });
  };
}

/** Paseo plugin server entry point starting the Hermes gateway bridge and Paseo worker hooks headlessly. */
export default function contribute(server: PluginServerContext): PluginCleanup {
  return createServerPlugin(server);
}
