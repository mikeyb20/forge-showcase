import { render, screen, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { AccountTab } from './AccountTab.tsx';

vi.mock('../../hooks/useAuth.ts', () => ({
  useAuth: () => ({ user: { id: 1, username: 'michael', displayName: 'Michael', email: 'm@example.invalid' }, updateUser: vi.fn() }),
}));
vi.mock('../profile/PasswordChangeForm.tsx', () => ({ PasswordChangeForm: () => <p>password form</p> }));
vi.mock('./ApiTokensSection.tsx', () => ({ ApiTokensSection: () => <p>api tokens</p> }));
vi.mock('./TwoStepSection.tsx', () => ({ TwoStepSection: () => <p>two-step</p> }));

describe('fix item 56: Settings > Account', () => {
  test('the avatar sits inside the profile card, beside the "Account" heading', () => {
    render(<AccountTab />);
    const card = screen.getByTestId('account-card');
    expect(within(card).getByRole('heading', { name: 'Account' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Upload avatar' })).toBeTruthy();
    expect(within(card).getByText('Click the picture to change it')).toBeTruthy();
    expect(within(card).getByLabelText('Display name')).toBeTruthy();
    // No second "Edit Profile" heading and no separate avatar card.
    expect(screen.queryByText('Edit Profile')).toBeNull();
    expect(screen.queryByText('Click to upload avatar')).toBeNull();
  });

  test('password and API tokens follow', () => {
    render(<AccountTab />);
    expect(screen.getByText('password form')).toBeTruthy();
    expect(screen.getByText('two-step')).toBeTruthy();
    expect(screen.getByText('api tokens')).toBeTruthy();
  });
});
