/**
 * Accurate, provider-agnostic AI usage and limits tracker for StudyWeb.
 *
 * Accuracy & honesty guarantees:
 * - Clearly separates:
 *   1. StudyWeb-measured usage (recorded from real completed API responses).
 *   2. Provider-reported quota / rate-limit headers (null when not exposed — NEVER invented).
 *   3. Application-level local limits (configured by user/app).
 *   4. Estimated cost (computed ONLY when unit pricing is explicitly known; null otherwise).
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
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number | null;
  errors: number;
}

export interface AssistantUsageState {
  version: 1;
  limits: AssistantUsageLimits;
  daily: Record<string, AssistantUsageBucket>; // YYYY-MM-DD -> bucket
  monthly: Record<string, AssistantUsageBucket>; // YYYY-MM -> bucket
  byProvider: Partial<Record<AssistantProviderId, AssistantUsageBucket>>;
  providerReportedQuota: AssistantRateLimitSnapshot | null;
  lastError: {
    code: string;
    message: string;
    at: number;
  } | null;
  updatedAt: string;
}

export const ASSISTANT_USAGE_STORAGE_PREFIX = 'studyweb_assistant_usage_v1:';

export const DEFAULT_USAGE_LIMITS: AssistantUsageLimits = {
  dailyRequestsLimit: 50,
  dailyTokensLimit: 100_000,
  monthlyTokensLimit: 1_500_000,
};

export function assistantUsageStorageKey(uid?: string | null): string {
  return `${ASSISTANT_USAGE_STORAGE_PREFIX}${uid || 'guest'}`;
}

export function createEmptyUsageBucket(): AssistantUsageBucket {
  return {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: null,
    errors: 0,
  };
}

export function createInitialUsageState(): AssistantUsageState {
  return {
    version: 1,
    limits: { ...DEFAULT_USAGE_LIMITS },
    daily: {},
    monthly: {},
    byProvider: {},
    providerReportedQuota: null,
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
}

export function todayDayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function currentMonthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

function sanitizeBucket(raw: unknown): AssistantUsageBucket {
  if (!raw || typeof raw !== 'object') return createEmptyUsageBucket();
  const b = raw as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  const inputTokens = n(b.inputTokens);
  const outputTokens = n(b.outputTokens);
  const totalTokens = n(b.totalTokens) || inputTokens + outputTokens;
  return {
    requests: n(b.requests),
    inputTokens,
    outputTokens,
    totalTokens,
    estimatedCostUsd:
      typeof b.estimatedCostUsd === 'number' && Number.isFinite(b.estimatedCostUsd) && b.estimatedCostUsd >= 0
        ? b.estimatedCostUsd
        : null,
    errors: n(b.errors),
  };
}

export function loadAssistantUsage(uid?: string | null): AssistantUsageState {
  try {
    const raw = globalThis.localStorage?.getItem(assistantUsageStorageKey(uid));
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
        if (k === 'gemini' || k === 'openai' || k === 'anthropic' || k === 'custom') {
          byProvider[k] = sanitizeBucket(v);
        }
      }
    }

    return {
      version: 1,
      limits,
      daily,
      monthly,
      byProvider,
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
  pricing?: { inputCostPerMillionUsd: number | null; outputCostPerMillionUsd: number | null } | null
): number | null {
  if (
    !pricing ||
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
  delta: {
    requests: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    estimatedCostUsd: number | null;
    errors: number;
  }
): AssistantUsageBucket {
  const base = prev ?? createEmptyUsageBucket();
  const nextCost =
    delta.estimatedCostUsd === null
      ? base.estimatedCostUsd
      : (base.estimatedCostUsd ?? 0) + delta.estimatedCostUsd;
  return {
    requests: base.requests + delta.requests,
    inputTokens: base.inputTokens + delta.inputTokens,
    outputTokens: base.outputTokens + delta.outputTokens,
    totalTokens: base.totalTokens + delta.totalTokens,
    estimatedCostUsd: nextCost,
    errors: base.errors + delta.errors,
  };
}

export function recordAssistantUsage(
  state: AssistantUsageState,
  entry: {
    provider: AssistantProviderId;
    inputTokens: number;
    outputTokens: number;
    totalTokens?: number;
    pricing?: { inputCostPerMillionUsd: number | null; outputCostPerMillionUsd: number | null } | null;
    rateLimit?: AssistantRateLimitSnapshot | null;
    now?: Date;
  }
): AssistantUsageState {
  const now = entry.now ?? new Date();
  const day = todayDayKey(now);
  const month = currentMonthKey(now);
  const inputTokens = Math.max(0, Math.round(entry.inputTokens));
  const outputTokens = Math.max(0, Math.round(entry.outputTokens));
  const totalTokens = Math.max(0, Math.round(entry.totalTokens ?? inputTokens + outputTokens));
  const estimatedCostUsd = estimateTokenCostUsd(inputTokens, outputTokens, entry.pricing);

  const delta = {
    requests: 1,
    inputTokens,
    outputTokens,
    totalTokens,
    estimatedCostUsd,
    errors: 0,
  };

  return {
    ...state,
    daily: {
      ...state.daily,
      [day]: addToBucket(state.daily[day], delta),
    },
    monthly: {
      ...state.monthly,
      [month]: addToBucket(state.monthly[month], delta),
    },
    byProvider: {
      ...state.byProvider,
      [entry.provider]: addToBucket(state.byProvider[entry.provider], delta),
    },
    providerReportedQuota:
      entry.rateLimit !== undefined ? entry.rateLimit : state.providerReportedQuota,
    updatedAt: now.toISOString(),
  };
}

export function recordAssistantError(
  state: AssistantUsageState,
  entry: {
    provider?: AssistantProviderId;
    code: string;
    message: string;
    now?: Date;
  }
): AssistantUsageState {
  const now = entry.now ?? new Date();
  const day = todayDayKey(now);
  const month = currentMonthKey(now);
  const delta = {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    estimatedCostUsd: null,
    errors: 1,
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
    lastError: {
      code: entry.code,
      message: entry.message.slice(0, 300),
      at: now.getTime(),
    },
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
  const today = state.daily[todayDayKey(now)] ?? createEmptyUsageBucket();
  const month = state.monthly[currentMonthKey(now)] ?? createEmptyUsageBucket();
  let allTimeRequests = 0;
  let allTimeInput = 0;
  let allTimeOutput = 0;
  let allTimeTotal = 0;
  let allTimeErrors = 0;
  let allTimeCost: number | null = null;
  for (const bucket of Object.values(state.monthly)) {
    allTimeRequests += bucket.requests;
    allTimeInput += bucket.inputTokens;
    allTimeOutput += bucket.outputTokens;
    allTimeTotal += bucket.totalTokens;
    allTimeErrors += bucket.errors;
    if (bucket.estimatedCostUsd !== null) {
      allTimeCost = (allTimeCost ?? 0) + bucket.estimatedCostUsd;
    }
  }
  return {
    today,
    month,
    allTime: {
      requests: allTimeRequests,
      inputTokens: allTimeInput,
      outputTokens: allTimeOutput,
      totalTokens: allTimeTotal,
      errors: allTimeErrors,
      estimatedCostUsd: allTimeCost,
    },
  };
}
