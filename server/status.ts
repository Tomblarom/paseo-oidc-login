/** What the settings screen shows: what is missing, and whether each address really works. */
import type { Problem } from "../shared/contracts";
import type { Config } from "../shared/settings";
import { judgeConfig, publicAddress } from "./config";
import { isListed, proxyList } from "./net";
import { checkClient, discover, failure, type ProviderSettings } from "./oidc";
import { HEALTH_ANSWER } from "./web";

export function providerSettings(config: Config, secret: string): ProviderSettings {
  const { issuer, clientId, scopes, groupsClaim, requireFreshLogin } = config;
  return { issuer, clientId, scopes, groupsClaim, requireFreshLogin, clientSecret: secret };
}

export async function status(
  config: Config,
  isProtected: () => Promise<boolean>,
  listenerFailure: string | null,
  forwarder: string | null = null,
) {
  const { problems, warnings } = judgeConfig(config);
  if (forwarder && !isListed(proxyList(config.trustedProxies).list, forwarder)) {
    warnings.push({ code: "proxy_untrusted", detail: forwarder });
  }
  if (listenerFailure) problems.push({ code: "listener_failed", detail: listenerFailure });
  // Open access lets callers without credentials in as the owner; a link would then mean nothing.
  if (!(await isProtected().catch(() => false))) problems.push({ code: "access_open" });
  const address = publicAddress(config.publicUrl);
  return {
    ready: problems.length === 0,
    problems: problems satisfies Problem[],
    warnings,
    redirectUri: address ? `${address.base}/callback` : null,
    signInUrl: address ? `${address.base}/` : null,
  };
}

type Check = {
  id: "provider" | "client" | "listener" | "signInAddress" | "daemonAddress";
  result: "ok" | "failed" | "unknown";
  detail?: string;
};

async function get(url: string) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(url, { redirect: "manual", signal: controller.signal });
    return { status: response.status, body: await response.text() };
  } finally {
    clearTimeout(timer);
  }
}

export async function connectionTest(
  config: Config,
  secret: string | null,
  listener: { listening: boolean; failure: string | null },
): Promise<Check[]> {
  const checks: Check[] = [];
  const address = publicAddress(config.publicUrl);
  const codes = judgeConfig(config).problems.map((problem) => problem.code);
  const usable = (...prefixes: string[]) =>
    !codes.some((code) => prefixes.some((prefix) => code.startsWith(prefix)));

  if (secret === null || !usable("issuer_", "clientId_", "secret_")) {
    checks.push({ id: "provider", result: "unknown" }, { id: "client", result: "unknown" });
  } else {
    try {
      const configuration = await discover(providerSettings(config, secret), 8);
      checks.push({ id: "provider", result: "ok" });
      const client = await checkClient(
        configuration,
        `${address?.base ?? "https://unset.invalid"}/callback`,
      );
      checks.push({
        id: "client",
        result: client.accepted === null ? "unknown" : client.accepted ? "ok" : "failed",
        ...(client.accepted ? {} : { detail: client.detail }),
      });
    } catch (error) {
      const result = failure(error);
      checks.push(
        { id: "provider", result: "failed", detail: `${result.kind}: ${result.detail}` },
        { id: "client", result: "unknown" },
      );
    }
  }

  checks.push(
    listener.listening
      ? { id: "listener", result: "ok" }
      : { id: "listener", result: "failed", detail: listener.failure ?? undefined },
  );

  if (!address) checks.push({ id: "signInAddress", result: "unknown" });
  else {
    try {
      const response = await get(`${address.base}/health`);
      const ours = response.status === 200 && response.body === HEALTH_ANSWER;
      checks.push({
        id: "signInAddress",
        result: ours ? "ok" : "failed",
        ...(ours ? {} : { detail: `HTTP ${response.status}` }),
      });
    } catch (error) {
      checks.push({ id: "signInAddress", result: "failed", detail: failure(error).detail });
    }
  }

  if (!usable("daemon_")) checks.push({ id: "daemonAddress", result: "unknown" });
  else {
    try {
      const scheme = config.daemonTls ? "https" : "http";
      const response = await get(`${scheme}://${config.daemonAddress}/api/status`);
      // A protected Paseo host answers 401 without credentials.
      checks.push({
        id: "daemonAddress",
        result: response.status === 401 ? "ok" : "failed",
        ...(response.status === 401 ? {} : { detail: `HTTP ${response.status}` }),
      });
    } catch (error) {
      checks.push({ id: "daemonAddress", result: "failed", detail: failure(error).detail });
    }
  }
  return checks;
}
