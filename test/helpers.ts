import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import type { Host, HostAccount, Identity } from "../server/adapter";
import { AccountRemovedError } from "../server/adapter";
import { providerName } from "../server/oidc";
import { createSignInService, type SignIn } from "../server/service";
import { openState } from "../server/state";
import { configSchema, type Config } from "../shared/settings";

export function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "oidc-login-test-"));
  after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** Paseo's accounts, invitations and device keys, as far as the plugin uses them. */
export function fakeHost(now: () => number) {
  const accounts = new Map<string, HostAccount & { permissions: string[]; removed?: boolean }>();
  const invitations = new Map<string, { accountId: string; token: string }>();
  let counter = 0;
  const events: string[] = [];
  const fake = {
    protected: true,
    /** Accounts whose update fails, by subject. */
    broken: new Set<string>(),
    /** Run after an update took effect; throwing is an answer that got lost. */
    updated: (() => {}) as () => void | Promise<void>,
    /** How often listing the accounts still fails. */
    unlisted: 0,
    /** How often closing an account's connections still fails. */
    stuck: new Map<string, number>(),
    /** Unused invitations cannot be cancelled. */
    uncancellable: false,
    events,
    accountsById: accounts,
    invitations,
    /** What Paseo does when a device redeems: a known key keeps its ID. */
    redeem(token: string, deviceKey: string) {
      const found = [...invitations.entries()].find(([, value]) => value.token === token);
      if (!found) return null;
      const [invitationId, { accountId }] = found;
      invitations.delete(invitationId);
      const account = accounts.get(accountId)!;
      let device = account.devices.find((entry) => entry.label === deviceKey);
      if (!device) {
        device = { id: `cred_${++counter}`, label: deviceKey, clientType: "cli", lastUsedAt: "" };
        account.devices.push(device);
      }
      device.lastUsedAt = new Date(now()).toISOString();
      return { invitationId, accountId, credentialId: device.id };
    },
    /** A reconnect with a saved key records the use. */
    touch(credentialId: string) {
      for (const account of accounts.values()) {
        const device = account.devices.find((entry) => entry.id === credentialId);
        if (device) device.lastUsedAt = new Date(now()).toISOString();
      }
    },
    remove(accountId: string) {
      const account = accounts.get(accountId)!;
      account.removed = true;
      account.devices = [];
    },
  };
  // Paseo trims the subject before it looks the account up.
  const same = (a: Identity, b: Identity) =>
    a.provider === b.provider && a.subject.trim() === b.subject.trim();
  const host: Host = {
    isProtected: async () => fake.protected,
    async accounts() {
      if (fake.unlisted > 0) {
        fake.unlisted--;
        throw new Error("the host could not list");
      }
      return structuredClone([...accounts.values()].filter((account) => !account.removed));
    },
    async upsertPerson(identity, label, permissions) {
      let account = [...accounts.values()].find((entry) => same(entry.identity, identity));
      if (account?.removed) throw new AccountRemovedError("removed");
      if (fake.broken.has(identity.subject)) throw new Error("the host could not write");
      if (!account) {
        account = { id: `acc_${++counter}`, label, identity, devices: [], permissions };
        accounts.set(account.id, account);
      }
      Object.assign(account, { label, permissions });
      await fake.updated();
      return account.id;
    },
    async issueInvitation(accountId) {
      const id = `inv_${++counter}`;
      const token = `token-${counter}`;
      invitations.set(id, { accountId, token });
      return { id, token };
    },
    async revokeInvitations(accountId) {
      if (fake.uncancellable) throw new Error("the host could not cancel");
      for (const [id, value] of invitations) {
        if (value.accountId === accountId) invitations.delete(id);
      }
    },
    async revokeInvitation(id) {
      invitations.delete(id);
    },
    async revokeDevice(credentialId) {
      for (const account of accounts.values()) {
        const before = account.devices.length;
        account.devices = account.devices.filter((device) => device.id !== credentialId);
        if (account.devices.length !== before) {
          events.push(`revoked ${credentialId}`);
          return true;
        }
      }
      return false;
    },
    async endSessions(accountId) {
      const left = fake.stuck.get(accountId) ?? 0;
      if (left > 0) {
        fake.stuck.set(accountId, left - 1);
        throw new Error("the host could not save");
      }
      events.push(`ended ${accountId}`);
    },
  };
  return { fake, host };
}

export const testConfig = (patch: Partial<Config> = {}): Config =>
  configSchema.parse({
    publicUrl: "http://127.0.0.1:1/signin",
    daemonAddress: "127.0.0.1:2",
    daemonTls: false,
    issuer: "http://127.0.0.1:3/",
    clientId: "client",
    groups: [{ group: "paseo-users", permissions: ["workspace.read"] }],
    lifetimeHours: 1,
    ...patch,
  });

export function fixture(start = Date.UTC(2030, 0, 1)) {
  const clock = { time: start };
  const now = () => clock.time;
  const directory = temporaryDirectory();
  const logs: string[] = [];
  const log = (message: string) => void logs.push(message);
  const { fake, host } = fakeHost(now);
  const settings = { value: testConfig() };
  const state = openState(directory, log, now);
  const config = () => settings.value;
  const retryDelaysMs = [0, 0];
  const service = createSignInService({ host, state, config, log, now, retryDelaysMs });
  return { clock, now, directory, logs, log, fake, host, settings, state, service };
}

export const person = (
  subject: string,
  at: number,
  issuer = providerName(testConfig().issuer),
): SignIn => ({
  identity: { provider: issuer, subject },
  label: subject,
  groups: ["paseo-users"],
  claim: "groups",
  permissions: ["workspace.read"],
  authAt: at,
  startedAt: at,
});
