/**
 * Modular server-side AI provider architecture for StudyWeb AI Workspace.
 *
 * Security & Compliance invariants:
 * - API keys live strictly server-side (never exposed to browser JS, localStorage,
 *   Firebase documents, or API responses).
 * - Never prints, logs, or copies any API key.
 * - COMPLIANCE GATE: Google's published Gemini API terms impose age and audience
 *   restrictions. This module does NOT activate or call process.env.GEMINI_API_KEY
 *   for the student-facing AI workspace. The Gemini adapter remains isolated and
 *   disabled until the application owner establishes that the intended use is permitted.
 * - Text-only assistant: rejects non-text modalities, image uploads, audio, or agent tools.
 */

import type { Express, Request, Response } from 'express';
import {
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

export type QuotaExposureKind = 'none' | 'headers' | 'api';

export interface AssistantProviderDescriptor {
  id: AssistantProviderId;
  displayName: string;
  status: AssistantProviderStatusState;
  statusMessage: string;
  serverKeyConfigured: boolean;
  supportsStreaming: boolean;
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
    signal: AbortSignal;
    onDelta: (text: string) => void;
  }): Promise<{
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    rateLimit: AssistantRateLimitInfo | null;
  }>;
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
      status: 'disabled_compliance',
      statusMessage:
        'Disabled pending compliance review. Google’s published Gemini API terms include age and audience restrictions that must be verified for student-facing use before activation.',
      // Intentionally do NOT inspect or surface the existing GEMINI_API_KEY here.
      serverKeyConfigured: false,
      supportsStreaming: true,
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

/**
 * Placeholder server-side provider slots so a compliant API-key provider can be
 * connected later purely on the server without redesigning the StudyWeb UI.
 * NOTE: Deliberately does not make outbound calls until configured and enabled.
 */
function createUnconfiguredAdapter(params: {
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
        status: 'not_configured',
        statusMessage: `No server-side adapter enabled yet. Configure credentials strictly in server environment variables (${params.envHint}) when ready.`,
        serverKeyConfigured: false,
        supportsStreaming: true,
        quotaExposure: params.quotaExposure,
        externalDashboardUrl: params.externalDashboardUrl,
        defaultModel: null,
        availableModels: [],
      };
    },
    async streamChat() {
      throw Object.assign(
        new Error(
          `${params.displayName} is not enabled on this server yet. Connect a compliant server-side provider adapter to enable live responses.`
        ),
        { statusCode: 503, code: 'provider_not_configured' }
      );
    },
  };
}

const PROVIDER_ADAPTERS: AssistantProviderAdapter[] = [
  geminiComplianceDisabledAdapter,
  createUnconfiguredAdapter({
    id: 'openai',
    displayName: 'OpenAI API',
    externalDashboardUrl: 'https://platform.openai.com/usage',
    quotaExposure: 'headers',
    envHint: 'ASSISTANT_OPENAI_API_KEY',
  }),
  createUnconfiguredAdapter({
    id: 'anthropic',
    displayName: 'Anthropic API',
    externalDashboardUrl: 'https://console.anthropic.com/settings/usage',
    quotaExposure: 'headers',
    envHint: 'ASSISTANT_ANTHROPIC_API_KEY',
  }),
  createUnconfiguredAdapter({
    id: 'custom',
    displayName: 'Custom API Provider',
    externalDashboardUrl: '',
    quotaExposure: 'none',
    envHint: 'ASSISTANT_CUSTOM_BASE_URL / ASSISTANT_CUSTOM_API_KEY',
  }),
];

export function getAssistantProviderDescriptors(): AssistantProviderDescriptor[] {
  return PROVIDER_ADAPTERS.map((adapter) => adapter.getSafeDescriptor());
}

export function getAssistantProviderAdapter(id: unknown): AssistantProviderAdapter | null {
  if (typeof id !== 'string') return null;
  return PROVIDER_ADAPTERS.find((a) => a.id === id) ?? null;
}

export function validateAssistantChatRequest(body: unknown): {
  providerId: AssistantProviderId;
  model: string;
  messages: AssistantChatPayloadMessage[];
  instructions?: string;
} {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const rawProvider = typeof b.provider === 'string' ? b.provider.trim() : 'gemini';
  const adapter = getAssistantProviderAdapter(rawProvider);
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

  if (!Array.isArray(b.messages) || b.messages.length === 0) {
    throw Object.assign(new Error('Messages must be a non-empty array.'), {
      statusCode: 400,
      code: 'invalid_request',
    });
  }
  if (b.messages.length > MAX_MESSAGES) {
    throw Object.assign(
      new Error(`Conversation exceeds the ${MAX_MESSAGES}-message limit.`),
      { statusCode: 400, code: 'invalid_request' }
    );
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
      throw Object.assign(
        new Error('Text-only assistant: message content must be a string.'),
        { statusCode: 400, code: 'invalid_request' }
      );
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

  return { providerId: adapter.id, model, messages, instructions };
}

function writeSse(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

export function registerAssistantProviderRoutes(app: Express): void {
  app.get('/api/assistant/status', async (req: Request, res: Response) => {
    try {
      const verifiedUser = await authenticateRequest(req, { required: false });
      const rateKey = verifiedUser ? `uid:${verifiedUser.uid}` : `ip:${getClientIp(req)}`;
      const rate = checkRateLimit('assistant-status', rateKey, 60, 60_000);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({
          error: { code: 'rate_limited', message: 'Too many status checks. Please wait briefly.' },
        });
        return;
      }

      const providers = getAssistantProviderDescriptors();
      const activeProvider = providers.find((p) => p.status === 'ready') ?? null;

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        mode: 'api-provider-architecture',
        textOnly: true,
        complianceGateActive: true,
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

  app.post('/api/assistant/chat/stream', async (req: Request, res: Response) => {
    try {
      const verifiedUser = await authenticateRequest(req, { required: false });
      const rateKey = verifiedUser ? `uid:${verifiedUser.uid}` : `ip:${getClientIp(req)}`;
      const rate = checkRateLimit('assistant-chat', rateKey, verifiedUser ? 30 : 12, 60_000);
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

      const payload = validateAssistantChatRequest(req.body);
      const adapter = getAssistantProviderAdapter(payload.providerId);
      if (!adapter) {
        res.status(400).json({
          error: { code: 'invalid_provider', message: 'Unsupported AI provider.' },
        });
        return;
      }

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

      const abortController = new AbortController();
      req.on('close', () => abortController.abort());

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });

      const usage = await adapter.streamChat({
        model: payload.model || descriptor.defaultModel || '',
        messages: payload.messages,
        instructions: payload.instructions,
        signal: abortController.signal,
        onDelta: (text) => {
          if (text && !res.writableEnded) {
            writeSse(res, 'delta', { text });
          }
        },
      });

      if (!res.writableEnded) {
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
      }
    } catch (err) {
      const e = err as { statusCode?: number; code?: string; message?: string };
      const statusCode = e?.statusCode && e.statusCode >= 400 && e.statusCode < 600 ? e.statusCode : 500;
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
    }
  });
}
