import type { z } from "zod";
import type {
  BotEntrySchema,
  BotSessionSummarySchema,
  ChatMessageSchema,
  ConnectionStatusSchema,
  GroupLogEntrySchema,
  GroupRoomSummarySchema,
  GroupStreamEventSchema,
  NeedsYouItemSchema,
  PluginSettingsSchema,
  RelaySnapshotSchema,
  SessionStreamEventSchema,
  WorkerLinkSchema,
} from "./contracts.js";

export type ConnectionStatus = z.infer<typeof ConnectionStatusSchema>;
export type BotSessionSummary = z.infer<typeof BotSessionSummarySchema>;
export type BotEntry = z.infer<typeof BotEntrySchema>;
export type GroupRoomSummary = z.infer<typeof GroupRoomSummarySchema>;
export type GroupLogEntry = z.infer<typeof GroupLogEntrySchema>;
export type ChatMessage = z.infer<typeof ChatMessageSchema>;
export type WorkerLink = z.infer<typeof WorkerLinkSchema>;
export type NeedsYouItem = z.infer<typeof NeedsYouItemSchema>;
export type RelaySnapshot = z.infer<typeof RelaySnapshotSchema>;
export type SessionStreamEvent = z.infer<typeof SessionStreamEventSchema>;
export type GroupStreamEvent = z.infer<typeof GroupStreamEventSchema>;
export type PluginSettingsValues = z.infer<typeof PluginSettingsSchema>;
