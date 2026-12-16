import { AppShell } from '../components/layout/AppShell.tsx';
import { CalendarView } from '../components/calendar/CalendarView.tsx';

export function CalendarPage() {
  return (
    <AppShell>
      <CalendarView />
    </AppShell>
  );
}
