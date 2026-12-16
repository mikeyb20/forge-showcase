import { useState, useEffect, useCallback } from 'react';
import { Rss, Plus, Trash2, Settings, ExternalLink, X } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { dashboardApi, safeHttpUrl } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';
import type { RSSFeed } from '@forge/sdk';

export function RSSWidget() {
  const [feeds, setFeeds] = useState<RSSFeed[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [showManage, setShowManage] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [adding, setAdding] = useState(false);

  const fetchFeeds = useCallback(async () => {
    try {
      const data = await dashboardApi.getRSSFeeds();
      setFeeds(data.feeds);
      setError('');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load feeds';
      setError(msg);
      logger.error('dashboard', 'RSS fetch failed', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchFeeds();
    const interval = setInterval(fetchFeeds, 10 * 60 * 1000);
    return () => clearInterval(interval);
  }, [fetchFeeds]);

  const handleAdd = async () => {
    if (!urlInput.trim()) return;
    setAdding(true);
    try {
      await dashboardApi.addRSSFeed(urlInput.trim());
      setUrlInput('');
      await fetchFeeds();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to add feed';
      setError(msg);
    } finally {
      setAdding(false);
    }
  };

  const handleRemove = async (feedId: number) => {
    try {
      await dashboardApi.removeRSSFeed(feedId);
      setFeeds((prev) => prev.filter((f) => f.id !== feedId));
    } catch (err) {
      logger.error('dashboard', 'Failed to remove feed', err);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="w-6 h-6 border-2 border-border-default border-t-accent rounded-full animate-spin" />
      </div>
    );
  }

  // Manage feeds view
  if (showManage) {
    return (
      <div className="flex flex-col h-full gap-2">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium text-text-primary">Manage Feeds</span>
          <button onClick={() => setShowManage(false)} className="p-1 text-text-muted hover:text-text-primary">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
        <div className="flex gap-2">
          <input
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleAdd()}
            placeholder="https://example.com/feed.xml"
            className="flex-1 px-2 py-1.5 text-xs bg-surface-primary border border-border-default rounded-md text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
          />
          <button
            onClick={handleAdd}
            disabled={adding}
            className="px-2 py-1.5 text-xs font-medium bg-accent text-on-accent rounded-md hover:bg-accent/80 disabled:opacity-50"
          >
            <Plus className="w-3 h-3" />
          </button>
        </div>
        {error && <p className="text-xs text-error">{error}</p>}
        <div className="flex-1 overflow-auto space-y-1">
          {feeds.map((feed) => (
            <div key={feed.id} className="flex items-center justify-between py-1 px-2 rounded bg-surface-primary">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-text-primary truncate">{feed.title || feed.url}</p>
                <p className="text-[10px] text-text-muted truncate">{feed.url}</p>
              </div>
              <button onClick={() => handleRemove(feed.id)} className="p-1 text-text-muted hover:text-error flex-shrink-0">
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))}
          {feeds.length === 0 && <p className="text-xs text-text-muted text-center py-4">No feeds added yet</p>}
        </div>
      </div>
    );
  }

  // No feeds: show add form
  if (feeds.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3">
        <Rss className="w-8 h-8 text-text-muted" />
        <p className="text-sm text-text-muted">No RSS feeds</p>
        <div className="flex gap-2 w-full">
          <input
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleAdd()}
            placeholder="Feed URL"
            className="flex-1 px-2 py-1.5 text-xs bg-surface-primary border border-border-default rounded-md text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
          />
          <button
            onClick={handleAdd}
            disabled={adding}
            className="px-3 py-1.5 text-xs font-medium bg-accent text-on-accent rounded-md hover:bg-accent/80 disabled:opacity-50"
          >
            Add
          </button>
        </div>
        {error && <p className="text-xs text-error">{error}</p>}
      </div>
    );
  }

  // Collect all items from all feeds, sorted by date
  const allItems = feeds
    .flatMap((feed) =>
      feed.items.map((item) => ({ ...item, source: feed.title || feed.url }))
    )
    // A feed is someone else's content: only plain http(s) links are kept (audit C-9).
    .flatMap((item) => {
      const link = safeHttpUrl(item.link);
      return link ? [{ ...item, link }] : [];
    })
    .sort((a, b) => {
      const da = a.pub_date ? new Date(a.pub_date).getTime() : 0;
      const db = b.pub_date ? new Date(b.pub_date).getTime() : 0;
      return db - da;
    })
    .slice(0, 20);

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs text-text-muted">{feeds.length} feed{feeds.length !== 1 ? 's' : ''}</span>
        <button onClick={() => setShowManage(true)} className="p-1 text-text-muted hover:text-text-primary">
          <Settings className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="flex-1 overflow-auto space-y-1.5">
        {allItems.map((item, i) => (
          <a
            key={`${item.link}-${i}`}
            href={item.link}
            target="_blank"
            rel="noopener noreferrer"
            className="block py-1.5 px-2 rounded hover:bg-surface-primary/50 group"
          >
            <div className="flex items-start gap-1">
              <span className="text-xs text-text-primary group-hover:text-accent line-clamp-2 flex-1">
                {item.title || 'Untitled'}
              </span>
              <ExternalLink className="w-3 h-3 text-text-muted opacity-0 group-hover:opacity-100 flex-shrink-0 mt-0.5" />
            </div>
            <div className="flex items-center gap-2 mt-0.5">
              <span className="text-[10px] text-text-muted truncate">{item.source}</span>
              {item.pub_date && (
                <span className="text-[10px] text-text-muted flex-shrink-0">
                  {formatDistanceToNow(new Date(item.pub_date), { addSuffix: true })}
                </span>
              )}
            </div>
          </a>
        ))}
        {allItems.length === 0 && <p className="text-xs text-text-muted text-center py-4">No articles yet</p>}
      </div>
    </div>
  );
}
