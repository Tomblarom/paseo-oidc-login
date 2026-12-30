// What the dev scripts and probes use to talk to the disposable daemon, with Paseo's own client
// library: as the owner over the local socket, and as a person with an invitation link.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import WebSocket from "ws";

export const env = (name) => {
  if (!process.env[name]) throw new Error(`${name} is not set; run this through dev/demo or source dev/env.sh`);
  return process.env[name];
};
export const devDir = fileURLToPath(new URL(".", import.meta.url));
export const paseo = (...args) =>
  execFileSync(`${devDir}paseo`, args, { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
export const pluginLog = () => paseo("plugin", "logs", "oidc-login");

const factory = (url, options) => new WebSocket(url, options?.protocols, { headers: options?.headers });

/** A connection as the owner, over the socket only the daemon's own user can open. */
export async function owner() {
  const home = `${env("STATE_DIR")}/paseo/daemon`;
  const { ownerEndpoint } = JSON.parse(readFileSync(`${home}/worker-owner-endpoint.json`, "utf8"));
  const client = new DaemonClient({
    url: `ws+unix://${ownerEndpoint}:/ws`,
    clientId: `dev-owner-${process.pid}`,
    clientType: "cli",
    webSocketFactory: factory,
    reconnect: { enabled: false },
  });
  await client.connect();
  return client;
}

/** Runs one thing as the owner and closes the connection. */
export async function asOwner(work) {
  const client = await owner();
  try {
    return await work(client);
  } finally {
    await client.close();
  }
}

export const rpc = (name, input = {}) =>
  asOwner((client) => client.invokePluginRpc("oidc-login", name, input));

export function issuerFor(provider) {
  return env(provider === "keycloak" ? "KC_ISSUER" : "AK_ISSUER");
}

export function baseSettings() {
  return {
    publicUrl: env("PUBLIC_URL"),
    listenHost: "127.0.0.1",
    listenPort: Number(env("SIGNIN_PORT")),
    daemonAddress: `localhost:${env("PROXY_PORT")}`,
    daemonTls: true,
    trustedProxies: ["127.0.0.1"],
    issuer: issuerFor(env("OIDC_DEV_PROVIDER")),
    clientId: "paseo-fixture",
    clientSecretFile: `${env("STATE_DIR")}/client-secret`,
    groups: [{ group: "paseo-users", permissions: collaborator }],
    lifetimeHours: Number(process.env.OIDC_DEV_LIFETIME_HOURS ?? 0.02),
    // A probe that picks a language must not leave the sign-in pages in it for the next step.
    appLanguage: "auto",
  };
}

export const collaborator = [
  "daemon.read",
  "workspace.read",
  "workspace.write",
  "workspace.manage",
  "automation.manage",
  "hub.execute",
];

/** Changes the plugin's settings the way the settings screen does. */
export async function configure(patch = {}) {
  return asOwner(async (client) => {
    const current = await client.invokePluginRpc("oidc-login", "settings.config.read", {});
    const values = { ...current.values, ...baseSettings(), ...patch };
    const result = await client.invokePluginRpc("oidc-login", "settings.config.write", {
      revision: current.revision,
      values,
    });
    if (result.status !== "saved") throw new Error(`Settings were not saved: ${result.error}`);
    return result.values;
  });
}
