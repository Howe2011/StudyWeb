/**
 * Frontend client for StudyWeb's modular server-side AI provider layer.
 *
 * Security invariants:
 * - Never stores, reads, or transmits API keys in browser code, localStorage, or Firebase.
 * - Sends existing Firebase authentication headers via buildApiHeaders() on every request.
 * - Rejects incomplete SSE streams that terminate without an explicit `event: done`.
 * - Validates streamed structured artifacts through validateStructuredArtifact() before UI preview.
 * - Text-only assistant requests; zero fake/mock generation responses.
 */

import { buildApiHeaders } from './apiAuthHeaders';
import {
  AssistantArtifactMode,
  StructuredArtifactPayload,
  validateStructuredArtifact,
} from './assistantArtifactSchema';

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

export interface AssistantModelOption {
  id: string;
  label: string;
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
  today: {
    attemptedRequests: number;
    successfulRequests: number;
    failedRequests: number;
    abortedRequests: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  month: {
    attemptedRequests: number;
    successfulRequests: number;
    failedRequests: number;
    abortedRequests: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  providerReportedQuota: AssistantRateLimitSnapshot | null;
}

export interface AssistantStreamUsageEvent {
  provider: AssistantProviderId;
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  rateLimit: AssistantRateLimitSnapshot | null;
}

export type AssistantProviderErrorCode =
  | 'auth_required'
  | 'user_api_not_connected'
  | 'usage_budget_exceeded'
  | 'provider_compliance_disabled'
  | 'provider_not_configured'
  | 'rate_limited'
  | 'invalid_request'
  | 'stream_interrupted'
  | 'aborted'
  | 'offline'
  | 'provider_error';

export class AssistantProviderError extends Error {
  readonly code: AssistantProviderErrorCode;
  readonly status?: number;

  constructor(code: AssistantProviderErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'AssistantProviderError';
    this.code = code;
    this.status = status;
  }
}

export interface ParsedSseEvent {
  event: string;
  data: string;
}

export function getFallbackProviderCatalog(): AssistantServerStatus {
  return {
    mode: 'user-byok-only',
    textOnly: true,
    complianceGateActive: false,
    requiresAuthForChat: true,
    requiresUserApiKey: true,
    usesWebsiteApiKey: false,
    activeProviderId: null,
    activeModel: null,
    providers: [
      {
        id: 'gemini',
        displayName: 'Google Gemini API (Your Key)',
        implementationState: 'implemented',
        status: 'not_configured',
        statusMessage:
          'Uses only the API key connected to your StudyWeb account in Profile & Vault. The website API key is never used.',
        serverKeyConfigured: false,
        supportsStreaming: true,
        supportsStructuredArtifacts: true,
        quotaExposure: 'none',
        externalDashboardUrl: 'https://aistudio.google.com/usage',
        defaultModel: null,
        availableModels: [],
      },
      {
        id: 'openai',
        displayName: 'OpenAI API',
        implementationState: 'placeholder',
        status: 'not_configured',
        statusMessage:
          'Placeholder adapter only (no live implementation enabled). Configure credentials strictly in server environment variables when ready.',
        serverKeyConfigured: false,
        supportsStreaming: true,
        supportsStructuredArtifacts: true,
        quotaExposure: 'headers',
        externalDashboardUrl: 'https://platform.openai.com/usage',
        defaultModel: null,
        availableModels: [],
      },
      {
        id: 'anthropic',
        displayName: 'Anthropic API',
        implementationState: 'placeholder',
        status: 'not_configured',
        statusMessage:
          'Placeholder adapter only (no live implementation enabled). Configure credentials strictly in server environment variables when ready.',
        serverKeyConfigured: false,
        supportsStreaming: true,
        supportsStructuredArtifacts: true,
        quotaExposure: 'headers',
        externalDashboardUrl: 'https://console.anthropic.com/settings/usage',
        defaultModel: null,
        availableModels: [],
      },
      {
        id: 'custom',
        displayName: 'Custom API Provider',
        implementationState: 'placeholder',
        status: 'not_configured',
        statusMessage:
          'Placeholder slot reserved for any compliant server-side API provider.',
        serverKeyConfigured: false,
        supportsStreaming: true,
        supportsStructuredArtifacts: true,
        quotaExposure: 'none',
        externalDashboardUrl: '',
        defaultModel: null,
        availableModels: [],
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

export async function fetchAssistantProviderStatus(
  baseUrl = ''
): Promise<{ status: AssistantServerStatus; reachable: boolean }> {
  try {
    const headers = await buildApiHeaders({ Accept: 'application/json' });
    const res = await fetch(`${baseUrl}/api/assistant/status`, {
      method: 'GET',
      cache: 'no-store',
      headers,
    });
    if (!res.ok) {
      return { status: getFallbackProviderCatalog(), reachable: false };
    }
    const data = (await res.json()) as AssistantServerStatus;
    if (!data || !Array.isArray(data.providers)) {
      return { status: getFallbackProviderCatalog(), reachable: false };
    }
    return { status: data, reachable: true };
  } catch {
    return { status: getFallbackProviderCatalog(), reachable: false };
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
    if (res.status === 401) {
      return { snapshot: null, error: 'Sign in to view server-enforced AI usage.' };
    }
    if (!res.ok) {
      return { snapshot: null, error: `Server returned HTTP ${res.status}.` };
    }
    const data = (await res.json()) as ServerAssistantUsageSnapshot;
    return { snapshot: data };
  } catch {
    return { snapshot: null, error: 'Could not reach server usage endpoint.' };
  }
}

function mapErrorCode(rawCode: string | undefined, status: number): AssistantProviderErrorCode {
  if (
    rawCode === 'auth_required' ||
    rawCode === 'user_api_not_connected' ||
    rawCode === 'usage_budget_exceeded' ||
    rawCode === 'provider_compliance_disabled' ||
    rawCode === 'provider_not_configured' ||
    rawCode === 'rate_limited' ||
    rawCode === 'invalid_request' ||
    rawCode === 'stream_interrupted'
  ) {
    return rawCode;
  }
  if (status === 401) return 'auth_required';
  if (status === 403) return 'provider_compliance_disabled';
  if (status === 429) return 'rate_limited';
  if (status === 503) return 'provider_not_configured';
  return 'provider_error';
}

export interface AssistantUserApiPayload {
  provider: 'gemini' | 'grok' | 'openai-compatible';
  apiKey: string;
  baseUrl?: string;
  model?: string;
  verifiedModel?: string;
}

export async function streamAssistantChat(params: {
  provider: AssistantProviderId;
  model: string;
  messages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
  instructions?: string;
  artifactMode?: AssistantArtifactMode;
  userApi?: AssistantUserApiPayload;
  signal?: AbortSignal;
  baseUrl?: string;
  getHeaders?: (base: Record<string, string>) => Promise<Record<string, string>>;
  onDelta: (text: string) => void;
  onArtifact?: (artifact: StructuredArtifactPayload) => void;
  onUsage?: (usage: AssistantStreamUsageEvent) => void;
}): Promise<void> {
  const baseHeaders = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  const headers = params.getHeaders
    ? await params.getHeaders(baseHeaders)
    : await buildApiHeaders(baseHeaders);

  let res: Response;
  try {
    res = await fetch(`${params.baseUrl ?? ''}/api/assistant/chat/stream`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        provider: params.provider,
        model: params.model,
        messages: params.messages,
        ...(params.instructions ? { instructions: params.instructions } : {}),
        ...(params.artifactMode && params.artifactMode !== 'none'
          ? { artifactMode: params.artifactMode }
          : {}),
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

  if (!res.ok) {
    let rawCode: string | undefined;
    let message = `Server returned HTTP ${res.status}.`;
    try {
      const json = (await res.json()) as { error?: { code?: string; message?: string } };
      if (json?.error?.message) message = json.error.message;
      rawCode = json?.error?.code;
    } catch {
      // ignore non-json error response
    }
    throw new AssistantProviderError(mapErrorCode(rawCode, res.status), message, res.status);
  }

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
          try {
            const payload = JSON.parse(ev.data) as { code?: string; message?: string };
            if (payload.message) message = payload.message;
            code = mapErrorCode(payload.code, 502);
          } catch {
            message = ev.data;
          }
          throw new AssistantProviderError(code, message);
        } else if (ev.event === 'done') {
          receivedDone = true;
          return;
        }
      }
    }

    // Stream closed cleanly from transport layer WITHOUT an explicit `event: done`.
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
