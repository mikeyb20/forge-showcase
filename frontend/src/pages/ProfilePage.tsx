import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth.ts';
import { usersApi } from '@forge/sdk';
import { ApiError } from '@forge/sdk';
import type { PublicUser } from '@forge/sdk';
import { AppShell } from '../components/layout/AppShell.tsx';
import { ProfileDisplay } from '../components/profile/ProfileDisplay.tsx';
import { Spinner } from '../components/common/Spinner.tsx';

interface FetchState {
  id: string;
  user: PublicUser | null;
  error: 'not_found' | 'other' | null;
  done: boolean;
}

export function ProfilePage() {
  const { id } = useParams<{ id?: string }>();
  const { user: currentUser } = useAuth();
  const [fetchState, setFetchState] = useState<FetchState | null>(null);

  const isOwnProfile = !id || (currentUser && Number(id) === currentUser.id);

  // Derive loading/notFound from fetchState — no synchronous setState in effect
  const loading = !isOwnProfile && !!id && (!fetchState || fetchState.id !== id || !fetchState.done);
  const notFound = fetchState !== null && fetchState.id === id && fetchState.done && fetchState.error === 'not_found';
  const fetchError = fetchState !== null && fetchState.id === id && fetchState.done && fetchState.error === 'other';
  const publicUser = fetchState !== null && fetchState.id === id && fetchState.done && !fetchState.error
    ? fetchState.user : null;

  useEffect(() => {
    if (isOwnProfile || !id) return;

    let cancelled = false;

    usersApi.getPublicProfile(Number(id))
      .then(user => {
        if (!cancelled) setFetchState({ id, user, error: null, done: true });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const isNotFound = err instanceof ApiError && err.status === 404;
        setFetchState({ id, user: null, error: isNotFound ? 'not_found' : 'other', done: true });
      });

    return () => { cancelled = true; };
  }, [id, isOwnProfile]);

  return (
    <AppShell>
      <div className="p-6 max-w-2xl mx-auto">
        <h1 className="sr-only">Profile</h1>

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

        {fetchError && (
          <div className="text-center py-12">
            <p className="text-error">Failed to load profile. Please try again later.</p>
          </div>
        )}

        {!loading && !notFound && !fetchError && isOwnProfile && currentUser && (
          <ProfileDisplay user={currentUser} isOwnProfile />
        )}

        {!loading && !notFound && !fetchError && !isOwnProfile && publicUser && (
          <ProfileDisplay user={publicUser} isOwnProfile={false} />
        )}
      </div>
    </AppShell>
  );
}
