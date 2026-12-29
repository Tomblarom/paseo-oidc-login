// Apps outside the browser redeeming the link with a device key of their own: the Paseo CLI, which
// is a separate app with its own connection code. Needs a daemon set up by dev/init.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { openBrowser } from "../browser/browser.mjs";
import { obtainLink } from "../browser/signin.mjs";
import { configure, env, rpc } from "../client.mjs";
import { expectations, sleep } from "./client.mjs";

const { expect, note, report } = expectations();
await configure({ lifetimeHours: 0.01 });
const { browser, profile } = await openBrowser();
const newLink = async () => {
  const context = await profile();
  const link = await obtainLink(await context.newPage(), "alice");
  await context.close();
  return link;
};
const link = await newLink();

/** The CLI as somebody on another machine: own HOME, the public address, no local socket. */
const home = `${env("STATE_DIR")}/cli-home`;
rmSync(home, { recursive: true, force: true });
mkdirSync(home, { recursive: true, mode: 0o700 });
function cli(host) {
  try {
    // The CLI names itself after the machine; a private UTS namespace keeps the real name out.
    const command = 'hostname laptop && exec paseo ls --host "$1"';
    execFileSync("unshare", ["--user", "--map-current-user", "--uts", "--keep-caps", "sh", "-c", command, "sh", host], {
      env: { HOME: home, PATH: process.env.PATH, NODE_EXTRA_CA_CERTS: env("CA_FILE") },
      encoding: "utf8",
      stdio: "pipe",
    });
    return "works";
  } catch (error) {
    return `refused: ${String(error.stderr).replace(/\s+/g, " ").trim().slice(0, 300)}`;
  }
}

const bare = `tcp://localhost:${env("PROXY_PORT")}?ssl=true`;
expect("CLI without a link", cli(bare), /^refused/);
expect("CLI with the link from the page", cli(link), "works");
expect("CLI again without it, key saved", cli(bare), "works");
const { devices } = await rpc("oidc.devices");
note("listed as", devices.map((d) => `${d.accountLabel} / ${d.deviceLabel} (${d.clientType})`).join(", "));
expect("the CLI device has a sign-in", Boolean(devices.find((d) => d.expiresAt)), true);
await sleep(38000);
const late = cli(bare);
expect("CLI after the end of the sign-in", late, /^refused/);
note("what the CLI shows then", late);
// The CLI shows no Sign in button: the way back in is a new link. The CLI makes a new key for
// it, so the expired entry stays listed until it is removed.
await configure({ lifetimeHours: 1 });
expect("CLI with a new link after the end", cli(await newLink()), "works");
const after = (await rpc("oidc.devices")).devices;
expect("one entry with a sign-in that holds", after.filter((d) => Date.parse(d.expiresAt) > Date.now()).length, 1);
note("entries now", after.length);
await browser.close();
await configure({});
report();
