type Category = 'api' | 'auth' | 'chat' | 'dashboard' | 'media' | 'notifications' | 'ws' | 'ui' | 'general';

function prefix(category: Category): string {
  return `[forge:${category}]`;
}

export const logger = {
  debug(category: Category, message: string, ...args: unknown[]): void {
    console.debug(prefix(category), message, ...args);
  },
  info(category: Category, message: string, ...args: unknown[]): void {
    console.info(prefix(category), message, ...args);
  },
  warn(category: Category, message: string, ...args: unknown[]): void {
    console.warn(prefix(category), message, ...args);
  },
  error(category: Category, message: string, ...args: unknown[]): void {
    console.error(prefix(category), message, ...args);
  },
};
