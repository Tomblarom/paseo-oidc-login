// Two questions about the stock web app: does a new invitation repair a saved, refused host, and
// what does a person with a saved password see when the plugin refuses. Run after `dev/demo --keep`.
import { mkdirSync, readFileSync } from "node:fs";
import { paseo as cli, pluginLog, stateDir } from "../probes/client.mjs";
import { configure, setPassword } from "../probes/matrix.mjs";
import { openBrowser } from "./browser.mjs";
import { obtainLink } from "./signin.mjs";

const app = "http://127.0.0.1:46741/";
const out = `${stateDir}/evidence`;
mkdirSync(out, { recursive: true });
mkdirSync(`${stateDir}/demo-project`, { recursive: true });
if (!cli("workspace", "ls").includes("demo-project"))
  cli("workspace", "create", "--isolation", "local", "--path", `${stateDir}/demo-project`);

/** Saved hosts as the app stores them; only shape, no secrets. */
const savedHosts = (page) =>
  page.evaluate(() => {
    for (const value of Object.values({ ...localStorage })) {
      try {
        const list = JSON.parse(value);
        if (Array.isArray(list) && list[0]?.serverId && list[0]?.connections)
          return list.map((h) => ({ serverId: h.serverId, connections: h.connections.map((c) => c.type), hasPassword: Boolean(h.password) }));
      } catch {}
    }
    return [];
  });
const workspace = (page) => page.locator('[data-testid^="sidebar-workspace-row-"]').first().click();
const skipWizard = async (page) => {
  const skip = page.getByText("Skip setup");
  if (await skip.waitFor({ timeout: 8000 }).then(() => true, () => false)) await skip.click();
};
const sheetText = async (page) => {
  await page.getByTestId("host-refusal-sheet-title").waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  const title = await page.getByTestId("host-refusal-sheet-title").innerText();
  const buttons = [];
  for (const name of ["Sign in", "Retry", "Pair with link", "Paste invite link", "Enter password", "Connect", "Remove host"])
    if (await page.getByRole("button", { name, exact: true }).first().isVisible()) buttons.push(name);
  return { title, buttons };
};
const results = {};

// 1. Repair.
await configure({ hook: "enforce", authenticator: "off", ttlSeconds: 600 });
setPassword(null);
cli("access", "enable");
{
  const { browser, context } = await openBrowser();
  const page = await context.newPage();
  const tab = await context.newPage();
  await page.goto(app);
  await page.getByTestId("welcome-paste-pairing-link").click();
  await page.getByTestId("pair-link-input").fill(await obtainLink(tab));
  await page.getByTestId("pair-link-submit").click();
  await skipWizard(page);
  results["saved after first redeem"] = await savedHosts(page);
  await workspace(page);
  const credential = [...pluginLog()].reverse().find((e) => e.event === "admit.before" && e.managed).credentialId;
  cli("access", "revoke", credential);
  results["sheet after the owner removed the device"] = await sheetText(page);
  await page.screenshot({ path: `${out}/repair-1-refused.png` });
  const second = await context.newPage();
  // The provider session is still there, so this may pass without a password prompt.
  const link = await obtainLink(second);
  await page.bringToFront();
  await page.getByRole("button", { name: /^(Pair with link|Paste invite link)$/ }).first().click();
  await page.getByTestId("pair-link-input").fill(link);
  await page.getByTestId("pair-link-submit").click();
  await page.getByTestId("pair-link-modal").waitFor({ state: "detached", timeout: 30000 });
  await page.waitForTimeout(3000);
  results["saved after redeeming on the refused host"] = await savedHosts(page);
  await page.screenshot({ path: `${out}/repair-2-repaired.png` });
  await browser.close();
}

// 2. Saved password, then the plugin refuses.
setPassword("fixture-password");
{
  const { browser, context } = await openBrowser();
  const page = await context.newPage();
  await page.goto(app);
  await page.getByTestId("welcome-direct-connection").click();
  const fields = await page.locator("input").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")));
  results["direct form fields"] = fields;
  await page.getByTestId("direct-host-input").fill("127.0.0.1");
  await page.getByTestId("direct-port-input").fill("46741");
  await page.getByTestId("direct-password-input").fill("fixture-password");
  await page.getByTestId("direct-host-submit").click();
  await skipWizard(page);
  results["saved with password"] = await savedHosts(page);
  await configure({ authenticator: "reject" });
  await page.reload();
  await page.waitForTimeout(3000);
  await workspace(page).catch(() => {});
  await page.waitForTimeout(2000);
  results["authenticator refuses, saved password still right"] = (await page.getByTestId("host-refusal-sheet-title").count()) ? await sheetText(page) : "no refusal: connected";
  setPassword("another-password");
  await page.reload();
  await page.waitForTimeout(3000);
  await workspace(page).catch(() => {});
  results["authenticator refuses, saved password outdated"] = await sheetText(page);
  await page.screenshot({ path: `${out}/password-refused.png` });
  await configure({ authenticator: "off" });
  await page.reload();
  await page.waitForTimeout(3000);
  await workspace(page).catch(() => {});
  results["same without the authenticator"] = await sheetText(page);
  await browser.close();
}

// 3. A refusing authenticator while adding a host: is there a button at all?
await configure({ authenticator: "reject" });
{
  const { browser, context } = await openBrowser();
  const page = await context.newPage();
  await page.goto(app);
  await page.getByTestId("welcome-direct-connection").click();
  await page.getByTestId("direct-host-input").fill("127.0.0.1");
  await page.getByTestId("direct-port-input").fill("46741");
  await page.getByTestId("direct-host-submit").click();
  await page.getByTestId("direct-host-refusal").waitFor({ timeout: 20000 });
  results["add host while the authenticator refuses"] = {
    text: await page.getByTestId("direct-host-refusal").innerText(),
    signInButton: await page.getByRole("button", { name: "Sign in", exact: true }).count(),
  };
  await page.screenshot({ path: `${out}/add-host-refused.png` });
  await browser.close();
}
await configure({ authenticator: "off" });
setPassword(null);

// One overview image of the states above.
{
  const { browser, context } = await openBrowser();
  const sheet = await context.newPage();
  await sheet.setViewportSize({ width: 1220, height: 800 });
  const names = ["repair-1-refused", "repair-2-repaired", "password-refused", "add-host-refused"];
  await sheet.setContent(
    `<body style="margin:0;background:#444;display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:4px;font:16px sans-serif;color:#fff">` +
      names.map((n) => `<figure style="margin:0"><figcaption>${n}</figcaption><img style="width:100%" src="data:image/png;base64,${readFileSync(`${out}/${n}.png`).toString("base64")}"></figure>`).join(""),
  );
  await sheet.screenshot({ path: `${out}/app-states.jpg`, type: "jpeg", quality: 80, fullPage: true });
  await browser.close();
}
console.log(JSON.stringify(results, null, 1));
