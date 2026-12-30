// Takes the pictures of the real flow: stills into dev/media/shots/, frames of the demo into
// <cache>/media/frames. Run `dev/demo --keep` and `dev/media/setup` first; see README.md here.
//
// Before a picture is taken, the one-time link, the QR code and the host name on the sign-in pages
// are replaced by examples: an invitation link is a secret, also a disposable one.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderSVG } from "uqr";
import { openBrowser } from "../browser/browser.mjs";
import { password } from "../browser/provider.mjs";
import { configure, env, paseo as cli, rpc } from "../client.mjs";
import { manualInvite } from "../probes/client.mjs";
import { obtainLink } from "../browser/signin.mjs";

process.env.FONTCONFIG_FILE = fileURLToPath(new URL("fonts.conf", import.meta.url));
const shots = fileURLToPath(new URL("shots", import.meta.url));
const frames = `${env("CACHE_DIR")}/media/frames`;
rmSync(frames, { recursive: true, force: true });
for (const folder of [shots, frames]) mkdirSync(folder, { recursive: true });

const app = `https://localhost:${env("PROXY_PORT")}/`;
const start = `${env("PUBLIC_URL")}/`;
const SAMPLE_HOST = "paseo.example.com";
const SAMPLE_LINK = "tcp://paseo.example.com:443?ssl=true&invite=EXAMPLE-not-a-real-invitation";
const DESKTOP = { width: 1040, height: 560 };
/** Taller for the stills, so that the question to the agent is in the picture. */
const STILL = { width: 1040, height: 660 };
const PHONE = { width: 390, height: 832 };
/** Short, so that the end of a sign-in happens while the camera runs. */
const SHORT_HOURS = 0.02;

const { browser, profile } = await openBrowser();
// What was on the screens when a run fails.
process.on("uncaughtException", async (error) => {
  console.error(error);
  let at = 0;
  for (const context of browser.contexts()) {
    for (const page of context.pages()) {
      await page.screenshot({ path: `${frames}/failure-${at++}.png` }).catch(() => {});
    }
  }
  await browser.close();
  process.exit(1);
});
const passkeys = [];
const authenticators = new WeakMap();
/** A browser profile whose pages have a virtual authenticator holding the test passkey. */
async function person(viewport) {
  const context = await profile({ viewport, deviceScaleFactor: 2, colorScheme: "light" });
  // Also for pages the app opens itself, such as the one for signing in again.
  context.on("page", (page) => authenticators.set(page, authenticator(page)));
  return context;
}
async function authenticator(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable", { enableUI: false });
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      // Otherwise the provider's autofill signs in before the picture is taken.
      automaticPresenceSimulation: false,
    },
  });
  for (const credential of passkeys) {
    await cdp.send("WebAuthn.addCredential", { authenticatorId, credential });
  }
  return { cdp, authenticatorId };
}
/** The person touches the sensor: from now on the authenticator answers. */
async function touch(page) {
  const { cdp, authenticatorId } = await authenticators.get(page);
  await cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId, enabled: true });
}

async function neutral(page) {
  await page.evaluate(
    ({ host, link, qr }) => {
      const where = document.querySelector("header span");
      if (where) where.textContent = host;
      const box = document.querySelector("#link");
      if (box) box.textContent = link;
      const code = document.querySelector("#qr");
      if (code) code.innerHTML = qr;
    },
    { host: SAMPLE_HOST, link: SAMPLE_LINK, qr: renderSVG(SAMPLE_LINK) },
  );
}

const list = [];
/** One picture of the demo: what is on the screen, how long, and where the pointer goes. */
async function frame(page, { seconds, step, caption, target, badge }) {
  const file = `${String(list.length).padStart(2, "0")}.png`;
  if (page.url().startsWith(env("PUBLIC_URL"))) await neutral(page);
  else if (page.url().startsWith(app)) {
    // Off every row, so that no hover card with a local path is in the picture.
    await page.mouse.move(1000, 200);
    await page.waitForTimeout(400);
  }
  const box = target ? await target.boundingBox() : null;
  await page.screenshot({ path: `${frames}/${file}` });
  const click = box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null;
  list.push({ file, seconds, step, caption, click, badge });
}

async function still(page, file) {
  await page.setViewportSize(STILL);
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${shots}/${file}` });
  await page.setViewportSize(DESKTOP);
}

async function passkeySignIn(page) {
  const button = page.getByRole("button", { name: "Sign in with Passkey" }).or(page.getByRole("link", { name: "Sign in with Passkey" }));
  await button.waitFor({ timeout: 45000 });
  await page.waitForLoadState("networkidle");
  return button;
}

/** Presses "Sign in with Passkey" and waits for what comes after it. */
async function usePasskey(page, button, done) {
  for (let attempt = 1; ; attempt++) {
    await touch(page);
    // The provider's autofill may answer first; then the button is already gone.
    await button.click({ timeout: 5000 }).catch(() => {});
    if (await done.waitFor({ timeout: 20000 }).then(() => true, () => false)) return;
    if (attempt === 3) throw new Error("The passkey sign-in did not finish");
    await page.reload();
    button = await passkeySignIn(page);
  }
}

// The passkey of the sample user, registered once with the password.
{
  const context = await person(DESKTOP);
  const page = await context.newPage();
  const { cdp, authenticatorId } = await authenticators.get(page);
  page.on("dialog", (dialog) => void dialog.accept(`Test passkey ${Date.now()}`));
  await page.goto(start);
  await page.getByRole("link", { name: "Sign in" }).click();
  await page.locator("#username").fill("alice");
  await page.locator("#password").fill(password());
  await page.locator("#kc-login").click();
  await touch(page);
  await page.locator("#registerWebAuthn").click();
  await page.getByRole("button", { name: "Create link" }).waitFor({ timeout: 45000 });
  passkeys.push(...(await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials);
  await context.close();
}

await configure({ lifetimeHours: SHORT_HOURS });
const workspace = JSON.parse(cli("workspace", "ls", "--json")).find((entry) => entry.name === "storefront");
cli("run", "--provider", "demo", "--workspace", workspace.workspaceId ?? workspace.id, "--title", "Test run", "--no-wait",
  "Run the full test suite and tell me how each part went.");

const context = await person(DESKTOP);
const paseo = await context.newPage();
await paseo.addLocatorHandler(paseo.getByText("Don't allow"), (button) => button.click());
await paseo.goto(app);
await paseo.getByTestId("welcome-screen").waitFor({ timeout: 30000 });

const tab = await context.newPage();
await tab.goto(start);
const signIn = tab.getByRole("link", { name: "Sign in" });
await frame(tab, { seconds: 1.6, step: 1, caption: "Your host's sign-in page", target: signIn });
await signIn.click();
const passkey = await passkeySignIn(tab);
await frame(tab, { seconds: 1.6, step: 1, caption: "Your provider asks for your passkey", target: passkey });
const create = tab.getByRole("button", { name: "Create link" });
await usePasskey(tab, passkey, create);
await frame(tab, { seconds: 1.3, step: 1, caption: "One link for one device", target: create });
await create.click();
const link = await tab.locator("#link").innerText();
// The same shape as the other frames, large enough for the whole card with its code.
await tab.setViewportSize({ width: 1486, height: 800 });
await frame(tab, { seconds: 2.0, step: 2, caption: "Scan it, or copy it" });
await tab.setViewportSize(DESKTOP);
await neutral(tab);
await tab.locator("main").screenshot({ path: `${shots}/link-card.png` });

await paseo.bringToFront();
await paseo.getByTestId("welcome-paste-pairing-link").click();
await paseo.getByTestId("pair-link-input").fill(SAMPLE_LINK);
await frame(paseo, { seconds: 1.5, step: 2, caption: "Paste it in Paseo", target: paseo.getByTestId("pair-link-submit") });
await paseo.getByTestId("pair-link-input").fill(link);
await paseo.getByTestId("pair-link-submit").click();
await paseo.getByTestId("welcome-screen").waitFor({ state: "detached", timeout: 30000 });
await paseo.getByTestId("pair-link-modal").waitFor({ state: "detached" });
const skip = paseo.getByText("Skip setup");
if (await skip.waitFor({ timeout: 8000 }).then(() => true, () => false)) await skip.click();
await paseo.locator('[data-testid^="sidebar-workspace-row-"]').first().click();
await paseo.getByText("checkout").first().waitFor({ timeout: 30000 });
await paseo.waitForTimeout(1500);
await frame(paseo, { seconds: 2.2, step: 2, caption: "In. Your agent is at work." });
await still(paseo, "app-working.png");

const again = paseo.getByRole("button", { name: "Sign in", exact: true }).first();
await again.waitFor({ timeout: 150000 });
await paseo.waitForTimeout(600);
await frame(paseo, { seconds: 2.8, step: 3, caption: "The sign-in ended: signed out by itself", target: again, badge: "Time-lapse · 7 days by default" });
await still(paseo, "app-expired.png");
// The agent finishes while nobody is signed in.
writeFileSync(`${env("STATE_DIR")}/gate`, "");

const popup = context.waitForEvent("page");
await again.click();
const renew = await popup;
await renew.setViewportSize(DESKTOP);
const key = await passkeySignIn(renew);
await frame(renew, { seconds: 1.2, step: 3, caption: "Your passkey again", target: key });
const confirm = renew.getByRole("button", { name: "Renew sign-in" });
await usePasskey(renew, key, confirm);
await frame(renew, { seconds: 1.6, step: 3, caption: "It names the device before renewing", target: confirm });
await confirm.click();
await renew.getByRole("heading", { name: "Signed in again" }).waitFor();
await renew.close();

await paseo.bringToFront();
const retry = paseo.getByRole("button", { name: "Retry" }).first();
if (await retry.isVisible()) await retry.click();
await again.waitFor({ state: "detached", timeout: 30000 });
await paseo.getByText("All 158 tests passed").first().waitFor({ timeout: 30000 });
await paseo.waitForTimeout(1000);
await frame(paseo, { seconds: 2.8, step: 3, caption: "Back in. The agent never stopped." });
await still(paseo, "app-renewed.png");
writeFileSync(`${frames}/frames.json`, `${JSON.stringify(list, null, 2)}\n`);
await context.close();

// The pictures at phone width: the link page, and the owner's list of devices.
for (const { credentialId } of (await rpc("oidc.devices")).devices) await rpc("oidc.sign-out", { credentialId });
await configure({ lifetimeHours: 168 });

/** Opens the app with an invitation link and waits until it is in. */
async function connect(page, invite) {
  await page.goto(app);
  await page.getByTestId("welcome-paste-pairing-link").click();
  await page.getByTestId("pair-link-input").fill(invite);
  await page.getByTestId("pair-link-submit").click();
  await page.getByTestId("welcome-screen").waitFor({ state: "detached", timeout: 30000 });
  const wizard = page.getByText("Skip setup");
  if (await wizard.waitFor({ timeout: 8000 }).then(() => true, () => false)) await wizard.click();
}

// Two people sign in, each on two browsers.
for (const user of ["alice", "carol", "alice", "carol"]) {
  const own = await profile({ viewport: DESKTOP });
  const page = await own.newPage();
  await connect(page, await obtainLink(page, user));
  await own.close();
}

const small = await profile({ viewport: PHONE, deviceScaleFactor: 2, colorScheme: "light" });
const phone = await small.newPage();
await obtainLink(phone, "carol");
await neutral(phone);
await phone.screenshot({ path: `${shots}/phone-link.png` });
await small.close();

const owner = await profile({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2, colorScheme: "light" });
const page = await owner.newPage();
await connect(page, `tcp://localhost:${env("PROXY_PORT")}?ssl=true&invite=${manualInvite("--account", "Admin Example", "--role", "owner")}`);
const allow = page.getByText("Allow", { exact: true });
if (await allow.waitFor({ timeout: 8000 }).then(() => true, () => false)) await allow.click();
await page.getByTestId("sidebar-plugins").click();
await page.getByTestId("plugin-row-oidc-login").click();
await page.getByTestId("oidc-devices").getByText("Carol Example", { exact: false }).nth(1).waitFor({ timeout: 30000 });
await page.setViewportSize(PHONE);
await page.waitForTimeout(1500);
// Only the list in the picture: hide what is above and below it on the scrolling screen.
await page.getByTestId("oidc-devices").evaluate((card) => {
  let section = card;
  while (!section.textContent.includes("Enrolled devices")) section = section.parentElement;
  for (let node = section; node.parentElement; node = node.parentElement) {
    for (const other of node.parentElement.children) if (other !== node) other.style.display = "none";
    if (/auto|scroll/.test(getComputedStyle(node.parentElement).overflowY)) break;
  }
});
await page.mouse.move(PHONE.width - 5, 5);
await page.waitForTimeout(800);
await page.screenshot({ path: `${shots}/phone-devices.png` });

await browser.close();
console.log(`Stills in ${shots}, ${list.length} frames in ${frames}.`);
