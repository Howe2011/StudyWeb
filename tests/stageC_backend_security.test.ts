import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  assertSafeAiBaseUrl,
  assertSafeExternalUrl,
  authenticateRequest,
  checkRateLimit,
  HttpSecurityError,
  isPublicIpAddress,
  MAX_BATCH_ITEMS,
  MAX_QUESTION_LEN,
  resetRateLimitsForTests,
  safeExternalFetch,
  sanitizeErrorMessage,
  verifyFirebaseIdToken,
} from '../server/security.ts';
import importUrlHandler from '../api/import/url.ts';
import testKeyHandler from '../api/ai/test-key.ts';
import gradeHandler from '../api/quiz/grade.ts';
import gradeBatchHandler from '../api/quiz/grade-batch.ts';

function toBase64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function makeSignedJwt(
  privateKeyPem: string,
  header: Record<string, unknown>,
  payload: Record<string, unknown>
): string {
  const h = toBase64Url(JSON.stringify(header));
  const p = toBase64Url(JSON.stringify(payload));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${h}.${p}`);
  signer.end();
  const sig = signer.sign(privateKeyPem);
  return `${h}.${p}.${toBase64Url(sig)}`;
}

function createMockRes() {
  let statusCode = 200;
  let jsonBody: unknown = undefined;
  const headers: Record<string, string> = {};
  const res = {
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = String(value);
      return res;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(body: unknown) {
      jsonBody = body;
      return res;
    },
    end() {
      return res;
    },
    getStatus: () => statusCode,
    getJson: () => jsonBody,
    getHeader: (name: string) => headers[name.toLowerCase()],
  };
  return res;
}

test('isPublicIpAddress blocks private, loopback, metadata, multicast, and embedded IPv6 addresses', () => {
  const blocked = [
    '127.0.0.1',
    '127.0.1.1',
    '0.0.0.0',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '224.0.0.1',
    '::',
    '::1',
    'fe80::1',
    'fc00::1',
    'fd12::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '64:ff9b::127.0.0.1',
  ];
  for (const ip of blocked) {
    assert.equal(isPublicIpAddress(ip), false, `Expected ${ip} to be blocked`);
  }

  const allowed = [
    '93.184.216.34',
    '8.8.8.8',
    '2606:2800:220:1:248:1893:25c8:1946',
  ];
  for (const ip of allowed) {
    assert.equal(isPublicIpAddress(ip), true, `Expected ${ip} to be allowed`);
  }
});

test('assertSafeExternalUrl and assertSafeAiBaseUrl reject unsafe schemes, credentials, internal hosts, and DNS failures', async () => {
  const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
  const mixedDns = async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '10.0.0.5', family: 4 },
  ];
  const failingDns = async () => {
    throw new Error('DNS backend unavailable');
  };

  await assert.rejects(
    () => assertSafeExternalUrl('https://user:pass@example.com/notes', { dnsLookup: publicDns }),
    HttpSecurityError
  );
  await assert.rejects(
    () => assertSafeExternalUrl('file:///etc/passwd', { dnsLookup: publicDns }),
    HttpSecurityError
  );
  await assert.rejects(
    () => assertSafeExternalUrl('ftp://example.com/a', { dnsLookup: publicDns }),
    HttpSecurityError
  );
  await assert.rejects(
    () => assertSafeExternalUrl('http://localhost/admin', { dnsLookup: publicDns }),
    HttpSecurityError
  );
  await assert.rejects(
    () => assertSafeExternalUrl('https://printer.local/status', { dnsLookup: publicDns }),
    HttpSecurityError
  );
  await assert.rejects(
    () => assertSafeExternalUrl('https://service.internal/secret', { dnsLookup: publicDns }),
    HttpSecurityError
  );
  await assert.rejects(
    () => assertSafeExternalUrl('http://metadata.google.internal/computeMetadata/v1/', { dnsLookup: publicDns }),
    HttpSecurityError
  );
  await assert.rejects(
    () => assertSafeExternalUrl('http://intranet/dashboard', { dnsLookup: publicDns }),
    HttpSecurityError
  );
  await assert.rejects(
    () => assertSafeExternalUrl('https://example.com', { dnsLookup: failingDns }),
    HttpSecurityError
  );
  await assert.rejects(
    () => assertSafeExternalUrl('https://dual.example.com', { dnsLookup: mixedDns }),
    HttpSecurityError
  );

  // AI base URL enforces HTTPS and blocks query/fragment
  assert.equal(await assertSafeAiBaseUrl('', { dnsLookup: publicDns }), 'https://api.openai.com/v1');
  assert.equal(
    await assertSafeAiBaseUrl('https://api.example.com/v1/', { dnsLookup: publicDns }),
    'https://api.example.com/v1'
  );
  await assert.rejects(
    () => assertSafeAiBaseUrl('http://api.example.com/v1', { dnsLookup: publicDns }),
    HttpSecurityError
  );
  await assert.rejects(
    () => assertSafeAiBaseUrl('https://api.example.com/v1?key=abc', { dnsLookup: publicDns }),
    HttpSecurityError
  );
  await assert.rejects(
    () => assertSafeAiBaseUrl('https://api.example.com/v1#frag', { dnsLookup: publicDns }),
    HttpSecurityError
  );
});

test('safeExternalFetch pins resolved IPs, blocks private redirects, caps redirects, and enforces streaming maxBytes', async () => {
  const seenPinned: string[] = [];
  const publicDns = async (host: string) => {
    if (host === 'safe.example.com' || host === 'redir.example.com') {
      return [{ address: '93.184.216.34', family: 4 }];
    }
    return [{ address: '127.0.0.1', family: 4 }];
  };

  // Pinned IP passed to transport
  const okRes = await safeExternalFetch('https://safe.example.com/page', {
    dnsLookup: publicDns,
    transport: async ({ pinnedAddresses }) => {
      seenPinned.push(pinnedAddresses[0]?.address || '');
      return {
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'text/plain' },
        body: Readable.from(['hello']),
      };
    },
  });
  assert.equal(await okRes.text(), 'hello');
  assert.deepEqual(seenPinned, ['93.184.216.34']);

  // Redirect to private IP blocked
  await assert.rejects(
    () =>
      safeExternalFetch('https://redir.example.com/start', {
        dnsLookup: publicDns,
        transport: async () => ({
          status: 302,
          statusText: 'Found',
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
          body: null,
        }),
      }),
    (err: unknown) => err instanceof HttpSecurityError && err.status === 400
  );

  // Exceeding maxRedirects rejected
  await assert.rejects(
    () =>
      safeExternalFetch('https://redir.example.com/loop', {
        maxRedirects: 2,
        dnsLookup: publicDns,
        transport: async () => ({
          status: 302,
          statusText: 'Found',
          headers: { location: 'https://safe.example.com/loop' },
          body: null,
        }),
      }),
    (err: unknown) => err instanceof HttpSecurityError && err.status === 422
  );

  // Streaming body exceeding maxBytes aborted with 413
  const bigRes = await safeExternalFetch('https://safe.example.com/large', {
    maxBytes: 10,
    dnsLookup: publicDns,
    transport: async () => ({
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'text/plain' },
      body: Readable.from(['123456', '789012345']),
    }),
  });
  await assert.rejects(
    () => bigRes.text(),
    (err: unknown) => err instanceof HttpSecurityError && err.status === 413
  );
});

test('verifyFirebaseIdToken and authenticateRequest enforce RS256 signatures and claims', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const otherPair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const otherPrivPem = otherPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  const projectId = 'study-test-proj';
  const nowSec = 1_750_000_000;
  const getCerts = async () => ({ 'kid-1': pubPem });

  const basePayload = {
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`,
    sub: 'user_123',
    email: 'student@example.com',
    email_verified: true,
    iat: nowSec - 60,
    auth_time: nowSec - 60,
    exp: nowSec + 3600,
  };

  // Valid token
  const validToken = makeSignedJwt(privPem, { alg: 'RS256', kid: 'kid-1' }, basePayload);
  const verified = await verifyFirebaseIdToken(`Bearer ${validToken}`, {
    projectId,
    nowSec,
    getCerts,
  });
  assert.deepEqual(verified, {
    uid: 'user_123',
    email: 'student@example.com',
    emailVerified: true,
    isAnonymous: false,
  });

  // Malformed header
  await assert.rejects(
    () => verifyFirebaseIdToken('Token abc', { projectId, nowSec, getCerts }),
    (err: unknown) => err instanceof HttpSecurityError && err.status === 401
  );

  // Wrong alg (HS256)
  const hsToken = `${toBase64Url(JSON.stringify({ alg: 'HS256', kid: 'kid-1' }))}.${toBase64Url(
    JSON.stringify(basePayload)
  )}.sig`;
  await assert.rejects(
    () => verifyFirebaseIdToken(`Bearer ${hsToken}`, { projectId, nowSec, getCerts }),
    (err: unknown) => err instanceof HttpSecurityError && err.status === 401
  );

  // Wrong signature
  const forgedToken = makeSignedJwt(otherPrivPem, { alg: 'RS256', kid: 'kid-1' }, basePayload);
  await assert.rejects(
    () => verifyFirebaseIdToken(`Bearer ${forgedToken}`, { projectId, nowSec, getCerts }),
    (err: unknown) => err instanceof HttpSecurityError && err.status === 401
  );

  // Expired
  const expiredToken = makeSignedJwt(
    privPem,
    { alg: 'RS256', kid: 'kid-1' },
    { ...basePayload, exp: nowSec - 10 }
  );
  await assert.rejects(
    () => verifyFirebaseIdToken(`Bearer ${expiredToken}`, { projectId, nowSec, getCerts }),
    (err: unknown) => err instanceof HttpSecurityError && err.status === 401
  );

  // Wrong audience
  const wrongAudToken = makeSignedJwt(
    privPem,
    { alg: 'RS256', kid: 'kid-1' },
    { ...basePayload, aud: 'other-project' }
  );
  await assert.rejects(
    () => verifyFirebaseIdToken(`Bearer ${wrongAudToken}`, { projectId, nowSec, getCerts }),
    (err: unknown) => err instanceof HttpSecurityError && err.status === 401
  );

  // Wrong issuer
  const wrongIssToken = makeSignedJwt(
    privPem,
    { alg: 'RS256', kid: 'kid-1' },
    { ...basePayload, iss: 'https://evil.example.com/project' }
  );
  await assert.rejects(
    () => verifyFirebaseIdToken(`Bearer ${wrongIssToken}`, { projectId, nowSec, getCerts }),
    (err: unknown) => err instanceof HttpSecurityError && err.status === 401
  );

  // authenticateRequest required vs optional
  const guestResult = await authenticateRequest({ headers: {} }, { required: false, projectId, nowSec, getCerts });
  assert.equal(guestResult, null);
  await assert.rejects(
    () => authenticateRequest({ headers: {} }, { required: true, projectId, nowSec, getCerts }),
    (err: unknown) => err instanceof HttpSecurityError && err.status === 401
  );
});

test('checkRateLimit enforces window limits and sanitizeErrorMessage redacts secrets', () => {
  resetRateLimitsForTests();
  const t0 = 100_000;
  assert.equal(checkRateLimit('test', 'ip1', 2, 1000, t0).allowed, true);
  assert.equal(checkRateLimit('test', 'ip1', 2, 1000, t0 + 100).allowed, true);
  const blocked = checkRateLimit('test', 'ip1', 2, 1000, t0 + 200);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1);
  assert.equal(checkRateLimit('test', 'ip1', 2, 1000, t0 + 1001).allowed, true);

  const rawMsg =
    'Auth failed: Bearer eyJhbGciOi.abc.def key=AIzaSyDummyKey1234567890123456 sk-abcdef1234567890 xai-1234567890abcdef\nstack trace';
  const cleaned = sanitizeErrorMessage(new Error(rawMsg));
  assert.equal(cleaned.includes('eyJhbGciOi'), false);
  assert.equal(cleaned.includes('AIzaSyDummyKey'), false);
  assert.equal(cleaned.includes('sk-abcdef'), false);
  assert.equal(cleaned.includes('xai-123456'), false);
  assert.equal(cleaned.includes('stack trace'), false);
  assert.ok(cleaned.includes('[redacted]'));
  assert.ok(cleaned.includes('[redacted-key]'));
});

test('Vercel API handlers reject malformed auth tokens, unsafe URLs, and oversized payloads', async () => {
  resetRateLimitsForTests();

  // Bad Bearer token -> 401 on import/url
  {
    const res = createMockRes();
    await importUrlHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer not-a-jwt' },
        body: { url: 'https://example.com' },
      } as never,
      res as never
    );
    assert.equal(res.getStatus(), 401);
  }

  // Unsafe URL -> 400 on import/url
  {
    const res = createMockRes();
    await importUrlHandler(
      {
        method: 'POST',
        headers: {},
        body: { url: 'http://169.254.169.254/latest/meta-data/' },
      } as never,
      res as never
    );
    assert.equal(res.getStatus(), 400);
  }

  // Unsafe BYOK baseUrl -> 400 on ai/test-key
  {
    const res = createMockRes();
    await testKeyHandler(
      {
        method: 'POST',
        headers: {},
        body: {
          byok: {
            provider: 'openai-compatible',
            apiKey: 'sk-test-key-123456789',
            baseUrl: 'http://127.0.0.1:8080/v1',
          },
        },
      } as never,
      res as never
    );
    assert.equal(res.getStatus(), 400);
  }

  // Oversized question -> 413 on quiz/grade
  {
    const res = createMockRes();
    await gradeHandler(
      {
        method: 'POST',
        headers: {},
        body: {
          question: 'Q'.repeat(MAX_QUESTION_LEN + 10),
          officialAnswer: 'A',
          studentAnswer: 'B',
        },
      } as never,
      res as never
    );
    assert.equal(res.getStatus(), 413);
  }

  // Oversized batch -> 413 on quiz/grade-batch
  {
    const res = createMockRes();
    await gradeBatchHandler(
      {
        method: 'POST',
        headers: {},
        body: {
          items: Array.from({ length: MAX_BATCH_ITEMS + 1 }, (_, i) => ({
            id: `item_${i}`,
            question: 'Q?',
            officialAnswer: 'A',
            studentAnswer: 'B',
          })),
        },
      } as never,
      res as never
    );
    assert.equal(res.getStatus(), 413);
  }
});
