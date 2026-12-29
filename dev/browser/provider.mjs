// Signs in on the disposable Authentik's default login flow.
export async function signInAtProvider(page, { user, password }) {
  const name = page.locator('input[name="uidField"]');
  await name.waitFor({ timeout: 45000 });
  await page.waitForLoadState("networkidle");
  await name.fill(user);
  await page.getByRole("button", { name: "Log in" }).click();
  const secret = page.locator('ak-stage-password input[name="password"]');
  await secret.waitFor({ timeout: 20000 });
  await secret.fill(password);
  await page.getByRole("button", { name: "Continue" }).click();
}
