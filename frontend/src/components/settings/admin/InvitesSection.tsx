import { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { invitesApi, errorMessage } from '@forge/sdk';
import type { Invite } from '@forge/sdk';
import { Button } from '../../ui/Button.tsx';
import { PageHeader } from '../../ui/PageHeader.tsx';
import { Spinner } from '../../common/Spinner.tsx';
import { logger } from '../../../utils/logger.ts';

const DEFAULT_EXPIRY_HOURS = 168; // 7 days

function qrPayload(code: string): string {
  return JSON.stringify({ v: 1, url: window.location.origin, invite: code });
}

function formatDateTime(value: string | null): string {
  if (!value) return 'No expiry';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString();
}

async function copyToClipboard(code: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(code);
  } catch (e) {
    logger.warn('ui', 'Clipboard write failed', e);
  }
}

function useInvites() {
  const [invites, setInvites] = useState<Invite[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const result = await invitesApi.list(undefined, 50);
      setInvites(result.items);
    } catch (e) {
      logger.warn('api', 'Failed to load invites', e);
      setError(errorMessage(e, 'Failed to load invites'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const generate = useCallback(async () => {
    setCreating(true);
    setError(null);
    try {
      await invitesApi.create({ expiresInHours: DEFAULT_EXPIRY_HOURS });
      await refresh();
    } catch (e) {
      logger.warn('api', 'Failed to create invite', e);
      setError(errorMessage(e, 'Failed to create invite'));
    } finally {
      setCreating(false);
    }
  }, [refresh]);

  const remove = useCallback(async (id: number) => {
    if (!window.confirm('Delete this invite?')) return;
    setError(null);
    try {
      await invitesApi.remove(id);
      setInvites(prev => prev.filter(i => i.id !== id));
    } catch (e) {
      logger.warn('api', 'Failed to delete invite', e);
      setError(errorMessage(e, 'Failed to delete invite'));
    }
  }, []);

  return { invites, loading, creating, error, generate, remove };
}

interface InviteCardProps {
  invite: Invite;
  onDelete: (id: number) => void;
  onCopyCode: (code: string) => void;
}

function InviteCard({ invite, onDelete, onCopyCode }: InviteCardProps) {
  return (
    <li className="bg-surface-secondary rounded-lg border border-border-default p-4 flex gap-4">
      <div className="w-32 h-32 shrink-0 bg-white p-2 rounded">
        <QRCodeSVG value={qrPayload(invite.code)} size={112} level="M" />
      </div>
      <div className="flex-1 min-w-0 space-y-1">
        <div className="flex items-center gap-2">
          <code className="font-mono text-sm text-text-primary break-all">{invite.code}</code>
          <button
            type="button"
            onClick={() => onCopyCode(invite.code)}
            className="px-2 py-1 text-xs rounded-md border border-border-default text-text-secondary hover:text-text-primary"
          >
            Copy
          </button>
        </div>
        <p className="text-text-secondary text-sm">
          Created {formatDateTime(invite.createdAt)}
          {invite.createdByName ? ' by ' + invite.createdByName : ''}
        </p>
        <p className="text-text-secondary text-sm">
          {invite.usedBy != null
            ? 'Used' + (invite.usedByName ? ' by ' + invite.usedByName : '')
            : 'Expires ' + formatDateTime(invite.expiresAt)}
        </p>
      </div>
      {invite.usedBy == null && (
        <button
          type="button"
          onClick={() => onDelete(invite.id)}
          className="self-start px-3 py-1 text-sm rounded-md text-error hover:bg-error/10"
        >
          Delete
        </button>
      )}
    </li>
  );
}

/** Settings > Admin > Invites (was /admin/invites, fix items 56-57): sign-up codes for new users. */
export function InvitesSection() {
  const { invites, loading, creating, error, generate, remove } = useInvites();

  return (
    <div className="max-w-4xl">
      <PageHeader
        level={2}
        title="Invites"
        purpose="Codes that let someone make an account here. Each code works once."
        actions={
          <Button className="text-sm" onClick={() => void generate()} disabled={creating}>
            {creating ? 'Generating…' : 'Generate invite'}
          </Button>
        }
      />
      {error && (
        <div role="alert" className="mb-4 p-3 rounded-md border border-error/40 bg-error/10 text-error text-sm">
          {error}
        </div>
      )}
      {loading ? (
        <Spinner />
      ) : invites.length === 0 ? (
        <div className="text-text-secondary text-sm py-8 text-center">
          No invites yet. Click "Generate invite" to create one.
        </div>
      ) : (
        <ul className="space-y-4">
          {invites.map(invite => (
            <InviteCard
              key={invite.id}
              invite={invite}
              onDelete={(id) => void remove(id)}
              onCopyCode={copyToClipboard}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
