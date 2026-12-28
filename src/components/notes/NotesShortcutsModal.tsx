import { useEffect } from 'react';
import { Keyboard, X } from 'lucide-react';
import { formatShortcutKeys, isMacPlatform } from '../../lib/platformShortcuts';

interface NotesShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutRow {
  label: string;
  keys: string[];
}

export function NotesShortcutsModal({ open, onClose }: NotesShortcutsModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const mac = isMacPlatform();
  const groups: Array<{ title: string; items: ShortcutRow[] }> = [
    {
      title: 'Navigation',
      items: [
        { label: 'Search notes & commands', keys: formatShortcutKeys('K', { mac }) },
        { label: 'Open keyboard shortcuts', keys: formatShortcutKeys('/', { mac }) },
        { label: 'Exit focus mode / close dialog', keys: ['Esc'] },
      ],
    },
    {
      title: 'Writing & Formatting',
      items: [
        { label: 'Bold selected text', keys: formatShortcutKeys('B', { mac }) },
        { label: 'Italic selected text', keys: formatShortcutKeys('I', { mac }) },
        { label: 'Undo block edit', keys: formatShortcutKeys('Z', { mac }) },
        {
          label: 'Redo block edit',
          keys: mac ? formatShortcutKeys('Z', { mac, shift: true }) : formatShortcutKeys('Y', { mac }),
        },
      ],
    },
    {
      title: 'Blocks & Structure',
      items: [
        { label: 'Insert block slash menu', keys: ['/'] },
        { label: 'New list item or paragraph', keys: ['Enter'] },
        { label: 'Indent bullet item', keys: ['Tab'] },
        { label: 'Outdent bullet item', keys: ['Shift', 'Tab'] },
        { label: 'Delete empty block', keys: ['Backspace'] },
        { label: 'Paste image from clipboard', keys: formatShortcutKeys('V', { mac }) },
      ],
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--card)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-[var(--e3)]" aria-hidden="true" />
            <h2 className="font-display text-sm font-bold text-[var(--ink)]">Keyboard shortcuts</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close keyboard shortcuts"
            className="cursor-pointer rounded-md p-1 text-[var(--mute)] hover:bg-[var(--bg)] hover:text-[var(--ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[70vh] space-y-5 overflow-y-auto p-5">
          {groups.map((g) => (
            <section key={g.title} className="space-y-2">
              <h3 className="text-[11px] font-semibold text-[var(--mute)]">{g.title}</h3>
              <dl className="divide-y divide-[var(--line)]/60">
                {g.items.map((item) => (
                  <div key={item.label} className="flex items-center justify-between gap-3 py-2 text-xs">
                    <dt className="text-[var(--ink)]">{item.label}</dt>
                    <dd className="flex shrink-0 items-center gap-1">
                      {item.keys.map((k, idx) => (
                        <kbd
                          key={`${item.label}_${k}_${idx}`}
                          className="rounded border border-[var(--line)] bg-[var(--bg)] px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-[var(--ink)]"
                        >
                          {k}
                        </kbd>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
