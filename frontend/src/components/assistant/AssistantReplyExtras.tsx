import { Suspense, lazy, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  assistantAction,
  calculatorHandoffRoute,
  libraryApi,
  librarySearchTarget,
  nowPlayingLine,
  resolveArticleTarget,
  assistantChoices,
  errorMessage,
  runAssistantPlayerAction,
  waitForTodoJob,
} from '@forge/sdk';
import { assistantApi } from '@forge/sdk';
import type { AssistantAction, AssistantRating, AssistantReply, Track } from '@forge/sdk';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { PlayerContext } from '../../context/PlayerContext.tsx';
import { ThemeContext } from '../../context/ThemeContext.tsx';

/** How long after starting a queue the browser gets before we offer a Play button (AC-207). */
export const PLAY_CHECK_MS = 1500;

/** What happened on this device after a reply's client action. */
export interface ReplyEffect {
  /** "Nothing is playing" and the like. */
  note?: string;
  /** The browser refused to start sound: a Play button starts this queue (AC-207). */
  blockedQueue?: Track[];
}

/**
 * Runs the M-26 client actions on this device (F-31): the reader opens, the web player plays,
 * pauses or skips. Effects are kept per reply so the conversation can show them.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useAssistantActions(onOpen: (path: string) => void) {
  const player = useContext(PlayerContext);
  const playerRef = useRef(player);
  useEffect(() => {
    playerRef.current = player;
  }, [player]);
  // Theme changes go through ThemeContext, saved exactly as the Settings page saves them.
  const theme = useContext(ThemeContext);
  const themeRef = useRef(theme);
  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);
  const [effects, setEffects] = useState<Map<AssistantReply, ReplyEffect>>(new Map());

  const setEffect = useCallback((reply: AssistantReply, effect: ReplyEffect) => {
    setEffects((prev) => new Map(prev).set(reply, effect));
  }, []);

  const playQueue = useCallback(
    (reply: AssistantReply | null, tracks: Track[]) => {
      const p = playerRef.current;
      if (!p) return;
      runAssistantPlayerAction(p, { type: 'play', tracks });
      if (!reply) return;
      setEffect(reply, {});
      const first = tracks[0];
      setTimeout(() => {
        const now = playerRef.current;
        // A browser without a recent tap leaves the element paused (autoplay rule).
        if (now && !now.isPlaying && now.currentTrack?.fileId === first?.fileId) {
          setEffect(reply, { blockedQueue: tracks });
        }
      }, PLAY_CHECK_MS);
    },
    [setEffect],
  );

  const run = useCallback(
    (reply: AssistantReply | null) => {
      const action: AssistantAction | null = assistantAction(reply);
      if (!reply || !action) return;
      switch (action.type) {
        case 'open':
          onOpen(action.path);
          return;
        case 'play':
          playQueue(reply, action.tracks);
          return;
        case 'player': {
          const p = playerRef.current;
          if (!p || !runAssistantPlayerAction(p, action)) setEffect(reply, { note: 'Nothing is playing.' });
          return;
        }
        // ─── Fix list 5/6: run once, for this fresh reply (never for a stored one) ───
        case 'library_search':
          if (!action.book) {
            onOpen(action.fallbackPath);
            return;
          }
          // The book hint ("cooking") is matched against the library's own catalogue.
          libraryApi
            .books()
            .then((books) => onOpen(librarySearchTarget(action, books)))
            .catch(() => onOpen(action.fallbackPath));
          return;
        case 'open_article':
          void resolveArticleTarget(action, libraryApi).then(({ path, found }) => {
            if (!found) setEffect(reply, { note: `No article is titled "${action.title}"; showing the search.` });
            onOpen(path);
          });
          return;
        case 'appearance': {
          const t = themeRef.current;
          if (!t) {
            setEffect(reply, { note: 'The theme could not be changed here.' });
            return;
          }
          if (action.theme) t.setPalette(action.theme);
          if (action.mode) t.setTheme(action.mode);
          if (action.font) t.setFont(action.font);
          return;
        }
        case 'now_playing':
          setEffect(reply, { note: nowPlayingLine(playerRef.current) });
          return;
        case 'calculator':
          // The Calculator checks the lines again and fills in the ones that read.
          onOpen(calculatorHandoffRoute(action));
          return;
        default:
          return;
      }
    },
    [onOpen, playQueue, setEffect],
  );

  /** The Play button: a real tap, so the browser lets it start. */
  const playNow = useCallback(
    (reply: AssistantReply, tracks: Track[]) => {
      const p = playerRef.current;
      if (!p) return;
      runAssistantPlayerAction(p, { type: 'play', tracks });
      setEffect(reply, {});
    },
    [setEffect],
  );

  return { run, effects, playQueue, playNow };
}

/**
 * Fix list 51: the calculator cards pull the SDK math engine (about 65 kB), so they load on
 * demand instead of with every page. The wrappers check the reply first, so a reply without a
 * calculation never fetches the chunk.
 */
const LazyCalculationCard = lazy(() =>
  import('./AssistantCalculatorCards.tsx').then((m) => ({ default: m.CalculationCard })),
);
const LazyCalculatorHandoffCard = lazy(() =>
  import('./AssistantCalculatorCards.tsx').then((m) => ({ default: m.CalculatorHandoffCard })),
);

type CardProps = { reply: AssistantReply; onOpen: (path: string) => void };

/** "0.15*80 = 12" with Open in Calculator (AC-215); see AssistantCalculatorCards.tsx. */
export function CalculationCard(props: CardProps) {
  if (assistantAction(props.reply)?.type !== 'calculate') return null;
  return (
    <Suspense fallback={null}>
      <LazyCalculationCard {...props} />
    </Suspense>
  );
}

/** calculator_open (fix list 6) lines with Open in Calculator; see AssistantCalculatorCards.tsx. */
export function CalculatorHandoffCard(props: CardProps) {
  if (assistantAction(props.reply)?.type !== 'calculator') return null;
  return (
    <Suspense fallback={null}>
      <LazyCalculatorHandoffCard {...props} />
    </Suspense>
  );
}

/** Up to 5 items to tap when several matched (AC-205, AC-210). */
export function ChoiceList({
  reply,
  busy,
  used,
  onPlay,
  onConfirm,
}: {
  reply: AssistantReply;
  busy: boolean;
  used: boolean;
  onPlay: (tracks: Track[]) => void;
  onConfirm: (token: string) => void;
}) {
  const choices = assistantChoices(reply);
  if (choices.length === 0) return null;
  return (
    <ul className="rounded-lg border border-border-default divide-y divide-border-default" aria-label="Choices">
      {choices.map((c, i) => (
        <li key={i}>
          <button
            type="button"
            disabled={busy || (used && !!c.confirmToken)}
            onClick={() => {
              if (c.tracks) onPlay(c.tracks);
              else if (c.confirmToken) onConfirm(c.confirmToken);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-surface-tertiary disabled:opacity-50"
          >
            <span className="block text-sm text-text-primary truncate">
              {c.tracks ? `Play: ${c.label}` : `Mark done: ${c.label}`}
            </span>
            {c.subtitle && <span className="block text-xs text-text-muted truncate">{c.subtitle}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The automation owner's to-do change: "Saving…", then "Saved" or the error (AC-209). */
export function TodoJobLine({ reply }: { reply: AssistantReply }) {
  const action = assistantAction(reply);
  const jobId = action?.type === 'todo_job' ? action.jobId : null;
  const pollAfter = action?.type === 'todo_job' ? action.pollAfterMs : 500;
  const [state, setState] = useState<{ status: 'saving' | 'saved' | 'failed'; error?: string }>({ status: 'saving' });
  useEffect(() => {
    if (!jobId) return;
    const ctrl = new AbortController();
    waitForTodoJob(jobId, pollAfter, { signal: ctrl.signal })
      .then(() => setState({ status: 'saved' }))
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted) setState({ status: 'failed', error: errorMessage(e, 'Could not save the change.') });
      });
    return () => ctrl.abort();
  }, [jobId, pollAfter]);
  if (!jobId) return null;
  return (
    <p
      className={`text-xs px-1 ${state.status === 'failed' ? 'text-error' : 'text-text-muted'}`}
      aria-live="polite"
    >
      {state.status === 'saving' ? 'Saving…' : state.status === 'saved' ? 'Saved' : state.error}
    </p>
  );
}

/**
 * Thumbs up / down on one reply (Fix 7): saved on the request's usage row, so the usage page's
 * "By task group" table shows how each model does on each kind of task. Tapping the chosen
 * thumb again clears it. Hidden when the server sent no request id.
 */
export function ReplyFeedback({ reply }: { reply: AssistantReply }) {
  // Fix list 36: a reloaded conversation shows the thumbs saved with the reply.
  const [rating, setRating] = useState<AssistantRating>(reply.rating ?? 0);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const requestId = reply.requestId;
  if (!requestId) return null;
  const rate = (value: 1 | -1) => {
    const next: AssistantRating = rating === value ? 0 : value;
    const before = rating;
    setRating(next);
    setSaving(true);
    setFailed(false);
    assistantApi
      .feedback(requestId, next)
      .catch(() => {
        setRating(before);
        setFailed(true);
      })
      .finally(() => setSaving(false));
  };
  const button = (value: 1 | -1, label: string, Icon: typeof ThumbsUp) => (
    <button
      type="button"
      aria-label={label}
      aria-pressed={rating === value}
      title={label}
      disabled={saving}
      onClick={() => rate(value)}
      className={`p-1 rounded hover:bg-surface-tertiary disabled:opacity-60 ${
        rating === value ? 'text-accent' : 'text-text-muted hover:text-text-primary'
      }`}
    >
      <Icon className="w-3.5 h-3.5" fill={rating === value ? 'currentColor' : 'none'} />
    </button>
  );
  return (
    <span className="inline-flex items-center gap-0.5" data-testid="assistant-feedback">
      {button(1, 'Good answer', ThumbsUp)}
      {button(-1, 'Bad answer', ThumbsDown)}
      {failed && <span className="text-[11px] text-error ml-1">Not saved</span>}
    </span>
  );
}
