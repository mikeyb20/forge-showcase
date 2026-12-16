import { Navigate } from 'react-router-dom';
import { BRAND } from '@forge/sdk';
import { useAuth } from '../../hooks/useAuth.ts';
import { Spinner } from '../common/Spinner.tsx';
import { BrandHat } from '../brand/BrandHat.tsx';
import type { ReactNode } from 'react';

// Login and signup: one centred card (F-17, option A). A 4 px accent line runs across the top of
// the page; the card shows the hat (72 px), "Forge", then the form. Theme tokens only.
export function AuthPageLayout({ children }: { children: ReactNode }) {
  const { isLoading, isAuthenticated } = useAuth();

  if (isLoading) return <Spinner fullScreen />;
  if (isAuthenticated) return <Navigate to="/" replace />;

  return (
    <div className="min-h-screen bg-surface-primary flex flex-col">
      <div aria-hidden="true" data-testid="auth-accent-line" className="h-1 w-full bg-header-rule" />
      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-sm bg-surface-elevated rounded-xl p-6 sm:p-8 shadow-lg border border-border-subtle">
          <div className="flex flex-col items-center mb-6">
            <BrandHat className="w-[72px] h-[72px]" />
            <h1 className="mt-3 text-2xl font-semibold text-text-primary text-center">{BRAND.product}</h1>
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
