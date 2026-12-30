/** The sign-in listener: a few pages behind the operator's reverse proxy. */
import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Configuration } from "openid-client";
import { PLUGIN_ID, type Config } from "../shared/settings";
import { inviteLink, isWebApp } from "./adapter";
import { parseDaemonAddress, publicAddress } from "./config";
import { permissionsFor } from "./groups";
import { clientAddress, get, isListed, plainAddress, proxyList, rateKey } from "./net";
import {
  authorizationUrl,
  discover,
  newFlow,
  ProviderFailure,
  providerName,
  signedInPerson,
  type FlowSecrets,
  type ProviderSettings,
} from "./oidc";
import {
  buttonForm,
  buttonLink,
  COPY_SCRIPT_HASH,
  linkActions,
  linkBox,
  paragraph,
  qrCode,
  render,
  steps,
  STYLE_HASH,
} from "./pages";
import { createRateLimit, type RateLimits } from "./ratelimit";
import { seal, unseal } from "./seal";
import { AccountRemovedError, SignedOutError, type SignInService } from "./service";
import type { StateStore } from "./state";
import { pageLanguage, texts, type Texts } from "./texts";

export const HEALTH_ANSWER = "paseo-oidc-login";
const FLOW_TTL_S = 10 * 60;
const CONFIRM_TTL_S = 5 * 60;
const DISCOVERY_CACHE_MS = 60_000;
const WEB_APP_TIMEOUT_MS = 3000;

interface FlowCookie extends FlowSecrets {
  issuer: string;
  renew?: { credentialId: string; accountId: string };
}

interface Confirmation {
  id: string;
  provider: string;
  claim: string;
  subject: string;
  label: string;
  groups: string[];
  authAt: number;
  startedAt: number;
  renew?: { credentialId: string; accountId: string };
}

export interface WebOptions {
  config: () => Config;
  /** Settings complete and the host keeps out callers without credentials. */
  ready: () => Promise<boolean>;
  provider: () => ProviderSettings | null;
  service: SignInService;
  state: StateStore;
  log: (message: string) => void;
  now?: () => number;
  limits?: RateLimits;
  /** Told who sent forwarding headers without being a trusted proxy, for the settings screen. */
  forwardedByUntrusted?: (address: string) => void;
  /** How long one request to the provider may take; only tests shorten it. */
  providerTimeoutSeconds?: number;
}

interface Request {
  response: ServerResponse;
  url: URL;
  cookies: Map<string, string>;
  language: "en" | "de";
  host: string;
  text: Texts;
  address: NonNullable<ReturnType<typeof publicAddress>>;
}

const digest = (value: string) => createHash("sha256").update(value).digest("base64url");

function cookies(header: string | undefined): Map<string, string> {
  const result = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0) result.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  return result;
}

function headers(
  response: ServerResponse,
  type = "text/html; charset=utf-8",
  copyScript = false,
): void {
  response.setHeader("Content-Type", type);
  response.setHeader("Cache-Control", "no-store");
  response.setHeader(
    "Content-Security-Policy",
    `default-src 'none'; style-src ${STYLE_HASH}; ${copyScript ? `script-src ${COPY_SCRIPT_HASH}; ` : ""}form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
  );
  // Not `no-referrer`: browsers then send `Origin: null` with the form, which is checked.
  response.setHeader("Referrer-Policy", "same-origin");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
}

async function formBody(request: IncomingMessage): Promise<URLSearchParams | null> {
  if (!request.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 32 * 1024) return null;
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

export function createWebHandler(options: WebOptions) {
  const { config, state, service, log } = options;
  const now = options.now ?? Date.now;
  const limiter = createRateLimit(options.limits, now);
  const inFlight = new Set<string>();
  let cached: { key: string; at: number; configuration: Configuration } | undefined;

  type Page = Pick<Request, "response" | "language" | "text"> & { host?: string };

  function send(request: Page, status: number, title: string, body: string[], copyScript = false) {
    headers(request.response, undefined, copyScript);
    request.response.statusCode = status;
    const { language, host } = request;
    request.response.end(render({ language, host, title, body, copyScript }));
  }

  const startAgain = (request: Request) => buttonLink(request.text.startAgain, `${request.address.base}/`);

  function note(request: Request, status: number, title: string, text: string, restart = false) {
    send(request, status, title, [paragraph(text), ...(restart ? [startAgain(request)] : [])]);
  }

  /** The same for every reason: visitors learn nothing about the setup; the settings say why. */
  const notReady = (request: Page) =>
    send(request, 503, request.text.notReadyTitle, [paragraph(request.text.notReadyText)]);

  const again = (request: Request) =>
    note(request, 400, request.text.againTitle, request.text.againText, true);

  // `__Host-` cookies can only come from this very host name, not from a neighbour under the same
  // domain that would have somebody finish its own sign-in. They have to be for every path.
  function setCookie(request: Request, name: string, value: string, maxAge: number) {
    const { prefix, secure } = request.address;
    const scope = secure ? "Path=/; Secure" : `Path=${prefix}/`;
    request.response.appendHeader(
      "Set-Cookie",
      `${name}=${value}; ${scope}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`,
    );
  }

  const cookieName = (request: Request, name: string) =>
    `${request.address.secure ? "__Host-" : ""}paseo_oidc_${name}`;

  function spend(key: string, ttlSeconds: number) {
    state.update((draft) => {
      draft.used[key] = now() + ttlSeconds * 1000;
    });
  }

  /** The provider's metadata for starting a sign-in; finishing one always reads it anew. */
  async function providerFor(settings: ProviderSettings): Promise<Configuration> {
    const key = digest(JSON.stringify([settings.issuer, settings.clientId, settings.clientSecret]));
    if (cached && cached.key === key && now() - cached.at < DISCOVERY_CACHE_MS) {
      return cached.configuration;
    }
    const configuration = await discover(settings, options.providerTimeoutSeconds);
    cached = { key, at: now(), configuration };
    return configuration;
  }

  let webApp: { url: string; at: number; found: boolean } | undefined;

  /** The web app at the address the link leads to, or null if none answers there. */
  async function webAppAt(address: string): Promise<string | null> {
    // Not every address the settings accept makes a URL, and the link must be shown all the same.
    let url: string;
    try {
      url = new URL(address).href;
    } catch {
      return null;
    }
    if (!webApp || webApp.url !== url || now() - webApp.at >= DISCOVERY_CACHE_MS) {
      let found = false;
      try {
        const answer = await get(url, WEB_APP_TIMEOUT_MS);
        found = answer.status === 200 && isWebApp(answer.body);
      } catch {
        // No button then; the link works without one.
      }
      webApp = { url, at: now(), found };
    }
    return webApp.found ? url : null;
  }

  async function begin(request: Request, renew?: FlowCookie["renew"]) {
    const settings = (await options.ready()) ? options.provider() : null;
    if (!settings) {
      return notReady(request);
    }
    const configuration = await providerFor(settings);
    const flow = newFlow(now());
    const location = await authorizationUrl(
      configuration,
      settings,
      `${request.address.base}/callback`,
      flow,
    );
    const value: FlowCookie = { ...flow, issuer: settings.issuer, ...(renew ? { renew } : {}) };
    setCookie(
      request,
      cookieName(request, `flow_${flow.state.slice(0, 12)}`),
      await seal(state.key, "flow", { ...value }, FLOW_TTL_S, now()),
      FLOW_TTL_S,
    );
    headers(request.response);
    request.response.statusCode = 303;
    request.response.setHeader("Location", location);
    request.response.end();
  }

  async function renew(request: Request) {
    const ticket = state.value.tickets[request.url.searchParams.get("t") ?? ""];
    if (!ticket || ticket.until <= now()) {
      return note(request, 404, request.text.expiredTitle, request.text.expiredText);
    }
    return begin(request, { credentialId: ticket.credentialId, accountId: ticket.accountId });
  }

  async function callback(request: Request) {
    const { searchParams } = request.url;
    const stateValue = searchParams.get("state") ?? "";
    if (!stateValue || stateValue.length > 200) return again(request);
    const name = cookieName(request, `flow_${stateValue.slice(0, 12)}`);
    const flow = await unseal<FlowCookie>(state.key, "flow", request.cookies.get(name), now());
    const key = `flow:${digest(stateValue)}`;
    if (!flow || flow.state !== stateValue || state.value.used[key] || inFlight.has(key)) {
      return again(request);
    }
    inFlight.add(key);
    try {
      if (searchParams.has("error")) {
        // Anyone holding a renewal address can produce this answer, so it changes nothing.
        setCookie(request, name, "", 0);
        return note(request, 403, request.text.refusedTitle, request.text.refusedText, true);
      }
      const settings = (await options.ready()) ? options.provider() : null;
      if (!settings) {
        return notReady(request);
      }
      if (settings.issuer !== flow.issuer) return again(request);
      const person = await signedInPerson(
        await discover(settings, options.providerTimeoutSeconds),
        settings,
        new URL(`${request.address.base}/callback${request.url.search}`),
        flow,
        now(),
      );
      spend(key, FLOW_TTL_S);
      setCookie(request, name, "", 0);
      const identity = { provider: providerName(settings.issuer), subject: person.subject };
      if (service.closedSince(identity, flow.startedAt)) return again(request);
      const granted = permissionsFor(person.groups, config().groups);
      if (!granted) {
        await service.turnAway(identity, person.groups, settings.groupsClaim);
        return note(request, 403, request.text.noAccessTitle, request.text.noAccessText);
      }
      let question: string[];
      let title = request.text.addTitle;
      let button = request.text.addButton;
      if (flow.renew) {
        const device = await service.device(flow.renew.credentialId, flow.renew.accountId);
        if (!device) return note(request, 409, request.text.goneTitle, request.text.goneText, true);
        if (!(await service.owns(identity, flow.renew.accountId))) {
          return note(request, 403, request.text.otherTitle, request.text.otherText);
        }
        title = request.text.renewTitle;
        button = request.text.renewButton;
        const used = new Date(device.lastUsedAt).toISOString().slice(0, 16).replace("T", " ");
        question = [
          paragraph(request.text.renewText),
          paragraph(
            `${device.label} (${device.clientType}), ${request.text.lastUsed} ${used} UTC`,
            "strong",
          ),
        ];
      } else {
        question = [paragraph(request.text.addText)];
      }
      const confirmation: Confirmation = {
        id: randomBytes(18).toString("base64url"),
        ...identity,
        claim: settings.groupsClaim,
        label: person.label,
        groups: granted.matched,
        authAt: person.authAt,
        startedAt: flow.startedAt,
        ...(flow.renew ? { renew: flow.renew } : {}),
      };
      setCookie(request, cookieName(request, "confirm"), confirmation.id, CONFIRM_TTL_S);
      send(request, 200, title, [
        paragraph(request.text.signedInAs, "muted"),
        paragraph(person.label, "strong"),
        ...question,
        buttonForm(
          button,
          `${request.address.prefix}/confirm`,
          await seal(state.key, "confirm", { ...confirmation }, CONFIRM_TTL_S, now()),
        ),
      ]);
    } finally {
      inFlight.delete(key);
    }
  }

  async function confirm(request: Request, raw: IncomingMessage) {
    const origin = raw.headers.origin;
    const site = raw.headers["sec-fetch-site"];
    if ((origin && origin !== request.address.origin) || (site && site !== "same-origin")) {
      return again(request);
    }
    const body = await formBody(raw);
    const confirmation = await unseal<Confirmation>(
      state.key,
      "confirm",
      body?.get("token") ?? undefined,
      now(),
    );
    const name = cookieName(request, "confirm");
    if (!confirmation || request.cookies.get(name) !== confirmation.id) return again(request);
    if (!(await options.ready())) {
      return notReady(request);
    }
    // Nothing is awaited between this check and the mark, so of several presses one gets through.
    const key = `confirm:${confirmation.id}`;
    if (state.value.used[key]) return again(request);
    spend(key, CONFIRM_TTL_S);
    setCookie(request, name, "", 0);
    const current = config();
    const identity = { provider: confirmation.provider, subject: confirmation.subject };
    // A page from another issuer or claim is from other settings.
    if (
      confirmation.provider !== providerName(current.issuer) ||
      confirmation.claim !== current.groupsClaim
    ) {
      return again(request);
    }
    if (service.closedSince(identity, confirmation.startedAt)) return again(request);
    // The mapping is judged again: it may have changed since the callback.
    const granted = permissionsFor(confirmation.groups, current.groups);
    if (!granted) {
      return note(request, 403, request.text.noAccessTitle, request.text.noAccessText);
    }
    const signIn = {
      identity,
      label: confirmation.label,
      groups: granted.matched,
      claim: confirmation.claim,
      permissions: granted.permissions,
      authAt: confirmation.authAt,
      startedAt: confirmation.startedAt,
    };
    try {
      if (confirmation.renew) {
        const result = await service.renew(signIn, confirmation.renew);
        if (result === "renewed") {
          return note(request, 200, request.text.renewedTitle, request.text.renewedText);
        }
        if (result === "signed_out") return again(request);
        if (result === "other_account") {
          return note(request, 403, request.text.otherTitle, request.text.otherText);
        }
        return note(request, 409, request.text.goneTitle, request.text.goneText, true);
      }
      const { token } = await service.enroll(signIn);
      const link = inviteLink(
        parseDaemonAddress(current.daemonAddress)!,
        current.daemonTls,
        token,
      );
      const webApp = await webAppAt(
        `${current.daemonTls ? "https" : "http"}://${current.daemonAddress}/`,
      );
      send(
        request,
        200,
        request.text.linkTitle,
        [
          steps([request.text.linkStepCopy, request.text.linkStepOpen, request.text.linkStepPaste]),
          paragraph(request.text.linkSavedHost, "muted"),
          linkBox(link),
          linkActions(request.text, webApp),
          paragraph(request.text.linkQr, "muted"),
          qrCode(link),
          paragraph(request.text.linkOnce, "muted"),
        ],
        true,
      );
    } catch (error) {
      if (error instanceof SignedOutError) return again(request);
      if (error instanceof AccountRemovedError) {
        return note(request, 403, request.text.removedTitle, request.text.removedText);
      }
      throw error;
    }
  }

  return async function handle(raw: IncomingMessage, response: ServerResponse): Promise<void> {
    const current = config();
    // A language the owner chose wins over the browser's preference.
    const language =
      current.appLanguage === "auto"
        ? pageLanguage(raw.headers["accept-language"])
        : current.appLanguage;
    const text = texts(language);
    const address = publicAddress(current.publicUrl);
    const host = address ? new URL(address.origin).host : undefined;
    const base = { response, language, text, host };
    try {
      // The limit first: nothing a caller sends may get work or a log line past it.
      const trusted = proxyList(current.trustedProxies).list;
      const forwarded = raw.headers["x-forwarded-for"];
      const remote = plainAddress(raw.socket.remoteAddress ?? "");
      if (forwarded && !isListed(trusted, remote)) options.forwardedByUntrusted?.(remote);
      const caller = clientAddress(
        remote,
        Array.isArray(forwarded) ? forwarded.join(",") : forwarded,
        trusted,
      );
      const wait = limiter.check(rateKey(caller));
      if (wait) {
        response.setHeader("Retry-After", String(wait));
        return send(base, 429, text.limitTitle, [paragraph(text.limitText)]);
      }
      if (!address) return notReady(base);
      if ((raw.url?.length ?? 0) > 8192) {
        return send(base, 414, text.notFoundTitle, [paragraph(text.notFoundText)]);
      }
      let url: URL;
      try {
        url = new URL(raw.url ?? "/", "http://listener.invalid");
      } catch {
        // Not logged: anyone can send this.
        return send(base, 400, text.notFoundTitle, [paragraph(text.notFoundText)]);
      }
      const path = url.pathname.startsWith(`${address.prefix}/`)
        ? url.pathname.slice(address.prefix.length)
        : url.pathname === address.prefix
          ? "/"
          : null;
      const request: Request = {
        ...base,
        host: new URL(address.origin).host,
        url,
        address,
        cookies: cookies(raw.headers.cookie),
      };
      if (raw.method === "GET" && path === "/health") {
        headers(response, "text/plain; charset=utf-8");
        response.end(HEALTH_ANSWER);
        return;
      }
      if (raw.method === "GET" && path === "/") {
        // Offering to sign in would only lead to a refusal.
        if (!(await options.ready()) || !options.provider()) return notReady(request);
        return send(request, 200, text.title, [
          paragraph(text.startText),
          buttonLink(text.startButton, `${address.base}/login`),
        ]);
      }
      if (raw.method === "GET" && path === "/login") return await begin(request);
      if (raw.method === "GET" && path === "/renew") return await renew(request);
      if (raw.method === "GET" && path === "/callback") return await callback(request);
      if (raw.method === "POST" && path === "/confirm") return await confirm(request, raw);
      return note(request, 404, text.notFoundTitle, text.notFoundText);
    } catch (error) {
      if (response.headersSent) {
        response.end();
        return;
      }
      if (error instanceof ProviderFailure) {
        // Kind and error code only; see `failure` in oidc.ts.
        log(`Sign-in failed (${error.kind}): ${error.detail}`);
        const pages = {
          unreachable: [502, text.unreachableTitle, text.unreachableText],
          refused: [403, text.refusedTitle, text.refusedText],
          stale: [400, text.staleTitle, text.staleText],
          invalid: [400, text.invalidTitle, text.invalidText],
        } as const;
        const [status, title, message] = pages[error.kind];
        return send(base, status, title, [paragraph(message)]);
      }
      const failed = error as { name?: string; code?: string };
      log(`A request to the sign-in page of ${PLUGIN_ID} failed: ${failed.name} ${failed.code ?? ""}`);
      send(base, 500, text.errorTitle, [paragraph(text.errorText)]);
    }
  };
}
