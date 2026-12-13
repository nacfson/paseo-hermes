import { describe, expect, it } from "vitest";
import {
  buildBotTimelineItems,
  buildGroupTimelineItems,
  collectUnrenderedGroupApprovals,
  DEFAULT_TIMELINE_WINDOW_SIZE,
  formatMessageClock,
  formatShortTimestamp,
  sliceTimelineWindow,
  ungroupLeadingTimelineItem,
} from "../../client/models/chat-timeline.js";
import type { GroupApprovalItem } from "../../client/models/relay-view-models.js";
import type { ChatMessage, GroupLogEntry } from "../../shared/types.js";

function localIso(
  year: number,
  monthIndex: number,
  day: number,
  hour: number,
  minute: number,
  second = 0,
): string {
  return new Date(year, monthIndex, day, hour, minute, second, 0).toISOString();
}

function makeTool(
  id: string,
  status: Extract<ChatMessage, { kind: "tool" }>["status"],
  createdAt: string,
  toolName = "bash",
): Extract<ChatMessage, { kind: "tool" }> {
  return {
    id,
    kind: "tool",
    toolName,
    status,
    summary: `${toolName} (${status})`,
    createdAt,
  };
}

function makeApproval(approvalId: string): GroupApprovalItem {
  return {
    id: `need:${approvalId}`,
    kind: "group_approval",
    connectionId: "zotDebian",
    roomId: "rm-eng",
    roomName: "eng",
    approvalId,
    memberProfile: "poteto",
    taskId: "task-1",
    executionGeneration: 1,
    commandOrDetail: "git status",
    createdAt: localIso(2026, 11, 13, 14, 0),
  };
}

describe("chat-timeline constants and timestamp formatting", () => {
  it("exports DEFAULT_TIMELINE_WINDOW_SIZE = 80", () => {
    expect(DEFAULT_TIMELINE_WINDOW_SIZE).toBe(80);
  });

  it("formats valid ISO times as 24h HH:mm and rejects empty, invalid, and epoch timestamps", () => {
    expect(formatMessageClock(localIso(2026, 11, 13, 0, 5))).toBe("00:05");
    expect(formatMessageClock(localIso(2026, 11, 13, 9, 7))).toBe("09:07");
    expect(formatMessageClock(localIso(2026, 11, 13, 21, 45))).toBe("21:45");

    expect(formatMessageClock(null)).toBeNull();
    expect(formatMessageClock(undefined)).toBeNull();
    expect(formatMessageClock("")).toBeNull();
    expect(formatMessageClock("   ")).toBeNull();
    expect(formatMessageClock("not-a-timestamp")).toBeNull();
    expect(formatMessageClock("1970-01-01T00:00:00.000Z")).toBeNull();
    expect(formatMessageClock("1970-01-01T12:00:00.000Z")).toBeNull();
    expect(formatMessageClock("1970-01-02T00:00:00.000Z")).toBeNull();
  });

  it("formats short timestamps for today, yesterday, earlier dates, and invalid/epoch inputs", () => {
    const now = new Date(2026, 11, 13, 15, 30, 0, 0);

    expect(formatShortTimestamp(localIso(2026, 11, 13, 8, 4), now)).toBe("08:04");
    expect(formatShortTimestamp(localIso(2026, 11, 12, 23, 59), now)).toBe("Yesterday");
    expect(formatShortTimestamp(localIso(2026, 11, 10, 12, 0), now)).toBe("Dec 10");

    const monthStartNow = new Date(2026, 11, 1, 9, 0, 0, 0);
    expect(formatShortTimestamp(localIso(2026, 10, 30, 18, 0), monthStartNow)).toBe(
      "Yesterday",
    );
    expect(formatShortTimestamp(localIso(2026, 10, 29, 18, 0), monthStartNow)).toBe(
      "Nov 29",
    );

    expect(formatShortTimestamp("", now)).toBeNull();
    expect(formatShortTimestamp("invalid", now)).toBeNull();
    expect(formatShortTimestamp("1970-01-01T00:00:00.000Z", now)).toBeNull();
    expect(formatShortTimestamp("1970-01-02T00:00:00.000Z", now)).toBeNull();
  });
});

describe("buildBotTimelineItems", () => {
  const now = new Date(2026, 11, 13, 16, 0, 0, 0);

  it("emits Today, Yesterday, and MMM D dividers and omits dividers for empty, invalid, or epoch timestamps", () => {
    const messages: ChatMessage[] = [
      {
        id: "m-earlier",
        kind: "user",
        text: "Earlier note",
        createdAt: localIso(2026, 11, 10, 11, 15),
      },
      {
        id: "m-yesterday",
        kind: "assistant",
        text: "Yesterday reply",
        createdAt: localIso(2026, 11, 12, 18, 30),
      },
      {
        id: "m-today-1",
        kind: "user",
        text: "Today prompt",
        createdAt: localIso(2026, 11, 13, 9, 0),
      },
      {
        id: "m-epoch",
        kind: "system",
        text: "Epoch message",
        createdAt: "1970-01-01T00:00:00.000Z",
      },
      {
        id: "m-empty",
        kind: "assistant",
        text: "Empty timestamp",
        createdAt: "",
      },
      {
        id: "m-invalid",
        kind: "assistant",
        text: "Invalid timestamp",
        createdAt: "bad-date",
      },
      {
        id: "m-today-2",
        kind: "user",
        text: "Still today",
        createdAt: localIso(2026, 11, 13, 9, 10),
      },
    ];

    const items = buildBotTimelineItems(messages, now);

    const dividers = items.filter((item) => item.kind === "date_divider");
    expect(dividers.map((d) => d.label)).toEqual(["Dec 10", "Yesterday", "Today"]);

    const byId = new Map(
      items
        .filter((item) => item.kind === "message")
        .map((item) => [item.message.id, item]),
    );
    expect(byId.get("m-earlier")?.clockLabel).toBe("11:15");
    expect(byId.get("m-epoch")?.clockLabel).toBeNull();
    expect(byId.get("m-empty")?.clockLabel).toBeNull();
    expect(byId.get("m-invalid")?.clockLabel).toBeNull();
    expect(byId.get("m-today-2")?.clockLabel).toBe("09:10");
  });

  it("folds consecutive tool messages into tool_cluster items and keeps non-adjacent tools separate", () => {
    const t1 = localIso(2026, 11, 13, 10, 0, 0);
    const t2 = localIso(2026, 11, 13, 10, 0, 5);
    const t3 = localIso(2026, 11, 13, 10, 0, 10);
    const t4 = localIso(2026, 11, 13, 10, 1, 0);
    const t5 = localIso(2026, 11, 13, 10, 1, 5);

    const allDone = buildBotTimelineItems(
      [
        makeTool("tool-1", "completed", t1, "read"),
        makeTool("tool-2", "completed", t2, "grep"),
        makeTool("tool-3", "completed", t3, "test"),
      ],
      now,
    );
    const doneCluster = allDone.find((item) => item.kind === "tool_cluster");
    expect(doneCluster).toMatchObject({
      kind: "tool_cluster",
      runningCount: 0,
      completedCount: 3,
      failedCount: 0,
      summaryLabel: "Used 3 tools",
      createdAt: t1,
    });
    if (doneCluster?.kind === "tool_cluster") {
      expect(doneCluster.tools.map((t) => t.id)).toEqual(["tool-1", "tool-2", "tool-3"]);
    }

    const mixedRunning = buildBotTimelineItems(
      [
        makeTool("tool-a", "completed", t1),
        makeTool("tool-b", "running", t2),
        makeTool("tool-c", "completed", t3),
      ],
      now,
    );
    const runningCluster = mixedRunning.find((item) => item.kind === "tool_cluster");
    expect(runningCluster).toMatchObject({
      kind: "tool_cluster",
      runningCount: 1,
      completedCount: 2,
      failedCount: 0,
      summaryLabel: "Running 1 tool · 2 done",
    });

    const failedClusterItems = buildBotTimelineItems(
      [
        makeTool("tool-x", "completed", t1),
        makeTool("tool-y", "failed", t2),
        {
          id: "msg-between",
          kind: "assistant",
          text: "Checking failure",
          createdAt: t3,
        },
        makeTool("tool-z", "running", t4),
        makeTool("tool-w", "running", t5),
      ],
      now,
    );
    const clusters = failedClusterItems.filter((item) => item.kind === "tool_cluster");
    expect(clusters).toHaveLength(2);
    expect(clusters[0]).toMatchObject({
      runningCount: 0,
      completedCount: 1,
      failedCount: 1,
      summaryLabel: "2 tools · 1 failed",
    });
    expect(clusters[1]).toMatchObject({
      runningCount: 2,
      completedCount: 0,
      failedCount: 0,
      summaryLabel: "Running 2 tools",
    });
  });

  it("groups consecutive messages within 5 minutes and breaks grouping on sender change, >5m gap, tool cluster, or date boundary", () => {
    const messages: ChatMessage[] = [
      {
        id: "u-1",
        kind: "user",
        text: "First",
        createdAt: localIso(2026, 11, 12, 23, 55, 0),
      },
      {
        id: "u-2",
        kind: "user",
        text: "Second within 5m",
        createdAt: localIso(2026, 11, 12, 23, 59, 0),
      },
      {
        id: "u-3-midnight",
        kind: "user",
        text: "Across midnight within 2m",
        createdAt: localIso(2026, 11, 13, 0, 1, 0),
      },
      {
        id: "u-4-labeled",
        kind: "user",
        text: "Different label",
        senderLabel: "Operator",
        createdAt: localIso(2026, 11, 13, 0, 2, 0),
      },
      {
        id: "u-5-labeled",
        kind: "user",
        text: "Same label",
        senderLabel: "Operator",
        createdAt: localIso(2026, 11, 13, 0, 3, 0),
      },
      {
        id: "a-1",
        kind: "assistant",
        text: "Reply 1",
        createdAt: localIso(2026, 11, 13, 0, 3, 10),
      },
      {
        id: "a-2-exact-5m",
        kind: "assistant",
        text: "Reply 2 at exact 5m",
        createdAt: localIso(2026, 11, 13, 0, 8, 10),
      },
      {
        id: "a-3-over-5m",
        kind: "assistant",
        text: "Reply 3 over 5m",
        createdAt: localIso(2026, 11, 13, 0, 13, 11),
      },
      makeTool("t-1", "completed", localIso(2026, 11, 13, 0, 13, 20)),
      {
        id: "a-4-after-tool",
        kind: "assistant",
        text: "Reply after tool",
        createdAt: localIso(2026, 11, 13, 0, 13, 30),
      },
      {
        id: "h-1",
        kind: "handoff",
        fromBot: "pr-bot",
        text: "Handoff",
        createdAt: localIso(2026, 11, 13, 0, 14, 0),
      },
      {
        id: "a-5-after-handoff",
        kind: "assistant",
        text: "After handoff",
        createdAt: localIso(2026, 11, 13, 0, 14, 10),
      },
    ];

    const items = buildBotTimelineItems(messages, now);
    const msgMap = new Map(
      items
        .filter((item) => item.kind === "message")
        .map((item) => [item.message.id, item]),
    );

    expect(msgMap.get("u-1")?.grouped).toBe(false);
    expect(msgMap.get("u-2")?.grouped).toBe(true);
    expect(msgMap.get("u-3-midnight")?.grouped).toBe(false);
    expect(msgMap.get("u-4-labeled")?.grouped).toBe(false);
    expect(msgMap.get("u-5-labeled")?.grouped).toBe(true);
    expect(msgMap.get("a-1")?.grouped).toBe(false);
    expect(msgMap.get("a-2-exact-5m")?.grouped).toBe(true);
    expect(msgMap.get("a-3-over-5m")?.grouped).toBe(false);
    expect(msgMap.get("a-4-after-tool")?.grouped).toBe(false);
    expect(msgMap.get("h-1")?.grouped).toBe(false);
    expect(msgMap.get("a-5-after-handoff")?.grouped).toBe(false);
  });
});

describe("buildGroupTimelineItems", () => {
  const now = new Date(2026, 11, 13, 16, 0, 0, 0);

  it("groups consecutive group messages with same sender and senderRole within 5m and attaches inline approvals", () => {
    const entries: GroupLogEntry[] = [
      {
        id: "g-1",
        roomId: "rm-eng",
        seq: 1,
        kind: "message",
        sender: "poteto",
        senderRole: "bot",
        text: "Starting check",
        mentions: [],
        isUserEscalation: false,
        createdAt: localIso(2026, 11, 12, 23, 58, 0),
      },
      {
        id: "g-2",
        roomId: "rm-eng",
        seq: 2,
        kind: "message",
        sender: "poteto",
        senderRole: "bot",
        text: "Still yesterday",
        mentions: [],
        isUserEscalation: false,
        createdAt: localIso(2026, 11, 12, 23, 59, 0),
      },
      {
        id: "g-3",
        roomId: "rm-eng",
        seq: 3,
        kind: "message",
        sender: "poteto",
        senderRole: "bot",
        text: "New calendar day",
        mentions: [],
        isUserEscalation: false,
        createdAt: localIso(2026, 11, 13, 0, 1, 0),
      },
      {
        id: "g-4",
        roomId: "rm-eng",
        seq: 4,
        kind: "message",
        sender: "poteto",
        senderRole: "user",
        text: "Same name but user role",
        mentions: [],
        isUserEscalation: false,
        createdAt: localIso(2026, 11, 13, 0, 2, 0),
      },
      {
        id: "g-5",
        roomId: "rm-eng",
        seq: 5,
        kind: "approval_request",
        approvalId: "appr-1",
        memberProfile: "poteto",
        taskId: "task-1",
        executionGeneration: 1,
        commandOrDetail: "git status",
        resolved: false,
        createdAt: localIso(2026, 11, 13, 0, 2, 30),
      },
      {
        id: "g-6",
        roomId: "rm-eng",
        seq: 6,
        kind: "message",
        sender: "poteto",
        senderRole: "user",
        text: "After approval",
        mentions: [],
        isUserEscalation: false,
        createdAt: localIso(2026, 11, 13, 0, 3, 0),
      },
      {
        id: "g-7",
        roomId: "rm-eng",
        seq: 7,
        kind: "message",
        sender: "poteto",
        senderRole: "user",
        text: "More than 5m later",
        mentions: [],
        isUserEscalation: false,
        createdAt: localIso(2026, 11, 13, 0, 9, 0),
      },
      {
        id: "g-8-epoch",
        roomId: "rm-eng",
        seq: 8,
        kind: "status",
        sender: "system",
        text: "Epoch status",
        createdAt: "1970-01-01T00:00:00.000Z",
      },
    ];

    const approval = makeApproval("appr-1");
    const items = buildGroupTimelineItems(
      entries,
      new Map([["appr-1", approval]]),
      now,
    );

    const dividers = items.filter((item) => item.kind === "date_divider");
    expect(dividers.map((d) => d.label)).toEqual(["Yesterday", "Today"]);

    const entryMap = new Map(
      items
        .filter((item) => item.kind === "entry")
        .map((item) => [item.entry.id, item]),
    );

    expect(entryMap.get("g-1")?.grouped).toBe(false);
    expect(entryMap.get("g-2")?.grouped).toBe(true);
    expect(entryMap.get("g-3")?.grouped).toBe(false);
    expect(entryMap.get("g-4")?.grouped).toBe(false);
    expect(entryMap.get("g-5")?.grouped).toBe(false);
    expect(entryMap.get("g-5")?.inlineApproval).toEqual(approval);
    expect(entryMap.get("g-6")?.grouped).toBe(false);
    expect(entryMap.get("g-7")?.grouped).toBe(false);
    expect(entryMap.get("g-8-epoch")?.clockLabel).toBeNull();
  });
});

describe("sliceTimelineWindow", () => {
  it("returns the trailing window of items and expands cleanly without displacing streaming tail appends", () => {
    const items = Array.from({ length: 250 }, (_, index) => ({ id: index + 1 }));

    const initial = sliceTimelineWindow(items, DEFAULT_TIMELINE_WINDOW_SIZE);
    expect(initial.hiddenCount).toBe(170);
    expect(initial.visibleItems).toHaveLength(80);
    expect(initial.visibleItems[0]).toEqual({ id: 171 });
    expect(initial.visibleItems[79]).toEqual({ id: 250 });

    const expanded = sliceTimelineWindow(items, 160);
    expect(expanded.hiddenCount).toBe(90);
    expect(expanded.visibleItems).toHaveLength(160);
    expect(expanded.visibleItems[0]).toEqual({ id: 91 });
    expect(expanded.visibleItems[159]).toEqual({ id: 250 });

    const withStreamingAppend = [...items, { id: 251 }];
    const afterAppend = sliceTimelineWindow(
      withStreamingAppend,
      DEFAULT_TIMELINE_WINDOW_SIZE,
    );
    expect(afterAppend.hiddenCount).toBe(171);
    expect(afterAppend.visibleItems).toHaveLength(80);
    expect(afterAppend.visibleItems[79]).toEqual({ id: 251 });

    const allVisible = sliceTimelineWindow(items, 300);
    expect(allVisible.hiddenCount).toBe(0);
    expect(allVisible.visibleItems).toHaveLength(250);

    const empty = sliceTimelineWindow([], 80);
    expect(empty.hiddenCount).toBe(0);
    expect(empty.visibleItems).toEqual([]);
  });
});

describe("ungroupLeadingTimelineItem", () => {
  it("ungroups a leading mid-turn bot message or group entry after tail slicing while preserving trailing grouping", () => {
    const botMessages: ChatMessage[] = Array.from({ length: 85 }, (_, index) => ({
      id: `m-${index + 1}`,
      kind: "assistant",
      text: `Reply ${index + 1}`,
      createdAt: localIso(2026, 11, 13, 14, Math.floor(index / 30), (index % 30) * 2),
    }));
    const botTimeline = buildBotTimelineItems(botMessages, new Date(2026, 11, 13, 15, 0));
    const slicedBot = sliceTimelineWindow(botTimeline, DEFAULT_TIMELINE_WINDOW_SIZE);
    expect(slicedBot.visibleItems[0]).toMatchObject({ kind: "message", grouped: true });

    const normalizedBot = ungroupLeadingTimelineItem(slicedBot.visibleItems);
    expect(normalizedBot[0]).toMatchObject({ kind: "message", grouped: false });
    expect(normalizedBot[1]).toMatchObject({ kind: "message", grouped: true });

    const groupEntries: GroupLogEntry[] = Array.from({ length: 85 }, (_, index) => ({
      id: `g-${index + 1}`,
      roomId: "rm-eng",
      seq: index + 1,
      kind: "message",
      sender: "poteto",
      senderRole: "bot",
      text: `Update ${index + 1}`,
      mentions: [],
      isUserEscalation: false,
      createdAt: localIso(2026, 11, 13, 14, Math.floor(index / 30), (index % 30) * 2),
    }));
    const groupTimeline = buildGroupTimelineItems(
      groupEntries,
      new Map(),
      new Date(2026, 11, 13, 15, 0),
    );
    const slicedGroup = sliceTimelineWindow(groupTimeline, DEFAULT_TIMELINE_WINDOW_SIZE);
    expect(slicedGroup.visibleItems[0]).toMatchObject({ kind: "entry", grouped: true });

    const normalizedGroup = ungroupLeadingTimelineItem(slicedGroup.visibleItems);
    expect(normalizedGroup[0]).toMatchObject({ kind: "entry", grouped: false });
    expect(normalizedGroup[1]).toMatchObject({ kind: "entry", grouped: true });

    expect(ungroupLeadingTimelineItem([])).toEqual([]);
    const dividerFirst = botTimeline.slice(0, 2);
    expect(ungroupLeadingTimelineItem(dividerFirst)).toBe(dividerFirst);
  });
});

describe("collectUnrenderedGroupApprovals", () => {
  it("surfaces unresolved approvals clipped outside the 80-item tail and drops them once expanded into view", () => {
    const oldApproval = makeApproval("appr-old");
    const trailingOnlyApproval = makeApproval("appr-trailing-only");
    const entries: GroupLogEntry[] = [
      {
        id: "e-appr-old",
        roomId: "rm-eng",
        seq: 1,
        kind: "approval_request",
        approvalId: "appr-old",
        memberProfile: "poteto",
        taskId: "task-1",
        executionGeneration: 1,
        commandOrDetail: "git push",
        resolved: false,
        createdAt: localIso(2026, 11, 13, 14, 0),
      },
      ...Array.from({ length: 82 }, (_, index): GroupLogEntry => ({
        id: `e-msg-${index + 1}`,
        roomId: "rm-eng",
        seq: index + 2,
        kind: "message",
        sender: "poteto",
        senderRole: "bot",
        text: `Followup ${index + 1}`,
        mentions: [],
        isUserEscalation: false,
        createdAt: localIso(2026, 11, 13, 14, 1 + Math.floor(index / 30), (index % 30) * 2),
      })),
    ];

    const inlineApprovalsById = new Map<string, GroupApprovalItem>([
      [oldApproval.approvalId, oldApproval],
    ]);
    const timeline = buildGroupTimelineItems(
      entries,
      inlineApprovalsById,
      new Date(2026, 11, 13, 15, 0),
    );

    const clipped = sliceTimelineWindow(timeline, DEFAULT_TIMELINE_WINDOW_SIZE);
    expect(clipped.hiddenCount).toBeGreaterThan(0);
    expect(
      collectUnrenderedGroupApprovals(clipped.visibleItems, inlineApprovalsById, [
        trailingOnlyApproval,
      ]).map((a) => a.approvalId),
    ).toEqual(["appr-old"]);

    expect(
      collectUnrenderedGroupApprovals(clipped.visibleItems, inlineApprovalsById, [
        oldApproval,
        trailingOnlyApproval,
      ]),
    ).toEqual([]);

    const expanded = sliceTimelineWindow(timeline, 160);
    expect(expanded.hiddenCount).toBe(0);
    expect(
      collectUnrenderedGroupApprovals(expanded.visibleItems, inlineApprovalsById, [
        trailingOnlyApproval,
      ]),
    ).toEqual([]);
  });
});
