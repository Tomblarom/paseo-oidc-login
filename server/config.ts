import { isIP } from "node:net";
import type { Problem } from "../shared/contracts";
import { grantsAdministration, type Config } from "../shared/settings";
import { isLoopbackHost, proxyList } from "./net";
import { readSecretFile } from "./secret";

/** An address people or apps reach: a web address with HTTPS, or HTTP on this machine only. */
export function parseWebAddress(
  value: string,
): { url: URL } | { problem: "missing" | "invalid" | "insecure" } {
  if (!value) return { problem: "missing" };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { problem: "invalid" };
  }
  if (!["http:", "https:"].includes(url.protocol)) return { problem: "invalid" };
  if (url.username || url.password || url.search || url.hash) return { problem: "invalid" };
  if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) return { problem: "insecure" };
  return { url };
}

/** The sign-in address without a trailing slash, and the path prefix the proxy passes through. */
export function publicAddress(value: string): { base: string; prefix: string; origin: string; secure: boolean } | null {
  const parsed = parseWebAddress(value);
  if (!("url" in parsed)) return null;
  const prefix = parsed.url.pathname.replace(/\/+$/, "");
  // The prefix ends up in cookie paths and links, so it stays plain.
  if (!/^(\/[A-Za-z0-9._~-]+)*$/.test(prefix)) return null;
  return {
    base: `${parsed.url.origin}${prefix}`,
    prefix,
    origin: parsed.url.origin,
    secure: parsed.url.protocol === "https:",
  };
}

export function parseDaemonAddress(value: string): { host: string; port: number } | null {
  const match = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9._-]+):(\d{1,5})$/.exec(value);
  if (!match) return null;
  const port = Number(match[2]);
  const host = match[1]!;
  if (port < 1 || port > 65535) return null;
  if (host.startsWith("[") && isIP(host.slice(1, -1)) !== 6) return null;
  return { host, port };
}

const MICROSOFT_HOSTS = [
  "login.microsoftonline.com",
  "login.microsoftonline.us",
  "login.partner.microsoftonline.cn",
  "login.microsoft.com",
  "login.windows.net",
  "sts.windows.net",
];
/** Not one organisation: any, any organisation, and the one all personal accounts are in. */
const SHARED_TENANTS = ["common", "organizations", "consumers", "9188040d-6c67-4c5b-b112-36a304b66dad"];

/**
 * An issuer of Microsoft Entra that others can sign in at with their own directory. `openid-client`
 * accepts whichever tenant the token names there, and group names say nothing about whose groups
 * they are.
 */
function sharedIssuer(url: URL): boolean {
  if (!MICROSOFT_HOSTS.includes(url.hostname.replace(/\.$/, ""))) return false;
  const tenant = url.pathname.split("/").find(Boolean) ?? "";
  return SHARED_TENANTS.includes(tenant.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))).toLowerCase());
}

/** What the settings alone say. Whether the host is ready for links also depends on Paseo. */
export function judgeConfig(config: Config): { problems: Problem[]; warnings: Problem[] } {
  const problems: Problem[] = [];
  const warnings: Problem[] = [];
  const address = parseWebAddress(config.publicUrl);
  if ("problem" in address) problems.push({ code: `publicUrl_${address.problem}` });
  else if (!publicAddress(config.publicUrl)) problems.push({ code: "publicUrl_invalid" });
  const issuer = parseWebAddress(config.issuer);
  if ("problem" in issuer) problems.push({ code: `issuer_${issuer.problem}` });
  else if (sharedIssuer(issuer.url)) problems.push({ code: "issuer_shared" });
  if (!config.clientId) problems.push({ code: "clientId_missing" });
  const secret = readSecretFile(config.clientSecretFile);
  if ("problem" in secret) problems.push({ code: secret.problem });
  const daemon = parseDaemonAddress(config.daemonAddress);
  if (!config.daemonAddress) problems.push({ code: "daemon_missing" });
  else if (!daemon) problems.push({ code: "daemon_invalid" });
  else if (!config.daemonTls && !isLoopbackHost(daemon.host)) warnings.push({ code: "daemon_plaintext" });
  if (!config.scopes.split(/\s+/).includes("openid")) problems.push({ code: "scopes_openid" });
  if (!config.groupsClaim) problems.push({ code: "groupsClaim_missing" });
  if (config.groups.length === 0) problems.push({ code: "groups_none" });
  const names = config.groups.map((mapping) => mapping.group);
  if (new Set(names).size !== names.length) problems.push({ code: "groups_duplicate" });
  const invalid = proxyList(config.trustedProxies).invalid;
  if (invalid.length) problems.push({ code: "proxy_invalid", detail: invalid.join(", ") });
  if (!isIP(config.listenHost) && config.listenHost !== "localhost") {
    problems.push({ code: "listen_invalid" });
  } else if (!isLoopbackHost(config.listenHost)) warnings.push({ code: "listen_network" });
  const admins = config.groups.filter((mapping) => grantsAdministration(mapping.permissions));
  if (admins.length) {
    warnings.push({ code: "owner_mapping", detail: admins.map((mapping) => mapping.group).join(", ") });
  }
  return { problems, warnings };
}
