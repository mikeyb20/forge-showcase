import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConflictError, ServerError, tokensApi } from '@forge/sdk';
import type { ApiToken, ApiTokenListResponse } from '@forge/sdk';
import { ApiTokensSection } from './ApiTokensSection.tsx';
import { tokenNameError } from './tokenName.ts';

vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  tokensApi: { list: vi.fn(), create: vi.fn(), revoke: vi.fn() },
}));

const mockApi = vi.mocked(tokensApi);
const SECRET = 'forge_pat_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcdefg';

function token(over: Partial<ApiToken> = {}): ApiToken {
  return {
    id: 7, name: 'claude', tokenPrefix: 'forge_pat_AbCdEf',
    scopes: ['notes:read', 'inbox:write'],
    createdAt: '2026-12-08T15:00:00.000Z', lastUsedAt: null, revokedAt: null,
    expiresAt: '2099-03-08T15:00:00.000Z', ...over,
  };
}

function page(tokens: ApiToken[], over: Partial<ApiTokenListResponse> = {}): ApiTokenListResponse {
  return { tokens, hasMore: false, nextCursor: null, ...over };
}

async function openCreate() {
  fireEvent.click(await screen.findByRole('button', { name: 'New token' }));
  return screen.getByRole('dialog');
}

describe('ApiTokensSection', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  test('AC-35 lists each token with name, scopes, created and last used', async () => {
    mockApi.list.mockResolvedValue(page([
      token(),
      token({ id: 6, name: 'backup', scopes: ['notes:read'], lastUsedAt: '2026-12-08T16:30:00.000Z' }),
    ]));
    render(<ApiTokensSection />);
    const row = await screen.findByTestId('token-7');
    expect(within(row).getByText('claude')).toBeInTheDocument();
    expect(within(row).getByText('notes:read')).toBeInTheDocument();
    expect(within(row).getByText('inbox:write')).toBeInTheDocument();
    expect(within(row).getByText('Created')).toBeInTheDocument();
    expect(within(row).getByText(new Date('2026-12-08T15:00:00.000Z').toLocaleString())).toBeInTheDocument();
    expect(within(row).getByText('Last used')).toBeInTheDocument();
    expect(within(row).getByText('Never')).toBeInTheDocument();
    const other = screen.getByTestId('token-6');
    expect(within(other).getByText(new Date('2026-12-08T16:30:00.000Z').toLocaleString())).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Revoke claude' })).toBeInTheDocument();
    expect(mockApi.list).toHaveBeenCalledWith({ limit: 50 });
  });

  test('AC-35 revoked tokens are hidden behind a toggle and cannot be revoked again', async () => {
    mockApi.list.mockResolvedValue(page([
      token(),
      token({ id: 5, name: 'old', revokedAt: '2026-12-07T10:00:00.000Z' }),
    ]));
    render(<ApiTokensSection />);
    await screen.findByTestId('token-7');
    expect(screen.queryByTestId('token-5')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show revoked (1)' }));
    const row = screen.getByTestId('token-5');
    expect(within(row).getAllByText('Revoked').length).toBeGreaterThan(0);
    expect(within(row).queryByRole('button', { name: /Revoke/ })).not.toBeInTheDocument();
  });

  test('AC-35 shows more tokens with the cursor', async () => {
    mockApi.list
      .mockResolvedValueOnce(page([token()], { hasMore: true, nextCursor: '7' }))
      .mockResolvedValueOnce(page([token({ id: 3, name: 'older' })]));
    render(<ApiTokensSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    expect(await screen.findByTestId('token-3')).toBeInTheDocument();
    expect(mockApi.list).toHaveBeenLastCalledWith({ limit: 50, cursor: '7' });
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });

  test('AC-30 creates a token and shows the secret once with a copy button', async () => {
    mockApi.list.mockResolvedValueOnce(page([]));
    render(<ApiTokensSection />);
    const dialog = await openCreate();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: '  claude  ' } });
    fireEvent.click(within(dialog).getByLabelText(/inbox:write/));
    mockApi.create.mockResolvedValue({ token: token(), secret: SECRET });
    mockApi.list.mockResolvedValue(page([token()]));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create token' }));
    await waitFor(() => expect(mockApi.create).toHaveBeenCalledWith({
      name: 'claude', scopes: ['notes:read', 'inbox:write'], expiresInDays: 90,
    }));
    const shown = await screen.findByLabelText('Token');
    expect(shown).toHaveValue(SECRET);
    expect(screen.getByText(/shows it once/)).toBeInTheDocument();

    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(SECRET));
    expect(await screen.findByText('Copied.')).toBeInTheDocument();
  });

  test('AC-30 the secret is gone after Done and is never in the list', async () => {
    mockApi.list.mockResolvedValueOnce(page([]));
    const { unmount } = render(<ApiTokensSection />);
    const dialog = await openCreate();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'claude' } });
    mockApi.create.mockResolvedValue({ token: token(), secret: SECRET });
    mockApi.list.mockResolvedValue(page([token()]));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create token' }));
    await screen.findByLabelText('Token');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await screen.findByTestId('token-7');
    expect(document.body.textContent).not.toContain(SECRET);
    // Opening the dialog again starts a blank form, not the old secret.
    const again = await openCreate();
    expect(within(again).getByLabelText('Name')).toHaveValue('');
    expect(document.body.innerHTML).not.toContain(SECRET);
    // A reload (fresh mount) only has the list, which never carries a secret.
    unmount();
    render(<ApiTokensSection />);
    await screen.findByTestId('token-7');
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(screen.getByText('forge_pat_AbCdEf…')).toBeInTheDocument();
  });

  test('AC-30 copy falls back to a message when the clipboard is unavailable', async () => {
    mockApi.list.mockResolvedValue(page([]));
    render(<ApiTokensSection />);
    const dialog = await openCreate();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'claude' } });
    mockApi.create.mockResolvedValue({ token: token(), secret: SECRET });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create token' }));
    await screen.findByLabelText('Token');
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByText(/copy it by hand/)).toBeInTheDocument();
  });

  test('AC-30 at least one scope is required', async () => {
    mockApi.list.mockResolvedValue(page([]));
    render(<ApiTokensSection />);
    const dialog = await openCreate();
    expect(within(dialog).getByLabelText(/notes:read/)).toBeChecked();
    expect(within(dialog).getByLabelText(/inbox:write/)).not.toBeChecked();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'claude' } });
    fireEvent.click(within(dialog).getByLabelText(/notes:read/));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create token' }));
    expect(await within(dialog).findByText('Pick at least one scope.')).toBeInTheDocument();
    expect(mockApi.create).not.toHaveBeenCalled();
  });

  test('AC-30 name must be 1 to 58 characters after trimming', async () => {
    expect(tokenNameError('')).not.toBe('');
    expect(tokenNameError('   ')).not.toBe('');
    expect(tokenNameError('a')).toBe('');
    expect(tokenNameError('x'.repeat(58))).toBe('');
    expect(tokenNameError(`  ${'x'.repeat(58)}  `)).toBe('');
    expect(tokenNameError('x'.repeat(59))).toMatch(/too long/);

    mockApi.list.mockResolvedValue(page([]));
    render(<ApiTokensSection />);
    const dialog = await openCreate();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create token' }));
    expect(await within(dialog).findByText('Give the token a name.')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'x'.repeat(59) } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create token' }));
    expect(await within(dialog).findByText(/too long \(59 of 58/)).toBeInTheDocument();
    expect(mockApi.create).not.toHaveBeenCalled();
  });

  test('AC-30 shows the server error when create fails (duplicate name)', async () => {
    mockApi.list.mockResolvedValue(page([token()]));
    render(<ApiTokensSection />);
    const dialog = await openCreate();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'claude' } });
    mockApi.create.mockRejectedValue(new ConflictError('You already have a token with that name'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create token' }));
    expect(await within(dialog).findByText('You already have a token with that name')).toBeInTheDocument();
    expect(screen.queryByLabelText('Token')).not.toBeInTheDocument();
  });

  test('AC-35 revoke asks for an inline confirm, not window.confirm', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    mockApi.list.mockResolvedValueOnce(page([token()]));
    render(<ApiTokensSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke claude' }));
    const confirmBox = screen.getByRole('group', { name: 'Confirm revoking claude' });
    // Cancel leaves it alone.
    fireEvent.click(within(confirmBox).getByRole('button', { name: 'Cancel' }));
    expect(mockApi.revoke).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Revoke claude' }));
    mockApi.revoke.mockResolvedValue(undefined);
    mockApi.list.mockResolvedValue(page([token({ revokedAt: '2026-12-08T17:00:00.000Z' })]));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, revoke' }));
    await waitFor(() => expect(mockApi.revoke).toHaveBeenCalledWith(7));
    await waitFor(() => expect(screen.queryByTestId('token-7')).not.toBeInTheDocument());
    expect(screen.getByText('No active tokens.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show revoked (1)' })).toBeInTheDocument();
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  test('AC-35 shows an error when revoke fails and keeps the token', async () => {
    mockApi.list.mockResolvedValue(page([token()]));
    render(<ApiTokensSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke claude' }));
    mockApi.revoke.mockRejectedValue(new ServerError(500, 'Internal server error'));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, revoke' }));
    expect(await screen.findByText('Internal server error')).toBeInTheDocument();
    expect(screen.getByTestId('token-7')).toBeInTheDocument();
  });

  test('AC-35 shows an error with Retry when the list fails to load', async () => {
    mockApi.list.mockRejectedValueOnce(new ServerError(500, 'Internal server error'));
    render(<ApiTokensSection />);
    expect(await screen.findByText('Internal server error')).toBeInTheDocument();
    mockApi.list.mockResolvedValue(page([token()]));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByTestId('token-7')).toBeInTheDocument();
    expect(screen.queryByText('Internal server error')).not.toBeInTheDocument();
  });

  test('A-22 sends the picked lifetime and marks expired and no-expiry tokens', async () => {
    mockApi.list.mockResolvedValueOnce(page([
      token({ id: 1, name: 'stale', expiresAt: '2020-01-01T00:00:00.000Z' }),
      token({ id: 2, name: 'legacy', expiresAt: null }),
    ]));
    render(<ApiTokensSection />);
    const stale = await screen.findByTestId('token-1');
    expect(within(stale).getByText('Expired')).toBeInTheDocument();
    expect(within(screen.getByTestId('token-2')).getByText(/No expiry/)).toBeInTheDocument();

    const dialog = await openCreate();
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'week' } });
    fireEvent.change(within(dialog).getByLabelText('Expires after'), { target: { value: '7' } });
    mockApi.create.mockResolvedValue({ token: token(), secret: SECRET });
    mockApi.list.mockResolvedValue(page([token()]));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create token' }));
    await waitFor(() => expect(mockApi.create).toHaveBeenCalledWith({
      name: 'week', scopes: ['notes:read'], expiresInDays: 7,
    }));
  });
});
