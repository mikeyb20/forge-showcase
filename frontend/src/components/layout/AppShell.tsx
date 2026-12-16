import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { NavBar } from './NavBar.tsx';
import { Sidebar } from './Sidebar.tsx';
import { PlayerBar } from '../media/PlayerBar.tsx';
import { MyDayRail } from './MyDayRail.tsx';
import { useLocalStorage } from '../../hooks/useLocalStorage.ts';

export function AppShell({ children }: { children: ReactNode }) {
  const [sidebarCollapsed, setSidebarCollapsed] = useLocalStorage('sidebar_collapsed', false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const toggleCollapse = useCallback(() => {
    setSidebarCollapsed((prev) => !prev);
  }, [setSidebarCollapsed]);

  const openMobileSidebar = useCallback(() => {
    setMobileSidebarOpen(true);
  }, []);

  const closeMobileSidebar = useCallback(() => {
    setMobileSidebarOpen(false);
  }, []);

  return (
    <div className="h-dvh flex flex-col bg-surface-primary text-text-primary">
      <NavBar onHamburgerClick={openMobileSidebar} />
      <div className="flex flex-1 overflow-hidden pt-navbar-height">
        <Sidebar
          collapsed={sidebarCollapsed}
          onToggleCollapse={toggleCollapse}
          mobileOpen={mobileSidebarOpen}
          onMobileClose={closeMobileSidebar}
        />
        <main className="flex-1 overflow-y-auto">
          {children}
        </main>
        <MyDayRail />
      </div>
      <PlayerBar />
    </div>
  );
}
