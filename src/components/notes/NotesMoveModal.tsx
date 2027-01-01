import { useEffect, useMemo, useState } from 'react';
import { Folder, FolderInput, X } from 'lucide-react';
import { NoteFolder, StudySubject } from '../../types';
import { canMoveFolderInto, getFolderBreadcrumbLabel } from '../../lib/notesExplorer';

export interface MoveTargetItem {
  kind: 'folder' | 'note';
  id: string;
  name: string;
  currentSubjectId: string;
  currentFolderId: string | null;
}

interface NotesMoveModalProps {
  open: boolean;
  item: MoveTargetItem | null;
  subjects: StudySubject[];
  folders: NoteFolder[];
  onClose: () => void;
  onConfirmMove: (
    item: MoveTargetItem,
    targetSubjectId: string,
    targetFolderId: string | null
  ) => void;
}

export function NotesMoveModal({
  open,
  item,
  subjects,
  folders,
  onClose,
  onConfirmMove,
}: NotesMoveModalProps) {
  const [targetSubjectId, setTargetSubjectId] = useState('');
  const [targetFolderId, setTargetFolderId] = useState('');

  useEffect(() => {
    if (open && item) {
      setTargetSubjectId(item.currentSubjectId || '');
      setTargetFolderId(item.currentFolderId || '');
    }
  }, [open, item, subjects]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const validFolders = useMemo(() => {
    if (!item) return [];
    return folders
      .filter((f) => {
        if ((f.subjectId || '') !== targetSubjectId) return false;
        if (item.kind === 'folder') {
          return canMoveFolderInto(folders, item.id, f.id);
        }
        return true;
      })
      .map((f) => ({
        folder: f,
        label: getFolderBreadcrumbLabel(f.id, folders) || f.name,
      }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' }));
  }, [item, targetSubjectId, folders]);

  if (!open || !item) return null;

  const targetSubject = targetSubjectId
    ? subjects.find((s) => s.id === targetSubjectId)
    : undefined;
  const targetSubjectLabel = targetSubject?.name || 'Uncategorized';
  const unchanged =
    targetSubjectId === (item.currentSubjectId || '') &&
    (targetFolderId || null) === (item.currentFolderId || null);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Move ${item.kind}`}
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-[var(--line)] bg-[var(--card)] shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-3.5">
          <div className="flex items-center gap-2 min-w-0">
            <FolderInput className="h-4 w-4 shrink-0 text-[var(--e3)]" />
            <h2 className="truncate font-display text-sm font-bold text-[var(--ink)]">
              Move “{item.name}”
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="cursor-pointer rounded-md p-1 text-[var(--mute)] transition-colors hover:bg-[var(--bg)] hover:text-[var(--ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5 text-xs">
          <label className="block space-y-1.5">
            <span className="font-semibold text-[var(--ink)]">Subject</span>
            <select
              value={targetSubjectId}
              onChange={(e) => {
                setTargetSubjectId(e.target.value);
                setTargetFolderId('');
              }}
              className="sd-input w-full py-2 text-xs"
            >
              <option value="">Uncategorized (No subject)</option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1.5">
            <span className="font-semibold text-[var(--ink)]">Destination folder</span>
            <select
              value={targetFolderId}
              onChange={(e) => setTargetFolderId(e.target.value)}
              className="sd-input w-full py-2 text-xs"
            >
              <option value="">
                Root of {targetSubjectLabel}
              </option>
              {validFolders.map(({ folder, label }) => (
                <option key={folder.id} value={folder.id}>
                  {label}
                </option>
              ))}
            </select>
          </label>

          <div className="space-y-1.5">
            <div className="flex items-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--bg)]/60 px-3 py-2 text-[11.5px] text-[var(--mute)]">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: targetSubject?.color || '#64748B' }}
                aria-hidden="true"
              />
              <Folder className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">
                {targetSubjectLabel}
                {targetFolderId
                  ? ` / ${getFolderBreadcrumbLabel(targetFolderId, folders)}`
                  : ' (top level)'}
              </span>
            </div>
            {item.kind === 'folder' && (
              <p className="px-0.5 text-[11px] text-[var(--mute)]">
                Any subfolders and notes inside will move with this folder.
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="sd-btn px-3 py-1.5 text-xs"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={unchanged}
            onClick={() => {
              onConfirmMove(item, targetSubjectId, targetFolderId || null);
              onClose();
            }}
            className="sd-btn-pri px-3.5 py-1.5 text-xs font-semibold disabled:opacity-45"
          >
            Move here
          </button>
        </div>
      </div>
    </div>
  );
}
