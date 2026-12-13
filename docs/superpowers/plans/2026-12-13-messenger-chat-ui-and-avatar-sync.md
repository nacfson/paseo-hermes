# Messenger Chat UI, Chat Sessions Sidebar, and Bot Profile Avatar Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transform `paseo-hermes` into a real Perplexity Teammate-style messenger with synced Hermes bot profile avatars, a collapsible in-screen Chat Sessions sidebar, a collapsible Paseo sidebar section, 80-item windowed chat timelines with collapsible tool steps, and inline Paseo worker approvals.

**Architecture:** Extend shared Zod contracts with optional bot/session/group metadata and `avatarDataUrl`; fetch and 5-minute-cache bot avatars on the server via Hermes's native `profiles.get_asset` RPC while excluding noisy `cron` rows in `/api/sessions` and capturing group previews from `groups.log`; build pure client view-models for timeline grouping/windowing and persisted UI panel preferences (`useSyncExternalStore`); and assemble pure React Native messenger components (`BotAvatar`, `SessionsSidebarRail`, `ChatTimeline`, `MessengerShell`) across `SidebarRows`, `WorkspaceBadge`, `BotChatScreen`, and `GroupChatScreen`.

**Tech Stack:** TypeScript (strict ESM + JSX), Zod v4, React 19, React Native (`View`, `Text`, `Pressable`, `Image`, `StyleSheet`, `Platform`), `@getpaseo/plugin` (`>=0.20.3`), Vitest 3.

**Spec:** `docs/superpowers/specs/2026-12-13-messenger-chat-ui-and-avatar-sync-design.md`

## Global Constraints

- Paseo plugin version floor stays `requirements.paseo: ">=0.20.3"` with zero edits to Paseo core or Hermes core.
- Client code under `client/` and `index.client.tsx` must use only React Native primitives and `@getpaseo/plugin/client/ui` exports; zero HTML elements, DOM globals, `localStorage`, `className`, or `onClick` (verified by the Paseo client `rg` audit).
- Every color in client UI comes from `theme.colors`; right-aligned user bubbles render selectable `<Text style={{ color: theme.colors.accentForeground }}>` on `theme.colors.accent`, while bot replies render `<Markdown>` on `theme.colors.surface1`.
- Avatar data URLs are strictly MIME-allowlisted (`image/png`, `image/jpeg`, `image/jpg`, `image/webp`, `image/gif`; reject `image/svg+xml` and non-images) and capped at `262_144` characters server-side.
- All RPC and subscription names stay lowercase `snake_case`; single-use Hermes tickets stay strictly server-side and scrubbed from errors/logs.
- Follow `typescript-best-practices`: discriminated unions with exhaustive `const _exhaustive: never` checks, Zod schemas at boundaries, no `as` casts on unvalidated external input.

## Review Focus

1. **Cron-heavy session history starving canonical `Bot Chat`:** Even with `exclude_sources=cron`, a bot with 30+ recent oneshot sessions can push `Bot Chat` past the first page, and oneshot rows often have `title: null`. Server must preserve canonical `Bot Chat` (with `preview`/`lastActiveAt` from `profiles.list`) and UI must fall back from empty `title` to truncated `preview` before raw `sessionId` (tested in Task 2 and Task 4).
2. **Oversized, SVG, or transiently failing bot avatars:** An SVG/HTML payload, >256 KB image, or single-bot `profiles.get_asset` RPC failure must never fail roster refresh or poison the 5-minute cache; transient errors retry after 60 seconds and client falls back to letter initials (tested in Task 1, Task 2, and Task 5).
3. **Epoch/invalid timestamps and live streaming in 800+ message threads:** Missing/epoch (`1970-01-01T00:00:00.000Z`) timestamps must not emit bogus date dividers or clocks, and 80-item tail windowing must keep live streaming messages visible while deterministically revealing earlier items on demand (tested in Task 3).
4. **Sidebar avatar icon remount flicker on 30-second snapshot updates:** `getBotIconComponent` and `getGroupIconComponent` must return referentially stable component functions for identical visual inputs with bounded cache eviction so Paseo `SidebarRow` does not flash `<Image>` every 30 seconds (tested in Task 5).
5. **Compact viewport drawer collisions and closed-by-default Workers drawer hiding approvals:** On compact screens, `"chat"`, `"sessions"`, and `"workers"` must be mutually exclusive and selecting a session returns to `"chat"`; on wide screens with Workers closed by default, Paseo worker permissions/questions/plans for the active bot or room members must surface inline inside the chat stream (tested in Task 4 and Task 6).

## File Structure

- Modify: `shared/contracts.ts` — add optional `preview`/`messageCount` on `BotSessionSummarySchema`, `description`/`preview`/`lastActiveAt`/`hasAvatar`/`avatarDataUrl` on `BotEntrySchema`, and `preview` on `GroupRoomSummarySchema`.
- Modify: `server/hermes/protocol.ts` — parse new profile/session metadata fields and add `parseProfileAssetResult`.
- Modify: `server/hermes/client.ts` — add `exclude_sources=cron&min_messages=1&archived=exclude&order=recent&limit=30` to `listSessions` and add `getProfileAsset`.
- Modify: `server/relay/coordinator.ts` — add `setGroupPreview` and merge persisted group previews into `getSnapshot`.
- Modify: `index.server.ts` — add per-client 5-minute avatar cache, canonical `Bot Chat` preservation, and group log preview updates.
- Create: `client/models/chat-timeline.ts` — pure date dividers, consecutive tool-step clustering, 5-minute turn grouping, 80-item tail windowing, and short clock/timestamp formatting.
- Create: `client/models/ui-prefs-store.ts` — `useSyncExternalStore`-backed dual sidebar and Workers drawer preference store plus compact pane resolver.
- Modify: `client/models/screen-view-models.ts` — session display title fallback, session/room filtering, canonical `Bot Chat` backfill metadata, and scope-filtered inline Paseo decisions selector.
- Modify: `client/models/relay-view-models.ts` — carry `avatarDataUrl` and `members` on sidebar view-model items.
- Create: `client/components/BotAvatar.tsx` — `BotAvatar`, `GroupAvatarStack`, and bounded memoized `getBotIconComponent` / `getGroupIconComponent`.
- Modify: `client/components/SidebarRows.tsx` — `Needs You` + collapsible `Hermes Chats` toggle row + synced avatar icons on groups and bots.
- Modify: `client/components/WorkspaceBadge.tsx` — render owning bot's synced avatar icon on `WorkspaceRowBadge`.
- Modify: `client/components/DecisionCards.tsx` — render compact bot avatar in decision card headers.
- Create: `client/components/SessionsSidebarRail.tsx` — collapsible in-screen Chat Sessions (for bots) and Group Rooms + Members (for groups) sidebar with compact synced bot-avatar switcher strip.
- Create: `client/components/ChatTimeline.tsx` — windowed messenger bubbles, date dividers, expandable tool clusters, handoff cards, sync pills, and inline decision cards.
- Create: `client/components/MessengerShell.tsx` — responsive 3-zone layout hosting left sessions rail, center chat, and right Workers drawer.
- Modify: `client/components/ScreenChrome.tsx` — floating rounded pill `ChatComposer` with Enter-to-send, avatar `@mention` chips, circular `ArrowUp` Send button, and clean `SidebarToggleButton` / `WorkersToggleButton`.
- Modify: `client/screens/BotChatScreen.tsx`, `client/screens/GroupChatScreen.tsx`, `client/screens/NeedsYouScreen.tsx`, `client/components/RelayPane.tsx` — wire the full messenger UI, sessions rail, synced avatars, and inline decisions.
- Create tests: `tests/client/chat-timeline.test.ts`, `tests/client/bot-avatar.test.ts`.
- Modify tests: `tests/shared/contracts.test.ts`, `tests/server/hermes/protocol.test.ts`, `tests/server/hermes/client.test.ts`, `tests/server/relay/coordinator.test.ts`, `tests/server/relay/paseo-bridge.test.ts`, `tests/client/relay-view-models.test.ts`, `tests/client/screens-contracts.test.ts`.

---

### Task 1: Shared Schema Extensions and Hermes Protocol Parsers

**Files:**
- Modify: `shared/contracts.ts:11-46`
- Modify: `server/hermes/protocol.ts:39-86,606-745`
- Test: `tests/shared/contracts.test.ts`, `tests/server/hermes/protocol.test.ts`

**Interfaces:**
- Consumes: existing `BotSessionSummarySchema`, `BotEntrySchema`, `GroupRoomSummarySchema` in `shared/contracts.ts`.
- Produces:
  - Extended optional fields on `BotSessionSummarySchema` (`preview?: string | null`, `messageCount?: number`), `BotEntrySchema` (`description?: string | null`, `preview?: string | null`, `lastActiveAt?: string | null`, `hasAvatar?: boolean`, `avatarDataUrl?: string | null`), and `GroupRoomSummarySchema` (`preview?: string | null`).
  - `parseProfileAssetResult(raw: unknown): string | null` exported from `server/hermes/protocol.ts`.
  - Updated `parseProfilesList` and `parseSessionsList` populating the new optional fields.

- [ ] **Step 1: Write failing contract and protocol tests**

Add tests to `tests/shared/contracts.test.ts` verifying `BotSessionSummarySchema`, `BotEntrySchema`, and `GroupRoomSummarySchema` accept both legacy payloads (without the new optional fields) and enriched payloads (`preview`, `messageCount`, `description`, `lastActiveAt`, `hasAvatar`, `avatarDataUrl`).

Add tests to `tests/server/hermes/protocol.test.ts` covering:
- `parseProfilesList` extracting `description`, `hasAvatar`, `preview` (preferring `canonical_session.preview`, falling back to `last_session.preview`), and ISO `lastActiveAt`.
- `parseSessionsList` extracting trimmed `preview` (capped at 160 chars) and `messageCount`.
- `parseProfileAssetResult`:
  - returns valid `data:image/png;base64,...` directly when `found: true`;
  - wraps raw base64 with validated `mime` (`image/webp`, `image/jpeg`, `image/gif`);
  - returns `null` for `found: false`, empty `data`, `image/svg+xml`, `text/html`, invalid MIME, malformed base64 data URL, and payloads exceeding `262_144` chars.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/shared/contracts.test.ts tests/server/hermes/protocol.test.ts`  
Expected: FAIL (`parseProfileAssetResult` missing and new schema fields stripped or absent).

- [ ] **Step 3: Extend schemas in `shared/contracts.ts` and implement parsers in `server/hermes/protocol.ts`**

Update `BotSessionSummarySchema`, `BotEntrySchema`, and `GroupRoomSummarySchema` in `shared/contracts.ts` with the exact optional Zod fields listed in Interfaces.

In `server/hermes/protocol.ts`:
- Add `preview` and `message_count` to `RawProfileSessionSchema` and `RawSessionRowSchema`.
- Add `description`, `has_avatar`, and `ui_meta_revisions` to `RawProfileRowSchema`.
- Populate `description`, `preview` (single-line collapsed, max 160 chars), `lastActiveAt`, and `hasAvatar` in `parseProfilesList`, and `preview` / `messageCount` in `parseSessionsList`.
- Export `MAX_AVATAR_DATA_URL_CHARS = 262_144` and `parseProfileAssetResult(raw: unknown): string | null` validating via Zod + strict MIME allowlist (`image/png`, `image/jpeg`, `image/jpg`, `image/webp`, `image/gif`) + base64 character validation + length cap.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/shared/contracts.test.ts tests/server/hermes/protocol.test.ts && npm run typecheck`  
Expected: PASS and exit 0.

- [ ] **Step 5: Commit**

```bash
git add shared/contracts.ts server/hermes/protocol.ts tests/shared/contracts.test.ts tests/server/hermes/protocol.test.ts
git commit -m "feat(protocol): add bot avatar, preview, and session metadata schemas and parsers"
```

---

### Task 2: Server Avatar Sync Cache, Non-Cron Session Query, and Group Previews

**Files:**
- Modify: `server/hermes/client.ts:463-476`
- Modify: `server/relay/coordinator.ts:141-275`
- Modify: `index.server.ts:66-114,200-226,338-460`
- Test: `tests/server/hermes/client.test.ts`, `tests/server/relay/coordinator.test.ts`, `tests/server/relay/paseo-bridge.test.ts`

**Interfaces:**
- Consumes: `parseProfileAssetResult` from `server/hermes/protocol.ts`; updated `BotEntry`, `BotSessionSummary`, `GroupRoomSummary` from `shared/types.ts`.
- Produces:
  - `HermesGatewayClient.listSessions(profile: string): Promise<BotSessionSummary[]>` querying `/api/sessions?profile=<encoded>&limit=30&exclude_sources=cron&min_messages=1&archived=exclude&order=recent`.
  - `HermesGatewayClient.getProfileAsset(profile: string, asset?: string): Promise<string | null>` invoking `profiles.get_asset` with `{ name: profile, asset }`.
  - Optional `getProfileAsset?(profile: string, asset?: string): Promise<string | null>` on `HermesClientLike` in `index.server.ts`.
  - `RelayCoordinator.setGroupPreview(roomId: string, preview: string | null, updatedAt?: string): void`.
  - Optional `now?: () => number` and `avatarCacheTtlMs?: number` / `avatarErrorRetryMs?: number` on `ServerPluginDependencies` for deterministic cache tests.

- [ ] **Step 1: Write failing tests for client RPCs, coordinator previews, and server avatar cache**

In `tests/server/hermes/client.test.ts`:
- Assert `listSessions("poteto")` requests `/api/sessions?profile=poteto&limit=30&exclude_sources=cron&min_messages=1&archived=exclude&order=recent`.
- Assert `getProfileAsset("poteto")` calls `profiles.get_asset` with `{ name: "poteto", asset: "avatar" }` and returns the validated data URL or `null` for `found: false` / rejected MIME.

In `tests/server/relay/coordinator.test.ts`:
- Assert `setGroupPreview(roomId, "@pr-bot: Ready for @user", updatedAt)` populates `group.preview` in `getSnapshot()`, survives subsequent `setGroups(...)` roster refreshes, updates `updatedAt` only when newer, and cleans up when the room is removed from `setGroups`.

In `tests/server/relay/paseo-bridge.test.ts`:
- Assert `refreshBots` fetches avatars once for bots with `hasAvatar: true`, skips `getProfileAsset` when `hasAvatar: false`, serves cached avatars on subsequent refreshes within 5 minutes (0 extra calls), refreshes after 5 minutes, retries transient errors after 60 seconds without failing sibling bots, and clears the cache on reconnect/client swap.
- Assert `refreshBots` preserves a canonical `Bot Chat` summary (with `bot.preview` and `bot.lastActiveAt`) when `listSessions` returns 30 non-cron oneshot sessions that omit `canonicalSessionId`.
- Assert `refreshGroups` populates `group.preview` from the latest `kind === "message"` entry in `groups.log`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/server/hermes/client.test.ts tests/server/relay/coordinator.test.ts tests/server/relay/paseo-bridge.test.ts`  
Expected: FAIL on missing `getProfileAsset`, old `/api/sessions` query, missing `setGroupPreview`, and missing avatar cache/canonical backfill.

- [ ] **Step 3: Implement client query/RPC, coordinator preview store, and server avatar cache**

- In `server/hermes/client.ts`: update `listSessions` URL query string and add `getProfileAsset(profile: string, asset = "avatar"): Promise<string | null>` using `sendRpc("profiles.get_asset", { name: trimmed, asset })` + `parseProfileAssetResult`.
- In `server/relay/coordinator.ts`: store `groupPreviews = new Map<string, { preview: string | null; updatedAt?: string }>()`, expose `setGroupPreview`, prune removed room IDs in `setGroups`, and merge `preview` (and newer `updatedAt`) into `getSnapshot()`.
- In `index.server.ts`:
  - Add per-client `avatarCache` (`Map<string, { dataUrl: string | null; fetchedAt: number; hadAvatar: boolean; isError: boolean }>`) cleared in `disposeActiveClient`.
  - Default TTLs: `300_000` ms (`5 min`) for settled lookups, `60_000` ms (`60 s`) for transient error retries (overridable via `deps` for tests).
  - In `refreshBots(client)`: resolve avatars via `Promise.allSettled` for both served and unserved profiles (skipping `hasAvatar === false`), and ensure `canonicalSessionId` stays present in `sessions` as a canonical `Bot Chat` entry carrying `bot.preview` and `bot.lastActiveAt` whenever `listSessions` omits it.
  - In `refreshGroups` and `refreshSingleRoom`: extract the latest `kind === "message"` entry from `log.entries`, format a single-line preview (`You: ...` or `@sender: ...`, max 120 chars), and call `coordinator.setGroupPreview`.

- [ ] **Step 4: Run all server tests and typecheck**

Run: `npx vitest run tests/server/ && npm run typecheck`  
Expected: All server tests PASS and typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add server/hermes/client.ts server/relay/coordinator.ts index.server.ts tests/server/hermes/client.test.ts tests/server/relay/coordinator.test.ts tests/server/relay/paseo-bridge.test.ts
git commit -m "feat(server): sync cached bot avatars, filter cron sessions, and enrich group previews"
```

---

### Task 3: Pure Client Chat Timeline Model

**Files:**
- Create: `client/models/chat-timeline.ts`
- Test: `tests/client/chat-timeline.test.ts`

**Interfaces:**
- Consumes: `ChatMessage`, `GroupLogEntry` from `shared/types.js`; `GroupApprovalItem` from `client/models/relay-view-models.js`.
- Produces (all exported from `client/models/chat-timeline.ts`):
  - `DEFAULT_TIMELINE_WINDOW_SIZE = 80`
  - `ToolClusterItem` (`{ kind: "tool_cluster"; id: string; tools: readonly Extract<ChatMessage, { kind: "tool" }>[]; runningCount: number; failedCount: number; completedCount: number; summaryLabel: string; createdAt: string }`)
  - `BotTimelineItem` discriminated union: `"date_divider" | "tool_cluster" | "message"` (where `"message"` carries `{ message: Exclude<ChatMessage, { kind: "tool" }>; grouped: boolean; clockLabel: string | null }`)
  - `GroupTimelineItem` discriminated union: `"date_divider" | "entry"` (where `"entry"` carries `{ entry: GroupLogEntry; inlineApproval: GroupApprovalItem | undefined; grouped: boolean; clockLabel: string | null }`)
  - `buildBotTimelineItems(messages: readonly ChatMessage[], now?: Date): BotTimelineItem[]`
  - `buildGroupTimelineItems(entries: readonly GroupLogEntry[], inlineApprovalsById: ReadonlyMap<string, GroupApprovalItem>, now?: Date): GroupTimelineItem[]`
  - `sliceTimelineWindow<T>(items: readonly T[], visibleCount: number): { readonly visibleItems: readonly T[]; readonly hiddenCount: number }`
  - `formatMessageClock(iso: string | null | undefined): string | null`
  - `formatShortTimestamp(iso: string | null | undefined, now?: Date): string | null`

- [ ] **Step 1: Write failing unit tests in `tests/client/chat-timeline.test.ts`**

Test assertions covering:
- Date dividers emit `"Today"`, `"Yesterday"`, and `"MMM D"` (e.g., `"Dec 10"`) on calendar day boundaries and never emit dividers for empty, invalid, or epoch (`1970-01-01T00:00:00.000Z`) timestamps.
- `formatMessageClock` formats valid ISO times as 24h `"HH:mm"` and returns `null` for epoch/invalid values; `formatShortTimestamp` returns `"HH:mm"` today, `"Yesterday"` yesterday, `"MMM D"` earlier, `null` for epoch/invalid.
- Consecutive `kind === "tool"` messages fold into one `tool_cluster` preserving order, accurate `runningCount`/`failedCount`/`completedCount`, and readable `summaryLabel` (e.g., `"Used 3 tools"`, `"Running 1 tool · 2 done"`, `"2 tools · 1 failed"`); non-adjacent tool messages stay separate clusters.
- Consecutive `assistant` messages (or consecutive `user` messages with same `senderLabel`, or consecutive group messages with same `sender` and `senderRole`) within 5 minutes (`300_000` ms) set `grouped: true`; messages >5 minutes apart, after a tool cluster, or across a date boundary set `grouped: false`.
- `sliceTimelineWindow` on 250 items with `visibleCount = 80` returns the trailing 80 items and `hiddenCount: 170`; increasing to `160` reveals the next 80 cleanly; streaming appends stay at the tail.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/client/chat-timeline.test.ts`  
Expected: FAIL (`Cannot find module ../../client/models/chat-timeline.js`).

- [ ] **Step 3: Implement `client/models/chat-timeline.ts`**

Pure TypeScript module (zero React/DOM imports) implementing all exported types and functions with exhaustive `switch` checks on discriminated unions. Guard against epoch timestamps (`ts <= 86_400_000`) and non-finite dates.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/client/chat-timeline.test.ts && npm run typecheck`  
Expected: PASS and exit 0.

- [ ] **Step 5: Commit**

```bash
git add client/models/chat-timeline.ts tests/client/chat-timeline.test.ts
git commit -m "feat(client): add pure chat timeline grouping, tool clustering, and tail windowing model"
```

---

### Task 4: Client UI Preferences Store and Sessions Sidebar View Models

**Files:**
- Create: `client/models/ui-prefs-store.ts`
- Modify: `client/models/screen-view-models.ts:120-298`
- Modify: `client/models/relay-view-models.ts:28-218,297-350`
- Test: `tests/client/screens-contracts.test.ts`, `tests/client/relay-view-models.test.ts`

**Interfaces:**
- Consumes: `BotEntry`, `BotSessionSummary`, `GroupRoomSummary`, `NeedsYouItem`, `RelaySnapshot` from `shared/types.js`; `RelayScope`, `PaseoNeedsYouItem` from `client/models/relay-view-models.js`.
- Produces:
  - In `client/models/ui-prefs-store.ts`:
    - `UiPrefsState` (`{ readonly paseoSidebarExpanded: boolean; readonly sessionsRailVisibleWide: boolean; readonly workersDrawerOpenWide: boolean }`)
    - `CompactPane = "chat" | "sessions" | "workers"`
    - `createUiPrefsStore(initial?: Partial<UiPrefsState>)` returning `{ getState, subscribe, togglePaseoSidebar, setPaseoSidebarExpanded, toggleSessionsRailWide, setSessionsRailWide, toggleWorkersDrawerWide, setWorkersDrawerWide }`
    - `uiPrefsStore` singleton and `useUiPrefs()` React hook via `useSyncExternalStore`
    - `resolveMessengerPaneVisibility(input: { readonly compact: boolean; readonly sessionsRailVisibleWide: boolean; readonly workersDrawerOpenWide: boolean; readonly compactPane: CompactPane }): { readonly showSessions: boolean; readonly showChat: boolean; readonly showWorkers: boolean }`
  - In `client/models/screen-view-models.ts`:
    - `formatSessionDisplayTitle(session: BotSessionSummary): string`
    - `filterBotSessions(sessions: readonly BotSessionSummary[], query: string): BotSessionSummary[]`
    - `filterGroupRooms(groups: readonly GroupRoomSummary[], query: string): GroupRoomSummary[]`
    - `selectInlineDecisionsForScope(snapshot: RelaySnapshot | null, scope: RelayScope): PaseoNeedsYouItem[]`
  - In `client/models/relay-view-models.ts`:
    - Add `avatarDataUrl: string | null` on `SidebarBotItem`, `members: readonly string[]` on `SidebarGroupItem`, and `ownerAvatarDataUrl: string | null` on `WorkspaceOwnerBadge`.

- [ ] **Step 1: Write failing tests in `tests/client/screens-contracts.test.ts` and `tests/client/relay-view-models.test.ts`**

Add assertions covering:
- `createUiPrefsStore()` defaults (`paseoSidebarExpanded: true`, `sessionsRailVisibleWide: true`, `workersDrawerOpenWide: false`), toggle notifications, and `resolveMessengerPaneVisibility` guaranteeing compact panes are mutually exclusive (`"chat"`, `"sessions"`, `"workers"` never overlap) while wide mode honors independent toggles.
- `formatSessionDisplayTitle` returning `"Bot Chat"` for canonical sessions, trimmed `title` when non-empty, single-line truncated `preview` when `title` is empty (e.g., Hermes oneshot sessions), and `sessionId` as last fallback.
- `filterBotSessions` matching title or preview case-insensitively and `filterGroupRooms` matching room name, preview, or member handle.
- `selectInlineDecisionsForScope` returning `paseo_permission`, `paseo_question`, and `paseo_plan` items owned by `scope.profile` (bot mode) or any member of `scope.members` (group mode) while excluding unrelated bots and non-Paseo items.
- `sortBotSessions` preserving `bot.preview` and `bot.lastActiveAt` on a backfilled canonical `Bot Chat` entry.
- `buildSidebarModel` carrying `avatarDataUrl` on bots, `members` on groups, and `resolveWorkspaceOwnerBadge` carrying `ownerAvatarDataUrl` from matching `snapshot.bots`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/client/screens-contracts.test.ts tests/client/relay-view-models.test.ts`  
Expected: FAIL on missing exports and missing fields.

- [ ] **Step 3: Implement `ui-prefs-store.ts` and update `screen-view-models.ts` and `relay-view-models.ts`**

Implement `createUiPrefsStore`, `useUiPrefs`, and `resolveMessengerPaneVisibility` in `client/models/ui-prefs-store.ts` (pure TypeScript + React `useSyncExternalStore`, zero DOM/HTML).

Update `client/models/screen-view-models.ts` (`sortBotSessions` backfill + `formatSessionDisplayTitle` + `filterBotSessions` + `filterGroupRooms` + `selectInlineDecisionsForScope`) and `client/models/relay-view-models.ts` (`SidebarBotItem.avatarDataUrl`, `SidebarGroupItem.members`, `WorkspaceOwnerBadge.ownerAvatarDataUrl`).

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/client/ && npm run typecheck`  
Expected: PASS and exit 0.

- [ ] **Step 5: Commit**

```bash
git add client/models/ui-prefs-store.ts client/models/screen-view-models.ts client/models/relay-view-models.ts tests/client/screens-contracts.test.ts tests/client/relay-view-models.test.ts
git commit -m "feat(client): add UI toggle preferences store and sessions sidebar view models"
```

---

### Task 5: Synced Avatar Components, Collapsible Paseo Sidebar, Workspace Badge, and Decision Card Avatars

**Files:**
- Create: `client/components/BotAvatar.tsx`
- Modify: `client/components/SidebarRows.tsx:1-321`
- Modify: `client/components/WorkspaceBadge.tsx:1-34`
- Modify: `client/components/DecisionCards.tsx:26-143,273-776`
- Test: `tests/client/bot-avatar.test.ts`

**Interfaces:**
- Consumes: `useUiPrefs` from `client/models/ui-prefs-store.js`; updated `SidebarModel`, `WorkspaceOwnerBadge` from `client/models/relay-view-models.js`; `Icon`, `SidebarRow`, `SidebarSeparator`, `WorkspaceRowBadge` from `@getpaseo/plugin/client/ui`.
- Produces:
  - In `client/components/BotAvatar.tsx`:
    - `AvatarStatusTone = "online" | "running" | "waiting" | "offline"`
    - `BotAvatar({ profile, title, avatarDataUrl, size, statusTone?, statusBorderColor?, theme })`
    - `GroupAvatarStack({ members, botsByProfile, size, stackBorderColor?, theme })`
    - `buildBotsByProfileMap(bots: readonly BotEntry[] | undefined): ReadonlyMap<string, BotEntry>`
    - `getBotIconComponent(input: { profile: string; title: string; avatarDataUrl: string | null | undefined; surfaceColor: string; borderColor: string; foregroundColor: string; accentColor: string }): ComponentType<PluginIconProps>`
    - `getGroupIconComponent(input: { members: readonly string[]; botsByProfile: ReadonlyMap<string, BotEntry>; surfaceColor: string; borderColor: string; foregroundColor: string; accentColor: string }): ComponentType<PluginIconProps>`
    - `clearAvatarIconCacheForTests(): void` and `getAvatarIconCacheSizeForTests(): number`
  - Updated `DecisionCard` accepting optional `botsByProfile?: ReadonlyMap<string, BotEntry>` to render a mini 18px `BotAvatar` in its header badge.

- [ ] **Step 1: Write failing unit tests in `tests/client/bot-avatar.test.ts`**

Test assertions covering:
- `getBotIconComponent` returns the exact same component reference across repeated calls with unchanged inputs (preventing `SidebarRow` `<Image>` flicker on 30-second snapshot refreshes), returns a new reference when `avatarDataUrl` changes, and bounds cache size (`<= 128` entries) on synthetic churn.
- `getGroupIconComponent` returns a stable reference for identical member avatar pairs and falls back cleanly for 0-member and 1-member groups.
- `getAvatarInitial(title, profile)` returns uppercase first alphanumeric character (`"Poteto"` -> `"P"`, `""` + `"pr-bot"` -> `"P"`, symbols/empty -> `"B"`).
- Verify Paseo client DOM/HTML audit passes on `client/components/BotAvatar.tsx`, `SidebarRows.tsx`, `WorkspaceBadge.tsx`, and `DecisionCards.tsx`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/client/bot-avatar.test.ts`  
Expected: FAIL (`Cannot find module ../../client/components/BotAvatar.js`).

- [ ] **Step 3: Implement `BotAvatar.tsx` and update `SidebarRows.tsx`, `WorkspaceBadge.tsx`, and `DecisionCards.tsx`**

- In `client/components/BotAvatar.tsx`:
  - Render circular `<Image source={{ uri: avatarDataUrl }} style={{ width: size, height: size, borderRadius: size / 2 }} onError={() => setFailedUri(avatarDataUrl)} />` with fallback initial circle using `theme.colors.surface2` + deterministic accent/border tint when `avatarDataUrl` is missing or errored.
  - Implement `GroupAvatarStack` (two overlapping circles at ~68% size for 2+ members, single `BotAvatar` for 1 member, `<Icon name="Users" />` for 0 members).
  - Implement bounded `Map` cache (`MAX_ICON_CACHE = 128`) in `getBotIconComponent` and `getGroupIconComponent`.
- In `client/components/SidebarRows.tsx`:
  - Subscribe to `useUiPrefs()` for `paseoSidebarExpanded`.
  - Keep `Needs You` row pinned first.
  - Render `Hermes Chats` `SidebarRow` directly below `Needs You`:
    - `icon`: primary served bot's synced avatar component (or `"Bot"` when empty).
    - `onPress`: opens default served bot's `bot-chat` screen (or `needs-you` when no bots).
    - `trailing`: when collapsed and any bot/group has waiting items, show amber waiting count badge; when fallback connecting/offline, show status dot + text; always render an independent `<Pressable>` chevron button (`<Icon name={paseoSidebarExpanded ? "ChevronDown" : "ChevronRight"} size={14} color={theme.colors.foregroundMuted} />`, `accessibilityLabel={paseoSidebarExpanded ? "Collapse Hermes chats" : "Expand Hermes chats"}`) calling `uiPrefsStore.togglePaseoSidebar()`.
  - When `paseoSidebarExpanded` is `true`, render groups (using `getGroupIconComponent`) and served/unserved bots (using `getBotIconComponent`).
- In `client/components/WorkspaceBadge.tsx`:
  - Pass `getBotIconComponent(...)` as `icon` when `badge.ownerAvatarDataUrl` is present, falling back to `"Bot"`.
- In `client/components/DecisionCards.tsx`:
  - Accept optional `botsByProfile` prop and render a compact 18px `BotAvatar` beside the header badge label for the owning bot/member.

- [ ] **Step 4: Run tests, typecheck, and Paseo DOM/HTML audit**

Run: `npx vitest run && npm run typecheck`  
Expected: PASS and exit 0.

- [ ] **Step 5: Commit**

```bash
git add client/components/BotAvatar.tsx client/components/SidebarRows.tsx client/components/WorkspaceBadge.tsx client/components/DecisionCards.tsx tests/client/bot-avatar.test.ts
git commit -m "feat(client): add synced BotAvatar components and collapsible Paseo sidebar rows"
```

---

### Task 6: Chat Sessions Sidebar Rail, Messenger Timeline, Floating Pill Composer, and Screen Integration

**Files:**
- Create: `client/components/SessionsSidebarRail.tsx`
- Create: `client/components/ChatTimeline.tsx`
- Create: `client/components/MessengerShell.tsx`
- Modify: `client/components/ScreenChrome.tsx`
- Modify: `client/screens/BotChatScreen.tsx`
- Modify: `client/screens/GroupChatScreen.tsx`
- Modify: `client/screens/NeedsYouScreen.tsx`
- Modify: `client/components/RelayPane.tsx`

**Interfaces:**
- Consumes:
  - `buildBotTimelineItems`, `buildGroupTimelineItems`, `sliceTimelineWindow`, `DEFAULT_TIMELINE_WINDOW_SIZE`, `formatShortTimestamp` from `client/models/chat-timeline.js`
  - `useUiPrefs`, `uiPrefsStore`, `resolveMessengerPaneVisibility`, `CompactPane` from `client/models/ui-prefs-store.js`
  - `formatSessionDisplayTitle`, `filterBotSessions`, `filterGroupRooms`, `selectInlineDecisionsForScope` from `client/models/screen-view-models.js`
  - `BotAvatar`, `GroupAvatarStack`, `buildBotsByProfileMap` from `client/components/BotAvatar.js`
- Produces:
  - `SessionsSidebarRail` supporting discriminated `mode: { kind: "bot"; profile: string; sessions: readonly BotSessionSummary[]; activeSessionId: string | null; onSelectSession(sessionId: string): void } | { kind: "group"; activeRoomId: string; activeRoom: GroupRoomSummary | null }`, rendering the compact synced bot-avatar switcher strip at the top + searchable sessions list (bot mode) or searchable group rooms + room members (group mode).
  - `MessengerShell` managing responsive 3-zone rendering (`sessionsRail`, center chat `children`, right `relayPane`) while keeping center chat mounted across compact toggles.
  - `BotTimelineFeed` and `GroupTimelineFeed` in `ChatTimeline.tsx` rendering `"Load earlier messages"`, date dividers, right-aligned accent user bubbles (`accentForeground` selectable `<Text>`), left-aligned bot bubbles with synced `BotAvatar` + `<Markdown>`, expandable `ToolClusterRow` pills, compact handoff cards with avatar, green sync pills, and inline `DecisionCard`s.
  - Updated floating rounded pill `ChatComposer` in `ScreenChrome.tsx` with `onKeyPress` Enter-to-send (non-mobile `!shiftKey`), avatar `@mention` chips, and circular `<Icon name="ArrowUp" />` Send button; plus `SidebarToggleButton` (`PanelLeft` / `PanelLeftClose`) and `WorkersToggleButton` (`PanelRight` + count/warning highlight).

- [ ] **Step 1: Build `SessionsSidebarRail.tsx`, `ChatTimeline.tsx`, and `MessengerShell.tsx`**

Implement each component with pure React Native primitives and `@getpaseo/plugin/client/ui` exports (`ScrollView`, `TextInput`, `Markdown`, `Icon`):
- `SessionsSidebarRail.tsx`:
  - Compact top bot-avatar switcher strip (26px circular `BotAvatar` buttons for all bots, amber dot when `waitingCount > 0`, accent ring on active bot, tapping calls `openScreen({ screenId: "bot-chat", params: { profile } })`).
  - Search `<TextInput>` filtering via `filterBotSessions` or `filterGroupRooms`.
  - In bot mode: `Bot Chat` pinned first with `"LIVE"` pill, followed by past sessions showing `formatSessionDisplayTitle`, `formatShortTimestamp(session.updatedAt)`, single-line `session.preview`, running dot, and unread/approval badges.
  - In group mode: active Group Rooms list (`#roomName`, `formatShortTimestamp(group.updatedAt)`, `group.preview || group.topic`, member handles, waiting pill) followed by `"Members"` section with synced `BotAvatar` buttons jumping to each member's `bot-chat`.
- `ChatTimeline.tsx`:
  - Windowed tail slice (`visibleCount` starts at `DEFAULT_TIMELINE_WINDOW_SIZE` = `80`, resets on target change, increments by `+80` on `"Load earlier messages (N older)"` tap).
  - Local `expandedToolClusterIds` state (`Set<string>`) for Perplexity-style collapsible tool step pills.
  - Right-aligned user bubbles (`theme.colors.accent` background, `theme.colors.accentForeground` selectable `<Text>`) and left-aligned bot bubbles (`theme.colors.surface1` + `theme.colors.border` wrapping `<Markdown>`).
  - Compact handoff cards with handing-off bot's synced `BotAvatar`, compact green sync pills (`<Icon name="CheckCircle2" />`), and inline `DecisionCard`s.
- `MessengerShell.tsx`:
  - Uses `resolveMessengerPaneVisibility` so wide mode renders left `SessionsSidebarRail` (`width: 274`, `minWidth: 230`, `maxWidth: "32%"`), center chat (`flex: 1`), and optional right `RelayPane` (`width: 356`, `minWidth: 290`, `maxWidth: "38%"`), while compact mode keeps center chat mounted (`display: "none"` + `accessibilityElementsHidden`) when `"sessions"` or `"workers"` is open.

- [ ] **Step 2: Upgrade `ScreenChrome.tsx`, `BotChatScreen.tsx`, `GroupChatScreen.tsx`, `NeedsYouScreen.tsx`, and `RelayPane.tsx`**

- `ScreenChrome.tsx`:
  - Upgrade `ChatComposer` into a centered (`maxWidth: 780`) floating rounded pill (`borderRadius: 20`) with Enter-to-send (`Platform.OS === "web"` or desktop keyboard event where `nativeEvent.key === "Enter"` and `!shiftKey`), `@mention` chips rendering 14px `BotAvatar` when `botsByProfile` matches, and circular 32x32 accent Send button (`<Icon name="ArrowUp" size={16} color={theme.colors.accentForeground} />`).
  - Add `SidebarToggleButton` (`PanelLeft` / `PanelLeftClose`) and `WorkersToggleButton` (`PanelRight` + count + amber warning highlight); keep `ConnectionPill`, `RelayToggleButton`, `ErrorBanner`, `RelaySplitLayout`, and `updatePinnedScrollState` exported for compatibility.
- `BotChatScreen.tsx`:
  - Remove horizontal 20-chip session bar and permanent `Connected` pill (only show compact connection status pill when connection is degraded/erroring/connecting).
  - Wire `MessengerShell` + `SessionsSidebarRail` + `BotTimelineFeed` + `ChatComposer` + `RelayPane` using `useUiPrefs()` and local `compactPane`.
  - Pass inline Paseo decisions (`selectInlineDecisionsForScope(snapshot, { kind: "bot", profile: selection.profile })`) plus `stream.pendingPrompts` into `BotTimelineFeed` so approvals are always actionable inside the chat while Workers starts closed.
- `GroupChatScreen.tsx`:
  - Same clean header (`SidebarToggleButton` + `GroupAvatarStack` + `#roomName` + member count + compact `Stop`/`Continue` + `WorkersToggleButton`), `MessengerShell` + `SessionsSidebarRail` (`kind: "group"`) + `GroupTimelineFeed` (including inline room approvals, escalations, and `selectInlineDecisionsForScope` member worker decisions) + floating pill `ChatComposer` + `RelayPane`.
- `NeedsYouScreen.tsx` and `RelayPane.tsx`:
  - Pass `botsByProfile` into `DecisionCard` and show compact synced `BotAvatar` beside `@botProfile` on worker cards.

- [ ] **Step 3: Run full test suite, typecheck, and Paseo DOM/HTML audit**

Run:
```bash
npx vitest run
npm run typecheck
rg -n "document\.|window\.|localStorage|navigator\.|<(div|span|p|a|button|input|textarea|select|option|form|label|img|svg|path|canvas|video|audio|ul|ol|li|h[1-6]|table|thead|tbody|tr|td|th|section|article|header|footer|main|nav|aside|pre|code|strong|em|br|hr)[ />]|</[a-z]+>|className=|onClick=" client/ index.client.tsx
```
Expected: All Vitest tests PASS, both `tsc` runs exit 0, and `rg` returns zero matches (exit 1).

- [ ] **Step 4: Commit**

```bash
git add client/
git commit -m "feat(ui): build messenger chat UI, sessions sidebar rail, and floating pill composer"
```

- [ ] **Step 5: Reload live plugin on `debian-0` and verify against `zotDebian` Hermes**

Run:
```bash
paseo plugin reload paseo-hermes
paseo plugin status paseo-hermes --json
paseo plugin logs paseo-hermes
```
Probe live `ws://127.0.0.1:6767/ws` with `DaemonClient`:
- Assert `relay.get_snapshot` returns `connection.kind === "connected"`, all 5 bots with `avatarDataUrl` starting with `"data:image/png;base64,"`, `poteto` sessions pinned with `"Bot Chat"` first and non-cron past threads (no `cron_suppressed` flood), and group rooms with live `preview` strings.
- Assert `getPluginCatalog()` includes the rebuilt `paseo-hermes` `clientBundle` and compiles with zero runtime errors.
