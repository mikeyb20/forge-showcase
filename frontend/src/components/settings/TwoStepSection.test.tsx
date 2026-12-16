import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  setup: vi.fn(),
  enable: vi.fn(),
  revokeMine: vi.fn(),
  updateUser: vi.fn(),
  logout: vi.fn(async () => {}),
}));

vi.mock('@forge/sdk', async () => {
  const actual = await vi.importActual<typeof import('@forge/sdk')>('@forge/sdk');
  return {
    ...actual,
    twoStepApi: { ...actual.twoStepApi, status: mocks.status, setup: mocks.setup, enable: mocks.enable },
    sessionsApi: { ...actual.sessionsApi, revokeMine: mocks.revokeMine },
  };
});
vi.mock('../../hooks/useAuth.ts', () => ({
  useAuth: () => ({
    user: { id: 1, username: 'michael', role: 'admin' },
    updateUser: mocks.updateUser,
    logout: mocks.logout,
  }),
}));

const { TwoStepSection } = await import('./TwoStepSection.tsx');

beforeEach(() => vi.clearAllMocks());

describe('Settings > Account: two-step login', () => {
  test('turning it on: password, QR + key, code, then the recovery codes once', async () => {
    mocks.status.mockResolvedValue({ enabled: false, setupPending: false, recoveryCodesLeft: 0 });
    mocks.setup.mockResolvedValue({ secret: 'ABCDEFGHIJKLMNOP', otpauthUri: 'otpauth://totp/Forge:michael?secret=ABCDEFGHIJKLMNOP' });
    mocks.enable.mockResolvedValue(['AAAAA-BBBBB', 'CCCCC-DDDDD']);
    render(<TwoStepSection />);

    expect(await screen.findByText(/Admin pages need it on/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'RightPassword1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(mocks.setup).toHaveBeenCalledWith('RightPassword1'));
    expect(await screen.findByTestId('two-step-qr')).toBeTruthy();
    expect(screen.getByLabelText('Setup key')).toHaveTextContent('ABCD EFGH IJKL MNOP');

    mocks.status.mockResolvedValue({ enabled: true, setupPending: false, recoveryCodesLeft: 2 });
    fireEvent.change(screen.getByLabelText('Code from the app'), { target: { value: ' 123456 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(mocks.enable).toHaveBeenCalledWith('123456'));
    expect(await screen.findByText('AAAAA-BBBBB')).toBeTruthy();
    expect(mocks.updateUser).toHaveBeenCalledWith({ twoStepEnabled: true });
    fireEvent.click(screen.getByRole('button', { name: 'I saved them' }));
    expect(await screen.findByText(/2 recovery codes left/)).toBeTruthy();
    expect(screen.queryByText('AAAAA-BBBBB')).toBeNull();
  });

  test('a wrong password shows the server message', async () => {
    mocks.status.mockResolvedValue({ enabled: false, setupPending: false, recoveryCodesLeft: 0 });
    const { errorFromStatus } = await import('@forge/sdk');
    mocks.setup.mockRejectedValue(errorFromStatus(400, 'Current password is incorrect'));
    render(<TwoStepSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
    fireEvent.change(screen.getByLabelText('Your password'), { target: { value: 'nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Current password is incorrect');
  });

  test('sign out everywhere asks first, then ends every session and signs out here', async () => {
    mocks.status.mockResolvedValue({ enabled: true, setupPending: false, recoveryCodesLeft: 10 });
    mocks.revokeMine.mockResolvedValue(3);
    render(<TwoStepSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out everywhere' }));
    expect(mocks.revokeMine).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, sign out everywhere' }));
    await waitFor(() => expect(mocks.logout).toHaveBeenCalled());
    expect(mocks.revokeMine).toHaveBeenCalled();
  });
});
