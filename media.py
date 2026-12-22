"""Project JSON and background thumbnail generation."""
import hashlib, json, os
from collections import UserDict
from PySide6.QtCore import QObject, QRunnable, QStandardPaths, Signal

EXTS = {".mp4", ".mov", ".avi", ".mkv", ".wmv", ".mpeg", ".mpg", ".m4v", ".webm"}

def expand(paths):
    for p in paths:
        if os.path.isdir(p):
            for root, dirs, files in os.walk(p):
                dirs.sort()
                for n in sorted(files):
                    if os.path.splitext(n)[1].lower() in EXTS: yield os.path.join(root, n)
        else: yield p

def new_clip(path):
    return UserDict({"path": os.path.abspath(path), "name": os.path.splitext(os.path.basename(path))[0],
            "duration": "", "volume": 100, "opacity": 100, "loop": True, "mute": False})

def save_project(file, data):
    tmp = file + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f: json.dump(data, f, indent=2, default=dict)
    os.replace(tmp, file)

def load_project(file):
    with open(file, encoding="utf-8") as f: data = json.load(f)
    if not data.get("decks"): raise ValueError("This is not a Mini Resolume project.")
    return data

class Signals(QObject):
    done = Signal(str, str, str)  # video path, thumbnail path, duration

class Thumb(QRunnable):
    def __init__(self, path, signals):
        super().__init__(); self.path, self.signals = path, signals

    def run(self):
        try:
            self.generate()
        except Exception:  # corrupt file, disk error: still report back
            self.signals.done.emit(self.path, "", "")

    def generate(self):
        import cv2
        folder = os.path.join(QStandardPaths.writableLocation(QStandardPaths.AppDataLocation), "thumbnails")
        os.makedirs(folder, exist_ok=True)
        out = os.path.join(folder, hashlib.md5(f"{self.path}{os.path.getmtime(self.path)}".encode()).hexdigest() + ".jpg")
        cap = cv2.VideoCapture(self.path)
        fps, frames = cap.get(cv2.CAP_PROP_FPS), cap.get(cv2.CAP_PROP_FRAME_COUNT)
        secs = int(frames / fps) if fps > 0 else 0
        cap.set(cv2.CAP_PROP_POS_FRAMES, frames * 0.1)
        ok = os.path.exists(out)  # cached
        img = None
        if not ok: ok, img = cap.read()
        cap.release()
        if img is not None:
            # imencode + open() handles non-ASCII Windows paths
            with open(out, "wb") as f: f.write(cv2.imencode(".jpg", cv2.resize(img, (240, 135)))[1])
        self.signals.done.emit(self.path, out if ok else "", f"{secs//60}:{secs%60:02d}")
