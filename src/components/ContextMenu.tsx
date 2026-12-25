import { useEffect, useState } from 'react';
import {
  Activity,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Edit3,
  EyeOff,
  FolderInput,
  FolderOutput,
  Layers,
  LayoutGrid,
  Link2,
  Plus,
  Scissors,
  Square,
  Star,
  TextSelect,
  Trash2,
  Type,
  Upload,
  Video,
} from 'lucide-react';
import type { Clip, ColorTag, Deck, GridSize, MediaAsset } from '../types';
import { COLOR_TAGS } from '../lib/media';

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
  onSetColorTag: (tag: ColorTag) => void;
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
  onSetColorTag,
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

  const left = Math.max(8, Math.min(x, window.innerWidth - 228));
  const top = Math.max(8, Math.min(y, window.innerHeight - 360));
  const openSubLeft = left + 220 + 164 > window.innerWidth;

  return (
    <div
      role="menu"
      aria-label={`Actions for ${clip.name}`}
      style={{ left, top }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      className="vj-panel-in vj-menu-surface fixed z-50 w-[220px] py-1.5 text-[12px]"
    >
      {isMissing && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onRelink();
            onClose();
          }}
          className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-secondary-text transition-colors hover:bg-vj-secondary-soft cursor-pointer"
        >
          <Link2 className="h-3.5 w-3.5 shrink-0 text-vj-secondary" />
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
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-text transition-colors hover:bg-vj-primary-soft cursor-pointer"
      >
        <Layers className="h-3.5 w-3.5 shrink-0 text-vj-primary" />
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
          className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
        >
          <Square className="h-3.5 w-3.5 shrink-0 text-vj-text-muted" />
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
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <Edit3 className="h-3.5 w-3.5 shrink-0 text-vj-text-muted" />
        Rename clip
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onToggleFav();
          onClose();
        }}
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <Star
          className={`h-3.5 w-3.5 shrink-0 ${clip.fav ? 'fill-vj-secondary text-vj-secondary' : 'text-vj-text-muted'}`}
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
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <Copy className="h-3.5 w-3.5 shrink-0 text-vj-text-muted" />
        Duplicate
      </button>

      <div className="my-1.5 border-t border-vj-border" />

      <div className="px-3 py-1.5">
        <div className="mb-1.5 text-[11px] font-medium text-vj-text-muted">Color tag</div>
        <div className="flex items-center gap-2">
          {COLOR_TAGS.map((tag) => {
            const active = (clip.colorTag ?? 'none') === tag.value;
            return (
              <button
                key={tag.value}
                type="button"
                title={tag.label}
                aria-label={`Set color tag to ${tag.label}`}
                onClick={() => {
                  onSetColorTag(tag.value);
                  onClose();
                }}
                style={{
                  backgroundColor: tag.value === 'none' ? 'var(--vj-surface-hover)' : tag.swatch,
                }}
                className={`h-4 w-4 rounded-full border transition-transform hover:scale-110 cursor-pointer ${
                  active ? 'border-vj-text ring-2 ring-vj-primary/60' : 'border-vj-border-strong'
                }`}
              />
            );
          })}
        </div>
      </div>

      <div className="my-1.5 border-t border-vj-border" />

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
            aria-expanded={subMenu === verb}
            disabled={otherDecks.length === 0}
            onClick={() => setSubMenu((cur) => (cur === verb ? null : verb))}
            className="flex h-8 w-full items-center justify-between px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
          >
            <span className="flex items-center gap-2.5">
              <FolderOutput className="h-3.5 w-3.5 shrink-0 text-vj-text-muted" />
              {verb === 'move' ? 'Move to deck' : 'Copy to deck'}
            </span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-vj-text-muted" />
          </button>

          {subMenu === verb && otherDecks.length > 0 && (
            <div
              role="menu"
              className={`vj-panel-in vj-menu-surface absolute top-0 z-50 min-w-[164px] py-1 ${
                openSubLeft ? 'right-full mr-1' : 'left-full ml-1'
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
                  className="flex h-8 w-full min-w-0 items-center px-3 text-left text-vj-text transition-colors hover:bg-vj-primary-soft hover:text-vj-primary-text cursor-pointer"
                >
                  <span className="truncate">{d.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ))}

      <div className="my-1.5 border-t border-vj-border" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onRemove();
          onClose();
        }}
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-danger-text transition-colors hover:bg-vj-danger-soft cursor-pointer"
      >
        <Trash2 className="h-3.5 w-3.5 shrink-0" />
        Remove clip
      </button>
    </div>
  );
}

interface WorkspaceContextMenuProps {
  x: number;
  y: number;
  gridSize: GridSize;
  blackout: boolean;
  hasActiveLayers: boolean;
  onImportMedia: () => void;
  onImportFolder: () => void;
  onAddText: () => void;
  onAddCamera: () => void;
  onAddVisualizer: () => void;
  onNewDeck: () => void;
  onCycleGridSize: () => void;
  onToggleBlackout: () => void;
  onStopAll: () => void;
  onClose: () => void;
}

export function WorkspaceContextMenu({
  x,
  y,
  gridSize,
  blackout,
  hasActiveLayers,
  onImportMedia,
  onImportFolder,
  onAddText,
  onAddCamera,
  onAddVisualizer,
  onNewDeck,
  onCycleGridSize,
  onToggleBlackout,
  onStopAll,
  onClose,
}: WorkspaceContextMenuProps) {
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

  const left = Math.max(8, Math.min(x, window.innerWidth - 228));
  const top = Math.max(8, Math.min(y, window.innerHeight - 332));

  return (
    <div
      role="menu"
      aria-label="Workspace actions"
      style={{ left, top }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      className="vj-panel-in vj-menu-surface fixed z-50 w-[220px] py-1.5 text-[12px]"
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onImportMedia();
          onClose();
        }}
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-text transition-colors hover:bg-vj-primary-soft cursor-pointer"
      >
        <Upload className="h-3.5 w-3.5 shrink-0 text-vj-primary" />
        Import media
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onImportFolder();
          onClose();
        }}
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <FolderInput className="h-3.5 w-3.5 shrink-0 text-vj-secondary" />
        Import folder
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onAddText();
          onClose();
        }}
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <Type className="h-3.5 w-3.5 shrink-0 text-vj-text-muted" />
        Add live text
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onAddCamera();
          onClose();
        }}
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <Video className="h-3.5 w-3.5 shrink-0 text-vj-text-muted" />
        Add camera
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onAddVisualizer();
          onClose();
        }}
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <Activity className="h-3.5 w-3.5 shrink-0 text-vj-primary" />
        Live visualizer
      </button>

      <div className="my-1.5 border-t border-vj-border" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onNewDeck();
          onClose();
        }}
        className="flex h-8 w-full items-center justify-between px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <span className="flex items-center gap-2.5">
          <Plus className="h-3.5 w-3.5 shrink-0 text-vj-text-muted" />
          New deck
        </span>
        <span className="font-mono text-[10px] text-vj-text-faint">Ctrl+D</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onCycleGridSize();
          onClose();
        }}
        className="flex h-8 w-full items-center justify-between px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <span className="flex items-center gap-2.5">
          <LayoutGrid className="h-3.5 w-3.5 shrink-0 text-vj-text-muted" />
          Grid size
        </span>
        <span className="font-mono text-[10px] capitalize text-vj-text-faint">{gridSize}</span>
      </button>

      <div className="my-1.5 border-t border-vj-border" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onToggleBlackout();
          onClose();
        }}
        className="flex h-8 w-full items-center justify-between px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <span className="flex items-center gap-2.5">
          <EyeOff
            className={`h-3.5 w-3.5 shrink-0 ${blackout ? 'text-vj-danger-text' : 'text-vj-text-muted'}`}
          />
          {blackout ? 'Restore output' : 'Blackout output'}
        </span>
        <span className="font-mono text-[10px] text-vj-text-faint">B</span>
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={!hasActiveLayers}
        onClick={() => {
          onStopAll();
          onClose();
        }}
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-danger-text transition-colors hover:bg-vj-danger-soft disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
      >
        <Square className="h-3.5 w-3.5 shrink-0" />
        Stop all layers
      </button>
    </div>
  );
}

const TEXT_INPUT_TYPES = new Set([
  '',
  'text',
  'search',
  'url',
  'email',
  'number',
  'tel',
  'password',
]);

type EditableElement = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

interface TextMenuState {
  x: number;
  y: number;
  target: EditableElement;
  selectedText: string;
  selectionStart: number | null;
  selectionEnd: number | null;
  isReadOnly: boolean;
  isInputOrTextarea: boolean;
  hasText: boolean;
}

function getEditableTarget(node: EventTarget | null): EditableElement | null {
  if (!(node instanceof Element)) return null;
  const match = node.closest('input, textarea, [contenteditable="true"]');
  if (!match) return null;
  if (match instanceof HTMLTextAreaElement) {
    return match.disabled ? null : match;
  }
  if (match instanceof HTMLInputElement) {
    const type = (match.getAttribute('type') || 'text').toLowerCase();
    if (!TEXT_INPUT_TYPES.has(type) || match.disabled) return null;
    return match;
  }
  if (match instanceof HTMLElement && match.isContentEditable) {
    return match;
  }
  return null;
}

function safeGetSelection(el: HTMLInputElement | HTMLTextAreaElement): {
  start: number | null;
  end: number | null;
  text: string;
} {
  try {
    const start = el.selectionStart;
    const end = el.selectionEnd;
    if (typeof start === 'number' && typeof end === 'number') {
      return { start, end, text: el.value.slice(start, end) };
    }
  } catch {
    // Inputs like type="number" do not expose selectionStart/selectionEnd.
  }
  const activeSel = window.getSelection()?.toString() ?? '';
  return { start: null, end: null, text: activeSel };
}

function setNativeControlValue(el: HTMLInputElement | HTMLTextAreaElement, nextValue: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function replaceInputSelection(
  el: HTMLInputElement | HTMLTextAreaElement,
  start: number | null,
  end: number | null,
  replacement: string
) {
  if (start === null || end === null) {
    setNativeControlValue(el, el.value + replacement);
    return;
  }
  const nextValue = el.value.slice(0, start) + replacement + el.value.slice(end);
  setNativeControlValue(el, nextValue);
  const cursor = start + replacement.length;
  try {
    el.setSelectionRange(cursor, cursor);
  } catch {
    // Ignore unsupported selection range updates.
  }
}

async function writeClipboardText(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Fallback below.
  }
  try {
    document.execCommand('copy');
  } catch {
    // Ignore clipboard fallback failures.
  }
}

export function GlobalTextContextMenuHost() {
  const [menu, setMenu] = useState<TextMenuState | null>(null);

  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) {
        setMenu(null);
        return;
      }

      e.preventDefault();

      const editable = getEditableTarget(e.target);
      if (!editable) {
        setMenu(null);
        return;
      }

      if (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) {
        const { start, end, text } = safeGetSelection(editable);
        setMenu({
          x: e.clientX,
          y: e.clientY,
          target: editable,
          selectedText: text,
          selectionStart: start,
          selectionEnd: end,
          isReadOnly: editable.readOnly,
          isInputOrTextarea: true,
          hasText: editable.value.length > 0,
        });
        return;
      }

      const selectedText = window.getSelection()?.toString() ?? '';
      setMenu({
        x: e.clientX,
        y: e.clientY,
        target: editable,
        selectedText,
        selectionStart: null,
        selectionEnd: null,
        isReadOnly: false,
        isInputOrTextarea: false,
        hasText: (editable.textContent ?? '').length > 0,
      });
    };

    document.addEventListener('contextmenu', onContextMenu);
    return () => document.removeEventListener('contextmenu', onContextMenu);
  }, []);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menu]);

  if (!menu) return null;

  const left = Math.max(8, Math.min(menu.x, window.innerWidth - 208));
  const top = Math.max(8, Math.min(menu.y, window.innerHeight - 160));
  const canCopy = menu.selectedText.length > 0;
  const canCut = canCopy && !menu.isReadOnly;
  const canPaste = !menu.isReadOnly;

  const restoreFocus = () => {
    menu.target.focus();
    if (
      menu.isInputOrTextarea &&
      (menu.target instanceof HTMLInputElement || menu.target instanceof HTMLTextAreaElement) &&
      menu.selectionStart !== null &&
      menu.selectionEnd !== null
    ) {
      try {
        menu.target.setSelectionRange(menu.selectionStart, menu.selectionEnd);
      } catch {
        // Ignore unsupported input types.
      }
    }
  };

  const handleCut = () => {
    if (!canCut) return;
    const text = menu.selectedText;
    restoreFocus();
    void writeClipboardText(text);
    if (menu.isInputOrTextarea && (menu.target instanceof HTMLInputElement || menu.target instanceof HTMLTextAreaElement)) {
      replaceInputSelection(menu.target, menu.selectionStart, menu.selectionEnd, '');
    } else {
      try {
        document.execCommand('delete');
      } catch {
        // Ignore.
      }
    }
    setMenu(null);
  };

  const handleCopy = () => {
    if (!canCopy) return;
    restoreFocus();
    void writeClipboardText(menu.selectedText);
    setMenu(null);
  };

  const handlePaste = async () => {
    if (!canPaste) return;
    const { target, selectionStart, selectionEnd, isInputOrTextarea } = menu;
    setMenu(null);
    target.focus();
    try {
      const clipText = await navigator.clipboard?.readText?.();
      if (typeof clipText === 'string' && clipText.length > 0) {
        if (isInputOrTextarea && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
          replaceInputSelection(target, selectionStart, selectionEnd, clipText);
        } else {
          document.execCommand('insertText', false, clipText);
        }
        return;
      }
    } catch {
      // Clipboard API may be blocked in non-secure contexts; fallback below.
    }
    try {
      document.execCommand('paste');
    } catch {
      // Ignore fallback failures.
    }
  };

  const handleSelectAll = () => {
    menu.target.focus();
    if (menu.target instanceof HTMLInputElement || menu.target instanceof HTMLTextAreaElement) {
      try {
        menu.target.select();
      } catch {
        // Ignore unsupported input types.
      }
    } else {
      const selection = window.getSelection();
      if (selection) {
        const range = document.createRange();
        range.selectNodeContents(menu.target);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
    setMenu(null);
  };

  return (
    <div
      role="menu"
      aria-label="Text editing actions"
      style={{ left, top }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      className="vj-panel-in vj-menu-surface fixed z-[100] w-[200px] py-1.5 text-[12px]"
    >
      <button
        type="button"
        role="menuitem"
        disabled={!canCut}
        onClick={handleCut}
        className="flex h-8 w-full items-center justify-between px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
      >
        <span className="flex items-center gap-2.5">
          <Scissors className="h-3.5 w-3.5 shrink-0 text-vj-text-muted" />
          Cut
        </span>
        <span className="font-mono text-[10px] text-vj-text-faint">Ctrl+X</span>
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={!canCopy}
        onClick={handleCopy}
        className="flex h-8 w-full items-center justify-between px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
      >
        <span className="flex items-center gap-2.5">
          <Copy className="h-3.5 w-3.5 shrink-0 text-vj-text-muted" />
          Copy
        </span>
        <span className="font-mono text-[10px] text-vj-text-faint">Ctrl+C</span>
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={!canPaste}
        onClick={() => void handlePaste()}
        className="flex h-8 w-full items-center justify-between px-3 text-left text-vj-text transition-colors hover:bg-vj-primary-soft disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
      >
        <span className="flex items-center gap-2.5">
          <ClipboardPaste className="h-3.5 w-3.5 shrink-0 text-vj-primary" />
          Paste
        </span>
        <span className="font-mono text-[10px] text-vj-text-faint">Ctrl+V</span>
      </button>
      <div className="my-1.5 border-t border-vj-border" />
      <button
        type="button"
        role="menuitem"
        disabled={!menu.hasText}
        onClick={handleSelectAll}
        className="flex h-8 w-full items-center justify-between px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
      >
        <span className="flex items-center gap-2.5">
          <TextSelect className="h-3.5 w-3.5 shrink-0 text-vj-text-muted" />
          Select all
        </span>
        <span className="font-mono text-[10px] text-vj-text-faint">Ctrl+A</span>
      </button>
    </div>
  );
}

interface MediaItemContextMenuProps {
  x: number;
  y: number;
  asset: MediaAsset;
  activeDeckName: string;
  onAddToDeck: () => void;
  onToggleFav: () => void;
  onRelink: () => void;
  onCopyName: () => void;
  onRemoveFromLibrary: () => void;
  onClose: () => void;
}

export function MediaItemContextMenu({
  x,
  y,
  asset,
  activeDeckName,
  onAddToDeck,
  onToggleFav,
  onRelink,
  onCopyName,
  onRemoveFromLibrary,
  onClose,
}: MediaItemContextMenuProps) {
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

  const left = Math.max(8, Math.min(x, window.innerWidth - 228));
  const top = Math.max(8, Math.min(y, window.innerHeight - 216));

  return (
    <div
      role="menu"
      aria-label={`Actions for ${asset.name}`}
      style={{ left, top }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      className="vj-panel-in vj-menu-surface fixed z-50 w-[220px] py-1.5 text-[12px]"
    >
      {!asset.available && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onRelink();
            onClose();
          }}
          className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-secondary-text transition-colors hover:bg-vj-secondary-soft cursor-pointer"
        >
          <Link2 className="h-3.5 w-3.5 shrink-0 text-vj-secondary" />
          Relink missing file
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        disabled={!asset.available}
        onClick={() => {
          onAddToDeck();
          onClose();
        }}
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-text transition-colors hover:bg-vj-primary-soft disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
      >
        <Plus className="h-3.5 w-3.5 shrink-0 text-vj-primary" />
        <span className="truncate">Add to {activeDeckName}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onToggleFav();
          onClose();
        }}
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <Star
          className={`h-3.5 w-3.5 shrink-0 ${asset.fav ? 'fill-vj-secondary text-vj-secondary' : 'text-vj-text-muted'}`}
        />
        {asset.fav ? 'Remove favorite' : 'Add favorite'}
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onCopyName();
          onClose();
        }}
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <Copy className="h-3.5 w-3.5 shrink-0 text-vj-text-muted" />
        Copy name
      </button>
      <div className="my-1.5 border-t border-vj-border" />
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onRemoveFromLibrary();
          onClose();
        }}
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-danger-text transition-colors hover:bg-vj-danger-soft cursor-pointer"
      >
        <Trash2 className="h-3.5 w-3.5 shrink-0" />
        Remove from library
      </button>
    </div>
  );
}

interface DeckTabContextMenuProps {
  x: number;
  y: number;
  deck: Deck;
  canDelete: boolean;
  onRename: () => void;
  onDuplicate: () => void;
  onNewDeck: () => void;
  onDelete: () => void;
  onClose: () => void;
}

export function DeckTabContextMenu({
  x,
  y,
  deck,
  canDelete,
  onRename,
  onDuplicate,
  onNewDeck,
  onDelete,
  onClose,
}: DeckTabContextMenuProps) {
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

  const left = Math.max(8, Math.min(x, window.innerWidth - 218));
  const top = Math.max(8, Math.min(y, window.innerHeight - 180));

  return (
    <div
      role="menu"
      aria-label={`Actions for ${deck.name}`}
      style={{ left, top }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      className="vj-panel-in vj-menu-surface fixed z-50 w-[210px] py-1.5 text-[12px]"
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onRename();
          onClose();
        }}
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <Edit3 className="h-3.5 w-3.5 shrink-0 text-vj-text-muted" />
        Rename deck
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onDuplicate();
          onClose();
        }}
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <Copy className="h-3.5 w-3.5 shrink-0 text-vj-text-muted" />
        Duplicate deck
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onNewDeck();
          onClose();
        }}
        className="flex h-8 w-full items-center justify-between px-3 text-left text-vj-text transition-colors hover:bg-vj-surface-elevated cursor-pointer"
      >
        <span className="flex items-center gap-2.5">
          <Plus className="h-3.5 w-3.5 shrink-0 text-vj-primary" />
          New deck
        </span>
        <span className="font-mono text-[10px] text-vj-text-faint">Ctrl+D</span>
      </button>
      <div className="my-1.5 border-t border-vj-border" />
      <button
        type="button"
        role="menuitem"
        disabled={!canDelete}
        onClick={() => {
          onDelete();
          onClose();
        }}
        className="flex h-8 w-full items-center gap-2.5 px-3 text-left text-vj-danger-text transition-colors hover:bg-vj-danger-soft disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
      >
        <Trash2 className="h-3.5 w-3.5 shrink-0" />
        Delete deck
      </button>
    </div>
  );
}
