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
  assert.equal(await f.service.remove({ provider: "issuer", subject: "alice" }), true);
  assert.equal(f.fake.invitations.size, 0);
  assert.equal(f.fake.accountsById.get(laptop.accountId)!.devices.length, 0);
  assert.ok(f.fake.events.includes(`ended ${laptop.accountId}`));
  assert.equal((await f.service.gate.admit(laptop)).allow, false);
  assert.equal((await f.service.gate.admit(bob)).allow, true);
  assert.equal(await f.service.remove({ provider: "issuer", subject: "nobody" }), false);
});

test("the same subject at another issuer is another person", async () => {
  const f = fixture();
  await enroll(f, "alice", "laptop");
  assert.equal(await f.service.remove({ provider: "other", subject: "alice" }), false);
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
