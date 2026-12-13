import { randomUUID } from "node:crypto";
import http from "node:http";
import WebSocket, { type RawData } from "ws";
import { z } from "zod";
import type {
  BotEntry,
  BotSessionSummary,
  ConnectionStatus,
  GroupRoomSummary,
  SessionStreamEvent,
} from "../../shared/types.js";
import {
  parseGroupCreateResult,
  parseGroupLog,
  parseGroupsList,
  parseProfileAssetResult,
  parseProfilesList,
  parseSessionCreateResult,
  parseSessionResumeSnapshot,
  parseSessionStreamFrame,
  parseSessionsList,
} from "./protocol.js";
import {
  HermesTicketBroker,
  HermesTicketError,
  redactSecrets,
  type GatewayEndpointInfo,
  type TicketMintResult,
} from "./tickets.js";
import { SshPortTunnel, type SshTunnelError } from "./tunnel.js";

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_BASE_RECONNECT_DELAY_MS = 1_000;
const DEFAULT_MAX_RECONNECT_DELAY_MS = 30_000;
const MAX_WS_PAYLOAD_BYTES = 8 * 1024 * 1024;
const MAX_HTTP_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_TRACKED_SECRETS = 5_000;
const GATEWAY_WS_PROTOCOL = "hermes-gateway-v1";
const GATEWAY_WS_TICKET_PREFIX = "hermes-gateway-ticket.";
const MIN_GROUP_MEMBERS = 2;
const MAX_GROUP_MEMBERS = 6;
const RESERVED_GROUP_HANDLES = new Set(["all", "everyone"]);

export interface CreateGroupMemberInput {
  readonly profile: string;
  readonly displayName?: string;
}

export interface CreateGroupInput {
  readonly name: string;
  readonly members: readonly CreateGroupMemberInput[];
  readonly roomId?: string;
}

export interface HermesClientConfig {
  connectionId: string;
  mode: "ssh" | "local";
  sshHost: string;
  sshCommand?: string;
  hermesCommand?: string;
}

export interface TicketBrokerLike {
  start(): Promise<GatewayEndpointInfo>;
  mintInteractive(): Promise<TicketMintResult>;
  mintHttp(profile?: string): Promise<TicketMintResult>;
  close(): Promise<void>;
}

export interface PortTunnelLike {
  start(
    remotePort: number,
    remoteHost?: string,
  ): Promise<{ localPort: number }>;
  close(): Promise<void>;
}

export interface WebSocketLike {
  readonly OPEN: number;
  readonly CLOSED: number;
  readonly readyState: number;
  send(data: string, cb?: (err?: Error) => void): void;
  close(code?: number, data?: string | Buffer): void;
  terminate(): void;
  on(event: "message", listener: (data: RawData, isBinary: boolean) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "close", listener: (code: number, reason: Buffer) => void): unknown;
  once(event: "open", listener: () => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  once(event: "close", listener: (code: number, reason: Buffer) => void): unknown;
  off(event: "open", listener: () => void): unknown;
  off(event: "error", listener: (error: Error) => void): unknown;
  off(event: "close", listener: (code: number, reason: Buffer) => void): unknown;
  removeAllListeners(event?: string | symbol): unknown;
}

export interface HermesGatewayClientOptions {
  readonly createBroker?: (config: HermesClientConfig) => TicketBrokerLike;
  readonly createTunnel?: (
    config: HermesClientConfig,
    onExit: (error: SshTunnelError) => void,
  ) => PortTunnelLike;
  readonly requestTimeoutMs?: number;
  readonly connectTimeoutMs?: number;
  readonly baseReconnectDelayMs?: number;
  readonly maxReconnectDelayMs?: number;
  readonly wsFactory?: (url: string, protocols: string[]) => WebSocketLike;
}

export type HermesGatewayEvent =
  | {
      readonly kind: "session_event";
      readonly profile: string;
      readonly sessionId: string;
      readonly event: SessionStreamEvent;
    }
  | {
      readonly kind: "groups_changed";
      readonly roomIds: readonly string[] | null;
      readonly broadcastId?: string;
    }
  | {
      readonly kind: "sessions_changed";
      readonly profiles: readonly string[] | null;
    };

/** Typed failure raised by `HermesGatewayClient` with single-use tickets scrubbed from messages. */
export class HermesGatewayError extends Error {
  readonly code: string;
  readonly rpcCode?: number;
  readonly httpStatus?: number;
  readonly data?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    details?: {
      readonly rpcCode?: number;
      readonly httpStatus?: number;
      readonly data?: Record<string, unknown>;
    },
  ) {
    super(message);
    this.name = "HermesGatewayError";
    this.code = code;
    if (details?.rpcCode !== undefined) {
      this.rpcCode = details.rpcCode;
    }
    if (details?.httpStatus !== undefined) {
      this.httpStatus = details.httpStatus;
    }
    if (details?.data !== undefined) {
      this.data = details.data;
    }
  }
}

interface PendingRpc {
  readonly timer: ReturnType<typeof setTimeout>;
  readonly resolve: (result: unknown) => void;
  readonly reject: (error: HermesGatewayError) => void;
}

interface WatchedSession {
  readonly profile: string;
  readonly sessionId: string;
}

type ClientState =
  | { readonly kind: "disconnected"; readonly status: ConnectionStatus }
  | {
      readonly kind: "connecting";
      readonly attempt: number;
      readonly promise: Promise<void>;
      readonly status: ConnectionStatus;
    }
  | {
      readonly kind: "connected";
      readonly socket: WebSocketLike;
      readonly endpoint: GatewayEndpointInfo;
      readonly targetHost: string;
      readonly targetPort: number;
      readonly status: ConnectionStatus;
    }
  | {
      readonly kind: "error";
      readonly attempt: number;
      readonly reconnectTimer: ReturnType<typeof setTimeout> | null;
      readonly status: ConnectionStatus;
    };

const JsonObjectSchema = z.record(z.string(), z.unknown());

const JsonRpcErrorObjectSchema = z.looseObject({
  code: z.number().int().optional(),
  message: z.string().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});

const JsonRpcResponseFrameSchema = z.looseObject({
  id: z.union([z.number(), z.string()]),
  result: z.unknown().optional(),
  error: JsonRpcErrorObjectSchema.optional(),
});

const StatusResponseSchema = z.looseObject({
  gateway_shared_with: z.array(z.string()).nullable().optional(),
});

const EventEnvelopeSchema = z.looseObject({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  type: z.string().optional(),
  event: z.string().optional(),
  session_id: z.string().nullable().optional(),
  sessionId: z.string().nullable().optional(),
  profile: z.string().nullable().optional(),
  execution_generation: z.number().int().nullable().optional(),
  payload: z.record(z.string(), z.unknown()).nullable().optional(),
  params: z.record(z.string(), z.unknown()).nullable().optional(),
});

const RawResumePromptMetaSchema = z.looseObject({
  prompt_id: z.string().nullable().optional(),
  request_id: z.string().nullable().optional(),
  execution_generation: z.number().int().nullable().optional(),
});

const RawResumeOpenRequestSchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
  method: z.string().optional(),
  execution_generation: z.number().int().nullable().optional(),
  params: z
    .looseObject({
      prompt_id: z.string().nullable().optional(),
      request_id: z.string().nullable().optional(),
      execution_generation: z.number().int().nullable().optional(),
    })
    .nullable()
    .optional(),
});

const RawResumeMetadataSchema = z.looseObject({
  execution_generation: z.number().int().nullable().optional(),
  info: z
    .looseObject({
      execution_generation: z.number().int().nullable().optional(),
    })
    .nullable()
    .optional(),
  prompts: z.array(RawResumePromptMetaSchema).nullable().optional(),
  pending_approval: RawResumePromptMetaSchema.nullable().optional(),
  pending_clarify: RawResumePromptMetaSchema.nullable().optional(),
  open_requests: z.array(RawResumeOpenRequestSchema).nullable().optional(),
});

function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function toRecord(value: unknown): Record<string, unknown> | null {
  const parsed = JsonObjectSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function rawDataToString(data: RawData): string {
  if (typeof data === "string") {
    return data;
  }
  if (Buffer.isBuffer(data)) {
    return data.toString("utf8");
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }
  return Buffer.from(data).toString("utf8");
}

function formatWsUrlHost(host: string): string {
  const trimmed = host.trim();
  if (trimmed.includes(":") && !trimmed.startsWith("[")) {
    return `[${trimmed}]`;
  }
  return trimmed;
}

function stringListOrNull(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  return value.filter((item): item is string => typeof item === "string");
}

function sessionKey(profile: string, sessionId: string): string {
  return `${profile}\0${sessionId}`;
}

function promptKey(profile: string, sessionId: string, promptId: string): string {
  return `${profile}\0${sessionId}\0${promptId}`;
}

/** Live Hermes gateway client managing tunnel/broker auth, JSON-RPC over WS, native-http calls, and reconnect sync. */
export class HermesGatewayClient {
  private readonly config: HermesClientConfig;
  private readonly createBroker: (config: HermesClientConfig) => TicketBrokerLike;
  private readonly createTunnel: (
    config: HermesClientConfig,
    onExit: (error: SshTunnelError) => void,
  ) => PortTunnelLike;
  private readonly requestTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly baseReconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly wsFactory: (url: string, protocols: string[]) => WebSocketLike;

  private readonly statusListeners = new Set<(status: ConnectionStatus) => void>();
  private readonly eventListeners = new Set<(event: HermesGatewayEvent) => void>();
  private readonly mintedSecrets = new Set<string>();
  private readonly pendingRpcs = new Map<number, PendingRpc>();
  private readonly watchedSessions = new Map<string, WatchedSession>();
  private readonly sessionGenerations = new Map<string, number>();
  private readonly promptGenerations = new Map<string, number>();
  private readonly serverRequestIds = new Map<string, string | number>();

  private state: ClientState = {
    kind: "disconnected",
    status: { kind: "disconnected" },
  };
  private broker: TicketBrokerLike | null = null;
  private brokerRestartPromise: Promise<TicketBrokerLike> | null = null;
  private tunnel: PortTunnelLike | null = null;
  private endpoint: GatewayEndpointInfo | null = null;
  private httpTarget: { host: string; port: number } | null = null;
  private activeSocket: WebSocketLike | null = null;
  private inFlightAttempt: {
    readonly epoch: number;
    readonly abort: (error: HermesGatewayError) => void;
  } | null = null;
  private nextRpcId = 1;
  private epoch = 0;

  constructor(
    config: HermesClientConfig,
    options: HermesGatewayClientOptions = {},
  ) {
    this.config = { ...config };
    this.createBroker =
      options.createBroker ??
      ((cfg) =>
        new HermesTicketBroker({
          mode: cfg.mode,
          sshHost: cfg.sshHost,
          sshCommand: cfg.sshCommand,
          hermesCommand: cfg.hermesCommand,
        }));
    this.createTunnel =
      options.createTunnel ??
      ((cfg, onExit) =>
        new SshPortTunnel({
          sshHost: cfg.sshHost,
          sshCommand: cfg.sshCommand,
          onExit,
        }));
    this.requestTimeoutMs =
      options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.connectTimeoutMs =
      options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.baseReconnectDelayMs =
      options.baseReconnectDelayMs ?? DEFAULT_BASE_RECONNECT_DELAY_MS;
    this.maxReconnectDelayMs =
      options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS;
    this.wsFactory =
      options.wsFactory ??
      ((url, protocols) =>
        new WebSocket(url, protocols, { maxPayload: MAX_WS_PAYLOAD_BYTES }));
  }

  /** Connects to the Hermes gateway over SSH tunnel (or local loopback) using single-use interactive tickets. */
  async connect(): Promise<void> {
    if (this.state.kind === "connected") {
      return;
    }
    if (this.state.kind === "connecting") {
      return this.state.promise;
    }
    if (this.state.kind === "error" && this.state.reconnectTimer) {
      clearTimeout(this.state.reconnectTimer);
    }
    return this.startConnectAttempt(1);
  }

  /** Tears down WebSocket, SSH tunnel, and ticket broker, cancelling any pending reconnect timers. */
  async disconnect(): Promise<void> {
    this.epoch += 1;
    if (this.state.kind === "error" && this.state.reconnectTimer) {
      clearTimeout(this.state.reconnectTimer);
    }
    const disconnectError = new HermesGatewayError(
      "disconnected",
      "Hermes gateway client disconnected",
    );
    this.abortInFlightAttempt(disconnectError);
    this.serverRequestIds.clear();
    this.rejectAllPending(disconnectError);
    this.setState({
      kind: "disconnected",
      status: { kind: "disconnected" },
    });
    await this.closeTransport();
  }

  /** Closes current transport while preserving watched sessions, then opens a fresh connection. */
  async reconnect(): Promise<void> {
    const myEpoch = (this.epoch += 1);
    if (this.state.kind === "error" && this.state.reconnectTimer) {
      clearTimeout(this.state.reconnectTimer);
    }
    const reconnectError = new HermesGatewayError(
      "reconnecting",
      "Hermes gateway reconnecting",
    );
    this.abortInFlightAttempt(reconnectError);
    this.serverRequestIds.clear();
    this.rejectAllPending(reconnectError);
    this.setState({
      kind: "disconnected",
      status: { kind: "disconnected" },
    });
    await this.closeTransport();
    if (this.epoch !== myEpoch) {
      throw new HermesGatewayError(
        "disconnected",
        "Hermes gateway client disconnected",
      );
    }
    return this.startConnectAttempt(1);
  }

  getStatus(): ConnectionStatus {
    return this.state.status;
  }

  onStatus(listener: (status: ConnectionStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  onEvent(listener: (event: HermesGatewayEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  /** Removes a session from the automatic reconnect re-attach registry. */
  unwatchSession(profile: string, sessionId: string): void {
    this.watchedSessions.delete(sessionKey(profile, sessionId));
  }

  /** Fetches the profile roster via `profiles.list` and enriches `served` via `GET /api/status`. */
  async listProfiles(): Promise<BotEntry[]> {
    const rawProfiles = await this.sendRpc("profiles.list", {
      include_sessions: true,
    });
    const servedProfiles = await this.fetchServedProfiles();
    return parseProfilesList(
      rawProfiles,
      this.config.connectionId,
      servedProfiles,
    );
  }

  /** Lists recent non-cron persisted sessions for one profile via authenticated `native-http` `GET /api/sessions`. */
  async listSessions(profile: string): Promise<BotSessionSummary[]> {
    const trimmed = profile.trim();
    if (!trimmed) {
      throw new HermesGatewayError("invalid_params", "profile must be non-empty");
    }
    const { ticket } = await this.mintHttpTicket(trimmed);
    const raw = await this.httpGetJson(
      `/api/sessions?profile=${encodeURIComponent(trimmed)}&limit=30&exclude_sources=cron&min_messages=1&archived=exclude&order=recent`,
      ticket,
    );
    return parseSessionsList(raw, this.config.connectionId, trimmed);
  }

  /** Fetches and validates a profile asset (such as `"avatar"`) via `profiles.get_asset`. */
  async getProfileAsset(profile: string, asset = "avatar"): Promise<string | null> {
    const trimmed = profile.trim();
    if (!trimmed) {
      throw new HermesGatewayError("invalid_params", "profile must be non-empty");
    }
    const trimmedAsset = asset.trim();
    if (!trimmedAsset) {
      throw new HermesGatewayError("invalid_params", "asset must be non-empty");
    }
    const raw = await this.sendRpc("profiles.get_asset", {
      name: trimmed,
      asset: trimmedAsset,
    });
    return parseProfileAssetResult(raw);
  }

  /** Creates a new non-canonical local session for one served bot profile via `session.create`. */
  async createSession(
    profile: string,
    title?: string,
  ): Promise<BotSessionSummary> {
    const trimmedProfile = profile.trim();
    if (!trimmedProfile) {
      throw new HermesGatewayError("invalid_params", "profile must be non-empty");
    }
    const trimmedTitle = nonEmpty(title);
    const params: Record<string, unknown> = {
      profile: trimmedProfile,
      source: "local",
      follow_profile_config: true,
    };
    if (trimmedTitle) {
      params.title = trimmedTitle;
    }
    const raw = await this.sendRpc("session.create", params);
    return parseSessionCreateResult(
      raw,
      this.config.connectionId,
      trimmedProfile,
      trimmedTitle,
    );
  }

  /** Attaches to a Hermes session via `session.resume`, registers it for reconnect, and returns the parsed snapshot. */
  async resumeSession(
    profile: string,
    sessionId: string,
  ): Promise<ReturnType<typeof parseSessionResumeSnapshot>> {
    const raw = await this.sendRpc("session.resume", {
      profile,
      session_id: sessionId,
    });
    const snapshot = parseSessionResumeSnapshot(
      raw,
      this.config.connectionId,
      profile,
    );
    if (snapshot.sessionId !== sessionId) {
      this.watchedSessions.delete(sessionKey(profile, sessionId));
    }
    this.watchedSessions.set(sessionKey(profile, snapshot.sessionId), {
      profile,
      sessionId: snapshot.sessionId,
    });
    this.recordResumeMetadata(profile, snapshot.sessionId, raw);
    return snapshot;
  }

  /** Submits a user prompt or sync note to a Hermes session via `prompt.submit`. */
  async submitPrompt(
    profile: string,
    sessionId: string,
    text: string,
    submissionId?: string,
  ): Promise<void> {
    const resolvedSubmissionId = nonEmpty(submissionId) ?? randomUUID();
    await this.sendRpc("prompt.submit", {
      profile,
      session_id: sessionId,
      text,
      submission_id: resolvedSubmissionId,
    });
  }

  /** Answers a pending Hermes session `approval` or `clarify` prompt using the tracked `execution_generation`. */
  async respondPrompt(
    profile: string,
    sessionId: string,
    promptId: string,
    kind: "approval" | "clarify",
    payload: { choice?: string; answer?: string },
  ): Promise<void> {
    const reqKey = promptKey(profile, sessionId, promptId);
    const serverRequestId = this.serverRequestIds.get(reqKey);
    if (serverRequestId !== undefined) {
      const socket = this.requireOpenSocket();
      const responseResult =
        kind === "approval"
          ? { choice: payload.choice ?? "deny" }
          : { answer: payload.answer ?? "" };
      const wireFrame = JSON.stringify({
        jsonrpc: "2.0",
        id: serverRequestId,
        result: responseResult,
      });
      await this.sendRawFrameOnSocket(socket, wireFrame);
      this.serverRequestIds.delete(reqKey);
      this.promptGenerations.delete(reqKey);
      return;
    }

    const generation = this.resolveExecutionGeneration(
      profile,
      sessionId,
      promptId,
    );
    if (kind === "approval") {
      await this.sendRpc("approval.respond", {
        profile,
        session_id: sessionId,
        prompt_id: promptId,
        execution_generation: generation,
        choice: payload.choice ?? "deny",
      });
    } else {
      await this.sendRpc("clarify.respond", {
        profile,
        session_id: sessionId,
        prompt_id: promptId,
        execution_generation: generation,
        answer: payload.answer ?? "",
      });
    }
    this.promptGenerations.delete(reqKey);
  }

  /** Lists active hosted group chat rooms via `groups.list`. */
  async listGroups(): Promise<GroupRoomSummary[]> {
    const raw = await this.sendRpc("groups.list", {});
    return parseGroupsList(raw, this.config.connectionId);
  }

  /** Creates a hosted group room with 2 to 6 unique local bot profiles via `groups.create`. */
  async createGroup(input: CreateGroupInput): Promise<GroupRoomSummary> {
    const trimmedName = input.name.trim();
    if (!trimmedName) {
      throw new HermesGatewayError("invalid_params", "Group name must be non-empty");
    }

    const seenHandles = new Set<string>();
    const wireMembers: Array<{
      member_id: string;
      profile: string;
      handle: string;
      display_name?: string;
    }> = [];

    for (const member of input.members) {
      const profile = member.profile.trim();
      if (!profile) {
        throw new HermesGatewayError("invalid_params", "Member profile must be non-empty");
      }
      const handleKey = profile.toLowerCase();
      if (RESERVED_GROUP_HANDLES.has(handleKey)) {
        throw new HermesGatewayError(
          "invalid_params",
          `Profile "${profile}" cannot be used as a group handle`,
        );
      }
      if (seenHandles.has(handleKey)) {
        continue;
      }
      seenHandles.add(handleKey);
      const displayName = nonEmpty(member.displayName);
      wireMembers.push({
        member_id: profile,
        profile,
        handle: profile,
        ...(displayName ? { display_name: displayName } : {}),
      });
    }

    if (
      wireMembers.length < MIN_GROUP_MEMBERS ||
      wireMembers.length > MAX_GROUP_MEMBERS
    ) {
      throw new HermesGatewayError(
        "invalid_params",
        `Group rooms require between ${MIN_GROUP_MEMBERS} and ${MAX_GROUP_MEMBERS} unique members`,
      );
    }

    const raw = await this.sendRpc("groups.create", {
      room_id: nonEmpty(input.roomId) ?? randomUUID(),
      name: trimmedName,
      members: wireMembers,
    });
    return parseGroupCreateResult(raw, this.config.connectionId);
  }

  /** Reads room event log entries, pending room approvals, and active `@user` escalations via `groups.log`. */
  async getGroupLog(
    roomId: string,
    roomName: string,
    sinceSeq?: number,
  ): Promise<ReturnType<typeof parseGroupLog>> {
    const params: Record<string, unknown> = { room_id: roomId };
    if (sinceSeq !== undefined) {
      params.since_seq = sinceSeq;
    }
    const raw = await this.sendRpc("groups.log", params);
    return parseGroupLog(raw, this.config.connectionId, roomId, roomName);
  }

  /** Sends a user message to a hosted group room via `groups.send` with required `payload.thread_id`. */
  async sendGroupMessage(
    roomId: string,
    text: string,
    eventId?: string,
  ): Promise<void> {
    const resolvedEventId = nonEmpty(eventId) ?? randomUUID();
    await this.sendRpc("groups.send", {
      room_id: roomId,
      event_id: resolvedEventId,
      payload: {
        text,
        thread_id: resolvedEventId,
      },
    });
  }

  /** Stops queued or running work in a hosted group room via `groups.stop`. */
  async stopGroup(roomId: string, cancelId?: string): Promise<void> {
    await this.sendRpc("groups.stop", {
      room_id: roomId,
      cancel_id: nonEmpty(cancelId) ?? randomUUID(),
    });
  }

  /** Grants a paused discussion another round budget via `groups.continue`. */
  async continueGroup(
    roomId: string,
    discussionEventId: string,
  ): Promise<void> {
    await this.sendRpc("groups.continue", {
      room_id: roomId,
      discussion_event_id: discussionEventId,
    });
  }

  /** Resolves one pending room member approval via `groups.approve`. */
  async approveGroupRequest(params: {
    roomId: string;
    memberId: string;
    taskId: string;
    executionGeneration: number;
    requestId: string;
    choice: "once" | "session" | "always" | "deny";
  }): Promise<void> {
    await this.sendRpc("groups.approve", {
      room_id: params.roomId,
      member_id: params.memberId,
      task_id: params.taskId,
      execution_generation: params.executionGeneration,
      request_id: params.requestId,
      choice: params.choice,
    });
  }

  private startConnectAttempt(attempt: number): Promise<void> {
    const myEpoch = (this.epoch += 1);
    const promise = this.performConnect(attempt, myEpoch);
    if (this.epoch === myEpoch) {
      this.setState({
        kind: "connecting",
        attempt,
        promise,
        status: { kind: "connecting", attempt },
      });
    }
    return promise;
  }

  private async performConnect(attempt: number, myEpoch: number): Promise<void> {
    let openedSocket: WebSocketLike | null = null;
    const abortController = new AbortController();
    let abortReason: HermesGatewayError | null = null;
    this.inFlightAttempt = {
      epoch: myEpoch,
      abort: (reasonError) => {
        if (!abortReason) {
          abortReason = reasonError;
        }
        abortController.abort();
      },
    };

    try {
      const { endpoint, targetHost, targetPort, ticket } =
        await this.prepareTransportAndTicket(myEpoch);
      if (this.epoch !== myEpoch) {
        throw (
          abortReason ??
          new HermesGatewayError(
            "disconnected",
            "Hermes gateway client disconnected",
          )
        );
      }

      const wsUrl = `ws://${formatWsUrlHost(targetHost)}:${targetPort}/api/ws`;
      const socket = this.wsFactory(wsUrl, [
        GATEWAY_WS_PROTOCOL,
        `${GATEWAY_WS_TICKET_PREFIX}${ticket}`,
      ]);
      openedSocket = socket;
      this.activeSocket = socket;

      await this.waitForSocketOpen(socket, myEpoch, abortController.signal);
      if (this.epoch !== myEpoch) {
        this.terminateSocket(socket);
        throw (
          abortReason ??
          new HermesGatewayError(
            "disconnected",
            "Hermes gateway client disconnected",
          )
        );
      }

      this.attachLiveSocketHandlers(socket, myEpoch);
      this.httpTarget = { host: targetHost, port: targetPort };
      await this.reattachWatchedSessions(socket, myEpoch);

      if (this.epoch !== myEpoch) {
        this.terminateSocket(socket);
        throw (
          abortReason ??
          new HermesGatewayError(
            "disconnected",
            "Hermes gateway client disconnected",
          )
        );
      }
      if (socket.readyState !== socket.OPEN) {
        throw new HermesGatewayError(
          "connect_failed",
          "WebSocket closed during session re-attach",
        );
      }

      this.setState({
        kind: "connected",
        socket,
        endpoint,
        targetHost,
        targetPort,
        status: { kind: "connected", connectedAt: new Date().toISOString() },
      });
    } catch (error) {
      if (openedSocket && this.activeSocket === openedSocket) {
        this.terminateSocket(openedSocket);
        this.activeSocket = null;
      }
      if (this.epoch !== myEpoch) {
        throw abortReason ?? this.toGatewayError("disconnected", error);
      }
      await this.resetBrokerAndTunnel();
      if (this.epoch !== myEpoch) {
        throw abortReason ?? this.toGatewayError("disconnected", error);
      }
      const gatewayError = this.toGatewayError("connect_failed", error);
      if (this.getStatus().kind !== "error") {
        this.scheduleReconnect(attempt, gatewayError.message, myEpoch);
      }
      throw gatewayError;
    } finally {
      if (this.inFlightAttempt?.epoch === myEpoch) {
        this.inFlightAttempt = null;
      }
    }
  }

  private async startFreshBroker(myEpoch: number): Promise<{
    broker: TicketBrokerLike;
    endpoint: GatewayEndpointInfo;
  }> {
    await this.resetBrokerAndTunnel();
    if (this.epoch !== myEpoch) {
      throw new HermesGatewayError(
        "disconnected",
        "Hermes gateway client disconnected",
      );
    }
    const broker = this.createBroker(this.config);
    this.broker = broker;
    const startedEndpoint = await broker.start();
    if (this.epoch !== myEpoch) {
      await broker.close().catch(() => undefined);
      throw new HermesGatewayError(
        "disconnected",
        "Hermes gateway client disconnected",
      );
    }
    this.endpoint = startedEndpoint;
    return { broker, endpoint: startedEndpoint };
  }

  private async prepareTransportAndTicket(myEpoch: number): Promise<{
    endpoint: GatewayEndpointInfo;
    targetHost: string;
    targetPort: number;
    ticket: string;
  }> {
    let broker = this.broker;
    let endpoint = this.endpoint;
    if (!broker || !endpoint) {
      ({ broker, endpoint } = await this.startFreshBroker(myEpoch));
    }

    let mintResult: TicketMintResult;
    try {
      mintResult = await broker.mintInteractive();
    } catch (error) {
      if (!this.isDeadBrokerError(error)) {
        throw error;
      }
      ({ broker, endpoint } = await this.startFreshBroker(myEpoch));
      mintResult = await broker.mintInteractive();
    }

    if (this.epoch !== myEpoch) {
      throw new HermesGatewayError(
        "disconnected",
        "Hermes gateway client disconnected",
      );
    }

    this.rememberSecret(mintResult.ticket);

    if (this.config.mode === "ssh") {
      if (!this.tunnel || !this.httpTarget) {
        await this.tunnel?.close();
        if (this.epoch !== myEpoch) {
          throw new HermesGatewayError(
            "disconnected",
            "Hermes gateway client disconnected",
          );
        }
        const tunnel = this.createTunnel(this.config, (tunnelError) => {
          this.handleUnexpectedTunnelExit(tunnel, tunnelError);
        });
        this.tunnel = tunnel;
        const { localPort } = await tunnel.start(endpoint.port, endpoint.host);
        if (this.epoch !== myEpoch) {
          await tunnel.close().catch(() => undefined);
          throw new HermesGatewayError(
            "disconnected",
            "Hermes gateway client disconnected",
          );
        }
        this.httpTarget = { host: "127.0.0.1", port: localPort };
      }
      return {
        endpoint,
        targetHost: this.httpTarget.host,
        targetPort: this.httpTarget.port,
        ticket: mintResult.ticket,
      };
    }

    this.httpTarget = { host: endpoint.host, port: endpoint.port };
    return {
      endpoint,
      targetHost: endpoint.host,
      targetPort: endpoint.port,
      ticket: mintResult.ticket,
    };
  }

  private waitForSocketOpen(
    socket: WebSocketLike,
    myEpoch: number,
    abortSignal: AbortSignal,
  ): Promise<void> {
    if (abortSignal.aborted || this.epoch !== myEpoch) {
      this.terminateSocket(socket);
      return Promise.reject(
        new HermesGatewayError(
          "disconnected",
          "Hermes gateway client disconnected",
        ),
      );
    }
    if (socket.readyState === socket.OPEN) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        abortSignal.removeEventListener("abort", onAbort);
        socket.off("open", onOpen);
        socket.off("error", onError);
        socket.off("close", onClose);
      };
      const finishError = (code: string, message: string) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        reject(new HermesGatewayError(code, this.redact(message)));
      };
      const onAbort = () => {
        this.terminateSocket(socket);
        finishError("disconnected", "Hermes gateway connection aborted");
      };
      const onOpen = () => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        if (this.epoch !== myEpoch) {
          reject(
            new HermesGatewayError(
              "disconnected",
              "Hermes gateway client disconnected",
            ),
          );
          return;
        }
        resolve();
      };
      const onError = (error: Error) => {
        finishError(
          "ws_connect_failed",
          `WebSocket connection failed: ${error.message}`,
        );
      };
      const onClose = (code: number, reason: Buffer) => {
        const detail = reason.toString("utf8").trim();
        finishError(
          "ws_connect_failed",
          detail
            ? `WebSocket closed during handshake (${code}: ${detail})`
            : `WebSocket closed during handshake (code ${code})`,
        );
      };
      const timer = setTimeout(() => {
        this.terminateSocket(socket);
        finishError(
          "ws_connect_failed",
          "Timed out connecting to Hermes gateway WebSocket",
        );
      }, this.connectTimeoutMs);
      timer.unref?.();

      abortSignal.addEventListener("abort", onAbort, { once: true });
      socket.once("open", onOpen);
      socket.once("error", onError);
      socket.once("close", onClose);
    });
  }

  private attachLiveSocketHandlers(socket: WebSocketLike, myEpoch: number): void {
    let lastErrorMessage: string | null = null;

    socket.on("message", (data) => {
      if (this.epoch !== myEpoch) {
        return;
      }
      this.handleIncomingMessage(rawDataToString(data));
    });

    socket.on("error", (error) => {
      if (this.epoch !== myEpoch) {
        return;
      }
      lastErrorMessage = this.redact(error.message);
    });

    socket.on("close", (code, reason) => {
      if (this.epoch !== myEpoch) {
        return;
      }
      if (this.activeSocket === socket) {
        this.activeSocket = null;
      }
      const reasonText = reason.toString("utf8").trim();
      const message = this.redact(
        lastErrorMessage ??
          (reasonText
            ? `Hermes gateway disconnected (${code}: ${reasonText})`
            : `Hermes gateway disconnected (code ${code})`),
      );
      this.handleLiveTransportDrop(message, myEpoch);
    });
  }

  private handleUnexpectedTunnelExit(
    tunnel: PortTunnelLike,
    tunnelError: SshTunnelError,
  ): void {
    if (this.tunnel !== tunnel || this.state.kind === "disconnected") {
      return;
    }
    const currentEpoch = this.epoch;
    this.tunnel = null;
    this.httpTarget = null;
    const socket = this.activeSocket;
    this.activeSocket = null;
    this.handleLiveTransportDrop(this.redact(tunnelError.message), currentEpoch);
    if (socket) {
      this.terminateSocket(socket);
    }
  }

  private handleLiveTransportDrop(message: string, myEpoch: number): void {
    if (this.epoch !== myEpoch || this.state.kind === "disconnected") {
      return;
    }
    if (this.state.kind === "error") {
      return;
    }
    const currentAttempt =
      this.state.kind === "connecting" ? this.state.attempt : 1;
    const nextEpoch = (this.epoch += 1);
    this.serverRequestIds.clear();
    this.rejectAllPending(new HermesGatewayError("disconnected", message));
    this.abortInFlightAttempt(
      new HermesGatewayError("connect_failed", message),
    );
    this.scheduleReconnect(currentAttempt, message, nextEpoch);
  }

  private scheduleReconnect(
    attempt: number,
    rawMessage: string,
    myEpoch: number,
  ): void {
    if (this.epoch !== myEpoch || this.state.kind === "disconnected") {
      return;
    }
    if (this.state.kind === "error" && this.state.reconnectTimer) {
      clearTimeout(this.state.reconnectTimer);
    }
    const delayMs = Math.min(
      this.maxReconnectDelayMs,
      this.baseReconnectDelayMs * 2 ** Math.max(0, attempt - 1),
    );
    const retryAt = new Date(Date.now() + delayMs).toISOString();
    const timer = setTimeout(() => {
      if (this.epoch !== myEpoch || this.state.kind === "disconnected") {
        return;
      }
      void this.startConnectAttempt(attempt + 1).catch(() => undefined);
    }, delayMs);
    timer.unref?.();

    this.setState({
      kind: "error",
      attempt,
      reconnectTimer: timer,
      status: {
        kind: "error",
        message: this.redact(rawMessage),
        retryAt,
      },
    });
  }

  private async reattachWatchedSessions(
    socket: WebSocketLike,
    myEpoch: number,
  ): Promise<void> {
    const entries = [...this.watchedSessions.values()];
    if (entries.length === 0) {
      return;
    }
    await Promise.allSettled(
      entries.map(async ({ profile, sessionId }) => {
        if (this.epoch !== myEpoch || socket.readyState !== socket.OPEN) {
          return;
        }
        try {
          const raw = await this.sendRpcOnSocket(socket, "session.resume", {
            profile,
            session_id: sessionId,
          });
          if (this.epoch !== myEpoch) {
            return;
          }
          const snapshot = parseSessionResumeSnapshot(
            raw,
            this.config.connectionId,
            profile,
          );
          if (snapshot.sessionId !== sessionId) {
            this.watchedSessions.delete(sessionKey(profile, sessionId));
            this.watchedSessions.set(
              sessionKey(profile, snapshot.sessionId),
              { profile, sessionId: snapshot.sessionId },
            );
          }
          this.recordResumeMetadata(profile, snapshot.sessionId, raw);
          this.emitEvent({
            kind: "session_event",
            profile,
            sessionId: snapshot.sessionId,
            event: {
              kind: "snapshot",
              profile,
              sessionId: snapshot.sessionId,
              revision: snapshot.revision,
              isRunning: snapshot.isRunning,
              messages: snapshot.messages,
              pendingPrompts: snapshot.pendingPrompts,
            },
          });
        } catch (error) {
          if (this.epoch !== myEpoch || socket.readyState !== socket.OPEN) {
            return;
          }
          const gatewayErr = this.toGatewayError("resume_failed", error);
          this.emitEvent({
            kind: "session_event",
            profile,
            sessionId,
            event: {
              kind: "error",
              profile,
              sessionId,
              message: gatewayErr.message,
            },
          });
        }
      }),
    );
  }

  private handleIncomingMessage(rawText: string): void {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      return;
    }

    const obj = toRecord(parsedJson);
    if (!obj) {
      return;
    }

    if ("id" in obj && !("method" in obj) && ("result" in obj || "error" in obj)) {
      this.handleRpcResponse(obj);
      return;
    }

    this.handlePushFrame(obj);
  }

  private handleRpcResponse(obj: Record<string, unknown>): void {
    const parsed = JsonRpcResponseFrameSchema.safeParse(obj);
    if (!parsed.success || typeof parsed.data.id !== "number") {
      return;
    }
    const waiter = this.pendingRpcs.get(parsed.data.id);
    if (!waiter) {
      return;
    }
    this.pendingRpcs.delete(parsed.data.id);
    clearTimeout(waiter.timer);

    if (parsed.data.error !== undefined) {
      const rpcError = parsed.data.error;
      const reason =
        nonEmpty(rpcError.message) ??
        nonEmpty(rpcError.data?.reason) ??
        "Hermes gateway RPC error";
      waiter.reject(
        new HermesGatewayError("rpc_error", this.redact(reason), {
          rpcCode: rpcError.code,
          data: this.redactErrorData(rpcError.data),
        }),
      );
      return;
    }

    waiter.resolve(parsed.data.result ?? {});
  }

  private handlePushFrame(obj: Record<string, unknown>): void {
    const parsed = EventEnvelopeSchema.safeParse(obj);
    if (!parsed.success) {
      return;
    }
    const frame = parsed.data;
    const isServerRequest =
      frame.id !== undefined &&
      frame.method !== undefined &&
      frame.method !== "event";
    const eventParams =
      frame.method === "event" && frame.params ? frame.params : frame;
    const innerParams = toRecord(eventParams);
    const eventType = isServerRequest
      ? frame.method
      : (nonEmpty(innerParams?.type) ??
          nonEmpty(innerParams?.event) ??
          nonEmpty(frame.type) ??
          nonEmpty(frame.event));

    if (!eventType || eventType === "gateway.ready") {
      return;
    }

    const payload =
      toRecord(innerParams?.payload) ??
      toRecord(frame.payload) ??
      (isServerRequest ? toRecord(frame.params) : null) ??
      {};

    if (eventType === "groups.changed") {
      const roomIds = stringListOrNull(payload.room_ids);
      const broadcastId = nonEmpty(payload.broadcast_id);
      this.emitEvent({
        kind: "groups_changed",
        roomIds,
        ...(broadcastId ? { broadcastId } : {}),
      });
      return;
    }

    if (eventType === "sessions.changed") {
      this.emitEvent({
        kind: "sessions_changed",
        profiles: stringListOrNull(payload.profiles),
      });
      return;
    }

    const sessionId =
      nonEmpty(innerParams?.session_id) ??
      nonEmpty(innerParams?.sessionId) ??
      nonEmpty(payload.session_id) ??
      nonEmpty(payload.sessionId);
    const explicitProfile =
      nonEmpty(innerParams?.profile) ?? nonEmpty(payload.profile);
    const fallbackProfile =
      explicitProfile ??
      (sessionId ? this.findWatchedProfile(sessionId) : undefined) ??
      this.endpoint?.profileId ??
      "default";

    if (sessionId) {
      if (eventType === "session.snapshot" || eventType === "snapshot") {
        this.recordResumeMetadata(fallbackProfile, sessionId, payload);
      }
      this.updateStreamGeneration(
        fallbackProfile,
        sessionId,
        innerParams,
        payload,
      );
    }

    let streamEvent: SessionStreamEvent | null = null;
    try {
      streamEvent = parseSessionStreamFrame(
        obj,
        this.config.connectionId,
        fallbackProfile,
      );
    } catch (error) {
      if (sessionId) {
        const err = this.toGatewayError("protocol_error", error);
        this.emitEvent({
          kind: "session_event",
          profile: fallbackProfile,
          sessionId,
          event: {
            kind: "error",
            profile: fallbackProfile,
            sessionId,
            message: err.message,
          },
        });
      }
      return;
    }

    if (!streamEvent) {
      return;
    }

    if (
      streamEvent.kind === "prompt_pending" &&
      isServerRequest &&
      frame.id !== undefined
    ) {
      this.serverRequestIds.set(
        promptKey(
          streamEvent.profile,
          streamEvent.sessionId,
          streamEvent.prompt.promptId,
        ),
        frame.id,
      );
    }

    if (streamEvent.kind === "prompt_resolved") {
      const key = promptKey(
        streamEvent.profile,
        streamEvent.sessionId,
        streamEvent.promptId,
      );
      this.promptGenerations.delete(key);
      this.serverRequestIds.delete(key);
    }

    this.emitEvent({
      kind: "session_event",
      profile: streamEvent.profile,
      sessionId: streamEvent.sessionId,
      event: streamEvent,
    });
  }

  private async fetchServedProfiles(): Promise<readonly string[] | undefined> {
    const { ticket } = await this.mintHttpTicket();
    try {
      const raw = await this.httpGetJson("/api/status", ticket);
      const parsed = StatusResponseSchema.safeParse(raw);
      if (!parsed.success || !Array.isArray(parsed.data.gateway_shared_with)) {
        return undefined;
      }
      return parsed.data.gateway_shared_with;
    } catch (error) {
      if (error instanceof HermesGatewayError && error.httpStatus === 404) {
        return undefined;
      }
      throw error;
    }
  }

  private async restartBrokerOnly(
    failedBroker: TicketBrokerLike | null,
    expectedEpoch: number,
  ): Promise<TicketBrokerLike> {
    if (this.epoch !== expectedEpoch || this.state.kind !== "connected") {
      throw new HermesGatewayError(
        "not_connected",
        "Hermes gateway client is not connected",
      );
    }
    if (this.broker !== null && this.broker !== failedBroker) {
      return this.broker;
    }
    if (this.brokerRestartPromise) {
      return this.brokerRestartPromise;
    }

    const restartPromise = (async (): Promise<TicketBrokerLike> => {
      if (failedBroker) {
        if (this.broker === failedBroker) {
          this.broker = null;
        }
        await failedBroker.close().catch(() => undefined);
      }
      if (this.epoch !== expectedEpoch || this.state.kind !== "connected") {
        throw new HermesGatewayError(
          "not_connected",
          "Hermes gateway client is not connected",
        );
      }

      const nextBroker = this.createBroker(this.config);
      this.broker = nextBroker;
      try {
        const startedEndpoint = await nextBroker.start();
        if (this.epoch !== expectedEpoch || this.state.kind !== "connected") {
          if (this.broker === nextBroker) {
            this.broker = null;
          }
          await nextBroker.close().catch(() => undefined);
          throw new HermesGatewayError(
            "not_connected",
            "Hermes gateway client is not connected",
          );
        }
        this.endpoint = startedEndpoint;
        return nextBroker;
      } catch (error) {
        if (this.broker === nextBroker) {
          this.broker = null;
        }
        await nextBroker.close().catch(() => undefined);
        throw error;
      }
    })();

    const tracked = restartPromise.finally(() => {
      if (this.brokerRestartPromise === tracked) {
        this.brokerRestartPromise = null;
      }
    });
    this.brokerRestartPromise = tracked;
    return tracked;
  }

  private async mintHttpTicket(profile?: string): Promise<TicketMintResult> {
    if (this.state.kind !== "connected") {
      throw new HermesGatewayError(
        "not_connected",
        "Hermes gateway client is not connected",
      );
    }
    const myEpoch = this.epoch;
    const initialBroker = this.broker;
    if (!initialBroker) {
      try {
        const freshBroker = await this.restartBrokerOnly(null, myEpoch);
        const result = await freshBroker.mintHttp(profile);
        this.rememberSecret(result.ticket);
        return result;
      } catch (error) {
        throw this.toGatewayError("ticket_mint_failed", error);
      }
    }
    try {
      const result = await initialBroker.mintHttp(profile);
      this.rememberSecret(result.ticket);
      return result;
    } catch (error) {
      if (
        this.isDeadBrokerError(error) &&
        this.epoch === myEpoch &&
        this.state.kind === "connected"
      ) {
        try {
          const freshBroker = await this.restartBrokerOnly(initialBroker, myEpoch);
          const retryResult = await freshBroker.mintHttp(profile);
          this.rememberSecret(retryResult.ticket);
          return retryResult;
        } catch (retryError) {
          throw this.toGatewayError("ticket_mint_failed", retryError);
        }
      }
      throw this.toGatewayError("ticket_mint_failed", error);
    }
  }

  private httpGetJson(pathWithQuery: string, ticket: string): Promise<unknown> {
    const target = this.httpTarget;
    if (!target || this.state.kind !== "connected") {
      return Promise.reject(
        new HermesGatewayError(
          "not_connected",
          "Hermes gateway client is not connected",
        ),
      );
    }

    return new Promise<unknown>((resolve, reject) => {
      let settled = false;
      const fail = (
        code: string,
        message: string,
        httpStatus?: number,
      ) => {
        if (settled) {
          return;
        }
        settled = true;
        reject(
          new HermesGatewayError(code, this.redact(message), { httpStatus }),
        );
      };

      const req = http.request(
        {
          host: target.host,
          port: target.port,
          path: pathWithQuery,
          method: "GET",
          headers: {
            "x-hermes-gateway-ticket": ticket,
            accept: "application/json",
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let totalBytes = 0;

          res.on("data", (chunk: Buffer | string) => {
            const buf = Buffer.isBuffer(chunk)
              ? chunk
              : Buffer.from(chunk, "utf8");
            totalBytes += buf.byteLength;
            if (totalBytes > MAX_HTTP_RESPONSE_BYTES) {
              req.destroy();
              fail(
                "http_error",
                `Hermes HTTP response exceeded ${MAX_HTTP_RESPONSE_BYTES} bytes`,
                res.statusCode,
              );
              return;
            }
            chunks.push(buf);
          });

          res.on("error", (error) => {
            fail(
              "http_error",
              `Hermes HTTP GET ${pathWithQuery} stream error: ${error.message}`,
              res.statusCode,
            );
          });

          res.on("close", () => {
            if (!settled && !res.complete) {
              fail(
                "http_error",
                `Hermes HTTP GET ${pathWithQuery} closed prematurely`,
                res.statusCode,
              );
            }
          });

          res.on("end", () => {
            if (settled) {
              return;
            }
            const statusCode = res.statusCode ?? 0;
            const bodyText = Buffer.concat(chunks).toString("utf8");
            if (statusCode < 200 || statusCode >= 300) {
              const snippet = bodyText.trim().slice(0, 500);
              fail(
                "http_error",
                snippet
                  ? `Hermes HTTP ${statusCode} on ${pathWithQuery}: ${snippet}`
                  : `Hermes HTTP ${statusCode} on ${pathWithQuery}`,
                statusCode,
              );
              return;
            }
            try {
              const parsed: unknown = JSON.parse(bodyText);
              settled = true;
              resolve(parsed);
            } catch {
              fail(
                "protocol_error",
                `Hermes HTTP ${pathWithQuery} returned invalid JSON`,
                statusCode,
              );
            }
          });
        },
      );

      req.setTimeout(this.requestTimeoutMs, () => {
        req.destroy();
        fail(
          "timeout",
          `Hermes HTTP GET ${pathWithQuery} timed out after ${this.requestTimeoutMs}ms`,
        );
      });

      req.on("error", (error) => {
        fail("http_error", `Hermes HTTP GET ${pathWithQuery} failed: ${error.message}`);
      });

      req.end();
    });
  }

  private sendRawFrameOnSocket(
    socket: WebSocketLike,
    payload: string,
  ): Promise<void> {
    if (socket.readyState !== socket.OPEN) {
      return Promise.reject(
        new HermesGatewayError(
          "not_connected",
          "Hermes gateway WebSocket is not open",
        ),
      );
    }
    return new Promise<void>((resolve, reject) => {
      try {
        socket.send(payload, (error) => {
          if (error) {
            reject(
              new HermesGatewayError(
                "send_failed",
                this.redact(`Hermes gateway send failed: ${error.message}`),
              ),
            );
            return;
          }
          resolve();
        });
      } catch (error) {
        reject(this.toGatewayError("send_failed", error));
      }
    });
  }

  private sendRpc(
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const socket = this.requireOpenSocket();
    return this.sendRpcOnSocket(socket, method, params);
  }

  private sendRpcOnSocket(
    socket: WebSocketLike,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    if (socket.readyState !== socket.OPEN) {
      return Promise.reject(
        new HermesGatewayError(
          "not_connected",
          "Hermes gateway WebSocket is not open",
        ),
      );
    }

    const id = this.nextRpcId++;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params,
    });

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(id);
        reject(
          new HermesGatewayError(
            "timeout",
            this.redact(
              `Hermes gateway RPC ${method} timed out after ${this.requestTimeoutMs}ms`,
            ),
          ),
        );
      }, this.requestTimeoutMs);
      timer.unref?.();

      this.pendingRpcs.set(id, { timer, resolve, reject });
      try {
        socket.send(payload, (error) => {
          if (!error) {
            return;
          }
          const waiter = this.pendingRpcs.get(id);
          if (!waiter) {
            return;
          }
          this.pendingRpcs.delete(id);
          clearTimeout(waiter.timer);
          waiter.reject(
            new HermesGatewayError(
              "send_failed",
              this.redact(`Hermes gateway RPC ${method} send failed: ${error.message}`),
            ),
          );
        });
      } catch (error) {
        this.pendingRpcs.delete(id);
        clearTimeout(timer);
        reject(this.toGatewayError("send_failed", error));
      }
    });
  }

  private requireOpenSocket(): WebSocketLike {
    if (
      this.state.kind !== "connected" ||
      this.state.socket.readyState !== this.state.socket.OPEN
    ) {
      throw new HermesGatewayError(
        "not_connected",
        "Hermes gateway client is not connected",
      );
    }
    return this.state.socket;
  }

  private setPromptGeneration(
    profile: string,
    sessionId: string,
    promptId: string | undefined,
    generation: number | null | undefined,
  ): void {
    if (!promptId || typeof generation !== "number") {
      return;
    }
    this.promptGenerations.set(
      promptKey(profile, sessionId, promptId),
      generation,
    );
  }

  private recordResumeMetadata(
    profile: string,
    sessionId: string,
    raw: unknown,
  ): void {
    const parsed = RawResumeMetadataSchema.safeParse(raw);
    if (!parsed.success) {
      return;
    }
    const sessionGeneration =
      parsed.data.execution_generation ??
      parsed.data.info?.execution_generation;
    if (typeof sessionGeneration === "number") {
      this.sessionGenerations.set(
        sessionKey(profile, sessionId),
        sessionGeneration,
      );
    }
    const recordPrompt = (
      prompt: z.infer<typeof RawResumePromptMetaSchema>,
    ) => {
      this.setPromptGeneration(
        profile,
        sessionId,
        nonEmpty(prompt.prompt_id),
        prompt.execution_generation,
      );
      this.setPromptGeneration(
        profile,
        sessionId,
        nonEmpty(prompt.request_id),
        prompt.execution_generation,
      );
    };
    for (const prompt of parsed.data.prompts ?? []) {
      recordPrompt(prompt);
    }
    if (parsed.data.pending_approval) {
      recordPrompt(parsed.data.pending_approval);
    }
    if (parsed.data.pending_clarify) {
      recordPrompt(parsed.data.pending_clarify);
    }
    for (const req of parsed.data.open_requests ?? []) {
      const generation =
        req.params?.execution_generation ?? req.execution_generation;
      const reqId = typeof req.id === "number" ? String(req.id) : nonEmpty(req.id);
      this.setPromptGeneration(profile, sessionId, reqId, generation);
      this.setPromptGeneration(
        profile,
        sessionId,
        nonEmpty(req.params?.prompt_id),
        generation,
      );
      this.setPromptGeneration(
        profile,
        sessionId,
        nonEmpty(req.params?.request_id),
        generation,
      );
    }
  }

  private updateStreamGeneration(
    profile: string,
    sessionId: string,
    params: Record<string, unknown> | null,
    payload: Record<string, unknown>,
  ): void {
    const generation =
      typeof payload.execution_generation === "number" &&
      Number.isInteger(payload.execution_generation)
        ? payload.execution_generation
        : typeof params?.execution_generation === "number" &&
            Number.isInteger(params.execution_generation)
          ? params.execution_generation
          : undefined;
    if (generation === undefined) {
      return;
    }
    this.sessionGenerations.set(sessionKey(profile, sessionId), generation);
    const pid = nonEmpty(payload.prompt_id) ?? nonEmpty(payload.request_id);
    if (pid) {
      this.promptGenerations.set(
        promptKey(profile, sessionId, pid),
        generation,
      );
    }
  }

  private resolveExecutionGeneration(
    profile: string,
    sessionId: string,
    promptId: string,
  ): number {
    return (
      this.promptGenerations.get(promptKey(profile, sessionId, promptId)) ??
      this.sessionGenerations.get(sessionKey(profile, sessionId)) ??
      1
    );
  }

  private findWatchedProfile(sessionId: string): string | undefined {
    for (const entry of this.watchedSessions.values()) {
      if (entry.sessionId === sessionId) {
        return entry.profile;
      }
    }
    return undefined;
  }

  private abortInFlightAttempt(error: HermesGatewayError): void {
    const attempt = this.inFlightAttempt;
    this.inFlightAttempt = null;
    attempt?.abort(error);
  }

  private rejectAllPending(error: HermesGatewayError): void {
    for (const waiter of this.pendingRpcs.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pendingRpcs.clear();
  }

  private async closeTransport(): Promise<void> {
    this.serverRequestIds.clear();
    const socket = this.activeSocket;
    this.activeSocket = null;
    if (socket) {
      socket.removeAllListeners();
      this.terminateSocket(socket);
    }
    await this.resetBrokerAndTunnel();
  }

  private async resetBrokerAndTunnel(): Promise<void> {
    const tunnel = this.tunnel;
    const broker = this.broker;
    this.tunnel = null;
    this.broker = null;
    this.brokerRestartPromise = null;
    this.endpoint = null;
    this.httpTarget = null;
    await Promise.allSettled([
      tunnel ? tunnel.close() : Promise.resolve(),
      broker ? broker.close() : Promise.resolve(),
    ]);
  }

  private terminateSocket(socket: WebSocketLike): void {
    try {
      if (socket.readyState === socket.CLOSED) {
        return;
      }
      // ws emits 'error' on process.nextTick when aborting a CONNECTING handshake.
      const swallowLateError = () => undefined;
      socket.on("error", swallowLateError);
      socket.once("close", () => {
        socket.off("error", swallowLateError);
      });
      if (socket.readyState === socket.OPEN) {
        socket.close(1000, "client disconnect");
      } else {
        socket.terminate();
      }
    } catch {
      // Ignore errors closing an already-terminated socket.
    }
  }

  private isDeadBrokerError(error: unknown): boolean {
    if (error instanceof HermesTicketError) {
      return error.code === "closed" || error.code === "process_exited";
    }
    return false;
  }

  private rememberSecret(ticket: string): void {
    if (!ticket) {
      return;
    }
    if (
      !this.mintedSecrets.has(ticket) &&
      this.mintedSecrets.size >= MAX_TRACKED_SECRETS
    ) {
      const oldest = this.mintedSecrets.values().next().value;
      if (oldest !== undefined) {
        this.mintedSecrets.delete(oldest);
      }
    }
    this.mintedSecrets.add(ticket);
  }

  private redact(text: string): string {
    return redactSecrets(text, [...this.mintedSecrets]);
  }

  private redactUnknownValue(
    value: unknown,
    seen: WeakSet<object>,
  ): unknown {
    if (typeof value === "string") {
      return this.redact(value);
    }
    if (typeof value !== "object" || value === null) {
      return value;
    }
    if (seen.has(value)) {
      return "[Circular]";
    }
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        return value.map((item) => this.redactUnknownValue(item, seen));
      }
      const sanitized: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value)) {
        sanitized[this.redact(key)] = this.redactUnknownValue(entry, seen);
      }
      return sanitized;
    } finally {
      seen.delete(value);
    }
  }

  private redactErrorData(
    data: Record<string, unknown> | undefined,
  ): Record<string, unknown> | undefined {
    if (!data) {
      return undefined;
    }
    const seen = new WeakSet<object>();
    seen.add(data);
    const sanitized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      sanitized[this.redact(key)] = this.redactUnknownValue(value, seen);
    }
    return sanitized;
  }

  private toGatewayError(fallbackCode: string, error: unknown): HermesGatewayError {
    if (error instanceof HermesGatewayError) {
      return new HermesGatewayError(error.code, this.redact(error.message), {
        rpcCode: error.rpcCode,
        httpStatus: error.httpStatus,
        data: this.redactErrorData(error.data),
      });
    }
    if (error instanceof HermesTicketError) {
      return new HermesGatewayError(error.code, this.redact(error.message));
    }
    const rawMessage = error instanceof Error ? error.message : String(error);
    return new HermesGatewayError(fallbackCode, this.redact(rawMessage));
  }

  private setState(next: ClientState): void {
    const prevStatus = this.state.status;
    this.state = next;
    if (
      prevStatus.kind === next.status.kind &&
      JSON.stringify(prevStatus) === JSON.stringify(next.status)
    ) {
      return;
    }
    for (const listener of [...this.statusListeners]) {
      listener(next.status);
    }
  }

  private emitEvent(event: HermesGatewayEvent): void {
    for (const listener of [...this.eventListeners]) {
      listener(event);
    }
  }
}
