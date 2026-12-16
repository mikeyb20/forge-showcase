import { RefreshCw } from 'lucide-react';
import type { useImportStatus } from './useImportStatus.ts';
import { ImportStatusLine } from './ImportStatusLine.tsx';

type ImportState = ReturnType<typeof useImportStatus>;

/** Admin-only Check now (AC-59) with the last check's status beside it (D-32). */
export function CheckNowButton({ state }: { state: ImportState }) {
  return (
    <div className="space-y-1">
      <button
        type="button"
        onClick={() => void state.checkNow()}
        disabled={state.checking}
        className="inline-flex items-center gap-1.5 text-xs px-2 py-1 rounded border border-border-default text-text-secondary hover:text-text-primary hover:border-accent disabled:opacity-50 transition-colors"
      >
        <RefreshCw size={12} className={state.checking ? 'animate-spin' : ''} aria-hidden />
        {state.checking ? 'Checking…' : 'Check now'}
      </button>
      {state.message && (
        <p className="text-xs text-text-secondary" role="status">
          {state.message}
        </p>
      )}
      <ImportStatusLine status={state.status} />
    </div>
  );
}
