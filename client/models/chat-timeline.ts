import type { ChatMessage, GroupLogEntry } from "../../shared/types.js";
import type { GroupApprovalItem } from "./relay-view-models.js";

export const DEFAULT_TIMELINE_WINDOW_SIZE = 80;

const EPOCH_CUTOFF_MS = 86_400_000;
const MS_PER_DAY = 86_400_000;
const GROUPING_WINDOW_MS = 300_000;

const MONTH_ABBRS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export type ToolChatMessage = Extract<ChatMessage, { kind: "tool" }>;
export type NonToolChatMessage = Exclude<ChatMessage, { kind: "tool" }>;

export interface DateDividerTimelineItem {
  readonly kind: "date_divider";
  readonly id: string;
  readonly label: string;
  readonly dayKey: string;
}

export interface ToolClusterItem {
  readonly kind: "tool_cluster";
  readonly id: string;
  readonly tools: readonly ToolChatMessage[];
  readonly runningCount: number;
  readonly failedCount: number;
  readonly completedCount: number;
  readonly summaryLabel: string;
  readonly createdAt: string;
}

export interface BotMessageTimelineItem {
  readonly kind: "message";
  readonly id: string;
  readonly message: NonToolChatMessage;
  readonly grouped: boolean;
  readonly clockLabel: string | null;
}

export type BotTimelineItem =
  | DateDividerTimelineItem
  | ToolClusterItem
  | BotMessageTimelineItem;

export interface GroupEntryTimelineItem {
  readonly kind: "entry";
  readonly id: string;
  readonly entry: GroupLogEntry;
  readonly inlineApproval: GroupApprovalItem | undefined;
  readonly grouped: boolean;
  readonly clockLabel: string | null;
}

export type GroupTimelineItem = DateDividerTimelineItem | GroupEntryTimelineItem;

function parseValidTimestamp(iso: string | null | undefined): Date | null {
  if (typeof iso !== "string") {
    return null;
  }
  const trimmed = iso.trim();
  if (!trimmed) {
    return null;
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms) || ms <= EPOCH_CUTOFF_MS) {
    return null;
  }
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date : null;
}

function resolveReferenceNow(now: Date | undefined): Date {
  if (now && Number.isFinite(now.getTime())) {
    return now;
  }
  return new Date();
}

function formatClock(date: Date): string {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

function formatDayKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getDayDiffFromNow(date: Date, now: Date): number {
  const targetUtc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const nowUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((nowUtc - targetUtc) / MS_PER_DAY);
}

function formatCalendarDayLabel(date: Date, now: Date): string {
  const diffDays = getDayDiffFromNow(date, now);
  if (diffDays === 0) {
    return "Today";
  }
  if (diffDays === 1) {
    return "Yesterday";
  }
  const monthAbbr = MONTH_ABBRS[date.getMonth()] ?? "Jan";
  return `${monthAbbr} ${date.getDate()}`;
}

function createDateDividerTracker(now: Date) {
  let lastDayKey: string | null = null;
  const occurrencesByDayKey = new Map<string, number>();

  return {
    maybeEmit(
      items: DateDividerTimelineItem[] | BotTimelineItem[] | GroupTimelineItem[],
      date: Date | null,
    ): boolean {
      if (!date) {
        return false;
      }
      const dayKey = formatDayKey(date);
      if (dayKey === lastDayKey) {
        return false;
      }
      lastDayKey = dayKey;
      const count = (occurrencesByDayKey.get(dayKey) ?? 0) + 1;
      occurrencesByDayKey.set(dayKey, count);
      items.push({
        kind: "date_divider",
        id: count === 1 ? `date:${dayKey}` : `date:${dayKey}#${count}`,
        label: formatCalendarDayLabel(date, now),
        dayKey,
      });
      return true;
    },
  };
}

function isWithinGroupingWindow(prevDate: Date | null, currDate: Date | null): boolean {
  if (!prevDate || !currDate) {
    return false;
  }
  const deltaMs = currDate.getTime() - prevDate.getTime();
  return deltaMs >= 0 && deltaMs <= GROUPING_WINDOW_MS;
}

function pluralizeTool(count: number): string {
  return count === 1 ? "tool" : "tools";
}

function formatToolClusterSummary(
  total: number,
  runningCount: number,
  completedCount: number,
  failedCount: number,
): string {
  if (runningCount > 0) {
    const parts = [`Running ${runningCount} ${pluralizeTool(runningCount)}`];
    if (completedCount > 0) {
      parts.push(`${completedCount} done`);
    }
    if (failedCount > 0) {
      parts.push(`${failedCount} failed`);
    }
    return parts.join(" · ");
  }
  if (failedCount > 0) {
    return `${total} ${pluralizeTool(total)} · ${failedCount} failed`;
  }
  return `Used ${total} ${pluralizeTool(total)}`;
}

function buildToolCluster(
  tools: readonly [ToolChatMessage, ...ToolChatMessage[]],
): ToolClusterItem {
  let runningCount = 0;
  let failedCount = 0;
  let completedCount = 0;

  for (const tool of tools) {
    switch (tool.status) {
      case "running":
        runningCount += 1;
        break;
      case "completed":
        completedCount += 1;
        break;
      case "failed":
        failedCount += 1;
        break;
      default: {
        const _exhaustive: never = tool.status;
        void _exhaustive;
      }
    }
  }

  return {
    kind: "tool_cluster",
    id: `tool-cluster:${tools[0].id}`,
    tools: [...tools],
    runningCount,
    failedCount,
    completedCount,
    summaryLabel: formatToolClusterSummary(
      tools.length,
      runningCount,
      completedCount,
      failedCount,
    ),
    createdAt: tools[0].createdAt,
  };
}

function isSameBotMessageGroup(
  prev: NonToolChatMessage,
  curr: NonToolChatMessage,
): boolean {
  switch (curr.kind) {
    case "assistant":
      return prev.kind === "assistant";
    case "user":
      return (
        prev.kind === "user" &&
        (prev.senderLabel?.trim() ?? "") === (curr.senderLabel?.trim() ?? "")
      );
    case "handoff":
    case "relay_sync":
    case "system":
      return false;
    default: {
      const _exhaustive: never = curr;
      return _exhaustive;
    }
  }
}

function resolveInlineApproval(
  entry: GroupLogEntry,
  inlineApprovalsById: ReadonlyMap<string, GroupApprovalItem>,
): GroupApprovalItem | undefined {
  switch (entry.kind) {
    case "approval_request":
      return inlineApprovalsById.get(entry.approvalId);
    case "message":
    case "status":
      return undefined;
    default: {
      const _exhaustive: never = entry;
      return _exhaustive;
    }
  }
}

function isSameGroupEntryGroup(prev: GroupLogEntry, curr: GroupLogEntry): boolean {
  switch (curr.kind) {
    case "message":
      return (
        prev.kind === "message" &&
        prev.sender === curr.sender &&
        prev.senderRole === curr.senderRole
      );
    case "approval_request":
    case "status":
      return false;
    default: {
      const _exhaustive: never = curr;
      return _exhaustive;
    }
  }
}

/** Formats an ISO timestamp as 24-hour `HH:mm`, returning `null` for empty, invalid, or epoch values. */
export function formatMessageClock(iso: string | null | undefined): string | null {
  const date = parseValidTimestamp(iso);
  return date ? formatClock(date) : null;
}

/** Formats an ISO timestamp relative to `now`: `HH:mm` today, `Yesterday` yesterday, `MMM D` earlier, or `null` when invalid. */
export function formatShortTimestamp(
  iso: string | null | undefined,
  now?: Date,
): string | null {
  const date = parseValidTimestamp(iso);
  if (!date) {
    return null;
  }
  const referenceNow = resolveReferenceNow(now);
  const diffDays = getDayDiffFromNow(date, referenceNow);
  if (diffDays === 0) {
    return formatClock(date);
  }
  return formatCalendarDayLabel(date, referenceNow);
}

/** Transforms bot chat messages into timeline items with date dividers, folded tool clusters, and 5-minute turn grouping. */
export function buildBotTimelineItems(
  messages: readonly ChatMessage[],
  now?: Date,
): BotTimelineItem[] {
  const referenceNow = resolveReferenceNow(now);
  const dividerTracker = createDateDividerTracker(referenceNow);
  const items: BotTimelineItem[] = [];

  let pendingTools: [ToolChatMessage, ...ToolChatMessage[]] | null = null;
  let prevAnchor: { readonly message: NonToolChatMessage; readonly date: Date | null } | null =
    null;

  const flushPendingTools = () => {
    if (!pendingTools) {
      return;
    }
    const cluster = buildToolCluster(pendingTools);
    dividerTracker.maybeEmit(items, parseValidTimestamp(cluster.createdAt));
    items.push(cluster);
    pendingTools = null;
    prevAnchor = null;
  };

  for (const message of messages) {
    switch (message.kind) {
      case "tool":
        if (pendingTools === null) {
          pendingTools = [message];
        } else {
          pendingTools.push(message);
        }
        break;
      case "user":
      case "assistant":
      case "handoff":
      case "relay_sync":
      case "system": {
        flushPendingTools();
        const parsedDate = parseValidTimestamp(message.createdAt);
        const emittedDivider = dividerTracker.maybeEmit(items, parsedDate);
        const grouped =
          !emittedDivider &&
          prevAnchor !== null &&
          isSameBotMessageGroup(prevAnchor.message, message) &&
          isWithinGroupingWindow(prevAnchor.date, parsedDate);

        items.push({
          kind: "message",
          id: message.id,
          message,
          grouped,
          clockLabel: parsedDate ? formatClock(parsedDate) : null,
        });
        prevAnchor = { message, date: parsedDate };
        break;
      }
      default: {
        const _exhaustive: never = message;
        void _exhaustive;
      }
    }
  }

  flushPendingTools();
  return items;
}

/** Transforms group log entries into timeline items with date dividers, inline approvals, and 5-minute turn grouping. */
export function buildGroupTimelineItems(
  entries: readonly GroupLogEntry[],
  inlineApprovalsById: ReadonlyMap<string, GroupApprovalItem>,
  now?: Date,
): GroupTimelineItem[] {
  const referenceNow = resolveReferenceNow(now);
  const dividerTracker = createDateDividerTracker(referenceNow);
  const items: GroupTimelineItem[] = [];

  let prevAnchor: { readonly entry: GroupLogEntry; readonly date: Date | null } | null =
    null;

  for (const entry of entries) {
    const parsedDate = parseValidTimestamp(entry.createdAt);
    const emittedDivider = dividerTracker.maybeEmit(items, parsedDate);
    const grouped =
      !emittedDivider &&
      prevAnchor !== null &&
      isSameGroupEntryGroup(prevAnchor.entry, entry) &&
      isWithinGroupingWindow(prevAnchor.date, parsedDate);

    items.push({
      kind: "entry",
      id: entry.id,
      entry,
      inlineApproval: resolveInlineApproval(entry, inlineApprovalsById),
      grouped,
      clockLabel: parsedDate ? formatClock(parsedDate) : null,
    });
    prevAnchor = { entry, date: parsedDate };
  }

  return items;
}

/** Returns the trailing `visibleCount` items from a timeline alongside the count of hidden earlier items. */
export function sliceTimelineWindow<T>(
  items: readonly T[],
  visibleCount: number,
): { readonly visibleItems: readonly T[]; readonly hiddenCount: number } {
  const normalizedCount = Number.isFinite(visibleCount)
    ? Math.max(0, Math.floor(visibleCount))
    : 0;
  const start = Math.max(0, items.length - normalizedCount);
  return {
    visibleItems: items.slice(start),
    hiddenCount: start,
  };
}

/** Clears `grouped` on the first visible timeline item so sliced heads keep their avatar, sender, and clock header. */
export function ungroupLeadingTimelineItem(
  items: readonly BotTimelineItem[],
): readonly BotTimelineItem[];
export function ungroupLeadingTimelineItem(
  items: readonly GroupTimelineItem[],
): readonly GroupTimelineItem[];
export function ungroupLeadingTimelineItem(
  items: readonly (BotTimelineItem | GroupTimelineItem)[],
): readonly (BotTimelineItem | GroupTimelineItem)[] {
  const first = items[0];
  if (!first) {
    return items;
  }
  switch (first.kind) {
    case "message":
    case "entry":
      if (!first.grouped) {
        return items;
      }
      return [{ ...first, grouped: false }, ...items.slice(1)];
    case "date_divider":
    case "tool_cluster":
      return items;
    default: {
      const _exhaustive: never = first;
      return _exhaustive;
    }
  }
}

/** Collects unresolved inline group approvals clipped outside `visibleItems` and not already in `trailingApprovals`. */
export function collectUnrenderedGroupApprovals(
  visibleItems: readonly GroupTimelineItem[],
  inlineApprovalsById: ReadonlyMap<string, GroupApprovalItem>,
  trailingApprovals: readonly GroupApprovalItem[],
): GroupApprovalItem[] {
  if (inlineApprovalsById.size === 0) {
    return [];
  }
  const renderedApprovalIds = new Set<string>();
  for (const item of visibleItems) {
    if (
      item.kind === "entry" &&
      item.entry.kind === "approval_request" &&
      !item.entry.resolved &&
      item.inlineApproval !== undefined
    ) {
      renderedApprovalIds.add(item.entry.approvalId);
    }
  }
  const trailingIds = new Set(trailingApprovals.map((approval) => approval.approvalId));
  const unrendered: GroupApprovalItem[] = [];
  for (const approval of inlineApprovalsById.values()) {
    if (
      !renderedApprovalIds.has(approval.approvalId) &&
      !trailingIds.has(approval.approvalId)
    ) {
      unrendered.push(approval);
    }
  }
  return unrendered;
}
