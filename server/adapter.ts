/**
 * Everything that depends on Paseo's access interface. When that interface changes, this is the file
 * to replace; docs/plan.md lists the announced changes.
 */
import type { PluginAccount, PluginServerContext } from "@getpaseo/plugin/server";
import { PLUGIN_ID, type Permission } from "../shared/settings";

/** Marks an account as made by this plugin, and says which provider account it belongs to. */
const MARK = PLUGIN_ID;

export interface Identity {
  /** A short, stable name for the issuer; see `providerName`. */
  provider: string;
  subject: string;
}

/**
 * Whether Paseo keeps this subject as it is. It trims it and stores text as UTF-8, so a subject with
 * white space around it, or with half a character, would land on somebody else's account. Beyond 256
 * characters it refuses. Case is kept. Observed with 0.23.0; dev/probes/attacks.mjs checks it.
 */
export const keptByHost = (subject: string) =>
  subject !== "" &&
  subject === subject.trim() &&
  !/\p{Surrogate}/u.test(subject) &&
  [...subject].length <= 256;

export interface HostDevice {
  id: string;
  label: string;
  clientType: string;
  lastUsedAt: string;
}

export interface HostAccount {
  id: string;
  label: string;
  identity: Identity;
  devices: HostDevice[];
}

export interface Host {
  /** Whether callers without any credential are kept out, whatever a password says. */
  isProtected(): Promise<boolean>;
  /** Only the accounts this plugin made. */
  accounts(): Promise<HostAccount[]>;
  upsertPerson(identity: Identity, label: string, permissions: Permission[]): Promise<string>;
  issueInvitation(accountId: string, ttlMs: number): Promise<{ id: string; token: string }>;
  /** Cancels every unused invitation for the account. */
  revokeInvitations(accountId: string): Promise<void>;
  revokeInvitation(invitationId: string): Promise<void>;
  revokeDevice(credentialId: string): Promise<boolean>;
  endSessions(accountId: string): Promise<void>;
}

export class AccountRemovedError extends Error {}

function markOf(metadata: unknown): Identity | null {
  const mark = (metadata as Record<string, unknown> | undefined)?.[MARK] as
    | { provider?: unknown; subject?: unknown }
    | undefined;
  return typeof mark?.provider === "string" && typeof mark.subject === "string"
    ? { provider: mark.provider, subject: mark.subject }
    : null;
}

// Taken from the plugin context: an installed plugin has no `@getpaseo/client` of its own.
export function hostAccess(paseo: PluginServerContext["paseo"]): Host {
  return {
    async isProtected() {
      return (await paseo.access.status()).policy.mode === "protected";
    },
    async accounts() {
      const { accounts } = await paseo.access.accounts.list();
      return accounts.flatMap((account) => {
        const identity = markOf(account.metadata);
        if (!identity) return [];
        return [
          {
            id: account.id,
            label: account.label,
            identity,
            devices: (account.credentials ?? [])
              .filter((credential) => credential.revokedAt === null)
              .map(({ id, label, clientType, lastUsedAt }) => ({ id, label, clientType, lastUsedAt })),
          },
        ];
      });
    },
    async upsertPerson(identity, label, permissions) {
      try {
        const account = await paseo.access.accounts.upsertExternal({
          provider: identity.provider,
          subject: identity.subject,
          label,
          permissions,
          metadata: { [MARK]: { provider: identity.provider, subject: identity.subject } },
        });
        return account.id;
      } catch (error) {
        // An account the owner removed stays removed.
        if ((error as { code?: string }).code === "account_revoked" || /revoked/i.test(String(error))) {
          throw new AccountRemovedError("The account was removed by the owner.");
        }
        throw error;
      }
    },
    async issueInvitation(accountId, ttlMs) {
      const { invitation, token } = await paseo.access.invitations.create({
        targetKind: "existing_account",
        targetAccountId: accountId,
        expiresInMs: ttlMs,
      });
      return { id: invitation.id, token };
    },
    async revokeInvitations(accountId) {
      for (const invitation of await paseo.access.invitations.list()) {
        if (invitation.targetAccountId === accountId) {
          await paseo.access.invitations.revoke(invitation.id);
        }
      }
    },
    async revokeInvitation(invitationId) {
      await paseo.access.invitations.revoke(invitationId);
    },
    async revokeDevice(credentialId) {
      return (await paseo.access.credentials.revoke(credentialId)).revoked;
    },
    async endSessions(accountId) {
      await paseo.access.sessions.evict({ accountId });
    },
  };
}

/** The link an app redeems with a device key it makes itself. Only direct connections have one. */
export function inviteLink(
  daemon: { host: string; port: number },
  tls: boolean,
  token: string,
): string {
  return `tcp://${daemon.host}:${daemon.port}?${tls ? "ssl=true&" : ""}invite=${encodeURIComponent(token)}`;
}

/** Whether a page is the web app Paseo's daemon serves (`features.webUi`). */
export const isWebApp = (body: string) => body.includes("<title>Paseo</title>");

export interface Gate {
  /**
   * Judges a saved device sign-in of an account this plugin made. `allow` carries the time the host
   * closes the connection; this is where Paseo's own sign-in expiry would be written instead.
   */
  admit(device: {
    credentialId: string;
    accountId: string;
  }): Promise<
    | { allow: true; expiresAt: number }
    | { allow: false; message: string; action?: { url: string; label: string } }
  >;
  /** Whether an invitation the plugin issued for this account is still waiting for its device. */
  awaits(accountId: string): boolean;
  redeemed(invitationId: string): void;
  invitationCancelled(invitationId: string): void;
  deviceRevoked(credentialId: string): void;
  accountRevoked(accountId: string): void;
}

const isManaged = (account: PluginAccount) => !account.service && markOf(account.metadata) !== null;

/** Names no account. An invitation for it can only tell whether the plugin's hooks are asked. */
const PROBE_ACCOUNT = `${PLUGIN_ID}-hook-probe`;
const PROBE_ATTEMPTS = 65;

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });

/** Registers the plugin's hooks. */
export function registerGate(server: PluginServerContext, gate: Gate) {
  const host = hostAccess(server.paseo);
  let asked = false;

  server.addHook("access.admit.before", async ({ request }, { account }) => {
    // Only saved device sign-ins are judged. The password, the local socket and agents' own access
    // carry none, so the owner and running agents are never affected.
    if (!request.credentialId || !isManaged(account)) return;
    const verdict = await gate.admit({ credentialId: request.credentialId, accountId: account.id });
    if (verdict.allow) {
      return { type: "allow", expiresAt: new Date(verdict.expiresAt).toISOString() };
    }
    return {
      type: "deny",
      reason: "signin_expired",
      message: verdict.message,
      ...(verdict.action ? { action: { type: "open_url" as const, ...verdict.action } } : {}),
    };
  });

  // Devices of these accounts come from the sign-in page only, so a sign-in cannot reach a device
  // somebody else invited.
  server.addHook("access.invitation.before", async ({ request }, { account }) => {
    if (request.targetKind !== "existing_account" || !request.targetAccountId) return;
    if (request.kind === "create" && account.service && account.metadata.pluginId === PLUGIN_ID) {
      if (request.targetAccountId !== PROBE_ACCOUNT) return;
      asked = true;
      return { type: "deny", message: "Probe of the plugin's hooks." };
    }
    if (request.kind === "redeem" && gate.awaits(request.targetAccountId)) return;
    if (!(await host.accounts()).some((entry) => entry.id === request.targetAccountId)) return;
    return {
      type: "deny",
      message: "Devices of this account are added through the sign-in page.",
    };
  });

  server.addHook("access.invitation.change.after", async ({ action, invitationId }) => {
    if (!invitationId) return;
    if (action === "redeemed") gate.redeemed(invitationId);
    if (action === "revoked") gate.invitationCancelled(invitationId);
  });

  server.addHook("access.account.change.after", async (event) => {
    if (event.action === "credential_revoked") gate.deviceRevoked(event.credentialId);
    if (event.action === "revoked") gate.accountRevoked(event.accountId);
  });

  return {
    /**
     * Resolves once Paseo asks this plugin's hooks, the admission hook among them: they are all
     * published in one step, some time after the plugin's entry has returned, and nothing announces
     * it. So the plugin asks for an invitation the host can never make. The host asks the hooks
     * before it looks for the account, and nothing is created either way.
     *
     * `false` means it could not be confirmed, or the plugin is stopping.
     */
    async whenLive(signal: AbortSignal): Promise<boolean> {
      for (let attempt = 0; attempt < PROBE_ATTEMPTS && !signal.aborted; attempt++) {
        await server.paseo.access.invitations
          .create({ targetKind: "existing_account", targetAccountId: PROBE_ACCOUNT, expiresInMs: 1000 })
          .catch(() => {});
        if (asked) return true;
        await pause(Math.min(50 * 2 ** attempt, 2000), signal);
      }
      return false;
    },
  };
}
