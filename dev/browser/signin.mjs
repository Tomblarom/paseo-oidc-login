// The sign-in pages as a person uses them.
import { env } from "../client.mjs";
import { signInAtProvider } from "./provider.mjs";

export const signInPage = () => `${env("PUBLIC_URL")}/`;

/** From the sign-in page to the page after the provider, not yet confirmed. */
export async function signIn(page, user, start = signInPage()) {
  await page.goto(start);
  // A renewal address goes to the provider at once; the start page has a button.
  if (start === signInPage()) await page.getByRole("link", { name: "Sign in" }).click();
  await signInAtProvider(page, user);
  await page.waitForURL((url) => url.pathname.endsWith("/callback"), { timeout: 45000 });
  await page.locator("h1").waitFor();
}

/** Signs in, confirms and returns the one-time link. */
export async function obtainLink(page, user = "alice") {
  await signIn(page, user);
  await page.getByRole("button", { name: "Create link" }).click();
  return page.locator("#link").innerText();
}
