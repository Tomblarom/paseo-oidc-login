import assert from "node:assert/strict";
import { test } from "node:test";
import { AccountRemovedError } from "../server/adapter";
import { createSignInService, SignedOutError } from "../server/service";
import { openState } from "../server/state";
import { fixture, person } from "./helpers";

const HOUR = 60 * 60 * 1000;

/** Enrolls a device the way the daemon does: redeem, event, then the admission is asked. */
async function enroll(f: ReturnType<typeof fixture>, subject: string, key: string) {
  const { token } = await f.service.enroll(person(subject, f.clock.time));
  const redeemed = f.fake.redeem(token, key)!;
  f.service.gate.redeemed(redeemed.invitationId);
  return { ...redeemed, verdict: await f.service.gate.admit(redeemed) };
}

test("a redeemed link gives that device the sign-in, until the lifetime ends", async () => {
  const f = fixture();
  const signedInAt = f.clock.time;
  const device = await enroll(f, "alice", "laptop");
  assert.deepEqual(device.verdict, { allow: true, expiresAt: signedInAt + HOUR });
  f.clock.time += HOUR - 1;
  assert.equal((await f.service.gate.admit(device)).allow, true);
  f.clock.time += 1;
  const refused = await f.service.gate.admit(device);
  assert.equal(refused.allow, false);
  assert.match(refused.allow ? "" : refused.action!.url, /^http:\/\/127\.0\.0\.1:1\/signin\/renew\?t=/);
});

test("the message in the app is German only when German was chosen", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  f.clock.time += 2 * HOUR;
  const says = async () => {
    const verdict = await f.service.gate.admit(device);
    return verdict.allow ? "" : verdict.message;
  };
  assert.equal(f.settings.value.appLanguage, "auto");
  assert.match(await says(), /^Your sign-in has expired/);
  f.settings.value.appLanguage = "de";
  assert.match(await says(), /^Deine Anmeldung ist abgelaufen/);
});

test("an expired device that keeps retrying reuses one ticket", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  f.clock.time += 2 * HOUR;
  const urls = new Set<string>();
  for (let attempt = 0; attempt < 20; attempt++) {
    const verdict = await f.service.gate.admit(device);
    urls.add(verdict.allow ? "" : verdict.action!.url);
    f.clock.time += 60_000;
  }
  assert.equal(urls.size, 1);
  assert.equal(Object.keys(f.state.value.tickets).length, 1);
  // Close to its end it is replaced, not added.
  f.clock.time += 23 * HOUR;
  await f.service.gate.admit(device);
  assert.equal(Object.keys(f.state.value.tickets).length, 1);
});

test("a shorter lifetime applies to existing sign-ins, a longer one does not revive them", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  f.clock.time += 30 * 60_000;
  f.settings.value.lifetimeHours = 0.25;
  assert.equal((await f.service.gate.admit(device)).allow, false);
  f.settings.value.lifetimeHours = 100;
  f.clock.time += HOUR;
  assert.equal((await f.service.gate.admit(device)).allow, false);
});

test("an older device of the account cannot take a waiting sign-in", async () => {
  const f = fixture();
  const first = await enroll(f, "alice", "laptop");
  f.clock.time += 2 * HOUR;
  const { token } = await f.service.enroll(person("alice", f.clock.time));
  // The expired laptop retries before the new phone redeems.
  f.fake.touch(first.credentialId);
  assert.equal((await f.service.gate.admit(first)).allow, false);
  const phone = f.fake.redeem(token, "phone")!;
  f.service.gate.redeemed(phone.invitationId);
  assert.equal((await f.service.gate.admit(phone)).allow, true);
  assert.equal((await f.service.gate.admit(first)).allow, false);
});

test("an enrolled device that redeems a new link again gets the new sign-in", async () => {
  const f = fixture();
  await enroll(f, "alice", "laptop");
  f.clock.time += 2 * HOUR;
  const again = await enroll(f, "alice", "laptop");
  assert.equal(again.verdict.allow, true);
});

test("when it cannot be told which device redeemed, none gets the sign-in", async () => {
  const f = fixture();
  const laptop = await enroll(f, "alice", "laptop");
  const phone = await enroll(f, "alice", "phone");
  f.clock.time += 2 * HOUR;
  const { token } = await f.service.enroll(person("alice", f.clock.time));
  const redeemed = f.fake.redeem(token, "laptop")!;
  // The expired phone reconnected in between, so two known devices were used since the link.
  f.fake.touch(phone.credentialId);
  f.service.gate.redeemed(redeemed.invitationId);
  assert.equal((await f.service.gate.admit(laptop)).allow, false);
  assert.equal((await f.service.gate.admit(phone)).allow, false);
  assert.match(f.logs.join("\n"), /could not be told apart/);
});

test("two people, and two devices of one person, enroll at once without mixing", async () => {
  const f = fixture();
  const [alice, bob] = await Promise.all([
    f.service.enroll(person("alice", f.clock.time)),
    f.service.enroll(person("bob", f.clock.time - 30 * 60_000)),
  ]);
  const b = f.fake.redeem(bob.token, "bobs")!;
  const a = f.fake.redeem(alice.token, "alices")!;
  f.service.gate.redeemed(b.invitationId);
  f.service.gate.redeemed(a.invitationId);
  const [first, second] = await Promise.all([f.service.gate.admit(a), f.service.gate.admit(b)]);
  assert.deepEqual(first, { allow: true, expiresAt: f.clock.time + HOUR });
  assert.deepEqual(second, { allow: true, expiresAt: f.clock.time + 30 * 60_000 });

  // The same person twice: only the newest link works, so neither can take the other's sign-in.
  const [one, two] = await Promise.all([
    f.service.enroll(person("carol", f.clock.time)),
    f.service.enroll(person("carol", f.clock.time)),
  ]);
  assert.equal(f.fake.redeem(one.token, "tablet"), null);
  assert.notEqual(f.fake.redeem(two.token, "phone"), null);
  assert.equal(f.fake.invitations.size, 0);
});

test("only a pending link of the plugin makes an account await a redemption", async () => {
  const f = fixture();
  const { token } = await f.service.enroll(person("alice", f.clock.time));
  const accountId = [...f.fake.accountsById.keys()][0]!;
  assert.equal(f.service.gate.awaits(accountId), true);
  const redeemed = f.fake.redeem(token, "laptop")!;
  f.service.gate.redeemed(redeemed.invitationId);
  await f.service.gate.admit(redeemed);
  assert.equal(f.service.gate.awaits(accountId), false);
});

test("a person in no group loses every device and session; others keep theirs", async () => {
  const f = fixture();
  const laptop = await enroll(f, "alice", "laptop");
  await enroll(f, "alice", "phone");
  const bob = await enroll(f, "bob", "desktop");
  await f.service.enroll(person("alice", f.clock.time));
  await f.service.turnAway(person("alice", 0).identity, [], "groups");
  assert.equal(f.fake.invitations.size, 0);
  assert.equal(f.fake.accountsById.get(laptop.accountId)!.devices.length, 0);
  assert.ok(f.fake.events.includes(`ended ${laptop.accountId}`));
  assert.equal((await f.service.gate.admit(laptop)).allow, false);
  assert.equal((await f.service.gate.admit(bob)).allow, true);
  await f.service.turnAway(person("nobody", 0).identity, [], "groups");
});

test("the same subject at another issuer is another person", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  await f.service.turnAway(person("alice", 0, "other").identity, [], "groups");
  assert.equal((await f.service.gate.admit(device)).allow, true);
});

test("renewal is only for the account the device belongs to", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  await enroll(f, "bob", "desktop");
  f.clock.time += 2 * HOUR;
  await f.service.gate.admit(device);
  assert.equal(await f.service.renew(person("bob", f.clock.time), device), "other_account");
  assert.equal(await f.service.renew(person("eve", f.clock.time), device), "other_account");
  assert.equal(f.fake.accountsById.size, 2, "a refused renewal creates no account");
  assert.equal((await f.service.gate.admit(device)).allow, false);
  assert.equal(await f.service.renew(person("alice", f.clock.time), device), "renewed");
  assert.equal((await f.service.gate.admit(device)).allow, true);
  assert.equal(Object.keys(f.state.value.tickets).length, 0);
  const before = person("alice", f.clock.time);
  await f.service.signOut(device.credentialId);
  assert.equal(await f.service.renew(before, device), "signed_out");
  f.clock.time += 1;
  assert.equal(await f.service.renew(person("alice", f.clock.time), device), "device_gone");
});

test("an account the owner removed stays removed", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  f.fake.remove(device.accountId);
  f.service.gate.accountRevoked(device.accountId);
  await assert.rejects(f.service.enroll(person("alice", f.clock.time)), AccountRemovedError);
});

test("lost state means signing in again, and nothing else", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  f.state.update((draft) => {
    draft.signIns = {};
  });
  assert.equal((await f.service.gate.admit(device)).allow, false);
});

test("a failure while judging refuses instead of throwing", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  f.clock.time += 2 * HOUR;
  const broken = f.state.update;
  f.state.update = () => {
    throw new Error("disk full");
  };
  const verdict = await f.service.gate.admit(device);
  f.state.update = broken;
  assert.equal(verdict.allow, false);
});

test("reconnecting closes the connections of every account the plugin made", async () => {
  const f = fixture();
  const alice = await enroll(f, "alice", "laptop");
  await enroll(f, "alice", "phone");
  // Bob's device has no sign-in: enrolled while the plugin was off, or the state was lost.
  const bob = await enroll(f, "bob", "desktop");
  f.state.update((draft) => void delete draft.signIns[bob.credentialId]);
  f.fake.events.length = 0;
  await f.service.reconnect();
  assert.deepEqual(f.fake.events.sort(), [`ended ${alice.accountId}`, `ended ${bob.accountId}`].sort());
});

test("at start, connections are closed at once and again when the hook is live", async () => {
  const f = fixture();
  const alice = await enroll(f, "alice", "laptop");
  f.fake.events.length = 0;
  let live!: (value: boolean) => void;
  const started = f.service.start(new Promise((resolve) => (live = resolve)));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(f.fake.events, [`ended ${alice.accountId}`]);
  live(true);
  await started;
  assert.deepEqual(f.fake.events, [`ended ${alice.accountId}`, `ended ${alice.accountId}`]);
});

test("a sign-out ends what was started before it, also after a reload", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  const before = person("alice", f.clock.time);
  const spare = await f.service.enroll(before);
  f.clock.time += 1000;
  await f.service.signOut(device.credentialId);
  assert.equal(f.fake.redeem(spare.token, "phone"), null, "the unused link is gone");
  assert.deepEqual(f.state.value.pending, {});

  // What the plugin is after a reload: new objects over the same files.
  const state = openState(f.directory, f.log, f.now);
  const reloaded = createSignInService({ host: f.host, state, config: () => f.settings.value, log: f.log, now: f.now });
  await assert.rejects(reloaded.enroll(before), SignedOutError);
  assert.equal(f.fake.invitations.size, 0);
  f.clock.time += 1;
  await reloaded.enroll(person("alice", f.clock.time));
});

const mapping = (group: string, ...permissions: string[]) => ({ group, permissions }) as never;
const permissionsOf = (f: ReturnType<typeof fixture>, accountId: string) =>
  f.fake.accountsById.get(accountId)!.permissions;
const allowed = async (f: ReturnType<typeof fixture>, device: { credentialId: string; accountId: string }) =>
  (await f.service.gate.admit(device)).allow;

test("a changed mapping applies at once, deletes nothing and can be undone", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  const before = f.settings.value.groups;

  f.settings.value.groups = [mapping("paseo-users", "workspace.read", "workspace.write")];
  assert.equal(await allowed(f, device), false, "before the account is updated");
  f.fake.events.length = 0;
  const applied = f.service.apply();
  assert.equal(await allowed(f, device), true, "a connection made meanwhile waits");
  await applied;
  assert.deepEqual(permissionsOf(f, device.accountId), ["workspace.read", "workspace.write"]);
  assert.deepEqual(f.fake.events, [`ended ${device.accountId}`]);

  f.settings.value.groups = [mapping("somebody-else", "workspace.read")];
  await f.service.apply();
  assert.equal(await allowed(f, device), false);
  assert.deepEqual(permissionsOf(f, device.accountId), ["daemon.read"]);
  assert.equal(f.fake.accountsById.get(device.accountId)!.devices.length, 1);
  assert.equal((await f.service.devices())[0]!.expiresAt, null, "listed as having to sign in again");

  f.settings.value.groups = before;
  await f.service.apply();
  assert.equal(await allowed(f, device), true);
  assert.deepEqual(permissionsOf(f, device.accountId), ["workspace.read"]);
});

test("another issuer or claim name refuses, until it is set back", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  const { issuer } = f.settings.value;
  for (const change of [{ issuer: "http://127.0.0.1:4/" }, { groupsClaim: "roles" }]) {
    Object.assign(f.settings.value, change);
    f.fake.events.length = 0;
    await f.service.apply();
    assert.equal(await allowed(f, device), false, JSON.stringify(change));
    assert.deepEqual(f.fake.events, [`ended ${device.accountId}`]);
    assert.equal(f.fake.accountsById.get(device.accountId)!.devices.length, 1);
    Object.assign(f.settings.value, { issuer, groupsClaim: "groups" });
    await f.service.apply();
    assert.equal(await allowed(f, device), true);
  }
});

test("an account that cannot be updated stays refused; the others are updated", async () => {
  const f = fixture();
  const alice = await enroll(f, "alice", "laptop");
  const bob = await enroll(f, "bob", "desktop");
  f.settings.value.groups = [mapping("paseo-users", "daemon.read")];
  f.fake.broken.add("alice");
  f.fake.events.length = 0;
  await f.service.apply();
  assert.equal(await allowed(f, alice), false);
  assert.equal(await allowed(f, bob), true);
  assert.deepEqual(permissionsOf(f, bob.accountId), ["daemon.read"]);
  assert.ok(f.fake.events.includes(`ended ${alice.accountId}`));
  f.fake.broken.clear();
  await f.service.apply();
  assert.equal(await allowed(f, alice), true);
});

test("signing in while the settings are wrong deletes nothing", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  const before = f.settings.value.groups;
  const { identity } = person("alice", 0);
  f.settings.value.groups = [mapping("paseo-userz", "workspace.read")];
  await f.service.turnAway(identity, ["paseo-users"], "groups");
  f.settings.value.groups = before;
  f.settings.value.groupsClaim = "gruops";
  await f.service.turnAway(identity, [], "gruops");
  f.settings.value.groupsClaim = "groups";
  assert.equal(f.fake.accountsById.get(device.accountId)!.devices.length, 1);
  await f.service.apply();
  assert.equal(await allowed(f, device), true);
});

test("an older sign-in cannot give back what a newer one no longer showed", async () => {
  const f = fixture();
  f.settings.value.groups = [mapping("paseo-users", "workspace.read"), mapping("admins", "workspace.write")];
  const enrollWith = async (key: string, groups: string[], permissions: string[]) => {
    f.clock.time += 1000;
    const { token } = await f.service.enroll({ ...person("alice", f.clock.time), groups, permissions } as never);
    const redeemed = f.fake.redeem(token, key)!;
    f.service.gate.redeemed(redeemed.invitationId);
    assert.equal(await allowed(f, redeemed), true);
    return redeemed;
  };
  const laptop = await enrollWith("laptop", ["paseo-users", "admins"], ["workspace.read", "workspace.write"]);
  const phone = await enrollWith("phone", ["paseo-users"], ["workspace.read"]);
  f.clock.time += 1;
  await f.service.signOut(phone.credentialId);
  await f.service.apply();
  assert.deepEqual(permissionsOf(f, laptop.accountId), ["workspace.read"]);
  assert.equal(await allowed(f, laptop), true);
});

test("settings changed while the plugin was stopped are applied at start", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  f.settings.value.groups = [mapping("paseo-users", "daemon.read")];
  await f.service.start(Promise.resolve(true));
  assert.deepEqual(permissionsOf(f, device.accountId), ["daemon.read"]);
  assert.equal(await allowed(f, device), true);
});

/** What the plugin is after a restart: new objects over the same files. */
function restarted(f: ReturnType<typeof fixture>) {
  const state = openState(f.directory, f.log, f.now);
  const config = () => f.settings.value;
  return createSignInService({ host: f.host, state, config, log: f.log, now: f.now });
}

/** The two ways a write can fail after Paseo has taken it, set off by the next update. */
const afterTheHostTookIt = {
  "the answer is lost": (f: ReturnType<typeof fixture>) => {
    f.fake.updated = () => {
      f.fake.updated = () => {};
      throw new Error("the connection dropped");
    };
  },
  "the state cannot be written": (f: ReturnType<typeof fixture>) => {
    const { update } = f.state;
    f.fake.updated = () => {
      f.fake.updated = () => {};
      f.state.update = () => {
        f.state.update = update;
        throw new Error("disk full");
      };
    };
  },
};

for (const [failure, arrange] of Object.entries(afterTheHostTookIt)) {
  test(`raised rights do not outlive the settings when ${failure}`, async () => {
    const f = fixture();
    const device = await enroll(f, "alice", "laptop");
    const before = f.settings.value.groups;
    f.settings.value.groups = [mapping("paseo-users", "workspace.read", "daemon.manage")];
    arrange(f);
    await f.service.apply();
    assert.ok(permissionsOf(f, device.accountId).includes("daemon.manage"), "the host took it");
    assert.equal(await allowed(f, device), false);

    f.settings.value.groups = before;
    const service = restarted(f);
    await service.start(Promise.resolve(true));
    assert.deepEqual(permissionsOf(f, device.accountId), ["workspace.read"]);
    assert.equal((await service.gate.admit(device)).allow, true);
  });

  test(`an aborted sign-in does not keep its rights when ${failure}`, async () => {
    const f = fixture();
    f.settings.value.groups = [mapping("paseo-users", "workspace.read"), mapping("admins", "daemon.manage")];
    const device = await enroll(f, "alice", "laptop");
    const admin = {
      ...person("alice", f.clock.time),
      groups: ["paseo-users", "admins"],
      permissions: ["workspace.read", "daemon.manage"],
    } as ReturnType<typeof person>;
    arrange(f);
    await assert.rejects(f.service.enroll(admin));
    assert.ok(permissionsOf(f, device.accountId).includes("daemon.manage"), "the host took it");
    assert.equal(await allowed(f, device), false, "what the account has is not known");

    f.settings.value.groups = [mapping("paseo-users", "workspace.read")];
    await f.service.apply();
    assert.deepEqual(permissionsOf(f, device.accountId), ["workspace.read"]);
    assert.equal(await allowed(f, device), true);
  });
}

test("rights are not sent when it cannot be recorded that they are about to change", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  f.settings.value.groups = [mapping("paseo-users", "daemon.manage")];
  const { update } = f.state;
  f.state.update = () => {
    throw new Error("disk full");
  };
  await f.service.apply();
  await assert.rejects(f.service.enroll({ ...person("alice", f.clock.time), permissions: ["daemon.manage"] }));
  f.state.update = update;
  assert.deepEqual(permissionsOf(f, device.accountId), ["workspace.read"]);
});

test("a sign-in that failed locks nobody out: the next sign-in or start heals it", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  const more = {
    ...person("alice", f.clock.time),
    permissions: ["workspace.read", "workspace.write"],
  } as ReturnType<typeof person>;
  for (const heal of [
    async () => void (await f.service.start(Promise.resolve(true))),
    async () => void (await f.service.renew(person("alice", f.clock.time), device)),
  ]) {
    f.fake.broken.add("alice");
    await assert.rejects(f.service.enroll(more));
    assert.equal(await allowed(f, device), false);
    f.fake.broken.clear();
    await heal();
    assert.equal(await allowed(f, device), true);
  }
});

test("a connection made while a sign-in changes the rights waits for it", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  let verdict!: ReturnType<typeof f.service.gate.admit>;
  f.fake.updated = async () => {
    verdict = f.service.gate.admit(device);
    await new Promise((resolve) => setImmediate(resolve));
  };
  f.settings.value.groups = [mapping("paseo-users", "workspace.read", "workspace.write")];
  await f.service.enroll({
    ...person("alice", f.clock.time),
    permissions: ["workspace.read", "workspace.write"],
  } as ReturnType<typeof person>);
  assert.equal((await verdict).allow, true);
});

test("an account that cannot be closed keeps nobody else open and is tried again", async () => {
  const f = fixture();
  const alice = await enroll(f, "alice", "laptop");
  const bob = await enroll(f, "bob", "desktop");
  f.settings.value.groups = [mapping("paseo-users", "daemon.read")];
  f.fake.stuck.set(alice.accountId, 2);
  f.fake.events.length = 0;
  await f.service.apply();
  assert.deepEqual(f.fake.events, [`ended ${bob.accountId}`, `ended ${alice.accountId}`]);
});

test("whatever fails at start, the second round runs and the listing is tried again", async () => {
  const f = fixture();
  const alice = await enroll(f, "alice", "laptop");
  const bob = await enroll(f, "bob", "desktop");
  f.fake.events.length = 0;
  // Alice can never be closed, and the first listing fails.
  f.fake.stuck.set(alice.accountId, Infinity);
  f.fake.unlisted = 1;
  await f.service.start(Promise.resolve(true));
  assert.deepEqual(f.fake.events, [`ended ${bob.accountId}`, `ended ${bob.accountId}`]);
  assert.ok(f.logs.some((line) => /Closing the connections of an account failed/.test(line)));

  // Even a listing that never works does not end the start in an error.
  f.fake.unlisted = Infinity;
  await f.service.start(Promise.resolve(true), { settings: false });
});

test("a sign-out removes the device even when the unused links cannot be cancelled", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  await f.service.enroll(person("alice", f.clock.time));
  f.clock.time += 1;
  f.fake.uncancellable = true;
  await assert.rejects(f.service.signOut(device.credentialId), /signed out, but/);
  assert.equal(f.fake.accountsById.get(device.accountId)!.devices.length, 0);
  assert.equal(await allowed(f, device), false);
  assert.equal(f.service.gate.awaits(device.accountId), false, "the unused link is refused");
});

test("a sign-out removes the device even when it cannot be written down", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  f.state.update = () => {
    throw new Error("disk full");
  };
  assert.equal(await f.service.signOut(device.credentialId), true);
  assert.equal(f.fake.accountsById.get(device.accountId)!.devices.length, 0);
});

test("removal from the groups removes the devices even when links cannot be cancelled", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  f.fake.uncancellable = true;
  await f.service.turnAway(person("alice", 0).identity, [], "groups");
  assert.equal(f.fake.accountsById.get(device.accountId)!.devices.length, 0);
  assert.equal(await allowed(f, device), false);
});

test("a sign-out dated in the future, after the clock was set back, blocks no new sign-in", async () => {
  const f = fixture();
  const device = await enroll(f, "alice", "laptop");
  await f.service.signOut(device.credentialId);
  f.clock.time -= HOUR;
  await enroll(f, "alice", "laptop");
});
