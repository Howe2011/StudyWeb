/**
 * Frontend client for StudyWeb's modular server-side AI provider layer.
 *
 * Security invariants:
 * - Never stores, reads, or transmits API keys in browser code, localStorage, or Firebase.
 * - Text-only assistant requests.
 * - Zero fake/mock generation responses; surfaces compliance gate and provider status honestly.
 */

export type AssistantProviderId = 'gemini' | 'openai' | 'anthropic' | 'custom';

export type AssistantProviderStatusState =
  | 'disabled_compliance'
  | 'not_configured'
  | 'ready'
  | 'error';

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
  status: AssistantProviderStatusState;
  statusMessage: string;
  serverKeyConfigured: boolean;
  supportsStreaming: boolean;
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

export interface AssistantStreamUsageEvent {
  provider: AssistantProviderId;
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  rateLimit: AssistantRateLimitSnapshot | null;
}

export type AssistantProviderErrorCode =
  | 'provider_compliance_disabled'
  | 'provider_not_configured'
  | 'rate_limited'
  | 'invalid_request'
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
    mode: 'api-provider-architecture',
    textOnly: true,
    complianceGateActive: true,
    activeProviderId: null,
    activeModel: null,
    providers: [
      {
        id: 'gemini',
        displayName: 'Google Gemini API',
        status: 'disabled_compliance',
        statusMessage:
          'Disabled pending compliance review. Google’s published Gemini API terms include age and audience restrictions that must be verified for student-facing use before activation.',
        serverKeyConfigured: false,
        supportsStreaming: true,
        quotaExposure: 'none',
        externalDashboardUrl: 'https://aistudio.google.com/usage',
        defaultModel: null,
        availableModels: [],
        complianceNote:
          'Isolated and disabled until the application owner verifies permitted age/audience eligibility.',
      },
      {
        id: 'openai',
        displayName: 'OpenAI API',
        status: 'not_configured',
        statusMessage:
          'No server-side adapter enabled yet. Configure credentials strictly in server environment variables when ready.',
        serverKeyConfigured: false,
        supportsStreaming: true,
        quotaExposure: 'headers',
        externalDashboardUrl: 'https://platform.openai.com/usage',
        defaultModel: null,
        availableModels: [],
      },
      {
        id: 'anthropic',
        displayName: 'Anthropic API',
        status: 'not_configured',
        statusMessage:
          'No server-side adapter enabled yet. Configure credentials strictly in server environment variables when ready.',
        serverKeyConfigured: false,
        supportsStreaming: true,
        quotaExposure: 'headers',
        externalDashboardUrl: 'https://console.anthropic.com/settings/usage',
        defaultModel: null,
        availableModels: [],
      },
      {
        id: 'custom',
        displayName: 'Custom API Provider',
        status: 'not_configured',
        statusMessage:
          'Modular slot reserved for any compliant server-side API provider.',
        serverKeyConfigured: false,
        supportsStreaming: true,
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

export async function fetchAssistantProviderStatus(): Promise<{
  status: AssistantServerStatus;
  reachable: boolean;
}> {
  try {
    const res = await fetch('/api/assistant/status', {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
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

export async function streamAssistantChat(params: {
  provider: AssistantProviderId;
  model: string;
  messages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
  instructions?: string;
  signal?: AbortSignal;
  onDelta: (text: string) => void;
  onUsage?: (usage: AssistantStreamUsageEvent) => void;
}): Promise<void> {
  let res: Response;
  try {
    res = await fetch('/api/assistant/chat/stream', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        provider: params.provider,
        model: params.model,
        messages: params.messages,
        ...(params.instructions ? { instructions: params.instructions } : {}),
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
    let code: AssistantProviderErrorCode = 'provider_error';
    let message = `Server returned HTTP ${res.status}.`;
    try {
      const json = (await res.json()) as { error?: { code?: string; message?: string } };
      if (json?.error?.message) message = json.error.message;
      const rawCode = json?.error?.code;
      if (
        rawCode === 'provider_compliance_disabled' ||
        rawCode === 'provider_not_configured' ||
        rawCode === 'rate_limited' ||
        rawCode === 'invalid_request'
      ) {
        code = rawCode;
      }
    } catch {
      // ignore non-json error response
    }
    throw new AssistantProviderError(code, message, res.status);
  }

  if (!res.body) {
    throw new AssistantProviderError('provider_error', 'Assistant server returned an empty stream.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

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
        } else if (ev.event === 'usage' && params.onUsage) {
          try {
            params.onUsage(JSON.parse(ev.data) as AssistantStreamUsageEvent);
          } catch {
            // ignore malformed usage event
          }
        } else if (ev.event === 'error') {
          let message = 'Streaming interrupted.';
          try {
            const payload = JSON.parse(ev.data) as { message?: string };
            if (payload.message) message = payload.message;
          } catch {
            message = ev.data;
          }
          throw new AssistantProviderError('provider_error', message);
        } else if (ev.event === 'done') {
          return;
        }
      }
    }
  } catch (err) {
    if (err instanceof AssistantProviderError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new AssistantProviderError('aborted', 'Response stopped.');
    }
    throw new AssistantProviderError('provider_error', 'Connection lost while streaming response.');
  } finally {
    reader.releaseLock();
  }
}
