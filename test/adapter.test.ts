import assert from "node:assert/strict";
import { test } from "node:test";
import { registerGate, type Gate } from "../server/adapter";

type Hook = (input: any, context: any) => Promise<any>;

/** A host that asks the plugin's hooks only once they are published, as Paseo does. */
function fakeServer() {
  const hooks = new Map<string, Hook>();
  const host = { published: false, attempts: 0, created: 0 };
  const server = {
    addHook: (name: string, hook: Hook) => void hooks.set(name, hook),
    paseo: {
      access: {
        invitations: {
          async create(request: Record<string, unknown>) {
            host.attempts++;
            if (host.published) {
              const decision = await hooks.get("access.invitation.before")!(
                { request: { kind: "create", ...request } },
                { account: { service: true, metadata: { pluginId: "oidc-login" } } },
              );
              if (decision?.type === "deny") throw new Error("policy_denied");
            }
            // The account does not exist, so nothing is ever made.
            throw new Error("account_not_found");
          },
        },
      },
    },
  };
  return { server: server as never, host };
}

test("the hooks count as live only when the host asks them", async () => {
  const { server, host } = fakeServer();
  const hooks = registerGate(server, {} as Gate);
  let live = false;
  const waiting = hooks.whenLive(new AbortController().signal).then((value) => (live = value));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(live, false);
  assert.ok(host.attempts > 1, "it keeps asking");
  host.published = true;
  assert.equal(await waiting, true);
});

test("waiting for the hooks ends when the plugin stops", async () => {
  const { server } = fakeServer();
  const stopping = new AbortController();
  const waiting = registerGate(server, {} as Gate).whenLive(stopping.signal);
  stopping.abort();
  assert.equal(await waiting, false);
});
