import assert from "node:assert/strict";
import { chmodSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DAEMON_PERMISSIONS } from "@getpaseo/protocol/daemon-permissions";
import { ACCESS_PERMISSION_PRESETS } from "@getpaseo/protocol/access";
import { parseConnectionUri } from "@getpaseo/protocol/daemon-endpoints";
import { inviteLink } from "../server/adapter";
import { judgeConfig, parseDaemonAddress, publicAddress } from "../server/config";
import { groupNames, permissionsFor } from "../server/groups";
import { clientAddress, isLoopbackHost, proxyList, rateKey } from "../server/net";
import { createRateLimit } from "../server/ratelimit";
import { readSecretFile } from "../server/secret";
import { seal, unseal } from "../server/seal";
import { LIMITS, openState } from "../server/state";
import { pageLanguage, texts } from "../server/texts";
import { configSchema, PERMISSIONS, ROLE_PERMISSIONS, roleOf } from "../shared/settings";
import { connectionTestRpc, devicesRpc, signOutRpc, statusRpc } from "../shared/contracts";
import { temporaryDirectory, testConfig } from "./helpers";

test("the permission list and the collaborator role match Paseo's", () => {
  assert.deepEqual([...PERMISSIONS], [...DAEMON_PERMISSIONS]);
  assert.deepEqual(ROLE_PERMISSIONS.collaborator, ACCESS_PERMISSION_PRESETS.collaborator);
  assert.equal(roleOf([...ACCESS_PERMISSION_PRESETS.collaborator].reverse()), "collaborator");
  assert.equal(roleOf(["workspace.read"]), null);
});

test("permissions come from mapped groups only", () => {
  const mappings = [
    { group: "readers", permissions: ["workspace.read" as const] },
    { group: "writers", permissions: ["workspace.write" as const, "workspace.read" as const] },
  ];
  assert.equal(permissionsFor(["other"], mappings), null);
  assert.equal(permissionsFor(["Readers"], mappings), null);
  assert.equal(permissionsFor([], mappings), null);
  assert.equal(permissionsFor(["readers"], []), null);
  assert.deepEqual(permissionsFor(["writers", "readers", "other"], mappings), {
    permissions: ["workspace.read", "workspace.write"],
    matched: ["readers", "writers"],
  });
  assert.deepEqual(groupNames("readers"), ["readers"]);
  assert.deepEqual(groupNames(["a", 1, null, "", "b"]), ["a", "b"]);
  assert.deepEqual(groupNames({ a: true }), []);
  assert.deepEqual(groupNames(undefined), []);
});

test("plain HTTP is for this machine only", () => {
  assert.ok(publicAddress("https://paseo.example.com/signin/"));
  assert.equal(publicAddress("https://paseo.example.com/signin/")!.base, "https://paseo.example.com/signin");
  assert.equal(publicAddress("https://paseo.example.com")!.prefix, "");
  assert.ok(publicAddress("http://127.0.0.1:6780"));
  assert.ok(publicAddress("http://localhost:6780"));
  for (const bad of [
    "http://paseo.example.com",
    "http://10.0.0.1",
    "http://127.0.0.1.example.com",
    "https://user:pw@paseo.example.com",
    "https://paseo.example.com/?a=1",
    "https://paseo.example.com/a;b",
    "ftp://paseo.example.com",
    "paseo.example.com",
  ]) {
    assert.equal(publicAddress(bad), null, bad);
  }
  assert.ok(isLoopbackHost("[::1]"));
  assert.ok(isLoopbackHost("::ffff:127.0.0.1"));
  assert.ok(!isLoopbackHost("0.0.0.0"));
});

test("the settings screen is told what is missing", () => {
  const empty = judgeConfig(testConfig({ publicUrl: "", issuer: "http://id.example.com/", clientId: "", daemonAddress: "nope", groups: [] }));
  assert.deepEqual(
    empty.problems.map((problem) => problem.code),
    ["publicUrl_missing", "issuer_insecure", "clientId_missing", "secret_missing", "daemon_invalid", "groups_none"],
  );
  const risky = judgeConfig(
    testConfig({
      daemonAddress: "paseo.example.com:443",
      listenHost: "0.0.0.0",
      trustedProxies: ["10.0.0.0/8", "everything"],
      groups: [{ group: "admins", permissions: ["access.manage"] }],
    }),
  );
  assert.deepEqual(
    risky.warnings.map((warning) => warning.code),
    ["daemon_plaintext", "listen_network", "owner_mapping"],
  );
  assert.ok(risky.problems.some((problem) => problem.code === "proxy_invalid" && problem.detail === "everything"));
});

test("invitation links are ones Paseo reads", () => {
  assert.deepEqual(parseDaemonAddress("[2001:db8::1]:443"), { host: "[2001:db8::1]", port: 443 });
  assert.equal(parseDaemonAddress("example.com"), null);
  assert.equal(parseDaemonAddress("example.com:70000"), null);
  assert.equal(parseDaemonAddress("example.com/x:1"), null);
  for (const [address, tls] of [["paseo.example.com:443", true], ["[::1]:6767", false]] as const) {
    const parsed = parseConnectionUri(inviteLink(parseDaemonAddress(address)!, tls, "paseo_inv_a-b_c"));
    assert.equal(parsed.invite, "paseo_inv_a-b_c");
    assert.equal(parsed.useTls, tls);
  }
});

test("the secret file must be private", () => {
  const directory = temporaryDirectory();
  const file = join(directory, "secret");
  writeFileSync(file, "s3cret\n", { mode: 0o600 });
  assert.deepEqual(readSecretFile(file), { secret: "s3cret" });
  chmodSync(file, 0o640);
  assert.deepEqual(readSecretFile(file), { problem: "secret_permissions" });
  chmodSync(file, 0o604);
  assert.deepEqual(readSecretFile(file), { problem: "secret_permissions" });
  chmodSync(file, 0o400);
  symlinkSync(file, join(directory, "link"));
  assert.deepEqual(readSecretFile(join(directory, "link")), { secret: "s3cret" });
  writeFileSync(join(directory, "empty"), "\n", { mode: 0o600 });
  assert.deepEqual(readSecretFile(join(directory, "empty")), { problem: "secret_empty" });
  assert.deepEqual(readSecretFile(directory), { problem: "secret_unreadable" });
  assert.deepEqual(readSecretFile(join(directory, "none")), { problem: "secret_unreadable" });
  assert.deepEqual(readSecretFile("relative"), { problem: "secret_relative" });
  assert.deepEqual(readSecretFile(""), { problem: "secret_missing" });
});

test("forwarding headers count only from a trusted proxy", () => {
  const { list } = proxyList(["10.0.0.0/8", "2001:db8::1"]);
  assert.equal(clientAddress("203.0.113.9", "198.51.100.1", list), "203.0.113.9");
  assert.equal(clientAddress("10.1.1.1", "198.51.100.1", list), "198.51.100.1");
  // A client can put anything on the left; only what trusted proxies appended is read.
  assert.equal(clientAddress("10.1.1.1", "1.2.3.4, 198.51.100.1, 10.2.2.2", list), "198.51.100.1");
  assert.equal(clientAddress("10.1.1.1", "garbage", list), "10.1.1.1");
  assert.equal(clientAddress("::ffff:10.1.1.1", "198.51.100.1", list), "198.51.100.1");
  assert.equal(clientAddress("2001:db8::1", "198.51.100.1", list), "198.51.100.1");
  assert.equal(clientAddress("10.1.1.1", undefined, list), "10.1.1.1");
  assert.deepEqual(proxyList(["10.0.0.0/0", "10.0.0.0/33", "a", "1.2.3.4/8/1"]).invalid.length, 4);
  assert.equal(rateKey("2001:db8:1:2:3:4:5:6"), "2001:db8:1:2::/64");
  assert.equal(rateKey("2001:db8::6"), "2001:db8:0:0::/64");
  assert.equal(rateKey("198.51.100.1"), "198.51.100.1");
});

test("requests are limited per caller and in total, with bounded memory", () => {
  let time = 1_000;
  const limit = createRateLimit({ perCaller: 2, total: 3, windowMs: 1000, callers: 3 }, () => time);
  assert.equal(limit.check("a"), 0);
  assert.equal(limit.check("a"), 0);
  assert.equal(limit.check("a"), 1);
  assert.equal(limit.check("a"), 1);
  assert.equal(limit.check("b"), 0, "a caller over its limit does not use up the total");
  assert.equal(limit.check("c"), 1, "total reached");
  time += 1000;
  assert.equal(limit.check("a"), 0);
  for (let index = 0; index < 100; index++) limit.check(`x${index}`);
  assert.ok(limit.size <= 3);
});

const GRANT = { provider: "p", claim: "groups", groups: ["g"], permissions: ["workspace.read"] };

test("state survives, is private, and a damaged file is set aside", () => {
  const directory = join(temporaryDirectory(), "data");
  const logs: string[] = [];
  const time = 1_000_000;
  const first = openState(directory, (line) => logs.push(line), () => time);
  first.update((draft) => {
    draft.signIns.cred = { accountId: "acc", authAt: time, expiresAt: time + 10, grant: GRANT };
    draft.used.old = time - 1;
  });
  assert.equal(statSync(directory).mode & 0o777, 0o700);
  assert.equal(statSync(join(directory, "state.json")).mode & 0o777, 0o600);
  assert.equal(statSync(join(directory, "cookie.key")).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(directory).sort(), ["cookie.key", "state.json"]);
  assert.equal(first.value.used.old, undefined);
  const second = openState(directory, (line) => logs.push(line), () => time);
  assert.equal(second.value.signIns.cred!.accountId, "acc");
  assert.deepEqual(Buffer.from(second.key), Buffer.from(first.key));

  writeFileSync(join(directory, "state.json"), '{"version":1,"signIns":{"cred":{"accountId":"acc"');
  const third = openState(directory, (line) => logs.push(line), () => time);
  assert.deepEqual(third.value.signIns, {});
  assert.equal(logs.length, 1);
  assert.match(readFileSync(join(directory, "state.json.damaged"), "utf8"), /cred/);
});

test("a change that cannot be written is not kept", () => {
  const directory = temporaryDirectory();
  const state = openState(directory, () => {});
  chmodSync(directory, 0o500);
  try {
    assert.throws(() => state.update((draft) => void (draft.used.x = Date.now() + 1000)));
    assert.deepEqual(state.value.used, {});
  } finally {
    chmodSync(directory, 0o700);
  }
});

test("everything kept has a limit and is cleaned up", () => {
  const time = Date.UTC(2030, 0, 1);
  const state = openState(temporaryDirectory(), () => {}, () => time);
  state.update((draft) => {
    for (let index = 0; index < LIMITS.tickets + 50; index++) {
      draft.tickets[`t${index}`] = { credentialId: `c${index}`, accountId: "a", until: time + 1 + index };
    }
    draft.tickets.gone = { credentialId: "c", accountId: "a", until: time };
    const longAgo = time - 31 * 86_400_000;
    draft.signIns.forgotten = { accountId: "a", authAt: 0, expiresAt: longAgo, grant: GRANT };
    draft.signIns.expired = { accountId: "a", authAt: 1, expiresAt: time - 1, grant: GRANT };
    draft.signIns.last = { accountId: "b", authAt: 0, expiresAt: longAgo, grant: GRANT };
    draft.pending.gone = { accountId: "a", authAt: 0, expiresAt: 1, issuedAt: 0, known: [], until: time, grant: GRANT };
  });
  assert.equal(Object.keys(state.value.tickets).length, LIMITS.tickets);
  assert.equal(state.value.tickets.gone, undefined);
  assert.equal(state.value.tickets.t0, undefined, "the oldest go first");
  // The newest of an account stays, however old: it records the groups its person was last seen in.
  assert.deepEqual(Object.keys(state.value.signIns), ["expired", "last"]);
  assert.deepEqual(state.value.pending, {});
});

test("sealed values open only unchanged, in time and for their purpose", async () => {
  const key = new Uint8Array(32).fill(7);
  const sealed = await seal(key, "flow", { state: "s" }, 60, 1_000_000);
  assert.ok(!sealed.includes("state"));
  assert.deepEqual(await unseal(key, "flow", sealed, 1_000_000), { state: "s" });
  assert.equal(await unseal(key, "confirm", sealed, 1_000_000), null);
  assert.equal(await unseal(key, "flow", sealed, 1_061_000), null);
  assert.equal(await unseal(new Uint8Array(32), "flow", sealed, 1_000_000), null);
  assert.equal(await unseal(key, "flow", `${sealed.slice(0, -4)}AAAA`, 1_000_000), null);
  assert.equal(await unseal(key, "flow", undefined), null);
});

test("the browser's languages are read in its order of preference", () => {
  assert.equal(pageLanguage("de-DE,de;q=0.9,en;q=0.8"), "de");
  assert.equal(pageLanguage("fr,en;q=0.5,de;q=0.7"), "de");
  assert.equal(pageLanguage("fr"), "en");
  assert.equal(pageLanguage(undefined), "en");
});

test("the language is automatic unless one was chosen", () => {
  assert.equal(configSchema.parse({}).appLanguage, "auto");
  // What an earlier version saved stays the owner's choice.
  assert.equal(configSchema.parse({ appLanguage: "en" }).appLanguage, "en");
  assert.equal(configSchema.parse({ appLanguage: "de" }).appLanguage, "de");
});

test("both languages have the same texts", () => {
  assert.deepEqual(Object.keys(texts("de")), Object.keys(texts("en")));
});

test("RPC names are ones Paseo accepts", () => {
  for (const rpc of [statusRpc, connectionTestRpc, devicesRpc, signOutRpc]) {
    assert.match(rpc.name, /^[a-z][a-z0-9._-]*$/);
  }
});

test("shared Microsoft issuers are refused, a tenant's own is not", () => {
  const codes = (issuer: string) => judgeConfig(testConfig({ issuer })).problems.map((problem) => problem.code);
  for (const issuer of [
    "https://login.microsoftonline.com/common/v2.0",
    "https://login.microsoftonline.com/Organizations/v2.0",
    "https://LOGIN.microsoftonline.com./consumers/v2.0",
    "https://login.microsoftonline.com//c%6Fmmon/v2.0",
    "https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration",
    "https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0",
    "https://login.windows.net/common",
  ]) {
    assert.ok(codes(issuer).includes("issuer_shared"), issuer);
  }
  for (const issuer of [
    "https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0",
    "https://id.example.com/common",
  ]) {
    assert.ok(!codes(issuer).includes("issuer_shared"), issuer);
  }
});
