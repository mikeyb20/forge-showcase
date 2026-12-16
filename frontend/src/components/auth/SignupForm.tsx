import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '@forge/sdk';
import { useAuth } from '../../hooks/useAuth.ts';
import { AlertBanner } from '../common/AlertBanner.tsx';
import { SubmitButton } from '../common/SubmitButton.tsx';
import { FormField } from './FormField.tsx';

interface FieldErrors {
  username?: string;
  email?: string;
  password?: string;
  inviteCode?: string;
}

export function SignupForm() {
  const { signup } = useAuth();
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [generalError, setGeneralError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setGeneralError('');
    setFieldErrors({});
    setSubmitting(true);

    try {
      await signup({ username, email, password, inviteCode });
    } catch (err) {
      if (err instanceof ApiError) {
        const msg = err.message.toLowerCase();

        if (err.status === 409) {
          if (msg.includes('username')) {
            setFieldErrors({ username: err.message });
          } else if (msg.includes('email')) {
            setFieldErrors({ email: err.message });
          } else {
            setGeneralError(err.message);
          }
        } else if (err.status === 400) {
          if (msg.includes('invite')) {
            setFieldErrors({ inviteCode: err.message });
          } else if (msg.includes('username')) {
            setFieldErrors({ username: err.message });
          } else if (msg.includes('email')) {
            setFieldErrors({ email: err.message });
          } else if (msg.includes('password')) {
            setFieldErrors({ password: err.message });
          } else {
            setGeneralError(err.message);
          }
        } else if (err.status === 429) {
          setGeneralError('Too many attempts. Please try again later.');
        } else {
          setGeneralError(err.message);
        }
      } else {
        setGeneralError('Something went wrong. Please try again.');
      }
      setSubmitting(false);
    }
  }

  function clearErrors() {
    if (generalError) setGeneralError('');
    if (Object.keys(fieldErrors).length > 0) setFieldErrors({});
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {generalError && <AlertBanner type="error" message={generalError} />}

      <FormField
        id="username"
        label="Username"
        autoComplete="username"
        required
        value={username}
        onChange={(v) => { setUsername(v); clearErrors(); }}
        error={fieldErrors.username}
        placeholder="alice"
      />

      <FormField
        id="email"
        label="Email"
        type="email"
        autoComplete="email"
        required
        value={email}
        onChange={(v) => { setEmail(v); clearErrors(); }}
        error={fieldErrors.email}
        placeholder="alice@example.com"
      />

      <FormField
        id="signupPassword"
        label="Password"
        type="password"
        autoComplete="new-password"
        required
        value={password}
        onChange={(v) => { setPassword(v); clearErrors(); }}
        error={fieldErrors.password}
      />

      <FormField
        id="inviteCode"
        label="Invite code"
        required
        value={inviteCode}
        onChange={(v) => { setInviteCode(v); clearErrors(); }}
        error={fieldErrors.inviteCode}
        placeholder="ABC123"
      />

      <SubmitButton loading={submitting} loadingText="Creating account..." fullWidth>
        Sign up
      </SubmitButton>

      <p className="text-sm text-text-secondary text-center">
        Already have an account?{' '}
        <Link to="/login" className="text-accent hover:text-accent-hover transition-colors">
          Log in
        </Link>
      </p>
    </form>
  );
}
