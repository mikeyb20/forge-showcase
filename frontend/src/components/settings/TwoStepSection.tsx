import { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { ApiError, sessionsApi, twoStepApi } from '@forge/sdk';
import type { TwoStepSetup, TwoStepStatus } from '@forge/sdk';
import { useAuth } from '../../hooks/useAuth.ts';
import { AlertBanner } from '../common/AlertBanner.tsx';
import { SubmitButton } from '../common/SubmitButton.tsx';
import { FormField } from '../auth/FormField.tsx';
import { Button } from '../ui/Button.tsx';

type Mode = 'idle' | 'password' | 'scan' | 'codes' | 'disable' | 'regenerate';

function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 429) return 'Too many attempts. Please try again later.';
    return err.message;
  }
  return 'Something went wrong. Please try again.';
}

/** Recovery codes, shown once, with copy and download. */
export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = codes.join('\n');
  const download = () => {
    const url = URL.createObjectURL(new Blob([text + '\n'], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'forge-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="space-y-3">
      <AlertBanner
        type="success"
        message="Save these recovery codes somewhere safe. Each one signs you in once if you lose your phone. They won't be shown again."
      />
      <ul className="grid grid-cols-2 gap-2 font-mono text-sm text-text-primary" aria-label="Recovery codes">
        {codes.map((c) => (
          <li key={c} className="bg-surface-tertiary rounded px-2 py-1">{c}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" type="button" onClick={() => void navigator.clipboard?.writeText(text)}>
          Copy
        </Button>
        <Button variant="secondary" type="button" onClick={download}>
          Download
        </Button>
        <Button type="button" onClick={onDone}>
          I saved them
        </Button>
      </div>
    </div>
  );
}

/** Settings > Account: two-step login (authenticator app + recovery codes). */
export function TwoStepSection() {
  const { user, updateUser } = useAuth();
  const [status, setStatus] = useState<TwoStepStatus | null>(null);
  const [mode, setMode] = useState<Mode>('idle');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<TwoStepSetup | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const reload = useCallback(
    () => twoStepApi.status().then(setStatus, (e: unknown) => setError(errorText(e))),
    [],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  const reset = (next: Mode = 'idle') => {
    setMode(next);
    setPassword('');
    setCode('');
    setError('');
  };

  async function run(action: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const onPassword = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setSetup(await twoStepApi.setup(password));
      reset('scan');
    });
  };

  const onEnable = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setCodes(await twoStepApi.enable(code.trim()));
      setSetup(null);
      updateUser({ twoStepEnabled: true });
      reset('codes');
      await reload();
    });
  };

  const onDisable = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await twoStepApi.disable(password, code.trim());
      updateUser({ twoStepEnabled: false });
      reset();
      await reload();
    });
  };

  const onRegenerate = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setCodes(await twoStepApi.regenerateRecoveryCodes(code.trim()));
      reset('codes');
      await reload();
    });
  };

  const isAdmin = user?.role === 'admin';

  return (
    <section
      className="bg-surface-secondary rounded-lg border border-border-default p-6 space-y-4"
      aria-labelledby="two-step-heading"
    >
      <h3 id="two-step-heading" className="text-lg font-medium text-text-primary">
        Two-step login
      </h3>
      {error && <AlertBanner type="error" message={error} />}

      {mode === 'codes' && <RecoveryCodes codes={codes} onDone={() => reset()} />}

      {mode === 'idle' && status && !status.enabled && (
        <div className="space-y-3">
          <p className="text-sm text-text-secondary">
            Off. Turn it on to ask for a code from an authenticator app (Google Authenticator, 1Password,
            Aegis…) after your password.
            {isAdmin && ' Admin pages need it on.'}
          </p>
          <Button type="button" onClick={() => reset('password')}>Turn on</Button>
        </div>
      )}

      {mode === 'idle' && status?.enabled && (
        <div className="space-y-3">
          <p className="text-sm text-text-secondary">
            On. {status.recoveryCodesLeft} recovery code{status.recoveryCodesLeft === 1 ? '' : 's'} left.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" type="button" onClick={() => reset('regenerate')}>
              New recovery codes
            </Button>
            <Button variant="danger" type="button" onClick={() => reset('disable')}>
              Turn off
            </Button>
          </div>
        </div>
      )}

      {mode === 'password' && (
        <form onSubmit={onPassword} className="space-y-3">
          <FormField id="twoStepPassword" label="Your password" type="password"
            autoComplete="current-password" required value={password} onChange={setPassword} />
          <div className="flex gap-2">
            <SubmitButton loading={busy} loadingText="Checking...">Next</SubmitButton>
            <Button variant="ghost" type="button" onClick={() => reset()}>Cancel</Button>
          </div>
        </form>
      )}

      {mode === 'scan' && setup && (
        <form onSubmit={onEnable} className="space-y-3">
          <p className="text-sm text-text-secondary">
            Scan this with your authenticator app, or type the key in. Then enter the 6-digit code it shows.
          </p>
          <div className="bg-white p-3 rounded inline-block" data-testid="two-step-qr">
            <QRCodeSVG value={setup.otpauthUri} size={160} level="M" />
          </div>
          <p className="font-mono text-sm text-text-primary break-all" aria-label="Setup key">
            {setup.secret.replace(/(.{4})/g, '$1 ').trim()}
          </p>
          <FormField id="twoStepEnableCode" label="Code from the app" autoComplete="one-time-code"
            required value={code} onChange={setCode} placeholder="123456" maxLength={8} />
          <div className="flex gap-2">
            <SubmitButton loading={busy} loadingText="Turning on...">Turn on</SubmitButton>
            <Button variant="ghost" type="button" onClick={() => { setSetup(null); reset(); }}>Cancel</Button>
          </div>
        </form>
      )}

      {mode === 'disable' && (
        <form onSubmit={onDisable} className="space-y-3">
          <FormField id="twoStepOffPassword" label="Your password" type="password"
            autoComplete="current-password" required value={password} onChange={setPassword} />
          <FormField id="twoStepOffCode" label="Code from the app (or a recovery code)"
            autoComplete="one-time-code" required value={code} onChange={setCode} maxLength={20} />
          <div className="flex gap-2">
            <SubmitButton loading={busy} loadingText="Turning off...">Turn off</SubmitButton>
            <Button variant="ghost" type="button" onClick={() => reset()}>Cancel</Button>
          </div>
        </form>
      )}

      {mode === 'regenerate' && (
        <form onSubmit={onRegenerate} className="space-y-3">
          <p className="text-sm text-text-secondary">Your old recovery codes stop working.</p>
          <FormField id="twoStepRegenCode" label="Code from the app" autoComplete="one-time-code"
            required value={code} onChange={setCode} maxLength={20} />
          <div className="flex gap-2">
            <SubmitButton loading={busy} loadingText="Making codes...">Make new codes</SubmitButton>
            <Button variant="ghost" type="button" onClick={() => reset()}>Cancel</Button>
          </div>
        </form>
      )}

      <SignOutEverywhere />
    </section>
  );
}

/** "Sign out everywhere": ends every session of mine, this one included. */
function SignOutEverywhere() {
  const { logout } = useAuth();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const go = async () => {
    setBusy(true);
    try {
      await sessionsApi.revokeMine();
      await logout();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <div className="border-t border-border-default pt-4 space-y-2">
      {error && <AlertBanner type="error" message={error} />}
      <p className="text-sm text-text-secondary">
        Lost a phone or used a shared computer? Sign out on every device, this one included.
      </p>
      {confirming ? (
        <div className="flex gap-2">
          <Button variant="danger" type="button" disabled={busy} onClick={() => void go()}>
            Yes, sign out everywhere
          </Button>
          <Button variant="ghost" type="button" onClick={() => setConfirming(false)}>Cancel</Button>
        </div>
      ) : (
        <Button variant="secondary" type="button" onClick={() => setConfirming(true)}>
          Sign out everywhere
        </Button>
      )}
    </div>
  );
}
