import { useState } from 'react';
import { X } from 'lucide-react';

interface PlaylistDialogProps {
  open: boolean;
  onClose: () => void;
  onSave: (name: string, isShared: boolean) => void;
  initialName?: string;
  initialShared?: boolean;
  title?: string;
}

export function PlaylistDialog({
  open,
  onClose,
  onSave,
  initialName = '',
  initialShared = false,
  title = 'New Playlist',
}: PlaylistDialogProps) {
  const [name, setName] = useState(initialName);
  const [isShared, setIsShared] = useState(initialShared);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    onSave(name.trim(), isShared);
    setName('');
    setIsShared(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="fixed inset-0 bg-black/50" onClick={onClose} />
      <div className="relative bg-surface-primary border border-border-default rounded-lg shadow-lg w-full max-w-sm p-6">
        <button
          onClick={onClose}
          className="absolute top-3 right-3 p-1 text-text-muted hover:text-text-primary"
        >
          <X size={18} />
        </button>

        <h2 className="text-lg font-semibold text-text-primary mb-4">{title}</h2>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="playlist-name" className="block text-sm font-medium text-text-secondary mb-1">
              Name
            </label>
            <input
              id="playlist-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 bg-surface-secondary border border-border-default rounded-md text-text-primary text-sm focus:outline-none focus:border-accent"
              placeholder="My Playlist"
              autoFocus
            />
          </div>

          <label className="flex items-center gap-2 text-sm text-text-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={isShared}
              onChange={(e) => setIsShared(e.target.checked)}
              className="accent-accent"
            />
            Shared (visible to all users)
          </label>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm text-text-secondary hover:text-text-primary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!name.trim()}
              className="px-4 py-2 text-sm bg-accent text-on-accent rounded-md hover:bg-accent/90 disabled:opacity-50"
            >
              Save
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
