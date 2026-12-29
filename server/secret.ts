import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

export type SecretProblem =
  | "secret_missing"
  | "secret_relative"
  | "secret_unreadable"
  | "secret_permissions"
  | "secret_empty";

export type SecretResult = { secret: string } | { problem: SecretProblem };

/**
 * Reads the client secret. The file must belong to the daemon's user or to root and be closed to
 * everybody else. Windows has no such mode bits, so there only the file itself is checked.
 */
export function readSecretFile(path: string): SecretResult {
  if (!path) return { problem: "secret_missing" };
  if (!isAbsolute(path)) return { problem: "secret_relative" };
  let file: number | undefined;
  try {
    // Non-blocking, so a named pipe cannot hang the plugin. The checks use the opened file.
    file = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.size > 4096) return { problem: "secret_unreadable" };
    if (process.platform !== "win32") {
      const uid = process.getuid?.();
      if ((stat.mode & 0o077) !== 0 || (stat.uid !== uid && stat.uid !== 0)) {
        return { problem: "secret_permissions" };
      }
    }
    const secret = readFileSync(file, "utf8").replace(/\r?\n$/, "");
    return secret ? { secret } : { problem: "secret_empty" };
  } catch {
    return { problem: "secret_unreadable" };
  } finally {
    if (file !== undefined) closeSync(file);
  }
}
