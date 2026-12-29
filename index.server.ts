import type { PluginAccount, PluginServerContext } from "@getpaseo/plugin/server";
import { hostAccess, registerGate } from "./server/adapter";
import { createListener } from "./server/listener";
import { readSecretFile } from "./server/secret";
import { createSignInService } from "./server/service";
import { openState } from "./server/state";
import { connectionTest, providerSettings, status } from "./server/status";
import { createWebHandler } from "./server/web";
import { connectionTestRpc, devicesRpc, signOutRpc, statusRpc } from "./shared/contracts";
import { configSchema, configSettings, PLUGIN_ID, type Config } from "./shared/settings";

const log = (message: string) => console.log(`[${PLUGIN_ID}] ${message}`);

/** The daemon already asks for `access.manage`; this plugin is for owners only. */
function requireOwner(account: PluginAccount): void {
  const { permissions } = account;
  if (
    account.id !== "owner" &&
    !(permissions.includes("access.manage") && permissions.includes("daemon.manage"))
  ) {
    throw new Error("Only owners can use OIDC Login.");
  }
}

export default async function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(configSettings);
  let config: Config = configSchema.parse({});

  const state = openState(server.dataDir, log);
  const host = hostAccess(server.paseo);
  const service = createSignInService({ host, state, config: () => config, log });
  const hooks = registerGate(server, service.gate);
  const stopping = new AbortController();
  let started = false;
  const failed = (error: Error) => log(`Reconnecting devices failed: ${error.name}`);

  const secret = () => {
    const result = readSecretFile(config.clientSecretFile);
    return "secret" in result ? result.secret : null;
  };

  /** The last sender of forwarding headers that was not a trusted proxy. */
  let forwarder: string | null = null;
  const listener = createListener(
    createWebHandler({
      config: () => config,
      ready: async () => (await status(config, () => host.isProtected(), null)).ready,
      provider: () => {
        const value = secret();
        return value === null ? null : providerSettings(config, value);
      },
      service,
      state,
      log,
      forwardedByUntrusted: (address) => void (forwarder = address),
    }),
    log,
  );

  /** What decides who gets in and with which rights. */
  const rules = ({ issuer, groupsClaim, groups }: Config) =>
    JSON.stringify([issuer, groupsClaim, groups]);

  const apply = (values: Config) => {
    const shortened = values.lifetimeHours < config.lifetimeHours;
    const changed = rules(values) !== rules(config);
    config = values;
    // Open connections carry the rights and the end they were admitted with, so a change closes them.
    // Not awaited: saving succeeds even if an account cannot be updated, and that one is refused.
    if (started && changed) void service.apply();
    if (started && shortened) void service.reconnect().catch(failed);
    return listener.listen(values.listenHost, values.listenPort);
  };

  settings.subscribe(async (next) => {
    if (next.status === "ready") await apply(next.values);
  });
  const saved = await settings.read();
  if (saved.status === "ready") await apply(saved.values);
  else log("The settings cannot be read. Open the plugin's settings to repair them.");
  started = true;
  // Not awaited: the hooks go live only after this function has returned.
  const live = hooks.whenLive(stopping.signal);
  void service.start(live, { settings: saved.status === "ready" }).catch(failed);

  server.handle(statusRpc, (_input, { account }) => {
    requireOwner(account);
    return status(config, () => host.isProtected(), listener.failure, forwarder);
  });
  server.handle(connectionTestRpc, async (_input, { account }) => {
    requireOwner(account);
    return { checks: await connectionTest(config, secret(), listener) };
  });
  server.handle(devicesRpc, async (_input, { account, paseo }) => {
    requireOwner(account);
    return { devices: await service.devices(hostAccess(paseo)) };
  });
  server.handle(signOutRpc, async ({ credentialId }, { account, paseo }) => {
    requireOwner(account);
    return { signedOut: await service.signOut(credentialId, hostAccess(paseo)) };
  });

  return () => {
    stopping.abort();
    return listener.close();
  };
}
