import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Monitor } from 'lucide-react';
import {
  GAME_UPDATE_CHECK_MS,
  errorMessage,
  gameBuildLine,
  gameDataName,
  gamesApi,
  isOtherBuild,
  projectsApi,
  type GameManifest,
  type GameSavesMessage,
  type ProjectWithFiles,
} from '@forge/sdk';
import { useGames } from '@forge/sdk-react';
import { AppShell } from '../components/layout/AppShell.tsx';
import { GamePlayer } from '../components/projects/GamePlayer.tsx';
import { GameBuildsPanel } from '../components/projects/GameBuildsPanel.tsx';
import { Button } from '../components/ui/Button.tsx';
import { ErrorState } from '../components/ui/ErrorState.tsx';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { useAuth } from '../hooks/useAuth.ts';
import { useMediaQuery } from '../hooks/useMediaQuery.ts';
import { logger } from '../utils/logger.ts';

type Status = 'loading' | 'ready' | 'stalled';

/** The play page's line about what the start page did with the saves. */
function saveNoteFor(saves: GameSavesMessage): string | null {
  if (saves.error) return `Couldn't back up your saves (${saves.error}).`;
  if (saves.restored) return 'Your saves from this build are back. Saves from the newer build are kept as a backup.';
  if (saves.backedUpAs) return `New build: your saves were backed up first (copy of build ${saves.backedUpAs}).`;
  return null;
}

/**
 * /projects/:projectId/play (fix item 80): the project's game inside the Forge frame. Click to
 * start asks for the build that is live right now and a one-use start link (audit S-03); the
 * framed start page, on the games origin, sets the games pass, backs saves up when the build
 * changed and opens the build. That build keeps running: when a newer one goes live the page
 * says so (on focus and every 10 minutes) and never reloads on its own. Reload asks for a
 * new link.
 */
export function GamePlayPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const id = projectId ? parseInt(projectId, 10) : NaN;
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const games = useGames();
  const narrow = useMediaQuery('(max-width: 767px), (pointer: coarse)');

  const [project, setProject] = useState<ProjectWithFiles | null>(null);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [playAnyway, setPlayAnyway] = useState(false);

  const [build, setBuild] = useState<GameManifest | null>(null);
  const [frame, setFrame] = useState<{ url: string; origin: string | null } | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  const [reloadKey, setReloadKey] = useState(0);
  const [newer, setNewer] = useState<GameManifest | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!Number.isFinite(id)) return;
    let live = true;
    setProjectError(null);
    projectsApi
      .get(id)
      .then((p) => { if (live) setProject(p); })
      .catch((e: unknown) => { if (live) setProjectError(errorMessage(e, "Couldn't open this project")); });
    return () => { live = false; };
  }, [id]);

  const game = project ? games.gameFor(project.github_url) : null;
  const slug = game?.slug ?? null;

  const start = useCallback(async () => {
    if (!slug || !user) return;
    setStarting(true);
    setStartError(null);
    try {
      const m = await gamesApi.manifest(slug);
      const ticket = await gamesApi.ticket(slug, {
        commit: m.commit,
        builtAt: m.builtAt,
        dataName: gameDataName(user.id, slug),
      });
      if (!mounted.current) return;
      setSaveNote(null);
      setNewer(null);
      setStatus('loading');
      setBuild(m);
      setFrame(ticket);
    } catch (e) {
      if (mounted.current) setStartError(errorMessage(e, "Couldn't start the game"));
    } finally {
      if (mounted.current) setStarting(false);
    }
  }, [slug, user]);

  // While a build runs, look for a newer live one on focus and every 10 minutes.
  useEffect(() => {
    if (!build || !slug) return undefined;
    let live = true;
    const check = () => {
      if (document.visibilityState === 'hidden') return;
      gamesApi
        .manifest(slug)
        .then((m) => {
          if (live && isOtherBuild(build, m)) setNewer(m);
        })
        .catch((e: unknown) => logger.debug('ui', 'Game update check failed', e));
    };
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', onVisible);
    const t = window.setInterval(check, GAME_UPDATE_CHECK_MS);
    return () => {
      live = false;
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(t);
    };
  }, [build, slug]);

  const onReady = useCallback(() => setStatus('ready'), []);
  const onStalled = useCallback(() => setStatus((s) => (s === 'ready' ? s : 'stalled')), []);
  const onSaves = useCallback((saves: GameSavesMessage) => setSaveNote(saveNoteFor(saves)), []);
  // A start link works once, so a reload asks for a new one (same build if none is newer).
  const reload = useCallback(() => {
    setReloadKey((k) => k + 1);
    void start();
  }, [start]);

  const back = (
    <Link
      to={`/projects/${projectId ?? ''}`}
      className="inline-flex items-center gap-1 text-sm text-text-muted hover:text-text-primary mb-3"
    >
      <ArrowLeft size={16} /> {project?.title ?? 'Project'}
    </Link>
  );

  let body: React.ReactNode;
  if (projectError) {
    body = <ErrorState title="Couldn't open this project" description={projectError} />;
  } else if (!project || games.loading) {
    body = <div className="text-sm text-text-muted" role="status">Loading…</div>;
  } else if (!game) {
    body = games.error ? (
      <ErrorState title="Couldn't load the games" description={games.error} onRetry={() => void games.refresh()} />
    ) : (
      <EmptyState title="No game for this project yet" description="Its game appears here once the home server has built it." />
    );
  } else if (narrow && !playAnyway) {
    body = (
      <div className="max-w-md mx-auto text-center py-8" data-testid="game-play-on-computer">
        <Monitor size={40} className="mx-auto text-text-muted mb-3" />
        <h1 className="text-lg font-semibold text-text-primary mb-1">Play on a computer</h1>
        <p className="text-sm text-text-secondary mb-2">
          {game.title} needs a mouse, a keyboard and a big screen. Open this page on a computer to play.
        </p>
        {game.live && <p className="text-xs text-text-muted mb-4">{gameBuildLine(game.live)}</p>}
        <Button variant="tonal" onClick={() => setPlayAnyway(true)}>Try it here anyway</Button>
      </div>
    );
  } else {
    const src = build && frame ? frame.url : null;
    const versionManifest = build ?? game.live;
    body = (
      <>
        {newer && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 mb-3 px-3 py-2 rounded-lg bg-tonal text-on-tonal ring-1 ring-inset ring-tonal-border text-sm"
            role="status"
            data-testid="game-update-banner"
          >
            <span>New version ready: save, then reload.</span>
            <Button variant="primary" onClick={() => void start()} loading={starting}>Reload</Button>
          </div>
        )}
        {startError && <p className="text-sm text-error mb-2" role="alert">{startError}</p>}
        {!game.live && !build ? (
          <EmptyState title="No build is live yet" description="The first build is still on its way." />
        ) : (
          <div className="h-[min(75dvh,56.25vw)] min-h-[360px]">
            <GamePlayer
              src={src}
              frameOrigin={frame?.origin ?? null}
              onSaves={onSaves}
              title={game.title}
              versionLine={versionManifest ? gameBuildLine(versionManifest) : null}
              onStart={() => void start()}
              starting={starting}
              reloadKey={reloadKey}
              onReload={reload}
              onReady={onReady}
              onStalled={onStalled}
              overlay={
                status === 'loading' ? (
                  <span>Loading {game.title}…</span>
                ) : status === 'stalled' ? (
                  <span className="flex flex-col items-center gap-2">
                    <span>The game didn't start within a minute.</span>
                    <Button variant="tonal" onClick={reload}>Reload</Button>
                  </span>
                ) : null
              }
            />
          </div>
        )}
        <p className="mt-2 text-xs text-text-muted">
          Saves stay in this browser on this computer. Clearing this site's data deletes them.
          {saveNote ? ` ${saveNote}` : ''}
        </p>
        {isAdmin && <GameBuildsPanel slug={game.slug} onChanged={() => void games.refresh()} />}
      </>
    );
  }

  return (
    <AppShell>
      <div className="max-w-6xl mx-auto p-4 sm:p-6" data-testid="game-play-page">
        {back}
        {body}
      </div>
    </AppShell>
  );
}
