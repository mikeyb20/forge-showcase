import { useCallback, useEffect, useRef, useState } from 'react';
import { Cpu, HardDrive, Server, Wifi } from 'lucide-react';
import { dashboardApi, formatBytes, validateStatsUpdate } from '@forge/sdk';
import { useWebSocket } from '../../hooks/useWebSocket.ts';
import { logger } from '../../utils/logger.ts';
import { SparklineChart } from './SparklineChart.tsx';
import { describeBackup } from './backupStatus.ts';
import type { SystemStats } from '@forge/sdk';

function CircularGauge({
  percent,
  label,
  icon: Icon,
  color,
}: {
  percent: number;
  label: string;
  icon: React.FC<{ className?: string }>;
  color: string;
}) {
  const radius = 30;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (Math.min(percent, 100) / 100) * circumference;

  return (
    <div className="flex flex-col items-center gap-1 min-w-0">
      {/* Scales down in a narrow widget so all three gauges and labels fit (fix 60: "Disk" was cut). */}
      <div className="relative w-full max-w-[72px] aspect-square">
        <svg viewBox="0 0 72 72" className="w-full h-full" aria-hidden="true">
          <circle
            cx={36}
            cy={36}
            r={radius}
            fill="none"
            stroke="currentColor"
            className="text-border-default"
            strokeWidth={5}
          />
          <circle
            cx={36}
            cy={36}
            r={radius}
            fill="none"
            style={{ stroke: color }}
            strokeWidth={5}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            transform="rotate(-90 36 36)"
            className="transition-all duration-500"
          />
        </svg>
        <div className="absolute inset-0 flex items-center justify-center">
          <Icon className="w-4 h-4 text-text-secondary" />
        </div>
      </div>
      <span className="text-xs font-medium text-text-primary tabular-nums">{percent.toFixed(1)}%</span>
      <span className="text-xs text-text-muted truncate max-w-full">{label}</span>
    </div>
  );
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function SystemStatsWidget() {
  const { subscribe, send, isConnected } = useWebSocket();
  const [stats, setStats] = useState<SystemStats | null>(null);
  const [cpuHistory, setCpuHistory] = useState<number[]>([]);
  // REST only (not in stats:update), so it survives WS updates replacing `stats`.
  const [lastBackupAt, setLastBackupAt] = useState<string | null | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  const subscribedRef = useRef(false);
  const wasConnectedRef = useRef(isConnected);

  const loadStats = useCallback(() => {
    dashboardApi
      .getStats(true)
      .then((data) => {
        setLoadFailed(false);
        setStats(data);
        setLastBackupAt(data.last_backup_at);
        if (data.history) {
          setCpuHistory(data.history.map((h) => h.cpu_percent));
        }
      })
      .catch((err) => {
        setLoadFailed(true);
        logger.warn('dashboard', 'Failed to fetch stats', err);
      });
  }, []);

  // Fetch initial data
  useEffect(() => {
    loadStats();
  }, [loadStats]);

  // REST fallback: re-sync after a WS reconnect rather than trusting missed pushes.
  useEffect(() => {
    if (isConnected && !wasConnectedRef.current) loadStats();
    wasConnectedRef.current = isConnected;
  }, [isConnected, loadStats]);

  // WS subscription
  const handleStatsUpdate = useCallback((data: Record<string, unknown>) => {
    const s = validateStatsUpdate(data);
    if (s) {
      setStats(s);
      setCpuHistory((prev) => {
        const next = [...prev, s.cpu_percent];
        return next.length > 120 ? next.slice(-120) : next;
      });
    }
  }, []);

  useEffect(() => {
    const unsub = subscribe('stats:update', handleStatsUpdate);
    return unsub;
  }, [subscribe, handleStatsUpdate]);

  // Subscribe/unsubscribe on mount/unmount
  useEffect(() => {
    if (isConnected && !subscribedRef.current) {
      send({ type: 'stats:subscribe' });
      subscribedRef.current = true;
    }
    return () => {
      if (subscribedRef.current) {
        send({ type: 'stats:unsubscribe' });
        subscribedRef.current = false;
      }
    };
  }, [isConnected, send]);

  if (!stats && loadFailed) {
    return (
      <div role="alert" className="flex flex-col items-center justify-center gap-1 h-full text-sm text-text-muted">
        <span>Couldn't load server stats.</span>
        <button type="button" onClick={loadStats} className="text-accent hover:underline">
          Try again
        </button>
      </div>
    );
  }

  if (!stats) {
    return (
      <div className="flex items-center justify-center h-full text-text-muted text-sm">
        Loading stats...
      </div>
    );
  }

  const backup = describeBackup(lastBackupAt);

  return (
    <div className="flex flex-col gap-3 h-full p-1 overflow-auto">
      {/* Gauges row */}
      <div className="grid grid-cols-3 gap-2 justify-items-center">
        <CircularGauge percent={stats.cpu_percent} label="CPU" icon={Cpu} color="var(--color-accent)" />
        <CircularGauge percent={stats.memory_percent} label="Memory" icon={Server} color="#8b5cf6" />
        <CircularGauge percent={stats.disk_percent} label="Disk" icon={HardDrive} color="var(--color-warning)" />
      </div>

      {/* Uptime and backup age sit above the chart so the default 2x2 size shows them */}
      <div className="flex flex-wrap justify-around gap-x-3 gap-y-1 text-xs text-text-secondary">
        <div className="flex items-center gap-1 whitespace-nowrap">
          <Wifi className="w-3 h-3" />
          <span>{stats.active_connections} conn</span>
        </div>
        <div className="whitespace-nowrap">
          <span>Mem: {formatBytes(stats.memory_used_bytes)} / {formatBytes(stats.memory_total_bytes)}</span>
        </div>
        <div className="flex flex-wrap justify-center gap-x-2">
          <span>Up: {formatUptime(stats.uptime_seconds)}</span>
          {backup && (
            <span className={backup.stale ? 'text-error' : undefined} title={lastBackupAt ?? undefined}>
              {backup.text}
            </span>
          )}
        </div>
      </div>
      {/* Sparkline */}
      {cpuHistory.length > 1 && (
        <div className="flex flex-col items-center max-w-full overflow-hidden">
          <span className="text-xs text-text-muted mb-1">CPU History</span>
          <SparklineChart
            data={cpuHistory}
            width={220}
            height={40}
            color="var(--color-accent)"
            fillColor="var(--color-accent)"
            maxPoints={120}
          />
        </div>
      )}

    </div>
  );
}
