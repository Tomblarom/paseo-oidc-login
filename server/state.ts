import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const id = z.string().max(128);

/**
 * What a person's last sign-in showed, and what their account was given for it. Everything one
 * account has on file carries the same, newest grant.
 */
const grant = z.object({
  provider: id,
  /** The claim the groups were read from. */
  claim: z.string().max(100),
  /** Only the groups that were mapped then. */
  groups: z.array(z.string().max(256)).max(50),
  /** As last written to the account; empty while a write is not known to have succeeded. */
  permissions: z.array(z.string().max(64)).max(32),
});
export type Grant = z.infer<typeof grant>;

const stateSchema = z.object({
  version: z.literal(1),
  /** Device (credential ID) to its last sign-in at the provider. */
  signIns: z.record(id, z.object({ accountId: id, authAt: z.number(), expiresAt: z.number(), grant })),
  /** Invitation ID to the sign-in waiting for the device that redeems it. */
  pending: z.record(
    id,
    z.object({
      accountId: id,
      authAt: z.number(),
      expiresAt: z.number(),
      issuedAt: z.number(),
      known: z.array(id),
      until: z.number(),
      grant,
    }),
  ),
  /** Renewal ticket to the device it renews. */
  tickets: z.record(id, z.object({ credentialId: id, accountId: id, until: z.number() })),
  /** Spent one-time values, until they would have expired anyway. */
  used: z.record(id, z.number()),
  /** Person to when they were last signed out or removed. Sign-ins started before that end there. */
  closed: z.record(id, z.number()).default({}),
});
export type State = z.infer<typeof stateSchema>;

export const LIMITS = { signIns: 5000, pending: 500, tickets: 5000, used: 5000, closed: 5000 };
/** Longer than a sign-in in the browser can stay open. */
export const KEEP_CLOSED_MS = 60 * 60 * 1000;
/** An expired sign-in is forgotten after this; an unknown device has to sign in just the same. */
export const KEEP_EXPIRED_MS = 30 * 24 * 60 * 60 * 1000;

const empty = (): State => ({
  version: 1,
  signIns: {},
  pending: {},
  tickets: {},
  used: {},
  closed: {},
});

function trim<T>(entries: Record<string, T>, limit: number, age: (value: T) => number): void {
  const keys = Object.keys(entries);
  if (keys.length <= limit) return;
  keys.sort((a, b) => age(entries[a]!) - age(entries[b]!));
  for (const key of keys.slice(0, keys.length - limit)) delete entries[key];
}

export function prune(state: State, now: number): void {
  // The newest of each account stays: it says which groups its person was last seen in.
  const newest = new Map<string, number>();
  for (const { accountId, authAt } of Object.values(state.signIns)) {
    newest.set(accountId, Math.max(authAt, newest.get(accountId) ?? 0));
  }
  for (const [key, value] of Object.entries(state.signIns)) {
    if (value.expiresAt + KEEP_EXPIRED_MS <= now && value.authAt < newest.get(value.accountId)!) {
      delete state.signIns[key];
    }
  }
  for (const entries of [state.pending, state.tickets] as const) {
    for (const [key, value] of Object.entries(entries)) {
      if (value.until <= now) delete entries[key];
    }
  }
  for (const [key, until] of Object.entries(state.used)) {
    if (until <= now) delete state.used[key];
  }
  for (const [key, at] of Object.entries(state.closed)) {
    // One in the future is left over from before the clock was set back.
    if (at + KEEP_CLOSED_MS <= now || at > now) delete state.closed[key];
  }
  trim(state.signIns, LIMITS.signIns, (value) => value.expiresAt);
  trim(state.pending, LIMITS.pending, (value) => value.until);
  trim(state.tickets, LIMITS.tickets, (value) => value.until);
  trim(state.used, LIMITS.used, (value) => value);
  trim(state.closed, LIMITS.closed, (value) => value);
}

/** Writes a file only the daemon's user can read, and replaces the old one in one step. */
export function writePrivate(path: string, content: string | Uint8Array): void {
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    const file = openSync(temporary, "wx", 0o600);
    try {
      writeSync(file, typeof content === "string" ? Buffer.from(content) : content);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export interface StateStore {
  readonly value: Readonly<State>;
  /** Changes a copy and keeps it only once it is on disk. */
  update(change: (draft: State) => void): void;
  /** A key that survives reloads, for sealing what the browser carries during a sign-in. */
  readonly key: Uint8Array;
}

export function openState(
  directory: string,
  log: (message: string) => void,
  now: () => number = () => Date.now(),
): StateStore {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  const path = join(directory, "state.json");
  const keyPath = join(directory, "cookie.key");

  let value = empty();
  try {
    value = stateSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      // Nobody is let in by a file that cannot be read: devices have to sign in again.
      log("The state file is damaged. It was set aside; managed devices must sign in again.");
      try {
        renameSync(path, `${path}.damaged`);
      } catch {
        rmSync(path, { force: true });
      }
    }
  }

  let key: Uint8Array | undefined;
  try {
    const stored = readFileSync(keyPath);
    if (stored.length === 32) key = stored;
  } catch {
    // Written below.
  }
  if (!key) {
    key = randomBytes(32);
    writePrivate(keyPath, key);
  }

  return {
    key,
    get value() {
      return value;
    },
    update(change) {
      const draft = structuredClone(value);
      change(draft);
      prune(draft, now());
      writePrivate(path, JSON.stringify(draft));
      value = draft;
    },
  };
}
