import { ClipboardEvent, KeyboardEvent, useMemo } from 'react';
import {
  extractIndentedTextFromHtml,
  parseBulkSpecLines,
  ParsedSpecLine,
} from '../lib/subjectSpecHelpers';

interface SpecHierarchyPasteBoxProps {
  value: string;
  onChange: (next: string) => void;
  rows?: number;
  placeholder?: string;
  ariaLabel?: string;
  splitSingleLineCommas?: boolean;
  /** When true, depth-0 lines are previewed as Subjects (for multi-subject spec import). */
  topLevelAsSubjects?: boolean;
  existingSubjectNamesLower?: Set<string>;
}

export function SpecHierarchyPasteBox({
  value,
  onChange,
  rows = 6,
  placeholder,
  ariaLabel = 'Paste specification hierarchy',
  splitSingleLineCommas = false,
  topLevelAsSubjects = false,
  existingSubjectNamesLower,
}: SpecHierarchyPasteBoxProps) {
  const parsed: ParsedSpecLine[] = useMemo(
    () => parseBulkSpecLines(value, { splitSingleLineCommas }),
    [value, splitSingleLineCommas]
  );

  const summary = useMemo(() => {
    if (parsed.length === 0) return null;
    let maxDepth = 0;
    let roots = 0;
    for (const item of parsed) {
      if (item.depth > maxDepth) maxDepth = item.depth;
      if (item.depth === 0) roots += 1;
    }
    return { count: parsed.length, levels: maxDepth + 1, roots };
  }, [parsed]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const el = e.currentTarget;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const lineStart = value.lastIndexOf('\n', start - 1) + 1;
    const lineEndIdx = value.indexOf('\n', end);
    const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
    const block = value.slice(lineStart, lineEnd);
    const lines = block.split('\n');

    if (e.shiftKey) {
      let removedFirst = 0;
      let removedTotal = 0;
      const updated = lines.map((line, i) => {
        if (line.startsWith('  ')) {
          if (i === 0) removedFirst = 2;
          removedTotal += 2;
          return line.slice(2);
        }
        if (line.startsWith('\t') || line.startsWith(' ')) {
          if (i === 0) removedFirst = 1;
          removedTotal += 1;
          return line.slice(1);
        }
        return line;
      });
      const next = value.slice(0, lineStart) + updated.join('\n') + value.slice(lineEnd);
      onChange(next);
      window.requestAnimationFrame(() => {
        el.selectionStart = Math.max(lineStart, start - removedFirst);
        el.selectionEnd = Math.max(lineStart, end - removedTotal);
      });
    } else if (start === end && lines.length === 1) {
      const next = value.slice(0, start) + '  ' + value.slice(end);
      onChange(next);
      window.requestAnimationFrame(() => {
        el.selectionStart = el.selectionEnd = start + 2;
      });
    } else {
      const updated = lines.map((line) => `  ${line}`);
      const next = value.slice(0, lineStart) + updated.join('\n') + value.slice(lineEnd);
      onChange(next);
      window.requestAnimationFrame(() => {
        el.selectionStart = start + 2;
        el.selectionEnd = end + lines.length * 2;
      });
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const html = e.clipboardData?.getData('text/html');
    if (!html) return;
    const extracted = extractIndentedTextFromHtml(html);
    if (!extracted) return;
    e.preventDefault();
    const el = e.currentTarget;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const next = value.slice(0, start) + extracted + value.slice(end);
    onChange(next);
    window.requestAnimationFrame(() => {
      el.selectionStart = el.selectionEnd = start + extracted.length;
    });
  };

  const showPreview = parsed.length > 0;
  const previewLimit = 120;

  return (
    <div className="space-y-2">
      <textarea
        rows={rows}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        aria-label={ariaLabel}
        placeholder={placeholder}
        className="sd-input w-full font-mono text-xs leading-relaxed"
      />

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--mute)]">
        <span>
          Tab / Shift+Tab to indent · Paste from Docs, Word, Notion, bullets, # headings, or numbered codes
        </span>
        {summary && (
          <span className="font-mono-num shrink-0 font-semibold text-[var(--ink)] tabular-nums">
            {topLevelAsSubjects
              ? `${summary.roots} subject${summary.roots === 1 ? '' : 's'} · ${summary.count - summary.roots} spec point${summary.count - summary.roots === 1 ? '' : 's'}`
              : `${summary.count} item${summary.count === 1 ? '' : 's'} · ${summary.levels} level${summary.levels === 1 ? '' : 's'}`}
          </span>
        )}
      </div>

      {showPreview && (
        <div className="max-h-48 overflow-y-auto rounded-lg border border-[var(--line)] bg-[var(--card)] py-1.5">
          {parsed.slice(0, previewLimit).map((item, idx) => {
            const isSubjRoot = topLevelAsSubjects && item.depth === 0;
            const visualDepth = Math.min(item.depth, 5);
            const subjExists =
              isSubjRoot && existingSubjectNamesLower?.has(item.name.trim().toLowerCase());
            return (
              <div
                key={`${idx}-${item.name}`}
                className="relative flex items-baseline gap-1.5 py-0.5 pr-3 text-xs leading-snug"
                style={{ paddingLeft: `${12 + visualDepth * 16}px` }}
              >
                {visualDepth > 0 &&
                  Array.from({ length: visualDepth }).map((_, lvl) => (
                    <span
                      key={lvl}
                      aria-hidden="true"
                      className="pointer-events-none absolute top-0 bottom-0 w-px bg-[var(--line)]/75"
                      style={{ left: `${16 + lvl * 16}px` }}
                    />
                  ))}
                {isSubjRoot ? (
                  <>
                    <span
                      className="mt-1 h-2 w-2 shrink-0 rounded-full bg-[var(--e3)]"
                      aria-hidden="true"
                    />
                    <span className="font-bold text-[var(--ink)]">{item.name}</span>
                    <span className="text-[10px] font-medium text-[var(--mute)]">
                      {subjExists ? 'existing' : 'new'}
                    </span>
                  </>
                ) : (
                  <>
                    {item.specCode && (
                      <span className="font-mono-num shrink-0 text-[11px] font-semibold text-[var(--mute)] tabular-nums">
                        {item.specCode}
                      </span>
                    )}
                    <span
                      className={
                        item.depth === 0 ||
                        (topLevelAsSubjects && item.depth === 1) ||
                        parsed[idx + 1]?.parentIndex === idx
                          ? 'font-semibold text-[var(--ink)]'
                          : 'text-[var(--ink)]/90'
                      }
                    >
                      {item.name}
                    </span>
                  </>
                )}
              </div>
            );
          })}
          {parsed.length > previewLimit && (
            <div className="px-3 pt-1 text-[11px] text-[var(--mute)]">
              +{parsed.length - previewLimit} more…
            </div>
          )}
        </div>
      )}
    </div>
  );
}
