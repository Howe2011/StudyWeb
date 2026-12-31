/**
 * Modular server-side AI provider architecture for StudyWeb AI Workspace.
 *
 * Security & Compliance invariants:
 * - API keys live strictly server-side (never exposed to browser JS, localStorage,
 *   Firebase documents, or API responses).
 * - Requires authenticated Firebase users on chat and usage endpoints so shared
 *   server-side credentials cannot be consumed by unauthenticated visitors.
 * - Enforces rate limiting AND daily/monthly usage budgets server-side per uid.
 * - Cancels upstream generation on RESPONSE disconnection (res.on('close') when
 *   !res.writableEnded), NOT IncomingMessage close.
 * - Validates structured artifacts emitted by providers before streaming.
 * - COMPLIANCE GATE: Google's published Gemini API terms impose age and audience
 *   restrictions. This module does NOT activate or read process.env.GEMINI_API_KEY
 *   for the student-facing AI workspace. The Gemini adapter remains isolated and
 *   disabled until the application owner establishes that the intended use is permitted.
 * - Text-only assistant: rejects non-text modalities, image uploads, audio, or agent tools.
 */

import type { Express, Request, Response } from 'express';
import {
  AssistantArtifactMode,
  validateStructuredArtifact,
} from '../src/lib/assistantArtifactSchema.ts';
import {
  HttpSecurityError,
  VerifiedFirebaseUser,
  authenticateRequest,
  checkRateLimit,
  getClientIp,
} from './security.ts';

export type AssistantProviderId = 'gemini' | 'openai' | 'anthropic' | 'custom';

export type AssistantProviderStatusState =
  | 'disabled_compliance'
  | 'not_configured'
  | 'ready'
  | 'error';

export type AssistantImplementationState =
  | 'compliance_disabled'
  | 'placeholder'
  | 'implemented';

export type QuotaExposureKind = 'none' | 'headers' | 'api';

export interface AssistantProviderDescriptor {
  id: AssistantProviderId;
  displayName: string;
  implementationState: AssistantImplementationState;
  status: AssistantProviderStatusState;
  statusMessage: string;
  serverKeyConfigured: boolean;
  supportsStreaming: boolean;
  supportsStructuredArtifacts: boolean;
  quotaExposure: QuotaExposureKind;
  externalDashboardUrl: string;
  defaultModel: string | null;
  availableModels: Array<{
    id: string;
    label: string;
    inputCostPerMillionUsd: number | null;
    outputCostPerMillionUsd: number | null;
  }>;
  complianceNote?: string;
}

export interface AssistantChatPayloadMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface AssistantRateLimitInfo {
  requestsRemaining: number | null;
  requestsLimit: number | null;
  tokensRemaining: number | null;
  tokensLimit: number | null;
  resetAt: string | null;
}

export interface AssistantProviderAdapter {
  id: AssistantProviderId;
  getSafeDescriptor(): AssistantProviderDescriptor;
  streamChat(params: {
    model: string;
    messages: AssistantChatPayloadMessage[];
    instructions?: string;
    artifactMode?: AssistantArtifactMode;
    signal: AbortSignal;
    onDelta: (text: string) => void;
    onArtifact?: (rawArtifact: unknown) => void;
  }): Promise<{
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    rateLimit: AssistantRateLimitInfo | null;
  }>;
}

export interface ServerUsageLimits {
  dailyRequestsLimit: number;
  dailyTokensLimit: number;
  monthlyTokensLimit: number;
}

export interface ServerUsageBucket {
  attemptedRequests: number;
  successfulRequests: number;
  failedRequests: number;
  abortedRequests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface ServerUsageRecord {
  uid: string;
  timezone: 'UTC';
  limits: ServerUsageLimits;
  dailyKey: string;
  monthlyKey: string;
  today: ServerUsageBucket;
  month: ServerUsageBucket;
  providerReportedQuota: AssistantRateLimitInfo | null;
}

export interface ServerUsageLedger {
  checkBudget(uid: string, now?: Date): {
    allowed: boolean;
    reason?: 'daily_requests' | 'daily_tokens' | 'monthly_tokens';
    message?: string;
    snapshot: ServerUsageRecord;
  };
  recordAttempt(uid: string, now?: Date): void;
  recordSuccess(
    uid: string,
    usage: {
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
      rateLimit: AssistantRateLimitInfo | null;
    },
    now?: Date
  ): void;
  recordFailure(uid: string, aborted: boolean, now?: Date): void;
  getSnapshot(uid: string, now?: Date): ServerUsageRecord;
}

function readPositiveIntEnv(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function getDefaultServerUsageLimits(): ServerUsageLimits {
  return {
    dailyRequestsLimit: readPositiveIntEnv('ASSISTANT_DAILY_REQUEST_LIMIT', 50),
    dailyTokensLimit: readPositiveIntEnv('ASSISTANT_DAILY_TOKEN_LIMIT', 100_000),
    monthlyTokensLimit: readPositiveIntEnv('ASSISTANT_MONTHLY_TOKEN_LIMIT', 1_500_000),
  };
}

function emptyServerBucket(): ServerUsageBucket {
  return {
    attemptedRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    abortedRequests: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };
}

/**
 * Bounded per-UID server-side usage ledger (enforces actual daily/monthly limits).
 * NOTE: In-memory per server instance; swap for Redis/Firestore-backed store in
 * multi-instance production deployments without changing the ServerUsageLedger contract.
 */
export function createInMemoryServerUsageLedger(
  limitsOverride?: Partial<ServerUsageLimits>
): ServerUsageLedger {
  const MAX_USERS = 10_000;
  const dailyMap = new Map<string, ServerUsageBucket>();
  const monthlyMap = new Map<string, ServerUsageBucket>();
  const quotaMap = new Map<string, AssistantRateLimitInfo | null>();

  const getLimits = (): ServerUsageLimits => {
    const base = getDefaultServerUsageLimits();
    return {
      dailyRequestsLimit: limitsOverride?.dailyRequestsLimit ?? base.dailyRequestsLimit,
      dailyTokensLimit: limitsOverride?.dailyTokensLimit ?? base.dailyTokensLimit,
      monthlyTokensLimit: limitsOverride?.monthlyTokensLimit ?? base.monthlyTokensLimit,
    };
  };

  const getKeys = (now = new Date()) => {
    const iso = now.toISOString();
    return { dailyKey: iso.slice(0, 10), monthlyKey: iso.slice(0, 7) };
  };

  const getOrCreate = (map: Map<string, ServerUsageBucket>, key: string): ServerUsageBucket => {
    let bucket = map.get(key);
    if (!bucket) {
      if (map.size >= MAX_USERS) {
        const oldest = map.keys().next().value;
        if (oldest) map.delete(oldest);
      }
      bucket = emptyServerBucket();
      map.set(key, bucket);
    }
    return bucket;
  };

  const getSnapshot = (uid: string, now = new Date()): ServerUsageRecord => {
    const { dailyKey, monthlyKey } = getKeys(now);
    const today = dailyMap.get(`${uid}:${dailyKey}`) ?? emptyServerBucket();
    const month = monthlyMap.get(`${uid}:${monthlyKey}`) ?? emptyServerBucket();
    return {
      uid,
      timezone: 'UTC',
      limits: getLimits(),
      dailyKey,
      monthlyKey,
      today: { ...today },
      month: { ...month },
      providerReportedQuota: quotaMap.get(uid) ?? null,
    };
  };

  return {
    getSnapshot,
    checkBudget(uid: string, now = new Date()) {
      const snapshot = getSnapshot(uid, now);
      if (snapshot.today.attemptedRequests >= snapshot.limits.dailyRequestsLimit) {
        return {
          allowed: false,
          reason: 'daily_requests',
          message: `Daily server request limit reached (${snapshot.limits.dailyRequestsLimit}/day). Try again tomorrow (UTC).`,
          snapshot,
        };
      }
      if (snapshot.today.totalTokens >= snapshot.limits.dailyTokensLimit) {
        return {
          allowed: false,
          reason: 'daily_tokens',
          message: `Daily server token budget reached (${snapshot.limits.dailyTokensLimit.toLocaleString()} tokens/day). Try again tomorrow (UTC).`,
          snapshot,
        };
      }
      if (snapshot.month.totalTokens >= snapshot.limits.monthlyTokensLimit) {
        return {
          allowed: false,
          reason: 'monthly_tokens',
          message: `Monthly server token budget reached (${snapshot.limits.monthlyTokensLimit.toLocaleString()} tokens/month).`,
          snapshot,
        };
      }
      return { allowed: true, snapshot };
    },
    recordAttempt(uid: string, now = new Date()) {
      const { dailyKey, monthlyKey } = getKeys(now);
      getOrCreate(dailyMap, `${uid}:${dailyKey}`).attemptedRequests += 1;
      getOrCreate(monthlyMap, `${uid}:${monthlyKey}`).attemptedRequests += 1;
    },
    recordSuccess(uid, usage, now = new Date()) {
      const { dailyKey, monthlyKey } = getKeys(now);
      const d = getOrCreate(dailyMap, `${uid}:${dailyKey}`);
      const m = getOrCreate(monthlyMap, `${uid}:${monthlyKey}`);
      const inTok = Math.max(0, Math.round(usage.inputTokens));
      const outTok = Math.max(0, Math.round(usage.outputTokens));
      const totTok = Math.max(0, Math.round(usage.totalTokens || inTok + outTok));
      d.successfulRequests += 1;
      d.inputTokens += inTok;
      d.outputTokens += outTok;
      d.totalTokens += totTok;
      m.successfulRequests += 1;
      m.inputTokens += inTok;
      m.outputTokens += outTok;
      m.totalTokens += totTok;
      if (usage.rateLimit !== undefined) {
        quotaMap.set(uid, usage.rateLimit);
      }
    },
    recordFailure(uid, aborted, now = new Date()) {
      const { dailyKey, monthlyKey } = getKeys(now);
      const d = getOrCreate(dailyMap, `${uid}:${dailyKey}`);
      const m = getOrCreate(monthlyMap, `${uid}:${monthlyKey}`);
      if (aborted) {
        d.abortedRequests += 1;
        m.abortedRequests += 1;
      } else {
        d.failedRequests += 1;
        m.failedRequests += 1;
      }
    },
  };
}

const MAX_MESSAGES = 60;
const MAX_MESSAGE_CHARS = 32_000;
const MAX_INSTRUCTIONS_CHARS = 12_000;

/**
 * Isolated Gemini adapter — strictly DISABLED under the owner compliance gate.
 * Does NOT read or call process.env.GEMINI_API_KEY and makes zero outbound API requests.
 */
const geminiComplianceDisabledAdapter: AssistantProviderAdapter = {
  id: 'gemini',
  getSafeDescriptor() {
    return {
      id: 'gemini',
      displayName: 'Google Gemini API',
      implementationState: 'compliance_disabled',
      status: 'disabled_compliance',
      statusMessage:
        'Disabled pending compliance review. Google’s published Gemini API terms include age and audience restrictions that must be verified for student-facing use before activation.',
      serverKeyConfigured: false,
      supportsStreaming: true,
      supportsStructuredArtifacts: true,
      quotaExposure: 'none',
      externalDashboardUrl: 'https://aistudio.google.com/usage',
      defaultModel: null,
      availableModels: [],
      complianceNote:
        'Do not activate for student-facing chat until the application owner confirms permitted age/audience eligibility under Google’s terms. A paid key or popup confirmation does not waive those restrictions.',
    };
  },
  async streamChat() {
    throw Object.assign(
      new Error(
        'The Gemini provider is isolated and disabled pending owner compliance verification under Google’s Gemini API age and audience terms.'
      ),
      { statusCode: 403, code: 'provider_compliance_disabled' }
    );
  },
};

function createPlaceholderAdapter(params: {
  id: Exclude<AssistantProviderId, 'gemini'>;
  displayName: string;
  externalDashboardUrl: string;
  quotaExposure: QuotaExposureKind;
  envHint: string;
}): AssistantProviderAdapter {
  return {
    id: params.id,
    getSafeDescriptor() {
      return {
        id: params.id,
        displayName: params.displayName,
        implementationState: 'placeholder',
        status: 'not_configured',
        statusMessage: `Placeholder adapter only (no live implementation enabled). Configure credentials strictly in server environment variables (${params.envHint}) when connecting a compliant adapter.`,
        serverKeyConfigured: false,
        supportsStreaming: true,
        supportsStructuredArtifacts: true,
        quotaExposure: params.quotaExposure,
        externalDashboardUrl: params.externalDashboardUrl,
        defaultModel: null,
        availableModels: [],
      };
    },
    async streamChat() {
      throw Object.assign(
        new Error(
          `${params.displayName} is a placeholder adapter and is not enabled on this server yet.`
        ),
        { statusCode: 503, code: 'provider_not_configured' }
      );
    },
  };
}

export const DEFAULT_PROVIDER_ADAPTERS: AssistantProviderAdapter[] = [
  geminiComplianceDisabledAdapter,
  createPlaceholderAdapter({
    id: 'openai',
    displayName: 'OpenAI API',
    externalDashboardUrl: 'https://platform.openai.com/usage',
    quotaExposure: 'headers',
    envHint: 'ASSISTANT_OPENAI_API_KEY',
  }),
  createPlaceholderAdapter({
    id: 'anthropic',
    displayName: 'Anthropic API',
    externalDashboardUrl: 'https://console.anthropic.com/settings/usage',
    quotaExposure: 'headers',
    envHint: 'ASSISTANT_ANTHROPIC_API_KEY',
  }),
  createPlaceholderAdapter({
    id: 'custom',
    displayName: 'Custom API Provider',
    externalDashboardUrl: '',
    quotaExposure: 'none',
    envHint: 'ASSISTANT_CUSTOM_BASE_URL / ASSISTANT_CUSTOM_API_KEY',
  }),
];

export function getAssistantProviderDescriptors(
  adapters: AssistantProviderAdapter[] = DEFAULT_PROVIDER_ADAPTERS
): AssistantProviderDescriptor[] {
  return adapters.map((adapter) => adapter.getSafeDescriptor());
}

export function getAssistantProviderAdapter(
  id: unknown,
  adapters: AssistantProviderAdapter[] = DEFAULT_PROVIDER_ADAPTERS
): AssistantProviderAdapter | null {
  if (typeof id !== 'string') return null;
  return adapters.find((a) => a.id === id) ?? null;
}

export function validateAssistantChatRequest(
  body: unknown,
  adapters: AssistantProviderAdapter[] = DEFAULT_PROVIDER_ADAPTERS
): {
  providerId: AssistantProviderId;
  model: string;
  messages: AssistantChatPayloadMessage[];
  instructions?: string;
  artifactMode: AssistantArtifactMode;
} {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const rawProvider = typeof b.provider === 'string' ? b.provider.trim() : 'gemini';
  const adapter = getAssistantProviderAdapter(rawProvider, adapters);
  if (!adapter) {
    throw Object.assign(new Error('Unsupported AI provider.'), {
      statusCode: 400,
      code: 'invalid_provider',
    });
  }

  const model = typeof b.model === 'string' ? b.model.trim() : '';
  if (model.length > 120 || (model && !/^[A-Za-z0-9._:/\-]+$/.test(model))) {
    throw Object.assign(new Error('Invalid model identifier.'), {
      statusCode: 400,
      code: 'invalid_model',
    });
  }

  const rawMode = b.artifactMode;
  const artifactMode: AssistantArtifactMode =
    rawMode === 'note' || rawMode === 'flashcards' || rawMode === 'mcq' ? rawMode : 'none';

  if (!Array.isArray(b.messages) || b.messages.length === 0) {
    throw Object.assign(new Error('Messages must be a non-empty array.'), {
      statusCode: 400,
      code: 'invalid_request',
    });
  }
  if (b.messages.length > MAX_MESSAGES) {
    throw Object.assign(new Error(`Conversation exceeds the ${MAX_MESSAGES}-message limit.`), {
      statusCode: 400,
      code: 'invalid_request',
    });
  }

  const messages: AssistantChatPayloadMessage[] = [];
  for (const item of b.messages) {
    if (!item || typeof item !== 'object') {
      throw Object.assign(new Error('Invalid message object.'), {
        statusCode: 400,
        code: 'invalid_request',
      });
    }
    const m = item as Record<string, unknown>;
    const role = m.role;
    if (role !== 'user' && role !== 'assistant' && role !== 'system') {
      throw Object.assign(new Error('Only text user, assistant, or system messages are allowed.'), {
        statusCode: 400,
        code: 'invalid_request',
      });
    }
    if (typeof m.content !== 'string') {
      throw Object.assign(new Error('Text-only assistant: message content must be a string.'), {
        statusCode: 400,
        code: 'invalid_request',
      });
    }
    const content = m.content.trim();
    if (!content) continue;
    if (content.length > MAX_MESSAGE_CHARS) {
      throw Object.assign(new Error('Message exceeds maximum allowed length.'), {
        statusCode: 400,
        code: 'invalid_request',
      });
    }
    messages.push({ role, content });
  }

  if (messages.length === 0) {
    throw Object.assign(new Error('Message cannot be empty.'), {
      statusCode: 400,
      code: 'invalid_request',
    });
  }

  const instructions =
    typeof b.instructions === 'string'
      ? b.instructions.trim().slice(0, MAX_INSTRUCTIONS_CHARS) || undefined
      : undefined;

  return { providerId: adapter.id, model, messages, instructions, artifactMode };
}

function writeSse(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

export interface AssistantRouteOptions {
  adapters?: AssistantProviderAdapter[];
  usageLedger?: ServerUsageLedger;
  authenticate?: (
    req: Request,
    opts?: { required?: boolean }
  ) => Promise<VerifiedFirebaseUser | null>;
  now?: () => Date;
}

export function registerAssistantProviderRoutes(
  app: Express,
  opts: AssistantRouteOptions = {}
): void {
  const adapters = opts.adapters ?? DEFAULT_PROVIDER_ADAPTERS;
  const usageLedger = opts.usageLedger ?? createInMemoryServerUsageLedger();
  const authFn = opts.authenticate ?? authenticateRequest;
  const getNow = opts.now ?? (() => new Date());

  // Safe provider catalog (contains zero secrets and never reads GEMINI_API_KEY)
  app.get('/api/assistant/status', async (req: Request, res: Response) => {
    try {
      const verifiedUser = await authFn(req, { required: false });
      const rateKey = verifiedUser ? `uid:${verifiedUser.uid}` : `ip:${getClientIp(req)}`;
      const rate = checkRateLimit('assistant-status', rateKey, 60, 60_000);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({
          error: { code: 'rate_limited', message: 'Too many status checks. Please wait briefly.' },
        });
        return;
      }

      const providers = getAssistantProviderDescriptors(adapters);
      const activeProvider = providers.find((p) => p.status === 'ready') ?? null;

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        mode: 'api-provider-architecture',
        textOnly: true,
        complianceGateActive: providers.some((p) => p.status === 'disabled_compliance'),
        requiresAuthForChat: true,
        activeProviderId: activeProvider?.id ?? null,
        activeModel: activeProvider?.defaultModel ?? null,
        providers,
      });
    } catch {
      res.status(500).json({
        error: { code: 'internal_error', message: 'Unable to load assistant provider status.' },
      });
    }
  });

  // Server-enforced per-user usage & budget snapshot (authentication required)
  app.get('/api/assistant/usage', async (req: Request, res: Response) => {
    try {
      const verifiedUser = await authFn(req, { required: true });
      if (!verifiedUser) {
        res.status(401).json({
          error: { code: 'auth_required', message: 'Sign in to view server-enforced AI usage.' },
        });
        return;
      }
      const snapshot = usageLedger.getSnapshot(verifiedUser.uid, getNow());
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        scope: 'server_enforced',
        persistenceNote:
          'Server budgets are enforced per authenticated user on this backend instance.',
        ...snapshot,
      });
    } catch (err) {
      if (err instanceof HttpSecurityError) {
        res.status(err.status).json({
          error: { code: err.status === 401 ? 'auth_required' : 'auth_error', message: err.message },
        });
        return;
      }
      res.status(500).json({
        error: { code: 'internal_error', message: 'Unable to load server usage snapshot.' },
      });
    }
  });

  // Authenticated, rate-limited, budget-enforced text-only SSE chat endpoint
  app.post('/api/assistant/chat/stream', async (req: Request, res: Response) => {
    let verifiedUser: VerifiedFirebaseUser | null = null;
    let attemptRecorded = false;
    let abortController: AbortController | null = null;
    let onResponseClose: (() => void) | null = null;

    try {
      // 1. Strictly require authenticated Firebase user so server credentials cannot be abused
      verifiedUser = await authFn(req, { required: true });
      if (!verifiedUser) {
        res.status(401).json({
          error: {
            code: 'auth_required',
            message: 'Sign in to your StudyWeb account to use the AI Assistant.',
          },
        });
        return;
      }

      // 2. Server-side per-minute rate limit
      const rate = checkRateLimit('assistant-chat', `uid:${verifiedUser.uid}`, 20, 60_000);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({
          error: {
            code: 'rate_limited',
            message: `Rate limit reached. Wait ${rate.retryAfterSec}s before trying again.`,
          },
        });
        return;
      }

      // 3. Validate request payload
      const payload = validateAssistantChatRequest(req.body, adapters);
      const adapter = getAssistantProviderAdapter(payload.providerId, adapters);
      if (!adapter) {
        res.status(400).json({
          error: { code: 'invalid_provider', message: 'Unsupported AI provider.' },
        });
        return;
      }

      // 4. Enforce compliance gate and provider readiness
      const descriptor = adapter.getSafeDescriptor();
      if (descriptor.status === 'disabled_compliance') {
        res.status(403).json({
          error: {
            code: 'provider_compliance_disabled',
            message: descriptor.statusMessage,
            provider: descriptor.id,
          },
        });
        return;
      }
      if (descriptor.status !== 'ready') {
        res.status(503).json({
          error: {
            code: 'provider_not_configured',
            message: descriptor.statusMessage,
            provider: descriptor.id,
          },
        });
        return;
      }

      // 5. Enforce server-side daily & monthly usage budgets BEFORE calling provider
      const now = getNow();
      const budget = usageLedger.checkBudget(verifiedUser.uid, now);
      if (!budget.allowed) {
        res.status(429).json({
          error: {
            code: 'usage_budget_exceeded',
            reason: budget.reason,
            message: budget.message || 'Server usage limit exceeded.',
          },
        });
        return;
      }

      // Record attempted request before launching stream
      usageLedger.recordAttempt(verifiedUser.uid, now);
      attemptRecorded = true;

      // 6. Wire proper RESPONSE-disconnection cancellation (NOT IncomingMessage close!)
      abortController = new AbortController();
      onResponseClose = () => {
        if (!res.writableEnded) {
          abortController?.abort();
        }
      };
      res.on('close', onResponseClose);

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();

      const usage = await adapter.streamChat({
        model: payload.model || descriptor.defaultModel || '',
        messages: payload.messages,
        instructions: payload.instructions,
        artifactMode: payload.artifactMode,
        signal: abortController.signal,
        onDelta: (text) => {
          if (text && !res.writableEnded && !abortController?.signal.aborted) {
            writeSse(res, 'delta', { text });
          }
        },
        onArtifact: (rawArtifact) => {
          if (res.writableEnded || abortController?.signal.aborted) return;
          const validated = validateStructuredArtifact(rawArtifact);
          if (validated.ok) {
            writeSse(res, 'artifact', validated.payload);
          } else {
            writeSse(res, 'artifact_invalid', { error: validated.error });
          }
        },
      });

      if (abortController.signal.aborted || res.writableEnded) {
        usageLedger.recordFailure(verifiedUser.uid, true, getNow());
        return;
      }

      usageLedger.recordSuccess(verifiedUser.uid, usage, getNow());
      writeSse(res, 'usage', {
        provider: adapter.id,
        model: payload.model || descriptor.defaultModel || '',
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        totalTokens: usage.totalTokens,
        rateLimit: usage.rateLimit,
      });
      writeSse(res, 'done', { ok: true });
      res.end();
    } catch (err) {
      if (err instanceof HttpSecurityError) {
        res.status(err.status).json({
          error: { code: err.status === 401 ? 'auth_required' : 'auth_error', message: err.message },
        });
        return;
      }

      const e = err as { statusCode?: number; code?: string; message?: string; name?: string };
      const aborted = Boolean(abortController?.signal.aborted || e?.name === 'AbortError');
      if (verifiedUser && attemptRecorded) {
        usageLedger.recordFailure(verifiedUser.uid, aborted, getNow());
      }

      if (aborted) {
        if (!res.writableEnded) res.end();
        return;
      }

      const statusCode =
        e?.statusCode && e.statusCode >= 400 && e.statusCode < 600 ? e.statusCode : 500;
      const code = e?.code || 'provider_error';
      const message = e?.message || 'Unable to process assistant request.';
      if (res.headersSent) {
        if (!res.writableEnded) {
          writeSse(res, 'error', { code, message });
          res.end();
        }
      } else {
        res.status(statusCode).json({ error: { code, message } });
      }
    } finally {
      if (onResponseClose) {
        res.off('close', onResponseClose);
      }
    }
  });
}
