import type {
  AgentPermissionAction,
  AgentPermissionRequest,
  McpToolIdentity,
  ToolCallDetail,
} from "@getpaseo/protocol/agent-types";
import { z } from "zod";
import type { NeedsYouItem } from "../../shared/types.js";

export type PaseoNeedsYouItem = Extract<
  NeedsYouItem,
  { kind: "paseo_permission" | "paseo_question" | "paseo_plan" }
>;

type PaseoPermissionActionItem = Extract<
  NeedsYouItem,
  { kind: "paseo_permission" }
>["actions"][number];
type PaseoPlanActionItem = Extract<
  NeedsYouItem,
  { kind: "paseo_plan" }
>["actions"][number];
type PaseoQuestionItem = Extract<
  NeedsYouItem,
  { kind: "paseo_question" }
>["questions"][number];

const MAX_JSON_PREVIEW_CHARS = 1_000;

const RawQuestionOptionSchema = z.union([
  z.string().transform((label) => ({ label })),
  z.looseObject({
    label: z.string(),
    description: z.string().nullish(),
  }),
]);

const RawQuestionItemSchema = z.looseObject({
  question: z.string(),
  options: z.array(RawQuestionOptionSchema).nullish(),
  multiSelect: z.boolean().nullish(),
});

const RawQuestionsInputSchema = z.looseObject({
  questions: z.array(RawQuestionItemSchema),
});

const RawPlanFieldsSchema = z.looseObject({
  planMarkdown: z.string().optional(),
  plan: z.string().optional(),
  markdown: z.string().optional(),
  text: z.string().optional(),
  content: z.string().optional(),
});

const CommonInputSummarySchema = z.looseObject({
  command: z.string().optional(),
  filePath: z.string().optional(),
  file_path: z.string().optional(),
  path: z.string().optional(),
  url: z.string().optional(),
  query: z.string().optional(),
  modeId: z.string().optional(),
  mode: z.string().optional(),
  description: z.string().optional(),
  reason: z.string().optional(),
});

function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function formatMcpName(mcp: McpToolIdentity | undefined): string | undefined {
  if (!mcp) {
    return undefined;
  }
  const server = nonEmpty(mcp.server);
  const tool = nonEmpty(mcp.tool);
  if (server && tool) {
    return `${server}.${tool}`;
  }
  return tool ?? server;
}

function safeJsonPreview(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  try {
    const serialized = JSON.stringify(value);
    if (!serialized || serialized === "{}" || serialized === "[]") {
      return undefined;
    }
    if (serialized.length > MAX_JSON_PREVIEW_CHARS) {
      return `${serialized.slice(0, MAX_JSON_PREVIEW_CHARS - 3)}...`;
    }
    return serialized;
  } catch {
    return undefined;
  }
}

function extractInputSummary(input: unknown): string | undefined {
  const parsed = CommonInputSummarySchema.safeParse(input);
  if (parsed.success) {
    const fields = parsed.data;
    const direct =
      nonEmpty(fields.command) ??
      nonEmpty(fields.filePath) ??
      nonEmpty(fields.file_path) ??
      nonEmpty(fields.path) ??
      nonEmpty(fields.url) ??
      nonEmpty(fields.query) ??
      nonEmpty(fields.modeId) ??
      nonEmpty(fields.mode) ??
      nonEmpty(fields.description) ??
      nonEmpty(fields.reason);
    if (direct) {
      return direct;
    }
  }
  return safeJsonPreview(input);
}

function formatDetailTitle(detail: ToolCallDetail | undefined): string | undefined {
  if (!detail) {
    return undefined;
  }
  switch (detail.type) {
    case "shell":
      return "Shell";
    case "read":
      return "Read";
    case "edit":
      return "Edit";
    case "write":
      return "Write";
    case "search":
      return "Search";
    case "fetch":
      return "Fetch";
    case "worktree_setup":
      return "Worktree setup";
    case "sub_agent":
      return nonEmpty(detail.subAgentType) ?? "Task";
    case "plain_text":
      return nonEmpty(detail.label);
    case "plan":
      return "Plan";
    case "unknown":
      return undefined;
    default: {
      const _exhaustive: never = detail;
      return _exhaustive;
    }
  }
}

function extractTypedDetailSummary(detail: ToolCallDetail | undefined): string | undefined {
  if (!detail) {
    return undefined;
  }
  switch (detail.type) {
    case "shell":
      return nonEmpty(detail.command);
    case "read":
    case "edit":
    case "write":
      return nonEmpty(detail.filePath);
    case "search":
      return nonEmpty(detail.query);
    case "fetch":
      return nonEmpty(detail.url);
    case "worktree_setup":
      return nonEmpty(detail.branchName);
    case "sub_agent":
      return nonEmpty(detail.description) ?? nonEmpty(detail.subAgentType);
    case "plain_text":
      return nonEmpty(detail.text) ?? nonEmpty(detail.label);
    case "plan":
      return nonEmpty(detail.text);
    case "unknown":
      return undefined;
    default: {
      const _exhaustive: never = detail;
      return _exhaustive;
    }
  }
}

function normalizeQuestionItem(
  raw: z.infer<typeof RawQuestionItemSchema>,
): PaseoQuestionItem {
  const options = (raw.options ?? []).map((opt) => {
    const description = "description" in opt ? nonEmpty(opt.description) : undefined;
    return description !== undefined
      ? { label: opt.label, description }
      : { label: opt.label };
  });
  return {
    question: raw.question,
    options,
    multiSelect: raw.multiSelect ?? false,
  };
}

function extractQuestions(request: AgentPermissionRequest): PaseoQuestionItem[] {
  const listParsed = RawQuestionsInputSchema.safeParse(request.input);
  if (listParsed.success && listParsed.data.questions.length > 0) {
    return listParsed.data.questions.map(normalizeQuestionItem);
  }
  const singleParsed = RawQuestionItemSchema.safeParse(request.input);
  if (singleParsed.success) {
    return [normalizeQuestionItem(singleParsed.data)];
  }
  return [
    {
      question:
        nonEmpty(request.description) ??
        nonEmpty(request.title) ??
        nonEmpty(request.name) ??
        "Answer requested",
      options: [],
      multiSelect: false,
    },
  ];
}

function extractPlanText(raw: unknown): string | undefined {
  const parsed = RawPlanFieldsSchema.safeParse(raw);
  if (!parsed.success) {
    return undefined;
  }
  const fields = parsed.data;
  return (
    nonEmpty(fields.planMarkdown) ??
    nonEmpty(fields.plan) ??
    nonEmpty(fields.markdown) ??
    nonEmpty(fields.text) ??
    nonEmpty(fields.content)
  );
}

function extractPlanMarkdown(request: AgentPermissionRequest): string {
  if (request.detail?.type === "plan" || request.detail?.type === "plain_text") {
    const detailText = nonEmpty(request.detail.text);
    if (detailText) {
      return detailText;
    }
  }
  return (
    extractPlanText(request.input) ??
    extractPlanText(request.metadata) ??
    nonEmpty(request.description) ??
    ""
  );
}

function mapPermissionActions(
  actions: readonly AgentPermissionAction[] | undefined,
): PaseoPermissionActionItem[] {
  return (actions ?? []).map((action) => ({
    id: action.id,
    label: action.label,
    behavior: action.behavior,
  }));
}

function mapPlanActions(
  actions: readonly AgentPermissionAction[] | undefined,
): PaseoPlanActionItem[] {
  return (actions ?? []).map((action) =>
    action.intent !== undefined
      ? {
          id: action.id,
          label: action.label,
          behavior: action.behavior,
          intent: action.intent,
        }
      : {
          id: action.id,
          label: action.label,
          behavior: action.behavior,
        },
  );
}

/** Resolves the owning Hermes bot profile from worker labels or falls back to `defaultOwnerBot`. */
export function resolveWorkerOwner(
  labels: Readonly<Record<string, string>>,
  labelKey: string,
  defaultOwnerBot: string,
): { botProfile: string; linkSource: "label" | "default_fallback" } {
  const rawValue = Object.hasOwn(labels, labelKey) ? labels[labelKey] : undefined;
  const labeledOwner = nonEmpty(rawValue);
  if (labeledOwner) {
    return { botProfile: labeledOwner, linkSource: "label" };
  }
  return {
    botProfile: nonEmpty(defaultOwnerBot) ?? "poteto",
    linkSource: "default_fallback",
  };
}

/** Maps a Paseo `AgentPermissionRequest` into the corresponding `NeedsYouItem` variant. */
export function mapPaseoPermissionToNeedsYou(input: {
  agentId: string;
  workspaceId: string;
  botProfile: string;
  request: AgentPermissionRequest;
  createdAt: string;
}): PaseoNeedsYouItem {
  const { agentId, workspaceId, botProfile, request, createdAt } = input;
  const itemId = `paseo:${agentId}:${request.id}`;

  switch (request.kind) {
    case "question": {
      const questions = extractQuestions(request);
      const title =
        nonEmpty(request.title) ??
        nonEmpty(questions[0]?.question) ??
        nonEmpty(request.name) ??
        "Question";
      return {
        id: itemId,
        kind: "paseo_question",
        agentId,
        workspaceId,
        requestId: request.id,
        botProfile,
        title,
        questions,
        createdAt,
      };
    }

    case "plan":
      return {
        id: itemId,
        kind: "paseo_plan",
        agentId,
        workspaceId,
        requestId: request.id,
        botProfile,
        title: nonEmpty(request.title) ?? nonEmpty(request.name) ?? "Plan review",
        planMarkdown: extractPlanMarkdown(request),
        actions: mapPlanActions(request.actions),
        createdAt,
      };

    case "tool":
    case "mode":
    case "other": {
      const title =
        nonEmpty(request.title) ??
        formatDetailTitle(request.detail) ??
        formatMcpName(request.mcp) ??
        nonEmpty(request.name) ??
        "Permission required";
      const unknownDetailInput =
        request.detail?.type === "unknown"
          ? extractInputSummary(request.detail.input)
          : undefined;
      const commandOrDetail =
        extractTypedDetailSummary(request.detail) ??
        nonEmpty(request.description) ??
        extractInputSummary(request.input) ??
        unknownDetailInput ??
        formatMcpName(request.mcp) ??
        nonEmpty(request.name) ??
        request.kind;
      return {
        id: itemId,
        kind: "paseo_permission",
        agentId,
        workspaceId,
        requestId: request.id,
        botProfile,
        title,
        commandOrDetail,
        actions: mapPermissionActions(request.actions),
        createdAt,
      };
    }

    default: {
      const _exhaustive: never = request.kind;
      return _exhaustive;
    }
  }
}

/** Formats user answers to Paseo `ask_question` prompts into readable text. */
export function formatQuestionAnswers(
  questions: ReadonlyArray<{ question: string }>,
  answers: ReadonlyArray<{ selectedOptions: readonly string[]; customText?: string }>,
): string {
  const count = Math.max(questions.length, answers.length);
  if (count === 0) {
    return "(no answer)";
  }

  const lines: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const prompt = nonEmpty(questions[i]?.question) ?? `Question ${i + 1}`;
    const answer = answers[i];
    const selected = (answer?.selectedOptions ?? [])
      .map((option) => option.trim())
      .filter((option) => option.length > 0);
    const custom = nonEmpty(answer?.customText);
    const parts = custom ? [...selected, custom] : selected;
    const answerText = parts.length > 0 ? parts.join("; ") : "(no answer)";
    lines.push(count === 1 ? `${prompt}: ${answerText}` : `- ${prompt}: ${answerText}`);
  }
  return lines.join("\n");
}

/** Formats a `[Paseo Relay agent=<id>]` sync message for the owning Hermes bot's canonical chat. */
export function formatDecisionSyncMessage(input: {
  agentId: string;
  branch: string | null;
  title: string | null;
  decisionSummary: string;
}): string {
  const safeAgentId = input.agentId.replace(/[\]\r\n]/g, "").trim() || "unknown";
  const title = nonEmpty(input.title);
  const branch = nonEmpty(input.branch);
  const decisionSummary = nonEmpty(input.decisionSummary) ?? "Decision recorded";

  let context = "";
  if (title && branch) {
    context = `Worker "${title}" (branch: ${branch}): `;
  } else if (title) {
    context = `Worker "${title}": `;
  } else if (branch) {
    context = `Worker (branch: ${branch}): `;
  }

  return `[Paseo Relay agent=${safeAgentId}] ${context}${decisionSummary}`;
}
