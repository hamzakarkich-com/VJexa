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
      className="fixed z-50 w-[208px] rounded-md border border-[#2d3345] bg-[#151821] py-1.5 shadow-2xl text-[12px]"
    >
      {isMissing && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onRelink();
            onClose();
          }}
          className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-[#fbbf24] hover:bg-[#2c2512] cursor-pointer"
        >
          <Link2 className="h-3.5 w-3.5" />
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
        className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-[#e6e9f2] hover:bg-[#222342] cursor-pointer"
      >
        <Layers className="h-3.5 w-3.5 text-[#8380ff]" />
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
          className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-[#e6e9f2] hover:bg-[#1c202c] cursor-pointer"
        >
          <Square className="h-3.5 w-3.5 text-[#939bb0]" />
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
        className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-[#e6e9f2] hover:bg-[#1c202c] cursor-pointer"
      >
        <Edit3 className="h-3.5 w-3.5 text-[#939bb0]" />
        Rename clip
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onToggleFav();
          onClose();
        }}
        className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-[#e6e9f2] hover:bg-[#1c202c] cursor-pointer"
      >
        <Star
          className={`h-3.5 w-3.5 ${clip.fav ? 'fill-[#eab308] text-[#eab308]' : 'text-[#939bb0]'}`}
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
        className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-[#e6e9f2] hover:bg-[#1c202c] cursor-pointer"
      >
        <Copy className="h-3.5 w-3.5 text-[#939bb0]" />
        Duplicate
      </button>

      <div className="my-1 border-t border-[#262b38]" />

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
            className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[#e6e9f2] hover:bg-[#1c202c] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <span className="flex items-center gap-2.5">
              <FolderOutput className="h-3.5 w-3.5 text-[#939bb0]" />
              {verb === 'move' ? 'Move to deck' : 'Copy to deck'}
            </span>
            <ChevronRight className="h-3.5 w-3.5 text-[#7c8499]" />
          </button>

          {subMenu === verb && otherDecks.length > 0 && (
            <div
              role="menu"
              className={`absolute top-0 z-50 min-w-[152px] rounded-md border border-[#2d3345] bg-[#151821] py-1 shadow-2xl ${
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
                  className="block w-full truncate px-3 py-1.5 text-left text-[#e6e9f2] hover:bg-[#1c202c] cursor-pointer"
                >
                  {d.name}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}

      <div className="my-1 border-t border-[#262b38]" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onRemove();
          onClose();
        }}
        className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-[#f87171] hover:bg-[#3a1a1f] cursor-pointer"
      >
        <Trash2 className="h-3.5 w-3.5" />
        Remove clip
      </button>
    </div>
  );
}
