import { BookOpen } from 'lucide-react';

interface AppLaunchScreenProps {
  progress: number;
  statusLabel: string;
  exiting: boolean;
}

export function AppLaunchScreen({
  progress,
  statusLabel,
  exiting,
}: AppLaunchScreenProps) {
  const clamped = Math.max(0.08, Math.min(1, progress));

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Launching StudyWeb"
      className={`sd-launch-overlay fixed inset-0 z-[200] flex items-center justify-center bg-[var(--bg)] px-6 text-[var(--ink)] ${
        exiting ? 'sd-launch-exit pointer-events-none' : ''
      }`}
    >
      {/* Subtle architectural radial surface sheen matching active palette */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(62% 52% at 50% 38%, color-mix(in srgb, var(--e3) 10%, transparent), transparent 72%)',
        }}
      />

      <div className="sd-card sd-launch-card relative z-10 w-full max-w-[360px] p-7 sm:p-8">
        <div className="flex flex-col items-center text-center">
          {/* Brand Monogram */}
          <div
            className="mb-4 flex h-13 w-13 items-center justify-center rounded-2xl border border-[color-mix(in_srgb,var(--e3)_30%,var(--line))] bg-[color-mix(in_srgb,var(--e3)_12%,var(--card))] text-[var(--e3)] shadow-sm"
            aria-hidden="true"
          >
            <BookOpen className="h-6 w-6 stroke-[2]" />
          </div>

          <h1 className="font-display text-2xl font-extrabold tracking-tight text-[var(--ink)]">
            StudyWeb
          </h1>
          <p className="mt-1 text-xs font-medium tracking-wide text-[var(--mute)]">
            Revision notes, active recall &amp; arena
          </p>

          {/* GPU-composited progress track */}
          <div className="mt-6 w-full">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--ink)_10%,var(--bg))]">
              <div
                className="h-full w-full origin-left rounded-full bg-[var(--e3)] transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)]"
                style={{ transform: `scaleX(${clamped})` }}
              />
            </div>

            <div className="mt-2.5 flex items-center justify-between gap-3 text-[11px] font-medium text-[var(--mute)]">
              <span className="truncate">{statusLabel}</span>
              <span className="font-mono-num shrink-0 tabular-nums text-[var(--ink)]">
                {Math.round(clamped * 100)}%
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
