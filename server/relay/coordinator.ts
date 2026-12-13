import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import { DEFAULT_SETTINGS } from "../../shared/contracts.js";
import type {
  BotEntry,
  ConnectionStatus,
  GroupRoomSummary,
  NeedsYouItem,
  PluginSettingsValues,
  RelaySnapshot,
  WorkerLink,
} from "../../shared/types.js";
import {
  formatDecisionSyncMessage,
  mapPaseoPermissionToNeedsYou,
  resolveWorkerOwner,
  type PaseoNeedsYouItem,
} from "./worker-linking.js";

const DEFAULT_MAX_SYNCED_REQUEST_IDS = 2048;

export interface SyncNotifier {
  notifyBotCanonicalChat(profile: string, text: string): Promise<void>;
}

export interface RelayCoordinatorOptions {
  readonly syncNotifier: SyncNotifier;
  readonly settings?: PluginSettingsValues;
  readonly maxSyncedRequestIds?: number;
}

type WorkerBase = Omit<WorkerLink, "botProfile" | "linkSource" | "pendingCount">;

interface StoredWorker {
  readonly base: WorkerBase;
  readonly labels: Readonly<Record<string, string>>;
  botProfile: string;
  linkSource: "label" | "default_fallback";
}

type HermesPromptItem = Extract<NeedsYouItem, { kind: "hermes_prompt" }>;
type GroupApprovalItem = Extract<NeedsYouItem, { kind: "group_approval" }>;
type GroupEscalationItem = Extract<NeedsYouItem, { kind: "group_escalation" }>;

interface StoredGroupPreview {
  readonly preview: string | null;
  readonly updatedAt?: string;
}

function pickNewerTimestamp(current: string, candidate: string | undefined): string;
function pickNewerTimestamp(
  current: string | undefined,
  candidate: string | undefined,
): string | undefined;
function pickNewerTimestamp(
  current: string | undefined,
  candidate: string | undefined,
): string | undefined {
  if (!candidate) {
    return current;
  }
  const candidateMs = Date.parse(candidate);
  if (!Number.isFinite(candidateMs)) {
    return current;
  }
  if (!current) {
    return candidate;
  }
  const currentMs = Date.parse(current);
  if (!Number.isFinite(currentMs)) {
    return candidate;
  }
  return candidateMs > currentMs ? candidate : current;
}

function sessionPromptKey(profile: string, sessionId: string): string {
  return `${profile}\0${sessionId}`;
}

function paseoRequestKey(agentId: string, requestId: string): string {
  return `${agentId}\0${requestId}`;
}

function cloneBotEntry(bot: BotEntry, waitingCount: number): BotEntry {
  return {
    ...bot,
    waitingCount,
    sessions: bot.sessions.map((session) => ({ ...session })),
  };
}

function cloneWorkerLink(stored: StoredWorker, pendingCount: number): WorkerLink {
  return {
    ...stored.base,
    diffStat: stored.base.diffStat ? { ...stored.base.diffStat } : null,
    botProfile: stored.botProfile,
    linkSource: stored.linkSource,
    pendingCount,
  };
}

function clonePaseoItem(item: PaseoNeedsYouItem): PaseoNeedsYouItem {
  switch (item.kind) {
    case "paseo_permission":
      return {
        ...item,
        actions: item.actions.map((action) => ({ ...action })),
      };
    case "paseo_question":
      return {
        ...item,
        questions: item.questions.map((question) => ({
          ...question,
          options: question.options.map((option) => ({ ...option })),
        })),
      };
    case "paseo_plan":
      return {
        ...item,
        actions: item.actions.map((action) => ({ ...action })),
      };
    default: {
      const _exhaustive: never = item;
      return _exhaustive;
    }
  }
}

function cloneHermesPrompt(prompt: HermesPromptItem): HermesPromptItem {
  return {
    ...prompt,
    ...(prompt.choices ? { choices: [...prompt.choices] } : {}),
  };
}

function cloneNeedsYouItem(item: NeedsYouItem): NeedsYouItem {
  switch (item.kind) {
    case "paseo_permission":
    case "paseo_question":
    case "paseo_plan":
      return clonePaseoItem(item);
    case "hermes_prompt":
      return cloneHermesPrompt(item);
    case "group_approval":
    case "group_escalation":
      return { ...item };
    default: {
      const _exhaustive: never = item;
      return _exhaustive;
    }
  }
}

function compareNeedsYouByCreatedAt(a: NeedsYouItem, b: NeedsYouItem): number {
  const tsA = Date.parse(a.createdAt);
  const tsB = Date.parse(b.createdAt);
  const finiteA = Number.isFinite(tsA);
  const finiteB = Number.isFinite(tsB);

  if (finiteA && finiteB && tsA !== tsB) {
    return tsA - tsB;
  }
  if (finiteA !== finiteB) {
    return finiteA ? -1 : 1;
  }
  const createdCmp = a.createdAt.localeCompare(b.createdAt);
  if (createdCmp !== 0) {
    return createdCmp;
  }
  return a.id.localeCompare(b.id);
}

/** Pure domain state store combining Hermes bots/groups, Paseo workers, unified Needs You items, and deduplicated sync. */
export class RelayCoordinator {
  private readonly syncNotifier: SyncNotifier;
  private readonly maxSyncedRequestIds: number;
  private readonly listeners = new Set<(snapshot: RelaySnapshot) => void>();
  private readonly workers = new Map<string, StoredWorker>();
  private readonly paseoPermissions = new Map<string, PaseoNeedsYouItem>();
  private readonly botPrompts = new Map<string, HermesPromptItem[]>();
  private readonly groupApprovals = new Map<string, GroupApprovalItem[]>();
  private readonly groupEscalations = new Map<string, GroupEscalationItem>();
  private readonly hydratedAttentionRooms = new Set<string>();
  private readonly dismissedEscalationSeq = new Map<string, number>();
  private readonly groupPreviews = new Map<string, StoredGroupPreview>();
  private readonly syncedRequests = new Set<string>();

  private settings: PluginSettingsValues;
  private connection: ConnectionStatus = { kind: "disconnected" };
  private bots: BotEntry[] = [];
  private groups: GroupRoomSummary[] = [];

  constructor(options: RelayCoordinatorOptions) {
    this.syncNotifier = options.syncNotifier;
    this.settings = { ...DEFAULT_SETTINGS, ...options.settings };
    this.maxSyncedRequestIds = Math.max(
      0,
      Math.floor(options.maxSyncedRequestIds ?? DEFAULT_MAX_SYNCED_REQUEST_IDS),
    );
  }

  getSnapshot(): RelaySnapshot {
    const needsYou = this.collectSortedNeedsYou();
    const workerPendingCounts = new Map<string, number>();
    const botWaitingCounts = new Map<string, number>();
    const groupWaitingCounts = new Map<string, number>();

    for (const item of needsYou) {
      switch (item.kind) {
        case "paseo_permission":
        case "paseo_question":
        case "paseo_plan":
          workerPendingCounts.set(
            item.agentId,
            (workerPendingCounts.get(item.agentId) ?? 0) + 1,
          );
          botWaitingCounts.set(
            item.botProfile,
            (botWaitingCounts.get(item.botProfile) ?? 0) + 1,
          );
          break;
        case "hermes_prompt":
          botWaitingCounts.set(
            item.profile,
            (botWaitingCounts.get(item.profile) ?? 0) + 1,
          );
          break;
        case "group_approval":
        case "group_escalation":
          groupWaitingCounts.set(
            item.roomId,
            (groupWaitingCounts.get(item.roomId) ?? 0) + 1,
          );
          break;
        default: {
          const _exhaustive: never = item;
          void _exhaustive;
        }
      }
    }

    return {
      connection: { ...this.connection },
      bots: this.bots.map((bot) =>
        cloneBotEntry(bot, botWaitingCounts.get(bot.profile) ?? 0),
      ),
      groups: this.groups.map((group) => {
        const storedPreview = this.groupPreviews.get(group.roomId);
        return {
          ...group,
          members: [...group.members],
          ...(storedPreview !== undefined ? { preview: storedPreview.preview } : {}),
          updatedAt: pickNewerTimestamp(group.updatedAt, storedPreview?.updatedAt),
          waitingCount: this.hydratedAttentionRooms.has(group.roomId)
            ? (groupWaitingCounts.get(group.roomId) ?? 0)
            : Math.max(group.waitingCount, groupWaitingCounts.get(group.roomId) ?? 0),
        };
      }),
      workers: [...this.workers.values()].map((stored) =>
        cloneWorkerLink(stored, workerPendingCounts.get(stored.base.agentId) ?? 0),
      ),
      needsYou,
    };
  }

  subscribe(listener: (snapshot: RelaySnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  setConnectionStatus(status: ConnectionStatus): void {
    this.connection = { ...status };
    this.emit();
  }

  setBots(bots: readonly BotEntry[]): void {
    const nextProfiles = new Set(bots.map((bot) => bot.profile));
    for (const prevBot of this.bots) {
      if (!nextProfiles.has(prevBot.profile)) {
        const prefix = `${prevBot.profile}\0`;
        for (const key of this.botPrompts.keys()) {
          if (key.startsWith(prefix)) {
            this.botPrompts.delete(key);
          }
        }
      }
    }
    this.bots = bots.map((bot) => cloneBotEntry(bot, bot.waitingCount));
    this.emit();
  }

  setGroups(groups: readonly GroupRoomSummary[]): void {
    const nextRoomIds = new Set(groups.map((group) => group.roomId));
    for (const prevGroup of this.groups) {
      if (!nextRoomIds.has(prevGroup.roomId)) {
        this.groupApprovals.delete(prevGroup.roomId);
        this.groupEscalations.delete(prevGroup.roomId);
        this.hydratedAttentionRooms.delete(prevGroup.roomId);
        this.dismissedEscalationSeq.delete(prevGroup.roomId);
      }
    }
    for (const roomId of this.groupPreviews.keys()) {
      if (!nextRoomIds.has(roomId)) {
        this.groupPreviews.delete(roomId);
      }
    }
    this.groups = groups.map((group) => ({
      ...group,
      members: [...group.members],
    }));
    this.emit();
  }

  /** Persists a room's latest message preview and newer timestamp across `setGroups` refreshes. */
  setGroupPreview(
    roomId: string,
    preview: string | null,
    updatedAt?: string,
  ): void {
    const prev = this.groupPreviews.get(roomId);
    const nextUpdatedAt = pickNewerTimestamp(prev?.updatedAt, updatedAt);
    if (prev && prev.preview === preview && prev.updatedAt === nextUpdatedAt) {
      return;
    }
    this.groupPreviews.set(roomId, {
      preview,
      ...(nextUpdatedAt !== undefined ? { updatedAt: nextUpdatedAt } : {}),
    });
    if (this.groups.some((group) => group.roomId === roomId)) {
      this.emit();
    }
  }

  setGroupAttention(
    roomId: string,
    approvals: readonly GroupApprovalItem[],
    escalation: GroupEscalationItem | null,
  ): void {
    this.hydratedAttentionRooms.add(roomId);

    const dedupedApprovals = new Map<string, GroupApprovalItem>();
    for (const approval of approvals) {
      dedupedApprovals.set(approval.approvalId, { ...approval });
    }
    if (dedupedApprovals.size === 0) {
      this.groupApprovals.delete(roomId);
    } else {
      this.groupApprovals.set(roomId, [...dedupedApprovals.values()]);
    }

    if (escalation === null) {
      this.groupEscalations.delete(roomId);
    } else {
      this.groupEscalations.set(roomId, { ...escalation });
    }

    this.emit();
  }

  setBotPrompts(
    profile: string,
    sessionId: string,
    prompts: readonly HermesPromptItem[],
  ): void {
    const key = sessionPromptKey(profile, sessionId);
    if (prompts.length === 0) {
      this.botPrompts.delete(key);
    } else {
      const deduped = new Map<string, HermesPromptItem>();
      for (const prompt of prompts) {
        deduped.set(prompt.promptId, cloneHermesPrompt(prompt));
      }
      this.botPrompts.set(key, [...deduped.values()]);
    }
    this.emit();
  }

  dismissEscalation(roomId: string, seq: number): void {
    const prevMax = this.dismissedEscalationSeq.get(roomId) ?? -1;
    const nextMax = Math.max(prevMax, seq);
    this.dismissedEscalationSeq.set(roomId, nextMax);

    const active = this.groupEscalations.get(roomId);
    if (active && active.seq <= nextMax) {
      this.groupEscalations.delete(roomId);
      this.emit();
    }
  }

  /** Clears any active `@user` escalation for `roomId` (e.g. immediately after the user posts in the room). */
  clearGroupEscalation(roomId: string): void {
    const active = this.groupEscalations.get(roomId);
    if (active) {
      this.dismissEscalation(roomId, active.seq);
    }
  }

  upsertWorker(
    worker: Omit<WorkerLink, "botProfile" | "linkSource" | "pendingCount">,
    labels: Readonly<Record<string, string>>,
  ): void {
    const { botProfile, linkSource } = resolveWorkerOwner(
      labels,
      this.settings.botLabelKey,
      this.settings.defaultOwnerBot,
    );
    const stored: StoredWorker = {
      base: {
        ...worker,
        diffStat: worker.diffStat ? { ...worker.diffStat } : null,
      },
      labels: { ...labels },
      botProfile,
      linkSource,
    };
    this.workers.set(worker.agentId, stored);
    this.syncWorkerBotProfileOnPermissions(worker.agentId, botProfile);
    this.emit();
  }

  removeWorker(agentId: string): void {
    let changed = this.workers.delete(agentId);
    for (const [key, item] of this.paseoPermissions) {
      if (item.agentId === agentId) {
        this.paseoPermissions.delete(key);
        changed = true;
      }
    }
    if (changed) {
      this.emit();
    }
  }

  clearWorkerPermissions(agentId: string): void {
    let changed = false;
    for (const [key, item] of this.paseoPermissions) {
      if (item.agentId === agentId) {
        this.paseoPermissions.delete(key);
        changed = true;
      }
    }
    if (changed) {
      this.emit();
    }
  }

  recordPaseoPermissionRequest(
    agentId: string,
    workspaceId: string,
    request: AgentPermissionRequest,
    createdAt = new Date().toISOString(),
  ): void {
    const key = paseoRequestKey(agentId, request.id);
    if (this.syncedRequests.has(key)) {
      return;
    }
    const botProfile =
      this.workers.get(agentId)?.botProfile ?? this.settings.defaultOwnerBot;
    const mapped = mapPaseoPermissionToNeedsYou({
      agentId,
      workspaceId,
      botProfile,
      request,
      createdAt,
    });
    this.paseoPermissions.set(key, mapped);
    this.emit();
  }

  async recordPaseoPermissionResolved(
    agentId: string,
    requestId: string,
    summary: string,
    options?: { isAllowOnce?: boolean },
  ): Promise<boolean> {
    const key = paseoRequestKey(agentId, requestId);
    const pendingItem = this.paseoPermissions.get(key);
    if (pendingItem) {
      this.paseoPermissions.delete(key);
      this.emit();
    }

    if (!requestId.trim()) {
      return false;
    }
    if (this.hasSyncedRequest(key)) {
      return false;
    }

    // Reserve synchronously before awaiting so concurrent RPC + hook callbacks never double-sync.
    this.markRequestSynced(key);

    if (options?.isAllowOnce === true && !this.settings.syncAllowOnce) {
      return false;
    }

    const worker = this.workers.get(agentId);
    const botProfile =
      worker?.botProfile ??
      pendingItem?.botProfile ??
      this.settings.defaultOwnerBot;
    const message = formatDecisionSyncMessage({
      agentId,
      branch: worker?.base.branch ?? null,
      title: worker?.base.title ?? null,
      decisionSummary: summary,
    });

    await this.syncNotifier.notifyBotCanonicalChat(botProfile, message);
    return true;
  }

  getWorkersForGroup(roomId: string): WorkerLink[] {
    const group = this.groups.find((entry) => entry.roomId === roomId);
    if (!group) {
      return [];
    }
    const memberSet = new Set(group.members);
    const pendingByAgent = new Map<string, number>();
    for (const item of this.paseoPermissions.values()) {
      pendingByAgent.set(
        item.agentId,
        (pendingByAgent.get(item.agentId) ?? 0) + 1,
      );
    }

    const result: WorkerLink[] = [];
    for (const stored of this.workers.values()) {
      if (memberSet.has(stored.botProfile)) {
        result.push(
          cloneWorkerLink(stored, pendingByAgent.get(stored.base.agentId) ?? 0),
        );
      }
    }
    return result;
  }

  updateSettings(settings: PluginSettingsValues): void {
    this.settings = { ...settings };
    for (const stored of this.workers.values()) {
      const resolved = resolveWorkerOwner(
        stored.labels,
        this.settings.botLabelKey,
        this.settings.defaultOwnerBot,
      );
      stored.botProfile = resolved.botProfile;
      stored.linkSource = resolved.linkSource;
      this.syncWorkerBotProfileOnPermissions(
        stored.base.agentId,
        resolved.botProfile,
      );
    }
    this.emit();
  }

  private syncWorkerBotProfileOnPermissions(
    agentId: string,
    botProfile: string,
  ): void {
    for (const [key, item] of this.paseoPermissions) {
      if (item.agentId === agentId && item.botProfile !== botProfile) {
        this.paseoPermissions.set(key, { ...item, botProfile });
      }
    }
  }

  private hasSyncedRequest(key: string): boolean {
    if (!this.syncedRequests.has(key)) {
      return false;
    }
    this.syncedRequests.delete(key);
    this.syncedRequests.add(key);
    return true;
  }

  private markRequestSynced(key: string): void {
    if (this.maxSyncedRequestIds <= 0) {
      return;
    }
    if (this.syncedRequests.has(key)) {
      this.syncedRequests.delete(key);
    } else if (this.syncedRequests.size >= this.maxSyncedRequestIds) {
      const oldest = this.syncedRequests.values().next().value;
      if (oldest !== undefined) {
        this.syncedRequests.delete(oldest);
      }
    }
    this.syncedRequests.add(key);
  }

  private collectSortedNeedsYou(): NeedsYouItem[] {
    const items: NeedsYouItem[] = [];

    for (const item of this.paseoPermissions.values()) {
      items.push(clonePaseoItem(item));
    }
    for (const prompts of this.botPrompts.values()) {
      for (const prompt of prompts) {
        items.push(cloneHermesPrompt(prompt));
      }
    }
    for (const approvals of this.groupApprovals.values()) {
      for (const approval of approvals) {
        items.push({ ...approval });
      }
    }
    for (const [roomId, escalation] of this.groupEscalations) {
      const dismissedSeq = this.dismissedEscalationSeq.get(roomId) ?? -1;
      if (escalation.seq > dismissedSeq) {
        items.push({ ...escalation });
      }
    }

    items.sort(compareNeedsYouByCreatedAt);
    return items;
  }

  private emit(): void {
    if (this.listeners.size === 0) {
      return;
    }
    const snapshot = this.getSnapshot();
    for (const listener of [...this.listeners]) {
      listener(snapshot);
    }
  }
}
