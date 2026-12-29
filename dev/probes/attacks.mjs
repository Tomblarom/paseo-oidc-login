// What the recommended flow refuses. Run after `dev/demo --keep`.
import { openBrowser } from "../browser/browser.mjs";
import { signInAtProvider } from "../browser/provider.mjs";
import { obtainLink, password, signInPage } from "../browser/signin.mjs";
import { hello, newDevice, pluginLog } from "./client.mjs";
import { configure, setPassword } from "./matrix.mjs";

setPassword(null);
await configure({ hook: "enforce", authenticator: "off", ttlSeconds: 5 });
const { browser, context } = await openBrowser();
const results = {};
const heading = (page) => page.locator("h1").innerText();
const fresh = async () => {
  await context.clearCookies();
  return context.newPage();
};

let page = await fresh();
let callback;
page.on("request", (request) => {
  if (request.url().includes("/callback?")) callback = request.url();
});
const invite = new URL(await obtainLink(page)).searchParams.get("invite");
const device = newDevice();
results["invitation, first use"] = (await hello({ device, invite })).outcome;
results["invitation, used again by another device"] = (await hello({ invite })).reason;
results["invitation without a device key"] = (await hello({ invite, keyless: true })).reason;
results["callback URL replayed"] = (await page.request.get(callback)).status();

// Login CSRF / a sign-in somebody else started: the provider URL opened in another browser.
const attacker = await context.request.get(`${signInPage}login`, { maxRedirects: 0 });
const victim = await browser.newContext();
const victimPage = await victim.newPage();
await victimPage.goto(attacker.headers().location);
await signInAtProvider(victimPage, { user: "alice", password: password() });
await victimPage.locator("h1", { hasText: "Sign-in failed" }).waitFor({ timeout: 30000 });
results["provider URL of somebody else's sign-in, finished by the victim"] = await heading(victimPage);
await victim.close();

page = await fresh();
results["callback with a wrong state"] = (await page.request.get(`${signInPage}callback?code=x&state=y`)).status();
results["confirmation posted without cookie or token"] = (await page.request.post(`${signInPage}confirm`, { form: { csrf: "x" } })).status();

await page.goto(`${signInPage}login`);
await signInAtProvider(page, { user: "bob", password: password() });
await page.locator("h1", { hasText: "No access" }).waitFor({ timeout: 30000 });
results["provider account outside the group"] = await heading(page);

// Alice's device expires; its renewal address is opened by another member of the group.
await new Promise((r) => setTimeout(r, 6000));
const refused = await hello({ device });
results["expired device"] = refused.reason;
const ticketUrl = refused.url;
page = await fresh();
await page.goto(ticketUrl);
await signInAtProvider(page, { user: "carol", password: password() });
await page.locator("h1", { hasText: "Not renewed" }).waitFor({ timeout: 30000 });
results["renewal address finished by another account"] = await heading(page);
results["device still refused afterwards"] = (await hello({ device })).reason;
results["plugin log mentions an invitation token or a ticket"] = /paseo_inv_|renew=/.test(JSON.stringify(pluginLog()));

console.log(JSON.stringify(results, null, 1));
await configure({ ttlSeconds: 40 });
await browser.close();
