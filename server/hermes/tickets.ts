import { spawn, type SpawnOptions } from "node:child_process";
import readline from "node:readline";
import type { Readable, Writable } from "node:stream";
import { z } from "zod";

const MAX_STDERR_TAIL_BYTES = 2048;
const MAX_TRACKED_SECRETS = 5000;
const DEFAULT_HELLO_TIMEOUT_MS = 20_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_CLOSE_GRACE_MS = 1500;
const EXIT_CLOSE_FALLBACK_MS = 25;

/** Minimal structural child-process contract needed by Hermes transport supervisors. */
export interface SpawnedChildProcess {
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  readonly killed: boolean;
  kill(signal?: NodeJS.Signals | number): boolean;
  once(event: "error", listener: (error: Error) => void): unknown;
  once(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
  once(
    event: "close",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
  on(
    event: "close",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
  removeListener?(
    event: "exit" | "close",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
}

export type SpawnProcessFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => SpawnedChildProcess;

/** Normalized gateway endpoint returned by the ticket broker hello handshake. */
export interface GatewayEndpointInfo {
  host: string;
  port: number;
  profileId?: string;
  instanceId?: string;
}

/** Single-use ticket credential minted in memory for WebSocket or HTTP auth. */
export interface TicketMintResult {
  ticket: string;
  expiresInSeconds: number;
}

export interface TicketsCommandConfig {
  mode: "ssh" | "local";
  sshHost: string;
  sshCommand?: string;
  hermesCommand?: string;
}

export interface HermesTicketBrokerOptions extends TicketsCommandConfig {
  readonly spawnProcess?: SpawnProcessFn;
  readonly helloTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly closeGraceMs?: number;
}

/** Typed failure raised by `HermesTicketBroker` with secret-redacted messages. */
export class HermesTicketError extends Error {
  readonly code: string;
  readonly reasonCode?: string;

  constructor(code: string, message: string, reasonCode?: string) {
    super(message);
    this.name = "HermesTicketError";
    this.code = code;
    if (reasonCode !== undefined) {
      this.reasonCode = reasonCode;
    }
  }
}

const DirectEndpointSchema = z.object({
  host: z.string().trim().min(1),
  port: z.number().int().min(1).max(65535),
  profileId: z.string().min(1).optional(),
  instanceId: z.string().min(1).optional(),
  profile_id: z.string().min(1).optional(),
  instance_id: z.string().min(1).optional(),
});

const OriginEndpointSchema = z.object({
  api_origin: z.string().trim().min(1),
  profileId: z.string().min(1).optional(),
  instanceId: z.string().min(1).optional(),
  profile_id: z.string().min(1).optional(),
  instance_id: z.string().min(1).optional(),
});

const RawEndpointSchema = z.union([DirectEndpointSchema, OriginEndpointSchema]);

const HelloSuccessSchema = z.object({
  type: z.literal("hello"),
  protocol: z.literal(1),
  endpoint: RawEndpointSchema,
});

const HelloErrorSchema = z.object({
  type: z.literal("error"),
  error: z
    .object({
      code: z.string().min(1).optional(),
      reason_code: z.string().nullable().optional(),
      message: z.string().optional(),
    })
    .optional(),
  message: z.string().optional(),
});

const InitialFrameSchema = z.discriminatedUnion("type", [
  HelloSuccessSchema,
  HelloErrorSchema,
]);

const TicketReplySuccessSchema = z.object({
  id: z.union([z.number().int(), z.string()]),
  ok: z.literal(true),
  ticket: z.string().min(1),
  expires_in: z.number().nonnegative(),
});

const TicketReplyErrorSchema = z.object({
  id: z.union([z.number().int(), z.string()]).nullable(),
  ok: z.literal(false),
  error: z.object({
    code: z.string().min(1),
    message: z.string().optional(),
  }),
});

const TicketReplySchema = z.discriminatedUnion("ok", [
  TicketReplySuccessSchema,
  TicketReplyErrorSchema,
]);

interface PendingMintRequest {
  readonly timer: ReturnType<typeof setTimeout>;
  readonly resolve: (result: TicketMintResult) => void;
  readonly reject: (error: HermesTicketError) => void;
}

type BrokerState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "starting";
      readonly child: SpawnedChildProcess;
      readonly rl: readline.Interface;
      readonly promise: Promise<GatewayEndpointInfo>;
    }
  | {
      readonly kind: "ready";
      readonly child: SpawnedChildProcess;
      readonly rl: readline.Interface;
      readonly endpoint: GatewayEndpointInfo;
    }
  | { readonly kind: "closing"; readonly promise: Promise<void> }
  | { readonly kind: "closed"; readonly reason: string };

/** Resolves an optional command setting, treating empty/whitespace strings as omitted. */
export function resolveCommandOverride(
  value: string | undefined,
  fallback: string,
): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : fallback;
}

/** Default Node `child_process.spawn` adapter matching `SpawnProcessFn`. */
export function defaultSpawnProcess(
  command: string,
  args: readonly string[],
  options: SpawnOptions,
): SpawnedChildProcess {
  return spawn(command, [...args], options);
}

/** Formats a human-readable termination reason from child exit code or signal. */
export function formatChildExitMessage(
  subject: string,
  code: number | null,
  signal: NodeJS.Signals | null,
): string {
  if (signal) {
    return `${subject} exited via signal ${signal}`;
  }
  if (code !== null) {
    return `${subject} exited with code ${code}`;
  }
  return `${subject} exited unexpectedly`;
}

export interface ChildTerminationMonitor {
  hasExited(): boolean;
  hasClosed(): boolean;
  notifyStdoutClosed(): void;
  dispose(): void;
}

/** Coordinates `error`, `exit`, `close`, and optional `stdout` EOF so stderr drains before error reporting. */
export function attachChildTerminationMonitor(
  child: SpawnedChildProcess,
  options: {
    readonly subject: string;
    readonly isActive: () => boolean;
    readonly onTerminated: (detail: string) => void;
    readonly fallbackDelayMs?: number;
  },
): ChildTerminationMonitor {
  const fallbackDelayMs = options.fallbackDelayMs ?? EXIT_CLOSE_FALLBACK_MS;
  let exited = false;
  let closed = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

  const clearFallback = () => {
    if (fallbackTimer) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
  };

  const finalize = (detail: string) => {
    clearFallback();
    if (closed) {
      return;
    }
    closed = true;
    exited = true;
    if (options.isActive()) {
      options.onTerminated(detail);
    }
  };

  const scheduleFallback = (detail: string) => {
    clearFallback();
    fallbackTimer = setTimeout(() => {
      fallbackTimer = null;
      finalize(detail);
    }, fallbackDelayMs);
    fallbackTimer.unref?.();
  };

  child.on("error", (error) => {
    finalize(`${options.subject} process error: ${error.message}`);
  });

  child.on("exit", (code, signal) => {
    exited = true;
    if (!closed && options.isActive()) {
      scheduleFallback(formatChildExitMessage(options.subject, code, signal));
    }
  });

  child.on("close", (code, signal) => {
    finalize(formatChildExitMessage(options.subject, code, signal));
  });

  return {
    hasExited: () => exited,
    hasClosed: () => closed,
    notifyStdoutClosed: () => {
      if (!exited && !closed && !fallbackTimer && options.isActive()) {
        scheduleFallback(`${options.subject} stdout closed unexpectedly`);
      }
    },
    dispose: () => {
      clearFallback();
    },
  };
}

/** Collects a bounded trailing window of child stderr text without retaining unbounded logs. */
export function createStderrTailCollector(stderr: Readable | null): () => string {
  let tail = "";
  stderr?.on("data", (chunk: unknown) => {
    const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    tail = `${tail}${text}`.slice(-MAX_STDERR_TAIL_BYTES);
  });
  return () => tail.trim();
}

function waitForChildExit(
  child: SpawnedChildProcess,
  timeoutMs: number,
  isClosed: () => boolean,
): Promise<boolean> {
  if (isClosed() || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const onDone = () => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      child.removeListener?.("exit", onDone);
      child.removeListener?.("close", onDone);
      resolve(true);
    };
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      child.removeListener?.("exit", onDone);
      child.removeListener?.("close", onDone);
      resolve(false);
    }, timeoutMs);
    timer.unref?.();
    child.once("exit", onDone);
    child.once("close", onDone);
  });
}

/** Shuts down a spawned process gracefully (`stdin.end` optional, then `SIGTERM`, then `SIGKILL`). */
export async function terminateChildProcess(
  child: SpawnedChildProcess,
  options: {
    readonly graceMs: number;
    readonly endStdin?: boolean;
    readonly isClosed?: () => boolean;
  },
): Promise<void> {
  const isClosed = options.isClosed ?? (() => false);
  if (isClosed() || child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  if (options.endStdin) {
    try {
      child.stdin?.end();
    } catch {
      // Ignore broken pipe while shutting down.
    }
    if (await waitForChildExit(child, options.graceMs, isClosed)) {
      return;
    }
  }

  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
  if (await waitForChildExit(child, options.graceMs, isClosed)) {
    return;
  }

  try {
    child.kill("SIGKILL");
  } catch {
    // Child already exited between grace expiry and SIGKILL.
  }
  await waitForChildExit(child, options.graceMs, isClosed);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseApiOrigin(apiOrigin: string): { host: string; port: number } | null {
  let parsed: URL;
  try {
    parsed = new URL(apiOrigin);
  } catch {
    return null;
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    !parsed.hostname ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    !parsed.port
  ) {
    return null;
  }
  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  const host =
    parsed.hostname.startsWith("[") && parsed.hostname.endsWith("]")
      ? parsed.hostname.slice(1, -1)
      : parsed.hostname;
  if (!host) {
    return null;
  }
  return { host, port };
}

function toGatewayEndpointInfo(
  raw: z.infer<typeof RawEndpointSchema>,
): GatewayEndpointInfo | null {
  const hostPort = "host" in raw
    ? { host: raw.host, port: raw.port }
    : parseApiOrigin(raw.api_origin);
  if (!hostPort) {
    return null;
  }
  const info: GatewayEndpointInfo = {
    host: hostPort.host,
    port: hostPort.port,
  };
  const profileId = raw.profileId ?? raw.profile_id;
  const instanceId = raw.instanceId ?? raw.instance_id;
  if (profileId !== undefined) {
    info.profileId = profileId;
  }
  if (instanceId !== undefined) {
    info.instanceId = instanceId;
  }
  return info;
}

function parseJsonLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** Scrubs every non-empty secret string from text in one longest-match-first pass. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  const uniqueSecrets = Array.from(
    new Set(secrets.filter((secret) => secret.length > 0)),
  ).sort((a, b) => b.length - a.length);
  if (uniqueSecrets.length === 0 || text.length === 0) {
    return text;
  }
  const pattern = new RegExp(uniqueSecrets.map(escapeRegExp).join("|"), "g");
  return text.replace(pattern, "[REDACTED]");
}

/** Validates an SSH host alias/destination to block empty values and SSH option injection. */
export function validateSshHost<E extends Error>(
  rawHost: string,
  createError: (message: string) => E,
): string {
  const sshHost = rawHost.trim();
  if (!sshHost) {
    throw createError("sshHost must be non-empty in ssh mode");
  }
  if (sshHost.startsWith("-") || /\s/.test(sshHost)) {
    throw createError("sshHost must not start with '-' or contain whitespace");
  }
  return sshHost;
}

const REMOTE_HERMES_PATH_PREFIX =
  "$HOME/.local/bin:$HOME/.hermes/hermes-agent/.hermes/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin";

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** Resolves the command and arguments used to launch `hermes gateway tickets --serve`. */
export function buildTicketsCommand(config: TicketsCommandConfig): {
  command: string;
  args: string[];
} {
  const hermesCommand = resolveCommandOverride(config.hermesCommand, "hermes");
  if (/[\0\r\n]/.test(hermesCommand)) {
    throw new HermesTicketError(
      "invalid_request",
      "hermesCommand must not contain control characters",
    );
  }
  if (config.mode === "local") {
    return {
      command: hermesCommand,
      args: ["gateway", "tickets", "--serve"],
    };
  }
  const sshHost = validateSshHost(
    config.sshHost,
    (message) => new HermesTicketError("invalid_request", message),
  );
  const sshCommand = resolveCommandOverride(config.sshCommand, "ssh");
  const remoteCommand = `sh -c 'PATH="${REMOTE_HERMES_PATH_PREFIX}:$PATH"; exec "$1" gateway tickets --serve' _ ${shellSingleQuote(hermesCommand)}`;
  return {
    command: sshCommand,
    args: [
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "ControlMaster=no",
      "-o",
      "ControlPath=none",
      "-o",
      "ControlPersist=no",
      "-o",
      "ServerAliveInterval=15",
      "-o",
      "ServerAliveCountMax=3",
      sshHost,
      remoteCommand,
    ],
  };
}

/** Long-lived JSON-lines broker that mints single-use Hermes tickets in server memory. */
export class HermesTicketBroker {
  private readonly config: TicketsCommandConfig;
  private readonly spawnProcess: SpawnProcessFn;
  private readonly helloTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly closeGraceMs: number;
  private readonly mintedSecrets = new Set<string>();
  private readonly pending = new Map<number, PendingMintRequest>();
  private state: BrokerState = { kind: "idle" };
  private nextRequestId = 1;
  private getStderrTail: () => string = () => "";
  private activeChild: SpawnedChildProcess | null = null;
  private activeRl: readline.Interface | null = null;
  private terminationMonitor: ChildTerminationMonitor | null = null;
  private rejectHello: ((error: HermesTicketError) => void) | null = null;
  private resolveHello: ((endpoint: GatewayEndpointInfo) => void) | null = null;

  constructor(options: HermesTicketBrokerOptions) {
    this.config = {
      mode: options.mode,
      sshHost: options.sshHost,
      sshCommand: options.sshCommand,
      hermesCommand: options.hermesCommand,
    };
    this.spawnProcess = options.spawnProcess ?? defaultSpawnProcess;
    this.helloTimeoutMs = options.helloTimeoutMs ?? DEFAULT_HELLO_TIMEOUT_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.closeGraceMs = options.closeGraceMs ?? DEFAULT_CLOSE_GRACE_MS;
  }

  /** Spawns `hermes gateway tickets --serve` and resolves after reading the hello endpoint. */
  async start(): Promise<GatewayEndpointInfo> {
    if (this.state.kind === "ready") {
      return this.state.endpoint;
    }
    if (this.state.kind === "starting") {
      return this.state.promise;
    }
    if (this.state.kind === "closing" || this.state.kind === "closed") {
      throw new HermesTicketError("closed", "Ticket broker is closed");
    }

    const { command, args } = buildTicketsCommand(this.config);
    const child = this.spawnProcess(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
    });
    if (!child.stdin || !child.stdout) {
      this.cleanupBrokenSpawn(child);
      const err = new HermesTicketError(
        "protocol_error",
        "Ticket broker process did not expose piped stdin/stdout",
      );
      this.state = { kind: "closed", reason: err.message };
      throw err;
    }

    this.activeChild = child;
    this.getStderrTail = createStderrTailCollector(child.stderr);

    const rl = readline.createInterface({
      input: child.stdout,
      crlfDelay: Infinity,
    });
    this.activeRl = rl;

    // Prevent unhandled 'error' crashes if the child closes stdin before a write finishes.
    child.stdin.on("error", () => undefined);

    const helloPromise = new Promise<GatewayEndpointInfo>((resolve, reject) => {
      let settled = false;
      const helloTimer = setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        const err = new HermesTicketError(
          "timeout",
          this.withStderr("Timed out waiting for Hermes ticket broker hello"),
        );
        reject(err);
        void this.failAndClose(err);
      }, this.helloTimeoutMs);
      helloTimer.unref?.();

      this.resolveHello = (endpoint: GatewayEndpointInfo) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(helloTimer);
        this.resolveHello = null;
        this.rejectHello = null;
        resolve(endpoint);
      };

      this.rejectHello = (error: HermesTicketError) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(helloTimer);
        this.resolveHello = null;
        this.rejectHello = null;
        reject(error);
      };
    });

    this.state = {
      kind: "starting",
      child,
      rl,
      promise: helloPromise,
    };

    const monitor = attachChildTerminationMonitor(child, {
      subject: "Ticket broker",
      isActive: () =>
        this.state.kind === "starting" || this.state.kind === "ready",
      onTerminated: (detail) => {
        this.handleProcessEnded(detail);
      },
    });
    this.terminationMonitor = monitor;

    rl.on("line", (line) => {
      this.handleStdoutLine(line);
    });
    rl.on("close", () => {
      monitor.notifyStdoutClosed();
    });

    return helloPromise;
  }

  /** Mints a host-scoped WebSocket ticket without a `profile` key. */
  async mintInteractive(): Promise<TicketMintResult> {
    return this.sendMintRequest({ purpose: "interactive" });
  }

  /** Mints a `native-http` ticket, optionally routed to a sibling Hermes profile. */
  async mintHttp(profile?: string): Promise<TicketMintResult> {
    const trimmed = profile?.trim();
    if (trimmed) {
      return this.sendMintRequest({
        purpose: "native-http",
        profile: trimmed,
      });
    }
    return this.sendMintRequest({ purpose: "native-http" });
  }

  /** Closes stdin, terminates the broker child if still running, and rejects pending requests. */
  async close(): Promise<void> {
    if (this.state.kind === "closed") {
      return;
    }
    if (this.state.kind === "closing") {
      return this.state.promise;
    }
    if (this.state.kind === "idle") {
      this.state = { kind: "closed", reason: "closed" };
      return;
    }

    const closeError = new HermesTicketError("closed", "Ticket broker closed");
    const child = this.activeChild;
    const rl = this.activeRl;
    const monitor = this.terminationMonitor;

    let resolveClose: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => {
      resolveClose = resolve;
    });
    this.state = { kind: "closing", promise };

    monitor?.dispose();
    this.rejectAllPending(closeError);
    this.rejectHello?.(closeError);
    rl?.close();

    if (child) {
      await terminateChildProcess(child, {
        graceMs: this.closeGraceMs,
        endStdin: true,
        isClosed: () => monitor?.hasExited() ?? false,
      });
    }
    this.activeChild = null;
    this.activeRl = null;
    this.terminationMonitor = null;
    this.state = { kind: "closed", reason: "closed" };
    resolveClose();
  }

  private async sendMintRequest(
    payload:
      | { readonly purpose: "interactive" }
      | { readonly purpose: "native-http"; readonly profile?: string },
  ): Promise<TicketMintResult> {
    if (this.state.kind === "idle" || this.state.kind === "starting") {
      throw new HermesTicketError("not_started", "Ticket broker has not started");
    }
    if (this.state.kind === "closing" || this.state.kind === "closed") {
      throw new HermesTicketError("closed", "Ticket broker is closed");
    }

    const child = this.state.child;
    const stdin = child.stdin;
    if (!stdin) {
      throw new HermesTicketError(
        "process_exited",
        "Ticket broker stdin is unavailable",
      );
    }

    const id = this.nextRequestId++;
    const line = JSON.stringify({ id, ...payload }) + "\n";

    return new Promise<TicketMintResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new HermesTicketError(
            "timeout",
            this.redact(`Timed out waiting for ticket reply (id=${id})`),
          ),
        );
      }, this.requestTimeoutMs);
      timer.unref?.();

      this.pending.set(id, { timer, resolve, reject });
      try {
        stdin.write(line);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        const detail = error instanceof Error ? error.message : String(error);
        reject(
          new HermesTicketError(
            "process_exited",
            this.redact(`Failed to write ticket request: ${detail}`),
          ),
        );
      }
    });
  }

  private handleStdoutLine(rawLine: string): void {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      return;
    }

    const parsedJson = parseJsonLine(trimmed);
    if (this.state.kind === "starting") {
      this.handleInitialFrame(parsedJson);
      return;
    }
    if (this.state.kind !== "ready") {
      return;
    }

    const replyResult = TicketReplySchema.safeParse(parsedJson);
    if (!replyResult.success) {
      const err = new HermesTicketError(
        "protocol_error",
        this.redact("Received malformed JSON reply from Hermes ticket broker"),
      );
      this.rejectAllPending(err);
      void this.failAndClose(err);
      return;
    }

    const reply = replyResult.data;
    if (reply.ok) {
      this.rememberSecret(reply.ticket);
    }

    if (typeof reply.id !== "number") {
      return;
    }
    const waiter = this.pending.get(reply.id);
    if (!waiter) {
      return;
    }

    this.pending.delete(reply.id);
    clearTimeout(waiter.timer);

    if (reply.ok) {
      waiter.resolve({
        ticket: reply.ticket,
        expiresInSeconds: reply.expires_in,
      });
      return;
    }

    const message = this.redact(reply.error.message ?? reply.error.code);
    waiter.reject(new HermesTicketError(reply.error.code, message));
  }

  private handleInitialFrame(parsedJson: unknown): void {
    const parsed = InitialFrameSchema.safeParse(parsedJson);
    if (!parsed.success) {
      const err = new HermesTicketError(
        "protocol_error",
        this.withStderr("Hermes ticket broker sent an invalid hello frame"),
      );
      this.rejectHello?.(err);
      void this.failAndClose(err);
      return;
    }

    const frame = parsed.data;
    if (frame.type === "error") {
      const code = frame.error?.code ?? "gateway_error";
      const reasonCode = frame.error?.reason_code ?? undefined;
      const rawMessage =
        frame.error?.message ?? frame.message ?? "Hermes ticket broker error";
      const err = new HermesTicketError(
        code,
        this.redact(rawMessage),
        reasonCode,
      );
      this.rejectHello?.(err);
      void this.failAndClose(err);
      return;
    }

    const endpoint = toGatewayEndpointInfo(frame.endpoint);
    if (!endpoint) {
      const err = new HermesTicketError(
        "protocol_error",
        this.withStderr("Hermes ticket broker hello contained an invalid endpoint"),
      );
      this.rejectHello?.(err);
      void this.failAndClose(err);
      return;
    }

    if (this.state.kind !== "starting") {
      return;
    }
    this.state = {
      kind: "ready",
      child: this.state.child,
      rl: this.state.rl,
      endpoint,
    };
    this.resolveHello?.(endpoint);
  }

  private handleProcessEnded(rawReason: string): void {
    if (this.state.kind === "closing" || this.state.kind === "closed") {
      return;
    }

    const message = this.withStderr(rawReason);
    const err = new HermesTicketError("process_exited", message);
    this.rejectHello?.(err);
    this.rejectAllPending(err);
    this.activeRl?.close();
    this.activeChild = null;
    this.activeRl = null;
    this.terminationMonitor = null;
    this.state = { kind: "closed", reason: message };
  }

  private async failAndClose(error: HermesTicketError): Promise<void> {
    if (this.state.kind === "closing" || this.state.kind === "closed") {
      return;
    }
    let resolveClosing: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => {
      resolveClosing = resolve;
    });
    this.state = { kind: "closing", promise };

    const monitor = this.terminationMonitor;
    monitor?.dispose();
    this.rejectAllPending(error);
    const child = this.activeChild;
    this.activeRl?.close();
    if (child) {
      await terminateChildProcess(child, {
        graceMs: this.closeGraceMs,
        endStdin: true,
        isClosed: () => monitor?.hasExited() ?? false,
      });
    }
    this.activeChild = null;
    this.activeRl = null;
    this.terminationMonitor = null;
    this.state = { kind: "closed", reason: error.message };
    resolveClosing();
  }

  private rejectAllPending(error: HermesTicketError): void {
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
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
    return redactSecrets(text, Array.from(this.mintedSecrets));
  }

  private withStderr(prefix: string): string {
    const stderr = this.getStderrTail();
    const combined = stderr ? `${prefix}: ${stderr}` : prefix;
    return this.redact(combined);
  }

  private cleanupBrokenSpawn(child: SpawnedChildProcess): void {
    try {
      child.stdin?.end();
    } catch {
      // Ignore broken pipe while cleaning up failed startup.
    }
    try {
      child.kill("SIGTERM");
    } catch {
      // Child may already be dead.
    }
  }
}
