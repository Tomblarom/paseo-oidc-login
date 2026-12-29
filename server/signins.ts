import { createHash, randomBytes } from "node:crypto";
import type { Identity } from "./adapter";
import type { GroupMapping, Permission } from "../shared/settings";
import { permissionsFor } from "./groups";
import type { Grant, State, StateStore } from "./state";

export const TICKET_TTL_MS = 24 * 60 * 60 * 1000;
/** A ticket close to its end is replaced, so the button in the app never leads nowhere at once. */
const TICKET_REUSE_MS = 60 * 60 * 1000;

export const personKey = ({ provider, subject }: Identity) =>
  createHash("sha256").update(`${provider}\n${subject}`).digest("base64url");

export type Verdict = { valid: true; expiresAt: number } | { valid: false };

/** The settings a sign-in is measured against. */
export interface Rules {
  /** The name of the configured issuer. */
  provider: string;
  claim: string;
  mappings: readonly GroupMapping[];
}

/** What the settings give somebody who signed in like this, or `null` when it is nothing. */
export function entitled(grant: Grant, rules: Rules): Permission[] | null {
  if (grant.provider !== rules.provider || grant.claim !== rules.claim) return null;
  return permissionsFor(grant.groups, rules.mappings)?.permissions ?? null;
}

export const samePermissions = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((permission) => b.includes(permission));

export function grantOf(state: Readonly<State>, accountId: string): Grant | null {
  for (const entries of [state.signIns, state.pending]) {
    for (const entry of Object.values(entries)) {
      if (entry.accountId === accountId) return entry.grant;
    }
  }
  return null;
}

/** A newer grant replaces the older one everywhere, so no older copy can give anything back. */
export function setGrant(state: State, accountId: string, grant: Grant): void {
  for (const entries of [state.signIns, state.pending]) {
    for (const entry of Object.values(entries)) {
      if (entry.accountId === accountId) entry.grant = grant;
    }
  }
}

/**
 * Whether this device's sign-in still holds. The settings apply at once: the account has to carry
 * exactly what they give now. A shorter lifetime applies at once, a longer one only to later
 * sign-ins.
 */
export function judge(
  state: Readonly<State>,
  device: { credentialId: string; accountId: string },
  now: number,
  lifetimeMs: number,
  rules: Rules,
): Verdict {
  const signIn = state.signIns[device.credentialId];
  if (!signIn || signIn.accountId !== device.accountId) return { valid: false };
  const due = entitled(signIn.grant, rules);
  if (!due || !samePermissions(due, signIn.grant.permissions)) return { valid: false };
  const expiresAt = Math.min(signIn.expiresAt, signIn.authAt + lifetimeMs);
  return now < expiresAt ? { valid: true, expiresAt } : { valid: false };
}

/** The renewal ticket of a device. Retrying does not make new ones. */
export function ticketFor(
  store: StateStore,
  device: { credentialId: string; accountId: string },
  now: number,
): string {
  for (const [ticket, entry] of Object.entries(store.value.tickets)) {
    if (
      entry.credentialId === device.credentialId &&
      entry.accountId === device.accountId &&
      entry.until - now > TICKET_REUSE_MS
    ) {
      return ticket;
    }
  }
  const ticket = randomBytes(24).toString("base64url");
  store.update((draft) => {
    dropTickets(draft, device.credentialId);
    draft.tickets[ticket] = {
      credentialId: device.credentialId,
      accountId: device.accountId,
      until: now + TICKET_TTL_MS,
    };
  });
  return ticket;
}

export function dropTickets(state: State, credentialId: string): void {
  for (const [ticket, entry] of Object.entries(state.tickets)) {
    if (entry.credentialId === credentialId) delete state.tickets[ticket];
  }
}

/** Forgets the unused links of an account, so that none can be redeemed. */
export function dropPending(state: State, accountId: string): void {
  for (const [id, pending] of Object.entries(state.pending)) {
    if (pending.accountId === accountId) delete state.pending[id];
  }
}

export function dropDevice(state: State, credentialId: string): void {
  delete state.signIns[credentialId];
  dropTickets(state, credentialId);
}

export function dropAccount(state: State, accountId: string): void {
  for (const entries of [state.signIns, state.pending, state.tickets] as const) {
    for (const [key, entry] of Object.entries(entries)) {
      if (entry.accountId === accountId) delete entries[key];
    }
  }
}

export interface DeviceUse {
  id: string;
  lastUsedAt: string;
}

/**
 * Which device redeemed an invitation the plugin issued. Paseo does not say, so this answers only
 * when there is exactly one possibility:
 *
 * - one device of the account did not exist when the link was made: it is that one;
 * - none is new, so a known device enrolled again: it is the only one used since then;
 * - anything else: no device gets the sign-in, and the person signs in again on the device.
 */
export function redeemer(
  pending: { known: readonly string[]; issuedAt: number },
  devices: readonly DeviceUse[],
): string | null {
  const added = devices.filter((device) => !pending.known.includes(device.id));
  if (added.length === 1) return added[0]!.id;
  if (added.length > 1) return null;
  const used = devices.filter((device) => Date.parse(device.lastUsedAt) >= pending.issuedAt);
  return used.length === 1 ? used[0]!.id : null;
}
