/**
 * The rate-limit key for a client IP address. Only ever use the result as a
 * limiter key: it is not an address.
 *
 * - IPv4 keys as itself.
 * - IPv6 keys as its /64 prefix (`2001:db8:1:2::/64`): one customer is
 *   routinely given a whole /64 (or more), so keying by the full address would
 *   hand them a fresh limiter bucket per request.
 * - IPv4-mapped IPv6 (`::ffff:203.0.113.7`) keys as the IPv4 address.
 * - A zone id (`%eth0`) and square brackets are ignored.
 * - Anything else (missing, or not an IP address) keys as `unknown`, one
 *   shared bucket.
 *
 * apps/toiletmap-client/src/server/rateLimitIpKey.ts is a copy (the client
 * cannot import server code): change both together.
 */
export function rateLimitIpKey(ip: string | null | undefined): string {
  let address = (ip ?? "").trim().toLowerCase();
  if (address.length === 0 || address.length > MAX_ADDRESS_LENGTH) return UNKNOWN_IP_KEY;
  if (address.startsWith("[") && address.endsWith("]")) address = address.slice(1, -1);
  const zone = address.indexOf("%");
  if (zone !== -1) address = address.slice(0, zone);

  const v4 = parseIpv4(address);
  if (v4) return v4.join(".");

  const groups = parseIpv6(address);
  if (!groups) return UNKNOWN_IP_KEY;
  const isIpv4Mapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  if (isIpv4Mapped) {
    return [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join(".");
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":")}::/64`;
}

/** The key for a missing or unparseable address. */
const UNKNOWN_IP_KEY = "unknown";

/** Longer than any IPv6 address with a zone id; longer input is not parsed. */
const MAX_ADDRESS_LENGTH = 100;

/** The four octets of a dotted-decimal IPv4 address, or null. */
function parseIpv4(address: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
  if (!match) return null;
  const octets = match.slice(1).map(Number);
  return octets.every((octet) => octet <= 255) ? octets : null;
}

/** The eight 16-bit groups of an IPv6 address (`::` and a dotted IPv4 tail allowed), or null. */
function parseIpv6(address: string): number[] | null {
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const compressed = halves.length === 2;
  const head = parseIpv6Groups(halves[0], !compressed);
  const tail = compressed ? parseIpv6Groups(halves[1], true) : [];
  if (!head || !tail) return null;
  if (!compressed) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

/** Colon-separated groups; the last may be a dotted IPv4 address (two groups) when allowed. */
function parseIpv6Groups(text: string, allowIpv4Tail: boolean): number[] | null {
  if (text === "") return [];
  const parts = text.split(":");
  const groups: number[] = [];
  for (const [index, part] of parts.entries()) {
    if (/^[0-9a-f]{1,4}$/.test(part)) {
      groups.push(Number.parseInt(part, 16));
      continue;
    }
    const v4 = allowIpv4Tail && index === parts.length - 1 ? parseIpv4(part) : null;
    if (!v4) return null;
    groups.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
  }
  return groups;
}
