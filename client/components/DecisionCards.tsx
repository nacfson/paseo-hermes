import type { PluginTheme } from "@getpaseo/plugin";
import {
  type PluginOpenScreenInput,
  useRpc,
} from "@getpaseo/plugin/client";
import { Markdown, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  RPC_ANSWER_PASEO_QUESTION,
  RPC_DISMISS_ESCALATION,
  RPC_RESOLVE_GROUP_APPROVAL,
  RPC_RESOLVE_HERMES_PROMPT,
  RPC_RESOLVE_PASEO_PERMISSION,
} from "../../shared/contracts.js";
import type { BotEntry, NeedsYouItem } from "../../shared/types.js";
import {
  buildQuestionAnswerPayload,
  canSubmitQuestionAnswers,
  createQuestionDrafts,
  type QuestionDraft,
  setQuestionCustomText,
  toggleQuestionOption,
} from "../models/relay-view-models.js";
import { BotAvatar } from "./BotAvatar.js";

export interface DecisionCardProps {
  readonly item: NeedsYouItem;
  readonly theme: PluginTheme;
  readonly botsByProfile?: ReadonlyMap<string, BotEntry>;
  readonly openScreen?: (input: PluginOpenScreenInput) => void;
  readonly compact?: boolean;
  readonly showNavigation?: boolean;
  readonly onResolved?: (item: NeedsYouItem) => void;
}

const DEFAULT_APPROVAL_CHOICES: readonly string[] = [
  "once",
  "session",
  "always",
  "deny",
];

const DEFAULT_PERMISSION_ACTIONS: Extract<
  NeedsYouItem,
  { kind: "paseo_permission" }
>["actions"] = [
  { id: "allow", label: "Allow", behavior: "allow" },
  { id: "deny", label: "Deny", behavior: "deny" },
];

const DEFAULT_PLAN_ACTIONS: Extract<
  NeedsYouItem,
  { kind: "paseo_plan" }
>["actions"] = [
  { id: "implement", label: "Approve Plan", behavior: "allow" },
  { id: "dismiss", label: "Reject Plan", behavior: "deny" },
];

const GROUP_APPROVAL_OPTIONS: ReadonlyArray<{
  readonly choice: "once" | "session" | "always" | "deny";
  readonly label: string;
  readonly tone: "primary" | "neutral" | "danger";
}> = [
  { choice: "once", label: "Allow Once", tone: "primary" },
  { choice: "session", label: "Session", tone: "neutral" },
  { choice: "always", label: "Always", tone: "neutral" },
  { choice: "deny", label: "Deny", tone: "danger" },
];

const PLAN_COLLAPSE_CHAR_THRESHOLD = 360;
const PLAN_COLLAPSE_LINE_THRESHOLD = 8;

function formatApprovalChoiceLabel(choice: string): string {
  switch (choice) {
    case "once":
      return "Allow Once";
    case "session":
      return "Session";
    case "always":
      return "Always";
    case "deny":
      return "Deny";
    default:
      return choice;
  }
}

function isDenyChoice(choice: string): boolean {
  const lower = choice.trim().toLowerCase();
  return lower === "deny" || lower === "reject" || lower === "no" || lower === "cancel";
}

function isLongMarkdown(markdown: string): boolean {
  if (markdown.length > PLAN_COLLAPSE_CHAR_THRESHOLD) {
    return true;
  }
  return markdown.split("\n").length > PLAN_COLLAPSE_LINE_THRESHOLD;
}

function previewMarkdown(markdown: string): string {
  const lines = markdown.split("\n");
  if (lines.length > PLAN_COLLAPSE_LINE_THRESHOLD) {
    return `${lines.slice(0, PLAN_COLLAPSE_LINE_THRESHOLD).join("\n")}\n\n...`;
  }
  if (markdown.length > PLAN_COLLAPSE_CHAR_THRESHOLD) {
    return `${markdown.slice(0, PLAN_COLLAPSE_CHAR_THRESHOLD).trimEnd()}...`;
  }
  return markdown;
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Resolves the owning bot or member profile handle for any `NeedsYouItem` variant. */
export function resolveDecisionOwnerProfile(item: NeedsYouItem): string {
  switch (item.kind) {
    case "paseo_permission":
    case "paseo_question":
    case "paseo_plan":
      return item.botProfile;
    case "hermes_prompt":
      return item.profile;
    case "group_approval":
      return item.memberProfile;
    case "group_escalation":
      return item.sender;
    default: {
      const _exhaustive: never = item;
      return _exhaustive;
    }
  }
}

function CardHeader({
  badgeLabel,
  badgeColor,
  title,
  ownerProfile,
  ownerBot,
  theme,
}: {
  readonly badgeLabel: string;
  readonly badgeColor: string;
  readonly title: string;
  readonly ownerProfile: string;
  readonly ownerBot: BotEntry | undefined;
  readonly theme: PluginTheme;
}) {
  const trimmedOwner = ownerProfile.trim();
  return (
    <View style={styles.headerRow}>
      <View
        style={[
          styles.kindBadge,
          { backgroundColor: theme.colors.surface2, borderColor: badgeColor },
        ]}
      >
        {trimmedOwner.length > 0 ? (
          <BotAvatar
            profile={trimmedOwner}
            title={ownerBot?.title ?? trimmedOwner}
            avatarDataUrl={ownerBot?.avatarDataUrl ?? null}
            size={18}
            theme={theme}
          />
        ) : null}
        <Text style={[styles.kindBadgeText, { color: badgeColor }]}>{badgeLabel}</Text>
      </View>
      <Text
        style={[styles.cardTitle, { color: theme.colors.foreground }]}
        numberOfLines={2}
      >
        {title}
      </Text>
    </View>
  );
}

function ActionButton({
  label,
  tone,
  disabled,
  busy,
  onPress,
  theme,
}: {
  readonly label: string;
  readonly tone: "primary" | "neutral" | "danger";
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly onPress: () => void;
  readonly theme: PluginTheme;
}) {
  const backgroundColor =
    tone === "primary"
      ? theme.colors.accent
      : tone === "danger"
        ? theme.colors.surface2
        : theme.colors.surface2;
  const borderColor =
    tone === "primary"
      ? theme.colors.accent
      : tone === "danger"
        ? theme.colors.statusDanger
        : theme.colors.border;
  const textColor =
    tone === "primary"
      ? theme.colors.accentForeground
      : tone === "danger"
        ? theme.colors.statusDanger
        : theme.colors.foreground;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.actionButton,
        {
          backgroundColor,
          borderColor,
          opacity: disabled && !busy ? 0.5 : 1,
        },
      ]}
    >
      <Text style={[styles.actionButtonText, { color: textColor }]}>
        {busy ? "..." : label}
      </Text>
    </Pressable>
  );
}

/** Interactive decision card supporting all 6 unified `NeedsYouItem` variants. */
export function DecisionCard({
  item,
  theme,
  botsByProfile,
  openScreen,
  compact = false,
  showNavigation = true,
  onResolved,
}: DecisionCardProps) {
  const toast = useToast();
  const resolvePermission = useRpc(RPC_RESOLVE_PASEO_PERMISSION);
  const answerQuestion = useRpc(RPC_ANSWER_PASEO_QUESTION);
  const resolveHermesPrompt = useRpc(RPC_RESOLVE_HERMES_PROMPT);
  const resolveGroupApproval = useRpc(RPC_RESOLVE_GROUP_APPROVAL);
  const dismissEscalation = useRpc(RPC_DISMISS_ESCALATION);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [planExpanded, setPlanExpanded] = useState(false);
  const [clarifyText, setClarifyText] = useState("");
  const [questionDrafts, setQuestionDrafts] = useState<QuestionDraft[]>(() =>
    item.kind === "paseo_question"
      ? createQuestionDrafts(item.questions.length)
      : [],
  );

  const questionCount = item.kind === "paseo_question" ? item.questions.length : 0;

  useEffect(() => {
    setBusyAction(null);
    setErrorText(null);
    setPlanExpanded(false);
    setClarifyText("");
    setQuestionDrafts(createQuestionDrafts(questionCount));
  }, [item.id, questionCount]);

  async function runAction(actionId: string, work: () => Promise<void>) {
    if (busyAction !== null) {
      return;
    }
    setBusyAction(actionId);
    setErrorText(null);
    try {
      await work();
      onResolved?.(item);
    } catch (error) {
      const message = toErrorMessage(error);
      setErrorText(message);
      toast.error(message);
    } finally {
      setBusyAction(null);
    }
  }

  const canNavigate = showNavigation && typeof openScreen === "function";

  function renderNavButton(label: string, target: PluginOpenScreenInput) {
    if (!canNavigate || !openScreen) {
      return null;
    }
    return (
      <ActionButton
        label={label}
        tone="neutral"
        disabled={busyAction !== null}
        busy={false}
        onPress={() => openScreen(target)}
        theme={theme}
      />
    );
  }

  const ownerProfile = resolveDecisionOwnerProfile(item);
  const ownerBot = ownerProfile ? botsByProfile?.get(ownerProfile) : undefined;

  function renderHeader(badgeLabel: string, badgeColor: string, title: string) {
    return (
      <CardHeader
        badgeLabel={badgeLabel}
        badgeColor={badgeColor}
        title={title}
        ownerProfile={ownerProfile}
        ownerBot={ownerBot}
        theme={theme}
      />
    );
  }

  function renderBody() {
    switch (item.kind) {
      case "paseo_permission": {
        const actions =
          item.actions.length > 0 ? item.actions : DEFAULT_PERMISSION_ACTIONS;

        return (
          <View style={styles.sectionGap}>
            {renderHeader(
              `@${item.botProfile} · Permission`,
              theme.colors.statusWarning,
              item.title,
            )}
            <View
              style={[
                styles.codeBox,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Text style={[styles.monoText, { color: theme.colors.foreground }]}>
                {item.commandOrDetail}
              </Text>
            </View>
            <View style={styles.actionsRow}>
              {actions.map((action) => (
                <ActionButton
                  key={action.id}
                  label={action.label}
                  tone={action.behavior === "allow" ? "primary" : "danger"}
                  disabled={busyAction !== null}
                  busy={busyAction === action.id}
                  onPress={() =>
                    void runAction(action.id, async () => {
                      await resolvePermission({
                        agentId: item.agentId,
                        requestId: item.requestId,
                        behavior: action.behavior,
                        selectedActionId: action.id,
                      });
                    })
                  }
                  theme={theme}
                />
              ))}
              {renderNavButton("Open Bot", {
                screenId: "bot-chat",
                params: { profile: item.botProfile },
              })}
            </View>
          </View>
        );
      }

      case "paseo_question": {
        const readyToSubmit = canSubmitQuestionAnswers(
          item.questions,
          questionDrafts,
        );

        return (
          <View style={styles.sectionGap}>
            {renderHeader(
              `@${item.botProfile} · Question`,
              theme.colors.statusWarning,
              item.title,
            )}
            {item.questions.map((question, qIndex) => {
              const draft = questionDrafts[qIndex] ?? {
                selectedOptions: [],
                customText: "",
              };

              return (
                <View key={`${item.id}:q:${qIndex}`} style={styles.questionBlock}>
                  <Text
                    style={[styles.questionPrompt, { color: theme.colors.foreground }]}
                  >
                    {question.question}
                  </Text>
                  {question.options.length > 0 ? (
                    <View style={styles.optionsList}>
                      {question.options.map((option) => {
                        const selected = draft.selectedOptions.includes(option.label);
                        return (
                          <Pressable
                            key={option.label}
                            accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
                            accessibilityState={{ checked: selected, selected }}
                            disabled={busyAction !== null}
                            onPress={() =>
                              setQuestionDrafts((prev) =>
                                toggleQuestionOption(
                                  prev,
                                  qIndex,
                                  option.label,
                                  question.multiSelect,
                                ),
                              )
                            }
                            style={[
                              styles.optionCard,
                              {
                                backgroundColor: selected
                                  ? theme.colors.surface2
                                  : theme.colors.surface0,
                                borderColor: selected
                                  ? theme.colors.accent
                                  : theme.colors.border,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.optionLabel,
                                {
                                  color: selected
                                    ? theme.colors.accent
                                    : theme.colors.foreground,
                                },
                              ]}
                            >
                              {selected ? "[x] " : "[ ] "}
                              {option.label}
                            </Text>
                            {option.description ? (
                              <Text
                                style={[
                                  styles.optionDesc,
                                  { color: theme.colors.foregroundMuted },
                                ]}
                              >
                                {option.description}
                              </Text>
                            ) : null}
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : null}
                  <TextInput
                    value={draft.customText}
                    onChangeText={(text) =>
                      setQuestionDrafts((prev) =>
                        setQuestionCustomText(prev, qIndex, text),
                      )
                    }
                    placeholder="Type a custom answer..."
                    placeholderTextColor={theme.colors.foregroundMuted}
                    editable={busyAction === null}
                    style={[
                      styles.textInput,
                      {
                        color: theme.colors.foreground,
                        backgroundColor: theme.colors.surface0,
                        borderColor: theme.colors.border,
                      },
                    ]}
                  />
                </View>
              );
            })}
            <View style={styles.actionsRow}>
              <ActionButton
                label="Submit Answer"
                tone="primary"
                disabled={busyAction !== null || !readyToSubmit}
                busy={busyAction === "submit_question"}
                onPress={() =>
                  void runAction("submit_question", async () => {
                    const answers = buildQuestionAnswerPayload(
                      item.questions,
                      questionDrafts,
                    );
                    await answerQuestion({
                      agentId: item.agentId,
                      requestId: item.requestId,
                      answers,
                    });
                  })
                }
                theme={theme}
              />
              {renderNavButton("Open Bot", {
                screenId: "bot-chat",
                params: { profile: item.botProfile },
              })}
            </View>
          </View>
        );
      }

      case "paseo_plan": {
        const longPlan = isLongMarkdown(item.planMarkdown);
        const visibleMarkdown =
          longPlan && !planExpanded
            ? previewMarkdown(item.planMarkdown)
            : item.planMarkdown;
        const actions =
          item.actions.length > 0 ? item.actions : DEFAULT_PLAN_ACTIONS;

        return (
          <View style={styles.sectionGap}>
            {renderHeader(
              `@${item.botProfile} · Plan`,
              theme.colors.accent,
              item.title,
            )}
            {item.planMarkdown.trim().length > 0 ? (
              <View
                style={[
                  styles.markdownBox,
                  {
                    backgroundColor: theme.colors.surface0,
                    borderColor: theme.colors.border,
                  },
                ]}
              >
                <Markdown>{visibleMarkdown}</Markdown>
                {longPlan ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setPlanExpanded((prev) => !prev)}
                    style={styles.expandToggle}
                  >
                    <Text
                      style={[
                        styles.expandToggleText,
                        { color: theme.colors.accent },
                      ]}
                    >
                      {planExpanded ? "Collapse plan" : "Show full plan"}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            <View style={styles.actionsRow}>
              {actions.map((action) => (
                <ActionButton
                  key={action.id}
                  label={action.label}
                  tone={action.behavior === "allow" ? "primary" : "danger"}
                  disabled={busyAction !== null}
                  busy={busyAction === action.id}
                  onPress={() =>
                    void runAction(action.id, async () => {
                      await resolvePermission({
                        agentId: item.agentId,
                        requestId: item.requestId,
                        behavior: action.behavior,
                        selectedActionId: action.id,
                      });
                    })
                  }
                  theme={theme}
                />
              ))}
              {renderNavButton("Open Bot", {
                screenId: "bot-chat",
                params: { profile: item.botProfile },
              })}
            </View>
          </View>
        );
      }

      case "hermes_prompt": {
        if (item.promptKind === "approval") {
          const choices =
            item.choices && item.choices.length > 0
              ? item.choices
              : [...DEFAULT_APPROVAL_CHOICES];

          return (
            <View style={styles.sectionGap}>
              {renderHeader(
                `@${item.profile} · Hermes Approval`,
                theme.colors.statusWarning,
                item.summary,
              )}
              <View style={styles.actionsRow}>
                {choices.map((choice, index) => (
                  <ActionButton
                    key={choice}
                    label={formatApprovalChoiceLabel(choice)}
                    tone={
                      isDenyChoice(choice)
                        ? "danger"
                        : index === 0
                          ? "primary"
                          : "neutral"
                    }
                    disabled={busyAction !== null}
                    busy={busyAction === `choice:${choice}`}
                    onPress={() =>
                      void runAction(`choice:${choice}`, async () => {
                        await resolveHermesPrompt({
                          promptKind: "approval",
                          profile: item.profile,
                          sessionId: item.sessionId,
                          promptId: item.promptId,
                          choice,
                        });
                      })
                    }
                    theme={theme}
                  />
                ))}
                {renderNavButton("Open Bot", {
                  screenId: "bot-chat",
                  params: {
                    profile: item.profile,
                    sessionId: item.sessionId,
                  },
                })}
              </View>
            </View>
          );
        }

        const trimmedClarify = clarifyText.trim();
        return (
          <View style={styles.sectionGap}>
            {renderHeader(
              `@${item.profile} · Clarify`,
              theme.colors.statusWarning,
              item.summary,
            )}
            {item.choices && item.choices.length > 0 ? (
              <View style={styles.actionsRow}>
                {item.choices.map((choice, index) => (
                  <ActionButton
                    key={choice}
                    label={choice}
                    tone={index === 0 ? "primary" : "neutral"}
                    disabled={busyAction !== null}
                    busy={busyAction === `clarify:${choice}`}
                    onPress={() =>
                      void runAction(`clarify:${choice}`, async () => {
                        await resolveHermesPrompt({
                          promptKind: "clarify",
                          profile: item.profile,
                          sessionId: item.sessionId,
                          promptId: item.promptId,
                          answer: choice,
                        });
                      })
                    }
                    theme={theme}
                  />
                ))}
              </View>
            ) : null}
            <TextInput
              value={clarifyText}
              onChangeText={setClarifyText}
              placeholder="Write your clarification..."
              placeholderTextColor={theme.colors.foregroundMuted}
              editable={busyAction === null}
              style={[
                styles.textInput,
                {
                  color: theme.colors.foreground,
                  backgroundColor: theme.colors.surface0,
                  borderColor: theme.colors.border,
                },
              ]}
            />
            <View style={styles.actionsRow}>
              <ActionButton
                label="Send Answer"
                tone="primary"
                disabled={busyAction !== null || trimmedClarify.length === 0}
                busy={busyAction === "clarify_custom"}
                onPress={() =>
                  void runAction("clarify_custom", async () => {
                    await resolveHermesPrompt({
                      promptKind: "clarify",
                      profile: item.profile,
                      sessionId: item.sessionId,
                      promptId: item.promptId,
                      answer: trimmedClarify,
                    });
                  })
                }
                theme={theme}
              />
              {renderNavButton("Open Bot", {
                screenId: "bot-chat",
                params: {
                  profile: item.profile,
                  sessionId: item.sessionId,
                },
              })}
            </View>
          </View>
        );
      }

      case "group_approval": {
        return (
          <View style={styles.sectionGap}>
            {renderHeader(
              `#${item.roomName} · @${item.memberProfile}`,
              theme.colors.statusWarning,
              "Room approval requested",
            )}
            <View
              style={[
                styles.codeBox,
                {
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Text style={[styles.monoText, { color: theme.colors.foreground }]}>
                {item.commandOrDetail}
              </Text>
            </View>
            <View style={styles.actionsRow}>
              {GROUP_APPROVAL_OPTIONS.map((option) => (
                <ActionButton
                  key={option.choice}
                  label={option.label}
                  tone={option.tone}
                  disabled={busyAction !== null}
                  busy={busyAction === option.choice}
                  onPress={() =>
                    void runAction(option.choice, async () => {
                      await resolveGroupApproval({
                        roomId: item.roomId,
                        memberId: item.memberId ?? item.memberProfile,
                        taskId: item.taskId,
                        executionGeneration: item.executionGeneration,
                        requestId: item.approvalId,
                        choice: option.choice,
                      });
                    })
                  }
                  theme={theme}
                />
              ))}
              {renderNavButton("Open Room", {
                screenId: "group-chat",
                params: { roomId: item.roomId, roomName: item.roomName },
              })}
            </View>
          </View>
        );
      }

      case "group_escalation": {
        return (
          <View style={styles.sectionGap}>
            {renderHeader(
              `#${item.roomName} · @${item.sender}`,
              theme.colors.statusDanger,
              "Mentioned @user",
            )}
            <Text style={[styles.summaryText, { color: theme.colors.foreground }]}>
              {item.summary}
            </Text>
            <View style={styles.actionsRow}>
              {renderNavButton("Open Room", {
                screenId: "group-chat",
                params: { roomId: item.roomId, roomName: item.roomName },
              })}
              <ActionButton
                label="Dismiss"
                tone="neutral"
                disabled={busyAction !== null}
                busy={busyAction === "dismiss"}
                onPress={() =>
                  void runAction("dismiss", async () => {
                    await dismissEscalation({
                      roomId: item.roomId,
                      seq: item.seq,
                    });
                  })
                }
                theme={theme}
              />
            </View>
          </View>
        );
      }

      default: {
        const _exhaustive: never = item;
        return _exhaustive;
      }
    }
  }

  return (
    <View
      style={[
        styles.card,
        {
          padding: compact ? 10 : 12,
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
        },
      ]}
    >
      {renderBody()}
      {errorText ? (
        <Text style={[styles.errorText, { color: theme.colors.statusDanger }]}>
          {errorText}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: 10,
    gap: 8,
  },
  sectionGap: {
    gap: 8,
  },
  headerRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  kindBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  kindBadgeText: {
    fontSize: 11,
    fontWeight: "600",
    lineHeight: 15,
  },
  cardTitle: {
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 19,
    flexShrink: 1,
  },
  summaryText: {
    fontSize: 13,
    lineHeight: 18,
  },
  codeBox: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  monoText: {
    fontFamily: "monospace",
    fontSize: 12,
    lineHeight: 17,
  },
  markdownBox: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 6,
  },
  expandToggle: {
    alignSelf: "flex-start",
    paddingVertical: 2,
  },
  expandToggleText: {
    fontSize: 12,
    fontWeight: "600",
  },
  questionBlock: {
    gap: 6,
  },
  questionPrompt: {
    fontSize: 13,
    fontWeight: "500",
    lineHeight: 18,
  },
  optionsList: {
    gap: 6,
  },
  optionCard: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 2,
  },
  optionLabel: {
    fontSize: 13,
    fontWeight: "500",
    lineHeight: 18,
  },
  optionDesc: {
    fontSize: 12,
    lineHeight: 16,
  },
  textInput: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 13,
    lineHeight: 18,
  },
  actionsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    alignItems: "center",
  },
  actionButton: {
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  actionButtonText: {
    fontSize: 12,
    fontWeight: "600",
    lineHeight: 16,
  },
  errorText: {
    fontSize: 12,
    lineHeight: 16,
  },
});
