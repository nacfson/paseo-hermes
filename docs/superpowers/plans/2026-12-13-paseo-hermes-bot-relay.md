# Paseo and Hermes Bot Relay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the standalone `paseo-hermes` Paseo plugin so your live Hermes bots, bot chat sessions, group chats, linked Paseo coding workers, and clickable approvals all work inside Paseo without changing Paseo or Hermes core.

**Architecture:** A TypeScript Paseo plugin (`@getpaseo/plugin` 0.20.3) split into a server daemon bridge and a React Native client UI. The server maintains one SSH tunnel and one `hermes gateway tickets --serve` broker to `zotDebian`'s shared Hermes gateway, hooks Paseo's native agent lifecycle events directly, coordinates unified `NeedsYouItem` state with `requestId`-deduplicated Hermes sync on every click, and exposes typed Zod RPCs and live subscriptions. The client pins **Needs You**, group chats, and bots at the top of Paseo's normal **Workspaces** sidebar via `addSidebarHeaderItem`, opens split Bot Chat and Group Chat screens with inline `<AgentChat />` focus, and badges bot-owned workspaces.

**Tech Stack:** TypeScript 5.9, Node.js 22, `@getpaseo/plugin` 0.20.3, React 19, React Native 0.81, Zod 4, `ws`, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-13-paseo-hermes-bot-relay-design.md`

## Global Constraints

- All Paseo integration must use `@getpaseo/plugin` `>=0.20.3` on `debian-0` (`srv_LFj_G7cnqIft`) with zero edits to Paseo core.

- All Hermes communication must use Hermes's existing gateway protocol (`hermes gateway tickets --serve`, `Sec-WebSocket-Protocol: hermes-gateway-v1, hermes-gateway-ticket.<ticket>`, `x-hermes-gateway-ticket` without an `Origin` header, `profiles.list`, `/api/sessions`, `session.resume`, `session.events.since`, `prompt.submit`, `approval.respond`, `clarify.respond`, `groups.list`, `groups.state`, `groups.log`, `groups.send`, `groups.stop`, `groups.continue`, `groups.approve`) with zero edits to Hermes core.

- Client UI must use React Native primitives and `@getpaseo/plugin/client/ui` components so it runs on Paseo Desktop, Web, and Mobile.

- Sidebar integration must use `addSidebarHeaderItem` with `SidebarRow` and `SidebarSeparator` so Paseo's native **Workspaces** sidebar and `addWorkspaceRowBadgeItem` stay intact.

- Hermes connects to one shared multiplexed gateway on `zotDebian` by default, with a local `hermes gateway tickets --serve` mode available in settings.

- Untagged active `debian-0` coding agents link automatically to `poteto` unless `labels["hermes-bot"]` names another bot.

- Every resolved decision on a linked Paseo worker, including **Allow Once**, sends one deduplicated `prompt.submit` sync message to the owning bot's canonical `Bot Chat`.

- Tool permissions are never auto-approved; single-use Hermes tickets stay in server memory only and are never logged or sent to the client.

## Review Focus

- Duplicate Hermes LLM turns when a Relay click also fires `agent.permission.after`: deduplicating by `requestId` must guarantee exactly one `prompt.submit` per resolved request, while decisions clicked in Paseo's native workspace tab or embedded `AgentChat` still sync once. (Tested in Task 5)

- `Antigravity` `ask_question` stall when `respondToPermission` with `updatedInput` is ignored or rejected: `paseo-bridge.ts` must verify or fall back cleanly to `deny` plus `sendPrompt` with formatted answers so the coding worker resumes reliably. (Tested in Task 6)

- SSH tunnel drop or Hermes gateway restart mid-session: `HermesGatewayClient` must transition `ConnectionStatus` cleanly, mint a fresh host-scoped `interactive` ticket, and re-attach active `session.resume` and group subscriptions. (Tested in Task 4)

- Ticket credential leak or forbidden `Origin` header on `native-http`: ticket strings must be redacted from thrown errors and logs, and `native-http` requests must send `x-hermes-gateway-ticket` without an `Origin` header. (Tested in Tasks 2 and 4)

- Unserved Hermes profiles and false `@user` group escalations: profiles absent from `gateway_shared_with` must render `served: false` without failing the roster, and `@user` inside fenced code blocks or older than the user's latest message must not raise `group_escalation`. (Tested in Task 3)

## File Structure

- `package.json`, `paseo-plugin.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`: plugin package manifest, Paseo plugin metadata, strict TS config, test config.

- `shared/types.ts`: pure domain types (`ConnectionStatus`, `BotEntry`, `BotSessionSummary`, `GroupRoomSummary`, `GroupLogEntry`, `ChatMessage`, `WorkerLink`, `NeedsYouItem`, `RelaySnapshot`, `SessionStreamEvent`, `GroupStreamEvent`, `PluginSettingsValues`).

- `shared/contracts.ts`: Zod schemas, `defineSettings`, `defineRpc`, and `defineSubscription` contracts shared by server and client.

- `server/hermes/tickets.ts`: JSON-lines broker wrapping `ssh <host> hermes gateway tickets --serve` or local `hermes gateway tickets --serve` with single-use ticket minting and secret redaction.

- `server/hermes/tunnel.ts`: SSH local port-forward supervisor allocating an ephemeral loopback port and tearing down cleanly on close.

- `server/hermes/protocol.ts`: pure boundary parsers converting Hermes wire payloads (`profiles.list`, `/api/sessions`, `session.resume`, session events, `groups.*`) into validated domain types and detecting active `@user` escalations.

- `server/hermes/client.ts`: live Hermes gateway client combining `tickets.ts`, `tunnel.ts`, WS JSON-RPC (`hermes-gateway-v1`), `native-http` calls, reconnect backoff, and active viewer re-attachment.

- `server/relay/worker-linking.ts`: pure worker owner resolution (`labels["hermes-bot"]` then fallback `poteto`), `NeedsYouItem` mappers for Paseo permission/question/plan requests, and answer formatters.

- `server/relay/coordinator.ts`: pure domain state store combining Hermes bots/groups and Paseo workers, unified `NeedsYouItem` queue, `requestId` deduplication, and sync message builder.

- `server/relay/paseo-bridge.ts`: Paseo daemon lifecycle adapter (`agent.*` hooks, startup hydration via `PaseoApi`, permission/plan/`ask_question` resolution with stall fallback).

- `index.server.ts`: thin Paseo server plugin entry wiring settings, `HermesGatewayClient`, `PaseoBridge`, `RelayCoordinator`, and RPC/subscription handlers.

- `client/hooks/useRelayState.ts`: client subscription hooks for relay snapshot, live bot session transcript, and live group chat room log.

- `client/components/SidebarRows.tsx`: `addSidebarHeaderItem` rendering **Needs You**, group chats, and Hermes bots at the top of Paseo's normal sidebar.

- `client/components/WorkspaceBadge.tsx`: `addWorkspaceRowBadgeItem` marking bot-owned workspaces and warning state.

- `client/components/DecisionCards.tsx`: inline clickable cards for all 6 `NeedsYouItem` variants.

- `client/components/RelayPane.tsx`: split right-hand Relay pane with `WorkerLink` cards, `DecisionCards`, **Open Workspace Tab**, and single-worker inline `<AgentChat />` expansion.

- `client/screens/BotChatScreen.tsx`: Bot Chat screen with session picker (`Bot Chat` plus past sessions), `Markdown` transcript, handoff/sync banners, `@mention` composer, and responsive `RelayPane`.

- `client/screens/GroupChatScreen.tsx`: Group Chat screen with member header, room log, `@mention` composer, inline room approvals, and member-bot `RelayPane`.

- `client/screens/NeedsYouScreen.tsx`: unified **Needs You** inbox screen across Hermes and Paseo.

- `client/screens/SettingsScreen.tsx`: plugin settings screen (`SettingsSection`, `SettingsSelect`, `SettingsInput`, `SettingsSwitch`).

- `index.client.tsx`: thin Paseo client plugin entry registering sidebar rows, screens, workspace badges, and settings screen.

---

### Task 1: Project scaffold, shared domain types, and Zod RPC contracts

**Files:**
- Create: `package.json`
- Create: `paseo-plugin.json`
- Create: `tsconfig.json`
- Create: `vitest.config.ts`
- Create: `.gitignore`
- Create: `shared/types.ts`
- Create: `shared/contracts.ts`
- Test: `tests/shared/contracts.test.ts`

**Interfaces:**
- Consumes: `@getpaseo/plugin` (`defineRpc`, `defineSubscription`, `defineSettings`), `zod`
- Produces:
  - `shared/types.ts`: `ConnectionStatus`, `BotEntry`, `BotSessionSummary`, `GroupRoomSummary`, `GroupLogEntry`, `ChatMessage`, `WorkerLink`, `NeedsYouItem`, `RelaySnapshot`, `SessionStreamEvent`, `GroupStreamEvent`, `PluginSettingsValues`
  - `shared/contracts.ts`: `RELAY_SETTINGS`, `DEFAULT_SETTINGS`, `RPC_GET_SNAPSHOT`, `RPC_SEND_BOT_MESSAGE`, `RPC_SEND_GROUP_MESSAGE`, `RPC_GROUP_CONTROL`, `RPC_RESOLVE_PASEO_PERMISSION`, `RPC_ANSWER_PASEO_QUESTION`, `RPC_RESOLVE_HERMES_PROMPT`, `RPC_RESOLVE_GROUP_APPROVAL`, `RPC_DISMISS_ESCALATION`, `RPC_RECONNECT_HERMES`, `SUB_RELAY_STATE`, `SUB_BOT_SESSION`, `SUB_GROUP_ROOM`

- [ ] **Step 1: Initialize git repo and plugin package configuration**

Initialize git in `/home/nacfson/Projects/paseo-hermes` if not initialized, and create `paseo-plugin.json` (`id: "paseo-hermes"`, `requirements: { paseo: ">=0.20.3" }`), `package.json` (with `@getpaseo/plugin` resolved from the installed Paseo version or `0.20.3`, `ws`, `@types/ws`, `react`, `react-native`, `zod`, `typescript`, `vitest`), `tsconfig.json` (`strict: true`, `jsx: "react-jsx"`, `moduleResolution: "Bundler"`, `noEmit: true`), `vitest.config.ts`, and `.gitignore` (`node_modules/`, `dist/`, `.superpowers/`). Install dependencies with `npm install`.

- [ ] **Step 2: Write the failing contract test**

Create `tests/shared/contracts.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  RELAY_SETTINGS,
  RPC_ANSWER_PASEO_QUESTION,
  RPC_GET_SNAPSHOT,
  SUB_RELAY_STATE,
} from "../../shared/contracts.js";

describe("shared contracts", () => {
  it("validates default settings with zotDebian SSH and poteto fallback", () => {
    const parsed = RELAY_SETTINGS.schema.parse(DEFAULT_SETTINGS);
    expect(parsed.transportMode).toBe("ssh");
    expect(parsed.sshHost).toBe("zotDebian");
    expect(parsed.defaultOwnerBot).toBe("poteto");
    expect(parsed.botLabelKey).toBe("hermes-bot");
    expect(parsed.syncAllowOnce).toBe(true);
  });

  it("validates all 6 NeedsYouItem variants in relay snapshot", () => {
    const snapshot = RPC_GET_SNAPSHOT.output.parse({
      connection: { kind: "connected", connectedAt: "2026-12-13T08:00:00Z" },
      bots: [],
      groups: [],
      workers: [],
      needsYou: [
        {
          id: "p1",
          kind: "paseo_permission",
          agentId: "a1",
          workspaceId: "w1",
          requestId: "r1",
          botProfile: "poteto",
          title: "Shell",
          commandOrDetail: "pytest",
          actions: [{ id: "allow", label: "Allow", behavior: "allow" }],
          createdAt: "2026-12-13T08:00:00Z",
        },
        {
          id: "q1",
          kind: "paseo_question",
          agentId: "a1",
          workspaceId: "w1",
          requestId: "r2",
          botProfile: "poteto",
          title: "Lock scope",
          questions: [{ question: "Which?", options: [{ label: "A" }], multiSelect: false }],
          createdAt: "2026-12-13T08:00:01Z",
        },
        {
          id: "pl1",
          kind: "paseo_plan",
          agentId: "a1",
          workspaceId: "w1",
          requestId: "r3",
          botProfile: "poteto",
          title: "Plan",
          planMarkdown: "# Plan",
          actions: [{ id: "impl", label: "Implement", behavior: "allow", intent: "implement" }],
          createdAt: "2026-12-13T08:00:02Z",
        },
        {
          id: "h1",
          kind: "hermes_prompt",
          connectionId: "zotDebian",
          profile: "poteto",
          sessionId: "s1",
          promptId: "pr1",
          promptKind: "approval",
          summary: "Run git push",
          createdAt: "2026-12-13T08:00:03Z",
        },
        {
          id: "ga1",
          kind: "group_approval",
          connectionId: "zotDebian",
          roomId: "rm1",
          roomName: "eng-delivery",
          approvalId: "ap1",
          memberProfile: "poteto",
          taskId: "t1",
          executionGeneration: 1,
          commandOrDetail: "pytest",
          createdAt: "2026-12-13T08:00:04Z",
        },
        {
          id: "ge1",
          kind: "group_escalation",
          connectionId: "zotDebian",
          roomId: "rm1",
          roomName: "eng-delivery",
          seq: 12,
          sender: "pr-bot",
          summary: "@user ready to merge",
          createdAt: "2026-12-13T08:00:05Z",
        },
      ],
    });
    expect(snapshot.needsYou).toHaveLength(6);
    expect(SUB_RELAY_STATE.name).toBe("relay.state");
    expect(RPC_ANSWER_PASEO_QUESTION.name).toBe("relay.answerPaseoQuestion");
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/shared/contracts.test.ts`
Expected: FAIL because `shared/contracts.ts` does not exist yet.

- [ ] **Step 4: Implement `shared/types.ts` and `shared/contracts.ts`**

Define all spec domain types in `shared/types.ts` and matching Zod schemas + `defineSettings` / `defineRpc` / `defineSubscription` contracts in `shared/contracts.ts`. Include `taskId` and `executionGeneration` on `group_approval` so `groups.approve` carries every required Hermes wire field.

- [ ] **Step 5: Run tests and typecheck to verify pass**

Run: `npx vitest run tests/shared/contracts.test.ts && npm run typecheck`
Expected: PASS and 0 TypeScript errors.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json paseo-plugin.json tsconfig.json vitest.config.ts .gitignore shared/ tests/shared/contracts.test.ts docs/
git commit -m "feat: scaffold paseo-hermes plugin and shared contracts"
```

---

### Task 2: Hermes ticket broker and SSH tunnel supervisor

**Files:**
- Create: `server/hermes/tickets.ts`
- Create: `server/hermes/tunnel.ts`
- Test: `tests/server/hermes/tickets.test.ts`
- Test: `tests/server/hermes/tunnel.test.ts`

**Interfaces:**
- Consumes: Node `child_process`, `net`, `readline`
- Produces:
  - `server/hermes/tickets.ts`:
    - `export interface GatewayEndpointInfo { host: string; port: number; profileId?: string; instanceId?: string }`
    - `export interface TicketMintResult { ticket: string; expiresInSeconds: number }`
    - `export function redactSecrets(text: string, secrets: readonly string[]): string`
    - `export class HermesTicketBroker { start(): Promise<GatewayEndpointInfo>; mintInteractive(): Promise<TicketMintResult>; mintHttp(profile?: string): Promise<TicketMintResult>; close(): Promise<void> }`
    - `export function buildTicketsCommand(config: { mode: "ssh" | "local"; sshHost: string; sshCommand?: string; hermesCommand?: string }): { command: string; args: string[] }`
  - `server/hermes/tunnel.ts`:
    - `export class SshPortTunnel { start(remotePort: number): Promise<{ localPort: number }>; close(): Promise<void> }`
    - `export function allocateLoopbackPort(): Promise<number>`

- [ ] **Step 1: Write failing tests for ticket broker and tunnel supervisor**

Create `tests/server/hermes/tickets.test.ts` using a fake child process (injectable spawn factory) asserting:
- `start()` reads the initial `{"type":"hello","protocol":1,"endpoint":{"host":"127.0.0.1","port":8642}}` line and returns `{ host: "127.0.0.1", port: 8642 }`.
- `mintInteractive()` writes `{"id":1,"purpose":"interactive"}\n` (no `profile` key) and resolves the returned ticket and `expires_in`.
- `mintHttp("poteto")` writes `{"id":2,"purpose":"native-http","profile":"poteto"}\n`.
- A `profile_not_served` reply throws a typed `HermesTicketError` with `code: "profile_not_served"` and redacts any minted ticket strings from error messages via `redactSecrets`.
- An initial `{"type":"error",...}` hello line rejects `start()` cleanly.
- `buildTicketsCommand` returns `["ssh", "-T", "-o", "BatchMode=yes", "zotDebian", "hermes", "gateway", "tickets", "--serve"]` for SSH mode and `["hermes", "gateway", "tickets", "--serve"]` for local mode.

Create `tests/server/hermes/tunnel.test.ts` asserting:
- `allocateLoopbackPort()` returns an available ephemeral port > 0 on `127.0.0.1`.
- `SshPortTunnel` spawns `ssh -N -T -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -L 127.0.0.1:<localPort>:127.0.0.1:<remotePort> <sshHost>`, waits until TCP readiness probe succeeds on `127.0.0.1:<localPort>`, and terminates the child process on `close()`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/server/hermes/tickets.test.ts tests/server/hermes/tunnel.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `server/hermes/tickets.ts` and `server/hermes/tunnel.ts`**

Implement `HermesTicketBroker` with line-buffered stdin/stdout request correlation, strict rejection if the child exits while requests are pending, in-memory-only ticket storage, and `redactSecrets`. Implement `SshPortTunnel` with ephemeral port allocation, loopback TCP readiness polling (bounded timeout), and clean SIGTERM/SIGKILL teardown.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npx vitest run tests/server/hermes/tickets.test.ts tests/server/hermes/tunnel.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/hermes/tickets.ts server/hermes/tunnel.ts tests/server/hermes/tickets.test.ts tests/server/hermes/tunnel.test.ts
git commit -m "feat: add Hermes ticket broker and SSH tunnel supervisor"
```

---

### Task 3: Hermes protocol boundary parsers

**Files:**
- Create: `server/hermes/protocol.ts`
- Test: `tests/server/hermes/protocol.test.ts`

**Interfaces:**
- Consumes: `shared/types.ts`
- Produces:
  - `server/hermes/protocol.ts`:
    - `export const BOT_CHAT_TITLE = "Bot Chat"`
    - `export function parseProfilesList(raw: unknown, connectionId: string, servedProfiles?: readonly string[] | null): BotEntry[]`
    - `export function parseSessionsList(raw: unknown, connectionId: string, profile: string): BotSessionSummary[]`
    - `export function parseSessionResumeSnapshot(raw: unknown, connectionId: string, profile: string): { sessionId: string; revision: number; messages: ChatMessage[]; isRunning: boolean; pendingPrompts: Array<Extract<NeedsYouItem, { kind: "hermes_prompt" }>> }`
    - `export function parseSessionStreamFrame(raw: unknown, connectionId: string, profile: string): SessionStreamEvent | null`
    - `export function parseGroupsList(raw: unknown, connectionId: string): GroupRoomSummary[]`
    - `export function parseGroupLog(raw: unknown, connectionId: string, roomId: string, roomName: string): { entries: GroupLogEntry[]; approvals: Array<Extract<NeedsYouItem, { kind: "group_approval" }>>; escalation: Extract<NeedsYouItem, { kind: "group_escalation" }> | null }`
    - `export function stripCodeBlocks(text: string): string`
    - `export function hasUserEscalationMention(text: string): boolean`

- [ ] **Step 1: Write failing tests for Hermes protocol parsers**

Create `tests/server/hermes/protocol.test.ts` asserting:
- `parseProfilesList` parses `profiles.list` payloads: identifies `canonicalSessionId` from `canonical_session`, marks profiles present in `servedProfiles` (or carrying `canonical_session`/`last_session` when `servedProfiles` is absent) as `served: true`, and marks unserved/parked profiles as `served: false` without throwing.
- `parseSessionsList` pins `title === "Bot Chat"` (`isCanonicalBotChat: true`) first, followed by ordinary sessions sorted by `updatedAt` descending.
- `parseSessionResumeSnapshot` extracts messages (including bot handoff attribution `Message from 🤖 ...`), revision, running state, and pending `approval.request` / `clarify.request` items into `hermes_prompt` `NeedsYouItem` entries.
- `parseGroupLog` parses room messages, extracts pending room approvals into `group_approval` items, and detects `@user` escalations **only** when `@user` appears outside fenced/inline code blocks in an agent message posted *after* the user's latest message in the room.
- `hasUserEscalationMention("Check ```\n@user\n``` and `@user`")` returns `false`, while `hasUserEscalationMention("PR #188 green. @user ready to merge")` returns `true`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/server/hermes/protocol.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `server/hermes/protocol.ts`**

Implement pure boundary parsing functions validating untrusted Hermes wire shapes with defensive narrowing and zero I/O dependencies.

- [ ] **Step 4: Run test and typecheck to verify pass**

Run: `npx vitest run tests/server/hermes/protocol.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/hermes/protocol.ts tests/server/hermes/protocol.test.ts
git commit -m "feat: add Hermes gateway protocol parsers and escalation detection"
```

---

### Task 4: Live Hermes gateway client with reconnect and multi-viewer sync

**Files:**
- Create: `server/hermes/client.ts`
- Test: `tests/server/hermes/client.test.ts`

**Interfaces:**
- Consumes: `shared/types.ts`, `server/hermes/tickets.ts`, `server/hermes/tunnel.ts`, `server/hermes/protocol.ts`, `ws`
- Produces:
  - `server/hermes/client.ts`:
    - `export interface HermesClientConfig { connectionId: string; mode: "ssh" | "local"; sshHost: string; sshCommand?: string; hermesCommand?: string }`
    - `export class HermesGatewayClient`:
      - `connect(): Promise<void>`
      - `disconnect(): Promise<void>`
      - `reconnect(): Promise<void>`
      - `getStatus(): ConnectionStatus`
      - `onStatus(listener: (status: ConnectionStatus) => void): () => void`
      - `onEvent(listener: (event: HermesGatewayEvent) => void): () => void`
      - `listProfiles(): Promise<BotEntry[]>`
      - `listSessions(profile: string): Promise<BotSessionSummary[]>`
      - `resumeSession(profile: string, sessionId: string): Promise<ReturnType<typeof parseSessionResumeSnapshot>>`
      - `submitPrompt(profile: string, sessionId: string, text: string, submissionId?: string): Promise<void>`
      - `respondPrompt(profile: string, sessionId: string, promptId: string, kind: "approval" | "clarify", payload: { choice?: string; answer?: string }): Promise<void>`
      - `listGroups(): Promise<GroupRoomSummary[]>`
      - `getGroupLog(roomId: string, roomName: string, sinceSeq?: number): Promise<ReturnType<typeof parseGroupLog>>`
      - `sendGroupMessage(roomId: string, text: string, eventId?: string): Promise<void>`
      - `stopGroup(roomId: string, cancelId?: string): Promise<void>`
      - `continueGroup(roomId: string, discussionEventId: string): Promise<void>`
      - `approveGroupRequest(params: { roomId: string; memberId: string; taskId: string; executionGeneration: number; requestId: string; choice: "once" | "session" | "always" | "deny" }): Promise<void>`

- [ ] **Step 1: Write failing integration tests against a mock Hermes HTTP/WS server**

Create `tests/server/hermes/client.test.ts` spinning up a real loopback `http.Server` + `ws.WebSocketServer` on `127.0.0.1:0` with a fake `HermesTicketBroker`:
- Verifies WebSocket dial sends `Sec-WebSocket-Protocol: hermes-gateway-v1, hermes-gateway-ticket.<ticket>` using a ticket minted via `mintInteractive()`.
- Verifies `listSessions("poteto")` calls `GET /api/sessions?profile=poteto` with header `x-hermes-gateway-ticket: <ticket>` and asserts `req.headers.origin === undefined`.
- Verifies `submitPrompt` sends JSON-RPC `prompt.submit` with `profile`, `session_id`, `text`, and a generated `submission_id`.
- Verifies `groups.list`, `groups.log`, `groups.send`, and `groups.approve` round-trip over the WS connection and `groups.changed` push notifications forward to `onEvent`.
- Verifies abrupt WS close (code 1006) transitions status `connected` -> `error` -> `connecting` -> `connected`, mints a fresh `interactive` ticket, and automatically re-sends `session.resume` for every active watched session.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/server/hermes/client.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `server/hermes/client.ts`**

Implement `HermesGatewayClient` managing the ticket broker, SSH tunnel (skipped in `local` mode), WebSocket JSON-RPC request/response map with timeouts, push-event dispatch, `native-http` fetch helper (explicitly omitting `Origin` and redacting tickets from errors), active watched-session registry, and exponential reconnect backoff (`1s` to `30s` capped).

- [ ] **Step 4: Run test and typecheck to verify pass**

Run: `npx vitest run tests/server/hermes/client.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/hermes/client.ts tests/server/hermes/client.test.ts
git commit -m "feat: add live Hermes gateway client with WS auth and reconnect"
```

---

### Task 5: Worker linking, RelayCoordinator, and deduplicated Hermes sync

**Files:**
- Create: `server/relay/worker-linking.ts`
- Create: `server/relay/coordinator.ts`
- Test: `tests/server/relay/coordinator.test.ts`

**Interfaces:**
- Consumes: `shared/types.ts`, `@getpaseo/protocol/agent-types` (`AgentPermissionRequest`, `AgentPermissionResponse`)
- Produces:
  - `server/relay/worker-linking.ts`:
    - `export function resolveWorkerOwner(labels: Readonly<Record<string, string>>, labelKey: string, defaultOwnerBot: string): { botProfile: string; linkSource: "label" | "default_fallback" }`
    - `export function mapPaseoPermissionToNeedsYou(input: { agentId: string; workspaceId: string; botProfile: string; request: AgentPermissionRequest; createdAt: string }): Extract<NeedsYouItem, { kind: "paseo_permission" | "paseo_question" | "paseo_plan" }>`
    - `export function formatQuestionAnswers(questions: ReadonlyArray<{ question: string }>, answers: ReadonlyArray<{ selectedOptions: readonly string[]; customText?: string }>): string`
    - `export function formatDecisionSyncMessage(input: { agentId: string; branch: string | null; title: string | null; decisionSummary: string }): string`
  - `server/relay/coordinator.ts`:
    - `export interface SyncNotifier { notifyBotCanonicalChat(profile: string, text: string): Promise<void> }`
    - `export class RelayCoordinator`:
      - `getSnapshot(): RelaySnapshot`
      - `subscribe(listener: (snapshot: RelaySnapshot) => void): () => void`
      - `setConnectionStatus(status: ConnectionStatus): void`
      - `setBots(bots: readonly BotEntry[]): void`
      - `setGroups(groups: readonly GroupRoomSummary[]): void`
      - `setGroupAttention(roomId: string, approvals: readonly Extract<NeedsYouItem, { kind: "group_approval" }>[], escalation: Extract<NeedsYouItem, { kind: "group_escalation" }> | null): void`
      - `setBotPrompts(profile: string, sessionId: string, prompts: readonly Extract<NeedsYouItem, { kind: "hermes_prompt" }>[]): void`
      - `dismissEscalation(roomId: string, seq: number): void`
      - `upsertWorker(worker: Omit<WorkerLink, "botProfile" | "linkSource" | "pendingCount">, labels: Readonly<Record<string, string>>): void`
      - `removeWorker(agentId: string): void`
      - `recordPaseoPermissionRequest(agentId: string, workspaceId: string, request: AgentPermissionRequest, createdAt?: string): void`
      - `recordPaseoPermissionResolved(agentId: string, requestId: string, summary: string, options?: { isAllowOnce?: boolean }): Promise<boolean>`
      - `getWorkersForGroup(roomId: string): WorkerLink[]`
      - `updateSettings(settings: PluginSettingsValues): void`

- [ ] **Step 1: Write failing tests for linking, Needs You queue, and deduplicated sync**

Create `tests/server/relay/coordinator.test.ts` asserting:
- `resolveWorkerOwner({ "hermes-bot": "pr-bot" }, "hermes-bot", "poteto")` returns `{ botProfile: "pr-bot", linkSource: "label" }`.
- `resolveWorkerOwner({}, "hermes-bot", "poteto")` returns `{ botProfile: "poteto", linkSource: "default_fallback" }`.
- `mapPaseoPermissionToNeedsYou` maps `kind: "tool"` to `paseo_permission`, `kind: "question"` to `paseo_question`, and `kind: "plan"` (preserving `planMarkdown` and `actions`) to `paseo_plan`.
- `recordPaseoPermissionResolved` calls `SyncNotifier.notifyBotCanonicalChat("poteto", ...)` on **Allow Once**, **Deny**, plan review, and `ask_question` when `syncAllowOnce: true`.
- Calling `recordPaseoPermissionResolved` twice with the same `requestId` (simulating a Relay UI click followed by Paseo's `agent.permission.after` hook) calls `notifyBotCanonicalChat` **exactly once** (returns `true` then `false`).
- Calling `recordPaseoPermissionResolved` directly from `agent.permission.after` without a prior Relay UI click (simulating a click in Paseo's native workspace tab or embedded `AgentChat`) still calls `notifyBotCanonicalChat` **once**.
- `getWorkersForGroup("rm1")` returns all workers whose `botProfile` matches any member bot of room `rm1`.
- `dismissEscalation("rm1", 12)` removes `group_escalation` at `seq <= 12` from `getSnapshot().needsYou`, while a newer `seq: 15` re-surfaces it.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/server/relay/coordinator.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `server/relay/worker-linking.ts` and `server/relay/coordinator.ts`**

Implement pure domain helpers and `RelayCoordinator` with bounded LRU/Set tracking of recently synced `requestId`s, deterministic `needsYou` sorting by `createdAt`, and recalculated `waitingCount` / `pendingCount` on bots and workers.

- [ ] **Step 4: Run test and typecheck to verify pass**

Run: `npx vitest run tests/server/relay/coordinator.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/relay/worker-linking.ts server/relay/coordinator.ts tests/server/relay/coordinator.test.ts
git commit -m "feat: add worker linking and deduplicated RelayCoordinator"
```

---

### Task 6: Paseo daemon bridge and server entry point

**Files:**
- Create: `server/relay/paseo-bridge.ts`
- Create: `index.server.ts`
- Test: `tests/server/relay/paseo-bridge.test.ts`

**Interfaces:**
- Consumes: `@getpaseo/plugin/server`, `@getpaseo/client` (`PaseoApi`), `shared/contracts.ts`, `server/hermes/client.ts`, `server/relay/coordinator.ts`
- Produces:
  - `server/relay/paseo-bridge.ts`:
    - `export class PaseoRelayBridge`:
      - `start(): Promise<() => void>` (hydrates active agents + registers `agent.create.after`, `agent.turn.before`, `agent.turn.after`, `agent.permission.before`, `agent.permission.after`, `agent.archive.after`)
      - `resolvePermission(input: { agentId: string; requestId: string; behavior: "allow" | "deny"; selectedActionId?: string; message?: string }): Promise<void>`
      - `answerQuestion(input: { agentId: string; requestId: string; answers: ReadonlyArray<{ selectedOptions: readonly string[]; customText?: string }> }): Promise<void>`
  - `index.server.ts`: default export `contribute(server: PluginServerContext): PluginCleanup`

- [ ] **Step 1: Write failing tests for PaseoRelayBridge and server wiring**

Create `tests/server/relay/paseo-bridge.test.ts` with a mock `PluginServerContext` and mock `PaseoApi` asserting:
- On `start()`, existing active agents on `debian-0` are hydrated into `RelayCoordinator` headlessly before any client subscribes.
- Firing `agent.permission.before` populates `coordinator.getSnapshot().needsYou` immediately; firing `agent.permission.after` removes it and triggers one Hermes sync notification.
- `resolvePermission` calls `paseo.agents.ref(agentId).respondToPermission(...)` with `behavior` and `selectedActionId`, then triggers deduplicated sync.
- `answerQuestion` attempts `respondToPermission` with `behavior: "allow"` and `updatedInput`; if `respondToPermission` throws or if no turn starts within the configured verify window (`turnStartGraceMs`, injectable for fast tests), it falls back cleanly to `respondToPermission({ behavior: "deny", message: formattedAnswer })` followed by `sendPrompt(formattedAnswer)` so `Antigravity` never stalls idle.
- `index.server.ts` registers `RELAY_SETTINGS`, all RPCs, and all subscriptions, and cleans up hooks and Hermes transport on teardown.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/server/relay/paseo-bridge.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement `server/relay/paseo-bridge.ts` and `index.server.ts`**

Implement `PaseoRelayBridge` with startup hydration, hook registration, `ask_question` stall fallback, and workspace branch/diff enrichment. Wire `index.server.ts` cleanly: settings change listener restarts Hermes transport when host/mode changes, `RPC_SEND_GROUP_MESSAGE` clears any active `group_escalation` for that `roomId` immediately after sending, `RPC_GROUP_CONTROL` dispatches `groups.stop` or `groups.continue`, `SUB_RELAY_STATE` pushes initial snapshot + live updates, `SUB_BOT_SESSION` attaches `session.resume` + streams deltas, and `SUB_GROUP_ROOM` fetches `groups.log` + pushes live `groups.changed` deltas.

- [ ] **Step 4: Run test and typecheck to verify pass**

Run: `npx vitest run tests/server/relay/paseo-bridge.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/relay/paseo-bridge.ts index.server.ts tests/server/relay/paseo-bridge.test.ts
git commit -m "feat: add Paseo daemon bridge and plugin server entry"
```

---

### Task 7: Paseo client hooks, sidebar rows, workspace badges, decision cards, and Relay pane

**Files:**
- Create: `client/hooks/useRelayState.ts`
- Create: `client/components/SidebarRows.tsx`
- Create: `client/components/WorkspaceBadge.tsx`
- Create: `client/components/DecisionCards.tsx`
- Create: `client/components/RelayPane.tsx`
- Test: `tests/client/relay-view-models.test.ts`

**Interfaces:**
- Consumes: `@getpaseo/plugin/client`, `@getpaseo/plugin/client/ui` (`SidebarRow`, `SidebarSeparator`, `WorkspaceRowBadge`, `AgentChat`, `Markdown`, `ScrollView`, `TextInput`, `useToast`), `react-native`, `shared/contracts.ts`, `shared/types.ts`
- Produces:
  - `client/hooks/useRelayState.ts`: `useRelaySnapshot()`, `useBotSessionStream(profile: string, sessionId: string | null)`, `useGroupRoomStream(roomId: string)`
  - `client/components/SidebarRows.tsx`: `HermesSidebarRows`, `buildSidebarModel(snapshot: RelaySnapshot)`
  - `client/components/WorkspaceBadge.tsx`: `HermesWorkspaceBadge`, `resolveWorkspaceOwnerBadge(snapshot: RelaySnapshot, workspaceId: string)`
  - `client/components/DecisionCards.tsx`: `DecisionCard` (handles all 6 `NeedsYouItem` variants cleanly)
  - `client/components/RelayPane.tsx`: `RelayPane` (renders worker list, inline `DecisionCard`s, **Open Workspace Tab**, and single-worker inline `<AgentChat />` behind **Back to workers**)

- [ ] **Step 1: Write failing view-model tests for sidebar, workspace badge, and Relay pane selection**

Create `tests/client/relay-view-models.test.ts` testing pure helper functions extracted cleanly alongside the components:
- `buildSidebarModel(snapshot)` orders **Needs You** count first, then group chats, then served bots (with waiting counts), then dimmed unserved profiles.
- `resolveWorkspaceOwnerBadge(snapshot, workspaceId)` returns `{ label: "poteto", tone: "warning" }` when a worker in that workspace has `pendingCount > 0`, `{ label: "poteto", tone: "muted" }` when idle/running with 0 pending, and `null` when no worker owns that workspace.
- Verifies `RelayPane` helper filters workers for a single bot vs for a group room's member list.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/client/relay-view-models.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement client hooks and reusable components**

Implement all 5 client modules using `PluginTheme.colors` tokens (`surface0`, `surface1`, `surface2`, `border`, `foreground`, `foregroundMuted`, `accent`, `statusSuccess`, `statusWarning`, `statusDanger`) and `@getpaseo/plugin/client/ui` primitives. Guard optional `AgentChat` presence cleanly (`typeof AgentChat === "function"`) so older hosts degrade to **Open Workspace Tab**.

- [ ] **Step 4: Run tests and typecheck to verify pass**

Run: `npx vitest run tests/client/relay-view-models.test.ts && npm run typecheck`
Expected: PASS and 0 TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add client/hooks/ client/components/ tests/client/relay-view-models.test.ts
git commit -m "feat: add Paseo client hooks, sidebar rows, badges, and Relay pane"
```

---

### Task 8: Paseo client screens, client entry point, and local plugin verification

**Files:**
- Create: `client/screens/BotChatScreen.tsx`
- Create: `client/screens/GroupChatScreen.tsx`
- Create: `client/screens/NeedsYouScreen.tsx`
- Create: `client/screens/SettingsScreen.tsx`
- Create: `index.client.tsx`
- Test: `tests/client/screens-contracts.test.ts`

**Interfaces:**
- Consumes: `@getpaseo/plugin/client`, `@getpaseo/plugin/client/ui` (`Markdown`, `ScrollView`, `TextInput`, `SettingsSection`, `SettingsCard`, `SettingsSelect`, `SettingsInput`, `SettingsSwitch`, `SettingsAction`, `useToast`), `shared/contracts.ts`, `client/hooks/useRelayState.ts`, `client/components/*`
- Produces:
  - `index.client.tsx`: default export `contribute(client: PluginClientContext): PluginCleanup` registering:
    - `addSidebarHeaderItem({ id: "hermes-bots", title: "Hermes Bots", Component: HermesSidebarRows })`
    - `addScreen({ id: "bot-chat", ... })`
    - `addScreen({ id: "group-chat", ... })`
    - `addScreen({ id: "needs-you", ... })`
    - `addWorkspaceRowBadgeItem({ id: "hermes-owner", ... })`
    - `addSettingsScreen({ id: "hermes-settings", ... })`

- [ ] **Step 1: Write failing registration test for `index.client.tsx`**

Create `tests/client/screens-contracts.test.ts` invoking `contribute(mockClient)` with a stub `PluginClientContext` and asserting:
- Registers `addSidebarHeaderItem` (and does **not** call `addSidebarView`).
- Registers screens `"bot-chat"`, `"group-chat"`, and `"needs-you"`.
- Registers `addWorkspaceRowBadgeItem` and `addSettingsScreen`.
- Calling the returned cleanup function invokes every registered disposer.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/client/screens-contracts.test.ts`
Expected: FAIL with module not found.

- [ ] **Step 3: Implement screens and `index.client.tsx`**

Implement:
- `BotChatScreen.tsx`: header with live status + session picker (`Bot Chat` pinned first, plus past sessions) + **Hide/Show Relay** toggle, streaming `Markdown` message list with distinct bot handoff and relay sync banners, `@mention` chip bar + composer calling `RPC_SEND_BOT_MESSAGE`, and docked/collapsible `RelayPane`.
- `GroupChatScreen.tsx`: room header with members plus **Stop** and **Continue** controls calling `RPC_GROUP_CONTROL`, live room log with speaker badges and `@mention` styling, `@mention` composer calling `RPC_SEND_GROUP_MESSAGE`, inline room approval cards, and member-bot `RelayPane`.
- `NeedsYouScreen.tsx`: full-width unified inbox listing all `NeedsYouItem` entries via `DecisionCard` with **Open Bot** / **Open Room** navigation and **Dismiss** for `@user` escalations.
- `SettingsScreen.tsx`: `useSettings(RELAY_SETTINGS)` editor for `transportMode`, `sshHost`, `defaultOwnerBot`, `botLabelKey`, `syncAllowOnce`, plus a **Reconnect Hermes** `SettingsAction` button calling `RPC_RECONNECT_HERMES`.
- `index.client.tsx`: registers all surfaces and returns combined cleanup.

- [ ] **Step 4: Run full test suite and TypeScript typecheck**

Run: `npx vitest run && npm run typecheck`
Expected: All unit and integration tests PASS, `tsc --noEmit` exits 0.

- [ ] **Step 5: Verify plugin installation and live load on `debian-0` Paseo daemon**

Run: `paseo plugin install /home/nacfson/Projects/paseo-hermes --id paseo-hermes && paseo plugin ls && paseo plugin logs paseo-hermes`
Expected: `paseo-hermes` status is `running` with empty `ERROR` column and clean startup logs confirming Paseo hooks attached and Hermes gateway connection attempted/connected.

- [ ] **Step 6: Commit**

```bash
git add client/screens/ index.client.tsx tests/client/screens-contracts.test.ts
git commit -m "feat: add Bot Chat, Group Chat, Needs You, and Settings screens"
```
