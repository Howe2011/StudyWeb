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
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number | null;
  /** Client-estimated context tokens (kept strictly separate from provider-reported totals). */
  contextTokensEstimate?: number;
  /** Client-estimated history tokens (kept strictly separate from provider-reported totals). */
  historyTokensEstimate?: number;
}

export interface AssistantModelUsageSummary {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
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
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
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
  const totalTokens = n(b.totalTokens) || inputTokens + outputTokens;
  // Backward-compatible read of legacy requests/errors fields
  const successfulRequests = n(b.successfulRequests ?? b.requests);
  const failedRequests = n(b.failedRequests ?? b.errors);
  const abortedRequests = n(b.abortedRequests);
  const attemptedRequests = Math.max(
    n(b.attemptedRequests),
    successfulRequests + failedRequests + abortedRequests
  );
  return {
    attemptedRequests,
    successfulRequests,
    failedRequests,
    abortedRequests,
    inputTokens,
    outputTokens,
    totalTokens,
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
        byModel[modelId] = {
          requests: Math.max(0, Math.round(Number(m.requests) || 0)),
          inputTokens: Math.max(0, Math.round(Number(m.inputTokens) || 0)),
          outputTokens: Math.max(0, Math.round(Number(m.outputTokens) || 0)),
          totalTokens: Math.max(0, Math.round(Number(m.totalTokens) || 0)),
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
  delta: AssistantUsageBucket
): AssistantUsageBucket {
  const base = prev ?? createEmptyUsageBucket();
  const nextCost =
    delta.estimatedCostUsd === null
      ? base.estimatedCostUsd
      : (base.estimatedCostUsd ?? 0) + delta.estimatedCostUsd;
  const nextCtx = (base.contextTokensEstimate ?? 0) + (delta.contextTokensEstimate ?? 0);
  const nextHist = (base.historyTokensEstimate ?? 0) + (delta.historyTokensEstimate ?? 0);
  return {
    attemptedRequests: base.attemptedRequests + delta.attemptedRequests,
    successfulRequests: base.successfulRequests + delta.successfulRequests,
    failedRequests: base.failedRequests + delta.failedRequests,
    abortedRequests: base.abortedRequests + delta.abortedRequests,
    inputTokens: base.inputTokens + delta.inputTokens,
    outputTokens: base.outputTokens + delta.outputTokens,
    totalTokens: base.totalTokens + delta.totalTokens,
    estimatedCostUsd: nextCost,
    ...(nextCtx > 0 ? { contextTokensEstimate: nextCtx } : {}),
    ...(nextHist > 0 ? { historyTokensEstimate: nextHist } : {}),
  };
}

export function recordAssistantAttempt(
  state: AssistantUsageState,
  entry: { provider?: AssistantProviderId; now?: Date }
): AssistantUsageState {
  const now = entry.now ?? new Date();
  const day = todayDayKey(now);
  const month = currentMonthKey(now);
  const delta: AssistantUsageBucket = {
    ...createEmptyUsageBucket(),
    attemptedRequests: 1,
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
    totalTokens?: number;
    contextTokensEstimate?: number;
    historyTokensEstimate?: number;
    pricing?: { inputCostPerMillionUsd: number | null; outputCostPerMillionUsd: number | null } | null;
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
  const totalTokens = Math.max(0, Math.round(entry.totalTokens ?? inputTokens + outputTokens));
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
    inputTokens,
    outputTokens,
    totalTokens,
    estimatedCostUsd,
    ...(ctxEst !== undefined ? { contextTokensEstimate: ctxEst } : {}),
    ...(histEst !== undefined ? { historyTokensEstimate: histEst } : {}),
  };

  const nextByModel: Record<string, AssistantModelUsageSummary> = { ...(state.byModel || {}) };
  if (entry.model && entry.model.trim()) {
    const mid = entry.model.trim();
    const prevM = nextByModel[mid] || {
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      lastUsedAt: 0,
    };
    nextByModel[mid] = {
      requests: prevM.requests + 1,
      inputTokens: prevM.inputTokens + inputTokens,
      outputTokens: prevM.outputTokens + outputTokens,
      totalTokens: prevM.totalTokens + totalTokens,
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

export function recordAssistantError(
  state: AssistantUsageState,
  entry: {
    provider?: AssistantProviderId;
    code: string;
    message: string;
    aborted?: boolean;
    countAttempt?: boolean;
    now?: Date;
  }
): AssistantUsageState {
  const now = entry.now ?? new Date();
  const day = todayDayKey(now);
  const month = currentMonthKey(now);
  const delta: AssistantUsageBucket = {
    ...createEmptyUsageBucket(),
    attemptedRequests: entry.countAttempt ? 1 : 0,
    failedRequests: entry.aborted ? 0 : 1,
    abortedRequests: entry.aborted ? 1 : 0,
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
    allTime.inputTokens += bucket.inputTokens;
    allTime.outputTokens += bucket.outputTokens;
    allTime.totalTokens += bucket.totalTokens;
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

