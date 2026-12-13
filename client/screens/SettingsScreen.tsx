import {
  type PluginSurfaceProps,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { RELAY_SETTINGS, RPC_RECONNECT_HERMES } from "../../shared/contracts.js";
import type { PluginSettingsValues } from "../../shared/types.js";
import { useRelaySnapshot } from "../hooks/useRelayState.js";
import {
  describeConnectionStatus,
  hasSettingsDraftChanges,
  validateSettingsDraft,
} from "../models/screen-view-models.js";

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const TRANSPORT_OPTIONS: ReadonlyArray<{
  readonly label: string;
  readonly value: PluginSettingsValues["transportMode"];
}> = [
  { label: "SSH tunnel (remote gateway)", value: "ssh" },
  { label: "Local gateway", value: "local" },
];

/** Plugin settings screen editing `RELAY_SETTINGS` and triggering `RPC_RECONNECT_HERMES`. */
export function SettingsScreen({ host, layout }: PluginSurfaceProps) {
  const toast = useToast();
  const settings = useSettings(RELAY_SETTINGS);
  const { snapshot, refresh } = useRelaySnapshot(host.id);
  const reconnectHermes = useRpc(RPC_RECONNECT_HERMES);

  const [draftState, setDraftState] = useState<{
    readonly revision: string;
    readonly values: PluginSettingsValues;
  } | null>(null);
  const [resetCounter, setResetCounter] = useState(0);
  const [pendingFailureKind, setPendingFailureKind] = useState<
    "save" | "reset" | null
  >(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [reconnectError, setReconnectError] = useState<string | null>(null);

  const connectionInfo = describeConnectionStatus(snapshot?.connection);

  useEffect(() => {
    if (!pendingFailureKind || settings.saving) {
      return;
    }
    const fallback =
      pendingFailureKind === "save"
        ? "Failed to save Hermes Relay settings"
        : "Failed to reset Hermes Relay settings";
    toast.error(settings.saveError ?? fallback);
    setPendingFailureKind(null);
  }, [pendingFailureKind, settings.saving, settings.saveError, toast]);

  async function handleReconnect() {
    if (reconnecting) {
      return;
    }
    setReconnecting(true);
    setReconnectError(null);
    try {
      const result = await reconnectHermes({});
      const nextInfo = describeConnectionStatus(result.status);
      if (result.status.kind === "error") {
        setReconnectError(result.status.message);
        toast.error(`Hermes reconnect error: ${result.status.message}`);
      } else {
        toast.show(`Hermes status: ${nextInfo.label}`, {
          variant: result.status.kind === "connected" ? "success" : "info",
        });
      }
      await refresh();
    } catch (error) {
      const message = toErrorMessage(error);
      setReconnectError(message);
      toast.error(message);
    } finally {
      setReconnecting(false);
    }
  }

  function renderSettingsBody() {
    switch (settings.status) {
      case "loading":
        return (
          <SettingsSection title="Relay Configuration">
            <SettingsCard>
              <SettingsAction
                label="Loading settings"
                hint="Fetching saved Hermes Relay settings from the Paseo daemon..."
                actionLabel="Reload"
                disabled
                onPress={() => void settings.reload()}
              />
            </SettingsCard>
          </SettingsSection>
        );

      case "error":
        return (
          <SettingsSection title="Relay Configuration">
            <SettingsCard>
              <SettingsAction
                label="Failed to load settings"
                error={settings.error}
                actionLabel="Retry"
                onPress={() => void settings.reload()}
              />
            </SettingsCard>
          </SettingsSection>
        );

      case "invalid":
        return (
          <SettingsSection title="Relay Configuration">
            <SettingsCard>
              <SettingsAction
                label="Stored settings are invalid"
                error={settings.error}
                actionLabel="Reset to Defaults"
                disabled={settings.saving}
                onPress={() => {
                  setPendingFailureKind(null);
                  void settings.reset().then((ok) => {
                    if (ok) {
                      setDraftState(null);
                      setResetCounter((count) => count + 1);
                      toast.show("Settings restored to defaults", { variant: "info" });
                    } else {
                      setPendingFailureKind("reset");
                    }
                  });
                }}
              />
              <SettingsAction
                label="Reload from daemon"
                actionLabel="Reload"
                disabled={settings.saving}
                onPress={() => void settings.reload()}
              />
            </SettingsCard>
          </SettingsSection>
        );

      case "ready": {
        const currentValues =
          draftState && draftState.revision === settings.revision
            ? draftState.values
            : settings.values;

        const updateDraft = (patch: Partial<PluginSettingsValues>) => {
          setDraftState({
            revision: settings.revision,
            values: {
              ...currentValues,
              ...patch,
            },
          });
        };

        const validation = validateSettingsDraft(currentValues);
        const dirty = hasSettingsDraftChanges(settings.values, currentValues);

        const handleSave = async () => {
          if (!validation.ok || settings.saving) {
            return;
          }
          setPendingFailureKind(null);
          const saved = await settings.save(validation.values, settings.revision);
          if (saved) {
            setDraftState(null);
            toast.show("Hermes Relay settings saved", { variant: "success" });
          } else {
            setPendingFailureKind("save");
          }
        };

        const handleReset = async () => {
          if (settings.saving) {
            return;
          }
          setPendingFailureKind(null);
          const ok = await settings.reset();
          if (ok) {
            setDraftState(null);
            setResetCounter((count) => count + 1);
            toast.show("Settings restored to defaults", { variant: "info" });
          } else {
            setPendingFailureKind("reset");
          }
        };

        return (
          <>
            <SettingsSection title="Gateway Transport">
              <SettingsCard>
                <SettingsSelect
                  label="Transport Mode"
                  hint="SSH forwards the remote gateway on zotDebian; Local connects to a local gateway."
                  value={currentValues.transportMode}
                  options={TRANSPORT_OPTIONS}
                  disabled={settings.saving}
                  onValueChange={(transportMode) => updateDraft({ transportMode })}
                />
                <SettingsInput
                  key={`sshHost:${settings.revision}:${resetCounter}`}
                  label="SSH Host"
                  hint="SSH host alias running the shared Hermes gateway."
                  initialValue={currentValues.sshHost}
                  placeholder="zotDebian"
                  error={validation.ok ? null : (validation.fieldErrors.sshHost ?? null)}
                  disabled={settings.saving}
                  onChangeText={(sshHost) => updateDraft({ sshHost })}
                />
                <SettingsInput
                  key={`sshCommand:${settings.revision}:${resetCounter}`}
                  label="SSH Command Override"
                  hint="Optional custom ssh executable or wrapper."
                  initialValue={currentValues.sshCommand}
                  placeholder="ssh"
                  disabled={settings.saving}
                  onChangeText={(sshCommand) => updateDraft({ sshCommand })}
                />
                <SettingsInput
                  key={`hermesCommand:${settings.revision}:${resetCounter}`}
                  label="Hermes Command Override"
                  hint="Optional custom hermes binary path on the target host."
                  initialValue={currentValues.hermesCommand}
                  placeholder="hermes"
                  disabled={settings.saving}
                  onChangeText={(hermesCommand) => updateDraft({ hermesCommand })}
                />
              </SettingsCard>
            </SettingsSection>

            <SettingsSection title="Worker Linking & Sync">
              <SettingsCard>
                <SettingsInput
                  key={`defaultOwnerBot:${settings.revision}:${resetCounter}`}
                  label="Default Owner Bot"
                  hint="Fallback Hermes bot profile for Paseo agents without a bot label."
                  initialValue={currentValues.defaultOwnerBot}
                  placeholder="poteto"
                  error={
                    validation.ok
                      ? null
                      : (validation.fieldErrors.defaultOwnerBot ?? null)
                  }
                  disabled={settings.saving}
                  onChangeText={(defaultOwnerBot) => updateDraft({ defaultOwnerBot })}
                />
                <SettingsInput
                  key={`botLabelKey:${settings.revision}:${resetCounter}`}
                  label="Bot Label Key"
                  hint="Paseo agent label key checked before falling back to the default owner."
                  initialValue={currentValues.botLabelKey}
                  placeholder="hermes-bot"
                  error={
                    validation.ok ? null : (validation.fieldErrors.botLabelKey ?? null)
                  }
                  disabled={settings.saving}
                  onChangeText={(botLabelKey) => updateDraft({ botLabelKey })}
                />
                <SettingsSwitch
                  label="Sync Allow Once Clicks"
                  hint="Send a follow-up sync message to the owning bot when Allow Once is clicked."
                  value={currentValues.syncAllowOnce}
                  disabled={settings.saving}
                  onValueChange={(syncAllowOnce) => updateDraft({ syncAllowOnce })}
                />
              </SettingsCard>
            </SettingsSection>

            <SettingsSection title="Save Changes">
              <SettingsCard>
                <SettingsAction
                  label="Apply Configuration"
                  hint={dirty ? "You have unsaved changes." : "Settings match daemon state."}
                  error={settings.saveError}
                  actionLabel={settings.saving ? "Saving..." : "Save Settings"}
                  disabled={!dirty || !validation.ok || settings.saving}
                  onPress={() => void handleSave()}
                />
                <SettingsAction
                  label="Restore Defaults"
                  hint="Reset all Hermes Relay options to their default values."
                  actionLabel="Reset Defaults"
                  disabled={settings.saving}
                  onPress={() => void handleReset()}
                />
              </SettingsCard>
            </SettingsSection>
          </>
        );
      }

      default: {
        const _exhaustive: never = settings;
        return _exhaustive;
      }
    }
  }

  return (
    <View style={[styles.container, { padding: layout.compact ? 12 : 16 }]}>
      <SettingsSection title="Hermes Connection">
        <SettingsCard>
          <SettingsAction
            label={`Gateway Status: ${connectionInfo.label}`}
            hint={
              connectionInfo.detail ??
              `Connected host: ${host.label}`
            }
            error={reconnectError}
            actionLabel={reconnecting ? "Reconnecting..." : "Reconnect Hermes"}
            disabled={reconnecting}
            onPress={() => void handleReconnect()}
          />
        </SettingsCard>
      </SettingsSection>

      {renderSettingsBody()}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 18,
  },
});
