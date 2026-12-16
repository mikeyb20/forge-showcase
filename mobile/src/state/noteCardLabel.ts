import type { NoteCardFacts } from '@forge/sdk';

/** Screen-reader label for a phone note card (AC-149): the same facts the card shows. */
export function noteCardLabel(f: NoteCardFacts): string {
  return [f.title, f.kindLabel, f.date, f.preview].filter(Boolean).join(', ');
}
