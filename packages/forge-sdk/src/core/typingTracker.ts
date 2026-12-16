export interface TypingUser {
  userId: number;
  username: string;
  expiresAt: number;
}

export type Clock = () => number;

export interface TypingTrackerOptions {
  now?: Clock;
  ttlMs?: number;
}

export class TypingTracker {
  private readonly now: Clock;
  private readonly ttlMs: number;
  private users: Map<number, TypingUser> = new Map();

  constructor(opts: TypingTrackerOptions = {}) {
    this.now = opts.now ?? (() => Date.now());
    this.ttlMs = opts.ttlMs ?? 5000;
  }

  add(userId: number, username: string): void {
    this.users.set(userId, { userId, username, expiresAt: this.now() + this.ttlMs });
  }

  remove(userId: number): boolean {
    return this.users.delete(userId);
  }

  cleanup(): boolean {
    const threshold = this.now();
    let changed = false;
    for (const [id, entry] of this.users) {
      if (entry.expiresAt <= threshold) {
        this.users.delete(id);
        changed = true;
      }
    }
    return changed;
  }

  getActive(): TypingUser[] {
    return Array.from(this.users.values()).map((u) => ({ ...u }));
  }

  clear(): void {
    this.users.clear();
  }

  size(): number {
    return this.users.size;
  }
}
