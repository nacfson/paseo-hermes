import { defineSubscription } from "@getpaseo/plugin";
import {
  type PluginSubscriptionState,
  useRpc,
  useSubscription,
} from "@getpaseo/plugin/client";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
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
  ConnectionStatus,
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
  getStreamAutoRetryKey,
  reduceBotSessionStream,
  reduceGroupRoomStream,
} from "../models/relay-view-models.js";
import {
  createIdleRelayContract,
  createRelaySnapshotRegistry,
  normalizeRelayHostKey,
  type RelayStateSubscriptionContract,
} from "../models/relay-snapshot-store.js";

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
  readonly retry: () => void;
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
  readonly retry: () => void;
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
      readonly type: "clear_error";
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
      readonly type: "clear_error";
    }
  | {
      readonly type: "event";
      readonly event: GroupStreamEvent;
    };

function botSessionReducer(
  state: BotSessionStreamState,
  action: BotSessionAction,
): BotSessionStreamState {
  switch (action.type) {
    case "reset":
      return createInitialBotSessionState(action.profile, action.sessionId);
    case "clear_error":
      return state.streamError === null ? state : { ...state, streamError: null };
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
    case "clear_error":
      return state.streamError === null ? state : { ...state, streamError: null };
    case "event":
      return reduceGroupRoomStream(state, action.event);
    default: {
      const _exhaustive: never = action;
      void _exhaustive;
      return state;
    }
  }
}

const relaySnapshotRegistry = createRelaySnapshotRegistry();
const IDLE_RELAY_CONTRACT = createIdleRelayContract();
const EMPTY_RELAY_INPUT: Record<string, never> = {};

let nextRelayConsumerSeq = 0;

function nextRelayConsumerId(): string {
  nextRelayConsumerSeq += 1;
  return `relay-consumer-${nextRelayConsumerSeq}`;
}

/** Subscribes to the coalesced `relay.state` snapshot per host and exposes `relay.get_snapshot` refresh. */
export function useRelaySnapshot(hostId?: string): RelaySnapshotState {
  const hostKey = normalizeRelayHostKey(hostId);
  const [consumerId] = useState(nextRelayConsumerId);
  const wasLeaderRef = useRef(false);

  const subscribeToStore = useCallback(
    (onStoreChange: () => void) =>
      relaySnapshotRegistry.acquire(hostKey, consumerId, onStoreChange),
    [hostKey, consumerId],
  );
  const readStoreState = useCallback(
    () => relaySnapshotRegistry.getState(hostKey),
    [hostKey],
  );

  const storeState = useSyncExternalStore(
    subscribeToStore,
    readStoreState,
    readStoreState,
  );
  const isLeader = storeState.leaderId === consumerId;

  const activeContract: RelayStateSubscriptionContract = isLeader
    ? SUB_RELAY_STATE
    : IDLE_RELAY_CONTRACT;

  const handleSnapshot = useCallback(
    (next: RelaySnapshot) => {
      relaySnapshotRegistry.receiveSnapshot(hostKey, consumerId, next);
    },
    [hostKey, consumerId],
  );

  const subState = useSubscription(
    activeContract,
    EMPTY_RELAY_INPUT,
    handleSnapshot,
  );
  const invokeGetSnapshot = useRpc(RPC_GET_SNAPSHOT);

  useEffect(() => {
    wasLeaderRef.current = false;
  }, [hostKey]);

  useEffect(() => {
    if (!isLeader) {
      wasLeaderRef.current = false;
      return;
    }
    if (!wasLeaderRef.current) {
      wasLeaderRef.current = true;
      if (relaySnapshotRegistry.getState(hostKey).status !== "live") {
        relaySnapshotRegistry.setSubscriptionState(
          hostKey,
          consumerId,
          "connecting",
          null,
        );
      }
      return;
    }
    relaySnapshotRegistry.setSubscriptionState(
      hostKey,
      consumerId,
      subState.status,
      subState.status === "error" ? subState.error.message : null,
    );
  }, [isLeader, hostKey, consumerId, subState]);

  const refresh = useCallback(
    (): Promise<RelaySnapshot | null> =>
      relaySnapshotRegistry.refresh(hostKey, () => invokeGetSnapshot({})),
    [hostKey, invokeGetSnapshot],
  );

  return {
    snapshot: storeState.snapshot,
    status: storeState.status,
    error: storeState.error,
    isLoading: storeState.snapshot === null && storeState.status === "connecting",
    isRefreshing: storeState.isRefreshing,
    refresh,
  };
}

/** Subscribes to live chat stream events for `(profile, sessionId)` and exposes `sendMessage` and `retry`. */
export function useBotSessionStream(
  profile: string,
  sessionId: string | null,
  connectionStatus?: ConnectionStatus,
): BotSessionStreamHookState {
  const trimmedProfile = profile.trim();
  const trimmedSessionId = sessionId ? sessionId.trim() : "";
  const enabled = trimmedProfile.length > 0 && trimmedSessionId.length > 0;
  const requestedSessionId = enabled ? trimmedSessionId : null;
  const targetKey = `${trimmedProfile}\0${requestedSessionId ?? ""}`;
  const [retryNonce, setRetryNonce] = useState(0);
  const lastAutoRetryKeyRef = useRef<string | null>(null);

  const [state, dispatch] = useReducer(
    botSessionReducer,
    { profile: trimmedProfile, sessionId: requestedSessionId },
    (init) => createInitialBotSessionState(init.profile, init.sessionId),
  );

  useEffect(() => {
    lastAutoRetryKeyRef.current = null;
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

  const subscriptionContract = useMemo(
    () =>
      retryNonce === 0
        ? SUB_BOT_SESSION
        : defineSubscription({
            name: SUB_BOT_SESSION.name,
            input: SUB_BOT_SESSION.input,
            event: SUB_BOT_SESSION.event,
          }),
    [retryNonce],
  );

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

  const subState = useSubscription(subscriptionContract, subInput, handleEvent);
  const invokeSendMessage = useRpc(RPC_SEND_BOT_MESSAGE);

  const retry = useCallback(() => {
    if (!enabled) {
      return;
    }
    dispatch({ type: "clear_error" });
    setRetryNonce((current) => current + 1);
  }, [enabled]);

  const status: RelaySubscriptionStatus = enabled ? subState.status : "idle";

  useEffect(() => {
    const nextKey = getStreamAutoRetryKey({
      enabled,
      targetKey,
      streamStatus: status,
      connectionStatus,
      lastAutoRetryKey: lastAutoRetryKeyRef.current,
    });
    if (nextKey !== null) {
      lastAutoRetryKeyRef.current = nextKey;
      retry();
    }
  }, [enabled, targetKey, status, connectionStatus, retry]);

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
    retry,
    sendMessage,
  };
}

/** Subscribes to live group room logs, approvals, and `@user` escalations, with room controls and `retry`. */
export function useGroupRoomStream(
  roomId: string,
  connectionStatus?: ConnectionStatus,
): GroupRoomStreamHookState {
  const trimmedRoomId = roomId.trim();
  const enabled = trimmedRoomId.length > 0;
  const [retryNonce, setRetryNonce] = useState(0);
  const lastAutoRetryKeyRef = useRef<string | null>(null);

  const [state, dispatch] = useReducer(
    groupRoomReducer,
    trimmedRoomId,
    createInitialGroupRoomState,
  );

  useEffect(() => {
    lastAutoRetryKeyRef.current = null;
    dispatch({ type: "reset", roomId: trimmedRoomId });
  }, [trimmedRoomId]);

  const activeState =
    state.roomId === trimmedRoomId
      ? state
      : createInitialGroupRoomState(trimmedRoomId);

  const subscriptionContract = useMemo(
    () =>
      retryNonce === 0
        ? SUB_GROUP_ROOM
        : defineSubscription({
            name: SUB_GROUP_ROOM.name,
            input: SUB_GROUP_ROOM.input,
            event: SUB_GROUP_ROOM.event,
          }),
    [retryNonce],
  );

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

  const subState = useSubscription(subscriptionContract, subInput, handleEvent);
  const invokeSendGroupMessage = useRpc(RPC_SEND_GROUP_MESSAGE);
  const invokeGroupControl = useRpc(RPC_GROUP_CONTROL);

  const retry = useCallback(() => {
    if (!enabled) {
      return;
    }
    dispatch({ type: "clear_error" });
    setRetryNonce((current) => current + 1);
  }, [enabled]);

  const status: RelaySubscriptionStatus = enabled ? subState.status : "idle";

  useEffect(() => {
    const nextKey = getStreamAutoRetryKey({
      enabled,
      targetKey: trimmedRoomId,
      streamStatus: status,
      connectionStatus,
      lastAutoRetryKey: lastAutoRetryKeyRef.current,
    });
    if (nextKey !== null) {
      lastAutoRetryKeyRef.current = nextKey;
      retry();
    }
  }, [enabled, trimmedRoomId, status, connectionStatus, retry]);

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
    retry,
    sendMessage,
    stop,
    continueDiscussion,
  };
}

export {
  createIdleRelayContract,
  createInitialBotSessionState,
  createInitialGroupRoomState,
  createRelaySnapshotRegistry,
  getStreamAutoRetryKey,
  normalizeRelayHostKey,
  reduceBotSessionStream,
  reduceGroupRoomStream,
};
