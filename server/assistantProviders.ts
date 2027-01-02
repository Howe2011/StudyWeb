/**
 * Shared server-side Google Gemini proxy for StudyWeb AI Workspace.
 *
 * Used identically by:
 * - Local Express dev/server (`server.ts` -> `registerAssistantProviderRoutes`)
 * - Vercel serverless production functions (`api/assistant/*.ts` -> `handleAssistant*`)
 *
 * Strict API-key & compliance policy:
 * - Google Gemini ONLY in the AI Workspace.
 * - NEVER reads, checks, or falls back to the website's server API key (GEMINI_API_KEY).
 * - Requires BOTH:
 *     1) An authenticated Firebase user (`401 auth_required`) on chat/usage/models endpoints, AND
 *     2) The user account's own connected Gemini API key passed ephemerally per request
 *        (`403 user_api_not_connected` when absent or non-Gemini).
 * - User API keys are used strictly in-memory for the single outbound call — NEVER
 *   logged, stored on the server, written to Firestore, put in URL query strings,
 *   or echoed in any response.
 * - Enforces rate limiting AND daily/monthly usage budgets server-side per uid.
 * - Cancels upstream generation on RESPONSE disconnection (res.on('close') when
 *   !res.writableEnded), NOT IncomingMessage close.
 * - Validates structured artifacts emitted by Gemini before streaming `event: artifact`.
 * - Text-only assistant: rejects non-text modalities, image uploads, audio, or agent tools.
 */

import { GoogleGenAI } from '@google/genai';
import type { Express, Request, Response } from 'express';
import { type UserAiConfig, parseUserAiConfig } from './aiRouter.ts';
import {
  ARTIFACT_JSON_SCHEMAS,
  AUTO_OUTPUT_SYSTEM_INSTRUCTION,
  AssistantArtifactMode,
  createAutoArtifactStreamParser,
  validateStructuredArtifact,
} from '../src/lib/assistantArtifactSchema.ts';
import {
  type AssistantModelDescriptor,
  type GeminiThinkingLevel,
  type ModelAccessTier,
  type ModelPerformanceTier,
  type ModelReasoningTier,
  type ModelSpeedTier,
  VERIFIED_GEMINI_MODELS,
  VERIFIED_GEMINI_MODEL_MAP,
  VERIFIED_GEMINI_MODEL_PRIORITY,
  buildUnknownModelDescriptor,
  isValidThinkingLevelString,
  resolveThinkingLevelForModel,
} from '../src/lib/assistant/modelCapabilities.ts';
import {
  HttpSecurityError,
  MAX_FETCH_JSON_BYTES,
  RequestLike,
  VerifiedFirebaseUser,
  authenticateRequest,
  checkRateLimit,
  getClientIp,
  safeExternalFetch,
  sanitizeErrorMessage,
} from './security.ts';

export type AssistantProviderId = 'gemini';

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

export type {
  AssistantModelDescriptor,
  GeminiThinkingLevel,
  ModelAccessTier,
  ModelPerformanceTier,
  ModelReasoningTier,
  ModelSpeedTier,
};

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
  availableModels: AssistantModelDescriptor[];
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
    thinkingLevel?: GeminiThinkingLevel | null;
    userAiConfig?: UserAiConfig;
    signal: AbortSignal;
    onDelta: (text: string) => void;
    onArtifact?: (rawArtifact: unknown) => void;
  }): Promise<{
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    thoughtTokens?: number;
    thinkingLevelUsed?: GeminiThinkingLevel | null;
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

export interface ServerUsageHistoryEntry extends ServerUsageBucket {
  date: string; // YYYY-MM-DD (UTC)
}

export interface ServerUsageRecord {
  uid: string;
  timezone: 'UTC';
  limits: ServerUsageLimits;
  dailyKey: string;
  monthlyKey: string;
  today: ServerUsageBucket;
  month: ServerUsageBucket;
  history: ServerUsageHistoryEntry[];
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

/** Minimal request interface compatible with both Express and Vercel serverless functions. */
export interface AssistantHttpReq extends RequestLike {
  method?: string;
  body?: unknown;
}

/** Minimal response interface compatible with both Express and Vercel serverless functions. */
export interface AssistantHttpRes {
  status(code: number): AssistantHttpRes;
  json(data: unknown): unknown;
  setHeader(name: string, value: string): unknown;
  writeHead(code: number, headers: Record<string, string>): unknown;
  flushHeaders?: () => void;
  write(chunk: string): boolean;
  end(): unknown;
  on(event: 'close', listener: () => void): unknown;
  off?: (event: 'close', listener: () => void) => unknown;
  readonly writableEnded: boolean;
  readonly headersSent: boolean;
}

export const DEFAULT_GEMINI_MODEL = 'gemini-helium';

const DEPRECATED_GEMINI_PATTERN = /^gemini-(?:1\.0|1\.5|2\.0|pro(?:\b|-))/i;
const NON_CHAT_GEMINI_PATTERN =
  /(?:embedding|imagen|veo|lyria|tts|transcribe|aqa|bison|gecko|robotics|computer-use|customtools|native-audio|live-api|audio-preview|image-generation|banana)/i;

export const CURATED_GEMINI_MODELS = VERIFIED_GEMINI_MODELS;

/**
 * Returns empty list before a user connects a Gemini key so disconnected state
 * never advertises placeholder or unavailable models.
 */
export function getCuratedGeminiModelDescriptors(): AssistantModelDescriptor[] {
  return [];
}

export function isSupportedGeminiTextModelId(id: string): boolean {
  const clean = id.trim();
  if (!clean) return false;
  if (!clean.toLowerCase().startsWith('gemini-')) return false;
  if (DEPRECATED_GEMINI_PATTERN.test(clean)) return false;
  if (NON_CHAT_GEMINI_PATTERN.test(clean)) return false;
  return true;
}

interface RawGeminiModelItem {
  name?: string;
  displayName?: string;
  description?: string;
  supportedGenerationMethods?: string[];
  inputTokenLimit?: number;
  outputTokenLimit?: number;
}

function descriptorFromCatalogItem(id: string, raw: RawGeminiModelItem): AssistantModelDescriptor {
  const verified = VERIFIED_GEMINI_MODEL_MAP.get(id);
  if (verified) {
    return {
      id: verified.id,
      label: verified.label,
      description: verified.description,
      capabilitiesVerified: true,
      supportsToolCalling: verified.supportsToolCalling,
      supportsStructuredOutput: verified.supportsStructuredOutput,
      supportedThinkingLevels: verified.supportedThinkingLevels,
      ...(verified.defaultThinkingLevel ? { defaultThinkingLevel: verified.defaultThinkingLevel } : {}),
      reasoning: verified.reasoning,
      speed: verified.speed,
      performanceTier: verified.performanceTier,
      contextWindowTokens:
        typeof raw.inputTokenLimit === 'number' && raw.inputTokenLimit > 0
          ? Math.round(raw.inputTokenLimit)
          : verified.contextWindowTokens,
      maxOutputTokens:
        typeof raw.outputTokenLimit === 'number' && raw.outputTokenLimit > 0
          ? Math.round(raw.outputTokenLimit)
          : verified.maxOutputTokens,
      tier: verified.tier,
      pricingVerified: verified.pricingVerified,
      available: true,
      inputCostPerMillionUsd: verified.inputCostPerMillionUsd,
      outputCostPerMillionUsd: verified.outputCostPerMillionUsd,
    };
  }
  return buildUnknownModelDescriptor(id, raw.displayName, raw.description, {
    inputTokenLimit: raw.inputTokenLimit,
    outputTokenLimit: raw.outputTokenLimit,
  });
}

export interface GeminiModelDiscoveryResult {
  models: AssistantModelDescriptor[];
  defaultModel: string | null;
  checkedAt: string;
  verified?: boolean;
  verifiedModel?: string | null;
  message?: string;
}

export function buildModelsFromCatalogResponse(
  rawModels: RawGeminiModelItem[]
): { models: AssistantModelDescriptor[]; defaultModel: string | null } {
  const discoveredById = new Map<string, RawGeminiModelItem>();

  for (const item of rawModels) {
    if (!item || typeof item.name !== 'string') continue;
    const id = item.name.replace(/^models\//, '').trim();
    if (!isSupportedGeminiTextModelId(id)) continue;
    if (
      Array.isArray(item.supportedGenerationMethods) &&
      item.supportedGenerationMethods.length > 0 &&
      !item.supportedGenerationMethods.includes('generateContent') &&
      !item.supportedGenerationMethods.includes('createInteraction')
    ) {
      continue;
    }
    discoveredById.set(id, item);
  }

  // Return ONLY genuinely available text-generation models returned by Google's catalogue.
  const results: AssistantModelDescriptor[] = [];
  const seen = new Set<string>();

  for (const priorityId of VERIFIED_GEMINI_MODEL_PRIORITY) {
    const raw = discoveredById.get(priorityId);
    if (!raw) continue;
    seen.add(priorityId);
    results.push(descriptorFromCatalogItem(priorityId, raw));
  }

  const extras: AssistantModelDescriptor[] = [];
  for (const [id, raw] of discoveredById.entries()) {
    if (seen.has(id)) continue;
    extras.push(descriptorFromCatalogItem(id, raw));
  }
  extras.sort((a, b) => a.label.localeCompare(b.label));
  results.push(...extras);

  return {
    models: results,
    defaultModel: results[0]?.id ?? null,
  };
}

export async function fetchAvailableGeminiModels(
  apiKey: string,
  opts?: {
    verify?: boolean;
    preferredModel?: string;
    fetchImpl?: typeof safeExternalFetch;
    verifyProbe?: (apiKey: string, model: string) => Promise<void>;
  }
): Promise<GeminiModelDiscoveryResult> {
  const trimmedKey = apiKey.trim();
  const doFetch = opts?.fetchImpl ?? safeExternalFetch;

  // API key sent strictly via HTTP header (never in query string or URL)
  const response = await doFetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'x-goog-api-key': trimmedKey,
    },
    timeoutMs: 10_000,
    maxBytes: MAX_FETCH_JSON_BYTES,
    requireHttps: true,
  });

  if (!response.ok) {
    let errMsg = `HTTP ${response.status}`;
    try {
      const errJson = (await response.json()) as { error?: { message?: string } };
      if (errJson?.error?.message) errMsg = errJson.error.message;
    } catch {
      // ignore non-json error body
    }
    const mapped = mapUserProviderError(
      Object.assign(new Error(errMsg), { status: response.status }),
      'Gemini'
    );
    throw Object.assign(new Error(mapped.message), {
      statusCode: mapped.statusCode,
      code: mapped.code,
    });
  }

  let data: { models?: RawGeminiModelItem[] };
  try {
    data = (await response.json()) as { models?: RawGeminiModelItem[] };
  } catch {
    throw Object.assign(new Error('Gemini returned an unreadable model catalog response.'), {
      statusCode: 502,
      code: 'provider_error',
    });
  }

  const rawModels = Array.isArray(data?.models) ? data.models : [];
  const { models, defaultModel } = buildModelsFromCatalogResponse(rawModels);

  const preferred = sanitizeUserGeminiModel(opts?.preferredModel);
  const preferredAvailable = models.some((m) => m.id === preferred && m.available);
  const resolvedDefault = preferredAvailable ? preferred : defaultModel;

  let verified = false;
  let verifiedModel: string | null = null;
  let message: string | undefined;

  if (opts?.verify) {
    if (!resolvedDefault) {
      throw Object.assign(
        new Error('No supported Gemini text models are available for this API key.'),
        { statusCode: 403, code: 'invalid_model' }
      );
    }
    const probeFn =
      opts.verifyProbe ??
      (async (key: string, model: string) => {
        const ai = new GoogleGenAI({
          apiKey: key,
          apiVersion: 'v1beta',
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
        });
        await ai.interactions.create({
          model,
          input: 'Reply with OK.',
          store: false,
        });
      });

    try {
      await probeFn(trimmedKey, resolvedDefault);
      verified = true;
      verifiedModel = resolvedDefault;
      message = `Connected and verified with ${resolvedDefault}.`;
    } catch (err) {
      const mapped = mapUserProviderError(err, 'Gemini');
      throw Object.assign(new Error(mapped.message), {
        statusCode: mapped.statusCode,
        code: mapped.code,
      });
    }
  }

  return {
    models,
    defaultModel: resolvedDefault,
    checkedAt: new Date().toISOString(),
    ...(opts?.verify ? { verified, verifiedModel, message } : {}),
  };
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
 * NOTE: In-memory per server/serverless instance. For strict cross-instance
 * enforcement across multiple Vercel serverless containers, swap for a shared
 * backend (e.g. Upstash Redis or a Firestore collection with deployed rules).
 */
export function createInMemoryServerUsageLedger(
  limitsOverride?: Partial<ServerUsageLimits>
): ServerUsageLedger {
  const MAX_KEYS = 10_000;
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
      if (map.size >= MAX_KEYS) {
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
    const prefix = `${uid}:`;
    const history: ServerUsageHistoryEntry[] = [];
    for (const [k, bucket] of dailyMap.entries()) {
      if (!k.startsWith(prefix)) continue;
      const date = k.slice(prefix.length);
      if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        history.push({ date, ...bucket });
      }
    }
    history.sort((a, b) => b.date.localeCompare(a.date));

    return {
      uid,
      timezone: 'UTC',
      limits: getLimits(),
      dailyKey,
      monthlyKey,
      today: { ...today },
      month: { ...month },
      history: history.slice(0, 30),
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

function buildArtifactSchema(
  mode: Exclude<AssistantArtifactMode, 'none' | 'auto'>
): Record<string, unknown> {
  const raw = JSON.parse(JSON.stringify(ARTIFACT_JSON_SCHEMAS[mode])) as Record<string, unknown>;
  const props = raw.properties as Record<string, Record<string, unknown>> | undefined;
  if (props?.type && 'const' in props.type) {
    props.type = { type: 'string', enum: [props.type.const] };
  }
  return raw;
}

function buildInputFromMessages(messages: AssistantChatPayloadMessage[]): {
  input: string;
  systemMessages: string[];
} {
  const systemMessages: string[] = [];
  const turns: AssistantChatPayloadMessage[] = [];
  for (const m of messages) {
    if (m.role === 'system') systemMessages.push(m.content);
    else turns.push(m);
  }
  if (turns.length === 0) return { input: '', systemMessages };
  if (turns.length === 1 && turns[0].role === 'user') {
    return { input: turns[0].content, systemMessages };
  }
  const transcript = turns
    .map((t) => `${t.role === 'assistant' ? 'Assistant' : 'User'}: ${t.content}`)
    .join('\n\n');
  return { input: transcript, systemMessages };
}

function readUsageNumber(usageObj: Record<string, unknown>, keys: string[]): number {
  for (const k of keys) {
    const v = usageObj[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
      return Math.round(v);
    }
  }
  return 0;
}

export function sanitizeUserGeminiModel(raw: string | undefined): string {
  const m = (raw || '').trim();
  if (!m) return DEFAULT_GEMINI_MODEL;
  if (DEPRECATED_GEMINI_PATTERN.test(m)) return DEFAULT_GEMINI_MODEL;
  if (NON_CHAT_GEMINI_PATTERN.test(m)) return DEFAULT_GEMINI_MODEL;
  return m;
}

function extractProviderErrorDetail(err: unknown): {
  status: number;
  detailMessage: string;
} {
  let status = NaN;
  let nestedMessage = '';
  if (typeof err === 'object' && err !== null) {
    const e = err as {
      status?: unknown;
      statusCode?: unknown;
      rawResponse?: { status?: unknown };
      error?: { message?: unknown; code?: unknown };
      data$?: { error?: { message?: unknown } };
      message?: unknown;
    };
    const candidates = [e.status, e.statusCode, e.rawResponse?.status, e.error?.code];
    for (const c of candidates) {
      const n = Number(c);
      if (Number.isFinite(n) && n >= 400 && n < 600) {
        status = n;
        break;
      }
    }
    if (typeof e.error?.message === 'string' && e.error.message.trim()) {
      nestedMessage = e.error.message.trim();
    } else if (typeof e.data$?.error?.message === 'string' && e.data$.error.message.trim()) {
      nestedMessage = e.data$.error.message.trim();
    }
  }
  const fallbackMsg = `Your connected Gemini API request failed.`;
  const detailMessage = sanitizeErrorMessage(nestedMessage || err, fallbackMsg);
  return { status, detailMessage };
}

export function mapUserProviderError(err: unknown, providerLabel: string): {
  statusCode: number;
  code: string;
  message: string;
} {
  const { status, detailMessage } = extractProviderErrorDetail(err);
  const raw =
    detailMessage || sanitizeErrorMessage(err, `Your connected ${providerLabel} API request failed.`);
  const upper = raw.toUpperCase();

  if (
    status === 400 &&
    (upper.includes('API_KEY_INVALID') || upper.includes('API KEY NOT VALID'))
  ) {
    return {
      statusCode: 403,
      code: 'user_api_invalid',
      message: `Your connected ${providerLabel} API key is invalid. Check and replace it in AI Settings.`,
    };
  }
  if (
    status === 401 ||
    status === 403 ||
    upper.includes('PERMISSION_DENIED') ||
    upper.includes('API_KEY_INVALID') ||
    upper.includes('INVALID_API_KEY') ||
    upper.includes('API KEY NOT VALID')
  ) {
    return {
      statusCode: 403,
      code: 'user_api_invalid',
      message: `Your connected ${providerLabel} API key was rejected or lacks access to this model. Update it in AI Settings.`,
    };
  }
  if (status === 429 || upper.includes('RESOURCE_EXHAUSTED') || upper.includes('QUOTA')) {
    return {
      statusCode: 429,
      code: 'rate_limited',
      message: `Temporary quota or rate limit reached on your connected ${providerLabel} API key. This model is still available — wait briefly and retry, or check Google AI Studio usage.`,
    };
  }
  if (
    status === 404 ||
    upper.includes('NOT_FOUND') ||
    upper.includes('MODEL IS NOT FOUND') ||
    upper.includes('DOES NOT EXIST')
  ) {
    return {
      statusCode: 404,
      code: 'invalid_model',
      message: `The selected model is currently unavailable for your connected ${providerLabel} API key. Refresh models in AI Settings and pick another available model.`,
    };
  }
  if (
    upper.includes('FETCH FAILED') ||
    upper.includes('ETIMEDOUT') ||
    upper.includes('ECONNRESET') ||
    upper.includes('ENOTFOUND') ||
    upper.includes('EAI_AGAIN') ||
    upper.includes('ECONNREFUSED')
  ) {
    return {
      statusCode: 503,
      code: 'provider_error',
      message: `Temporarily unable to reach the ${providerLabel} API endpoint. Please retry shortly.`,
    };
  }
  if (status === 400) {
    return {
      statusCode: 400,
      code: 'invalid_request',
      message: raw,
    };
  }
  return {
    statusCode: status >= 400 && status < 600 ? (status >= 500 ? 502 : status) : 502,
    code: 'provider_error',
    message: raw,
  };
}

function emitValidatedArtifact(params: {
  rawJson: string;
  artifactMode: Exclude<AssistantArtifactMode, 'none' | 'auto'>;
  onDelta: (text: string) => void;
  onArtifact?: (rawArtifact: unknown) => void;
}) {
  const trimmed = params.rawJson
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw Object.assign(
      new Error('The model did not return valid structured JSON. Try again or switch to Chat reply.'),
      { statusCode: 502, code: 'provider_error' }
    );
  }
  const validated = validateStructuredArtifact(parsed);
  if (!validated.ok) {
    throw Object.assign(
      new Error(`Generated ${params.artifactMode} did not pass validation: ${validated.error}`),
      { statusCode: 502, code: 'provider_error' }
    );
  }
  const label =
    params.artifactMode === 'note'
      ? 'note'
      : params.artifactMode === 'flashcards'
        ? 'flashcard set'
        : 'MCQ set';
  params.onDelta(
    `Generated a structured ${label} preview below. Review and edit before saving.`
  );
  params.onArtifact?.(validated.payload);
}

/**
 * Stream chat using ONLY the user's connected Google Gemini API key.
 * NEVER reads or falls back to process.env.GEMINI_API_KEY.
 */
async function streamWithUserGemini(params: {
  userAiConfig: UserAiConfig;
  model: string;
  messages: AssistantChatPayloadMessage[];
  instructions?: string;
  artifactMode: AssistantArtifactMode;
  thinkingLevel?: GeminiThinkingLevel | null;
  signal: AbortSignal;
  onDelta: (text: string) => void;
  onArtifact?: (rawArtifact: unknown) => void;
}) {
  const selectedModel = sanitizeUserGeminiModel(
    params.model || params.userAiConfig.verifiedModel || params.userAiConfig.model
  );
  const resolvedThinking = resolveThinkingLevelForModel(selectedModel, params.thinkingLevel);
  const { input, systemMessages } = buildInputFromMessages(params.messages);
  if (!input) {
    throw Object.assign(new Error('Message cannot be empty.'), {
      statusCode: 400,
      code: 'invalid_request',
    });
  }

  const structuredMode: Exclude<AssistantArtifactMode, 'none' | 'auto'> | null =
    params.artifactMode === 'note' ||
    params.artifactMode === 'flashcards' ||
    params.artifactMode === 'mcq'
      ? params.artifactMode
      : null;
  const isAutoMode = params.artifactMode === 'auto';

  const systemInstruction =
    [
      params.instructions?.trim() || '',
      ...systemMessages,
      structuredMode
        ? `Return ONLY valid JSON matching the requested ${structuredMode} schema. Do not wrap in markdown code fences.`
        : isAutoMode
          ? AUTO_OUTPUT_SYSTEM_INSTRUCTION
          : '',
    ]
      .filter(Boolean)
      .join('\n\n') || undefined;

  const ai = new GoogleGenAI({
    apiKey: params.userAiConfig.apiKey.trim(),
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let thoughtTokens = 0;
  let jsonBuffer = '';
  const autoParser = isAutoMode
    ? createAutoArtifactStreamParser({
        onText: (text) => params.onDelta(text),
        onArtifact: (payload) => params.onArtifact?.(payload),
      })
    : null;

  try {
    const stream = await ai.interactions.create(
      {
        model: selectedModel,
        input,
        ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
        ...(resolvedThinking.level
          ? { generation_config: { thinking_level: resolvedThinking.level } }
          : {}),
        ...(structuredMode
          ? {
              response_format: {
                type: 'text' as const,
                mime_type: 'application/json' as const,
                schema: buildArtifactSchema(structuredMode),
              },
            }
          : {}),
        stream: true,
        store: false,
      },
      { signal: params.signal }
    );

    for await (const event of stream as AsyncIterable<Record<string, unknown>>) {
      if (params.signal.aborted) {
        const abortErr = new Error('Response stopped.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }

      if (event.event_type === 'step.delta') {
        const delta = event.delta as { type?: unknown; text?: unknown } | undefined;
        if (delta?.type === 'text' && typeof delta.text === 'string' && delta.text) {
          if (structuredMode) jsonBuffer += delta.text;
          else if (autoParser) autoParser.push(delta.text);
          else params.onDelta(delta.text);
        }
      } else if (event.event_type === 'interaction.completed') {
        const interaction = event.interaction as { usage?: Record<string, unknown> } | undefined;
        const u = interaction?.usage;
        if (u && typeof u === 'object') {
          inputTokens = readUsageNumber(u, ['total_input_tokens', 'input_tokens', 'prompt_tokens']);
          outputTokens = readUsageNumber(u, ['total_output_tokens', 'output_tokens', 'candidates_tokens']);
          thoughtTokens = readUsageNumber(u, [
            'total_thought_tokens',
            'thought_tokens',
            'thoughts_token_count',
            'reasoning_tokens',
          ]);
          totalTokens = readUsageNumber(u, ['total_tokens']) || inputTokens + outputTokens;
        }
      }
    }

    if (params.signal.aborted) {
      const abortErr = new Error('Response stopped.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    if (autoParser) {
      autoParser.flush();
    } else if (structuredMode) {
      emitValidatedArtifact({
        rawJson: jsonBuffer,
        artifactMode: structuredMode,
        onDelta: params.onDelta,
        onArtifact: params.onArtifact,
      });
    }

    return {
      inputTokens,
      outputTokens,
      totalTokens: totalTokens || inputTokens + outputTokens,
      ...(thoughtTokens > 0 ? { thoughtTokens } : {}),
      thinkingLevelUsed: resolvedThinking.level,
      rateLimit: null,
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') throw err;
    if (typeof err === 'object' && err !== null && 'code' in err && 'statusCode' in err) {
      throw err;
    }
    const mapped = mapUserProviderError(err, 'Gemini');
    throw Object.assign(new Error(mapped.message), {
      statusCode: mapped.statusCode,
      code: mapped.code,
    });
  }
}

export const GEMINI_ONLY_ADAPTER: AssistantProviderAdapter = {
  id: 'gemini',
  getSafeDescriptor() {
    return {
      id: 'gemini',
      displayName: 'Google Gemini API (Your Key)',
      implementationState: 'implemented',
      status: 'not_configured',
      statusMessage:
        'Connect your own Google Gemini API key in AI Settings. The website API key is never used for this workspace.',
      serverKeyConfigured: false,
      supportsStreaming: true,
      supportsStructuredArtifacts: true,
      quotaExposure: 'none',
      externalDashboardUrl: 'https://aistudio.google.com/usage',
      defaultModel: null,
      availableModels: getCuratedGeminiModelDescriptors(),
      complianceNote:
        'Google Gemini API access follows Google’s eligibility and audience terms. Users supply and manage their own API key.',
    };
  },
  async streamChat({
    model,
    messages,
    instructions,
    artifactMode,
    thinkingLevel,
    userAiConfig,
    signal,
    onDelta,
    onArtifact,
  }) {
    if (!userAiConfig || userAiConfig.provider !== 'gemini' || !userAiConfig.apiKey.trim()) {
      throw Object.assign(
        new Error(
          'No Google Gemini API key is connected to your account. Connect your own Gemini API key in AI Settings. The website API key is not used.'
        ),
        { statusCode: 403, code: 'user_api_not_connected' }
      );
    }

    return streamWithUserGemini({
      userAiConfig,
      model,
      messages,
      instructions,
      artifactMode: artifactMode ?? 'none',
      thinkingLevel,
      signal,
      onDelta,
      onArtifact,
    });
  },
};

export const DEFAULT_PROVIDER_ADAPTERS: AssistantProviderAdapter[] = [GEMINI_ONLY_ADAPTER];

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
  thinkingLevel?: GeminiThinkingLevel;
} {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const rawProvider = typeof b.provider === 'string' && b.provider.trim() ? b.provider.trim() : 'gemini';
  const adapter = getAssistantProviderAdapter(rawProvider, adapters);
  if (!adapter) {
    throw Object.assign(new Error('StudyWeb AI Workspace supports Google Gemini only.'), {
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
    rawMode === 'auto' ||
    rawMode === 'note' ||
    rawMode === 'flashcards' ||
    rawMode === 'mcq'
      ? rawMode
      : 'none';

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

  let thinkingLevel: GeminiThinkingLevel | undefined;
  if (b.thinkingLevel !== undefined && b.thinkingLevel !== null && b.thinkingLevel !== 'auto') {
    if (!isValidThinkingLevelString(b.thinkingLevel)) {
      throw Object.assign(new Error('Unsupported thinking level parameter.'), {
        statusCode: 400,
        code: 'invalid_request',
      });
    }
    thinkingLevel =
      resolveThinkingLevelForModel(model || DEFAULT_GEMINI_MODEL, b.thinkingLevel).level ??
      undefined;
  }

  return {
    providerId: adapter.id,
    model,
    messages,
    instructions,
    artifactMode,
    ...(thinkingLevel ? { thinkingLevel } : {}),
  };
}

function writeSse(res: AssistantHttpRes, event: string, data: unknown): void {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function extractUserGeminiConfig(body: unknown, headers?: RequestLike['headers']): UserAiConfig | null {
  const b = body && typeof body === 'object' ? (body as { byok?: unknown }) : undefined;
  const parsed = parseUserAiConfig(b?.byok, headers);
  if (!parsed || parsed.provider !== 'gemini') return null;
  return parsed;
}

export interface AssistantRouteOptions {
  adapters?: AssistantProviderAdapter[];
  usageLedger?: ServerUsageLedger;
  authenticate?: (
    req: RequestLike,
    opts?: { required?: boolean }
  ) => Promise<VerifiedFirebaseUser | null>;
  now?: () => Date;
  requireUserApiKey?: boolean;
  discoverModels?: (
    apiKey: string,
    opts?: { verify?: boolean; preferredModel?: string }
  ) => Promise<GeminiModelDiscoveryResult>;
}

const DEFAULT_USAGE_LEDGER = createInMemoryServerUsageLedger();

function resolveOptions(opts: AssistantRouteOptions = {}) {
  return {
    adapters: opts.adapters ?? DEFAULT_PROVIDER_ADAPTERS,
    usageLedger: opts.usageLedger ?? DEFAULT_USAGE_LEDGER,
    authFn: opts.authenticate ?? authenticateRequest,
    getNow: opts.now ?? (() => new Date()),
    requireUserApiKey: opts.requireUserApiKey ?? true,
    discoverModels: opts.discoverModels ?? fetchAvailableGeminiModels,
  };
}

/** GET /api/assistant/status — safe Gemini-only capability descriptor (zero secrets). */
export async function handleAssistantStatus(
  req: AssistantHttpReq,
  res: AssistantHttpRes,
  opts: AssistantRouteOptions = {}
): Promise<void> {
  if (req.method && req.method !== 'GET') {
    res.status(405).json({ error: { code: 'method_not_allowed', message: 'Method not allowed.' } });
    return;
  }
  const { adapters, authFn } = resolveOptions(opts);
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
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      mode: 'user-byok-only',
      textOnly: true,
      complianceGateActive: false,
      requiresAuthForChat: true,
      requiresUserApiKey: true,
      usesWebsiteApiKey: false,
      activeProviderId: 'gemini',
      activeModel: null,
      providers,
    });
  } catch (err) {
    if (err instanceof HttpSecurityError) {
      res.status(err.status).json({
        error: { code: err.status === 401 ? 'auth_required' : 'auth_error', message: err.message },
      });
      return;
    }
    res.status(500).json({
      error: { code: 'internal_error', message: 'Unable to load assistant status.' },
    });
  }
}

/**
 * POST /api/assistant/models — probes Google Gemini models available on the USER's key.
 * When `body.verify === true`, also runs a minimal text probe (`Reply with OK.`).
 * Never uses `process.env.GEMINI_API_KEY`, never logs or echoes the user's API key.
 */
export async function handleAssistantModels(
  req: AssistantHttpReq,
  res: AssistantHttpRes,
  opts: AssistantRouteOptions = {}
): Promise<void> {
  if (req.method && req.method !== 'POST') {
    res.status(405).json({ error: { code: 'method_not_allowed', message: 'Method not allowed.' } });
    return;
  }
  const { authFn, discoverModels } = resolveOptions(opts);
  try {
    const verifiedUser = await authFn(req, { required: true });
    if (!verifiedUser) {
      res.status(401).json({
        error: {
          code: 'auth_required',
          message: 'Sign in to your StudyWeb account to check Gemini model availability.',
        },
      });
      return;
    }

    const rate = checkRateLimit('assistant-models', `uid:${verifiedUser.uid}`, 15, 60_000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: {
          code: 'rate_limited',
          message: `Too many model checks. Wait ${rate.retryAfterSec}s before trying again.`,
        },
      });
      return;
    }

    const userAiConfig = extractUserGeminiConfig(req.body, req.headers);
    if (!userAiConfig) {
      res.status(403).json({
        error: {
          code: 'user_api_not_connected',
          message:
            'No Google Gemini API key provided. Add your Gemini API key in AI Settings. The website API key is not used.',
        },
      });
      return;
    }

    const bodyObj = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      verify?: unknown;
      preferredModel?: unknown;
    };
    const verify = bodyObj.verify === true;
    const preferredModel =
      typeof bodyObj.preferredModel === 'string'
        ? bodyObj.preferredModel.trim()
        : userAiConfig.verifiedModel || userAiConfig.model;

    const result = await discoverModels(userAiConfig.apiKey, { verify, preferredModel });
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof HttpSecurityError) {
      res.status(err.status).json({
        error: { code: err.status === 401 ? 'auth_required' : 'auth_error', message: err.message },
      });
      return;
    }
    const e = err as { statusCode?: number; code?: string; message?: string };
    const statusCode =
      e?.statusCode && e.statusCode >= 400 && e.statusCode < 600 ? e.statusCode : 502;
    res.status(statusCode).json({
      error: {
        code: e?.code || 'provider_error',
        message: sanitizeErrorMessage(err, e?.message || 'Could not retrieve Gemini models.'),
      },
    });
  }
}

/** GET /api/assistant/usage — server-enforced per-user usage & history snapshot. */
export async function handleAssistantUsage(
  req: AssistantHttpReq,
  res: AssistantHttpRes,
  opts: AssistantRouteOptions = {}
): Promise<void> {
  if (req.method && req.method !== 'GET') {
    res.status(405).json({ error: { code: 'method_not_allowed', message: 'Method not allowed.' } });
    return;
  }
  const { usageLedger, authFn, getNow } = resolveOptions(opts);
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
    res.status(200).json({
      scope: 'server_enforced',
      persistenceNote:
        'Server budgets are tracked per authenticated user in this backend instance (in-memory). Connect a shared store (Redis/Firestore) for strict cross-instance enforcement.',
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
}

/** POST /api/assistant/chat/stream — authenticated, rate-limited, BYOK-only Gemini SSE chat. */
export async function handleAssistantChatStream(
  req: AssistantHttpReq,
  res: AssistantHttpRes,
  opts: AssistantRouteOptions = {}
): Promise<void> {
  if (req.method && req.method !== 'POST') {
    res.status(405).json({ error: { code: 'method_not_allowed', message: 'Method not allowed.' } });
    return;
  }
  const { adapters, usageLedger, authFn, getNow, requireUserApiKey } = resolveOptions(opts);

  let verifiedUser: VerifiedFirebaseUser | null = null;
  let attemptRecorded = false;
  let abortController: AbortController | null = null;
  let onResponseClose: (() => void) | null = null;

  try {
    // 1. Strictly require authenticated Firebase user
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

    // 3. Validate request payload (Gemini only)
    const payload = validateAssistantChatRequest(req.body, adapters);
    const adapter = getAssistantProviderAdapter(payload.providerId, adapters);
    if (!adapter) {
      res.status(400).json({
        error: { code: 'invalid_provider', message: 'StudyWeb AI Workspace supports Google Gemini only.' },
      });
      return;
    }

    // 4. Strictly require the USER's connected Gemini API key — website API key is NEVER used
    const userAiConfig = extractUserGeminiConfig(req.body, req.headers);
    if (requireUserApiKey && !userAiConfig) {
      res.status(403).json({
        error: {
          code: 'user_api_not_connected',
          message:
            'The AI Assistant is unavailable because no Google Gemini API key is connected to your account. Add your Gemini API key in AI Settings. The website API key is not used.',
        },
      });
      return;
    }

    // 5. Honor explicit placeholder/disabled adapters when configured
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
    if (descriptor.implementationState === 'placeholder') {
      res.status(503).json({
        error: {
          code: 'provider_not_configured',
          message: descriptor.statusMessage,
          provider: descriptor.id,
        },
      });
      return;
    }

    // 6. Enforce server-side daily & monthly usage budgets BEFORE calling Gemini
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

    usageLedger.recordAttempt(verifiedUser.uid, now);
    attemptRecorded = true;

    // 7. Wire proper RESPONSE-disconnection cancellation (NOT IncomingMessage close!)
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

    const resolvedModel =
      payload.model ||
      userAiConfig?.verifiedModel ||
      userAiConfig?.model ||
      descriptor.defaultModel ||
      DEFAULT_GEMINI_MODEL;

    const usage = await adapter.streamChat({
      model: resolvedModel,
      messages: payload.messages,
      instructions: payload.instructions,
      artifactMode: payload.artifactMode,
      thinkingLevel: payload.thinkingLevel,
      userAiConfig: userAiConfig ?? undefined,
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
      model: resolvedModel,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens,
      ...(typeof usage.thoughtTokens === 'number' && usage.thoughtTokens > 0
        ? { thoughtTokens: usage.thoughtTokens }
        : {}),
      ...(usage.thinkingLevelUsed !== undefined
        ? { thinkingLevelUsed: usage.thinkingLevelUsed }
        : {}),
      rateLimit: usage.rateLimit,
    });
    writeSse(res, 'done', { ok: true });
    res.end();
  } catch (err) {
    if (err instanceof HttpSecurityError) {
      const code = err.status === 401 ? 'auth_required' : 'auth_error';
      if (res.headersSent) {
        if (!res.writableEnded) {
          writeSse(res, 'error', { code, message: err.message });
          res.end();
        }
      } else {
        res.status(err.status).json({
          error: { code, message: err.message },
        });
      }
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
    const message = sanitizeErrorMessage(err, e?.message || 'Unable to process assistant request.');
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
      res.off?.('close', onResponseClose);
    }
  }
}

const MAX_AGENT_TOOLS = 48;
const MAX_AGENT_INPUT_STEPS = 80;
const MAX_AGENT_INPUT_BYTES = 180_000;
const ALLOWED_AGENT_STEP_TYPES = new Set([
  'user_input',
  'model_output',
  'thought',
  'function_call',
  'function_result',
]);
const ALLOWED_RESOURCE_DELETE_TOOLS = new Set([
  'delete_flashcards',
  'delete_mcq_questions',
  'delete_mcq_deck',
  'delete_task',
  'delete_calendar_block',
]);
const FORBIDDEN_AGENT_TOOL_PATTERN =
  /(?:api[_-]?key|secret|credential|password|passphrase|token|encryption|decrypt|dek|kek|salt|auth|permission|role|admin|security|firewall|billing|purge|wipe|bulk|sql|db_|exec|eval|fs_|config)/i;

export interface AgentStepToolDeclaration {
  type: 'function';
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const DEFAULT_AGENT_STEP_TIMEOUT_MS = 48_000;

export interface AgentStepRunnerResult {
  id?: string;
  status?: string;
  outputText: string;
  steps: Array<Record<string, unknown>>;
  functionCalls: Array<{
    id: string;
    name: string;
    arguments: Record<string, unknown>;
  }>;
  thinkingLevelUsed?: GeminiThinkingLevel | null;
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    thoughtTokens?: number;
  };
}

export type AgentStepRunner = (params: {
  userAiConfig: UserAiConfig;
  model: string;
  input: string | Array<Record<string, unknown>>;
  systemInstruction?: string;
  tools: AgentStepToolDeclaration[];
  thinkingLevel?: GeminiThinkingLevel | null;
  signal: AbortSignal;
}) => Promise<AgentStepRunnerResult>;

export function validateAssistantAgentStepRequest(body: unknown): {
  model: string;
  input: string | Array<Record<string, unknown>>;
  systemInstruction?: string;
  tools: AgentStepToolDeclaration[];
  thinkingLevel?: GeminiThinkingLevel;
} {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const rawProvider = typeof b.provider === 'string' && b.provider.trim() ? b.provider.trim() : 'gemini';
  if (rawProvider !== 'gemini') {
    throw Object.assign(new Error('StudyWeb AI Workspace supports Google Gemini only.'), {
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

  const rawTools = Array.isArray(b.tools) ? b.tools : [];
  if (rawTools.length > MAX_AGENT_TOOLS) {
    throw Object.assign(new Error(`Too many tools declared (max ${MAX_AGENT_TOOLS}).`), {
      statusCode: 400,
      code: 'invalid_request',
    });
  }

  const tools: AgentStepToolDeclaration[] = [];
  for (const t of rawTools) {
    if (!t || typeof t !== 'object') {
      throw Object.assign(new Error('Invalid tool declaration.'), {
        statusCode: 400,
        code: 'invalid_request',
      });
    }
    const item = t as Record<string, unknown>;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (item.type !== 'function' || !/^[a-z][a-z0-9_]{1,63}$/.test(name)) {
      throw Object.assign(new Error('Tool declaration must be a valid snake_case function.'), {
        statusCode: 400,
        code: 'invalid_request',
      });
    }
    if (
      FORBIDDEN_AGENT_TOOL_PATTERN.test(name) ||
      (/delete/i.test(name) && !ALLOWED_RESOURCE_DELETE_TOOLS.has(name))
    ) {
      throw Object.assign(new Error(`Tool "${name}" is blocked by security policy.`), {
        statusCode: 403,
        code: 'forbidden_tool',
      });
    }
    const description =
      typeof item.description === 'string' ? item.description.trim().slice(0, 1_200) : '';
    const params = item.parameters as Record<string, unknown> | undefined;
    if (!params || typeof params !== 'object' || params.type !== 'object' || !params.properties || typeof params.properties !== 'object') {
      throw Object.assign(new Error(`Tool "${name}" parameters must be a JSON Schema object.`), {
        statusCode: 400,
        code: 'invalid_request',
      });
    }
    tools.push({
      type: 'function',
      name,
      description,
      parameters: {
        type: 'object',
        properties: params.properties as Record<string, unknown>,
        ...(Array.isArray(params.required)
          ? { required: params.required.filter((r): r is string => typeof r === 'string') }
          : {}),
      },
    });
  }

  let input: string | Array<Record<string, unknown>>;
  if (typeof b.input === 'string') {
    const clean = b.input.trim();
    if (!clean) {
      throw Object.assign(new Error('Agent input cannot be empty.'), {
        statusCode: 400,
        code: 'invalid_request',
      });
    }
    if (clean.length > MAX_AGENT_INPUT_BYTES) {
      throw Object.assign(new Error('Agent input exceeds maximum allowed size.'), {
        statusCode: 400,
        code: 'invalid_request',
      });
    }
    input = clean;
  } else if (Array.isArray(b.input) && b.input.length > 0) {
    if (b.input.length > MAX_AGENT_INPUT_STEPS) {
      throw Object.assign(new Error(`Agent turn exceeds maximum ${MAX_AGENT_INPUT_STEPS} steps.`), {
        statusCode: 400,
        code: 'invalid_request',
      });
    }
    const steps: Array<Record<string, unknown>> = [];
    for (const s of b.input) {
      if (!s || typeof s !== 'object' || Array.isArray(s)) {
        throw Object.assign(new Error('Invalid step entry in agent input.'), {
          statusCode: 400,
          code: 'invalid_request',
        });
      }
      const stepObj = s as Record<string, unknown>;
      if (typeof stepObj.type !== 'string' || !ALLOWED_AGENT_STEP_TYPES.has(stepObj.type)) {
        throw Object.assign(new Error('Unsupported agent step type.'), {
          statusCode: 400,
          code: 'invalid_request',
        });
      }
      steps.push(stepObj);
    }
    if (JSON.stringify(steps).length > MAX_AGENT_INPUT_BYTES) {
      throw Object.assign(new Error('Agent conversation payload exceeds maximum allowed size.'), {
        statusCode: 400,
        code: 'invalid_request',
      });
    }
    input = steps;
  } else {
    throw Object.assign(new Error('Agent input must be a non-empty string or step array.'), {
      statusCode: 400,
      code: 'invalid_request',
    });
  }

  const systemInstruction =
    typeof b.systemInstruction === 'string'
      ? b.systemInstruction.trim().slice(0, MAX_INSTRUCTIONS_CHARS) || undefined
      : undefined;

  let thinkingLevel: GeminiThinkingLevel | undefined;
  if (b.thinkingLevel !== undefined && b.thinkingLevel !== null && b.thinkingLevel !== 'auto') {
    if (!isValidThinkingLevelString(b.thinkingLevel)) {
      throw Object.assign(new Error('Unsupported thinking level parameter.'), {
        statusCode: 400,
        code: 'invalid_request',
      });
    }
    thinkingLevel =
      resolveThinkingLevelForModel(model || DEFAULT_GEMINI_MODEL, b.thinkingLevel).level ??
      undefined;
  }

  return {
    model,
    input,
    systemInstruction,
    tools,
    ...(thinkingLevel ? { thinkingLevel } : {}),
  };
}

async function runUserGeminiAgentStep(params: {
  userAiConfig: UserAiConfig;
  model: string;
  input: string | Array<Record<string, unknown>>;
  systemInstruction?: string;
  tools: AgentStepToolDeclaration[];
  thinkingLevel?: GeminiThinkingLevel | null;
  signal: AbortSignal;
}): Promise<AgentStepRunnerResult> {
  const selectedModel = sanitizeUserGeminiModel(
    params.model || params.userAiConfig.verifiedModel || params.userAiConfig.model
  );
  const resolvedThinking = resolveThinkingLevelForModel(selectedModel, params.thinkingLevel);
  const ai = new GoogleGenAI({
    apiKey: params.userAiConfig.apiKey.trim(),
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  try {
    // Stateless BYOK Interactions call (`store: false` — caller replays steps cleanly)
    const interaction = await ai.interactions.create(
      {
        model: selectedModel,
        input: params.input as unknown as Parameters<typeof ai.interactions.create>[0]['input'],
        ...(params.systemInstruction ? { system_instruction: params.systemInstruction } : {}),
        ...(resolvedThinking.level
          ? { generation_config: { thinking_level: resolvedThinking.level } }
          : {}),
        ...(params.tools.length > 0
          ? {
              tools: params.tools as unknown as Parameters<typeof ai.interactions.create>[0]['tools'],
            }
          : {}),
        store: false,
      },
      { signal: params.signal }
    );

    const rawSteps = Array.isArray((interaction as { steps?: unknown }).steps)
      ? ((interaction as { steps: Array<Record<string, unknown>> }).steps)
      : [];

    const functionCalls: AgentStepRunnerResult['functionCalls'] = [];
    for (const step of rawSteps) {
      if (step && step.type === 'function_call') {
        const name = typeof step.name === 'string' ? step.name.trim() : '';
        const id =
          typeof step.id === 'string' && step.id.trim()
            ? step.id.trim()
            : `call_${functionCalls.length + 1}`;
        const rawArgs = step.arguments;
        const argsObj =
          rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
            ? (rawArgs as Record<string, unknown>)
            : {};
        if (name) {
          functionCalls.push({ id, name, arguments: argsObj });
        }
      }
    }

    const u = ((interaction as { usage?: Record<string, unknown> }).usage || {}) as Record<
      string,
      unknown
    >;
    const inputTokens = readUsageNumber(u, ['total_input_tokens', 'input_tokens', 'prompt_tokens']);
    const outputTokens = readUsageNumber(u, ['total_output_tokens', 'output_tokens', 'candidates_tokens']);
    const thoughtTokens = readUsageNumber(u, [
      'total_thought_tokens',
      'thought_tokens',
      'thoughts_token_count',
      'reasoning_tokens',
    ]);
    const totalTokens = readUsageNumber(u, ['total_tokens']) || inputTokens + outputTokens;

    return {
      id: typeof interaction.id === 'string' ? interaction.id : undefined,
      status: typeof (interaction as { status?: unknown }).status === 'string'
        ? (interaction as { status: string }).status
        : undefined,
      outputText: typeof interaction.output_text === 'string' ? interaction.output_text : '',
      steps: rawSteps,
      functionCalls,
      thinkingLevelUsed: resolvedThinking.level,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens,
        ...(thoughtTokens > 0 ? { thoughtTokens } : {}),
      },
    };
  } catch (err) {
    if (params.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
      const abortErr = new Error('Response stopped.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    const mapped = mapUserProviderError(err, 'Gemini');
    throw Object.assign(new Error(mapped.message), {
      statusCode: mapped.statusCode,
      code: mapped.code,
    });
  }
}

export interface AssistantAgentRouteOptions extends AssistantRouteOptions {
  runAgentStep?: AgentStepRunner;
  stepTimeoutMs?: number;
}

/**
 * POST /api/assistant/agent/step — stateless, authenticated, rate-limited, BYOK-only
 * Gemini function-calling step endpoint. Never receives decrypted workspace state,
 * bounds upstream step duration cleanly below Vercel's serverless limit, and never
 * falls back to process.env.GEMINI_API_KEY.
 */
export async function handleAssistantAgentStep(
  req: AssistantHttpReq,
  res: AssistantHttpRes,
  opts: AssistantAgentRouteOptions = {}
): Promise<void> {
  if (req.method && req.method !== 'POST') {
    res.status(405).json({ error: { code: 'method_not_allowed', message: 'Method not allowed.' } });
    return;
  }
  const { usageLedger, authFn, getNow, requireUserApiKey } = resolveOptions(opts);
  const runAgentStep = opts.runAgentStep ?? runUserGeminiAgentStep;
  const stepTimeoutMs = Math.max(
    50,
    Math.min(55_000, opts.stepTimeoutMs ?? DEFAULT_AGENT_STEP_TIMEOUT_MS)
  );

  let verifiedUser: VerifiedFirebaseUser | null = null;
  let attemptRecorded = false;
  let timedOut = false;
  let clientClosed = false;
  const abortController = new AbortController();
  const timeoutHandle = globalThis.setTimeout(() => {
    timedOut = true;
    abortController.abort();
  }, stepTimeoutMs);
  const onClose = () => {
    if (!res.writableEnded) {
      clientClosed = true;
      abortController.abort();
    }
  };
  res.on('close', onClose);

  try {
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

    const rate = checkRateLimit('assistant-agent', `uid:${verifiedUser.uid}`, 30, 60_000);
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

    const payload = validateAssistantAgentStepRequest(req.body);
    const userAiConfig = extractUserGeminiConfig(req.body, req.headers);
    if (requireUserApiKey && !userAiConfig) {
      res.status(403).json({
        error: {
          code: 'user_api_not_connected',
          message:
            'No Google Gemini API key is connected to your account. Add your Gemini API key in AI Settings. The website API key is not used.',
        },
      });
      return;
    }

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

    usageLedger.recordAttempt(verifiedUser.uid, now);
    attemptRecorded = true;

    const resolvedModel =
      payload.model ||
      userAiConfig?.verifiedModel ||
      userAiConfig?.model ||
      DEFAULT_GEMINI_MODEL;

    const result = await runAgentStep({
      userAiConfig: userAiConfig as UserAiConfig,
      model: resolvedModel,
      input: payload.input,
      systemInstruction: payload.systemInstruction,
      tools: payload.tools,
      ...(payload.thinkingLevel ? { thinkingLevel: payload.thinkingLevel } : {}),
      signal: abortController.signal,
    });

    if (timedOut) {
      usageLedger.recordFailure(verifiedUser.uid, false, getNow());
      if (!res.writableEnded && !res.headersSent) {
        res.status(504).json({
          error: {
            code: 'provider_timeout',
            message:
              'This AI step took too long and timed out cleanly before finishing. Try narrowing the request.',
          },
        });
      }
      return;
    }

    usageLedger.recordSuccess(
      verifiedUser.uid,
      {
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        totalTokens: result.usage.totalTokens,
        rateLimit: null,
      },
      getNow()
    );

    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ ok: true, model: resolvedModel, ...result });
  } catch (err) {
    if (err instanceof HttpSecurityError) {
      res.status(err.status).json({
        error: { code: err.status === 401 ? 'auth_required' : 'auth_error', message: err.message },
      });
      return;
    }
    const e = err as { statusCode?: number; code?: string; message?: string; name?: string };
    const isTimeout = timedOut && !clientClosed;
    const aborted = !isTimeout && Boolean(abortController.signal.aborted || e?.name === 'AbortError');
    if (verifiedUser && attemptRecorded) {
      usageLedger.recordFailure(verifiedUser.uid, aborted, getNow());
    }
    if (isTimeout) {
      if (!res.writableEnded && !res.headersSent) {
        res.status(504).json({
          error: {
            code: 'provider_timeout',
            message:
              'This AI step took too long and timed out cleanly before finishing. Try narrowing the request.',
          },
        });
      }
      return;
    }
    if (aborted) {
      if (!res.writableEnded) res.end();
      return;
    }
    const statusCode =
      e?.statusCode && e.statusCode >= 400 && e.statusCode < 600 ? e.statusCode : 500;
    const code = e?.code || 'provider_error';
    const message = sanitizeErrorMessage(err, e?.message || 'Unable to complete agent step.');
    if (!res.writableEnded && !res.headersSent) {
      res.status(statusCode).json({ error: { code, message } });
    }
  } finally {
    globalThis.clearTimeout(timeoutHandle);
    res.off?.('close', onClose);
  }
}

export function registerAssistantProviderRoutes(
  app: Express,
  opts: AssistantAgentRouteOptions = {}
): void {
  app.get('/api/assistant/status', (req: Request, res: Response) => {
    void handleAssistantStatus(req, res, opts);
  });
  app.post('/api/assistant/models', (req: Request, res: Response) => {
    void handleAssistantModels(req, res, opts);
  });
  app.get('/api/assistant/usage', (req: Request, res: Response) => {
    void handleAssistantUsage(req, res, opts);
  });
  app.post('/api/assistant/chat/stream', (req: Request, res: Response) => {
    void handleAssistantChatStream(req, res, opts);
  });
  app.post('/api/assistant/agent/step', (req: Request, res: Response) => {
    void handleAssistantAgentStep(req, res, opts);
  });
}
