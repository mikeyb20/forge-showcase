import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '@forge/sdk';
import { useAuth } from '../../hooks/useAuth.ts';
import { AlertBanner } from '../common/AlertBanner.tsx';
import { SubmitButton } from '../common/SubmitButton.tsx';
import { FormField } from './FormField.tsx';

function messageFor(err: unknown, wrongWhat: string): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return wrongWhat;
    if (err.status === 429) return 'Too many attempts. Please try again later.';
    return err.message;
  }
  return 'Something went wrong. Please try again.';
}

export function LoginForm() {
  const { login, twoStepPending, completeTwoStep, cancelTwoStep } = useAuth();
  const [usernameOrEmail, setUsernameOrEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);

    try {
      const outcome = await login(usernameOrEmail, password);
      // Signed in: the page moves on. Two-step: the code form shows next.
      if (outcome === 'twoStep') {
        setPassword('');
        setSubmitting(false);
      }
    } catch (err) {
      setError(messageFor(err, 'Invalid username or password'));
      setSubmitting(false);
    }
  }

  async function handleCode(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await completeTwoStep(code);
    } catch (err) {
      // A 401 is a wrong code or a ticket past its 5 minutes; both mean "try again".
      setError(
        messageFor(err, 'That code did not work. Try the newest code, or start again if this took over 5 minutes.'),
      );
      setCode('');
      setSubmitting(false);
    }
  }

  function clearError() {
    if (error) setError('');
  }

  if (twoStepPending) {
    return (
      <form onSubmit={handleCode} className="space-y-4" aria-label="Two-step code">
        {error && <AlertBanner type="error" message={error} />}
        <p className="text-sm text-text-secondary">
          Enter the 6-digit code from your authenticator app, or one of your recovery codes.
        </p>
        <FormField
          id="twoStepCode"
          label="Code"
          autoComplete="one-time-code"
          required
          value={code}
          onChange={(v) => { setCode(v); clearError(); }}
          placeholder="123456"
          maxLength={20}
        />
        <SubmitButton loading={submitting} loadingText="Checking..." fullWidth>
          Continue
        </SubmitButton>
        <p className="text-sm text-text-secondary text-center">
          <button
            type="button"
            onClick={() => { cancelTwoStep(); setCode(''); setError(''); }}
            className="text-accent hover:text-accent-hover transition-colors"
          >
            Back to password
          </button>
        </p>
      </form>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && <AlertBanner type="error" message={error} />}

      <FormField
        id="usernameOrEmail"
        label="Username or email"
        autoComplete="username"
        required
        value={usernameOrEmail}
        onChange={(v) => { setUsernameOrEmail(v); clearError(); }}
        placeholder="alice or alice@example.com"
      />

      <FormField
        id="password"
        label="Password"
        type="password"
        autoComplete="current-password"
        required
        value={password}
        onChange={(v) => { setPassword(v); clearError(); }}
      />

      <SubmitButton loading={submitting} loadingText="Logging in..." fullWidth>
        Log in
      </SubmitButton>

      <p className="text-sm text-text-secondary text-center">
        Have an invite code?{' '}
        <Link to="/signup" className="text-accent hover:text-accent-hover transition-colors">
          Sign up
        </Link>
      </p>
    </form>
  );
}
