import { createContext, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useAssistant } from '@forge/sdk-react';
import type { UseAssistantResult } from '@forge/sdk-react';

/**
 * The header panel's unsaved assistant chat for the signed-in session (F-30). The /assistant
 * page shows saved conversations instead (AssistantChat with a conversationId); the panel's
 * chat lives here so it survives page changes, and Shrink brings it back.
 */
export interface AssistantContextValue
  extends Pick<UseAssistantResult, 'entries' | 'busy' | 'send' | 'confirm' | 'cancel' | 'clear'> {
  /** The unsent text, kept across sizes too. */
  draft: string;
  setDraft: (text: string) => void;
  /** Whether the small panel is open. */
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  /** Where Shrink goes back to: the page the panel was expanded from. */
  returnPath: string;
  setReturnPath: (path: string) => void;
}

const AssistantContext = createContext<AssistantContextValue | null>(null);

export function AssistantProvider({ children }: { children: ReactNode }) {
  const { entries, busy, send, confirm, cancel, clear } = useAssistant();
  const [draft, setDraft] = useState('');
  const [panelOpen, setPanelOpen] = useState(false);
  const [returnPath, setReturnPath] = useState('/');

  const value = useMemo(
    () => ({
      entries, busy, send, confirm, cancel, clear,
      draft, setDraft, panelOpen, setPanelOpen, returnPath, setReturnPath,
    }),
    [entries, busy, send, confirm, cancel, clear, draft, panelOpen, returnPath],
  );
  return <AssistantContext.Provider value={value}>{children}</AssistantContext.Provider>;
}

/** The shared conversation, or null outside an AssistantProvider. */
// eslint-disable-next-line react-refresh/only-export-components
export function useOptionalAssistantContext(): AssistantContextValue | null {
  return useContext(AssistantContext);
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAssistantContext(): AssistantContextValue {
  const ctx = useContext(AssistantContext);
  if (!ctx) throw new Error('useAssistantContext must be used inside AssistantProvider');
  return ctx;
}
