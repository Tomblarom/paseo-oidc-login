import { PERMISSIONS, type GroupMapping, type Permission } from "../shared/settings";

/** The group names in a claim. Anything that is not a list of names or one name means none. */
export function groupNames(claim: unknown): string[] {
  const values = Array.isArray(claim) ? claim : [claim];
  return values.filter((value): value is string => typeof value === "string" && value !== "");
}

/**
 * Everything the person's groups grant, and nothing else. `null` means no group is mapped, which
 * means this person does not get in.
 */
export function permissionsFor(
  groups: readonly string[],
  mappings: readonly GroupMapping[],
): { permissions: Permission[]; matched: string[] } | null {
  const mine = new Set(groups);
  const matching = mappings.filter((mapping) => mine.has(mapping.group));
  if (matching.length === 0) return null;
  const granted = new Set(matching.flatMap((mapping) => mapping.permissions));
  return {
    permissions: PERMISSIONS.filter((permission) => granted.has(permission)),
    matched: matching.map((mapping) => mapping.group),
  };
}
