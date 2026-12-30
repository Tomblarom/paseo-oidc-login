// The settings screen in the app: as an owner, in German, and as a signed-in person without
// owner rights. Also the sign-in pages at phone width. Needs a daemon set up by dev/init.
import { mkdirSync } from "node:fs";
import { configure, env, rpc } from "../client.mjs";
import { expectations, hello, inviteOf, manualInvite, newDevice } from "../probes/client.mjs";
import { openBrowser } from "./browser.mjs";
import { obtainLink, signInPage } from "./signin.mjs";

const app = `https://localhost:${env("PROXY_PORT")}/`;
const out = `${env("STATE_DIR")}/evidence/settings`;
mkdirSync(out, { recursive: true });
const { expect, report } = expectations();
const { browser, profile } = await openBrowser();

const phone = await profile({ viewport: { width: 375, height: 1000 }, isMobile: true, hasTouch: true });
const small = await phone.newPage();
const fits = () => small.evaluate(() => {
  const { scrollWidth, scrollHeight, clientHeight } = document.documentElement;
  return scrollWidth <= innerWidth && scrollHeight <= clientHeight;
});
await small.goto(signInPage());
expect("start page fits a phone", await fits(), true);
const link = await obtainLink(small, "alice");
expect("link page fits a phone", await fits(), true);
await small.getByRole("button", { name: "Copy link", exact: true }).click();
// The copying answers a moment after the press.
await small.locator("#status:not(:empty)").waitFor();
expect("the phone page says the link was copied", await small.locator("#status").innerText(), "Copied");
await small.screenshot({ path: `${out}/phone-link.png`, fullPage: true, mask: [small.locator("#link"), small.locator("#qr")] });
await small.setViewportSize({ width: 375, height: 420 });
const scrolls = await small.evaluate(() => {
  const card = document.querySelector("main");
  const startsOnScreen = card.getBoundingClientRect().top >= 0;
  window.scrollTo(0, document.documentElement.scrollHeight);
  return startsOnScreen && window.scrollY > 0 && card.getBoundingClientRect().bottom <= innerHeight;
});
expect("the whole link page is reachable when the viewport is short", scrolls, true);
const alicesDevice = { ...newDevice(), label: "Alice's phone" };
await hello({ device: alicesDevice, invite: inviteOf(link) });

/** Opens the app with an invitation link and goes to the plugin's page. */
async function open(invite, { allow }) {
  const context = await profile({ viewport: { width: 1200, height: 2400 } });
  const page = await context.newPage();
  await page.goto(app);
  await page.getByTestId("welcome-paste-pairing-link").click();
  await page.getByTestId("pair-link-input").fill(invite);
  await page.getByTestId("pair-link-submit").click();
  await page.getByTestId("welcome-screen").waitFor({ state: "detached", timeout: 30000 });
  const skip = page.getByText("Skip setup");
  if (await skip.waitFor({ timeout: 8000 }).then(() => true, () => false)) await skip.click();
  const answer = page.getByText(allow ? "Allow" : "Don't allow", { exact: true });
  if (await answer.waitFor({ timeout: 8000 }).then(() => true, () => false)) await answer.click();
  await page.getByTestId("sidebar-plugins").click();
  await page.getByTestId("plugin-row-oidc-login").click();
  return page;
}

const owner = await open(
  `tcp://localhost:${env("PROXY_PORT")}?ssl=true&invite=${manualInvite("--account", "Admin Example", "--role", "owner")}`,
  { allow: true },
);
await owner.getByTestId("oidc-status").getByText("Ready. People can sign in.").waitFor({ timeout: 30000 });
await owner.getByText("Test", { exact: true }).click();
await owner.getByText("Provider answers: OK").waitFor({ timeout: 30000 });
const results = await owner.getByTestId("oidc-status").innerText();
for (const check of ["Provider answers", "Client ID and secret accepted", "Plugin listens", "Sign-in address reaches this plugin", "App address reaches a protected host"]) {
  expect(`connection test, ${check}`, results.includes(`${check}: OK`), true);
}
await owner.getByTestId("oidc-devices").getByText("Alice Example · Alice's phone (cli)").waitFor();
await owner.screenshot({ path: `${out}/owner.png`, fullPage: true });

// Change the lifetime and save, as a person would.
const before = (await rpc("settings.config.read")).values.lifetimeHours;
const days = owner.locator(`input[value="${Math.round((before / 24) * 10000) / 10000}"]`);
await days.fill("3");
await owner.getByText("Save", { exact: true }).click();
await owner.waitForTimeout(2000);
expect("saved lifetime in hours", (await rpc("settings.config.read")).values.lifetimeHours, 72);
expect("one status block and one device list after saving", `${await owner.getByTestId("oidc-status").count()} ${await owner.getByTestId("oidc-devices").count()} ${await owner.getByTestId("oidc-save").count()}`, "1 1 1");

await owner.getByTestId("oidc-devices").getByText("Sign out", { exact: true }).click();
await owner.getByTestId("oidc-devices").getByText("No device is enrolled through this plugin.").waitFor({ timeout: 30000 });
expect("devices after signing out", (await rpc("oidc.devices")).devices.length, 0);

await configure({ appLanguage: "de", publicUrl: "http://paseo.example.com/login" });
await owner.getByTestId("oidc-status").getByText("Noch nicht bereit:").waitFor({ timeout: 30000 });
await owner.screenshot({ path: `${out}/german-problem.png`, fullPage: true });
await configure({});

// Somebody signed in through the provider opens the same page.
const theirs = await open(await obtainLink(await (await profile()).newPage(), "alice"), { allow: true });
await theirs.getByText("Only owners can use OIDC Login.").waitFor({ timeout: 30000 });
const seen = await theirs.locator("body").innerText();
expect("no settings shown to a signed-in person", seen.includes(`${env("PUBLIC_URL")}/callback`) || /client-secret|paseo-users/.test(seen), false);
await theirs.screenshot({ path: `${out}/not-owner.png` });

await browser.close();
report();
