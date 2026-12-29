// Who still gets in when the plugin or the provider is broken, and whether a running agent keeps
// running through expiry and plugin changes. Run after `OIDC_DEV_MOCK=1 dev/demo --keep`.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openBrowser } from "../browser/browser.mjs";
import { obtainLink, signInPage } from "../browser/signin.mjs";
import { hello, newDevice, paseo, pluginLog, stateDir } from "./client.mjs";
import { configure, setPassword } from "./matrix.mjs";

const dev = `${dirname(fileURLToPath(import.meta.url))}/..`;
const PASSWORD = "fixture-password";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = {};

const short = (r, ms) =>
  `${r.outcome === "admitted" ? (r.account === "owner" ? "owner in" : "in") : r.outcome === "rejected" ? `refused: ${r.reason}${r.action ? " + open_url" : ""}` : r.outcome}${ms > 1500 ? ` after ${Math.round(ms / 1000)} s` : ""}`;
const timed = async (options) => {
  const start = Date.now();
  const result = await hello({ timeout: 45000, ...options });
  return short(result, Date.now() - start);
};
const ownerSocket = () => {
  try {
    return /Account:\s+Owner/.test(paseo("access", "status")) ? "owner in" : "?";
  } catch {
    return "FAILED";
  }
};
let person;
async function state(name) {
  results[name] = {
    "owner, local socket": ownerSocket(),
    "owner, password": await timed({ password: PASSWORD }),
    "signed-in person, expired": await timed({ device: person }),
  };
  console.error(name, JSON.stringify(results[name]));
}

const { browser, context } = await openBrowser();
const page = await context.newPage();
const enrol = async () => {
  const link = await obtainLink(page);
  const device = newDevice();
  const result = await hello({ device, invite: new URL(link).searchParams.get("invite") });
  return { device, result };
};

setPassword(PASSWORD);
paseo("access", "enable");
await configure({ hook: "enforce", authenticator: "off", ttlSeconds: 45 });
const enrolled = await enrol();
person = enrolled.device;
results["signed in and redeemed"] = short(enrolled.result, 0);
results["reconnect before expiry"] = await timed({ device: person, keep: true });

// An agent that streams for five minutes has to survive everything below.
const work = `${stateDir}/work`;
mkdirSync(work, { recursive: true });
const agent = JSON.parse(paseo("run", "--provider", "mock/five-minute-stream", "--cwd", work, "--no-wait", "--json", "stream"));
const agentId = agent.id ?? agent.agentId;
const agentStatus = () => JSON.parse(paseo("inspect", agentId, "--json")).Status;
results["agent before"] = agentStatus();

const held = await hello({ device: person, keep: true });
const closed = new Promise((done) => (held.socket.onclose = (e) => done(`closed by the host: ${e.code} ${e.reason}`)));
results["open connection at expiry"] = await Promise.race([closed, sleep(60000).then(() => "still open")]);
results["agent after expiry"] = agentStatus();

await state("plugin healthy");
await configure({ hook: "throw" });
await state("hook throws (plugin not required)");
await configure({ hook: "hang" });
await state("hook hangs (plugin not required)");
await configure({ hook: "crash" });
await state("plugin process crashes (not required)");
await configure({ hook: "enforce" });

paseo("plugin", "disable", "oidc-phase0");
await state("plugin disabled");
paseo("plugin", "enable", "oidc-phase0");
await sleep(2000);
await state("plugin enabled again");
results["agent after disable/enable"] = agentStatus();

paseo("plugin", "require", "oidc-phase0");
await configure({ hook: "throw" });
await state("hook throws, plugin REQUIRED");
await configure({ hook: "enforce" });
paseo("plugin", "unrequire", "oidc-phase0");

execFileSync(`${dev}/provider/provider`, ["stop"]);
await state("provider down");
try {
  const response = await fetch(`${signInPage}login`, { redirect: "manual" });
  results["sign-in page with provider down"] = response.status;
} catch {
  results["sign-in page with provider down"] = "unreachable";
}
// `up` waits until the provider answers again; the next probe depends on it.
execFileSync(`${dev}/provider/provider`, ["up"]);

// Required plugin that cannot load at daemon start.
const source = `${stateDir}/plugin/index.server.ts`;
paseo("plugin", "require", "oidc-phase0");
paseo("daemon", "stop");
execFileSync("cp", [source, `${source}.ok`]);
writeFileSync(source, "this is not typescript {{{");
try {
  execFileSync(`${dev}/paseo`, ["daemon", "start", "--timeout", "30"], { env: { ...process.env, OIDC_DEV_MOCK: "1" }, stdio: "pipe" });
  results["daemon start, required plugin broken"] = `started; owner socket: ${ownerSocket()}`;
} catch (error) {
  results["daemon start, required plugin broken"] = `does NOT start: ${String(error.stderr).trim().split("\n")[0].slice(0, 160)}`;
  try {
    paseo("plugin", "unrequire", "oidc-phase0");
    results["unrequire while stopped"] = "works";
  } catch (inner) {
    results["unrequire while stopped"] = `fails: ${String(inner.stderr).trim().split("\n")[0].slice(0, 160)}`;
  }
}
execFileSync("mv", [`${source}.ok`, source]);
try {
  paseo("plugin", "unrequire", "oidc-phase0", "--offline");
  execFileSync(`${dev}/paseo`, ["daemon", "start", "--timeout", "30"], { env: { ...process.env, OIDC_DEV_MOCK: "1" }, stdio: "pipe" });
  results["after `plugin unrequire --offline`"] = `starts again; owner socket: ${ownerSocket()}`;
} catch (error) {
  results["after `plugin unrequire --offline`"] = `still broken: ${String(error.stderr).trim().split("\n")[0].slice(0, 160)}`;
}
console.log(JSON.stringify(results, null, 1));
await browser.close();
