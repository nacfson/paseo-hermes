import { EventEmitter } from "node:events";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import net from "node:net";
import { describe, expect, it, afterEach } from "vitest";
import WebSocket, { WebSocketServer, type WebSocket as WsSocket } from "ws";
import { z } from "zod";
import type { ConnectionStatus } from "../../../shared/types.js";
import {
  HermesTicketError,
  type GatewayEndpointInfo,
  type TicketMintResult,
} from "../../../server/hermes/tickets.js";
import { SshTunnelError } from "../../../server/hermes/tunnel.js";
import {
  HermesGatewayClient,
  HermesGatewayError,
  type HermesClientConfig,
  type HermesGatewayEvent,
  type PortTunnelLike,
  type TicketBrokerLike,
  type WebSocketLike,
} from "../../../server/hermes/client.js";

class MockRpcError extends Error {
  readonly data?: Record<string, unknown>;

  constructor(message: string, data?: Record<string, unknown>) {
    super(message);
    this.data = data;
  }
}

interface RecordedHttpCall {
  readonly method: string;
  readonly url: string;
  readonly ticketHeader: string | string[] | undefined;
  readonly originHeader: string | string[] | undefined;
}

interface RecordedRpcCall {
  readonly id: string | number;
  readonly method: string;
  readonly params: Record<string, unknown>;
}

interface MockGatewayHarness {
  readonly port: number;
  readonly httpCalls: RecordedHttpCall[];
  readonly wsUpgradeProtocols: string[][];
  readonly wsUpgradeOrigins: Array<string | string[] | undefined>;
  readonly rpcCalls: RecordedRpcCall[];
  readonly clientResponses: Array<{ id: string | number; result?: unknown }>;
  readonly activeSockets: Set<WsSocket>;
  setHttpHandler(
    handler: (
      req: IncomingMessage,
      res: ServerResponse,
    ) => void | Promise<void>,
  ): void;
  setRpcHandler(
    handler: (
      method: string,
      params: Record<string, unknown>,
      socket: WsSocket,
    ) => unknown | Promise<unknown>,
  ): void;
  broadcastJson(payload: unknown): void;
  dropAllSockets(code?: number, reason?: string): void;
  terminateAllSockets(): void;
  close(): Promise<void>;
}

const IncomingRpcSchema = z.object({
  id: z.union([z.string(), z.number()]),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

const IncomingClientResponseSchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
  result: z.unknown().optional(),
});

async function createMockGatewayHarness(): Promise<MockGatewayHarness> {
  const httpCalls: RecordedHttpCall[] = [];
  const wsUpgradeProtocols: string[][] = [];
  const wsUpgradeOrigins: Array<string | string[] | undefined> = [];
  const rpcCalls: RecordedRpcCall[] = [];
  const clientResponses: Array<{ id: string | number; result?: unknown }> = [];
  const activeSockets = new Set<WsSocket>();

  let customHttpHandler:
    | ((req: IncomingMessage, res: ServerResponse) => void | Promise<void>)
    | null = null;
  let customRpcHandler:
    | ((
        method: string,
        params: Record<string, unknown>,
        socket: WsSocket,
      ) => unknown | Promise<unknown>)
    | null = null;

  const server = http.createServer((req, res) => {
    httpCalls.push({
      method: req.method ?? "GET",
      url: req.url ?? "",
      ticketHeader: req.headers["x-hermes-gateway-ticket"],
      originHeader: req.headers.origin,
    });
    if (customHttpHandler) {
      void Promise.resolve(customHttpHandler(req, res));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ detail: "Not found" }));
  });

  const wss = new WebSocketServer({
    server,
    path: "/api/ws",
    handleProtocols: (protocols, req) => {
      wsUpgradeProtocols.push([...protocols]);
      wsUpgradeOrigins.push(req.headers.origin);
      if (protocols.has("hermes-gateway-v1")) {
        return "hermes-gateway-v1";
      }
      return false;
    },
  });

  wss.on("connection", (socket) => {
    activeSockets.add(socket);
    socket.on("close", () => {
      activeSockets.delete(socket);
    });
    socket.on("message", (raw) => {
      const parsedJson: unknown = JSON.parse(raw.toString());
      const parsed = IncomingRpcSchema.safeParse(parsedJson);
      if (!parsed.success) {
        const respParsed = IncomingClientResponseSchema.safeParse(parsedJson);
        if (respParsed.success) {
          clientResponses.push({
            id: respParsed.data.id,
            result: respParsed.data.result,
          });
        }
        return;
      }
      const { id, method } = parsed.data;
      const params = parsed.data.params ?? {};
      {
        rpcCalls.push({ id, method, params });
        void (async () => {
          try {
            const result = customRpcHandler
              ? await customRpcHandler(method, params, socket)
              : {};
            if (socket.readyState === socket.OPEN) {
              socket.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
            }
          } catch (error) {
            if (socket.readyState === socket.OPEN) {
              socket.send(
                JSON.stringify({
                  jsonrpc: "2.0",
                  id,
                  error: {
                    code: 4001,
                    message:
                      error instanceof Error ? error.message : String(error),
                    ...(error instanceof MockRpcError && error.data
                      ? { data: error.data }
                      : {}),
                  },
                }),
              );
            }
          }
        })();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Expected numeric loopback server address");
  }

  return {
    port: addr.port,
    httpCalls,
    wsUpgradeProtocols,
    wsUpgradeOrigins,
    rpcCalls,
    clientResponses,
    activeSockets,
    setHttpHandler(handler) {
      customHttpHandler = handler;
    },
    setRpcHandler(handler) {
      customRpcHandler = handler;
    },
    broadcastJson(payload) {
      const frame = JSON.stringify(payload);
      for (const socket of activeSockets) {
        if (socket.readyState === socket.OPEN) {
          socket.send(frame);
        }
      }
    },
    dropAllSockets(code = 1006, reason = "abrupt drop") {
      for (const socket of activeSockets) {
        socket.close(code, reason);
      }
    },
    terminateAllSockets() {
      for (const socket of activeSockets) {
        socket.terminate();
      }
    },
    async close() {
      for (const socket of activeSockets) {
        socket.terminate();
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

class FakeBroker implements TicketBrokerLike {
  readonly startCalls: number[] = [];
  readonly interactiveMints: string[] = [];
  readonly httpMints: Array<{ profile: string | undefined; ticket: string }> = [];
  closeCount = 0;
  private counter = 0;
  private readonly endpoint: GatewayEndpointInfo;
  private failNextInteractive = false;

  constructor(endpoint: GatewayEndpointInfo) {
    this.endpoint = endpoint;
  }

  failInteractiveOnce(): void {
    this.failNextInteractive = true;
  }

  async start(): Promise<GatewayEndpointInfo> {
    this.startCalls.push(Date.now());
    return this.endpoint;
  }

  async mintInteractive(): Promise<TicketMintResult> {
    if (this.failNextInteractive) {
      this.failNextInteractive = false;
      throw new Error("broker temporary failure");
    }
    this.counter += 1;
    const ticket = `tkt-ws-${this.counter}`;
    this.interactiveMints.push(ticket);
    return { ticket, expiresInSeconds: 60 };
  }

  async mintHttp(profile?: string): Promise<TicketMintResult> {
    this.counter += 1;
    const ticket = `tkt-http-${profile ?? "host"}-${this.counter}`;
    this.httpMints.push({ profile, ticket });
    return { ticket, expiresInSeconds: 60 };
  }

  async close(): Promise<void> {
    this.closeCount += 1;
  }
}

class FakeTunnel implements PortTunnelLike {
  readonly startedRemotePorts: number[] = [];
  closeCount = 0;
  private readonly localPort: number;
  private readonly onExit?: (error: SshTunnelError) => void;

  constructor(localPort: number, onExit?: (error: SshTunnelError) => void) {
    this.localPort = localPort;
    this.onExit = onExit;
  }

  async start(remotePort: number): Promise<{ localPort: number }> {
    this.startedRemotePorts.push(remotePort);
    return { localPort: this.localPort };
  }

  async close(): Promise<void> {
    this.closeCount += 1;
  }

  triggerUnexpectedExit(error: SshTunnelError): void {
    this.onExit?.(error);
  }
}

describe("HermesGatewayClient", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
  });

  it("dials /api/ws with Sec-WebSocket-Protocol ticket and no Origin, and fetches /api/sessions with x-hermes-gateway-ticket and no Origin", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    const broker = new FakeBroker({ host: "127.0.0.1", port: 8642 });
    const tunnel = new FakeTunnel(gateway.port);
    const config: HermesClientConfig = {
      connectionId: "zotDebian",
      mode: "ssh",
      sshHost: "zotDebian",
    };

    gateway.setHttpHandler((req, res) => {
      if (
        req.url ===
        "/api/sessions?profile=poteto&limit=30&exclude_sources=cron&min_messages=1&archived=exclude&order=recent"
      ) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [
              { id: "side-1", title: "Lint Fix", last_active: 1700000200 },
              { id: "canon-1", title: "Bot Chat", last_active: 1700000100 },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const client = new HermesGatewayClient(config, {
      createBroker: () => broker,
      createTunnel: () => tunnel,
    });
    cleanups.push(() => client.disconnect());

    await client.connect();

    expect(tunnel.startedRemotePorts).toEqual([8642]);
    expect(broker.interactiveMints).toEqual(["tkt-ws-1"]);
    expect(gateway.wsUpgradeProtocols[0]).toEqual([
      "hermes-gateway-v1",
      "hermes-gateway-ticket.tkt-ws-1",
    ]);
    expect(gateway.wsUpgradeOrigins[0]).toBeUndefined();
    expect(client.getStatus().kind).toBe("connected");

    const sessions = await client.listSessions("poteto");
    expect(broker.httpMints).toEqual([
      { profile: "poteto", ticket: "tkt-http-poteto-2" },
    ]);
    expect(gateway.httpCalls).toHaveLength(1);
    expect(gateway.httpCalls[0]).toEqual({
      method: "GET",
      url: "/api/sessions?profile=poteto&limit=30&exclude_sources=cron&min_messages=1&archived=exclude&order=recent",
      ticketHeader: "tkt-http-poteto-2",
      originHeader: undefined,
    });
    expect(sessions.map((s) => s.sessionId)).toEqual(["canon-1", "side-1"]);
    expect(sessions[0].isCanonicalBotChat).toBe(true);
  });

  it("skips SSH tunnel in local mode and queries /api/status for served profiles in listProfiles", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    const broker = new FakeBroker({ host: "127.0.0.1", port: gateway.port });
    let tunnelCreated = false;

    gateway.setHttpHandler((req, res) => {
      if (req.url === "/api/status") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ gateway_shared_with: ["poteto"] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    gateway.setRpcHandler((method) => {
      if (method === "profiles.list") {
        return {
          profiles: [
            {
              name: "poteto",
              display_name: "Poteto",
              canonical_session: { id: "bot-chat-1", running: false },
            },
            {
              name: "parked",
              display_name: "Parked",
              canonical_session: { id: "stale-should-dim" },
            },
          ],
        };
      }
      return {};
    });

    const client = new HermesGatewayClient(
      {
        connectionId: "local",
        mode: "local",
        sshHost: "",
      },
      {
        createBroker: () => broker,
        createTunnel: () => {
          tunnelCreated = true;
          return new FakeTunnel(gateway.port);
        },
      },
    );
    cleanups.push(() => client.disconnect());

    await client.connect();
    expect(tunnelCreated).toBe(false);

    const profiles = await client.listProfiles();
    expect(profiles).toHaveLength(2);
    expect(profiles[0]).toMatchObject({
      connectionId: "local",
      profile: "poteto",
      served: true,
      canonicalSessionId: "bot-chat-1",
    });
    expect(profiles[1]).toMatchObject({
      connectionId: "local",
      profile: "parked",
      served: false,
    });
    expect(gateway.httpCalls[0]).toEqual({
      method: "GET",
      url: "/api/status",
      ticketHeader: "tkt-http-host-2",
      originHeader: undefined,
    });
  });

  it("scrubs minted ticket strings from HTTP and RPC error messages via redactSecrets", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    const broker = new FakeBroker({ host: "127.0.0.1", port: gateway.port });
    gateway.setHttpHandler((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          detail: "Rejected ticket tkt-http-poteto-2 and ws tkt-ws-1",
        }),
      );
    });
    gateway.setRpcHandler(() => {
      throw new Error("bad token tkt-ws-1 in request");
    });

    const client = new HermesGatewayClient(
      { connectionId: "local", mode: "local", sshHost: "" },
      { createBroker: () => broker },
    );
    cleanups.push(() => client.disconnect());

    await client.connect();

    const httpErr = await client
      .listSessions("poteto")
      .catch((error: unknown) => error);
    expect(httpErr).toBeInstanceOf(HermesGatewayError);
    if (httpErr instanceof HermesGatewayError) {
      expect(httpErr.message).not.toContain("tkt-http-poteto-2");
      expect(httpErr.message).not.toContain("tkt-ws-1");
      expect(httpErr.message).toContain("[REDACTED]");
    }

    const rpcErr = await client.listGroups().catch((error: unknown) => error);
    expect(rpcErr).toBeInstanceOf(HermesGatewayError);
    if (rpcErr instanceof HermesGatewayError) {
      expect(rpcErr.message).not.toContain("tkt-ws-1");
      expect(rpcErr.message).toContain("[REDACTED]");
    }
  });

  it("sends prompt.submit, approval.respond, clarify.respond, and forwards live session events", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    const broker = new FakeBroker({ host: "127.0.0.1", port: gateway.port });
    gateway.setRpcHandler((method) => {
      if (method === "session.resume") {
        return {
          session_id: "sess-1",
          revision: 3,
          execution_generation: 7,
          running: false,
          messages: [{ role: "assistant", text: "Ready.", timestamp: 1700000100 }],
          prompts: [
            {
              kind: "approval",
              prompt_id: "ap-1",
              execution_generation: 7,
              command: "npm test",
              choices: ["once", "deny"],
            },
          ],
        };
      }
      if (method === "prompt.submit") {
        return { admission_id: "adm-1", status: "queued" };
      }
      if (method === "approval.respond" || method === "clarify.respond") {
        return { status: "resolved" };
      }
      return {};
    });

    const client = new HermesGatewayClient(
      { connectionId: "zotDebian", mode: "local", sshHost: "zotDebian" },
      { createBroker: () => broker },
    );
    cleanups.push(() => client.disconnect());

    const events: HermesGatewayEvent[] = [];
    client.onEvent((event) => events.push(event));

    await client.connect();
    const snapshot = await client.resumeSession("poteto", "sess-1");
    expect(snapshot.sessionId).toBe("sess-1");
    expect(snapshot.revision).toBe(3);
    expect(snapshot.pendingPrompts).toHaveLength(1);

    await client.submitPrompt("poteto", "sess-1", "Run the tests");
    const submitCall = gateway.rpcCalls.find((c) => c.method === "prompt.submit");
    expect(submitCall).toBeDefined();
    expect(submitCall?.params.profile).toBe("poteto");
    expect(submitCall?.params.session_id).toBe("sess-1");
    expect(submitCall?.params.text).toBe("Run the tests");
    expect(typeof submitCall?.params.submission_id).toBe("string");
    expect(String(submitCall?.params.submission_id).length).toBeGreaterThan(0);

    await client.respondPrompt("poteto", "sess-1", "ap-1", "approval", {
      choice: "once",
    });
    const approvalCall = gateway.rpcCalls.find(
      (c) => c.method === "approval.respond",
    );
    expect(approvalCall?.params).toEqual({
      profile: "poteto",
      session_id: "sess-1",
      prompt_id: "ap-1",
      execution_generation: 7,
      choice: "once",
    });

    gateway.broadcastJson({
      jsonrpc: "2.0",
      method: "event",
      params: {
        type: "clarify.request",
        session_id: "sess-1",
        execution_generation: 8,
        payload: {
          prompt_id: "cl-9",
          question: "Target branch?",
          choices: ["main", "feat"],
          execution_generation: 8,
        },
      },
    });
    gateway.broadcastJson({
      jsonrpc: "2.0",
      method: "event",
      params: {
        type: "message.delta",
        session_id: "sess-1",
        payload: { text: "Running ", turn_id: "t1", segment: 0 },
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      kind: "session_event",
      profile: "poteto",
      sessionId: "sess-1",
      event: {
        kind: "prompt_pending",
        prompt: { promptId: "cl-9", promptKind: "clarify" },
      },
    });
    expect(events[1]).toMatchObject({
      kind: "session_event",
      profile: "poteto",
      sessionId: "sess-1",
      event: { kind: "text_delta", delta: "Running " },
    });

    await client.respondPrompt("poteto", "sess-1", "cl-9", "clarify", {
      answer: "main",
    });
    const clarifyCall = gateway.rpcCalls.find(
      (c) => c.method === "clarify.respond",
    );
    expect(clarifyCall?.params).toEqual({
      profile: "poteto",
      session_id: "sess-1",
      prompt_id: "cl-9",
      execution_generation: 8,
      answer: "main",
    });
  });

  it("round-trips groups.list, groups.log, groups.send, groups.stop, groups.continue, groups.approve and forwards groups.changed", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    const broker = new FakeBroker({ host: "127.0.0.1", port: gateway.port });
    gateway.setRpcHandler((method) => {
      if (method === "groups.list") {
        return {
          rooms: [
            {
              room_id: "rm-1",
              name: "eng-delivery",
              members: [{ member_id: "poteto", profile: "poteto" }],
              updated_at: 1700000500,
              driver_status: { working: false },
            },
          ],
        };
      }
      if (method === "groups.log") {
        return {
          events: [
            {
              room_id: "rm-1",
              seq: 4,
              event_id: "ev-4",
              kind: "message.member",
              actor: { kind: "member", id: "poteto", profile: "poteto" },
              payload: { text: "@user check PR #188" },
              created_at: 1700000510,
            },
          ],
        };
      }
      if (method === "groups.send") {
        return { accepted: true };
      }
      if (method === "groups.stop") {
        return { cancelled: 1 };
      }
      if (method === "groups.continue") {
        return { continued: true, event: {} };
      }
      if (method === "groups.approve") {
        return { approved: true, result: { status: "resolved" } };
      }
      return {};
    });

    const client = new HermesGatewayClient(
      { connectionId: "zotDebian", mode: "local", sshHost: "zotDebian" },
      { createBroker: () => broker },
    );
    cleanups.push(() => client.disconnect());

    const events: HermesGatewayEvent[] = [];
    client.onEvent((event) => events.push(event));

    await client.connect();

    const groups = await client.listGroups();
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ roomId: "rm-1", name: "eng-delivery" });

    const log = await client.getGroupLog("rm-1", "eng-delivery", 3);
    expect(log.entries).toHaveLength(1);
    expect(log.escalation).toMatchObject({ kind: "group_escalation", seq: 4 });
    expect(gateway.rpcCalls.find((c) => c.method === "groups.log")?.params).toEqual({
      room_id: "rm-1",
      since_seq: 3,
    });

    await client.sendGroupMessage("rm-1", "@poteto ship it", "ev-user-1");
    expect(
      gateway.rpcCalls.find((c) => c.method === "groups.send")?.params,
    ).toEqual({
      room_id: "rm-1",
      event_id: "ev-user-1",
      payload: {
        text: "@poteto ship it",
        thread_id: "ev-user-1",
      },
    });

    await client.stopGroup("rm-1", "cancel-1");
    expect(
      gateway.rpcCalls.find((c) => c.method === "groups.stop")?.params,
    ).toEqual({
      room_id: "rm-1",
      cancel_id: "cancel-1",
    });

    await client.continueGroup("rm-1", "disc-ev-9");
    expect(
      gateway.rpcCalls.find((c) => c.method === "groups.continue")?.params,
    ).toEqual({
      room_id: "rm-1",
      discussion_event_id: "disc-ev-9",
    });

    await client.approveGroupRequest({
      roomId: "rm-1",
      memberId: "poteto",
      taskId: "task-1",
      executionGeneration: 2,
      requestId: "req-1",
      choice: "once",
    });
    expect(
      gateway.rpcCalls.find((c) => c.method === "groups.approve")?.params,
    ).toEqual({
      room_id: "rm-1",
      member_id: "poteto",
      task_id: "task-1",
      execution_generation: 2,
      request_id: "req-1",
      choice: "once",
    });

    gateway.broadcastJson({
      jsonrpc: "2.0",
      method: "event",
      params: {
        type: "groups.changed",
        payload: {
          room_ids: ["rm-1"],
          broadcast_id: "ep1:1",
        },
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(events).toEqual([
      {
        kind: "groups_changed",
        roomIds: ["rm-1"],
        broadcastId: "ep1:1",
      },
    ]);
  });

  it("transitions connected -> error -> connecting -> connected on abrupt WS close (1006), mints a fresh interactive ticket, and re-resumes watched sessions", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    const broker = new FakeBroker({ host: "127.0.0.1", port: gateway.port });
    const resumeCounts = new Map<string, number>();

    gateway.setRpcHandler((method, params) => {
      if (method === "session.resume") {
        const sid = String(params.session_id ?? "");
        const count = (resumeCounts.get(sid) ?? 0) + 1;
        resumeCounts.set(sid, count);
        return {
          session_id: sid,
          revision: count,
          execution_generation: 1,
          running: false,
          messages: [
            { role: "assistant", text: `snapshot-${count}`, timestamp: 1700000100 },
          ],
          prompts: [],
        };
      }
      return {};
    });

    const client = new HermesGatewayClient(
      { connectionId: "zotDebian", mode: "local", sshHost: "zotDebian" },
      {
        createBroker: () => broker,
        baseReconnectDelayMs: 15,
        maxReconnectDelayMs: 60,
      },
    );
    cleanups.push(() => client.disconnect());

    const statusHistory: ConnectionStatus["kind"][] = [];
    const events: HermesGatewayEvent[] = [];
    client.onStatus((status) => statusHistory.push(status.kind));
    client.onEvent((event) => events.push(event));

    await client.connect();
    await client.resumeSession("poteto", "sess-a");
    await client.resumeSession("pr-bot", "sess-b");
    await client.resumeSession("poteto", "sess-unwatched");
    client.unwatchSession("poteto", "sess-unwatched");

    statusHistory.length = 0;
    statusHistory.push(client.getStatus().kind);

    gateway.terminateAllSockets();

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`Timed out waiting for reconnect: ${statusHistory.join(" -> ")}`)),
        2000,
      );
      const stop = client.onStatus((status) => {
        if (status.kind === "connected") {
          clearTimeout(timeout);
          stop();
          resolve();
        }
      });
    });

    expect(statusHistory).toEqual([
      "connected",
      "error",
      "connecting",
      "connected",
    ]);
    expect(broker.interactiveMints).toEqual(["tkt-ws-1", "tkt-ws-2"]);
    expect(gateway.wsUpgradeProtocols[1]).toEqual([
      "hermes-gateway-v1",
      "hermes-gateway-ticket.tkt-ws-2",
    ]);
    expect(resumeCounts.get("sess-a")).toBe(2);
    expect(resumeCounts.get("sess-b")).toBe(2);
    expect(resumeCounts.get("sess-unwatched")).toBe(1);
    expect(
      events.filter(
        (e) =>
          e.kind === "session_event" &&
          e.event.kind === "snapshot" &&
          e.event.revision === 2,
      ),
    ).toHaveLength(2);
  });

  it("handles tunnel exit in ssh mode, manual reconnect(), and stops reconnecting after disconnect()", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    const broker = new FakeBroker({ host: "127.0.0.1", port: 8642 });
    const tunnels: FakeTunnel[] = [];

    const client = new HermesGatewayClient(
      { connectionId: "zotDebian", mode: "ssh", sshHost: "zotDebian" },
      {
        createBroker: () => broker,
        createTunnel: (_cfg, onExit) => {
          const t = new FakeTunnel(gateway.port, onExit);
          tunnels.push(t);
          return t;
        },
        baseReconnectDelayMs: 20,
        maxReconnectDelayMs: 40,
      },
    );
    cleanups.push(() => client.disconnect());

    await client.connect();
    expect(tunnels).toHaveLength(1);

    await client.reconnect();
    expect(tunnels[0].closeCount).toBe(1);
    expect(tunnels).toHaveLength(2);
    expect(client.getStatus().kind).toBe("connected");

    const { SshTunnelError: TunnelErrorClass } = await import(
      "../../../server/hermes/tunnel.js"
    );
    tunnels[1].triggerUnexpectedExit(
      new TunnelErrorClass("tunnel_exited", "SSH tunnel exited with code 255"),
    );

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Timed out waiting for SSH tunnel recovery")),
        2000,
      );
      const stop = client.onStatus((status) => {
        if (status.kind === "connected") {
          clearTimeout(timeout);
          stop();
          resolve();
        }
      });
    });

    expect(tunnels.length).toBeGreaterThanOrEqual(3);

    await client.disconnect();
    expect(client.getStatus()).toEqual({ kind: "disconnected" });
    const mintsAfterDisconnect = broker.interactiveMints.length;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(broker.interactiveMints.length).toBe(mintsAfterDisconnect);
  });

  it("retries with exponential backoff and recreates broker after a failed reconnect attempt", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    const brokers: FakeBroker[] = [];
    const client = new HermesGatewayClient(
      { connectionId: "local", mode: "local", sshHost: "" },
      {
        createBroker: () => {
          const b = new FakeBroker({ host: "127.0.0.1", port: gateway.port });
          brokers.push(b);
          return b;
        },
        baseReconnectDelayMs: 20,
        maxReconnectDelayMs: 40,
      },
    );
    cleanups.push(() => client.disconnect());

    await client.connect();
    expect(brokers).toHaveLength(1);
    brokers[0].failInteractiveOnce();

    const transitions: ConnectionStatus[] = [];
    client.onStatus((status) => transitions.push(status));

    gateway.terminateAllSockets();

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Timed out waiting for backoff recovery")),
        2000,
      );
      const stop = client.onStatus((status) => {
        if (status.kind === "connected") {
          clearTimeout(timeout);
          stop();
          resolve();
        }
      });
    });

    expect(transitions.map((s) => s.kind)).toEqual([
      "error",
      "connecting",
      "error",
      "connecting",
      "connected",
    ]);
    expect(brokers).toHaveLength(2);
    expect(brokers[0].closeCount).toBeGreaterThanOrEqual(1);
  });

  it("falls back cleanly when /api/status returns 404, handles sessions.changed/gateway.ready, and aborts in-flight connect on disconnect", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    gateway.setRpcHandler((method) => {
      if (method === "profiles.list") {
        return {
          profiles: [
            { name: "poteto", canonical_session: { id: "c-1" } },
            { name: "parked" },
          ],
        };
      }
      if (method === "groups.log") {
        return { events: [] };
      }
      return {};
    });

    const broker = new FakeBroker({ host: "127.0.0.1", port: gateway.port });
    const client = new HermesGatewayClient(
      { connectionId: "zotDebian", mode: "local", sshHost: "zotDebian" },
      { createBroker: () => broker },
    );
    cleanups.push(() => client.disconnect());

    const events: HermesGatewayEvent[] = [];
    client.onEvent((event) => events.push(event));

    await client.connect();

    const profiles = await client.listProfiles();
    expect(profiles.map((p) => [p.profile, p.served])).toEqual([
      ["poteto", true],
      ["parked", false],
    ]);

    await client.submitPrompt("poteto", "s1", "hi", "sub-explicit-1");
    expect(
      gateway.rpcCalls.find((c) => c.method === "prompt.submit")?.params
        .submission_id,
    ).toBe("sub-explicit-1");

    await client.getGroupLog("rm-1", "eng-delivery");
    expect(
      gateway.rpcCalls.find((c) => c.method === "groups.log")?.params,
    ).toEqual({ room_id: "rm-1" });

    gateway.broadcastJson({
      jsonrpc: "2.0",
      method: "event",
      params: { type: "gateway.ready", payload: { replay_epoch: "ep-1" } },
    });
    gateway.broadcastJson({
      jsonrpc: "2.0",
      method: "event",
      params: {
        type: "sessions.changed",
        payload: { profiles: ["poteto"] },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(events).toEqual([
      { kind: "sessions_changed", profiles: ["poteto"] },
    ]);

    await client.disconnect();

    let releaseStart: (() => void) | null = null;
    const slowBroker: TicketBrokerLike = {
      start: () =>
        new Promise<GatewayEndpointInfo>((resolve) => {
          releaseStart = () => resolve({ host: "127.0.0.1", port: gateway.port });
        }),
      mintInteractive: () => broker.mintInteractive(),
      mintHttp: (profile) => broker.mintHttp(profile),
      close: async () => {
        releaseStart?.();
      },
    };
    const abortingClient = new HermesGatewayClient(
      { connectionId: "zotDebian", mode: "local", sshHost: "zotDebian" },
      { createBroker: () => slowBroker },
    );
    const pendingConnect = abortingClient.connect();
    await abortingClient.disconnect();
    await expect(pendingConnect).rejects.toBeInstanceOf(HermesGatewayError);
    expect(abortingClient.getStatus()).toEqual({ kind: "disconnected" });
  });

  it("clears stale serverRequestIds across WS disconnect and reports socket.send failures in respondPrompt", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    gateway.setRpcHandler((method) => {
      if (method === "session.resume") {
        return {
          session_id: "sess-1",
          revision: 1,
          execution_generation: 3,
          running: false,
          messages: [],
          prompts: [
            {
              kind: "clarify",
              prompt_id: "srq-42",
              execution_generation: 3,
              question: "Continue?",
            },
          ],
        };
      }
      return { status: "resolved", prompt_id: "srq-42" };
    });

    const broker = new FakeBroker({ host: "127.0.0.1", port: gateway.port });
    const client = new HermesGatewayClient(
      { connectionId: "zotDebian", mode: "local", sshHost: "zotDebian" },
      {
        createBroker: () => broker,
        baseReconnectDelayMs: 15,
        maxReconnectDelayMs: 30,
      },
    );
    cleanups.push(() => client.disconnect());

    await client.connect();
    await client.resumeSession("poteto", "sess-1");

    gateway.broadcastJson({
      jsonrpc: "2.0",
      id: "srq-42",
      method: "clarify",
      params: {
        session_id: "sess-1",
        prompt_id: "srq-42",
        question: "Continue?",
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    gateway.terminateAllSockets();

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Timed out waiting for reconnect")),
        2000,
      );
      const stop = client.onStatus((status) => {
        if (status.kind === "connected") {
          clearTimeout(timeout);
          stop();
          resolve();
        }
      });
    });

    await client.respondPrompt("poteto", "sess-1", "srq-42", "clarify", {
      answer: "yes",
    });

    expect(gateway.clientResponses).toEqual([]);
    const clarifyCall = gateway.rpcCalls.find(
      (c) => c.method === "clarify.respond",
    );
    expect(clarifyCall?.params).toEqual({
      profile: "poteto",
      session_id: "sess-1",
      prompt_id: "srq-42",
      execution_generation: 3,
      answer: "yes",
    });

    await client.disconnect();

    class FailingSendSocket extends EventEmitter implements WebSocketLike {
      readonly CONNECTING = 0;
      readonly OPEN = 1;
      readonly CLOSING = 2;
      readonly CLOSED = 3;
      readyState = 1;
      failNextSend = true;
      readonly sentFrames: string[] = [];
      send(data: string, cb?: (err?: Error) => void): void {
        if (this.failNextSend) {
          this.failNextSend = false;
          cb?.(new Error("broken pipe"));
          return;
        }
        this.sentFrames.push(data);
        cb?.();
      }
      close(): void {
        this.readyState = 3;
        this.emit("close", 1000, Buffer.alloc(0));
      }
      terminate(): void {
        this.readyState = 3;
        this.emit("close", 1006, Buffer.alloc(0));
      }
    }
    const fakeSocket = new FailingSendSocket();
    const failSendClient = new HermesGatewayClient(
      { connectionId: "zotDebian", mode: "local", sshHost: "zotDebian" },
      {
        createBroker: () => broker,
        wsFactory: () => fakeSocket,
      },
    );
    await failSendClient.connect();
    fakeSocket.emit(
      "message",
      Buffer.from(
        JSON.stringify({
          jsonrpc: "2.0",
          id: "srq-99",
          method: "approval",
          params: {
            profile: "poteto",
            session_id: "sess-fail",
            prompt_id: "srq-99",
            command: "ls",
          },
        }),
      ),
    );
    await expect(
      failSendClient.respondPrompt("poteto", "sess-fail", "srq-99", "approval", {
        choice: "once",
      }),
    ).rejects.toThrow("broken pipe");
    await failSendClient.respondPrompt("poteto", "sess-fail", "srq-99", "approval", {
      choice: "once",
    });
    expect(fakeSocket.sentFrames).toHaveLength(1);
    expect(JSON.parse(fakeSocket.sentFrames[0] ?? "")).toEqual({
      jsonrpc: "2.0",
      id: "srq-99",
      result: { choice: "once" },
    });
    await failSendClient.disconnect();
  });

  it("handles tunnel exit during waitForSocketOpen without stalling or clobbering the recovered connection", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());
    gateway.setRpcHandler((method) =>
      method === "groups.list" ? { rooms: [] } : {},
    );

    const broker = new FakeBroker({ host: "127.0.0.1", port: 8642 });
    const tunnels: FakeTunnel[] = [];
    let socketDialCount = 0;

    class StalledFirstSocket extends EventEmitter implements WebSocketLike {
      readonly CONNECTING = 0;
      readonly OPEN = 1;
      readonly CLOSING = 2;
      readonly CLOSED = 3;
      readyState = 0;
      send(_data: string, cb?: (err?: Error) => void): void {
        cb?.();
      }
      close(): void {
        this.readyState = 3;
        this.emit("close", 1000, Buffer.alloc(0));
      }
      terminate(): void {
        this.readyState = 3;
        this.emit("close", 1006, Buffer.alloc(0));
      }
    }
    const stalledFirstSocket = new StalledFirstSocket();

    const client = new HermesGatewayClient(
      { connectionId: "zotDebian", mode: "ssh", sshHost: "zotDebian" },
      {
        createBroker: () => broker,
        createTunnel: (_cfg, onExit) => {
          const t = new FakeTunnel(gateway.port, onExit);
          tunnels.push(t);
          return t;
        },
        baseReconnectDelayMs: 15,
        maxReconnectDelayMs: 30,
        connectTimeoutMs: 500,
        wsFactory: (url, protocols) => {
          socketDialCount += 1;
          if (socketDialCount === 1) {
            queueMicrotask(() => {
              tunnels[0]?.triggerUnexpectedExit(
                new SshTunnelError("tunnel_exited", "SSH exited mid-handshake"),
              );
            });
            return stalledFirstSocket;
          }
          return new WebSocket(url, protocols);
        },
      },
    );
    cleanups.push(() => client.disconnect());

    const startedAt = Date.now();
    await expect(client.connect()).rejects.toBeInstanceOf(HermesGatewayError);
    expect(Date.now() - startedAt).toBeLessThan(250);

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Timed out waiting for recovered connection")),
        2000,
      );
      const stop = client.onStatus((status) => {
        if (status.kind === "connected") {
          clearTimeout(timeout);
          stop();
          resolve();
        }
      });
    });

    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(tunnels).toHaveLength(2);
    expect(tunnels[1].closeCount).toBe(0);
    expect(client.getStatus().kind).toBe("connected");
    await expect(client.listGroups()).resolves.toEqual([]);
  });

  it("rejects connect() when joining a failing background reconnect attempt", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    let releaseSlowMint: () => void = () => undefined;
    let mintCount = 0;
    const broker: TicketBrokerLike = {
      start: async () => ({ host: "127.0.0.1", port: gateway.port }),
      mintInteractive: async () => {
        mintCount += 1;
        if (mintCount === 2) {
          await new Promise<void>((resolve) => {
            releaseSlowMint = resolve;
          });
          throw new Error("background retry mint failed");
        }
        return { ticket: `tkt-${mintCount}`, expiresInSeconds: 60 };
      },
      mintHttp: async () => ({ ticket: "tkt-http", expiresInSeconds: 60 }),
      close: async () => {
        releaseSlowMint();
      },
    };

    const client = new HermesGatewayClient(
      { connectionId: "local", mode: "local", sshHost: "" },
      {
        createBroker: () => broker,
        baseReconnectDelayMs: 15,
        maxReconnectDelayMs: 30,
      },
    );
    cleanups.push(() => client.disconnect());

    await client.connect();

    const retryConnecting = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Timed out waiting for background retry")),
        2000,
      );
      let sawError = false;
      const stop = client.onStatus((status) => {
        if (status.kind === "error") {
          sawError = true;
        } else if (sawError && status.kind === "connecting") {
          clearTimeout(timeout);
          stop();
          resolve();
        }
      });
    });

    gateway.terminateAllSockets();
    await retryConnecting;

    const joinedConnect = client.connect();
    releaseSlowMint();

    await expect(joinedConnect).rejects.toBeInstanceOf(HermesGatewayError);
    expect(client.getStatus().kind).toBe("error");
  });

  it("recursively scrubs minted tickets from nested objects and arrays inside JSON-RPC error.data", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    const broker = new FakeBroker({ host: "127.0.0.1", port: gateway.port });
    gateway.setRpcHandler(() => {
      throw new MockRpcError("nested leak tkt-ws-1", {
        reason: "invalid_request",
        details: {
          headers: ["sec-websocket-protocol: tkt-ws-1"],
          nested: [{ token: "tkt-ws-1", ok: false }],
        },
      });
    });

    const client = new HermesGatewayClient(
      { connectionId: "local", mode: "local", sshHost: "" },
      { createBroker: () => broker },
    );
    cleanups.push(() => client.disconnect());

    await client.connect();
    const caught = await client.listGroups().catch((err: unknown) => err);
    expect(caught).toBeInstanceOf(HermesGatewayError);
    if (caught instanceof HermesGatewayError) {
      const serialized = JSON.stringify(caught.data);
      expect(serialized).not.toContain("tkt-ws-1");
      expect(serialized).toContain("[REDACTED]");
    }
  });

  it("resolves execution_generation from info, pending_approval, pending_clarify, and open_requests on session.resume", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    const broker = new FakeBroker({ host: "127.0.0.1", port: gateway.port });
    gateway.setRpcHandler((method, params) => {
      if (method === "session.resume") {
        if (params.session_id === "s-info") {
          return {
            session_id: "s-info",
            info: { execution_generation: 4 },
            prompts: [{ kind: "approval", prompt_id: "ap-info", command: "ls" }],
          };
        }
        if (params.session_id === "s-legacy") {
          return {
            session_id: "s-legacy",
            pending_approval: {
              request_id: "ap-leg",
              execution_generation: 5,
              command: "pwd",
            },
            pending_clarify: {
              prompt_id: "cl-leg",
              execution_generation: 6,
              question: "Which env?",
            },
            open_requests: [
              {
                id: "cl-open",
                method: "clarify",
                params: {
                  question: "Confirm?",
                  execution_generation: 7,
                },
              },
            ],
          };
        }
      }
      return { status: "resolved" };
    });

    const client = new HermesGatewayClient(
      { connectionId: "zotDebian", mode: "local", sshHost: "zotDebian" },
      { createBroker: () => broker },
    );
    cleanups.push(() => client.disconnect());

    await client.connect();
    await client.resumeSession("poteto", "s-info");
    await client.resumeSession("poteto", "s-legacy");

    await client.respondPrompt("poteto", "s-info", "ap-info", "approval", {
      choice: "once",
    });
    await client.respondPrompt("poteto", "s-legacy", "ap-leg", "approval", {
      choice: "once",
    });
    await client.respondPrompt("poteto", "s-legacy", "cl-leg", "clarify", {
      answer: "prod",
    });
    await client.respondPrompt("poteto", "s-legacy", "cl-open", "clarify", {
      answer: "yes",
    });

    const respondCalls = gateway.rpcCalls.filter(
      (c) => c.method === "approval.respond" || c.method === "clarify.respond",
    );
    expect(respondCalls.map((c) => [c.params.prompt_id, c.params.execution_generation])).toEqual([
      ["ap-info", 4],
      ["ap-leg", 5],
      ["cl-leg", 6],
      ["cl-open", 7],
    ]);
  });

  it("aborts and times out a real ws.WebSocket in CONNECTING without emitting an unhandled error event", async () => {
    const sockets = new Set<net.Socket>();
    let onTcpAccept: (() => void) | null = null;
    const silentTcpServer = net.createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      onTcpAccept?.();
      onTcpAccept = null;
    });
    await new Promise<void>((resolve, reject) => {
      silentTcpServer.once("error", reject);
      silentTcpServer.listen(0, "127.0.0.1", () => resolve());
    });
    cleanups.push(async () => {
      for (const s of sockets) {
        s.destroy();
      }
      await new Promise<void>((resolve) => silentTcpServer.close(() => resolve()));
    });

    const address = silentTcpServer.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected numeric loopback TCP address");
    }

    const broker = new FakeBroker({ host: "127.0.0.1", port: 8642 });
    const tunnels: FakeTunnel[] = [];

    const firstAccepted = new Promise<void>((resolve) => {
      onTcpAccept = resolve;
    });
    const abortClient = new HermesGatewayClient(
      { connectionId: "zotDebian", mode: "ssh", sshHost: "zotDebian" },
      {
        createBroker: () => broker,
        createTunnel: (_cfg, onExit) => {
          const t = new FakeTunnel(address.port, onExit);
          tunnels.push(t);
          return t;
        },
        baseReconnectDelayMs: 5_000,
        maxReconnectDelayMs: 5_000,
        connectTimeoutMs: 5_000,
      },
    );
    cleanups.push(() => abortClient.disconnect());

    const tunnelAbortConnect = abortClient.connect();
    await firstAccepted;
    tunnels[0]?.triggerUnexpectedExit(
      new SshTunnelError("tunnel_exited", "SSH exited while real ws CONNECTING"),
    );
    await expect(tunnelAbortConnect).rejects.toBeInstanceOf(HermesGatewayError);
    await abortClient.disconnect();

    const secondAccepted = new Promise<void>((resolve) => {
      onTcpAccept = resolve;
    });
    const disconnectClient = new HermesGatewayClient(
      { connectionId: "local", mode: "local", sshHost: "" },
      {
        createBroker: () => new FakeBroker({ host: "127.0.0.1", port: address.port }),
        baseReconnectDelayMs: 5_000,
        maxReconnectDelayMs: 5_000,
        connectTimeoutMs: 5_000,
      },
    );
    cleanups.push(() => disconnectClient.disconnect());

    const disconnectConnect = disconnectClient.connect();
    await secondAccepted;
    await disconnectClient.disconnect();
    await expect(disconnectConnect).rejects.toBeInstanceOf(HermesGatewayError);

    const timeoutClient = new HermesGatewayClient(
      { connectionId: "local", mode: "local", sshHost: "" },
      {
        createBroker: () => new FakeBroker({ host: "127.0.0.1", port: address.port }),
        baseReconnectDelayMs: 5_000,
        maxReconnectDelayMs: 5_000,
        connectTimeoutMs: 30,
      },
    );
    cleanups.push(() => timeoutClient.disconnect());

    await expect(timeoutClient.connect()).rejects.toBeInstanceOf(HermesGatewayError);
    await timeoutClient.disconnect();

    await new Promise((resolve) => setTimeout(resolve, 40));
  });

  it("restarts only the dead ticket broker (single-flight) on process_exited during mintHttpTicket while preserving live tunnel and WS", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    gateway.setHttpHandler((req, res) => {
      if (
        req.url ===
          "/api/sessions?profile=poteto&limit=30&exclude_sources=cron&min_messages=1&archived=exclude&order=recent" ||
        req.url ===
          "/api/sessions?profile=pr-bot&limit=30&exclude_sources=cron&min_messages=1&archived=exclude&order=recent"
      ) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const brokers: FakeBroker[] = [];
    const tunnels: FakeTunnel[] = [];
    let failFirstBrokerHttp = false;
    let firstBrokerHttpError: Error | null = null;

    const client = new HermesGatewayClient(
      { connectionId: "zotDebian", mode: "ssh", sshHost: "zotDebian" },
      {
        createBroker: () => {
          const idx = brokers.length;
          const broker = new FakeBroker({ host: "127.0.0.1", port: 8642 });
          if (idx === 0) {
            const origMintHttp = broker.mintHttp.bind(broker);
            broker.mintHttp = async (profile?: string) => {
              if (failFirstBrokerHttp && firstBrokerHttpError) {
                throw firstBrokerHttpError;
              }
              return origMintHttp(profile);
            };
          }
          brokers.push(broker);
          return broker;
        },
        createTunnel: (_cfg, onExit) => {
          const t = new FakeTunnel(gateway.port, onExit);
          tunnels.push(t);
          return t;
        },
      },
    );
    cleanups.push(() => client.disconnect());

    await client.connect();
    expect(brokers).toHaveLength(1);
    expect(tunnels).toHaveLength(1);
    expect(gateway.activeSockets.size).toBe(1);

    // Non-dead broker errors (e.g. profile_not_served) must NOT restart the broker.
    failFirstBrokerHttp = true;
    firstBrokerHttpError = new HermesTicketError(
      "profile_not_served",
      "profile not served",
    );
    await expect(client.listSessions("poteto")).rejects.toMatchObject({
      code: "profile_not_served",
    });
    expect(brokers).toHaveLength(1);
    expect(brokers[0]?.closeCount).toBe(0);

    // Dead broker error (process_exited) triggers single-flight broker-only restart for concurrent calls.
    firstBrokerHttpError = new HermesTicketError(
      "process_exited",
      "Ticket broker exited with code 255",
    );
    const [sessionsA, sessionsB] = await Promise.all([
      client.listSessions("poteto"),
      client.listSessions("pr-bot"),
    ]);
    expect(sessionsA).toEqual([]);
    expect(sessionsB).toEqual([]);
    expect(brokers).toHaveLength(2);
    expect(brokers[0]?.closeCount).toBe(1);
    expect(brokers[1]?.startCalls).toHaveLength(1);
    expect(tunnels).toHaveLength(1);
    expect(tunnels[0]?.closeCount).toBe(0);
    expect(gateway.activeSockets.size).toBe(1);
    expect(client.getStatus().kind).toBe("connected");
  });

  it("rejects httpGetJson cleanly when the server drops the connection mid-body", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    gateway.setHttpHandler((_req, res) => {
      res.writeHead(200, {
        "content-type": "application/json",
        "content-length": "100",
      });
      res.write('{"partial":');
      res.socket?.destroy();
    });

    const broker = new FakeBroker({ host: "127.0.0.1", port: gateway.port });
    const client = new HermesGatewayClient(
      { connectionId: "local", mode: "local", sshHost: "" },
      { createBroker: () => broker, requestTimeoutMs: 5_000 },
    );
    cleanups.push(() => client.disconnect());

    await client.connect();
    const startedAt = Date.now();
    const caught = await client.listSessions("poteto").catch((err: unknown) => err);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(caught).toBeInstanceOf(HermesGatewayError);
    if (caught instanceof HermesGatewayError) {
      expect(caught.code).toBe("http_error");
    }
  });

  it("transitions state out of connected before awaiting closeTransport in reconnect() and accepts nullable execution_generation", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    gateway.setRpcHandler((method) => {
      if (method === "session.resume") {
        return {
          session_id: "s-null-gen",
          execution_generation: null,
          info: { execution_generation: null },
          prompts: [
            {
              kind: "approval",
              prompt_id: "ap-null",
              execution_generation: null,
              command: "ls",
            },
          ],
          open_requests: [
            {
              id: 7,
              method: "clarify",
              execution_generation: null,
              params: {
                question: "Continue?",
                execution_generation: null,
              },
            },
          ],
        };
      }
      return { status: "resolved" };
    });

    let statusDuringClose: ConnectionStatus["kind"] | null = null;
    const broker = new FakeBroker({ host: "127.0.0.1", port: gateway.port });
    let clientRef: HermesGatewayClient | null = null;
    const origClose = broker.close.bind(broker);
    broker.close = async () => {
      statusDuringClose = clientRef?.getStatus().kind ?? null;
      await origClose();
    };

    const client = new HermesGatewayClient(
      { connectionId: "local", mode: "local", sshHost: "" },
      { createBroker: () => broker },
    );
    clientRef = client;
    cleanups.push(() => client.disconnect());

    await client.connect();
    const snap = await client.resumeSession("poteto", "s-null-gen");
    expect(snap.pendingPrompts).toHaveLength(2);

    await client.reconnect();
    expect(statusDuringClose).toBe("disconnected");
    expect(client.getStatus().kind).toBe("connected");
  });

  it("calls profiles.get_asset via getProfileAsset and validates allowed image data URLs", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    let nextAssetResult: unknown = {
      found: true,
      mime: "image/png",
      size: 3,
      data: "AQID",
    };
    gateway.setRpcHandler((method) => {
      if (method === "profiles.get_asset") {
        return nextAssetResult;
      }
      return {};
    });

    const broker = new FakeBroker({ host: "127.0.0.1", port: gateway.port });
    const client = new HermesGatewayClient(
      { connectionId: "local", mode: "local", sshHost: "" },
      { createBroker: () => broker },
    );
    cleanups.push(() => client.disconnect());

    await client.connect();

    await expect(client.getProfileAsset("poteto")).resolves.toBe(
      "data:image/png;base64,AQID",
    );
    expect(gateway.rpcCalls.at(-1)).toMatchObject({
      method: "profiles.get_asset",
      params: { name: "poteto", asset: "avatar" },
    });

    nextAssetResult = { found: false };
    await expect(client.getProfileAsset("poteto", "avatar")).resolves.toBeNull();

    nextAssetResult = {
      found: true,
      mime: "image/svg+xml",
      size: 12,
      data: "PHN2Zz48L3N2Zz4=",
    };
    await expect(client.getProfileAsset("poteto")).resolves.toBeNull();

    await expect(client.getProfileAsset("   ")).rejects.toMatchObject({
      code: "invalid_params",
    });
  });

  it("creates bot sessions via session.create and group rooms via groups.create with strict Hermes params", async () => {
    const gateway = await createMockGatewayHarness();
    cleanups.push(() => gateway.close());

    gateway.setRpcHandler((method, params) => {
      if (method === "session.create") {
        return {
          session_id: "live-new-1",
          stored_session_id: "stored-new-1",
          message_count: 0,
          messages: [],
          info: {
            title: typeof params.title === "string" ? params.title : null,
            started_at: 1793978900,
            last_active_at: 1793978905,
            running: false,
          },
        };
      }
      if (method === "groups.create") {
        return {
          room: {
            room_id: String(params.room_id),
            name: String(params.name),
            members: params.members,
            created_at: 1793978910,
            updated_at: 1793978910,
          },
        };
      }
      return {};
    });

    const broker = new FakeBroker({ host: "127.0.0.1", port: gateway.port });
    const client = new HermesGatewayClient(
      { connectionId: "zotDebian", mode: "local", sshHost: "" },
      { createBroker: () => broker },
    );
    cleanups.push(() => client.disconnect());

    await client.connect();

    const session = await client.createSession("poteto");
    expect(session).toMatchObject({
      connectionId: "zotDebian",
      profile: "poteto",
      sessionId: "stored-new-1",
      title: "New chat",
      isCanonicalBotChat: false,
      messageCount: 0,
    });
    expect(gateway.rpcCalls.at(-1)).toMatchObject({
      method: "session.create",
      params: {
        profile: "poteto",
        source: "local",
        follow_profile_config: true,
      },
    });
    expect(gateway.rpcCalls.at(-1)?.params).not.toHaveProperty("title");

    const titledSession = await client.createSession("poteto", "  Release triage  ");
    expect(titledSession.title).toBe("Release triage");
    expect(gateway.rpcCalls.at(-1)?.params).toEqual({
      profile: "poteto",
      source: "local",
      follow_profile_config: true,
      title: "Release triage",
    });

    await expect(client.createSession("   ")).rejects.toMatchObject({
      code: "invalid_params",
    });

    const room = await client.createGroup({
      roomId: "room-uuid-1",
      name: "  Delivery Room  ",
      members: [
        { profile: "poteto", displayName: "Poteto" },
        { profile: "POTETO", displayName: "Duplicate ignored" },
        { profile: "pr-bot" },
      ],
    });
    expect(room).toMatchObject({
      connectionId: "zotDebian",
      roomId: "room-uuid-1",
      name: "Delivery Room",
      members: ["poteto", "pr-bot"],
    });
    expect(gateway.rpcCalls.at(-1)).toMatchObject({
      method: "groups.create",
      params: {
        room_id: "room-uuid-1",
        name: "Delivery Room",
        members: [
          {
            member_id: "poteto",
            profile: "poteto",
            handle: "poteto",
            display_name: "Poteto",
          },
          {
            member_id: "pr-bot",
            profile: "pr-bot",
            handle: "pr-bot",
          },
        ],
      },
    });

    await expect(
      client.createGroup({ name: "Too few", members: [{ profile: "poteto" }] }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    await expect(
      client.createGroup({
        name: "Reserved",
        members: [{ profile: "poteto" }, { profile: "all" }],
      }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    await expect(
      client.createGroup({
        name: "Too many",
        members: [
          { profile: "b1" },
          { profile: "b2" },
          { profile: "b3" },
          { profile: "b4" },
          { profile: "b5" },
          { profile: "b6" },
          { profile: "b7" },
        ],
      }),
    ).rejects.toMatchObject({ code: "invalid_params" });
  });
});
