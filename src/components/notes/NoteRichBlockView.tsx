import { useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Lightbulb,
  Quote,
  Sigma,
  Sparkles,
} from 'lucide-react';
import { NoteCalloutTone } from '../../types';
import { renderRichInline } from '../../lib/inlineRichText';
import { renderKatexToHtml } from '../../lib/latexRenderer';
import { sanitizeSafeUrl } from '../../lib/noteSchema';

export function getCalloutToneMeta(tone: NoteCalloutTone): {
  label: string;
  accentVar: string;
  icon: typeof Lightbulb;
} {
  switch (tone) {
    case 'definition':
      return { label: 'Definition', accentVar: 'var(--e3)', icon: BookOpen };
    case 'key-fact':
      return { label: 'Key Information', accentVar: 'var(--e3)', icon: Sparkles };
    case 'warning':
      return { label: 'Watch Out', accentVar: 'var(--bad)', icon: AlertTriangle };
    case 'example':
      return { label: 'Example', accentVar: 'var(--ok)', icon: BookOpen };
    case 'tip':
      return { label: 'Exam Tip', accentVar: 'var(--e2)', icon: Lightbulb };
    case 'formula':
      return { label: 'Formula', accentVar: 'var(--e3)', icon: Sigma };
    case 'quote':
      return { label: 'Quote', accentVar: 'var(--mute)', icon: Quote };
    case 'important':
      return { label: 'Important Concept', accentVar: 'var(--e2)', icon: AlertTriangle };
    case 'note':
    default:
      return { label: 'Note', accentVar: 'var(--mute)', icon: BookOpen };
  }
}

export function CalloutBlockView({
  tone,
  title,
  body,
}: {
  tone: NoteCalloutTone;
  title?: string;
  body: string;
}) {
  const meta = getCalloutToneMeta(tone);
  const Icon = meta.icon;

  // Quotes render as quiet editorial blockquotes with no box or heavy left stripe
  if (tone === 'quote') {
    return (
      <blockquote className="my-4 px-5 py-2 text-[16px] leading-[1.7] text-[var(--ink)]/90 italic">
        <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold not-italic text-[var(--mute)]">
          <Quote className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
          <span>{title?.trim() || 'Quote'}</span>
        </div>
        <div className="whitespace-pre-line">{renderRichInline(body)}</div>
      </blockquote>
    );
  }

  // All study callouts use delicate hairline borders and subtle surface differentiation (no thick left bars)
  return (
    <div
      className="my-3.5 rounded-xl border px-4 py-3.5 text-[15px] leading-[1.68]"
      style={{
        borderColor: `color-mix(in srgb, ${meta.accentVar} 22%, var(--line))`,
        backgroundColor: `color-mix(in srgb, ${meta.accentVar} 4.5%, var(--card))`,
      }}
    >
      <div
        className="mb-1 flex items-center gap-1.5 text-[11.5px] font-semibold"
        style={{ color: meta.accentVar }}
      >
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{title?.trim() || meta.label}</span>
      </div>
      <div className="whitespace-pre-line text-[var(--ink)]">{renderRichInline(body)}</div>
    </div>
  );
}

export function CollapsibleBlockView({
  title,
  body,
  defaultOpen = false,
}: {
  title: string;
  body: string;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="my-3 overflow-hidden rounded-xl border border-[color-mix(in_srgb,var(--line)_78%,transparent)] bg-[var(--card)]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-2 px-4 py-2.5 text-left text-sm font-semibold text-[var(--ink)] transition-colors hover:bg-[color-mix(in_srgb,var(--ink)_3%,transparent)]"
      >
        {open ? (
          <ChevronDown className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-4 w-4 shrink-0 text-[var(--mute)]" aria-hidden="true" />
        )}
        <span className="truncate">{title}</span>
      </button>
      {open && (
        <div className="border-t border-[color-mix(in_srgb,var(--line)_68%,transparent)] px-4 py-3 text-[15px] leading-[1.68] text-[var(--ink)] whitespace-pre-line">
          {renderRichInline(body)}
        </div>
      )}
    </div>
  );
}

export function LinkReferenceBlockView({
  label,
  url,
  note,
}: {
  label: string;
  url: string;
  note?: string;
}) {
  const safe = sanitizeSafeUrl(url);
  if (!safe) return null;
  return (
    <a
      href={safe}
      target="_blank"
      rel="noopener noreferrer"
      className="my-2.5 flex items-start gap-2.5 rounded-xl border border-[color-mix(in_srgb,var(--line)_78%,transparent)] bg-[var(--card)] px-3.5 py-2.5 text-sm transition-colors hover:border-[var(--e3)]"
    >
      <ExternalLink className="mt-0.5 h-4 w-4 shrink-0 text-[var(--e3)]" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="truncate font-semibold text-[var(--ink)]">{label}</div>
        {note && <div className="mt-0.5 text-xs text-[var(--mute)]">{note}</div>}
        <div className="mt-0.5 truncate text-[11px] text-[var(--mute)]">{safe}</div>
      </div>
    </a>
  );
}

export function CodeBlockView({ code, language }: { code: string; language?: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    });
  };
  return (
    <div className="my-3.5 overflow-hidden rounded-xl border border-[color-mix(in_srgb,var(--line)_78%,transparent)] bg-[color-mix(in_srgb,var(--ink)_3.5%,var(--bg))]">
      <div className="flex items-center justify-between border-b border-[color-mix(in_srgb,var(--line)_68%,transparent)] px-3.5 py-1.5 text-[11px] font-medium text-[var(--mute)]">
        <span className="font-mono">{language || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors hover:bg-[var(--card)] hover:text-[var(--ink)]"
        >
          {copied ? <Check className="h-3 w-3 text-[var(--ok)]" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-[13px] leading-[1.6] text-[var(--ink)]">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MathBlockView({ latex, label }: { latex: string; label?: string }) {
  const html = renderKatexToHtml(latex, true);
  return (
    <div className="my-3.5 rounded-xl border border-[color-mix(in_srgb,var(--line)_78%,transparent)] bg-[var(--card)] px-5 py-4 text-center">
      {label && <div className="mb-2 text-left text-[11.5px] font-medium text-[var(--mute)]">{label}</div>}
      <div className="overflow-x-auto text-[16px]" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}
