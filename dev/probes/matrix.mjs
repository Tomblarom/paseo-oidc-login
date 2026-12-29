// Who becomes what: host password (none/set) x access control (open/protected) x what a client
// brings, and what a sign-in authenticator plugin changes about it. Run after `dev/demo --keep`.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { hello, manualInvite, newDevice, paseo, stateDir } from "./client.mjs";

const dev = `${dirname(fileURLToPath(import.meta.url))}/..`;
const PASSWORD = "fixture-password";
const configFile = `${stateDir}/paseo/home/oidc-fixture.json`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function configure(patch) {
  writeFileSync(configFile, JSON.stringify({ ...JSON.parse(readFileSync(configFile, "utf8")), ...patch }));
  paseo("plugin", "reload", "oidc-phase0");
  await sleep(1500);
}

export function setPassword(value) {
  if (value === null) return void paseo("daemon", "set-password", "--remove");
  // The CLI reads a password from a terminal only.
  const result = spawnSync("bash", ["-c",
    `(sleep 3; printf '%s\\r' "$PW"; sleep 1; printf '%s\\r' "$PW"; sleep 2) | timeout 40 script -qec '${dev}/paseo daemon set-password' /dev/null`,
  ], { env: { ...process.env, PW: value }, encoding: "utf8" });
  if (!result.stdout.includes("Host password updated")) throw new Error("password was not set");
}

const show = (r) =>
  r.outcome === "admitted"
    ? `admitted as ${r.account === "owner" ? "OWNER" : "collaborator"}`
    : r.outcome === "rejected"
      ? `refused: ${r.reason}${r.action ? " + open_url" : ""}`
      : r.outcome;

async function http(path, headers = {}) {
  const response = await fetch(`http://127.0.0.1:46741${path}`, { headers });
  return String(response.status);
}

async function row(label, enrolled) {
  return {
    state: label,
    "no key": show(await hello({ keyless: true })),
    "unknown key": show(await hello({})),
    "invited key": show(await hello({ device: enrolled })),
    "right password": show(await hello({ password: PASSWORD })),
    "wrong password": show(await hello({ password: "wrong" })),
    "GET /api/status": await http("/api/status"),
    "GET / (web UI)": await http("/"),
    "owner socket": /Account:\s+Owner/.test(paseo("access", "status")) ? "OWNER" : "?",
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rows = [];
  await configure({ authenticator: "off" });
  setPassword(null);
  paseo("access", "enable");
  const enrolled = newDevice();
  await hello({ device: enrolled, invite: manualInvite("Invited By Hand") });
  for (const password of [null, PASSWORD]) {
    setPassword(password);
    for (const mode of ["disable", "enable"]) {
      paseo("access", mode);
      for (const authenticator of ["off", "abstain", "challenge", "rejected"]) {
        await configure({ authenticator: authenticator === "rejected" ? "reject" : authenticator });
        const label = `password ${password ? "set" : "none"}, ${mode === "enable" ? "protected" : "open"}, authenticator ${authenticator}`;
        rows.push(await row(label, enrolled));
      }
    }
  }
  setPassword(null);
  paseo("access", "enable");
  await configure({ authenticator: "off" });
  console.log(JSON.stringify(rows, null, 1));
}
