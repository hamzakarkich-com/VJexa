# Mini Resolume

## Run or build (Windows, Python 3.12+)
- Run: `pip install -r requirements.txt`, then `python main.py`
- Build: double-click `build.bat`; the app is `dist\MiniResolume.exe`
- VLC is not needed: playback uses Qt Multimedia (FFmpeg), bundled into the EXE.

## Use
Import or drop videos, click a clip to play, drag clips to rearrange, right-click to rename or remove.
Double-click a deck tab to rename it. Pick a monitor, then **Open output**.

Keys: 1-9 trigger clips, Space play/pause, B black, Esc emergency stop (also turns black on),
Ctrl+N/O/S new, open, save; Ctrl+I import; Ctrl+D new deck.

Run from Windows PowerShell, not WSL: Explorer drag and drop does not reach the Linux window.
Right-click a clip for favorite, duplicate, move or copy. Delete removes it; F11 toggles output.
