import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';

export const FIREBASE_PROJECT_ID =
  process.env.FIREBASE_PROJECT_ID ||
  process.env.VITE_FIREBASE_PROJECT_ID ||
  'study-website-database-12345';

export const MAX_IMPORT_URL_LEN = 2048;
export const MAX_AUTOFORMAT_CHARS = 180_000;
export const MAX_QUESTION_LEN = 2000;
export const MAX_ANSWER_LEN = 2000;
export const MAX_BATCH_ITEMS = 40;
export const MAX_API_KEY_LEN = 512;
export const MAX_FETCH_HTML_BYTES = 5_000_000;
export const MAX_FETCH_JSON_BYTES = 2_000_000;

export class HttpSecurityError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'HttpSecurityError';
    this.status = status;
  }
}

export interface DnsAddressRecord {
  address: string;
  family: number;
}

export type DnsLookupFn = (hostname: string) => Promise<DnsAddressRecord[]>;

export interface RequestLike {
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string | null };
  ip?: string;
}

export interface VerifiedFirebaseUser {
  uid: string;
  email?: string;
  emailVerified: boolean;
  isAnonymous: boolean;
}

export function readHeaderValue(
  headers: RequestLike['headers'],
  name: string
): string {
  if (!headers) return '';
  const target = name.toLowerCase();
  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() !== target) continue;
    if (typeof val === 'string') return val.trim();
    if (Array.isArray(val) && typeof val[0] === 'string') return val[0].trim();
  }
  return '';
}

export function getClientIp(req?: RequestLike): string {
  if (!req) return 'unknown';
  const fwd = readHeaderValue(req.headers, 'x-forwarded-for');
  if (fwd) {
    const first = fwd.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = readHeaderValue(req.headers, 'x-real-ip');
  if (realIp) return realIp;
  if (typeof req.ip === 'string' && req.ip.trim()) return req.ip.trim();
  if (req.socket?.remoteAddress) return req.socket.remoteAddress.trim();
  return 'unknown';
}

export function stripIpDecorations(ip: string): string {
  let clean = String(ip || '').trim();
  if (clean.startsWith('[') && clean.endsWith(']')) {
    clean = clean.slice(1, -1);
  }
  const zoneIdx = clean.indexOf('%');
  if (zoneIdx !== -1) {
    clean = clean.slice(0, zoneIdx);
  }
  return clean;
}

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return null;
    value = ((value << 8) | num) >>> 0;
  }
  return value >>> 0;
}

function isRestrictedIpv4Int(ipInt: number): boolean {
  const a = (ipInt >>> 24) & 0xff;
  const b = (ipInt >>> 16) & 0xff;
  const c = (ipInt >>> 8) & 0xff;

  if (a === 0) return true; // 0.0.0.0/8 ("this network")
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (Loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (Link-local & metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 (6to4 anycast)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (Benchmark)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 Multicast & 240.0.0.0/4 Reserved
  return false;
}

function parseIpv6Groups(ip: string): number[] | null {
  let working = ip.toLowerCase();

  // Convert trailing embedded dotted IPv4 (e.g., ::ffff:127.0.0.1) to 2 hex groups
  const lastColon = working.lastIndexOf(':');
  if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
    const v4Int = ipv4ToUint32(working.slice(lastColon + 1));
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const dblParts = working.split('::');
  if (dblParts.length > 2) return null;

  const parseHalf = (segment: string): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(':');
    const out: number[] = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
      out.push(parseInt(tok, 16));
    }
    return out;
  };

  if (dblParts.length === 1) {
    const groups = parseHalf(dblParts[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseHalf(dblParts[0]);
  const right = parseHalf(dblParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isRestrictedIpv6(ip: string): boolean {
  const groups = parseIpv6Groups(ip);
  if (!groups) return true;

  const allZeroPrefix6 =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0;

  // ::/128 (unspecified) and ::1/128 (loopback) and ::/96 IPv4-compatible
  if (allZeroPrefix6) {
    if (groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) return true;
    const embeddedV4 = ((groups[6] << 16) | groups[7]) >>> 0;
    return isRestrictedIpv4Int(embeddedV4);
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6, both dotted and hex forms)
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    const embeddedV4 = ((groups[6] << 16) | groups[7]) >>> 0;
    return isRestrictedIpv4Int(embeddedV4);
  }

  // 64:ff9b::/96 (NAT64 well-known) and 64:ff9b:1::/48 (NAT64 local)
  if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
    if (groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) {
      const embeddedV4 = ((groups[6] << 16) | groups[7]) >>> 0;
      return isRestrictedIpv4Int(embeddedV4);
    }
    return true;
  }

  // Discard prefix 100::/64
  if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) {
    return true;
  }

  // Teredo (2001::/32), Documentation (2001:db8::/32), ORCHID/Benchmark (2001:2::/48), 6to4 (2002::/16)
  if (groups[0] === 0x2001 && (groups[1] === 0 || groups[1] === 0x0db8 || groups[1] === 0x0002)) {
    return true;
  }
  if (groups[0] === 0x2002) return true;

  // Unique local fc00::/7
  if ((groups[0] & 0xfe00) === 0xfc00) return true;

  // Link-local fe80::/10 and deprecated site-local fec0::/10
  if ((groups[0] & 0xffc0) === 0xfe80 || (groups[0] & 0xffc0) === 0xfec0) return true;

  // Multicast ff00::/8
  if ((groups[0] & 0xff00) === 0xff00) return true;

  return false;
}

export function isPublicIpAddress(rawIp: string): boolean {
  const clean = stripIpDecorations(rawIp);
  const ipType = net.isIP(clean);
  if (ipType === 4) {
    const v4 = ipv4ToUint32(clean);
    return v4 !== null && !isRestrictedIpv4Int(v4);
  }
  if (ipType === 6) {
    return !isRestrictedIpv6(clean);
  }
  return false;
}

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.local',
  '.localhost',
  '.internal',
  '.localdomain',
  '.home.arpa',
  '.intranet',
];

const BLOCKED_EXACT_HOSTS = new Set([
  'localhost',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

async function defaultDnsLookup(hostname: string): Promise<DnsAddressRecord[]> {
  const records = await dns.lookup(hostname, { all: true });
  return records.map((r) => ({ address: r.address, family: r.family }));
}

export interface ValidatedExternalTarget {
  url: URL;
  pinnedAddresses: DnsAddressRecord[];
}

export async function assertSafeExternalUrl(
  rawUrl: string,
  opts?: {
    requireHttps?: boolean;
    dnsLookup?: DnsLookupFn;
    invalidMessage?: string;
  }
): Promise<ValidatedExternalTarget> {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > MAX_IMPORT_URL_LEN) {
    throw new HttpSecurityError(
      opts?.invalidMessage || 'Please enter a valid web URL starting with https:// or http://.',
      400
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpSecurityError(
      opts?.invalidMessage || 'Please enter a valid web URL starting with https:// or http://.',
      400
    );
  }

  if (opts?.requireHttps) {
    if (parsed.protocol !== 'https:') {
      throw new HttpSecurityError('Custom API endpoints must use https://.', 400);
    }
  } else if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new HttpSecurityError('Only http:// and https:// URLs are supported.', 400);
  }

  if (parsed.username || parsed.password) {
    throw new HttpSecurityError('URLs with embedded credentials are not allowed.', 400);
  }

  const host = stripIpDecorations(parsed.hostname.toLowerCase()).replace(/\.+$/, '');
  if (!host) {
    throw new HttpSecurityError('URL hostname is missing.', 400);
  }

  if (
    BLOCKED_EXACT_HOSTS.has(host) ||
    BLOCKED_HOSTNAME_SUFFIXES.some((suf) => host.endsWith(suf))
  ) {
    throw new HttpSecurityError('Local or internal URLs cannot be fetched.', 400);
  }

  const literalIpFamily = net.isIP(host);
  if (literalIpFamily) {
    if (!isPublicIpAddress(host)) {
      throw new HttpSecurityError('Private or restricted network addresses are not allowed.', 400);
    }
    return {
      url: parsed,
      pinnedAddresses: [{ address: host, family: literalIpFamily }],
    };
  }

  if (!host.includes('.')) {
    throw new HttpSecurityError('Single-label internal hostnames are not allowed.', 400);
  }

  const lookupFn = opts?.dnsLookup || defaultDnsLookup;
  let records: DnsAddressRecord[];
  try {
    records = await lookupFn(host);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ENODATA') {
      throw new HttpSecurityError(
        `Could not find website "${host}". Check the URL spelling and try again.`,
        400
      );
    }
    throw new HttpSecurityError(
      `Could not verify DNS resolution for "${host}".`,
      400
    );
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new HttpSecurityError(`Could not find website "${host}".`, 400);
  }

  if (records.some((r) => !isPublicIpAddress(r.address))) {
    throw new HttpSecurityError('This host resolves to a restricted private address.', 400);
  }

  return {
    url: parsed,
    pinnedAddresses: records,
  };
}

export async function assertSafeAiBaseUrl(
  rawBaseUrl?: string,
  opts?: { dnsLookup?: DnsLookupFn }
): Promise<string> {
  const defaultBase = 'https://api.openai.com/v1';
  const candidate = String(rawBaseUrl || '').trim();
  if (!candidate) return defaultBase;

  const clean = candidate.replace(/\/+$/, '');
  const { url } = await assertSafeExternalUrl(clean, {
    requireHttps: true,
    dnsLookup: opts?.dnsLookup,
    invalidMessage: 'Custom API Base URL must be a valid https:// URL.',
  });

  if (url.search || url.hash) {
    throw new HttpSecurityError('Custom API Base URL cannot include query strings or fragments.', 400);
  }

  return clean;
}

export interface SafeFetchTransportResponse {
  status: number;
  statusText: string;
  headers: Record<string, string | string[] | undefined>;
  body: AsyncIterable<Buffer | Uint8Array | string> | Readable | null;
}

export type SafeFetchTransport = (params: {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body?: string;
  pinnedAddresses: DnsAddressRecord[];
  signal: AbortSignal;
}) => Promise<SafeFetchTransportResponse>;

export interface SafeFetchResult {
  ok: boolean;
  status: number;
  statusText: string;
  url: string;
  headers: {
    get(name: string): string | null;
  };
  body: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}

function defaultSafeTransport(params: {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body?: string;
  pinnedAddresses: DnsAddressRecord[];
  signal: AbortSignal;
}): Promise<SafeFetchTransportResponse> {
  return new Promise((resolve, reject) => {
    const isHttps = params.url.protocol === 'https:';
    const lib = isHttps ? https : http;
    const primary = params.pinnedAddresses[0];
    if (!primary) {
      reject(new HttpSecurityError('No verified IP address available for host.', 400));
      return;
    }

    const expectedHost = stripIpDecorations(params.url.hostname.toLowerCase());
    const lookup: http.AgentOptions['lookup'] = (hostname, options, cb) => {
      const normalized = stripIpDecorations(String(hostname || '').toLowerCase());
      if (normalized !== expectedHost) {
        cb(new HttpSecurityError('DNS host mismatch prevented.', 400), '', 4);
        return;
      }
      if ((options as { all?: boolean } | undefined)?.all) {
        (cb as unknown as (err: Error | null, addrs: Array<{ address: string; family: number }>) => void)(
          null,
          params.pinnedAddresses.map((r) => ({
            address: stripIpDecorations(r.address),
            family: r.family === 6 ? 6 : 4,
          }))
        );
        return;
      }
      cb(null, stripIpDecorations(primary.address), primary.family === 6 ? 6 : 4);
    };

    const req = lib.request(
      params.url,
      {
        method: params.method,
        headers: params.headers,
        lookup,
      },
      (res) => {
        resolve({
          status: res.statusCode || 500,
          statusText: res.statusMessage || '',
          headers: res.headers as Record<string, string | string[] | undefined>,
          body: res,
        });
      }
    );

    const onAbort = () => {
      const abortErr = new Error('The operation was aborted.');
      abortErr.name = 'AbortError';
      req.destroy(abortErr);
      reject(abortErr);
    };

    if (params.signal.aborted) {
      onAbort();
      return;
    }
    params.signal.addEventListener('abort', onAbort, { once: true });

    req.on('error', (err) => {
      params.signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    req.on('close', () => {
      params.signal.removeEventListener('abort', onAbort);
    });

    if (params.body !== undefined) {
      req.write(params.body);
    }
    req.end();
  });
}

function readTransportHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | null {
  const target = name.toLowerCase();
  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() !== target) continue;
    if (typeof val === 'string') return val;
    if (Array.isArray(val) && val.length > 0) return val.join(', ');
  }
  return null;
}

function wrapLimitedBodyStream(
  source: AsyncIterable<Buffer | Uint8Array | string> | Readable | null,
  maxBytes: number
): {
  stream: ReadableStream<Uint8Array> | null;
  readAllText: () => Promise<string>;
} {
  if (!source) {
    return {
      stream: null,
      readAllText: async () => '',
    };
  }

  let consumed = false;
  let totalBytes = 0;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const rawChunk of source) {
          const buf =
            typeof rawChunk === 'string'
              ? Buffer.from(rawChunk, 'utf8')
              : rawChunk instanceof Uint8Array
              ? rawChunk
              : Buffer.from(rawChunk);
          totalBytes += buf.byteLength;
          if (totalBytes > maxBytes) {
            if (typeof (source as Readable).destroy === 'function') {
              (source as Readable).destroy();
            }
            controller.error(
              new HttpSecurityError(
                `Response exceeded maximum allowed size (${Math.round(maxBytes / 1000000)}MB).`,
                413
              )
            );
            return;
          }
          controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
        }
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
    cancel() {
      if (typeof (source as Readable).destroy === 'function') {
        (source as Readable).destroy();
      }
    },
  });

  const readAllText = async (): Promise<string> => {
    if (consumed) {
      throw new Error('Response body already consumed.');
    }
    consumed = true;
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let byteLen = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        byteLen += value.byteLength;
        chunks.push(value);
      }
    }
    return Buffer.concat(chunks, byteLen).toString('utf8');
  };

  return { stream, readAllText };
}

export async function safeExternalFetch(
  rawUrl: string,
  opts?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    maxBytes?: number;
    maxRedirects?: number;
    requireHttps?: boolean;
    signal?: AbortSignal;
    dnsLookup?: DnsLookupFn;
    transport?: SafeFetchTransport;
  }
): Promise<SafeFetchResult> {
  const timeoutMs = opts?.timeoutMs ?? 12_000;
  const maxBytes = opts?.maxBytes ?? MAX_FETCH_HTML_BYTES;
  const maxRedirects = opts?.maxRedirects ?? 4;
  const transport = opts?.transport || defaultSafeTransport;

  const combinedSignal = opts?.signal
    ? AbortSignal.any([opts.signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);

  let currentUrl = rawUrl;
  let method = (opts?.method || 'GET').toUpperCase();
  let body = opts?.body;
  const baseHeaders = { ...(opts?.headers || {}) };

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = await assertSafeExternalUrl(currentUrl, {
      requireHttps: opts?.requireHttps,
      dnsLookup: opts?.dnsLookup,
    });

    const response = await transport({
      url: validated.url,
      method,
      headers: baseHeaders,
      body,
      pinnedAddresses: validated.pinnedAddresses,
      signal: combinedSignal,
    });

    const status = response.status;
    if (status >= 300 && status < 400) {
      if (typeof (response.body as Readable | null)?.destroy === 'function') {
        (response.body as Readable).destroy();
      }
      const location = readTransportHeader(response.headers, 'location');
      if (!location) {
        throw new HttpSecurityError('Redirect response missing Location header.', 422);
      }
      if (hop === maxRedirects) {
        throw new HttpSecurityError('Too many redirects while fetching external URL.', 422);
      }
      const nextUrl = new URL(location, validated.url).toString();
      if (status === 301 || status === 302 || status === 303) {
        method = 'GET';
        body = undefined;
      }
      currentUrl = nextUrl;
      continue;
    }

    const contentLengthHeader = readTransportHeader(response.headers, 'content-length');
    if (contentLengthHeader) {
      const declaredLen = Number(contentLengthHeader);
      if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
        if (typeof (response.body as Readable | null)?.destroy === 'function') {
          (response.body as Readable).destroy();
        }
        throw new HttpSecurityError(
          `Response exceeded maximum allowed size (${Math.round(maxBytes / 1000000)}MB).`,
          413
        );
      }
    }

    const { stream, readAllText } = wrapLimitedBodyStream(response.body, maxBytes);
    let cachedTextPromise: Promise<string> | null = null;
    const text = () => {
      if (!cachedTextPromise) cachedTextPromise = readAllText();
      return cachedTextPromise;
    };

    return {
      ok: status >= 200 && status < 300,
      status,
      statusText: response.statusText,
      url: validated.url.toString(),
      headers: {
        get: (name: string) => readTransportHeader(response.headers, name),
      },
      body: stream,
      text,
      async json<T = unknown>() {
        const raw = await text();
        return JSON.parse(raw) as T;
      },
    };
  }

  throw new HttpSecurityError('Too many redirects while fetching external URL.', 422);
}

// ============================================================================
// Firebase ID Token Verification (RS256 against Google SecureToken X.509 Certs)
// ============================================================================

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

async function fetchGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedCerts && cachedCerts.expiresAt > now) {
    return cachedCerts.certs;
  }

  let res: Response;
  try {
    res = await fetch(GOOGLE_CERTS_URL, {
      method: 'GET',
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new HttpSecurityError(
      'Temporarily unable to verify sign-in credentials. Please retry shortly.',
      503
    );
  }
  if (!res.ok) {
    throw new HttpSecurityError('Failed to retrieve Firebase authentication certificates.', 503);
  }

  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlSec = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) : 3600;
  let certs: Record<string, string>;
  try {
    certs = (await res.json()) as Record<string, string>;
  } catch {
    throw new HttpSecurityError('Invalid Firebase authentication certificate payload.', 503);
  }
  if (!certs || typeof certs !== 'object') {
    throw new HttpSecurityError('Invalid Firebase authentication certificate payload.', 503);
  }

  cachedCerts = {
    certs,
    expiresAt: now + ttlSec * 1000,
  };
  return certs;
}

function decodeBase64Url(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const pad = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(pad), 'base64');
}

export async function verifyFirebaseIdToken(
  authHeader: string,
  opts?: {
    projectId?: string;
    nowSec?: number;
    getCerts?: (forceRefresh?: boolean) => Promise<Record<string, string>>;
  }
): Promise<VerifiedFirebaseUser | null> {
  const trimmed = String(authHeader || '').trim();
  if (!trimmed) return null;

  const match = trimmed.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    throw new HttpSecurityError('Invalid Authorization header format.', 401);
  }

  const token = match[1].trim();
  const segments = token.split('.');
  if (segments.length !== 3 || segments.some((s) => !s)) {
    throw new HttpSecurityError('Malformed authentication token.', 401);
  }

  let header: { alg?: string; kid?: string };
  let payload: Record<string, unknown>;
  let signatureBytes: Buffer;
  try {
    header = JSON.parse(decodeBase64Url(segments[0]).toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    payload = JSON.parse(decodeBase64Url(segments[1]).toString('utf8')) as Record<string, unknown>;
    signatureBytes = decodeBase64Url(segments[2]);
  } catch {
    throw new HttpSecurityError('Malformed authentication token.', 401);
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    throw new HttpSecurityError('Unsupported authentication token algorithm.', 401);
  }

  const getCerts = opts?.getCerts || fetchGooglePublicCerts;
  let certs = await getCerts(false);
  let certPem = certs[header.kid];
  if (!certPem) {
    certs = await getCerts(true);
    certPem = certs[header.kid];
  }
  if (!certPem) {
    throw new HttpSecurityError('Authentication token key ID is invalid or expired.', 401);
  }

  const signedContent = `${segments[0]}.${segments[1]}`;
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(signedContent);
  verifier.end();

  let sigValid = false;
  try {
    sigValid = verifier.verify(certPem, signatureBytes);
  } catch {
    sigValid = false;
  }
  if (!sigValid) {
    throw new HttpSecurityError('Invalid authentication token signature.', 401);
  }

  const projectId = opts?.projectId || FIREBASE_PROJECT_ID;
  const nowSec = opts?.nowSec ?? Math.floor(Date.now() / 1000);
  const exp = Number(payload.exp);
  const iat = Number(payload.iat);
  const authTime = payload.auth_time !== undefined ? Number(payload.auth_time) : iat;
  const sub = typeof payload.sub === 'string' ? payload.sub : '';
  const aud = typeof payload.aud === 'string' ? payload.aud : '';
  const iss = typeof payload.iss === 'string' ? payload.iss : '';

  if (!Number.isFinite(exp) || exp <= nowSec) {
    throw new HttpSecurityError('Authentication token has expired.', 401);
  }
  if (!Number.isFinite(iat) || iat > nowSec + 300) {
    throw new HttpSecurityError('Authentication token issued-at timestamp is invalid.', 401);
  }
  if (!Number.isFinite(authTime) || authTime > nowSec + 300) {
    throw new HttpSecurityError('Authentication token auth_time is invalid.', 401);
  }
  if (aud !== projectId) {
    throw new HttpSecurityError('Authentication token audience mismatch.', 401);
  }
  if (iss !== `https://securetoken.google.com/${projectId}`) {
    throw new HttpSecurityError('Authentication token issuer mismatch.', 401);
  }
  if (!sub || sub.length > 128) {
    throw new HttpSecurityError('Authentication token subject is missing.', 401);
  }

  const firebaseMeta =
    payload.firebase && typeof payload.firebase === 'object'
      ? (payload.firebase as { sign_in_provider?: string })
      : {};

  return {
    uid: sub,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    emailVerified: Boolean(payload.email_verified),
    isAnonymous: firebaseMeta.sign_in_provider === 'anonymous',
  };
}

export async function authenticateRequest(
  req: RequestLike,
  opts?: {
    required?: boolean;
    projectId?: string;
    nowSec?: number;
    getCerts?: (forceRefresh?: boolean) => Promise<Record<string, string>>;
  }
): Promise<VerifiedFirebaseUser | null> {
  const authHeader = readHeaderValue(req.headers, 'authorization');
  if (!authHeader) {
    if (opts?.required) {
      throw new HttpSecurityError('Sign in to access this feature.', 401);
    }
    return null;
  }
  return verifyFirebaseIdToken(authHeader, opts);
}

// ============================================================================
// Bounded In-Memory Rate Limiter & Input Sanitization
// ============================================================================

const MAX_RATE_LIMIT_ENTRIES = 5000;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function resetRateLimitsForTests(): void {
  rateBuckets.clear();
}

export function checkRateLimit(
  scope: string,
  subjectKey: string,
  limit: number,
  windowMs: number,
  nowMs = Date.now()
): { allowed: boolean; retryAfterSec: number; remaining: number } {
  const key = `${scope}:${subjectKey}`;
  if (rateBuckets.size >= MAX_RATE_LIMIT_ENTRIES) {
    for (const [k, entry] of rateBuckets.entries()) {
      if (entry.resetAt <= nowMs) rateBuckets.delete(k);
    }
    if (rateBuckets.size >= MAX_RATE_LIMIT_ENTRIES) {
      const oldest = rateBuckets.keys().next().value;
      if (oldest) rateBuckets.delete(oldest);
    }
  }

  const existing = rateBuckets.get(key);
  if (!existing || existing.resetAt <= nowMs) {
    rateBuckets.set(key, { count: 1, resetAt: nowMs + windowMs });
    return {
      allowed: true,
      retryAfterSec: Math.ceil(windowMs / 1000),
      remaining: Math.max(0, limit - 1),
    };
  }

  if (existing.count >= limit) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - nowMs) / 1000)),
      remaining: 0,
    };
  }

  existing.count += 1;
  return {
    allowed: true,
    retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - nowMs) / 1000)),
    remaining: Math.max(0, limit - existing.count),
  };
}

export function sanitizeErrorMessage(
  err: unknown,
  fallback = 'Request failed.'
): string {
  const raw = err instanceof Error ? err.message : String(err || fallback);
  const redacted = raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '[redacted-key]')
    .replace(/\b(?:sk|xai)-[A-Za-z0-9_-]{12,}/g, '[redacted-key]')
    .split('\n')[0]
    .trim();
  return (redacted || fallback).slice(0, 260);
}
