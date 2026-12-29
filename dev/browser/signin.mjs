// Signs in on the sign-in page and returns the one-time invitation link it shows.
import { readFileSync } from "node:fs";
import { stateDir } from "../probes/client.mjs";
import { signInAtProvider } from "./provider.mjs";

export const signInPage = "http://127.0.0.1:46743/";
export const password = () =>
  readFileSync(`${stateDir}/provider.env`, "utf8").match(/^FIXTURE_USER_PASSWORD=(.*)$/m)[1];

export async function obtainLink(page, user = "alice") {
  await page.goto(signInPage);
  await page.getByRole("link", { name: "Sign in with your provider" }).click();
  await signInAtProvider(page, { user, password: password() });
  await page.getByRole("button", { name: "Create link" }).click();
  return page.locator("#link").inputValue();
}
