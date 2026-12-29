/**
 * What the browser carries between two steps of a sign-in: encrypted and signed, so it can neither
 * be read nor changed, and nothing is kept on the host for people who have not signed in yet.
 */
import { EncryptJWT, jwtDecrypt } from "jose";

export type Purpose = "flow" | "confirm";

export async function seal(
  key: Uint8Array,
  purpose: Purpose,
  value: Record<string, unknown>,
  ttlSeconds: number,
  now = Date.now(),
): Promise<string> {
  return new EncryptJWT({ value })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setAudience(purpose)
    .setExpirationTime(Math.floor(now / 1000) + ttlSeconds)
    .encrypt(key);
}

/** `null` for anything that was not sealed here for this purpose, or is too old. */
export async function unseal<T>(
  key: Uint8Array,
  purpose: Purpose,
  sealed: string | undefined,
  now = Date.now(),
): Promise<T | null> {
  if (!sealed) return null;
  try {
    const { payload } = await jwtDecrypt(sealed, key, {
      audience: purpose,
      keyManagementAlgorithms: ["dir"],
      contentEncryptionAlgorithms: ["A256GCM"],
      requiredClaims: ["exp"],
      currentDate: new Date(now),
    });
    return payload.value as T;
  } catch {
    return null;
  }
}
