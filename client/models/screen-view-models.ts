import { PluginSettingsSchema } from "../../shared/contracts.js";
import type {
  BotEntry,
  BotSessionSummary,
  ConnectionStatus,
  GroupLogEntry,
  GroupRoomSummary,
  PluginSettingsValues,
  RelaySnapshot,
} from "../../shared/types.js";
import type {
  GroupApprovalItem,
  PaseoNeedsYouItem,
  RelayScope,
} from "./relay-view-models.js";

const MAX_SESSION_TITLE_CHARS = 56;

export interface ConnectionBadgeInfo {
  readonly label: string;
  readonly detail: string | null;
  readonly tone: "success" | "warning" | "danger" | "muted";
}

export interface BotSessionManualSelection {
  readonly profile: string;
  readonly sessionId: string;
}

export interface BotScreenSelection {
  readonly profile: string;
  readonly bot: BotEntry | null;
  readonly sessions: readonly BotSessionSummary[];
  readonly activeSessionId: string | null;
  readonly canSend: boolean;
}

export interface GroupScreenResolvedState {
  readonly roomId: string;
  readonly room: GroupRoomSummary | null;
  readonly inlineApprovalsById: ReadonlyMap<string, GroupApprovalItem>;
  readonly trailingApprovals: readonly GroupApprovalItem[];
}

export type SettingsFieldKey = keyof PluginSettingsValues;

export type SettingsFieldErrors = Partial<Record<SettingsFieldKey, string>>;

export type SettingsValidationResult =
  | {
      readonly ok: true;
      readonly values: PluginSettingsValues;
      readonly fieldErrors: SettingsFieldErrors;
    }
  | {
      readonly ok: false;
      readonly fieldErrors: SettingsFieldErrors;
    };

const SETTINGS_FIELD_KEYS: ReadonlySet<string> = new Set<SettingsFieldKey>([
  "transportMode",
  "sshHost",
  "sshCommand",
  "hermesCommand",
  "defaultOwnerBot",
  "botLabelKey",
  "syncAllowOnce",
]);

function isSettingsFieldKey(key: PropertyKey): key is SettingsFieldKey {
  return typeof key === "string" && SETTINGS_FIELD_KEYS.has(key);
}

/** Formats Hermes gateway connection status for header pills and settings status rows. */
export function describeConnectionStatus(
  status: ConnectionStatus | undefined,
): ConnectionBadgeInfo {
  if (!status) {
    return { label: "Connecting", detail: null, tone: "warning" };
  }

  switch (status.kind) {
    case "connected":
      return {
        label: "Connected",
        detail: status.connectedAt,
        tone: "success",
      };
    case "connecting":
      return {
        label: status.attempt > 1 ? `Connecting (${status.attempt})` : "Connecting",
        detail: null,
        tone: "warning",
      };
    case "disconnected":
      return {
        label: "Disconnected",
        detail: null,
        tone: "muted",
      };
    case "error":
      return {
        label: "Connection error",
        detail: status.message,
        tone: "danger",
      };
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

function compareIsoDesc(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  const timeA = Date.parse(a);
  const timeB = Date.parse(b);
  if (!Number.isNaN(timeA) && !Number.isNaN(timeB) && timeA !== timeB) {
    return timeB - timeA;
  }
  return b.localeCompare(a);
}

function sortBotSessions(bot: BotEntry): BotSessionSummary[] {
  const canonical: BotSessionSummary[] = [];
  const past: BotSessionSummary[] = [];

  for (const session of bot.sessions) {
    const isCanonical =
      session.isCanonicalBotChat ||
      (bot.canonicalSessionId !== null && session.sessionId === bot.canonicalSessionId);
    if (isCanonical) {
      const preview = session.preview ?? bot.preview;
      canonical.push({
        ...session,
        isCanonicalBotChat: true,
        title: session.title.trim() || "Bot Chat",
        updatedAt: session.updatedAt || bot.lastActiveAt || "",
        ...(preview !== undefined ? { preview } : {}),
      });
    } else {
      past.push(session);
    }
  }

  if (canonical.length === 0 && bot.canonicalSessionId) {
    canonical.push({
      connectionId: bot.connectionId,
      profile: bot.profile,
      sessionId: bot.canonicalSessionId,
      title: "Bot Chat",
      isCanonicalBotChat: true,
      updatedAt: bot.lastActiveAt ?? "",
      isRunning: bot.isRunning,
      unreadCount: bot.unreadCount,
      ...(bot.preview !== undefined ? { preview: bot.preview } : {}),
    });
  }

  past.sort((left, right) => compareIsoDesc(left.updatedAt, right.updatedAt));
  return [...canonical, ...past];
}

/** Formats a session's display title: `"Bot Chat"` when canonical, trimmed title, truncated single-line preview, or `sessionId`. */
export function formatSessionDisplayTitle(session: BotSessionSummary): string {
  if (session.isCanonicalBotChat) {
    return "Bot Chat";
  }
  const trimmedTitle = session.title.trim();
  if (trimmedTitle.length > 0) {
    return trimmedTitle;
  }
  const singleLinePreview = session.preview?.replace(/\s+/g, " ").trim() ?? "";
  if (singleLinePreview.length > 0) {
    if (singleLinePreview.length <= MAX_SESSION_TITLE_CHARS) {
      return singleLinePreview;
    }
    return `${singleLinePreview.slice(0, MAX_SESSION_TITLE_CHARS - 1).trimEnd()}…`;
  }
  return session.sessionId;
}

/** Filters bot sessions case-insensitively against title, canonical label, preview, or sessionId. */
export function filterBotSessions(
  sessions: readonly BotSessionSummary[],
  query: string,
): BotSessionSummary[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [...sessions];
  }
  return sessions.filter((session) => {
    const titleMatch = session.title.toLowerCase().includes(needle);
    const canonicalMatch = session.isCanonicalBotChat && "bot chat".includes(needle);
    const previewMatch = (session.preview ?? "").toLowerCase().includes(needle);
    const sessionIdMatch = session.sessionId.toLowerCase().includes(needle);
    return titleMatch || canonicalMatch || previewMatch || sessionIdMatch;
  });
}

/** Filters group rooms case-insensitively against room name, preview, or member handle. */
export function filterGroupRooms(
  groups: readonly GroupRoomSummary[],
  query: string,
): GroupRoomSummary[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [...groups];
  }
  const cleanRoomNeedle = needle.startsWith("#") ? needle.slice(1) : needle;
  const cleanMemberNeedle = needle.startsWith("@") ? needle.slice(1) : needle;

  return groups.filter((group) => {
    const nameLower = group.name.toLowerCase();
    const nameMatch =
      nameLower.includes(needle) ||
      (cleanRoomNeedle.length > 0 && nameLower.includes(cleanRoomNeedle));
    const previewMatch = (group.preview ?? "").toLowerCase().includes(needle);
    const memberMatch =
      cleanMemberNeedle.length > 0 &&
      group.members.some((member) => member.toLowerCase().includes(cleanMemberNeedle));
    return nameMatch || previewMatch || memberMatch;
  });
}

/** Selects Paseo permission, question, and plan items owned by the bot or any group room member. */
export function selectInlineDecisionsForScope(
  snapshot: RelaySnapshot | null,
  scope: RelayScope,
): PaseoNeedsYouItem[] {
  if (!snapshot) {
    return [];
  }

  let ownerMatcher: (botProfile: string) => boolean;
  switch (scope.kind) {
    case "bot":
      ownerMatcher = (botProfile: string) => botProfile === scope.profile;
      break;
    case "group": {
      const members =
        scope.members && scope.members.length > 0
          ? scope.members
          : (snapshot.groups.find((group) => group.roomId === scope.roomId)?.members ?? []);
      if (members.length === 0) {
        return [];
      }
      const memberSet = new Set(members);
      ownerMatcher = (botProfile: string) => memberSet.has(botProfile);
      break;
    }
    default: {
      const _exhaustive: never = scope;
      return _exhaustive;
    }
  }

  const items: PaseoNeedsYouItem[] = [];
  for (const item of snapshot.needsYou) {
    switch (item.kind) {
      case "paseo_permission":
      case "paseo_question":
      case "paseo_plan":
        if (ownerMatcher(item.botProfile)) {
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

/** Resolves the active bot profile, pinned-first session list, and target session ID for BotChatScreen. */
export function resolveBotScreenSelection(input: {
  readonly snapshot: RelaySnapshot | null;
  readonly requestedProfile: string | undefined;
  readonly requestedSessionId: string | undefined;
  readonly manualSelection: BotSessionManualSelection | null;
}): BotScreenSelection {
  const trimmedRequested = input.requestedProfile?.trim() ?? "";
  const defaultBot =
    input.snapshot?.bots.find((candidate) => candidate.served) ??
    input.snapshot?.bots[0] ??
    null;
  const profile = trimmedRequested || defaultBot?.profile || "";
  const bot = profile
    ? (input.snapshot?.bots.find((candidate) => candidate.profile === profile) ?? null)
    : null;

  const sessions = bot ? sortBotSessions(bot) : [];
  const manualForProfile =
    input.manualSelection && input.manualSelection.profile === profile
      ? input.manualSelection.sessionId.trim()
      : "";
  const requestedSession = input.requestedSessionId?.trim() ?? "";

  let activeSessionId: string | null = null;
  if (manualForProfile) {
    activeSessionId = manualForProfile;
  } else if (requestedSession) {
    activeSessionId = requestedSession;
  } else {
    activeSessionId = sessions[0]?.sessionId ?? bot?.canonicalSessionId ?? null;
  }

  const canSend =
    profile.length > 0 &&
    activeSessionId !== null &&
    bot !== null &&
    bot.served;

  return {
    profile,
    bot,
    sessions,
    activeSessionId,
    canSend,
  };
}

/** Builds deduplicated `@mention` handles for the Bot Chat composer, listing served bots first. */
export function buildBotMentionChips(
  bots: readonly BotEntry[],
  activeProfile: string,
): string[] {
  const seen = new Set<string>();
  const served: string[] = [];
  const unserved: string[] = [];

  for (const bot of bots) {
    const profile = bot.profile.trim();
    if (!profile || profile === activeProfile || seen.has(profile)) {
      continue;
    }
    seen.add(profile);
    if (bot.served) {
      served.push(profile);
    } else {
      unserved.push(profile);
    }
  }

  return [...served, ...unserved];
}

/** Builds deduplicated `@mention` handles for a Group Chat composer, keeping `user` first. */
export function buildGroupMentionChips(members: readonly string[]): string[] {
  const seen = new Set<string>(["user"]);
  const result: string[] = ["user"];

  for (const member of members) {
    const clean = member.trim().replace(/^@+/, "");
    if (!clean || seen.has(clean)) {
      continue;
    }
    seen.add(clean);
    result.push(clean);
  }

  return result;
}

/** Appends `@handle ` into a composer draft with clean spacing. */
export function appendMentionToDraft(draft: string, handle: string): string {
  const clean = handle.trim().replace(/^@+/, "");
  if (!clean) {
    return draft;
  }
  const token = `@${clean} `;
  if (draft.length === 0) {
    return token;
  }
  return /\s$/.test(draft) ? `${draft}${token}` : `${draft} ${token}`;
}

/** Resolves room metadata and separates inline log approvals from trailing room approvals. */
export function resolveGroupScreenState(input: {
  readonly snapshot: RelaySnapshot | null;
  readonly requestedRoomId: string | undefined;
  readonly streamRoom: GroupRoomSummary | null;
  readonly entries: readonly GroupLogEntry[];
  readonly approvals: readonly GroupApprovalItem[];
}): GroupScreenResolvedState {
  const roomId =
    input.requestedRoomId?.trim() || input.snapshot?.groups[0]?.roomId || "";
  const snapshotRoom = roomId
    ? (input.snapshot?.groups.find((group) => group.roomId === roomId) ?? null)
    : null;
  const room = input.streamRoom ?? snapshotRoom;

  const activeEntryApprovalIds = new Set<string>();
  for (const entry of input.entries) {
    if (entry.kind === "approval_request" && !entry.resolved) {
      activeEntryApprovalIds.add(entry.approvalId);
    }
  }

  const inlineApprovalsById = new Map<string, GroupApprovalItem>();
  const trailingApprovals: GroupApprovalItem[] = [];

  for (const approval of input.approvals) {
    if (activeEntryApprovalIds.has(approval.approvalId)) {
      inlineApprovalsById.set(approval.approvalId, approval);
    } else {
      trailingApprovals.push(approval);
    }
  }

  return {
    roomId,
    room,
    inlineApprovalsById,
    trailingApprovals,
  };
}

/** Validates a settings form draft against `PluginSettingsSchema` with per-field errors. */
export function validateSettingsDraft(
  draft: PluginSettingsValues,
): SettingsValidationResult {
  const parsed = PluginSettingsSchema.safeParse(draft);
  if (parsed.success) {
    return {
      ok: true,
      values: parsed.data,
      fieldErrors: {},
    };
  }

  const fieldErrors: SettingsFieldErrors = {};
  for (const issue of parsed.error.issues) {
    const key = issue.path[0];
    if (isSettingsFieldKey(key) && fieldErrors[key] === undefined) {
      fieldErrors[key] = issue.message;
    }
  }

  return {
    ok: false,
    fieldErrors,
  };
}

/** Returns true when a settings draft differs from persisted values after trimming strings. */
export function hasSettingsDraftChanges(
  saved: PluginSettingsValues,
  draft: PluginSettingsValues,
): boolean {
  return (
    saved.transportMode !== draft.transportMode ||
    saved.sshHost.trim() !== draft.sshHost.trim() ||
    saved.sshCommand.trim() !== draft.sshCommand.trim() ||
    saved.hermesCommand.trim() !== draft.hermesCommand.trim() ||
    saved.defaultOwnerBot.trim() !== draft.defaultOwnerBot.trim() ||
    saved.botLabelKey.trim() !== draft.botLabelKey.trim() ||
    saved.syncAllowOnce !== draft.syncAllowOnce
  );
}
