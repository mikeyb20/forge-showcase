import { UsersSection } from './admin/UsersSection.tsx';
import { InvitesSection } from './admin/InvitesSection.tsx';
import { ServerConfigSection } from './admin/ServerConfigSection.tsx';
import { AssistantUsageSection } from './admin/AssistantUsageSection.tsx';
import { LlmSettingsSection } from './admin/LlmSettingsSection.tsx';
import type { AdminTabId } from './settingsTabs.ts';
import { useAuth } from '../../hooks/useAuth.ts';
import { AlertBanner } from '../common/AlertBanner.tsx';

/**
 * Settings > Admin (fix items 56-57): the admin pages that used to be /admin/* and the Assistant's
 * usage and LLM settings. Each section has a visible title and a one-line purpose. Only admins
 * reach this: the Settings page never selects an admin tab for anyone else.
 */
export function AdminTab({ tab }: { tab: AdminTabId }) {
  const { user } = useAuth();
  // Public-Forge L3: with two_step_required_for_admins on, admin calls answer 403 until
  // two-step login is on. Say so up front instead of only showing each section's error.
  const needsTwoStep = user?.twoStepEnabled === false;
  return (
    <>
      {needsTwoStep && (
        <div className="mb-4">
          <AlertBanner
            type="error"
            message="Turn on two-step login in Settings > Account. Admin pages may refuse you until you do."
          />
        </div>
      )}
      <AdminSection tab={tab} />
    </>
  );
}

function AdminSection({ tab }: { tab: AdminTabId }) {
  switch (tab) {
    case 'users':
      return <UsersSection />;
    case 'invites':
      return <InvitesSection />;
    case 'config':
      return <ServerConfigSection />;
    case 'usage':
      return <AssistantUsageSection />;
    case 'llm':
      return <LlmSettingsSection />;
  }
}
