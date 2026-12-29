import dns from 'node:dns/promises';
import net from 'node:net';

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
]);

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  const ranges: Array<[string, number]> = [
    ['0.0.0.0', 8],       // Current network
    ['10.0.0.0', 8],      // RFC1918 private
    ['100.64.0.0', 10],   // CGNAT
    ['127.0.0.0', 8],     // Loopback
    ['169.254.0.0', 16],  // Link-local & cloud metadata
    ['172.16.0.0', 12],   // RFC1918 private
    ['192.0.0.0', 24],    // IETF protocol assignments
    ['192.0.2.0', 24],    // TEST-NET-1
    ['192.168.0.0', 16],  // RFC1918 private
    ['198.18.0.0', 15],   // Benchmarking
    ['198.51.100.0', 24], // TEST-NET-2
    ['203.0.113.0', 24],  // TEST-NET-3
    ['224.0.0.0', 4],     // Multicast
    ['240.0.0.0', 4],     // Reserved / broadcast
  ];
  for (const [base, bits] of ranges) {
    const mask = bits === 0 ? 0 : (~((1 << (32 - bits)) - 1)) >>> 0;
    if ((n & mask) === (ipv4ToInt(base) & mask)) {
      return true;
    }
  }
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const version = net.isIP(ip);
  if (version === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    // IPv4-mapped IPv6 address (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
    const v4MappedDotted = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (v4MappedDotted && net.isIP(v4MappedDotted[1]) === 4) {
      return isPrivateOrReservedIpv4(v4MappedDotted[1]);
    }
    const v4MappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (v4MappedHex) {
      const hi = parseInt(v4MappedHex[1], 16);
      const lo = parseInt(v4MappedHex[2], 16);
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedIpv4(dotted);
    }
    // Unique local fc00::/7, link-local fe80::/10, multicast ff00::/8
    const firstHextet = parseInt(ip.split(':')[0] || '0', 16);
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    if ((firstHextet & 0xff00) === 0xff00) return true;
    return false;
  }
  return false;
}

/**
 * Validates and normalizes an external OpenAI-compatible base URL.
 * Examples:
 * - "https://my-kaggle.trycloudflare.com/v1/" -> "https://my-kaggle.trycloudflare.com/v1"
 * - "https://my-colab.ngrok-free.app" -> "https://my-colab.ngrok-free.app/v1"
 * - "https://host.example/v1/chat/completions" -> "https://host.example/v1"
 */
export function normalizeAndValidateCustomBaseUrl(rawInput: string): string {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) {
    throw new UnsafeUrlError('API Base URL is required for a Custom Provider.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new UnsafeUrlError('Enter a valid URL starting with https:// or http:// (for example, https://your-server/v1).');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new UnsafeUrlError('Only https:// and http:// endpoints are supported for Custom Provider.');
  }

  if (parsed.username || parsed.password) {
    throw new UnsafeUrlError('Base URL must not contain embedded username or password credentials.');
  }

  if (parsed.search || parsed.hash) {
    throw new UnsafeUrlError('Base URL must not include query strings or URL fragments.');
  }

  const hostLower = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostLower ||
    BLOCKED_HOSTNAMES.has(hostLower) ||
    hostLower.endsWith('.localhost') ||
    hostLower.endsWith('.local') ||
    hostLower.endsWith('.internal')
  ) {
    throw new UnsafeUrlError(
      'Private, loopback, and internal hostnames are not allowed. Use a public tunnel URL (such as ngrok or Cloudflare Tunnel) for Kaggle/Colab.',
    );
  }

  if (net.isIP(hostLower) !== 0 && isPrivateOrReservedIp(hostLower)) {
    throw new UnsafeUrlError(
      'Private, loopback, and reserved IP addresses are not allowed for Custom Provider URLs.',
    );
  }

  let cleanPath = parsed.pathname.replace(/\/+$/, '');
  // Strip accidental endpoint suffixes if the user pasted the full completions/models URL
  cleanPath = cleanPath.replace(/\/(chat\/completions|completions|models)$/i, '').replace(/\/+$/, '');

  // If no path was provided (e.g., bare tunnel domain), default to OpenAI-compatible /v1
  if (!cleanPath || cleanPath === '') {
    cleanPath = '/v1';
  }

  return `${parsed.origin}${cleanPath}`;
}

/**
 * Performs strict URL syntax validation AND DNS resolution checks to ensure the
 * target hostname does not resolve to any private, loopback, or metadata IP address.
 */
export async function assertSafeCustomBaseUrl(rawInput: string): Promise<string> {
  const normalized = normalizeAndValidateCustomBaseUrl(rawInput);
  const parsed = new URL(normalized);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');

  if (net.isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host)) {
      throw new UnsafeUrlError('Private, loopback, and reserved IP addresses are blocked.');
    }
    return normalized;
  }

  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new UnsafeUrlError(
      `Could not resolve hostname "${host}". Verify the URL is correct and the external server is online.`,
    );
  }

  if (!records || records.length === 0) {
    throw new UnsafeUrlError(`Hostname "${host}" did not resolve to any IP address.`);
  }

  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new UnsafeUrlError(
        `Blocked connection: "${host}" resolves to a private or internal network address.`,
      );
    }
  }

  return normalized;
}
