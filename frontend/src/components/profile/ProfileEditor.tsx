import { useState } from 'react';
import { ApiError } from '@forge/sdk';
import { usersApi } from '@forge/sdk';
import { useAuth } from '../../hooks/useAuth.ts';
import { AlertBanner } from '../common/AlertBanner.tsx';
import { SubmitButton } from '../common/SubmitButton.tsx';
import { FormField } from '../auth/FormField.tsx';

/** The profile form. `title={false}` when the card around it has its own heading (Settings > Account). */
export function ProfileEditor({ title = true }: { title?: boolean }) {
  const { user, updateUser } = useAuth();

  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [bio, setBio] = useState(user?.bio ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [currentPassword, setCurrentPassword] = useState('');
  const emailChanged = email.trim() !== (user?.email ?? '');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setSubmitting(true);

    try {
      const updated = await usersApi.updateMe({
        displayName: displayName || undefined,
        bio: bio || undefined,
        email: email.trim(),
        currentPassword: emailChanged ? currentPassword : undefined,
      });
      updateUser(updated);
      setCurrentPassword('');
      setSuccess('Profile updated');
      setTimeout(() => setSuccess(''), 3000);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Something went wrong. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {title && <h3 className="text-lg font-medium text-text-primary">Edit Profile</h3>}

      {error && <AlertBanner type="error" message={error} />}
      {success && <AlertBanner type="success" message={success} />}

      <FormField
        id="displayName"
        label="Display name"
        maxLength={64}
        value={displayName}
        onChange={setDisplayName}
        placeholder="Your display name"
      />

      <FormField
        id="email"
        label="Email"
        type="email"
        required
        value={email}
        onChange={setEmail}
      />

      {emailChanged && (
        <FormField
          id="emailCurrentPassword"
          label="Current password (needed to change your email)"
          type="password"
          required
          autoComplete="current-password"
          value={currentPassword}
          onChange={setCurrentPassword}
        />
      )}

      <FormField
        as="textarea"
        id="bio"
        label="Bio"
        rows={4}
        value={bio}
        onChange={setBio}
        placeholder="Tell us about yourself (Markdown supported)"
      />

      <SubmitButton loading={submitting} loadingText="Saving...">
        Save changes
      </SubmitButton>
    </form>
  );
}
