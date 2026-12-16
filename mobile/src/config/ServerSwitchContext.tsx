import { createContext, useContext } from 'react';

export interface ServerSwitch {
  /** The origin the app is connected to, e.g. https://forge.example.com */
  baseUrl: string;
  /** Forget the saved server and go back to onboarding. Sign out first; this does not. */
  changeServer: () => Promise<void>;
}

const ServerSwitchContext = createContext<ServerSwitch | null>(null);

export const ServerSwitchProvider = ServerSwitchContext.Provider;

/** Null outside the signed-in app (onboarding has no server yet). */
export function useServerSwitch(): ServerSwitch | null {
  return useContext(ServerSwitchContext);
}
