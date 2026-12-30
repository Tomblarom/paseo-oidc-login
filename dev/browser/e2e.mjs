// The whole flow in a real browser, against the isolated daemon behind the TLS proxy. Screenshots
// and a log go to STATE_DIR/evidence.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { asOwner, env, paseo as cli, rpc } from "../client.mjs";
import { openBrowser } from "./browser.mjs";
import { signInAtProvider } from "./provider.mjs";
import { signIn, signInPage } from "./signin.mjs";

const provider = env("OIDC_DEV_PROVIDER");
const app = `https://localhost:${env("PROXY_PORT")}/`;
const out = `${env("STATE_DIR")}/evidence/${provider}`;
mkdirSync(out, { recursive: true });
const steps = [];
const step = (text) => {
  steps.push(`${new Date().toISOString()} ${text}`);
  console.log(text);
};
const check = (condition, what) => {
  if (!condition) throw new Error(`Expected: ${what}`);
};
const devices = () => rpc("oidc.devices").then((result) => result.devices);

// One workspace of the owner's, so that the signed-in person has something to look at.
mkdirSync(`${env("STATE_DIR")}/demo-project`, { recursive: true });
cli("workspace", "create", "--isolation", "local", "--path", `${env("STATE_DIR")}/demo-project`);

const { browser, context, blocked } = await openBrowser();
let paseo = await context.newPage();
// The invitation is a bearer secret, so it is painted over even though this one is disposable.
const shot = (page, name) =>
  page.screenshot({ path: `${out}/${name}.png`, mask: [page.locator("#link"), page.locator("#qr")] });

try {
  for (const address of [env("PUBLIC_URL"), signInPage()]) {
    const response = await fetch(address, { redirect: "manual" });
    check(response.status === 200 && (await response.text()).includes("<h1>Sign in to Paseo</h1>"),
      "the proxy serves the sign-in page with or without the trailing slash");
  }
  for (const [oldPath, target] of [
    ["signin", "/login/"],
    ["signin/", "/login/"],
    ["signin/renew?t=example&source=old%2Fbookmark", "/login/renew?t=example&source=old%2Fbookmark"],
  ]) {
    const response = await fetch(app + oldPath, { redirect: "manual" });
    check(response.status === 302 && response.headers.get("location") === target,
      "the old sign-in path redirects to the same host and keeps the subpath and query");
    await response.body?.cancel();
  }
  step("The proxy serves /login with and without a slash and redirects the old prefix.");
  await paseo.goto(app);
  await paseo.getByTestId("welcome-screen").waitFor({ timeout: 30000 });
  await shot(paseo, "1-refused");
  step("1. A browser without a sign-in gets the app's welcome screen.");

  const tab = await context.newPage();
  await tab.goto(signInPage());
  await shot(tab, "2-sign-in-page");
  await signIn(tab, "alice");
  await shot(tab, "3-add-device");
  check((await devices()).length === 0, "no device before confirming");
  await tab.getByRole("button", { name: "Create link" }).click();
  const link = await tab.locator("#link").innerText();
  await shot(tab, "4-link");
  step("2. Signed in at the provider and confirmed; the page shows a one-time link and QR code.");

  // The page's main button: it copies the link and opens the web app in a new tab.
  await paseo.close();
  const opened = context.waitForEvent("page");
  await tab.getByRole("link", { name: "Copy link and open Paseo" }).click();
  paseo = await opened;
  check(await paseo.evaluate(() => window.opener === null), "the new tab cannot reach the sign-in page");
  await tab.locator("#status", { hasText: "Copied" }).waitFor();
  await paseo.getByTestId("welcome-paste-pairing-link").click();
  // Allowed only now, so that the copying itself had no more than the press of the button.
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(app).origin });
  check((await paseo.evaluate(() => navigator.clipboard.readText())) === link, "the link is on the clipboard");
  await paseo.getByTestId("pair-link-input").click();
  await paseo.keyboard.press("Control+V");
  await paseo.getByTestId("pair-link-submit").click();
  await paseo.getByTestId("welcome-screen").waitFor({ state: "detached", timeout: 30000 });
  await paseo.getByTestId("pair-link-modal").waitFor({ state: "detached" });
  // A first connection opens the app's setup wizard on top.
  const skip = paseo.getByText("Skip setup");
  if (await skip.waitFor({ timeout: 8000 }).then(() => true, () => false)) await skip.click();
  await paseo.waitForTimeout(1500);
  await shot(paseo, "5-let-in");
  const [device] = await devices();
  check(device?.expiresAt, "the new device has a sign-in with an end");
  step("3. The app redeemed the link with a key of its own and is in.");

  // The app asks each person once whether the plugin's client code may run. Signing in does not
  // depend on the answer; only the owner's settings screen does.
  const decline = paseo.getByText("Don't allow");
  await paseo.addLocatorHandler(decline, () => decline.click());

  await paseo.reload();
  await paseo.locator('[data-testid^="sidebar-workspace-row-"]').first().waitFor({ timeout: 30000 });
  check((await paseo.getByTestId("welcome-screen").count()) === 0, "no new sign-in after a reload");
  step("4. A reload connects again without asking.");
  await paseo.locator('[data-testid^="sidebar-workspace-row-"]').first().click();

  const signInButton = paseo.getByRole("button", { name: "Sign in", exact: true }).first();
  await signInButton.waitFor({ timeout: 120000 });
  check(Date.now() >= Date.parse(device.expiresAt), "refused only after the end of the sign-in");
  await paseo.waitForTimeout(500);
  await shot(paseo, "6-expired");
  step("5. The sign-in ended: the host closed the connection and offers a Sign in button.");

  const popup = context.waitForEvent("page");
  const renewalRequest = context.waitForEvent("request", (request) =>
    request.url().startsWith(`${env("PUBLIC_URL")}/renew?`),
  );
  await signInButton.click();
  const renew = await popup;
  const legacy = new URL((await renewalRequest).url());
  legacy.pathname = "/signin/renew";
  // A bookmark from before the move works with the same ticket.
  const moved = await renew.goto(legacy.href).catch(() => null);
  check(moved?.ok(), "the old renewal address reached the provider");
  // The provider's session still runs, and it asks again all the same.
  await signInAtProvider(renew, "alice");
  await renew.getByRole("button", { name: "Renew sign-in" }).waitFor({ timeout: 45000 });
  await shot(renew, "7-renew");
  await renew.getByRole("button", { name: "Renew sign-in" }).click();
  await renew.getByRole("heading", { name: "Signed in again" }).waitFor();
  step("6. The provider asked for the password again; the page named the device and renewed it.");

  await paseo.bringToFront();
  const retry = paseo.getByRole("button", { name: "Retry" }).first();
  if (await retry.isVisible()) await retry.click();
  await signInButton.waitFor({ state: "detached", timeout: 30000 });
  await paseo.waitForTimeout(1500);
  await shot(paseo, "8-let-in-again");
  const after = await devices();
  check(after.length === 1 && after[0].credentialId === device.credentialId, "still the same device");
  check(Date.parse(after[0].expiresAt) > Date.parse(device.expiresAt), "a later end");
  step("7. In again with the same device key; no new link.");

  await asOwner((client) => client.invokePluginRpc("oidc-login", "oidc.sign-out", { credentialId: device.credentialId }));
  await paseo.getByText("Invite required").waitFor({ timeout: 30000 });
  check((await devices()).length === 0, "the device is gone");
  await shot(paseo, "9-signed-out");
  step("8. Signed out from the settings: the app says an invite is required.");

  // One overview image of the whole run.
  const names = ["1-refused", "2-sign-in-page", "3-add-device", "4-link", "5-let-in", "6-expired", "7-renew", "8-let-in-again", "9-signed-out"];
  const sheet = await context.newPage();
  await sheet.setViewportSize({ width: 1220, height: 800 });
  await sheet.setContent(
    `<body style="margin:0;background:#444;display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:4px;font:16px sans-serif;color:#fff">` +
      names.map((n) => `<figure style="margin:0"><figcaption>${n}</figcaption><img style="width:100%" src="data:image/png;base64,${readFileSync(`${out}/${n}.png`).toString("base64")}"></figure>`).join(""),
  );
  await sheet.screenshot({ path: `${out}/flow.jpg`, type: "jpeg", quality: 80, fullPage: true });
  if (blocked.length) step(`(The app also tried ${blocked[0]} by itself; the test browser blocks that port.)`);
} catch (error) {
  await shot(paseo, "failure").catch(() => {});
  for (const [index, page] of context.pages().entries()) await shot(page, `failure-${index}`).catch(() => {});
  throw error;
} finally {
  writeFileSync(`${out}/steps.log`, `${steps.join("\n")}\n`);
  await browser.close();
}
