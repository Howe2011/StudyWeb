import { useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Cpu,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  AssistantModelOption,
  GeminiThinkingLevel,
  ServerAssistantUsageSnapshot,
} from '../../lib/assistantProviderClient';
import {
  EfficiencyPreset,
  formatThinkingLevelLabel,
  getSupportedThinkingLevelsForModel,
  type ProjectBillingTier,
  THINKING_LEVEL_ORDER,
} from '../../lib/assistant/modelCapabilities';
import {
  evaluateModelEligibility,
  formatCooldownRemaining,
  type KeyHealthState,
} from '../../lib/assistant/modelHealthStore';
import {
  AssistantArtifactMode,
} from '../../lib/assistantArtifactSchema';
import type { ModelExecutionStrategy } from '../../lib/assistantStore';
import {
  AssistantUsageLimits,
  AssistantUsageState,
  computeUsageProgress,
  getLocalTimezoneLabel,
  getRemainingAllowance,
  getUsageHistory,
  getUsageTotals,
} from '../../lib/assistantUsageStore';
import {
  ByokConfig,
  maskApiKey,
  saveByokConfig,
} from '../../lib/byokStore';

interface AssistantSettingsViewProps {
  byokConfig: ByokConfig | null;
  hasGeminiKey: boolean;
  hasOtherProviderKey: boolean;
  models: AssistantModelOption[];
  modelsLoading: boolean;
  modelsError?: string;
  modelsCheckedAt?: string | null;
  connectionTesting: boolean;
  connectionFeedback: { ok: boolean; message: string } | null;
  usage: AssistantUsageState;
  serverUsage: ServerAssistantUsageSnapshot | null;
  serverUsageError?: string;
  usageRefreshing: boolean;
  defaultModel: string;
  defaultArtifactMode: AssistantArtifactMode;
  preferredThinking: GeminiThinkingLevel | 'auto';
  efficiencyPreset: EfficiencyPreset;
  executionStrategy: ModelExecutionStrategy;
  projectTier: ProjectBillingTier;
  healthState: KeyHealthState | null;
  onTestConnection: (apiKey: string, preferredModel?: string) => Promise<void>;
  onRefreshModels: () => Promise<void>;
  onRefreshUsage: () => void;
  onUpdateLimits: (next: Partial<AssistantUsageLimits>) => void;
  onChangeDefaultModel: (modelId: string) => void;
  onChangeDefaultArtifactMode: (mode: AssistantArtifactMode) => void;
  onChangePreferredThinking: (level: GeminiThinkingLevel | 'auto') => void;
  onChangeEfficiencyPreset: (preset: EfficiencyPreset) => void;
  onChangeExecutionStrategy: (strategy: ModelExecutionStrategy) => void;
  onChangeProjectTier: (tier: ProjectBillingTier) => void;
  onClearHealthState?: () => void;
  onBackToChat: () => void;
}

function formatNumber(n: number): string {
  return new Intl.NumberFormat().format(Math.round(n));
}

function formatContextWindow(tokens: number | null): string {
  if (!tokens || tokens <= 0) return 'Context unknown';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M context`;
  return `${Math.round(tokens / 1000)}k context`;
}

function speedLabel(speed: AssistantModelOption['speed']): string {
  if (speed === 'ultra-fast') return 'Ultra-fast';
  if (speed === 'fast') return 'Fast';
  if (speed === 'balanced') return 'Balanced';
  return 'Deliberate';
}

function reasoningLabel(reasoning: AssistantModelOption['reasoning']): string {
  if (reasoning === 'deep') return 'Deep reasoning';
  if (reasoning === 'high') return 'High reasoning';
  if (reasoning === 'balanced') return 'Balanced';
  return 'Standard';
}

function ProgressRow({
  label,
  used,
  limit,
  remaining,
  badge,
}: {
  label: string;
  used: number;
  limit: number;
  remaining: number;
  badge: string;
}) {
  const pct = computeUsageProgress(used, limit);
  const tone = pct >= 90 ? 'var(--bad)' : pct >= 70 ? '#d97706' : 'var(--e3)';
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
        <div className="flex items-center gap-2">
          <span className="font-medium text-[var(--ink)]">{label}</span>
          <span className="rounded border border-[color-mix(in_srgb,var(--line)_72%,transparent)] bg-[var(--card)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--mute)]">
            {badge}
          </span>
        </div>
        <span className="font-mono text-[12px] text-[var(--mute)]">
          <strong className="text-[var(--ink)]">{formatNumber(used)}</strong> / {formatNumber(limit)}{' '}
          <span className="opacity-80">({formatNumber(remaining)} left)</span>
        </span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--line)_60%,var(--bg))]">
        <div
          className="h-full rounded-full transition-all duration-300"
          style={{ width: `${pct}%`, backgroundColor: tone }}
        />
      </div>
    </div>
  );
}

export function AssistantSettingsView({
  byokConfig,
  hasGeminiKey,
  hasOtherProviderKey,
  models,
  modelsLoading,
  modelsError,
  modelsCheckedAt,
  connectionTesting,
  connectionFeedback,
  usage,
  serverUsage,
  serverUsageError,
  usageRefreshing,
  defaultModel,
  defaultArtifactMode,
  preferredThinking,
  efficiencyPreset,
  executionStrategy,
  projectTier,
  healthState,
  onTestConnection,
  onRefreshModels,
  onRefreshUsage,
  onUpdateLimits,
  onChangeDefaultModel,
  onChangeDefaultArtifactMode,
  onChangePreferredThinking,
  onChangeEfficiencyPreset,
  onChangeExecutionStrategy,
  onChangeProjectTier,
  onClearHealthState,
  onBackToChat,
}: AssistantSettingsViewProps) {
  const [keyInput, setKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [replacingKey, setReplacingKey] = useState(false);
  const [keyFormError, setKeyFormError] = useState<string | null>(null);

  const [editingLimits, setEditingLimits] = useState(false);
  const [draftLimits, setDraftLimits] = useState<AssistantUsageLimits>(usage.limits);

  const totals = getUsageTotals(usage);
  const remaining = getRemainingAllowance(usage);
  const history = getUsageHistory(usage, 14);
  const localTz = getLocalTimezoneLabel();
  const availableModels = models.filter((m) => m.available);
  const modelEligibilities = new Map(
    availableModels.map((m) => [
      m.id,
      evaluateModelEligibility({ model: m, projectTier, healthState }),
    ])
  );
  const eligibleModels = availableModels.filter((m) => modelEligibilities.get(m.id)?.eligible);
  const hasActiveCooldowns = Boolean(
    healthState &&
      (Object.keys(healthState.models || {}).length > 0 ||
        (healthState.projectStatus && healthState.projectStatus !== 'healthy'))
  );
  const isAutoModel = !defaultModel || defaultModel === 'auto';
  const selectedModelDescriptor = !isAutoModel
    ? availableModels.find((m) => m.id === defaultModel) ?? null
    : null;
  const selectableThinkingLevels: readonly GeminiThinkingLevel[] = selectedModelDescriptor
    ? getSupportedThinkingLevelsForModel(selectedModelDescriptor)
    : THINKING_LEVEL_ORDER.filter((lvl) =>
        (eligibleModels.length > 0 ? eligibleModels : availableModels).some((m) =>
          getSupportedThinkingLevelsForModel(m).includes(lvl)
        )
      );

  const showKeyEditor = !hasGeminiKey || replacingKey;

  const handleSaveAndTestKey = async () => {
    setKeyFormError(null);
    const trimmed = keyInput.trim();
    if (trimmed.length < 10) {
      setKeyFormError('Enter a valid Google Gemini API key (at least 10 characters).');
      return;
    }
    saveByokConfig({
      provider: 'gemini',
      apiKey: trimmed,
      projectTier: byokConfig?.projectTier ?? projectTier,
      ...(defaultModel ? { model: defaultModel } : {}),
    });
    setKeyInput('');
    setShowKey(false);
    setReplacingKey(false);
    await onTestConnection(trimmed, defaultModel || undefined);
  };

  const handleRemoveKey = () => {
    saveByokConfig(null);
    setKeyInput('');
    setReplacingKey(false);
    setKeyFormError(null);
  };

  const handleSaveLimits = () => {
    onUpdateLimits(draftLimits);
    setEditingLimits(false);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--bg)]">
      {/* Header */}
      <header className="flex h-13 shrink-0 items-center justify-between gap-3 border-b border-[color-mix(in_srgb,var(--line)_75%,transparent)] bg-[var(--card)] px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onBackToChat}
            className="sd-btn gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to chat</span>
          </button>
          <h1 className="truncate text-[14px] font-semibold text-[var(--ink)]">
            AI Settings
          </h1>
        </div>
        <button
          type="button"
          onClick={() => {
            onRefreshUsage();
            if (hasGeminiKey) void onRefreshModels();
          }}
          disabled={usageRefreshing || modelsLoading}
          className="sd-btn gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px]"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${usageRefreshing || modelsLoading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>Refresh</span>
        </button>
      </header>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6">
        <div className="mx-auto flex w-full max-w-[780px] flex-col gap-6">
          {/* Section 1: Google Gemini API Connection */}
          <section className="space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[color-mix(in_srgb,var(--e3)_13%,var(--card))] text-[var(--e3)]">
                  <KeyRound className="h-4.5 w-4.5" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-[15px] font-semibold text-[var(--ink)]">
                    Google Gemini API connection
                  </h2>
                  <p className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--mute)]">
                    StudyWeb AI Workspace supports Google Gemini only and uses your own API key.
                    The website&apos;s API key is never used here.
                  </p>
                </div>
              </div>
              <span
                className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold"
                style={{
                  borderColor: hasGeminiKey
                    ? 'color-mix(in srgb, var(--ok) 45%, var(--line))'
                    : 'color-mix(in srgb, #d97706 45%, var(--line))',
                  color: hasGeminiKey ? 'var(--ok)' : '#d97706',
                  backgroundColor: hasGeminiKey
                    ? 'color-mix(in srgb, var(--ok) 8%, var(--bg))'
                    : 'color-mix(in srgb, #d97706 8%, var(--bg))',
                }}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: hasGeminiKey ? 'var(--ok)' : '#d97706' }}
                  aria-hidden="true"
                />
                {connectionTesting
                  ? 'Testing…'
                  : hasGeminiKey
                    ? 'Connected'
                    : 'Not connected'}
              </span>
            </div>

            {hasOtherProviderKey && !hasGeminiKey && (
              <div className="flex items-start gap-2 rounded-xl border border-[color-mix(in_srgb,#d97706_38%,var(--line))] bg-[color-mix(in_srgb,#d97706_7%,var(--bg))] px-3.5 py-2.5 text-[12.5px] text-[var(--mute)]">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#d97706]" aria-hidden="true" />
                <span>
                  Your account currently has a non-Gemini key saved in Profile &amp; Vault. The AI
                  Workspace supports Google Gemini API keys only. Saving a Gemini key here replaces
                  it for StudyWeb.
                </span>
              </div>
            )}

            {hasGeminiKey && !replacingKey && byokConfig && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--bg)] px-4 py-3">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium uppercase tracking-wide text-[var(--mute)]">
                    Saved Gemini key (this browser)
                  </div>
                  <div className="mt-0.5 font-mono text-[13.5px] font-medium text-[var(--ink)]">
                    {maskApiKey(byokConfig.apiKey)}
                  </div>
                  {byokConfig.verifiedModel && (
                    <div className="mt-0.5 text-[11.5px] text-[var(--mute)]">
                      Last verified model: <strong className="text-[var(--ink)]">{byokConfig.verifiedModel}</strong>
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void onTestConnection(byokConfig.apiKey, defaultModel || undefined)}
                    disabled={connectionTesting}
                    className="sd-btn gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium"
                  >
                    {connectionTesting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <ShieldCheck className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
                    )}
                    <span>Test connection</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setReplacingKey(true);
                      setKeyInput('');
                      setKeyFormError(null);
                    }}
                    className="sd-btn rounded-lg px-3 py-1.5 text-[12px] font-medium"
                  >
                    Replace key
                  </button>
                  <button
                    type="button"
                    onClick={handleRemoveKey}
                    className="sd-btn gap-1 rounded-lg px-3 py-1.5 text-[12px] font-medium text-[var(--bad)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Remove</span>
                  </button>
                </div>
              </div>
            )}

            {showKeyEditor && (
              <div className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-4">
                <label className="block space-y-1.5 text-[12.5px]">
                  <span className="font-medium text-[var(--ink)]">
                    {hasGeminiKey ? 'New Google Gemini API key' : 'Google Gemini API key'}
                  </span>
                  <div className="relative">
                    <input
                      type={showKey ? 'text' : 'password'}
                      value={keyInput}
                      onChange={(e) => {
                        setKeyInput(e.target.value);
                        setKeyFormError(null);
                      }}
                      placeholder="Paste your Gemini API key (AIza…)"
                      autoComplete="off"
                      spellCheck={false}
                      className="w-full rounded-xl border border-[var(--line)] bg-[var(--card)] py-2 pl-3 pr-10 font-mono text-[13px] text-[var(--ink)] placeholder:text-[var(--mute)] focus:border-[var(--e3)] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey((v) => !v)}
                      aria-label={showKey ? 'Hide API key' : 'Show API key'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer text-[var(--mute)] hover:text-[var(--ink)]"
                    >
                      {showKey ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </label>

                {keyFormError && (
                  <p className="text-[12px] text-[var(--bad)]">{keyFormError}</p>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleSaveAndTestKey()}
                    disabled={connectionTesting}
                    className="sd-btn sd-btn-pri gap-1.5 rounded-lg px-3.5 py-1.5 text-[12.5px] font-semibold"
                  >
                    {connectionTesting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>Save &amp; test key</span>
                  </button>
                  {hasGeminiKey && (
                    <button
                      type="button"
                      onClick={() => {
                        setReplacingKey(false);
                        setKeyInput('');
                        setKeyFormError(null);
                      }}
                      className="sd-btn rounded-lg px-3 py-1.5 text-[12px]"
                    >
                      Cancel
                    </button>
                  )}
                  <a
                    href="https://aistudio.google.com/apikey"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ml-auto inline-flex items-center gap-1 text-[12px] font-medium text-[var(--e3)] hover:underline"
                  >
                    <span>Get a Gemini API key</span>
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>
              </div>
            )}

            {connectionFeedback && (
              <div
                className="flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[12.5px]"
                style={{
                  borderColor: connectionFeedback.ok
                    ? 'color-mix(in srgb, var(--ok) 40%, var(--line))'
                    : 'color-mix(in srgb, var(--bad) 40%, var(--line))',
                  backgroundColor: connectionFeedback.ok
                    ? 'color-mix(in srgb, var(--ok) 7%, var(--bg))'
                    : 'color-mix(in srgb, var(--bad) 7%, var(--bg))',
                }}
              >
                {connectionFeedback.ok ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--ok)]" aria-hidden="true" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--bad)]" aria-hidden="true" />
                )}
                <span className="leading-relaxed text-[var(--ink)]">
                  {connectionFeedback.message}
                </span>
              </div>
            )}

            <div className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3.5 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[12.5px] font-medium text-[var(--ink)]">
                    Google Gemini project billing tier
                  </div>
                  <p className="text-[11.5px] text-[var(--mute)]">
                    Google&apos;s model list API returns models your project cannot run on the Free
                    tier. Keep this on Free unless Cloud Billing is enabled for your API key.
                  </p>
                </div>
                <select
                  aria-label="Project billing tier"
                  value={projectTier}
                  onChange={(e) => onChangeProjectTier(e.target.value as ProjectBillingTier)}
                  className="rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
                >
                  <option value="free">Free tier (default)</option>
                  <option value="paid">Paid tier (billing enabled)</option>
                </select>
              </div>
              {healthState?.projectStatus && healthState.projectStatus !== 'healthy' && (
                <div className="text-[11.5px] text-[#d97706]">
                  {healthState.projectReason || 'Key-level quota/billing issue recorded.'}
                  {healthState.projectCooldownUntil
                    ? ` (cooldown ${formatCooldownRemaining(healthState.projectCooldownUntil)})`
                    : ''}
                </div>
              )}
            </div>

            <div className="space-y-1 rounded-xl border border-[color-mix(in_srgb,var(--line)_68%,transparent)] bg-[var(--bg)] px-3.5 py-3 text-[11.5px] leading-relaxed text-[var(--mute)]">
              <div>
                <strong className="text-[var(--ink)]">How your key is protected:</strong> Stored
                locally in this browser only, sent ephemerally in the request body over HTTPS to
                the StudyWeb API proxy, and never stored on the server, in Firestore, in logs, or
                in source code.
              </div>
              <div>
                <strong className="text-[var(--ink)]">Eligibility notice:</strong> Use of the
                Google Gemini API is subject to Google&apos;s API terms and audience eligibility
                requirements.
              </div>
            </div>
          </section>

          {/* Section 2: Model Availability */}
          <section className="space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <Cpu className="h-4.5 w-4.5 text-[var(--e3)]" aria-hidden="true" />
                <div>
                  <h2 className="text-[15px] font-semibold text-[var(--ink)]">
                    Gemini model availability
                  </h2>
                  <p className="text-[12px] text-[var(--mute)]">
                    {modelsCheckedAt
                      ? `Last checked ${new Date(modelsCheckedAt).toLocaleTimeString()} · ${eligibleModels.length} eligible of ${availableModels.length} listed`
                      : hasGeminiKey
                        ? 'Click Check models to verify live availability for your key.'
                        : 'Connect your Gemini API key above to check which models your account can access.'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {hasActiveCooldowns && onClearHealthState && (
                  <button
                    type="button"
                    onClick={onClearHealthState}
                    className="sd-btn rounded-lg px-2.5 py-1.5 text-[12px]"
                  >
                    Reset quota cooldowns
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void onRefreshModels()}
                  disabled={!hasGeminiKey || modelsLoading}
                  className="sd-btn gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${modelsLoading ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>Check models</span>
                </button>
              </div>
            </div>

            {modelsError && (
              <div className="flex items-start gap-2 rounded-xl border border-[color-mix(in_srgb,var(--bad)_38%,var(--line))] bg-[color-mix(in_srgb,var(--bad)_7%,var(--bg))] px-3.5 py-2.5 text-[12px] text-[var(--ink)]">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--bad)]" aria-hidden="true" />
                <span>{modelsError}</span>
              </div>
            )}

            {availableModels.length === 0 ? (
              <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] px-4 py-4 text-[12.5px] leading-relaxed text-[var(--mute)]">
                {hasGeminiKey
                  ? modelsLoading
                    ? 'Loading models reported by your Google Gemini API key…'
                    : 'No compatible Gemini text models are currently listed for this key. Click Check models above to refresh from Google.'
                  : 'Connect your Google Gemini API key above to load the real models available to your account. No placeholder models are shown.'}
              </div>
            ) : (
              <div className="grid gap-2.5 sm:grid-cols-2">
                {availableModels.map((m) => {
                  const thinkingList = getSupportedThinkingLevelsForModel(m);
                  const elig = modelEligibilities.get(m.id);
                  const statusBadge =
                    elig && !elig.eligible
                      ? elig.healthStatus === 'billing_required'
                        ? 'Paid tier required'
                        : elig.healthStatus === 'quota_exhausted'
                          ? `Quota exhausted${elig.cooldownUntil ? ` · ${formatCooldownRemaining(elig.cooldownUntil)}` : ''}`
                          : elig.healthStatus === 'rate_limited'
                            ? `Rate limited${elig.cooldownUntil ? ` · ${formatCooldownRemaining(elig.cooldownUntil)}` : ''}`
                            : 'Unavailable'
                      : null;
                  return (
                    <div
                      key={m.id}
                      className={`flex flex-col justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3.5 ${
                        elig && !elig.eligible ? 'opacity-65' : ''
                      }`}
                    >
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[13px] font-semibold text-[var(--ink)]">
                            {m.label}
                          </span>
                          <span className="shrink-0 font-mono text-[10.5px] text-[var(--mute)]">
                            {m.id}
                          </span>
                        </div>
                        <p className="text-[11.5px] leading-relaxed text-[var(--mute)]">
                          {m.description}
                        </p>
                        {statusBadge && (
                          <div className="text-[11px] font-medium text-[#d97706]">
                            {statusBadge}
                            {elig?.reason ? ` — ${elig.reason}` : ''}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pt-1 text-[11px] text-[var(--mute)]">
                        <span className="inline-flex items-center gap-1">
                          <Zap className="h-3 w-3" aria-hidden="true" />
                          {speedLabel(m.speed)}
                        </span>
                        <span>· {reasoningLabel(m.reasoning)}</span>
                        <span>· {formatContextWindow(m.contextWindowTokens)}</span>
                        <span>
                          ·{' '}
                          {thinkingList.length > 0
                            ? `Thinking: ${formatThinkingLevelLabel(thinkingList[0])}–${formatThinkingLevelLabel(thinkingList[thinkingList.length - 1])}`
                            : 'Thinking: unverified'}
                        </span>
                        {!m.capabilitiesVerified && <span>· Unverified specs</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Section 3: Preferences */}
          <section className="space-y-4 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5">
            <div className="flex items-center gap-2.5">
              <SlidersHorizontal className="h-4.5 w-4.5 text-[var(--e3)]" aria-hidden="true" />
              <div>
                <h2 className="text-[15px] font-semibold text-[var(--ink)]">Preferences</h2>
                <p className="text-[12px] text-[var(--mute)]">
                  Auto mode selects the leanest verified, eligible Gemini model and thinking depth for each task without extra API calls.
                </p>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="space-y-1.5 text-[12.5px]">
                <span className="font-medium text-[var(--ink)]">Model</span>
                <select
                  value={isAutoModel ? '' : defaultModel}
                  onChange={(e) => onChangeDefaultModel(e.target.value)}
                  disabled={availableModels.length === 0}
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none disabled:opacity-55"
                >
                  {availableModels.length === 0 ? (
                    <option value="">Auto (recommended) — connect key to load models</option>
                  ) : (
                    <>
                      <option value="">Auto (recommended)</option>
                      {availableModels.map((m) => {
                        const elig = modelEligibilities.get(m.id);
                        const ineligibleSuffix =
                          elig && !elig.eligible
                            ? elig.healthStatus === 'billing_required'
                              ? ' — Paid tier required'
                              : elig.healthStatus === 'quota_exhausted'
                                ? ' — Quota exhausted'
                                : elig.healthStatus === 'rate_limited'
                                  ? ' — Rate limited'
                                  : ' — Unavailable'
                            : '';
                        return (
                          <option
                            key={m.id}
                            value={m.id}
                            disabled={Boolean(elig && !elig.eligible)}
                          >
                            {m.label} ({speedLabel(m.speed)}){ineligibleSuffix}
                          </option>
                        );
                      })}
                    </>
                  )}
                </select>
              </label>

              <label className="space-y-1.5 text-[12.5px]">
                <span className="font-medium text-[var(--ink)]">Thinking depth</span>
                <select
                  value={
                    preferredThinking !== 'auto' && !selectableThinkingLevels.includes(preferredThinking)
                      ? 'auto'
                      : preferredThinking
                  }
                  onChange={(e) =>
                    onChangePreferredThinking(e.target.value as GeminiThinkingLevel | 'auto')
                  }
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
                >
                  <option value="auto">Auto (recommended)</option>
                  {selectableThinkingLevels.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      {formatThinkingLevelLabel(lvl)}
                    </option>
                  ))}
                </select>
                {selectedModelDescriptor && !selectedModelDescriptor.capabilitiesVerified && (
                  <span className="block text-[11px] text-[var(--mute)]">
                    {selectedModelDescriptor.label} does not publish verified thinking levels, so thinking is omitted safely.
                  </span>
                )}
              </label>

              <label className="space-y-1.5 text-[12.5px]">
                <span className="font-medium text-[var(--ink)]">Efficiency preset</span>
                <select
                  value={efficiencyPreset}
                  onChange={(e) => onChangeEfficiencyPreset(e.target.value as EfficiencyPreset)}
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
                >
                  <option value="usage_optimised">Usage Optimised (recommended — saves API quota)</option>
                  <option value="balanced">Balanced</option>
                  <option value="quality_first">Quality First</option>
                </select>
              </label>

              <label className="space-y-1.5 text-[12.5px]">
                <span className="font-medium text-[var(--ink)]">Default output mode</span>
                <select
                  value={defaultArtifactMode}
                  onChange={(e) =>
                    onChangeDefaultArtifactMode(e.target.value as AssistantArtifactMode)
                  }
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
                >
                  <option value="auto">Auto (recommended)</option>
                  <option value="none">Chat</option>
                  <option value="note">Notes</option>
                  <option value="flashcards">Flashcards</option>
                  <option value="mcq">MCQs</option>
                </select>
              </label>

              <label className="space-y-1.5 text-[12.5px] sm:col-span-2">
                <span className="font-medium text-[var(--ink)]">Model execution strategy</span>
                <select
                  value={executionStrategy}
                  onChange={(e) =>
                    onChangeExecutionStrategy(e.target.value as ModelExecutionStrategy)
                  }
                  className="w-full rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--ink)] focus:border-[var(--e3)] focus:outline-none"
                >
                  <option value="adaptive">Adaptive multi-model (recommended)</option>
                  <option value="single_model">Single model</option>
                  <option value="quality_first">Quality-first multi-model</option>
                </select>
                <span className="block text-[11px] leading-relaxed text-[var(--mute)]">
                  Controls whether complex tasks can switch Gemini models across stages (retrieval, analysis, generation, QA). Separate from Efficiency preset, which sets thinking depth and token budgets. Simple requests always stay a single call.
                </span>
              </label>
            </div>
          </section>

          {/* Section 4: Usage Dashboard */}
          <section className="space-y-5 rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[15px] font-semibold text-[var(--ink)]">Usage dashboard</h2>
                <p className="mt-0.5 text-[12px] text-[var(--mute)]">
                  Distinguishes user tasks from underlying provider API calls and tracks provider-reported tokens. Local timezone: {localTz}.
                </p>
              </div>
              <a
                href="https://aistudio.google.com/usage"
                target="_blank"
                rel="noopener noreferrer"
                className="sd-btn gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px]"
              >
                <span>Google AI Studio usage</span>
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>

            {/* KPI Cards */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                <div className="text-[11px] font-medium text-[var(--mute)]">Tasks today / API calls</div>
                <div className="mt-1 text-[19px] font-bold tabular-nums text-[var(--ink)]">
                  {formatNumber(totals.today.logicalRequests ?? totals.today.attemptedRequests)}{' '}
                  <span className="text-[13px] font-normal text-[var(--mute)]">
                    / {formatNumber(totals.today.providerCalls ?? totals.today.attemptedRequests)}
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                  {formatNumber(totals.today.successfulRequests)} ok · {formatNumber(totals.today.failedRequests)} failed · {formatNumber(totals.today.abortedRequests)} stopped
                </div>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                <div className="text-[11px] font-medium text-[var(--mute)]">Tasks this month / API calls</div>
                <div className="mt-1 text-[19px] font-bold tabular-nums text-[var(--ink)]">
                  {formatNumber(totals.month.logicalRequests ?? totals.month.attemptedRequests)}{' '}
                  <span className="text-[13px] font-normal text-[var(--mute)]">
                    / {formatNumber(totals.month.providerCalls ?? totals.month.attemptedRequests)}
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                  StudyWeb local count ({totals.monthKey})
                </div>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                <div className="text-[11px] font-medium text-[var(--mute)]">Avg tokens / task</div>
                <div className="mt-1 text-[19px] font-bold tabular-nums text-[var(--ink)]">
                  {totals.month.successfulRequests > 0
                    ? formatNumber(totals.month.totalTokens / totals.month.successfulRequests)
                    : '—'}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                  {totals.month.latencySamples && totals.month.latencySamples > 0 && totals.month.totalLatencyMs
                    ? `Avg ${(totals.month.totalLatencyMs / totals.month.latencySamples / 1000).toFixed(1)}s`
                    : 'From provider-reported totals'}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                <div className="text-[11px] font-medium text-[var(--mute)]">Input tokens (month)</div>
                <div className="mt-1 text-[19px] font-bold tabular-nums text-[var(--ink)]">
                  {formatNumber(totals.month.inputTokens)}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                  Provider-reported
                </div>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                <div className="text-[11px] font-medium text-[var(--mute)]">Output + thought tokens</div>
                <div className="mt-1 text-[19px] font-bold tabular-nums text-[var(--ink)]">
                  {formatNumber(totals.month.outputTokens)}
                  {totals.month.thoughtTokens && totals.month.thoughtTokens > 0 ? (
                    <span className="ml-1.5 text-[12px] font-normal text-[var(--mute)]">
                      (+{formatNumber(totals.month.thoughtTokens)} thought)
                    </span>
                  ) : null}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                  Provider-reported
                </div>
              </div>
              <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
                <div className="text-[11px] font-medium text-[var(--mute)]">Total tokens (month)</div>
                <div className="mt-1 text-[19px] font-bold tabular-nums text-[var(--ink)]">
                  {formatNumber(totals.month.totalTokens)}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                  {formatNumber(remaining.monthlyTokensRemaining)} left · Cost:{' '}
                  {totals.month.estimatedCostUsd !== null
                    ? `$${totals.month.estimatedCostUsd.toFixed(4)}`
                    : 'Not verified'}
                </div>
              </div>
            </div>

            {(totals.month.contextTokensEstimate || totals.month.historyTokensEstimate) ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3.5 py-2.5 text-[12px]">
                  <span className="text-[var(--mute)]">Est. context sent (month): </span>
                  <strong className="font-mono text-[var(--ink)]">
                    ~{formatNumber(totals.month.contextTokensEstimate || 0)}
                  </strong>
                  <span className="ml-1.5 text-[11px] text-[var(--mute)]">(local estimate)</span>
                </div>
                <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3.5 py-2.5 text-[12px]">
                  <span className="text-[var(--mute)]">Est. history sent (month): </span>
                  <strong className="font-mono text-[var(--ink)]">
                    ~{formatNumber(totals.month.historyTokensEstimate || 0)}
                  </strong>
                  <span className="ml-1.5 text-[11px] text-[var(--mute)]">(local estimate)</span>
                </div>
              </div>
            ) : null}

            {(totals.month.modelSwitches ||
              totals.month.verificationCalls ||
              totals.month.failedPhases ||
              totals.month.abortedPhases) ? (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3.5 py-2.5 text-[12px] text-[var(--mute)]">
                <span>
                  Model switches:{' '}
                  <strong className="font-mono text-[var(--ink)]">
                    {formatNumber(totals.month.modelSwitches || 0)}
                  </strong>
                </span>
                <span>
                  QA verification calls:{' '}
                  <strong className="font-mono text-[var(--ink)]">
                    {formatNumber(totals.month.verificationCalls || 0)}
                  </strong>
                </span>
                {(totals.month.failedPhases || 0) > 0 && (
                  <span>
                    Failed stages:{' '}
                    <strong className="font-mono text-[#d97706]">
                      {formatNumber(totals.month.failedPhases || 0)}
                    </strong>
                  </span>
                )}
                {(totals.month.abortedPhases || 0) > 0 && (
                  <span>
                    Stopped stages:{' '}
                    <strong className="font-mono text-[var(--ink)]">
                      {formatNumber(totals.month.abortedPhases || 0)}
                    </strong>
                  </span>
                )}
              </div>
            ) : null}

            {usage.byModel && Object.keys(usage.byModel).length > 0 && (
              <div className="space-y-2">
                <h3 className="text-[13px] font-semibold text-[var(--ink)]">By model (local)</h3>
                <div className="overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--bg)]">
                  <table className="w-full min-w-[460px] text-left text-[12px]">
                    <thead className="border-b border-[var(--line)] text-[11px] uppercase tracking-wide text-[var(--mute)]">
                      <tr>
                        <th className="px-3 py-2 font-medium">Model</th>
                        <th className="px-3 py-2 text-right font-medium">Tasks / Calls</th>
                        <th className="px-3 py-2 text-right font-medium">Input</th>
                        <th className="px-3 py-2 text-right font-medium">Output</th>
                        <th className="px-3 py-2 text-right font-medium">Thought</th>
                        <th className="px-3 py-2 text-right font-medium">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[color-mix(in_srgb,var(--line)_55%,transparent)] tabular-nums">
                      {Object.entries(usage.byModel)
                        .sort((a, b) => b[1].totalTokens - a[1].totalTokens)
                        .map(([modelId, m]) => (
                          <tr key={modelId}>
                            <td className="px-3 py-2 font-mono text-[var(--ink)]">{modelId}</td>
                            <td className="px-3 py-2 text-right text-[var(--mute)]">
                              {formatNumber(m.requests)} / {formatNumber(m.providerCalls ?? m.requests)}
                            </td>
                            <td className="px-3 py-2 text-right text-[var(--mute)]">
                              {formatNumber(m.inputTokens)}
                            </td>
                            <td className="px-3 py-2 text-right text-[var(--mute)]">
                              {formatNumber(m.outputTokens)}
                            </td>
                            <td className="px-3 py-2 text-right text-[var(--mute)]">
                              {m.thoughtTokens ? formatNumber(m.thoughtTokens) : '—'}
                            </td>
                            <td className="px-3 py-2 text-right font-medium text-[var(--ink)]">
                              {formatNumber(m.totalTokens)}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Application-level Allowances */}
            <div className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-[13.5px] font-semibold text-[var(--ink)]">
                    Local allowance &amp; limits
                  </h3>
                  <p className="text-[11.5px] text-[var(--mute)]">
                    Stored in this browser ({totals.todayKey} / {totals.monthKey}). Separate from
                    Google&apos;s billing quota.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDraftLimits(usage.limits);
                    setEditingLimits((v) => !v);
                  }}
                  className="sd-btn rounded-lg px-2.5 py-1 text-[12px]"
                >
                  {editingLimits ? 'Cancel' : 'Edit limits'}
                </button>
              </div>

              {editingLimits ? (
                <div className="grid gap-3 pt-1 sm:grid-cols-3">
                  <label className="space-y-1 text-[12px]">
                    <span className="font-medium text-[var(--mute)]">Daily requests</span>
                    <input
                      type="number"
                      min={1}
                      value={draftLimits.dailyRequestsLimit}
                      onChange={(e) =>
                        setDraftLimits((d) => ({
                          ...d,
                          dailyRequestsLimit: Math.max(1, Number(e.target.value) || 1),
                        }))
                      }
                      className="w-full rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 text-[13px] text-[var(--ink)]"
                    />
                  </label>
                  <label className="space-y-1 text-[12px]">
                    <span className="font-medium text-[var(--mute)]">Daily tokens</span>
                    <input
                      type="number"
                      min={1000}
                      step={1000}
                      value={draftLimits.dailyTokensLimit}
                      onChange={(e) =>
                        setDraftLimits((d) => ({
                          ...d,
                          dailyTokensLimit: Math.max(1000, Number(e.target.value) || 1000),
                        }))
                      }
                      className="w-full rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 text-[13px] text-[var(--ink)]"
                    />
                  </label>
                  <label className="space-y-1 text-[12px]">
                    <span className="font-medium text-[var(--mute)]">Monthly tokens</span>
                    <input
                      type="number"
                      min={5000}
                      step={5000}
                      value={draftLimits.monthlyTokensLimit}
                      onChange={(e) =>
                        setDraftLimits((d) => ({
                          ...d,
                          monthlyTokensLimit: Math.max(5000, Number(e.target.value) || 5000),
                        }))
                      }
                      className="w-full rounded-lg border border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5 text-[13px] text-[var(--ink)]"
                    />
                  </label>
                  <div className="sm:col-span-3">
                    <button
                      type="button"
                      onClick={handleSaveLimits}
                      className="sd-btn sd-btn-pri rounded-lg px-3.5 py-1.5 text-[12px] font-semibold"
                    >
                      Save limits
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3 pt-1">
                  <ProgressRow
                    label="Daily requests"
                    used={totals.today.attemptedRequests}
                    limit={usage.limits.dailyRequestsLimit}
                    remaining={remaining.dailyRequestsRemaining}
                    badge="StudyWeb local"
                  />
                  <ProgressRow
                    label="Daily tokens"
                    used={totals.today.totalTokens}
                    limit={usage.limits.dailyTokensLimit}
                    remaining={remaining.dailyTokensRemaining}
                    badge="StudyWeb local"
                  />
                  <ProgressRow
                    label="Monthly tokens"
                    used={totals.month.totalTokens}
                    limit={usage.limits.monthlyTokensLimit}
                    remaining={remaining.monthlyTokensRemaining}
                    badge="StudyWeb local"
                  />
                </div>
              )}
            </div>

            {/* Server-enforced budget */}
            <div className="space-y-2.5 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-4">
              <h3 className="text-[13.5px] font-semibold text-[var(--ink)]">
                Server-enforced budget (UTC)
              </h3>
              {serverUsage ? (
                <div className="space-y-3">
                  <ProgressRow
                    label="Daily server requests"
                    used={serverUsage.today.attemptedRequests}
                    limit={serverUsage.limits.dailyRequestsLimit}
                    remaining={Math.max(
                      0,
                      serverUsage.limits.dailyRequestsLimit - serverUsage.today.attemptedRequests
                    )}
                    badge="Server"
                  />
                  <ProgressRow
                    label="Monthly server tokens"
                    used={serverUsage.month.totalTokens}
                    limit={serverUsage.limits.monthlyTokensLimit}
                    remaining={Math.max(
                      0,
                      serverUsage.limits.monthlyTokensLimit - serverUsage.month.totalTokens
                    )}
                    badge="Server"
                  />
                  <p className="text-[11px] leading-relaxed text-[var(--mute)]">
                    {serverUsage.persistenceNote}
                  </p>
                </div>
              ) : (
                <p className="text-[12px] text-[var(--mute)]">
                  {serverUsageError || 'Sign in to view server-enforced AI usage.'}
                </p>
              )}
            </div>

            {/* Provider-reported quota */}
            <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-4">
              <h3 className="text-[13px] font-semibold text-[var(--ink)]">
                Actual provider-reported quota
              </h3>
              <p className="mt-1 text-[12px] leading-relaxed text-[var(--mute)]">
                Google Gemini does not expose remaining billing quota inside standard generation
                responses. Check Google AI Studio Usage above for authoritative account limits and
                billing.
              </p>
            </div>

            {/* Daily usage history */}
            <div className="space-y-2.5">
              <h3 className="text-[13.5px] font-semibold text-[var(--ink)]">
                Usage history (last 14 active days, local)
              </h3>
              {history.length === 0 ? (
                <p className="rounded-xl border border-[var(--line)] bg-[var(--bg)] px-4 py-3 text-[12.5px] text-[var(--mute)]">
                  No requests recorded on this device yet.
                </p>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--bg)]">
                  <table className="w-full min-w-[460px] text-left text-[12px]">
                    <thead className="border-b border-[var(--line)] text-[11px] uppercase tracking-wide text-[var(--mute)]">
                      <tr>
                        <th className="px-3 py-2 font-medium">Date</th>
                        <th className="px-3 py-2 font-medium text-right">Requests</th>
                        <th className="px-3 py-2 font-medium text-right">Succeeded</th>
                        <th className="px-3 py-2 font-medium text-right">Input</th>
                        <th className="px-3 py-2 font-medium text-right">Output</th>
                        <th className="px-3 py-2 font-medium text-right">Total</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[color-mix(in_srgb,var(--line)_55%,transparent)]">
                      {history.map((row) => (
                        <tr key={row.date} className="tabular-nums">
                          <td className="px-3 py-2 font-mono text-[var(--ink)]">{row.date}</td>
                          <td className="px-3 py-2 text-right text-[var(--ink)]">
                            {formatNumber(row.attemptedRequests)}
                          </td>
                          <td className="px-3 py-2 text-right text-[var(--mute)]">
                            {formatNumber(row.successfulRequests)}
                          </td>
                          <td className="px-3 py-2 text-right text-[var(--mute)]">
                            {formatNumber(row.inputTokens)}
                          </td>
                          <td className="px-3 py-2 text-right text-[var(--mute)]">
                            {formatNumber(row.outputTokens)}
                          </td>
                          <td className="px-3 py-2 text-right font-medium text-[var(--ink)]">
                            {formatNumber(row.totalTokens)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
