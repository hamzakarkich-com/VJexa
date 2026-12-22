import { useEffect, useState } from 'react';
import {
  ChevronRight,
  Copy,
  Edit3,
  FolderOutput,
  Layers,
  Link2,
  Square,
  Star,
  Trash2,
} from 'lucide-react';
import type { Clip, Deck } from '../types';

interface ContextMenuProps {
  x: number;
  y: number;
  clip: Clip;
  decks: Deck[];
  currentDeckId: string;
  isActive: boolean;
  isMissing: boolean;
  onPlayNewLayer: () => void;
  onStopClip: () => void;
  onRelink: () => void;
  onRename: () => void;
  onRemove: () => void;
  onToggleFav: () => void;
  onDuplicate: () => void;
  onMoveToDeck: (targetDeckId: string) => void;
  onCopyToDeck: (targetDeckId: string) => void;
  onClose: () => void;
}

export function ContextMenu({
  x,
  y,
  clip,
  decks,
  currentDeckId,
  isActive,
  isMissing,
  onPlayNewLayer,
  onStopClip,
  onRelink,
  onRename,
  onRemove,
  onToggleFav,
  onDuplicate,
  onMoveToDeck,
  onCopyToDeck,
  onClose,
}: ContextMenuProps) {
  const [subMenu, setSubMenu] = useState<'move' | 'copy' | null>(null);
  const otherDecks = decks.filter((d) => d.id !== currentDeckId);

  useEffect(() => {
    const close = () => onClose();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  const left = Math.max(8, Math.min(x, window.innerWidth - 224));
  const top = Math.max(8, Math.min(y, window.innerHeight - 320));
  const openSubLeft = left + 208 + 160 > window.innerWidth;

  return (
    <div
      role="menu"
      aria-label={`Actions for ${clip.name}`}
      style={{ left, top }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      className="vj-panel-in fixed z-50 w-[212px] rounded-md border border-vj-border-strong bg-vj-surface py-1.5 shadow-2xl text-[12px]"
    >
      {isMissing && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onRelink();
            onClose();
          }}
          className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-vj-secondary-text transition-colors hover:bg-vj-secondary-soft cursor-pointer"
        >
          <Link2 className="h-3.5 w-3.5 text-vj-secondary" />
          Relink missing file
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onPlayNewLayer();
          onClose();
        }}
        className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-vj-text transition-colors hover:bg-vj-primary-soft cursor-pointer"
      >
        <Layers className="h-3.5 w-3.5 text-vj-primary" />
        Play on new layer
      </button>
      {isActive && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onStopClip();
            onClose();
          }}
          className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
        >
          <Square className="h-3.5 w-3.5 text-vj-text-muted" />
          Stop active layer
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onRename();
          onClose();
        }}
        className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <Edit3 className="h-3.5 w-3.5 text-vj-text-muted" />
        Rename clip
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onToggleFav();
          onClose();
        }}
        className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <Star
          className={`h-3.5 w-3.5 ${clip.fav ? 'fill-vj-secondary text-vj-secondary' : 'text-vj-text-muted'}`}
        />
        {clip.fav ? 'Remove favorite' : 'Add favorite'}
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onDuplicate();
          onClose();
        }}
        className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <Copy className="h-3.5 w-3.5 text-vj-text-muted" />
        Duplicate
      </button>

      <div className="my-1 border-t border-vj-border" />

      {(['move', 'copy'] as const).map((verb) => (
        <div
          key={verb}
          className="relative"
          onMouseEnter={() => setSubMenu(verb)}
          onMouseLeave={() => setSubMenu((cur) => (cur === verb ? null : cur))}
        >
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            disabled={otherDecks.length === 0}
            className="flex w-full items-center justify-between px-3 py-1.5 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <span className="flex items-center gap-2.5">
              <FolderOutput className="h-3.5 w-3.5 text-vj-text-muted" />
              {verb === 'move' ? 'Move to deck' : 'Copy to deck'}
            </span>
            <ChevronRight className="h-3.5 w-3.5 text-vj-text-muted" />
          </button>

          {subMenu === verb && otherDecks.length > 0 && (
            <div
              role="menu"
              className={`vj-panel-in absolute top-0 z-50 min-w-[156px] rounded-md border border-vj-border-strong bg-vj-surface py-1 shadow-2xl ${
                openSubLeft ? 'right-full' : 'left-full'
              }`}
            >
              {otherDecks.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    if (verb === 'move') onMoveToDeck(d.id);
                    else onCopyToDeck(d.id);
                    onClose();
                  }}
                  className="block w-full truncate px-3 py-1.5 text-left text-vj-text transition-colors hover:bg-vj-primary-soft hover:text-vj-primary-text cursor-pointer"
                >
                  {d.name}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}

      <div className="my-1 border-t border-vj-border" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onRemove();
          onClose();
        }}
        className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-vj-danger-text transition-colors hover:bg-vj-danger-soft cursor-pointer"
      >
        <Trash2 className="h-3.5 w-3.5" />
        Remove clip
      </button>
    </div>
  );
}
