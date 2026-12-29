// The recommended flow end to end in a real browser against the isolated daemon and the
// disposable provider. Screenshots and a log go to STATE_DIR/evidence.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { paseo as cli, pluginLog, stateDir } from "../probes/client.mjs";
import { openBrowser } from "./browser.mjs";
import { signInAtProvider } from "./provider.mjs";
import { password, signInPage } from "./signin.mjs";

const app = "http://127.0.0.1:46741/";
const out = `${stateDir}/evidence`;
mkdirSync(out, { recursive: true });
const steps = [];
const step = (text) => {
  steps.push(`${new Date().toISOString()} ${text}`);
  console.log(text);
};
const since = () => {
  const from = pluginLog().length;
  return () => pluginLog().slice(from);
};
async function until(what, check, ms = 30000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
    const found = await check();
    if (found) return found;
  }
  throw new Error(`Timed out waiting for ${what}`);
}

// One workspace of the owner's, so that the signed-in person has something to look at.
mkdirSync(`${stateDir}/demo-project`, { recursive: true });
cli("workspace", "create", "--isolation", "local", "--path", `${stateDir}/demo-project`);

const { browser, context, blocked } = await openBrowser();
const paseo = await context.newPage();
// The invitation is a bearer secret, so it is painted over even though this one is disposable.
const shot = (page, name) => page.screenshot({ path: `${out}/${name}.png`, mask: [page.locator("#link")] });

try {
  let events = since();
  await paseo.goto(app);
  await paseo.getByTestId("welcome-screen").waitFor({ timeout: 30000 });
  await until("refusal", () => events().find((e) => e.event === "admit.after" && e.outcome === "rejected"));
  await shot(paseo, "1-refused");
  step("1. Refused: the host answers auth_required and the app shows its welcome screen.");

  events = since();
  const tab = await context.newPage();
  await tab.goto(signInPage);
  await tab.getByRole("link", { name: "Sign in with your provider" }).click();
  await tab.locator('input[name="uidField"]').waitFor({ timeout: 45000 });
  await shot(tab, "2-provider");
  await signInAtProvider(tab, { user: "alice", password: password() });
  await tab.getByRole("button", { name: "Create link" }).click();
  const link = await tab.locator("#link").inputValue();
  await shot(tab, "3-link");
  step("2. Signed in at the provider; the sign-in page shows a one-time link.");

  await paseo.bringToFront();
  await paseo.getByTestId("welcome-paste-pairing-link").click();
  await paseo.getByTestId("pair-link-input").fill(link);
  await paseo.getByTestId("pair-link-submit").click();
  await until("admission", () => events().find((e) => e.event === "admit.after" && e.outcome === "admitted" && e.authMethod === "device_key"));
  await paseo.getByTestId("welcome-screen").waitFor({ state: "detached", timeout: 30000 });
  await paseo.getByTestId("pair-link-modal").waitFor({ state: "detached" });
  // A first connection opens the app's setup wizard on top.
  const skip = paseo.getByText("Skip setup");
  if (await skip.waitFor({ timeout: 8000 }).then(() => true, () => false)) await skip.click();
  await paseo.waitForTimeout(1500);
  await shot(paseo, "4-let-in");
  step("3. Let in: the app redeemed the link with a key it generated itself.");

  events = since();
  await paseo.reload();
  await until("reconnect", () => events().find((e) => e.event === "admit.after" && e.outcome === "admitted" && e.authMethod === "device_key"));
  await paseo.waitForTimeout(2000);
  if (await paseo.getByTestId("welcome-screen").count()) throw new Error("reload asked again");
  await shot(paseo, "5-reload");
  step("4. Reloaded: connected again with the device key, nothing was asked.");

  // Stay where a person would be: in a workspace.
  await paseo.locator('[data-testid^="sidebar-workspace-row-"]').first().click();
  await paseo.waitForTimeout(1500);

  events = since();
  await until("expiry", () => events().find((e) => e.event === "admit.denied"), 90000);
  const signIn = paseo.getByRole("button", { name: "Sign in", exact: true }).first();
  await signIn.waitFor({ timeout: 30000 });
  await paseo.waitForTimeout(500);
  await shot(paseo, "6-expired");
  step("5. Expired: the host closed the connection and refuses with a Sign in button.");

  events = since();
  const popup = context.waitForEvent("page");
  await signIn.click();
  const renew = await popup;
  await signInAtProvider(renew, { user: "alice", password: password() });
  await renew.getByRole("button", { name: "Renew sign-in" }).waitFor({ timeout: 30000 });
  await shot(renew, "7-renew");
  await renew.getByRole("button", { name: "Renew sign-in" }).click();
  await renew.getByRole("heading", { name: "Renewed" }).waitFor();
  step("6. Signed in again at the provider (it asked for the password) and confirmed this device.");

  await paseo.bringToFront();
  const retry = paseo.getByRole("button", { name: "Retry" }).first();
  if (await retry.isVisible()) await retry.click();
  await until("admission after renewal", () => events().find((e) => e.event === "admit.after" && e.outcome === "admitted" && e.authMethod === "device_key"));
  await signIn.waitFor({ state: "detached", timeout: 30000 });
  await paseo.waitForTimeout(1500);
  await shot(paseo, "8-let-in-again");
  step("7. Let in again with the same device key; no new link.");

  // One overview image of the whole run.
  const names = ["1-refused", "2-provider", "3-link", "4-let-in", "5-reload", "6-expired", "7-renew", "8-let-in-again"];
  const sheet = await context.newPage();
  await sheet.setViewportSize({ width: 1220, height: 800 });
  await sheet.setContent(
    `<body style="margin:0;background:#444;display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:4px;font:16px sans-serif;color:#fff">` +
      names.map((n) => `<figure style="margin:0"><figcaption>${n}</figcaption><img style="width:100%" src="data:image/png;base64,${readFileSync(`${out}/${n}.png`).toString("base64")}"></figure>`).join(""),
  );
  await sheet.screenshot({ path: `${out}/flow.jpg`, type: "jpeg", quality: 80, fullPage: true });
  if (blocked.length) step(`(The app also probed ${blocked[0]} by itself; the test browser blocks that port.)`);
} catch (error) {
  await shot(paseo, "failure").catch(() => {});
  throw error;
} finally {
  writeFileSync(`${out}/steps.log`, `${steps.join("\n")}\n`);
  // Plugin events only: the plugin never logs codes, tokens, invitations or keys.
  copyFileSync(`${stateDir}/paseo/home/oidc-fixture.log`, `${out}/plugin.log`);
  await browser.close();
}
