export interface PushedNotification {
  title: string;
  body: string;
  targetUrl?: string;
  notificationId?: number;
}

type Listener = (n: PushedNotification | null) => void;

let currentValue: PushedNotification | null = null;
const subscribers = new Set<Listener>();

export const foregroundStore = {
  get(): PushedNotification | null {
    return currentValue;
  },
  set(n: PushedNotification | null): void {
    currentValue = n;
    for (const l of subscribers) l(n);
  },
  subscribe(l: Listener): () => void {
    subscribers.add(l);
    return () => {
      subscribers.delete(l);
    };
  },
};
