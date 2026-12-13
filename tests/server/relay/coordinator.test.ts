import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SETTINGS,
  NeedsYouItemSchema,
  RelaySnapshotSchema,
} from "../../../shared/contracts.js";
import type {
  BotEntry,
  GroupRoomSummary,
  NeedsYouItem,
  RelaySnapshot,
} from "../../../shared/types.js";
import { parseSessionResumeSnapshot } from "../../../server/hermes/protocol.js";
import {
  RelayCoordinator,
  type SyncNotifier,
} from "../../../server/relay/coordinator.js";
import {
  formatDecisionSyncMessage,
  formatQuestionAnswers,
  mapPaseoPermissionToNeedsYou,
  resolveWorkerOwner,
} from "../../../server/relay/worker-linking.js";

function makeBot(overrides: Partial<BotEntry> = {}): BotEntry {
  return {
    connectionId: "zotDebian",
    profile: "poteto",
    title: "Poteto",
    served: true,
    canonicalSessionId: "bot-chat-poteto",
    isRunning: false,
    unreadCount: 0,
    waitingCount: 0,
    sessions: [],
    ...overrides,
  };
}

function makeGroup(overrides: Partial<GroupRoomSummary> = {}): GroupRoomSummary {
  return {
    connectionId: "zotDebian",
    roomId: "rm1",
    name: "eng-delivery",
    members: ["poteto", "pr-bot"],
    isRunning: false,
    unreadCount: 0,
    waitingCount: 0,
    updatedAt: "2026-12-13T08:00:00.000Z",
    ...overrides,
  };
}

describe("worker-linking", () => {
  it("resolves explicit label owner and falls back to defaultOwnerBot when untagged", () => {
    expect(resolveWorkerOwner({ "hermes-bot": "pr-bot" }, "hermes-bot", "poteto")).toEqual({
      botProfile: "pr-bot",
      linkSource: "label",
    });

    expect(resolveWorkerOwner({}, "hermes-bot", "poteto")).toEqual({
      botProfile: "poteto",
      linkSource: "default_fallback",
    });

    expect(resolveWorkerOwner({ "hermes-bot": "   " }, "hermes-bot", "poteto")).toEqual({
      botProfile: "poteto",
      linkSource: "default_fallback",
    });

    expect(resolveWorkerOwner({}, "toString", "poteto")).toEqual({
      botProfile: "poteto",
      linkSource: "default_fallback",
    });
  });

  it("maps Paseo tool, mode, other, question, and plan requests to NeedsYouItem variants", () => {
    const toolReq: AgentPermissionRequest = {
      id: "req-tool",
      provider: "claude",
      name: "Bash",
      kind: "tool",
      title: "Shell",
      detail: { type: "shell", command: "pytest -q" },
      actions: [
        { id: "allow_once", label: "Allow Once", behavior: "allow" },
        { id: "deny", label: "Deny", behavior: "deny" },
      ],
    };

    const toolMapped = mapPaseoPermissionToNeedsYou({
      agentId: "a1",
      workspaceId: "w1",
      botProfile: "poteto",
      request: toolReq,
      createdAt: "2026-12-13T08:00:00.000Z",
    });
    expect(NeedsYouItemSchema.parse(toolMapped)).toEqual(toolMapped);
    expect(toolMapped).toMatchObject({
      kind: "paseo_permission",
      agentId: "a1",
      workspaceId: "w1",
      requestId: "req-tool",
      botProfile: "poteto",
      title: "Shell",
      commandOrDetail: "pytest -q",
      actions: [
        { id: "allow_once", label: "Allow Once", behavior: "allow" },
        { id: "deny", label: "Deny", behavior: "deny" },
      ],
    });

    const editReq: AgentPermissionRequest = {
      id: "req-mode",
      provider: "codex",
      name: "write_file",
      kind: "mode",
      detail: { type: "edit", filePath: "src/index.ts" },
    };
    const modeMapped = mapPaseoPermissionToNeedsYou({
      agentId: "a1",
      workspaceId: "w1",
      botProfile: "poteto",
      request: editReq,
      createdAt: "2026-12-13T08:00:01.000Z",
    });
    expect(NeedsYouItemSchema.parse(modeMapped)).toEqual(modeMapped);
    expect(modeMapped).toMatchObject({
      kind: "paseo_permission",
      title: "Edit",
      commandOrDetail: "src/index.ts",
      actions: [],
    });

    const otherReq: AgentPermissionRequest = {
      id: "req-other",
      provider: "antigravity",
      name: "custom_action",
      kind: "other",
      description: "Switch environment",
    };
    expect(
      mapPaseoPermissionToNeedsYou({
        agentId: "a1",
        workspaceId: "w1",
        botProfile: "poteto",
        request: otherReq,
        createdAt: "2026-12-13T08:00:01.500Z",
      }),
    ).toMatchObject({
      kind: "paseo_permission",
      title: "custom_action",
      commandOrDetail: "Switch environment",
      actions: [],
    });

    const questionReq: AgentPermissionRequest = {
      id: "req-q",
      provider: "antigravity",
      name: "ask_user_question",
      kind: "question",
      title: "Database choice",
      input: {
        questions: [
          {
            question: "Which database should we target?",
            options: [
              { label: "Postgres", description: "Primary relational store" },
              { label: "SQLite" },
            ],
            multiSelect: false,
          },
        ],
      },
    };
    const questionMapped = mapPaseoPermissionToNeedsYou({
      agentId: "a1",
      workspaceId: "w1",
      botProfile: "poteto",
      request: questionReq,
      createdAt: "2026-12-13T08:00:02.000Z",
    });
    expect(NeedsYouItemSchema.parse(questionMapped)).toEqual(questionMapped);
    expect(questionMapped).toMatchObject({
      kind: "paseo_question",
      requestId: "req-q",
      title: "Database choice",
      questions: [
        {
          question: "Which database should we target?",
          options: [
            { label: "Postgres", description: "Primary relational store" },
            { label: "SQLite" },
          ],
          multiSelect: false,
        },
      ],
    });

    const planReq: AgentPermissionRequest = {
      id: "req-plan",
      provider: "claude",
      name: "ExitPlanMode",
      kind: "plan",
      title: "Implementation plan",
      detail: { type: "plan", text: "# Plan\n\n1. Ship feature" },
      actions: [
        { id: "impl", label: "Implement", behavior: "allow", intent: "implement" },
        { id: "dismiss", label: "Dismiss", behavior: "deny", intent: "dismiss" },
      ],
    };
    const planMapped = mapPaseoPermissionToNeedsYou({
      agentId: "a1",
      workspaceId: "w1",
      botProfile: "poteto",
      request: planReq,
      createdAt: "2026-12-13T08:00:03.000Z",
    });
    expect(NeedsYouItemSchema.parse(planMapped)).toEqual(planMapped);
    expect(planMapped).toMatchObject({
      kind: "paseo_plan",
      requestId: "req-plan",
      title: "Implementation plan",
      planMarkdown: "# Plan\n\n1. Ship feature",
      actions: [
        { id: "impl", label: "Implement", behavior: "allow", intent: "implement" },
        { id: "dismiss", label: "Dismiss", behavior: "deny", intent: "dismiss" },
      ],
    });

    const inputPlanMapped = mapPaseoPermissionToNeedsYou({
      agentId: "a1",
      workspaceId: "w1",
      botProfile: "poteto",
      request: {
        id: "req-plan-input",
        provider: "claude",
        name: "ExitPlanMode",
        kind: "plan",
        input: { plan: "## Input Plan" },
      },
      createdAt: "2026-12-13T08:00:03.500Z",
    });
    expect(inputPlanMapped).toMatchObject({
      kind: "paseo_plan",
      planMarkdown: "## Input Plan",
    });

    expect(
      mapPaseoPermissionToNeedsYou({
        agentId: "a1",
        workspaceId: "w1",
        botProfile: "poteto",
        request: {
          id: "req-fetch",
          provider: "claude",
          name: "WebFetch",
          kind: "tool",
          detail: { type: "fetch", url: "https://example.com/docs" },
        },
        createdAt: "2026-12-13T08:00:04.000Z",
      }),
    ).toMatchObject({
      kind: "paseo_permission",
      title: "Fetch",
      commandOrDetail: "https://example.com/docs",
    });
  });

  it("formats question answers and produces relay_sync messages recognized by protocol parser", () => {
    const formattedAnswers = formatQuestionAnswers(
      [{ question: "Target DB?" }, { question: "Run migrations?" }],
      [
        { selectedOptions: ["Postgres"], customText: "use pgBouncer" },
        { selectedOptions: ["Yes"] },
      ],
    );
    expect(formattedAnswers).toContain("Target DB?");
    expect(formattedAnswers).toContain("Postgres");
    expect(formattedAnswers).toContain("use pgBouncer");
    expect(formattedAnswers).toContain("Run migrations?");
    expect(formattedAnswers).toContain("Yes");

    const syncText = formatDecisionSyncMessage({
      agentId: "agent-42",
      branch: "feat/auth",
      title: "Fix OAuth callback",
      decisionSummary: "Allow Once: Shell (pytest)",
    });
    expect(syncText).toContain("agent-42");
    expect(syncText).toContain("feat/auth");
    expect(syncText).toContain("Fix OAuth callback");
    expect(syncText).toContain("Allow Once: Shell (pytest)");

    const parsed = parseSessionResumeSnapshot(
      {
        session_id: "bot-chat",
        messages: [{ role: "user", text: syncText, timestamp: 1700000100 }],
      },
      "zotDebian",
      "poteto",
    );
    expect(parsed.messages).toHaveLength(1);
    expect(parsed.messages[0]).toMatchObject({
      kind: "relay_sync",
      agentId: "agent-42",
      text: syncText,
    });
  });
});

describe("RelayCoordinator", () => {
  it("links workers, sorts Needs You across all 6 kinds, and recalculates waiting and pending counts", () => {
    const syncNotifier: SyncNotifier = {
      notifyBotCanonicalChat: vi.fn(async () => undefined),
    };
    const coordinator = new RelayCoordinator({ syncNotifier });

    const snapshots: RelaySnapshot[] = [];
    const unsubscribe = coordinator.subscribe((snap) => snapshots.push(snap));

    coordinator.setConnectionStatus({
      kind: "connected",
      connectedAt: "2026-12-13T08:00:00.000Z",
    });
    coordinator.setBots([
      makeBot({ profile: "poteto", waitingCount: 99 }),
      makeBot({ profile: "pr-bot", title: "PR Bot", waitingCount: 7 }),
    ]);
    coordinator.setGroups([
      makeGroup({ roomId: "rm1", members: ["poteto", "pr-bot"], waitingCount: 5 }),
    ]);

    coordinator.upsertWorker(
      {
        agentId: "a-untagged",
        workspaceId: "w1",
        title: "Implement relay",
        branch: "feat/relay",
        model: "claude-opus",
        status: "running",
        diffStat: { additions: 12, deletions: 3 },
      },
      {},
    );
    coordinator.upsertWorker(
      {
        agentId: "a-labeled",
        workspaceId: "w2",
        title: "Review PR #12",
        branch: "pr-12",
        model: "codex",
        status: "idle",
        diffStat: null,
      },
      { "hermes-bot": "pr-bot" },
    );

    coordinator.recordPaseoPermissionRequest(
      "a-untagged",
      "w1",
      {
        id: "p-1",
        provider: "claude",
        name: "Bash",
        kind: "tool",
        title: "Shell",
        detail: { type: "shell", command: "npm test" },
      },
      "2026-12-13T08:00:04.000Z",
    );
    coordinator.recordPaseoPermissionRequest(
      "a-labeled",
      "w2",
      {
        id: "q-1",
        provider: "codex",
        name: "ask_question",
        kind: "question",
        title: "Scope?",
        input: { questions: [{ question: "Ship now?", options: [{ label: "Yes" }] }] },
      },
      "2026-12-13T08:00:01.000Z",
    );
    coordinator.setBotPrompts("poteto", "s1", [
      {
        id: "h-1",
        kind: "hermes_prompt",
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "s1",
        promptId: "hp1",
        promptKind: "approval",
        summary: "git status",
        createdAt: "2026-12-13T08:00:03.000Z",
      },
    ]);
    coordinator.setGroupAttention(
      "rm1",
      [
        {
          id: "ga-1",
          kind: "group_approval",
          connectionId: "zotDebian",
          roomId: "rm1",
          roomName: "eng-delivery",
          approvalId: "ap1",
          memberProfile: "poteto",
          taskId: "t1",
          executionGeneration: 1,
          commandOrDetail: "pytest",
          createdAt: "2026-12-13T08:00:02.000Z",
        },
      ],
      {
        id: "ge-1",
        kind: "group_escalation",
        connectionId: "zotDebian",
        roomId: "rm1",
        roomName: "eng-delivery",
        seq: 10,
        sender: "pr-bot",
        summary: "@user ready",
        createdAt: "2026-12-13T08:00:05.000Z",
      },
    );

    const snapshot = RelaySnapshotSchema.parse(coordinator.getSnapshot());
    expect(snapshot.connection).toEqual({
      kind: "connected",
      connectedAt: "2026-12-13T08:00:00.000Z",
    });
    expect(snapshot.workers).toEqual([
      expect.objectContaining({
        agentId: "a-untagged",
        botProfile: "poteto",
        linkSource: "default_fallback",
        pendingCount: 1,
      }),
      expect.objectContaining({
        agentId: "a-labeled",
        botProfile: "pr-bot",
        linkSource: "label",
        pendingCount: 1,
      }),
    ]);
    expect(snapshot.bots.map((b) => [b.profile, b.waitingCount])).toEqual([
      ["poteto", 2],
      ["pr-bot", 1],
    ]);
    expect(snapshot.groups[0].waitingCount).toBe(2);
    expect(snapshot.needsYou.map((item) => item.id)).toEqual([
      "paseo:a-labeled:q-1",
      "ga-1",
      "h-1",
      "paseo:a-untagged:p-1",
      "ge-1",
    ]);

    const snapshotCountBeforeUnsub = snapshots.length;
    unsubscribe();
    coordinator.removeWorker("a-labeled");
    expect(snapshots).toHaveLength(snapshotCountBeforeUnsub);
    expect(coordinator.getSnapshot().workers.map((w) => w.agentId)).toEqual(["a-untagged"]);
    expect(coordinator.getSnapshot().needsYou.some((i) => i.id === "paseo:a-labeled:q-1")).toBe(false);
  });

  it("syncs Allow Once, Deny, plan, and ask_question to owning bot canonical chat when syncAllowOnce is true", async () => {
    const notifyBotCanonicalChat = vi.fn<SyncNotifier["notifyBotCanonicalChat"]>(
      async () => undefined,
    );
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat },
    });

    coordinator.upsertWorker(
      {
        agentId: "a1",
        workspaceId: "w1",
        title: "Build relay",
        branch: "feat/relay",
        model: null,
        status: "running",
        diffStat: null,
      },
      {},
    );

    const requests: AgentPermissionRequest[] = [
      { id: "r-allow", provider: "claude", name: "Bash", kind: "tool", title: "Shell" },
      { id: "r-deny", provider: "claude", name: "Bash", kind: "tool", title: "Shell" },
      { id: "r-plan", provider: "claude", name: "ExitPlanMode", kind: "plan", title: "Plan" },
      { id: "r-question", provider: "antigravity", name: "ask_question", kind: "question" },
    ];
    for (const req of requests) {
      coordinator.recordPaseoPermissionRequest("a1", "w1", req);
    }

    expect(
      await coordinator.recordPaseoPermissionResolved("a1", "r-allow", "Allow Once: Shell", {
        isAllowOnce: true,
      }),
    ).toBe(true);
    expect(
      await coordinator.recordPaseoPermissionResolved("a1", "r-deny", "Deny: Shell"),
    ).toBe(true);
    expect(
      await coordinator.recordPaseoPermissionResolved("a1", "r-plan", "Implement plan"),
    ).toBe(true);
    expect(
      await coordinator.recordPaseoPermissionResolved("a1", "r-question", "Answered: Postgres"),
    ).toBe(true);

    expect(notifyBotCanonicalChat).toHaveBeenCalledTimes(4);
    for (const call of notifyBotCanonicalChat.mock.calls) {
      expect(call[0]).toBe("poteto");
      expect(call[1]).toContain("agent=a1");
      expect(call[1]).toContain("feat/relay");
      expect(call[1]).toContain("Build relay");
    }
    expect(coordinator.getSnapshot().needsYou).toHaveLength(0);
  });

  it("deduplicates sequential and same-tick concurrent resolutions by requestId", async () => {
    let releaseFirstNotify!: () => void;
    const firstNotifyGate = new Promise<void>((resolve) => {
      releaseFirstNotify = resolve;
    });
    const notifyBotCanonicalChat = vi.fn(async () => {
      await firstNotifyGate;
    });
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat },
    });

    coordinator.upsertWorker(
      {
        agentId: "a1",
        workspaceId: "w1",
        title: "Worker 1",
        branch: "main",
        model: null,
        status: "running",
        diffStat: null,
      },
      {},
    );
    coordinator.recordPaseoPermissionRequest("a1", "w1", {
      id: "req-race",
      provider: "claude",
      name: "Bash",
      kind: "tool",
      title: "Shell",
    });

    const p1 = coordinator.recordPaseoPermissionResolved("a1", "req-race", "Allow Once", {
      isAllowOnce: true,
    });
    const p2 = coordinator.recordPaseoPermissionResolved("a1", "req-race", "Allow Once", {
      isAllowOnce: true,
    });

    expect(coordinator.getSnapshot().needsYou).toHaveLength(0);
    expect(notifyBotCanonicalChat).toHaveBeenCalledTimes(1);

    releaseFirstNotify();
    expect(await Promise.all([p1, p2])).toEqual([true, false]);
    expect(notifyBotCanonicalChat).toHaveBeenCalledTimes(1);

    expect(
      await coordinator.recordPaseoPermissionResolved("a1", "req-race", "Allow Once"),
    ).toBe(false);
    expect(notifyBotCanonicalChat).toHaveBeenCalledTimes(1);
  });

  it("syncs once when resolved directly from agent.permission.after without a prior Relay UI click", async () => {
    const notifyBotCanonicalChat = vi.fn(async () => undefined);
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat },
    });

    coordinator.upsertWorker(
      {
        agentId: "a-native",
        workspaceId: "w-native",
        title: "Native tab worker",
        branch: "fix/bug",
        model: null,
        status: "running",
        diffStat: null,
      },
      { "hermes-bot": "pr-bot" },
    );
    coordinator.recordPaseoPermissionRequest("a-native", "w-native", {
      id: "req-native",
      provider: "claude",
      name: "Bash",
      kind: "tool",
      title: "Shell",
    });

    const synced = await coordinator.recordPaseoPermissionResolved(
      "a-native",
      "req-native",
      "Allowed in native Paseo tab",
    );
    expect(synced).toBe(true);
    expect(notifyBotCanonicalChat).toHaveBeenCalledTimes(1);
    expect(notifyBotCanonicalChat).toHaveBeenCalledWith(
      "pr-bot",
      expect.stringContaining("Allowed in native Paseo tab"),
    );
  });

  it("skips Hermes sync for Allow Once when syncAllowOnce is false while still resolving the item", async () => {
    const notifyBotCanonicalChat = vi.fn(async () => undefined);
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat },
    });

    coordinator.updateSettings({
      ...DEFAULT_SETTINGS,
      syncAllowOnce: false,
    });
    coordinator.upsertWorker(
      {
        agentId: "a1",
        workspaceId: "w1",
        title: "Worker",
        branch: null,
        model: null,
        status: "running",
        diffStat: null,
      },
      {},
    );
    coordinator.recordPaseoPermissionRequest("a1", "w1", {
      id: "r1",
      provider: "claude",
      name: "Bash",
      kind: "tool",
      title: "Shell",
    });

    expect(
      await coordinator.recordPaseoPermissionResolved("a1", "r1", "Allow Once", {
        isAllowOnce: true,
      }),
    ).toBe(false);
    expect(
      await coordinator.recordPaseoPermissionResolved("a1", "r1", "Allow Once"),
    ).toBe(false);
    expect(notifyBotCanonicalChat).not.toHaveBeenCalled();
    expect(coordinator.getSnapshot().needsYou).toHaveLength(0);
    expect(coordinator.getSnapshot().workers[0].pendingCount).toBe(0);

    coordinator.recordPaseoPermissionRequest("a1", "w1", {
      id: "r2",
      provider: "claude",
      name: "Bash",
      kind: "tool",
      title: "Shell",
    });
    expect(
      await coordinator.recordPaseoPermissionResolved("a1", "r2", "Denied"),
    ).toBe(true);
    expect(notifyBotCanonicalChat).toHaveBeenCalledTimes(1);
  });

  it("keeps permission removed and counts cleared if notifyBotCanonicalChat fails", async () => {
    const notifyBotCanonicalChat = vi.fn(async () => {
      throw new Error("gateway offline");
    });
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat },
    });

    coordinator.setBots([makeBot({ profile: "poteto" })]);
    coordinator.upsertWorker(
      {
        agentId: "a1",
        workspaceId: "w1",
        title: "Worker",
        branch: "main",
        model: null,
        status: "running",
        diffStat: null,
      },
      {},
    );
    coordinator.recordPaseoPermissionRequest("a1", "w1", {
      id: "r-fail",
      provider: "claude",
      name: "Bash",
      kind: "tool",
      title: "Shell",
    });

    const first = coordinator.recordPaseoPermissionResolved("a1", "r-fail", "Allow Once");
    const second = coordinator.recordPaseoPermissionResolved("a1", "r-fail", "Allow Once");

    await expect(first).rejects.toThrow("gateway offline");
    await expect(second).resolves.toBe(false);
    expect(notifyBotCanonicalChat).toHaveBeenCalledTimes(1);

    const snapshot = coordinator.getSnapshot();
    expect(snapshot.needsYou).toHaveLength(0);
    expect(snapshot.workers[0].pendingCount).toBe(0);
    expect(snapshot.bots[0].waitingCount).toBe(0);
  });

  it("scopes bot prompts per session and prunes stale items when bots or rooms are removed", () => {
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat: vi.fn(async () => undefined) },
    });

    coordinator.setBots([makeBot({ profile: "poteto" }), makeBot({ profile: "pr-bot" })]);
    coordinator.setGroups([
      makeGroup({ roomId: "rm1", members: ["poteto"] }),
      makeGroup({ roomId: "rm2", name: "disbanded", members: ["pr-bot"] }),
    ]);

    coordinator.setBotPrompts("poteto", "s1", [
      {
        id: "hp-1",
        kind: "hermes_prompt",
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "s1",
        promptId: "p1",
        promptKind: "approval",
        summary: "git status",
        createdAt: "2026-12-13T08:00:00.000Z",
      },
    ]);
    coordinator.setBotPrompts("poteto", "s2", [
      {
        id: "hp-2",
        kind: "hermes_prompt",
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "s2",
        promptId: "p2",
        promptKind: "clarify",
        summary: "Which branch?",
        createdAt: "2026-12-13T08:00:01.000Z",
      },
    ]);
    coordinator.setGroupAttention(
      "rm2",
      [
        {
          id: "ga-2",
          kind: "group_approval",
          connectionId: "zotDebian",
          roomId: "rm2",
          roomName: "disbanded",
          approvalId: "ap2",
          memberProfile: "pr-bot",
          taskId: "t2",
          executionGeneration: 1,
          commandOrDetail: "npm test",
          createdAt: "2026-12-13T08:00:02.000Z",
        },
      ],
      null,
    );

    expect(coordinator.getSnapshot().bots[0].waitingCount).toBe(2);
    coordinator.setBotPrompts("poteto", "s1", []);
    expect(coordinator.getSnapshot().bots[0].waitingCount).toBe(1);
    expect(coordinator.getSnapshot().needsYou.map((i) => i.id)).toEqual(["hp-2", "ga-2"]);

    coordinator.setGroups([makeGroup({ roomId: "rm1", members: ["poteto"] })]);
    coordinator.setBots([makeBot({ profile: "pr-bot" })]);
    expect(coordinator.getSnapshot().needsYou).toEqual([]);
  });

  it("filters group workers by room members and manages escalation dismissal and re-surface", () => {
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat: vi.fn(async () => undefined) },
    });

    coordinator.setGroups([
      makeGroup({ roomId: "rm1", members: ["poteto", "pr-bot"] }),
      makeGroup({ roomId: "rm2", name: "design", members: ["design-bot"] }),
    ]);
    coordinator.upsertWorker(
      {
        agentId: "w-poteto",
        workspaceId: "ws1",
        title: "Backend",
        branch: "feat/a",
        model: null,
        status: "running",
        diffStat: null,
      },
      {},
    );
    coordinator.upsertWorker(
      {
        agentId: "w-pr",
        workspaceId: "ws2",
        title: "PR Fix",
        branch: "feat/b",
        model: null,
        status: "idle",
        diffStat: null,
      },
      { "hermes-bot": "pr-bot" },
    );
    coordinator.upsertWorker(
      {
        agentId: "w-ops",
        workspaceId: "ws3",
        title: "Ops",
        branch: "feat/c",
        model: null,
        status: "idle",
        diffStat: null,
      },
      { "hermes-bot": "ops-bot" },
    );

    expect(coordinator.getWorkersForGroup("rm1").map((w) => w.agentId)).toEqual([
      "w-poteto",
      "w-pr",
    ]);
    expect(coordinator.getWorkersForGroup("rm2")).toEqual([]);
    expect(coordinator.getWorkersForGroup("unknown")).toEqual([]);

    const escalation12: Extract<NeedsYouItem, { kind: "group_escalation" }> = {
      id: "esc-12",
      kind: "group_escalation",
      connectionId: "zotDebian",
      roomId: "rm1",
      roomName: "eng-delivery",
      seq: 12,
      sender: "pr-bot",
      summary: "@user check PR",
      createdAt: "2026-12-13T08:00:05.000Z",
    };

    coordinator.setGroupAttention("rm1", [], escalation12);
    expect(coordinator.getSnapshot().needsYou.map((i) => i.id)).toEqual(["esc-12"]);

    coordinator.dismissEscalation("rm1", 12);
    expect(coordinator.getSnapshot().needsYou).toEqual([]);
    expect(coordinator.getSnapshot().groups[0].waitingCount).toBe(0);

    coordinator.setGroupAttention("rm1", [], escalation12);
    expect(coordinator.getSnapshot().needsYou).toEqual([]);

    const escalation15: Extract<NeedsYouItem, { kind: "group_escalation" }> = {
      ...escalation12,
      id: "esc-15",
      seq: 15,
      summary: "@user second ping",
      createdAt: "2026-12-13T08:01:00.000Z",
    };
    coordinator.setGroupAttention("rm1", [], escalation15);
    expect(coordinator.getSnapshot().needsYou.map((i) => i.id)).toEqual(["esc-15"]);
    expect(coordinator.getSnapshot().groups[0].waitingCount).toBe(1);

    coordinator.clearGroupEscalation("rm1");
    expect(coordinator.getSnapshot().needsYou).toEqual([]);
    expect(coordinator.getSnapshot().groups[0].waitingCount).toBe(0);
  });

  it("re-links workers and pending permissions when settings change and keeps dedup bounded", async () => {
    const notifyBotCanonicalChat = vi.fn(async () => undefined);
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat },
      maxSyncedRequestIds: 2,
    });

    coordinator.upsertWorker(
      {
        agentId: "a1",
        workspaceId: "w1",
        title: "Worker",
        branch: null,
        model: null,
        status: "running",
        diffStat: null,
      },
      { "custom-bot": "ops-bot" },
    );
    coordinator.recordPaseoPermissionRequest("a1", "w1", {
      id: "req-1",
      provider: "claude",
      name: "Bash",
      kind: "tool",
      title: "Shell",
    });

    expect(coordinator.getSnapshot().workers[0].botProfile).toBe("poteto");
    coordinator.updateSettings({
      ...DEFAULT_SETTINGS,
      botLabelKey: "custom-bot",
      defaultOwnerBot: "default",
    });
    expect(coordinator.getSnapshot().workers[0]).toMatchObject({
      botProfile: "ops-bot",
      linkSource: "label",
    });
    expect(coordinator.getSnapshot().needsYou[0]).toMatchObject({
      kind: "paseo_permission",
      botProfile: "ops-bot",
    });

    expect(await coordinator.recordPaseoPermissionResolved("a1", "req-1", "One")).toBe(true);
    expect(await coordinator.recordPaseoPermissionResolved("a1", "req-2", "Two")).toBe(true);
    expect(await coordinator.recordPaseoPermissionResolved("a1", "req-3", "Three")).toBe(true);
    expect(await coordinator.recordPaseoPermissionResolved("a1", "req-3", "Three again")).toBe(false);
    expect(await coordinator.recordPaseoPermissionResolved("a1", "req-1", "One replay")).toBe(true);
    expect(notifyBotCanonicalChat).toHaveBeenCalledTimes(4);
  });

  it("handles nullish question fields, caps huge JSON previews, guards against resurrecting synced requests, and clears worker permissions", async () => {
    const mappedQuestion = mapPaseoPermissionToNeedsYou({
      agentId: "a1",
      workspaceId: "w1",
      botProfile: "poteto",
      request: {
        id: "req-nullish-q",
        provider: "antigravity",
        name: "ask_question",
        kind: "question",
        input: {
          questions: [
            {
              question: "Nullable fields?",
              options: [{ label: "Yes", description: null }],
              multiSelect: null,
            },
            {
              question: "Null options?",
              options: null,
              multiSelect: null,
            },
          ],
        },
      },
      createdAt: "2026-12-13T08:00:00.000Z",
    });
    expect(NeedsYouItemSchema.parse(mappedQuestion)).toEqual(mappedQuestion);
    expect(mappedQuestion).toMatchObject({
      kind: "paseo_question",
      questions: [
        { question: "Nullable fields?", options: [{ label: "Yes" }], multiSelect: false },
        { question: "Null options?", options: [], multiSelect: false },
      ],
    });

    const hugeMapped = mapPaseoPermissionToNeedsYou({
      agentId: "a1",
      workspaceId: "w1",
      botProfile: "poteto",
      request: {
        id: "req-huge",
        provider: "antigravity",
        name: "custom_tool",
        kind: "tool",
        input: { payload: "x".repeat(5_000) },
      },
      createdAt: "2026-12-13T08:00:01.000Z",
    });
    expect(hugeMapped.kind).toBe("paseo_permission");
    if (hugeMapped.kind === "paseo_permission") {
      expect(hugeMapped.commandOrDetail.length).toBeLessThanOrEqual(1_000);
      expect(hugeMapped.commandOrDetail.endsWith("...")).toBe(true);
    }

    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat: vi.fn(async () => undefined) },
    });
    coordinator.upsertWorker(
      {
        agentId: "a1",
        workspaceId: "w1",
        title: "Worker 1",
        branch: "main",
        model: null,
        status: "running",
        diffStat: null,
      },
      {},
    );
    coordinator.recordPaseoPermissionRequest("a1", "w1", {
      id: "req-done",
      provider: "claude",
      name: "Bash",
      kind: "tool",
    });
    await coordinator.recordPaseoPermissionResolved("a1", "req-done", "Allow");
    expect(coordinator.getSnapshot().needsYou).toEqual([]);

    // Re-recording an already synced (agentId, requestId) must be ignored.
    coordinator.recordPaseoPermissionRequest("a1", "w1", {
      id: "req-done",
      provider: "claude",
      name: "Bash",
      kind: "tool",
    });
    expect(coordinator.getSnapshot().needsYou).toEqual([]);

    coordinator.recordPaseoPermissionRequest("a1", "w1", {
      id: "req-open",
      provider: "claude",
      name: "Bash",
      kind: "tool",
    });
    expect(coordinator.getSnapshot().needsYou).toHaveLength(1);
    coordinator.clearWorkerPermissions("a1");
    expect(coordinator.getSnapshot().needsYou).toEqual([]);
    expect(coordinator.getSnapshot().workers).toHaveLength(1);
  });

  it("persists group previews across setGroups refreshes, updates updatedAt only when newer, and prunes removed rooms", () => {
    const coordinator = new RelayCoordinator({
      syncNotifier: { notifyBotCanonicalChat: vi.fn(async () => undefined) },
    });

    coordinator.setGroups([
      makeGroup({ roomId: "rm1", updatedAt: "2026-12-13T08:00:00.000Z" }),
      makeGroup({ roomId: "rm2", name: "ops", updatedAt: "2026-12-13T08:10:00.000Z" }),
    ]);

    coordinator.setGroupPreview("rm1", "@pr-bot: Ready for @user", "2026-12-13T08:05:00.000Z");
    coordinator.setGroupPreview("rm2", "You: Check logs", "2026-12-13T08:04:00.000Z");

    let snapshot = coordinator.getSnapshot();
    expect(snapshot.groups[0]).toMatchObject({
      roomId: "rm1",
      preview: "@pr-bot: Ready for @user",
      updatedAt: "2026-12-13T08:05:00.000Z",
    });
    expect(snapshot.groups[1]).toMatchObject({
      roomId: "rm2",
      preview: "You: Check logs",
      updatedAt: "2026-12-13T08:10:00.000Z",
    });

    // Older preview timestamp must update preview text without regressing updatedAt.
    coordinator.setGroupPreview("rm1", "@poteto: Earlier thread", "2026-12-13T08:01:00.000Z");
    expect(coordinator.getSnapshot().groups[0]).toMatchObject({
      preview: "@poteto: Earlier thread",
      updatedAt: "2026-12-13T08:05:00.000Z",
    });

    // Roster refresh via setGroups must preserve stored preview and newer updatedAt.
    coordinator.setGroups([
      makeGroup({ roomId: "rm1", updatedAt: "2026-12-13T08:02:00.000Z" }),
      makeGroup({ roomId: "rm2", name: "ops", updatedAt: "2026-12-13T08:10:00.000Z" }),
    ]);
    expect(coordinator.getSnapshot().groups[0]).toMatchObject({
      roomId: "rm1",
      preview: "@poteto: Earlier thread",
      updatedAt: "2026-12-13T08:05:00.000Z",
    });

    // Removing rm1 prunes its stored preview and updatedAt if rm1 later reappears.
    coordinator.setGroups([
      makeGroup({ roomId: "rm2", name: "ops", updatedAt: "2026-12-13T08:10:00.000Z" }),
    ]);
    coordinator.setGroups([
      makeGroup({ roomId: "rm1", updatedAt: "2026-12-13T08:00:00.000Z" }),
      makeGroup({ roomId: "rm2", name: "ops", updatedAt: "2026-12-13T08:10:00.000Z" }),
    ]);
    snapshot = coordinator.getSnapshot();
    expect(snapshot.groups[0].preview).toBeUndefined();
    expect(snapshot.groups[0].updatedAt).toBe("2026-12-13T08:00:00.000Z");
    expect(snapshot.groups[1].preview).toBe("You: Check logs");
  });
});
