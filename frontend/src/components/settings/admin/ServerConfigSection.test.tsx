import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ServerConfigSection } from './ServerConfigSection.tsx';

const { get, update, editable } = vi.hoisted(() => ({
  get: vi.fn(),
  update: vi.fn(),
  editable: { keys: [] as string[] },
}));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  adminConfigApi: { get, update },
  isEditableConfigKey: (k: string) => editable.keys.includes(k),
  todoScriptApi: { review: vi.fn().mockResolvedValue(null), approve: vi.fn() },
}));

const config = { security_alert_state: '{"since":1}', site_name: 'Forge' };

describe('ServerConfigSection (audit S-08)', () => {
  beforeEach(() => {
    get.mockReset().mockResolvedValue({ config });
    update.mockReset().mockResolvedValue({ config });
    editable.keys = [];
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });

  test('keys off the allow-list are read-only and never sent', async () => {
    render(<ServerConfigSection />);
    const input = await screen.findByDisplayValue('{"since":1}');
    expect(input).toHaveAttribute('readonly');
    fireEvent.change(input, { target: { value: '{}' } });
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(update).not.toHaveBeenCalled();
  });

  test('an allow-listed key is editable and only it is saved', async () => {
    editable.keys = ['site_name'];
    render(<ServerConfigSection />);
    const name = await screen.findByDisplayValue('Forge');
    expect(name).not.toHaveAttribute('readonly');
    fireEvent.change(name, { target: { value: 'Home' } });
    fireEvent.change(screen.getByDisplayValue('{"since":1}'), { target: { value: '{}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ site_name: 'Home' }));
  });
});
