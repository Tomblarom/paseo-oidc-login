import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { runInNewContext } from "node:vm";
import { checkClient, discover } from "../server/oidc";
import type { RateLimits } from "../server/ratelimit";
import { status } from "../server/status";
import { createWebHandler } from "../server/web";
import { startMockProvider } from "../dev/mock-provider.mjs";
import { fixture } from "./helpers";

const CLIENT = { clientId: "client", clientSecret: "s3cret-for-tests" };

interface Answer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function call(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<Answer>((resolve, reject) => {
    const request = httpRequest(url, { method: init.method ?? "GET", headers: init.headers, agent: false }, (response) => {
      let body = "";
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () => resolve({ status: response.statusCode!, headers: response.headers, body }));
    });
    request.on("error", reject);
    request.end(init.body);
  });
}

/** Only what a browser does with these pages: keeps cookies and posts the one form. */
function browser(headers: Record<string, string> = {}) {
  const jar = new Map<string, string>();
  async function send(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const answer = await call(url, {
      ...init,
      headers: { ...headers, ...(cookie ? { cookie } : {}), ...init.headers },
    });
    for (const line of [answer.headers["set-cookie"] ?? []].flat()) {
      const [pair] = line.split(";");
      const at = pair!.indexOf("=");
      const value = pair!.slice(at + 1);
      if (value) jar.set(pair!.slice(0, at), value);
      else jar.delete(pair!.slice(0, at));
    }
    return answer;
  }
  return { jar, send };
}

type SetupOptions = {
  prefix?: string;
  limits?: RateLimits;
  forwardedByUntrusted?: (address: string) => void;
  provider?: () => null;
};

async function setup({ prefix = "/signin", ...options }: SetupOptions = {}) {
  const f = fixture(Date.now());
  const mock = await startMockProvider({ ...CLIENT, slowMs: 3000 });
  const server: Server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${prefix}`;
  Object.assign(f.settings.value, { publicUrl: base, issuer: mock.issuer, clientId: CLIENT.clientId });
  server.on(
    "request",
    createWebHandler({
      config: () => f.settings.value,
      ready: () => f.host.isProtected(),
      provider: () => ({ ...f.settings.value, clientSecret: CLIENT.clientSecret }),
      service: f.service,
      state: f.state,
      log: f.log,
      now: f.now,
      providerTimeoutSeconds: 1,
      ...options,
    }),
  );
  after(async () => {
    server.closeAllConnections();
    server.close();
    await mock.close();
  });

  /** From a starting page to the address the provider sends the browser back to. */
  async function toCallback(user: ReturnType<typeof browser>, start = `${base}/login`) {
    const begun = await user.send(start);
    assert.equal(begun.status, 303, begun.body);
    const back = await call(begun.headers.location as string);
    return back.headers.location as string;
  }

  async function signIn(user = browser(), start?: string) {
    const page = await user.send(await toCallback(user, start));
    const token = /name="token" value="([^"]+)"/.exec(page.body)?.[1];
    return { user, page, token };
  }

  const confirm = (user: ReturnType<typeof browser>, token: string, headers: Record<string, string> = {}) =>
    user.send(`${base}/confirm`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: new URL(base).origin,
        "sec-fetch-site": "same-origin",
        ...headers,
      },
      body: `token=${encodeURIComponent(token)}`,
    });

  /** Signs in, confirms and lets `key` redeem the link. */
  async function enroll(key: string) {
    const { user, token } = await signIn();
    const page = await confirm(user, token!);
    const invite = /invite=([A-Za-z0-9_-]+)/.exec(page.body)![1]!;
    const device = f.fake.redeem(invite, key)!;
    f.service.gate.redeemed(device.invitationId);
    assert.equal((await f.service.gate.admit(device)).allow, true);
    return device;
  }

  const nothingHappened = () => {
    assert.equal(f.fake.accountsById.size, 0);
    assert.equal(f.fake.invitations.size, 0);
  };

  return { ...f, mock, base, toCallback, signIn, confirm, enroll, nothingHappened };
}

test("sign in, confirm, get a link once, redeem it", async () => {
  const f = await setup();
  const landing = await browser().send(`${f.base}/`);
  assert.equal(landing.status, 200);
  assert.match(String(landing.headers["content-security-policy"]), /default-src 'none'/);
  assert.equal(landing.headers["cache-control"], "no-store");
  const { user, page, token } = await f.signIn();
  assert.equal(page.status, 200);
  assert.match(page.body, /Alice Example/);
  assert.ok(!page.body.includes("<script"));
  f.nothingHappened();
  const link = await f.confirm(user, token!);
  assert.equal(link.status, 200, link.body);
  assert.match(link.body, /tcp:\/\/127\.0\.0\.1:2\?invite=token-/);
  assert.match(link.body, /<svg/);
  assert.equal(f.fake.invitations.size, 1);
  const again = await f.confirm(user, token!);
  assert.equal(again.status, 400);
  assert.equal(f.fake.invitations.size, 1);
  assert.ok(!f.logs.join("\n").includes("token-"));
});

test("the /login address works with and without a trailing slash", async () => {
  const f = await setup({ prefix: "/login" });
  f.settings.value.publicUrl = `${f.base}/`;
  const visitor = browser();
  for (const address of [f.base, `${f.base}/`]) {
    const landing = await visitor.send(address);
    assert.equal(landing.status, 200);
    assert.ok(landing.body.includes(`href="${f.base}/login"`));
  }
  const callback = await f.toCallback(visitor);
  assert.equal(new URL(callback).pathname, "/login/callback");
  const page = await visitor.send(callback);
  assert.equal(page.status, 200);
  assert.ok(page.body.includes('action="/login/confirm"'));
  const token = /name="token" value="([^"]+)"/.exec(page.body)![1]!;
  assert.equal((await f.confirm(visitor, token)).status, 200);
  assert.equal((await f.confirm(visitor, token)).status, 400);

  const device = await f.enroll("laptop");
  f.clock.time += 2 * 60 * 60_000;
  f.settings.value.requireFreshLogin = false;
  const refused = await f.service.gate.admit(device);
  assert.equal(refused.allow, false);
  const renewal = refused.allow ? "" : refused.action!.url;
  assert.equal(new URL(renewal).pathname, "/login/renew");
  const again = await f.signIn(browser(), renewal);
  assert.equal(again.page.status, 200);
  assert.ok(again.page.body.includes("laptop (cli)"));
  assert.equal((await f.confirm(again.user, again.token!)).status, 200);
  assert.equal((await f.service.gate.admit(device)).allow, true);
});

test("an unfinished setup offers no sign-in and tells a visitor nothing about it", async () => {
  const open = await setup();
  open.fake.protected = false;
  const unset = await setup({ provider: () => null });
  const unaddressed = await setup();
  const where = `${unaddressed.base}/`;
  unaddressed.settings.value.publicUrl = "";
  for (const [url, f] of [
    [`${open.base}/`, open],
    [`${unset.base}/`, unset],
    [where, unaddressed],
  ] as const) {
    const page = await browser().send(url);
    assert.equal(page.status, 503, url);
    assert.match(page.body, /<h1>Sign-in is not available yet<\/h1>/);
    assert.ok(!page.body.includes('class="button"'), "nothing to press");
    // One page for every reason: no setting, command, address of the provider or plugin name.
    const text = page.body.replace(/<style>.*<\/style>/s, "");
    assert.doesNotMatch(text, /OIDC|access|secret|issuer|client|provider/i, url);
    assert.ok(!text.includes(f.mock.issuer), url);
  }
});

test("left to automatic, the pages follow the browser", async () => {
  const f = await setup();
  const prefers = async (header: string) =>
    (await browser({ "accept-language": header }).send(`${f.base}/`)).body;
  assert.equal(f.settings.value.appLanguage, "auto");
  assert.match(await prefers("de-DE,de;q=0.9"), /<title>Bei Paseo anmelden<\/title>/);
  assert.match(await prefers("en-US,en;q=0.9"), /<title>Sign in to Paseo<\/title>/);
});

test("a language the owner chose wins over the browser's", async () => {
  const f = await setup();
  f.settings.value.appLanguage = "en";
  const deutsch = { "accept-language": "de-DE,de;q=0.9" };
  assert.match((await browser(deutsch).send(`${f.base}/`)).body, /<title>Sign in to Paseo<\/title>/);
  f.settings.value.appLanguage = "de";
  const german = { "accept-language": "en-US,en;q=0.9" };
  for (const [path, title] of [
    ["/", "Bei Paseo anmelden"],
    ["/nowhere", "Seite nicht gefunden"],
  ]) {
    const page = await browser(german).send(`${f.base}${path}`);
    assert.match(page.body, /<html lang="de">/);
    assert.ok(page.body.includes(`<title>${title}</title>`), page.body);
    assert.ok(page.body.includes(`<h1>${title}</h1>`));
  }
  const { page } = await f.signIn(browser(german));
  assert.match(page.body, /<title>Gerät hinzufügen<\/title>/);
  f.fake.protected = false;
  assert.match((await browser(german).send(`${f.base}/`)).body, /<h1>Anmelden ist noch nicht möglich<\/h1>/);
});

test("a page loads nothing and its policy allows only its own style", async () => {
  const f = await setup();
  const page = await browser().send(`${f.base}/`);
  const style = /<style>(.*)<\/style>/s.exec(page.body)![1]!;
  const hash = createHash("sha256").update(style).digest("base64");
  assert.equal(
    page.headers["content-security-policy"],
    `default-src 'none'; style-src 'sha256-${hash}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
  );
  assert.doesNotMatch(page.body, /<script|<link |<img|\ssrc=| style=|url\(|@import/);
});

/** Whatever answers at the daemon address: by default the start page of Paseo's web app. */
async function daemonPage(body = "<!doctype html><title>Paseo</title>", status = 200) {
  const server = createServer((_, response) => {
    response.writeHead(status, { "content-type": "text/html; charset=utf-8" });
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** The page with the one-time link, in the given language. */
async function linkPage(daemonAddress?: string, language = "en") {
  const f = await setup();
  if (daemonAddress) f.settings.value.daemonAddress = daemonAddress;
  const user = browser({ "accept-language": language });
  const { token } = await f.signIn(user);
  const page = await f.confirm(user, token!);
  assert.equal(page.status, 200, page.body);
  const link = /<code class="link" id="link">([^<]*)<\/code>/.exec(page.body)![1]!.replaceAll("&amp;", "&");
  return { ...f, user, page, link };
}

const scriptOf = (body: string) => /<script>(.*)<\/script>/s.exec(body)?.[1];

test("only the page with the link has a script, and its policy allows that one alone", async () => {
  const f = await linkPage();
  const script = scriptOf(f.page.body)!;
  const style = /<style>(.*)<\/style>/s.exec(f.page.body)![1]!;
  const hash = (content: string) => `'sha256-${createHash("sha256").update(content).digest("base64")}'`;
  assert.equal(
    f.page.headers["content-security-policy"],
    `default-src 'none'; style-src ${hash(style)}; script-src ${hash(script)}; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
  );
  assert.equal(f.page.body.match(/<script/g)!.length, 1);
  assert.doesNotMatch(f.page.body, /<link |<img|\ssrc=| style=|url\(|@import|\son[a-z]+=/);
  // Nothing is stored or sent anywhere, and the link is not part of the script.
  assert.doesNotMatch(script, /tcp:|invite|storage|cookie|fetch|XMLHttpRequest|sendBeacon|location|title/i);
  assert.doesNotMatch(/<title>(.*)<\/title>/.exec(f.page.body)![1]!, /tcp:/);
  for (const page of [
    await f.user.send(`${f.base}/`),
    (await f.signIn()).page,
    await f.user.send(`${f.base}/nothing`),
  ]) {
    assert.doesNotMatch(page.body, /<script/);
    assert.doesNotMatch(String(page.headers["content-security-policy"]), /script-src/);
  }
});

for (const [language, expected] of [
  ["en", ["Copy the link.", "Open Paseo.", "Paste invite link", "Copy link and open Paseo", ">Copy link<", 'data-copied="Copied"']],
  ["de", ["Kopiere den Link.", "Öffne Paseo.", "Paste invite link", "Link kopieren und Paseo öffnen", ">Link kopieren<", 'data-copied="Kopiert"']],
] as const) {
  test(`the page with the link says in ${language} what to do with it`, async () => {
    const { page } = await linkPage(await daemonPage(), language);
    for (const text of expected) assert.ok(page.body.includes(text), text);
    assert.equal(page.body.match(/<li>/g)!.length, 3);
    // The code is no help on the phone that shows it, so it comes after the buttons.
    assert.ok(page.body.indexOf('class="actions"') < page.body.indexOf('class="qr"'));
  });
}

test("as sent, without any script, the page offers the link and a plain way to Paseo", async () => {
  const daemonAddress = await daemonPage();
  const { page, link } = await linkPage(daemonAddress);
  assert.match(link, /^tcp:\/\//);
  const open = /<a class="button" id="open"[^>]*>([^<]*)<\/a>/.exec(page.body)!;
  assert.ok(open[0].includes(`href="http://${daemonAddress}/" target="_blank" rel="noopener"`), open[0]);
  assert.equal(open[1], "Open Paseo");
  assert.match(page.body, /<button class="secondary" id="copy" type="button" hidden>/);
});

test("no button leads to a host that serves no web app", async () => {
  for (const daemonAddress of [
    undefined,
    "999.999.999.999:443",
    await daemonPage("<title>Another page</title>"),
    await daemonPage("<title>Paseo</title>", 404),
  ]) {
    const { page } = await linkPage(daemonAddress);
    assert.doesNotMatch(page.body, /id="open"/);
    assert.match(page.body, /id="copy"/);
  }
});

/** Runs the page's script against just enough of a document. */
async function runCopyScript(script: string, clipboard: { writeText(text: string): Promise<void> } | undefined) {
  const element = (textContent: string, data: Record<string, string> = {}) => {
    const clicks: (() => void)[] = [];
    return {
      textContent,
      dataset: data,
      hidden: true,
      addEventListener: (_: string, listener: () => void) => clicks.push(listener),
      click: async () => {
        for (const listener of clicks) listener();
        await new Promise((resolve) => setImmediate(resolve));
      },
    };
  };
  const elements = {
    link: element("tcp://example"),
    open: element("Open Paseo", { copy: "Copy link and open Paseo" }),
    copy: element("Copy link"),
    status: element("", { copied: "Copied", failed: "Copying did not work." }),
  };
  runInNewContext(script, {
    navigator: { clipboard },
    document: { getElementById: (id: keyof typeof elements) => elements[id] },
  });
  return elements;
}

test("the buttons copy the link, say when they could not, and stay away without a clipboard", async () => {
  const script = scriptOf((await linkPage()).page.body)!;

  const without = await runCopyScript(script, undefined);
  assert.equal(without.copy.hidden, true);
  assert.equal(without.open.textContent, "Open Paseo");

  const copied: string[] = [];
  const working = await runCopyScript(script, { writeText: async (text) => void copied.push(text) });
  assert.equal(working.copy.hidden, false);
  assert.equal(working.open.textContent, "Copy link and open Paseo");
  await working.copy.click();
  await working.open.click();
  assert.deepEqual(copied, ["tcp://example", "tcp://example"]);
  assert.equal(working.status.textContent, "Copied");

  const failing = await runCopyScript(script, { writeText: () => Promise.reject(new Error("denied")) });
  await failing.copy.click();
  assert.equal(failing.status.textContent, "Copying did not work.");
});

// Each with the reason it has to be refused for, so none passes by failing for another one.
for (const [mode, status, reason] of [
  ["wrong_issuer", 400, /claim iss/],
  ["wrong_audience", 400, /claim aud/],
  ["wrong_nonce", 400, /claim nonce/],
  ["alg_none", 400, /OAUTH_INVALID_RESPONSE/],
  ["alg_hmac", 400, /OAUTH_INVALID_RESPONSE/],
  ["bad_signature", 400, /OAUTH_INVALID_RESPONSE/],
  ["expired", 400, /OAUTH_JWT_TIMESTAMP_CHECK_FAILED claim exp/],
  ["no_auth_time", 400, /no auth_time claim/],
  ["old_auth_time", 400, /auth_time is older/],
  ["slow", 502, /OAUTH_TIMEOUT/],
  ["server_error", 502, /unreachable/],
  ["userinfo_other_subject", 400, /OAUTH_JSON_ATTRIBUTE_COMPARISON_FAILED/],
] as const) {
  test(`a provider answering with ${mode} signs nobody in`, async () => {
    const f = await setup();
    await f.mock.setMode(mode);
    const { page, token } = await f.signIn();
    assert.equal(page.status, status, f.logs.join("\n"));
    assert.equal(token, undefined);
    f.nothingHappened();
    assert.equal(f.logs.length, 1);
    assert.match(f.logs[0]!, reason);
    assert.ok(!f.logs[0]!.includes(CLIENT.clientSecret));
    assert.doesNotMatch(f.logs[0]!, /eyJ/, "no token in the log");
  });
}

test("metadata naming another issuer is refused before the browser leaves", async () => {
  const f = await setup();
  await f.mock.setMode("metadata_issuer");
  const answer = await browser().send(`${f.base}/login`);
  assert.equal(answer.status, 400);
  assert.equal(answer.headers.location, undefined);
});

test("an unreachable provider gives a page that says so", async () => {
  const f = await setup();
  await f.mock.close();
  const answer = await browser().send(`${f.base}/login`);
  assert.equal(answer.status, 502);
});

test("new signing keys at the provider work at once", async () => {
  const f = await setup();
  await f.enroll("laptop");
  await f.mock.setMode("new_keys");
  const { page, token } = await f.signIn();
  assert.equal(page.status, 200, page.body);
  assert.ok(token);
});

test("groups may come from the userinfo response", async () => {
  const f = await setup();
  await f.mock.setMode("userinfo_groups");
  const { page, token } = await f.signIn();
  assert.equal(page.status, 200, page.body);
  assert.ok(token);
});

test("the provider's running session is accepted only when the settings allow it", async () => {
  const f = await setup();
  f.settings.value.requireFreshLogin = false;
  await f.mock.setMode("old_auth_time");
  assert.ok((await f.signIn()).token);
});

test("a callback works once, and only in the browser that started it", async () => {
  const f = await setup();
  const victim = browser();
  const attacker = browser();
  const callback = await f.toCallback(attacker);
  assert.equal((await victim.send(callback)).status, 400, "no cookie");
  await f.toCallback(victim);
  assert.equal((await victim.send(callback)).status, 400, "another flow's cookie");
  assert.equal(f.mock.exchanges, 0);
  const cookies = new Map(attacker.jar);
  assert.equal((await attacker.send(callback)).status, 200);
  for (const [name, value] of cookies) attacker.jar.set(name, value);
  assert.equal((await attacker.send(callback)).status, 400, "replayed with the old cookie");
  assert.equal(f.mock.exchanges, 1);
  const forged = await f.toCallback(victim);
  const other = new URL(forged);
  other.searchParams.set("state", "somebody-elses");
  assert.equal((await victim.send(other.href)).status, 400);
  f.nothingHappened();
});

test("a confirmation is bound to its browser and to this site", async () => {
  const f = await setup();
  const { user, token } = await f.signIn();
  assert.equal((await f.confirm(browser(), token!)).status, 400, "another browser");
  assert.equal((await f.confirm(user, token!, { origin: "http://evil.example" })).status, 400);
  assert.equal((await f.confirm(user, token!, { "sec-fetch-site": "cross-site" })).status, 400);
  assert.equal((await f.confirm(user, `${token!.slice(0, -3)}abc`)).status, 400);
  assert.equal((await f.confirm(user, "x".repeat(40_000))).status, 400);
  f.nothingHappened();
  f.clock.time += 6 * 60_000;
  assert.equal((await f.confirm(user, token!)).status, 400, "too late");
  f.nothingHappened();
});

test("an error from the provider changes nothing", async () => {
  const f = await setup();
  const device = await f.enroll("laptop");
  const user = browser();
  const callback = new URL(await f.toCallback(user));
  callback.searchParams.delete("code");
  callback.searchParams.set("error", "access_denied");
  callback.searchParams.set("error_description", "<b>because</b>");
  const answer = await user.send(callback.href);
  assert.equal(answer.status, 403);
  assert.ok(!answer.body.includes("because"));
  assert.equal((await f.service.gate.admit(device)).allow, true);
});

test("somebody in no mapped group is turned away and loses their devices", async () => {
  const f = await setup();
  const device = await f.enroll("laptop");
  f.mock.user = { ...f.mock.user, groups: ["something-else"] };
  const { page, token } = await f.signIn();
  assert.equal(page.status, 403);
  assert.equal(token, undefined);
  assert.equal((await f.service.gate.admit(device)).allow, false);
  assert.equal(f.fake.accountsById.get(device.accountId)!.devices.length, 0);
});

test("a mapping removed between sign-in and confirmation counts, and deletes nothing", async () => {
  const f = await setup();
  const device = await f.enroll("laptop");
  const { user, token } = await f.signIn();
  f.settings.value.groups = [];
  assert.equal((await f.confirm(user, token!)).status, 403);
  assert.equal(f.fake.invitations.size, 0);
  assert.equal(f.fake.accountsById.get(device.accountId)!.devices.length, 1);
});

test("a confirmation from before the issuer or claim name changed is refused", async () => {
  const f = await setup();
  for (const change of [{ issuer: "http://127.0.0.1:4/" }, { groupsClaim: "roles" }]) {
    const before = { ...f.settings.value };
    const { user, token } = await f.signIn();
    Object.assign(f.settings.value, change);
    assert.equal((await f.confirm(user, token!)).status, 400, JSON.stringify(change));
    Object.assign(f.settings.value, before);
  }
  f.nothingHappened();
});

test("renewal names the device, renews it and nothing else", async () => {
  const f = await setup();
  const device = await f.enroll("laptop");
  f.clock.time += 2 * 60 * 60_000;
  // The provider's clock is real time; the sign-in starts in the plugin's time.
  f.settings.value.requireFreshLogin = false;
  const refused = await f.service.gate.admit(device);
  const url = refused.allow ? "" : refused.action!.url;

  f.mock.user = { sub: "user-bob", name: "Bob", groups: ["paseo-users"] };
  const bob = await f.signIn(browser(), url);
  assert.equal(bob.page.status, 403);
  assert.equal(bob.token, undefined);
  assert.equal(f.fake.accountsById.size, 1);

  f.mock.user = { sub: "user-alice", name: "Alice Example", groups: ["paseo-users"] };
  const alice = await f.signIn(browser(), url);
  assert.match(alice.page.body, /laptop \(cli\)/);
  assert.equal((await f.service.gate.admit(device)).allow, false, "not before confirming");
  const done = await f.confirm(alice.user, alice.token!);
  assert.equal(done.status, 200, done.body);
  assert.ok(!done.body.includes("invite="));
  assert.equal((await f.service.gate.admit(device)).allow, true);
  assert.equal((await browser().send(url)).status, 404, "the renewal address is used up");
  assert.equal((await browser().send(`${f.base}/renew?t=unknown`)).status, 404);
});

test("no sign-in while the host lets everybody in", async () => {
  const f = await setup();
  const { user, token } = await f.signIn();
  f.fake.protected = false;
  assert.equal((await f.confirm(user, token!)).status, 503);
  assert.equal((await browser().send(`${f.base}/login`)).status, 503);
  f.nothingHappened();
});

test("only the pages under the public path exist", async () => {
  const f = await setup();
  const origin = new URL(f.base).origin;
  for (const url of [`${origin}/`, `${origin}/login`, `${origin}/signinx/login`, `${f.base}/nope`]) {
    assert.equal((await browser().send(url)).status, 404, url);
  }
  assert.equal((await browser().send(`${f.base}/health`)).body, "paseo-oidc-login");
  assert.equal((await browser().send(`${f.base}/login`, { method: "POST" })).status, 404);
});

test("a caller over the limit waits; forged forwarding headers do not help", async () => {
  const limits = { perCaller: 3, total: 100, windowMs: 60_000, callers: 10 };
  const f = await setup({ limits });
  const from = (address: string) => browser({ "x-forwarded-for": address }).send(`${f.base}/health`);
  for (let index = 0; index < 3; index++) assert.equal((await from(`198.51.100.${index}`)).status, 200);
  const limited = await from("198.51.100.99");
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers["retry-after"]) > 0);
  // Behind a trusted proxy, its callers are told apart.
  f.settings.value.trustedProxies = ["127.0.0.1"];
  assert.equal((await from("198.51.100.99")).status, 200);
});

test("the connection test tells a good client secret from a bad one", async () => {
  const f = await setup();
  const settings = { ...f.settings.value, clientSecret: CLIENT.clientSecret };
  const check = async (clientSecret: string) =>
    (await checkClient(await discover({ ...settings, clientSecret }), `${f.base}/callback`)).accepted;
  assert.equal(await check(CLIENT.clientSecret), true);
  assert.equal(await check("wrong"), false);
});

test("a sign-out ends the unused link, the open confirmation and the sign-in under way", async () => {
  const f = await setup();
  const device = await f.enroll("laptop");
  const spare = await f.signIn();
  const link = await f.confirm(spare.user, spare.token!);
  const invite = /invite=([A-Za-z0-9_-]+)/.exec(link.body)![1]!;
  const open = await f.signIn();
  const user = browser();
  const callback = await f.toCallback(user);

  f.clock.time += 1000;
  await f.service.signOut(device.credentialId);
  assert.equal(f.fake.redeem(invite, "phone"), null, "the unused link");
  assert.equal((await f.confirm(open.user, open.token!)).status, 400, "the open confirmation");
  assert.equal((await user.send(callback)).status, 400, "the sign-in under way");
  assert.equal(f.fake.invitations.size, 0);

  // Somebody still in the group may sign in anew.
  f.clock.time += 1;
  await f.enroll("new-laptop");
});

test("a removal ends a confirmation left open, also before the first device", async () => {
  const f = await setup();
  const open = await f.signIn();
  f.mock.user = { ...f.mock.user, groups: [] };
  f.clock.time += 1000;
  assert.equal((await f.signIn()).page.status, 403);
  assert.equal((await f.confirm(open.user, open.token!)).status, 400);
  f.nothingHappened();
});

test("a subject the host would change is refused, not merged with somebody else", async () => {
  const f = await setup();
  const device = await f.enroll("laptop");
  for (const sub of ["user-alice ", "user-alice\uFEFF", "\u00a0user-alice", "user-alice\uD800", "x".repeat(257)]) {
    f.mock.user = { sub, name: "Mallory", groups: ["paseo-users"] };
    const { page, token } = await f.signIn();
    assert.equal(page.status, 400, JSON.stringify(sub));
    assert.equal(token, undefined);
  }
  assert.equal(f.fake.accountsById.size, 1);
  assert.equal(f.fake.accountsById.get(device.accountId)!.label, "Alice Example");
  assert.equal((await f.service.gate.admit(device)).allow, true);
  // Case is kept by the host, so it is another person.
  f.mock.user = { sub: "User-Alice", name: "Other Alice", groups: ["paseo-users"] };
  assert.equal((await f.signIn()).page.status, 200);
});

test("over HTTPS the cookies are ones no neighbouring host name can set", async () => {
  const f = await setup();
  const origin = new URL(f.base.replace("http:", "https:")).origin;
  f.settings.value.publicUrl = f.base.replace("http:", "https:");
  const user = browser();
  const begun = await user.send(`${f.base}/login`);
  const back = await call(begun.headers.location as string);
  const page = await user.send((back.headers.location as string).replace("https:", "http:"));
  const set = [begun, page].flatMap((answer) => [answer.headers["set-cookie"] ?? []].flat());
  assert.ok(set.length >= 3, "the flow, its removal and the confirmation");
  for (const line of set) {
    assert.match(line, /^__Host-paseo_oidc_[^;]+; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=\d+$/);
  }
  const token = /name="token" value="([^"]+)"/.exec(page.body)![1]!;
  assert.equal((await f.confirm(user, token, { origin })).status, 200);
});

test("an address that cannot be read counts against the limit and leaves no log line", async () => {
  const limits = { perCaller: 3, total: 100, windowMs: 60_000, callers: 10 };
  const f = await setup({ limits });
  const { hostname, port } = new URL(f.base);
  const raw = () =>
    new Promise<number>((resolve, reject) => {
      httpRequest({ host: hostname, port, path: "//[/../signin/", agent: false }, (response) => {
        response.resume();
        resolve(response.statusCode!);
      })
        .on("error", reject)
        .end();
    });
  const answers = [];
  for (let index = 0; index < 5; index++) answers.push(await raw());
  assert.deepEqual(answers, [400, 400, 400, 429, 429]);
  assert.deepEqual(f.logs, []);
});

test("one confirmation pressed several times at once works once", async () => {
  const f = await setup();
  const { user, token } = await f.signIn();
  const isProtected = f.host.isProtected;
  f.host.isProtected = async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    return isProtected();
  };
  const answers = await Promise.all([1, 2, 3].map(() => f.confirm(user, token!)));
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 400, 400]);
});

test("forwarding headers from an untrusted address are reported for the settings", async () => {
  const seen: string[] = [];
  const f = await setup({ forwardedByUntrusted: (address) => seen.push(address) });
  const health = (headers: Record<string, string>) => browser(headers).send(`${f.base}/health`);
  await health({});
  assert.deepEqual(seen, []);
  await health({ "x-forwarded-for": "198.51.100.7" });
  assert.deepEqual(seen, ["127.0.0.1"]);
  const warnings = async () =>
    (await status(f.settings.value, async () => true, null, seen[0])).warnings.map((w) => `${w.code} ${w.detail}`);
  assert.ok((await warnings()).includes("proxy_untrusted 127.0.0.1"));
  f.settings.value.trustedProxies = ["127.0.0.1"];
  assert.ok(!(await warnings()).some((entry) => entry.startsWith("proxy_untrusted")));
  await health({ "x-forwarded-for": "198.51.100.7" });
  assert.equal(seen.length, 1);
});
