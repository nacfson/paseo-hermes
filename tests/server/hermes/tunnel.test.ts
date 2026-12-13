import { EventEmitter } from "node:events";
import net from "node:net";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import type { SpawnedChildProcess } from "../../../server/hermes/tickets.js";
import {
  allocateLoopbackPort,
  SshPortTunnel,
  SshTunnelError,
} from "../../../server/hermes/tunnel.js";

class FakeTunnelChild extends EventEmitter implements SpawnedChildProcess {
  readonly stdin = null;
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  readonly killSignals: Array<NodeJS.Signals | number | undefined> = [];
  private readonly autoExitOnKill: boolean;

  constructor(options?: { autoExitOnKill?: boolean }) {
    super();
    this.autoExitOnKill = options?.autoExitOnKill ?? true;
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killed = true;
    this.killSignals.push(signal);
    if (this.autoExitOnKill) {
      const resolvedSignal = typeof signal === "string" ? signal : "SIGTERM";
      queueMicrotask(() => {
        this.emitExitAndClose(null, resolvedSignal);
      });
    }
    return true;
  }

  emitExitAndClose(code: number | null, signal: NodeJS.Signals | null = null): void {
    if (this.exitCode !== null || this.signalCode !== null) {
      return;
    }
    this.exitCode = code;
    this.signalCode = signal;
    this.stdout.end();
    this.stderr.end();
    this.emit("exit", code, signal);
    this.emit("close", code, signal);
  }
}

describe("allocateLoopbackPort", () => {
  it("returns an available ephemeral port > 0 on 127.0.0.1", async () => {
    const port = await allocateLoopbackPort();
    expect(Number.isInteger(port)).toBe(true);
    expect(port).toBeGreaterThan(0);
    expect(port).toBeLessThanOrEqual(65535);

    const server = net.createServer();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => resolve());
    });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});

describe("SshPortTunnel", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
  });

  it("spawns ssh forward, waits until loopback TCP readiness succeeds, and kills on close", async () => {
    const child = new FakeTunnelChild();
    let capturedCommand = "";
    let capturedArgs: readonly string[] = [];
    let listenerBound = false;
    let exitCallbackFired = false;
    const server = net.createServer();
    cleanups.push(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const tunnel = new SshPortTunnel({
      sshHost: "zotDebian",
      sshCommand: "",
      probeIntervalMs: 15,
      readinessTimeoutMs: 2_000,
      onExit: () => {
        exitCallbackFired = true;
      },
      spawnProcess: (command, args) => {
        capturedCommand = command;
        capturedArgs = args;
        const forwardArg = args[args.length - 2] ?? "";
        const localPort = Number(forwardArg.split(":")[1]);
        setTimeout(() => {
          server.listen(localPort, "127.0.0.1", () => {
            listenerBound = true;
          });
        }, 45);
        return child;
      },
    });
    cleanups.push(() => tunnel.close());

    const startPromise = tunnel.start(8642);
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(listenerBound).toBe(false);

    const { localPort } = await startPromise;
    expect(listenerBound).toBe(true);
    expect(localPort).toBeGreaterThan(0);
    expect(capturedCommand).toBe("ssh");
    expect(capturedArgs).toEqual([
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
      `127.0.0.1:${localPort}:127.0.0.1:8642`,
      "zotDebian",
    ]);

    await tunnel.close();
    expect(child.killed).toBe(true);
    expect(child.killSignals).toEqual(["SIGTERM"]);
    expect(exitCallbackFired).toBe(false);
  });

  it("brackets IPv6 remoteHost in -L forwarding spec and validates inputs", async () => {
    const child = new FakeTunnelChild();
    let capturedArgs: readonly string[] = [];
    const tunnel = new SshPortTunnel({
      sshHost: "zotDebian",
      allocatePort: async () => 45123,
      probePort: async () => true,
      spawnProcess: (_command, args) => {
        capturedArgs = args;
        return child;
      },
    });
    cleanups.push(() => tunnel.close());

    await expect(tunnel.start(8642, "::1")).resolves.toEqual({
      localPort: 45123,
    });
    expect(capturedArgs).toContain("127.0.0.1:45123:[::1]:8642");

    await expect(tunnel.start(0)).rejects.toBeInstanceOf(SshTunnelError);
    await expect(
      new SshPortTunnel({ sshHost: "  " }).start(8642),
    ).rejects.toBeInstanceOf(SshTunnelError);
    await expect(
      new SshPortTunnel({ sshHost: "-oProxyCommand=id" }).start(8642),
    ).rejects.toMatchObject({ code: "invalid_config" });
    await expect(
      new SshPortTunnel({ sshHost: "zotDebian extra" }).start(8642),
    ).rejects.toMatchObject({ code: "invalid_config" });
  });

  it("rejects immediately if ssh exits before loopback port becomes ready", async () => {
    const child = new FakeTunnelChild();
    const tunnel = new SshPortTunnel({
      sshHost: "zotDebian",
      sshCommand: "/usr/local/bin/ssh",
      probeIntervalMs: 20,
      readinessTimeoutMs: 5_000,
      spawnProcess: (command) => {
        expect(command).toBe("/usr/local/bin/ssh");
        setTimeout(() => {
          child.stderr.write("channel_setup_fwd_listener_tcpip: cannot listen to port\n");
          child.emitExitAndClose(255);
        }, 20);
        return child;
      },
    });

    const caught = await tunnel.start(8642).catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(SshTunnelError);
    if (caught instanceof SshTunnelError) {
      expect(caught.code).toBe("tunnel_exited");
      expect(caught.message).toContain("cannot listen to port");
    }
  });

  it("rejects with readiness_timeout and kills child with SIGTERM then SIGKILL", async () => {
    const child = new FakeTunnelChild({ autoExitOnKill: false });
    const tunnel = new SshPortTunnel({
      sshHost: "zotDebian",
      probeIntervalMs: 10,
      probeConnectTimeoutMs: 20,
      readinessTimeoutMs: 60,
      closeGraceMs: 20,
      spawnProcess: () => child,
    });

    const caught = await tunnel.start(8642).catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(SshTunnelError);
    if (caught instanceof SshTunnelError) {
      expect(caught.code).toBe("readiness_timeout");
    }
    expect(child.killSignals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  it("rejects start() cleanly if close() is called while waiting for readiness", async () => {
    const child = new FakeTunnelChild();
    const tunnel = new SshPortTunnel({
      sshHost: "zotDebian",
      probeIntervalMs: 25,
      readinessTimeoutMs: 5_000,
      spawnProcess: () => child,
    });

    const startPromise = tunnel.start(8642);
    await new Promise((resolve) => setTimeout(resolve, 15));
    await tunnel.close();

    const caught = await startPromise.catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(SshTunnelError);
    if (caught instanceof SshTunnelError) {
      expect(caught.code).toBe("closed");
    }
    expect(child.killed).toBe(true);
  });

  it("notifies onExit when an active tunnel terminates unexpectedly", async () => {
    const child = new FakeTunnelChild();
    const server = net.createServer();
    cleanups.push(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const exitErrors: SshTunnelError[] = [];
    const tunnel = new SshPortTunnel({
      sshHost: "zotDebian",
      probeIntervalMs: 10,
      readinessTimeoutMs: 2_000,
      onExit: (error) => {
        exitErrors.push(error);
      },
      spawnProcess: (_command, args) => {
        const forwardArg = args[args.length - 2] ?? "";
        const localPort = Number(forwardArg.split(":")[1]);
        server.listen(localPort, "127.0.0.1");
        return child;
      },
    });

    await tunnel.start(8642);
    child.stderr.write("Connection closed by remote host\n");
    child.emitExitAndClose(255);

    expect(exitErrors).toHaveLength(1);
    expect(exitErrors[0]).toBeInstanceOf(SshTunnelError);
    expect(exitErrors[0]?.code).toBe("tunnel_exited");
    expect(exitErrors[0]?.message).toContain("Connection closed by remote host");
  });

  it("waits for close so stderr arriving between exit and close is preserved on startup and running", async () => {
    const startupChild = new FakeTunnelChild();
    const startupTunnel = new SshPortTunnel({
      sshHost: "zotDebian",
      probeIntervalMs: 10,
      readinessTimeoutMs: 2_000,
      spawnProcess: () => {
        setTimeout(() => {
          startupChild.emit("exit", 255, null);
        }, 10);
        setTimeout(() => {
          startupChild.stderr.write("Permission denied (publickey)\n");
          startupChild.emit("close", 255, null);
        }, 18);
        return startupChild;
      },
    });

    const startupError = await startupTunnel
      .start(8642)
      .catch((error: unknown) => error);
    expect(startupError).toBeInstanceOf(SshTunnelError);
    if (startupError instanceof SshTunnelError) {
      expect(startupError.code).toBe("tunnel_exited");
      expect(startupError.message).toContain("SSH tunnel exited with code 255");
      expect(startupError.message).toContain("Permission denied (publickey)");
    }
    expect(startupChild.killSignals).toEqual([]);

    const runningChild = new FakeTunnelChild();
    const server = net.createServer();
    cleanups.push(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const runningExitErrors: SshTunnelError[] = [];
    const runningTunnel = new SshPortTunnel({
      sshHost: "zotDebian",
      probeIntervalMs: 10,
      readinessTimeoutMs: 2_000,
      onExit: (error) => {
        runningExitErrors.push(error);
      },
      spawnProcess: (_command, args) => {
        const forwardArg = args[args.length - 2] ?? "";
        const localPort = Number(forwardArg.split(":")[1]);
        server.listen(localPort, "127.0.0.1");
        return runningChild;
      },
    });

    await runningTunnel.start(8642);
    runningChild.emit("exit", 1, null);
    await new Promise((resolve) => setTimeout(resolve, 5));
    runningChild.stderr.write("mux connection dropped\n");
    runningChild.emit("close", 1, null);

    expect(runningExitErrors).toHaveLength(1);
    expect(runningExitErrors[0]?.code).toBe("tunnel_exited");
    expect(runningExitErrors[0]?.message).toContain("mux connection dropped");
  });

  it("transitions to closed instead of wedging in starting when spawnProcess or allocatePort throws synchronously", async () => {
    const syncSpawnTunnel = new SshPortTunnel({
      sshHost: "zotDebian",
      allocatePort: async () => 45124,
      spawnProcess: () => {
        throw new Error("ERR_INVALID_ARG_VALUE");
      },
    });

    await expect(syncSpawnTunnel.start(8642)).rejects.toThrow(
      "ERR_INVALID_ARG_VALUE",
    );
    const secondStartErr = await syncSpawnTunnel
      .start(8642)
      .catch((error: unknown) => error);
    expect(secondStartErr).toBeInstanceOf(SshTunnelError);
    if (secondStartErr instanceof SshTunnelError) {
      expect(secondStartErr.code).toBe("closed");
    }
    await expect(syncSpawnTunnel.close()).resolves.toBeUndefined();

    const syncAllocTunnel = new SshPortTunnel({
      sshHost: "zotDebian",
      allocatePort: () => {
        throw new Error("sync alloc failure");
      },
    });
    await expect(syncAllocTunnel.start(8642)).rejects.toThrow(
      "sync alloc failure",
    );
    const secondAllocErr = await syncAllocTunnel
      .start(8642)
      .catch((error: unknown) => error);
    expect(secondAllocErr).toBeInstanceOf(SshTunnelError);
    if (secondAllocErr instanceof SshTunnelError) {
      expect(secondAllocErr.code).toBe("closed");
    }
  });
});
