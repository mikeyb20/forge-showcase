import { Navigate } from 'react-router-dom';
import { Spinner } from '../common/Spinner.tsx';
import { useAuth } from '../../hooks/useAuth.ts';
import { settingsPath, type SettingsTabId } from './settingsTabs.ts';

/**
 * The old address of a page that moved into Settings (fix item 57): /admin/*, /assistant/usage
 * and /assistant/settings. Admins land on the matching Settings tab; anyone else goes home, as
 * the old admin-only routes did.
 */
export function MovedToSettings({ tab }: { tab: SettingsTabId }) {
  const { isLoading, user } = useAuth();
  if (isLoading) return <Spinner fullScreen />;
  if (user?.role !== 'admin') return <Navigate to="/" replace />;
  return <Navigate to={settingsPath(tab)} replace />;
}
