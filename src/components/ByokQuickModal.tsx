import { FormEvent, useEffect, useState } from 'react';
import { Check, Eye, EyeOff, KeyRound, Loader2, Sparkles, Trash2, X } from 'lucide-react';
import { buildApiHeaders } from '../lib/apiAuthHeaders';
import {
  ByokProvider,
  DEFAULT_GEMINI_FORMAT_MODEL,
  DEFAULT_GROK_MODEL,
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_OPENAI_MODEL,
  maskApiKey,
  saveByokConfig,
  useByokConfig,
} from '../lib/byokStore';

interface ByokQuickModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  reason?: string;
  onSaved?: () => void;
}

export function ByokQuickModal({
  open,
  onClose,
  title = 'Import Personal API Key',
  subtitle = 'AI features (note formatting and AI answer grading) use your own API key so the website API is never burned.',
  reason,
  onSaved,
}: ByokQuickModalProps) {
  const savedByok = useByokConfig();
  const [provider, setProvider] = useState<ByokProvider>(() => savedByok?.provider || 'gemini');
  const [apiKey, setApiKey] = useState(() => savedByok?.apiKey || '');
  const [baseUrl, setBaseUrl] = useState(() => savedByok?.baseUrl || '');
  const [model, setModel] = useState(() => savedByok?.model || '');
  const [showKey, setShowKey] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setProvider(savedByok?.provider || 'gemini');
    setApiKey(savedByok?.apiKey || '');
    setBaseUrl(savedByok?.baseUrl || '');
    setModel(savedByok?.model || '');
    setStatus(null);
  }, [open, savedByok]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const detectProvider = (key: string, current: ByokProvider): ByokProvider => {
    const k = key.trim();
    if (k.startsWith('xai-')) return 'grok';
    if (k.startsWith('AIza')) return 'gemini';
    return current;
  };

  const handleSave = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = apiKey.trim();
    if (!trimmed) {
      saveByokConfig(null);
      setStatus({ ok: true, msg: 'Removed personal API key from this device.' });
      return;
    }
    const nextProv = detectProvider(trimmed, provider);
    setProvider(nextProv);
    saveByokConfig({
      provider: nextProv,
      apiKey: trimmed,
      baseUrl: nextProv === 'openai-compatible' ? baseUrl.trim() : undefined,
      model: model.trim() || undefined,
    });
    setStatus({ ok: true, msg: `Saved API key (${maskApiKey(trimmed)}). AI features unlocked.` });
    onSaved?.();
  };

  const handleVerifyAndSave = async () => {
    const trimmed = apiKey.trim();
    if (!trimmed) {
      setStatus({ ok: false, msg: 'Paste your API key first.' });
      return;
    }
    const nextProv = detectProvider(trimmed, provider);
    setProvider(nextProv);
    setTesting(true);
    setStatus(null);
    try {
      const payload = {
        provider: nextProv,
        apiKey: trimmed,
        baseUrl: nextProv === 'openai-compatible' ? baseUrl.trim() : undefined,
        model: model.trim() || undefined,
      };
      const res = await fetch('/api/ai/test-key', {
        method: 'POST',
        headers: await buildApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ byok: payload }),
      });
      const rawText = await res.text();
      let data: { ok?: boolean; model?: string; error?: string } = {};
      if (rawText.trim()) {
        try {
          data = JSON.parse(rawText) as { ok?: boolean; model?: string; error?: string };
        } catch {
          throw new Error(
            res.ok
              ? 'Unexpected response from AI verification server.'
              : `AI verification server error (HTTP ${res.status}).`
          );
        }
      }
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Verification failed (HTTP ${res.status}).`);
      }
      saveByokConfig({
        ...payload,
        model: data.model || payload.model,
        verifiedModel: data.model || undefined,
      });
      setStatus({
        ok: true,
        msg: `Verified & saved (${data.model || DEFAULT_GEMINI_FORMAT_MODEL}). Ready to use!`,
      });
      onSaved?.();
    } catch (err) {
      setStatus({
        ok: false,
        msg: err instanceof Error ? err.message : 'Verification failed.',
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <form
        onSubmit={handleSave}
        onClick={(e) => e.stopPropagation()}
        className="sd-card w-full max-w-md space-y-4 p-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--e3)]">
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Personal API Key (BYOK)</span>
            </div>
            <h2 className="font-display mt-0.5 text-lg font-bold text-[var(--ink)]">{title}</h2>
            <p className="mt-1 text-xs text-[var(--mute)]">{reason || subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="sd-btn h-8 w-8 p-0"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="sd-seg grid grid-cols-3" role="group" aria-label="AI Provider">
          {(
            [
              ['gemini', 'Gemini'],
              ['grok', 'Grok (xAI)'],
              ['openai-compatible', 'OpenAI'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={provider === id}
              onClick={() => setProvider(id)}
              className="sd-seg-btn text-xs"
            >
              {label}
            </button>
          ))}
        </div>

        <label className="block text-xs font-semibold text-[var(--mute)]">
          API Key (stored locally on this browser)
          <div className="mt-1 flex items-center gap-1.5">
            <input
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={
                provider === 'gemini'
                  ? 'AIza… (Google AI Studio key)'
                  : provider === 'grok'
                  ? 'xai-…'
                  : 'sk-…'
              }
              className="sd-input flex-1 font-mono-num text-xs"
              autoFocus
            />
            <button
              type="button"
              onClick={() => setShowKey((v) => !v)}
              aria-label={showKey ? 'Hide key' : 'Show key'}
              className="sd-btn h-9 w-9 p-0"
            >
              {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          </div>
        </label>

        <div>
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="cursor-pointer text-[11px] font-semibold text-[var(--e3)] hover:underline"
          >
            {showAdvanced ? 'Hide model / endpoint options' : 'Model / endpoint options'}
          </button>
          {showAdvanced && (
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <label className="text-[11px] font-semibold text-[var(--mute)]">
                Model (optional)
                <input
                  type="text"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder={
                    provider === 'gemini'
                      ? DEFAULT_GEMINI_FORMAT_MODEL
                      : provider === 'grok'
                      ? DEFAULT_GROK_MODEL
                      : DEFAULT_OPENAI_MODEL
                  }
                  className="sd-input mt-1 text-xs"
                />
              </label>
              {provider === 'openai-compatible' && (
                <label className="text-[11px] font-semibold text-[var(--mute)]">
                  Base URL
                  <input
                    type="text"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder={DEFAULT_OPENAI_BASE_URL}
                    className="sd-input mt-1 text-xs"
                  />
                </label>
              )}
            </div>
          )}
        </div>

        {status && (
          <div
            className={`rounded-lg border px-3 py-2 text-xs font-medium ${
              status.ok
                ? 'border-[var(--ok)]/40 bg-[var(--ok)]/10 text-[var(--ok)]'
                : 'border-[var(--bad)]/40 bg-[var(--bad)]/10 text-[var(--bad)]'
            }`}
          >
            {status.msg}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-3">
          {savedByok ? (
            <button
              type="button"
              onClick={() => {
                saveByokConfig(null);
                setApiKey('');
                setStatus({ ok: true, msg: 'Removed saved API key.' });
              }}
              className="sd-btn px-2.5 py-1.5 text-xs text-[var(--bad)]"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Remove</span>
            </button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={testing || !apiKey.trim()}
              onClick={handleVerifyAndSave}
              className="sd-btn px-3 py-1.5 text-xs disabled:opacity-45"
            >
              {testing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 text-[var(--e3)]" aria-hidden="true" />
              )}
              <span>Test &amp; Save</span>
            </button>
            <button type="submit" className="sd-btn-pri px-3.5 py-1.5 text-xs">
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Save</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
