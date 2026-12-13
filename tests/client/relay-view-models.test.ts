import { describe, expect, it } from "vitest";
import {
  buildQuestionAnswerPayload,
  buildSidebarModel,
  canSubmitQuestionAnswers,
  createInitialBotSessionState,
  createInitialGroupRoomState,
  createQuestionDrafts,
  filterWorkersForScope,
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
    expect(model.groups[0]?.waitingCount).toBe(2);
    expect(model.servedBots.map((bot) => bot.profile)).toEqual(["poteto", "pr-bot"]);
    expect(model.servedBots[0]).toMatchObject({
      profile: "poteto",
      waitingCount: 1,
      isRunning: true,
      dimmed: false,
    });
    expect(model.unservedBots).toEqual([
      {
        profile: "archive-bot",
        title: "Archive Bot",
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
});

describe("resolveWorkspaceOwnerBadge", () => {
  it("returns warning tone when any worker in the workspace has pendingCount > 0", () => {
    const snapshot = makeSnapshot({
      workers: [
        makeWorker({ agentId: "ag-1", workspaceId: "ws-1", botProfile: "poteto", pendingCount: 1 }),
      ],
    });

    expect(resolveWorkspaceOwnerBadge(snapshot, "ws-1")).toEqual({
      label: "poteto",
      tone: "warning",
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
    });
  });

  it("prefers explicit labeled or pending owner when multiple workers share a workspace", () => {
    const snapshot = makeSnapshot({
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
