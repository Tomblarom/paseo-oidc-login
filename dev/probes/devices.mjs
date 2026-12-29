// Several devices enrolling at once, and the limit on requests. Needs a daemon set up by dev/init.
import { request as httpsRequest } from "node:https";
import { openBrowser } from "../browser/browser.mjs";
import { obtainLink } from "../browser/signin.mjs";
import { configure, env, rpc } from "../client.mjs";
import { expectations, hello, inviteOf, newDevice, short, sleep } from "./client.mjs";

const { expect, report } = expectations();
await configure({ lifetimeHours: 0.01 });
const { browser, profile } = await openBrowser();
const link = async (user) => {
  const context = await profile();
  const token = inviteOf(await obtainLink(await context.newPage(), user));
  await context.close();
  return token;
};
const named = (label) => ({ ...newDevice(), label });
const byLabel = async () => Object.fromEntries((await rpc("oidc.devices")).devices.map((d) => [d.deviceLabel, d]));

// Two people, redeeming at the same moment.
const [forAlice, forCarol] = [await link("alice"), await link("carol")];
const [alices, carols] = [named("alices-laptop"), named("carols-laptop")];
const together = await Promise.all([hello({ device: carols, invite: forCarol }), hello({ device: alices, invite: forAlice })]);
expect("two people at once, both in", together.map(short).join(", "), "in, in");
let listed = await byLabel();
expect("alice's device belongs to alice", listed["alices-laptop"].accountLabel, /Alice/);
expect("carol's device belongs to carol", listed["carols-laptop"].accountLabel, /Carol/);
expect("each has a sign-in of its own", Boolean(listed["alices-laptop"].expiresAt && listed["carols-laptop"].expiresAt && listed["alices-laptop"].expiresAt !== listed["carols-laptop"].expiresAt), true);

// One person, two links: only the newer one works.
const older = await link("alice");
const newer = await link("alice");
expect("older link after a newer one", short(await hello({ invite: older })), /refused/);
const phone = named("alices-phone");
expect("newer link", short(await hello({ device: phone, invite: newer })), "in");

// An expired device retries while a new one is about to redeem: it must not take that sign-in.
await sleep(38000);
expect("laptop has expired", short(await hello({ device: alices })), "refused: signin_expired");
const forTablet = await link("alice");
expect("expired laptop retries meanwhile", short(await hello({ device: alices })), "refused: signin_expired");
const tablet = named("alices-tablet");
expect("tablet redeems", short(await hello({ device: tablet, invite: forTablet })), "in");
expect("laptop is still refused", short(await hello({ device: alices })), "refused: signin_expired");
listed = await byLabel();
expect("only the tablet has the new sign-in", Date.parse(listed["alices-tablet"].expiresAt) > Date.now() && Date.parse(listed["alices-laptop"].expiresAt) < Date.now(), true);

// Rate limit, with no proxy trusted: forwarding headers must not give a caller new allowances.
await configure({ trustedProxies: [] });
const health = (address) =>
  new Promise((done, failed) => {
    httpsRequest(`${env("PUBLIC_URL")}/health`, { headers: { "x-forwarded-for": address }, agent: false }, (response) => {
      response.resume();
      done({ status: response.statusCode, retry: response.headers["retry-after"] });
    }).on("error", failed).end();
  });
let limited;
let sent = 0;
for (; sent < 100 && !limited; sent++) {
  const answer = await health(`198.51.100.${sent}`);
  if (answer.status === 429) limited = answer;
}
expect("forged addresses are limited as one caller", Boolean(limited) && sent <= 41, true);
expect("the answer says when to come back", Number(limited?.retry) > 0, true);
expect("a signed-in device is not affected", short(await hello({ device: tablet })), /in|signin_expired/);
await configure({});
await browser.close();
report();
