import type { z } from "zod";
import type { QuestionAnswerItemSchema } from "../../shared/contracts.js";
import type {
  ChatMessage,
  ConnectionStatus,
  GroupLogEntry,
  GroupRoomSummary,
  GroupStreamEvent,
  NeedsYouItem,
  RelaySnapshot,
  SessionStreamEvent,
  WorkerLink,
} from "../../shared/types.js";

export type HermesPromptItem = Extract<NeedsYouItem, { kind: "hermes_prompt" }>;
export type GroupApprovalItem = Extract<NeedsYouItem, { kind: "group_approval" }>;
export type GroupEscalationItem = Extract<NeedsYouItem, { kind: "group_escalation" }>;
export type PaseoNeedsYouItem = Extract<
  NeedsYouItem,
  { kind: "paseo_permission" | "paseo_question" | "paseo_plan" }
>;
export type PaseoQuestionDefinition = Extract<
  NeedsYouItem,
  { kind: "paseo_question" }
>["questions"][number];
export type QuestionAnswerItem = z.infer<typeof QuestionAnswerItemSchema>;

export interface SidebarNeedsYouItem {
  readonly totalCount: number;
  readonly activeTone: "warning" | "muted";
}

export interface SidebarGroupItem {
  readonly roomId: string;
  readonly name: string;
  readonly label: string;
  readonly members: readonly string[];
  readonly isRunning: boolean;
  readonly waitingCount: number;
  readonly unreadCount: number;
  readonly memberCount: number;
}

export interface SidebarBotItem {
  readonly profile: string;
  readonly title: string;
  readonly avatarDataUrl: string | null;
  readonly served: boolean;
  readonly dimmed: boolean;
  readonly canonicalSessionId: string | null;
  readonly isRunning: boolean;
  readonly waitingCount: number;
  readonly unreadCount: number;
}

export type SidebarRowModel =
  | {
      readonly kind: "needs_you";
      readonly key: "needs-you";
      readonly totalCount: number;
      readonly activeTone: "warning" | "muted";
    }
  | (SidebarGroupItem & {
      readonly kind: "group";
      readonly key: string;
    })
  | (SidebarBotItem & {
      readonly kind: "bot";
      readonly key: string;
    });

export interface SidebarModel {
  readonly connection: ConnectionStatus;
  readonly needsYou: SidebarNeedsYouItem;
  readonly groups: readonly SidebarGroupItem[];
  readonly servedBots: readonly SidebarBotItem[];
  readonly unservedBots: readonly SidebarBotItem[];
  readonly bots: readonly SidebarBotItem[];
  readonly rows: readonly SidebarRowModel[];
}

export interface SidebarConnectionFallback {
  readonly label: string;
  readonly statusText: string;
  readonly tone: "warning" | "danger" | "muted";
}

export interface WorkspaceOwnerBadge {
  readonly label: string;
  readonly tone: "warning" | "muted";
  readonly ownerAvatarDataUrl: string | null;
}

export type RelayScope =
  | { readonly kind: "bot"; readonly profile: string }
  | {
      readonly kind: "group";
      readonly roomId: string;
      readonly members?: readonly string[];
    };

export interface BotSessionStreamState {
  readonly profile: string;
  readonly requestedSessionId: string | null;
  readonly resolvedSessionId: string | null;
  readonly revision: number;
  readonly isRunning: boolean;
  readonly messages: readonly ChatMessage[];
  readonly pendingPrompts: readonly HermesPromptItem[];
  readonly streamError: string | null;
  readonly hasLoaded: boolean;
}

export interface GroupRoomStreamState {
  readonly roomId: string;
  readonly room: GroupRoomSummary | null;
  readonly entries: readonly GroupLogEntry[];
  readonly approvals: readonly GroupApprovalItem[];
  readonly escalation: GroupEscalationItem | null;
  readonly streamError: string | null;
  readonly hasLoaded: boolean;
}

export interface QuestionDraft {
  readonly selectedOptions: readonly string[];
  readonly customText: string;
}

function toGroupRow(group: SidebarGroupItem): SidebarRowModel {
  return {
    kind: "group",
    key: `group:${group.roomId}`,
    ...group,
  };
}

function toBotRow(bot: SidebarBotItem): SidebarRowModel {
  return {
    kind: "bot",
    key: `bot:${bot.profile}`,
    ...bot,
  };
}

function formatGroupLabel(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) {
    return "#room";
  }
  return trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
}

/** Builds the ordered sidebar view model: Needs You, group chats, served bots, then dimmed unserved profiles. */
export function buildSidebarModel(snapshot: RelaySnapshot): SidebarModel {
  const needsYou: SidebarNeedsYouItem = {
    totalCount: snapshot.needsYou.length,
    activeTone: snapshot.needsYou.length > 0 ? "warning" : "muted",
  };

  const groups: SidebarGroupItem[] = snapshot.groups.map((group) => ({
    roomId: group.roomId,
    name: group.name,
    label: formatGroupLabel(group.name),
    members: [...group.members],
    isRunning: group.isRunning,
    waitingCount: group.waitingCount,
    unreadCount: group.unreadCount,
    memberCount: group.members.length,
  }));

  const servedBots: SidebarBotItem[] = [];
  const unservedBots: SidebarBotItem[] = [];

  for (const bot of snapshot.bots) {
    const title = bot.title.trim() || bot.profile;
    const avatarDataUrl = bot.avatarDataUrl ?? null;
    if (bot.served) {
      servedBots.push({
        profile: bot.profile,
        title,
        avatarDataUrl,
        served: true,
        dimmed: false,
        canonicalSessionId: bot.canonicalSessionId,
        isRunning: bot.isRunning,
        waitingCount: bot.waitingCount,
        unreadCount: bot.unreadCount,
      });
    } else {
      unservedBots.push({
        profile: bot.profile,
        title,
        avatarDataUrl,
        served: false,
        dimmed: true,
        canonicalSessionId: null,
        isRunning: false,
        waitingCount: 0,
        unreadCount: 0,
      });
    }
  }

  const bots = [...servedBots, ...unservedBots];
  const rows: SidebarRowModel[] = [
    {
      kind: "needs_you",
      key: "needs-you",
      totalCount: needsYou.totalCount,
      activeTone: needsYou.activeTone,
    },
    ...groups.map(toGroupRow),
    ...bots.map(toBotRow),
  ];

  return {
    connection: snapshot.connection,
    needsYou,
    groups,
    servedBots,
    unservedBots,
    bots,
    rows,
  };
}

/** Returns a fallback Hermes Bots row descriptor when no bots or groups are currently loaded. */
export function getSidebarConnectionFallback(
  model: SidebarModel,
): SidebarConnectionFallback | null {
  if (model.bots.length > 0 || model.groups.length > 0) {
    return null;
  }
  switch (model.connection.kind) {
    case "error":
      return {
        label: "Hermes Bots",
        statusText: "offline",
        tone: "danger",
      };
    case "connecting":
      return {
        label: "Hermes Bots",
        statusText: "connecting",
        tone: "warning",
      };
    case "disconnected":
      return {
        label: "Hermes Bots",
        statusText: "offline",
        tone: "muted",
      };
    case "connected":
      return {
        label: "Hermes Bots",
        statusText: "none",
        tone: "muted",
      };
    default: {
      const _exhaustive: never = model.connection;
      return _exhaustive;
    }
  }
}

function workerBadgePriority(worker: WorkerLink): number {
  const pendingScore = worker.pendingCount > 0 ? 2 : 0;
  const labelScore = worker.linkSource === "label" ? 1 : 0;
  return pendingScore + labelScore;
}

/** Resolves the workspace row badge for `workspaceId` from linked Paseo workers. */
export function resolveWorkspaceOwnerBadge(
  snapshot: RelaySnapshot,
  workspaceId: string,
): WorkspaceOwnerBadge | null {
  const matching = snapshot.workers.filter((worker) => worker.workspaceId === workspaceId);
  if (matching.length === 0) {
    return null;
  }

  let primary = matching[0];
  let bestScore = workerBadgePriority(primary);
  let anyPending = primary.pendingCount > 0;

  for (let i = 1; i < matching.length; i += 1) {
    const candidate = matching[i];
    if (candidate.pendingCount > 0) {
      anyPending = true;
    }
    const score = workerBadgePriority(candidate);
    if (score > bestScore) {
      primary = candidate;
      bestScore = score;
    }
  }

  const ownerBot = snapshot.bots.find((bot) => bot.profile === primary.botProfile);
  return {
    label: primary.botProfile,
    tone: anyPending ? "warning" : "muted",
    ownerAvatarDataUrl: ownerBot?.avatarDataUrl ?? null,
  };
}

/** Filters `snapshot.workers` for either a single bot profile or all member profiles of a group room. */
export function filterWorkersForScope(
  snapshot: RelaySnapshot,
  scope: RelayScope,
): WorkerLink[] {
  switch (scope.kind) {
    case "bot":
      return snapshot.workers.filter((worker) => worker.botProfile === scope.profile);
    case "group": {
      const members =
        scope.members && scope.members.length > 0
          ? scope.members
          : (snapshot.groups.find((group) => group.roomId === scope.roomId)?.members ?? []);
      if (members.length === 0) {
        return [];
      }
      const memberSet = new Set(members);
      return snapshot.workers.filter((worker) => memberSet.has(worker.botProfile));
    }
    default: {
      const _exhaustive: never = scope;
      return _exhaustive;
    }
  }
}

/** Selects all pending Paseo decision items belonging to `agentId`. */
export function selectWorkerDecisions(
  snapshot: RelaySnapshot,
  agentId: string,
): PaseoNeedsYouItem[] {
  const items: PaseoNeedsYouItem[] = [];
  for (const item of snapshot.needsYou) {
    switch (item.kind) {
      case "paseo_permission":
      case "paseo_question":
      case "paseo_plan":
        if (item.agentId === agentId) {
          items.push(item);
        }
        break;
      case "hermes_prompt":
      case "group_approval":
      case "group_escalation":
        break;
      default: {
        const _exhaustive: never = item;
        void _exhaustive;
      }
    }
  }
  return items;
}

export function createInitialBotSessionState(
  profile: string,
  requestedSessionId: string | null,
): BotSessionStreamState {
  return {
    profile,
    requestedSessionId,
    resolvedSessionId: requestedSessionId,
    revision: 0,
    isRunning: false,
    messages: [],
    pendingPrompts: [],
    streamError: null,
    hasLoaded: false,
  };
}

function finalizeStreamingMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  let changed = false;
  const next = messages.map((message) => {
    if (message.kind === "assistant" && message.streaming) {
      changed = true;
      return { ...message, streaming: false };
    }
    return message;
  });
  return changed ? next : [...messages];
}

function upsertChatMessage(
  messages: readonly ChatMessage[],
  incoming: ChatMessage,
): ChatMessage[] {
  const index = messages.findIndex((existing) => existing.id === incoming.id);
  if (index === -1) {
    return [...messages, incoming];
  }
  const next = [...messages];
  next[index] = incoming;
  return next;
}

function upsertHermesPrompt(
  prompts: readonly HermesPromptItem[],
  incoming: HermesPromptItem,
): HermesPromptItem[] {
  const index = prompts.findIndex((existing) => existing.promptId === incoming.promptId);
  if (index === -1) {
    return [...prompts, incoming];
  }
  const next = [...prompts];
  next[index] = incoming;
  return next;
}

function matchesSessionTarget(
  state: BotSessionStreamState,
  event: SessionStreamEvent,
): boolean {
  if (event.profile !== state.profile) {
    return false;
  }
  if (event.kind === "snapshot") {
    return state.requestedSessionId !== null;
  }
  return (
    event.sessionId === state.requestedSessionId ||
    event.sessionId === state.resolvedSessionId
  );
}

/** Pure reducer applying `SessionStreamEvent` updates for a single `(profile, sessionId)` stream. */
export function reduceBotSessionStream(
  state: BotSessionStreamState,
  event: SessionStreamEvent,
  nowIso: string = new Date().toISOString(),
): BotSessionStreamState {
  if (!matchesSessionTarget(state, event)) {
    return state;
  }

  switch (event.kind) {
    case "snapshot":
      return {
        ...state,
        resolvedSessionId: event.sessionId,
        revision: event.revision,
        isRunning: event.isRunning,
        messages: [...event.messages],
        pendingPrompts: [...event.pendingPrompts],
        streamError: null,
        hasLoaded: true,
      };
    case "message_append":
      return {
        ...state,
        messages: upsertChatMessage(state.messages, event.message),
        streamError: null,
      };
    case "text_delta": {
      const index = state.messages.findIndex(
        (message) => message.id === event.messageId && message.kind === "assistant",
      );
      if (index === -1) {
        return {
          ...state,
          messages: [
            ...state.messages,
            {
              id: event.messageId,
              kind: "assistant",
              text: event.delta,
              createdAt: nowIso,
              streaming: true,
            },
          ],
        };
      }
      const existing = state.messages[index];
      if (!existing || existing.kind !== "assistant") {
        return state;
      }
      const next = [...state.messages];
      next[index] = {
        ...existing,
        text: existing.text + event.delta,
        streaming: true,
      };
      return {
        ...state,
        messages: next,
      };
    }
    case "status":
      return {
        ...state,
        isRunning: event.isRunning,
        messages: event.isRunning
          ? state.messages
          : finalizeStreamingMessages(state.messages),
      };
    case "prompt_pending":
      return {
        ...state,
        pendingPrompts: upsertHermesPrompt(state.pendingPrompts, event.prompt),
      };
    case "prompt_resolved":
      return {
        ...state,
        pendingPrompts: state.pendingPrompts.filter(
          (prompt) => prompt.promptId !== event.promptId,
        ),
      };
    case "error":
      return {
        ...state,
        isRunning: false,
        messages: finalizeStreamingMessages(state.messages),
        streamError: event.message,
      };
    default: {
      const _exhaustive: never = event;
      void _exhaustive;
      return state;
    }
  }
}

export function createInitialGroupRoomState(roomId: string): GroupRoomStreamState {
  return {
    roomId,
    room: null,
    entries: [],
    approvals: [],
    escalation: null,
    streamError: null,
    hasLoaded: false,
  };
}

function mergeGroupEntries(
  existing: readonly GroupLogEntry[],
  incoming: readonly GroupLogEntry[],
): GroupLogEntry[] {
  const bySeq = new Map<number, GroupLogEntry>();
  for (const entry of existing) {
    bySeq.set(entry.seq, entry);
  }
  for (const entry of incoming) {
    bySeq.set(entry.seq, entry);
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function reconcileGroupApprovalEntries(
  entries: readonly GroupLogEntry[],
  approvals: readonly GroupApprovalItem[],
): GroupLogEntry[] {
  const activeApprovalIds = new Set(approvals.map((approval) => approval.approvalId));
  let changed = false;
  const next = entries.map((entry) => {
    if (entry.kind !== "approval_request") {
      return entry;
    }
    const nextResolved = !activeApprovalIds.has(entry.approvalId);
    if (entry.resolved === nextResolved) {
      return entry;
    }
    changed = true;
    return {
      ...entry,
      resolved: nextResolved,
    };
  });
  return changed ? next : [...entries];
}

/** Pure reducer applying `GroupStreamEvent` updates for a single `roomId` stream. */
export function reduceGroupRoomStream(
  state: GroupRoomStreamState,
  event: GroupStreamEvent,
): GroupRoomStreamState {
  if (event.roomId !== state.roomId) {
    return state;
  }

  switch (event.kind) {
    case "snapshot":
      return {
        ...state,
        room: event.room,
        entries: reconcileGroupApprovalEntries(
          mergeGroupEntries([], event.entries),
          event.approvals,
        ),
        approvals: [...event.approvals],
        escalation: event.escalation,
        streamError: null,
        hasLoaded: true,
      };
    case "entries_append": {
      const merged =
        event.entries.length > 0
          ? mergeGroupEntries(state.entries, event.entries)
          : state.entries;
      return {
        ...state,
        room: event.room ?? state.room,
        entries: reconcileGroupApprovalEntries(merged, event.approvals),
        approvals: [...event.approvals],
        escalation: event.escalation,
        streamError: null,
      };
    }
    case "error":
      return {
        ...state,
        streamError: event.message,
      };
    default: {
      const _exhaustive: never = event;
      void _exhaustive;
      return state;
    }
  }
}

/** Computes a deduplicated auto-retry key when an enabled stream is errored and Hermes is connected. */
export function getStreamAutoRetryKey(input: {
  readonly enabled: boolean;
  readonly targetKey: string;
  readonly streamStatus: "idle" | "connecting" | "live" | "closed" | "error";
  readonly connectionStatus: ConnectionStatus | undefined;
  readonly lastAutoRetryKey: string | null;
}): string | null {
  if (
    !input.enabled ||
    input.streamStatus !== "error" ||
    input.connectionStatus?.kind !== "connected"
  ) {
    return null;
  }
  const candidateKey = `${input.targetKey}\0${input.connectionStatus.connectedAt}`;
  return input.lastAutoRetryKey === candidateKey ? null : candidateKey;
}

export function createQuestionDrafts(questionCount: number): QuestionDraft[] {
  const count = Math.max(0, Math.floor(questionCount));
  return Array.from({ length: count }, () => ({
    selectedOptions: [],
    customText: "",
  }));
}

export function toggleQuestionOption(
  drafts: readonly QuestionDraft[],
  questionIndex: number,
  optionLabel: string,
  multiSelect: boolean,
): QuestionDraft[] {
  if (questionIndex < 0 || questionIndex >= drafts.length) {
    return [...drafts];
  }
  return drafts.map((draft, index) => {
    if (index !== questionIndex) {
      return draft;
    }
    const alreadySelected = draft.selectedOptions.includes(optionLabel);
    if (!multiSelect) {
      return {
        ...draft,
        selectedOptions: alreadySelected ? [] : [optionLabel],
      };
    }
    return {
      ...draft,
      selectedOptions: alreadySelected
        ? draft.selectedOptions.filter((label) => label !== optionLabel)
        : [...draft.selectedOptions, optionLabel],
    };
  });
}

export function setQuestionCustomText(
  drafts: readonly QuestionDraft[],
  questionIndex: number,
  customText: string,
): QuestionDraft[] {
  if (questionIndex < 0 || questionIndex >= drafts.length) {
    return [...drafts];
  }
  return drafts.map((draft, index) =>
    index === questionIndex ? { ...draft, customText } : draft,
  );
}

export function canSubmitQuestionAnswers(
  questions: readonly PaseoQuestionDefinition[],
  drafts: readonly QuestionDraft[],
): boolean {
  if (questions.length === 0 || drafts.length < questions.length) {
    return false;
  }
  for (let i = 0; i < questions.length; i += 1) {
    const draft = drafts[i];
    if (!draft) {
      return false;
    }
    const hasOption = draft.selectedOptions.length > 0;
    const hasCustom = draft.customText.trim().length > 0;
    if (!hasOption && !hasCustom) {
      return false;
    }
  }
  return true;
}

export function buildQuestionAnswerPayload(
  questions: readonly PaseoQuestionDefinition[],
  drafts: readonly QuestionDraft[],
): QuestionAnswerItem[] {
  return questions.map((_question, index) => {
    const draft = drafts[index];
    const selectedOptions = draft ? [...draft.selectedOptions] : [];
    const trimmedCustom = draft?.customText.trim() ?? "";
    return trimmedCustom
      ? { selectedOptions, customText: trimmedCustom }
      : { selectedOptions };
  });
}
