import type { Message } from '../types/chat.ts';

export interface ChannelCacheEntry {
  items: Message[];
  hasMore: boolean;
  nextCursor: number | undefined;
  loaded: boolean;
}

export class MessageCache {
  private channels: Map<number, ChannelCacheEntry> = new Map();

  private ensure(channelId: number): ChannelCacheEntry {
    let entry = this.channels.get(channelId);
    if (!entry) {
      entry = { items: [], hasMore: false, nextCursor: undefined, loaded: false };
      this.channels.set(channelId, entry);
    }
    return entry;
  }

  getItems(channelId: number): Message[] {
    return this.ensure(channelId).items;
  }

  getEntry(channelId: number): ChannelCacheEntry {
    return this.ensure(channelId);
  }

  hasById(channelId: number, messageId: number): boolean {
    return this.ensure(channelId).items.some((m) => m.id === messageId);
  }

  append(channelId: number, msg: Message): void {
    const entry = this.ensure(channelId);
    entry.items = [...entry.items, msg];
  }

  prepend(channelId: number, items: Message[], hasMore: boolean, nextCursor: number | undefined): void {
    const entry = this.ensure(channelId);
    entry.items = [...items, ...entry.items];
    entry.hasMore = hasMore;
    entry.nextCursor = nextCursor;
  }

  resolveOptimistic(channelId: number, tempId: string, real: Message): boolean {
    const entry = this.ensure(channelId);
    const idx = entry.items.findIndex((m) => m.tempId === tempId);
    if (idx === -1) return false;
    entry.items = entry.items.map((m, i) => (i === idx ? real : m));
    return true;
  }

  resolveOptimisticBySender(channelId: number, senderId: number, serverId: number): boolean {
    const entry = this.ensure(channelId);
    const idx = entry.items.findIndex((m) => m.isPending && m.senderId === senderId);
    if (idx === -1) return false;
    entry.items = entry.items.map((m, i) => {
      if (i !== idx) return m;
      const next = { ...m, id: serverId };
      delete next.isPending;
      return next;
    });
    return true;
  }

  update(channelId: number, messageId: number, patch: Partial<Message>): boolean {
    const entry = this.ensure(channelId);
    let found = false;
    entry.items = entry.items.map((m) => {
      if (m.id !== messageId) return m;
      found = true;
      return { ...m, ...patch };
    });
    return found;
  }

  remove(channelId: number, messageId: number): boolean {
    const entry = this.ensure(channelId);
    const before = entry.items.length;
    entry.items = entry.items.filter((m) => m.id !== messageId);
    return entry.items.length !== before;
  }

  removeByTempId(channelId: number, tempId: string): boolean {
    const entry = this.ensure(channelId);
    const before = entry.items.length;
    entry.items = entry.items.filter((m) => m.tempId !== tempId);
    return entry.items.length !== before;
  }

  replace(channelId: number, items: Message[], hasMore: boolean, nextCursor: number | undefined): void {
    const entry = this.ensure(channelId);
    entry.items = items;
    entry.hasMore = hasMore;
    entry.nextCursor = nextCursor;
    entry.loaded = true;
  }

  refetch(channelId: number, items: Message[], hasMore: boolean, nextCursor: number | undefined): void {
    const entry = this.ensure(channelId);
    const pending = entry.items.filter((m) => m.isPending);
    entry.items = [...items, ...pending];
    entry.hasMore = hasMore;
    entry.nextCursor = nextCursor;
  }

  markNoMore(channelId: number): void {
    this.ensure(channelId).hasMore = false;
  }

  markLoaded(channelId: number): void {
    this.ensure(channelId).loaded = true;
  }

  deleteChannel(channelId: number): void {
    this.channels.delete(channelId);
  }
}
