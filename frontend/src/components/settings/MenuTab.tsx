import { useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCorners,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import type { CollisionDetection, DragEndEvent } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowUp, GripVertical, Pencil, Trash2 } from 'lucide-react';
import {
  NAV_MENU_LIMITS,
  addNavFolder,
  defaultNavMenu,
  deleteNavFolder,
  moveNavFolder,
  moveNavItem,
  navFolderOf,
  renameNavFolder,
} from '@forge/sdk';
import type { NavFolder, NavMenu } from '@forge/sdk';
import { Button } from '../ui/Button.tsx';
import { OverflowMenu } from '../ui/OverflowMenu.tsx';
import { NAV_ITEMS } from '../layout/navItems.ts';
import { saveNavMenu, useNavMenu } from '../layout/navMenuStore.ts';
import { useAuth } from '../../hooks/useAuth.ts';
import { SettingsPanel } from './SettingsPanel.tsx';

const FOLDER_DROP = 'folder:';

// Over several lists, the pointer decides: a page under it, else the folder under it (an empty
// folder has no pages to hit), else the nearest corner (keyboard drags have no pointer).
const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  if (hits.length > 0) {
    const page = hits.find((h) => !String(h.id).startsWith(FOLDER_DROP));
    return [page ?? hits[0]!];
  }
  return closestCorners(args);
};

function MenuItemRow({
  path,
  folder,
  menu,
  onMove,
}: {
  path: string;
  folder: NavFolder;
  menu: NavMenu;
  onMove: (path: string, folderId: string, index: number) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: path });
  const item = NAV_ITEMS[path];
  if (!item) return null;
  const Icon = item.icon;
  const index = folder.items.indexOf(path);
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 }}
      className="flex items-center gap-2 rounded-md px-2 py-1.5 bg-surface-primary border border-border-subtle"
      data-testid={`menu-item-${path}`}
    >
      <button
        type="button"
        className="shrink-0 p-0.5 text-text-muted cursor-grab active:cursor-grabbing touch-none"
        aria-label={`Drag ${item.label}`}
        {...attributes}
        {...listeners}
      >
        <GripVertical className="w-4 h-4" />
      </button>
      <Icon className="w-4 h-4 text-text-secondary shrink-0" aria-hidden="true" />
      <span className="flex-1 min-w-0 text-sm text-text-primary truncate">{item.label}</span>
      {/* The same moves without dragging (keyboard, screen readers, small screens). */}
      <OverflowMenu
        label={`Move ${item.label}`}
        items={[
          { label: 'Move up', onSelect: () => onMove(path, folder.id, index - 1), disabled: index === 0 },
          {
            label: 'Move down',
            onSelect: () => onMove(path, folder.id, index + 1),
            disabled: index === folder.items.length - 1,
          },
          ...menu.folders
            .filter((f) => f.id !== folder.id)
            .map((f) => ({ label: `Move to ${f.name}`, onSelect: () => onMove(path, f.id, f.items.length) })),
        ]}
      />
    </li>
  );
}

function FolderCard({
  folder,
  index,
  menu,
  onChange,
  onMove,
}: {
  folder: NavFolder;
  index: number;
  menu: NavMenu;
  onChange: (next: NavMenu) => void;
  onMove: (path: string, folderId: string, index: number) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: FOLDER_DROP + folder.id });
  const [editing, setEditing] = useState<string | null>(null);

  const saveName = () => {
    if (editing !== null) onChange(renameNavFolder(menu, folder.id, editing));
    setEditing(null);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      saveName();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setEditing(null);
    }
  };
  const canDelete = menu.folders.length > 1;

  return (
    <section
      className={`rounded-lg border p-3 flex flex-col gap-2 transition-colors ${
        isOver ? 'border-accent bg-accent-muted' : 'border-border-default'
      }`}
      aria-label={`Folder ${folder.name}`}
      data-testid={`menu-folder-${folder.id}`}
    >
      <div className="flex items-center gap-2">
        {editing !== null ? (
          <input
            autoFocus
            value={editing}
            maxLength={NAV_MENU_LIMITS.name}
            onChange={(e) => setEditing(e.target.value)}
            onKeyDown={onKey}
            onBlur={saveName}
            aria-label="Folder name"
            className="flex-1 min-w-0 rounded-md border border-accent bg-surface-primary px-2 py-1 text-sm text-text-primary
                       focus:outline-none"
          />
        ) : (
          <h4 className="flex-1 min-w-0 text-xs font-semibold uppercase tracking-wide text-text-muted truncate">
            {folder.name}
          </h4>
        )}
        <button
          type="button"
          onClick={() => setEditing(folder.name)}
          aria-label={`Rename ${folder.name}`}
          title="Rename"
          className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-tertiary"
        >
          <Pencil className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onChange(moveNavFolder(menu, folder.id, index - 1))}
          disabled={index === 0}
          aria-label={`Move ${folder.name} up`}
          title="Move up"
          className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-tertiary disabled:opacity-40"
        >
          <ArrowUp className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => onChange(moveNavFolder(menu, folder.id, index + 1))}
          disabled={index === menu.folders.length - 1}
          aria-label={`Move ${folder.name} down`}
          title="Move down"
          className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-tertiary disabled:opacity-40"
        >
          <ArrowDown className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => {
            const next = deleteNavFolder(menu, folder.id);
            if (next) onChange(next);
          }}
          disabled={!canDelete}
          aria-label={`Delete ${folder.name}`}
          title={canDelete ? 'Delete (its pages move to the folder above)' : 'The menu needs one folder'}
          className="p-1 rounded text-text-muted hover:text-error hover:bg-surface-tertiary disabled:opacity-40"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
      <SortableContext items={folder.items} strategy={verticalListSortingStrategy}>
        <ul ref={setNodeRef} className="flex flex-col gap-1 min-h-9" aria-label={`Pages in ${folder.name}`}>
          {folder.items.map((path) => (
            <MenuItemRow key={path} path={path} folder={folder} menu={menu} onMove={onMove} />
          ))}
          {folder.items.length === 0 && (
            <li className="text-xs text-text-muted px-2 py-2">Empty. Drag a page here.</li>
          )}
        </ul>
      </SortableContext>
    </section>
  );
}

/**
 * Settings > Menu (fix item 59): the left menu's folders. Make, rename, reorder and delete
 * folders; drag pages between folders and within one (or use each page's ⋯ menu); "Reset to
 * default" puts back Today, Media and Tools. Every change saves at once on the server, so the
 * menu is the same on every browser the user signs in on.
 */
export function MenuTab() {
  const { user } = useAuth();
  const { menu, loaded, saving, error } = useNavMenu(user?.id);
  const [newName, setNewName] = useState('');

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const change = (next: NavMenu) => void saveNavMenu(next);
  const move = (path: string, folderId: string, index: number) => change(moveNavItem(menu, path, folderId, index));

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const path = String(active.id);
    const overId = String(over.id);
    if (overId.startsWith(FOLDER_DROP)) {
      const folder = menu.folders.find((f) => f.id === overId.slice(FOLDER_DROP.length));
      if (folder) move(path, folder.id, folder.items.length);
      return;
    }
    const target = navFolderOf(menu, overId);
    if (!target) return;
    // Takes the place of the page it was dropped on (within one folder this is arrayMove).
    move(path, target.id, target.items.indexOf(overId));
  };

  const addFolder = (e: FormEvent) => {
    e.preventDefault();
    const next = addNavFolder(menu, newName);
    if (!next) return;
    change(next);
    setNewName('');
  };

  const full = menu.folders.length >= NAV_MENU_LIMITS.folders;

  return (
    <SettingsPanel
      title="Menu"
      hint="Group the left menu's pages into folders. Drag a page to move it. Changes save at once and show on every browser you sign in on."
    >
      <div className="flex flex-col gap-3" aria-busy={!loaded}>
        <DndContext sensors={sensors} collisionDetection={collision} onDragEnd={onDragEnd}>
          {menu.folders.map((folder, i) => (
            <FolderCard key={folder.id} folder={folder} index={i} menu={menu} onChange={change} onMove={move} />
          ))}
        </DndContext>

        <form onSubmit={addFolder} className="flex flex-wrap items-center gap-2">
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            maxLength={NAV_MENU_LIMITS.name}
            placeholder={full ? 'The menu is full (20 folders)' : 'New folder name'}
            aria-label="New folder name"
            disabled={full}
            className="flex-1 min-w-[10rem] rounded-md border border-border-default bg-surface-primary px-3 py-1.5 text-sm
                       text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent"
          />
          <Button type="submit" variant="tonal" className="text-sm py-1.5" disabled={full || !newName.trim()}>
            Add folder
          </Button>
        </form>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button type="button" variant="ghost" className="text-sm px-2 py-1" onClick={() => change(defaultNavMenu())}>
            Reset to default
          </Button>
          <span className="text-xs text-text-muted" role="status" aria-live="polite">
            {saving ? 'Saving…' : !loaded ? 'Loading your menu…' : ''}
          </span>
          {error && (
            <span role="alert" className="text-xs text-error">
              {error}
            </span>
          )}
        </div>
      </div>
    </SettingsPanel>
  );
}
