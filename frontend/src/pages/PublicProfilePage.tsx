import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { usersApi } from '@forge/sdk';
import type { PublicUser } from '@forge/sdk';
import type { Project } from '@forge/sdk';
import { AppShell } from '../components/layout/AppShell.tsx';
import { ProfileDisplay } from '../components/profile/ProfileDisplay.tsx';
import { ActivityFeed } from '../components/activity/ActivityFeed.tsx';
import { ProjectCard } from '../components/projects/ProjectCard.tsx';
import { Spinner } from '../components/common/Spinner.tsx';
import { logger } from '../utils/logger.ts';

interface FetchState {
  username: string;
  user: PublicUser | null;
  error: 'not_found' | null;
  done: boolean;
}

export function PublicProfilePage() {
  const { username } = useParams<{ username: string }>();
  const navigate = useNavigate();
  const [fetchState, setFetchState] = useState<FetchState | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);

  // Derive loading/notFound from fetchState — no synchronous setState in effect
  const loading = !!username && (!fetchState || fetchState.username !== username || !fetchState.done);
  const notFound = fetchState !== null && fetchState.username === username
    && fetchState.done && fetchState.error === 'not_found';
  const user = fetchState !== null && fetchState.username === username
    && fetchState.done && !fetchState.error ? fetchState.user : null;

  useEffect(() => {
    if (!username) return;

    let cancelled = false;

    usersApi.getPublicProfileByUsername(username)
      .then(u => {
        if (!cancelled) setFetchState({ username, user: u, error: null, done: true });
      })
      .catch(() => {
        if (!cancelled) setFetchState({ username, user: null, error: 'not_found', done: true });
      });

    return () => { cancelled = true; };
  }, [username]);

  // Load featured projects
  useEffect(() => {
    if (!username) return;

    let cancelled = false;

    usersApi.getPublicProfileProjects(username)
      .then((data) => {
        if (!cancelled) setProjects(data);
      })
      .catch((e) => {
        logger.debug('ui', 'Failed to load public projects', e);
      });

    return () => { cancelled = true; };
  }, [username]);

  return (
    <AppShell>
      <div className="p-6 max-w-2xl mx-auto">
        {loading && (
          <div className="flex justify-center py-12">
            <Spinner size="lg" />
          </div>
        )}

        {notFound && (
          <div className="text-center py-12">
            <p className="text-text-secondary">User not found</p>
          </div>
        )}

        {!loading && !notFound && user && (
          <>
            <ProfileDisplay user={user} isOwnProfile={false} />

            {/* Featured Projects */}
            {projects.length > 0 && (
              <div className="mt-8">
                <h2 className="text-lg font-semibold text-text-primary mb-4">Featured Projects</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {projects.map((project) => (
                    <ProjectCard
                      key={project.id}
                      project={project}
                      onClick={(id) => navigate(`/projects/${id}`)}
                    />
                  ))}
                </div>
              </div>
            )}

            <div className="mt-8">
              <h2 className="text-lg font-semibold text-text-primary mb-4">Recent Activity</h2>
              <ActivityFeed scope="user" userId={user.id} />
            </div>
          </>
        )}
      </div>
    </AppShell>
  );
}
