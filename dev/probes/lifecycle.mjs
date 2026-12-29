// What happens to the owner, to signed-in devices and to running agents when things change or
// break. Needs a daemon set up by dev/init with OIDC_DEV_MOCK=1.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { openBrowser } from "../browser/browser.mjs";
import { signInAtProvider } from "../browser/provider.mjs";
import { obtainLink, signIn, signInPage } from "../browser/signin.mjs";
import { configure, devDir, env, paseo, pluginLog, rpc } from "../client.mjs";
import { expectations, hello, inviteOf, newDevice, short, sleep } from "./client.mjs";

const { expect, note, report } = expectations();
const provider = env("OIDC_DEV_PROVIDER");
const PASSWORD = "fixture-password";
const stateDir = env("STATE_DIR");
const providerScript = (...args) => execFileSync(`${devDir}provider/provider`, args, { stdio: "pipe" });
const daemonStart = () => execFileSync(`${devDir}paseo`, ["daemon", "start", "--timeout", "60"], { stdio: "pipe" });
const restartDaemon = () => {
  paseo("daemon", "stop");
  daemonStart();
};
const pluginData = `${stateDir}/paseo/daemon/plugin-data/oidc-login`;
const installed = () => paseo("plugin", "ls", "oidc-login", "--json").match(/"(?:directory|dir|path)": *"([^"]+)"/i)?.[1];

function setPassword(value) {
  if (value === null) return void paseo("daemon", "set-password", "--remove");
  // The CLI reads a password from a terminal only.
  const result = spawnSync("bash", ["-c",
    `(sleep 3; printf '%s\\r' "$PW"; sleep 1; printf '%s\\r' "$PW"; sleep 2) | timeout 40 script -qec '${devDir}paseo daemon set-password' /dev/null`,
  ], { env: { ...process.env, PW: value }, encoding: "utf8" });
  if (!result.stdout.includes("Host password updated")) throw new Error("password was not set");
}

const ownerSocket = () => {
  try {
    return /Account:\s+Owner/.test(paseo("access", "status")) ? "owner in" : "not owner";
  } catch {
    return "failed";
  }
};

const { browser, context, profile } = await openBrowser();
const enroll = async (user) => {
  const own = await profile();
  const link = await obtainLink(await own.newPage(), user);
  await own.close();
  const device = { ...newDevice(), label: `${user}-device` };
  const result = await hello({ device, invite: inviteOf(link) });
  if (result.outcome !== "admitted") throw new Error(`${user} was not let in: ${short(result)}`);
  return device;
};

await configure({ lifetimeHours: 0.01 });
const expired = await enroll("alice");
await sleep(38000);
await configure({ lifetimeHours: 1 });
const valid = await enroll("carol");
setPassword(PASSWORD);

/** The owner gets in by both ways in every state; devices are shown next to it. */
async function state(name, { expiredDevice = "refused: signin_expired", validDevice = "in" } = {}) {
  expect(`${name}: owner over the local socket`, ownerSocket(), "owner in");
  expect(`${name}: owner with the password`, short(await hello({ password: PASSWORD })), "owner in");
  expect(`${name}: expired device`, short(await hello({ device: expired })), expiredDevice);
  expect(`${name}: signed-in device`, short(await hello({ device: valid })), validDevice);
}

// An agent that streams for five minutes has to live through everything up to the daemon restart.
const work = `${stateDir}/work`;
mkdirSync(work, { recursive: true });
const agent = JSON.parse(paseo("run", "--provider", "mock/five-minute-stream", "--cwd", work, "--no-wait", "--json", "stream"));
const agentId = agent.id ?? agent.agentId;
const agentStatus = () => JSON.parse(paseo("inspect", agentId, "--json")).Status;
expect("agent", agentStatus(), "running");

await state("healthy");

// The sign-in ends while the device is connected.
await configure({ lifetimeHours: 0.01 });
await sleep(1000);
const bob = { ...newDevice(), label: "carol-second" };
const own = await profile();
const link = await obtainLink(await own.newPage(), "carol");
await own.close();
const held = await hello({ device: bob, invite: inviteOf(link), keep: true });
expect("second device of carol", short(held), "in");
const closed = new Promise((done) => (held.socket.onclose = () => done("closed by the host")));
expect("open connection at the end of the sign-in", await Promise.race([closed, sleep(60000).then(() => "still open")]), "closed by the host");
expect("agent after a sign-in ended", agentStatus(), "running");
await configure({ lifetimeHours: 1 });
const carol = await enroll("carol");
Object.assign(valid, carol);

paseo("plugin", "disable", "oidc-login");
// Fails open, as documented: Paseo lets a device in when the plugin that would refuse it is off.
await state("plugin disabled", { expiredDevice: "in" });
paseo("plugin", "enable", "oidc-login");
await sleep(3000);
await state("plugin enabled again");

// A sign-in that is under way when the plugin is reloaded, and again when the daemon restarts.
const midway = await profile();
const page = await midway.newPage();
await signIn(page, "alice");
paseo("plugin", "reload", "oidc-login");
await sleep(3000);
await page.getByRole("button", { name: "Create link" }).click();
const afterReload = await page.locator("#link").innerText();
expect("plugin reloaded between sign-in and confirmation", afterReload.startsWith("tcp://"), true);
expect("agent after a plugin reload", agentStatus(), "running");

paseo("plugin", "reload", "oidc-login");
await sleep(3000);
const reloaded = { ...newDevice(), label: "alice-after-reload" };
expect("plugin reloaded before the link was redeemed", short(await hello({ device: reloaded, invite: inviteOf(afterReload) })), "in");

// The browser is at the provider while the daemon restarts.
await midway.clearCookies();
await page.goto(signInPage());
await page.getByRole("link", { name: "Sign in" }).click();
await page.locator(provider === "keycloak" ? "#password" : 'input[name="uidField"]').waitFor({ timeout: 45000 });
restartDaemon();
await sleep(3000);
await signInAtProvider(page, "alice");
await page.getByRole("button", { name: "Create link" }).click({ timeout: 45000 });
const acrossRestart = await page.locator("#link").innerText();
restartDaemon();
await sleep(3000);
const restarted = { ...newDevice(), label: "alice-after-restart" };
expect("daemon restarted at the provider and before redeeming", short(await hello({ device: restarted, invite: inviteOf(acrossRestart) })), "in");
expect("that device keeps its sign-in", short(await hello({ device: restarted })), "in");
await midway.close();
await state("after daemon restarts");

// The provider is gone: nobody new gets in, everybody else is unaffected.
providerScript("stop", provider);
await state("provider unreachable");
const fresh = await profile();
const down = await fresh.newPage();
const answer = await down.goto(`${signInPage()}login`);
expect("sign-in page with the provider unreachable", answer.status(), 502);
providerScript("start", provider);

// The secret file is opened to others: sign-in stops, nothing else.
chmodSync(`${stateDir}/client-secret`, 0o644);
expect("sign-in with a readable secret file", (await down.goto(`${signInPage()}login`)).status(), 503);
expect("status says why", (await rpc("oidc.status")).problems.map((p) => p.code).join(), "secret_permissions");
await state("secret file unusable");
chmodSync(`${stateDir}/client-secret`, 0o600);

// Access control off means everybody is the owner: no links then.
paseo("access", "disable");
expect("sign-in while the host is open", (await down.goto(`${signInPage()}login`)).status(), 503);
expect("status says the host is open", (await rpc("oidc.status")).problems.map((p) => p.code).join(), "access_open");
paseo("access", "enable");
await fresh.close();

// Taken out of the group at the provider.
const agent2 = JSON.parse(paseo("run", "--provider", "mock/five-minute-stream", "--cwd", work, "--no-wait", "--json", "stream"));
const status2 = () => JSON.parse(paseo("inspect", agent2.id ?? agent2.agentId, "--json")).Status;
const open = await hello({ device: valid, keep: true });
const ended = new Promise((done) => (open.socket.onclose = () => done("closed by the host")));
providerScript("leave", provider, "carol");
expect("removed from the group, before the next sign-in", short(await hello({ device: valid })), "in");
const leaving = await profile();
const gone = await leaving.newPage();
await signIn(gone, "carol");
expect("next sign-in of the removed person", await gone.locator("h1").innerText(), "No access");
await leaving.close();
expect("their open connection", await Promise.race([ended, sleep(15000).then(() => "still open")]), "closed by the host");
expect("their device afterwards", short(await hello({ device: valid })), /refused/);
expect("their devices in the list", (await rpc("oidc.devices")).devices.filter((d) => /Carol/.test(d.accountLabel)).length, 0);
expect("other people's devices stay", short(await hello({ device: restarted })), "in");
expect("agents after the removal", status2(), "running");
providerScript("join", provider, "carol");
Object.assign(valid, await enroll("carol"));
expect("back in the group", short(await hello({ device: valid })), "in");

// A damaged state file: everybody signs in again, the owner notices nothing.
writeFileSync(`${pluginData}/state.json`, '{"version":1,"signIns":{');
paseo("plugin", "reload", "oidc-login");
await sleep(3000);
await state("damaged state file", { validDevice: "refused: signin_expired" });
expect("the damaged file is set aside", existsSync(`${pluginData}/state.json.damaged`), true);
expect("the log says so", pluginLog(), /state/i);
Object.assign(valid, await enroll("carol"));

// A plugin that cannot load, also when the daemon starts.
const source = `${installed()}/index.server.ts`;
renameSync(source, `${source}.ok`);
writeFileSync(source, "this is not typescript {{{");
try {
  try {
    paseo("plugin", "reload", "oidc-login");
  } catch {
    note("reload of the broken plugin", "failed, as expected");
  }
  await state("plugin broken", { expiredDevice: "in" });
  restartDaemon();
  await state("daemon started with a broken plugin", { expiredDevice: "in" });
} finally {
  renameSync(`${source}.ok`, source);
}
restartDaemon();
await sleep(3000);
await state("plugin repaired");

setPassword(null);
await configure({});
await browser.close();
report();
