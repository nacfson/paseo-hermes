import type { PaseoAgent, PaseoApi, PaseoWorkspace } from "@getpaseo/client";
import type {
  PluginHookAgent,
  PluginLifecycleRegistration,
} from "@getpaseo/plugin/server";
import type {
  AgentPermissionRequest,
  AgentPermissionResponse,
} from "@getpaseo/protocol/agent-types";
import type { ProjectPlacementPayload } from "@getpaseo/protocol/messages";
import { z } from "zod";
import type { RelayCoordinator } from "./coordinator.js";
import { formatQuestionAnswers } from "./worker-linking.js";

const DEFAULT_TURN_START_GRACE_MS = 2_500;
const MAX_HYDRATION_PAGES = 25;
const HYDRATION_PAGE_LIMIT = 200;

export interface PaseoRelayBridgeOptions {
  readonly server: Pick<PluginLifecycleRegistration, "addHook">;
  readonly coordinator: RelayCoordinator;
  readonly paseo?: PaseoApi;
  readonly turnStartGraceMs?: number;
}

export interface ResolvePermissionInput {
  readonly agentId: string;
  readonly requestId: string;
  readonly behavior: "allow" | "deny";
  readonly selectedActionId?: string;
  readonly message?: string;
}

export interface QuestionAnswerInputItem {
  readonly selectedOptions: readonly string[];
  readonly customText?: string;
}

export interface AnswerQuestionInput {
  readonly agentId: string;
  readonly requestId: string;
  readonly answers: ReadonlyArray<QuestionAnswerInputItem>;
}

interface StoredPendingRequest {
  readonly request: AgentPermissionRequest;
  readonly workspaceId: string;
}

interface ExtractedQuestion {
  readonly question: string;
  readonly header?: string;
}

interface TurnWaiter {
  readonly resolve: (started: boolean) => void;
}

type BridgeState =
  | { readonly kind: "idle" }
  | { readonly kind: "running"; readonly stop: () => void }
  | { readonly kind: "stopped" };

const PlainRecordSchema = z.record(z.string(), z.unknown());

const RawQuestionEntrySchema = z.looseObject({
  header: z.string().optional(),
  question: z.string(),
});

const RawQuestionsContainerSchema = z.looseObject({
  questions: z.array(RawQuestionEntrySchema),
});

const RawUpdatedInputAnswersSchema = z.looseObject({
  answers: z.record(z.string(), z.unknown()).optional(),
});

const NON_ALLOW_ONCE_RE =
  /(?:always|session|forever|remember|implement|(?:^|[^a-z0-9])all(?:$|[^a-z0-9]))/i;
const FORBIDDEN_RECORD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function paseoRequestKey(agentId: string, requestId: string): string {
  return `${agentId}\0${requestId}`;
}

function toDiffStat(
  diffStat: PaseoWorkspace["diffStat"] | undefined,
): { additions: number; deletions: number } | null {
  if (!diffStat) {
    return null;
  }
  return {
    additions: Math.max(0, Math.floor(diffStat.additions)),
    deletions: Math.max(0, Math.floor(diffStat.deletions)),
  };
}

function resolveBranch(
  workspace: PaseoWorkspace | undefined,
  project: ProjectPlacementPayload | null | undefined,
): string | null {
  return (
    nonEmpty(workspace?.gitRuntime?.currentBranch) ??
    nonEmpty(workspace?.branch) ??
    nonEmpty(project?.checkout.currentBranch) ??
    null
  );
}

function extractQuestionsForAnswer(request: AgentPermissionRequest | undefined): ExtractedQuestion[] {
  if (!request) {
    return [];
  }
  const multi = RawQuestionsContainerSchema.safeParse(request.input);
  if (multi.success && multi.data.questions.length > 0) {
    return multi.data.questions.map((item) => ({
      question: item.question,
      ...(nonEmpty(item.header) ? { header: nonEmpty(item.header) } : {}),
    }));
  }
  const single = RawQuestionEntrySchema.safeParse(request.input);
  if (single.success) {
    return [
      {
        question: single.data.question,
        ...(nonEmpty(single.data.header) ? { header: nonEmpty(single.data.header) } : {}),
      },
    ];
  }
  const fallbackPrompt =
    nonEmpty(request.description) ?? nonEmpty(request.title) ?? nonEmpty(request.name);
  return fallbackPrompt ? [{ question: fallbackPrompt }] : [];
}

function buildUpdatedQuestionInput(
  request: AgentPermissionRequest | undefined,
  questions: readonly ExtractedQuestion[],
  answers: ReadonlyArray<QuestionAnswerInputItem>,
): Record<string, unknown> {
  const parsedOriginal = PlainRecordSchema.safeParse(request?.input);
  const originalInput = parsedOriginal.success ? parsedOriginal.data : {};

  const answerEntries: Array<[string, string]> = [];
  for (let index = 0; index < answers.length; index += 1) {
    const answer = answers[index];
    const selected = (answer?.selectedOptions ?? [])
      .map((option) => option.trim())
      .filter((option) => option.length > 0);
    const custom = nonEmpty(answer?.customText);
    const parts = custom ? [...selected, custom] : selected;
    const value = parts.join(", ");

    const questionMeta = questions[index];
    const header = nonEmpty(questionMeta?.header);
    const questionText = nonEmpty(questionMeta?.question);

    if (header && !FORBIDDEN_RECORD_KEYS.has(header)) {
      answerEntries.push([header, value]);
    }
    if (questionText && !FORBIDDEN_RECORD_KEYS.has(questionText)) {
      answerEntries.push([questionText, value]);
    }
    if (!header && !questionText) {
      answerEntries.push([`Question ${index + 1}`, value]);
    }
  }

  return {
    ...originalInput,
    answers: Object.fromEntries(answerEntries),
  };
}

function extractAnswersSummaryFromInput(updatedInput: unknown): string | undefined {
  const parsed = RawUpdatedInputAnswersSchema.safeParse(updatedInput);
  if (!parsed.success || !parsed.data.answers) {
    return undefined;
  }
  const parts: string[] = [];
  for (const [key, rawValue] of Object.entries(parsed.data.answers)) {
    if (typeof rawValue === "string") {
      const trimmed = rawValue.trim();
      if (trimmed) {
        parts.push(`${key}: ${trimmed}`);
      }
    } else if (Array.isArray(rawValue)) {
      const items = rawValue
        .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
        .map((entry) => entry.trim());
      if (items.length > 0) {
        parts.push(`${key}: ${items.join(", ")}`);
      }
    }
  }
  return parts.length > 0 ? parts.join("; ") : undefined;
}

function describeRequestContext(request: AgentPermissionRequest | undefined): string | undefined {
  if (!request) {
    return undefined;
  }
  return nonEmpty(request.title) ?? nonEmpty(request.name);
}

/** Summarizes a Paseo permission, plan, or question decision for the owning bot's canonical chat. */
export function summarizePaseoResolution(
  request: AgentPermissionRequest | undefined,
  resolution: AgentPermissionResponse,
  formattedAnswerOverride?: string,
): string {
  const answerOverride = nonEmpty(formattedAnswerOverride);
  if (answerOverride) {
    return `Answer: ${answerOverride}`;
  }

  if (request?.kind === "question" && resolution.behavior === "allow") {
    const answerText = extractAnswersSummaryFromInput(resolution.updatedInput);
    return answerText ? `Answer: ${answerText}` : "Answer";
  }

  const context = describeRequestContext(request);
  const selectedId = nonEmpty(resolution.selectedActionId);

  if (resolution.behavior === "allow") {
    const verb = selectedId ? `Allow (${selectedId})` : "Allow";
    return context ? `${verb}: ${context}` : verb;
  }

  const denyVerb = selectedId ? `Deny (${selectedId})` : "Deny";
  const detail = nonEmpty(resolution.message) ?? context;
  return detail ? `${denyVerb}: ${detail}` : denyVerb;
}

/** Returns true when a Paseo resolution represents a one-time tool permission approval. */
export function isAllowOnceResolution(
  request: AgentPermissionRequest | undefined,
  resolution: AgentPermissionResponse,
): boolean {
  if (resolution.behavior !== "allow") {
    return false;
  }
  if (request?.kind === "question" || request?.kind === "plan") {
    return false;
  }
  if (resolution.updatedPermissions && resolution.updatedPermissions.length > 0) {
    return false;
  }
  const selectedId = nonEmpty(resolution.selectedActionId);
  if (selectedId) {
    const matchedAction = request?.actions?.find((action) => action.id === selectedId);
    if (
      NON_ALLOW_ONCE_RE.test(selectedId) ||
      (matchedAction?.label ? NON_ALLOW_ONCE_RE.test(matchedAction.label) : false)
    ) {
      return false;
    }
  }
  return true;
}

/** Bridges Paseo daemon lifecycle hooks, startup agent hydration, and worker permission/question resolution into `RelayCoordinator`. */
export class PaseoRelayBridge {
  private readonly server: Pick<PluginLifecycleRegistration, "addHook">;
  private readonly coordinator: RelayCoordinator;
  private readonly turnStartGraceMs: number;

  private readonly pendingRequests = new Map<string, StoredPendingRequest>();
  private readonly inFlightResolutions = new Set<string>();
  private readonly pendingAfterKeys = new Set<string>();
  private readonly deferredAfterEvents = new Map<string, AgentPermissionResponse>();
  private readonly turnWaitersByAgent = new Map<string, Set<TurnWaiter>>();
  private readonly agentEpoch = new Map<string, number>();

  private state: BridgeState = { kind: "idle" };
  private paseoApi: PaseoApi | null;
  private hydrationPromise: Promise<void> | null = null;
  private hydrated = false;
  private settledDuringHydration: Set<string> | null = null;

  constructor(options: PaseoRelayBridgeOptions) {
    this.server = options.server;
    this.coordinator = options.coordinator;
    this.paseoApi = options.paseo ?? null;
    this.turnStartGraceMs = Math.max(0, options.turnStartGraceMs ?? DEFAULT_TURN_START_GRACE_MS);
  }

  /** Registers Paseo lifecycle hooks synchronously and hydrates active agents when `PaseoApi` is available. */
  async start(): Promise<() => void> {
    if (this.state.kind === "running") {
      return this.state.stop;
    }
    if (this.state.kind === "stopped") {
      throw new Error("PaseoRelayBridge cannot be restarted after stop()");
    }

    const unsubscribers: Array<() => void> = [
      this.server.addHook("agent.create.after", async (payload, context) => {
        this.attachPaseoApi(context.paseo);
        void this.ensureHydratedIfIdle(context.paseo);
        if (payload.agent.background) {
          return;
        }
        this.bumpAgentEpoch(payload.agent.id);
        await this.refreshAndUpsertWorker(context.paseo, payload.agent, "initializing");
      }),

      this.server.addHook("agent.turn.before", async (payload, context) => {
        this.attachPaseoApi(context.paseo);
        void this.ensureHydratedIfIdle(context.paseo);
        this.notifyTurnActivity(payload.agent.id);
        if (payload.agent.background) {
          return;
        }
        this.bumpAgentEpoch(payload.agent.id);
        await this.refreshAndUpsertWorker(context.paseo, payload.agent, "running");
      }),

      this.server.addHook("agent.turn.after", async (payload, context) => {
        this.attachPaseoApi(context.paseo);
        void this.ensureHydratedIfIdle(context.paseo);
        this.notifyTurnActivity(payload.agent.id);
        if (payload.agent.background) {
          return;
        }
        this.bumpAgentEpoch(payload.agent.id);
        const fallbackStatus = payload.outcome.kind === "failed" ? "error" : "idle";
        await this.refreshAndUpsertWorker(context.paseo, payload.agent, fallbackStatus);
      }),

      this.server.addHook("agent.permission.before", async (payload, context) => {
        this.attachPaseoApi(context.paseo);
        void this.ensureHydratedIfIdle(context.paseo);
        if (payload.agent.background) {
          return;
        }
        const workspaceId = payload.agent.workspaceId ?? payload.agent.cwd;
        this.pendingRequests.set(paseoRequestKey(payload.agent.id, payload.request.id), {
          request: payload.request,
          workspaceId,
        });
        this.coordinator.recordPaseoPermissionRequest(
          payload.agent.id,
          workspaceId,
          payload.request,
        );
        if (!this.hasWorker(payload.agent.id)) {
          await this.refreshAndUpsertWorker(context.paseo, payload.agent, "running");
        }
      }),

      this.server.addHook("agent.permission.after", async (payload, context) => {
        if (payload.agent.background) {
          return;
        }
        this.attachPaseoApi(context.paseo);
        await this.handlePermissionAfter(
          payload.agent,
          payload.requestId,
          payload.resolution,
          context.paseo,
        );
      }),

      this.server.addHook("agent.close.after", async (payload, context) => {
        this.attachPaseoApi(context.paseo);
        void this.ensureHydratedIfIdle(context.paseo);
        this.bumpAgentEpoch(payload.agent.id);
        this.clearPendingForAgent(payload.agent.id);
        this.resolveTurnWaiters(payload.agent.id, false);
        if (payload.agent.background) {
          return;
        }
        this.coordinator.clearWorkerPermissions(payload.agent.id);
        await this.refreshAndUpsertWorker(context.paseo, payload.agent, "closed", "closed");
      }),

      this.server.addHook("agent.archive.after", async (payload, context) => {
        this.attachPaseoApi(context.paseo);
        void this.ensureHydratedIfIdle(context.paseo);
        this.bumpAgentEpoch(payload.agent.id);
        this.clearPendingForAgent(payload.agent.id);
        this.resolveTurnWaiters(payload.agent.id, false);
        this.coordinator.removeWorker(payload.agent.id);
      }),
    ];

    const stop = () => {
      this.stop();
    };

    const cleanupHooks = () => {
      if (this.state.kind === "stopped") {
        return;
      }
      this.state = { kind: "stopped" };
      for (const agentId of [...this.turnWaitersByAgent.keys()]) {
        this.resolveTurnWaiters(agentId, false);
      }
      this.pendingRequests.clear();
      this.inFlightResolutions.clear();
      this.pendingAfterKeys.clear();
      this.deferredAfterEvents.clear();
      for (const unsubscribe of unsubscribers) {
        unsubscribe();
      }
    };

    this.state = { kind: "running", stop: cleanupHooks };

    if (this.paseoApi) {
      await this.ensureHydrated(this.paseoApi);
    }

    return stop;
  }

  /** Stops lifecycle hooks, clears pending waiters/maps, and marks the bridge stopped. */
  stop(): void {
    if (this.state.kind === "running") {
      this.state.stop();
      return;
    }
    this.state = { kind: "stopped" };
  }

  /** Attaches `PaseoApi` when obtained from a handler/hook context and runs one-time startup hydration. */
  async ensureHydrated(paseo?: PaseoApi): Promise<void> {
    if (paseo) {
      this.attachPaseoApi(paseo);
    }
    if (this.isStopped()) {
      return;
    }
    if (this.hydrated || !this.paseoApi) {
      return;
    }
    if (!this.hydrationPromise) {
      const api = this.paseoApi;
      this.hydrationPromise = this.hydrateFromApi(api).then(
        () => {
          this.hydrated = true;
          this.hydrationPromise = null;
        },
        (error) => {
          this.hydrationPromise = null;
          throw error;
        },
      );
    }
    await this.hydrationPromise;
  }

  /** Resolves a Paseo tool, mode, or plan permission request and triggers one deduplicated Hermes sync. */
  async resolvePermission(
    input: ResolvePermissionInput,
    paseoOverride?: PaseoApi,
  ): Promise<{ synced: boolean }> {
    const paseo = this.requirePaseoApi(paseoOverride);
    await this.ensureHydrated(paseo).catch(() => undefined);
    await this.ensureWorkerInCoordinator(paseo, input.agentId);

    const key = paseoRequestKey(input.agentId, input.requestId);
    const stored = this.pendingRequests.get(key);
    const request = stored?.request ?? (await this.lookupAgentRequest(paseo, input.agentId, input.requestId));

    const response: AgentPermissionResponse =
      input.behavior === "allow"
        ? {
            behavior: "allow",
            ...(nonEmpty(input.selectedActionId)
              ? { selectedActionId: nonEmpty(input.selectedActionId) }
              : {}),
          }
        : {
            behavior: "deny",
            ...(nonEmpty(input.selectedActionId)
              ? { selectedActionId: nonEmpty(input.selectedActionId) }
              : {}),
            ...(input.message !== undefined ? { message: input.message } : {}),
          };

    this.inFlightResolutions.add(key);
    let responded = false;
    try {
      await paseo.agents.ref(input.agentId).respondToPermission({
        requestId: input.requestId,
        response,
      });
      responded = true;
      this.pendingRequests.delete(key);
      this.deferredAfterEvents.delete(key);
    } finally {
      this.inFlightResolutions.delete(key);
      if (!responded) {
        await this.replayDeferredAfter(key, input.agentId, input.requestId, request);
      }
    }

    const summary = summarizePaseoResolution(request, response);
    const isAllowOnce = isAllowOnceResolution(request, response);
    const synced = await this.safeRecordResolved(
      input.agentId,
      input.requestId,
      summary,
      isAllowOnce,
    );
    return { synced };
  }

  /** Answers a Paseo `ask_question` prompt with `updatedInput` and falls back to `deny` + `sendPrompt` only if the worker stalls. */
  async answerQuestion(
    input: AnswerQuestionInput,
    paseoOverride?: PaseoApi,
  ): Promise<{ synced: boolean }> {
    const paseo = this.requirePaseoApi(paseoOverride);
    await this.ensureHydrated(paseo).catch(() => undefined);
    await this.ensureWorkerInCoordinator(paseo, input.agentId);

    const key = paseoRequestKey(input.agentId, input.requestId);
    const stored = this.pendingRequests.get(key);
    const request = stored?.request ?? (await this.lookupAgentRequest(paseo, input.agentId, input.requestId));

    const questions = extractQuestionsForAnswer(request);
    const formattedAnswer = formatQuestionAnswers(questions, input.answers);
    const updatedInput = buildUpdatedQuestionInput(request, questions, input.answers);
    const agentHandle = paseo.agents.ref(input.agentId);

    this.inFlightResolutions.add(key);
    const turnWait = this.waitForNextTurnActivity(input.agentId, this.turnStartGraceMs);
    let allowThrew = false;
    let completed = false;

    try {
      try {
        await agentHandle.respondToPermission({
          requestId: input.requestId,
          response: {
            behavior: "allow",
            updatedInput,
          },
        });
      } catch {
        allowThrew = true;
      }

      let turnActivityObserved = false;
      if (!allowThrew) {
        turnActivityObserved = await turnWait.promise;
      } else {
        turnWait.cancel();
        await turnWait.promise;
      }

      let shouldFallback = allowThrew;
      if (!shouldFallback && !turnActivityObserved && !this.isStopped()) {
        shouldFallback = await this.shouldFallbackAfterQuestionGrace(
          agentHandle,
          input.requestId,
        );
      }

      if (shouldFallback && !this.isStopped()) {
        await agentHandle
          .respondToPermission({
            requestId: input.requestId,
            response: {
              behavior: "deny",
              message: formattedAnswer,
            },
          })
          .catch(() => undefined);
        await agentHandle.send(formattedAnswer);
      }

      completed = true;
      this.pendingRequests.delete(key);
      this.deferredAfterEvents.delete(key);
    } finally {
      this.inFlightResolutions.delete(key);
      if (!completed) {
        await this.replayDeferredAfter(key, input.agentId, input.requestId, request);
      }
    }

    const summary = summarizePaseoResolution(
      request,
      { behavior: "allow", updatedInput },
      formattedAnswer,
    );
    const synced = await this.safeRecordResolved(input.agentId, input.requestId, summary, false);
    return { synced };
  }

  private isStopped(): boolean {
    return this.state.kind === "stopped";
  }

  private hasWorker(agentId: string): boolean {
    return this.coordinator.getSnapshot().workers.some((worker) => worker.agentId === agentId);
  }

  private attachPaseoApi(paseo: PaseoApi): void {
    this.paseoApi = paseo;
  }

  private async ensureHydratedIfIdle(paseo?: PaseoApi): Promise<void> {
    if (paseo) {
      this.attachPaseoApi(paseo);
    }
    if (!this.hydrated && !this.hydrationPromise && !this.isStopped()) {
      await this.ensureHydrated(paseo).catch(() => undefined);
    }
  }

  private async ensureWorkerInCoordinator(
    paseo: PaseoApi | null,
    agentId: string,
    hookAgent?: PluginHookAgent,
    fallbackStatus: PaseoAgent["status"] = "running",
  ): Promise<void> {
    if (!paseo || this.isStopped() || this.hasWorker(agentId)) {
      return;
    }
    await this.refreshAndUpsertWorker(paseo, hookAgent ?? agentId, fallbackStatus);
  }

  private requirePaseoApi(override?: PaseoApi): PaseoApi {
    if (override) {
      this.attachPaseoApi(override);
      return override;
    }
    if (!this.paseoApi) {
      throw new Error("Paseo API is not initialized yet");
    }
    return this.paseoApi;
  }

  private bumpAgentEpoch(agentId: string): number {
    const next = (this.agentEpoch.get(agentId) ?? 0) + 1;
    this.agentEpoch.set(agentId, next);
    return next;
  }

  private clearPendingForAgent(agentId: string): void {
    const prefix = `${agentId}\0`;
    for (const key of this.pendingRequests.keys()) {
      if (key.startsWith(prefix)) {
        this.pendingRequests.delete(key);
      }
    }
    for (const key of this.deferredAfterEvents.keys()) {
      if (key.startsWith(prefix)) {
        this.deferredAfterEvents.delete(key);
      }
    }
  }

  private async replayDeferredAfter(
    key: string,
    agentId: string,
    requestId: string,
    request: AgentPermissionRequest | undefined,
  ): Promise<void> {
    const deferred = this.deferredAfterEvents.get(key);
    this.deferredAfterEvents.delete(key);
    if (!deferred) {
      return;
    }
    this.pendingRequests.delete(key);
    await this.safeRecordResolved(
      agentId,
      requestId,
      summarizePaseoResolution(request, deferred),
      isAllowOnceResolution(request, deferred),
    );
  }

  private async handlePermissionAfter(
    hookAgent: PluginHookAgent,
    requestId: string,
    resolution: AgentPermissionResponse,
    paseo?: PaseoApi,
  ): Promise<void> {
    const agentId = hookAgent.id;
    const key = paseoRequestKey(agentId, requestId);
    if (this.inFlightResolutions.has(key)) {
      this.deferredAfterEvents.set(key, resolution);
      return;
    }

    this.pendingAfterKeys.add(key);
    try {
      await this.ensureHydrated(paseo).catch(() => undefined);
      if (this.isStopped()) {
        return;
      }
      await this.ensureWorkerInCoordinator(paseo ?? this.paseoApi, agentId, hookAgent, "running");

      const stored = this.pendingRequests.get(key);
      this.pendingRequests.delete(key);

      const summary = summarizePaseoResolution(stored?.request, resolution);
      const isAllowOnce = isAllowOnceResolution(stored?.request, resolution);
      await this.safeRecordResolved(agentId, requestId, summary, isAllowOnce);
    } finally {
      this.pendingAfterKeys.delete(key);
    }
  }

  private async safeRecordResolved(
    agentId: string,
    requestId: string,
    summary: string,
    isAllowOnce: boolean,
  ): Promise<boolean> {
    if (this.settledDuringHydration) {
      this.settledDuringHydration.add(paseoRequestKey(agentId, requestId));
    }
    try {
      return await this.coordinator.recordPaseoPermissionResolved(agentId, requestId, summary, {
        isAllowOnce,
      });
    } catch {
      return false;
    }
  }

  private notifyTurnActivity(agentId: string): void {
    this.resolveTurnWaiters(agentId, true);
  }

  private async shouldFallbackAfterQuestionGrace(
    agentHandle: ReturnType<PaseoApi["agents"]["ref"]>,
    requestId: string,
  ): Promise<boolean> {
    if (typeof agentHandle.refresh !== "function") {
      return true;
    }
    try {
      const refreshed = await agentHandle.refresh();
      if (!refreshed) {
        return true;
      }
      const stillPending = refreshed.agent.pendingPermissions.some(
        (item) => item.id === requestId,
      );
      if (stillPending) {
        return true;
      }
      return refreshed.agent.status !== "running";
    } catch {
      return true;
    }
  }

  private resolveTurnWaiters(agentId: string, started: boolean): void {
    const waiters = this.turnWaitersByAgent.get(agentId);
    if (!waiters || waiters.size === 0) {
      return;
    }
    this.turnWaitersByAgent.delete(agentId);
    for (const waiter of [...waiters]) {
      waiter.resolve(started);
    }
  }

  private waitForNextTurnActivity(
    agentId: string,
    timeoutMs: number,
  ): { promise: Promise<boolean>; cancel: () => void } {
    if (this.isStopped()) {
      return {
        promise: Promise.resolve(false),
        cancel: () => undefined,
      };
    }
    let finishWaiter: (started: boolean) => void = () => undefined;
    const promise = new Promise<boolean>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let waiters = this.turnWaitersByAgent.get(agentId);
      if (!waiters) {
        waiters = new Set();
        this.turnWaitersByAgent.set(agentId, waiters);
      }

      const finish = (started: boolean) => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        const currentSet = this.turnWaitersByAgent.get(agentId);
        if (currentSet) {
          currentSet.delete(waiter);
          if (currentSet.size === 0) {
            this.turnWaitersByAgent.delete(agentId);
          }
        }
        resolve(started);
      };

      finishWaiter = finish;
      const waiter: TurnWaiter = { resolve: finish };
      waiters.add(waiter);

      timer = setTimeout(() => {
        finish(false);
      }, timeoutMs);
      timer.unref?.();
    });
    return {
      promise,
      cancel: () => finishWaiter(false),
    };
  }

  private async lookupAgentRequest(
    paseo: PaseoApi,
    agentId: string,
    requestId: string,
  ): Promise<AgentPermissionRequest | undefined> {
    try {
      const handle = paseo.agents.ref(agentId);
      const fromCache = handle.current()?.pendingPermissions.find((item) => item.id === requestId);
      if (fromCache) {
        return fromCache;
      }
      const refreshed = await handle.refresh();
      return refreshed?.agent.pendingPermissions.find((item) => item.id === requestId);
    } catch {
      return undefined;
    }
  }

  private async hydrateFromApi(paseo: PaseoApi): Promise<void> {
    const settledDuringRun = new Set<string>();
    this.settledDuringHydration = settledDuringRun;
    const epochSnapshot = new Map(this.agentEpoch);

    try {
      const [agentsResult, workspacesResult] = await Promise.allSettled([
        this.fetchAllActiveAgents(paseo),
        this.fetchAllWorkspaces(paseo),
      ]);

      if (this.isStopped()) {
        return;
      }

      if (agentsResult.status === "rejected") {
        throw agentsResult.reason;
      }

      const agents = agentsResult.value;
      const workspaces = workspacesResult.status === "fulfilled" ? workspacesResult.value : [];

      const workspacesById = new Map<string, PaseoWorkspace>();
      const workspacesByCwd = new Map<string, PaseoWorkspace>();
      for (const workspace of workspaces) {
        workspacesById.set(workspace.id, workspace);
        if (workspace.workspaceDirectory) {
          workspacesByCwd.set(workspace.workspaceDirectory, workspace);
        }
      }

      for (const entry of agents) {
        const { agent, project } = entry;
        if (agent.background || agent.internal || agent.archivedAt != null) {
          continue;
        }
        if ((this.agentEpoch.get(agent.id) ?? 0) !== (epochSnapshot.get(agent.id) ?? 0)) {
          continue;
        }
        const workspace =
          (agent.workspaceId ? workspacesById.get(agent.workspaceId) : undefined) ??
          workspacesByCwd.get(agent.cwd);
        const workspaceId = agent.workspaceId ?? workspace?.id ?? agent.cwd;

        this.coordinator.upsertWorker(
          {
            agentId: agent.id,
            workspaceId,
            title: agent.title ?? null,
            branch: resolveBranch(workspace, project),
            model: agent.model ?? null,
            status: agent.status,
            diffStat: toDiffStat(workspace?.diffStat),
          },
          agent.labels ?? {},
        );

        for (const request of agent.pendingPermissions ?? []) {
          const key = paseoRequestKey(agent.id, request.id);
          if (settledDuringRun.has(key)) {
            continue;
          }
          this.pendingRequests.set(key, { request, workspaceId });
          if (this.pendingAfterKeys.has(key)) {
            continue;
          }
          this.coordinator.recordPaseoPermissionRequest(
            agent.id,
            workspaceId,
            request,
            agent.attentionTimestamp ?? agent.updatedAt,
          );
        }
      }
    } finally {
      if (this.settledDuringHydration === settledDuringRun) {
        this.settledDuringHydration = null;
      }
    }
  }

  private async paginateAll<T>(
    loadPage: (cursor: string | undefined) => Promise<{
      readonly entries: readonly T[];
      readonly pageInfo?: { readonly hasMore?: boolean; readonly nextCursor?: string | null };
    }>,
  ): Promise<T[]> {
    const collected: T[] = [];
    let cursor: string | undefined;

    for (let page = 0; page < MAX_HYDRATION_PAGES; page += 1) {
      const result = await loadPage(cursor);
      collected.push(...result.entries);
      if (!result.pageInfo?.hasMore || !result.pageInfo.nextCursor) {
        break;
      }
      cursor = result.pageInfo.nextCursor;
    }

    return collected;
  }

  private fetchAllActiveAgents(
    paseo: PaseoApi,
  ): Promise<Array<{ agent: PaseoAgent; project: ProjectPlacementPayload | null }>> {
    return this.paginateAll((cursor) =>
      paseo.agents.list(
        cursor
          ? { scope: "active", page: { limit: HYDRATION_PAGE_LIMIT, cursor } }
          : { scope: "active" },
      ),
    );
  }

  private fetchAllWorkspaces(paseo: PaseoApi): Promise<PaseoWorkspace[]> {
    return this.paginateAll((cursor) =>
      paseo.workspaces.list(
        cursor ? { page: { limit: HYDRATION_PAGE_LIMIT, cursor } } : undefined,
      ),
    );
  }

  private async refreshAndUpsertWorker(
    paseo: PaseoApi,
    agentOrHook: PluginHookAgent | string,
    fallbackStatus: PaseoAgent["status"],
    statusOverride?: PaseoAgent["status"],
  ): Promise<void> {
    const hookAgent = typeof agentOrHook === "string" ? undefined : agentOrHook;
    const agentId = hookAgent?.id ?? (typeof agentOrHook === "string" ? agentOrHook : "");
    const expectedEpoch = this.agentEpoch.get(agentId) ?? 0;

    let refreshedAgent: PaseoAgent | null = null;
    let project: ProjectPlacementPayload | null = null;
    try {
      const fetched = await paseo.agents.ref(agentId).refresh();
      if (fetched) {
        refreshedAgent = fetched.agent;
        project = fetched.project;
      }
    } catch {
      // Fall back to hook payload when agent refresh is unavailable.
    }

    if (
      this.isStopped() ||
      (this.agentEpoch.get(agentId) ?? 0) !== expectedEpoch ||
      (!refreshedAgent && !hookAgent) ||
      refreshedAgent?.archivedAt != null ||
      refreshedAgent?.background ||
      refreshedAgent?.internal
    ) {
      return;
    }

    const workspaceId =
      refreshedAgent?.workspaceId ?? hookAgent?.workspaceId ?? hookAgent?.cwd ?? refreshedAgent?.cwd ?? agentId;
    let workspace: PaseoWorkspace | undefined;
    const lookupWorkspaceId = refreshedAgent?.workspaceId ?? hookAgent?.workspaceId;
    if (lookupWorkspaceId) {
      try {
        workspace = (await paseo.workspaces.ref(lookupWorkspaceId).refresh()) ?? undefined;
      } catch {
        // Proceed without workspace diff/branch enrichment if workspace refresh fails.
      }
    }

    if (
      this.isStopped() ||
      (this.agentEpoch.get(agentId) ?? 0) !== expectedEpoch
    ) {
      return;
    }

    this.coordinator.upsertWorker(
      {
        agentId,
        workspaceId,
        title: refreshedAgent?.title ?? hookAgent?.title ?? null,
        branch: resolveBranch(workspace, project),
        model: refreshedAgent?.model ?? null,
        status: statusOverride ?? refreshedAgent?.status ?? fallbackStatus,
        diffStat: toDiffStat(workspace?.diffStat),
      },
      refreshedAgent?.labels ?? {},
    );
  }
}
