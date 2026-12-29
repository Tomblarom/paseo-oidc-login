// What the CLI, an agent's own MCP access and schedules get on a protected host. Run after
// `OIDC_DEV_MOCK=1 dev/demo --keep`.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { manualInvite, paseo, pluginLog, stateDir } from "./client.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const home = `${stateDir}/paseo/daemon`;
const userHome = `${stateDir}/paseo/home`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const config = JSON.parse(readFileSync(`${home}/config.json`, "utf8"));
copyFileSync(`${here}/acp-agent.mjs`, `${stateDir}/acp-agent.mjs`);
config.agents = { providers: { "probe-acp": { extends: "acp", label: "Probe ACP", command: ["node", `${stateDir}/acp-agent.mjs`] } } };
writeFileSync(`${home}/config.json`, JSON.stringify(config));
paseo("daemon", "stop");
execFileSync(`${here}/../paseo`, ["daemon", "start", "--timeout", "50"], { env: { ...process.env, OIDC_DEV_MOCK: "1" }, stdio: "ignore" });
paseo("access", "enable");

/** The CLI as a separate person on another machine: own HOME, explicit TCP host, no local socket. */
const cliHome = `${stateDir}/cli-home`;
rmSync(cliHome, { recursive: true, force: true });
mkdirSync(cliHome, { recursive: true, mode: 0o700 });
function remote(host) {
  try {
    execFileSync("paseo", ["ls", "--host", host], { env: { HOME: cliHome, PATH: process.env.PATH }, encoding: "utf8", stdio: "pipe" });
    return "works";
  } catch (error) {
    return `refused (${String(error.stderr).match(/Error: (.*)/)?.[1]?.slice(0, 90) ?? "error"})`;
  }
}

const results = {};
results["CLI over the local socket"] = /ID|^$/m.test(paseo("ls")) ? "works, no sign-in" : "?";
results["CLI over TCP, nothing"] = remote("tcp://127.0.0.1:46741");
results["CLI over TCP, invite link"] = remote(`tcp://127.0.0.1:46741?invite=${manualInvite("CLI Person")}`);
results["CLI over TCP again, same machine, no invite"] = remote("tcp://127.0.0.1:46741");

const work = `${stateDir}/work`;
mkdirSync(work, { recursive: true });
rmSync(`${userHome}/acp-probe.jsonl`, { force: true });
paseo("run", "--provider", "probe-acp", "--cwd", work, "--no-wait", "call your MCP server");
for (let i = 0; i < 30 && !existsSync(`${userHome}/acp-probe.jsonl`); i++) await sleep(1000);
results["agent's own MCP server"] = existsSync(`${userHome}/acp-probe.jsonl`)
  ? JSON.parse(readFileSync(`${userHome}/acp-probe.jsonl`, "utf8").split("\n")[0])
  : "agent did not call";

const admissions = () => pluginLog().filter((e) => e.event === "admit.before").length;
const admissionsBefore = admissions();
const created = JSON.parse(
  paseo("schedule", "create", "--every", "1h", "--provider", "mock/ten-second-stream", "--cwd", work, "--run-now", "--json", "say hello"),
);
await sleep(20000);
// Status only: the agent's answer is sample text nobody needs. The CLI here uses the local socket,
// which the hook is never asked about, so any call counted here would be for the schedule.
results["schedule run"] = /\ssucceeded\s/.test(paseo("schedule", "logs", created.id ?? created.scheduleId)) ? "succeeded" : "did not succeed";
results["admission hook calls for the schedule"] = admissions() - admissionsBefore;
paseo("schedule", "delete", created.id ?? created.scheduleId);
console.log(JSON.stringify(results, null, 1));
