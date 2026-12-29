/** What a sign-in does to accounts and devices, and what the admission hook answers. */
import type { Device } from "../shared/contracts";
import type { Config, Permission } from "../shared/settings";
import { AccountRemovedError, type Gate, type Host, type HostDevice, type Identity } from "./adapter";
import { publicAddress } from "./config";
import {
  dropAccount,
  dropDevice,
  dropTickets,
  judge,
  personKey,
  redeemer,
  ticketFor,
} from "./signins";
import type { State, StateStore } from "./state";
import { texts } from "./texts";

export const INVITATION_TTL_MS = 5 * 60 * 1000;
/** How long the admission hook waits for the host's own account list after a redemption. */
const BINDING_WAIT_MS = 5000;

export interface SignIn {
  identity: Identity;
  label: string;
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
}

export function createSignInService({ host, state, config, log, now = Date.now }: ServiceOptions) {
  /** One change at a time per person, so two sign-ins cannot mix their links. */
  const locks = new Map<string, Promise<unknown>>();
  /** Redemptions being matched to a device, per account. */
  const bindings = new Map<string, Promise<void>>();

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
  const closedSince = (identity: Identity, startedAt: number) =>
    (state.value.closed[personKey(identity)] ?? -Infinity) >= startedAt;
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

  function bound(accountId: string): Promise<void> {
    const binding = bindings.get(accountId);
    if (!binding) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, BINDING_WAIT_MS);
      void binding.finally(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  async function match(invitationId: string): Promise<void> {
    const pending = state.value.pending[invitationId];
    if (!pending) return;
    const account = (await host.accounts()).find((entry) => entry.id === pending.accountId);
    const device = redeemer(pending, account?.devices ?? []);
    state.update((draft) => {
      delete draft.pending[invitationId];
      if (!device) return;
      draft.signIns[device] = {
        accountId: pending.accountId,
        authAt: pending.authAt,
        expiresAt: pending.expiresAt,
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
        await bound(device.accountId);
        const verdict = judge(state.value, device, now(), lifetimeMs());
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
    for (const account of await host.accounts()) await host.endSessions(account.id);
  }

  return {
    gate,
    reconnect,
    closedSince,

    /**
     * While the plugin was stopped or being replaced, Paseo let every enrolled device in, without an
     * end. Such connections are closed now, and once more when the host is known to ask the hook:
     * until then a device that reconnects is let in again. `live` says when that is.
     */
    async start(live: Promise<boolean>): Promise<void> {
      await reconnect();
      if (!(await live)) log("Could not confirm that Paseo asks this plugin; closing connections again.");
      await reconnect();
    },

    /** A link for a new device. It replaces any unused link of the same person. */
    enroll(signIn: SignIn): Promise<{ token: string }> {
      return exclusive(signIn.identity, async () => {
        if (closedSince(signIn.identity, signIn.startedAt)) throw new SignedOutError();
        const accountId = await host.upsertPerson(
          signIn.identity,
          signIn.label,
          signIn.permissions,
        );
        await host.revokeInvitations(accountId);
        await bound(accountId);
        state.update((draft) => {
          for (const [id, pending] of Object.entries(draft.pending)) {
            if (pending.accountId === accountId) delete draft.pending[id];
          }
        });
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
        await host.upsertPerson(signIn.identity, signIn.label, signIn.permissions);
        state.update((draft) => {
          draft.signIns[target.credentialId] = {
            accountId: account.id,
            authAt: signIn.authAt,
            expiresAt: signIn.authAt + lifetimeMs(),
          };
          dropTickets(draft, target.credentialId);
        });
        return "renewed";
      });
    },

    /** The provider no longer grants this person anything: their devices go. Agents keep running. */
    remove(identity: Identity): Promise<boolean> {
      return exclusive(identity, async () => {
        // Also without an account: a confirmation page may still be open from before.
        state.update((draft) => close(draft, identity));
        const known = await find(identity);
        if (!known) return false;
        await host.revokeInvitations(known.id);
        await bound(known.id);
        state.update((draft) => dropAccount(draft, known.id));
        // Listed again: no new link can be redeemed any more.
        for (const device of (await find(identity))?.devices ?? []) {
          await host.revokeDevice(device.id);
        }
        await host.endSessions(known.id);
        log("Removed the devices of a person who is in no mapped group.");
        return true;
      });
    },

    async devices(through: Host = host): Promise<Device[]> {
      const signIns = state.value.signIns;
      return (await through.accounts()).flatMap((account) =>
        account.devices.map((device) => {
          const signIn = signIns[device.id];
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
        state.update((draft) => {
          close(draft, account.identity);
          for (const [id, pending] of Object.entries(draft.pending)) {
            if (pending.accountId === account.id) delete draft.pending[id];
          }
        });
        await through.revokeInvitations(account.id);
        await bound(account.id);
        const revoked = await through.revokeDevice(credentialId);
        state.update((draft) => dropDevice(draft, credentialId));
        return revoked;
      });
    },
  };
}

export type SignInService = ReturnType<typeof createSignInService>;
export { AccountRemovedError };
