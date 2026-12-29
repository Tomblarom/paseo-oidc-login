import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** The server checks again that the caller is an owner; this is the daemon's first gate. */
const permissions = ["access.manage"] as const;

export const problemSchema = z.object({ code: z.string(), detail: z.string().optional() });
export type Problem = z.infer<typeof problemSchema>;

export const statusRpc = defineRpc({
  name: "oidc.status",
  permissions: [...permissions],
  input: z.object({}),
  output: z.object({
    ready: z.boolean(),
    problems: z.array(problemSchema),
    warnings: z.array(problemSchema),
    redirectUri: z.string().nullable(),
    signInUrl: z.string().nullable(),
  }),
});

export const connectionTestRpc = defineRpc({
  name: "oidc.test",
  permissions: [...permissions],
  input: z.object({}),
  output: z.object({
    checks: z.array(
      z.object({
        id: z.enum(["provider", "client", "listener", "signInAddress", "daemonAddress"]),
        result: z.enum(["ok", "failed", "unknown"]),
        detail: z.string().optional(),
      }),
    ),
  }),
});

export const deviceSchema = z.object({
  accountId: z.string(),
  accountLabel: z.string(),
  credentialId: z.string(),
  deviceLabel: z.string(),
  clientType: z.string(),
  lastUsedAt: z.string(),
  signedInAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
});
export type Device = z.infer<typeof deviceSchema>;

export const devicesRpc = defineRpc({
  name: "oidc.devices",
  permissions: [...permissions],
  input: z.object({}),
  output: z.object({ devices: z.array(deviceSchema) }),
});

export const signOutRpc = defineRpc({
  name: "oidc.sign-out",
  permissions: [...permissions],
  input: z.object({ credentialId: z.string().max(100) }),
  output: z.object({ signedOut: z.boolean() }),
});
