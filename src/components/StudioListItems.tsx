import React from 'react';
import {
  Film,
  Image as ImageIcon,
  Link2,
  Music,
  Plus,
  Star,
} from 'lucide-react';
import type { Clip, GridSize, MediaAsset } from '../types';
import { COLOR_TAGS } from '../lib/media';

export interface MediaLibraryRowProps {
  asset: MediaAsset;
  isDragging?: boolean;
  onAddToDeck: (asset: MediaAsset) => void;
  onPromptRelink: (path: string) => void;
  onPointerStartAsset?: (e: React.PointerEvent, asset: MediaAsset) => void;
  onContextMenuAsset?: (e: React.MouseEvent, asset: MediaAsset) => void;
}

export const MediaLibraryRow = React.memo(function MediaLibraryRow({
  asset,
  isDragging = false,
  onAddToDeck,
  onPromptRelink,
  onPointerStartAsset,
  onContextMenuAsset,
}: MediaLibraryRowProps) {
  return (
    <div
      data-asset-id={asset.id}
      onDragStart={(e) => e.preventDefault()}
      onContextMenu={(e) => onContextMenuAsset?.(e, asset)}
      onPointerDown={(e) => {
        if (!asset.available) return;
        if (e.button !== 0) return;
        if ((e.target as HTMLElement)?.closest('button')) return;
        onPointerStartAsset?.(e, asset);
      }}
      className={`group flex items-center gap-2.5 rounded-md p-1.5 transition-colors ${
        asset.available ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'
      } ${
        isDragging ? 'bg-vj-primary-soft opacity-60 ring-1 ring-vj-primary' : 'hover:bg-vj-surface-elevated'
      }`}
    >
      <div className="flex h-[36px] w-[56px] shrink-0 items-center justify-center overflow-hidden rounded border border-vj-border/60 bg-vj-canvas">
        {asset.thumbnail ? (
          <img
            src={asset.thumbnail}
            alt={asset.name}
            loading="lazy"
            decoding="async"
            draggable={false}
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover"
          />
        ) : asset.mediaType === 'image' ? (
          <ImageIcon className="h-4 w-4 text-vj-text-faint" />
        ) : asset.mediaType === 'audio' ? (
          <Music className="h-4 w-4 text-vj-primary" />
        ) : (
          <Film className="h-4 w-4 text-vj-text-faint" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12px] font-medium text-vj-text">
          {asset.name}
        </div>
        <div className="truncate font-mono text-[11px] tabular-nums text-vj-text-muted">
          <span className="capitalize">{asset.mediaType}</span>
          <span className="mx-1 text-vj-border-strong" aria-hidden="true">·</span>
          <span className={!asset.available ? 'text-vj-danger-text' : ''}>
            {asset.available ? asset.duration || asset.extension.slice(1) : 'Missing'}
          </span>
        </div>
      </div>
      {!asset.available ? (
        <button
          type="button"
          title="Relink missing file"
          aria-label={`Relink ${asset.name}`}
          onClick={() => onPromptRelink(asset.path)}
          className="shrink-0 rounded p-1 text-vj-secondary transition-colors hover:bg-vj-secondary-soft cursor-pointer"
        >
          <Link2 className="h-3.5 w-3.5" />
        </button>
      ) : (
        <button
          type="button"
          title="Add to active deck"
          aria-label={`Add ${asset.name} to active deck`}
          onClick={() => onAddToDeck(asset)}
          className="vj-icon-btn vj-icon-btn-sm opacity-50 transition-opacity group-hover:opacity-100 hover:bg-vj-primary-soft hover:text-vj-primary"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
});

export interface DeckClipCardProps {
  clip: Clip;
  deckId: string;
  index: number;
  clipThumb?: string;
  gridSize: GridSize;
  isMissing: boolean;
  isSelected: boolean;
  isActive: boolean;
  isPlayingOrImage: boolean;
  isDragging?: boolean;
  isDropTarget?: boolean;
  stateText: string;
  onSelectAndTrigger: (clip: Clip) => void;
  onContextMenuClip: (e: React.MouseEvent, clip: Clip, deckId: string) => void;
  onPromptRelink: (path: string) => void;
  onPointerStartClip?: (e: React.PointerEvent, clip: Clip) => void;
}

export const DeckClipCard = React.memo(function DeckClipCard({
  clip,
  deckId,
  index,
  clipThumb,
  gridSize,
  isMissing,
  isSelected,
  isActive,
  isPlayingOrImage,
  isDragging = false,
  isDropTarget = false,
  stateText,
  onSelectAndTrigger,
  onContextMenuClip,
  onPromptRelink,
  onPointerStartClip,
}: DeckClipCardProps) {
  return (
    <div
      role="button"
      tabIndex={0}
      data-clip-id={clip.id}
      aria-label={`${clip.name}, ${clip.mediaType}, ${stateText}`}
      onDragStart={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        if ((e.target as HTMLElement)?.closest('button')) return;
        onPointerStartClip?.(e, clip);
      }}
      onClick={() => onSelectAndTrigger(clip)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelectAndTrigger(clip);
        }
      }}
      onContextMenu={(e) => onContextMenuClip(e, clip, deckId)}
      className={`group flex cursor-pointer flex-col overflow-hidden rounded-md border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-vj-primary ${
        isDropTarget
          ? 'border-vj-primary ring-2 ring-vj-primary bg-vj-primary-soft'
          : isDragging
          ? 'border-vj-primary/60 opacity-50'
          : isActive
          ? 'border-vj-primary bg-vj-primary-soft'
          : isSelected
          ? 'border-vj-secondary bg-vj-secondary-soft/70'
          : isMissing
          ? 'border-vj-danger-border bg-vj-danger-soft/60 hover:border-vj-danger'
          : 'border-vj-border bg-vj-surface hover:border-vj-border-strong hover:bg-vj-surface-elevated'
      }`}
    >
      <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden bg-black">
        {clipThumb ? (
          <img
            src={clipThumb}
            alt={clip.name}
            loading="lazy"
            decoding="async"
            draggable={false}
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
          />
        ) : clip.mediaType === 'image' ? (
          <ImageIcon className="h-6 w-6 text-vj-text-faint" />
        ) : clip.mediaType === 'audio' ? (
          <div className="flex flex-col items-center gap-1.5 text-vj-primary">
            <Music className="h-7 w-7" />
            <span className="font-mono text-[10px] uppercase tracking-wider text-vj-text-muted">
              Audio
            </span>
          </div>
        ) : (
          <Film className="h-6 w-6 text-vj-text-faint" />
        )}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-black/80 to-transparent" />
        {index < 9 && (
          <span className="absolute left-1.5 top-1.5 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-vj-text">
            {index + 1}
          </span>
        )}
        {clip.fav && (
          <Star className="absolute right-1.5 top-1.5 h-3.5 w-3.5 fill-vj-secondary text-vj-secondary" />
        )}
        {clip.colorTag && clip.colorTag !== 'none' && (
          <span
            aria-hidden="true"
            style={{
              backgroundColor:
                COLOR_TAGS.find((t) => t.value === clip.colorTag)?.swatch || 'transparent',
            }}
            className="absolute bottom-1.5 left-1.5 h-2.5 w-2.5 rounded-full border border-black/60 shadow"
          />
        )}
        {isMissing && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onPromptRelink(clip.path);
            }}
            title="Relink missing file"
            className="absolute bottom-1.5 right-1.5 flex items-center gap-1 rounded bg-vj-secondary px-1.5 py-0.5 text-[10px] font-semibold text-vj-on-secondary transition-colors hover:bg-vj-secondary-hover cursor-pointer"
          >
            <Link2 className="h-3 w-3" />
            Relink
          </button>
        )}
      </div>
      <div className={gridSize === 'compact' ? 'p-2' : 'p-2.5'}>
        <div className="truncate text-[12px] font-medium text-vj-text">
          {clip.name}
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
          <span className="min-w-0 truncate text-vj-text-muted">
            {gridSize === 'compact' ? (
              clip.duration || <span className="capitalize">{clip.mediaType}</span>
            ) : (
              <>
                <span className="capitalize">{clip.mediaType}</span>
                {clip.duration && (
                  <>
                    <span className="mx-1 text-vj-border-strong" aria-hidden="true">·</span>
                    {clip.duration}
                  </>
                )}
              </>
            )}
          </span>
          <span
            className={`shrink-0 ${
              isMissing
                ? 'text-vj-danger-text'
                : isActive
                ? isPlayingOrImage
                  ? 'text-vj-primary-text'
                  : 'text-vj-secondary-text'
                : 'text-vj-text-faint'
            }`}
          >
            {stateText}
          </span>
        </div>
      </div>
    </div>
  );
});
