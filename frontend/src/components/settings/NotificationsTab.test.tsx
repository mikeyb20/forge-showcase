import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { notificationsApi } from '@forge/sdk';
import { NotificationsTab } from './NotificationsTab.tsx';

vi.mock('@forge/sdk', async (orig) => ({
  ...(await orig<typeof import('@forge/sdk')>()),
  notificationsApi: { getPreferences: vi.fn(), updatePreferences: vi.fn() },
}));

const api = vi.mocked(notificationsApi);

beforeEach(() => {
  api.getPreferences.mockReset();
  api.updatePreferences.mockReset();
});

describe('fix item 56: Settings > Notifications', () => {
  test('one labelled switch per type the server knows', async () => {
    api.getPreferences.mockResolvedValue({
      preferences: [
        { event_type: 'chat_message', enabled: true },
        { event_type: 'project_comment', enabled: false },
      ],
    });
    render(<NotificationsTab />);
    const chat = await screen.findByRole('switch', { name: 'Chat messages' });
    expect(chat.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('switch', { name: 'Project comment' }).getAttribute('aria-checked')).toBe('false');
  });

  test('a flip saves the whole list at once', async () => {
    api.getPreferences.mockResolvedValue({ preferences: [{ event_type: 'file_shared', enabled: true }] });
    api.updatePreferences.mockResolvedValue({ preferences: [{ event_type: 'file_shared', enabled: false }] });
    render(<NotificationsTab />);
    fireEvent.click(await screen.findByRole('switch', { name: 'File shares' }));
    expect(api.updatePreferences).toHaveBeenCalledWith([{ event_type: 'file_shared', enabled: false }]);
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'File shares' }).getAttribute('aria-checked')).toBe('false'),
    );
  });

  test('a refused save puts the switch back and says so', async () => {
    api.getPreferences.mockResolvedValue({ preferences: [{ event_type: 'backup_status', enabled: true }] });
    api.updatePreferences.mockRejectedValue(new Error('nope'));
    render(<NotificationsTab />);
    const sw = await screen.findByRole('switch', { name: 'Backup alerts' });
    await act(async () => {
      fireEvent.click(sw);
    });
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Backup alerts' }).getAttribute('aria-checked')).toBe('true'),
    );
    expect(screen.getByRole('alert').textContent).toBe('nope');
  });

  test('empty list: an empty state, not a blank card', async () => {
    api.getPreferences.mockResolvedValue({ preferences: [] });
    render(<NotificationsTab />);
    expect(await screen.findByText('No notification settings')).toBeTruthy();
  });

  test('load error: an error state with Try again, never an endless spinner', async () => {
    api.getPreferences.mockRejectedValueOnce(new Error('down'));
    api.getPreferences.mockResolvedValueOnce({ preferences: [{ event_type: 'chat_message', enabled: false }] });
    render(<NotificationsTab />);
    expect(await screen.findByText("Couldn't load your notification settings")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('switch', { name: 'Chat messages' })).toBeTruthy();
  });
});
