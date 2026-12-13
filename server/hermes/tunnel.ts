import net from "node:net";
import {
  attachChildTerminationMonitor,
  createStderrTailCollector,
  defaultSpawnProcess,
  resolveCommandOverride,
  terminateChildProcess,
  validateSshHost,
  type ChildTerminationMonitor,
  type SpawnedChildProcess,
  type SpawnProcessFn,
} from "./tickets.js";

const DEFAULT_READINESS_TIMEOUT_MS = 15_000;
const DEFAULT_PROBE_INTERVAL_MS = 50;
const DEFAULT_PROBE_CONNECT_TIMEOUT_MS = 250;
const DEFAULT_CLOSE_GRACE_MS = 1500;

export interface SshPortTunnelOptions {
  readonly sshHost: string;
  readonly sshCommand?: string;
  readonly remoteHost?: string;
  readonly allocatePort?: () => Promise<number>;
  readonly spawnProcess?: SpawnProcessFn;
  readonly probePort?: (
    host: string,
    port: number,
    timeoutMs: number,
  ) => Promise<boolean>;
  readonly readinessTimeoutMs?: number;
  readonly probeIntervalMs?: number;
  readonly probeConnectTimeoutMs?: number;
  readonly closeGraceMs?: number;
  readonly onExit?: (error: SshTunnelError) => void;
}

/** Typed failure raised by `SshPortTunnel` for invalid config, early exit, or timeout. */
export class SshTunnelError extends Error {
  readonly code:
    | "invalid_config"
    | "tunnel_exited"
    | "readiness_timeout"
    | "closed";

  constructor(
    code: "invalid_config" | "tunnel_exited" | "readiness_timeout" | "closed",
    message: string,
  ) {
    super(message);
    this.name = "SshTunnelError";
    this.code = code;
  }
}

type TunnelState =
  | { readonly kind: "idle" }
  | { readonly kind: "starting"; readonly promise: Promise<{ localPort: number }> }
  | {
      readonly kind: "running";
      readonly child: SpawnedChildProcess;
      readonly localPort: number;
      readonly remotePort: number;
    }
  | { readonly kind: "closing"; readonly promise: Promise<void> }
  | { readonly kind: "closed" };

function formatForwardTargetHost(host: string): string {
  const trimmed = host.trim();
  if (trimmed.includes(":") && !trimmed.startsWith("[")) {
    return `[${trimmed}]`;
  }
  return trimmed;
}

function probeLoopbackTcp(
  host: string,
  port: number,
  timeoutMs: number,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const settle = (ready: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(ready);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => settle(true));
    socket.once("timeout", () => settle(false));
    socket.once("error", () => settle(false));
  });
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Allocates an available ephemeral TCP port bound to `127.0.0.1` and releases it. */
export function allocateLoopbackPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.unref();

    server.once("error", (error) => {
      reject(error);
    });

    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string" || address.port <= 0) {
        server.close(() => {
          reject(
            new SshTunnelError(
              "invalid_config",
              "Failed to allocate loopback port on 127.0.0.1",
            ),
          );
        });
        return;
      }
      const allocatedPort = address.port;
      server.close((closeError) => {
        if (closeError) {
          reject(closeError);
          return;
        }
        resolve(allocatedPort);
      });
    });
  });
}

/** Supervises an SSH local port-forward (`-L`) to `127.0.0.1:<remotePort>` on `sshHost`. */
export class SshPortTunnel {
  private readonly sshHost: string;
  private readonly sshCommand: string;
  private readonly remoteHost: string;
  private readonly allocatePort: () => Promise<number>;
  private readonly spawnProcess: SpawnProcessFn;
  private readonly probePort: (
    host: string,
    port: number,
    timeoutMs: number,
  ) => Promise<boolean>;
  private readonly readinessTimeoutMs: number;
  private readonly probeIntervalMs: number;
  private readonly probeConnectTimeoutMs: number;
  private readonly closeGraceMs: number;
  private readonly onExit?: (error: SshTunnelError) => void;
  private state: TunnelState = { kind: "idle" };
  private activeChild: SpawnedChildProcess | null = null;
  private terminationMonitor: ChildTerminationMonitor | null = null;
  private getStderrTail: () => string = () => "";
  private startupAbort: AbortController | null = null;

  constructor(options: SshPortTunnelOptions) {
    this.sshHost = options.sshHost.trim();
    this.sshCommand = resolveCommandOverride(options.sshCommand, "ssh");
    this.remoteHost = formatForwardTargetHost(options.remoteHost ?? "127.0.0.1");
    this.allocatePort = options.allocatePort ?? allocateLoopbackPort;
    this.spawnProcess = options.spawnProcess ?? defaultSpawnProcess;
    this.probePort = options.probePort ?? probeLoopbackTcp;
    this.readinessTimeoutMs =
      options.readinessTimeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS;
    this.probeIntervalMs = options.probeIntervalMs ?? DEFAULT_PROBE_INTERVAL_MS;
    this.probeConnectTimeoutMs =
      options.probeConnectTimeoutMs ?? DEFAULT_PROBE_CONNECT_TIMEOUT_MS;
    this.closeGraceMs = options.closeGraceMs ?? DEFAULT_CLOSE_GRACE_MS;
    this.onExit = options.onExit;
  }

  /** Spawns the SSH tunnel and resolves with `{ localPort }` once TCP loopback accepts connections. */
  async start(
    remotePort: number,
    remoteHost?: string,
  ): Promise<{ localPort: number }> {
    validateSshHost(
      this.sshHost,
      (message) => new SshTunnelError("invalid_config", message),
    );
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
      throw new SshTunnelError(
        "invalid_config",
        `Invalid remotePort: ${remotePort}`,
      );
    }
    if (this.state.kind === "running") {
      if (this.state.remotePort === remotePort) {
        return { localPort: this.state.localPort };
      }
      throw new SshTunnelError(
        "invalid_config",
        `Tunnel already running for remotePort ${this.state.remotePort}`,
      );
    }
    if (this.state.kind === "starting") {
      return this.state.promise;
    }
    if (this.state.kind === "closing" || this.state.kind === "closed") {
      throw new SshTunnelError("closed", "SSH tunnel is closed");
    }

    const targetHost = remoteHost
      ? formatForwardTargetHost(remoteHost)
      : this.remoteHost;
    const abortController = new AbortController();
    this.startupAbort = abortController;
    const promise = this.startInternal(remotePort, targetHost, abortController);
    if (this.state.kind === "idle") {
      this.state = { kind: "starting", promise };
    }
    return promise;
  }

  /** Terminates the SSH tunnel process cleanly (`SIGTERM`, then `SIGKILL` after grace). */
  async close(): Promise<void> {
    if (this.state.kind === "closed") {
      return;
    }
    if (this.state.kind === "closing") {
      return this.state.promise;
    }
    if (this.state.kind === "idle") {
      this.state = { kind: "closed" };
      return;
    }

    this.startupAbort?.abort();
    const child = this.activeChild;
    const monitor = this.terminationMonitor;
    let resolveClose: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => {
      resolveClose = resolve;
    });
    this.state = { kind: "closing", promise };

    monitor?.dispose();
    if (child) {
      await terminateChildProcess(child, {
        graceMs: this.closeGraceMs,
        isClosed: () => monitor?.hasExited() ?? false,
      });
    }
    this.activeChild = null;
    this.terminationMonitor = null;
    this.startupAbort = null;
    this.state = { kind: "closed" };
    resolveClose();
  }

  private async startInternal(
    remotePort: number,
    targetHost: string,
    abortController: AbortController,
  ): Promise<{ localPort: number }> {
    let child: SpawnedChildProcess | null = null;
    let monitor: ChildTerminationMonitor | null = null;
    let startupSettled = false;

    try {
      const localPort = await this.allocatePort();
      if (abortController.signal.aborted) {
        throw new SshTunnelError("closed", "SSH tunnel closed before spawn");
      }

      const args = [
        "-N",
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
        "ExitOnForwardFailure=yes",
        "-o",
        "ServerAliveInterval=15",
        "-o",
        "ServerAliveCountMax=3",
        "-L",
        `127.0.0.1:${localPort}:${targetHost}:${remotePort}`,
        this.sshHost,
      ];

      child = this.spawnProcess(this.sshCommand, args, {
        stdio: ["ignore", "pipe", "pipe"],
      });
      this.activeChild = child;
      this.getStderrTail = createStderrTailCollector(child.stderr);

      child.stdout?.resume();

      let rejectEarlyExit: ((error: SshTunnelError) => void) | null = null;
      const earlyExitPromise = new Promise<never>((_resolve, reject) => {
        rejectEarlyExit = reject;
      });

      monitor = attachChildTerminationMonitor(child, {
        subject: "SSH tunnel",
        isActive: () =>
          this.state.kind === "starting" || this.state.kind === "running",
        onTerminated: (detail) => {
          const stderr = this.getStderrTail();
          const tunnelError = new SshTunnelError(
            "tunnel_exited",
            stderr ? `${detail}: ${stderr}` : detail,
          );

          if (!startupSettled && this.state.kind === "starting") {
            startupSettled = true;
            rejectEarlyExit?.(tunnelError);
            abortController.abort();
            return;
          }

          if (this.state.kind === "running") {
            this.activeChild = null;
            this.terminationMonitor = null;
            this.state = { kind: "closed" };
            this.onExit?.(tunnelError);
          }
        },
      });
      this.terminationMonitor = monitor;

      await Promise.race([
        this.waitForReadiness(localPort, abortController.signal),
        earlyExitPromise,
      ]);
      if (!abortController.signal.aborted && monitor.hasExited()) {
        await earlyExitPromise;
      }
      startupSettled = true;
      if (abortController.signal.aborted) {
        throw new SshTunnelError("closed", "SSH tunnel closed during startup");
      }
      this.startupAbort = null;
      this.state = { kind: "running", child, localPort, remotePort };
      return { localPort };
    } catch (error) {
      startupSettled = true;
      abortController.abort();
      monitor?.dispose();
      if (this.state.kind === "idle" || this.state.kind === "starting") {
        let resolveFail: () => void = () => undefined;
        const failPromise = new Promise<void>((resolve) => {
          resolveFail = resolve;
        });
        this.state = { kind: "closing", promise: failPromise };
        if (child) {
          await terminateChildProcess(child, {
            graceMs: this.closeGraceMs,
            isClosed: () => monitor?.hasExited() ?? false,
          });
        }
        this.activeChild = null;
        this.terminationMonitor = null;
        this.startupAbort = null;
        this.state = { kind: "closed" };
        resolveFail();
      }
      throw error;
    }
  }

  private async waitForReadiness(
    localPort: number,
    signal: AbortSignal,
  ): Promise<void> {
    const deadline = Date.now() + this.readinessTimeoutMs;
    while (!signal.aborted) {
      const childExited = this.terminationMonitor?.hasExited() ?? false;
      if (!childExited) {
        const ready = await this.probePort(
          "127.0.0.1",
          localPort,
          this.probeConnectTimeoutMs,
        );
        if (ready && !(this.terminationMonitor?.hasExited() ?? false)) {
          return;
        }
      }
      if (signal.aborted) {
        throw new SshTunnelError("closed", "SSH tunnel closed during startup");
      }
      const exitedAfterProbe = this.terminationMonitor?.hasExited() ?? false;
      const remaining = deadline - Date.now();
      if (remaining <= 0 && !exitedAfterProbe) {
        const stderr = this.getStderrTail();
        throw new SshTunnelError(
          "readiness_timeout",
          stderr
            ? `Timed out waiting for SSH tunnel on 127.0.0.1:${localPort}: ${stderr}`
            : `Timed out waiting for SSH tunnel on 127.0.0.1:${localPort}`,
        );
      }
      const waitMs = exitedAfterProbe
        ? Math.max(this.probeIntervalMs, 50)
        : Math.min(this.probeIntervalMs, remaining);
      await sleepWithAbort(waitMs, signal);
    }
    throw new SshTunnelError("closed", "SSH tunnel closed during startup");
  }
}
