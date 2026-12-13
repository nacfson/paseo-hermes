# Messenger Chat UI, Dual Sidebar Toggle, and Bot Profile Avatar Sync Design

**Date:** 2026-12-13  
**Plugin:** `paseo-hermes` (Hermes Bot Relay)  
**Status:** Draft (pending user approval)

## 1. Intent and Why

Today `BotChatScreen`, `GroupChatScreen`, `ScreenChrome`, and `SidebarRows` read like an operational dashboard rather than a real chat app. Every message renders inside a full-width bordered card without avatars or timestamps, tool calls interrupt the conversation as individual boxes, up to 20 past session chips crowd the top header, and `RelayPane` stays pinned open beside the chat taking roughly 40% of horizontal width.

This redesign transforms the Paseo plugin into a chat-first messenger modeled on Perplexity Teammate and Variation 08 (Unified Messenger Inbox), while syncing each Hermes bot's real `avatar.png` profile image across every surface in Paseo. Users can browse bots and group chats with real photos and message previews, hold focused conversations with messenger bubbles and inline worker approvals, and toggle both the in-screen Chats rail and Paseo's Hermes sidebar section with one click.

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **Real messenger look and feel:** Right-aligned user bubbles, left-aligned bot bubbles with synced circular avatars, grouped consecutive turns, local timestamps, date dividers, and a floating rounded pill composer with Enter-to-send.
- **Perplexity Teammate activity flow:** Collapse consecutive tool calls into expandable step pills (`Used N tools`), tuck past bot sessions into a clean History modal instead of a horizontal chip bar, and surface Paseo worker approvals, questions, and plans inline inside the chat stream.
- **Variation 08 Unified Messenger Inbox:** Dedicated in-screen Teammates/Chats rail showing bots and group rooms with large synced profile photos, presence dots, live preview snippets, timestamps, unread/waiting badges, and search filtering.
- **Dual Sidebar Toggle UI (Approach 1):**
  - Header toggle button (`PanelLeft`) to collapse and expand the in-screen Chats rail without leaving the active chat.
  - Collapsible `Hermes Chats` toggle row in Paseo's left sidebar so users can collapse or expand quick bot and group rows with one click while keeping Workspaces unobstructed.
- **Native Hermes bot profile avatar sync:** Sync every bot's `avatar.png` automatically over the existing authenticated Hermes WebSocket via `profiles.get_asset` and display it in Paseo sidebar rows, workspace owner badges, the in-screen Chats rail, chat headers, group avatar stacks, message bubbles, handoff cards, and composer `@mention` chips.
- **Smooth long-thread performance:** Render long canonical `Bot Chat` histories (800+ messages) without scroll lag via windowed tail rendering with an explicit "Load earlier messages" control.

### Non-Goals
- Editing or uploading bot avatars from inside Paseo (`profiles.set_asset` is out of scope).
- Rendering interactive `::openui{...}` widgets as custom React Native forms (raw markdown/text stays as-is for this change).
- Replacing Paseo's native Workspaces sidebar via `addSidebarView` or modifying Paseo core or Hermes core.
- Adding routines, cron editors, Kanban boards, or bot creation screens.

### Anti-Goals
- Never break dark/light/custom Paseo themes or introduce unreadable contrast (for example dark Markdown text on a dark accent bubble).
- Never use HTML elements, DOM APIs, CSS strings, or non-React-Native primitives outside `client/web.ts`.
- Never re-fetch every bot avatar on every 30-second roster poll or allow oversized/non-image payloads into `RelaySnapshot`.
- Never lose pending approvals when the right-hand Workers drawer starts collapsed.

## 3. Constraints

- **Paseo plugin boundary:** Client code must use only React Native primitives (`View`, `Text`, `Pressable`, `Image`, `StyleSheet`, `Platform`) and `@getpaseo/plugin/client/ui` (`ScrollView`, `TextInput`, `Markdown`, `Modal`, `Icon`, `AgentChat`, `SidebarRow`, `SidebarSeparator`, `WorkspaceRowBadge`, `useToast`). Verified in Paseo `0.20.3` runtime that `Image` is exposed and `SidebarRow`/`WorkspaceRowBadge` `icon` props accept custom React components.
- **Hermes protocol contract:** Verified live on `zotDebian` that `profiles.list` returns `has_avatar`, `description`, `ui_meta_revisions`, `canonical_session.preview`, and `canonical_session.last_active`, and that `profiles.get_asset({ name, asset: "avatar" })` returns `{ found, mime, size, data }` with a ready `data:image/png;base64,...` data URL (2.9 KB to 4.8 KB per bot).
- **Security and privacy:** Single-use Hermes tickets stay strictly server-side; avatar data URLs are MIME-allowlisted (`image/png`, `image/jpeg`, `image/webp`, `image/gif`) and size-capped server-side before crossing IPC.
- **Compatibility:** Maintain `requirements.paseo: ">=0.20.3"` and keep all existing RPC/subscription names and `NeedsYouScreen` / `SettingsScreen` workflows intact.

## 4. Approaches Considered

1. **Approach 1 (Selected): Dual Sidebar Toggle.** Add a `PanelLeft` toggle button in the chat header to collapse and expand Variation 08's in-screen Chats rail, and add a collapsible `Hermes Chats` toggle row inside Paseo's left sidebar (`addSidebarHeaderItem`).
   - *Tradeoffs:* Keeps Paseo's native Workspaces sidebar uncluttered with one click, gives full messenger inbox browsing inside the screen, and lets narrow windows collapse the inbox rail for full reading width. Slightly more client state coordination (two independent persisted toggle booleans).
2. **Approach 2: In-Screen Chats Rail Toggle Only.** Toggle Variation 08's in-screen Chats rail in the header while leaving every bot and group row always expanded in Paseo's left sidebar.
   - *Tradeoffs:* Zero clicks to jump straight to any bot from Paseo's sidebar, but the 10+ Hermes rows permanently occupy vertical space above Workspaces.
3. **Approach 3: In-Screen Chats Rail Toggle + Paseo `addSidebarView`.** Register a separate custom sidebar view for Hermes Chats.
   - *Tradeoffs:* Paseo `0.20.3` switches sidebar views inside `Settings > Sidebar` rather than via a one-click sidebar tab, adding friction when bouncing between Workspaces and Bots.

**Why Approach 1 was chosen:** The user selected Approach 1 to get fast one-click toggling in both the in-screen Chats rail and Paseo's sidebar without trips to Settings.

## 5. Architecture and Component Design

### 5.1 Shared Contracts (`shared/contracts.ts`, `shared/types.ts`)

Extend `BotEntrySchema` with optional, backward-compatible fields:
- `description: z.string().nullable().optional()`
- `preview: z.string().nullable().optional()`
- `lastActiveAt: z.string().nullable().optional()`
- `hasAvatar: z.boolean().optional()`
- `avatarDataUrl: z.string().nullable().optional()`

Extend `GroupRoomSummarySchema` with optional, backward-compatible fields:
- `preview: z.string().nullable().optional()`

All new fields are optional so existing server/client tests and partial payloads stay valid without breaking RPC schema validation.

### 5.2 Server: Avatar Sync, Caching, and Preview Enrichment

1. **Protocol parsing (`server/hermes/protocol.ts`):**
   - Extend `RawProfileSessionSchema` with `preview: z.string().nullable().optional()`.
   - Extend `RawProfileRowSchema` with `description: z.string().nullable().optional()`, `has_avatar: z.boolean().nullable().optional()`, and `ui_meta_revisions: z.record(z.string(), z.unknown()).nullable().optional()`.
   - Populate `description`, `preview` (prefer `canonical_session.preview`, fallback `last_session.preview`), `lastActiveAt` (ISO string from `canonical_session.last_active` or `last_session.last_active`), and `hasAvatar` inside `parseProfilesList`.
   - Export `parseProfileAssetResult(raw: unknown): string | null`:
     - Validates `{ found: boolean, mime?: string | null, size?: number | null, data?: string | null }`.
     - Returns `null` when `!found` or `data` is empty.
     - Enforces MIME allowlist (`image/png`, `image/jpeg`, `image/jpg`, `image/webp`, `image/gif`; rejects `image/svg+xml` and non-image MIME types).
     - Accepts either a full `data:image/...;base64,...` URL (validating prefix MIME against allowlist) or raw base64 wrapped with the validated `mime`.
     - Rejects payloads exceeding `262_144` characters (~192 KB decoded) by returning `null` so snapshots stay fast.
   - Export `extractProfileAvatarRevision(rawRow: unknown): string` (builder's call: stable string fingerprint from `has_avatar` plus `ui_meta_revisions` when present) or pass `avatarRevision` alongside `listProfiles` so cache invalidation reacts if a bot's avatar changes on Hermes.

2. **Gateway RPC (`server/hermes/client.ts`):**
   - Add `getProfileAsset(profile: string, asset: string = "avatar"): Promise<string | null>` calling `sendRpc("profiles.get_asset", { name: profile, asset })` and parsing through `parseProfileAssetResult`.
   - Add optional `getProfileAsset?(profile: string, asset?: string): Promise<string | null>` to `HermesClientLike` in `index.server.ts`.

3. **Avatar cache in `index.server.ts`:**
   - Per-client `Map<string, { dataUrl: string | null; fetchedAt: number; hadAvatar: boolean }>` cleared automatically when the active client swaps or disconnects (`disposeActiveClient`).
   - Cache TTL (builder's call, proposed defaults): 5 minutes for successful fetches (`dataUrl !== null` or confirmed `found: false`), 60 seconds after transient RPC errors so recovery happens quickly without spamming Hermes.
   - During `refreshBots(client)`:
     - If `bot.hasAvatar === false`, set `avatarDataUrl: null` without calling `getProfileAsset`.
     - If cached and fresh, reuse `cached.dataUrl`.
     - Otherwise fetch via `client.getProfileAsset?.(bot.profile, "avatar")` inside `Promise.allSettled` so a single avatar failure never fails roster refresh.
     - Fetch avatars for both served and unserved profiles when `hasAvatar !== false` (unserved profiles still appear dimmed in the inbox rail and sidebar).

4. **Group preview enrichment (`server/relay/coordinator.ts`, `index.server.ts`):**
   - Add `setGroupPreview(roomId: string, preview: string | null, updatedAt?: string)` on `RelayCoordinator` (stored in a `groupPreviews` map merged in `getSnapshot()` so `setGroups()` roster refreshes do not wipe live previews).
   - When `refreshGroups` or `refreshSingleRoom` receives `groups.log`, compute the latest `kind === "message"` entry's compact preview (`@${sender}: ${text}` or `You: ${text}` normalized to single-line, capped at 120 chars) and update the coordinator. Fallback in UI when `preview` is absent: `room.topic` or member handles.

### 5.3 Client: UI Preferences Store (`client/models/ui-prefs-store.ts`)

Lightweight module-level external store (subscribed via `useSyncExternalStore`, zero DOM/`localStorage` dependencies so it works identically on Web, Desktop, iOS, and Android):
- `paseoSidebarExpanded: boolean` — default `true` (bots and groups immediately visible in Paseo's sidebar on first load; one click on the chevron collapses the whole Hermes list).
- `inboxRailVisibleWide: boolean` — default `true` (Variation 08 Chats rail open by default on wide screens; toggled by the header `PanelLeft` button and preserved across Bot ↔ Group switches).
- `workersDrawerOpenWide: boolean` — default `false` (chat takes center stage because approvals appear inline; clicking `Workers` opens the right drawer and persists across switches).

Compact layout (`layout.compact === true`) keeps mutually exclusive local panel state per screen: default shows the chat thread (`"chat"`), tapping the left toggle opens `"inbox"`, tapping `Workers` opens `"workers"`, and picking a chat from `"inbox"` automatically returns to `"chat"`.

### 5.4 Client: Synced Avatar Components (`client/components/BotAvatar.tsx`)

- **`BotAvatar`:**
  - Props: `profile`, `title`, `avatarDataUrl`, `size`, `statusTone?: "online" | "running" | "waiting" | "offline"`, `theme`.
  - Renders a circular container (`borderRadius: size / 2`) with `<Image source={{ uri: avatarDataUrl }} style={{ width: size, height: size, borderRadius: size / 2 }} onError={...} />`.
  - Tracks failed image URIs per render so a bad image falls back cleanly to a deterministic theme-friendly initial pill (`title[0]` or `profile[0]`).
  - Optional status indicator dot at bottom-right with a border matching the surrounding surface.
- **`GroupAvatarStack`:**
  - Props: `members`, `botsByProfile`, `size`, `theme`.
  - When `members.length >= 2`, renders two diagonally overlapping circular `BotAvatar`s (sized ~68% of `size`) for the first two members.
  - When `members.length === 1`, renders that member's `BotAvatar`.
  - When `members.length === 0`, renders `<Icon name="Users" />`.
- **Memoized `SidebarRow` / `WorkspaceRowBadge` icon factories:**
  - `getBotIconComponent(profile, title, avatarDataUrl, theme)` and `getGroupIconComponent(members, botsByProfile, theme)` cache component functions in a bounded LRU/Map keyed by visual inputs (`avatarDataUrl`, `initial`, `surfaceBorder`, `accentColor`) so Paseo's `SidebarRow` and `WorkspaceRowBadge` do not unmount and flicker `<Image>` on every snapshot update.

### 5.5 Client: Collapsible Paseo Sidebar (`client/components/SidebarRows.tsx`)

Render order inside `addSidebarHeaderItem("hermes-bots")`:
1. `Needs You` `SidebarRow` (`icon="Bell"`, warning badge when `totalCount > 0`, connection error dot when offline/error).
2. `Hermes Chats` toggle `SidebarRow`:
   - `icon`: primary served bot's synced avatar component (or `"Bot"` fallback).
   - `label`: `"Hermes Chats"`.
   - `onPress`: opens the Unified Messenger Inbox (`openScreen({ screenId: "bot-chat", params: { profile: defaultBotProfile } })` when a bot exists, else `needs-you`).
   - `trailing`: compact cluster containing a summary badge (if collapsed and any bot/group has waiting items, shows the amber waiting badge; if connecting/offline with zero bots, shows `"connecting"` / `"offline"`) plus a dedicated `<Pressable>` chevron button (`<Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={14} />`, `accessibilityLabel={expanded ? "Collapse Hermes chats" : "Expand Hermes chats"}`) that toggles `paseoSidebarExpanded`.
3. When `paseoSidebarExpanded` is `true`:
   - `<SidebarSeparator />` + Group Chat rows using `getGroupIconComponent` as `icon`, `#roomName` label, and waiting/running/unread trailing badge.
   - `<SidebarSeparator />` + Served Bot rows (then dimmed unserved Bot rows) using `getBotIconComponent` as `icon`, bot title label, and waiting/running/unread/offline trailing badge.
4. `WorkspaceBadge.tsx` (`HermesWorkspaceBadge`):
   - Passes the owning bot's `getBotIconComponent` to `WorkspaceRowBadge` when `avatarDataUrl` is available, falling back to `"Bot"`.

### 5.6 Client: Unified Messenger Inbox Shell (`client/components/MessengerShell.tsx` + `client/components/MessengerInboxRail.tsx`)

Shared layout component used by both `BotChatScreen` and `GroupChatScreen`:
- **Three-zone responsive layout:**
  1. Left (collapsible): `MessengerInboxRail` (`width: 264`, `minWidth: 230`, `maxWidth: "32%"` on wide; full pane on compact when `"inbox"` active).
  2. Center: Active conversation column (clean header + chat timeline + floating pill composer).
  3. Right (collapsible, default closed): `RelayPane` (`width: 360`, `minWidth: 290`, `maxWidth: "38%"` on wide; full pane on compact when `"workers"` active).
- **`MessengerInboxRail`:**
  - Header: `"Teammates"` title + live count pill + filter `<TextInput>` (`placeholder="Filter bots or rooms..."`).
  - Lists **Bots** (served first, dimmed unserved below) and **Group Chats**, filtered case-insensitively by title, `@profile`, `#roomName`, or member handle.
  - Each Bot item displays: 36px `BotAvatar` with presence dot, bold bot title, compact timestamp (`formatShortTimestamp(bot.lastActiveAt)`), 1-line truncated preview (`bot.preview || bot.description || "Bot Chat"`), and amber waiting pill / accent running dot / muted unread pill.
  - Each Group item displays: 36px `GroupAvatarStack`, bold `#roomName`, compact timestamp (`formatShortTimestamp(group.updatedAt)`), 1-line truncated preview (`group.preview || group.topic || member summary`), and waiting/running/unread badge.
  - Clicking a Bot opens `bot-chat` (`openScreen({ screenId: "bot-chat", params: { profile } })`); clicking a Group opens `group-chat` (`openScreen({ screenId: "group-chat", params: { roomId, roomName } })`).

### 5.7 Client: Real Messenger Chat Timeline (`client/models/chat-timeline.ts`, `client/components/ChatTimeline.tsx`)

Pure view-model builder `buildBotTimelineItems(messages, options)` and `buildGroupTimelineItems(entries, inlineApprovalsById, options)`:
- **Date dividers:** Inserts `{ kind: "date_divider", id, label }` (`"Today"`, `"Yesterday"`, or `"MMM D"`) whenever the local calendar date changes between items (ignoring invalid/epoch timestamps).
- **Collapsible tool clusters (Bot Chat):** Groups consecutive `kind === "tool"` messages into `{ kind: "tool_cluster", id, tools, runningCount, failedCount, completedCount }`. Renders as a single rounded Perplexity-style pill (`<Icon name="Wrench" />`, summary like `"Used 4 tools"` or `"Running 1 tool · 3 done"`, chevron `ChevronRight`/`ChevronDown`). Clicking toggles expanded rows showing `toolName`, `summary`, and status badge. Clusters containing a currently `"running"` tool show an accent dot; failed clusters show a danger indicator.
- **Turn grouping:** Marks consecutive `assistant` messages (or consecutive same-sender `user` messages, or consecutive same-sender group messages) within 5 minutes as `grouped: true` so the avatar and sender header are suppressed for follow-up bubbles in the same cluster.
- **Windowed tail rendering:** Defaults to displaying the latest `80` timeline items (`visibleCount = 80`, reset when switching bot/session/room). When older items exist, renders a clean pill button at the top of the scroll view (`"Load earlier messages (N older)"`) that increases `visibleCount` by `80` while preserving readability.
- **Message bubble rendering (`ChatTimeline.tsx`):**
  - **User bubble (DM and Group):** Right-aligned (`alignSelf: "flex-end"`, `maxWidth: "78%"`), rounded messenger bubble (`borderRadius: 18`, `borderBottomRightRadius: 4`, `backgroundColor: theme.colors.accent`), rendered with selectable `<Text style={{ color: theme.colors.accentForeground }}>` so contrast is guaranteed across every Paseo theme (light, dark, and third-party themes). Subtle muted timestamp aligned below right.
  - **Bot bubble (DM and Group):** Left-aligned row with 32px synced `BotAvatar` (or 32px spacer when `grouped`), sender name + muted timestamp above, soft rounded bubble (`maxWidth: "82%"`, `backgroundColor: theme.colors.surface1`, `borderColor: theme.colors.border`, `borderRadius: 18`, `borderBottomLeftRadius: 4`) containing `<Markdown>{text}</Markdown>`. Streaming messages show a quiet `"Streaming..."` accent label.
  - **Group `@user` escalation:** Bot bubble gets a `statusDanger` border highlight and a `"Needs @user"` pill in the sender header.
  - **Handoff card:** Compact left-accented card showing the handing-off bot's synced `BotAvatar`, `"Handoff from @fromBot"` eyebrow, and `<Markdown>` body.
  - **Relay Sync pill:** Compact rounded pill (`<Icon name="CheckCircle2" />` + single-line summary + timestamp) in `statusSuccess` tint instead of a full-width card.
  - **System / Group status line:** Quiet centered muted status text with timestamp.
- **Inline Decision Cards inside the chat stream:**
  - `BotChatScreen` appends both `stream.pendingPrompts` (Hermes approvals/clarify) AND pending Paseo worker decisions owned by `selection.profile` (`paseo_permission`, `paseo_question`, `paseo_plan` from `snapshot.needsYou`) at the bottom of the chat timeline so every decision can be answered directly inside the conversation even while the right `Workers` drawer is closed.
  - `GroupChatScreen` continues rendering inline `approval_request` entries, trailing room approvals, and `@user` escalations, plus any pending Paseo worker decisions belonging to members of the active room.
  - `DecisionCard` adds a compact synced `BotAvatar` in its header badge for quick visual recognition across inline chat, `RelayPane`, and `NeedsYouScreen`.

### 5.8 Client: Clean Header, History Modal, and Floating Pill Composer

- **Chat Header (`BotChatScreen`, `GroupChatScreen`):**
  - Left cluster: `PanelLeft` / `PanelLeftClose` icon toggle button (toggles in-screen Chats rail) + synced `BotAvatar` with status dot (or `GroupAvatarStack` for groups) + bold title + `@profile` / member count + subtle subtitle line (`Bot Chat` or selected session title, or `N members` for groups). When Hermes connection is degraded/erroring, show a compact clickable warning dot/banner rather than a permanent `Connected` pill.
  - Right cluster:
    - Bot Chat: `History` button (`<Icon name="Clock" />` + active session count when > 1) opening Paseo's `<Modal title="Sessions">` listing `Bot Chat` pinned first plus all past sessions with formatted timestamps and unread badges. Replaces the cluttered horizontal 20-chip strip.
    - Group Chat: compact `Stop` and `Continue` buttons.
    - Both: `Workers` toggle button (`<Icon name="PanelRight" />`, shows linked worker count and highlights amber when any linked worker has `pendingCount > 0`).
- **Floating Pill Composer (`ChatComposer` in `ScreenChrome.tsx`):**
  - Rounded card container (`borderRadius: 20`, `backgroundColor: theme.colors.surface1`, `borderColor: theme.colors.border`) inset from screen edges on `surface0` background.
  - Multiline `<TextInput>` with `onKeyPress` Enter-to-send (sends when `key === "Enter"` and `!shiftKey` on non-mobile platforms; `Shift+Enter` inserts newline).
  - Compact bottom row inside the pill: horizontal `@mention` chips (each showing a tiny 14px `BotAvatar` when a matching bot exists) on the left, circular 32x32 accent Send button (`<Icon name="ArrowUp" />`) on the right.

## 6. What Is Left to the Builder

- Exact spacing tokens, border radii, deterministic fallback avatar palette colors, and short timestamp formatting rules (`HH:mm` today, `Yesterday`, `MMM D`).
- Choice of how `client/components/ScreenChrome.tsx` exports are split or retained so existing imports/tests stay clean.
- Exact cache TTL values and LRU cap for server avatar fetches and client icon component memoization.
- Unit test file layout and fixture shapes covering all new server and client modules.

## 7. Verification Plan

- `npx vitest run`: all existing tests plus new tests for `parseProfileAssetResult`, `profiles.list` metadata parsing, avatar cache hit/TTL/invalidation/error isolation, `RelayCoordinator` group preview persistence, `chat-timeline` grouping/tool-collapsing/date-dividers/windowing, `ui-prefs-store` toggles, and `MessengerInboxRail` filtering.
- `npm run typecheck`: both server (`tsconfig.json`) and client (`tsconfig.client.json`) typecheck with zero errors.
- Paseo client DOM/HTML audit regex on `client/`: zero matches.
- Live reload into `debian-0` (`paseo plugin reload paseo-hermes`), verifying:
  - `relay.get_snapshot` returns real `avatarDataUrl` (`data:image/png;base64,...`) and `preview` fields for live `zotDebian` bots and groups.
  - `getPluginCatalog()` client bundle compiles and loads cleanly with zero evaluation errors.
