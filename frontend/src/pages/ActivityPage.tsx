import { AppShell } from '../components/layout/AppShell.tsx';
import { ActivityFeed } from '../components/activity/ActivityFeed.tsx';

export function ActivityPage() {
  return (
    <AppShell>
      <div className="p-6 max-w-3xl mx-auto">
        <h1 className="sr-only">Activity</h1>
        <ActivityFeed scope="global" />
      </div>
    </AppShell>
  );
}
