// What must not survive a change: an ended sign-in across a plugin restart, an unused link after a
// sign-out, and rights the settings no longer give. Needs a daemon set up by dev/init with
// OIDC_DEV_MOCK=1.
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { promisify } from "node:util";
import { openBrowser } from "../browser/browser.mjs";
import { obtainLink, signIn } from "../browser/signin.mjs";
import { asOwner, collaborator, configure, devDir, env, paseo, rpc } from "../client.mjs";
import { closedWithin, expectations, hello, inviteOf, newDevice, short, sleep } from "./client.mjs";

const { expect, note, report } = expectations();
const PASSWORD = "fixture-password";
const stateDir = env("STATE_DIR");

const { browser, profile } = await openBrowser();
const enroll = async (user, label = `${user}-device`) => {
  const own = await profile();
  const link = await obtainLink(await own.newPage(), user);
  await own.close();
  const device = { ...newDevice(), label };
  const result = await hello({ device, invite: inviteOf(link) });
  if (result.outcome !== "admitted") throw new Error(`${user} was not let in: ${short(result)}`);
  return device;
};

// The CLI reads a password from a terminal only.
const set = spawnSync("bash", ["-c",
  `(sleep 3; printf '%s\\r' "$PW"; sleep 1; printf '%s\\r' "$PW"; sleep 2) | timeout 40 script -qec '${devDir}paseo daemon set-password' /dev/null`,
], { env: { ...process.env, PW: PASSWORD }, encoding: "utf8" });
if (!set.stdout.includes("Host password updated")) throw new Error("password was not set");

await configure({ lifetimeHours: 0.01 });
const expired = await enroll("alice");
await sleep(38000);
// A longer lifetime does not revive it. It is longer than the default on purpose: a shorter one
// closes connections at start anyway, which would hide what is looked for here.
await configure({ lifetimeHours: 200 });
const valid = await enroll("carol");

const work = `${stateDir}/work`;
mkdirSync(work, { recursive: true });
const agent = JSON.parse(paseo("run", "--provider", "mock/five-minute-stream", "--cwd", work, "--no-wait", "--json", "stream"));
const agentStatus = () => JSON.parse(paseo("inspect", agent.id ?? agent.agentId, "--json")).Status;
expect("agent", agentStatus(), "running");
expect("expired device with the plugin running", short(await hello({ device: expired })), "refused: signin_expired");

// Connected while the plugin was off: nothing judged this connection.
paseo("plugin", "disable", "oidc-login");
const stale = await hello({ device: expired, keep: true });
expect("expired device while the plugin is off (fails open)", short(stale), "in");
const owner = await hello({ password: PASSWORD, keep: true });
paseo("plugin", "enable", "oidc-login");
expect("its connection after the plugin is back", (await closedWithin(stale.socket, 20000)) ? "closed" : "still open", "closed");
expect("and it cannot come back", short(await hello({ device: expired })), "refused: signin_expired");
expect("the owner's connection", (await closedWithin(owner.socket, 3000)) ? "closed" : "still open", "still open");
expect("a signed-in device reconnects", short(await hello({ device: valid })), "in");
expect("agent", agentStatus(), "running");

// An expired device that keeps trying while the plugin is replaced.
async function knocking(what, ...args) {
  let done = false;
  const change = promisify(execFile)(`${devDir}paseo`, args).finally(() => (done = true));
  const let_in = [];
  let after = 0;
  while (!done || after++ < 15) {
    const result = await hello({ device: expired, keep: true, timeout: 5000 });
    if (result.outcome === "admitted") let_in.push(result.socket);
    await sleep(100);
  }
  await change;
  await sleep(8000);
  const open = let_in.filter((socket) => socket.readyState < 2).length;
  note(`${what}: let in during the gap`, let_in.length);
  expect(`${what}: connections of the expired device still open`, open, 0);
  for (const socket of let_in) socket.close();
  expect(`${what}: the owner's connection`, owner.socket.readyState < 2 ? "still open" : "closed", "still open");
}
await knocking("plugin reload", "plugin", "reload", "oidc-login");
execFileSync("git", ["-C", `${stateDir}/plugin-src`, "-c", "user.name=fixture", "-c", "user.email=fixture@example.com",
  "commit", "-q", "--allow-empty", "-m", "newer"]);
await knocking("plugin update", "plugin", "update", "oidc-login", "--yes");
expect("agent after the reloads", agentStatus(), "running");
owner.socket.close();

// Signing somebody out leaves them nothing to enroll another device with.
const phone = await enroll("alice", "alice-signed-out");
const spare = await profile();
const invite = inviteOf(await obtainLink(await spare.newPage(), "alice"));
const unconfirmed = await profile();
const page = await unconfirmed.newPage();
await signIn(page, "alice");
const listed = (await rpc("oidc.devices")).devices.find((entry) => entry.deviceLabel === "alice-signed-out");
expect("signed out", (await rpc("oidc.sign-out", { credentialId: listed.credentialId })).signedOut, true);
paseo("plugin", "reload", "oidc-login");
await sleep(3000);
expect("the signed-out device", short(await hello({ device: phone })), /refused/);
expect("their unused link, after a reload", short(await hello({ invite })), /refused/);
await page.getByRole("button", { name: "Create link" }).click();
await page.locator("h1", { hasText: "Please start again" }).waitFor({ timeout: 30000 });
expect("their open confirmation page, after a reload", await page.locator("h1").innerText(), "Please start again");
const again = await enroll("alice", "alice-again");
const account = (await hello({ device: again })).account;
expect("a new sign-in afterwards", account?.startsWith("acc_"), true);
await spare.close();
await unconfirmed.close();

// The settings apply to people who are signed in, at once, and a mistake can be corrected.
// Saving returns before the plugin has heard of the change.
const settings = async (patch = {}) => {
  // The claim name is not among the dev defaults, so it is put back by hand.
  await configure({ lifetimeHours: 200, groupsClaim: "groups", ...patch });
  await sleep(2000);
};
const groups = (group, permissions) => ({ groups: [{ group, permissions }] });
const rights = async () =>
  (await asOwner((client) => client.listAccessAccounts())).accounts.find((entry) => entry.id === account).permissions.join();
const listedDevices = async () =>
  (await rpc("oidc.devices")).devices.filter((entry) => entry.deviceLabel === "alice-again").length;
const onChange = async (what, patch) => {
  const open = await hello({ device: again, keep: true });
  expect(`${what}: connected before`, short(open), "in");
  await configure({ lifetimeHours: 200, ...patch });
  expect(`${what}: open connection`, (await closedWithin(open.socket, 15000)) ? "closed" : "still open", "closed");
  return hello({ device: again });
};
await settings();
const holder = await hello({ password: PASSWORD, keep: true });
const viewer = ["daemon.read", "workspace.read"];
expect("mapping reduced: afterwards", short(await onChange("mapping reduced", groups("paseo-users", viewer))), "in");
expect("mapping reduced: the account's rights", await rights(), viewer.join());
const everything = ["daemon.read", "daemon.manage", "tunnel.manage", "access.manage", "workspace.read", "workspace.write", "workspace.manage", "automation.manage", "hub.execute"];
expect("owner mapping added: afterwards", short(await onChange("owner mapping added", groups("paseo-users", everything))), "in");
expect("owner mapping added: rights", /access\.manage/.test(await rights()), true);
expect("owner mapping removed: afterwards", short(await onChange("owner mapping removed", groups("paseo-users", collaborator))), "in");
expect("owner mapping removed: rights", /access\.manage/.test(await rights()), false);

const mistyped = await onChange("group name mistyped", groups("paseo-userz", collaborator));
expect("group name mistyped: afterwards", short(mistyped), "refused: signin_expired");
expect("group name mistyped: the account's rights", await rights(), "daemon.read");
expect("group name mistyped: the device is kept", await listedDevices(), 1);
const retry = await profile();
const retried = await retry.newPage();
await signIn(retried, "alice", mistyped.url);
expect("signing in while it is mistyped", await retried.locator("h1").innerText(), "No access");
expect("and still the device is kept", await listedDevices(), 1);
await retry.close();
await settings();
expect("corrected: in again without signing in", short(await hello({ device: again })), "in");
expect("corrected: the account's rights", await rights(), collaborator.join());

for (const [what, patch] of [["another issuer", { issuer: env("AK_ISSUER") }], ["another claim name", { groupsClaim: "roles" }]]) {
  expect(`${what}: afterwards`, short(await onChange(what, patch)), "refused: signin_expired");
  expect(`${what}: the device is kept`, await listedDevices(), 1);
  await settings();
  expect(`${what} set back: in again`, short(await hello({ device: again })), "in");
}
expect("the owner's connection through all of it", holder.socket.readyState < 2 ? "still open" : "closed", "still open");
expect("agent", agentStatus(), "running");
holder.socket.close();

paseo("daemon", "set-password", "--remove");
await configure({});
await browser.close();
report();
