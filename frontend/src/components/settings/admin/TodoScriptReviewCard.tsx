import { useCallback, useEffect, useState } from 'react';
import { ApiError, todoScriptApi } from '@forge/sdk';
import type { TodoScriptReview } from '@forge/sdk';
import { AlertBanner } from '../../common/AlertBanner.tsx';
import { SubmitButton } from '../../common/SubmitButton.tsx';
import { FormField } from '../../auth/FormField.tsx';

function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 429) return 'Too many attempts. Please try again later.';
    return err.message;
  }
  return 'Something went wrong. Please try again.';
}

/**
 * Audit S-01: Forge runs the automation repo's scripts/todos.py only in versions this server
 * trusts. When the repo has a new one, to-do sync pauses and this card asks an admin to look at
 * the commit and approve it with their password and a two-step code. Shows nothing otherwise
 * (and nothing on a server without the to-do clone, where the route doesn't exist).
 */
export function TodoScriptReviewCard() {
  const [review, setReview] = useState<TodoScriptReview | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [approved, setApproved] = useState(false);

  const load = useCallback(() => {
    todoScriptApi.review().then(setReview, () => setReview(null));
  }, []);
  useEffect(load, [load]);

  if (approved) {
    return (
      <div className="mb-6">
        <AlertBanner type="success" message="Approved. To-do sync is running again." />
      </div>
    );
  }
  if (!review) return null;

  const missing = review.sha256 === 'missing';
  const onApprove = (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    todoScriptApi
      .approve(review.sha256, password, code.trim())
      .then(
        () => {
          setApproved(true);
          setReview(null);
        },
        (err: unknown) => {
          setError(errorText(err));
          if (err instanceof ApiError && err.status === 409) load();
        },
      )
      .finally(() => {
        setBusy(false);
        setPassword('');
        setCode('');
      });
  };

  return (
    <section
      data-testid="todo-script-review"
      aria-labelledby="todo-script-review-heading"
      className="mb-6 rounded-lg border border-warning/50 bg-warning/10 p-4 space-y-3"
    >
      <h3 id="todo-script-review-heading" className="text-base font-medium text-text-primary">
        To-do sync is paused: new to-do script
      </h3>
      <p className="text-sm text-text-secondary">
        {missing
          ? "The automation repo no longer has scripts/todos.py. Sync stays paused until it is back in a version this server trusts."
          : 'The automation repo has a new version of scripts/todos.py. Forge runs it on this server, so it waits for you. Read the change first; approve only if you made it or expected it.'}
      </p>
      <dl className="text-xs font-mono text-text-secondary space-y-1 break-all">
        <div>
          <dt className="inline">Commit: </dt>
          <dd className="inline">
            {review.commitUrl ? (
              <a href={review.commitUrl} target="_blank" rel="noopener noreferrer" className="text-accent underline">
                {review.commit}
              </a>
            ) : (
              (review.commit ?? 'unknown')
            )}
          </dd>
        </div>
        <div>
          <dt className="inline">sha256: </dt>
          <dd className="inline">{review.sha256}</dd>
        </div>
      </dl>
      {error && <AlertBanner type="error" message={error} />}
      {!missing && (
        <form onSubmit={onApprove} className="space-y-3 max-w-sm">
          <FormField id="todoScriptPassword" label="Your password" type="password"
            autoComplete="current-password" required value={password} onChange={setPassword} />
          <FormField id="todoScriptCode" label="Two-step code" autoComplete="one-time-code"
            required value={code} onChange={setCode} placeholder="123456" maxLength={8} />
          <SubmitButton loading={busy} loadingText="Checking...">Approve this version</SubmitButton>
        </form>
      )}
    </section>
  );
}
