import { Bookmark, FileText, Lightbulb, ListOrdered, Newspaper, SlidersHorizontal } from 'lucide-react';
import { noteCardFacts } from '@forge/sdk';
import type { Note, NoteKind } from '@forge/sdk';
import { CompactRow } from '../ui/CompactRow.tsx';

/** One small icon per note kind, so a one-line row still says what it is (fix item 61). */
const KIND_ICONS: Record<NoteKind, React.FC<{ className?: string; 'aria-hidden'?: boolean }>> = {
  note: FileText,
  idea: Lightbulb,
  bookmark: Bookmark,
  howto: ListOrdered,
  config: SlidersHorizontal,
  report: Newspaper,
};

interface NoteCardProps {
  note: Note;
  active: boolean;
  onSelect: () => void;
}

/**
 * One note in the Notes list (fix item 61, replacing the F-34 cards): one line with the kind
 * icon, the title and a relative date. The kind is the icon's label; the first body line is the
 * row's tooltip. The open note is highlighted.
 */
export function NoteCard({ note, active, onSelect }: NoteCardProps) {
  const { title, preview, kindLabel } = noteCardFacts(note);
  const Icon = KIND_ICONS[note.kind] ?? FileText;
  return (
    <div title={preview || undefined}>
      <CompactRow
        onClick={onSelect}
        selected={active}
        leading={
          <span className="flex-shrink-0 text-text-muted" role="img" aria-label={kindLabel}>
            <Icon className="w-4 h-4" aria-hidden />
          </span>
        }
        title={title}
        date={note.kind === 'report' ? note.createdAt : note.updatedAt}
        className="rounded-md"
      />
    </div>
  );
}
