import {
  type PluginSubscriptionState,
  useRpc,
  useSubscription,
} from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  RPC_GET_SNAPSHOT,
  RPC_GROUP_CONTROL,
  RPC_SEND_BOT_MESSAGE,
  RPC_SEND_GROUP_MESSAGE,
  SUB_BOT_SESSION,
  SUB_GROUP_ROOM,
  SUB_RELAY_STATE,
} from "../../shared/contracts.js";
import type {
  ChatMessage,
  GroupLogEntry,
  GroupRoomSummary,
  GroupStreamEvent,
  RelaySnapshot,
  SessionStreamEvent,
} from "../../shared/types.js";
import {
  type BotSessionStreamState,
  type GroupApprovalItem,
  type GroupEscalationItem,
  type GroupRoomStreamState,
  type HermesPromptItem,
  createInitialBotSessionState,
  createInitialGroupRoomState,
  reduceBotSessionStream,
  reduceGroupRoomStream,
} from "../models/relay-view-models.js";

export type RelaySubscriptionStatus = PluginSubscriptionState["status"] | "idle";

export interface RelaySnapshotState {
  readonly snapshot: RelaySnapshot | null;
  readonly status: PluginSubscriptionState["status"];
  readonly error: string | null;
  readonly isLoading: boolean;
  readonly isRefreshing: boolean;
  readonly refresh: () => Promise<RelaySnapshot | null>;
}

export interface BotSessionStreamHookState {
  readonly profile: string;
  readonly sessionId: string | null;
  readonly requestedSessionId: string | null;
  readonly revision: number;
  readonly isRunning: boolean;
  readonly messages: readonly ChatMessage[];
  readonly pendingPrompts: readonly HermesPromptItem[];
  readonly hasLoaded: boolean;
  readonly status: RelaySubscriptionStatus;
  readonly error: string | null;
  readonly sendMessage: (
    text: string,
    submissionId?: string,
  ) => Promise<{ ok: true; submissionId: string }>;
}

export interface GroupRoomStreamHookState {
  readonly roomId: string;
  readonly room: GroupRoomSummary | null;
  readonly entries: readonly GroupLogEntry[];
  readonly approvals: readonly GroupApprovalItem[];
  readonly escalation: GroupEscalationItem | null;
  readonly hasLoaded: boolean;
  readonly status: RelaySubscriptionStatus;
  readonly error: string | null;
  readonly sendMessage: (
    text: string,
    eventId?: string,
  ) => Promise<{ ok: true; eventId: string }>;
  readonly stop: (cancelId?: string) => Promise<{ ok: true }>;
  readonly continueDiscussion: (
    discussionEventId?: string,
  ) => Promise<{ ok: true }>;
}

type BotSessionAction =
  | {
      readonly type: "reset";
      readonly profile: string;
      readonly sessionId: string | null;
    }
  | {
      readonly type: "event";
      readonly event: SessionStreamEvent;
    };

type GroupRoomAction =
  | {
      readonly type: "reset";
      readonly roomId: string;
    }
  | {
      readonly type: "event";
      readonly event: GroupStreamEvent;
    };

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function botSessionReducer(
  state: BotSessionStreamState,
  action: BotSessionAction,
): BotSessionStreamState {
  switch (action.type) {
    case "reset":
      return createInitialBotSessionState(action.profile, action.sessionId);
    case "event":
      return reduceBotSessionStream(state, action.event);
    default: {
      const _exhaustive: never = action;
      void _exhaustive;
      return state;
    }
  }
}

function groupRoomReducer(
  state: GroupRoomStreamState,
  action: GroupRoomAction,
): GroupRoomStreamState {
  switch (action.type) {
    case "reset":
      return createInitialGroupRoomState(action.roomId);
    case "event":
      return reduceGroupRoomStream(state, action.event);
    default: {
      const _exhaustive: never = action;
      void _exhaustive;
      return state;
    }
  }
}

/** Subscribes to the live `relay.state` snapshot and provides an on-demand `relay.get_snapshot` refresh helper. */
export function useRelaySnapshot(): RelaySnapshotState {
  const [snapshot, setSnapshot] = useState<RelaySnapshot | null>(null);
  const [rpcError, setRpcError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const mountedRef = useRef(true);
  const emptyInput = useMemo(() => ({}), []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleSnapshot = useCallback((next: RelaySnapshot) => {
    setSnapshot(next);
    setRpcError(null);
  }, []);

  const subState = useSubscription(SUB_RELAY_STATE, emptyInput, handleSnapshot);
  const invokeGetSnapshot = useRpc(RPC_GET_SNAPSHOT);

  const refresh = useCallback(async (): Promise<RelaySnapshot | null> => {
    setIsRefreshing(true);
    try {
      const next = await invokeGetSnapshot({});
      if (!mountedRef.current) {
        return null;
      }
      setSnapshot(next);
      setRpcError(null);
      return next;
    } catch (error) {
      if (mountedRef.current) {
        setRpcError(toErrorMessage(error));
      }
      return null;
    } finally {
      if (mountedRef.current) {
        setIsRefreshing(false);
      }
    }
  }, [invokeGetSnapshot]);

  const error =
    rpcError ?? (subState.status === "error" ? subState.error.message : null);

  return {
    snapshot,
    status: subState.status,
    error,
    isLoading: snapshot === null && subState.status === "connecting",
    isRefreshing,
    refresh,
  };
}

/** Subscribes to live chat stream events for `(profile, sessionId)` and exposes `sendMessage`. */
export function useBotSessionStream(
  profile: string,
  sessionId: string | null,
): BotSessionStreamHookState {
  const trimmedProfile = profile.trim();
  const trimmedSessionId = sessionId ? sessionId.trim() : "";
  const enabled = trimmedProfile.length > 0 && trimmedSessionId.length > 0;
  const requestedSessionId = enabled ? trimmedSessionId : null;

  const [state, dispatch] = useReducer(
    botSessionReducer,
    { profile: trimmedProfile, sessionId: requestedSessionId },
    (init) => createInitialBotSessionState(init.profile, init.sessionId),
  );

  useEffect(() => {
    dispatch({
      type: "reset",
      profile: trimmedProfile,
      sessionId: requestedSessionId,
    });
  }, [trimmedProfile, requestedSessionId]);

  const activeState =
    state.profile === trimmedProfile &&
    state.requestedSessionId === requestedSessionId
      ? state
      : createInitialBotSessionState(trimmedProfile, requestedSessionId);

  // Passing empty strings stops locally at Zod min(1) inside subscribePluginRpc without subscribing on the host.
  const subInput = useMemo(
    () =>
      enabled
        ? { profile: trimmedProfile, sessionId: trimmedSessionId }
        : { profile: "", sessionId: "" },
    [enabled, trimmedProfile, trimmedSessionId],
  );

  const handleEvent = useCallback(
    (event: SessionStreamEvent) => {
      if (!enabled) {
        return;
      }
      dispatch({ type: "event", event });
    },
    [enabled],
  );

  const subState = useSubscription(SUB_BOT_SESSION, subInput, handleEvent);
  const invokeSendMessage = useRpc(RPC_SEND_BOT_MESSAGE);

  const activeSessionId = activeState.resolvedSessionId ?? requestedSessionId;

  const sendMessage = useCallback(
    async (text: string, submissionId?: string) => {
      const cleanText = text.trim();
      if (!enabled || !activeSessionId) {
        throw new Error("No active Hermes session is selected.");
      }
      if (!cleanText) {
        throw new Error("Message cannot be empty.");
      }
      return invokeSendMessage({
        profile: trimmedProfile,
        sessionId: activeSessionId,
        text: cleanText,
        ...(submissionId ? { submissionId } : {}),
      });
    },
    [activeSessionId, enabled, invokeSendMessage, trimmedProfile],
  );

  const status: RelaySubscriptionStatus = enabled ? subState.status : "idle";
  const error = enabled
    ? (activeState.streamError ??
      (subState.status === "error" ? subState.error.message : null))
    : null;

  return {
    profile: trimmedProfile,
    sessionId: activeSessionId,
    requestedSessionId,
    revision: activeState.revision,
    isRunning: activeState.isRunning,
    messages: activeState.messages,
    pendingPrompts: activeState.pendingPrompts,
    hasLoaded: activeState.hasLoaded,
    status,
    error,
    sendMessage,
  };
}

/** Subscribes to live group room logs, approvals, and `@user` escalations, with room controls. */
export function useGroupRoomStream(roomId: string): GroupRoomStreamHookState {
  const trimmedRoomId = roomId.trim();
  const enabled = trimmedRoomId.length > 0;

  const [state, dispatch] = useReducer(
    groupRoomReducer,
    trimmedRoomId,
    createInitialGroupRoomState,
  );

  useEffect(() => {
    dispatch({ type: "reset", roomId: trimmedRoomId });
  }, [trimmedRoomId]);

  const activeState =
    state.roomId === trimmedRoomId
      ? state
      : createInitialGroupRoomState(trimmedRoomId);

  const subInput = useMemo(
    () => (enabled ? { roomId: trimmedRoomId } : { roomId: "" }),
    [enabled, trimmedRoomId],
  );

  const handleEvent = useCallback(
    (event: GroupStreamEvent) => {
      if (!enabled) {
        return;
      }
      dispatch({ type: "event", event });
    },
    [enabled],
  );

  const subState = useSubscription(SUB_GROUP_ROOM, subInput, handleEvent);
  const invokeSendGroupMessage = useRpc(RPC_SEND_GROUP_MESSAGE);
  const invokeGroupControl = useRpc(RPC_GROUP_CONTROL);

  const sendMessage = useCallback(
    async (text: string, eventId?: string) => {
      const cleanText = text.trim();
      if (!enabled) {
        throw new Error("No group room is selected.");
      }
      if (!cleanText) {
        throw new Error("Message cannot be empty.");
      }
      return invokeSendGroupMessage({
        roomId: trimmedRoomId,
        text: cleanText,
        ...(eventId ? { eventId } : {}),
      });
    },
    [enabled, invokeSendGroupMessage, trimmedRoomId],
  );

  const stop = useCallback(
    async (cancelId?: string) => {
      if (!enabled) {
        throw new Error("No group room is selected.");
      }
      return invokeGroupControl({
        action: "stop",
        roomId: trimmedRoomId,
        ...(cancelId ? { cancelId } : {}),
      });
    },
    [enabled, invokeGroupControl, trimmedRoomId],
  );

  const continueDiscussion = useCallback(
    async (discussionEventId?: string) => {
      if (!enabled) {
        throw new Error("No group room is selected.");
      }
      return invokeGroupControl({
        action: "continue",
        roomId: trimmedRoomId,
        ...(discussionEventId ? { discussionEventId } : {}),
      });
    },
    [enabled, invokeGroupControl, trimmedRoomId],
  );

  const status: RelaySubscriptionStatus = enabled ? subState.status : "idle";
  const error = enabled
    ? (activeState.streamError ??
      (subState.status === "error" ? subState.error.message : null))
    : null;

  return {
    roomId: trimmedRoomId,
    room: activeState.room,
    entries: activeState.entries,
    approvals: activeState.approvals,
    escalation: activeState.escalation,
    hasLoaded: activeState.hasLoaded,
    status,
    error,
    sendMessage,
    stop,
    continueDiscussion,
  };
}

export {
  createInitialBotSessionState,
  createInitialGroupRoomState,
  reduceBotSessionStream,
  reduceGroupRoomStream,
};
