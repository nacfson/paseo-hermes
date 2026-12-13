import { defineSubscription, type PluginSubscriptionContract } from "@getpaseo/plugin";
import { z } from "zod";
import { RelaySnapshotSchema, SUB_RELAY_STATE } from "../../shared/contracts.js";
import type { RelaySnapshot } from "../../shared/types.js";

export type RelayHostStatus = "connecting" | "live" | "closed" | "error";

export interface RelayHostSnapshotState {
  readonly snapshot: RelaySnapshot | null;
  readonly status: RelayHostStatus;
  readonly error: string | null;
  readonly isRefreshing: boolean;
  readonly leaderId: string | null;
}

export type RelayStateSubscriptionContract = PluginSubscriptionContract<
  z.ZodType<Record<string, never>>,
  typeof RelaySnapshotSchema
>;

interface HostEntry {
  readonly consumers: Map<string, () => void>;
  inFlightRefresh: Promise<RelaySnapshot | null> | null;
  rpcError: string | null;
  subError: string | null;
  disposed: boolean;
  state: RelayHostSnapshotState;
}

const EMPTY_HOST_STATE: RelayHostSnapshotState = {
  snapshot: null,
  status: "connecting",
  error: null,
  isRefreshing: false,
  leaderId: null,
};

const IDLE_INPUT_SCHEMA: z.ZodType<Record<string, never>> = z
  .object({})
  .refine(() => false, { message: "Inactive relay subscription slot" });

/** Builds a subscription contract matching `SUB_RELAY_STATE` types whose input fails validation locally. */
export function createIdleRelayContract(): RelayStateSubscriptionContract {
  return defineSubscription({
    name: SUB_RELAY_STATE.name,
    input: IDLE_INPUT_SCHEMA,
    event: SUB_RELAY_STATE.event,
  });
}

/** Normalizes an optional Paseo host ID to a non-empty registry key. */
export function normalizeRelayHostKey(hostId?: string): string {
  const trimmed = hostId?.trim();
  return trimmed ? trimmed : "default";
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function notifyEntry(entry: HostEntry): void {
  for (const listener of [...entry.consumers.values()]) {
    listener();
  }
}

export interface RelaySnapshotRegistry {
  getState(hostId?: string): RelayHostSnapshotState;
  getSubscriberCount(hostId?: string): number;
  acquire(
    hostId: string | undefined,
    consumerId: string,
    listener: () => void,
  ): () => void;
  receiveSnapshot(
    hostId: string | undefined,
    consumerId: string,
    snapshot: RelaySnapshot,
  ): void;
  setSubscriptionState(
    hostId: string | undefined,
    consumerId: string,
    status: RelayHostStatus,
    subError: string | null,
  ): void;
  refresh(
    hostId: string | undefined,
    fetchSnapshot: () => Promise<RelaySnapshot>,
  ): Promise<RelaySnapshot | null>;
}

/** Creates a host-keyed, ref-counted store that elects one `SUB_RELAY_STATE` leader per host. */
export function createRelaySnapshotRegistry(): RelaySnapshotRegistry {
  const hosts = new Map<string, HostEntry>();

  function getEntry(hostId?: string): HostEntry | undefined {
    return hosts.get(normalizeRelayHostKey(hostId));
  }

  return {
    getState(hostId?: string): RelayHostSnapshotState {
      return getEntry(hostId)?.state ?? EMPTY_HOST_STATE;
    },

    getSubscriberCount(hostId?: string): number {
      return getEntry(hostId)?.consumers.size ?? 0;
    },

    acquire(
      hostId: string | undefined,
      consumerId: string,
      listener: () => void,
    ): () => void {
      const key = normalizeRelayHostKey(hostId);
      let entry = hosts.get(key);
      if (!entry) {
        entry = {
          consumers: new Map(),
          inFlightRefresh: null,
          rpcError: null,
          subError: null,
          disposed: false,
          state: { ...EMPTY_HOST_STATE },
        };
        hosts.set(key, entry);
      }

      entry.consumers.set(consumerId, listener);
      if (entry.state.leaderId === null) {
        entry.state = {
          ...entry.state,
          leaderId: consumerId,
        };
        notifyEntry(entry);
      }

      let released = false;
      return () => {
        if (released || !entry) {
          return;
        }
        released = true;
        entry.consumers.delete(consumerId);

        if (entry.consumers.size === 0) {
          entry.disposed = true;
          if (hosts.get(key) === entry) {
            hosts.delete(key);
          }
          return;
        }

        if (entry.state.leaderId === consumerId) {
          const nextLeader = entry.consumers.keys().next().value ?? null;
          entry.state = {
            ...entry.state,
            leaderId: nextLeader,
          };
          notifyEntry(entry);
        }
      };
    },

    receiveSnapshot(
      hostId: string | undefined,
      consumerId: string,
      snapshot: RelaySnapshot,
    ): void {
      const entry = getEntry(hostId);
      if (!entry || entry.disposed || entry.state.leaderId !== consumerId) {
        return;
      }
      entry.rpcError = null;
      entry.subError = null;
      entry.state = {
        ...entry.state,
        snapshot,
        status: "live",
        error: null,
      };
      notifyEntry(entry);
    },

    setSubscriptionState(
      hostId: string | undefined,
      consumerId: string,
      status: RelayHostStatus,
      subError: string | null,
    ): void {
      const entry = getEntry(hostId);
      if (!entry || entry.disposed || entry.state.leaderId !== consumerId) {
        return;
      }
      entry.subError = subError;
      const nextError = entry.rpcError ?? entry.subError;
      if (entry.state.status === status && entry.state.error === nextError) {
        return;
      }
      entry.state = {
        ...entry.state,
        status,
        error: nextError,
      };
      notifyEntry(entry);
    },

    refresh(
      hostId: string | undefined,
      fetchSnapshot: () => Promise<RelaySnapshot>,
    ): Promise<RelaySnapshot | null> {
      const key = normalizeRelayHostKey(hostId);
      const entry = hosts.get(key);
      if (!entry || entry.disposed) {
        return fetchSnapshot().catch(() => null);
      }
      if (entry.inFlightRefresh) {
        return entry.inFlightRefresh;
      }

      entry.state = {
        ...entry.state,
        isRefreshing: true,
      };
      notifyEntry(entry);

      const pending = fetchSnapshot()
        .then((next) => {
          if (entry.disposed || hosts.get(key) !== entry) {
            return null;
          }
          entry.rpcError = null;
          entry.state = {
            ...entry.state,
            snapshot: next,
            error: entry.subError,
          };
          return next;
        })
        .catch((error) => {
          if (!entry.disposed && hosts.get(key) === entry) {
            entry.rpcError = toErrorMessage(error);
            entry.state = {
              ...entry.state,
              error: entry.rpcError ?? entry.subError,
            };
          }
          return null;
        })
        .finally(() => {
          entry.inFlightRefresh = null;
          if (!entry.disposed && hosts.get(key) === entry) {
            entry.state = {
              ...entry.state,
              isRefreshing: false,
            };
            notifyEntry(entry);
          }
        });

      entry.inFlightRefresh = pending;
      return pending;
    },
  };
}
