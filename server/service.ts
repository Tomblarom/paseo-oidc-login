/** What a sign-in does to accounts and devices, and what the admission hook answers. */
import type { Device } from "../shared/contracts";
import type { Config, Permission } from "../shared/settings";
import {
  AccountRemovedError,
  type Gate,
  type Host,
  type HostAccount,
  type HostDevice,
  type Identity,
} from "./adapter";
import { publicAddress } from "./config";
import {
  dropAccount,
  dropDevice,
  dropPending,
  dropTickets,
  entitled,
  grantOf,
  judge,
  personKey,
  redeemer,
  samePermissions,
  setGrant,
  ticketFor,
  type Rules,
} from "./signins";
import { providerName } from "./oidc";
import type { Grant, State, StateStore } from "./state";
import { texts } from "./texts";

export const INVITATION_TTL_MS = 5 * 60 * 1000;
/** How long the admission hook waits for something under way that decides its answer. */
const BINDING_WAIT_MS = 5000;
/** Paseo wants an account to have at least one permission. */
const LEAST: Permission[] = ["daemon.read"];
/** Pauses before the host is asked again for something that failed. */
const RETRY_DELAYS_MS = [1000, 5000, 15_000];

export interface SignIn {
  identity: Identity;
  label: string;
  /** The mapped groups the person was in, and the claim that listed them. */
  groups: string[];
  claim: string;
  permissions: Permission[];
  authAt: number;
  /** When the sign-in this comes from was started in the browser. */
  startedAt: number;
}

export type Renewal = "renewed" | "other_account" | "device_gone" | "signed_out";

/** The person was signed out or removed after this sign-in began. */
export class SignedOutError extends Error {}

export interface ServiceOptions {
  host: Host;
  state: StateStore;
  config: () => Config;
  log: (message: string) => void;
  now?: () => number;
  /** Only tests shorten these. */
  retryDelaysMs?: readonly number[];
}

export function createSignInService(options: ServiceOptions) {
  const { host, state, config, log, now = Date.now, retryDelaysMs = RETRY_DELAYS_MS } = options;
  /** One change at a time per person, so two sign-ins cannot mix their links. */
  const locks = new Map<string, Promise<unknown>>();
  /** Redemptions being matched to a device, per account. */
  const bindings = new Map<string, Promise<void>>();
  /** Rights being written, per account. */
  const writing = new Map<string, Promise<void>>();

  const failed = (what: string) => (error: Error) => void log(`${what} failed: ${error.name}`);
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  function exclusive<T>(identity: Identity, work: () => Promise<T>): Promise<T> {
    const key = `${identity.provider}\n${identity.subject}`;
    const next = (locks.get(key) ?? Promise.resolve()).then(work, work);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    locks.set(key, settled);
    void settled.then(() => {
      if (locks.get(key) === settled) locks.delete(key);
    });
    return next;
  }

  /**
   * Whether the person was signed out or removed since `startedAt`. A link, a confirmation page or a
   * sign-in under way must not bring back what was just taken away.
   */
  const closedSince = (identity: Identity, startedAt: number) => {
    const closed = state.value.closed[personKey(identity)];
    // One in the future was written before the clock was set back, and says nothing about now.
    return closed !== undefined && closed >= startedAt && closed <= now();
  };
  const close = (draft: State, identity: Identity) => {
    draft.closed[personKey(identity)] = now();
  };

  const lifetimeMs = () => config().lifetimeHours * 60 * 60 * 1000;
  const find = async (identity: Identity) =>
    (await host.accounts()).find(
      (account) =>
        account.identity.provider === identity.provider &&
        account.identity.subject === identity.subject,
    );

  function awaited(work: Promise<void> | undefined): Promise<void> {
    if (!work) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, BINDING_WAIT_MS);
      void work.finally(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  const bound = (accountId: string) => awaited(bindings.get(accountId));

  const rules = (): Rules => ({
    provider: providerName(config().issuer),
    claim: config().groupsClaim,
    mappings: config().groups,
  });

  const grantFor = (signIn: SignIn) => ({
    provider: signIn.identity.provider,
    claim: signIn.claim,
    groups: signIn.groups,
    permissions: signIn.permissions,
  });

  /**
   * Gives an account the rights of a grant and records it. Paseo may take them, and then its answer
   * or writing the state may fail. So before other rights than the recorded ones are sent, the state
   * records `[]`: not known, which refuses until a later write succeeds. If that cannot be recorded,
   * nothing is sent.
   */
  function write(
    identity: Identity,
    label: string,
    grant: Grant & { permissions: Permission[] },
    accountId: string | undefined,
  ): Promise<string> {
    const work = (async () => {
      const recorded = accountId ? grantOf(state.value, accountId) : null;
      if (recorded) {
        const kept = samePermissions(recorded.permissions, grant.permissions);
        const permissions = kept ? grant.permissions : [];
        state.update((draft) => setGrant(draft, accountId!, { ...grant, permissions }));
      }
      const id = await host.upsertPerson(identity, label, grant.permissions);
      state.update((draft) => setGrant(draft, id, grant));
      return id;
    })();
    if (accountId) {
      const done = () => void writing.delete(accountId);
      writing.set(accountId, work.then(done, done));
    }
    return work;
  }

  /** Asks again, a few times, for what the host could not do. */
  async function retried<T>(work: () => Promise<T>): Promise<T> {
    for (const delay of retryDelaysMs) {
      try {
        return await work();
      } catch {
        await pause(delay);
      }
    }
    return work();
  }

  /** Closes the connections of each account. One that fails keeps nobody else's open. */
  async function endAll(accountIds: readonly string[]): Promise<void> {
    let left = accountIds;
    for (const delay of [...retryDelaysMs, null]) {
      const still: string[] = [];
      for (const accountId of left) {
        await host.endSessions(accountId).catch((error) => {
          still.push(accountId);
          failed("Closing the connections of an account")(error);
        });
      }
      if (!still.length || delay === null) return;
      await pause(delay);
      left = still;
    }
  }

  /**
   * Gives an account what the settings allow its person now. `true` when its open connections have to
   * be judged again. Nothing is deleted: correcting the settings restores what they were.
   */
  async function settle(account: HostAccount): Promise<boolean> {
    const grant = grantOf(state.value, account.id);
    // No sign-in on file: its devices are refused anyway.
    if (!grant) return true;
    const due = entitled(grant, rules());
    const permissions = due ?? LEAST;
    if (!samePermissions(permissions, grant.permissions)) {
      // Until this is written, the account does not carry what is due, so its devices are refused.
      await write(account.identity, account.label, { ...grant, permissions }, account.id);
      return true;
    }
    return !due;
  }

  /** The settings being applied to the accounts; the admission hook waits for it. */
  let settling: Promise<void> | undefined;

  /** Applies the settings to every account. With `close`, ends what has to be judged again. */
  function apply(close = true): Promise<void> {
    const unclosed: string[] = [];
    const run = async () => {
      for (const account of await retried(() => host.accounts())) {
        const changed = await exclusive(account.identity, () => settle(account)).catch((error) => {
          failed("Applying the settings to an account")(error);
          return true;
        });
        if (changed && close) {
          await host.endSessions(account.id).catch(() => void unclosed.push(account.id));
        }
      }
    };
    const next: Promise<void> = (settling ?? Promise.resolve())
      .then(run)
      .catch(failed("Applying the settings"))
      .finally(() => {
        if (settling === next) settling = undefined;
      });
    settling = next;
    // Tried again outside `settling`, so that no connection waits for it.
    return next.then(() => endAll(unclosed));
  }

  async function match(invitationId: string): Promise<void> {
    const pending = state.value.pending[invitationId];
    if (!pending) return;
    const account = (await host.accounts()).find((entry) => entry.id === pending.accountId);
    const device = redeemer(pending, account?.devices ?? []);
    state.update((draft) => {
      // The newest grant of the account, not the one read before the wait.
      const grant = grantOf(draft, pending.accountId) ?? pending.grant;
      delete draft.pending[invitationId];
      if (!device) return;
      draft.signIns[device] = {
        accountId: pending.accountId,
        authAt: pending.authAt,
        expiresAt: pending.expiresAt,
        grant,
      };
      dropTickets(draft, device);
    });
    if (!device) log("A link was redeemed, but the device could not be told apart; it signs in again.");
  }

  const gate: Gate = {
    async admit(device) {
      const current = config();
      const text = texts(current.appLanguage);
      try {
        await awaited(settling);
        await bound(device.accountId);
        await awaited(writing.get(device.accountId));
        const verdict = judge(state.value, device, now(), lifetimeMs(), rules());
        if (verdict.valid) return { allow: true, expiresAt: verdict.expiresAt };
        const address = publicAddress(current.publicUrl);
        if (!address) return { allow: false, message: text.appExpiredNoAddress };
        return {
          allow: false,
          message: text.appExpired,
          action: {
            url: `${address.base}/renew?t=${ticketFor(state, device, now())}`,
            label: text.appSignIn,
          },
        };
      } catch (error) {
        // Paseo lets a device in when this hook throws, so a failure here has to be an answer.
        log(`Judging a device failed: ${(error as Error).name}`);
        return { allow: false, message: text.appExpiredNoAddress };
      }
    },
    awaits(accountId) {
      return Object.values(state.value.pending).some(
        (pending) => pending.accountId === accountId && pending.until > now(),
      );
    },
    redeemed(invitationId) {
      // Registered before anything is awaited: the admission of this device is asked right after.
      const accountId = state.value.pending[invitationId]?.accountId;
      if (!accountId) return;
      const binding: Promise<void> = (bindings.get(accountId) ?? Promise.resolve())
        .then(() => match(invitationId))
        .catch((error) => log(`Matching a redeemed link failed: ${(error as Error).name}`))
        .finally(() => {
          if (bindings.get(accountId) === binding) bindings.delete(accountId);
        });
      bindings.set(accountId, binding);
    },
    invitationCancelled(invitationId) {
      if (!state.value.pending[invitationId]) return;
      state.update((draft) => void delete draft.pending[invitationId]);
    },
    deviceRevoked(credentialId) {
      const { signIns, tickets } = state.value;
      if (
        !signIns[credentialId] &&
        !Object.values(tickets).some((ticket) => ticket.credentialId === credentialId)
      ) {
        return;
      }
      state.update((draft) => dropDevice(draft, credentialId));
    },
    accountRevoked(accountId) {
      state.update((draft) => dropAccount(draft, accountId));
    },
  };

  /**
   * Closes the connections of everybody this plugin made an account for, so that the host judges them
   * again. Their apps reconnect by themselves; agents and the owner's connections are not touched.
   * The host's own list counts, not the sign-ins: a device may have none.
   */
  async function reconnect(): Promise<void> {
    const accounts = await retried(() => host.accounts()).catch(failed("Listing the accounts"));
    if (accounts) await endAll(accounts.map((account) => account.id));
  }

  return {
    gate,
    reconnect,
    closedSince,
    apply,

    /**
     * While the plugin was stopped or being replaced, Paseo let every enrolled device in, without an
     * end. Such connections are closed now, and once more when the host is known to ask the hook:
     * until then a device that reconnects is let in again. `live` says when that is.
     */
    async start(live: Promise<boolean>, { settings = true } = {}): Promise<void> {
      // The settings may have changed while the plugin was not running. Unreadable ones change nothing.
      if (settings) await apply(false);
      await reconnect();
      const confirmed = await live.catch(() => false);
      if (!confirmed) log("Could not confirm that Paseo asks this plugin; closing connections again.");
      await reconnect();
    },

    /** A link for a new device. It replaces any unused link of the same person. */
    enroll(signIn: SignIn): Promise<{ token: string }> {
      return exclusive(signIn.identity, async () => {
        if (closedSince(signIn.identity, signIn.startedAt)) throw new SignedOutError();
        const grant = grantFor(signIn);
        const known = (await find(signIn.identity))?.id;
        const accountId = await write(signIn.identity, signIn.label, grant, known);
        await host.revokeInvitations(accountId);
        await bound(accountId);
        state.update((draft) => dropPending(draft, accountId));
        const account = (await host.accounts()).find((entry) => entry.id === accountId);
        const issuedAt = now();
        const invitation = await host.issueInvitation(accountId, INVITATION_TTL_MS);
        try {
          state.update((draft) => {
            draft.pending[invitation.id] = {
              accountId,
              authAt: signIn.authAt,
              expiresAt: signIn.authAt + lifetimeMs(),
              issuedAt,
              known: (account?.devices ?? []).map((device) => device.id),
              until: issuedAt + INVITATION_TTL_MS + 60_000,
              grant,
            };
          });
        } catch (error) {
          await host.revokeInvitation(invitation.id);
          throw error;
        }
        return { token: invitation.token };
      });
    },

    /** The device a renewal is for, as the person will recognize it. */
    async device(credentialId: string, accountId: string): Promise<HostDevice | null> {
      const account = (await host.accounts()).find((entry) => entry.id === accountId);
      return account?.devices.find((device) => device.id === credentialId) ?? null;
    },

    /** Whether this person is the one the device belongs to. */
    async owns(identity: Identity, accountId: string): Promise<boolean> {
      return (await find(identity))?.id === accountId;
    },

    renew(
      signIn: SignIn,
      target: { credentialId: string; accountId: string },
    ): Promise<Renewal> {
      return exclusive(signIn.identity, async () => {
        if (closedSince(signIn.identity, signIn.startedAt)) return "signed_out";
        const accounts = await host.accounts();
        const account = accounts.find((entry) => entry.id === target.accountId);
        if (!account?.devices.some((device) => device.id === target.credentialId)) {
          return "device_gone";
        }
        if ((await find(signIn.identity))?.id !== account.id) return "other_account";
        const grant = grantFor(signIn);
        await write(signIn.identity, signIn.label, grant, account.id);
        state.update((draft) => {
          draft.signIns[target.credentialId] = {
            accountId: account.id,
            authAt: signIn.authAt,
            expiresAt: signIn.authAt + lifetimeMs(),
            grant,
          };
          dropTickets(draft, target.credentialId);
        });
        return "renewed";
      });
    },

    /**
     * The person signed in and no group of theirs is mapped. `groups` is everything the provider
     * said, under `claim`. Their devices go if the provider took the groups away. If the settings
     * changed instead, nothing is deleted, so that correcting a mistake restores it.
     */
    turnAway(identity: Identity, groups: readonly string[], claim: string): Promise<void> {
      return exclusive(identity, async () => {
        // Also without an account: a confirmation page may still be open from before.
        state.update((draft) => close(draft, identity));
        const known = await find(identity);
        if (!known) return;
        const grant = grantOf(state.value, known.id);
        const kept = grant?.groups.filter((group) => groups.includes(group)) ?? [];
        if (grant && (grant.claim !== claim || kept.length)) {
          if (grant.claim === claim) {
            state.update((draft) => setGrant(draft, known.id, { ...grant, groups: kept }));
          }
          // If the account cannot be updated, it stays refused and is closed all the same.
          const changed = await settle(known).catch((error) => {
            failed("Updating an account")(error);
            return true;
          });
          if (changed) await endAll([known.id]);
          return;
        }
        // Their devices go, and agents keep running. Refused from here on, whatever of this fails.
        await bound(known.id);
        state.update((draft) => dropAccount(draft, known.id));
        // Listed again: no link of theirs can be redeemed any more.
        for (const device of (await find(identity))?.devices ?? []) {
          await host.revokeDevice(device.id).catch(failed("Removing a device"));
        }
        await host.revokeInvitations(known.id).catch(failed("Cancelling unused links"));
        await endAll([known.id]);
        log("Removed the devices of a person who is in no mapped group.");
      });
    },

    async devices(through: Host = host): Promise<Device[]> {
      const signIns = state.value.signIns;
      return (await through.accounts()).flatMap((account) =>
        account.devices.map((device) => {
          const current = signIns[device.id];
          // One the settings no longer cover is listed as having to sign in again.
          const due = current && entitled(current.grant, rules());
          const signIn = due && samePermissions(due, current.grant.permissions) ? current : undefined;
          return {
            accountId: account.id,
            accountLabel: account.label,
            credentialId: device.id,
            deviceLabel: device.label,
            clientType: device.clientType,
            lastUsedAt: device.lastUsedAt,
            signedInAt: signIn ? new Date(signIn.authAt).toISOString() : null,
            expiresAt: signIn
              ? new Date(Math.min(signIn.expiresAt, signIn.authAt + lifetimeMs())).toISOString()
              : null,
          };
        }),
      );
    },

    /**
     * Removes one enrolled device, and whatever its person could still use to enroll another one
     * without signing in anew. `through` carries the permissions of the person asking.
     */
    async signOut(credentialId: string, through: Host = host): Promise<boolean> {
      const account = (await through.accounts()).find((entry) =>
        entry.devices.some((device) => device.id === credentialId),
      );
      if (!account) return false;
      return exclusive(account.identity, async () => {
        await bound(account.id);
        try {
          // Refused from here on: this device, and every unused link of its person.
          state.update((draft) => {
            close(draft, account.identity);
            dropPending(draft, account.id);
            dropDevice(draft, credentialId);
          });
        } catch (error) {
          // The device goes all the same.
          failed("Recording a sign-out")(error as Error);
        }
        // Then the device, and only then the links: nothing may keep the device from being removed.
        const revoked = await through.revokeDevice(credentialId);
        try {
          await through.revokeInvitations(account.id);
        } catch (error) {
          failed("Cancelling unused links")(error as Error);
          throw new Error(
            "The device was signed out, but Paseo could not cancel this person's unused links. The plugin refuses them.",
          );
        }
        return revoked;
      });
    },
  };
}

export type SignInService = ReturnType<typeof createSignInService>;
export { AccountRemovedError };
