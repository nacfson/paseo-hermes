# Messenger Chat UI, Chat Sessions Sidebar, Dual Sidebar Toggle, and Bot Profile Avatar Sync Design

**Date:** 2026-12-13  
**Plugin:** `paseo-hermes` (Hermes Bot Relay)  
**Status:** Approved (revised with Chat Sessions Sidebar)

## 1. Intent and Why

Today `BotChatScreen`, `GroupChatScreen`, `ScreenChrome`, and `SidebarRows` read like an operational dashboard rather than a real chat app. Every message renders inside a full-width bordered card without avatars or timestamps, tool calls interrupt the conversation as individual boxes, up to 20 past session chips crowd the top header (many of which are empty `cron_suppressed` runs because `/api/sessions` did not exclude `cron`), and `RelayPane` stays pinned open beside the chat taking roughly 40% of horizontal width.

This redesign transforms the Paseo plugin into a chat-first messenger modeled on Perplexity Teammate and Variation 08 with a **Chat Sessions Sidebar**, while syncing each Hermes bot's real `avatar.png` profile image across every surface in Paseo. Paseo's own left sidebar chooses *who* you talk to (collapsible Bots and Group Chats with synced photos), the collapsible in-screen sidebar lists *every real chat session* for the active bot (`Bot Chat` pinned at top + searchable past sessions, plus a compact synced bot-avatar switcher bar at the top), and Group Chat's in-screen sidebar lists Group Rooms + Room Members.

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **Real messenger look and feel:** Right-aligned user bubbles, left-aligned bot bubbles with synced circular avatars, grouped consecutive turns, local timestamps, date dividers, and a floating rounded pill composer with Enter-to-send.
- **Perplexity Teammate activity flow:** Collapse consecutive tool calls into expandable step pills (`Used N tools`), keep the chat header clean, and surface Paseo worker approvals, questions, and plans inline inside the chat stream.
- **Chat Sessions Sidebar (no redundant bot list, no hidden History modal):**
  - On `BotChatScreen`, the collapsible in-screen left sidebar (`PanelLeft` toggle) displays the active bot's real chat sessions (`Bot Chat` pinned first + searchable non-cron past threads with preview snippets, timestamps, running dots, and unread counts), topped by a compact synced bot-avatar switcher strip so you can also hop between bots when Paseo's sidebar is collapsed.
  - On `GroupChatScreen`, the collapsible in-screen left sidebar displays all active Group Rooms (searchable, with live previews and waiting badges) plus the active room's member bots to jump straight into any member's sessions.
- **Dual Sidebar Toggle UI (Approach 1):**
  - Header toggle button (`PanelLeft`) to collapse and expand the in-screen Chat Sessions / Group Rooms sidebar without leaving the active chat.
  - Collapsible `Hermes Chats` toggle row in Paseo's left sidebar so users can collapse or expand quick bot and group rows with one click while keeping Workspaces unobstructed.
- **Native Hermes bot profile avatar sync:** Sync every bot's `avatar.png` automatically over the existing authenticated Hermes WebSocket via `profiles.get_asset` and display it in Paseo sidebar rows, workspace owner badges, the in-screen bot switcher strip, chat headers, group avatar stacks, message bubbles, handoff cards, decision cards, and composer `@mention` chips.
- **Clean non-cron session listing:** Query `/api/sessions` with `limit=30&exclude_sources=cron&min_messages=1&archived=exclude&order=recent` (matching Hermes Desktop's own recents filter) and preserve `canonical_session` (`Bot Chat`) preview and timestamp from `profiles.list` so empty cron runs never starve real conversations.
- **Smooth long-thread performance:** Render long canonical `Bot Chat` histories (800+ messages) without scroll lag via 80-item windowed tail rendering with an explicit "Load earlier messages" control.

### Non-Goals
- Editing or uploading bot avatars from inside Paseo (`profiles.set_asset` is out of scope).
- Rendering interactive `::openui{...}` widgets as custom React Native forms (raw markdown/text stays as-is for this change).
- Replacing Paseo's native Workspaces sidebar via `addSidebarView` or modifying Paseo core or Hermes core.
- Adding routines, cron editors, Kanban boards, or bot creation screens.

### Anti-Goals
- Never duplicate the full bot profile list in both Paseo's sidebar and the in-screen sidebar.
- Never flood the Chat Sessions sidebar with empty `source: "cron"` / `cron_suppressed` runs.
- Never break dark/light/custom Paseo themes or introduce unreadable contrast (for example dark Markdown text on a light/pastel accent bubble).
- Never use HTML elements, DOM APIs, CSS strings, or non-React-Native primitives outside `client/web.ts`.
- Never re-fetch every bot avatar on every 30-second roster poll or allow oversized/non-image payloads into `RelaySnapshot`.
- Never lose pending approvals when the right-hand Workers drawer starts collapsed.

## 3. Constraints

- **Paseo plugin boundary:** Client code must use only React Native primitives (`View`, `Text`, `Pressable`, `Image`, `StyleSheet`, `Platform`) and `@getpaseo/plugin/client/ui` (`ScrollView`, `TextInput`, `Markdown`, `Icon`, `AgentChat`, `SidebarRow`, `SidebarSeparator`, `WorkspaceRowBadge`, `useToast`). Verified in Paseo `0.20.3` runtime that `Image` is exposed and `SidebarRow`/`WorkspaceRowBadge` `icon` props accept custom React components.
- **Hermes protocol contract:** Verified live on `zotDebian` that:
  - `profiles.list` returns `has_avatar`, `description`, `ui_meta_revisions`, `canonical_session.preview`, and `canonical_session.last_active`.
  - `profiles.get_asset({ name, asset: "avatar" })` returns `{ found, mime, size, data }` with a ready `data:image/png;base64,...` data URL (2.9 KB to 4.8 KB per bot).
  - `/api/sessions?profile=<p>&limit=30&exclude_sources=cron&min_messages=1&archived=exclude&order=recent` returns real human/oneshot sessions with `title`, `preview`, `message_count`, `last_active`, and `unread`, filtering out the thousands of 0-message `cron_suppressed` rows.
- **Security and privacy:** Single-use Hermes tickets stay strictly server-side; avatar data URLs are MIME-allowlisted (`image/png`, `image/jpeg`, `image/webp`, `image/gif`) and size-capped at 256 KB server-side before crossing IPC.
- **Compatibility:** Maintain `requirements.paseo: ">=0.20.3"` and keep all existing RPC/subscription names and `NeedsYouScreen` / `SettingsScreen` workflows intact.

## 4. Approaches Considered

1. **Approach 1 (Selected): Dual Sidebar Toggle with Chat Sessions Sidebar.** Paseo's left sidebar gets a collapsible `Hermes Chats` toggle row for Bots & Group Rooms (with synced avatars), while the in-screen collapsible sidebar (`PanelLeft` toggle) displays the active bot's searchable Chat Sessions list (plus a compact top bot-avatar switcher strip) or Group Rooms + Members on Group Chat.
   - *Tradeoffs:* Eliminates duplication between the two sidebars, removes the need for a hidden History modal, keeps Workspaces tidy with one click, and lets narrow windows collapse the sessions rail cleanly.
2. **Approach 2: In-Screen Sidebar Toggle Only.** Always keep every bot and group row expanded in Paseo's left sidebar.
   - *Tradeoffs:* Zero clicks to reach bots from Paseo's sidebar, but permanently crowds Workspaces.
3. **Approach 3: Paseo `addSidebarView`.** Register a separate sidebar view for Hermes Chats.
   - *Tradeoffs:* Paseo `0.20.3` switches sidebar views inside `Settings > Sidebar` rather than via a one-click sidebar button.

**Why Approach 1 + Chat Sessions Sidebar was chosen:** The user selected Approach 1 and specifically asked for the in-screen sidebar to show the chat sessions list rather than repeating bot profiles, then approved the revised interactive prototype.

## 5. Architecture and Component Design

### 5.1 Shared Contracts (`shared/contracts.ts`, `shared/types.ts`)

Extend `BotSessionSummarySchema` with optional, backward-compatible fields:
- `preview: z.string().nullable().optional()`
- `messageCount: z.number().int().nonnegative().optional()`

Extend `BotEntrySchema` with optional, backward-compatible fields:
- `description: z.string().nullable().optional()`
- `preview: z.string().nullable().optional()`
- `lastActiveAt: z.string().nullable().optional()`
- `hasAvatar: z.boolean().optional()`
- `avatarDataUrl: z.string().nullable().optional()`

Extend `GroupRoomSummarySchema` with optional, backward-compatible fields:
- `preview: z.string().nullable().optional()`

All new fields are optional so existing tests and partial payloads stay valid.

### 5.2 Server: Avatar Sync, Caching, Non-Cron Sessions, and Preview Enrichment

1. **Protocol parsing (`server/hermes/protocol.ts`):**
   - Extend `RawProfileSessionSchema` with `preview: z.string().nullable().optional()` and `message_count: z.number().nullable().optional()`.
   - Extend `RawSessionRowSchema` with `preview: z.string().nullable().optional()` and `message_count: z.number().nullable().optional()`.
   - Extend `RawProfileRowSchema` with `description: z.string().nullable().optional()`, `has_avatar: z.boolean().nullable().optional()`, and `ui_meta_revisions: z.record(z.string(), z.unknown()).nullable().optional()`.
   - Populate `description`, `preview` (prefer `canonical_session.preview`, fallback `last_session.preview`), `lastActiveAt` (ISO string from `canonical_session.last_active` or `last_session.last_active`), and `hasAvatar` inside `parseProfilesList`.
   - Populate `preview` (trimmed non-empty preview, capped at 160 chars) and `messageCount` inside `parseSessionsList`.
   - Export `parseProfileAssetResult(raw: unknown): string | null`:
     - Validates `{ found: boolean, mime?: string | null, size?: number | null, data?: string | null }`.
     - Returns `null` when `!found` or `data` is empty.
     - Enforces MIME allowlist (`image/png`, `image/jpeg`, `image/jpg`, `image/webp`, `image/gif`; rejects `image/svg+xml` and non-image MIME types).
     - Accepts either a full `data:image/...;base64,...` URL (validating MIME prefix against allowlist) or raw base64 wrapped with validated `mime`.
     - Rejects payloads exceeding `262_144` characters (~192 KB decoded) by returning `null`.

2. **Gateway RPC & Session Query (`server/hermes/client.ts`):**
   - Update `listSessions(profile)` HTTP query to `/api/sessions?profile=${encodeURIComponent(trimmed)}&limit=30&exclude_sources=cron&min_messages=1&archived=exclude&order=recent` so real chat threads are never drowned out by empty cron runs.
   - Add `getProfileAsset(profile: string, asset: string = "avatar"): Promise<string | null>` calling `sendRpc("profiles.get_asset", { name: profile, asset })` and parsing via `parseProfileAssetResult`.
   - Add optional `getProfileAsset?(profile: string, asset?: string): Promise<string | null>` to `HermesClientLike` in `index.server.ts`.

3. **Avatar cache in `index.server.ts`:**
   - Per-client `Map<string, { dataUrl: string | null; fetchedAt: number; hadAvatar: boolean }>` cleared automatically when the active client swaps or disconnects (`disposeActiveClient`).
   - Cache TTL: 5 minutes (`300_000` ms) for successful fetches (`dataUrl !== null` or confirmed `found: false`), 60 seconds (`60_000` ms) after transient RPC errors.
   - During `refreshBots(client)`:
     - If `bot.hasAvatar === false`, set `avatarDataUrl: null` without calling `getProfileAsset`.
     - If cached and fresh (and `hadAvatar === (bot.hasAvatar ?? true)`), reuse `cached.dataUrl`.
     - Otherwise fetch via `client.getProfileAsset?.(bot.profile, "avatar")` inside `Promise.allSettled` so a single avatar failure never fails roster refresh.
     - Fetch avatars for both served and unserved profiles when `hasAvatar !== false`.
     - When merging `listSessions(bot.profile)` with `bot.canonicalSessionId`, preserve a canonical `Bot Chat` summary (with `bot.preview` and `bot.lastActiveAt`) if the top-30 non-cron session page did not already include `canonicalSessionId`.

4. **Group preview enrichment (`server/relay/coordinator.ts`, `index.server.ts`):**
   - Add `setGroupPreview(roomId: string, preview: string | null, updatedAt?: string)` on `RelayCoordinator` (stored in a `groupPreviews` map merged in `getSnapshot()` so `setGroups()` roster refreshes preserve live previews; cleaned up when a room disappears).
   - When `refreshGroups` or `refreshSingleRoom` receives `groups.log`, compute the latest `kind === "message"` entry's compact single-line preview (`@${sender}: ${text}` or `You: ${text}`, capped at 120 chars) and update the coordinator.

### 5.3 Client: UI Preferences Store (`client/models/ui-prefs-store.ts`)

Lightweight module-level external store (subscribed via `useSyncExternalStore`, zero DOM/`localStorage` dependencies so it works identically on Web, Desktop, iOS, and Android):
- `paseoSidebarExpanded: boolean` — default `true` (bots and groups visible in Paseo's sidebar on first load; 1 click on the chevron collapses them).
- `sessionsRailVisibleWide: boolean` — default `true` (in-screen Chat Sessions / Group Rooms sidebar open by default on wide screens; toggled by header `PanelLeft` button and preserved across navigation).
- `workersDrawerOpenWide: boolean` — default `false` (chat takes center stage because approvals appear inline; clicking `Workers` opens the right drawer and persists across navigation).

Compact layout (`layout.compact === true`) keeps mutually exclusive local panel state per screen: `"chat"` (default), `"sessions"` (toggled via `PanelLeft`), and `"workers"` (toggled via `Workers`). Picking a session, bot, or room from `"sessions"` returns to `"chat"`.

### 5.4 Client: Synced Avatar Components (`client/components/BotAvatar.tsx`)

- **`BotAvatar`:** Circular `<Image source={{ uri: avatarDataUrl }} />` with `onError` fallback to deterministic colored letter initial, plus optional bottom-right status dot (`online | running | waiting | offline`).
- **`GroupAvatarStack`:** Diagonally overlapping 2-avatar stack for group rooms with 2+ members, single `BotAvatar` for 1 member, or `<Icon name="Users" />` for 0 members.
- **Memoized icon factories (`getBotIconComponent`, `getGroupIconComponent`):** Bounded cache keyed by visual inputs (`avatarDataUrl`, `initial`, colors) returning stable `PluginIcon` components for Paseo's `SidebarRow` and `WorkspaceRowBadge` so `<Image>` never flickers on snapshot updates.

### 5.5 Client: Collapsible Paseo Sidebar (`client/components/SidebarRows.tsx`, `WorkspaceBadge.tsx`)

1. `Needs You` `SidebarRow` (`icon="Bell"`, warning badge when `totalCount > 0`, connection error dot when offline/error).
2. `Hermes Chats` toggle `SidebarRow`:
   - `icon`: primary served bot's synced avatar component (or `"Bot"` fallback).
   - `label`: `"Hermes Chats"`.
   - `onPress`: opens the active/default bot's `bot-chat` screen (or `needs-you` if no bots exist).
   - `trailing`: summary badge (amber waiting count if collapsed and items are waiting; or `"connecting"` / `"offline"` status text when no bots/groups are loaded) + independent `<Pressable>` chevron (`ChevronDown` / `ChevronRight`) toggling `paseoSidebarExpanded`.
3. When `paseoSidebarExpanded` is `true`:
   - `<SidebarSeparator />` + Group Chat rows using `getGroupIconComponent`, `#roomName`, and waiting/running/unread trailing badge.
   - `<SidebarSeparator />` + Served Bot rows (then dimmed unserved Bot rows) using `getBotIconComponent`, bot title, and waiting/running/unread/offline trailing badge.
4. `HermesWorkspaceBadge`: uses `getBotIconComponent` when the owning bot has a synced `avatarDataUrl`, falling back to `"Bot"`.

### 5.6 Client: Chat Sessions Sidebar & Messenger Shell (`client/components/MessengerShell.tsx`, `client/components/SessionsSidebarRail.tsx`)

Shared three-zone layout used by both `BotChatScreen` and `GroupChatScreen`:
- **Left (collapsible, `width: 274`, `minWidth: 230`, `maxWidth: "32%"` on wide; full pane on compact):** `SessionsSidebarRail`:
  - **Bot Chat mode:**
    - Header: active bot's `BotAvatar`, `"{Bot Title} Sessions"`, `@profile · N threads`, plus Done button on compact.
    - **Compact Bot Avatar Switcher Strip:** horizontal row of circular 26px `BotAvatar` buttons for every served (then unserved) bot, highlighting the active bot and showing an amber dot if another bot has waiting items — enables 1-click bot switching even when Paseo's sidebar is collapsed.
    - Search `<TextInput>` (`"Filter @profile sessions..."`) matching session title or preview case-insensitively.
    - Scrollable session rows (`Bot Chat` pinned at top with `"LIVE"` pill, followed by past sessions sorted newest-first): title (falling back to truncated `preview`, then `sessionId` for untitled sessions), formatted short timestamp (`HH:mm`, `Yesterday`, `MMM D`), 1-line `preview` snippet, running dot, and waiting/unread pill. Clicking a session switches immediately without leaving `BotChatScreen`.
  - **Group Chat mode:**
    - Header: `"Group Rooms"` + count + same compact Bot Avatar Switcher Strip + search filter.
    - Scrollable Group Room rows (`#roomName`, short timestamp, 1-line preview, member handles, waiting/running indicator) + `"Members in #room"` section with synced `BotAvatar` rows to jump straight to any member's `bot-chat`.
- **Center:** Active conversation (clean header + windowed messenger timeline + floating pill composer).
- **Right (collapsible, default closed on wide, `width: 356`):** `RelayPane` showing linked Paseo workers and inline `<AgentChat />`.

### 5.7 Client: Real Messenger Chat Timeline (`client/models/chat-timeline.ts`, `client/components/ChatTimeline.tsx`)

Pure view-model builders (`buildBotTimelineItems`, `buildGroupTimelineItems`, `sliceTimelineWindow`, `formatShortTimestamp`, `formatMessageClock`):
- **Date dividers:** `"Today"`, `"Yesterday"`, or `"MMM D"` whenever the local calendar day changes (skipping invalid/epoch timestamps).
- **Collapsible tool clusters (Bot Chat):** Consecutive `kind === "tool"` messages collapse into one `tool_cluster` item (`"Used N tools"` / `"Running N tools"`), expandable on click to reveal per-tool name, summary, and status color.
- **Turn grouping:** Consecutive same-sender messages within 5 minutes mark `grouped: true` to hide repeated avatars and sender headers.
- **Windowed tail rendering:** Shows the latest `80` timeline items initially (`DEFAULT_VISIBLE_ITEMS = 80`), with a `"Load earlier messages (N older)"` pill at top adding `+80` per tap. Resets to `80` when switching bot, session, or room.
- **Message bubbles (`ChatTimeline.tsx`):**
  - **User bubbles (DM & Group):** Right-aligned rounded bubble (`backgroundColor: theme.colors.accent`, `borderRadius: 18`, `borderBottomRightRadius: 4`) with selectable `<Text style={{ color: theme.colors.accentForeground }}>` so readability is guaranteed across Dark, Light, and custom Paseo themes.
  - **Bot bubbles (DM & Group):** Left-aligned row with 32px synced `BotAvatar` (or spacer when `grouped`), sender name + local clock time above, soft rounded bubble (`backgroundColor: theme.colors.surface1`, `borderColor: theme.colors.border`, `borderRadius: 18`, `borderBottomLeftRadius: 4`) wrapping `<Markdown>`. Group `@user` escalations add a `statusDanger` border and `"Needs @user"` pill.
  - **Handoff cards:** Compact left-accented card with handing-off bot's synced `BotAvatar`.
  - **Relay Sync pills:** Compact green pill (`<Icon name="CheckCircle2" />` + single-line summary + clock time).
  - **System / Group status rows:** Quiet centered muted text.
- **Inline Decision Cards:**
  - `BotChatScreen` renders both `stream.pendingPrompts` AND pending Paseo worker decisions owned by `selection.profile` (`paseo_permission`, `paseo_question`, `paseo_plan` from `snapshot.needsYou`) at the bottom of the chat timeline so approvals work inline while the Workers drawer stays closed.
  - `GroupChatScreen` renders inline `approval_request` entries, trailing room approvals, `@user` escalations, and pending Paseo worker decisions for room members.
  - `DecisionCard` displays the owning bot's mini synced `BotAvatar` in its header badge.

### 5.8 Client: Clean Header & Floating Pill Composer (`ScreenChrome.tsx`)

- **Chat Header:** Left `PanelLeft` toggle button + synced `BotAvatar`/`GroupAvatarStack` + bold title + `@profile` + active session subtitle (no 20-chip session bar, no separate History modal button). Right: `Stop`/`Continue` (Group only) + `Workers` toggle button (`PanelRight` icon + count + amber highlight when pending). Compact connection warning dot/pill only when Hermes is disconnected, reconnecting, or errored.
- **Floating Pill Composer:** Rounded container (`borderRadius: 20`) inset on `surface0` with multiline `<TextInput>` (Enter sends on desktop/web when `!shiftKey`; Shift+Enter inserts newline), compact bottom toolbar with `@mention` chips carrying 14px synced `BotAvatar`s, and a 32x32 circular accent Send icon button (`<Icon name="ArrowUp" />`).

## 6. What Is Left to the Builder

- Exact spacing tokens, deterministic fallback initial colors, and cache LRU cap values.
- Keeping backward-compatible re-exports where existing tests import helpers from `SidebarRows.tsx`, `ScreenChrome.tsx`, or `RelayPane.tsx`.
- Unit test file layout and mock fixtures.

## 7. Verification Plan

- `npx vitest run`: all existing tests plus new coverage for `parseProfileAssetResult`, `profiles.list` metadata and session `preview`/`messageCount` parsing, `/api/sessions` cron-exclusion query, server avatar cache TTL/invalidation/error isolation, `RelayCoordinator` group preview persistence, `chat-timeline` date dividers/tool-collapsing/grouping/windowing, `ui-prefs-store` toggles, and `SessionsSidebarRail` filtering/fallback titles.
- `npm run typecheck`: server and client both exit 0.
- Paseo client DOM/HTML audit regex on `client/`: zero matches.
- Live reload into `debian-0` (`paseo plugin reload paseo-hermes`), verifying:
  - `relay.get_snapshot` returns real `avatarDataUrl` (`data:image/png;base64,...`), non-cron `sessions` with `preview`, and `Bot Chat` pinned first for live `zotDebian` bots.
  - `getPluginCatalog()` client bundle compiles and evaluates cleanly with zero errors.
