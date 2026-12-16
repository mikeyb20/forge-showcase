type Category = 'api' | 'auth' | 'chat' | 'dashboard' | 'media' | 'notifications' | 'ws' | 'ui' | 'general';
type LogLevel = 'debug' | 'info' | 'warn' | 'error';

declare global {
  interface Window {
    __FORGE_LOG_LEVEL?: LogLevel;
    __FORGE_LOG_CATEGORIES?: string;
    __FORGE_LOG_ENABLED?: boolean;
  }
}

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

function getMinLevel(): LogLevel {
  if (window.__FORGE_LOG_LEVEL) return window.__FORGE_LOG_LEVEL;
  return import.meta.env.DEV ? 'debug' : 'warn';
}

function isEnabled(): boolean {
  if (typeof window.__FORGE_LOG_ENABLED === 'boolean') return window.__FORGE_LOG_ENABLED;
  return true;
}

function isCategoryEnabled(category: Category): boolean {
  if (!window.__FORGE_LOG_CATEGORIES) return true;
  const cats = window.__FORGE_LOG_CATEGORIES.split(',').map(c => c.trim());
  if (cats.includes('all')) return true;
  return cats.includes(category);
}

function shouldLog(level: LogLevel, category: Category): boolean {
  if (!isEnabled()) return false;
  if (LEVEL_ORDER[level] < LEVEL_ORDER[getMinLevel()]) return false;
  return isCategoryEnabled(category);
}

function formatPrefix(category: Category): string {
  return `[forge:${category}]`;
}

export const logger = {
  debug(category: Category, message: string, ...args: unknown[]): void {
    if (!shouldLog('debug', category)) return;
    console.debug(formatPrefix(category), message, ...args);
  },

  info(category: Category, message: string, ...args: unknown[]): void {
    if (!shouldLog('info', category)) return;
    console.info(formatPrefix(category), message, ...args);
  },

  warn(category: Category, message: string, ...args: unknown[]): void {
    if (!shouldLog('warn', category)) return;
    console.warn(formatPrefix(category), message, ...args);
  },

  error(category: Category, message: string, ...args: unknown[]): void {
    if (!shouldLog('error', category)) return;
    console.error(formatPrefix(category), message, ...args);
  },
};
