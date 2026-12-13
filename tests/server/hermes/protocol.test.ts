import { describe, expect, it } from "vitest";
import {
  BotEntrySchema,
  BotSessionSummarySchema,
  ChatMessageSchema,
  GroupLogEntrySchema,
  GroupRoomSummarySchema,
  NeedsYouItemSchema,
  SessionStreamEventSchema,
} from "../../../shared/contracts.js";
import {
  BOT_CHAT_TITLE,
  HermesProtocolError,
  MAX_AVATAR_DATA_URL_CHARS,
  hasUserEscalationMention,
  parseGroupCreateResult,
  parseGroupLog,
  parseGroupsList,
  parseProfileAssetResult,
  parseProfilesList,
  parseSessionCreateResult,
  parseSessionResumeSnapshot,
  parseSessionStreamFrame,
  parseSessionsList,
  stripCodeBlocks,
} from "../../../server/hermes/protocol.js";

describe("Hermes protocol parsers", () => {
  describe("parseProfilesList", () => {
    it("parses served and unserved profiles without throwing when servedProfiles is given", () => {
      const raw = {
        bot_mode_protocol: true,
        install_id: "install:zot",
        profiles: [
          {
            name: "poteto",
            path: "/home/user/.hermes/profiles/poteto",
            is_default: false,
            display_name: "Poteto",
            canonical_session: {
              id: "sess-root-1",
              resolved_id: "sess-tip-2",
              title: "Bot Chat",
              last_active: 1793978900,
              running: true,
            },
            last_session: {
              id: "sess-other",
              title: "Refactor",
              last_active: 1793978800,
            },
          },
          {
            name: "pr-bot",
            path: "/home/user/.hermes/profiles/pr-bot",
            display_name: "PR Reviewer",
            canonical_session: null,
            last_session: null,
          },
          {
            name: "parked-researcher",
            path: "/home/user/.hermes/profiles/parked-researcher",
            display_name: "",
            description: "Sleeps until woken",
          },
        ],
      };

      const entries = parseProfilesList(raw, "zotDebian", ["poteto", "pr-bot"]);
      expect(entries).toHaveLength(3);
      expect(BotEntrySchema.array().parse(entries)).toEqual(entries);

      expect(entries[0]).toEqual({
        connectionId: "zotDebian",
        profile: "poteto",
        title: "Poteto",
        served: true,
        canonicalSessionId: "sess-tip-2",
        isRunning: true,
        unreadCount: 0,
        waitingCount: 0,
        lastActiveAt: new Date(1793978900 * 1000).toISOString(),
        sessions: [],
      });

      expect(entries[1]).toEqual({
        connectionId: "zotDebian",
        profile: "pr-bot",
        title: "PR Reviewer",
        served: true,
        canonicalSessionId: null,
        isRunning: false,
        unreadCount: 0,
        waitingCount: 0,
        sessions: [],
      });

      expect(entries[2]).toEqual({
        connectionId: "zotDebian",
        profile: "parked-researcher",
        title: "parked-researcher",
        served: false,
        canonicalSessionId: null,
        isRunning: false,
        unreadCount: 0,
        waitingCount: 0,
        description: "Sleeps until woken",
        sessions: [],
      });
    });

    it("extracts description, hasAvatar, collapsed preview (canonical preferred over last_session), and ISO lastActiveAt", () => {
      const longCanonicalPreview = `  First line\n\tsecond   line   ${"x".repeat(200)}  `;
      const raw = {
        profiles: [
          {
            name: "poteto",
            display_name: "Poteto",
            description: "  Lead coordinator  ",
            has_avatar: true,
            ui_meta_revisions: { avatar: 4 },
            canonical_session: {
              id: "sess-c",
              preview: longCanonicalPreview,
              last_active: 1793978900,
              message_count: 42,
            },
            last_session: {
              id: "sess-l",
              preview: "Fallback preview should not win",
              last_active: 1793978000,
            },
          },
          {
            name: "pr-bot",
            has_avatar: false,
            canonical_session: {
              id: "sess-c2",
              preview: "   \n  ",
            },
            last_session: {
              id: "sess-l2",
              preview: "  Reviewing   PR\n#188  ",
              last_active: 1793978800,
            },
          },
        ],
      };

      const entries = parseProfilesList(raw, "zotDebian");
      expect(BotEntrySchema.array().parse(entries)).toEqual(entries);

      expect(entries[0]).toMatchObject({
        profile: "poteto",
        description: "Lead coordinator",
        hasAvatar: true,
        lastActiveAt: new Date(1793978900 * 1000).toISOString(),
      });
      expect(entries[0].preview).toBeDefined();
      expect(entries[0].preview?.startsWith("First line second line ")).toBe(true);
      expect(entries[0].preview?.length).toBeLessThanOrEqual(160);
      expect(entries[0].preview).not.toContain("\n");

      expect(entries[1]).toMatchObject({
        profile: "pr-bot",
        hasAvatar: false,
        preview: "Reviewing PR #188",
        lastActiveAt: new Date(1793978800 * 1000).toISOString(),
      });
    });

    it("infers served status from session fields when servedProfiles is omitted", () => {
      const raw = {
        profiles: [
          {
            name: "default",
            is_default: true,
            canonical_session: { id: "bot-chat-default" },
          },
          {
            name: "ops",
            last_session: { id: "ops-last" },
          },
          {
            name: "parked-a",
          },
          {
            name: "parked-b",
            canonical_session: null,
            last_session: null,
          },
        ],
      };

      const entries = parseProfilesList(raw, "zotDebian");
      expect(entries.map((entry) => [entry.profile, entry.served, entry.canonicalSessionId])).toEqual([
        ["default", true, "bot-chat-default"],
        ["ops", true, null],
        ["parked-a", false, null],
        ["parked-b", false, null],
      ]);
    });

    it("rejects malformed top-level profiles payloads", () => {
      expect(() => parseProfilesList(null, "zotDebian")).toThrow(HermesProtocolError);
      expect(() => parseProfilesList({ ok: true }, "zotDebian")).toThrow(HermesProtocolError);
    });
  });

  describe("parseSessionsList", () => {
    it("pins Bot Chat first and sorts ordinary sessions by updatedAt descending", () => {
      const raw = {
        object: "list",
        data: [
          {
            id: "old-chat",
            title: "Earlier Debugging",
            last_active: 1700000100,
            is_active: false,
            unread: false,
          },
          {
            id: "newest-chat",
            title: "Latest Fix",
            last_active: 1700000500,
            is_active: true,
            unread: true,
          },
          {
            id: "canonical-1",
            title: BOT_CHAT_TITLE,
            last_active: 1700000050,
            is_active: false,
          },
        ],
      };

      const sessions = parseSessionsList(raw, "zotDebian", "poteto");
      expect(BotSessionSummarySchema.array().parse(sessions)).toEqual(sessions);
      expect(sessions.map((item) => item.sessionId)).toEqual([
        "canonical-1",
        "newest-chat",
        "old-chat",
      ]);
      expect(sessions[0].isCanonicalBotChat).toBe(true);
      expect(sessions[1].isCanonicalBotChat).toBe(false);
      expect(sessions[1].isRunning).toBe(true);
      expect(sessions[1].unreadCount).toBe(1);
    });

    it("supports canonical session.list payloads with session_id and last_active_at", () => {
      const raw = {
        scope: "stored",
        sessions: [
          {
            session_id: "s-ord",
            id: "s-ord",
            title: "Side thread",
            started_at: 1700000000,
            last_active_at: 1700000200,
            running: false,
          },
          {
            session_id: "s-bot",
            id: "s-bot",
            title: "Bot Chat",
            started_at: 1700000000,
            last_active_at: 1700000100,
            running: true,
          },
        ],
      };

      const sessions = parseSessionsList(raw, "local", "default");
      expect(sessions.map((s) => s.sessionId)).toEqual(["s-bot", "s-ord"]);
      expect(sessions[0].isRunning).toBe(true);
    });

    it("extracts trimmed single-line preview capped at 160 chars and messageCount", () => {
      const longPreview = `  Line one\n\nline two  ${"a".repeat(200)}`;
      const raw = {
        sessions: [
          {
            session_id: "s-1",
            title: "Long preview thread",
            last_active_at: 1700000200,
            preview: longPreview,
            message_count: 17,
          },
          {
            session_id: "s-2",
            title: "Empty preview thread",
            last_active_at: 1700000100,
            preview: "   \n\t  ",
            message_count: 0,
          },
          {
            session_id: "s-3",
            title: "Legacy thread",
            last_active_at: 1700000050,
            preview: null,
            message_count: -5,
          },
        ],
      };

      const sessions = parseSessionsList(raw, "zotDebian", "poteto");
      expect(BotSessionSummarySchema.array().parse(sessions)).toEqual(sessions);
      expect(sessions[0].messageCount).toBe(17);
      expect(sessions[0].preview?.startsWith("Line one line two ")).toBe(true);
      expect(sessions[0].preview?.length).toBeLessThanOrEqual(160);
      expect(sessions[0].preview).not.toContain("\n");

      expect(sessions[1].preview).toBeUndefined();
      expect(sessions[1].messageCount).toBe(0);

      expect(sessions[2].preview).toBeUndefined();
      expect(sessions[2].messageCount).toBeUndefined();
    });
  });

  describe("parseProfileAssetResult", () => {
    it("returns valid data URL directly when found is true and MIME is allowlisted", () => {
      const dataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
      expect(
        parseProfileAssetResult({
          found: true,
          mime: "image/png",
          size: 16,
          data: dataUrl,
        }),
      ).toBe(dataUrl);

      expect(
        parseProfileAssetResult({
          found: true,
          data: "data:image/jpg;base64,AAAA",
        }),
      ).toBe("data:image/jpg;base64,AAAA");
    });

    it("wraps raw base64 with validated allowlisted MIME types", () => {
      expect(
        parseProfileAssetResult({
          found: true,
          mime: "image/webp",
          data: "UklGRg==",
        }),
      ).toBe("data:image/webp;base64,UklGRg==");

      expect(
        parseProfileAssetResult({
          found: true,
          mime: "image/jpeg",
          data: "/9j/4AAQ",
        }),
      ).toBe("data:image/jpeg;base64,/9j/4AAQ");

      expect(
        parseProfileAssetResult({
          found: true,
          mime: "image/gif",
          data: "R0lGODlh",
        }),
      ).toBe("data:image/gif;base64,R0lGODlh");
    });

    it("rejects not-found, empty, disallowed MIME, malformed base64, and oversized payloads", () => {
      expect(parseProfileAssetResult(null)).toBeNull();
      expect(parseProfileAssetResult({})).toBeNull();
      expect(
        parseProfileAssetResult({
          found: false,
          mime: "image/png",
          data: "data:image/png;base64,AAAA",
        }),
      ).toBeNull();
      expect(
        parseProfileAssetResult({
          found: true,
          mime: "image/png",
          data: "",
        }),
      ).toBeNull();
      expect(
        parseProfileAssetResult({
          found: true,
          mime: "image/png",
          data: "   ",
        }),
      ).toBeNull();
      expect(
        parseProfileAssetResult({
          found: true,
          mime: "image/svg+xml",
          data: "data:image/svg+xml;base64,PHN2Zz4=",
        }),
      ).toBeNull();
      expect(
        parseProfileAssetResult({
          found: true,
          mime: "image/svg+xml",
          data: "PHN2Zz4=",
        }),
      ).toBeNull();
      expect(
        parseProfileAssetResult({
          found: true,
          mime: "text/html",
          data: "data:text/html;base64,PGh0bWw+",
        }),
      ).toBeNull();
      expect(
        parseProfileAssetResult({
          found: true,
          mime: "application/octet-stream",
          data: "AAAA",
        }),
      ).toBeNull();
      expect(
        parseProfileAssetResult({
          found: true,
          data: "AAAA",
        }),
      ).toBeNull();
      expect(
        parseProfileAssetResult({
          found: true,
          mime: "image/png",
          data: "data:image/png;base64,not valid base64!",
        }),
      ).toBeNull();
      expect(
        parseProfileAssetResult({
          found: true,
          mime: "image/png",
          data: "data:image/png;base64,",
        }),
      ).toBeNull();
      expect(
        parseProfileAssetResult({
          found: true,
          mime: "image/png",
          data: "data:image/png,AAAA",
        }),
      ).toBeNull();
      expect(
        parseProfileAssetResult({
          found: true,
          mime: "image/png",
          data: "not-base64-$$$",
        }),
      ).toBeNull();

      const prefix = "data:image/png;base64,";
      const exactMaxPayload = "A".repeat(MAX_AVATAR_DATA_URL_CHARS - prefix.length);
      expect(
        parseProfileAssetResult({
          found: true,
          mime: "image/png",
          data: `${prefix}${exactMaxPayload}`,
        }),
      ).toBe(`${prefix}${exactMaxPayload}`);

      expect(
        parseProfileAssetResult({
          found: true,
          mime: "image/png",
          data: `${prefix}${exactMaxPayload}A`,
        }),
      ).toBeNull();

      expect(
        parseProfileAssetResult({
          found: true,
          mime: "image/png",
          data: `${exactMaxPayload}A`,
        }),
      ).toBeNull();
    });
  });

  describe("parseSessionResumeSnapshot", () => {
    it("extracts messages, bot handoff attribution, revision, running state, and pending prompts", () => {
      const raw = {
        session_id: "sess-1",
        revision: 7,
        running: true,
        info: {
          last_active_at: 1700000300,
        },
        messages: [
          {
            row_id: 10,
            role: "user",
            text: "Should stay hidden",
            display_kind: "hidden",
            timestamp: 1700000100,
          },
          {
            row_id: 11,
            role: "user",
            text: "Check PR #188",
            timestamp: 1700000110,
          },
          {
            row_id: 12,
            role: "user",
            text: "Message from 🤖 PR Bot (@pr-bot): Tests are failing on lint.",
            timestamp: 1700000120,
          },
          {
            row_id: 13,
            role: "tool",
            name: "terminal",
            tool_call_id: "tc-1",
            context: "npm run lint",
            timestamp: 1700000130,
          },
          {
            row_id: 14,
            role: "assistant",
            text: "Found the missing import.",
            timestamp: 1700000140,
          },
        ],
        prompts: [
          {
            kind: "approval",
            prompt_id: "ap-1",
            execution_generation: 3,
            command: "git push origin feat/fix",
            description: "Push branch to remote",
            choices: ["once", "session", "always", "deny"],
          },
          {
            kind: "clarify",
            prompt_id: "cl-1",
            execution_generation: 3,
            question: "Should I squash the commits first?",
            choices: ["Yes, squash", "Keep commits"],
          },
        ],
      };

      const snapshot = parseSessionResumeSnapshot(raw, "zotDebian", "poteto");
      expect(snapshot.sessionId).toBe("sess-1");
      expect(snapshot.revision).toBe(7);
      expect(snapshot.isRunning).toBe(true);
      expect(ChatMessageSchema.array().parse(snapshot.messages)).toEqual(snapshot.messages);
      expect(NeedsYouItemSchema.array().parse(snapshot.pendingPrompts)).toEqual(
        snapshot.pendingPrompts,
      );

      expect(snapshot.messages).toHaveLength(4);
      expect(snapshot.messages[0]).toMatchObject({
        kind: "user",
        text: "Check PR #188",
      });
      expect(snapshot.messages[1]).toMatchObject({
        kind: "handoff",
        fromBot: "pr-bot",
        text: "Tests are failing on lint.",
      });
      expect(snapshot.messages[2]).toMatchObject({
        kind: "tool",
        toolName: "terminal",
        status: "completed",
        summary: "npm run lint",
      });
      expect(snapshot.messages[3]).toMatchObject({
        kind: "assistant",
        text: "Found the missing import.",
      });

      expect(snapshot.pendingPrompts).toHaveLength(2);
      expect(snapshot.pendingPrompts[0]).toMatchObject({
        kind: "hermes_prompt",
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "sess-1",
        promptId: "ap-1",
        promptKind: "approval",
        choices: ["once", "session", "always", "deny"],
      });
      expect(snapshot.pendingPrompts[0].summary).toContain("git push origin feat/fix");
      expect(snapshot.pendingPrompts[1]).toMatchObject({
        kind: "hermes_prompt",
        promptId: "cl-1",
        promptKind: "clarify",
        summary: "Should I squash the commits first?",
        choices: ["Yes, squash", "Keep commits"],
      });
    });

    it("deduplicates open_requests that mirror prompts", () => {
      const raw = {
        session_id: "sess-2",
        revision: 1,
        running: false,
        messages: [],
        prompts: [
          {
            kind: "approval",
            prompt_id: "ap-dup",
            execution_generation: 1,
            command: "pytest",
            choices: ["once", "deny"],
          },
        ],
        open_requests: [
          {
            id: "ap-dup",
            method: "approval",
            params: { command: "pytest" },
          },
          {
            id: "cl-extra",
            method: "clarify",
            params: {
              questions: [{ question: "Target env?", choices: ["staging", "prod"] }],
            },
          },
        ],
      };

      const snapshot = parseSessionResumeSnapshot(raw, "zotDebian", "poteto");
      expect(snapshot.pendingPrompts.map((item) => item.promptId)).toEqual(["ap-dup", "cl-extra"]);
      expect(snapshot.pendingPrompts[1]).toMatchObject({
        promptKind: "clarify",
        summary: "Target env?",
        choices: ["staging", "prod"],
      });
    });
  });

  describe("parseSessionStreamFrame", () => {
    it("maps JSON-RPC live session events into SessionStreamEvent variants", () => {
      const startEvt = parseSessionStreamFrame(
        {
          jsonrpc: "2.0",
          method: "event",
          params: {
            type: "message.start",
            session_id: "sess-1",
            payload: { turn_id: "turn-1" },
          },
        },
        "zotDebian",
        "poteto",
      );
      expect(startEvt).toEqual({
        kind: "status",
        profile: "poteto",
        sessionId: "sess-1",
        isRunning: true,
      });

      const deltaEvt = parseSessionStreamFrame(
        {
          jsonrpc: "2.0",
          method: "event",
          params: {
            type: "message.delta",
            session_id: "sess-1",
            payload: { text: "Hello ", turn_id: "turn-1", segment: 0 },
          },
        },
        "zotDebian",
        "poteto",
      );
      expect(deltaEvt).toEqual({
        kind: "text_delta",
        profile: "poteto",
        sessionId: "sess-1",
        messageId: "turn-1:seg:0",
        delta: "Hello ",
      });

      const nullBoundary = parseSessionStreamFrame(
        {
          jsonrpc: "2.0",
          method: "event",
          params: {
            type: "message.delta",
            session_id: "sess-1",
            payload: { text: null, turn_id: "turn-1", segment: 0 },
          },
        },
        "zotDebian",
        "poteto",
      );
      expect(nullBoundary).toBeNull();

      const approvalEvt = parseSessionStreamFrame(
        {
          jsonrpc: "2.0",
          method: "event",
          params: {
            type: "approval.request",
            session_id: "sess-1",
            payload: {
              prompt_id: "req-9",
              command: "rm -rf dist",
              choices: ["once", "deny"],
            },
          },
        },
        "zotDebian",
        "poteto",
      );
      expect(SessionStreamEventSchema.parse(approvalEvt)).toEqual(approvalEvt);
      expect(approvalEvt).toMatchObject({
        kind: "prompt_pending",
        profile: "poteto",
        sessionId: "sess-1",
        prompt: {
          kind: "hermes_prompt",
          promptId: "req-9",
          promptKind: "approval",
          summary: "rm -rf dist",
          choices: ["once", "deny"],
        },
      });

      const settledEvt = parseSessionStreamFrame(
        {
          jsonrpc: "2.0",
          method: "event",
          params: {
            type: "clarify.settled",
            session_id: "sess-1",
            payload: { prompt_id: "cl-1" },
          },
        },
        "zotDebian",
        "poteto",
      );
      expect(settledEvt).toEqual({
        kind: "prompt_resolved",
        profile: "poteto",
        sessionId: "sess-1",
        promptId: "cl-1",
      });

      const completeEvt = parseSessionStreamFrame(
        {
          jsonrpc: "2.0",
          method: "event",
          params: {
            type: "message.complete",
            session_id: "sess-1",
            payload: { status: "complete", text: "Hello world" },
          },
        },
        "zotDebian",
        "poteto",
      );
      expect(completeEvt).toEqual({
        kind: "status",
        profile: "poteto",
        sessionId: "sess-1",
        isRunning: false,
      });

      const errorCompleteEvt = parseSessionStreamFrame(
        {
          jsonrpc: "2.0",
          method: "event",
          params: {
            type: "message.complete",
            session_id: "sess-1",
            payload: { status: "error", error: "Upstream rate limit" },
          },
        },
        "zotDebian",
        "poteto",
      );
      expect(errorCompleteEvt).toEqual({
        kind: "error",
        profile: "poteto",
        sessionId: "sess-1",
        message: "Upstream rate limit",
      });

      const readyEvt = parseSessionStreamFrame(
        {
          jsonrpc: "2.0",
          method: "event",
          params: { type: "gateway.ready", payload: { change_events: true } },
        },
        "zotDebian",
        "poteto",
      );
      expect(readyEvt).toBeNull();
    });
  });

  describe("parseGroupsList", () => {
    it("parses active groups, extracts member profiles, and filters disbanded rooms", () => {
      const raw = {
        rooms: [
          {
            room_id: "rm-old",
            name: "eng-old",
            members: [{ member_id: "poteto", profile: "poteto" }],
            updated_at: 1700000100,
            disbanded_at: 1700000200,
          },
          {
            room_id: "rm-1",
            name: "eng-delivery",
            members: [
              { member_id: "m1", profile: "poteto", handle: "poteto" },
              { member_id: "m2", profile: "pr-bot", handle: "pr-bot" },
            ],
            updated_at: 1700000500,
            driver_status: { working: true },
            context: { purpose: "Coordinate PR #188" },
          },
        ],
      };

      const groups = parseGroupsList(raw, "zotDebian");
      expect(GroupRoomSummarySchema.array().parse(groups)).toEqual(groups);
      expect(groups).toHaveLength(1);
      expect(groups[0]).toMatchObject({
        connectionId: "zotDebian",
        roomId: "rm-1",
        name: "eng-delivery",
        members: ["poteto", "pr-bot"],
        isRunning: true,
        unreadCount: 0,
        waitingCount: 0,
        topic: "Coordinate PR #188",
      });
    });
  });

  describe("stripCodeBlocks & hasUserEscalationMention", () => {
    it("ignores @user inside fenced code blocks and inline backticks", () => {
      expect(hasUserEscalationMention("Check ```\n@user\n``` and `@user`")).toBe(false);
      expect(hasUserEscalationMention("Check ~~~ts\n@user\n~~~ and ``@user``")).toBe(false);
      expect(hasUserEscalationMention("Inline ```@user``` should not escalate")).toBe(false);
      expect(stripCodeBlocks("before\n```\nhidden @user\n```\nafter")).not.toContain("@user");
    });

    it("detects real @user escalation outside code blocks and rejects emails/partial words", () => {
      expect(hasUserEscalationMention("PR #188 green. @user ready to merge")).toBe(true);
      expect(hasUserEscalationMention("Hey @USER, please review")).toBe(true);
      expect(hasUserEscalationMention("Check (@user).")).toBe(true);
      expect(hasUserEscalationMention("Email foo@user.com for details")).toBe(false);
      expect(hasUserEscalationMention("Notify @username and @user_2")).toBe(false);
      expect(hasUserEscalationMention("Check `@user` then @user please review")).toBe(true);
    });
  });

  describe("parseGroupLog", () => {
    it("parses messages and extracts pending room approvals", () => {
      const raw = {
        events: [
          {
            room_id: "rm-1",
            seq: 1,
            event_id: "ev-1",
            kind: "message.user",
            actor: { kind: "user", id: "desktop" },
            payload: { text: "@poteto @pr-bot please check PR #188", thread_id: "t1" },
            created_at: 1700000100,
          },
          {
            room_id: "rm-1",
            seq: 2,
            event_id: "ev-2",
            kind: "approval.request",
            actor: { kind: "member", id: "poteto", profile: "poteto" },
            payload: {
              request_id: "ap-1",
              member_id: "poteto",
              task_id: "task-1",
              execution_generation: 2,
              command: "git push",
            },
            created_at: 1700000110,
          },
          {
            room_id: "rm-1",
            seq: 3,
            event_id: "ev-3",
            kind: "approval.request",
            actor: { kind: "member", id: "pr-bot", profile: "pr-bot" },
            payload: {
              request_id: "ap-2",
              member_id: "pr-bot",
              task_id: "task-2",
              execution_generation: 1,
              command: "gh pr merge --squash",
            },
            created_at: 1700000120,
          },
          {
            room_id: "rm-1",
            seq: 4,
            event_id: "ev-4",
            kind: "approval.settled",
            actor: { kind: "gateway", id: "install:zot" },
            payload: { request_id: "ap-1" },
            created_at: 1700000130,
          },
        ],
      };

      const parsed = parseGroupLog(raw, "zotDebian", "rm-1", "eng-delivery");
      expect(GroupLogEntrySchema.array().parse(parsed.entries)).toEqual(parsed.entries);
      expect(NeedsYouItemSchema.array().parse(parsed.approvals)).toEqual(parsed.approvals);

      expect(parsed.approvals).toHaveLength(1);
      expect(parsed.approvals[0]).toMatchObject({
        kind: "group_approval",
        connectionId: "zotDebian",
        roomId: "rm-1",
        roomName: "eng-delivery",
        approvalId: "ap-2",
        memberProfile: "pr-bot",
        taskId: "task-2",
        executionGeneration: 1,
        commandOrDetail: "gh pr merge --squash",
      });
      expect(parsed.escalation).toBeNull();
    });

    it("raises group_escalation only when @user appears outside code in non-user message after latest user message", () => {
      const escalatedRaw = {
        events: [
          {
            room_id: "rm-1",
            seq: 1,
            event_id: "ev-1",
            kind: "message.user",
            actor: { kind: "user", id: "desktop" },
            payload: { text: "Ship PR #188", thread_id: "t1" },
            created_at: 1700000100,
          },
          {
            room_id: "rm-1",
            seq: 2,
            event_id: "ev-2",
            kind: "message.member",
            actor: { kind: "member", id: "pr-bot", profile: "pr-bot", display_name: "PR Bot" },
            payload: { text: "PR #188 green. @user ready to merge", discussion_event_id: "ev-1" },
            created_at: 1700000120,
          },
        ],
      };

      const escalated = parseGroupLog(escalatedRaw, "zotDebian", "rm-1", "eng-delivery");
      expect(escalated.escalation).not.toBeNull();
      expect(NeedsYouItemSchema.parse(escalated.escalation)).toEqual(escalated.escalation);
      expect(escalated.escalation).toMatchObject({
        kind: "group_escalation",
        connectionId: "zotDebian",
        roomId: "rm-1",
        roomName: "eng-delivery",
        seq: 2,
        sender: "PR Bot",
        summary: "PR #188 green. @user ready to merge",
      });

      const resolvedByUserReplyRaw = {
        events: [
          ...escalatedRaw.events,
          {
            room_id: "rm-1",
            seq: 3,
            event_id: "ev-3",
            kind: "message.user",
            actor: { kind: "user", id: "desktop" },
            payload: { text: "Looks good, merging", thread_id: "t1" },
            created_at: 1700000130,
          },
          {
            room_id: "rm-1",
            seq: 4,
            event_id: "ev-4",
            kind: "message.member",
            actor: { kind: "member", id: "poteto", profile: "poteto" },
            payload: { text: "Example usage: `@user` or ```\n@user\n``` or foo@user.com" },
            created_at: 1700000140,
          },
        ],
      };

      const cleared = parseGroupLog(resolvedByUserReplyRaw, "zotDebian", "rm-1", "eng-delivery");
      expect(cleared.escalation).toBeNull();
    });

    it("does not treat cron: scheduled message.user as a human user clearing escalation", () => {
      const raw = {
        events: [
          {
            room_id: "rm-1",
            seq: 1,
            event_id: "ev-1",
            kind: "message.member",
            actor: { kind: "member", id: "pr-bot", profile: "pr-bot" },
            payload: { text: "@user please check CI" },
            created_at: 1700000100,
          },
          {
            room_id: "rm-1",
            seq: 2,
            event_id: "ev-2",
            kind: "message.user",
            actor: { kind: "user", id: "cron:nightly" },
            payload: { text: "Nightly check started" },
            created_at: 1700000110,
          },
        ],
      };

      const parsed = parseGroupLog(raw, "zotDebian", "rm-1", "eng-delivery");
      expect(parsed.escalation).not.toBeNull();
      expect(parsed.escalation?.seq).toBe(1);
    });

    it("keeps a retried task approval pending after an earlier generation failed and reads driver_status pending_actions", () => {
      const raw = {
        events: [
          {
            room_id: "rm-1",
            seq: 1,
            kind: "turn.failed",
            actor: { kind: "gateway", id: "install:zot" },
            payload: { member_id: "poteto", task_id: "task-1", execution_generation: 1, error: "timeout" },
            created_at: 1700000100,
          },
          {
            room_id: "rm-1",
            seq: 2,
            kind: "approval.request",
            actor: { kind: "member", id: "poteto", profile: "poteto" },
            payload: {
              request_id: "ap-retry",
              member_id: "poteto",
              task_id: "task-1",
              execution_generation: 2,
              command: "npm test",
            },
            created_at: 1700000120,
          },
        ],
        driver_status: {
          pending_actions: [
            {
              kind: "approval",
              member_id: "pr-bot",
              task_id: "task-9",
              execution_generation: 1,
              request_id: "ap-driver",
              approval: {
                request_id: "ap-driver",
                command: "<write_file> (...)",
                description: "Write release notes",
              },
            },
          ],
        },
      };

      const parsed = parseGroupLog(raw, "zotDebian", "rm-1", "eng-delivery");
      expect(parsed.approvals).toHaveLength(2);
      expect(parsed.approvals[0]).toMatchObject({
        approvalId: "ap-retry",
        executionGeneration: 2,
        commandOrDetail: "npm test",
      });
      expect(parsed.approvals[1]).toMatchObject({
        approvalId: "ap-driver",
        memberProfile: "pr-bot",
        commandOrDetail: "Write release notes",
      });
    });
  });

  describe("additional stream, snapshot, and markdown edge cases", () => {
    it("handles tool lifecycle, interim, cancel, and error frames", () => {
      expect(
        parseSessionStreamFrame(
          {
            type: "tool.start",
            session_id: "s1",
            payload: { tool_id: "t1", name: "terminal", context: "npm test" },
          },
          "zotDebian",
          "poteto",
        ),
      ).toMatchObject({
        kind: "message_append",
        message: { kind: "tool", toolName: "terminal", status: "running", summary: "npm test" },
      });

      expect(
        parseSessionStreamFrame(
          {
            type: "tool.complete",
            session_id: "s1",
            payload: { tool_id: "t1", name: "terminal", is_error: true, result_text: "exit 1" },
          },
          "zotDebian",
          "poteto",
        ),
      ).toMatchObject({
        kind: "message_append",
        message: { kind: "tool", toolName: "terminal", status: "failed", summary: "exit 1" },
      });

      expect(
        parseSessionStreamFrame(
          {
            type: "message.interim",
            session_id: "s1",
            payload: { text: "Checking...", already_streamed: false, turn_id: "t1", segment: 1 },
          },
          "zotDebian",
          "poteto",
        ),
      ).toMatchObject({
        kind: "message_append",
        message: { kind: "assistant", text: "Checking..." },
      });

      expect(
        parseSessionStreamFrame(
          {
            type: "message.interim",
            session_id: "s1",
            payload: { text: "Checking...", already_streamed: true },
          },
          "zotDebian",
          "poteto",
        ),
      ).toBeNull();

      expect(
        parseSessionStreamFrame(
          { type: "approval.cancelled", session_id: "s1", payload: { request_ids: ["ap-9"] } },
          "zotDebian",
          "poteto",
        ),
      ).toEqual({
        kind: "prompt_resolved",
        profile: "poteto",
        sessionId: "s1",
        promptId: "ap-9",
      });

      expect(
        parseSessionStreamFrame(
          { type: "message.complete", session_id: "s1", payload: { status: "error" } },
          "zotDebian",
          "poteto",
        ),
      ).toEqual({
        kind: "error",
        profile: "poteto",
        sessionId: "s1",
        message: "Turn failed",
      });
    });

    it("handles legacy snapshot prompt fields, relay_sync, and nested multi-tick code blocks", () => {
      const snapshot = parseSessionResumeSnapshot(
        {
          session_id: "s-legacy",
          messages: [
            { role: "user", text: "[System: model switched]" },
            { role: "user", text: "Allow once clicked", display_kind: "relay_sync", display_metadata: { agentId: "a1" } },
            { role: "user", text: "Auto continue", display_kind: "auto_continue" },
            { role: "user", text: "Check logs", author: { name: "scout", is_bot: true } },
          ],
          pending_approval: { request_id: "pa-1", command: "ls -la" },
          pending_clarify: { prompt_id: "pc-1", question: "Proceed?" },
        },
        "zotDebian",
        "poteto",
      );

      expect(snapshot.messages.map((m) => m.kind)).toEqual(["relay_sync", "system", "handoff"]);
      expect(snapshot.messages[0]).toMatchObject({ kind: "relay_sync", agentId: "a1" });
      expect(snapshot.messages[2]).toMatchObject({ kind: "handoff", fromBot: "scout", text: "Check logs" });
      expect(snapshot.pendingPrompts.map((p) => [p.promptId, p.promptKind])).toEqual([
        ["pa-1", "approval"],
        ["pc-1", "clarify"],
      ]);

      expect(hasUserEscalationMention("````md\r\n```\r\n@user\r\n```\r\n````")).toBe(false);
      expect(hasUserEscalationMention("Unclosed\n```\n@user")).toBe(false);
      expect(hasUserEscalationMention("Check @user.com and @user-bot and foo.bar@user.com")).toBe(false);
      expect(hasUserEscalationMention("Done—@user.")).toBe(true);
    });

    it("parses session.snapshot and snapshot stream frames when session_id is only on the outer envelope", () => {
      const rpcSnapshot = parseSessionStreamFrame(
        {
          jsonrpc: "2.0",
          method: "event",
          params: {
            type: "session.snapshot",
            session_id: "sess-env-1",
            payload: {
              revision: 4,
              running: true,
              messages: [{ role: "assistant", text: "Resumed from snapshot", timestamp: 1700000100 }],
              prompts: [
                { kind: "approval", prompt_id: "ap-snap-1", command: "npm test", choices: ["once", "deny"] },
              ],
            },
          },
        },
        "zotDebian",
        "poteto",
      );
      expect(SessionStreamEventSchema.parse(rpcSnapshot)).toEqual(rpcSnapshot);
      expect(rpcSnapshot).toMatchObject({
        kind: "snapshot",
        profile: "poteto",
        sessionId: "sess-env-1",
        revision: 4,
        isRunning: true,
      });

      const directSnapshot = parseSessionStreamFrame(
        {
          type: "snapshot",
          session_id: "sess-env-2",
          payload: {
            revision: 2,
            running: false,
            messages: [],
            prompts: [],
          },
        },
        "zotDebian",
        "poteto",
      );
      expect(SessionStreamEventSchema.parse(directSnapshot)).toEqual(directSnapshot);
      expect(directSnapshot).toMatchObject({
        kind: "snapshot",
        profile: "poteto",
        sessionId: "sess-env-2",
        revision: 2,
        isRunning: false,
      });
    });

    it("settles group approvals by task_id when member_id differs from member profile", () => {
      const raw = {
        events: [
          {
            room_id: "rm-1",
            seq: 1,
            event_id: "ev-ap",
            kind: "approval.request",
            actor: { kind: "member", id: "m1", profile: "poteto" },
            payload: {
              request_id: "ap-m1",
              member_id: "m1",
              member_profile: "poteto",
              task_id: "task-m1",
              execution_generation: 1,
              command: "git push",
            },
            created_at: 1700000100,
          },
          {
            room_id: "rm-1",
            seq: 2,
            event_id: "ev-settle",
            kind: "turn.settled",
            actor: { kind: "gateway", id: "install:zot" },
            payload: {
              member_id: "m1",
              task_id: "task-m1",
              discussion_event_id: "ev-0",
            },
            created_at: 1700000120,
          },
        ],
      };

      const parsed = parseGroupLog(raw, "zotDebian", "rm-1", "eng-delivery");
      expect(parsed.approvals).toEqual([]);
      expect(parsed.entries[0]).toMatchObject({
        kind: "approval_request",
        approvalId: "ap-m1",
        memberId: "m1",
        memberProfile: "poteto",
        resolved: true,
      });
    });

    it("preserves distinct memberId on group approvals and entries while filtering gateway/system actor ids", () => {
      const raw = {
        events: [
          {
            room_id: "rm-1",
            seq: 1,
            event_id: "ev-ap-1",
            kind: "approval.request",
            actor: { kind: "member", id: "member-actor-1", profile: "poteto" },
            payload: {
              request_id: "ap-distinct",
              member_id: "member-uuid-9",
              member_profile: "poteto",
              task_id: "task-9",
              execution_generation: 2,
              command: "npm publish",
            },
            created_at: 1700000100,
          },
          {
            room_id: "rm-1",
            seq: 2,
            event_id: "ev-ap-2",
            kind: "approval.request",
            actor: { kind: "member", id: "member-actor-2", profile: "pr-bot" },
            payload: {
              request_id: "ap-actor-fallback",
              member_profile: "pr-bot",
              task_id: "task-10",
              execution_generation: 1,
              command: "git tag v1.0.0",
            },
            created_at: 1700000110,
          },
          {
            room_id: "rm-1",
            seq: 3,
            event_id: "ev-ap-3",
            kind: "approval.request",
            actor: { kind: "gateway", id: "gateway" },
            payload: {
              request_id: "ap-gateway",
              member_profile: "ops-bot",
              task_id: "task-11",
              execution_generation: 1,
              command: "systemctl restart",
            },
            created_at: 1700000120,
          },
        ],
        driver_status: {
          pending_actions: [
            {
              kind: "approval",
              member_id: "member-driver-7",
              member_profile: "reviewer",
              task_id: "task-12",
              execution_generation: 3,
              request_id: "ap-driver-distinct",
              approval: {
                request_id: "ap-driver-distinct",
                command: "gh pr approve",
              },
            },
          ],
        },
      };

      const parsed = parseGroupLog(raw, "zotDebian", "rm-1", "eng-delivery");
      expect(GroupLogEntrySchema.array().parse(parsed.entries)).toEqual(parsed.entries);
      expect(NeedsYouItemSchema.array().parse(parsed.approvals)).toEqual(parsed.approvals);

      expect(parsed.entries[0]).toMatchObject({
        kind: "approval_request",
        approvalId: "ap-distinct",
        memberId: "member-uuid-9",
        memberProfile: "poteto",
      });
      expect(parsed.entries[1]).toMatchObject({
        kind: "approval_request",
        approvalId: "ap-actor-fallback",
        memberId: "member-actor-2",
        memberProfile: "pr-bot",
      });
      expect(parsed.entries[2]).toMatchObject({
        kind: "approval_request",
        approvalId: "ap-gateway",
        memberProfile: "ops-bot",
      });
      expect(parsed.entries[2]).not.toHaveProperty("memberId");

      expect(parsed.approvals.map((a) => [a.approvalId, a.memberId, a.memberProfile])).toEqual([
        ["ap-distinct", "member-uuid-9", "poteto"],
        ["ap-actor-fallback", "member-actor-2", "pr-bot"],
        ["ap-gateway", undefined, "ops-bot"],
        ["ap-driver-distinct", "member-driver-7", "reviewer"],
      ]);
    });

    it("handles numeric open_requests ids with null params, trailing mention punctuation, and whitespace assistant text with reasoning", () => {
      const snapshot = parseSessionResumeSnapshot(
        {
          session_id: "sess-edge",
          messages: [
            {
              role: "assistant",
              text: "   \n\t  ",
              reasoning: "Checking failing build logs first.",
              timestamp: 1700000100,
            },
          ],
          open_requests: [
            {
              id: 42,
              method: "approval",
              params: null,
            },
            {
              id: 99,
              method: "clarify",
              params: { question: "Pick region?" },
            },
          ],
        },
        "zotDebian",
        "poteto",
      );

      expect(snapshot.messages).toHaveLength(1);
      expect(snapshot.messages[0]).toMatchObject({
        kind: "assistant",
        text: "Checking failing build logs first.",
      });
      expect(snapshot.pendingPrompts.map((p) => [p.promptId, p.promptKind])).toEqual([
        ["42", "approval"],
        ["99", "clarify"],
      ]);

      const log = parseGroupLog(
        {
          events: [
            {
              room_id: "rm-1",
              seq: 1,
              kind: "message.member",
              actor: { kind: "member", id: "pr-bot", profile: "pr-bot" },
              payload: {
                text: "@poteto: please review, @user. Also ping @ops-bot_v2-- and @qa-1.",
              },
              created_at: 1700000200,
            },
          ],
        },
        "zotDebian",
        "rm-1",
        "eng-delivery",
      );
      expect(log.entries[0]).toMatchObject({
        kind: "message",
        mentions: ["poteto", "user", "ops-bot_v2", "qa-1"],
      });
    });

    it("parses session.create and groups.create payloads with strict validation", () => {
      const created = parseSessionCreateResult(
        {
          session_id: "live-1",
          stored_session_id: "stored-1",
          message_count: 0,
          messages: [],
          info: {
            started_at: 1793978900,
            last_active_at: 1793978910,
            running: false,
          },
        },
        "zotDebian",
        "poteto",
      );
      expect(BotSessionSummarySchema.parse(created)).toEqual({
        connectionId: "zotDebian",
        profile: "poteto",
        sessionId: "stored-1",
        title: "New chat",
        isCanonicalBotChat: false,
        updatedAt: new Date(1793978910 * 1000).toISOString(),
        isRunning: false,
        unreadCount: 0,
        messageCount: 0,
      });

      const titled = parseSessionCreateResult(
        { session_id: "live-2" },
        "zotDebian",
        "poteto",
        "Custom thread",
      );
      expect(titled.sessionId).toBe("live-2");
      expect(titled.title).toBe("Custom thread");

      expect(() =>
        parseSessionCreateResult({ message_count: 0 }, "zotDebian", "poteto"),
      ).toThrow(HermesProtocolError);

      const room = parseGroupCreateResult(
        {
          room: {
            room_id: "rm-new-1",
            name: "Delivery Squad",
            members: [
              { member_id: "poteto", profile: "poteto", handle: "poteto", display_name: "Poteto" },
              { member_id: "pr-bot", profile: "pr-bot", handle: "pr-bot" },
            ],
            created_at: 1793978950,
            updated_at: 1793978950,
          },
        },
        "zotDebian",
      );
      expect(GroupRoomSummarySchema.parse(room)).toMatchObject({
        connectionId: "zotDebian",
        roomId: "rm-new-1",
        name: "Delivery Squad",
        members: ["poteto", "pr-bot"],
        isRunning: false,
        unreadCount: 0,
        waitingCount: 0,
      });

      expect(() =>
        parseGroupCreateResult(
          { room: { room_id: "rm-dead", name: "Old", disbanded_at: 1793978999 } },
          "zotDebian",
        ),
      ).toThrow(HermesProtocolError);
    });
  });
});
