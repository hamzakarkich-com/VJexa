import { useEffect, useState } from 'react';
import { Copy, Edit3, Layers, Star, Trash2, ChevronRight, FolderOutput } from 'lucide-react';
import type { Clip, Deck } from '../types';

interface ContextMenuProps {
  x: number;
  y: number;
  clip: Clip;
  decks: Deck[];
  currentDeckId: string;
  onPlayNewLayer: () => void;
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
  onPlayNewLayer,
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
    window.addEventListener('mousedown', close);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('resize', close);
    };
  }, [onClose]);

  const left = Math.min(x, window.innerWidth - 220);
  const top = Math.min(y, window.innerHeight - 280);

  return (
    <div
      style={{ left, top }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 w-[208px] rounded-md border border-[#2d3345] bg-[#151821] py-1.5 shadow-2xl text-[12px]"
    >
      <button
        type="button"
        onClick={() => {
          onPlayNewLayer();
          onClose();
        }}
        className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-[#e6e9f2] hover:bg-[#222342] cursor-pointer"
      >
        <Layers className="h-3.5 w-3.5 text-[#8380ff]" />
        Play on new layer
      </button>
      <button
        type="button"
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
            <div className="absolute left-full top-0 z-50 min-w-[152px] rounded-md border border-[#2d3345] bg-[#151821] py-1 shadow-2xl">
              {otherDecks.map((d) => (
                <button
                  key={d.id}
                  type="button"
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
