import { BlockList, isIP, isIPv4, isIPv6 } from "node:net";

/** `::ffff:192.0.2.1` is the same machine as `192.0.2.1`. */
export function plainAddress(address: string): string {
  return address.startsWith("::ffff:") && isIPv4(address.slice(7)) ? address.slice(7) : address;
}

export function isLoopbackHost(host: string): boolean {
  const name = plainAddress(host.toLowerCase().replace(/^\[|\]$/g, ""));
  return name === "localhost" || name === "::1" || (isIPv4(name) && name.startsWith("127."));
}

/** Parses `192.0.2.1`, `192.0.2.0/24`, `2001:db8::/48`. Returns the entries it could not read. */
export function proxyList(entries: readonly string[]): { list: BlockList; invalid: string[] } {
  const list = new BlockList();
  const invalid: string[] = [];
  for (const entry of entries) {
    const [address = "", prefix, extra] = entry.trim().split("/");
    const family = isIP(address);
    const bits = prefix === undefined ? null : Number(prefix);
    const maxBits = family === 4 ? 32 : 128;
    if (
      !family ||
      extra !== undefined ||
      (bits !== null && (!/^\d+$/.test(prefix!) || bits < 1 || bits > maxBits))
    ) {
      invalid.push(entry);
      continue;
    }
    const type = family === 4 ? "ipv4" : "ipv6";
    if (bits === null) list.addAddress(address, type);
    else list.addSubnet(address, bits, type);
  }
  return { list, invalid };
}

export const isListed = (list: BlockList, address: string) => {
  const plain = plainAddress(address);
  return isIP(plain) !== 0 && list.check(plain, isIPv6(plain) ? "ipv6" : "ipv4");
};

/**
 * Who is calling, for the rate limit. Forwarding headers count only when the connection comes from a
 * trusted proxy, and only up to the first address that is not one.
 */
export function clientAddress(
  remote: string,
  forwardedFor: string | undefined,
  trusted: BlockList,
): string {
  let current = plainAddress(remote);
  if (!forwardedFor || !isListed(trusted, current)) return current;
  const chain = forwardedFor.split(",").map((part) => plainAddress(part.trim()));
  for (let index = chain.length - 1; index >= 0; index--) {
    const next = chain[index]!;
    if (!isIP(next)) break;
    current = next;
    if (!isListed(trusted, current)) break;
  }
  return current;
}

/** One IPv6 customer usually holds a whole /64, so it counts as one caller. */
export function rateKey(address: string): string {
  if (!isIPv6(address)) return address;
  const [head = "", tail] = address.split("%")[0]!.split("::");
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    const rest = tail ? tail.split(":") : [];
    while (groups.length + rest.length < 8) groups.push("0");
    groups.push(...rest);
  }
  return `${groups
    .slice(0, 4)
    .map((group) => parseInt(group, 16).toString(16))
    .join(":")}::/64`;
}

/** What an address answers, without following it elsewhere. */
export async function get(url: string, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { redirect: "manual", signal: controller.signal });
    return { status: response.status, body: await response.text() };
  } finally {
    clearTimeout(timer);
  }
}
