// Throwaway experiment for docs/feasibility.md. NOT product code: no rate limits, state is a
// plain file, errors are barely handled. Never install it on a host that matters.
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { PluginServerContext } from "@getpaseo/plugin/server";

interface Config {
  issuer: string;
  clientId: string;
  clientSecret: string;
  group: string;
  port: number;
  /** host:port the person's app dials, used to build the direct invitation link. */
  daemon: string;
  ttlSeconds: number;
  inviteTtlSeconds: number;
  hook: "enforce" | "log" | "throw" | "hang" | "crash";
  authenticator: "off" | "abstain" | "reject" | "challenge";
  /** OIDC `prompt` value sent to the provider, if any. */
  prompt?: string;
  /** OIDC `max_age` sent to the provider, if any. */
  maxAge?: number;
}

const HOME = process.env.HOME!;
const CONFIG = `${HOME}/oidc-fixture.json`;
const STATE = `${HOME}/oidc-fixture-state.json`;
const LOG = `${HOME}/oidc-fixture.log`;
const MARK = "oidcPhase0";

const config = (): Config => JSON.parse(readFileSync(CONFIG, "utf8"));
const random = () => randomBytes(32).toString("base64url");
const log = (event: string, data: Record<string, unknown> = {}) =>
  appendFileSync(LOG, `${JSON.stringify({ at: new Date().toISOString(), event, ...data })}\n`);

interface State {
  /** credentialId -> last sign-in at the provider */
  signIns: Record<string, { accountId: string; at: number }>;
  /** accountId -> sign-in waiting for the device that redeems its invitation */
  pending: Record<string, { at: number; until: number }>;
  /** renewal ticket -> device */
  tickets: Record<string, { credentialId: string; accountId: string; until: number }>;
}
const load = (): State =>
  existsSync(STATE)
    ? JSON.parse(readFileSync(STATE, "utf8"))
    : { signIns: {}, pending: {}, tickets: {} };
const save = (state: State) => writeFileSync(STATE, JSON.stringify(state), { mode: 0o600 });

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function page(res: ServerResponse, status: number, body: string, headers: object = {}) {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    ...headers,
  });
  res.end(
    `<!doctype html><meta name=viewport content="width=device-width"><title>Paseo sign-in</title>` +
      `<body style="font-family:sans-serif;max-width:34rem;margin:3rem auto">${body}`,
  );
}
const cookie = (req: IncomingMessage, name: string) =>
  req.headers.cookie
    ?.split(/;\s*/)
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1);

export default function contribute(server: PluginServerContext) {
  const transactions = new Map<string, { state: string; nonce: string; verifier: string; renew?: string; started: number; until: number }>();
  const confirmations = new Map<string, { browser: string; accountId: string; label: string; renew?: string; until: number }>();
  const origin = () => `http://127.0.0.1:${config().port}`;

  async function discovery() {
    const response = await fetch(`${config().issuer}.well-known/openid-configuration`);
    return (await response.json()) as Record<string, string>;
  }

  async function idTokenClaims(token: string, nonce: string) {
    const [head, body, signature] = token.split(".");
    const header = JSON.parse(Buffer.from(head, "base64url").toString());
    if (header.alg !== "RS256") throw new Error("unexpected algorithm");
    const { jwks_uri } = await discovery();
    const { keys } = (await (await fetch(jwks_uri)).json()) as { keys: any[] };
    const jwk = keys.find((key) => key.kid === header.kid);
    if (!jwk) throw new Error("unknown key");
    const valid = verify(
      "RSA-SHA256",
      Buffer.from(`${head}.${body}`),
      createPublicKey({ key: jwk, format: "jwk" }),
      Buffer.from(signature, "base64url"),
    );
    const claims = JSON.parse(Buffer.from(body, "base64url").toString());
    const audience = [claims.aud].flat();
    if (!valid || claims.iss !== config().issuer || !audience.includes(config().clientId))
      throw new Error("signature, issuer or audience");
    if (claims.exp * 1000 <= Date.now() || claims.nonce !== nonce) throw new Error("expiry or nonce");
    return claims;
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, origin());

    if (req.method === "GET" && url.pathname === "/") {
      return page(res, 200, `<h1>Paseo sign-in</h1><p><a href="/login">Sign in with your provider</a>`);
    }

    if (req.method === "GET" && url.pathname === "/login") {
      const browser = random();
      const state = random();
      const nonce = random();
      const verifier = random();
      const renew = url.searchParams.get("renew") ?? undefined;
      const started = Date.now();
      transactions.set(browser, { state, nonce, verifier, renew, started, until: started + 300_000 });
      const authorize = new URL((await discovery()).authorization_endpoint);
      authorize.search = new URLSearchParams({
        response_type: "code",
        client_id: config().clientId,
        redirect_uri: `${origin()}/callback`,
        scope: "openid profile email",
        state,
        nonce,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
      }).toString();
      if (config().prompt) authorize.searchParams.set("prompt", config().prompt!);
      if (config().maxAge !== undefined) authorize.searchParams.set("max_age", String(config().maxAge));
      res.writeHead(302, {
        location: authorize.href,
        "set-cookie": `pf_txn=${browser}; HttpOnly; SameSite=Lax; Path=/; Max-Age=300`,
        "cache-control": "no-store",
      });
      return res.end();
    }

    if (req.method === "GET" && url.pathname === "/callback") {
      const browser = cookie(req, "pf_txn") ?? "";
      const txn = transactions.get(browser);
      transactions.delete(browser);
      if (!txn || txn.until < Date.now() || url.searchParams.get("state") !== txn.state) {
        log("callback.refused", { why: "state" });
        return page(res, 400, "<h1>Sign-in failed</h1><p>Start again.");
      }
      const tokens = (await (
        await fetch((await discovery()).token_endpoint, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code: url.searchParams.get("code") ?? "",
            redirect_uri: `${origin()}/callback`,
            client_id: config().clientId,
            client_secret: config().clientSecret,
            code_verifier: txn.verifier,
          }),
        })
      ).json()) as { id_token?: string };
      if (!tokens.id_token) return page(res, 400, "<h1>Sign-in failed</h1><p>No token.");
      const claims = await idTokenClaims(tokens.id_token, txn.nonce);
      // `max_age` alone is a request; only `auth_time` shows that the person really signed in again.
      if (config().maxAge !== undefined && !(claims.auth_time * 1000 >= txn.started - 5000)) {
        log("callback.refused", { why: "auth_time" });
        return page(res, 403, "<h1>Sign-in failed</h1><p>The provider did not ask you to sign in again.");
      }
      if (!(claims.groups ?? []).includes(config().group)) {
        log("callback.refused", { why: "group" });
        return page(res, 403, "<h1>No access</h1><p>Your account is not in the required group.");
      }
      const account = await server.paseo.access.accounts.upsertExternal({
        provider: `oidc:${claims.iss}`,
        subject: claims.sub,
        label: claims.name ?? claims.preferred_username ?? "Signed-in user",
        permissions: ["workspace.read", "workspace.write", "workspace.manage"],
        metadata: { [MARK]: "true" },
      });
      log("callback.accepted", {
        accountId: account.id,
        renew: Boolean(txn.renew),
        // How long ago the person really authenticated, according to the provider.
        authAgeSeconds: claims.auth_time ? Math.round(Date.now() / 1000 - claims.auth_time) : null,
      });
      let device = "a new device";
      if (txn.renew) {
        const ticket = load().tickets[txn.renew];
        if (!ticket || ticket.until < Date.now() || ticket.accountId !== account.id) {
          log("renew.refused", { why: ticket ? "account or expiry" : "unknown ticket" });
          return page(res, 403, "<h1>Not renewed</h1><p>This request belongs to another sign-in or has expired.");
        }
        const listed = await server.paseo.access.accounts.list();
        const credential = listed.accounts
          .find((entry) => entry.id === account.id)
          ?.credentials?.find((entry) => entry.id === ticket.credentialId);
        device = credential ? `"${credential.label}" (${credential.clientType})` : "an unknown device";
      }
      const csrf = random();
      confirmations.set(csrf, { browser, accountId: account.id, label: account.label, renew: txn.renew, until: Date.now() + 120_000 });
      return page(
        res,
        200,
        `<h1>Hello ${escape(account.label)}</h1><p>${txn.renew ? "Renew the sign-in of" : "Create a one-time link for"} ${escape(device)}?` +
          `<form method=post action=/confirm><input type=hidden name=csrf value="${csrf}">` +
          `<button id=confirm>${txn.renew ? "Renew sign-in" : "Create link"}</button></form>`,
        { "set-cookie": `pf_txn=${browser}; HttpOnly; SameSite=Lax; Path=/; Max-Age=120` },
      );
    }

    if (req.method === "POST" && url.pathname === "/confirm") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const csrf = new URLSearchParams(body).get("csrf") ?? "";
      const confirmation = confirmations.get(csrf);
      confirmations.delete(csrf);
      if (!confirmation || confirmation.until < Date.now() || confirmation.browser !== cookie(req, "pf_txn"))
        return page(res, 400, "<h1>Expired</h1><p>Start again.");
      const state = load();
      if (confirmation.renew) {
        const ticket = state.tickets[confirmation.renew];
        if (!ticket) return page(res, 400, "<h1>Expired</h1><p>Start again.");
        delete state.tickets[confirmation.renew];
        state.signIns[ticket.credentialId] = { accountId: ticket.accountId, at: Date.now() };
        save(state);
        log("renew.done", { credentialId: ticket.credentialId });
        return page(res, 200, "<h1>Renewed</h1><p>Return to Paseo and choose Retry.");
      }
      const invitation = await server.paseo.access.invitations.create({
        targetKind: "existing_account",
        targetAccountId: confirmation.accountId,
        expiresInMs: config().inviteTtlSeconds * 1000,
      });
      state.pending[confirmation.accountId] = { at: Date.now(), until: Date.now() + config().inviteTtlSeconds * 1000 };
      save(state);
      log("invitation.created", { invitationId: invitation.invitation.id });
      const link = `tcp://${config().daemon}?invite=${invitation.token}`;
      return page(
        res,
        200,
        `<h1>One-time link</h1><p>In Paseo choose <b>Paste invite link</b> (welcome screen, <b>Add host</b> or a refused host) and paste:` +
          `<p><textarea id=link readonly rows=4 style="width:100%">${escape(link)}</textarea>`,
      );
    }
    return page(res, 404, "Not found");
  }

  const listener = createServer((req, res) => {
    void handle(req, res).catch((error: Error) => {
      log("listener.error", { message: error.message });
      if (!res.headersSent) page(res, 500, "<h1>Sign-in failed</h1>");
    });
  });
  listener.on("error", (error) => log("listener.error", { message: error.message }));
  listener.listen(config().port, "127.0.0.1", () => log("listener.ready"));

  server.addHook("access.admit.before", async ({ request }, context) => {
    const { account, origin: from } = context;
    const managed = account.metadata[MARK] === "true";
    log("admit.before", {
      authMethod: request.authMethod,
      transport: request.transport,
      originTransport: from.transport,
      credentialId: request.credentialId,
      resumed: request.resumed,
      accountId: account.id,
      service: account.service,
      managed,
      permissions: request.permissions.length,
    });
    const { hook, ttlSeconds } = config();
    if (hook === "throw") throw new Error("broken on purpose");
    if (hook === "hang") await new Promise(() => {});
    if (hook === "crash") process.exit(1);
    // Only accounts this plugin created are judged. The owner and everyone invited by hand pass.
    if (hook !== "enforce" || !managed || !request.credentialId) return;
    const state = load();
    const pending = state.pending[account.id];
    let signIn = state.signIns[request.credentialId];
    if (!signIn && pending && pending.until > Date.now()) {
      signIn = state.signIns[request.credentialId] = { accountId: account.id, at: pending.at };
      delete state.pending[account.id];
      save(state);
    }
    const until = signIn ? signIn.at + ttlSeconds * 1000 : 0;
    if (until > Date.now()) return { type: "allow", expiresAt: new Date(until).toISOString() };
    const ticket = random();
    state.tickets[ticket] = { credentialId: request.credentialId, accountId: account.id, until: Date.now() + 600_000 };
    save(state);
    log("admit.denied", { credentialId: request.credentialId });
    return {
      type: "deny",
      reason: "signin_expired",
      message: "Your sign-in has expired. Sign in with your provider, then choose Retry.",
      action: { type: "open_url", url: `${origin()}/login?renew=${ticket}`, label: "Sign in" },
    };
  });
  server.addHook("access.admit.after", (event) => log("admit.after", { ...event }));
  server.addHook("access.session.close.after", (event) =>
    log("session.close", { reason: event.reason, sessionId: event.sessionId }),
  );
  server.addHook("access.invitation.before", ({ request }) => log("invitation.before", { kind: request.kind, targetKind: request.targetKind }));

  if (config().authenticator !== "off") {
    server.registerAccessAuthenticator({
      id: "probe",
      authenticate(connection) {
        const mode = config().authenticator;
        log("authenticate", {
          mode,
          transport: connection.transport,
          peer: connection.peer,
          clientType: connection.clientType,
          clientId: connection.clientId,
          fields: Object.keys(connection).sort(),
          headerNames: Object.keys(connection.headers ?? {}).sort(),
        });
        if (mode === "abstain" || connection.transport === "http") return { type: "abstain" };
        return {
          type: mode === "challenge" ? "challenge" : "rejected",
          message: "Sign in with your provider to use this host.",
          action: { type: "open_url", url: `${origin()}/login`, label: "Sign in" },
        };
      },
    });
  }
  log("plugin.loaded", { authenticator: config().authenticator, hook: config().hook });

  return () => {
    listener.close();
    listener.closeAllConnections();
  };
}
