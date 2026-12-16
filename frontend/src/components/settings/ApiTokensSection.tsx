import { useCallback, useEffect, useState } from 'react';
import {
  API_TOKEN_DEFAULT_EXPIRY_DAYS,
  API_TOKEN_EXPIRY_DAYS,
  API_TOKEN_NAME_MAX,
  API_TOKEN_SCOPES,
  errorMessage,
  tokensApi,
} from '@forge/sdk';
import type { ApiToken, ApiTokenScope } from '@forge/sdk';
import { AlertBanner } from '../common/AlertBanner.tsx';
import { Button } from '../ui/Button.tsx';
import { Input } from '../ui/Input.tsx';
import { Modal } from '../ui/Modal.tsx';
import { tokenNameError } from './tokenName.ts';

/** What each scope lets a token do (F-09, docs/api_reference.md "API tokens"). */
const SCOPE_HELP: Record<ApiTokenScope, string> = {
  'notes:read': 'List, search and read your notes and tags',
  'inbox:write': 'Add notes to your inbox',
};

const PAGE_SIZE = 50;

function expiryLabel(days: number): string {
  return days === 365 ? '1 year' : `${days} days`;
}

function isExpired(token: ApiToken): boolean {
  if (!token.expiresAt) return false;
  const t = new Date(token.expiresAt).getTime();
  return !Number.isNaN(t) && t <= Date.now();
}

function formatWhen(iso: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function useTokens() {
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    setError('');
    try {
      const page = await tokensApi.list({ limit: PAGE_SIZE });
      setTokens(page.tokens);
      setNextCursor(page.hasMore ? page.nextCursor : null);
    } catch (e) {
      setError(errorMessage(e, 'Could not load your API tokens.'));
    } finally {
      setLoading(false);
    }
  }, []);

  const loadMore = useCallback(async () => {
    if (!nextCursor) return;
    try {
      const page = await tokensApi.list({ limit: PAGE_SIZE, cursor: nextCursor });
      setTokens((prev) => [...prev, ...page.tokens]);
      setNextCursor(page.hasMore ? page.nextCursor : null);
    } catch (e) {
      setError(errorMessage(e, 'Could not load more tokens.'));
    }
  }, [nextCursor]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { tokens, hasMore: nextCursor !== null, loading, error, refresh, loadMore };
}

/**
 * Settings > Account > API tokens (F-08: AC-30, AC-35). Lists the caller's
 * tokens, creates one (the secret is shown once, then only held in this
 * dialog's state until it closes) and revokes with an inline confirm.
 * Revoked tokens are hidden behind a "Show revoked" toggle.
 */
export function ApiTokensSection() {
  const { tokens, hasMore, loading, error, refresh, loadMore } = useTokens();
  const [createOpen, setCreateOpen] = useState(false);
  const [showRevoked, setShowRevoked] = useState(false);

  const active = tokens.filter((t) => !t.revokedAt);
  const revoked = tokens.filter((t) => t.revokedAt);
  const shown = showRevoked ? tokens : active;

  return (
    <section
      aria-labelledby="api-tokens-heading"
      className="bg-surface-secondary rounded-lg border border-border-default p-6 space-y-4"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 id="api-tokens-heading" className="text-lg font-medium text-text-primary mb-1">
            API tokens
          </h3>
          <p className="text-sm text-text-secondary">
            Let a script, such as Claude on homebox, read your notes or add to your inbox.
            A token can't do anything else. See docs/claude-access.md.
          </p>
        </div>
        <Button className="shrink-0" onClick={() => setCreateOpen(true)}>
          New token
        </Button>
      </div>

      {error && (
        <div className="space-y-2">
          <AlertBanner type="error" message={error} />
          <Button variant="secondary" onClick={() => void refresh()}>
            Retry
          </Button>
        </div>
      )}

      {loading ? (
        <p className="text-sm text-text-muted">Loading tokens…</p>
      ) : (
        <>
          {shown.length === 0 && !error && (
            <p className="text-sm text-text-muted">No active tokens.</p>
          )}
          {shown.length > 0 && (
            <ul className="divide-y divide-border-default border border-border-default rounded-md">
              {shown.map((t) => (
                <TokenRow key={t.id} token={t} onRevoked={() => void refresh()} />
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            {hasMore && (
              <Button variant="ghost" onClick={() => void loadMore()}>
                Show more
              </Button>
            )}
            {revoked.length > 0 && (
              <Button variant="ghost" onClick={() => setShowRevoked((v) => !v)}>
                {showRevoked ? 'Hide revoked' : `Show revoked (${revoked.length})`}
              </Button>
            )}
          </div>
        </>
      )}

      <CreateTokenDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => void refresh()}
      />
    </section>
  );
}

function TokenRow({ token, onRevoked }: { token: ApiToken; onRevoked: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [error, setError] = useState('');

  async function revoke() {
    setRevoking(true);
    setError('');
    try {
      await tokensApi.revoke(token.id);
      setConfirming(false);
      onRevoked();
    } catch (e) {
      setError(errorMessage(e, 'Could not revoke the token.'));
    } finally {
      setRevoking(false);
    }
  }

  const isRevoked = token.revokedAt !== null;
  const expired = !isRevoked && isExpired(token);

  return (
    <li className="p-3 space-y-2" data-testid={`token-${token.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className={`font-medium ${isRevoked ? 'text-text-muted line-through' : 'text-text-primary'}`}>
              {token.name}
            </span>
            {isRevoked && (
              <span className="text-xs rounded px-1.5 py-0.5 bg-surface-tertiary text-text-muted">
                Revoked
              </span>
            )}
            {expired && (
              <span className="text-xs rounded px-1.5 py-0.5 bg-error/10 text-error">Expired</span>
            )}
          </div>
          <div className="text-xs text-text-muted font-mono">{token.tokenPrefix}…</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {token.scopes.map((s) => (
              <span
                key={s}
                className="text-xs rounded px-1.5 py-0.5 bg-surface-tertiary text-text-secondary font-mono"
              >
                {s}
              </span>
            ))}
          </div>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-2 text-xs text-text-secondary">
            <dt>Created</dt>
            <dd>{formatWhen(token.createdAt)}</dd>
            <dt>Last used</dt>
            <dd>{formatWhen(token.lastUsedAt)}</dd>
            {!isRevoked && (
              <>
                <dt>Expires</dt>
                <dd>
                  {token.expiresAt
                    ? formatWhen(token.expiresAt)
                    : 'No expiry (made before tokens expired; replace it with a new one)'}
                </dd>
              </>
            )}
            {isRevoked && (
              <>
                <dt>Revoked</dt>
                <dd>{formatWhen(token.revokedAt)}</dd>
              </>
            )}
          </dl>
        </div>
        {!isRevoked && !confirming && (
          <Button
            variant="danger"
            aria-label={`Revoke ${token.name}`}
            onClick={() => setConfirming(true)}
          >
            Revoke
          </Button>
        )}
      </div>
      {confirming && (
        <div
          role="group"
          aria-label={`Confirm revoking ${token.name}`}
          className="rounded-md border border-error/30 bg-error/10 p-3 space-y-2"
        >
          <p className="text-sm text-text-primary">
            Revoke “{token.name}”? Anything using it stops working at once. This can't be undone.
          </p>
          <div className="flex gap-2">
            <Button variant="danger" loading={revoking} onClick={() => void revoke()}>
              Yes, revoke
            </Button>
            <Button variant="secondary" disabled={revoking} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {error && <AlertBanner type="error" message={error} />}
    </li>
  );
}

function CreateTokenDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<ApiTokenScope[]>(['notes:read']);
  const [expiresInDays, setExpiresInDays] = useState(API_TOKEN_DEFAULT_EXPIRY_DAYS);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // The secret lives only here, and only until the dialog closes (AC-30).
  const [secret, setSecret] = useState<string | null>(null);
  const [copyNote, setCopyNote] = useState('');

  const close = useCallback(() => {
    setName('');
    setScopes(['notes:read']);
    setExpiresInDays(API_TOKEN_DEFAULT_EXPIRY_DAYS);
    setError('');
    setSecret(null);
    setCopyNote('');
    onClose();
  }, [onClose]);

  function toggleScope(scope: ApiTokenScope, on: boolean) {
    setScopes((prev) =>
      on ? API_TOKEN_SCOPES.filter((s) => s === scope || prev.includes(s))
         : prev.filter((s) => s !== scope));
    setError('');
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const nameError = tokenNameError(name);
    if (nameError) { setError(nameError); return; }
    if (scopes.length === 0) { setError('Pick at least one scope.'); return; }
    setSubmitting(true);
    setError('');
    try {
      const res = await tokensApi.create({ name: name.trim(), scopes, expiresInDays });
      setSecret(res.secret);
      onCreated();
    } catch (err) {
      setError(errorMessage(err, 'Could not create the token.'));
    } finally {
      setSubmitting(false);
    }
  }

  async function copy() {
    if (!secret) return;
    try {
      if (!navigator.clipboard) throw new Error('no clipboard');
      await navigator.clipboard.writeText(secret);
      setCopyNote('Copied.');
    } catch {
      setCopyNote("Couldn't copy. Select the token above and copy it by hand.");
    }
  }

  if (secret) {
    return (
      <Modal
        open={open}
        onClose={close}
        title="Token created"
        footer={<Button onClick={close}>Done</Button>}
      >
        <div className="space-y-3">
          <p className="text-sm text-text-secondary">
            Copy it now. Forge shows it once and can't show it again; if you lose it, revoke it
            and make a new one.
          </p>
          <Input
            id="api-token-secret"
            label="Token"
            readOnly
            value={secret}
            className="font-mono text-sm"
            onFocus={(e) => e.currentTarget.select()}
          />
          <div className="flex items-center gap-3">
            <Button variant="secondary" onClick={() => void copy()}>
              Copy
            </Button>
            {copyNote && (
              <span className="text-sm text-text-secondary" role="status">
                {copyNote}
              </span>
            )}
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open={open} onClose={close} title="New API token">
      <form onSubmit={(e) => void submit(e)} className="space-y-4" noValidate>
        {error && <AlertBanner type="error" message={error} />}
        <Input
          id="api-token-name"
          label="Name"
          placeholder="claude"
          autoComplete="off"
          value={name}
          onChange={(e) => { setName(e.target.value); setError(''); }}
        />
        <p className="text-xs text-text-muted -mt-2">
          Notes it adds show the source token:{name.trim() || 'name'}. Up to {API_TOKEN_NAME_MAX} characters.
        </p>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-text-secondary mb-1">Scopes</legend>
          {API_TOKEN_SCOPES.map((s) => (
            <div key={s} className="flex items-start gap-2">
              <input
                type="checkbox"
                id={`api-token-scope-${s}`}
                checked={scopes.includes(s)}
                onChange={(e) => toggleScope(s, e.target.checked)}
                className="mt-1 rounded border-border-default"
              />
              <label htmlFor={`api-token-scope-${s}`} className="text-sm text-text-secondary">
                <span className="font-mono text-text-primary">{s}</span> · {SCOPE_HELP[s]}
              </label>
            </div>
          ))}
        </fieldset>
        <div>
          <label htmlFor="api-token-expiry" className="block text-sm font-medium text-text-secondary mb-1">
            Expires after
          </label>
          <select
            id="api-token-expiry"
            value={expiresInDays}
            onChange={(e) => setExpiresInDays(Number(e.target.value))}
            className="rounded-md border border-border-default bg-surface-primary px-2 py-1 text-sm text-text-primary"
          >
            {API_TOKEN_EXPIRY_DAYS.map((d) => (
              <option key={d} value={d}>{expiryLabel(d)}</option>
            ))}
          </select>
          <p className="text-xs text-text-muted mt-1">
            After that the token stops working and you make a new one.
          </p>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" loading={submitting}>
            Create token
          </Button>
        </div>
      </form>
    </Modal>
  );
}
