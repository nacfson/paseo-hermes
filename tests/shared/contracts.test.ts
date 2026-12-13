import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  BotEntrySchema,
  BotSessionSummarySchema,
  DEFAULT_SETTINGS,
  GroupRoomSummarySchema,
  RELAY_SETTINGS,
  RPC_ANSWER_PASEO_QUESTION,
  RPC_CREATE_BOT_SESSION,
  RPC_CREATE_GROUP,
  RPC_DISMISS_ESCALATION,
  RPC_GET_SNAPSHOT,
  RPC_GROUP_CONTROL,
  RPC_RECONNECT_HERMES,
  RPC_RESOLVE_GROUP_APPROVAL,
  RPC_RESOLVE_HERMES_PROMPT,
  RPC_RESOLVE_PASEO_PERMISSION,
  RPC_SEND_BOT_MESSAGE,
  RPC_SEND_GROUP_MESSAGE,
  SUB_BOT_SESSION,
  SUB_GROUP_ROOM,
  SUB_RELAY_STATE,
} from "../../shared/contracts.js";

const PASEO_RPC_NAME_PATTERN = /^[a-z][a-z0-9._-]*$/;

describe("shared contracts", () => {
  it("validates default settings with zotDebian SSH and poteto fallback", () => {
    const parsed = RELAY_SETTINGS.schema.parse(DEFAULT_SETTINGS);
    expect(parsed.transportMode).toBe("ssh");
    expect(parsed.sshHost).toBe("zotDebian");
    expect(parsed.defaultOwnerBot).toBe("poteto");
    expect(parsed.botLabelKey).toBe("hermes-bot");
    expect(parsed.syncAllowOnce).toBe(true);
    expect(RELAY_SETTINGS.schema.parse({})).toEqual(DEFAULT_SETTINGS);
    expect(() => z.json().parse(parsed)).not.toThrow();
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
    expect(RPC_ANSWER_PASEO_QUESTION.name).toBe("relay.answer_paseo_question");
  });

  it("enforces Paseo RPC naming rules and uniqueness across all contracts", () => {
    const contracts = [
      RPC_GET_SNAPSHOT,
      RPC_SEND_BOT_MESSAGE,
      RPC_CREATE_BOT_SESSION,
      RPC_CREATE_GROUP,
      RPC_SEND_GROUP_MESSAGE,
      RPC_GROUP_CONTROL,
      RPC_RESOLVE_PASEO_PERMISSION,
      RPC_ANSWER_PASEO_QUESTION,
      RPC_RESOLVE_HERMES_PROMPT,
      RPC_RESOLVE_GROUP_APPROVAL,
      RPC_DISMISS_ESCALATION,
      RPC_RECONNECT_HERMES,
      SUB_RELAY_STATE,
      SUB_BOT_SESSION,
      SUB_GROUP_ROOM,
    ];
    const names = contracts.map((contract) => contract.name);
    for (const name of names) {
      expect(name).toMatch(PASEO_RPC_NAME_PATTERN);
    }
    expect(new Set(names).size).toBe(contracts.length);
  });

  it("validates discriminated RPC inputs and rejects malformed payloads", () => {
    expect(
      RPC_GROUP_CONTROL.input.parse({ action: "stop", roomId: "rm1" }),
    ).toEqual({ action: "stop", roomId: "rm1" });
    expect(
      RPC_GROUP_CONTROL.input.parse({
        action: "continue",
        roomId: "rm1",
        discussionEventId: "ev1",
      }),
    ).toEqual({ action: "continue", roomId: "rm1", discussionEventId: "ev1" });

    expect(
      RPC_RESOLVE_HERMES_PROMPT.input.parse({
        promptKind: "approval",
        profile: "poteto",
        sessionId: "s1",
        promptId: "pr1",
        choice: "once",
      }),
    ).toMatchObject({ promptKind: "approval", choice: "once" });
    expect(() =>
      RPC_RESOLVE_HERMES_PROMPT.input.parse({
        promptKind: "clarify",
        profile: "poteto",
        sessionId: "s1",
        promptId: "pr1",
        choice: "once",
      }),
    ).toThrow();

    expect(() =>
      RPC_ANSWER_PASEO_QUESTION.input.parse({
        agentId: "a1",
        requestId: "r1",
        answers: [],
      }),
    ).toThrow();
    expect(
      RPC_ANSWER_PASEO_QUESTION.input.parse({
        agentId: "a1",
        requestId: "r1",
        answers: [{ selectedOptions: ["A"], customText: "use option A" }],
      }).answers,
    ).toHaveLength(1);

    expect(
      RPC_RESOLVE_GROUP_APPROVAL.input.parse({
        roomId: "rm1",
        memberId: "poteto",
        taskId: "t1",
        executionGeneration: 1,
        requestId: "ap1",
        choice: "once",
      }),
    ).toMatchObject({ choice: "once", executionGeneration: 1 });

    expect(
      RPC_RESOLVE_PASEO_PERMISSION.input.parse({
        agentId: "a1",
        requestId: "r1",
        behavior: "allow",
        selectedActionId: "allow_once",
      }),
    ).toMatchObject({ behavior: "allow", selectedActionId: "allow_once" });

    expect(
      RPC_DISMISS_ESCALATION.input.parse({ roomId: "rm1", seq: 12 }),
    ).toEqual({ roomId: "rm1", seq: 12 });
    expect(RPC_RECONNECT_HERMES.input.parse({})).toEqual({});
    expect(
      RPC_SEND_BOT_MESSAGE.input.parse({ profile: "poteto", sessionId: "s1", text: "hi" }),
    ).toMatchObject({ profile: "poteto", sessionId: "s1", text: "hi" });
    expect(
      RPC_SEND_GROUP_MESSAGE.input.parse({ roomId: "rm1", text: "@poteto check" }),
    ).toMatchObject({ roomId: "rm1", text: "@poteto check" });

    expect(
      RPC_CREATE_BOT_SESSION.input.parse({ profile: "  poteto  ", title: "  Debug CI  " }),
    ).toEqual({ profile: "poteto", title: "Debug CI" });
    expect(() => RPC_CREATE_BOT_SESSION.input.parse({ profile: "   " })).toThrow();

    expect(
      RPC_CREATE_GROUP.input.parse({
        name: "  eng-delivery  ",
        members: [" poteto ", "pr-bot"],
      }),
    ).toEqual({ name: "eng-delivery", members: ["poteto", "pr-bot"] });
    expect(() =>
      RPC_CREATE_GROUP.input.parse({ name: "solo", members: ["poteto"] }),
    ).toThrow();
    expect(() =>
      RPC_CREATE_GROUP.input.parse({
        name: "too-many",
        members: ["b1", "b2", "b3", "b4", "b5", "b6", "b7"],
      }),
    ).toThrow();
  });

  it("validates session and group stream events", () => {
    const sessionEvent = SUB_BOT_SESSION.event.parse({
      kind: "snapshot",
      profile: "poteto",
      sessionId: "s1",
      revision: 3,
      isRunning: true,
      messages: [
        {
          id: "m1",
          kind: "handoff",
          fromBot: "pr-bot",
          text: "Check failing CI",
          createdAt: "2026-12-13T08:00:00Z",
        },
      ],
      pendingPrompts: [],
    });
    expect(sessionEvent.kind).toBe("snapshot");

    const groupEvent = SUB_GROUP_ROOM.event.parse({
      kind: "entries_append",
      roomId: "rm1",
      room: {
        connectionId: "zotDebian",
        roomId: "rm1",
        name: "eng-delivery",
        members: ["poteto", "pr-bot"],
        isRunning: true,
        unreadCount: 0,
        waitingCount: 1,
        updatedAt: "2026-12-13T08:00:05Z",
      },
      entries: [
        {
          id: "e1",
          roomId: "rm1",
          seq: 12,
          kind: "message",
          sender: "pr-bot",
          senderRole: "bot",
          text: "@user ready to merge",
          mentions: ["user"],
          isUserEscalation: true,
          createdAt: "2026-12-13T08:00:05Z",
        },
      ],
      approvals: [],
      escalation: null,
    });
    expect(groupEvent.kind).toBe("entries_append");

    const approvalWithMemberId = SUB_GROUP_ROOM.event.parse({
      kind: "snapshot",
      roomId: "rm1",
      room: null,
      entries: [
        {
          id: "e-ap1",
          roomId: "rm1",
          seq: 13,
          kind: "approval_request",
          approvalId: "ap-distinct",
          memberId: "member-uuid-42",
          memberProfile: "poteto",
          taskId: "t-1",
          executionGeneration: 1,
          commandOrDetail: "git push",
          resolved: false,
          createdAt: "2026-12-13T08:00:06Z",
        },
      ],
      approvals: [
        {
          id: "ga-distinct",
          kind: "group_approval",
          connectionId: "zotDebian",
          roomId: "rm1",
          roomName: "eng-delivery",
          approvalId: "ap-distinct",
          memberId: "member-uuid-42",
          memberProfile: "poteto",
          taskId: "t-1",
          executionGeneration: 1,
          commandOrDetail: "git push",
          createdAt: "2026-12-13T08:00:06Z",
        },
      ],
      escalation: null,
    });
    expect(approvalWithMemberId.kind).toBe("snapshot");
    if (approvalWithMemberId.kind === "snapshot") {
      expect(approvalWithMemberId.approvals[0]?.memberId).toBe("member-uuid-42");
      expect(approvalWithMemberId.entries[0]).toMatchObject({
        kind: "approval_request",
        memberId: "member-uuid-42",
        memberProfile: "poteto",
      });
    }

    expect(() =>
      SUB_GROUP_ROOM.event.parse({
        kind: "snapshot",
        roomId: "rm1",
        room: null,
        entries: [],
        approvals: [
          {
            id: "ga-empty-member",
            kind: "group_approval",
            connectionId: "zotDebian",
            roomId: "rm1",
            roomName: "eng-delivery",
            approvalId: "ap-empty",
            memberId: "",
            memberProfile: "poteto",
            taskId: "t-1",
            executionGeneration: 1,
            commandOrDetail: "git push",
            createdAt: "2026-12-13T08:00:06Z",
          },
        ],
        escalation: null,
      }),
    ).toThrow();
  });

  it("accepts legacy and enriched BotSessionSummary, BotEntry, and GroupRoomSummary payloads", () => {
    const legacySession = {
      connectionId: "zotDebian",
      profile: "poteto",
      sessionId: "s1",
      title: "Bot Chat",
      isCanonicalBotChat: true,
      updatedAt: "2026-12-13T08:00:00Z",
      isRunning: false,
      unreadCount: 0,
    };
    expect(BotSessionSummarySchema.parse(legacySession)).toEqual(legacySession);

    const enrichedSession = {
      ...legacySession,
      preview: "Last message preview",
      messageCount: 14,
    };
    expect(BotSessionSummarySchema.parse(enrichedSession)).toEqual(enrichedSession);
    expect(
      BotSessionSummarySchema.parse({ ...legacySession, preview: null, messageCount: 0 }),
    ).toMatchObject({ preview: null, messageCount: 0 });
    expect(() =>
      BotSessionSummarySchema.parse({ ...legacySession, messageCount: -1 }),
    ).toThrow();

    const legacyBot = {
      connectionId: "zotDebian",
      profile: "poteto",
      title: "Poteto",
      served: true,
      canonicalSessionId: "s1",
      isRunning: false,
      unreadCount: 0,
      waitingCount: 0,
      sessions: [legacySession],
    };
    expect(BotEntrySchema.parse(legacyBot)).toEqual(legacyBot);

    const enrichedBot = {
      ...legacyBot,
      description: "Primary coordinator",
      preview: "Checked CI status",
      lastActiveAt: "2026-12-13T08:05:00Z",
      hasAvatar: true,
      avatarDataUrl: "data:image/png;base64,iVBORw0KGgo=",
      sessions: [enrichedSession],
    };
    expect(BotEntrySchema.parse(enrichedBot)).toEqual(enrichedBot);
    expect(
      BotEntrySchema.parse({
        ...legacyBot,
        description: null,
        preview: null,
        lastActiveAt: null,
        hasAvatar: false,
        avatarDataUrl: null,
      }),
    ).toMatchObject({
      description: null,
      preview: null,
      lastActiveAt: null,
      hasAvatar: false,
      avatarDataUrl: null,
    });

    const legacyGroup = {
      connectionId: "zotDebian",
      roomId: "rm1",
      name: "eng-delivery",
      members: ["poteto", "pr-bot"],
      isRunning: false,
      unreadCount: 0,
      waitingCount: 0,
      updatedAt: "2026-12-13T08:00:00Z",
    };
    expect(GroupRoomSummarySchema.parse(legacyGroup)).toEqual(legacyGroup);

    const enrichedGroup = {
      ...legacyGroup,
      preview: "@pr-bot: Ready to merge",
    };
    expect(GroupRoomSummarySchema.parse(enrichedGroup)).toEqual(enrichedGroup);
    expect(GroupRoomSummarySchema.parse({ ...legacyGroup, preview: null })).toMatchObject({
      preview: null,
    });
  });
});
