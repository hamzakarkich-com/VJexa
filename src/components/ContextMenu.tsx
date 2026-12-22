import { useEffect, useState } from 'react';
import type { Clip, Deck } from '../types';

interface ContextMenuProps {
  x: number;
  y: number;
  clip: Clip;
  decks: Deck[];
  currentDeckId: string;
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

  const left = Math.min(x, window.innerWidth - 210);
  const top = Math.min(y, window.innerHeight - 250);

  return (
    <div
      style={{ left, top }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 w-[196px] border border-[#30343b] bg-[#1b1d21] py-1 shadow-2xl text-[12px]"
    >
      <button
        type="button"
        onClick={() => {
          onRename();
          onClose();
        }}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[#dfe2e7] hover:bg-[#2a2d33] cursor-pointer"
      >
        <img src="/assets/icons/edit.svg" alt="" className="h-3.5 w-3.5" />
        Rename clip
      </button>
      <button
        type="button"
        onClick={() => {
          onRemove();
          onClose();
        }}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[#dfe2e7] hover:bg-[#2a2d33] cursor-pointer"
      >
        <img src="/assets/icons/trash.svg" alt="" className="h-3.5 w-3.5" />
        Remove clip
      </button>
      <button
        type="button"
        onClick={() => {
          onToggleFav();
          onClose();
        }}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[#dfe2e7] hover:bg-[#2a2d33] cursor-pointer"
      >
        <img src="/assets/icons/star.svg" alt="" className="h-3.5 w-3.5" />
        {clip.fav ? 'Remove favorite' : 'Add favorite'}
      </button>
      <button
        type="button"
        onClick={() => {
          onDuplicate();
          onClose();
        }}
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[#dfe2e7] hover:bg-[#2a2d33] cursor-pointer"
      >
        <img src="/assets/icons/copy.svg" alt="" className="h-3.5 w-3.5" />
        Duplicate
      </button>

      <div className="my-1 border-t border-[#30343b]" />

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
            className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[#dfe2e7] hover:bg-[#2a2d33] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <img src="/assets/icons/deck.svg" alt="" className="h-3.5 w-3.5" />
              {verb === 'move' ? 'Move to deck' : 'Copy to deck'}
            </span>
            <span className="text-[10px] text-[#7d8592]">▸</span>
          </button>

          {subMenu === verb && otherDecks.length > 0 && (
            <div className="absolute left-full top-0 z-50 min-w-[140px] border border-[#30343b] bg-[#1b1d21] py-1 shadow-2xl">
              {otherDecks.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => {
                    if (verb === 'move') onMoveToDeck(d.id);
                    else onCopyToDeck(d.id);
                    onClose();
                  }}
                  className="block w-full truncate px-3 py-1.5 text-left text-[#dfe2e7] hover:bg-[#2a2d33] cursor-pointer"
                >
                  {d.name}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
