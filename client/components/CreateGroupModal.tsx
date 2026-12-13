import type { PluginTheme } from "@getpaseo/plugin";
import { type PluginOpenScreenInput, useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { RPC_CREATE_GROUP } from "../../shared/contracts.js";
import type { BotEntry, GroupRoomSummary } from "../../shared/types.js";
import { BotAvatar } from "./BotAvatar.js";

export const MIN_GROUP_MEMBERS = 2;
export const MAX_GROUP_MEMBERS = 6;
const MAX_GROUP_NAME_CHARS = 120;
const RESERVED_GROUP_HANDLES = new Set(["all", "everyone"]);

export type CreateGroupPayloadResult =
  | {
      readonly ok: true;
      readonly name: string;
      readonly members: string[];
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface CreateGroupModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly bots: readonly BotEntry[];
  readonly initialProfile?: string;
  readonly openScreen: (input: PluginOpenScreenInput) => void;
  readonly theme: PluginTheme;
  readonly onCreated?: (room: GroupRoomSummary) => void;
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isSelectableGroupBot(bot: BotEntry): boolean {
  const profile = bot.profile.trim();
  return (
    bot.served &&
    profile.length > 0 &&
    !RESERVED_GROUP_HANDLES.has(profile.toLowerCase())
  );
}

/** Pre-selects the active served bot profile when opening the New Group modal from a bot chat. */
export function getDefaultSelectedGroupProfiles(
  bots: readonly BotEntry[],
  initialProfile?: string,
): string[] {
  const trimmed = initialProfile?.trim();
  if (!trimmed) {
    return [];
  }
  const match = bots.find(
    (bot) => bot.profile === trimmed && isSelectableGroupBot(bot),
  );
  return match ? [match.profile] : [];
}

/** Validates selected members and resolves an optional or auto-generated group room name. */
export function buildCreateGroupPayload(input: {
  readonly name: string;
  readonly selectedProfiles: readonly string[];
  readonly bots: readonly BotEntry[];
}): CreateGroupPayloadResult {
  const botsByProfile = new Map(input.bots.map((bot) => [bot.profile, bot]));
  const seenHandles = new Set<string>();
  const members: string[] = [];

  for (const rawProfile of input.selectedProfiles) {
    const profile = rawProfile.trim();
    if (!profile) {
      continue;
    }
    const handleKey = profile.toLowerCase();
    if (RESERVED_GROUP_HANDLES.has(handleKey)) {
      return {
        ok: false,
        error: `Profile @${profile} cannot be added to a group room.`,
      };
    }
    if (seenHandles.has(handleKey)) {
      continue;
    }
    const bot = botsByProfile.get(profile);
    if (input.bots.length > 0 && (!bot || !bot.served)) {
      return {
        ok: false,
        error: `Profile @${profile} is offline and cannot join a group room.`,
      };
    }
    seenHandles.add(handleKey);
    members.push(profile);
  }

  if (members.length < MIN_GROUP_MEMBERS) {
    return {
      ok: false,
      error: `Select at least ${MIN_GROUP_MEMBERS} running bots to create a group.`,
    };
  }
  if (members.length > MAX_GROUP_MEMBERS) {
    return {
      ok: false,
      error: `Select at most ${MAX_GROUP_MEMBERS} bots for a group room.`,
    };
  }

  const trimmedName = input.name.trim();
  if (trimmedName.length > MAX_GROUP_NAME_CHARS) {
    return {
      ok: false,
      error: `Group name must be ${MAX_GROUP_NAME_CHARS} characters or fewer.`,
    };
  }

  const resolvedName =
    trimmedName ||
    members
      .map((profile) => botsByProfile.get(profile)?.title.trim() || profile)
      .join(", ")
      .slice(0, MAX_GROUP_NAME_CHARS)
      .trim();

  if (!resolvedName) {
    return {
      ok: false,
      error: "Enter a group name.",
    };
  }

  return {
    ok: true,
    name: resolvedName,
    members,
  };
}

/** Cross-platform Paseo modal for creating a new Hermes hosted group room from 2 to 6 running bots. */
export function CreateGroupModal({
  open,
  onOpenChange,
  bots,
  initialProfile,
  openScreen,
  theme,
  onCreated,
}: CreateGroupModalProps) {
  const toast = useToast();
  const invokeCreateGroup = useRpc(RPC_CREATE_GROUP);
  const [name, setName] = useState("");
  const [selectedProfiles, setSelectedProfiles] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setName("");
      setSelectedProfiles(getDefaultSelectedGroupProfiles(bots, initialProfile));
      setSubmitError(null);
    }
    wasOpenRef.current = open;
  }, [open, bots, initialProfile]);

  const servedBots = bots.filter(isSelectableGroupBot);
  const unservedBots = bots.filter((bot) => !isSelectableGroupBot(bot));
  const selectedSet = new Set(selectedProfiles);
  const atMemberLimit = selectedProfiles.length >= MAX_GROUP_MEMBERS;
  const payloadPreview = buildCreateGroupPayload({
    name,
    selectedProfiles,
    bots,
  });
  const canSubmit = payloadPreview.ok && !submitting;

  function handleOpenChange(nextOpen: boolean) {
    if (submitting) {
      return;
    }
    onOpenChange(nextOpen);
  }

  function handleToggleMember(profile: string) {
    if (submitting) {
      return;
    }
    setSubmitError(null);
    setSelectedProfiles((current) => {
      if (current.includes(profile)) {
        return current.filter((item) => item !== profile);
      }
      if (current.length >= MAX_GROUP_MEMBERS) {
        return current;
      }
      return [...current, profile];
    });
  }

  async function handleCreate() {
    if (submitting) {
      return;
    }
    const payload = buildCreateGroupPayload({
      name,
      selectedProfiles,
      bots,
    });
    if (!payload.ok) {
      setSubmitError(payload.error);
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const { room } = await invokeCreateGroup({
        name: payload.name,
        members: payload.members,
      });
      onOpenChange(false);
      onCreated?.(room);
      openScreen({
        screenId: "group-chat",
        params: { roomId: room.roomId, roomName: room.name },
      });
    } catch (error) {
      const message = toErrorMessage(error);
      setSubmitError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal title="New Group Chat" open={open} onOpenChange={handleOpenChange}>
      <Modal.Content>
        <View style={styles.section}>
          <Text style={[styles.label, { color: theme.colors.foreground }]}>
            Room name
          </Text>
          <TextInput
            value={name}
            onChangeText={(next) => {
              setName(next);
              if (submitError) {
                setSubmitError(null);
              }
            }}
            placeholder="Optional (defaults to selected bot names)"
            placeholderTextColor={theme.colors.foregroundMuted}
            maxLength={MAX_GROUP_NAME_CHARS}
            editable={!submitting}
            style={[
              styles.input,
              {
                backgroundColor: theme.colors.surface0,
                borderColor: theme.colors.border,
                color: theme.colors.foreground,
              },
            ]}
          />
        </View>

        <View style={styles.section}>
          <View style={styles.membersHeader}>
            <Text style={[styles.label, { color: theme.colors.foreground }]}>
              Members
            </Text>
            <Text
              style={[
                styles.countHint,
                {
                  color:
                    selectedProfiles.length >= MIN_GROUP_MEMBERS
                      ? theme.colors.accent
                      : theme.colors.foregroundMuted,
                },
              ]}
            >
              {selectedProfiles.length} / {MAX_GROUP_MEMBERS} selected (min {MIN_GROUP_MEMBERS})
            </Text>
          </View>

          {servedBots.length < MIN_GROUP_MEMBERS ? (
            <View
              style={[
                styles.emptyNotice,
                {
                  backgroundColor: theme.colors.surface1,
                  borderColor: theme.colors.border,
                },
              ]}
            >
              <Text style={[styles.emptyNoticeText, { color: theme.colors.foregroundMuted }]}>
                At least {MIN_GROUP_MEMBERS} running Hermes bots are required to create a group room.
              </Text>
            </View>
          ) : null}

          <View style={styles.botList}>
            {servedBots.map((bot) => {
              const selected = selectedSet.has(bot.profile);
              const disabled = submitting || (!selected && atMemberLimit);
              const displayName = bot.title.trim() || bot.profile;

              return (
                <Pressable
                  key={bot.profile}
                  accessibilityRole="checkbox"
                  accessibilityLabel={`Select ${displayName} (@${bot.profile})`}
                  accessibilityState={{ checked: selected, disabled }}
                  disabled={disabled}
                  onPress={() => handleToggleMember(bot.profile)}
                  style={[
                    styles.botRow,
                    {
                      backgroundColor: selected
                        ? theme.colors.surface2
                        : theme.colors.surface0,
                      borderColor: selected
                        ? theme.colors.accent
                        : theme.colors.border,
                      opacity: disabled && !selected ? 0.5 : 1,
                    },
                  ]}
                >
                  <BotAvatar
                    profile={bot.profile}
                    title={displayName}
                    avatarDataUrl={bot.avatarDataUrl}
                    size={28}
                    statusTone={bot.isRunning ? "running" : "online"}
                    statusBorderColor={
                      selected ? theme.colors.surface2 : theme.colors.surface0
                    }
                    theme={theme}
                  />
                  <View style={styles.botMeta}>
                    <View style={styles.botTitleRow}>
                      <Text
                        style={[styles.botName, { color: theme.colors.foreground }]}
                        numberOfLines={1}
                      >
                        {displayName}
                      </Text>
                      <Text
                        style={[styles.botHandle, { color: theme.colors.accent }]}
                        numberOfLines={1}
                      >
                        @{bot.profile}
                      </Text>
                    </View>
                    {bot.description ? (
                      <Text
                        style={[
                          styles.botDescription,
                          { color: theme.colors.foregroundMuted },
                        ]}
                        numberOfLines={1}
                      >
                        {bot.description}
                      </Text>
                    ) : null}
                  </View>
                  <View
                    style={[
                      styles.checkbox,
                      {
                        backgroundColor: selected
                          ? theme.colors.accent
                          : theme.colors.surface1,
                        borderColor: selected
                          ? theme.colors.accent
                          : theme.colors.border,
                      },
                    ]}
                  >
                    {selected ? (
                      <Icon
                        name="Check"
                        size={12}
                        color={theme.colors.accentForeground}
                      />
                    ) : null}
                  </View>
                </Pressable>
              );
            })}

            {unservedBots.map((bot) => {
              const displayName = bot.title.trim() || bot.profile;
              return (
                <View
                  key={bot.profile}
                  style={[
                    styles.botRow,
                    styles.unservedRow,
                    {
                      backgroundColor: theme.colors.surface0,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <BotAvatar
                    profile={bot.profile}
                    title={displayName}
                    avatarDataUrl={bot.avatarDataUrl}
                    size={28}
                    statusTone="offline"
                    statusBorderColor={theme.colors.surface0}
                    theme={theme}
                  />
                  <View style={styles.botMeta}>
                    <Text
                      style={[styles.botName, { color: theme.colors.foregroundMuted }]}
                      numberOfLines={1}
                    >
                      {displayName}
                    </Text>
                  </View>
                  <Text style={[styles.offlineTag, { color: theme.colors.foregroundMuted }]}>
                    offline
                  </Text>
                </View>
              );
            })}
          </View>
        </View>

        {submitError ? (
          <View
            style={[
              styles.errorBox,
              {
                backgroundColor: theme.colors.surface1,
                borderColor: theme.colors.statusDanger,
              },
            ]}
          >
            <Text style={[styles.errorText, { color: theme.colors.statusDanger }]}>
              {submitError}
            </Text>
          </View>
        ) : null}

        <View style={styles.footer}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancel"
            disabled={submitting}
            onPress={() => handleOpenChange(false)}
            style={[
              styles.footerButton,
              {
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
                opacity: submitting ? 0.5 : 1,
              },
            ]}
          >
            <Text style={[styles.footerButtonText, { color: theme.colors.foreground }]}>
              Cancel
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={submitting ? "Creating group" : "Create group"}
            disabled={!canSubmit}
            onPress={() => void handleCreate()}
            style={[
              styles.footerButton,
              styles.primaryButton,
              {
                backgroundColor: canSubmit
                  ? theme.colors.accent
                  : theme.colors.surface2,
                borderColor: canSubmit
                  ? theme.colors.accent
                  : theme.colors.border,
                opacity: canSubmit ? 1 : 0.55,
              },
            ]}
          >
            <Text
              style={[
                styles.footerButtonText,
                {
                  color: canSubmit
                    ? theme.colors.accentForeground
                    : theme.colors.foregroundMuted,
                },
              ]}
            >
              {submitting ? "Creating..." : "Create Group"}
            </Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: 8,
  },
  label: {
    fontSize: 13,
    fontWeight: "600",
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
  },
  membersHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  countHint: {
    fontSize: 12,
    fontWeight: "500",
  },
  emptyNotice: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
  },
  emptyNoticeText: {
    fontSize: 12,
    lineHeight: 17,
  },
  botList: {
    gap: 8,
  },
  botRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  unservedRow: {
    opacity: 0.5,
  },
  botMeta: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  botTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  botName: {
    fontSize: 13,
    fontWeight: "600",
    flexShrink: 1,
  },
  botHandle: {
    fontSize: 12,
    fontWeight: "500",
  },
  botDescription: {
    fontSize: 11,
    lineHeight: 15,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  offlineTag: {
    fontSize: 11,
    fontWeight: "500",
  },
  errorBox: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  errorText: {
    fontSize: 12,
    lineHeight: 17,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    paddingTop: 4,
  },
  footerButton: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryButton: {
    minWidth: 120,
  },
  footerButtonText: {
    fontSize: 13,
    fontWeight: "600",
  },
});
