/**
 * Per-key, per-model Gemini Quota & Health Cooldown Store for StudyWeb AI.
 *
 * Security & privacy invariants:
 * - NEVER stores, serializes, or logs raw API keys.
 * - Derives an opaque, non-reversible fingerprint (`sha256` async via WebCrypto,
 *   plus a keyed multi-lane non-reversible digest synchronously when callers need
 *   immediate lookup before async hashing settles).
 * - Scopes all quota cooldowns cleanly per `(uid, keyFingerprint)` so switching
 *   accounts or replacing an API key isolates health records completely.
 */

import {
  isModelEligibleForBillingTier,
  type AssistantModelDescriptor,
  type ProjectBillingTier,
} from './modelCapabilities.ts';

export type QuotaErrorClassification =
  | 'model_quota_exhausted'
  | 'rate_limit_temporary'
  | 'project_quota_exhausted'
  | 'billing_required'
  | 'permission_denied'
  | 'model_unavailable'
  | 'server_transient'
  | 'invalid_key'
  | 'invalid_request';

export type ModelHealthStatusKind =
  | 'healthy'
  | 'rate_limited'
  | 'quota_exhausted'
  | 'billing_required'
  | 'unavailable';

export interface ModelHealthEntry {
  modelId: string;
  status: ModelHealthStatusKind;
  classification?: QuotaErrorClassification;
  reason?: string;
  quotaMetric?: string;
  cooldownUntil: number;
  resetAt?: number;
  updatedAt: number;
}

export interface KeyHealthState {
  version: 1;
  keyFingerprint: string;
  projectStatus?: 'healthy' | 'project_quota_exhausted' | 'billing_required' | 'invalid_key';
  projectCooldownUntil?: number;
  projectReason?: string;
  models: Record<string, ModelHealthEntry>;
  updatedAt: number;
}

export interface ProviderOutcomeInput {
  modelId?: string;
  ok: boolean;
  classification?: QuotaErrorClassification;
  reason?: string;
  retryAfterMs?: number;
  resetAt?: number;
  quotaMetric?: string;
  now?: number;
}

const STORAGE_PREFIX = 'studyweb_ai_model_health_v1:';
const DEFAULT_RPM_COOLDOWN_MS = 45_000;
const DEFAULT_TRANSIENT_COOLDOWN_MS = 15_000;
const DEFAULT_MODEL_UNAVAILABLE_MS = 6 * 60 * 60 * 1000;
const DEFAULT_PROJECT_QUOTA_COOLDOWN_MS = 15 * 60 * 1000;

/**
 * Compute next midnight in `America/Los_Angeles` (Pacific Time), which is when
 * Gemini API daily RPD quotas reset. Falls back safely to +24h if `Intl` cannot
 * resolve timezone parts in a minimal runtime.
 */
export function computeNextPacificMidnightMs(now = Date.now()): number {
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const parts = dtf.formatToParts(new Date(now));
    const map: Record<string, number> = {};
    for (const p of parts) {
      if (p.type !== 'literal') map[p.type] = Number(p.value);
    }
    const hour = map.hour === 24 ? 0 : (map.hour ?? 0);
    const minute = map.minute ?? 0;
    const second = map.second ?? 0;
    const elapsedTodayMs = ((hour * 60 + minute) * 60 + second) * 1000;
    const remainingMs = Math.max(60_000, 86_400_000 - elapsedTodayMs);
    return now + remainingMs;
  } catch {
    return now + 24 * 60 * 60 * 1000;
  }
}

/**
 * Non-reversible opaque synchronous fingerprint derived from the API key.
 * Uses multi-lane non-reversible mixing with fixed salt so raw keys can never
 * be recovered and are never stored verbatim.
 */
export function computeKeyFingerprintSync(apiKey: string): string {
  const clean = String(apiKey || '').trim();
  if (!clean) return 'no_key';
  const payload = `studyweb_key_fp_v1::${clean}::${clean.length}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < payload.length; i += 1) {
    const ch = payload.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193);
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
    h3 = Math.imul(h3 ^ (ch * 31 + i), 0xc2b2ae35);
    h4 = Math.imul(h4 ^ ((ch << 3) ^ i), 0x27d4eb2f);
  }
  const hex = [h1, h2, h3, h4]
    .map((n) => (n >>> 0).toString(16).padStart(8, '0'))
    .join('');
  return `kfp_${hex}`;
}

/** Cryptographic SHA-256 non-reversible key fingerprint when SubtleCrypto is available. */
export async function computeKeyFingerprintSha256(apiKey: string): Promise<string> {
  const clean = String(apiKey || '').trim();
  if (!clean) return 'no_key';
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return computeKeyFingerprintSync(clean);
    const data = new TextEncoder().encode(`studyweb_key_sha256_v1:${clean}`);
    const digest = await subtle.digest('SHA-256', data);
    const bytes = Array.from(new Uint8Array(digest));
    return `sha256_${bytes.map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32)}`;
  } catch {
    return computeKeyFingerprintSync(clean);
  }
}

export function healthStorageKey(uid: string | null | undefined, keyFingerprint: string): string {
  return `${STORAGE_PREFIX}${uid || 'guest'}:${keyFingerprint || 'no_key'}`;
}

export function createEmptyKeyHealthState(keyFingerprint: string): KeyHealthState {
  return {
    version: 1,
    keyFingerprint,
    projectStatus: 'healthy',
    models: {},
    updatedAt: Date.now(),
  };
}

export function pruneExpiredHealthEntries(
  state: KeyHealthState,
  now = Date.now()
): KeyHealthState {
  const nextModels: Record<string, ModelHealthEntry> = {};
  for (const [id, entry] of Object.entries(state.models || {})) {
    if (!entry || entry.cooldownUntil <= now) continue;
    nextModels[id] = entry;
  }
  const projectActive =
    state.projectStatus &&
    state.projectStatus !== 'healthy' &&
    typeof state.projectCooldownUntil === 'number' &&
    state.projectCooldownUntil > now;

  return {
    version: 1,
    keyFingerprint: state.keyFingerprint,
    projectStatus: projectActive ? state.projectStatus : 'healthy',
    ...(projectActive ? { projectCooldownUntil: state.projectCooldownUntil } : {}),
    ...(projectActive && state.projectReason ? { projectReason: state.projectReason } : {}),
    models: nextModels,
    updatedAt: state.updatedAt || now,
  };
}

export function loadKeyHealthState(
  uid: string | null | undefined,
  keyFingerprint: string,
  now = Date.now()
): KeyHealthState {
  try {
    const raw = globalThis.localStorage?.getItem(healthStorageKey(uid, keyFingerprint));
    if (!raw) return createEmptyKeyHealthState(keyFingerprint);
    const parsed = JSON.parse(raw) as Partial<KeyHealthState>;
    if (!parsed || typeof parsed !== 'object') {
      return createEmptyKeyHealthState(keyFingerprint);
    }
    return pruneExpiredHealthEntries(
      {
        version: 1,
        keyFingerprint,
        projectStatus: parsed.projectStatus || 'healthy',
        projectCooldownUntil:
          typeof parsed.projectCooldownUntil === 'number' ? parsed.projectCooldownUntil : undefined,
        projectReason: typeof parsed.projectReason === 'string' ? parsed.projectReason : undefined,
        models: parsed.models && typeof parsed.models === 'object' ? parsed.models : {},
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : now,
      },
      now
    );
  } catch {
    return createEmptyKeyHealthState(keyFingerprint);
  }
}

export function saveKeyHealthState(
  uid: string | null | undefined,
  state: KeyHealthState,
  now = Date.now()
): KeyHealthState {
  const cleaned = pruneExpiredHealthEntries(state, now);
  try {
    globalThis.localStorage?.setItem(
      healthStorageKey(uid, cleaned.keyFingerprint),
      JSON.stringify(cleaned)
    );
  } catch {
    // Ignore private mode / quota storage errors
  }
  return cleaned;
}

export function clearKeyHealthState(
  uid: string | null | undefined,
  keyFingerprint: string
): void {
  try {
    globalThis.localStorage?.removeItem(healthStorageKey(uid, keyFingerprint));
  } catch {
    // Ignore storage failures
  }
}

export function applyProviderOutcomeToHealthState(
  state: KeyHealthState,
  outcome: ProviderOutcomeInput
): KeyHealthState {
  const now = outcome.now ?? Date.now();
  const base = pruneExpiredHealthEntries(state, now);
  const modelId = (outcome.modelId || '').trim();

  if (outcome.ok) {
    const nextModels = { ...base.models };
    if (modelId) delete nextModels[modelId];
    return {
      ...base,
      projectStatus: 'healthy',
      projectCooldownUntil: undefined,
      projectReason: undefined,
      models: nextModels,
      updatedAt: now,
    };
  }

  const cls = outcome.classification;
  if (!cls) return base;

  if (cls === 'invalid_key') {
    return {
      ...base,
      projectStatus: 'invalid_key',
      projectCooldownUntil: now + DEFAULT_MODEL_UNAVAILABLE_MS,
      projectReason: outcome.reason || 'Gemini API key was rejected.',
      updatedAt: now,
    };
  }

  if (cls === 'project_quota_exhausted') {
    return {
      ...base,
      projectStatus: 'project_quota_exhausted',
      projectCooldownUntil:
        outcome.resetAt ??
        (outcome.retryAfterMs ? now + outcome.retryAfterMs : now + DEFAULT_PROJECT_QUOTA_COOLDOWN_MS),
      projectReason: outcome.reason || 'Project-wide Gemini API quota is currently exhausted.',
      updatedAt: now,
    };
  }

  if (cls === 'billing_required' && !modelId) {
    return {
      ...base,
      projectStatus: 'billing_required',
      projectCooldownUntil: now + DEFAULT_MODEL_UNAVAILABLE_MS,
      projectReason: outcome.reason || 'Paid billing is required for this Gemini request.',
      updatedAt: now,
    };
  }

  if (!modelId) return base;

  let status: ModelHealthStatusKind = 'rate_limited';
  let cooldownUntil = now + (outcome.retryAfterMs ?? DEFAULT_RPM_COOLDOWN_MS);

  if (cls === 'billing_required') {
    status = 'billing_required';
    cooldownUntil = now + DEFAULT_MODEL_UNAVAILABLE_MS;
  } else if (cls === 'model_unavailable' || cls === 'permission_denied') {
    status = 'unavailable';
    cooldownUntil = now + DEFAULT_MODEL_UNAVAILABLE_MS;
  } else if (cls === 'model_quota_exhausted') {
    status = 'quota_exhausted';
    cooldownUntil =
      outcome.resetAt && outcome.resetAt > now
        ? outcome.resetAt
        : outcome.retryAfterMs && outcome.retryAfterMs > 0
          ? now + outcome.retryAfterMs
          : computeNextPacificMidnightMs(now);
  } else if (cls === 'rate_limit_temporary') {
    status = 'rate_limited';
    cooldownUntil =
      outcome.retryAfterMs && outcome.retryAfterMs > 0
        ? now + Math.max(5_000, outcome.retryAfterMs)
        : now + DEFAULT_RPM_COOLDOWN_MS;
  } else if (cls === 'server_transient') {
    status = 'rate_limited';
    cooldownUntil = now + DEFAULT_TRANSIENT_COOLDOWN_MS;
  } else {
    return base;
  }

  return {
    ...base,
    models: {
      ...base.models,
      [modelId]: {
        modelId,
        status,
        classification: cls,
        ...(outcome.reason ? { reason: outcome.reason.slice(0, 260) } : {}),
        ...(outcome.quotaMetric ? { quotaMetric: outcome.quotaMetric } : {}),
        cooldownUntil,
        ...(outcome.resetAt ? { resetAt: outcome.resetAt } : {}),
        updatedAt: now,
      },
    },
    updatedAt: now,
  };
}

export function getActiveModelHealth(
  state: KeyHealthState | null | undefined,
  modelId: string,
  now = Date.now()
): ModelHealthEntry | null {
  if (!state) return null;
  const entry = state.models?.[modelId];
  if (!entry || entry.cooldownUntil <= now) return null;
  return entry;
}

export interface ModelEligibilityEvaluation {
  eligible: boolean;
  reason?: string;
  healthStatus: ModelHealthStatusKind;
  cooldownUntil?: number;
}

/**
 * Evaluate a single model against all eligibility checks:
 * 1. Project billing tier (`free` vs `paid`)
 * 2. Model availability from `/api/assistant/models`
 * 3. Active health/quota cooldown state
 * 4. Required capabilities (tool calling / structured output / context window)
 */
export function evaluateModelEligibility(params: {
  model: AssistantModelDescriptor;
  projectTier?: ProjectBillingTier;
  healthState?: KeyHealthState | null;
  requireToolCalling?: boolean;
  requireStructuredOutput?: boolean;
  estimatedInputTokens?: number;
  now?: number;
}): ModelEligibilityEvaluation {
  const now = params.now ?? Date.now();
  const projectTier = params.projectTier ?? 'free';

  if (!params.model.available) {
    return {
      eligible: false,
      reason: params.model.unavailableReason || 'Unavailable on your Gemini API key.',
      healthStatus: 'unavailable',
    };
  }

  const tierCheck = isModelEligibleForBillingTier(params.model, projectTier);
  if (!tierCheck.eligible) {
    return {
      eligible: false,
      reason: tierCheck.reason,
      healthStatus: 'billing_required',
    };
  }

  const health = getActiveModelHealth(params.healthState, params.model.id, now);
  if (health) {
    return {
      eligible: false,
      reason:
        health.reason ||
        (health.status === 'quota_exhausted'
          ? 'Daily or model quota exhausted — temporarily excluded.'
          : health.status === 'billing_required'
            ? 'Requires paid billing tier.'
            : health.status === 'unavailable'
              ? 'Unavailable for this API key.'
              : 'Temporarily rate limited — cooling down.'),
      healthStatus: health.status,
      cooldownUntil: health.cooldownUntil,
    };
  }

  if (params.requireToolCalling && params.model.supportsToolCalling === false) {
    return {
      eligible: false,
      reason: 'Does not support tool calling.',
      healthStatus: 'healthy',
    };
  }

  if (params.requireStructuredOutput && params.model.supportsStructuredOutput === false) {
    return {
      eligible: false,
      reason: 'Does not support structured outputs.',
      healthStatus: 'healthy',
    };
  }

  if (
    params.estimatedInputTokens &&
    params.model.contextWindowTokens &&
    params.estimatedInputTokens > params.model.contextWindowTokens * 0.92
  ) {
    return {
      eligible: false,
      reason: 'Estimated prompt exceeds this model’s context window.',
      healthStatus: 'healthy',
    };
  }

  return {
    eligible: true,
    healthStatus: 'healthy',
  };
}

export function formatCooldownRemaining(cooldownUntil: number, now = Date.now()): string {
  const diffMs = Math.max(0, cooldownUntil - now);
  if (diffMs < 60_000) {
    return `${Math.max(1, Math.ceil(diffMs / 1000))}s`;
  }
  if (diffMs < 3_600_000) {
    return `${Math.ceil(diffMs / 60_000)}m`;
  }
  return `${Math.round(diffMs / 3_600_000)}h`;
}
