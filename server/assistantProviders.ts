/**
 * Modular server-side AI proxy for StudyWeb AI Workspace.
 *
 * Strict API-key policy:
 * - NEVER reads, checks, or uses the website's server API key (GEMINI_API_KEY).
 * - Requires BOTH:
 *     1) An authenticated Firebase user (`401 auth_required`), AND
 *     2) The user account's own connected BYOK API key passed ephemerally per request
 *        (`403 user_api_not_connected` when absent).
 * - User API keys are used strictly in-memory for the single outbound call — NEVER
 *   logged, stored on the server, written to Firestore, or echoed in any response.
 * - Enforces rate limiting AND daily/monthly usage budgets server-side per uid.
 * - Validates user-supplied OpenAI-compatible base URLs against SSRF via assertSafeAiBaseUrl.
 * - Cancels upstream generation on RESPONSE disconnection (res.on('close') when
 *   !res.writableEnded), NOT IncomingMessage close.
 * - Validates structured artifacts emitted by providers before streaming `event: artifact`.
 * - Text-only assistant: rejects non-text modalities, image uploads, audio, or agent tools.
 */

import { GoogleGenAI } from '@google/genai';
import type { Express, Request, Response } from 'express';
import {
  DEFAULT_GROK_BASE_URL,
  DEFAULT_GROK_MODEL,
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_OPENAI_MODEL,
  type UserAiConfig,
  parseUserAiConfig,
} from './aiRouter.ts';
import {
  ARTIFACT_JSON_SCHEMAS,
  AssistantArtifactMode,
  validateStructuredArtifact,
} from '../src/lib/assistantArtifactSchema.ts';
import {
  HttpSecurityError,
  VerifiedFirebaseUser,
  assertSafeAiBaseUrl,
  authenticateRequest,
  checkRateLimit,
  getClientIp,
  safeExternalFetch,
  sanitizeErrorMessage,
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
    userAiConfig?: UserAiConfig;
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
const MAX_SSE_STREAM_BYTES = 4 * 1024 * 1024;
const USER_GEMINI_DEFAULT_MODEL = 'gemini-helium';

function buildArtifactSchema(mode: Exclude<AssistantArtifactMode, 'none'>): Record<string, unknown> {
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

function sanitizeUserGeminiModel(raw: string | undefined): string {
  const m = (raw || '').trim();
  if (!m) return USER_GEMINI_DEFAULT_MODEL;
  if (/^gemini-(?:1\.5|2\.0|pro\b)/i.test(m)) return USER_GEMINI_DEFAULT_MODEL;
  return m;
}

function mapUserProviderError(err: unknown, providerLabel: string): {
  statusCode: number;
  code: string;
  message: string;
} {
  const raw = sanitizeErrorMessage(err, `Your connected ${providerLabel} API request failed.`);
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN;
  const upper = raw.toUpperCase();

  if (
    status === 401 ||
    status === 403 ||
    upper.includes('PERMISSION_DENIED') ||
    upper.includes('API_KEY_INVALID') ||
    upper.includes('INVALID_API_KEY')
  ) {
    return {
      statusCode: 403,
      code: 'provider_error',
      message: `Your connected ${providerLabel} API key was rejected or lacks access to this model. Update it in Profile & Vault.`,
    };
  }
  if (status === 429 || upper.includes('RESOURCE_EXHAUSTED') || upper.includes('QUOTA')) {
    return {
      statusCode: 429,
      code: 'rate_limited',
      message: `Your connected ${providerLabel} API hit a rate limit or quota limit. Wait a moment and try again.`,
    };
  }
  if (status === 404 || upper.includes('NOT_FOUND')) {
    return {
      statusCode: 404,
      code: 'invalid_model',
      message: `The selected model is not available on your connected ${providerLabel} account.`,
    };
  }
  return {
    statusCode: status >= 400 && status < 600 ? status : 502,
    code: 'provider_error',
    message: raw,
  };
}

function emitValidatedArtifact(params: {
  rawJson: string;
  artifactMode: Exclude<AssistantArtifactMode, 'none'>;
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
 * Stream chat using ONLY the user's connected Gemini API key.
 * NEVER reads or falls back to process.env.GEMINI_API_KEY.
 */
async function streamWithUserGemini(params: {
  userAiConfig: UserAiConfig;
  model: string;
  messages: AssistantChatPayloadMessage[];
  instructions?: string;
  artifactMode: AssistantArtifactMode;
  signal: AbortSignal;
  onDelta: (text: string) => void;
  onArtifact?: (rawArtifact: unknown) => void;
}) {
  const selectedModel = sanitizeUserGeminiModel(
    params.model || params.userAiConfig.verifiedModel || params.userAiConfig.model
  );
  const { input, systemMessages } = buildInputFromMessages(params.messages);
  if (!input) {
    throw Object.assign(new Error('Message cannot be empty.'), {
      statusCode: 400,
      code: 'invalid_request',
    });
  }

  const structuredMode: Exclude<AssistantArtifactMode, 'none'> | null =
    params.artifactMode === 'note' ||
    params.artifactMode === 'flashcards' ||
    params.artifactMode === 'mcq'
      ? params.artifactMode
      : null;
  const systemInstruction = [
    params.instructions?.trim() || '',
    ...systemMessages,
    structuredMode
      ? `Return ONLY valid JSON matching the requested ${structuredMode} schema. Do not wrap in markdown code fences.`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n') || undefined;

  const ai = new GoogleGenAI({
    apiKey: params.userAiConfig.apiKey.trim(),
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let jsonBuffer = '';

  try {
    const stream = await ai.interactions.create({
      model: selectedModel,
      input,
      ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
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
    });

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
          else params.onDelta(delta.text);
        }
      } else if (event.event_type === 'interaction.completed') {
        const interaction = event.interaction as { usage?: Record<string, unknown> } | undefined;
        const u = interaction?.usage;
        if (u && typeof u === 'object') {
          inputTokens = readUsageNumber(u, ['total_input_tokens', 'input_tokens', 'prompt_tokens']);
          outputTokens = readUsageNumber(u, ['total_output_tokens', 'output_tokens', 'candidates_tokens']);
          totalTokens = readUsageNumber(u, ['total_tokens']) || inputTokens + outputTokens;
        }
      }
    }

    if (params.signal.aborted) {
      const abortErr = new Error('Response stopped.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }

    if (structuredMode) {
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

/**
 * Stream chat using ONLY the user's connected Grok or OpenAI-compatible API key.
 * Validates baseUrl strictly via assertSafeAiBaseUrl() and safeExternalFetch().
 */
async function streamWithUserOpenAiCompatible(params: {
  userAiConfig: UserAiConfig;
  model: string;
  messages: AssistantChatPayloadMessage[];
  instructions?: string;
  artifactMode: AssistantArtifactMode;
  signal: AbortSignal;
  onDelta: (text: string) => void;
  onArtifact?: (rawArtifact: unknown) => void;
}) {
  const isGrok = params.userAiConfig.provider === 'grok';
  const providerLabel = isGrok ? 'Grok' : 'OpenAI-compatible';
  const rawBaseUrl = isGrok
    ? DEFAULT_GROK_BASE_URL
    : params.userAiConfig.baseUrl || DEFAULT_OPENAI_BASE_URL;
  const safeBaseUrl = (await assertSafeAiBaseUrl(rawBaseUrl)).replace(/\/+$/, '');
  const endpoint = `${safeBaseUrl}/chat/completions`;
  const selectedModel =
    params.model.trim() ||
    params.userAiConfig.verifiedModel ||
    params.userAiConfig.model ||
    (isGrok ? DEFAULT_GROK_MODEL : DEFAULT_OPENAI_MODEL);

  const structuredMode: Exclude<AssistantArtifactMode, 'none'> | null =
    params.artifactMode === 'note' ||
    params.artifactMode === 'flashcards' ||
    params.artifactMode === 'mcq'
      ? params.artifactMode
      : null;

  const systemParts = [
    params.instructions?.trim() || '',
    structuredMode
      ? `Return ONLY valid JSON matching this schema (no markdown fences): ${JSON.stringify(buildArtifactSchema(structuredMode))}`
      : '',
  ].filter(Boolean);

  const apiMessages = [
    ...(systemParts.length > 0 ? [{ role: 'system', content: systemParts.join('\n\n') }] : []),
    ...params.messages.map((m) => ({ role: m.role, content: m.content })),
  ];

  const response = await safeExternalFetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      Authorization: `Bearer ${params.userAiConfig.apiKey.trim()}`,
    },
    body: JSON.stringify({
      model: selectedModel,
      messages: apiMessages,
      stream: true,
      stream_options: { include_usage: true },
      ...(structuredMode ? { response_format: { type: 'json_object' } } : {}),
    }),
    signal: params.signal,
    maxBytes: MAX_SSE_STREAM_BYTES,
  });

  if (!response.ok) {
    let errText = `HTTP ${response.status}`;
    try {
      const json = (await response.json()) as { error?: { message?: string } };
      if (json?.error?.message) errText = json.error.message;
    } catch {
      // ignore non-json error body
    }
    const mapped = mapUserProviderError(
      Object.assign(new Error(errText), { status: response.status }),
      providerLabel
    );
    throw Object.assign(new Error(mapped.message), {
      statusCode: mapped.statusCode,
      code: mapped.code,
    });
  }

  if (!response.body) {
    throw Object.assign(new Error(`${providerLabel} returned an empty stream.`), {
      statusCode: 502,
      code: 'provider_error',
    });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let jsonBuffer = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;

  try {
    while (true) {
      if (params.signal.aborted) {
        const abortErr = new Error('Response stopped.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const data = trimmed.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try {
          const parsed = JSON.parse(data) as {
            choices?: Array<{ delta?: { content?: string } }>;
            usage?: Record<string, unknown>;
          };
          const content = parsed.choices?.[0]?.delta?.content;
          if (typeof content === 'string' && content) {
            if (structuredMode) jsonBuffer += content;
            else params.onDelta(content);
          }
          if (parsed.usage && typeof parsed.usage === 'object') {
            inputTokens = readUsageNumber(parsed.usage, ['prompt_tokens', 'input_tokens']);
            outputTokens = readUsageNumber(parsed.usage, ['completion_tokens', 'output_tokens']);
            totalTokens = readUsageNumber(parsed.usage, ['total_tokens']) || inputTokens + outputTokens;
          }
        } catch {
          // ignore non-JSON keepalive frames
        }
      }
    }

    if (structuredMode) {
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
      rateLimit: null,
    };
  } finally {
    reader.releaseLock();
  }
}

function createByokAdapter(params: {
  id: AssistantProviderId;
  displayName: string;
  externalDashboardUrl: string;
  quotaExposure: QuotaExposureKind;
}): AssistantProviderAdapter {
  return {
    id: params.id,
    getSafeDescriptor() {
      return {
        id: params.id,
        displayName: params.displayName,
        implementationState: 'implemented',
        status: 'not_configured',
        statusMessage:
          'Uses only the API key connected to your StudyWeb account in Profile & Vault. The website API key is never used here.',
        serverKeyConfigured: false,
        supportsStreaming: true,
        supportsStructuredArtifacts: true,
        quotaExposure: params.quotaExposure,
        externalDashboardUrl: params.externalDashboardUrl,
        defaultModel: null,
        availableModels: [],
      };
    },
    async streamChat({ model, messages, instructions, artifactMode, userAiConfig, signal, onDelta, onArtifact }) {
      if (!userAiConfig || !userAiConfig.apiKey.trim()) {
        throw Object.assign(
          new Error(
            'No API key is connected to your account. Connect your own API key in Profile & Vault to enable the AI Assistant. The website API key is not used.'
          ),
          { statusCode: 403, code: 'user_api_not_connected' }
        );
      }

      if (userAiConfig.provider === 'gemini') {
        return streamWithUserGemini({
          userAiConfig,
          model,
          messages,
          instructions,
          artifactMode: artifactMode ?? 'none',
          signal,
          onDelta,
          onArtifact,
        });
      }

      return streamWithUserOpenAiCompatible({
        userAiConfig,
        model,
        messages,
        instructions,
        artifactMode: artifactMode ?? 'none',
        signal,
        onDelta,
        onArtifact,
      });
    },
  };
}

export const DEFAULT_PROVIDER_ADAPTERS: AssistantProviderAdapter[] = [
  createByokAdapter({
    id: 'gemini',
    displayName: 'Google Gemini API (Your Key)',
    externalDashboardUrl: 'https://aistudio.google.com/usage',
    quotaExposure: 'none',
  }),
  createByokAdapter({
    id: 'openai',
    displayName: 'OpenAI / Compatible API (Your Key)',
    externalDashboardUrl: 'https://platform.openai.com/usage',
    quotaExposure: 'headers',
  }),
  {
    id: 'anthropic',
    getSafeDescriptor() {
      return {
        id: 'anthropic',
        displayName: 'Anthropic API',
        implementationState: 'placeholder',
        status: 'not_configured',
        statusMessage: 'Placeholder adapter only. Connect a Gemini, Grok, or OpenAI-compatible key in Profile & Vault.',
        serverKeyConfigured: false,
        supportsStreaming: true,
        supportsStructuredArtifacts: true,
        quotaExposure: 'headers',
        externalDashboardUrl: 'https://console.anthropic.com/settings/usage',
        defaultModel: null,
        availableModels: [],
      };
    },
    async streamChat() {
      throw Object.assign(
        new Error('Anthropic is not enabled for account API keys yet. Use Gemini, Grok, or OpenAI-compatible in Profile & Vault.'),
        { statusCode: 503, code: 'provider_not_configured' }
      );
    },
  },
  createByokAdapter({
    id: 'custom',
    displayName: 'Grok / Custom OpenAI-Compatible (Your Key)',
    externalDashboardUrl: '',
    quotaExposure: 'none',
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
  /**
   * When true (default), strictly requires a user-connected BYOK API key on every
   * chat request. Website GEMINI_API_KEY is NEVER used regardless of this flag.
   */
  requireUserApiKey?: boolean;
}

export function registerAssistantProviderRoutes(
  app: Express,
  opts: AssistantRouteOptions = {}
): void {
  const adapters = opts.adapters ?? DEFAULT_PROVIDER_ADAPTERS;
  const usageLedger = opts.usageLedger ?? createInMemoryServerUsageLedger();
  const authFn = opts.authenticate ?? authenticateRequest;
  const getNow = opts.now ?? (() => new Date());
  const requireUserApiKey = opts.requireUserApiKey ?? true;

  // Safe provider catalog (NEVER uses or exposes website GEMINI_API_KEY)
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
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        mode: 'user-byok-only',
        textOnly: true,
        complianceGateActive: false,
        requiresAuthForChat: true,
        requiresUserApiKey: true,
        usesWebsiteApiKey: false,
        activeProviderId: null,
        activeModel: null,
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

  // Authenticated, rate-limited, BYOK-only SSE chat endpoint
  app.post('/api/assistant/chat/stream', async (req: Request, res: Response) => {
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

      // 3. Validate request payload
      const payload = validateAssistantChatRequest(req.body, adapters);
      const adapter = getAssistantProviderAdapter(payload.providerId, adapters);
      if (!adapter) {
        res.status(400).json({
          error: { code: 'invalid_provider', message: 'Unsupported AI provider.' },
        });
        return;
      }

      // 4. Strictly require the USER's connected API key — website API key is NEVER used
      const userAiConfig = parseUserAiConfig(
        (req.body as { byok?: unknown } | undefined)?.byok,
        req.headers
      );
      if (requireUserApiKey && !userAiConfig) {
        res.status(403).json({
          error: {
            code: 'user_api_not_connected',
            message:
              'The AI Assistant is unavailable because no API key is connected to your account. Connect your own API key in Profile & Vault. The website API key is not used.',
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

      // 6. Enforce server-side daily & monthly usage budgets BEFORE calling provider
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

      const usage = await adapter.streamChat({
        model: payload.model || descriptor.defaultModel || '',
        messages: payload.messages,
        instructions: payload.instructions,
        artifactMode: payload.artifactMode,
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
        model:
          payload.model ||
          userAiConfig?.verifiedModel ||
          userAiConfig?.model ||
          descriptor.defaultModel ||
          '',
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
        res.off('close', onResponseClose);
      }
    }
  });
}
