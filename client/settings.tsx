import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  copyText,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  connectionTestRpc,
  devicesRpc,
  signOutRpc,
  statusRpc,
  type Problem,
} from "../shared/contracts";
import {
  configSettings,
  grantsAdministration,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  roleOf,
  type Config,
  type GroupMapping,
  type Role,
} from "../shared/settings";
import { messages, type Messages } from "./messages";

type Theme = PluginSurfaceProps["theme"];

function useStyles(theme: Theme) {
  return {
    text: { color: theme.colors.foreground },
    muted: { color: theme.colors.foregroundMuted },
    box: { padding: 12, gap: 6 },
  };
}

function Note({ theme, children, muted }: { theme: Theme; children: string; muted?: boolean }) {
  const styles = useStyles(theme);
  return <Text style={muted ? styles.muted : styles.text}>{children}</Text>;
}

const describe = (t: Messages, kind: "problem" | "warning", entry: Problem) =>
  `• ${t[`${kind}_${entry.code}` as keyof Messages] ?? entry.code}${entry.detail ? ` ${entry.detail}` : ""}`;

function Status({
  theme,
  t,
  version,
}: {
  theme: Theme;
  t: Messages;
  version: string;
}) {
  const styles = useStyles(theme);
  const read = useRpc(statusRpc);
  const status = useQuery({ queryKey: ["oidc-status", version], queryFn: () => read({}) });
  const test = useRpc(connectionTestRpc);
  // The test sends a request through the proxy, which can change what the status warns about.
  const run = useMutation({ mutationFn: () => test({}), onSettled: () => void status.refetch() });
  return (
    <SettingsSection title={t.status}>
      <SettingsCard testID="oidc-status">
        <View style={styles.box}>
          {status.isPending ? <Note theme={theme}>{t.loading}</Note> : null}
          {status.error ? <Note theme={theme}>{status.error.message}</Note> : null}
          {status.data ? (
            <Note theme={theme}>{status.data.ready ? t.ready : t.notReady}</Note>
          ) : null}
          {status.data?.problems.map((problem) => (
            <Note key={problem.code} theme={theme}>
              {describe(t, "problem", problem)}
            </Note>
          ))}
          {status.data && !status.data.ready ? (
            <Note theme={theme} muted>
              {t.notReadyVisitors}
            </Note>
          ) : null}
          {status.data?.warnings.length ? <Note theme={theme}>{t.warnings}</Note> : null}
          {status.data?.warnings.map((warning) => (
            <Note key={warning.code} theme={theme} muted>
              {describe(t, "warning", warning)}
            </Note>
          ))}
        </View>
        {status.data?.redirectUri ? (
          <SettingsAction
            label={t.redirectUri}
            hint={status.data.redirectUri}
            actionLabel={t.copy}
            onPress={() => void copyText(status.data!.redirectUri!)}
          />
        ) : null}
        {status.data?.signInUrl ? (
          <SettingsAction
            label={t.signInUrl}
            hint={status.data.signInUrl}
            actionLabel={t.copy}
            onPress={() => void copyText(status.data!.signInUrl!)}
          />
        ) : null}
        <SettingsAction
          label={t.test}
          actionLabel={run.isPending ? t.testRunning : t.testRun}
          disabled={run.isPending}
          onPress={() => run.mutate()}
        />
        {run.data ? (
          <View style={styles.box}>
            {run.data.checks.map((check) => (
              <Note key={check.id} theme={theme}>
                {`${t[`check_${check.id}`]}: ${t[`result_${check.result}`]}${check.detail ? ` (${check.detail})` : ""}`}
              </Note>
            ))}
          </View>
        ) : null}
        {run.error ? (
          <View style={styles.box}>
            <Note theme={theme}>{run.error.message}</Note>
          </View>
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}

function Mapping({
  theme,
  t,
  mapping,
  disabled,
  onChange,
  onRemove,
}: {
  theme: Theme;
  t: Messages;
  mapping: GroupMapping;
  disabled: boolean;
  onChange(mapping: GroupMapping): void;
  onRemove(): void;
}) {
  const styles = useStyles(theme);
  const [custom, setCustom] = useState(() => roleOf(mapping.permissions) === null);
  const role = custom ? "custom" : (roleOf(mapping.permissions) ?? "custom");
  return (
    <SettingsCard>
      <SettingsInput
        label={t.group}
        initialValue={mapping.group}
        disabled={disabled}
        onChangeText={(group) => onChange({ ...mapping, group })}
      />
      <SettingsSelect<Role | "custom">
        label={t.role}
        value={role}
        disabled={disabled}
        options={(["viewer", "collaborator", "owner", "custom"] as const).map((value) => ({
          value,
          label: t[`role_${value}`],
        }))}
        onValueChange={(value) => {
          setCustom(value === "custom");
          if (value !== "custom") {
            onChange({ ...mapping, permissions: [...ROLE_PERMISSIONS[value]] });
          }
        }}
      />
      {role === "custom"
        ? PERMISSIONS.map((permission) => (
            <SettingsSwitch
              key={permission}
              label={permission}
              disabled={disabled}
              value={mapping.permissions.includes(permission)}
              onValueChange={(on) =>
                onChange({
                  ...mapping,
                  permissions: PERMISSIONS.filter((entry) =>
                    entry === permission ? on : mapping.permissions.includes(entry),
                  ),
                })
              }
            />
          ))
        : null}
      {grantsAdministration(mapping.permissions) ? (
        <View style={styles.box}>
          <Note theme={theme}>{`⚠ ${t.adminWarning}`}</Note>
        </View>
      ) : null}
      <SettingsAction
        label={t.removeGroup}
        actionLabel={t.remove}
        disabled={disabled}
        onPress={onRemove}
      />
    </SettingsCard>
  );
}

interface Draft {
  values: Config;
  revision: string;
  /** Stable row identities, so removing a group does not move text between fields. */
  rows: number[];
  proxies: string;
  days: string;
}

const draftOf = (values: Config, revision: string): Draft => ({
  values,
  revision,
  rows: values.groups.map((_, index) => index),
  proxies: values.trustedProxies.join(", "),
  days: String(Math.round((values.lifetimeHours / 24) * 10000) / 10000),
});

function Form({
  theme,
  t,
  settings,
}: {
  theme: Theme;
  t: Messages;
  settings: Extract<ReturnType<typeof useSettings<typeof configSettings.schema>>, { status: "ready" }>;
}) {
  // The draft keeps the revision it was made from, so another client's change is not overwritten.
  const [draft, setDraft] = useState(() => draftOf(settings.values, settings.revision));
  const [generation, setGeneration] = useState(0);
  const { values } = draft;
  const disabled = settings.saving;
  const change = (patch: Partial<Config>) =>
    setDraft((current) => ({ ...current, values: { ...current.values, ...patch } }));
  const text = (key: "publicUrl" | "daemonAddress" | "listenHost" | "issuer" | "clientId" | "clientSecretFile" | "scopes" | "groupsClaim", label: string, hint?: string) => (
    <SettingsInput
      label={label}
      hint={hint}
      initialValue={values[key]}
      disabled={disabled}
      onChangeText={(value) => change({ [key]: value.trim() })}
    />
  );
  const renew = (next: Draft) => {
    setDraft(next);
    setGeneration((value) => value + 1);
  };

  return (
    <View key={generation}>
      <SettingsSection title={t.addresses}>
        <SettingsCard>
          {text("publicUrl", t.publicUrl, t.publicUrlHint)}
          {text("daemonAddress", t.daemonAddress)}
          <SettingsSwitch
            label={t.daemonTls}
            value={values.daemonTls}
            disabled={disabled}
            onValueChange={(daemonTls) => change({ daemonTls })}
          />
          {text("listenHost", t.listenHost)}
          <SettingsInput
            label={t.listenPort}
            initialValue={String(values.listenPort)}
            disabled={disabled}
            onChangeText={(value) => change({ listenPort: Number(value) })}
          />
          <SettingsInput
            label={t.trustedProxies}
            hint={t.trustedProxiesHint}
            initialValue={draft.proxies}
            disabled={disabled}
            onChangeText={(proxies) => {
              setDraft((current) => ({ ...current, proxies }));
              change({
                trustedProxies: proxies
                  .split(",")
                  .map((entry) => entry.trim())
                  .filter(Boolean),
              });
            }}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={t.provider}>
        <SettingsCard>
          {text("issuer", t.issuer)}
          {text("clientId", t.clientId)}
          {text("clientSecretFile", t.clientSecretFile, t.clientSecretFileHint)}
          {text("scopes", t.scopes)}
          {text("groupsClaim", t.groupsClaim)}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={t.signIn}>
        <SettingsCard>
          <SettingsInput
            label={t.lifetime}
            initialValue={draft.days}
            disabled={disabled}
            onChangeText={(days) => {
              setDraft((current) => ({ ...current, days }));
              change({ lifetimeHours: Number(days.replace(",", ".")) * 24 });
            }}
          />
          <SettingsSwitch
            label={t.requireFreshLogin}
            value={values.requireFreshLogin}
            disabled={disabled}
            onValueChange={(requireFreshLogin) => change({ requireFreshLogin })}
          />
          <SettingsSelect<Config["appLanguage"]>
            label={t.language}
            value={values.appLanguage}
            disabled={disabled}
            options={[
              { value: "auto", label: t.language_auto },
              { value: "en", label: "English" },
              { value: "de", label: "Deutsch" },
            ]}
            onValueChange={(appLanguage) => change({ appLanguage })}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={t.groups}>
        <Note theme={theme} muted>
          {t.groupsHint}
        </Note>
        {values.groups.map((mapping, index) => (
          <Mapping
            key={draft.rows[index]}
            theme={theme}
            t={t}
            mapping={mapping}
            disabled={disabled}
            onChange={(next) =>
              change({ groups: values.groups.map((entry, at) => (at === index ? next : entry)) })
            }
            onRemove={() =>
              setDraft((current) => ({
                ...current,
                rows: current.rows.filter((_, at) => at !== index),
                values: {
                  ...current.values,
                  groups: current.values.groups.filter((_, at) => at !== index),
                },
              }))
            }
          />
        ))}
        <SettingsCard>
          <SettingsAction
            label={t.addGroup}
            actionLabel={t.add}
            disabled={disabled}
            onPress={() =>
              setDraft((current) => ({
                ...current,
                rows: [...current.rows, Math.max(-1, ...current.rows) + 1],
                values: {
                  ...current.values,
                  groups: [
                    ...current.values.groups,
                    { group: "", permissions: [...ROLE_PERMISSIONS.collaborator] },
                  ],
                },
              }))
            }
          />
        </SettingsCard>
      </SettingsSection>
      <View style={{ marginBottom: 24 }}>
        <SettingsCard testID="oidc-save">
          <SettingsAction
            label={t.saved}
            actionLabel={t.save}
            disabled={disabled}
            onPress={() => void settings.save(draft.values, draft.revision)}
          />
          <SettingsAction
            label=""
            actionLabel={t.discard}
            disabled={disabled}
            onPress={() => renew(draftOf(settings.values, settings.revision))}
          />
          {settings.saveError ? (
            <SettingsRow label={settings.saveError}>
              <View />
            </SettingsRow>
          ) : null}
        </SettingsCard>
      </View>
    </View>
  );
}

function Devices({ theme, t }: { theme: Theme; t: Messages }) {
  const styles = useStyles(theme);
  const list = useRpc(devicesRpc);
  const devices = useQuery({ queryKey: ["oidc-devices"], queryFn: () => list({}) });
  const signOut = useRpc(signOutRpc);
  const remove = useMutation({
    mutationFn: (credentialId: string) => signOut({ credentialId }),
    onSettled: () => void devices.refetch(),
  });
  const when = (value: string) => new Date(value).toLocaleString();
  const state = (device: { signedInAt: string | null; expiresAt: string | null }) => {
    if (!device.signedInAt || !device.expiresAt) return t.unknownSignIn;
    if (Date.parse(device.expiresAt) <= Date.now()) {
      return `${t.expired} (${when(device.expiresAt)})`;
    }
    return `${t.signedIn} ${when(device.signedInAt)}, ${t.until} ${when(device.expiresAt)}`;
  };
  return (
    <SettingsSection title={t.devices}>
      <SettingsCard testID="oidc-devices">
        {devices.data?.devices.length === 0 ? (
          <View style={styles.box}>
            <Note theme={theme}>{t.noDevices}</Note>
          </View>
        ) : null}
        {devices.error || remove.error ? (
          <View style={styles.box}>
            <Note theme={theme}>{(devices.error ?? remove.error)!.message}</Note>
          </View>
        ) : null}
        {devices.data?.devices.map((device) => (
          <SettingsAction
            key={device.credentialId}
            label={`${device.accountLabel} · ${device.deviceLabel} (${device.clientType})`}
            hint={`${state(device)} · ${t.lastUsed} ${when(device.lastUsedAt)}`}
            actionLabel={t.signOut}
            disabled={remove.isPending}
            onPress={() => remove.mutate(device.credentialId)}
          />
        ))}
        <SettingsAction
          label=""
          actionLabel={t.reload}
          onPress={() => void devices.refetch()}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

export function OidcSettings({ theme, locale }: PluginSurfaceProps & { locale: string }) {
  const settings = useSettings(configSettings);
  const language =
    (settings.status === "ready" && settings.values.appLanguage === "de") || locale.startsWith("de")
      ? "de"
      : "en";
  const t = messages(language);
  const styles = useStyles(theme);

  if (settings.status === "loading") return <Note theme={theme}>{t.loading}</Note>;
  if (settings.status !== "ready") {
    return (
      <View style={styles.box}>
        <Note theme={theme}>{t.ownersOnly}</Note>
        <Note theme={theme} muted>
          {settings.error}
        </Note>
        <SettingsAction label="" actionLabel={t.reload} onPress={() => void settings.reload()} />
        {settings.status === "invalid" ? (
          <SettingsAction label="" actionLabel={t.reset} onPress={() => void settings.reset()} />
        ) : null}
      </View>
    );
  }
  return (
    <View>
      {/* Keyed, so a connection test never stays next to settings it did not test. */}
      <Status key={`status-${settings.revision}`} theme={theme} t={t} version={settings.revision} />
      <Form key={`form-${settings.revision}`} theme={theme} t={t} settings={settings} />
      <Devices theme={theme} t={t} />
      {/* Paseo's own sections follow without a gap. */}
      <View style={{ marginBottom: 24 }}>
        <Note theme={theme} muted>
          {t.limits}
        </Note>
      </View>
    </View>
  );
}
