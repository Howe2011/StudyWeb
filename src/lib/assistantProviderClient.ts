/**
 * Frontend client for StudyWeb's Google Gemini-only AI Workspace backend.
 *
 * Security invariants:
 * - Never reads or relies on any website/server API key.
 * - Sends existing Firebase authentication headers via buildApiHeaders() on every request.
 * - Passes the user's own connected Gemini API key ephemerally in request body only.
 * - Rejects incomplete SSE streams that terminate without an explicit `event: done`.
 * - Validates streamed structured artifacts through validateStructuredArtifact() before UI preview.
 * - Provides clear error messages for HTTP 404, 401, 403, invalid key, rate limits, and network failures.
 */

import { buildApiHeaders } from './apiAuthHeaders';
import {
  AssistantArtifactMode,
  StructuredArtifactPayload,
  validateStructuredArtifact,
} from './assistantArtifactSchema';
import type {
  AssistantModelCapabilityFields,
  GeminiThinkingLevel,
  ModelAccessTier,
  ModelPerformanceTier,
  ModelReasoningTier,
  ModelSpeedTier,
} from './assistant/modelCapabilities';
import type { QuotaErrorClassification } from './assistant/modelHealthStore';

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
  AssistantModelCapabilityFields,
  GeminiThinkingLevel,
  ModelAccessTier,
  ModelPerformanceTier,
  ModelReasoningTier,
  ModelSpeedTier,
};

export interface AssistantModelOption extends AssistantModelCapabilityFields {
  id: string;
  label: string;
  description: string;
  reasoning: ModelReasoningTier;
  speed: ModelSpeedTier;
  tier: ModelAccessTier;
  available: boolean;
  unavailableReason?: string;
  inputCostPerMillionUsd: number | null;
  outputCostPerMillionUsd: number | null;
}

export interface AssistantProviderInfo {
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
  availableModels: AssistantModelOption[];
  complianceNote?: string;
}

export interface AssistantServerStatus {
  mode: string;
  textOnly: boolean;
  complianceGateActive: boolean;
  requiresAuthForChat: boolean;
  requiresUserApiKey?: boolean;
  usesWebsiteApiKey?: boolean;
  activeProviderId: AssistantProviderId | null;
  activeModel: string | null;
  providers: AssistantProviderInfo[];
}

export interface AssistantRateLimitSnapshot {
  requestsRemaining: number | null;
  requestsLimit: number | null;
  tokensRemaining: number | null;
  tokensLimit: number | null;
  resetAt: string | null;
}

export interface ServerAssistantUsageBucket {
  attemptedRequests: number;
  successfulRequests: number;
  failedRequests: number;
  abortedRequests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface ServerAssistantUsageHistoryEntry extends ServerAssistantUsageBucket {
  date: string;
}

export interface ServerAssistantUsageSnapshot {
  scope: 'server_enforced';
  persistenceNote: string;
  uid: string;
  timezone: 'UTC';
  limits: {
    dailyRequestsLimit: number;
    dailyTokensLimit: number;
    monthlyTokensLimit: number;
  };
  dailyKey: string;
  monthlyKey: string;
  today: ServerAssistantUsageBucket;
  month: ServerAssistantUsageBucket;
  history: ServerAssistantUsageHistoryEntry[];
  providerReportedQuota: AssistantRateLimitSnapshot | null;
}

export interface AssistantStreamUsageEvent {
  provider: AssistantProviderId;
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  thoughtTokens?: number;
  thinkingLevelUsed?: GeminiThinkingLevel | null;
  rateLimit: AssistantRateLimitSnapshot | null;
}

export interface GeminiModelsResponse {
  ok: boolean;
  models: AssistantModelOption[];
  defaultModel: string | null;
  checkedAt: string;
  verified?: boolean;
  verifiedModel?: string | null;
  message?: string;
}

export type AssistantProviderErrorCode =
  | 'auth_required'
  | 'user_api_not_connected'
  | 'user_api_invalid'
  | 'usage_budget_exceeded'
  | 'provider_compliance_disabled'
  | 'provider_not_configured'
  | 'invalid_model'
  | 'rate_limited'
  | 'provider_timeout'
  | 'invalid_request'
  | 'endpoint_not_found'
  | 'stream_interrupted'
  | 'aborted'
  | 'offline'
  | 'provider_error';

export interface AssistantProviderErrorDetails {
  quotaClassification?: QuotaErrorClassification;
  retryAfterMs?: number;
  resetAt?: number;
  quotaMetric?: string;
  quotaId?: string;
  affectedModelId?: string;
  billingRequired?: boolean;
}

export class AssistantProviderError extends Error {
  readonly code: AssistantProviderErrorCode;
  readonly status?: number;
  readonly quotaClassification?: QuotaErrorClassification;
  readonly retryAfterMs?: number;
  readonly resetAt?: number;
  readonly quotaMetric?: string;
  readonly quotaId?: string;
  readonly affectedModelId?: string;
  readonly billingRequired?: boolean;

  constructor(
    code: AssistantProviderErrorCode,
    message: string,
    status?: number,
    details?: AssistantProviderErrorDetails
  ) {
    super(message);
    this.name = 'AssistantProviderError';
    this.code = code;
    this.status = status;
    this.quotaClassification = details?.quotaClassification;
    this.retryAfterMs = details?.retryAfterMs;
    this.resetAt = details?.resetAt;
    this.quotaMetric = details?.quotaMetric;
    this.quotaId = details?.quotaId;
    this.affectedModelId = details?.affectedModelId;
    this.billingRequired = details?.billingRequired;
  }
}

export interface ParsedSseEvent {
  event: string;
  data: string;
}

/**
 * Empty placeholder kept strictly for disconnected/unfetched state so the UI
 * NEVER displays fake, placeholder, or unavailable models as if they were real choices.
 * Live models are populated exclusively from Google's v1beta/models catalogue.
 */
export const FALLBACK_GEMINI_MODELS: AssistantModelOption[] = [];

export function getFallbackProviderCatalog(): AssistantServerStatus {
  return {
    mode: 'user-byok-only',
    textOnly: true,
    complianceGateActive: false,
    requiresAuthForChat: true,
    requiresUserApiKey: true,
    usesWebsiteApiKey: false,
    activeProviderId: 'gemini',
    activeModel: null,
    providers: [
      {
        id: 'gemini',
        displayName: 'Google Gemini API (Your Key)',
        implementationState: 'implemented',
        status: 'not_configured',
        statusMessage:
          'Connect your own Google Gemini API key in AI Settings. The website API key is never used.',
        serverKeyConfigured: false,
        supportsStreaming: true,
        supportsStructuredArtifacts: true,
        quotaExposure: 'none',
        externalDashboardUrl: 'https://aistudio.google.com/usage',
        defaultModel: null,
        availableModels: [],
        complianceNote:
          'Google Gemini API access follows Google’s eligibility and audience terms. Users supply and manage their own API key.',
      },
    ],
  };
}

export function parseSseBuffer(buffer: string): {
  events: ParsedSseEvent[];
  remainder: string;
} {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const blocks = normalized.split('\n\n');
  const remainder = blocks.pop() ?? '';
  const events: ParsedSseEvent[] = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        event = line.slice(6).trim() || 'message';
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length > 0) {
      events.push({ event, data: dataLines.join('\n') });
    }
  }
  return { events, remainder };
}

function formatHttpErrorMessage(status: number, endpointLabel: string): string {
  if (status === 404) {
    return `The ${endpointLabel} endpoint was not found (HTTP 404). Make sure the latest API routes are deployed and restart the server if running locally.`;
  }
  if (status === 401) {
    return 'Sign in to your StudyWeb account to continue.';
  }
  if (status === 429) {
    return 'Rate limit reached. Wait a moment and try again.';
  }
  if (status === 504) {
    return 'The AI request timed out before Gemini responded. Try narrowing the request or retrying.';
  }
  return `Server returned HTTP ${status}.`;
}

function mapErrorCode(rawCode: string | undefined, status: number): AssistantProviderErrorCode {
  if (
    rawCode === 'auth_required' ||
    rawCode === 'user_api_not_connected' ||
    rawCode === 'user_api_invalid' ||
    rawCode === 'usage_budget_exceeded' ||
    rawCode === 'provider_compliance_disabled' ||
    rawCode === 'provider_not_configured' ||
    rawCode === 'invalid_model' ||
    rawCode === 'rate_limited' ||
    rawCode === 'provider_timeout' ||
    rawCode === 'invalid_request' ||
    rawCode === 'endpoint_not_found' ||
    rawCode === 'stream_interrupted'
  ) {
    return rawCode;
  }
  if (status === 404) return 'endpoint_not_found';
  if (status === 401) return 'auth_required';
  if (status === 403) return 'user_api_not_connected';
  if (status === 429) return 'rate_limited';
  if (status === 504) return 'provider_timeout';
  if (status === 503) return 'provider_not_configured';
  return 'provider_error';
}

export const AGENT_STEP_CLIENT_TIMEOUT_MS = 50_000;

export function isTransientRetryableError(err: unknown): boolean {
  if (!(err instanceof AssistantProviderError)) return false;
  if (err.code === 'aborted' || err.code === 'provider_timeout') return false;
  if (
    err.quotaClassification === 'model_quota_exhausted' ||
    err.quotaClassification === 'project_quota_exhausted' ||
    err.quotaClassification === 'billing_required' ||
    err.quotaClassification === 'permission_denied' ||
    err.quotaClassification === 'model_unavailable' ||
    err.quotaClassification === 'invalid_key' ||
    err.quotaClassification === 'invalid_request'
  ) {
    return false;
  }
  if (err.code === 'rate_limited') return true;
  if (err.code === 'provider_error' && (err.status === 502 || err.status === 503 || err.status === 429)) {
    return true;
  }
  return false;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AssistantProviderError('aborted', 'Response stopped.'));
      return;
    }
    const timer = globalThis.setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(new AssistantProviderError('aborted', 'Response stopped.'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

export async function retryTransientAsync<T>(params: {
  fn: (attemptNumber: number) => Promise<T>;
  maxRetries?: number;
  baseDelayMs?: number;
  signal?: AbortSignal;
  shouldRetry?: (err: unknown, attempt: number) => boolean;
  onAttempt?: (attemptNumber: number) => void;
  onRetry?: (retryNumber: number, err: unknown, delayMs: number) => void;
}): Promise<T> {
  const maxRetries = Math.max(0, Math.min(2, params.maxRetries ?? 2));
  const baseDelayMs = Math.max(50, params.baseDelayMs ?? 600);
  const canRetry = params.shouldRetry ?? isTransientRetryableError;

  let attempt = 0;
  while (true) {
    if (params.signal?.aborted) {
      throw new AssistantProviderError('aborted', 'Response stopped.');
    }
    const attemptNumber = attempt + 1;
    params.onAttempt?.(attemptNumber);
    try {
      return await params.fn(attemptNumber);
    } catch (err) {
      if (attempt >= maxRetries || !canRetry(err, attempt)) {
        throw err;
      }
      const jitter = Math.round(Math.random() * 180);
      const delayMs = baseDelayMs * Math.pow(2, attempt) + jitter;
      attempt += 1;
      params.onRetry?.(attempt, err, delayMs);
      await sleepWithAbort(delayMs, params.signal);
    }
  }
}

export async function fetchAssistantProviderStatus(
  baseUrl = ''
): Promise<{ status: AssistantServerStatus; reachable: boolean; error?: string }> {
  try {
    const headers = await buildApiHeaders({ Accept: 'application/json' });
    const res = await fetch(`${baseUrl}/api/assistant/status`, {
      method: 'GET',
      cache: 'no-store',
      headers,
    });
    if (!res.ok) {
      return {
        status: getFallbackProviderCatalog(),
        reachable: false,
        error: formatHttpErrorMessage(res.status, 'assistant status'),
      };
    }
    const data = (await res.json()) as AssistantServerStatus;
    if (!data || !Array.isArray(data.providers)) {
      return {
        status: getFallbackProviderCatalog(),
        reachable: false,
        error: 'Assistant status returned an unexpected response.',
      };
    }
    return { status: data, reachable: true };
  } catch {
    return {
      status: getFallbackProviderCatalog(),
      reachable: false,
      error: 'Could not reach the StudyWeb AI API. Your notes, flashcards, and MCQs still work offline.',
    };
  }
}

export async function fetchServerAssistantUsage(
  baseUrl = '',
  getHeaders?: () => Promise<Record<string, string>>
): Promise<{ snapshot: ServerAssistantUsageSnapshot | null; error?: string }> {
  try {
    const headers = getHeaders
      ? await getHeaders()
      : await buildApiHeaders({ Accept: 'application/json' });
    const res = await fetch(`${baseUrl}/api/assistant/usage`, {
      method: 'GET',
      cache: 'no-store',
      headers,
    });
    if (!res.ok) {
      let message = formatHttpErrorMessage(res.status, 'AI usage');
      try {
        const json = (await res.json()) as { error?: { message?: string } };
        if (json?.error?.message) message = json.error.message;
      } catch {
        // keep default message
      }
      return { snapshot: null, error: message };
    }
    const data = (await res.json()) as ServerAssistantUsageSnapshot;
    return { snapshot: data };
  } catch {
    return { snapshot: null, error: 'Could not reach server usage endpoint.' };
  }
}

export interface AssistantUserApiPayload {
  provider: 'gemini';
  apiKey: string;
  model?: string;
  verifiedModel?: string;
}

export async function fetchAvailableGeminiModelsClient(params: {
  apiKey: string;
  preferredModel?: string;
  verify?: boolean;
  baseUrl?: string;
  getHeaders?: (base: Record<string, string>) => Promise<Record<string, string>>;
}): Promise<GeminiModelsResponse> {
  const baseHeaders = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const headers = params.getHeaders
    ? await params.getHeaders(baseHeaders)
    : await buildApiHeaders(baseHeaders);

  const data = await retryTransientAsync({
    maxRetries: 2,
    fn: async () => {
      let res: Response;
      try {
        res = await fetch(`${params.baseUrl ?? ''}/api/assistant/models`, {
          method: 'POST',
          headers,
          cache: 'no-store',
          body: JSON.stringify({
            verify: params.verify === true,
            ...(params.preferredModel ? { preferredModel: params.preferredModel } : {}),
            byok: {
              provider: 'gemini',
              apiKey: params.apiKey.trim(),
              ...(params.preferredModel ? { model: params.preferredModel } : {}),
            },
          }),
        });
      } catch {
        throw new AssistantProviderError(
          'offline',
          'Could not reach the StudyWeb AI API to check Gemini models.'
        );
      }

      if (!res.ok) {
        let rawCode: string | undefined;
        let message = formatHttpErrorMessage(res.status, 'Gemini model check');
        let errDetails: AssistantProviderErrorDetails | undefined;
        try {
          const json = (await res.json()) as {
            error?: { code?: string; message?: string } & AssistantProviderErrorDetails;
          };
          if (json?.error?.message) message = json.error.message;
          rawCode = json?.error?.code;
          if (json?.error) {
            errDetails = {
              quotaClassification: json.error.quotaClassification,
              retryAfterMs: json.error.retryAfterMs,
              resetAt: json.error.resetAt,
              quotaMetric: json.error.quotaMetric,
              quotaId: json.error.quotaId,
              affectedModelId: json.error.affectedModelId,
              billingRequired: json.error.billingRequired,
            };
          }
        } catch {
          // keep formatted HTTP error
        }
        throw new AssistantProviderError(mapErrorCode(rawCode, res.status), message, res.status, errDetails);
      }

      return (await res.json()) as GeminiModelsResponse;
    },
  });

  if (!data || !Array.isArray(data.models)) {
    throw new AssistantProviderError(
      'provider_error',
      'Received an invalid model list from the server.'
    );
  }
  return data;
}

export async function testGeminiConnection(params: {
  apiKey: string;
  preferredModel?: string;
  baseUrl?: string;
  getHeaders?: (base: Record<string, string>) => Promise<Record<string, string>>;
}): Promise<GeminiModelsResponse> {
  return fetchAvailableGeminiModelsClient({
    ...params,
    verify: true,
  });
}

export async function streamAssistantChat(params: {
  provider?: AssistantProviderId;
  model: string;
  messages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
  instructions?: string;
  artifactMode?: AssistantArtifactMode;
  thinkingLevel?: GeminiThinkingLevel | null;
  userApi?: AssistantUserApiPayload;
  signal?: AbortSignal;
  baseUrl?: string;
  getHeaders?: (base: Record<string, string>) => Promise<Record<string, string>>;
  onDelta: (text: string) => void;
  onArtifact?: (artifact: StructuredArtifactPayload) => void;
  onUsage?: (usage: AssistantStreamUsageEvent) => void;
  onAttempt?: (attemptNumber: number) => void;
  onRetry?: (retryNumber: number, err: unknown, delayMs: number) => void;
}): Promise<void> {
  const baseHeaders = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  const headers = params.getHeaders
    ? await params.getHeaders(baseHeaders)
    : await buildApiHeaders(baseHeaders);

  // Retry ONLY initial pre-stream HTTP connection errors on transient 429/502/503.
  // Never retry once SSE deltas start arriving or after timeout/abort.
  const res = await retryTransientAsync({
    maxRetries: 2,
    signal: params.signal,
    onAttempt: params.onAttempt,
    onRetry: params.onRetry,
    fn: async () => {
      let response: Response;
      try {
        response = await fetch(`${params.baseUrl ?? ''}/api/assistant/chat/stream`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            provider: params.provider ?? 'gemini',
            model: params.model,
            messages: params.messages,
            ...(params.instructions ? { instructions: params.instructions } : {}),
            ...(params.artifactMode ? { artifactMode: params.artifactMode } : {}),
            ...(params.thinkingLevel ? { thinkingLevel: params.thinkingLevel } : {}),
            ...(params.userApi ? { byok: params.userApi } : {}),
          }),
          cache: 'no-store',
          signal: params.signal,
        });
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          throw new AssistantProviderError('aborted', 'Response stopped.');
        }
        throw new AssistantProviderError(
          'offline',
          'Could not reach the StudyWeb server assistant endpoint. Your StudyWeb notes, flashcards, and MCQ tools still work locally.'
        );
      }

      if (!response.ok) {
        let rawCode: string | undefined;
        let message = formatHttpErrorMessage(response.status, 'AI chat');
        let errDetails: AssistantProviderErrorDetails | undefined;
        try {
          const json = (await response.json()) as {
            error?: { code?: string; message?: string } & AssistantProviderErrorDetails;
          };
          if (json?.error?.message) message = json.error.message;
          rawCode = json?.error?.code;
          if (json?.error) {
            errDetails = {
              quotaClassification: json.error.quotaClassification,
              retryAfterMs: json.error.retryAfterMs,
              resetAt: json.error.resetAt,
              quotaMetric: json.error.quotaMetric,
              quotaId: json.error.quotaId,
              affectedModelId: json.error.affectedModelId,
              billingRequired: json.error.billingRequired,
            };
          }
        } catch {
          // keep formatted HTTP error
        }
        throw new AssistantProviderError(
          mapErrorCode(rawCode, response.status),
          message,
          response.status,
          errDetails
        );
      }

      return response;
    },
  });

  if (!res.body) {
    throw new AssistantProviderError('stream_interrupted', 'Assistant server returned an empty stream.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let receivedDone = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSseBuffer(buffer);
      buffer = parsed.remainder;

      for (const ev of parsed.events) {
        if (ev.event === 'delta') {
          try {
            const payload = JSON.parse(ev.data) as { text?: string };
            if (typeof payload.text === 'string' && payload.text) {
              params.onDelta(payload.text);
            }
          } catch {
            // ignore malformed delta
          }
        } else if (ev.event === 'artifact' && params.onArtifact) {
          try {
            const raw = JSON.parse(ev.data);
            const validated = validateStructuredArtifact(raw);
            if (validated.ok) {
              params.onArtifact(validated.payload);
            }
          } catch {
            // ignore malformed artifact frame
          }
        } else if (ev.event === 'usage' && params.onUsage) {
          try {
            params.onUsage(JSON.parse(ev.data) as AssistantStreamUsageEvent);
          } catch {
            // ignore malformed usage event
          }
        } else if (ev.event === 'error') {
          let message = 'Streaming interrupted.';
          let code: AssistantProviderErrorCode = 'provider_error';
          let errDetails: AssistantProviderErrorDetails | undefined;
          try {
            const payload = JSON.parse(ev.data) as {
              code?: string;
              message?: string;
            } & AssistantProviderErrorDetails;
            if (payload.message) message = payload.message;
            code = mapErrorCode(payload.code, 502);
            errDetails = {
              quotaClassification: payload.quotaClassification,
              retryAfterMs: payload.retryAfterMs,
              resetAt: payload.resetAt,
              quotaMetric: payload.quotaMetric,
              quotaId: payload.quotaId,
              affectedModelId: payload.affectedModelId,
              billingRequired: payload.billingRequired,
            };
          } catch {
            message = ev.data;
          }
          throw new AssistantProviderError(code, message, undefined, errDetails);
        } else if (ev.event === 'done') {
          receivedDone = true;
          return;
        }
      }
    }

    if (!receivedDone) {
      if (params.signal?.aborted) {
        throw new AssistantProviderError('aborted', 'Response stopped.');
      }
      throw new AssistantProviderError(
        'stream_interrupted',
        'The response stream ended unexpectedly before completion. Any partial text received has been kept.'
      );
    }
  } catch (err) {
    if (err instanceof AssistantProviderError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new AssistantProviderError('aborted', 'Response stopped.');
    }
    throw new AssistantProviderError(
      'stream_interrupted',
      'Connection lost while streaming response. Any partial text received has been kept.'
    );
  } finally {
    reader.releaseLock();
  }
}

export interface AssistantAgentStepClientRequest {
  model: string;
  input: string | Array<Record<string, unknown>>;
  systemInstruction?: string;
  thinkingLevel?: GeminiThinkingLevel | null;
  tools: Array<{
    type: 'function';
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  }>;
  userApi: AssistantUserApiPayload;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Only read-only idempotent steps may enable bounded transient retry on 429/502/503. */
  allowTransientRetry?: boolean;
  onAttempt?: (attemptNumber: number) => void;
  onRetry?: (retryNumber: number, err: unknown, delayMs: number) => void;
  baseUrl?: string;
  getHeaders?: (base: Record<string, string>) => Promise<Record<string, string>>;
}

export interface AssistantAgentStepClientResponse {
  ok: boolean;
  model: string;
  id?: string;
  status?: string;
  thinkingLevelUsed?: GeminiThinkingLevel | null;
  outputText: string;
  steps: Array<Record<string, unknown>>;
  functionCalls: Array<{
    id: string;
    name: string;
    arguments: Record<string, unknown>;
  }>;
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    thoughtTokens?: number;
  };
}

export async function callAssistantAgentStep(
  params: AssistantAgentStepClientRequest
): Promise<AssistantAgentStepClientResponse> {
  const baseHeaders = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  const headers = params.getHeaders
    ? await params.getHeaders(baseHeaders)
    : await buildApiHeaders(baseHeaders);
  const timeoutMs =
    typeof params.timeoutMs === 'number' && params.timeoutMs > 0
      ? params.timeoutMs
      : AGENT_STEP_CLIENT_TIMEOUT_MS;

  const executeOnce = async (): Promise<AssistantAgentStepClientResponse> => {
    const stepAbort = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => stepAbort.abort();
    if (params.signal) {
      if (params.signal.aborted) {
        throw new AssistantProviderError('aborted', 'Response stopped.');
      }
      params.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = globalThis.setTimeout(() => {
      timedOut = true;
      stepAbort.abort();
    }, timeoutMs);

    try {
      let res: Response;
      try {
        res = await fetch(`${params.baseUrl ?? ''}/api/assistant/agent/step`, {
          method: 'POST',
          headers,
          cache: 'no-store',
          signal: stepAbort.signal,
          body: JSON.stringify({
            provider: 'gemini',
            model: params.model,
            input: params.input,
            ...(params.systemInstruction ? { systemInstruction: params.systemInstruction } : {}),
            ...(params.thinkingLevel ? { thinkingLevel: params.thinkingLevel } : {}),
            tools: params.tools,
            byok: params.userApi,
          }),
        });
      } catch (err) {
        if (timedOut) {
          throw new AssistantProviderError(
            'provider_timeout',
            'The AI agent step timed out before Gemini responded. Try narrowing the request or retrying.',
            504
          );
        }
        if ((err instanceof Error && err.name === 'AbortError') || params.signal?.aborted) {
          throw new AssistantProviderError('aborted', 'Response stopped.');
        }
        throw new AssistantProviderError(
          'offline',
          'Could not reach the StudyWeb agent endpoint. Your workspace tools still work locally.'
        );
      }

      if (!res.ok) {
        let rawCode: string | undefined;
        let message = formatHttpErrorMessage(res.status, 'AI agent step');
        let errDetails: AssistantProviderErrorDetails | undefined;
        try {
          const json = (await res.json()) as {
            error?: { code?: string; message?: string } & AssistantProviderErrorDetails;
          };
          if (json?.error?.message) message = json.error.message;
          rawCode = json?.error?.code;
          if (json?.error) {
            errDetails = {
              quotaClassification: json.error.quotaClassification,
              retryAfterMs: json.error.retryAfterMs,
              resetAt: json.error.resetAt,
              quotaMetric: json.error.quotaMetric,
              quotaId: json.error.quotaId,
              affectedModelId: json.error.affectedModelId,
              billingRequired: json.error.billingRequired,
            };
          }
        } catch {
          // keep default formatted error
        }
        throw new AssistantProviderError(
          mapErrorCode(rawCode, res.status),
          message,
          res.status,
          errDetails
        );
      }

      const data = (await res.json()) as AssistantAgentStepClientResponse;
      return {
        ok: true,
        model: data.model || params.model,
        id: data.id,
        status: data.status,
        thinkingLevelUsed: data.thinkingLevelUsed ?? params.thinkingLevel ?? null,
        outputText: typeof data.outputText === 'string' ? data.outputText : '',
        steps: Array.isArray(data.steps) ? data.steps : [],
        functionCalls: Array.isArray(data.functionCalls) ? data.functionCalls : [],
        usage: data.usage || { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      };
    } finally {
      globalThis.clearTimeout(timer);
      if (params.signal) {
        params.signal.removeEventListener('abort', onExternalAbort);
      }
    }
  };

  if (params.allowTransientRetry) {
    return retryTransientAsync({
      maxRetries: 2,
      signal: params.signal,
      onAttempt: params.onAttempt,
      onRetry: params.onRetry,
      fn: () => executeOnce(),
    });
  }
  params.onAttempt?.(1);
  return executeOnce();
}
