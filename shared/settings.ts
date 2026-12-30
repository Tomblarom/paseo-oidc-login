import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const PLUGIN_ID = "oidc-login";

/** Paseo's daemon permissions. A test compares this list with the protocol package. */
export const PERMISSIONS = [
  "daemon.read",
  "daemon.manage",
  "tunnel.manage",
  "access.manage",
  "workspace.read",
  "workspace.write",
  "workspace.manage",
  "automation.manage",
  "hub.execute",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Permissions that let a person administer the host itself. */
export const ADMIN_PERMISSIONS: readonly Permission[] = [
  "daemon.manage",
  "access.manage",
  "tunnel.manage",
];

export const ROLE_PERMISSIONS = {
  viewer: ["daemon.read", "workspace.read"],
  collaborator: PERMISSIONS.filter((permission) => !ADMIN_PERMISSIONS.includes(permission)),
  owner: [...PERMISSIONS],
} as const satisfies Record<string, readonly Permission[]>;
export type Role = keyof typeof ROLE_PERMISSIONS;

/** The role whose permissions are exactly these, if any. */
export function roleOf(permissions: readonly string[]): Role | null {
  const wanted = new Set(permissions);
  for (const [role, list] of Object.entries(ROLE_PERMISSIONS)) {
    if (list.length === wanted.size && list.every((permission) => wanted.has(permission))) {
      return role as Role;
    }
  }
  return null;
}

export const grantsAdministration = (permissions: readonly string[]) =>
  permissions.some((permission) => (ADMIN_PERMISSIONS as readonly string[]).includes(permission));

export const groupMappingSchema = z.object({
  group: z.string().min(1).max(256),
  permissions: z.array(z.enum(PERMISSIONS)).min(1),
});
export type GroupMapping = z.infer<typeof groupMappingSchema>;

/**
 * Only shapes and sizes are checked here. Whether the values make a working setup is judged by the
 * server, so the settings screen can say what is missing instead of refusing to save.
 */
export const configSchema = z.object({
  publicUrl: z.string().max(500).default(""),
  listenHost: z.string().max(100).default("127.0.0.1"),
  listenPort: z.number().int().min(1).max(65535).default(6780),
  daemonAddress: z.string().max(260).default(""),
  daemonTls: z.boolean().default(true),
  trustedProxies: z.array(z.string().max(100)).max(32).default([]),
  issuer: z.string().max(500).default(""),
  clientId: z.string().max(256).default(""),
  clientSecretFile: z.string().max(1000).default(""),
  scopes: z.string().max(500).default("openid profile email"),
  groupsClaim: z.string().max(100).default("groups"),
  groups: z.array(groupMappingSchema).max(50).default([]),
  lifetimeHours: z.number().min(0.01).max(8760).default(168),
  requireFreshLogin: z.boolean().default(true),
  /** `auto`: the pages follow the browser. The app's message is then English; see `service.ts`. */
  appLanguage: z.enum(["auto", "en", "de"]).default("auto"),
});
export type Config = z.infer<typeof configSchema>;

export const configSettings = defineSettings({
  id: "config",
  scope: "host",
  version: 1,
  schema: configSchema,
});
