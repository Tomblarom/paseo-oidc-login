/**
 * The OpenID Connect side. Protocol and token checks are done by `openid-client`, a certified
 * library; this file only chooses what to ask for.
 */
import { createHash } from "node:crypto";
import * as client from "openid-client";
import { PLUGIN_ID, type Config } from "../shared/settings";
import { keptByHost } from "./adapter";
import { groupNames } from "./groups";

export const REQUEST_TIMEOUT_S = 10;
/** How far the provider's clock may differ when judging whether it really asked again. */
export const AUTH_TIME_SKEW_S = 30;

export type ProviderSettings = Pick<
  Config,
  "issuer" | "clientId" | "scopes" | "groupsClaim" | "requireFreshLogin"
> & { clientSecret: string };

export interface FlowSecrets {
  state: string;
  nonce: string;
  verifier: string;
  /** Milliseconds. The provider must have asked after this when a fresh sign-in is required. */
  startedAt: number;
}

export interface Person {
  subject: string;
  label: string;
  groups: string[];
  authAt: number;
}

export type FailureKind = "unreachable" | "refused" | "stale" | "invalid";

export class ProviderFailure extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly detail: string,
  ) {
    super(detail);
  }
}

/** A name for the issuer that fits Paseo's limit, whatever the address looks like. */
export const providerName = (issuer: string) =>
  `${PLUGIN_ID}:${createHash("sha256").update(issuer).digest("hex").slice(0, 32)}`;

/** Error names and codes only: messages and causes can quote what the provider or a token said. */
export function failure(error: unknown): ProviderFailure {
  if (error instanceof ProviderFailure) return error;
  const value = error as {
    name?: string;
    code?: string;
    error?: string;
    cause?: { name?: string; status?: number; claim?: string; cause?: { claim?: string } };
  };
  const claim = value?.cause?.claim ?? value?.cause?.cause?.claim;
  const code = typeof value?.code === "string" ? value.code : "";
  const detail = [
    value?.name,
    code,
    error instanceof client.ResponseBodyError ? String(value.error).slice(0, 40) : "",
    typeof claim === "string" ? `claim ${claim}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  if (error instanceof client.AuthorizationResponseError) {
    return new ProviderFailure("refused", detail);
  }
  const unreachable =
    value?.name === "TimeoutError" ||
    value?.cause?.name === "TimeoutError" ||
    (error instanceof TypeError && !code) ||
    code === "OAUTH_TIMEOUT" ||
    (value?.cause?.status ?? 0) >= 500;
  return new ProviderFailure(unreachable ? "unreachable" : "invalid", detail);
}

/** HTTP Basic unless the provider only offers the other way. */
const clientAuthentication =
  (secret: string): client.ClientAuth =>
  (server, metadata, body, headers) => {
    const methods = server.token_endpoint_auth_methods_supported;
    const post =
      methods?.includes("client_secret_post") && !methods.includes("client_secret_basic");
    (post ? client.ClientSecretPost(secret) : client.ClientSecretBasic(secret))(
      server,
      metadata,
      body,
      headers,
    );
  };

/** Reads the provider's metadata. Each call gets fresh signing keys. */
export async function discover(
  settings: ProviderSettings,
  timeoutSeconds = REQUEST_TIMEOUT_S,
): Promise<client.Configuration> {
  const issuer = new URL(settings.issuer);
  // ID tokens are verified against the provider's keys, not only trusted because TLS brought them.
  const execute = [client.enableNonRepudiationChecks];
  // The settings only allow plain HTTP for a provider on this machine.
  if (issuer.protocol === "http:") execute.push(client.allowInsecureRequests);
  try {
    return await client.discovery(
      issuer,
      settings.clientId,
      undefined,
      clientAuthentication(settings.clientSecret),
      { execute, timeout: timeoutSeconds },
    );
  } catch (error) {
    throw failure(error);
  }
}

export function newFlow(now: number): FlowSecrets {
  return {
    state: client.randomState(),
    nonce: client.randomNonce(),
    verifier: client.randomPKCECodeVerifier(),
    startedAt: now,
  };
}

export async function authorizationUrl(
  configuration: client.Configuration,
  settings: ProviderSettings,
  redirectUri: string,
  flow: FlowSecrets,
): Promise<string> {
  return client.buildAuthorizationUrl(configuration, {
    redirect_uri: redirectUri,
    scope: settings.scopes,
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: await client.calculatePKCECodeChallenge(flow.verifier),
    code_challenge_method: "S256",
    // Asks the provider to authenticate again. `auth_time` below proves that it did.
    ...(settings.requireFreshLogin ? { max_age: "1" } : {}),
  }).href;
}

export async function signedInPerson(
  configuration: client.Configuration,
  settings: ProviderSettings,
  callback: URL,
  flow: FlowSecrets,
  now: number,
): Promise<Person> {
  try {
    const tokens = await client.authorizationCodeGrant(configuration, callback, {
      pkceCodeVerifier: flow.verifier,
      expectedState: flow.state,
      expectedNonce: flow.nonce,
      idTokenExpected: true,
    });
    const claims = tokens.claims()!;
    // Never rewritten or hashed: who the person is must be exactly what the provider says.
    if (!keptByHost(claims.sub)) {
      throw new ProviderFailure("invalid", "the host would change this subject");
    }
    let authAt = now;
    if (settings.requireFreshLogin) {
      const authTime = claims.auth_time;
      if (typeof authTime !== "number") {
        throw new ProviderFailure("stale", "no auth_time claim");
      }
      if (authTime < flow.startedAt / 1000 - AUTH_TIME_SKEW_S) {
        throw new ProviderFailure("stale", "auth_time is older than this sign-in");
      }
      authAt = Math.min(authTime * 1000, now);
    }
    let info: Record<string, unknown> = claims;
    // Some providers put groups into the userinfo response only.
    if (
      claims[settings.groupsClaim] === undefined &&
      configuration.serverMetadata().userinfo_endpoint
    ) {
      info = {
        ...(await client.fetchUserInfo(configuration, tokens.access_token, claims.sub)),
        ...claims,
      };
    }
    const label = [info.name, info.preferred_username, info.email, claims.sub].find(
      (value): value is string => typeof value === "string" && value.trim() !== "",
    )!;
    return {
      subject: claims.sub,
      label: label.trim().slice(0, 128),
      groups: groupNames(info[settings.groupsClaim]),
      authAt,
    };
  } catch (error) {
    throw failure(error);
  }
}

/**
 * Whether the provider accepts the client's secret, found out by offering a code that does not
 * exist: a good client is told the grant is invalid, a bad one that the client is.
 */
export async function checkClient(
  configuration: client.Configuration,
  redirectUri: string,
): Promise<{ accepted: boolean | null; detail: string }> {
  const callback = new URL(redirectUri);
  callback.searchParams.set("code", "connection-test");
  callback.searchParams.set("state", "connection-test");
  // Providers that announce it name themselves in every answer, and the library insists.
  callback.searchParams.set("iss", configuration.serverMetadata().issuer);
  try {
    await client.authorizationCodeGrant(configuration, callback, {
      pkceCodeVerifier: client.randomPKCECodeVerifier(),
      expectedState: "connection-test",
    });
    return { accepted: null, detail: "unexpected success" };
  } catch (error) {
    const code = (error as { error?: string }).error;
    if (code === "invalid_grant") return { accepted: true, detail: code };
    if (code === "invalid_client" || code === "unauthorized_client") {
      return { accepted: false, detail: code };
    }
    const result = failure(error);
    // A 401 with a challenge header is how some providers say the secret is wrong.
    const status = (error as { status?: number }).status;
    return { accepted: status === 401 ? false : null, detail: result.detail };
  }
}
