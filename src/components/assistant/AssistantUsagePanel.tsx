import { useState } from 'react';
import {
  Activity,
  AlertCircle,
  ExternalLink,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  AssistantServerStatus,
  ServerAssistantUsageSnapshot,
} from '../../lib/assistantProviderClient';
import {
  AssistantUsageLimits,
  AssistantUsageState,
  computeUsageProgress,
  getLocalTimezoneLabel,
  getUsageTotals,
} from '../../lib/assistantUsageStore';

interface AssistantUsagePanelProps {
  serverStatus: AssistantServerStatus;
  usage: AssistantUsageState;
  serverUsage?: ServerAssistantUsageSnapshot | null;
  serverUsageError?: string;
  userApiConnected?: boolean;
  userApiProvider?: string;
  userApiModel?: string;
  refreshing: boolean;
  onRefreshStatus: () => void;
  onUpdateLimits: (next: Partial<AssistantUsageLimits>) => void;
  onClose: () => void;
}

function formatNumber(n: number): string {
  return new Intl.NumberFormat().format(Math.round(n));
}

function ProgressRow({
  label,
  used,
  limit,
  unit,
  badge,
}: {
  label: string;
  used: number;
  limit: number;
  unit?: string;
  badge: string;
}) {
  const pct = computeUsageProgress(used, limit);
  const tone = pct >= 90 ? 'var(--bad)' : pct >= 70 ? '#d97706' : 'var(--e3)';
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
        <div className="flex items-center gap-2">
          <span className="font-medium text-[var(--ink)]">{label}</span>
          <span className="rounded bg-[var(--card)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--mute)] border border-[color-mix(in_srgb,var(--line)_72%,transparent)]">
            {badge}
          </span>
        </div>
        <span className="font-mono text-[12px] text-[var(--mute)]">
          <strong className="text-[var(--ink)]">{formatNumber(used)}</strong> / {formatNumber(limit)}
          {unit ? ` ${unit}` : ''} ({pct}%)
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

export function AssistantUsagePanel({
  serverStatus,
  usage,
  serverUsage = null,
  serverUsageError,
  userApiConnected = false,
  userApiProvider,
  userApiModel,
  refreshing,
  onRefreshStatus,
  onUpdateLimits,
  onClose,
}: AssistantUsagePanelProps) {
  const [editingLimits, setEditingLimits] = useState(false);
  const [draftLimits, setDraftLimits] = useState<AssistantUsageLimits>(usage.limits);

  const totals = getUsageTotals(usage);
  const localTz = getLocalTimezoneLabel();
  const activeProvider =
    serverStatus.providers.find((p) => p.id === serverStatus.activeProviderId) ?? null;

  const saveLimits = () => {
    onUpdateLimits(draftLimits);
    setEditingLimits(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="assistant-usage-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-[780px] flex-col overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)] text-[var(--ink)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Activity className="h-4.5 w-4.5 text-[var(--e3)]" aria-hidden="true" />
            <div>
              <h2 id="assistant-usage-title" className="text-[15px] font-bold leading-tight">
                AI Usage, Limits &amp; Providers
              </h2>
              <p className="text-[11.5px] text-[var(--mute)]">
                API-provider architecture · server-side credentials only
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRefreshStatus}
              disabled={refreshing}
              className="sd-btn gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close usage dashboard"
              className="sd-btn h-8 w-8 rounded-lg p-0"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
          {/* Account API Status Banner */}
          {!userApiConnected ? (
            <div className="rounded-xl border border-[color-mix(in_srgb,#d97706_42%,var(--line))] bg-[color-mix(in_srgb,#d97706_8%,var(--bg))] p-3.5 text-[12.5px]">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#d97706]" aria-hidden="true" />
                <div className="space-y-1">
                  <div className="font-semibold text-[var(--ink)]">
                    AI Assistant unavailable — no API connected to your account
                  </div>
                  <p className="leading-relaxed text-[var(--mute)]">
                    Connect your own API key in <strong>Profile &amp; Vault</strong> to enable
                    chat and structured generation. The website&apos;s API key is never used here.
                  </p>
                </div>
              </div>
            </div>
          ) : null}

          {/* Summary KPI Grid */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
              <div className="text-[11px] font-medium text-[var(--mute)]">Account API</div>
              <div className="mt-1 truncate text-[14px] font-bold text-[var(--ink)]">
                {userApiConnected ? userApiProvider || 'Connected' : 'Unavailable'}
              </div>
              <div className="mt-0.5 truncate text-[11px] text-[var(--mute)]">
                {userApiConnected ? userApiModel || 'Default model' : 'No key in Profile & Vault'}
              </div>
            </div>
            <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
              <div className="text-[11px] font-medium text-[var(--mute)]">Attempted today (local)</div>
              <div className="mt-1 text-[18px] font-bold tabular-nums text-[var(--ink)]">
                {formatNumber(totals.today.attemptedRequests)}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                {formatNumber(totals.today.successfulRequests)} ok · {formatNumber(totals.today.failedRequests)} failed · {formatNumber(totals.today.abortedRequests)} stopped
              </div>
            </div>
            <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
              <div className="text-[11px] font-medium text-[var(--mute)]">Total tokens (month, local)</div>
              <div className="mt-1 text-[18px] font-bold tabular-nums text-[var(--ink)]">
                {formatNumber(totals.month.totalTokens)}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                {formatNumber(totals.month.inputTokens)} in · {formatNumber(totals.month.outputTokens)} out
              </div>
            </div>
            <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3">
              <div className="text-[11px] font-medium text-[var(--mute)]">Estimated cost (month)</div>
              <div className="mt-1 text-[18px] font-bold tabular-nums text-[var(--ink)]">
                {totals.month.estimatedCostUsd !== null
                  ? `$${totals.month.estimatedCostUsd.toFixed(4)}`
                  : 'N/A'}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--mute)]">
                {totals.month.estimatedCostUsd !== null
                  ? 'Estimate from unit pricing'
                  : 'No active model pricing'}
              </div>
            </div>
          </div>

          {/* Server-Enforced Usage Budgets */}
          <div className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-4">
            <div>
              <h3 className="text-[13.5px] font-semibold">Server-enforced usage budgets</h3>
              <p className="text-[11.5px] text-[var(--mute)]">
                Enforced server-side per authenticated account · UTC reset
                {serverUsage ? ` (${serverUsage.dailyKey} / ${serverUsage.monthlyKey})` : ''}.
              </p>
            </div>
            {serverUsage ? (
              <div className="space-y-3 pt-1">
                <ProgressRow
                  label="Daily server requests"
                  used={serverUsage.today.attemptedRequests}
                  limit={serverUsage.limits.dailyRequestsLimit}
                  badge="Enforced server-side"
                />
                <ProgressRow
                  label="Daily server tokens"
                  used={serverUsage.today.totalTokens}
                  limit={serverUsage.limits.dailyTokensLimit}
                  badge="Enforced server-side"
                />
                <ProgressRow
                  label="Monthly server tokens"
                  used={serverUsage.month.totalTokens}
                  limit={serverUsage.limits.monthlyTokensLimit}
                  badge="Enforced server-side"
                />
                <div className="grid grid-cols-2 gap-2 pt-1 text-[11.5px] text-[var(--mute)] sm:grid-cols-4">
                  <span>Succeeded: <strong className="text-[var(--ink)]">{formatNumber(serverUsage.today.successfulRequests)}</strong></span>
                  <span>Failed: <strong className="text-[var(--ink)]">{formatNumber(serverUsage.today.failedRequests)}</strong></span>
                  <span>Stopped: <strong className="text-[var(--ink)]">{formatNumber(serverUsage.today.abortedRequests)}</strong></span>
                  <span>Input / Output: <strong className="text-[var(--ink)]">{formatNumber(serverUsage.today.inputTokens)} / {formatNumber(serverUsage.today.outputTokens)}</strong></span>
                </div>
                <p className="text-[11px] text-[var(--mute)]">{serverUsage.persistenceNote}</p>
              </div>
            ) : (
              <p className="text-[12px] text-[var(--mute)]">
                {serverUsageError || 'Sign in to inspect server-enforced AI usage limits.'}
              </p>
            )}
          </div>

          {/* Local / Device-Specific Statistics & Preferences */}
          <div className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-[13.5px] font-semibold">Local / device-specific statistics</h3>
                <p className="text-[11.5px] text-[var(--mute)]">
                  Stored only in this browser using local timezone ({localTz}: {totals.todayKey} / {totals.monthKey}). Separate from server budgets and provider billing.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDraftLimits(usage.limits);
                  setEditingLimits((v) => !v);
                }}
                className="sd-btn gap-1.5 rounded-lg px-2.5 py-1 text-[12px]"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{editingLimits ? 'Cancel' : 'Edit limits'}</span>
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
                    onClick={saveLimits}
                    className="sd-btn sd-btn-pri rounded-lg px-3.5 py-1.5 text-[12px] font-semibold"
                  >
                    Save limits
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3 pt-1">
                <div className="grid grid-cols-2 gap-2 rounded-lg border border-[color-mix(in_srgb,var(--line)_65%,transparent)] bg-[var(--card)] px-3 py-2 text-[11.5px] text-[var(--mute)] sm:grid-cols-3">
                  <span>Attempted: <strong className="text-[var(--ink)]">{formatNumber(totals.today.attemptedRequests)}</strong></span>
                  <span>Succeeded: <strong className="text-[var(--ink)]">{formatNumber(totals.today.successfulRequests)}</strong></span>
                  <span>Failed: <strong className="text-[var(--ink)]">{formatNumber(totals.today.failedRequests)}</strong></span>
                  <span>Stopped: <strong className="text-[var(--ink)]">{formatNumber(totals.today.abortedRequests)}</strong></span>
                  <span>Input tokens: <strong className="text-[var(--ink)]">{formatNumber(totals.today.inputTokens)}</strong></span>
                  <span>Output tokens: <strong className="text-[var(--ink)]">{formatNumber(totals.today.outputTokens)}</strong></span>
                </div>
                <ProgressRow
                  label="Daily requests"
                  used={totals.today.attemptedRequests}
                  limit={usage.limits.dailyRequestsLimit}
                  badge="Local / device only"
                />
                <ProgressRow
                  label="Daily tokens"
                  used={totals.today.totalTokens}
                  limit={usage.limits.dailyTokensLimit}
                  badge="Local / device only"
                />
                <ProgressRow
                  label="Monthly tokens"
                  used={totals.month.totalTokens}
                  limit={usage.limits.monthlyTokensLimit}
                  badge="Local / device only"
                />
              </div>
            )}
          </div>

          {/* Provider-Reported Quota & Rate Limits */}
          <div className="rounded-xl border border-[var(--line)] bg-[var(--bg)] p-4">
            <h3 className="text-[13.5px] font-semibold">Provider-reported quota &amp; rate limits</h3>
            {usage.providerReportedQuota ? (
              <div className="mt-2 grid gap-2 text-[12.5px] sm:grid-cols-3">
                <div>
                  <span className="text-[var(--mute)]">Requests remaining: </span>
                  <strong>{usage.providerReportedQuota.requestsRemaining ?? 'Not exposed'}</strong>
                </div>
                <div>
                  <span className="text-[var(--mute)]">Tokens remaining: </span>
                  <strong>{usage.providerReportedQuota.tokensRemaining ?? 'Not exposed'}</strong>
                </div>
                <div>
                  <span className="text-[var(--mute)]">Reset: </span>
                  <strong>{usage.providerReportedQuota.resetAt ?? 'Not exposed'}</strong>
                </div>
              </div>
            ) : (
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--mute)]">
                Not exposed by any active provider right now. StudyWeb never invents remaining
                account allowances — check the external provider dashboard below for official
                billing quotas.
              </p>
            )}
          </div>

          {/* Modular Provider Adapters */}
          <div className="space-y-2.5">
            <h3 className="text-[13.5px] font-semibold">Provider adapters</h3>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {serverStatus.providers.map((p) => {
                const implBadge =
                  p.implementationState === 'implemented'
                    ? { label: 'Implemented', color: 'var(--ok)' }
                    : p.implementationState === 'compliance_disabled'
                      ? { label: 'Compliance disabled', color: '#d97706' }
                      : { label: 'Placeholder only', color: 'var(--mute)' };
                return (
                  <div
                    key={p.id}
                    className="flex flex-col justify-between gap-2 rounded-xl border border-[var(--line)] bg-[var(--bg)] p-3.5"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-semibold text-[var(--ink)]">
                          {p.displayName}
                        </span>
                        <span
                          className="text-[11px] font-semibold"
                          style={{ color: implBadge.color }}
                        >
                          {implBadge.label}
                        </span>
                      </div>
                      <p className="text-[11.5px] leading-relaxed text-[var(--mute)]">
                        {p.statusMessage}
                      </p>
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-1 text-[11px] text-[var(--mute)]">
                      <span>Quota source: {p.quotaExposure === 'none' ? 'External only' : 'Response headers'}</span>
                      {p.externalDashboardUrl && (
                        <a
                          href={p.externalDashboardUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-[var(--e3)] hover:underline"
                        >
                          <span>Usage dashboard</span>
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {usage.lastError && (
            <div className="flex items-start gap-2 rounded-xl border border-[color-mix(in_srgb,var(--bad)_35%,var(--line))] bg-[color-mix(in_srgb,var(--bad)_7%,var(--bg))] p-3 text-[12px]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--bad)]" aria-hidden="true" />
              <div>
                <div className="font-semibold text-[var(--ink)]">
                  Last error ({usage.lastError.code})
                </div>
                <div className="text-[var(--mute)]">{usage.lastError.message}</div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
