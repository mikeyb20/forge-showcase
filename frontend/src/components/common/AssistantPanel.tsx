import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Maximize2, Sparkles, X } from 'lucide-react';
import {
  AssistantProvider,
  useAssistantContext,
  useOptionalAssistantContext,
} from '../../context/AssistantContext.tsx';
import { AssistantChat, useAssistantUsageLine } from './AssistantChat.tsx';

/**
 * The raw kiwix-serve address ("/kiwix/") lives outside the SPA, so it needs a full page
 * load. "/library" is a Forge page since F-40.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function isSpaRoute(path: string): boolean {
  return !path.startsWith('/kiwix');
}

/**
 * The small Assistant box under the header: a quick chat that is not saved. The button at its
 * top left and "All chats" open the /assistant page with the saved conversations (AC-131);
 * Shrink there brings this chat back. Signed-in pages get
 * the conversation from App's AssistantProvider; anywhere else (a header rendered on its
 * own, as in a test) the panel brings its own.
 */
export function AssistantPanel() {
  const shared = useOptionalAssistantContext();
  if (shared) return <PanelBox />;
  return (
    <AssistantProvider>
      <PanelBox />
    </AssistantProvider>
  );
}

function PanelBox() {
  const { panelOpen: isOpen, setPanelOpen, setReturnPath } = useAssistantContext();
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const usageLine = useAssistantUsageLine(isOpen);

  const close = useCallback(() => setPanelOpen(false), [setPanelOpen]);
  const toggle = useCallback(() => setPanelOpen(!isOpen), [isOpen, setPanelOpen]);

  // Click outside or Escape closes it.
  useEffect(() => {
    if (!isOpen) return;
    function onMouseDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setPanelOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setPanelOpen(false);
    }
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [isOpen, setPanelOpen]);

  const open = useCallback(
    (path: string) => {
      close();
      if (isSpaRoute(path)) navigate(path);
      else window.location.assign(path);
    },
    [close, navigate],
  );

  const expand = useCallback(() => {
    if (location.pathname !== '/assistant' && !location.pathname.startsWith('/assistant/c/')) {
      setReturnPath(`${location.pathname}${location.search}${location.hash}`);
    }
    close();
    navigate('/assistant');
  }, [close, location, navigate, setReturnPath]);

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={toggle}
        className="p-2 rounded-md text-text-secondary hover:bg-surface-tertiary hover:text-text-primary transition-colors"
        aria-label="Assistant"
        aria-expanded={isOpen}
      >
        <Sparkles className="w-5 h-5" />
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-label="Assistant"
          className="fixed sm:absolute right-2 sm:right-0 left-2 sm:left-auto top-14 sm:top-auto sm:mt-1
                     sm:w-96 bg-surface-elevated border border-border-default rounded-lg shadow-lg z-50
                     flex flex-col max-h-[70vh]"
        >
          <div className="flex items-center gap-2 px-3 py-2 border-b border-border-default">
            <button
              onClick={expand}
              aria-label="Expand assistant"
              title="Fill the page"
              className="p-1 rounded hover:bg-surface-tertiary text-text-muted"
            >
              <Maximize2 className="w-4 h-4" />
            </button>
            <span className="flex-1 text-sm font-medium text-text-primary">Assistant</span>
            {/* Saved conversations live on the full page; this chat is not saved. */}
            <button
              onClick={expand}
              className="text-xs text-text-muted hover:text-text-primary hover:underline"
              data-testid="assistant-all-chats"
            >
              All chats
            </button>
            <button onClick={close} aria-label="Close assistant" className="p-1 rounded hover:bg-surface-tertiary text-text-muted">
              <X className="w-4 h-4" />
            </button>
          </div>

          <AssistantChat size="panel" onOpen={open} />
          {usageLine && (
            <p className="px-3 pb-2 text-[11px] text-text-muted" data-testid="assistant-usage">
              {usageLine}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
