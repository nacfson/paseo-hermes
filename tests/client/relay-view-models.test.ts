import { defineSubscription } from "@getpaseo/plugin";
import { subscribePluginRpc } from "@getpaseo/plugin/client/host";
import { describe, expect, it, vi } from "vitest";
import { SUB_BOT_SESSION, SUB_RELAY_STATE } from "../../shared/contracts.js";
import {
  createIdleRelayContract,
  createRelaySnapshotRegistry,
} from "../../client/models/relay-snapshot-store.js";
import {
  buildQuestionAnswerPayload,
  buildSidebarModel,
  canSubmitQuestionAnswers,
  createInitialBotSessionState,
  createInitialGroupRoomState,
  createQuestionDrafts,
  filterWorkersForScope,
  getSidebarConnectionFallback,
  getStreamAutoRetryKey,
  reduceBotSessionStream,
  reduceGroupRoomStream,
  resolveWorkspaceOwnerBadge,
  selectWorkerDecisions,
  setQuestionCustomText,
  toggleQuestionOption,
} from "../../client/models/relay-view-models.js";
import type {
  BotEntry,
  GroupRoomSummary,
  NeedsYouItem,
  RelaySnapshot,
  WorkerLink,
} from "../../shared/types.js";

function makeBot(overrides: Partial<BotEntry> = {}): BotEntry {
  return {
    connectionId: "zotDebian",
    profile: "poteto",
    title: "Poteto",
    served: true,
    canonicalSessionId: "sess-poteto",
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
    roomId: "rm-eng",
    name: "eng-delivery",
    members: ["poteto", "pr-bot"],
    isRunning: false,
    unreadCount: 0,
    waitingCount: 0,
    updatedAt: "2026-12-13T08:00:00Z",
    ...overrides,
  };
}

function makeWorker(overrides: Partial<WorkerLink> = {}): WorkerLink {
  return {
    agentId: "ag-1",
    workspaceId: "ws-1",
    botProfile: "poteto",
    linkSource: "default_fallback",
    title: "Fix tests",
    branch: "feat/fix",
    model: "claude-opus-4-6",
    status: "idle",
    diffStat: { additions: 12, deletions: 4 },
    pendingCount: 0,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<RelaySnapshot> = {}): RelaySnapshot {
  return {
    connection: { kind: "connected", connectedAt: "2026-12-13T08:00:00Z" },
    bots: [],
    groups: [],
    workers: [],
    needsYou: [],
    ...overrides,
  };
}

const permissionItem: Extract<NeedsYouItem, { kind: "paseo_permission" }> = {
  id: "paseo:ag-1:req-1",
  kind: "paseo_permission",
  agentId: "ag-1",
  workspaceId: "ws-1",
  requestId: "req-1",
  botProfile: "poteto",
  title: "Shell",
  commandOrDetail: "npm test",
  actions: [{ id: "allow_once", label: "Allow Once", behavior: "allow" }],
  createdAt: "2026-12-13T08:01:00Z",
};

const questionItem: Extract<NeedsYouItem, { kind: "paseo_question" }> = {
  id: "paseo:ag-2:req-2",
  kind: "paseo_question",
  agentId: "ag-2",
  workspaceId: "ws-2",
  requestId: "req-2",
  botProfile: "pr-bot",
  title: "Deploy target",
  questions: [
    {
      question: "Which environment?",
      options: [{ label: "staging" }, { label: "prod" }],
      multiSelect: false,
    },
    {
      question: "Which checks to run?",
      options: [{ label: "unit" }, { label: "e2e" }],
      multiSelect: true,
    },
  ],
  createdAt: "2026-12-13T08:02:00Z",
};

describe("buildSidebarModel", () => {
  it("orders Needs You first, then group chats, then served bots, then dimmed unserved profiles", () => {
    const snapshot = makeSnapshot({
      bots: [
        makeBot({
          profile: "archive-bot",
          title: "Archive Bot",
          served: false,
          canonicalSessionId: null,
          isRunning: true,
          waitingCount: 2,
        }),
        makeBot({
          profile: "poteto",
          title: "Poteto",
          served: true,
          isRunning: true,
          waitingCount: 1,
          avatarDataUrl: "data:image/png;base64,cG90ZXRv",
        }),
        makeBot({
          profile: "pr-bot",
          title: "PR Bot",
          served: true,
          waitingCount: 0,
          unreadCount: 3,
        }),
      ],
      groups: [
        makeGroup({
          roomId: "rm-1",
          name: "eng-delivery",
          waitingCount: 2,
          isRunning: true,
        }),
        makeGroup({
          roomId: "rm-2",
          name: "#triage",
          waitingCount: 0,
        }),
      ],
      needsYou: [permissionItem, questionItem],
    });

    const model = buildSidebarModel(snapshot);

    expect(model.needsYou).toEqual({
      totalCount: 2,
      activeTone: "warning",
    });
    expect(model.groups.map((group) => group.label)).toEqual(["#eng-delivery", "#triage"]);
    expect(model.groups[0]?.members).toEqual(["poteto", "pr-bot"]);
    expect(model.groups[0]?.waitingCount).toBe(2);
    expect(model.servedBots.map((bot) => bot.profile)).toEqual(["poteto", "pr-bot"]);
    expect(model.servedBots[0]).toMatchObject({
      profile: "poteto",
      avatarDataUrl: "data:image/png;base64,cG90ZXRv",
      waitingCount: 1,
      isRunning: true,
      dimmed: false,
    });
    expect(model.servedBots[1]?.avatarDataUrl).toBeNull();
    expect(model.unservedBots).toEqual([
      {
        profile: "archive-bot",
        title: "Archive Bot",
        avatarDataUrl: null,
        served: false,
        dimmed: true,
        canonicalSessionId: null,
        isRunning: false,
        waitingCount: 0,
        unreadCount: 0,
      },
    ]);
    expect(model.rows.map((row) => row.key)).toEqual([
      "needs-you",
      "group:rm-1",
      "group:rm-2",
      "bot:poteto",
      "bot:pr-bot",
      "bot:archive-bot",
    ]);
  });

  it("sets muted Needs You tone when no items wait", () => {
    const model = buildSidebarModel(makeSnapshot());
    expect(model.needsYou).toEqual({ totalCount: 0, activeTone: "muted" });
    expect(model.rows.map((row) => row.key)).toEqual(["needs-you"]);
  });

  it("returns a visible Hermes Bots fallback descriptor only when no bots or groups are present", () => {
    expect(
      getSidebarConnectionFallback(
        buildSidebarModel(
          makeSnapshot({
            connection: {
              kind: "error",
              message: "hermes: command not found",
              retryAt: null,
            },
          }),
        ),
      ),
    ).toEqual({
      label: "Hermes Bots",
      statusText: "offline",
      tone: "danger",
    });

    expect(
      getSidebarConnectionFallback(
        buildSidebarModel(
          makeSnapshot({
            connection: { kind: "connecting", attempt: 1 },
          }),
        ),
      ),
    ).toEqual({
      label: "Hermes Bots",
      statusText: "connecting",
      tone: "warning",
    });

    expect(
      getSidebarConnectionFallback(
        buildSidebarModel(
          makeSnapshot({
            connection: { kind: "connected", connectedAt: "2026-12-13T08:00:00Z" },
          }),
        ),
      ),
    ).toEqual({
      label: "Hermes Bots",
      statusText: "none",
      tone: "muted",
    });

    expect(
      getSidebarConnectionFallback(
        buildSidebarModel(
          makeSnapshot({
            bots: [makeBot()],
          }),
        ),
      ),
    ).toBeNull();
  });
});

describe("resolveWorkspaceOwnerBadge", () => {
  it("returns warning tone when any worker in the workspace has pendingCount > 0 and includes owner avatar", () => {
    const snapshot = makeSnapshot({
      bots: [
        makeBot({
          profile: "poteto",
          avatarDataUrl: "data:image/png;base64,cG90ZXRv",
        }),
      ],
      workers: [
        makeWorker({ agentId: "ag-1", workspaceId: "ws-1", botProfile: "poteto", pendingCount: 1 }),
      ],
    });

    expect(resolveWorkspaceOwnerBadge(snapshot, "ws-1")).toEqual({
      label: "poteto",
      tone: "warning",
      ownerAvatarDataUrl: "data:image/png;base64,cG90ZXRv",
    });
  });

  it("returns muted tone when workspace workers are idle or running with 0 pending", () => {
    const snapshot = makeSnapshot({
      workers: [
        makeWorker({
          agentId: "ag-1",
          workspaceId: "ws-1",
          botProfile: "poteto",
          status: "running",
          pendingCount: 0,
        }),
      ],
    });

    expect(resolveWorkspaceOwnerBadge(snapshot, "ws-1")).toEqual({
      label: "poteto",
      tone: "muted",
      ownerAvatarDataUrl: null,
    });
  });

  it("prefers explicit labeled or pending owner when multiple workers share a workspace", () => {
    const snapshot = makeSnapshot({
      bots: [
        makeBot({
          profile: "poteto",
          avatarDataUrl: "data:image/png;base64,cG90ZXRv",
        }),
        makeBot({
          profile: "pr-bot",
          avatarDataUrl: "data:image/png;base64,cHItYm90",
        }),
      ],
      workers: [
        makeWorker({
          agentId: "ag-fallback",
          workspaceId: "ws-shared",
          botProfile: "poteto",
          linkSource: "default_fallback",
          pendingCount: 0,
        }),
        makeWorker({
          agentId: "ag-labeled",
          workspaceId: "ws-shared",
          botProfile: "pr-bot",
          linkSource: "label",
          pendingCount: 2,
        }),
      ],
    });

    expect(resolveWorkspaceOwnerBadge(snapshot, "ws-shared")).toEqual({
      label: "pr-bot",
      tone: "warning",
      ownerAvatarDataUrl: "data:image/png;base64,cHItYm90",
    });
  });

  it("returns null when no worker owns the workspace", () => {
    const snapshot = makeSnapshot({
      workers: [makeWorker({ workspaceId: "ws-other", botProfile: "poteto" })],
    });

    expect(resolveWorkspaceOwnerBadge(snapshot, "ws-missing")).toBeNull();
  });
});

describe("RelayPane worker and decision helpers", () => {
  const workers: WorkerLink[] = [
    makeWorker({ agentId: "ag-poteto", workspaceId: "ws-1", botProfile: "poteto" }),
    makeWorker({
      agentId: "ag-pr",
      workspaceId: "ws-2",
      botProfile: "pr-bot",
      linkSource: "label",
      pendingCount: 1,
    }),
    makeWorker({ agentId: "ag-other", workspaceId: "ws-3", botProfile: "ops-bot" }),
  ];

  const snapshot = makeSnapshot({
    groups: [makeGroup({ roomId: "rm-eng", members: ["poteto", "pr-bot"] })],
    workers,
    needsYou: [permissionItem, questionItem],
  });

  it("filters workers for a single bot profile", () => {
    const filtered = filterWorkersForScope(snapshot, { kind: "bot", profile: "poteto" });
    expect(filtered.map((worker) => worker.agentId)).toEqual(["ag-poteto"]);
  });

  it("filters workers for a group room across all member profiles", () => {
    const byExplicitMembers = filterWorkersForScope(snapshot, {
      kind: "group",
      roomId: "rm-eng",
      members: ["poteto", "pr-bot"],
    });
    expect(byExplicitMembers.map((worker) => worker.agentId)).toEqual(["ag-poteto", "ag-pr"]);

    const bySnapshotLookup = filterWorkersForScope(snapshot, {
      kind: "group",
      roomId: "rm-eng",
    });
    expect(bySnapshotLookup.map((worker) => worker.agentId)).toEqual(["ag-poteto", "ag-pr"]);
  });

  it("selects only Paseo NeedsYou items belonging to a specific worker agent", () => {
    expect(selectWorkerDecisions(snapshot, "ag-1").map((item) => item.id)).toEqual([
      "paseo:ag-1:req-1",
    ]);
    expect(selectWorkerDecisions(snapshot, "ag-2").map((item) => item.id)).toEqual([
      "paseo:ag-2:req-2",
    ]);
    expect(selectWorkerDecisions(snapshot, "ag-none")).toEqual([]);
  });
});

describe("stream reducers", () => {
  it("reduces bot session snapshot, deltas, tool updates, prompts, and stop status", () => {
    let state = createInitialBotSessionState("poteto", "sess-1");

    state = reduceBotSessionStream(
      state,
      {
        kind: "snapshot",
        profile: "poteto",
        sessionId: "sess-resolved",
        revision: 4,
        isRunning: true,
        messages: [
          {
            id: "m1",
            kind: "user",
            text: "Check CI",
            createdAt: "2026-12-13T08:00:00Z",
          },
        ],
        pendingPrompts: [],
      },
      "2026-12-13T08:00:01Z",
    );
    expect(state.resolvedSessionId).toBe("sess-resolved");
    expect(state.hasLoaded).toBe(true);

    state = reduceBotSessionStream(
      state,
      {
        kind: "text_delta",
        profile: "poteto",
        sessionId: "sess-resolved",
        messageId: "turn-1",
        delta: "Checking ",
      },
      "2026-12-13T08:00:02Z",
    );
    state = reduceBotSessionStream(
      state,
      {
        kind: "text_delta",
        profile: "poteto",
        sessionId: "sess-resolved",
        messageId: "turn-1",
        delta: "logs now.",
      },
      "2026-12-13T08:00:03Z",
    );
    expect(state.messages[1]).toEqual({
      id: "turn-1",
      kind: "assistant",
      text: "Checking logs now.",
      createdAt: "2026-12-13T08:00:02Z",
      streaming: true,
    });

    state = reduceBotSessionStream(state, {
      kind: "message_append",
      profile: "poteto",
      sessionId: "sess-resolved",
      message: {
        id: "tool-1",
        kind: "tool",
        toolName: "shell",
        status: "running",
        summary: "Running pytest",
        createdAt: "2026-12-13T08:00:04Z",
      },
    });
    state = reduceBotSessionStream(state, {
      kind: "message_append",
      profile: "poteto",
      sessionId: "sess-resolved",
      message: {
        id: "tool-1",
        kind: "tool",
        toolName: "shell",
        status: "completed",
        summary: "pytest passed",
        createdAt: "2026-12-13T08:00:05Z",
      },
    });
    expect(state.messages.filter((m) => m.id === "tool-1")).toHaveLength(1);
    expect(state.messages[2]).toMatchObject({ status: "completed", summary: "pytest passed" });

    state = reduceBotSessionStream(state, {
      kind: "prompt_pending",
      profile: "poteto",
      sessionId: "sess-resolved",
      prompt: {
        id: "hermes:zotDebian:poteto:sess-resolved:pr-1",
        kind: "hermes_prompt",
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "sess-resolved",
        promptId: "pr-1",
        promptKind: "approval",
        summary: "git push",
        createdAt: "2026-12-13T08:00:06Z",
      },
    });
    expect(state.pendingPrompts).toHaveLength(1);

    state = reduceBotSessionStream(state, {
      kind: "prompt_resolved",
      profile: "poteto",
      sessionId: "sess-resolved",
      promptId: "pr-1",
    });
    expect(state.pendingPrompts).toHaveLength(0);

    state = reduceBotSessionStream(state, {
      kind: "status",
      profile: "poteto",
      sessionId: "sess-resolved",
      isRunning: false,
    });
    expect(state.isRunning).toBe(false);
    expect(state.messages[1]).toMatchObject({ id: "turn-1", streaming: false });

    const ignored = reduceBotSessionStream(state, {
      kind: "error",
      profile: "other-bot",
      sessionId: "sess-resolved",
      message: "Wrong profile",
    });
    expect(ignored.streamError).toBeNull();
  });

  it("reduces group room snapshots, deduplicated appends by seq, and errors", () => {
    let state = createInitialGroupRoomState("rm-eng");
    const room = makeGroup({ roomId: "rm-eng" });

    state = reduceGroupRoomStream(state, {
      kind: "snapshot",
      roomId: "rm-eng",
      room,
      entries: [
        {
          id: "e-2",
          roomId: "rm-eng",
          seq: 2,
          kind: "message",
          sender: "poteto",
          senderRole: "bot",
          text: "On it",
          mentions: [],
          isUserEscalation: false,
          createdAt: "2026-12-13T08:00:02Z",
        },
        {
          id: "e-1",
          roomId: "rm-eng",
          seq: 1,
          kind: "message",
          sender: "user",
          senderRole: "user",
          text: "Fix CI",
          mentions: [],
          isUserEscalation: false,
          createdAt: "2026-12-13T08:00:01Z",
        },
      ],
      approvals: [],
      escalation: null,
    });
    expect(state.entries.map((entry) => entry.seq)).toEqual([1, 2]);

    state = reduceGroupRoomStream(state, {
      kind: "entries_append",
      roomId: "rm-eng",
      room: { ...room, isRunning: true },
      entries: [
        {
          id: "e-2",
          roomId: "rm-eng",
          seq: 2,
          kind: "message",
          sender: "poteto",
          senderRole: "bot",
          text: "On it (edited)",
          mentions: [],
          isUserEscalation: false,
          createdAt: "2026-12-13T08:00:02Z",
        },
        {
          id: "e-3",
          roomId: "rm-eng",
          seq: 3,
          kind: "status",
          sender: "pr-bot",
          text: "Joined",
          createdAt: "2026-12-13T08:00:03Z",
        },
      ],
      approvals: [],
      escalation: {
        id: "esc-1",
        kind: "group_escalation",
        connectionId: "zotDebian",
        roomId: "rm-eng",
        roomName: "eng-delivery",
        seq: 3,
        sender: "pr-bot",
        summary: "@user check PR",
        createdAt: "2026-12-13T08:00:03Z",
      },
    });
    expect(state.entries.map((entry) => entry.seq)).toEqual([1, 2, 3]);
    expect(state.entries[1]).toMatchObject({ text: "On it (edited)" });
    expect(state.room?.isRunning).toBe(true);
    expect(state.escalation?.seq).toBe(3);

    const ignored = reduceGroupRoomStream(state, {
      kind: "error",
      roomId: "rm-other",
      message: "Wrong room",
    });
    expect(ignored.streamError).toBeNull();
  });

  it("reconciles inline approval_request entries against authoritative approvals on entries_append and attention_sync", () => {
    let state = createInitialGroupRoomState("rm-eng");
    const room = makeGroup({ roomId: "rm-eng" });

    state = reduceGroupRoomStream(state, {
      kind: "snapshot",
      roomId: "rm-eng",
      room,
      entries: [
        {
          id: "ev-ap-1",
          roomId: "rm-eng",
          seq: 1,
          kind: "approval_request",
          approvalId: "ap-1",
          memberId: "member-1",
          memberProfile: "poteto",
          taskId: "t-1",
          executionGeneration: 1,
          commandOrDetail: "git push",
          resolved: false,
          createdAt: "2026-12-13T08:00:01Z",
        },
        {
          id: "ev-ap-2",
          roomId: "rm-eng",
          seq: 2,
          kind: "approval_request",
          approvalId: "ap-2",
          memberId: "member-2",
          memberProfile: "pr-bot",
          taskId: "t-2",
          executionGeneration: 1,
          commandOrDetail: "npm publish",
          resolved: false,
          createdAt: "2026-12-13T08:00:02Z",
        },
      ],
      approvals: [
        {
          id: "ga-1",
          kind: "group_approval",
          connectionId: "zotDebian",
          roomId: "rm-eng",
          roomName: "eng-delivery",
          approvalId: "ap-1",
          memberId: "member-1",
          memberProfile: "poteto",
          taskId: "t-1",
          executionGeneration: 1,
          commandOrDetail: "git push",
          createdAt: "2026-12-13T08:00:01Z",
        },
        {
          id: "ga-2",
          kind: "group_approval",
          connectionId: "zotDebian",
          roomId: "rm-eng",
          roomName: "eng-delivery",
          approvalId: "ap-2",
          memberId: "member-2",
          memberProfile: "pr-bot",
          taskId: "t-2",
          executionGeneration: 1,
          commandOrDetail: "npm publish",
          createdAt: "2026-12-13T08:00:02Z",
        },
      ],
      escalation: null,
    });
    expect(state.entries.map((e) => (e.kind === "approval_request" ? e.resolved : null))).toEqual([
      false,
      false,
    ]);

    // Resolving ap-1 arrives via entries_append with a status row and only ap-2 remaining in approvals.
    state = reduceGroupRoomStream(state, {
      kind: "entries_append",
      roomId: "rm-eng",
      room,
      entries: [
        {
          id: "ev-settled-1",
          roomId: "rm-eng",
          seq: 3,
          kind: "status",
          sender: "gateway",
          text: "Approval resolved",
          createdAt: "2026-12-13T08:00:03Z",
        },
      ],
      approvals: [
        {
          id: "ga-2",
          kind: "group_approval",
          connectionId: "zotDebian",
          roomId: "rm-eng",
          roomName: "eng-delivery",
          approvalId: "ap-2",
          memberId: "member-2",
          memberProfile: "pr-bot",
          taskId: "t-2",
          executionGeneration: 1,
          commandOrDetail: "npm publish",
          createdAt: "2026-12-13T08:00:02Z",
        },
      ],
      escalation: null,
    });
    expect(state.entries[0]).toMatchObject({ kind: "approval_request", approvalId: "ap-1", resolved: true });
    expect(state.entries[1]).toMatchObject({ kind: "approval_request", approvalId: "ap-2", resolved: false });

    // Resolving ap-2 via empty-entries attention_sync reconciles ap-2 to resolved: true as well.
    state = reduceGroupRoomStream(state, {
      kind: "entries_append",
      roomId: "rm-eng",
      room,
      entries: [],
      approvals: [],
      escalation: null,
    });
    expect(state.entries[0]).toMatchObject({ kind: "approval_request", approvalId: "ap-1", resolved: true });
    expect(state.entries[1]).toMatchObject({ kind: "approval_request", approvalId: "ap-2", resolved: true });
  });

  it("computes single-shot stream auto-retry keys on reconnect without looping and allows fresh contract re-subscription", () => {
    // Does not retry while Hermes is disconnected/connecting or stream is live.
    expect(
      getStreamAutoRetryKey({
        enabled: true,
        targetKey: "poteto\0s1",
        streamStatus: "error",
        connectionStatus: { kind: "connecting", attempt: 1 },
        lastAutoRetryKey: null,
      }),
    ).toBeNull();
    expect(
      getStreamAutoRetryKey({
        enabled: true,
        targetKey: "poteto\0s1",
        streamStatus: "live",
        connectionStatus: { kind: "connected", connectedAt: "2026-12-13T08:00:00Z" },
        lastAutoRetryKey: null,
      }),
    ).toBeNull();

    // Auto-retries once when Hermes becomes connected while stream is errored.
    const firstKey = getStreamAutoRetryKey({
      enabled: true,
      targetKey: "poteto\u0000s1",
      streamStatus: "error",
      connectionStatus: { kind: "connected", connectedAt: "2026-12-13T08:00:00Z" },
      lastAutoRetryKey: null,
    });
    expect(firstKey).toBe("poteto\u0000s1\u00002026-12-13T08:00:00Z");

    // Does not loop for the same connectedAt epoch.
    expect(
      getStreamAutoRetryKey({
        enabled: true,
        targetKey: "poteto\u0000s1",
        streamStatus: "error",
        connectionStatus: { kind: "connected", connectedAt: "2026-12-13T08:00:00Z" },
        lastAutoRetryKey: firstKey,
      }),
    ).toBeNull();

    // Retries once more after a subsequent reconnect with a new connectedAt timestamp.
    const secondKey = getStreamAutoRetryKey({
      enabled: true,
      targetKey: "poteto\u0000s1",
      streamStatus: "error",
      connectionStatus: { kind: "connected", connectedAt: "2026-12-13T08:05:00Z" },
      lastAutoRetryKey: firstKey,
    });
    expect(secondKey).toBe("poteto\u0000s1\u00002026-12-13T08:05:00Z");

    // Cloned subscription contract used by retry() validates identically via subscribePluginRpc.
    const retriedContract = defineSubscription({
      name: SUB_BOT_SESSION.name,
      input: SUB_BOT_SESSION.input,
      event: SUB_BOT_SESSION.event,
    });
    expect(retriedContract).not.toBe(SUB_BOT_SESSION);
    let subscribeCalls = 0;
    const handle = subscribePluginRpc(
      retriedContract,
      () => {
        subscribeCalls += 1;
        return Object.assign(() => undefined, {
          ready: Promise.resolve(),
          release: async () => undefined,
        });
      },
      { profile: "poteto", sessionId: "s1" },
      () => undefined,
    );
    expect(subscribeCalls).toBe(1);
    handle();
  });
});

describe("question draft helpers", () => {
  it("handles single-select, multi-select, custom text, and validation", () => {
    let drafts = createQuestionDrafts(questionItem.questions.length);
    expect(canSubmitQuestionAnswers(questionItem.questions, drafts)).toBe(false);

    drafts = toggleQuestionOption(drafts, 0, "staging", false);
    drafts = toggleQuestionOption(drafts, 0, "prod", false);
    expect(drafts[0]?.selectedOptions).toEqual(["prod"]);
    expect(canSubmitQuestionAnswers(questionItem.questions, drafts)).toBe(false);

    drafts = toggleQuestionOption(drafts, 1, "unit", true);
    drafts = toggleQuestionOption(drafts, 1, "e2e", true);
    expect(drafts[1]?.selectedOptions).toEqual(["unit", "e2e"]);
    expect(canSubmitQuestionAnswers(questionItem.questions, drafts)).toBe(true);

    drafts = toggleQuestionOption(drafts, 1, "unit", true);
    drafts = setQuestionCustomText(drafts, 1, "  smoke only  ");
    expect(buildQuestionAnswerPayload(questionItem.questions, drafts)).toEqual([
      { selectedOptions: ["prod"] },
      { selectedOptions: ["e2e"], customText: "smoke only" },
    ]);
  });
});

describe("relay snapshot subscription coalescing", () => {
  function mountSimulatedHookConsumers(
    registry: ReturnType<typeof createRelaySnapshotRegistry>,
    subscribeTransport: Parameters<typeof subscribePluginRpc>[1],
  ) {
    const emptyInput: Record<string, never> = {};
    const idleContract = createIdleRelayContract();

    return function mountConsumer(hostId: string | undefined, consumerId: string) {
      let currentHandle: (() => void) | null = null;
      let currentLeader: boolean | null = null;

      const syncSubscription = () => {
        const state = registry.getState(hostId);
        const nextLeader = state.leaderId === consumerId;
        if (nextLeader === currentLeader) {
          return;
        }
        if (currentHandle) {
          currentHandle();
          currentHandle = null;
        }
        currentLeader = nextLeader;
        if (nextLeader) {
          currentHandle = subscribePluginRpc(
            SUB_RELAY_STATE,
            subscribeTransport,
            emptyInput,
            (snapshot) => {
              registry.receiveSnapshot(hostId, consumerId, snapshot);
            },
            {
              onClosed: ({ error }) => {
                registry.setSubscriptionState(
                  hostId,
                  consumerId,
                  error ? "error" : "closed",
                  error ? error.message : null,
                );
              },
            },
          );
          if (registry.getState(hostId).status !== "live") {
            registry.setSubscriptionState(hostId, consumerId, "connecting", null);
          }
          return;
        }
        try {
          currentHandle = subscribePluginRpc(
            idleContract,
            subscribeTransport,
            emptyInput,
            () => undefined,
          );
        } catch {
          currentHandle = null;
        }
      };

      const listener = vi.fn(() => {
        syncSubscription();
      });

      const releaseStore = registry.acquire(hostId, consumerId, listener);
      syncSubscription();

      return {
        listener,
        getState: () => registry.getState(hostId),
        unmount: () => {
          if (currentHandle) {
            currentHandle();
            currentHandle = null;
          }
          releaseStore();
        },
      };
    };
  }

  it("shares 1 active SUB_RELAY_STATE subscription across N concurrent consumers on a host and releases only on final unmount", () => {
    const registry = createRelaySnapshotRegistry();
    let activeHandles = 0;
    let totalSubscribes = 0;
    let totalUnsubscribes = 0;
    const observers: Array<{
      event: (payload: unknown) => void;
      closed: (err?: Error) => void;
    }> = [];

    const subscribeTransport: Parameters<typeof subscribePluginRpc>[1] = (
      _method,
      _input,
      observer,
    ) => {
      totalSubscribes += 1;
      activeHandles += 1;
      observers.push(observer);
      let released = false;
      const release = Object.assign(
        () => {
          if (released) {
            return;
          }
          released = true;
          activeHandles -= 1;
          totalUnsubscribes += 1;
        },
        {
          ready: Promise.resolve(),
          release: async () => undefined,
        },
      );
      return release;
    };

    const mount = mountSimulatedHookConsumers(registry, subscribeTransport);

    const sidebar = mount("debian-0", "sidebar-1");
    const badges = Array.from({ length: 5 }, (_, index) =>
      mount("debian-0", `badge-${index}`),
    );

    expect(registry.getSubscriberCount("debian-0")).toBe(6);
    expect(totalSubscribes).toBe(1);
    expect(activeHandles).toBe(1);

    const snapshotA = makeSnapshot({
      bots: [makeBot({ profile: "poteto", waitingCount: 2 })],
      needsYou: [permissionItem],
    });
    observers[0]?.event(snapshotA);

    expect(sidebar.getState().snapshot).toEqual(snapshotA);
    expect(sidebar.getState().status).toBe("live");
    for (const badge of badges) {
      expect(badge.getState().snapshot).toEqual(snapshotA);
      expect(badge.listener).toHaveBeenCalled();
    }

    for (let i = 0; i < 4; i += 1) {
      badges[i]?.unmount();
    }
    expect(registry.getSubscriberCount("debian-0")).toBe(2);
    expect(activeHandles).toBe(1);
    expect(totalUnsubscribes).toBe(0);

    sidebar.unmount();
    expect(registry.getSubscriberCount("debian-0")).toBe(1);
    expect(totalSubscribes).toBe(2);
    expect(totalUnsubscribes).toBe(1);
    expect(activeHandles).toBe(1);
    expect(badges[4]?.getState().leaderId).toBe("badge-4");
    expect(badges[4]?.getState().snapshot).toEqual(snapshotA);

    badges[4]?.unmount();
    expect(registry.getSubscriberCount("debian-0")).toBe(0);
    expect(activeHandles).toBe(0);
    expect(totalUnsubscribes).toBe(2);
    expect(registry.getState("debian-0").snapshot).toBeNull();
  });

  it("isolates subscriptions across separate hostIds and rejects non-leader writes", () => {
    const registry = createRelaySnapshotRegistry();
    const l1 = vi.fn();
    const l2 = vi.fn();
    const lOtherHost = vi.fn();

    const release1 = registry.acquire("host-a", "c1", l1);
    const release2 = registry.acquire("host-a", "c2", l2);
    const releaseOther = registry.acquire("host-b", "c3", lOtherHost);

    expect(registry.getState("host-a").leaderId).toBe("c1");
    expect(registry.getState("host-b").leaderId).toBe("c3");
    expect(registry.getSubscriberCount("host-a")).toBe(2);
    expect(registry.getSubscriberCount("host-b")).toBe(1);

    const snapA = makeSnapshot({ bots: [makeBot({ profile: "poteto" })] });
    const snapB = makeSnapshot({ bots: [makeBot({ profile: "pr-bot" })] });

    registry.receiveSnapshot("host-a", "c1", snapA);
    registry.receiveSnapshot("host-b", "c3", snapB);

    expect(registry.getState("host-a").snapshot?.bots[0]?.profile).toBe("poteto");
    expect(registry.getState("host-b").snapshot?.bots[0]?.profile).toBe("pr-bot");

    registry.receiveSnapshot("host-a", "c2", snapB);
    expect(registry.getState("host-a").snapshot?.bots[0]?.profile).toBe("poteto");

    release1();
    expect(registry.getState("host-a").leaderId).toBe("c2");
    expect(registry.getState("host-a").snapshot?.bots[0]?.profile).toBe("poteto");
    expect(registry.getState("host-b").leaderId).toBe("c3");

    release2();
    expect(registry.getSubscriberCount("host-a")).toBe(0);
    expect(registry.getState("host-b").snapshot?.bots[0]?.profile).toBe("pr-bot");
    releaseOther();
    expect(registry.getSubscriberCount("host-b")).toBe(0);
  });

  it("coalesces concurrent refresh calls per host", async () => {
    const registry = createRelaySnapshotRegistry();
    const release = registry.acquire("host-a", "c1", () => undefined);
    const snap = makeSnapshot({ bots: [makeBot({ profile: "poteto" })] });
    let resolveFetch: (value: RelaySnapshot) => void = () => undefined;
    const fetchFn = vi.fn(
      () =>
        new Promise<RelaySnapshot>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const p1 = registry.refresh("host-a", fetchFn);
    const p2 = registry.refresh("host-a", fetchFn);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(registry.getState("host-a").isRefreshing).toBe(true);

    resolveFetch(snap);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(snap);
    expect(r2).toEqual(snap);
    expect(registry.getState("host-a").isRefreshing).toBe(false);
    expect(registry.getState("host-a").snapshot).toEqual(snap);

    release();
  });
});
