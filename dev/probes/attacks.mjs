// What the flow refuses. Needs a daemon set up by dev/init.
import { openBrowser } from "../browser/browser.mjs";
import { password, signInAtProvider } from "../browser/provider.mjs";
import { obtainLink, signIn, signInPage } from "../browser/signin.mjs";
import { asOwner, configure, env, pluginLog, rpc } from "../client.mjs";
import { expectations, hello, inviteOf, manualInvite, newDevice, short, sleep } from "./client.mjs";
import { readFileSync } from "node:fs";

const { expect, report } = expectations();
await configure({ lifetimeHours: 0.01 });
const { browser, context, profile } = await openBrowser();
const heading = async (page) => page.locator("h1").innerText();
const fresh = async () => {
  await context.clearCookies();
  return context.newPage();
};
const outside = await profile();
const request = (path, options) => outside.request.fetch(`${signInPage()}${path}`, { maxRedirects: 0, ...options });

let page = await fresh();
let callback;
page.on("request", (sent) => {
  if (sent.url().includes("/callback?")) callback = sent.url();
});
const link = await obtainLink(page);
const invite = inviteOf(link);
const device = newDevice();
expect("invitation, first use", short(await hello({ device, invite })), "in");
expect("invitation used again by another device", short(await hello({ invite })), /refused/);
expect("invitation without a device key", short(await hello({ invite, keyless: true })), /refused/);
expect("callback address replayed in the same browser", (await page.request.get(callback)).status(), 400);
expect("callback address opened in another browser", (await outside.request.get(callback)).status(), 400);

// A sign-in somebody else started: their provider address, finished by the victim.
const attacker = await outside.request.get(`${signInPage()}login`, { maxRedirects: 0 });
const victim = await profile();
const victimPage = await victim.newPage();
await victimPage.goto(attacker.headers().location);
await signInAtProvider(victimPage, "alice");
await victimPage.locator("h1", { hasText: "Please start again" }).waitFor({ timeout: 45000 });
expect("somebody else's sign-in, finished by the victim", await heading(victimPage), "Please start again");
await victim.close();

expect("callback with a made-up state", (await request("callback?code=x&state=y")).status(), 400);
expect("confirmation without cookie or token", (await request("confirm", { method: "POST", form: { token: "x" } })).status(), 400);
page = await fresh();
await signIn(page, "alice");
const token = await page.locator('input[name="token"]').getAttribute("value");
expect(
  "confirmation from another site",
  (await page.request.post(`${signInPage()}confirm`, { form: { token }, headers: { origin: "https://evil.example" } })).status(),
  400,
);
expect(
  "the same confirmation taken to another browser",
  (await request("confirm", { method: "POST", form: { token } })).status(),
  400,
);

page = await fresh();
await signIn(page, "bob");
expect("provider account outside the group", await heading(page), "No access");

// The owner cannot hand another device of a managed account an invitation by hand; a waiting
// sign-in could otherwise reach it.
const { devices } = await rpc("oidc.devices");
const alice = devices[0].accountId;
expect("hand-made invitation for a managed account", (() => {
  try {
    manualInvite("--add-device", alice);
    return "created";
  } catch {
    return "refused";
  }
})(), "refused");
expect("hand-made invitation for somebody new still works", short(await hello({ invite: manualInvite("--account", "Invited By Hand") })), "in");

// The sign-in ends; its renewal address is used by another member of the group.
await sleep(38000);
const refused = await hello({ device });
expect("expired device", short(refused), "refused: signin_expired");
const again = new Set([refused.url]);
for (let attempt = 0; attempt < 5; attempt++) again.add((await hello({ device })).url);
expect("renewal addresses after six attempts", again.size, 1);
// Without its ticket: these lines are kept as evidence.
expect("renewal address is on the public sign-in address", refused.url.split("?")[0], `${env("PUBLIC_URL")}/renew`);
page = await fresh();
await signIn(page, "carol", refused.url);
expect("renewal address finished by another account", await heading(page), "Not renewed");
expect("device still refused afterwards", short(await hello({ device })), "refused: signin_expired");
expect("renewal address with a made-up ticket", (await request("renew?t=made-up")).status(), 404);

// What the host does with a subject. The plugin refuses exactly the ones it would change
// (`keptByHost` in server/adapter.ts); this fails if a release behaves differently.
await asOwner(async (client) => {
  const accountFor = async (subject) => {
    try {
      const request = { provider: "host-check", subject, label: "Subject", permissions: ["daemon.read"] };
      return (await client.upsertExternalAccessAccount(request)).account.id;
    } catch {
      return "refused";
    }
  };
  const plain = await accountFor("sam");
  for (const [what, subject] of [["a space after it", "sam "], ["a byte order mark", "sam\uFEFF"], ["a hard space before it", "\u00a0sam"]]) {
    expect(`the host merges a subject with ${what}`, (await accountFor(subject)) === plain, true);
  }
  expect("the host merges two halves of a character", (await accountFor("sam\uD800")) === (await accountFor("sam\uD801")), true);
  expect("the host keeps upper and lower case apart", (await accountFor("Sam")) === plain, false);
  expect("the host keeps 256 characters", (await accountFor("s".repeat(256))) === "refused", false);
  expect("the host refuses 257 characters", await accountFor("s".repeat(257)), "refused");
});

// Nothing secret in what the plugin writes or returns.
const secret = readFileSync(`${env("STATE_DIR")}/client-secret`, "utf8").trim();
const ticket = new URL(refused.url).searchParams.get("t");
const seen = [pluginLog(), JSON.stringify(await rpc("oidc.status")), JSON.stringify(await rpc("oidc.devices")), JSON.stringify(await rpc("oidc.test")), JSON.stringify(await rpc("settings.config.read"))].join("\n");
for (const [what, value] of [["client secret", secret], ["user password", password()], ["invitation token", invite], ["renewal ticket", ticket], ["authorization code", new URL(callback).searchParams.get("code")]]) {
  expect(`${what} in logs or RPC results`, seen.includes(value) ? "found" : "absent", "absent");
}
await browser.close();
report();
