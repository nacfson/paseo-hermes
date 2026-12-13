import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { SpawnOptions } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  buildTicketsCommand,
  defaultSpawnProcess,
  HermesTicketBroker,
  HermesTicketError,
  redactSecrets,
  type SpawnedChildProcess,
} from "../../../server/hermes/tickets.js";

class FakeChildProcess extends EventEmitter implements SpawnedChildProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  killed = false;
  readonly killSignals: Array<NodeJS.Signals | number | undefined> = [];
  private readonly autoExitOnKill: boolean;

  constructor(options?: {
    autoExitOnKill?: boolean;
    exitOnStdinEnd?: boolean;
  }) {
    super();
    this.autoExitOnKill = options?.autoExitOnKill ?? true;
    if (options?.exitOnStdinEnd ?? true) {
      this.stdin.on("finish", () => {
        if (this.exitCode === null && this.signalCode === null) {
          queueMicrotask(() => {
            this.emitExitAndClose(0, null);
          });
        }
      });
    }
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killed = true;
    this.killSignals.push(signal);
    if (this.autoExitOnKill) {
      const resolvedSignal = typeof signal === "string" ? signal : "SIGTERM";
      this.signalCode = resolvedSignal;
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

function captureWrittenLines(stream: PassThrough): string[] {
  const lines: string[] = [];
  let buffer = "";
  stream.on("data", (chunk: Buffer | string) => {
    buffer += chunk.toString();
    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex >= 0) {
      lines.push(buffer.slice(0, newlineIndex + 1));
      buffer = buffer.slice(newlineIndex + 1);
      newlineIndex = buffer.indexOf("\n");
    }
  });
  return lines;
}

describe("buildTicketsCommand", () => {
  it("builds SSH command with BatchMode=yes, ControlMaster disabled, keepalives, and non-interactive PATH lookup", () => {
    const result = buildTicketsCommand({
      mode: "ssh",
      sshHost: "zotDebian",
    });

    const expectedRemoteCommand =
      `sh -c 'PATH="$HOME/.local/bin:$HOME/.hermes/hermes-agent/.hermes/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; exec "$1" gateway tickets --serve' _ 'hermes'`;

    expect(result.command).toBe("ssh");
    expect(result.args).toEqual([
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
      "zotDebian",
      expectedRemoteCommand,
    ]);
  });

  it("builds local command for local mode", () => {
    const result = buildTicketsCommand({
      mode: "local",
      sshHost: "zotDebian",
    });

    expect(result.command).toBe("hermes");
    expect(result.args).toEqual(["gateway", "tickets", "--serve"]);
    expect([result.command, ...result.args]).toEqual([
      "hermes",
      "gateway",
      "tickets",
      "--serve",
    ]);
  });

  it("treats empty string sshCommand and hermesCommand identically to undefined", () => {
    const sshWithEmpty = buildTicketsCommand({
      mode: "ssh",
      sshHost: "zotDebian",
      sshCommand: "",
      hermesCommand: "   ",
    });
    const sshWithUndefined = buildTicketsCommand({
      mode: "ssh",
      sshHost: "zotDebian",
    });
    expect(sshWithEmpty).toEqual(sshWithUndefined);

    const localWithEmpty = buildTicketsCommand({
      mode: "local",
      sshHost: "zotDebian",
      sshCommand: "",
      hermesCommand: "",
    });
    const localWithUndefined = buildTicketsCommand({
      mode: "local",
      sshHost: "zotDebian",
    });
    expect(localWithEmpty).toEqual(localWithUndefined);
  });

  it("honors non-empty sshCommand and hermesCommand overrides, quotes remote command safely, and rejects unsafe inputs", () => {
    const sshCustom = buildTicketsCommand({
      mode: "ssh",
      sshHost: "zotDebian",
      sshCommand: "/usr/local/bin/ssh",
      hermesCommand: "/opt/hermes/bin/hermes",
    });
    expect(sshCustom).toEqual({
      command: "/usr/local/bin/ssh",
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
        "zotDebian",
        `sh -c 'PATH="$HOME/.local/bin:$HOME/.hermes/hermes-agent/.hermes/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; exec "$1" gateway tickets --serve' _ '/opt/hermes/bin/hermes'`,
      ],
    });

    const sshQuoted = buildTicketsCommand({
      mode: "ssh",
      sshHost: "zotDebian",
      hermesCommand: "/opt/o'neil/hermes",
    });
    expect(sshQuoted.args[sshQuoted.args.length - 1]).toContain(
      ` _ '/opt/o'\\''neil/hermes'`,
    );

    const localCustom = buildTicketsCommand({
      mode: "local",
      sshHost: "zotDebian",
      hermesCommand: "/opt/hermes/bin/hermes",
    });
    expect(localCustom).toEqual({
      command: "/opt/hermes/bin/hermes",
      args: ["gateway", "tickets", "--serve"],
    });

    expect(() =>
      buildTicketsCommand({
        mode: "ssh",
        sshHost: "zotDebian",
        hermesCommand: "hermes\nid",
      }),
    ).toThrow(HermesTicketError);

    expect(() =>
      buildTicketsCommand({
        mode: "ssh",
        sshHost: "   ",
      }),
    ).toThrow(HermesTicketError);

    expect(() =>
      buildTicketsCommand({
        mode: "ssh",
        sshHost: "-oProxyCommand=id",
      }),
    ).toThrow(HermesTicketError);

    expect(() =>
      buildTicketsCommand({
        mode: "ssh",
        sshHost: "zotDebian extra-arg",
      }),
    ).toThrow(HermesTicketError);
  });
});

describe("redactSecrets", () => {
  it("replaces every secret occurrence longest-first without regex hazards", () => {
    const secretA = "tkt_a+b/c.d?e[1]";
    const secretB = "tkt_a";
    const input = `token=${secretA} prefix=${secretB} again=${secretA}`;
    expect(redactSecrets(input, ["", secretB, secretA])).toBe(
      "token=[REDACTED] prefix=[REDACTED] again=[REDACTED]",
    );
    expect(redactSecrets("plain message", [])).toBe("plain message");
  });
});

describe("HermesTicketBroker", () => {
  it("reads initial hello endpoint line on start and mints interactive and native-http tickets", async () => {
    const child = new FakeChildProcess();
    const writtenLines = captureWrittenLines(child.stdin);
    let spawnedCommand = "";
    let spawnedArgs: readonly string[] = [];
    let spawnedOptions: SpawnOptions | undefined;

    const broker = new HermesTicketBroker({
      mode: "ssh",
      sshHost: "zotDebian",
      spawnProcess: (command, args, options) => {
        spawnedCommand = command;
        spawnedArgs = args;
        spawnedOptions = options;
        queueMicrotask(() => {
          child.stdout.write(
            `${JSON.stringify({
              type: "hello",
              protocol: 1,
              endpoint: { host: "127.0.0.1", port: 8642 },
            })}\n`,
          );
        });
        return child;
      },
    });

    const endpoint = await broker.start();
    expect(spawnedCommand).toBe("ssh");
    expect(spawnedArgs).toEqual([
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
      "zotDebian",
      `sh -c 'PATH="$HOME/.local/bin:$HOME/.hermes/hermes-agent/.hermes/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; exec "$1" gateway tickets --serve' _ 'hermes'`,
    ]);
    expect(spawnedOptions?.stdio).toEqual(["pipe", "pipe", "pipe"]);
    expect(endpoint).toEqual({ host: "127.0.0.1", port: 8642 });

    const interactivePromise = broker.mintInteractive();
    await new Promise((resolve) => setImmediate(resolve));
    expect(writtenLines[0]).toBe('{"id":1,"purpose":"interactive"}\n');
    expect(JSON.parse(writtenLines[0] ?? "")).not.toHaveProperty("profile");

    child.stdout.write(
      `${JSON.stringify({
        id: 1,
        ok: true,
        ticket: "secret-interactive-ticket",
        expires_in: 60,
      })}\n`,
    );
    await expect(interactivePromise).resolves.toEqual({
      ticket: "secret-interactive-ticket",
      expiresInSeconds: 60,
    });

    const httpPromise = broker.mintHttp("poteto");
    await new Promise((resolve) => setImmediate(resolve));
    expect(writtenLines[1]).toBe(
      '{"id":2,"purpose":"native-http","profile":"poteto"}\n',
    );

    child.stdout.write(
      `${JSON.stringify({
        id: 2,
        ok: true,
        ticket: "secret-http-ticket",
        expires_in: 45,
      })}\n`,
    );
    await expect(httpPromise).resolves.toEqual({
      ticket: "secret-http-ticket",
      expiresInSeconds: 45,
    });

    const defaultHttpPromise = broker.mintHttp("");
    await new Promise((resolve) => setImmediate(resolve));
    expect(writtenLines[2]).toBe('{"id":3,"purpose":"native-http"}\n');
    expect(JSON.parse(writtenLines[2] ?? "")).not.toHaveProperty("profile");
    child.stdout.write(
      '{"id":3,"ok":true,"ticket":"secret-default-http","expires_in":30}\n',
    );
    await expect(defaultHttpPromise).resolves.toEqual({
      ticket: "secret-default-http",
      expiresInSeconds: 30,
    });

    await broker.close();
    expect(child.killSignals).toEqual([]);
  });

  it("correlates concurrent out-of-order mint replies by request id", async () => {
    const child = new FakeChildProcess();
    const broker = new HermesTicketBroker({
      mode: "local",
      sshHost: "zotDebian",
      spawnProcess: () => {
        queueMicrotask(() => {
          child.stdout.write(
            '{"type":"hello","protocol":1,"endpoint":{"host":"127.0.0.1","port":8642}}\n',
          );
        });
        return child;
      },
    });

    await broker.start();

    const p1 = broker.mintInteractive();
    const p2 = broker.mintHttp("poteto");
    await new Promise((resolve) => setImmediate(resolve));

    child.stdout.write(
      '{"id":2,"ok":true,"ticket":"ticket-second","expires_in":60}\n',
    );
    child.stdout.write(
      '{"id":1,"ok":true,"ticket":"ticket-first","expires_in":60}\n',
    );

    await expect(p1).resolves.toEqual({
      ticket: "ticket-first",
      expiresInSeconds: 60,
    });
    await expect(p2).resolves.toEqual({
      ticket: "ticket-second",
      expiresInSeconds: 60,
    });

    await broker.close();
  });

  it("parses real Hermes api_origin hello payload with profile_id and instance_id", async () => {
    const child = new FakeChildProcess();
    const broker = new HermesTicketBroker({
      mode: "local",
      sshHost: "zotDebian",
      spawnProcess: () => {
        queueMicrotask(() => {
          child.stdout.write(
            `${JSON.stringify({
              type: "hello",
              protocol: 1,
              endpoint: {
                profile_id: "/home/nacfson/.hermes",
                instance_id: "gw-123",
                authority_epoch: 2,
                runtime_protocol: 1,
                api_origin: "http://127.0.0.1:18642",
                supervisor: "systemd",
                capabilities: ["session-authority-v1"],
              },
            })}\n`,
          );
        });
        return child;
      },
    });

    await expect(broker.start()).resolves.toEqual({
      host: "127.0.0.1",
      port: 18642,
      profileId: "/home/nacfson/.hermes",
      instanceId: "gw-123",
    });

    await broker.close();
  });

  it("strips IPv6 brackets from api_origin in hello payload", async () => {
    const child = new FakeChildProcess();
    const broker = new HermesTicketBroker({
      mode: "local",
      sshHost: "zotDebian",
      spawnProcess: () => {
        queueMicrotask(() => {
          child.stdout.write(
            `${JSON.stringify({
              type: "hello",
              protocol: 1,
              endpoint: {
                api_origin: "http://[::1]:18642",
              },
            })}\n`,
          );
        });
        return child;
      },
    });

    try {
      await expect(broker.start()).resolves.toEqual({
        host: "::1",
        port: 18642,
      });
    } finally {
      await broker.close();
    }
  });

  it("throws typed HermesTicketError for profile_not_served and redacts previously minted tickets", async () => {
    const child = new FakeChildProcess();
    const broker = new HermesTicketBroker({
      mode: "local",
      sshHost: "zotDebian",
      spawnProcess: () => {
        queueMicrotask(() => {
          child.stdout.write(
            '{"type":"hello","protocol":1,"endpoint":{"host":"127.0.0.1","port":8642}}\n',
          );
        });
        return child;
      },
    });

    await broker.start();

    const firstMint = broker.mintInteractive();
    await new Promise((resolve) => setImmediate(resolve));
    child.stdout.write(
      '{"id":1,"ok":true,"ticket":"live-secret-ticket-999","expires_in":60}\n',
    );
    await firstMint;

    const failedMint = broker.mintHttp("unserved-bot");
    await new Promise((resolve) => setImmediate(resolve));
    child.stdout.write(
      JSON.stringify({
        id: 2,
        ok: false,
        error: {
          code: "profile_not_served",
          message:
            "the running gateway does not serve this profile (saw live-secret-ticket-999)",
        },
      }) + "\n",
    );

    const caught = await failedMint.catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(HermesTicketError);
    if (caught instanceof HermesTicketError) {
      expect(caught.code).toBe("profile_not_served");
      expect(caught.message).not.toContain("live-secret-ticket-999");
      expect(caught.message).toContain("[REDACTED]");
    }

    await broker.close();
  });

  it("rejects start() cleanly when initial line is an error frame or invalid JSON", async () => {
    const errorChild = new FakeChildProcess();
    const errorBroker = new HermesTicketBroker({
      mode: "ssh",
      sshHost: "zotDebian",
      spawnProcess: () => {
        queueMicrotask(() => {
          errorChild.stdout.write(
            JSON.stringify({
              type: "error",
              error: {
                code: "absent",
                reason_code: "not_running",
                message: "gateway absent: not running",
              },
            }) + "\n",
          );
          errorChild.emitExitAndClose(5);
        });
        return errorChild;
      },
    });

    const caught = await errorBroker.start().catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(HermesTicketError);
    if (caught instanceof HermesTicketError) {
      expect(caught.code).toBe("absent");
      expect(caught.reasonCode).toBe("not_running");
      expect(caught.message).toContain("gateway absent: not running");
    }

    const garbageChild = new FakeChildProcess();
    const garbageBroker = new HermesTicketBroker({
      mode: "local",
      sshHost: "zotDebian",
      spawnProcess: () => {
        queueMicrotask(() => {
          garbageChild.stdout.write("not-json\n");
        });
        return garbageChild;
      },
    });
    const garbageErr = await garbageBroker
      .start()
      .catch((error: unknown) => error);
    expect(garbageErr).toBeInstanceOf(HermesTicketError);
    if (garbageErr instanceof HermesTicketError) {
      expect(garbageErr.code).toBe("protocol_error");
    }
  });

  it("rejects all pending requests and redacts stderr when child exits unexpectedly", async () => {
    const child = new FakeChildProcess();
    const broker = new HermesTicketBroker({
      mode: "local",
      sshHost: "zotDebian",
      spawnProcess: () => {
        queueMicrotask(() => {
          child.stdout.write(
            '{"type":"hello","protocol":1,"endpoint":{"host":"127.0.0.1","port":8642}}\n',
          );
        });
        return child;
      },
    });

    await broker.start();

    const first = broker.mintInteractive();
    await new Promise((resolve) => setImmediate(resolve));
    child.stdout.write(
      '{"id":1,"ok":true,"ticket":"minted-secret-xyz","expires_in":60}\n',
    );
    await first;

    const pendingA = broker.mintHttp("poteto");
    const pendingB = broker.mintInteractive();
    await new Promise((resolve) => setImmediate(resolve));

    child.stderr.write("fatal stderr containing minted-secret-xyz\n");
    child.emitExitAndClose(1);

    const errorA = await pendingA.catch((error: unknown) => error);
    const errorB = await pendingB.catch((error: unknown) => error);
    expect(errorA).toBeInstanceOf(HermesTicketError);
    expect(errorB).toBeInstanceOf(HermesTicketError);
    if (errorA instanceof HermesTicketError) {
      expect(errorA.code).toBe("process_exited");
      expect(errorA.message).not.toContain("minted-secret-xyz");
      expect(errorA.message).toContain("[REDACTED]");
    }
  });

  it("terminates a stuck child with SIGTERM then SIGKILL on close()", async () => {
    const child = new FakeChildProcess({
      autoExitOnKill: false,
      exitOnStdinEnd: false,
    });
    const broker = new HermesTicketBroker({
      mode: "local",
      sshHost: "zotDebian",
      closeGraceMs: 20,
      spawnProcess: () => {
        queueMicrotask(() => {
          child.stdout.write(
            '{"type":"hello","protocol":1,"endpoint":{"host":"127.0.0.1","port":8642}}\n',
          );
        });
        return child;
      },
    });

    await broker.start();
    await broker.close();

    expect(child.killSignals).toEqual(["SIGTERM", "SIGKILL"]);
    await expect(broker.mintInteractive()).rejects.toBeInstanceOf(
      HermesTicketError,
    );
    await expect(broker.start()).rejects.toBeInstanceOf(HermesTicketError);
  });

  it("interoperates with a real Node child process over OS pipes via defaultSpawnProcess", async () => {
    const script = [
      'const rl = require("node:readline").createInterface({ input: process.stdin });',
      'process.stdout.write(JSON.stringify({ type: "hello", protocol: 1, endpoint: { api_origin: "http://127.0.0.1:9444", profile_id: "default" } }) + "\\n");',
      'rl.on("line", (line) => {',
      '  const req = JSON.parse(line);',
      '  process.stdout.write(JSON.stringify({ id: req.id, ok: true, ticket: "real-os-ticket-" + req.id, expires_in: 60 }) + "\\n");',
      "});",
      'rl.on("close", () => process.exit(0));',
    ].join("\n");

    const broker = new HermesTicketBroker({
      mode: "local",
      sshHost: "zotDebian",
      spawnProcess: (_cmd, _args, options) =>
        defaultSpawnProcess(process.execPath, ["-e", script], options),
    });

    try {
      await expect(broker.start()).resolves.toEqual({
        host: "127.0.0.1",
        port: 9444,
        profileId: "default",
      });
      await expect(broker.mintInteractive()).resolves.toEqual({
        ticket: "real-os-ticket-1",
        expiresInSeconds: 60,
      });
      await expect(broker.mintHttp("poteto")).resolves.toEqual({
        ticket: "real-os-ticket-2",
        expiresInSeconds: 60,
      });
    } finally {
      await broker.close();
    }
  });

  it("preserves exit code and trailing stderr when stdout closes before child exit and close", async () => {
    const child = new FakeChildProcess({ exitOnStdinEnd: false });
    const broker = new HermesTicketBroker({
      mode: "local",
      sshHost: "zotDebian",
      spawnProcess: () => {
        queueMicrotask(() => {
          child.stdout.write(
            '{"type":"hello","protocol":1,"endpoint":{"host":"127.0.0.1","port":8642}}\n',
          );
        });
        return child;
      },
    });

    await broker.start();

    const first = broker.mintInteractive();
    await new Promise((resolve) => setImmediate(resolve));
    child.stdout.write(
      '{"id":1,"ok":true,"ticket":"keep-secret-abc","expires_in":60}\n',
    );
    await first;

    const pending = broker.mintHttp("poteto");
    await new Promise((resolve) => setImmediate(resolve));

    // Real Node ChildProcess can close stdout (firing rl 'close') before exit/stderr/close.
    child.stdout.end();
    await new Promise((resolve) => setTimeout(resolve, 5));
    child.stderr.write("fatal stderr with keep-secret-abc ");
    child.emit("exit", 17, null);
    await new Promise((resolve) => setTimeout(resolve, 5));
    child.stderr.write("and trailing detail\n");
    child.emit("close", 17, null);

    const caught = await pending.catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(HermesTicketError);
    if (caught instanceof HermesTicketError) {
      expect(caught.code).toBe("process_exited");
      expect(caught.message).toContain("exited with code 17");
      expect(caught.message).toContain("fatal stderr with [REDACTED]");
      expect(caught.message).toContain("and trailing detail");
      expect(caught.message).not.toContain("keep-secret-abc");
      expect(caught.message).not.toContain("stdout closed unexpectedly");
    }
  });

  it("still fails if stdout closes without a subsequent process exit or close event", async () => {
    const child = new FakeChildProcess({ exitOnStdinEnd: false });
    const broker = new HermesTicketBroker({
      mode: "local",
      sshHost: "zotDebian",
      spawnProcess: () => {
        queueMicrotask(() => {
          child.stdout.write(
            '{"type":"hello","protocol":1,"endpoint":{"host":"127.0.0.1","port":8642}}\n',
          );
        });
        return child;
      },
    });

    await broker.start();
    const pending = broker.mintInteractive();
    await new Promise((resolve) => setImmediate(resolve));

    child.stdout.end();

    const caught = await pending.catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(HermesTicketError);
    if (caught instanceof HermesTicketError) {
      expect(caught.code).toBe("process_exited");
      expect(caught.message).toContain("stdout closed unexpectedly");
    }
  });
});
