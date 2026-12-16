import { Library } from 'lucide-react';

/** AC-262: kiwix-serve isn't reachable at /kiwix/. The rest of Forge carries on. */
export function LibraryNotSetUp({ oldPath }: { oldPath: boolean }) {
  return (
    <div className="flex justify-center px-4 py-12">
      <div role="alert" className="w-full max-w-lg bg-surface-secondary border border-border-default rounded-xl p-6 text-text-primary">
        <div className="flex items-center gap-3 mb-3">
          <Library className="w-6 h-6 text-accent" aria-hidden="true" />
          <h2 className="text-xl font-semibold">Library is not set up</h2>
        </div>
        {oldPath ? (
          <p className="text-sm text-text-secondary mb-3">
            The offline library is still published at the old <code>/library/</code> address. Move it to{' '}
            <code>/kiwix/</code> with the box change in <code>docs/offline.md</code> and this page will show it.
          </p>
        ) : (
          <p className="text-sm text-text-secondary mb-3">
            The offline library (<code>kiwix-serve</code>) is not answering at <code>/kiwix/</code> on this server.
          </p>
        )}
        <p className="text-sm text-text-secondary">
          To set it up, follow <code>docs/offline.md</code> in the Forge repository. Everything else in Forge
          works without it.
        </p>
      </div>
    </div>
  );
}
