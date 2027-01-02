/**
 * Local/device-specific AI usage statistics tracker for StudyWeb.
 *
 * IMPORTANT ACCURACY DISTINCTIONS:
 * - Stats recorded here are LOCAL / DEVICE-SPECIFIC browser records using the
 *   user's local timezone (NOT authoritative server billing quotas).
 * - Actual enforceable daily/monthly usage budgets live on the server and are
 *   fetched from GET /api/assistant/usage.
 * - Tracks attemptedRequests, successfulRequests, failedRequests, abortedRequests,
 *   inputTokens, outputTokens, totalTokens, and estimatedCostUsd separately.
 * - Never invents provider-reported quotas (null when not exposed).
 * - Never stores API keys or credentials.
 */

import type {
  AssistantProviderId,
  AssistantRateLimitSnapshot,
} from './assistantProviderClient';

export interface AssistantUsageLimits {
  dailyRequestsLimit: number;
  dailyTokensLimit: number;
  monthlyTokensLimit: number;
}

export interface AssistantUsageBucket {
  attemptedRequests: number;
  successfulRequests: number;
  failedRequests: number;
  abortedRequests: number;
  /** Logical user-initiated turns/tasks (one agent turn can perform multiple provider calls). */
  logicalRequests?: number;
  /** Total actual provider HTTP/model API calls recorded. */
  providerCalls?: number;
  /** Total HTTP endpoint invocations including transient retries. */
  endpointAttempts?: number;
  /** Total retry attempts triggered after transient errors. */
  retryAttempts?: number;
  /** Total individual failed provider invocations. */
  failedProviderCalls?: number;
  inputTokens: number;
  outputTokens: number;
  thoughtTokens?: number;
  totalTokens: number;
  /** Aggregate elapsed ms for completed tasks/calls (used for avg latency display). */
  totalLatencyMs?: number;
  latencySamples?: number;
  estimatedCostUsd: number | null;
  /** Client-estimated context tokens (kept strictly separate from provider-reported totals). */
  contextTokensEstimate?: number;
  /** Client-estimated history tokens (kept strictly separate from provider-reported totals). */
  historyTokensEstimate?: number;
  /** Number of model-switch events between orchestration phases. */
  modelSwitches?: number;
  /** Number of QA verification phase calls executed. */
  verificationCalls?: number;
  /** Number of individual failed or aborted orchestration phases. */
  failedPhases?: number;
  abortedPhases?: number;
}

export interface AssistantModelUsageSummary {
  requests: number;
  providerCalls?: number;
  inputTokens: number;
  outputTokens: number;
  thoughtTokens?: number;
  totalTokens: number;
  totalLatencyMs?: number;
  latencySamples?: number;
  lastUsedAt: number;
}

export interface AssistantUsageState {
  version: 2;
  limits: AssistantUsageLimits;
  daily: Record<string, AssistantUsageBucket>; // local YYYY-MM-DD -> bucket
  monthly: Record<string, AssistantUsageBucket>; // local YYYY-MM -> bucket
  byProvider: Partial<Record<AssistantProviderId, AssistantUsageBucket>>;
  byModel?: Record<string, AssistantModelUsageSummary>;
  providerReportedQuota: AssistantRateLimitSnapshot | null;
  lastError: {
    code: string;
    message: string;
    at: number;
  } | null;
  updatedAt: string;
}

export const ASSISTANT_USAGE_STORAGE_PREFIX = 'studyweb_assistant_usage_v2:';

export const DEFAULT_USAGE_LIMITS: AssistantUsageLimits = {
  dailyRequestsLimit: 50,
  dailyTokensLimit: 100_000,
  monthlyTokensLimit: 1_500_000,
};

export function assistantUsageStorageKey(uid?: string | null): string {
  return `${ASSISTANT_USAGE_STORAGE_PREFIX}${uid || 'guest'}`;
}

export function getLocalTimezoneLabel(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local time';
  } catch {
    return 'Local time';
  }
}

export function todayDayKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function currentMonthKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function createEmptyUsageBucket(): AssistantUsageBucket {
  return {
    attemptedRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    abortedRequests: 0,
    logicalRequests: 0,
    providerCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    thoughtTokens: 0,
    totalTokens: 0,
    totalLatencyMs: 0,
    latencySamples: 0,
    estimatedCostUsd: null,
  };
}

export function createInitialUsageState(): AssistantUsageState {
  return {
    version: 2,
    limits: { ...DEFAULT_USAGE_LIMITS },
    daily: {},
    monthly: {},
    byProvider: {},
    providerReportedQuota: null,
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
}

function sanitizeBucket(raw: unknown): AssistantUsageBucket {
  if (!raw || typeof raw !== 'object') return createEmptyUsageBucket();
  const b = raw as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
  const inputTokens = n(b.inputTokens);
  const outputTokens = n(b.outputTokens);
  const thoughtTokens = n(b.thoughtTokens);
  const totalTokens = n(b.totalTokens) || inputTokens + outputTokens;
  // Backward-compatible read of legacy requests/errors fields
  const successfulRequests = n(b.successfulRequests ?? b.requests);
  const failedRequests = n(b.failedRequests ?? b.errors);
  const abortedRequests = n(b.abortedRequests);
  const attemptedRequests = Math.max(
    n(b.attemptedRequests),
    successfulRequests + failedRequests + abortedRequests
  );
  const logicalRequests = n(b.logicalRequests) || attemptedRequests;
  const providerCalls = n(b.providerCalls) || attemptedRequests;
  const endpointAttempts = n(b.endpointAttempts) || providerCalls;
  const retryAttempts = n(b.retryAttempts);
  const failedProviderCalls = n(b.failedProviderCalls);
  const totalLatencyMs = n(b.totalLatencyMs);
  const latencySamples = n(b.latencySamples);
  return {
    attemptedRequests,
    successfulRequests,
    failedRequests,
    abortedRequests,
    logicalRequests,
    providerCalls,
    ...(endpointAttempts > 0 ? { endpointAttempts } : {}),
    ...(retryAttempts > 0 ? { retryAttempts } : {}),
    ...(failedProviderCalls > 0 ? { failedProviderCalls } : {}),
    inputTokens,
    outputTokens,
    ...(thoughtTokens > 0 ? { thoughtTokens } : {}),
    totalTokens,
    ...(totalLatencyMs > 0 ? { totalLatencyMs } : {}),
    ...(latencySamples > 0 ? { latencySamples } : {}),
    estimatedCostUsd:
      typeof b.estimatedCostUsd === 'number' &&
      Number.isFinite(b.estimatedCostUsd) &&
      b.estimatedCostUsd >= 0
        ? b.estimatedCostUsd
        : null,
    ...(typeof b.contextTokensEstimate === 'number'
      ? { contextTokensEstimate: n(b.contextTokensEstimate) }
      : {}),
    ...(typeof b.historyTokensEstimate === 'number'
      ? { historyTokensEstimate: n(b.historyTokensEstimate) }
      : {}),
  };
}

export function loadAssistantUsage(uid?: string | null): AssistantUsageState {
  try {
    const raw =
      globalThis.localStorage?.getItem(assistantUsageStorageKey(uid)) ??
      globalThis.localStorage?.getItem(`studyweb_assistant_usage_v1:${uid || 'guest'}`);
    if (!raw) return createInitialUsageState();
    const parsed = JSON.parse(raw) as Partial<AssistantUsageState>;
    if (!parsed || typeof parsed !== 'object') return createInitialUsageState();
    const limitsRaw = (parsed.limits || {}) as Partial<AssistantUsageLimits>;
    const limits: AssistantUsageLimits = {
      dailyRequestsLimit: Math.max(
        1,
        Math.round(Number(limitsRaw.dailyRequestsLimit) || DEFAULT_USAGE_LIMITS.dailyRequestsLimit)
      ),
      dailyTokensLimit: Math.max(
        1_000,
        Math.round(Number(limitsRaw.dailyTokensLimit) || DEFAULT_USAGE_LIMITS.dailyTokensLimit)
      ),
      monthlyTokensLimit: Math.max(
        5_000,
        Math.round(Number(limitsRaw.monthlyTokensLimit) || DEFAULT_USAGE_LIMITS.monthlyTokensLimit)
      ),
    };

    const daily: Record<string, AssistantUsageBucket> = {};
    if (parsed.daily && typeof parsed.daily === 'object') {
      for (const [k, v] of Object.entries(parsed.daily)) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(k)) daily[k] = sanitizeBucket(v);
      }
    }
    const monthly: Record<string, AssistantUsageBucket> = {};
    if (parsed.monthly && typeof parsed.monthly === 'object') {
      for (const [k, v] of Object.entries(parsed.monthly)) {
        if (/^\d{4}-\d{2}$/.test(k)) monthly[k] = sanitizeBucket(v);
      }
    }
    const byProvider: Partial<Record<AssistantProviderId, AssistantUsageBucket>> = {};
    if (parsed.byProvider && typeof parsed.byProvider === 'object') {
      for (const [k, v] of Object.entries(parsed.byProvider)) {
        if (k === 'gemini') {
          byProvider[k] = sanitizeBucket(v);
        }
      }
    }

    const byModel: Record<string, AssistantModelUsageSummary> = {};
    if (parsed.byModel && typeof parsed.byModel === 'object') {
      for (const [modelId, rawVal] of Object.entries(parsed.byModel)) {
        if (!rawVal || typeof rawVal !== 'object') continue;
        const m = rawVal as unknown as Record<string, unknown>;
        const reqs = Math.max(0, Math.round(Number(m.requests) || 0));
        const pCalls = Math.max(0, Math.round(Number(m.providerCalls) || reqs));
        const thought = Math.max(0, Math.round(Number(m.thoughtTokens) || 0));
        const latMs = Math.max(0, Math.round(Number(m.totalLatencyMs) || 0));
        const latSamples = Math.max(0, Math.round(Number(m.latencySamples) || 0));
        byModel[modelId] = {
          requests: reqs,
          providerCalls: pCalls,
          inputTokens: Math.max(0, Math.round(Number(m.inputTokens) || 0)),
          outputTokens: Math.max(0, Math.round(Number(m.outputTokens) || 0)),
          ...(thought > 0 ? { thoughtTokens: thought } : {}),
          totalTokens: Math.max(0, Math.round(Number(m.totalTokens) || 0)),
          ...(latMs > 0 ? { totalLatencyMs: latMs } : {}),
          ...(latSamples > 0 ? { latencySamples: latSamples } : {}),
          lastUsedAt: Math.max(0, Math.round(Number(m.lastUsedAt) || 0)),
        };
      }
    }

    return {
      version: 2,
      limits,
      daily,
      monthly,
      byProvider,
      byModel,
      providerReportedQuota: parsed.providerReportedQuota ?? null,
      lastError: parsed.lastError ?? null,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return createInitialUsageState();
  }
}

export function saveAssistantUsage(state: AssistantUsageState, uid?: string | null): void {
  try {
    globalThis.localStorage?.setItem(assistantUsageStorageKey(uid), JSON.stringify(state));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export function estimateTokenCostUsd(
  inputTokens: number,
  outputTokens: number,
  pricing?: {
    inputCostPerMillionUsd: number | null;
    outputCostPerMillionUsd: number | null;
    pricingVerified?: boolean;
  } | null
): number | null {
  if (
    !pricing ||
    pricing.pricingVerified === false ||
    typeof pricing.inputCostPerMillionUsd !== 'number' ||
    typeof pricing.outputCostPerMillionUsd !== 'number'
  ) {
    return null;
  }
  const cost =
    (Math.max(0, inputTokens) / 1_000_000) * pricing.inputCostPerMillionUsd +
    (Math.max(0, outputTokens) / 1_000_000) * pricing.outputCostPerMillionUsd;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

function addToBucket(
  prev: AssistantUsageBucket | undefined,
  delta: AssistantUsageBucket
): AssistantUsageBucket {
  const base = prev ?? createEmptyUsageBucket();
  const nextCost =
    delta.estimatedCostUsd === null
      ? base.estimatedCostUsd
      : (base.estimatedCostUsd ?? 0) + delta.estimatedCostUsd;
  const nextCtx = (base.contextTokensEstimate ?? 0) + (delta.contextTokensEstimate ?? 0);
  const nextHist = (base.historyTokensEstimate ?? 0) + (delta.historyTokensEstimate ?? 0);
  const nextLogical = (base.logicalRequests ?? 0) + (delta.logicalRequests ?? 0);
  const nextProviderCalls = (base.providerCalls ?? 0) + (delta.providerCalls ?? 0);
  const nextEndpointAttempts = (base.endpointAttempts ?? 0) + (delta.endpointAttempts ?? 0);
  const nextRetryAttempts = (base.retryAttempts ?? 0) + (delta.retryAttempts ?? 0);
  const nextFailedProviderCalls = (base.failedProviderCalls ?? 0) + (delta.failedProviderCalls ?? 0);
  const nextThought = (base.thoughtTokens ?? 0) + (delta.thoughtTokens ?? 0);
  const nextLatency = (base.totalLatencyMs ?? 0) + (delta.totalLatencyMs ?? 0);
  const nextSamples = (base.latencySamples ?? 0) + (delta.latencySamples ?? 0);
  const nextSwitches = (base.modelSwitches ?? 0) + (delta.modelSwitches ?? 0);
  const nextVerif = (base.verificationCalls ?? 0) + (delta.verificationCalls ?? 0);
  const nextFailedPhases = (base.failedPhases ?? 0) + (delta.failedPhases ?? 0);
  const nextAbortedPhases = (base.abortedPhases ?? 0) + (delta.abortedPhases ?? 0);
  return {
    attemptedRequests: base.attemptedRequests + delta.attemptedRequests,
    successfulRequests: base.successfulRequests + delta.successfulRequests,
    failedRequests: base.failedRequests + delta.failedRequests,
    abortedRequests: base.abortedRequests + delta.abortedRequests,
    logicalRequests: nextLogical,
    providerCalls: nextProviderCalls,
    ...(nextEndpointAttempts > 0 ? { endpointAttempts: nextEndpointAttempts } : {}),
    ...(nextRetryAttempts > 0 ? { retryAttempts: nextRetryAttempts } : {}),
    ...(nextFailedProviderCalls > 0 ? { failedProviderCalls: nextFailedProviderCalls } : {}),
    inputTokens: base.inputTokens + delta.inputTokens,
    outputTokens: base.outputTokens + delta.outputTokens,
    ...(nextThought > 0 ? { thoughtTokens: nextThought } : {}),
    totalTokens: base.totalTokens + delta.totalTokens,
    ...(nextLatency > 0 ? { totalLatencyMs: nextLatency } : {}),
    ...(nextSamples > 0 ? { latencySamples: nextSamples } : {}),
    estimatedCostUsd: nextCost,
    ...(nextCtx > 0 ? { contextTokensEstimate: nextCtx } : {}),
    ...(nextHist > 0 ? { historyTokensEstimate: nextHist } : {}),
    ...(nextSwitches > 0 ? { modelSwitches: nextSwitches } : {}),
    ...(nextVerif > 0 ? { verificationCalls: nextVerif } : {}),
    ...(nextFailedPhases > 0 ? { failedPhases: nextFailedPhases } : {}),
    ...(nextAbortedPhases > 0 ? { abortedPhases: nextAbortedPhases } : {}),
  };
}

export function recordAssistantAttempt(
  state: AssistantUsageState,
  entry: { provider?: AssistantProviderId; logicalTask?: boolean; now?: Date }
): AssistantUsageState {
  const now = entry.now ?? new Date();
  const day = todayDayKey(now);
  const month = currentMonthKey(now);
  const delta: AssistantUsageBucket = {
    ...createEmptyUsageBucket(),
    attemptedRequests: 1,
    logicalRequests: entry.logicalTask === false ? 0 : 1,
    providerCalls: 0,
  };
  return {
    ...state,
    daily: { ...state.daily, [day]: addToBucket(state.daily[day], delta) },
    monthly: { ...state.monthly, [month]: addToBucket(state.monthly[month], delta) },
    ...(entry.provider
      ? {
          byProvider: {
            ...state.byProvider,
            [entry.provider]: addToBucket(state.byProvider[entry.provider], delta),
          },
        }
      : {}),
    updatedAt: now.toISOString(),
  };
}

export function recordAssistantUsage(
  state: AssistantUsageState,
  entry: {
    provider: AssistantProviderId;
    model?: string;
    inputTokens: number;
    outputTokens: number;
    thoughtTokens?: number;
    totalTokens?: number;
    providerCalls?: number;
    endpointAttempts?: number;
    retryAttempts?: number;
    failedProviderCalls?: number;
    latencyMs?: number;
    contextTokensEstimate?: number;
    historyTokensEstimate?: number;
    pricing?: {
      inputCostPerMillionUsd: number | null;
      outputCostPerMillionUsd: number | null;
      pricingVerified?: boolean;
    } | null;
    rateLimit?: AssistantRateLimitSnapshot | null;
    countAttempt?: boolean;
    now?: Date;
  }
): AssistantUsageState {
  const now = entry.now ?? new Date();
  const day = todayDayKey(now);
  const month = currentMonthKey(now);
  const inputTokens = Math.max(0, Math.round(entry.inputTokens));
  const outputTokens = Math.max(0, Math.round(entry.outputTokens));
  const thoughtTokens = Math.max(0, Math.round(entry.thoughtTokens ?? 0));
  const totalTokens = Math.max(0, Math.round(entry.totalTokens ?? inputTokens + outputTokens));
  const providerCalls = Math.max(1, Math.round(entry.providerCalls ?? 1));
  const endpointAttempts = Math.max(providerCalls, Math.round(entry.endpointAttempts ?? providerCalls));
  const retryAttempts = Math.max(0, Math.round(entry.retryAttempts ?? 0));
  const failedProviderCalls = Math.max(0, Math.round(entry.failedProviderCalls ?? 0));
  const latencyMs =
    typeof entry.latencyMs === 'number' && Number.isFinite(entry.latencyMs) && entry.latencyMs > 0
      ? Math.round(entry.latencyMs)
      : undefined;
  const estimatedCostUsd = estimateTokenCostUsd(inputTokens, outputTokens, entry.pricing);
  const ctxEst =
    typeof entry.contextTokensEstimate === 'number'
      ? Math.max(0, Math.round(entry.contextTokensEstimate))
      : undefined;
  const histEst =
    typeof entry.historyTokensEstimate === 'number'
      ? Math.max(0, Math.round(entry.historyTokensEstimate))
      : undefined;

  const delta: AssistantUsageBucket = {
    attemptedRequests: entry.countAttempt ? 1 : 0,
    successfulRequests: 1,
    failedRequests: 0,
    abortedRequests: 0,
    logicalRequests: entry.countAttempt ? 1 : 0,
    providerCalls,
    endpointAttempts,
    retryAttempts,
    failedProviderCalls,
    inputTokens,
    outputTokens,
    ...(thoughtTokens > 0 ? { thoughtTokens } : {}),
    totalTokens,
    ...(latencyMs !== undefined ? { totalLatencyMs: latencyMs, latencySamples: 1 } : {}),
    estimatedCostUsd,
    ...(ctxEst !== undefined ? { contextTokensEstimate: ctxEst } : {}),
    ...(histEst !== undefined ? { historyTokensEstimate: histEst } : {}),
  };

  const nextByModel: Record<string, AssistantModelUsageSummary> = { ...(state.byModel || {}) };
  if (entry.model && entry.model.trim()) {
    const mid = entry.model.trim();
    const prevM = nextByModel[mid] || {
      requests: 0,
      providerCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      lastUsedAt: 0,
    };
    const nextModelThought = (prevM.thoughtTokens ?? 0) + thoughtTokens;
    const nextModelLat = (prevM.totalLatencyMs ?? 0) + (latencyMs ?? 0);
    const nextModelSamples = (prevM.latencySamples ?? 0) + (latencyMs !== undefined ? 1 : 0);
    nextByModel[mid] = {
      requests: prevM.requests + 1,
      providerCalls: (prevM.providerCalls ?? prevM.requests) + providerCalls,
      inputTokens: prevM.inputTokens + inputTokens,
      outputTokens: prevM.outputTokens + outputTokens,
      ...(nextModelThought > 0 ? { thoughtTokens: nextModelThought } : {}),
      totalTokens: prevM.totalTokens + totalTokens,
      ...(nextModelLat > 0 ? { totalLatencyMs: nextModelLat } : {}),
      ...(nextModelSamples > 0 ? { latencySamples: nextModelSamples } : {}),
      lastUsedAt: now.getTime(),
    };
  }

  return {
    ...state,
    daily: { ...state.daily, [day]: addToBucket(state.daily[day], delta) },
    monthly: { ...state.monthly, [month]: addToBucket(state.monthly[month], delta) },
    byProvider: {
      ...state.byProvider,
      [entry.provider]: addToBucket(state.byProvider[entry.provider], delta),
    },
    byModel: nextByModel,
    providerReportedQuota:
      entry.rateLimit !== undefined ? entry.rateLimit : state.providerReportedQuota,
    updatedAt: now.toISOString(),
  };
}

/**
 * Record a multi-phase orchestration run accurately:
 * - Increments `logicalRequests` by at most 1 (never double-counted across phases).
 * - Attributes tokens, latency, and provider call counts to EACH phase's model.
 * - Tracks `modelSwitches`, `verificationCalls`, `failedPhases`, and `abortedPhases`.
 * - Never fabricates unverified pricing (`estimatedCostUsd: null` when unverified).
 */
export function recordPhasedUsageSummary(
  state: AssistantUsageState,
  entry: {
    provider: AssistantProviderId;
    phases: Array<{
      modelId: string;
      status: 'completed' | 'skipped' | 'failed' | 'aborted';
      durationMs: number;
      inputTokens: number;
      outputTokens: number;
      totalTokens: number;
      thoughtTokens?: number;
    }>;
    modelSwitches: number;
    verificationCalls: number;
    completed: boolean;
    aborted: boolean;
    countAttempt?: boolean;
    now?: Date;
  }
): AssistantUsageState {
  const now = entry.now ?? new Date();
  const day = todayDayKey(now);
  const month = currentMonthKey(now);
  const executedPhases = entry.phases.filter((p) => p.status !== 'skipped');
  const failedPhases = entry.phases.filter((p) => p.status === 'failed').length;
  const abortedPhases = entry.phases.filter((p) => p.status === 'aborted').length;
  const inputTokens = executedPhases.reduce((acc, p) => acc + Math.max(0, Math.round(p.inputTokens)), 0);
  const outputTokens = executedPhases.reduce((acc, p) => acc + Math.max(0, Math.round(p.outputTokens)), 0);
  const thoughtTokens = executedPhases.reduce((acc, p) => acc + Math.max(0, Math.round(p.thoughtTokens ?? 0)), 0);
  const totalTokens = executedPhases.reduce(
    (acc, p) => acc + Math.max(0, Math.round(p.totalTokens || p.inputTokens + p.outputTokens)),
    0
  );
  const totalLatencyMs = executedPhases.reduce((acc, p) => acc + Math.max(0, Math.round(p.durationMs)), 0);

  const delta: AssistantUsageBucket = {
    attemptedRequests: entry.countAttempt ? 1 : 0,
    logicalRequests: entry.countAttempt ? 1 : 0,
    successfulRequests: entry.completed ? 1 : 0,
    failedRequests: !entry.completed && !entry.aborted ? 1 : 0,
    abortedRequests: entry.aborted ? 1 : 0,
    providerCalls: executedPhases.length,
    failedProviderCalls: failedPhases,
    inputTokens,
    outputTokens,
    ...(thoughtTokens > 0 ? { thoughtTokens } : {}),
    totalTokens,
    ...(totalLatencyMs > 0 ? { totalLatencyMs, latencySamples: 1 } : {}),
    estimatedCostUsd: null,
    ...(entry.modelSwitches > 0 ? { modelSwitches: entry.modelSwitches } : {}),
    ...(entry.verificationCalls > 0 ? { verificationCalls: entry.verificationCalls } : {}),
    ...(failedPhases > 0 ? { failedPhases } : {}),
    ...(abortedPhases > 0 ? { abortedPhases } : {}),
  };

  const nextByModel: Record<string, AssistantModelUsageSummary> = { ...(state.byModel || {}) };
  for (const p of executedPhases) {
    const mid = (p.modelId || '').trim();
    if (!mid) continue;
    const prevM = nextByModel[mid] || {
      requests: 0,
      providerCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      lastUsedAt: 0,
    };
    const pThought = Math.max(0, Math.round(p.thoughtTokens ?? 0));
    const pLat = Math.max(0, Math.round(p.durationMs));
    nextByModel[mid] = {
      requests: prevM.requests + 1,
      providerCalls: (prevM.providerCalls ?? prevM.requests) + 1,
      inputTokens: prevM.inputTokens + Math.max(0, Math.round(p.inputTokens)),
      outputTokens: prevM.outputTokens + Math.max(0, Math.round(p.outputTokens)),
      ...(pThought + (prevM.thoughtTokens ?? 0) > 0
        ? { thoughtTokens: (prevM.thoughtTokens ?? 0) + pThought }
        : {}),
      totalTokens:
        prevM.totalTokens + Math.max(0, Math.round(p.totalTokens || p.inputTokens + p.outputTokens)),
      ...(pLat + (prevM.totalLatencyMs ?? 0) > 0
        ? { totalLatencyMs: (prevM.totalLatencyMs ?? 0) + pLat }
        : {}),
      latencySamples: (prevM.latencySamples ?? 0) + (pLat > 0 ? 1 : 0),
      lastUsedAt: now.getTime(),
    };
  }

  return {
    ...state,
    daily: { ...state.daily, [day]: addToBucket(state.daily[day], delta) },
    monthly: { ...state.monthly, [month]: addToBucket(state.monthly[month], delta) },
    byProvider: {
      ...state.byProvider,
      [entry.provider]: addToBucket(state.byProvider[entry.provider], delta),
    },
    byModel: nextByModel,
    updatedAt: now.toISOString(),
  };
}

export function recordAssistantError(
  state: AssistantUsageState,
  entry: {
    provider?: AssistantProviderId;
    model?: string;
    code: string;
    message: string;
    aborted?: boolean;
    countAttempt?: boolean;
    providerCalls?: number;
    endpointAttempts?: number;
    retryAttempts?: number;
    failedProviderCalls?: number;
    inputTokens?: number;
    outputTokens?: number;
    thoughtTokens?: number;
    totalTokens?: number;
    pricing?: {
      inputCostPerMillionUsd: number | null;
      outputCostPerMillionUsd: number | null;
      pricingVerified?: boolean;
    } | null;
    now?: Date;
  }
): AssistantUsageState {
  const now = entry.now ?? new Date();
  const day = todayDayKey(now);
  const month = currentMonthKey(now);
  const inputTokens = Math.max(0, Math.round(entry.inputTokens ?? 0));
  const outputTokens = Math.max(0, Math.round(entry.outputTokens ?? 0));
  const thoughtTokens = Math.max(0, Math.round(entry.thoughtTokens ?? 0));
  const totalTokens = Math.max(
    0,
    Math.round(entry.totalTokens ?? (inputTokens + outputTokens))
  );
  const providerCalls = Math.max(0, Math.round(entry.providerCalls ?? (entry.countAttempt ? 1 : 0)));
  const endpointAttempts = Math.max(
    providerCalls,
    Math.round(entry.endpointAttempts ?? providerCalls)
  );
  const retryAttempts = Math.max(0, Math.round(entry.retryAttempts ?? 0));
  const failedProviderCalls = Math.max(
    0,
    Math.round(entry.failedProviderCalls ?? (entry.aborted ? 0 : 1))
  );
  const estimatedCostUsd =
    totalTokens > 0 ? estimateTokenCostUsd(inputTokens, outputTokens, entry.pricing) : null;

  const delta: AssistantUsageBucket = {
    ...createEmptyUsageBucket(),
    attemptedRequests: entry.countAttempt ? 1 : 0,
    logicalRequests: entry.countAttempt ? 1 : 0,
    providerCalls,
    endpointAttempts,
    retryAttempts,
    failedProviderCalls,
    failedRequests: entry.aborted ? 0 : 1,
    abortedRequests: entry.aborted ? 1 : 0,
    inputTokens,
    outputTokens,
    ...(thoughtTokens > 0 ? { thoughtTokens } : {}),
    totalTokens,
    estimatedCostUsd,
  };

  const nextByModel: Record<string, AssistantModelUsageSummary> = { ...(state.byModel || {}) };
  if (entry.model && entry.model.trim() && (totalTokens > 0 || providerCalls > 0)) {
    const mid = entry.model.trim();
    const prevM = nextByModel[mid] || {
      requests: 0,
      providerCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      lastUsedAt: 0,
    };
    const nextModelThought = (prevM.thoughtTokens ?? 0) + thoughtTokens;
    nextByModel[mid] = {
      requests: prevM.requests,
      providerCalls: (prevM.providerCalls ?? prevM.requests) + providerCalls,
      inputTokens: prevM.inputTokens + inputTokens,
      outputTokens: prevM.outputTokens + outputTokens,
      ...(nextModelThought > 0 ? { thoughtTokens: nextModelThought } : {}),
      totalTokens: prevM.totalTokens + totalTokens,
      lastUsedAt: now.getTime(),
    };
  }

  return {
    ...state,
    daily: { ...state.daily, [day]: addToBucket(state.daily[day], delta) },
    monthly: { ...state.monthly, [month]: addToBucket(state.monthly[month], delta) },
    ...(entry.provider
      ? {
          byProvider: {
            ...state.byProvider,
            [entry.provider]: addToBucket(state.byProvider[entry.provider], delta),
          },
        }
      : {}),
    byModel: nextByModel,
    ...(entry.aborted
      ? {}
      : {
          lastError: {
            code: entry.code,
            message: entry.message.slice(0, 300),
            at: now.getTime(),
          },
        }),
    updatedAt: now.toISOString(),
  };
}

export function updateAssistantLimits(
  state: AssistantUsageState,
  limits: Partial<AssistantUsageLimits>
): AssistantUsageState {
  return {
    ...state,
    limits: {
      dailyRequestsLimit: Math.max(
        1,
        Math.round(limits.dailyRequestsLimit ?? state.limits.dailyRequestsLimit)
      ),
      dailyTokensLimit: Math.max(
        1_000,
        Math.round(limits.dailyTokensLimit ?? state.limits.dailyTokensLimit)
      ),
      monthlyTokensLimit: Math.max(
        5_000,
        Math.round(limits.monthlyTokensLimit ?? state.limits.monthlyTokensLimit)
      ),
    },
    updatedAt: new Date().toISOString(),
  };
}

export function computeUsageProgress(used: number, limit: number): number {
  if (limit <= 0) return 0;
  return Math.min(100, Math.round((Math.max(0, used) / limit) * 100));
}

export function getUsageTotals(state: AssistantUsageState, now = new Date()) {
  const todayKey = todayDayKey(now);
  const monthKey = currentMonthKey(now);
  const today = state.daily[todayKey] ?? createEmptyUsageBucket();
  const month = state.monthly[monthKey] ?? createEmptyUsageBucket();
  const allTime = createEmptyUsageBucket();
  for (const bucket of Object.values(state.monthly)) {
    allTime.attemptedRequests += bucket.attemptedRequests;
    allTime.successfulRequests += bucket.successfulRequests;
    allTime.failedRequests += bucket.failedRequests;
    allTime.abortedRequests += bucket.abortedRequests;
    allTime.logicalRequests = (allTime.logicalRequests ?? 0) + (bucket.logicalRequests ?? bucket.attemptedRequests);
    allTime.providerCalls = (allTime.providerCalls ?? 0) + (bucket.providerCalls ?? bucket.attemptedRequests);
    allTime.endpointAttempts = (allTime.endpointAttempts ?? 0) + (bucket.endpointAttempts ?? bucket.providerCalls ?? bucket.attemptedRequests);
    allTime.retryAttempts = (allTime.retryAttempts ?? 0) + (bucket.retryAttempts ?? 0);
    allTime.failedProviderCalls = (allTime.failedProviderCalls ?? 0) + (bucket.failedProviderCalls ?? 0);
    allTime.inputTokens += bucket.inputTokens;
    allTime.outputTokens += bucket.outputTokens;
    if (bucket.thoughtTokens) {
      allTime.thoughtTokens = (allTime.thoughtTokens ?? 0) + bucket.thoughtTokens;
    }
    allTime.totalTokens += bucket.totalTokens;
    if (bucket.totalLatencyMs) {
      allTime.totalLatencyMs = (allTime.totalLatencyMs ?? 0) + bucket.totalLatencyMs;
    }
    if (bucket.latencySamples) {
      allTime.latencySamples = (allTime.latencySamples ?? 0) + bucket.latencySamples;
    }
    if (bucket.contextTokensEstimate) {
      allTime.contextTokensEstimate =
        (allTime.contextTokensEstimate ?? 0) + bucket.contextTokensEstimate;
    }
    if (bucket.historyTokensEstimate) {
      allTime.historyTokensEstimate =
        (allTime.historyTokensEstimate ?? 0) + bucket.historyTokensEstimate;
    }
    if (bucket.estimatedCostUsd !== null) {
      allTime.estimatedCostUsd = (allTime.estimatedCostUsd ?? 0) + bucket.estimatedCostUsd;
    }
  }
  return { todayKey, monthKey, today, month, allTime };
}

export interface AssistantUsageHistoryItem extends AssistantUsageBucket {
  date: string; // local YYYY-MM-DD
}

export function getUsageHistory(
  state: AssistantUsageState,
  days = 14
): AssistantUsageHistoryItem[] {
  return Object.entries(state.daily)
    .filter(([date]) => /^\d{4}-\d{2}-\d{2}$/.test(date))
    .sort(([a], [b]) => b.localeCompare(a))
    .slice(0, Math.max(1, days))
    .map(([date, bucket]) => ({ date, ...bucket }));
}

export function getRemainingAllowance(
  state: AssistantUsageState,
  now = new Date()
): {
  dailyRequestsRemaining: number;
  dailyTokensRemaining: number;
  monthlyTokensRemaining: number;
} {
  const { today, month } = getUsageTotals(state, now);
  return {
    dailyRequestsRemaining: Math.max(0, state.limits.dailyRequestsLimit - today.attemptedRequests),
    dailyTokensRemaining: Math.max(0, state.limits.dailyTokensLimit - today.totalTokens),
    monthlyTokensRemaining: Math.max(0, state.limits.monthlyTokensLimit - month.totalTokens),
  };
}

