import { z } from "zod";
import type {
  BotEntry,
  BotSessionSummary,
  ChatMessage,
  GroupLogEntry,
  GroupRoomSummary,
  NeedsYouItem,
  SessionStreamEvent,
} from "../../shared/types.js";

/** Canonical title of each Hermes bot's persistent DM conversation. */
export const BOT_CHAT_TITLE = "Bot Chat";

/** Maximum accepted character length for a synced bot avatar data URL (~192 KB decoded). */
export const MAX_AVATAR_DATA_URL_CHARS = 262_144;

type HermesPromptNeedsYou = Extract<NeedsYouItem, { kind: "hermes_prompt" }>;
type GroupApprovalNeedsYou = Extract<NeedsYouItem, { kind: "group_approval" }>;
type GroupEscalationNeedsYou = Extract<NeedsYouItem, { kind: "group_escalation" }>;

const EPOCH_ISO = new Date(0).toISOString();
const MAX_ESCALATION_SUMMARY_CHARS = 500;
const MAX_PREVIEW_CHARS = 160;
const ALLOWED_AVATAR_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
]);
const AVATAR_DATA_URL_RE = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/i;
const RAW_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const MENTION_TOKEN_RE = /@([A-Za-z0-9][A-Za-z0-9._:-]*)/g;
const USER_ESCALATION_MENTION_RE = /(?:^|[^A-Za-z0-9_])@user(?![A-Za-z0-9_-]|\.[A-Za-z0-9])/i;
const HANDLE_HANDOFF_RE = /^Message from 🤖\s+(.+?)\s+\(@([^)\s]+)\):\s*([\s\S]*)$/i;
const NAME_ONLY_HANDOFF_RE = /^Message from 🤖\s+([^:\n]+?):\s*([\s\S]*)$/i;
const LEGACY_AGENT_HANDOFF_RE = /^Message from agent '([^']+)':\s*([\s\S]*)$/i;
const RELAY_SYNC_PREFIX_RE = /^\[Paseo Relay(?:\s+agent=([^\]]+))?\]\s*/i;
const SYNTHETIC_TOOL_LABEL_RE = /^<[^>]+>\s*\(/;

/** Typed failure raised when a Hermes gateway payload violates the expected wire envelope. */
export class HermesProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HermesProtocolError";
  }
}

const TimestampSchema = z.union([z.number(), z.string()]).nullable().optional();

const RawProfileSessionSchema = z.looseObject({
  id: z.string().optional(),
  resolved_id: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  root_title: z.string().nullable().optional(),
  running: z.boolean().nullable().optional(),
  last_active: TimestampSchema,
  started_at: TimestampSchema,
  preview: z.string().nullable().optional(),
  message_count: z.number().nullable().optional(),
});

const RawSessionRowSchema = z.looseObject({
  id: z.string().optional(),
  session_id: z.string().optional(),
  resolved_id: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  root_title: z.string().nullable().optional(),
  started_at: TimestampSchema,
  last_active: TimestampSchema,
  last_active_at: TimestampSchema,
  updated_at: TimestampSchema,
  updatedAt: TimestampSchema,
  created_at: TimestampSchema,
  running: z.boolean().nullable().optional(),
  is_running: z.boolean().nullable().optional(),
  is_active: z.boolean().nullable().optional(),
  unread: z.boolean().nullable().optional(),
  unread_count: z.number().nullable().optional(),
  unreadCount: z.number().nullable().optional(),
  preview: z.string().nullable().optional(),
  message_count: z.number().nullable().optional(),
});

const RawProfileRowSchema = z.looseObject({
  name: z.string(),
  display_name: z.string().nullable().optional(),
  bot_title: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  has_avatar: z.boolean().nullable().optional(),
  ui_meta_revisions: z.record(z.string(), z.unknown()).nullable().optional(),
  gateway_running: z.boolean().nullable().optional(),
  running: z.boolean().nullable().optional(),
  is_running: z.boolean().nullable().optional(),
  unread_count: z.number().nullable().optional(),
  unreadCount: z.number().nullable().optional(),
  waiting_count: z.number().nullable().optional(),
  waitingCount: z.number().nullable().optional(),
  canonical_session: RawProfileSessionSchema.nullable().optional(),
  last_session: RawProfileSessionSchema.nullable().optional(),
  worker_session: RawProfileSessionSchema.nullable().optional(),
  sessions: z.array(z.unknown()).nullable().optional(),
});

const RawProfileAssetSchema = z.looseObject({
  found: z.boolean(),
  mime: z.string().nullable().optional(),
  size: z.number().nullable().optional(),
  data: z.string().nullable().optional(),
});

const RawProfilesEnvelopeSchema = z.union([
  z.array(z.unknown()),
  z.object({ profiles: z.array(z.unknown()) }),
]);

const RawSessionsEnvelopeSchema = z.union([
  z.array(z.unknown()),
  z.object({ data: z.array(z.unknown()) }),
  z.object({ sessions: z.array(z.unknown()) }),
]);

const RawAuthorSchema = z.looseObject({
  id: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  is_bot: z.boolean().nullable().optional(),
});

const RawTranscriptMessageSchema = z.looseObject({
  id: z.string().nullable().optional(),
  message_id: z.string().nullable().optional(),
  row_id: z.number().int().nullable().optional(),
  role: z.string(),
  text: z.string().nullable().optional(),
  content: z.unknown().optional(),
  name: z.string().nullable().optional(),
  tool_name: z.string().nullable().optional(),
  tool_call_id: z.string().nullable().optional(),
  context: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
  is_error: z.boolean().nullable().optional(),
  display_kind: z.string().nullable().optional(),
  reasoning: z.string().nullable().optional(),
  sender_label: z.string().nullable().optional(),
  senderLabel: z.string().nullable().optional(),
  timestamp: TimestampSchema,
  created_at: TimestampSchema,
  createdAt: TimestampSchema,
  author: RawAuthorSchema.nullable().optional(),
  turn_author: RawAuthorSchema.nullable().optional(),
  display_metadata: z.record(z.string(), z.unknown()).nullable().optional(),
});

const RawClarifyQuestionSchema = z.looseObject({
  question: z.string().nullable().optional(),
  choices: z.array(z.string()).nullable().optional(),
});

const RawPendingPromptSchema = z.looseObject({
  kind: z.enum(["approval", "clarify"]).optional(),
  prompt_id: z.string().nullable().optional(),
  request_id: z.string().nullable().optional(),
  command: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  question: z.string().nullable().optional(),
  questions: z.array(RawClarifyQuestionSchema).nullable().optional(),
  choices: z.array(z.string()).nullable().optional(),
  timestamp: TimestampSchema,
  created_at: TimestampSchema,
  createdAt: TimestampSchema,
});

const RawOpenRequestSchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).nullable().optional(),
});

const RawSessionCreateResultSchema = z.looseObject({
  session_id: z.string().nullable().optional(),
  stored_session_id: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  message_count: z.number().nullable().optional(),
  info: z
    .looseObject({
      title: z.string().nullable().optional(),
      started_at: TimestampSchema,
      last_active_at: TimestampSchema,
      running: z.boolean().nullable().optional(),
      message_count: z.number().nullable().optional(),
    })
    .nullable()
    .optional(),
});

const RawSessionSnapshotSchema = z.looseObject({
  session_id: z.string().nullable().optional(),
  stored_session_id: z.string().nullable().optional(),
  revision: z.number().nullable().optional(),
  running: z.boolean().nullable().optional(),
  status: z.string().nullable().optional(),
  messages: z.array(z.unknown()).nullable().optional(),
  display_messages: z.array(z.unknown()).nullable().optional(),
  prompts: z.array(z.unknown()).nullable().optional(),
  pending_approval: RawPendingPromptSchema.nullable().optional(),
  pending_clarify: RawPendingPromptSchema.nullable().optional(),
  open_requests: z.array(RawOpenRequestSchema).nullable().optional(),
  info: z
    .looseObject({
      revision: z.number().nullable().optional(),
      running: z.boolean().nullable().optional(),
      started_at: TimestampSchema,
      last_active_at: TimestampSchema,
    })
    .nullable()
    .optional(),
});

const RawJsonRpcEventEnvelopeSchema = z.looseObject({
  method: z.literal("event"),
  params: z.looseObject({
    type: z.string().optional(),
    event: z.string().optional(),
    session_id: z.string().nullable().optional(),
    sessionId: z.string().nullable().optional(),
    profile: z.string().nullable().optional(),
    payload: z.record(z.string(), z.unknown()).nullable().optional(),
    timestamp: TimestampSchema,
    created_at: TimestampSchema,
  }),
});

const RawJsonRpcServerRequestSchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).nullable().optional(),
});

const RawDirectEventFrameSchema = z.looseObject({
  type: z.string().optional(),
  event: z.string().optional(),
  session_id: z.string().nullable().optional(),
  sessionId: z.string().nullable().optional(),
  profile: z.string().nullable().optional(),
  payload: z.record(z.string(), z.unknown()).nullable().optional(),
  timestamp: TimestampSchema,
  created_at: TimestampSchema,
});

const RawGroupMemberSchema = z.union([
  z.string(),
  z.looseObject({
    member_id: z.string().nullable().optional(),
    profile: z.string().nullable().optional(),
    handle: z.string().nullable().optional(),
    display_name: z.string().nullable().optional(),
    target: z
      .looseObject({
        profile: z.string().nullable().optional(),
      })
      .nullable()
      .optional(),
  }),
]);

const RawGroupRoomSchema = z.looseObject({
  room_id: z.string(),
  name: z.string().nullable().optional(),
  members: z.array(RawGroupMemberSchema).nullable().optional(),
  disbanded_at: z.number().nullable().optional(),
  updated_at: TimestampSchema,
  created_at: TimestampSchema,
  working: z.boolean().nullable().optional(),
  running: z.boolean().nullable().optional(),
  is_running: z.boolean().nullable().optional(),
  unread_count: z.number().nullable().optional(),
  unreadCount: z.number().nullable().optional(),
  waiting_count: z.number().nullable().optional(),
  waitingCount: z.number().nullable().optional(),
  active_discussion_event_id: z.string().nullable().optional(),
  activeDiscussionEventId: z.string().nullable().optional(),
  topic: z.string().nullable().optional(),
  driver_status: z
    .looseObject({
      working: z.boolean().nullable().optional(),
      pending_actions: z.array(z.unknown()).nullable().optional(),
    })
    .nullable()
    .optional(),
  context: z
    .looseObject({
      purpose: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
});

const RawGroupsEnvelopeSchema = z.union([
  z.array(z.unknown()),
  z.object({ rooms: z.array(z.unknown()) }),
]);

const RawGroupCreateEnvelopeSchema = z.union([
  z.object({ room: z.unknown() }),
  RawGroupRoomSchema,
]);

const RawRoomActorSchema = z.looseObject({
  kind: z.string().optional(),
  id: z.string().optional(),
  profile: z.string().nullable().optional(),
  display_name: z.string().nullable().optional(),
});

const RawGroupEventSchema = z.looseObject({
  room_id: z.string().nullable().optional(),
  seq: z.number().int().nonnegative(),
  event_id: z.string().nullable().optional(),
  kind: z.string(),
  actor: RawRoomActorSchema.nullable().optional(),
  payload: z.record(z.string(), z.unknown()).nullable().optional(),
  created_at: TimestampSchema,
  timestamp: TimestampSchema,
});

const RawPendingActionSchema = z.looseObject({
  kind: z.string(),
  member_id: z.string().nullable().optional(),
  member_profile: z.string().nullable().optional(),
  task_id: z.string().nullable().optional(),
  execution_generation: z.number().int().nullable().optional(),
  request_id: z.string().nullable().optional(),
  approval: z
    .looseObject({
      request_id: z.string().nullable().optional(),
      prompt_id: z.string().nullable().optional(),
      command: z.string().nullable().optional(),
      description: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
});

const RawGroupLogEnvelopeSchema = z.union([
  z.array(z.unknown()),
  z.object({
    events: z.array(z.unknown()),
    pending_actions: z.array(z.unknown()).nullable().optional(),
    driver_status: z
      .object({
        pending_actions: z.array(z.unknown()).nullable().optional(),
      })
      .nullable()
      .optional(),
  }),
  z.object({
    log: z.array(z.unknown()),
    pending_actions: z.array(z.unknown()).nullable().optional(),
  }),
]);

function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function toNonNegativeInt(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.floor(value);
}

function toIsoTimestamp(value: unknown, fallback = EPOCH_ISO): string {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const ms = value > 1e12 ? value : value * 1000;
    const date = new Date(ms);
    return Number.isFinite(date.getTime()) ? date.toISOString() : fallback;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed) {
      const parsed = Date.parse(trimmed);
      if (Number.isFinite(parsed)) {
        return new Date(parsed).toISOString();
      }
    }
  }
  return fallback;
}

function toOptionalIsoTimestamp(value: unknown): string | undefined {
  const iso = toIsoTimestamp(value, "");
  return iso || undefined;
}

function formatPreview(value: unknown, maxChars = MAX_PREVIEW_CHARS): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (!collapsed) {
    return undefined;
  }
  return collapsed.length > maxChars ? `${collapsed.slice(0, maxChars - 1)}…` : collapsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function coerceContentText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (typeof part === "string") {
        parts.push(part);
        continue;
      }
      if (isRecord(part)) {
        if (typeof part.text === "string") {
          parts.push(part.text);
        } else if (typeof part.content === "string") {
          parts.push(part.content);
        } else if (part.type === "image_url" || part.type === "input_image" || part.type === "image") {
          parts.push("[image]");
        }
      }
    }
    return parts.join("");
  }
  if (isRecord(content)) {
    if (typeof content.text === "string") {
      return content.text;
    }
    if (typeof content.content === "string") {
      return content.content;
    }
  }
  return "";
}

function extractMessageText(raw: { text?: string | null; content?: unknown }): string {
  if (typeof raw.text === "string") {
    return raw.text;
  }
  return coerceContentText(raw.content);
}

function parseBotHandoff(text: string): { fromBot: string; text: string } | null {
  const handleMatch = HANDLE_HANDOFF_RE.exec(text);
  if (handleMatch) {
    const fromBot = handleMatch[2].trim().replace(/^@/, "") || handleMatch[1].trim();
    const body = handleMatch[3].trim();
    return { fromBot, text: body || text };
  }
  const nameMatch = NAME_ONLY_HANDOFF_RE.exec(text);
  if (nameMatch) {
    const fromBot = nameMatch[1].trim().replace(/^@/, "");
    const body = nameMatch[2].trim();
    return { fromBot, text: body || text };
  }
  const legacyMatch = LEGACY_AGENT_HANDOFF_RE.exec(text);
  if (legacyMatch) {
    const fromBot = legacyMatch[1].trim();
    const body = legacyMatch[2].trim();
    return { fromBot, text: body || text };
  }
  return null;
}

function formatApprovalSummary(command: unknown, description: unknown): string {
  const cmd = nonEmpty(command);
  const desc = nonEmpty(description);
  if (cmd && !SYNTHETIC_TOOL_LABEL_RE.test(cmd)) {
    return desc ? `${desc}: ${cmd}` : cmd;
  }
  return desc ?? cmd ?? "Approval required";
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items = value.filter((item): item is string => typeof item === "string" && item.length > 0);
  return items.length > 0 ? items : undefined;
}

type RawPendingPrompt = z.infer<typeof RawPendingPromptSchema>;

function parseHermesPromptItem(input: {
  promptId: string;
  promptKind: "approval" | "clarify";
  connectionId: string;
  profile: string;
  sessionId: string;
  raw: RawPendingPrompt;
  fallbackTimestamp: string;
}): HermesPromptNeedsYou {
  const firstQuestion = input.raw.questions?.[0];
  const summary =
    input.promptKind === "approval"
      ? formatApprovalSummary(input.raw.command, input.raw.description)
      : (nonEmpty(input.raw.question) ??
          nonEmpty(firstQuestion?.question) ??
          "Clarification requested");
  const choices = stringList(input.raw.choices) ?? stringList(firstQuestion?.choices);
  const timestamp = input.raw.created_at ?? input.raw.createdAt ?? input.raw.timestamp;
  return {
    id: `hermes:${input.connectionId}:${input.profile}:${input.sessionId}:${input.promptId}`,
    kind: "hermes_prompt",
    connectionId: input.connectionId,
    profile: input.profile,
    sessionId: input.sessionId,
    promptId: input.promptId,
    promptKind: input.promptKind,
    summary,
    ...(choices ? { choices } : {}),
    createdAt: toIsoTimestamp(timestamp, input.fallbackTimestamp),
  };
}

function addPromptIfMissing(
  promptMap: Map<string, HermesPromptNeedsYou>,
  input: {
    raw: RawPendingPrompt;
    promptKind: "approval" | "clarify";
    explicitId?: string;
    connectionId: string;
    profile: string;
    sessionId: string;
    fallbackTimestamp: string;
  },
): void {
  const promptId =
    nonEmpty(input.explicitId) ??
    nonEmpty(input.raw.prompt_id) ??
    nonEmpty(input.raw.request_id);
  if (!promptId || promptMap.has(promptId)) {
    return;
  }
  promptMap.set(
    promptId,
    parseHermesPromptItem({
      promptId,
      promptKind: input.promptKind,
      connectionId: input.connectionId,
      profile: input.profile,
      sessionId: input.sessionId,
      raw: input.raw,
      fallbackTimestamp: input.fallbackTimestamp,
    }),
  );
}

function parseTranscriptMessage(
  raw: unknown,
  index: number,
  fallbackTimestamp: string,
): ChatMessage | null {
  const parsed = RawTranscriptMessageSchema.safeParse(raw);
  if (!parsed.success) {
    return null;
  }
  const row = parsed.data;
  if (row.display_kind === "hidden") {
    return null;
  }

  const text = extractMessageText(row);
  if (row.role === "user" && text.trimStart().startsWith("[System:")) {
    return null;
  }

  const id =
    nonEmpty(row.id) ??
    nonEmpty(row.message_id) ??
    (typeof row.row_id === "number" ? `row:${row.row_id}` : undefined) ??
    nonEmpty(row.tool_call_id) ??
    `msg:${index}`;
  const createdAt = toIsoTimestamp(
    row.created_at ?? row.createdAt ?? row.timestamp,
    fallbackTimestamp,
  );

  if (row.role === "tool") {
    const toolName = nonEmpty(row.name) ?? nonEmpty(row.tool_name) ?? "tool";
    const status =
      row.is_error === true || row.status === "failed" || row.status === "error"
        ? "failed"
        : row.status === "running"
          ? "running"
          : "completed";
    const summary = nonEmpty(row.summary) ?? nonEmpty(row.context) ?? nonEmpty(text) ?? toolName;
    return { id, kind: "tool", toolName, status, summary, createdAt };
  }

  if (row.role === "assistant") {
    const reasoning = nonEmpty(row.reasoning);
    if (!text.trim() && !reasoning) {
      return null;
    }
    return {
      id,
      kind: "assistant",
      text: text.trim().length > 0 ? text : (reasoning ?? ""),
      createdAt,
    };
  }

  if (row.role === "system") {
    return { id, kind: "system", text, createdAt };
  }

  if (row.role === "user") {
    const handoff = parseBotHandoff(text);
    if (handoff) {
      return { id, kind: "handoff", fromBot: handoff.fromBot, text: handoff.text, createdAt };
    }

    const botAuthor =
      row.author?.is_bot === true
        ? row.author
        : row.turn_author?.is_bot === true
          ? row.turn_author
          : null;
    if (botAuthor) {
      const fromBot = nonEmpty(botAuthor.name) ?? nonEmpty(botAuthor.id) ?? "bot";
      return { id, kind: "handoff", fromBot, text, createdAt };
    }

    const relayMatch = RELAY_SYNC_PREFIX_RE.exec(text);
    if (row.display_kind === "relay_sync" || relayMatch) {
      const metaAgentId = nonEmpty(row.display_metadata?.agentId) ?? nonEmpty(row.display_metadata?.agent_id);
      const agentId = metaAgentId ?? nonEmpty(relayMatch?.[1]);
      return {
        id,
        kind: "relay_sync",
        text,
        ...(agentId ? { agentId } : {}),
        createdAt,
      };
    }

    if (row.display_kind === "auto_continue" || row.display_kind === "turn_failed") {
      return { id, kind: "system", text, createdAt };
    }

    const senderLabel = nonEmpty(row.senderLabel) ?? nonEmpty(row.sender_label) ?? nonEmpty(row.author?.name);
    return {
      id,
      kind: "user",
      text,
      createdAt,
      ...(senderLabel ? { senderLabel } : {}),
    };
  }

  return null;
}

/** Validates `profiles.get_asset` payloads into an allowlisted raster image data URL or `null`. */
export function parseProfileAssetResult(raw: unknown): string | null {
  const parsed = RawProfileAssetSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.found) {
    return null;
  }

  const rawData = typeof parsed.data.data === "string" ? parsed.data.data.trim() : "";
  if (!rawData || rawData.length > MAX_AVATAR_DATA_URL_CHARS) {
    return null;
  }

  const rawMime = nonEmpty(parsed.data.mime)?.toLowerCase();
  if (rawMime && !ALLOWED_AVATAR_MIMES.has(rawMime)) {
    return null;
  }

  const dataUrlMatch = AVATAR_DATA_URL_RE.exec(rawData);
  if (dataUrlMatch) {
    const embeddedMime = dataUrlMatch[1].toLowerCase();
    const base64Payload = dataUrlMatch[2];
    if (!ALLOWED_AVATAR_MIMES.has(embeddedMime)) {
      return null;
    }
    const normalized = `data:${embeddedMime};base64,${base64Payload}`;
    return normalized.length <= MAX_AVATAR_DATA_URL_CHARS ? normalized : null;
  }

  if (!rawMime || !RAW_BASE64_RE.test(rawData)) {
    return null;
  }

  const dataUrl = `data:${rawMime};base64,${rawData}`;
  return dataUrl.length <= MAX_AVATAR_DATA_URL_CHARS ? dataUrl : null;
}

/** Parses `profiles.list` (or `/api/profiles`) into domain `BotEntry[]` without failing on unserved profiles. */
export function parseProfilesList(
  raw: unknown,
  connectionId: string,
  servedProfiles?: readonly string[] | null,
): BotEntry[] {
  const envelope = RawProfilesEnvelopeSchema.safeParse(raw);
  if (!envelope.success) {
    throw new HermesProtocolError("Invalid profiles.list payload");
  }
  const rows = Array.isArray(envelope.data) ? envelope.data : envelope.data.profiles;
  const servedSet = servedProfiles ? new Set(servedProfiles) : null;

  const entries: BotEntry[] = [];
  for (const item of rows) {
    const parsedRow = RawProfileRowSchema.safeParse(item);
    if (!parsedRow.success) {
      throw new HermesProtocolError("Invalid profile row in profiles.list payload");
    }
    const row = parsedRow.data;
    const profile = nonEmpty(row.name);
    if (!profile) {
      throw new HermesProtocolError("Profile row is missing a non-empty name");
    }

    const canonical = row.canonical_session ?? null;
    const canonicalSessionId =
      nonEmpty(canonical?.resolved_id) ?? nonEmpty(canonical?.id) ?? null;

    // When gateway_shared_with isn't supplied, _profiles only populates session pointers on served profiles.
    const served = servedSet
      ? servedSet.has(profile)
      : Boolean(
          row.canonical_session ||
            row.last_session ||
            row.worker_session ||
            row.gateway_running === true,
        );

    const title =
      nonEmpty(row.display_name) ??
      nonEmpty(row.bot_title) ??
      nonEmpty(row.title) ??
      profile;

    const isRunning = Boolean(
      row.running ??
        row.is_running ??
        row.canonical_session?.running ??
        row.last_session?.running ??
        row.worker_session?.running ??
        false,
    );

    const sessions = Array.isArray(row.sessions)
      ? parseSessionsList(row.sessions, connectionId, profile)
      : [];
    const description = nonEmpty(row.description);
    const preview =
      formatPreview(row.canonical_session?.preview) ?? formatPreview(row.last_session?.preview);
    const lastActiveAt =
      toOptionalIsoTimestamp(row.canonical_session?.last_active) ??
      toOptionalIsoTimestamp(row.last_session?.last_active);
    const hasAvatar = typeof row.has_avatar === "boolean" ? row.has_avatar : undefined;

    entries.push({
      connectionId,
      profile,
      title,
      served,
      canonicalSessionId,
      isRunning,
      unreadCount: toNonNegativeInt(row.unread_count ?? row.unreadCount ?? 0),
      waitingCount: toNonNegativeInt(row.waiting_count ?? row.waitingCount ?? 0),
      ...(description !== undefined ? { description } : {}),
      ...(preview !== undefined ? { preview } : {}),
      ...(lastActiveAt !== undefined ? { lastActiveAt } : {}),
      ...(hasAvatar !== undefined ? { hasAvatar } : {}),
      sessions,
    });
  }

  return entries;
}

/** Parses `/api/sessions` or `session.list` payloads, pinning `Bot Chat` first then sorting by `updatedAt` descending. */
export function parseSessionsList(
  raw: unknown,
  connectionId: string,
  profile: string,
): BotSessionSummary[] {
  const envelope = RawSessionsEnvelopeSchema.safeParse(raw);
  if (!envelope.success) {
    throw new HermesProtocolError("Invalid sessions list payload");
  }
  const rows = Array.isArray(envelope.data)
    ? envelope.data
    : "data" in envelope.data
      ? envelope.data.data
      : envelope.data.sessions;

  const summaries: BotSessionSummary[] = [];
  for (const item of rows) {
    const parsedRow = RawSessionRowSchema.safeParse(item);
    if (!parsedRow.success) {
      throw new HermesProtocolError("Invalid session row in sessions list payload");
    }
    const row = parsedRow.data;
    const sessionId =
      nonEmpty(row.session_id) ?? nonEmpty(row.id) ?? nonEmpty(row.resolved_id);
    if (!sessionId) {
      throw new HermesProtocolError("Session row is missing an identifier");
    }
    const rawTitle = typeof row.title === "string" ? row.title : "";
    const rootTitle = typeof row.root_title === "string" ? row.root_title : "";
    const title = rawTitle || rootTitle;
    const isCanonicalBotChat =
      rawTitle.trim() === BOT_CHAT_TITLE || rootTitle.trim() === BOT_CHAT_TITLE;
    const updatedAt = toIsoTimestamp(
      row.updated_at ??
        row.updatedAt ??
        row.last_active_at ??
        row.last_active ??
        row.started_at ??
        row.created_at,
      EPOCH_ISO,
    );
    const isRunning = Boolean(row.running ?? row.is_running ?? row.is_active ?? false);
    const unreadCount =
      row.unread_count !== undefined && row.unread_count !== null
        ? toNonNegativeInt(row.unread_count)
        : row.unreadCount !== undefined && row.unreadCount !== null
          ? toNonNegativeInt(row.unreadCount)
          : row.unread === true
            ? 1
            : 0;

    const preview = formatPreview(row.preview);
    const messageCount =
      typeof row.message_count === "number" &&
      Number.isFinite(row.message_count) &&
      row.message_count >= 0
        ? toNonNegativeInt(row.message_count)
        : undefined;

    summaries.push({
      connectionId,
      profile,
      sessionId,
      title,
      isCanonicalBotChat,
      updatedAt,
      isRunning,
      unreadCount,
      ...(preview !== undefined ? { preview } : {}),
      ...(messageCount !== undefined ? { messageCount } : {}),
    });
  }

  return summaries.sort((a, b) => {
    if (a.isCanonicalBotChat !== b.isCanonicalBotChat) {
      return a.isCanonicalBotChat ? -1 : 1;
    }
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });
}

/** Parses a `session.create` RPC payload into a newly created `BotSessionSummary`. */
export function parseSessionCreateResult(
  raw: unknown,
  connectionId: string,
  profile: string,
  fallbackTitle?: string,
): BotSessionSummary {
  const parsed = RawSessionCreateResultSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HermesProtocolError("Invalid session.create payload");
  }
  const data = parsed.data;
  const sessionId = nonEmpty(data.stored_session_id) ?? nonEmpty(data.session_id);
  if (!sessionId) {
    throw new HermesProtocolError("session.create payload is missing session_id");
  }
  const title =
    nonEmpty(data.title) ??
    nonEmpty(data.info?.title) ??
    nonEmpty(fallbackTitle) ??
    "New chat";
  const updatedAt = toIsoTimestamp(
    data.info?.last_active_at ?? data.info?.started_at,
    new Date().toISOString(),
  );
  const rawMessageCount = data.message_count ?? data.info?.message_count;
  const messageCount =
    typeof rawMessageCount === "number" &&
    Number.isFinite(rawMessageCount) &&
    rawMessageCount >= 0
      ? toNonNegativeInt(rawMessageCount)
      : 0;

  return {
    connectionId,
    profile,
    sessionId,
    title,
    isCanonicalBotChat: false,
    updatedAt,
    isRunning: Boolean(data.info?.running ?? false),
    unreadCount: 0,
    messageCount,
  };
}

/** Parses a `session.resume` / `session.activate` snapshot into transcript messages, running status, and pending prompts. */
export function parseSessionResumeSnapshot(
  raw: unknown,
  connectionId: string,
  profile: string,
): {
  sessionId: string;
  revision: number;
  messages: ChatMessage[];
  isRunning: boolean;
  pendingPrompts: HermesPromptNeedsYou[];
} {
  const parsed = RawSessionSnapshotSchema.safeParse(raw);
  if (!parsed.success) {
    throw new HermesProtocolError("Invalid session.resume snapshot payload");
  }
  const snapshot = parsed.data;
  const sessionId = nonEmpty(snapshot.session_id) ?? nonEmpty(snapshot.stored_session_id);
  if (!sessionId) {
    throw new HermesProtocolError("session.resume snapshot is missing session_id");
  }

  const snapshotFallbackTs = toIsoTimestamp(
    snapshot.info?.last_active_at ?? snapshot.info?.started_at,
    new Date().toISOString(),
  );
  const revision = toNonNegativeInt(snapshot.revision ?? snapshot.info?.revision ?? 0);
  const isRunning =
    typeof snapshot.running === "boolean"
      ? snapshot.running
      : typeof snapshot.info?.running === "boolean"
        ? snapshot.info.running
        : snapshot.status === "working" ||
          snapshot.status === "streaming" ||
          snapshot.status === "starting" ||
          snapshot.status === "waiting";

  const rawMessages = snapshot.display_messages ?? snapshot.messages ?? [];
  const messages: ChatMessage[] = [];
  for (let i = 0; i < rawMessages.length; i += 1) {
    const message = parseTranscriptMessage(rawMessages[i], i, snapshotFallbackTs);
    if (message) {
      messages.push(message);
    }
  }

  const promptMap = new Map<string, HermesPromptNeedsYou>();
  for (const item of snapshot.prompts ?? []) {
    const parsedPrompt = RawPendingPromptSchema.safeParse(item);
    if (!parsedPrompt.success || !parsedPrompt.data.kind) {
      continue;
    }
    addPromptIfMissing(promptMap, {
      raw: parsedPrompt.data,
      promptKind: parsedPrompt.data.kind,
      connectionId,
      profile,
      sessionId,
      fallbackTimestamp: snapshotFallbackTs,
    });
  }

  if (snapshot.pending_approval) {
    addPromptIfMissing(promptMap, {
      raw: snapshot.pending_approval,
      promptKind: "approval",
      connectionId,
      profile,
      sessionId,
      fallbackTimestamp: snapshotFallbackTs,
    });
  }

  if (snapshot.pending_clarify) {
    addPromptIfMissing(promptMap, {
      raw: snapshot.pending_clarify,
      promptKind: "clarify",
      connectionId,
      profile,
      sessionId,
      fallbackTimestamp: snapshotFallbackTs,
    });
  }

  for (const req of snapshot.open_requests ?? []) {
    if (req.method !== "approval" && req.method !== "clarify") {
      continue;
    }
    const parsedParams = RawPendingPromptSchema.safeParse(req.params ?? {});
    if (!parsedParams.success) {
      continue;
    }
    addPromptIfMissing(promptMap, {
      raw: parsedParams.data,
      promptKind: req.method,
      explicitId: String(req.id),
      connectionId,
      profile,
      sessionId,
      fallbackTimestamp: snapshotFallbackTs,
    });
  }

  return {
    sessionId,
    revision,
    messages,
    isRunning,
    pendingPrompts: [...promptMap.values()],
  };
}

function unwrapSessionFrame(raw: unknown): {
  eventType: string;
  sessionId: string | undefined;
  profile: string | undefined;
  payload: Record<string, unknown>;
  frameTimestamp: unknown;
  requestId?: string;
} | null {
  const rpcEnvelope = RawJsonRpcEventEnvelopeSchema.safeParse(raw);
  if (rpcEnvelope.success) {
    const params = rpcEnvelope.data.params;
    const payload = params.payload ?? {};
    const eventType = nonEmpty(params.type) ?? nonEmpty(params.event);
    if (!eventType) {
      return null;
    }
    return {
      eventType,
      sessionId:
        nonEmpty(params.session_id) ??
        nonEmpty(params.sessionId) ??
        nonEmpty(payload.session_id) ??
        nonEmpty(payload.sessionId),
      profile: nonEmpty(params.profile) ?? nonEmpty(payload.profile),
      payload,
      frameTimestamp: params.created_at ?? params.timestamp,
    };
  }

  const serverReq = RawJsonRpcServerRequestSchema.safeParse(raw);
  if (serverReq.success && serverReq.data.method !== "event") {
    const params = serverReq.data.params ?? {};
    return {
      eventType: serverReq.data.method,
      sessionId: nonEmpty(params.session_id) ?? nonEmpty(params.sessionId),
      profile: nonEmpty(params.profile),
      payload: params,
      frameTimestamp: params.created_at ?? params.timestamp,
      requestId: String(serverReq.data.id),
    };
  }

  const direct = RawDirectEventFrameSchema.safeParse(raw);
  if (direct.success) {
    const frame = direct.data;
    const payload = frame.payload ?? {};
    const eventType = nonEmpty(frame.type) ?? nonEmpty(frame.event);
    if (!eventType) {
      return null;
    }
    return {
      eventType,
      sessionId:
        nonEmpty(frame.session_id) ??
        nonEmpty(frame.sessionId) ??
        nonEmpty(payload.session_id) ??
        nonEmpty(payload.sessionId),
      profile: nonEmpty(frame.profile) ?? nonEmpty(payload.profile),
      payload,
      frameTimestamp: frame.created_at ?? frame.timestamp,
    };
  }

  return null;
}

/** Parses one WebSocket JSON-RPC notification or replay event frame into `SessionStreamEvent | null`. */
export function parseSessionStreamFrame(
  raw: unknown,
  connectionId: string,
  profile: string,
): SessionStreamEvent | null {
  const unwrapped = unwrapSessionFrame(raw);
  if (!unwrapped || !unwrapped.sessionId) {
    return null;
  }

  const { eventType, sessionId, payload, frameTimestamp, requestId } = unwrapped;
  const effectiveProfile = unwrapped.profile ?? profile;
  const createdAt = toIsoTimestamp(
    payload.created_at ?? payload.createdAt ?? payload.timestamp ?? frameTimestamp,
    new Date().toISOString(),
  );

  switch (eventType) {
    case "session.snapshot":
    case "snapshot": {
      const snapshotPayload =
        nonEmpty(payload.session_id) || nonEmpty(payload.stored_session_id)
          ? payload
          : { ...payload, session_id: sessionId };
      const snap = parseSessionResumeSnapshot(snapshotPayload, connectionId, effectiveProfile);
      return {
        kind: "snapshot",
        profile: effectiveProfile,
        sessionId: snap.sessionId,
        revision: snap.revision,
        isRunning: snap.isRunning,
        messages: snap.messages,
        pendingPrompts: snap.pendingPrompts,
      };
    }

    case "message.start":
    case "turn.started":
      return {
        kind: "status",
        profile: effectiveProfile,
        sessionId,
        isRunning: true,
      };

    case "message.delta":
    case "text_delta":
    case "assistant_delta": {
      const deltaRaw =
        typeof payload.text === "string"
          ? payload.text
          : typeof payload.delta === "string"
            ? payload.delta
            : null;
      // Hermes sends message.delta with text: null as a segment boundary, not display text.
      if (!deltaRaw) {
        return null;
      }
      const turnId = nonEmpty(payload.turn_id) ?? nonEmpty(payload.turnId);
      const messageId =
        nonEmpty(payload.message_id) ??
        nonEmpty(payload.messageId) ??
        (turnId
          ? typeof payload.segment === "number"
            ? `${turnId}:seg:${payload.segment}`
            : turnId
          : `stream:${sessionId}`);
      return {
        kind: "text_delta",
        profile: effectiveProfile,
        sessionId,
        messageId,
        delta: deltaRaw,
      };
    }

    case "message.interim": {
      if (payload.already_streamed === true) {
        return null;
      }
      const text = typeof payload.text === "string" ? payload.text : "";
      if (!text.trim()) {
        return null;
      }
      const turnId = nonEmpty(payload.turn_id) ?? nonEmpty(payload.turnId) ?? "interim";
      const segment = typeof payload.segment === "number" ? payload.segment : 0;
      return {
        kind: "message_append",
        profile: effectiveProfile,
        sessionId,
        message: {
          id: `${turnId}:interim:${segment}`,
          kind: "assistant",
          text,
          createdAt,
        },
      };
    }

    case "message.complete":
    case "turn.settled": {
      if (payload.status === "error") {
        const errMessage =
          nonEmpty(payload.error) ?? nonEmpty(payload.failure_reason) ?? "Turn failed";
        return {
          kind: "error",
          profile: effectiveProfile,
          sessionId,
          message: errMessage,
        };
      }
      return {
        kind: "status",
        profile: effectiveProfile,
        sessionId,
        isRunning: false,
      };
    }

    case "message.append":
    case "message_append": {
      const candidate = isRecord(payload.message) ? payload.message : payload;
      const message = parseTranscriptMessage(candidate, 0, createdAt);
      if (!message) {
        return null;
      }
      return {
        kind: "message_append",
        profile: effectiveProfile,
        sessionId,
        message,
      };
    }

    case "tool.start":
    case "tool.complete": {
      const toolName = nonEmpty(payload.name) ?? "tool";
      const toolId = nonEmpty(payload.tool_id) ?? nonEmpty(payload.toolId) ?? `${toolName}:${createdAt}`;
      const status =
        eventType === "tool.start"
          ? "running"
          : payload.is_error === true || payload.status === "error" || payload.status === "failed"
            ? "failed"
            : "completed";
      const summary =
        nonEmpty(payload.summary) ??
        nonEmpty(payload.context) ??
        nonEmpty(payload.preview) ??
        nonEmpty(payload.result_text) ??
        toolName;
      return {
        kind: "message_append",
        profile: effectiveProfile,
        sessionId,
        message: {
          id: toolId,
          kind: "tool",
          toolName,
          status,
          summary,
          createdAt,
        },
      };
    }

    case "approval.request":
    case "clarify.request":
    case "approval":
    case "clarify": {
      const promptKind =
        eventType === "clarify.request" || eventType === "clarify" ? "clarify" : "approval";
      const parsedPrompt = RawPendingPromptSchema.safeParse(payload);
      const rawPrompt = parsedPrompt.success ? parsedPrompt.data : {};
      const promptId =
        nonEmpty(rawPrompt.prompt_id) ?? nonEmpty(rawPrompt.request_id) ?? requestId;
      if (!promptId) {
        return null;
      }
      return {
        kind: "prompt_pending",
        profile: effectiveProfile,
        sessionId,
        prompt: parseHermesPromptItem({
          promptId,
          promptKind,
          connectionId,
          profile: effectiveProfile,
          sessionId,
          raw: rawPrompt,
          fallbackTimestamp: createdAt,
        }),
      };
    }

    case "approval.settled":
    case "clarify.settled":
    case "request.cancel": {
      const promptId =
        nonEmpty(payload.prompt_id) ??
        nonEmpty(payload.request_id) ??
        nonEmpty(payload.id);
      if (!promptId) {
        return null;
      }
      return {
        kind: "prompt_resolved",
        profile: effectiveProfile,
        sessionId,
        promptId,
      };
    }

    case "approval.cancelled": {
      const requestIds = stringList(payload.request_ids);
      const promptId = requestIds?.[0];
      if (!promptId) {
        return null;
      }
      return {
        kind: "prompt_resolved",
        profile: effectiveProfile,
        sessionId,
        promptId,
      };
    }

    case "session.info": {
      if (typeof payload.running !== "boolean") {
        return null;
      }
      return {
        kind: "status",
        profile: effectiveProfile,
        sessionId,
        isRunning: payload.running,
      };
    }

    case "session.reclaimed":
      return {
        kind: "status",
        profile: effectiveProfile,
        sessionId,
        isRunning: false,
      };

    case "error": {
      const message = nonEmpty(payload.message) ?? nonEmpty(payload.error) ?? "Hermes session error";
      return {
        kind: "error",
        profile: effectiveProfile,
        sessionId,
        message,
      };
    }

    default:
      return null;
  }
}

function parseGroupRoomRow(
  raw: unknown,
  connectionId: string,
  contextLabel: string,
): GroupRoomSummary | null {
  const parsedRoom = RawGroupRoomSchema.safeParse(raw);
  if (!parsedRoom.success) {
    throw new HermesProtocolError(`Invalid room row in ${contextLabel} payload`);
  }
  const room = parsedRoom.data;
  if (room.disbanded_at !== null && room.disbanded_at !== undefined) {
    return null;
  }
  const roomId = nonEmpty(room.room_id);
  if (!roomId) {
    throw new HermesProtocolError("Room row is missing room_id");
  }

  const memberSet = new Set<string>();
  for (const member of room.members ?? []) {
    if (typeof member === "string") {
      const clean = nonEmpty(member);
      if (clean) {
        memberSet.add(clean);
      }
      continue;
    }
    const resolved =
      nonEmpty(member.profile) ??
      nonEmpty(member.target?.profile) ??
      nonEmpty(member.member_id) ??
      nonEmpty(member.handle);
    if (resolved) {
      memberSet.add(resolved);
    }
  }

  const pendingActionsCount = Array.isArray(room.driver_status?.pending_actions)
    ? room.driver_status.pending_actions.filter((action) => {
        const parsedAction = RawPendingActionSchema.safeParse(action);
        return parsedAction.success && parsedAction.data.kind === "approval";
      }).length
    : 0;

  const activeDiscussionEventId =
    nonEmpty(room.active_discussion_event_id) ?? nonEmpty(room.activeDiscussionEventId);
  const topic = nonEmpty(room.topic) ?? nonEmpty(room.context?.purpose);

  return {
    connectionId,
    roomId,
    name: nonEmpty(room.name) ?? roomId,
    members: [...memberSet],
    isRunning: Boolean(
      room.driver_status?.working ?? room.working ?? room.is_running ?? room.running ?? false,
    ),
    unreadCount: toNonNegativeInt(room.unread_count ?? room.unreadCount ?? 0),
    waitingCount: toNonNegativeInt(
      room.waiting_count ?? room.waitingCount ?? pendingActionsCount,
    ),
    updatedAt: toIsoTimestamp(room.updated_at ?? room.created_at, EPOCH_ISO),
    ...(activeDiscussionEventId !== undefined ? { activeDiscussionEventId } : {}),
    ...(topic !== undefined ? { topic } : {}),
  };
}

/** Parses `groups.list` payloads into active `GroupRoomSummary[]` entries sorted by `updatedAt` descending. */
export function parseGroupsList(raw: unknown, connectionId: string): GroupRoomSummary[] {
  const envelope = RawGroupsEnvelopeSchema.safeParse(raw);
  if (!envelope.success) {
    throw new HermesProtocolError("Invalid groups.list payload");
  }
  const rows = Array.isArray(envelope.data) ? envelope.data : envelope.data.rooms;

  const groups: GroupRoomSummary[] = [];
  for (const item of rows) {
    const parsed = parseGroupRoomRow(item, connectionId, "groups.list");
    if (parsed) {
      groups.push(parsed);
    }
  }

  return groups.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

/** Parses a `groups.create` RPC payload into the newly created `GroupRoomSummary`. */
export function parseGroupCreateResult(raw: unknown, connectionId: string): GroupRoomSummary {
  const envelope = RawGroupCreateEnvelopeSchema.safeParse(raw);
  if (!envelope.success) {
    throw new HermesProtocolError("Invalid groups.create payload");
  }
  const roomRow = "room" in envelope.data ? envelope.data.room : envelope.data;
  const parsed = parseGroupRoomRow(roomRow, connectionId, "groups.create");
  if (!parsed) {
    throw new HermesProtocolError("groups.create returned a disbanded room");
  }
  return parsed;
}

function isFenceCloseLine(line: string, fenceChar: "`" | "~", minLen: number): boolean {
  let i = 0;
  let spaces = 0;
  while (i < line.length && (line[i] === " " || line[i] === "\t") && spaces < 3) {
    spaces += 1;
    i += 1;
  }
  let count = 0;
  while (i < line.length && line[i] === fenceChar) {
    count += 1;
    i += 1;
  }
  if (count < minLen) {
    return false;
  }
  while (i < line.length) {
    if (line[i] !== " " && line[i] !== "\t") {
      return false;
    }
    i += 1;
  }
  return true;
}

function tryConsumeLineStartFence(text: string, lineStart: number): number {
  let i = lineStart;
  let spaces = 0;
  while (i < text.length && (text[i] === " " || text[i] === "\t") && spaces < 3) {
    spaces += 1;
    i += 1;
  }
  if (i >= text.length) {
    return -1;
  }
  const ch = text[i];
  if (ch !== "`" && ch !== "~") {
    return -1;
  }
  let fenceLen = 0;
  while (i + fenceLen < text.length && text[i + fenceLen] === ch) {
    fenceLen += 1;
  }
  if (fenceLen < 3) {
    return -1;
  }
  const newlinePos = text.indexOf("\n", i + fenceLen);
  const lineEnd = newlinePos === -1 ? text.length : newlinePos;
  const info = text.slice(i + fenceLen, lineEnd);
  // CommonMark: backtick fence info strings cannot contain backticks (those are inline code spans).
  if (ch === "`" && info.includes("`")) {
    return -1;
  }
  if (newlinePos === -1) {
    return text.length;
  }
  let pos = newlinePos + 1;
  while (pos < text.length) {
    const nextNl = text.indexOf("\n", pos);
    const currentEnd = nextNl === -1 ? text.length : nextNl;
    const rawLine =
      currentEnd > pos && text[currentEnd - 1] === "\r"
        ? text.slice(pos, currentEnd - 1)
        : text.slice(pos, currentEnd);
    if (isFenceCloseLine(rawLine, ch, fenceLen)) {
      return nextNl === -1 ? text.length : nextNl + 1;
    }
    if (nextNl === -1) {
      return text.length;
    }
    pos = nextNl + 1;
  }
  return text.length;
}

function findClosingRun(
  text: string,
  from: number,
  ch: "`" | "~",
  openLen: number,
  allowLonger: boolean,
): { start: number; len: number } | null {
  let pos = from;
  while (pos < text.length) {
    if (text[pos] !== ch) {
      pos += 1;
      continue;
    }
    let runLen = 0;
    while (pos + runLen < text.length && text[pos + runLen] === ch) {
      runLen += 1;
    }
    if (allowLonger ? runLen >= openLen : runLen === openLen) {
      return { start: pos, len: runLen };
    }
    pos += runLen;
  }
  return null;
}

/** Strips fenced (triple backtick / tilde) and inline backtick code blocks before mention scanning. */
export function stripCodeBlocks(text: string): string {
  let result = "";
  let i = 0;

  while (i < text.length) {
    if (i === 0 || text[i - 1] === "\n") {
      const fenceEnd = tryConsumeLineStartFence(text, i);
      if (fenceEnd >= 0) {
        result += " ";
        i = fenceEnd;
        continue;
      }
    }

    const ch = text[i];
    if (ch === "`" || ch === "~") {
      let openLen = 0;
      while (i + openLen < text.length && text[i + openLen] === ch) {
        openLen += 1;
      }
      if (ch === "`" || openLen >= 3) {
        const closing = findClosingRun(text, i + openLen, ch, openLen, ch === "~");
        if (closing) {
          result += " ";
          i = closing.start + closing.len;
          continue;
        }
      }
      result += text.slice(i, i + openLen);
      i += openLen;
      continue;
    }

    result += ch;
    i += 1;
  }

  return result;
}

/** Returns true when `@user` appears as a whole-word mention outside code blocks and not inside an email. */
export function hasUserEscalationMention(text: string): boolean {
  return USER_ESCALATION_MENTION_RE.test(stripCodeBlocks(text));
}

function extractMentions(text: string): string[] {
  const stripped = stripCodeBlocks(text);
  const mentions: string[] = [];
  const seen = new Set<string>();
  for (const match of stripped.matchAll(MENTION_TOKEN_RE)) {
    const rawToken = match[1];
    const startIndex = match.index ?? 0;
    // Skip email addresses such as foo@example.com.
    if (startIndex > 0 && /[A-Za-z0-9_]/.test(stripped[startIndex - 1])) {
      continue;
    }
    const token = rawToken.replace(/[._:-]+$/, "");
    if (!token) {
      continue;
    }
    const lower = token.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      mentions.push(token);
    }
  }
  return mentions;
}

const STATUS_LABEL_BY_KIND: Readonly<Record<string, (payload: Record<string, unknown>, sender: string) => string>> = {
  "room.created": () => "Room created",
  "room.renamed": (p) => (nonEmpty(p.name) ? `Room renamed to ${String(p.name)}` : "Room renamed"),
  "room.context_set": () => "Room context updated",
  "room.members_changed": () => "Room members updated",
  "room.disbanded": () => "Room disbanded",
  "room.stop_requested": () => "Stop requested",
  "room.continued": () => "Discussion continued",
  "room.routed": (p) => (nonEmpty(p.member_id) ? `Routed to ${String(p.member_id)}` : "Discussion routed"),
  "room.assignment": (p) => (nonEmpty(p.member_id) ? `Assigned to ${String(p.member_id)}` : "Task assigned"),
  "room.activity": (p) =>
    nonEmpty(p.status) === "bounded"
      ? "Discussion paused at round limit"
      : nonEmpty(p.reason_code) ?? nonEmpty(p.status) ?? "Room activity",
  "member.unavailable": (_p, sender) => `${sender} unavailable`,
  "turn.failed": (p, sender) => nonEmpty(p.error) ?? `${sender} failed`,
  "turn.cancelled": (_p, sender) => `${sender} cancelled`,
  "turn.deferred": (p, sender) =>
    nonEmpty(p.reason) === "member_unavailable" ? `${sender} unavailable` : `${sender} deferred`,
  "turn.reassigned": (_p, sender) => `${sender} reassigned`,
  "authority.claimed": () => "Room authority claimed",
  "authority.lost": () => "Room authority lost",
  "approval.settled": () => "Approval resolved",
  "approval.resolved": () => "Approval resolved",
  "approval_resolved": () => "Approval resolved",
};

function resolveGroupStatusText(kind: string, payload: Record<string, unknown>, sender: string): string | null {
  if (kind === "turn.settled") {
    return payload.passed === true ? `${sender} passed` : null;
  }
  if (kind === "turn.started" || kind === "turn.tools") {
    return null;
  }
  if (kind === "status") {
    return nonEmpty(payload.text) ?? nonEmpty(payload.message) ?? "Status update";
  }
  const formatter = STATUS_LABEL_BY_KIND[kind];
  if (formatter) {
    return formatter(payload, sender);
  }
  return nonEmpty(payload.text) ?? nonEmpty(payload.message) ?? kind;
}

type ParsedRawGroupEvent = z.infer<typeof RawGroupEventSchema>;

interface GroupSettlements {
  readonly settledIds: Map<string, number>;
  readonly settledTasks: Map<string, number>;
  readonly latestStopSeq: number;
}

function collectMemberIdentifiers(
  actor: ParsedRawGroupEvent["actor"],
  payload: Record<string, unknown>,
): string[] {
  const actorMemberId =
    actor?.kind === "gateway" || actor?.kind === "system" ? undefined : nonEmpty(actor?.id);
  const candidates = [
    nonEmpty(payload.member_profile),
    nonEmpty(actor?.profile),
    nonEmpty(payload.member_id),
    actorMemberId,
  ];
  const keys: string[] = [];
  for (const candidate of candidates) {
    if (candidate && !keys.includes(candidate)) {
      keys.push(candidate);
    }
  }
  return keys;
}

function collectGroupSettlements(events: readonly ParsedRawGroupEvent[]): GroupSettlements {
  const settledIds = new Map<string, number>();
  const settledTasks = new Map<string, number>();
  let latestStopSeq = -1;

  for (const event of events) {
    const payload = event.payload ?? {};
    if (
      event.kind === "approval.settled" ||
      event.kind === "approval.resolved" ||
      event.kind === "approval_resolved"
    ) {
      const id =
        nonEmpty(payload.approval_id) ??
        nonEmpty(payload.request_id) ??
        nonEmpty(payload.prompt_id);
      if (id) {
        settledIds.set(id, Math.max(settledIds.get(id) ?? -1, event.seq));
      }
      continue;
    }

    if (
      event.kind === "turn.settled" ||
      event.kind === "turn.cancelled" ||
      event.kind === "turn.failed"
    ) {
      const taskId = nonEmpty(payload.task_id);
      if (taskId) {
        const memberKeys = collectMemberIdentifiers(event.actor, payload);
        if (memberKeys.length === 0) {
          memberKeys.push("");
        }
        for (const memberKey of memberKeys) {
          const key = `${memberKey}:${taskId}`;
          settledTasks.set(key, Math.max(settledTasks.get(key) ?? -1, event.seq));
        }
      }
      continue;
    }

    if (event.kind === "room.stop_requested") {
      latestStopSeq = Math.max(latestStopSeq, event.seq);
    }
  }

  return { settledIds, settledTasks, latestStopSeq };
}

function resolveGroupActorLabel(
  actor: ParsedRawGroupEvent["actor"],
  payload: Record<string, unknown>,
  fallback: string,
): string {
  return (
    nonEmpty(actor?.display_name) ??
    nonEmpty(actor?.profile) ??
    nonEmpty(payload.member_id) ??
    nonEmpty(actor?.id) ??
    fallback
  );
}

function isSystemOrGatewayId(value: string): boolean {
  const lower = value.toLowerCase();
  return lower === "gateway" || lower === "system";
}

function resolveApprovalMemberId(
  actor: ParsedRawGroupEvent["actor"],
  payload: Record<string, unknown>,
): string | undefined {
  const payloadMemberId = nonEmpty(payload.member_id);
  if (payloadMemberId && !isSystemOrGatewayId(payloadMemberId)) {
    return payloadMemberId;
  }
  if (actor?.kind === "gateway" || actor?.kind === "system") {
    return undefined;
  }
  const actorId = nonEmpty(actor?.id);
  if (actorId && !isSystemOrGatewayId(actorId)) {
    return actorId;
  }
  return undefined;
}

function buildGroupApproval(input: {
  connectionId: string;
  roomId: string;
  roomName: string;
  approvalId: string;
  memberId?: string;
  memberProfile: string;
  taskId: string;
  executionGeneration: number;
  commandOrDetail: string;
  createdAt: string;
}): GroupApprovalNeedsYou {
  return {
    id: `group-approval:${input.connectionId}:${input.roomId}:${input.approvalId}`,
    kind: "group_approval",
    connectionId: input.connectionId,
    roomId: input.roomId,
    roomName: input.roomName,
    approvalId: input.approvalId,
    ...(input.memberId ? { memberId: input.memberId } : {}),
    memberProfile: input.memberProfile,
    taskId: input.taskId,
    executionGeneration: input.executionGeneration,
    commandOrDetail: input.commandOrDetail,
    createdAt: input.createdAt,
  };
}

function parseGroupMessageEntry(
  event: ParsedRawGroupEvent,
  effectiveRoomId: string,
  entryId: string,
  createdAt: string,
): Extract<GroupLogEntry, { kind: "message" }> {
  const payload = event.payload ?? {};
  const actor = event.actor ?? undefined;
  const actorId = nonEmpty(actor?.id) ?? "";
  const isCron = actorId.startsWith("cron:") || actorId.startsWith("cron-notice:");
  const isHumanUser =
    !isCron &&
    (event.kind === "message.user" || (event.kind === "message" && actor?.kind === "user"));
  const senderRole: "user" | "bot" | "system" = isHumanUser
    ? "user"
    : isCron || actor?.kind === "system" || actor?.kind === "gateway"
      ? "system"
      : "bot";
  const sender = resolveGroupActorLabel(
    actor,
    payload,
    senderRole === "user" ? "user" : "bot",
  );
  const text =
    typeof payload.text === "string"
      ? payload.text
      : typeof payload.content === "string"
        ? payload.content
        : coerceContentText(payload.content ?? payload.text);
  const discussionEventId = nonEmpty(payload.discussion_event_id);

  return {
    id: entryId,
    roomId: effectiveRoomId,
    seq: event.seq,
    kind: "message",
    sender,
    senderRole,
    text,
    mentions: extractMentions(text),
    isUserEscalation: senderRole !== "user" && hasUserEscalationMention(text),
    ...(discussionEventId ? { discussionEventId } : {}),
    createdAt,
  };
}

function parseGroupApprovalEntry(
  event: ParsedRawGroupEvent,
  settlements: GroupSettlements,
  connectionId: string,
  effectiveRoomId: string,
  roomName: string,
  entryId: string,
  createdAt: string,
): {
  entry: Extract<GroupLogEntry, { kind: "approval_request" }>;
  approval: GroupApprovalNeedsYou | null;
} {
  const payload = event.payload ?? {};
  const actor = event.actor ?? undefined;
  const approvalId =
    nonEmpty(payload.approval_id) ??
    nonEmpty(payload.request_id) ??
    nonEmpty(payload.prompt_id) ??
    entryId;
  const memberId = resolveApprovalMemberId(actor, payload);
  const memberProfile =
    nonEmpty(payload.member_profile) ??
    nonEmpty(actor?.profile) ??
    nonEmpty(payload.member_id) ??
    nonEmpty(actor?.id) ??
    "bot";
  const taskId = nonEmpty(payload.task_id) ?? nonEmpty(payload.taskId) ?? `task:${event.seq}`;
  const executionGeneration =
    typeof payload.execution_generation === "number" &&
    Number.isInteger(payload.execution_generation)
      ? payload.execution_generation
      : typeof payload.executionGeneration === "number" &&
          Number.isInteger(payload.executionGeneration)
        ? payload.executionGeneration
        : 1;
  const commandOrDetail =
    nonEmpty(payload.command_or_detail) ??
    nonEmpty(payload.commandOrDetail) ??
    formatApprovalSummary(payload.command, payload.description ?? payload.detail ?? payload.text);

  const settledAtSeq = settlements.settledIds.get(approvalId) ?? -1;
  const approvalMemberKeys = collectMemberIdentifiers(actor, payload);
  if (approvalMemberKeys.length === 0) {
    approvalMemberKeys.push(memberProfile);
  }
  const taskSettledAtSeq = approvalMemberKeys.reduce(
    (maxSeq, key) => Math.max(maxSeq, settlements.settledTasks.get(`${key}:${taskId}`) ?? -1),
    -1,
  );
  const resolved =
    payload.resolved === true ||
    settledAtSeq > event.seq ||
    taskSettledAtSeq > event.seq ||
    event.seq < settlements.latestStopSeq;

  const entry: Extract<GroupLogEntry, { kind: "approval_request" }> = {
    id: entryId,
    roomId: effectiveRoomId,
    seq: event.seq,
    kind: "approval_request",
    approvalId,
    ...(memberId ? { memberId } : {}),
    memberProfile,
    taskId,
    executionGeneration,
    commandOrDetail,
    resolved,
    createdAt,
  };

  const approval = resolved
    ? null
    : buildGroupApproval({
        connectionId,
        roomId: effectiveRoomId,
        roomName,
        approvalId,
        ...(memberId ? { memberId } : {}),
        memberProfile,
        taskId,
        executionGeneration,
        commandOrDetail,
        createdAt,
      });

  return { entry, approval };
}

function appendPendingActionApprovals(
  rawPendingActions: readonly unknown[],
  approvalMap: Map<string, GroupApprovalNeedsYou>,
  connectionId: string,
  roomId: string,
  roomName: string,
): void {
  for (const rawAction of rawPendingActions) {
    const parsedAction = RawPendingActionSchema.safeParse(rawAction);
    if (!parsedAction.success || parsedAction.data.kind !== "approval") {
      continue;
    }
    const action = parsedAction.data;
    const approvalId =
      nonEmpty(action.request_id) ??
      nonEmpty(action.approval?.request_id) ??
      nonEmpty(action.approval?.prompt_id);
    const taskId = nonEmpty(action.task_id);
    const rawMemberId = nonEmpty(action.member_id);
    const memberId =
      rawMemberId && !isSystemOrGatewayId(rawMemberId) ? rawMemberId : undefined;
    const memberProfile = nonEmpty(action.member_profile) ?? memberId;
    if (!approvalId || !taskId || !memberProfile || approvalMap.has(approvalId)) {
      continue;
    }
    approvalMap.set(
      approvalId,
      buildGroupApproval({
        connectionId,
        roomId,
        roomName,
        approvalId,
        ...(memberId ? { memberId } : {}),
        memberProfile,
        taskId,
        executionGeneration: action.execution_generation ?? 1,
        commandOrDetail: formatApprovalSummary(
          action.approval?.command,
          action.approval?.description,
        ),
        createdAt: new Date().toISOString(),
      }),
    );
  }
}

function findActiveGroupEscalation(
  entries: readonly GroupLogEntry[],
  latestUserSeq: number,
  connectionId: string,
  roomName: string,
): GroupEscalationNeedsYou | null {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (
      entry.kind === "message" &&
      entry.senderRole !== "user" &&
      entry.seq > latestUserSeq &&
      hasUserEscalationMention(entry.text)
    ) {
      const trimmed = entry.text.trim();
      const summary =
        trimmed.length > MAX_ESCALATION_SUMMARY_CHARS
          ? `${trimmed.slice(0, MAX_ESCALATION_SUMMARY_CHARS - 1)}…`
          : trimmed;
      return {
        id: `escalation:${connectionId}:${entry.roomId}:${entry.seq}`,
        kind: "group_escalation",
        connectionId,
        roomId: entry.roomId,
        roomName,
        seq: entry.seq,
        sender: entry.sender,
        summary,
        createdAt: entry.createdAt,
      };
    }
  }
  return null;
}

/** Parses `groups.log` (with optional `pending_actions`), resolving pending approvals and active `@user` escalations. */
export function parseGroupLog(
  raw: unknown,
  connectionId: string,
  roomId: string,
  roomName: string,
): {
  entries: GroupLogEntry[];
  approvals: GroupApprovalNeedsYou[];
  escalation: GroupEscalationNeedsYou | null;
} {
  const envelope = RawGroupLogEnvelopeSchema.safeParse(raw);
  if (!envelope.success) {
    throw new HermesProtocolError("Invalid groups.log payload");
  }

  const rawEvents = Array.isArray(envelope.data)
    ? envelope.data
    : "events" in envelope.data
      ? envelope.data.events
      : envelope.data.log;

  const rawPendingActions = Array.isArray(envelope.data)
    ? []
    : (envelope.data.pending_actions ??
        ("driver_status" in envelope.data ? envelope.data.driver_status?.pending_actions : undefined) ??
        []);

  const parsedEvents: ParsedRawGroupEvent[] = [];
  for (const item of rawEvents) {
    const parsedEvent = RawGroupEventSchema.safeParse(item);
    if (!parsedEvent.success) {
      throw new HermesProtocolError("Invalid event row in groups.log payload");
    }
    parsedEvents.push(parsedEvent.data);
  }
  parsedEvents.sort((a, b) => a.seq - b.seq);

  const settlements = collectGroupSettlements(parsedEvents);
  const entries: GroupLogEntry[] = [];
  const approvalMap = new Map<string, GroupApprovalNeedsYou>();
  let latestUserSeq = -1;

  for (const event of parsedEvents) {
    const effectiveRoomId = nonEmpty(event.room_id) ?? roomId;
    const payload = event.payload ?? {};
    const actor = event.actor ?? undefined;
    const entryId = nonEmpty(event.event_id) ?? `${effectiveRoomId}:${event.seq}`;
    const createdAt = toIsoTimestamp(event.created_at ?? event.timestamp, EPOCH_ISO);

    if (event.kind === "message.user" || event.kind === "message.member" || event.kind === "message") {
      const entry = parseGroupMessageEntry(event, effectiveRoomId, entryId, createdAt);
      if (entry.senderRole === "user") {
        latestUserSeq = Math.max(latestUserSeq, entry.seq);
      }
      entries.push(entry);
      continue;
    }

    if (
      event.kind === "approval.request" ||
      event.kind === "approval_request" ||
      event.kind === "room.approval_request" ||
      event.kind === "request.opened"
    ) {
      const { entry, approval } = parseGroupApprovalEntry(
        event,
        settlements,
        connectionId,
        effectiveRoomId,
        roomName,
        entryId,
        createdAt,
      );
      entries.push(entry);
      if (approval) {
        approvalMap.set(approval.approvalId, approval);
      }
      continue;
    }

    const sender = resolveGroupActorLabel(actor, payload, "system");
    const statusText = resolveGroupStatusText(event.kind, payload, sender);
    if (statusText !== null) {
      const discussionEventId = nonEmpty(payload.discussion_event_id);
      entries.push({
        id: entryId,
        roomId: effectiveRoomId,
        seq: event.seq,
        kind: "status",
        sender,
        text: statusText,
        ...(discussionEventId ? { discussionEventId } : {}),
        createdAt,
      });
    }
  }

  appendPendingActionApprovals(rawPendingActions, approvalMap, connectionId, roomId, roomName);

  return {
    entries,
    approvals: [...approvalMap.values()],
    escalation: findActiveGroupEscalation(entries, latestUserSeq, connectionId, roomName),
  };
}
