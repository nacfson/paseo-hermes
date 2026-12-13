import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const ConnectionStatusSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("disconnected") }),
  z.object({ kind: z.literal("connecting"), attempt: z.number().int().nonnegative() }),
  z.object({ kind: z.literal("connected"), connectedAt: z.string() }),
  z.object({ kind: z.literal("error"), message: z.string(), retryAt: z.string().nullable() }),
]);

export const BotSessionSummarySchema = z.object({
  connectionId: z.string(),
  profile: z.string(),
  sessionId: z.string(),
  title: z.string(),
  isCanonicalBotChat: z.boolean(),
  updatedAt: z.string(),
  isRunning: z.boolean(),
  unreadCount: z.number().int().nonnegative(),
  preview: z.string().nullable().optional(),
  messageCount: z.number().int().nonnegative().optional(),
});

export const BotEntrySchema = z.object({
  connectionId: z.string(),
  profile: z.string(),
  title: z.string(),
  served: z.boolean(),
  canonicalSessionId: z.string().nullable(),
  isRunning: z.boolean(),
  unreadCount: z.number().int().nonnegative(),
  waitingCount: z.number().int().nonnegative(),
  description: z.string().nullable().optional(),
  preview: z.string().nullable().optional(),
  lastActiveAt: z.string().nullable().optional(),
  hasAvatar: z.boolean().optional(),
  avatarDataUrl: z.string().nullable().optional(),
  sessions: z.array(BotSessionSummarySchema),
});

export const GroupRoomSummarySchema = z.object({
  connectionId: z.string(),
  roomId: z.string(),
  name: z.string(),
  members: z.array(z.string()),
  isRunning: z.boolean(),
  unreadCount: z.number().int().nonnegative(),
  waitingCount: z.number().int().nonnegative(),
  updatedAt: z.string(),
  activeDiscussionEventId: z.string().nullable().optional(),
  topic: z.string().nullable().optional(),
  preview: z.string().nullable().optional(),
});

export const ChatMessageSchema = z.discriminatedUnion("kind", [
  z.object({
    id: z.string(),
    kind: z.literal("user"),
    text: z.string(),
    createdAt: z.string(),
    senderLabel: z.string().optional(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("assistant"),
    text: z.string(),
    createdAt: z.string(),
    streaming: z.boolean().optional(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("handoff"),
    fromBot: z.string(),
    text: z.string(),
    createdAt: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("relay_sync"),
    text: z.string(),
    agentId: z.string().optional(),
    createdAt: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("system"),
    text: z.string(),
    createdAt: z.string(),
  }),
  z.object({
    id: z.string(),
    kind: z.literal("tool"),
    toolName: z.string(),
    status: z.enum(["running", "completed", "failed"]),
    summary: z.string(),
    createdAt: z.string(),
  }),
]);

export const GroupLogEntrySchema = z.discriminatedUnion("kind", [
  z.object({
    id: z.string(),
    roomId: z.string(),
    seq: z.number().int().nonnegative(),
    kind: z.literal("message"),
    sender: z.string(),
    senderRole: z.enum(["user", "bot", "system"]),
    text: z.string(),
    mentions: z.array(z.string()),
    isUserEscalation: z.boolean(),
    discussionEventId: z.string().optional(),
    createdAt: z.string(),
  }),
  z.object({
    id: z.string(),
    roomId: z.string(),
    seq: z.number().int().nonnegative(),
    kind: z.literal("approval_request"),
    approvalId: z.string(),
    memberId: z.string().min(1).optional(),
    memberProfile: z.string(),
    taskId: z.string(),
    executionGeneration: z.number().int(),
    commandOrDetail: z.string(),
    resolved: z.boolean().optional(),
    createdAt: z.string(),
  }),
  z.object({
    id: z.string(),
    roomId: z.string(),
    seq: z.number().int().nonnegative(),
    kind: z.literal("status"),
    sender: z.string(),
    text: z.string(),
    discussionEventId: z.string().optional(),
    createdAt: z.string(),
  }),
]);

export const WorkerLinkSchema = z.object({
  agentId: z.string(),
  workspaceId: z.string(),
  botProfile: z.string(),
  linkSource: z.enum(["label", "default_fallback"]),
  title: z.string().nullable(),
  branch: z.string().nullable(),
  model: z.string().nullable(),
  status: z.enum(["initializing", "idle", "running", "error", "closed"]),
  diffStat: z
    .object({
      additions: z.number().int().nonnegative(),
      deletions: z.number().int().nonnegative(),
    })
    .nullable(),
  pendingCount: z.number().int().nonnegative(),
});

export const PaseoPermissionActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  behavior: z.enum(["allow", "deny"]),
});

export const PaseoPlanActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  behavior: z.enum(["allow", "deny"]),
  intent: z.enum(["implement", "implement_resume", "dismiss"]).optional(),
});

export const PaseoQuestionOptionSchema = z.object({
  label: z.string(),
  description: z.string().optional(),
});

export const PaseoQuestionSchema = z.object({
  question: z.string(),
  options: z.array(PaseoQuestionOptionSchema),
  multiSelect: z.boolean(),
});

export const PaseoPermissionNeedsYouSchema = z.object({
  id: z.string(),
  kind: z.literal("paseo_permission"),
  agentId: z.string(),
  workspaceId: z.string(),
  requestId: z.string(),
  botProfile: z.string(),
  title: z.string(),
  commandOrDetail: z.string(),
  actions: z.array(PaseoPermissionActionSchema),
  createdAt: z.string(),
});

export const PaseoQuestionNeedsYouSchema = z.object({
  id: z.string(),
  kind: z.literal("paseo_question"),
  agentId: z.string(),
  workspaceId: z.string(),
  requestId: z.string(),
  botProfile: z.string(),
  title: z.string(),
  questions: z.array(PaseoQuestionSchema),
  createdAt: z.string(),
});

export const PaseoPlanNeedsYouSchema = z.object({
  id: z.string(),
  kind: z.literal("paseo_plan"),
  agentId: z.string(),
  workspaceId: z.string(),
  requestId: z.string(),
  botProfile: z.string(),
  title: z.string(),
  planMarkdown: z.string(),
  actions: z.array(PaseoPlanActionSchema),
  createdAt: z.string(),
});

export const HermesPromptNeedsYouSchema = z.object({
  id: z.string(),
  kind: z.literal("hermes_prompt"),
  connectionId: z.string(),
  profile: z.string(),
  sessionId: z.string(),
  promptId: z.string(),
  promptKind: z.enum(["approval", "clarify"]),
  summary: z.string(),
  choices: z.array(z.string()).optional(),
  createdAt: z.string(),
});

export const GroupApprovalNeedsYouSchema = z.object({
  id: z.string(),
  kind: z.literal("group_approval"),
  connectionId: z.string(),
  roomId: z.string(),
  roomName: z.string(),
  approvalId: z.string(),
  memberId: z.string().min(1).optional(),
  memberProfile: z.string(),
  taskId: z.string(),
  executionGeneration: z.number().int(),
  commandOrDetail: z.string(),
  createdAt: z.string(),
});

export const GroupEscalationNeedsYouSchema = z.object({
  id: z.string(),
  kind: z.literal("group_escalation"),
  connectionId: z.string(),
  roomId: z.string(),
  roomName: z.string(),
  seq: z.number().int().nonnegative(),
  sender: z.string(),
  summary: z.string(),
  createdAt: z.string(),
});

export const NeedsYouItemSchema = z.discriminatedUnion("kind", [
  PaseoPermissionNeedsYouSchema,
  PaseoQuestionNeedsYouSchema,
  PaseoPlanNeedsYouSchema,
  HermesPromptNeedsYouSchema,
  GroupApprovalNeedsYouSchema,
  GroupEscalationNeedsYouSchema,
]);

export const RelaySnapshotSchema = z.object({
  connection: ConnectionStatusSchema,
  bots: z.array(BotEntrySchema),
  groups: z.array(GroupRoomSummarySchema),
  workers: z.array(WorkerLinkSchema),
  needsYou: z.array(NeedsYouItemSchema),
});

export const SessionStreamEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("snapshot"),
    profile: z.string(),
    sessionId: z.string(),
    revision: z.number().int().nonnegative(),
    isRunning: z.boolean(),
    messages: z.array(ChatMessageSchema),
    pendingPrompts: z.array(HermesPromptNeedsYouSchema),
  }),
  z.object({
    kind: z.literal("message_append"),
    profile: z.string(),
    sessionId: z.string(),
    message: ChatMessageSchema,
  }),
  z.object({
    kind: z.literal("text_delta"),
    profile: z.string(),
    sessionId: z.string(),
    messageId: z.string(),
    delta: z.string(),
  }),
  z.object({
    kind: z.literal("status"),
    profile: z.string(),
    sessionId: z.string(),
    isRunning: z.boolean(),
  }),
  z.object({
    kind: z.literal("prompt_pending"),
    profile: z.string(),
    sessionId: z.string(),
    prompt: HermesPromptNeedsYouSchema,
  }),
  z.object({
    kind: z.literal("prompt_resolved"),
    profile: z.string(),
    sessionId: z.string(),
    promptId: z.string(),
  }),
  z.object({
    kind: z.literal("error"),
    profile: z.string(),
    sessionId: z.string(),
    message: z.string(),
  }),
]);

export const GroupStreamEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("snapshot"),
    roomId: z.string(),
    room: GroupRoomSummarySchema.nullable(),
    entries: z.array(GroupLogEntrySchema),
    approvals: z.array(GroupApprovalNeedsYouSchema),
    escalation: GroupEscalationNeedsYouSchema.nullable(),
  }),
  z.object({
    kind: z.literal("entries_append"),
    roomId: z.string(),
    room: GroupRoomSummarySchema.nullable(),
    entries: z.array(GroupLogEntrySchema),
    approvals: z.array(GroupApprovalNeedsYouSchema),
    escalation: GroupEscalationNeedsYouSchema.nullable(),
  }),
  z.object({
    kind: z.literal("error"),
    roomId: z.string(),
    message: z.string(),
  }),
]);

export const PluginSettingsSchema = z.object({
  transportMode: z.enum(["ssh", "local"]).default("ssh"),
  sshHost: z.string().trim().min(1).default("zotDebian"),
  sshCommand: z.string().trim().default(""),
  hermesCommand: z.string().trim().default(""),
  defaultOwnerBot: z.string().trim().min(1).default("poteto"),
  botLabelKey: z.string().trim().min(1).default("hermes-bot"),
  syncAllowOnce: z.boolean().default(true),
});

export const DEFAULT_SETTINGS: z.infer<typeof PluginSettingsSchema> = {
  transportMode: "ssh",
  sshHost: "zotDebian",
  sshCommand: "",
  hermesCommand: "",
  defaultOwnerBot: "poteto",
  botLabelKey: "hermes-bot",
  syncAllowOnce: true,
};

export const RELAY_SETTINGS = defineSettings({
  id: "relay",
  scope: "host",
  version: 1,
  schema: PluginSettingsSchema,
});

export const QuestionAnswerItemSchema = z.object({
  selectedOptions: z.array(z.string()),
  customText: z.string().optional(),
});

export const RPC_GET_SNAPSHOT = defineRpc({
  name: "relay.get_snapshot",
  input: z.object({}),
  output: RelaySnapshotSchema,
});

export const RPC_SEND_BOT_MESSAGE = defineRpc({
  name: "relay.send_bot_message",
  input: z.object({
    profile: z.string().min(1),
    sessionId: z.string().min(1),
    text: z.string().min(1),
    submissionId: z.string().min(1).optional(),
  }),
  output: z.object({
    ok: z.literal(true),
    submissionId: z.string(),
  }),
});

export const RPC_CREATE_BOT_SESSION = defineRpc({
  name: "relay.create_bot_session",
  input: z.object({
    profile: z.string().trim().min(1),
    title: z.string().trim().max(120).optional(),
  }),
  output: z.object({
    session: BotSessionSummarySchema,
  }),
});

export const RPC_CREATE_GROUP = defineRpc({
  name: "relay.create_group",
  input: z.object({
    name: z.string().trim().min(1).max(120),
    members: z.array(z.string().trim().min(1)).min(2).max(6),
  }),
  output: z.object({
    room: GroupRoomSummarySchema,
  }),
});

export const RPC_SEND_GROUP_MESSAGE = defineRpc({
  name: "relay.send_group_message",
  input: z.object({
    roomId: z.string().min(1),
    text: z.string().min(1),
    eventId: z.string().min(1).optional(),
  }),
  output: z.object({
    ok: z.literal(true),
    eventId: z.string(),
  }),
});

export const RPC_GROUP_CONTROL = defineRpc({
  name: "relay.group_control",
  input: z.discriminatedUnion("action", [
    z.object({
      action: z.literal("stop"),
      roomId: z.string().min(1),
      cancelId: z.string().min(1).optional(),
    }),
    z.object({
      action: z.literal("continue"),
      roomId: z.string().min(1),
      discussionEventId: z.string().min(1).optional(),
    }),
  ]),
  output: z.object({
    ok: z.literal(true),
  }),
});

export const RPC_RESOLVE_PASEO_PERMISSION = defineRpc({
  name: "relay.resolve_paseo_permission",
  input: z.object({
    agentId: z.string().min(1),
    requestId: z.string().min(1),
    behavior: z.enum(["allow", "deny"]),
    selectedActionId: z.string().min(1).optional(),
    message: z.string().optional(),
  }),
  output: z.object({
    ok: z.literal(true),
    synced: z.boolean(),
  }),
});

export const RPC_ANSWER_PASEO_QUESTION = defineRpc({
  name: "relay.answer_paseo_question",
  input: z.object({
    agentId: z.string().min(1),
    requestId: z.string().min(1),
    answers: z.array(QuestionAnswerItemSchema).min(1),
  }),
  output: z.object({
    ok: z.literal(true),
    synced: z.boolean(),
  }),
});

export const RPC_RESOLVE_HERMES_PROMPT = defineRpc({
  name: "relay.resolve_hermes_prompt",
  input: z.discriminatedUnion("promptKind", [
    z.object({
      promptKind: z.literal("approval"),
      profile: z.string().min(1),
      sessionId: z.string().min(1),
      promptId: z.string().min(1),
      choice: z.string().min(1),
    }),
    z.object({
      promptKind: z.literal("clarify"),
      profile: z.string().min(1),
      sessionId: z.string().min(1),
      promptId: z.string().min(1),
      answer: z.string().min(1),
    }),
  ]),
  output: z.object({
    ok: z.literal(true),
  }),
});

export const RPC_RESOLVE_GROUP_APPROVAL = defineRpc({
  name: "relay.resolve_group_approval",
  input: z.object({
    roomId: z.string().min(1),
    memberId: z.string().min(1),
    taskId: z.string().min(1),
    executionGeneration: z.number().int(),
    requestId: z.string().min(1),
    choice: z.enum(["once", "session", "always", "deny"]),
  }),
  output: z.object({
    ok: z.literal(true),
  }),
});

export const RPC_DISMISS_ESCALATION = defineRpc({
  name: "relay.dismiss_escalation",
  input: z.object({
    roomId: z.string().min(1),
    seq: z.number().int().nonnegative(),
  }),
  output: z.object({
    ok: z.literal(true),
  }),
});

export const RPC_RECONNECT_HERMES = defineRpc({
  name: "relay.reconnect_hermes",
  input: z.object({}),
  output: z.object({
    status: ConnectionStatusSchema,
  }),
});

export const SUB_RELAY_STATE = defineSubscription({
  name: "relay.state",
  input: z.object({}),
  event: RelaySnapshotSchema,
});

export const SUB_BOT_SESSION = defineSubscription({
  name: "relay.bot_session",
  input: z.object({
    profile: z.string().min(1),
    sessionId: z.string().min(1),
  }),
  event: SessionStreamEventSchema,
});

export const SUB_GROUP_ROOM = defineSubscription({
  name: "relay.group_room",
  input: z.object({
    roomId: z.string().min(1),
  }),
  event: GroupStreamEventSchema,
});
