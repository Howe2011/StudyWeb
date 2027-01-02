/**
 * Verified Model Capability Registry for StudyWeb AI (Google Gemini).
 *
 * Strict honesty & accuracy guarantees:
 * - Only models explicitly verified against Gemini API documentation / SDK specs
 *   carry `capabilitiesVerified: true`.
 * - Any other model reported by the user's live `v1beta/models` catalogue keeps
 *   `capabilitiesVerified: false` and `'unknown'` capability flags rather than
 *   guessing thinking levels, tool support, context windows, or pricing.
 * - `pricingVerified` is strictly `false` unless verified official rates exist;
 *   cost fields stay `null` when unverified.
 */

export type GeminiThinkingLevel = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
export type EfficiencyPreset = 'usage_optimised' | 'balanced' | 'quality_first';
export type ModelPerformanceTier = 'lightweight' | 'balanced' | 'strong' | 'deep' | 'unknown';
export type ModelSpeedTier = 'ultra-fast' | 'fast' | 'balanced' | 'deliberate';
export type ModelReasoningTier = 'standard' | 'balanced' | 'high' | 'deep';
export type ModelAccessTier = 'free-and-paid' | 'paid' | 'unknown';
export type ProjectBillingTier = 'free' | 'paid';
export type TierVerificationStatus = 'verified_docs' | 'inferred' | 'unverified';

export const THINKING_LEVEL_ORDER: readonly GeminiThinkingLevel[] = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
];

export interface AssistantModelCapabilityFields {
  capabilitiesVerified: boolean;
  supportsToolCalling: boolean | 'unknown';
  supportsStructuredOutput: boolean | 'unknown';
  supportedThinkingLevels: readonly GeminiThinkingLevel[] | 'unknown';
  defaultThinkingLevel?: GeminiThinkingLevel;
  performanceTier: ModelPerformanceTier;
  contextWindowTokens: number | null;
  maxOutputTokens: number | null;
  pricingVerified: boolean;
  freeTierEligible?: boolean | 'unknown';
  paidTierEligible?: boolean | 'unknown';
  verificationStatus?: TierVerificationStatus;
  tierSource?: string;
  tierVerifiedAt?: string;
}

export interface AssistantModelDescriptor extends AssistantModelCapabilityFields {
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

export interface VerifiedGeminiModelSpec extends AssistantModelCapabilityFields {
  id: string;
  label: string;
  description: string;
  reasoning: ModelReasoningTier;
  speed: ModelSpeedTier;
  tier: ModelAccessTier;
  freeTierEligible: boolean | 'unknown';
  paidTierEligible: boolean | 'unknown';
  verificationStatus: TierVerificationStatus;
  tierSource: string;
  tierVerifiedAt: string;
  inputCostPerMillionUsd: number | null;
  outputCostPerMillionUsd: number | null;
  /** Lower rank = lighter / preferred default when task requirements are satisfied. */
  efficiencyRank: number;
}

const VERIFIED_TIER_DATE = '2026-06-01';

/**
 * Verified Google Gemini model specifications.
 * Thinking-level support & defaults strictly match official Gemini Interactions API guidance:
 * - `gemini-3.5-flash-lite`: minimal (default), low, medium, high (NO xhigh)
 * - `gemini-helium`: minimal, low, medium, high (default), xhigh
 * - `gemini-4-hydrogen`: low, medium, high (default), xhigh (NO minimal — 400 error)
 * - `gemini-4-neon`: low, medium, high (default), xhigh (NO minimal — 400 error)
 * - `gemini-4-argon`: low, medium (default), high (NO minimal or xhigh — 400 error)
 * - `gemini-4-carbon`: low, medium (default), high (NO minimal or xhigh — 400 error)
 * - Gemini 3 preview models: minimal, low, medium, high (NO xhigh)
 *
 * Billing-tier eligibility notes:
 * - Paid-only models (`freeTierEligible: false`, `tier: 'paid'`): `gemini-4-carbon`,
 *   `gemini-4-neon`, `gemini-4-argon`, and `gemini-3.1-pro-preview`.
 * - Free + paid eligible models (`freeTierEligible: true`, `tier: 'free-and-paid'`):
 *   Flash / Flash-Lite / Helium / Hydrogen endpoints subject to Google API RPM/TPM/RPD limits.
 */
export const VERIFIED_GEMINI_MODELS: readonly VerifiedGeminiModelSpec[] = [
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    description: 'Ultra-fast lightweight model for concise explanations, summaries, and flashcards.',
    capabilitiesVerified: true,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    supportedThinkingLevels: ['minimal', 'low', 'medium', 'high'],
    defaultThinkingLevel: 'minimal',
    reasoning: 'standard',
    speed: 'ultra-fast',
    performanceTier: 'lightweight',
    contextWindowTokens: 1_048_576,
    maxOutputTokens: 65_536,
    tier: 'free-and-paid',
    freeTierEligible: true,
    paidTierEligible: true,
    verificationStatus: 'verified_docs',
    tierSource: 'Gemini Developer API docs (Flash-Lite free & paid rate-limit tiers)',
    tierVerifiedAt: VERIFIED_TIER_DATE,
    pricingVerified: false,
    inputCostPerMillionUsd: null,
    outputCostPerMillionUsd: null,
    efficiencyRank: 1,
  },
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    description: 'Balanced everyday study chat, tool workflows, drafting, and structured notes.',
    capabilitiesVerified: true,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    supportedThinkingLevels: ['minimal', 'low', 'medium', 'high', 'xhigh'],
    defaultThinkingLevel: 'high',
    reasoning: 'balanced',
    speed: 'fast',
    performanceTier: 'balanced',
    contextWindowTokens: 1_048_576,
    maxOutputTokens: 65_536,
    tier: 'free-and-paid',
    freeTierEligible: true,
    paidTierEligible: true,
    verificationStatus: 'verified_docs',
    tierSource: 'Gemini Developer API Flash-class model tier (free & paid quotas)',
    tierVerifiedAt: VERIFIED_TIER_DATE,
    pricingVerified: false,
    inputCostPerMillionUsd: null,
    outputCostPerMillionUsd: null,
    efficiencyRank: 2,
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    description: 'Strong multi-step reasoning for tougher revision questions, synthesis, and tool planning.',
    capabilitiesVerified: true,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    supportedThinkingLevels: ['low', 'medium', 'high', 'xhigh'],
    defaultThinkingLevel: 'high',
    reasoning: 'high',
    speed: 'fast',
    performanceTier: 'strong',
    contextWindowTokens: 1_048_576,
    maxOutputTokens: 65_536,
    tier: 'free-and-paid',
    freeTierEligible: true,
    paidTierEligible: true,
    verificationStatus: 'inferred',
    tierSource: 'Gemini 4 lightweight/flash-tier model; live runtime errors override if restricted on key',
    tierVerifiedAt: VERIFIED_TIER_DATE,
    pricingVerified: false,
    inputCostPerMillionUsd: null,
    outputCostPerMillionUsd: null,
    efficiencyRank: 4,
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    description: 'Advanced math, science, coding, and structured reasoning (Paid tier).',
    capabilitiesVerified: true,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    supportedThinkingLevels: ['low', 'medium', 'high', 'xhigh'],
    defaultThinkingLevel: 'high',
    reasoning: 'high',
    speed: 'balanced',
    performanceTier: 'strong',
    contextWindowTokens: 1_048_576,
    maxOutputTokens: 65_536,
    tier: 'paid',
    freeTierEligible: false,
    paidTierEligible: true,
    verificationStatus: 'verified_docs',
    tierSource: 'Paid-tier high-reasoning model; excluded automatically on Free project tier',
    tierVerifiedAt: VERIFIED_TIER_DATE,
    pricingVerified: false,
    inputCostPerMillionUsd: null,
    outputCostPerMillionUsd: null,
    efficiencyRank: 5,
  },
  {
    id: 'gemini-4-argon',
    label: 'Gemini 4 Argon',
    description: 'High-depth analytical synthesis across demanding multi-source topics (Paid tier).',
    capabilitiesVerified: true,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    supportedThinkingLevels: ['low', 'medium', 'high'],
    defaultThinkingLevel: 'medium',
    reasoning: 'deep',
    speed: 'deliberate',
    performanceTier: 'deep',
    contextWindowTokens: 1_048_576,
    maxOutputTokens: 65_536,
    tier: 'paid',
    freeTierEligible: false,
    paidTierEligible: true,
    verificationStatus: 'inferred',
    tierSource: 'Deep reasoning model tier; excluded on Free project tier to avoid quota limit=0 failures',
    tierVerifiedAt: VERIFIED_TIER_DATE,
    pricingVerified: false,
    inputCostPerMillionUsd: null,
    outputCostPerMillionUsd: null,
    efficiencyRank: 6,
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    description: 'Deepest reasoning for demanding derivations, proofs, and complex synthesis (Paid tier).',
    capabilitiesVerified: true,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    supportedThinkingLevels: ['low', 'medium', 'high'],
    defaultThinkingLevel: 'medium',
    reasoning: 'deep',
    speed: 'deliberate',
    performanceTier: 'deep',
    contextWindowTokens: 1_048_576,
    maxOutputTokens: 65_536,
    tier: 'paid',
    freeTierEligible: false,
    paidTierEligible: true,
    verificationStatus: 'verified_docs',
    tierSource: 'Paid-tier flagship reasoning model; unavailable on Google AI Studio Free tier',
    tierVerifiedAt: VERIFIED_TIER_DATE,
    pricingVerified: false,
    inputCostPerMillionUsd: null,
    outputCostPerMillionUsd: null,
    efficiencyRank: 7,
  },
  {
    id: 'gemini-3.1-flash-lite-preview',
    label: 'Gemini 3.1 Flash Lite Preview',
    description: 'Lightweight Gemini 3 preview model for quick responses.',
    capabilitiesVerified: true,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    supportedThinkingLevels: ['minimal', 'low', 'medium', 'high'],
    defaultThinkingLevel: 'minimal',
    reasoning: 'standard',
    speed: 'ultra-fast',
    performanceTier: 'lightweight',
    contextWindowTokens: 1_048_576,
    maxOutputTokens: 65_536,
    tier: 'free-and-paid',
    freeTierEligible: true,
    paidTierEligible: true,
    verificationStatus: 'verified_docs',
    tierSource: 'Gemini 3 Flash-Lite preview documentation (free & paid tiers where active)',
    tierVerifiedAt: VERIFIED_TIER_DATE,
    pricingVerified: false,
    inputCostPerMillionUsd: null,
    outputCostPerMillionUsd: null,
    efficiencyRank: 1.5,
  },
  {
    id: 'gemini-3-flash-preview',
    label: 'Gemini 3 Flash Preview',
    description: 'Fast Gemini 3 model for everyday study tasks.',
    capabilitiesVerified: true,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    supportedThinkingLevels: ['minimal', 'low', 'medium', 'high'],
    defaultThinkingLevel: 'high',
    reasoning: 'balanced',
    speed: 'fast',
    performanceTier: 'balanced',
    contextWindowTokens: 1_048_576,
    maxOutputTokens: 65_536,
    tier: 'free-and-paid',
    freeTierEligible: true,
    paidTierEligible: true,
    verificationStatus: 'verified_docs',
    tierSource: 'Gemini Developer API docs (Gemini 3 Flash free & paid rate-limit tiers)',
    tierVerifiedAt: VERIFIED_TIER_DATE,
    pricingVerified: false,
    inputCostPerMillionUsd: null,
    outputCostPerMillionUsd: null,
    efficiencyRank: 3,
  },
  {
    id: 'gemini-3.1-pro-preview',
    label: 'Gemini 3.1 Pro Preview',
    description: 'High-reasoning Gemini 3 Pro model for complex problems (Paid tier).',
    capabilitiesVerified: true,
    supportsToolCalling: true,
    supportsStructuredOutput: true,
    supportedThinkingLevels: ['minimal', 'low', 'medium', 'high'],
    defaultThinkingLevel: 'high',
    reasoning: 'high',
    speed: 'balanced',
    performanceTier: 'strong',
    contextWindowTokens: 1_048_576,
    maxOutputTokens: 65_536,
    tier: 'paid',
    freeTierEligible: false,
    paidTierEligible: true,
    verificationStatus: 'verified_docs',
    tierSource: 'Gemini Developer API docs (Gemini 3.1 Pro requires paid billing tier)',
    tierVerifiedAt: VERIFIED_TIER_DATE,
    pricingVerified: false,
    inputCostPerMillionUsd: null,
    outputCostPerMillionUsd: null,
    efficiencyRank: 5.5,
  },
] as const;

export const VERIFIED_GEMINI_MODEL_MAP = new Map<string, VerifiedGeminiModelSpec>(
  VERIFIED_GEMINI_MODELS.map((m) => [m.id, m])
);

/** Priority ordering when selecting defaults from verified models in the user's live catalogue. */
export const VERIFIED_GEMINI_MODEL_PRIORITY: readonly string[] = [
  'gemini-helium',
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
  'gemini-3-flash-preview',
  'gemini-3.1-flash-lite-preview',
  'gemini-4-neon',
  'gemini-4-argon',
  'gemini-4-carbon',
  'gemini-3.1-pro-preview',
];

export function getVerifiedModelSpec(modelId: string): VerifiedGeminiModelSpec | undefined {
  return VERIFIED_GEMINI_MODEL_MAP.get(modelId.trim());
}

const LIKELY_PAID_ONLY_MODEL_PATTERN =
  /(?:^|[-_.])(pro|carbon|neon|argon|ultra|deep|opus)(?:[-_.]|\d|$)/i;

/**
 * Determine whether a model is eligible for the user's configured project billing tier.
 * - On `'free'` tier: paid-only models (`freeTierEligible: false` or `tier: 'paid'`) are rejected.
 * - Unverified live models matching paid flagship naming patterns (`*-pro*`, `*-carbon*`, `*-neon*`)
 *   are conservatively treated as paid-only on `'free'` tier unless explicitly marked `freeTierEligible: true`.
 */
export function isModelEligibleForBillingTier(
  model: Pick<
    AssistantModelDescriptor,
    'id' | 'tier' | 'freeTierEligible' | 'paidTierEligible'
  >,
  projectTier: ProjectBillingTier = 'free'
): { eligible: boolean; reason?: string } {
  if (projectTier === 'paid') {
    if (model.paidTierEligible === false) {
      return { eligible: false, reason: 'This model is not enabled for paid API access.' };
    }
    return { eligible: true };
  }

  if (model.freeTierEligible === false || model.tier === 'paid') {
    return {
      eligible: false,
      reason: 'Requires a paid Gemini API project (unavailable on Free tier).',
    };
  }
  if (model.freeTierEligible === true || model.tier === 'free-and-paid') {
    return { eligible: true };
  }

  const verified = getVerifiedModelSpec(model.id);
  if (verified) {
    if (!verified.freeTierEligible || verified.tier === 'paid') {
      return {
        eligible: false,
        reason: 'Requires a paid Gemini API project (unavailable on Free tier).',
      };
    }
    return { eligible: true };
  }

  if (LIKELY_PAID_ONLY_MODEL_PATTERN.test(model.id)) {
    return {
      eligible: false,
      reason: 'Pro/flagship models typically require paid billing on Gemini API. Switch Project tier to Paid in AI Settings if billing is enabled.',
    };
  }
  return { eligible: true };
}

export function getSupportedThinkingLevelsForModel(
  modelOrId: Pick<AssistantModelCapabilityFields, 'supportedThinkingLevels'> | string | null | undefined
): readonly GeminiThinkingLevel[] {
  if (!modelOrId) return [];
  if (typeof modelOrId === 'string') {
    const spec = getVerifiedModelSpec(modelOrId);
    if (!spec || spec.supportedThinkingLevels === 'unknown') return [];
    return spec.supportedThinkingLevels;
  }
  return Array.isArray(modelOrId.supportedThinkingLevels) ? modelOrId.supportedThinkingLevels : [];
}

export function isThinkingLevelSupported(
  modelOrId: Pick<AssistantModelCapabilityFields, 'supportedThinkingLevels'> | string | null | undefined,
  level: GeminiThinkingLevel
): boolean {
  return getSupportedThinkingLevelsForModel(modelOrId).includes(level);
}

/**
 * Resolve a requested thinking level against verified model capabilities.
 * - Never sends an unsupported level (returns clamped valid alternative or `null` when unknown).
 */
export function resolveThinkingLevelForModel(
  modelOrId: Pick<AssistantModelCapabilityFields, 'supportedThinkingLevels' | 'defaultThinkingLevel'> | string | null | undefined,
  desiredLevel: GeminiThinkingLevel | 'auto' | null | undefined
): {
  level: GeminiThinkingLevel | null;
  wasClamped: boolean;
  unsupportedModel: boolean;
} {
  if (!desiredLevel || desiredLevel === 'auto') {
    return { level: null, wasClamped: false, unsupportedModel: false };
  }
  const supported = getSupportedThinkingLevelsForModel(modelOrId);
  if (supported.length === 0) {
    return { level: null, wasClamped: false, unsupportedModel: true };
  }
  if (supported.includes(desiredLevel)) {
    return { level: desiredLevel, wasClamped: false, unsupportedModel: false };
  }
  // Find nearest valid level without ever choosing an unsupported one.
  const desiredIdx = THINKING_LEVEL_ORDER.indexOf(desiredLevel);
  let best = supported[0];
  let bestDist = Math.abs(THINKING_LEVEL_ORDER.indexOf(best) - desiredIdx);
  for (const candidate of supported) {
    const dist = Math.abs(THINKING_LEVEL_ORDER.indexOf(candidate) - desiredIdx);
    // Prefer lower/conservative cost level on tie
    if (dist < bestDist) {
      best = candidate;
      bestDist = dist;
    }
  }
  return { level: best, wasClamped: true, unsupportedModel: false };
}

export function isValidThinkingLevelString(raw: unknown): raw is GeminiThinkingLevel {
  return (
    raw === 'minimal' ||
    raw === 'low' ||
    raw === 'medium' ||
    raw === 'high' ||
    raw === 'xhigh'
  );
}

export function formatThinkingLevelLabel(level: GeminiThinkingLevel | 'auto' | null | undefined): string {
  if (!level || level === 'auto') return 'Auto';
  if (level === 'xhigh') return 'Extra High';
  return level.charAt(0).toUpperCase() + level.slice(1);
}

export function buildUnknownModelDescriptor(
  id: string,
  displayName?: string,
  description?: string,
  catalogLimits?: { inputTokenLimit?: number; outputTokenLimit?: number }
): AssistantModelDescriptor {
  const cleanName = (displayName || '').trim();
  const label =
    cleanName ||
    id
      .split('-')
      .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
      .join(' ');
  const contextWindowTokens =
    typeof catalogLimits?.inputTokenLimit === 'number' && catalogLimits.inputTokenLimit > 0
      ? Math.round(catalogLimits.inputTokenLimit)
      : null;
  const maxOutputTokens =
    typeof catalogLimits?.outputTokenLimit === 'number' && catalogLimits.outputTokenLimit > 0
      ? Math.round(catalogLimits.outputTokenLimit)
      : null;

  const likelyPaid = LIKELY_PAID_ONLY_MODEL_PATTERN.test(id);
  return {
    id,
    label,
    description:
      (description || '').trim().slice(0, 140) ||
      'Gemini model reported by your API key. Exact thinking and tool capabilities are not pre-verified.',
    capabilitiesVerified: false,
    supportsToolCalling: 'unknown',
    supportsStructuredOutput: 'unknown',
    supportedThinkingLevels: 'unknown',
    performanceTier: 'unknown',
    reasoning: 'balanced',
    speed: 'fast',
    contextWindowTokens,
    maxOutputTokens,
    tier: likelyPaid ? 'paid' : 'unknown',
    freeTierEligible: likelyPaid ? false : 'unknown',
    paidTierEligible: true,
    verificationStatus: likelyPaid ? 'inferred' : 'unverified',
    tierSource: likelyPaid
      ? 'Inferred paid-tier restriction from model family naming; switch Project tier to Paid if enabled.'
      : 'Live API catalog entry (billing tier not pre-verified).',
    pricingVerified: false,
    available: true,
    inputCostPerMillionUsd: null,
    outputCostPerMillionUsd: null,
  };
}
