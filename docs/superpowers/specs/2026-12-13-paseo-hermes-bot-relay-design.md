# Paseo and Hermes bot relay design

## Intent and why

You currently split daily engineering work across two separate applications. Hermes on `zotDebian` hosts your persistent teammate bots, including `default`, `poteto`, and `pr-bot`, while Paseo on `debian-0` runs your isolated Antigravity worktree coding sessions. Keeping those two runtimes connected currently requires switching between Hermes Desktop, Discord, and Paseo, plus maintaining external glue scripts such as `paseo-wait-read`, `paseo-permit-bridge`, `paseo-answer`, and the Hermes `paseo-agents` dashboard plugin.

This project brings a Perplexity Teammates and Devin Bots workflow inside Paseo itself through a standalone Paseo plugin named `paseo-hermes`. Hermes stays the live session host for every bot, preserving each bot's memory, skills, `SOUL.md`, routines, and bot-to-bot messaging without changes to Hermes. Paseo becomes the single control and relay interface over both systems at once, without modifying Paseo's own editor source code.

## Goals, non-goals, and anti-goals

### Goals

- Pin your live Hermes bot list, group chats, and a **Needs You** counter at the top of Paseo's normal **Workspaces** sidebar so native workspaces and bot badges stay intact.

- Relay each bot's live chat sessions inside Paseo, covering both the pinned `Bot Chat` and ordinary past sessions, with live streaming replies, message sending, and `@mention` handoffs.

- Relay Hermes group chats inside Paseo with speaker attribution, `@mentions`, `@user` escalations, and room approvals.

- Surface Paseo coding agents linked to a Hermes bot right beside that bot's chat, and show a unified **Needs You** inbox across both systems.

- Let you click **Allow**, **Deny**, approve or reject plans, or submit an `ask_question` answer directly inside Paseo's UI so Paseo resolves the coding agent immediately and sends a real sync update to the owning Hermes bot.

- Let you expand Paseo's native `AgentChat` inline for a linked coding worker or jump straight to that worker's Paseo workspace tab.

- Install cleanly through `paseo plugin install` using `@getpaseo/plugin` with zero forks or patches to Paseo or Hermes.

### Non-goals for version 1

- Routines and cron job editors. Existing Hermes routines continue running on Hermes without a Paseo UI.

- Kanban boards and Bot Board views. Work stays in Bot Chats, Paseo worktrees, and GitHub pull requests.

- Bot profile creation, deletion, model configuration, or `SOUL.md` editing.

- Bot Desktop headless Xfce VNC screens.

- Replacing Hermes as the bot runtime or migrating Hermes memory and skills into Paseo.

- Connecting to multiple Hermes machines or managing pools of standalone per-profile gateways.

### Anti-goals

- Breaking or replacing Paseo's native workspaces, worktrees, or coding agent tabs.

- Introducing another polling wrapper around the Paseo CLI when Paseo's plugin hooks already deliver real server events.

- Causing duplicate or conflicting bot sessions that fight Hermes Desktop or CLI viewers attached to the same live Hermes session.

- Auto-approving tool permissions on Paseo coding agents. Every permission, plan review, and `ask_question` pause still requires your explicit click.

## Constraints

- **No core editor forks.** All Paseo integration uses the installed `@getpaseo/plugin` SDK version `0.20.3` on `debian-0` (`srv_LFj_G7cnqIft`).

- **No Hermes core edits.** All Hermes communication uses Hermes's existing multi-viewer gateway transport and protocol on `zotDebian` (`hermes gateway tickets --serve` over SSH, `/api/profiles`, `/api/status`, `/api/sessions`, and canonical WebSocket JSON-RPC methods such as `session.resume`, `session.events.since`, `prompt.submit`, `approval.respond`, `clarify.respond`, `groups.list`, `groups.state`, `groups.log`, `groups.send`, `groups.stop`, `groups.continue`, and `groups.approve`).

- **Paseo sidebar API constraint.** In Paseo `0.20.3`, `addSidebarView` replaces Paseo's native workspace list and lacks `openScreen`. Using `addSidebarHeaderItem` keeps native workspaces and `addWorkspaceRowBadgeItem` visible and supports opening plugin screens directly.

- **Hermes sync API constraint.** Hermes has no passive note-append RPC. Sending a sync update to a Hermes bot uses `prompt.submit`, which triggers a real LLM turn on that bot.

- **Cross-platform Paseo client runtime.** Paseo client plugins render through React Native components (`react-native` and `@getpaseo/plugin/client/ui`) so they run on Paseo Desktop, Web, and Mobile.

- **Exact Paseo `ask_question` behavior.** Paseo's `Antigravity` provider has a known issue where `permit allow --input` can skip an answer and `permit deny --message` can leave an agent idle. Answering an `ask_question` request from the relay must ensure the worker receives the answer and resumes its turn cleanly.

- **Credential safety.** Hermes gateway tickets minted by `hermes gateway tickets --serve` are single-use credentials and must stay in plugin server memory only, never logged or exposed to the Paseo client bundle.

## Approaches considered

We evaluated three plugin architectures and dropped weaker options that either forked Paseo, wrapped single-session `hermes acp` (which omits Bot Mode and group chats), or retained CLI polling bridges.

### 1. Native Paseo UI with direct Hermes gateway bridge, selected

The plugin server runs inside the `debian-0` Paseo daemon, opens one live connection to `zotDebian`'s shared Hermes gateway via `hermes gateway tickets --serve` over SSH, and subscribes to Paseo's native `agent.permission.before`, `agent.permission.after`, `agent.turn.after`, and `agent.create.after` hooks. The plugin client pins **Needs You**, group chats, and bots at the top of Paseo's normal sidebar via `addSidebarHeaderItem`, opens full Bot Chat, Group Chat, and Needs You screens via `addScreen`, badges bot-owned workspaces via `addWorkspaceRowBadgeItem`, and embeds Paseo's real `AgentChat` inside the Relay pane.

- **Tradeoffs.** Takes more upfront UI code in React Native primitives than plain HTML, and requires implementing a focused TypeScript client for Hermes's WebSocket JSON-RPC subset. In return, it keeps Paseo's native Workspaces sidebar intact, embeds Paseo's real `AgentChat` inline, inherits Paseo's dark and light themes, works on Desktop, Web, and Mobile, and never fights Paseo's coding-provider lifecycle.

### 2. Paseo sidebar with an `HtmlFrame` for chat and relay

Uses the same plugin server and sidebar rows, but renders the Bot Chat, Group Chat, and Relay panel inside Paseo's sandboxed `HtmlFrame` using HTML and CSS.

- **Tradeoffs.** Faster to build dense web layouts, but `HtmlFrame` cannot embed Paseo's native `AgentChat` component inline, requires opening separate tabs to inspect raw worker streams, and degrades mobile interaction and native keyboard shortcuts.

### 3. Hybrid custom Paseo provider for bot chats plus plugin UI for groups and relay

Registers Hermes bots via `server.registerProvider` so 1-on-1 Bot Chats reuse Paseo's built-in chat tab, while a plugin UI handles the sidebar, Group Chats, and an `addAgentPanel` Relay side panel.

- **Tradeoffs.** Reuses Paseo's built-in chat composer for 1-on-1 bot chats, but Paseo's provider contract assumes workspace-scoped turns driven by user prompts. Hermes Bot Chats live outside workspaces and receive unsolicited bot-to-bot handoffs, so forcing them into a coding provider creates fragile lifecycle mismatches while still requiring custom UI for group chats.

### Selection rationale

You selected **Approach 1** because it delivers the split Bot Chat and Paseo Relay workflow natively inside Paseo, embeds live coding sessions beside `poteto`, and keeps both runtimes cleanly decoupled.

## System architecture

Two principles shape the module boundaries below. Following **Model the Domain**, every stateful flow uses explicit discriminated unions and pure state reducers instead of scattered booleans. Following **Boundary Discipline**, external wire parsing and error handling stay at the Hermes transport edge and the Paseo SDK edge, while internal state coordination runs on validated domain types.

### Server modules inside the `debian-0` Paseo daemon

The server entry point `index.server.ts` registers plugin settings (`registerSettings`), typed Zod RPC and subscription handlers (`handle`), and Paseo lifecycle hooks (`addHook`). Server state initializes immediately when the plugin loads so hooks and linking work headlessly before any client UI opens.

1. **Hermes gateway transport (`server/hermes/transport.ts`).** Connects to one shared multiplexed Hermes gateway on `zotDebian` (with a local `hermes gateway tickets --serve` mode available in settings for local testing). For `zotDebian`, spawns one SSH tunnel forwarding the remote Hermes gateway loopback port alongside one long-lived `ssh zotDebian hermes gateway tickets --serve` child process that mints host-scoped `interactive` WebSocket tickets and `native-http` HTTP tickets on demand. Reconnects with exponential backoff and re-attaches active viewer subscriptions after reconnect.

2. **Hermes protocol adapter (`server/hermes/client.ts`).** Translates Hermes HTTP and WebSocket JSON-RPC frames at the boundary into validated domain types across four protocol slices:

- Profile roster discovery via `/api/profiles` and `/api/status` (`gateway_shared_with`), identifying each bot's name, friendly title, avatar metadata, and whether the shared gateway serves it. Profiles discovered in `/api/profiles` that are absent from `gateway_shared_with` appear dimmed and read-only as offline rather than opening extra SSH tunnels (agent call).

- Session listing and live streaming via `/api/sessions`, `session.resume`, `session.events.since`, `prompt.submit`, `approval.respond`, and `clarify.respond`. Identifies each bot's canonical session where `title === "Bot Chat"`.

- Group chat rooms via `groups.list`, `groups.state`, `groups.log`, `groups.send`, `groups.stop`, `groups.continue`, `groups.approve`, and the `groups.changed` push event.

- Attention tracking, extracting pending Hermes-native approvals or clarifications, pending room approvals, and client-detected `@user` group mentions (`/@user\b/i` since the user's last message in that room).

3. **Paseo relay bridge (`server/relay/paseo-bridge.ts`).** Uses `PluginServerContext.addHook` and `PaseoApi` directly inside the `debian-0` daemon with zero CLI polling:

- Listens to `agent.create.after`, `agent.turn.before`, `agent.turn.after`, `agent.permission.before`, `agent.permission.after`, and `agent.archive.after`.

- Hydrates active Paseo agents and pending permissions on plugin startup from `PaseoApi` so restarts never lose track of running workers.

- Resolves tool permissions (`kind: "tool"`, `"mode"`, `"other"`) and plan reviews (`kind: "plan"`) via `paseo.agents.ref(agentId).respondToPermission(...)`, preserving provider-defined `AgentPermissionAction` ids when present.

- Resolves `ask_question` requests (`kind: "question"`) by delivering the chosen options or custom answer to the Paseo worker and ensuring the worker resumes a turn, using the verified answer path or `deny` plus `sendPrompt` fallback if the `Antigravity` provider stalls on `updatedInput`.

4. **Relay coordinator (`server/relay/coordinator.ts`).** Pure domain store and event router combining Hermes state and Paseo worker state:

- **Worker-to-bot linking.** Checks the Paseo agent's `labels["hermes-bot"]` first. Any active `debian-0` coding agent without a `hermes-bot` label automatically links to the configured fallback owner bot (`poteto` by default). Workspaces display `addWorkspaceRowBadgeItem` using this same resolved owner.

- **Unified Needs You queue.** Orders every waiting `NeedsYouItem` by creation timestamp across Paseo tool permissions, Paseo `ask_question` prompts, Paseo plan reviews, Hermes bot approvals or clarifications, Hermes group room approvals, and group `@user` escalations.

- **Decision sync to Hermes on every click.** Whenever a decision resolves on a linked Paseo worker (whether `Allow`, `Deny`, plan approval or rejection, or `ask_question` answer), the coordinator sends a concise structured sync message via `prompt.submit` into the owning bot's canonical `Bot Chat`. Resolutions are deduplicated by `requestId` in memory so clicking inside the Relay pane (which triggers both the RPC handler and `agent.permission.after`) posts exactly one sync message, and decisions clicked inside Paseo's native workspace tab or embedded `AgentChat` also sync once (agent call).

### Core domain data shapes

```ts
type ConnectionStatus =
	| { kind: "disconnected" }
	| { kind: "connecting"; attempt: number }
	| { kind: "connected"; connectedAt: string }
	| { kind: "error"; message: string; retryAt: string | null };

type BotEntry = {
	connectionId: string;
	profile: string;
	title: string;
	served: boolean;
	canonicalSessionId: string | null;
	isRunning: boolean;
	unreadCount: number;
	waitingCount: number;
	sessions: readonly BotSessionSummary[];
};

type BotSessionSummary = {
	connectionId: string;
	profile: string;
	sessionId: string;
	title: string;
	isCanonicalBotChat: boolean;
	updatedAt: string;
	isRunning: boolean;
	unreadCount: number;
};

type WorkerLink = {
	agentId: string;
	workspaceId: string;
	botProfile: string;
	linkSource: "label" | "default_fallback";
	title: string | null;
	branch: string | null;
	model: string | null;
	status: "initializing" | "idle" | "running" | "error" | "closed";
	diffStat: { additions: number; deletions: number } | null;
	pendingCount: number;
};

type NeedsYouItem =
	| {
			id: string;
			kind: "paseo_permission";
			agentId: string;
			workspaceId: string;
			requestId: string;
			botProfile: string;
			title: string;
			commandOrDetail: string;
			actions: ReadonlyArray<{
				id: string;
				label: string;
				behavior: "allow" | "deny";
			}>;
			createdAt: string;
	  }
	| {
			id: string;
			kind: "paseo_question";
			agentId: string;
			workspaceId: string;
			requestId: string;
			botProfile: string;
			title: string;
			questions: ReadonlyArray<{
				question: string;
				options: ReadonlyArray<{ label: string; description?: string }>;
				multiSelect: boolean;
			}>;
			createdAt: string;
	  }
	| {
			id: string;
			kind: "paseo_plan";
			agentId: string;
			workspaceId: string;
			requestId: string;
			botProfile: string;
			title: string;
			planMarkdown: string;
			actions: ReadonlyArray<{
				id: string;
				label: string;
				behavior: "allow" | "deny";
				intent?: "implement" | "implement_resume" | "dismiss";
			}>;
			createdAt: string;
	  }
	| {
			id: string;
			kind: "hermes_prompt";
			connectionId: string;
			profile: string;
			sessionId: string;
			promptId: string;
			promptKind: "approval" | "clarify";
			summary: string;
			createdAt: string;
	  }
	| {
			id: string;
			kind: "group_approval";
			connectionId: string;
			roomId: string;
			roomName: string;
			approvalId: string;
			memberProfile: string;
			commandOrDetail: string;
			createdAt: string;
	  }
	| {
			id: string;
			kind: "group_escalation";
			connectionId: string;
			roomId: string;
			roomName: string;
			seq: number;
			sender: string;
			summary: string;
			createdAt: string;
	  };
```

### Client UI inside Paseo

The client entry point `index.client.tsx` registers four Paseo plugin surfaces built with React Native primitives and `@getpaseo/plugin/client/ui`.

1. **Pinned sidebar rows (`addSidebarHeaderItem`).** Sits at the top of Paseo's normal **Workspaces** sidebar while preserving native workspaces below it. Renders compact `SidebarRow` items separated by `SidebarSeparator`:

- **Needs You** row with live count badge; clicking opens the **Needs You** screen via `openScreen`.

- One row per active Hermes group chat (such as `#eng-delivery`) with attention badge; clicking opens the **Group Chat** screen.

- One row per served Hermes bot (such as `poteto`, `default`, `pr-bot`) with live busy or waiting count badge; clicking opens that bot's **Bot Chat** screen. Unserved profiles appear dimmed at the bottom or inside an overflow row.

2. **Bot Chat and Group Chat screen (`addScreen`).** Opens full-screen inside Paseo when a bot or group row is clicked:

- **Top header.** Displays bot or room identity, live Hermes connection badge (`zotDebian`), a **session picker** on bot screens to switch between the pinned `Bot Chat` and that bot's ordinary past chat sessions, and a **Hide / Show Relay** toggle.

- **Center chat pane.** Live streaming transcript rendered with Paseo's `Markdown` component, distinct banners for bot-to-bot handoffs, Paseo relay sync confirmations, and `@mention` highlights. Bottom composer provides quick `@bot` mention chips and sends messages straight to Hermes (`prompt.submit` for bot chats, `groups.send` for group chats).

- **Right Paseo Relay pane.** Docked beside the chat on wide screens and toggleable into a full-width sheet or drawer on compact mobile widths. On a bot screen, lists all `WorkerLink` agents owned by that bot; on a group chat screen, lists all `WorkerLink` agents owned by any member bot in that room (agent call). Each worker card displays branch, model, diff stat, live status badge, inline clickable decision cards (tool permissions, `ask_question` option pickers plus custom input, and expandable Markdown plan reviews with provider action buttons), an **Open Workspace Tab** button (`navigation.openAgent`), and a **Show Live AgentChat** toggle. Expanding **Show Live AgentChat** replaces the Relay pane body with Paseo's real `<AgentChat agentId={...} />` for that single active worker behind a **Back to workers** header bar so the conversation gets full height (agent call).

3. **Needs You inbox screen (`addScreen`).** Full-width queue of every waiting `NeedsYouItem` across Hermes and Paseo:

- Paseo tool permissions, `ask_question` prompts, plan reviews, Hermes bot approvals or clarifications, and Hermes group approvals (`groups.approve`) are actionable inline in one click, with a secondary button to open the owning bot or room.

- Group `@user` escalations (`group_escalation`) offer an **Open Room** button that jumps straight to the group chat composer and a **Dismiss** button, and also clear automatically as soon as you post in that room (agent call).

4. **Workspace owner badges (`addWorkspaceRowBadgeItem`).** Marks bot-owned workspaces in Paseo's native **Workspaces** list with the owning bot's name (`poteto`, etc.) and warning tone whenever that workspace has a pending permission or question.

### Plugin settings and configuration

Registered via `server.registerSettings` and rendered through `addSettingsScreen`:

- Hermes gateway transport mode (`ssh` default targeting `zotDebian`, or `local`), SSH host alias, and optional SSH command overrides.

- Default owner bot profile for untagged `debian-0` Paseo agents (`poteto` by default) and the explicit label key (`hermes-bot` by default).

- Toggle to include or exclude `Allow Once` clicks in Hermes sync messages (default `true`, matching your decision to sync on every click).

## Decisions made vs agent calls

### Explicitly decided by you

- Hermes remains the real live session host on `zotDebian` inside one shared multiplexed gateway and keeps running unchanged.

- Paseo acts as the unified relay UI coordinating both Hermes bots and Paseo coding agents simultaneously, without modifying Paseo's editor core.

- Bots, group chats, and **Needs You** pin at the top of Paseo's normal **Workspaces** sidebar via `addSidebarHeaderItem` so native workspaces and workspace badges stay intact.

- Version 1 relays the bot list, bot chat sessions, and group chats, plus linked Paseo worker visibility and clickable approvals. Routines, kanban, bot creation or editing, and Bot Desktop stay out of version 1.

- Tool permissions, plan reviews, and `ask_question` prompts are clicked and answered inside Paseo's UI, and every click (including **Allow Once**) sends a real follow-up sync message (`prompt.submit`) to the owning Hermes bot.

- Untagged active `debian-0` coding agents link automatically to `poteto` until explicit `hermes-bot` labels are added.

- Implementation follows **Approach 1** (native Paseo React Native UI with direct Hermes gateway WebSocket bridge).

### Agent calls made to keep the plan unambiguous

- **Canonical Bot Chat as the sync target.** Paseo worker decision sync messages always post to the owning bot's canonical `Bot Chat` rather than trying to infer an ordinary side session or group room, and deduplicate per `requestId` so decisions resolved inside Paseo's native workspace tab or embedded `AgentChat` also sync exactly once.

- **Unserved Hermes profiles.** Profiles listed by `/api/profiles` that are not in `gateway_shared_with` appear dimmed and read-only instead of spawning separate per-profile SSH tunnels.

- **Group chat Relay pane contents.** When viewing a group chat, the Relay pane shows Paseo workers owned by any member bot of that room.

- **Inline `AgentChat` focus.** Clicking **Show Live AgentChat** on a worker expands that one worker into the full Relay pane body with a **Back to workers** header rather than nesting multiple tiny chat boxes inside cards.

- **Inline Needs You actions.** Paseo plan reviews (`paseo_plan`) and Hermes room approvals (`group_approval`) render inline with full controls in **Needs You**, while `@user` escalations (`group_escalation`) provide **Open Room** and **Dismiss** and clear automatically when you reply in the room.

- **Discord and `paseo-permit-bridge` coexistence.** The plugin does not disable existing Hermes or Discord notification bridges; resolving a permission in Paseo fires `agent.permission.after` naturally so external mirrors stay consistent.

## What is left to the builder

- Exact Zod schema definitions for the shared plugin RPC and subscription contracts in `shared/contracts.ts`.

- Exact TypeScript project scaffold via `paseo plugin init`, build and typecheck scripts, and unit test runner configuration.

- Internal SSH tunnel supervision details (local ephemeral port selection, socket health checks, ticket renewal on 401 or WebSocket reconnect, and graceful child-process teardown on plugin unload).

- React Native styling tokens mapped from `PluginTheme.colors` for compact mobile widths versus wide desktop split layouts.

- Exact live verification of Paseo's `ask_question` resolution sequence against `Antigravity` (`paseo.agents.ref(id).respondToPermission` versus `deny` plus `sendPrompt` fallback) during implementation.
