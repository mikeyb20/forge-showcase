import { useCallback, useEffect, useRef, useState } from 'react';
import { sessionsApi, usersApi, errorMessage, formatBytes } from '@forge/sdk';
import type { User } from '@forge/sdk';
import { PageHeader } from '../../ui/PageHeader.tsx';
import { Spinner } from '../../common/Spinner.tsx';
import { useAuth } from '../../../hooks/useAuth.ts';
import { logger } from '../../../utils/logger.ts';
import { Avatar } from '../../ui/Avatar.tsx';

function formatDate(value: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

const SEARCH_DEBOUNCE_MS = 300;

function useAdminUsers(search: string) {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<{ created_at: string; id: number } | undefined>();
  const [busyId, setBusyId] = useState<number | null>(null);
  // Typing fires several searches; only the latest one may write the list.
  const requestSeq = useRef(0);

  const load = useCallback(
    async (cursor?: { created_at: string; id: number }) => {
      const seq = ++requestSeq.current;
      setError(null);
      try {
        const result = await usersApi.listUsers(
          cursor ? { cursor_created_at: cursor.created_at, cursor_id: cursor.id } : undefined,
          search || undefined,
        );
        if (seq !== requestSeq.current) return;
        setUsers((prev) => (cursor ? [...prev, ...result.items] : result.items));
        setNextCursor(result.has_more ? result.next_cursor : undefined);
      } catch (e) {
        if (seq !== requestSeq.current) return;
        logger.warn('api', 'Failed to load users', e);
        setError(errorMessage(e, 'Failed to load users'));
      } finally {
        setLoading(false);
      }
    },
    [search],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const setRole = useCallback(async (id: number, role: 'admin' | 'member') => {
    setBusyId(id);
    setError(null);
    try {
      const updated = await usersApi.updateUser(id, { role });
      setUsers((prev) => prev.map((u) => (u.id === id ? updated : u)));
    } catch (e) {
      logger.warn('api', 'Failed to update user role', e);
      setError(errorMessage(e, 'Failed to update user role'));
    } finally {
      setBusyId(null);
    }
  }, []);

  const remove = useCallback(async (id: number) => {
    if (!window.confirm('Delete this user? This cannot be undone.')) return;
    setBusyId(id);
    setError(null);
    try {
      await usersApi.deleteUser(id);
      setUsers((prev) => prev.filter((u) => u.id !== id));
    } catch (e) {
      logger.warn('api', 'Failed to delete user', e);
      setError(errorMessage(e, 'Failed to delete user'));
    } finally {
      setBusyId(null);
    }
  }, []);

  const [notice, setNotice] = useState<string | null>(null);

  // Lost phone: turn off the user's two-step login and sign them out everywhere.
  const resetTwoStep = useCallback(async (u: User) => {
    if (!window.confirm(`Turn off two-step login for ${u.username} and sign them out everywhere?`)) return;
    setBusyId(u.id);
    setError(null);
    try {
      await sessionsApi.resetTwoStep(u.id);
      setUsers((prev) => prev.map((x) => (x.id === u.id ? { ...x, twoStepEnabled: false } : x)));
      setNotice(`Two-step login is off for ${u.username}. They can sign in with their password and turn it on again.`);
    } catch (e) {
      logger.warn('api', 'Failed to reset two-step login', e);
      setError(errorMessage(e, 'Failed to reset two-step login'));
    } finally {
      setBusyId(null);
    }
  }, []);

  const signOut = useCallback(async (u: User) => {
    setBusyId(u.id);
    setError(null);
    try {
      const n = await sessionsApi.revokeUser(u.id);
      setNotice(`Signed ${u.username} out of ${n} session${n === 1 ? '' : 's'}.`);
    } catch (e) {
      logger.warn('api', 'Failed to sign user out', e);
      setError(errorMessage(e, 'Failed to sign the user out'));
    } finally {
      setBusyId(null);
    }
  }, []);

  return {
    users,
    loading,
    error,
    notice,
    busyId,
    hasMore: nextCursor != null,
    loadMore: () => void load(nextCursor),
    setRole,
    remove,
    resetTwoStep,
    signOut,
  };
}

function StorageBar({ used, quota }: { used: number; quota: number }) {
  const pct = quota > 0 ? Math.min(100, Math.round((used / quota) * 100)) : 0;
  const label = quota > 0 ? `${formatBytes(used)} of ${formatBytes(quota)}` : formatBytes(used);
  return (
    <div title={label} aria-label={`Storage ${label}`} role="img" className="w-28">
      <div className="h-1.5 rounded-full bg-surface-tertiary overflow-hidden">
        <div className={`h-full ${pct >= 90 ? 'bg-error' : 'bg-accent'}`} style={{ width: `${pct}%` }} />
      </div>
      <div className="mt-1 text-xs text-text-muted tabular-nums">{formatBytes(used)}</div>
    </div>
  );
}

function RoleBadge({ role, twoStep }: { role: User['role']; twoStep?: boolean | undefined }) {
  return (
    <span className="inline-flex items-center gap-1">
    <span
      className={`px-2 py-0.5 rounded-full text-xs font-medium ${
        role === 'admin' ? 'bg-accent-muted text-accent' : 'bg-surface-tertiary text-text-secondary'
      }`}
    >
      {role}
    </span>
    {twoStep && (
      <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-surface-tertiary text-text-secondary" title="Two-step login on">
        2-step
      </span>
    )}
    </span>
  );
}

interface RowActionsProps {
  user: User;
  isSelf: boolean;
  busy: boolean;
  onRole: () => void;
  onDelete: () => void;
  onSignOut: () => void;
  onResetTwoStep: () => void;
}

/**
 * The row's actions menu: role change, sign out everywhere, two-step reset (only when it is on)
 * and delete (delete and reset keep a confirm step).
 */
function UserActions({ user, isSelf, busy, onRole, onDelete, onSignOut, onResetTwoStep }: RowActionsProps) {
  const ref = useRef<HTMLDetailsElement>(null);
  const run = (fn: () => void) => () => {
    ref.current?.removeAttribute('open');
    fn();
  };
  return (
    <details ref={ref} className="relative">
      <summary
        aria-label={`Actions for ${user.username}`}
        className="list-none cursor-pointer select-none px-2 py-1 rounded-md text-text-secondary hover:text-text-primary hover:bg-surface-tertiary [&::-webkit-details-marker]:hidden"
      >
        ⋯
      </summary>
      <div className="absolute right-0 z-10 mt-1 w-40 rounded-md border border-border-default bg-surface-secondary shadow-lg py-1">
        <button
          type="button"
          disabled={busy || isSelf}
          onClick={run(onRole)}
          title={isSelf ? 'You cannot change your own role' : undefined}
          className="block w-full text-left px-3 py-1.5 text-sm text-text-primary hover:bg-surface-tertiary disabled:opacity-40"
        >
          {user.role === 'admin' ? 'Make member' : 'Make admin'}
        </button>
        <button
          type="button"
          disabled={busy || isSelf}
          onClick={run(onSignOut)}
          title={isSelf ? 'Use Settings > Account to sign yourself out everywhere' : undefined}
          className="block w-full text-left px-3 py-1.5 text-sm text-text-primary hover:bg-surface-tertiary disabled:opacity-40"
        >
          Sign out everywhere
        </button>
        {user.twoStepEnabled && (
          <button
            type="button"
            disabled={busy || isSelf}
            onClick={run(onResetTwoStep)}
            title={isSelf ? 'Turn your own two-step login off in Settings > Account' : undefined}
            className="block w-full text-left px-3 py-1.5 text-sm text-text-primary hover:bg-surface-tertiary disabled:opacity-40"
          >
            Reset two-step
          </button>
        )}
        <button
          type="button"
          disabled={busy || isSelf}
          onClick={run(onDelete)}
          title={isSelf ? 'You cannot delete yourself' : undefined}
          className="block w-full text-left px-3 py-1.5 text-sm text-error hover:bg-error/10 disabled:opacity-40"
        >
          Delete
        </button>
      </div>
    </details>
  );
}

function NameCell({ u }: { u: User }) {
  const name = u.displayName || u.username;
  return (
    <div className="flex items-center gap-3 min-w-0">
      <Avatar name={name} avatarPath={u.avatarPath} userId={u.id} size="md" decorative />
      <div className="min-w-0">
        <div className="font-medium text-text-primary truncate">{name}</div>
        <div className="text-xs text-text-muted truncate">@{u.username}</div>
      </div>
    </div>
  );
}

export function UsersSection() {
  const { user: currentUser } = useAuth();
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSearch(query.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]);
  const { users, loading, error, notice, busyId, hasMore, loadMore, setRole, remove, resetTwoStep, signOut } =
    useAdminUsers(search);

  const actionsFor = (u: User) => (
    <UserActions
      user={u}
      isSelf={currentUser?.id === u.id}
      busy={busyId === u.id}
      onRole={() => void setRole(u.id, u.role === 'admin' ? 'member' : 'admin')}
      onDelete={() => void remove(u.id)}
      onSignOut={() => void signOut(u)}
      onResetTwoStep={() => void resetTwoStep(u)}
    />
  );

  return (
    <div>
      <PageHeader
        level={2}
        title="Users"
        purpose="Everyone with an account: their role, when they were last here and how much storage they use."
      />
      <div className="mb-4">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by name or email"
          aria-label="Search users"
          className="w-full sm:w-80 bg-surface-secondary border border-border-default rounded-md px-3 py-2 text-sm text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
        />
      </div>
      {notice && !error && (
        <div role="status" className="mb-4 p-3 rounded-md border border-border-default bg-surface-secondary text-text-secondary text-sm">
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" className="mb-4 p-3 rounded-md border border-error/40 bg-error/10 text-error text-sm">
          {error}
        </div>
      )}
      {loading ? (
        <Spinner />
      ) : users.length === 0 ? (
        <div className="text-text-secondary text-sm py-8 text-center">
          {search ? `No users match "${search}".` : 'No users found.'}
        </div>
      ) : (
        <>
          <div className="hidden lg:block rounded-lg border border-border-default bg-surface-secondary">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-text-muted border-b border-border-default">
                  <th scope="col" className="px-4 py-2.5 font-medium">User</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Email</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Role</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Joined</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Last active</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">Storage</th>
                  <th scope="col" className="px-4 py-2.5"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id} className="border-b border-border-subtle last:border-b-0">
                    <td className="px-4 py-3 max-w-56"><NameCell u={u} /></td>
                    <td className="px-4 py-3 text-text-secondary truncate max-w-56">{u.email}</td>
                    <td className="px-4 py-3"><RoleBadge role={u.role} twoStep={u.twoStepEnabled} /></td>
                    <td className="px-4 py-3 text-text-secondary whitespace-nowrap">{formatDate(u.createdAt)}</td>
                    <td className="px-4 py-3 text-text-secondary whitespace-nowrap">{formatDate(u.lastActive)}</td>
                    <td className="px-4 py-3"><StorageBar used={u.storageUsedBytes} quota={u.storageQuotaBytes} /></td>
                    <td className="px-2 py-3 text-right">{actionsFor(u)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="lg:hidden space-y-2" aria-label="Users">
            {users.map((u) => (
              <li key={u.id} className="bg-surface-secondary rounded-lg border border-border-default p-4">
                <div className="flex items-start gap-3">
                  <div className="flex-1 min-w-0"><NameCell u={u} /></div>
                  <RoleBadge role={u.role} twoStep={u.twoStepEnabled} />
                  {actionsFor(u)}
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                  <div className="col-span-2 min-w-0">
                    <dt className="text-text-muted">Email</dt>
                    <dd className="text-text-secondary truncate">{u.email}</dd>
                  </div>
                  <div>
                    <dt className="text-text-muted">Joined</dt>
                    <dd className="text-text-secondary">{formatDate(u.createdAt)}</dd>
                  </div>
                  <div>
                    <dt className="text-text-muted">Last active</dt>
                    <dd className="text-text-secondary">{formatDate(u.lastActive)}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-text-muted mb-1">Storage</dt>
                    <dd><StorageBar used={u.storageUsedBytes} quota={u.storageQuotaBytes} /></dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        </>
      )}
      {hasMore && !loading && (
        <div className="mt-4 text-center">
          <button
            type="button"
            onClick={loadMore}
            className="px-4 py-2 rounded-md border border-border-default text-text-secondary hover:text-text-primary text-sm"
          >
            Load more
          </button>
        </div>
      )}
    </div>
  );
}
