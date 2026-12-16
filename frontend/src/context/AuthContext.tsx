import type { ReactNode } from 'react';
import { AuthProvider as SdkAuthProvider } from '@forge/sdk-react';

export function AuthProvider({ children }: { children: ReactNode }) {
  return <SdkAuthProvider>{children}</SdkAuthProvider>;
}
