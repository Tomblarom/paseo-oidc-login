// Is a collaborator really kept from owner rights? A separate person joins with an ordinary
// collaborator invitation, opens a terminal and asks the host who they are from in there.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { manualInvite, stateDir } from "./client.mjs";

const cliHome = `${stateDir}/cli-home-collaborator`;
const work = `${stateDir}/work`;
const proof = `${work}/whoami.txt`;
rmSync(cliHome, { recursive: true, force: true });
rmSync(proof, { force: true });
mkdirSync(cliHome, { recursive: true, mode: 0o700 });
mkdirSync(work, { recursive: true });
const remote = (...args) =>
  execFileSync("paseo", args, { env: { HOME: cliHome, PATH: process.env.PATH }, encoding: "utf8", stdio: "pipe" });
const host = "tcp://127.0.0.1:46741";

remote("ls", "--host", `${host}?invite=${manualInvite("Just A Collaborator")}`);
const who = remote("access", "status", "--host", host).match(/Account:\s+(.*)/)[1];
let denied;
try {
  remote("access", "invite", "--account", "x", "--role", "owner", "--host", host);
  denied = "allowed";
} catch {
  denied = "refused";
}
const terminal = JSON.parse(remote("terminal", "create", "--cwd", work, "--host", host, "--json"));
remote("terminal", "send-keys", terminal.id, `paseo access status --home ${stateDir}/paseo/daemon > ${proof}`, "Enter", "--host", host);
for (let i = 0; i < 20 && !(existsSync(proof) && readFileSync(proof, "utf8").includes("Account")); i++)
  await new Promise((r) => setTimeout(r, 1000));
console.log({
  "over the network": who,
  "creating an owner invitation over the network": denied,
  "from a terminal on the host": existsSync(proof) ? readFileSync(proof, "utf8").match(/Account:\s+(.*)/)?.[1] : "no answer",
});
