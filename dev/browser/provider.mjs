// Signs in at the disposable provider's own login page.
import { readFileSync } from "node:fs";
import { env } from "../client.mjs";

export const providers = {
  async authentik(page, { user, password }) {
    const name = page.locator('input[name="uidField"]');
    await name.waitFor({ timeout: 45000 });
    await page.waitForLoadState("networkidle");
    await name.fill(user);
    await page.getByRole("button", { name: "Log in" }).click();
    const secret = page.locator('ak-stage-password input[name="password"]');
    await secret.waitFor({ timeout: 20000 });
    await secret.fill(password);
    await page.getByRole("button", { name: "Continue" }).click();
  },
  async keycloak(page, { user, password }) {
    const secret = page.locator("#password");
    await secret.waitFor({ timeout: 45000 });
    // Asked again in a running session, Keycloak already knows the name.
    const name = page.locator("#username");
    if (await name.isVisible()) await name.fill(user);
    await secret.fill(password);
    await page.locator("#kc-login").click();
  },
};

export const signInAtProvider = (page, user, provider = env("OIDC_DEV_PROVIDER")) =>
  providers[provider](page, { user, password: password() });

export const password = () =>
  readFileSync(`${env("STATE_DIR")}/provider.env`, "utf8").match(/^FIXTURE_USER_PASSWORD=(.*)$/m)[1];
