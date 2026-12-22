import os
from PySide6.QtCore import QSettings, QSize, Qt, QThreadPool, QTimer
from PySide6.QtGui import QAction, QColor, QIcon, QKeySequence, QPainter, QShortcut
from PySide6.QtWidgets import *
from core.media import EXTS, expand, Signals, Thumb, load_project, new_clip, save_project
from playback.engine import Engine
from ui.shortcuts import Shortcuts

def icon(name):
    return QIcon(os.path.join(os.path.dirname(__file__), "..", "assets", "icons", name + ".svg"))

LOGO = os.path.join(os.path.dirname(__file__), "..", "assets", "logo.png")

ICONS = {"Blackout": "black", "Restore": "play", "Pause all": "stop", "Resume all": "play", "Stop all": "stop", "Master mute": "alert", "Shortcuts": "edit", "Open output": "monitor", "Close output": "close", "Black screen": "black", "Parallel layers": "layers",
         "Play / Pause": "play", "Stop layer": "stop", "EMERGENCY STOP (Esc)": "alert"}

STYLE = """
QScrollBar:vertical{background:#121316;width:10px}QScrollBar::handle:vertical{background:#3b4048;border-radius:4px;min-height:30px}
QScrollBar::add-line,QScrollBar::sub-line{height:0}
QToolBar{spacing:4px;padding:4px;border-bottom:1px solid #30343b}QToolButton{padding:5px 8px;border-radius:4px}
QToolButton:hover,QToolButton:checked{background:#2a2d33}QPushButton:pressed{background:#121316}
QSplitter::handle{background:#30343b}QSlider::groove:horizontal{height:4px;background:#30343b}
QSlider::handle:horizontal{background:#2fc4d9;width:12px;margin:-5px 0;border-radius:6px}
QWidget{background:#1b1d21;color:#dfe2e7;font:10pt 'Segoe UI'}
QListWidget,QLineEdit,QComboBox{background:#121316;border:1px solid #30343b}
QListWidget::item{border:2px solid #30343b;margin:3px}
QListWidget::item:selected{border-color:#2fc4d9;background:#20343a}
QPushButton{background:#2a2d33;border:1px solid #3b4048;padding:6px 12px}
QPushButton:hover{border-color:#2fc4d9}
QPushButton:checked{background:#2fc4d9;color:#101214}
QPushButton#danger{background:#a62f36}
QTabBar::tab{padding:6px 16px}QTabBar::tab:selected{border-bottom:2px solid #2fc4d9}
"""

class View(QGraphicsView):
    def __init__(self, scene):
        super().__init__(scene); self.setFrameShape(QFrame.NoFrame)
        self.setHorizontalScrollBarPolicy(Qt.ScrollBarAlwaysOff); self.setVerticalScrollBarPolicy(Qt.ScrollBarAlwaysOff)
        self.setRenderHint(QPainter.SmoothPixmapTransform); self.setFocusPolicy(Qt.NoFocus)
        self.setStyleSheet("background:black")

    def resizeEvent(self, e):
        self.fitInView(self.sceneRect(), Qt.KeepAspectRatio)

class Grid(QListWidget):
    def __init__(self, win):
        super().__init__(); self.win = win
        self.setViewMode(QListWidget.IconMode); self.setIconSize(QSize(160, 90)); self.setGridSize(QSize(184, 160))
        self.setResizeMode(QListWidget.Adjust); self.setDragDropMode(QAbstractItemView.InternalMove)
        self.setMovement(QListWidget.Snap); self.setWordWrap(True)
        self.setAcceptDrops(True)
        self.itemClicked.connect(lambda i: win.trigger(i.data(Qt.UserRole)))
        self.setContextMenuPolicy(Qt.CustomContextMenu); self.customContextMenuRequested.connect(self.menu)

    def clips(self):
        # read in on-screen order so rearranging is saved
        items = [self.item(i) for i in range(self.count())]
        items.sort(key=lambda i: (self.visualItemRect(i).y(), self.visualItemRect(i).x()))
        return [i.data(Qt.UserRole) for i in items]

    def add(self, clip):
        item = QListWidgetItem(); item.setData(Qt.UserRole, clip); self.addItem(item)

    def dragEnterEvent(self, e):
        e.acceptProposedAction() if e.mimeData().hasUrls() else super().dragEnterEvent(e)

    def dragMoveEvent(self, e):
        e.acceptProposedAction() if e.mimeData().hasUrls() else super().dragMoveEvent(e)

    def dropEvent(self, e):
        if e.mimeData().hasUrls():
            self.win.import_paths([u.toLocalFile() for u in e.mimeData().urls()]); e.acceptProposedAction()
        else:
            super().dropEvent(e)

    def paintEvent(self, e):
        super().paintEvent(e)
        if not self.count():
            p = QPainter(self.viewport()); p.setPen(QColor("#7d8592"))
            p.drawText(self.viewport().rect(), Qt.AlignCenter, "Drop videos or folders here, or press Ctrl+I")

    def menu(self, pos):
        item = self.itemAt(pos)
        if not item: return
        clip = item.data(Qt.UserRole); m = QMenu(self)
        rename, remove = m.addAction(icon("edit"), "Rename clip"), m.addAction(icon("trash"), "Remove clip")
        fav = m.addAction(icon("star"), "Remove favorite" if clip.get("fav") else "Add favorite")
        dup = m.addAction(icon("copy"), "Duplicate")
        tabs, targets = self.win.tabs, {}
        for verb in ("Move", "Copy"):
            sm = m.addMenu(icon("deck"), verb + " to deck")
            for i in range(tabs.count()):
                if tabs.widget(i) is not self: targets[sm.addAction(tabs.tabText(i))] = (verb, tabs.widget(i))
        chosen = m.exec(self.mapToGlobal(pos))
        if chosen == rename:
            name, ok = QInputDialog.getText(self, "Rename clip", "Name", text=clip["name"])
            if ok and name: clip["name"] = name
        elif chosen == fav: clip["fav"] = not clip.get("fav")
        elif chosen == dup: self.add(type(clip)(clip))
        elif chosen in targets:
            verb, grid = targets[chosen]; grid.add(type(clip)(clip) if verb == "Copy" else clip)
            if verb == "Move": self.takeItem(self.row(item))
        elif chosen == remove:
            for l in list(self.win.engine.layers):
                if l.clip is clip: self.win.engine.stop(l)
            self.takeItem(self.row(item))
        self.win.refresh()

class MainWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("VJexa"); self.setAcceptDrops(True); self.setWindowIcon(QIcon(LOGO)); self.resize(1280, 780); self.setStyleSheet(STYLE)
        self.settings, self.file, self.icons = QSettings(), None, {}
        self.engine = Engine(); self.engine.changed.connect(self.refresh)
        self.engine.error.connect(lambda m: self.statusBar().showMessage(m, 10000))
        self.signals = Signals(); self.signals.done.connect(self.thumb_done); self.pending = 0
        self.output, self.held, self.clean = None, [], None
        bar = self.addToolBar("Project"); bar.setMovable(False); bar.setToolButtonStyle(Qt.ToolButtonTextBesideIcon)
        logo = QLabel(); logo.setPixmap(QIcon(LOGO).pixmap(24, 24)); bar.addWidget(logo); bar.addWidget(QLabel(" <b>Mini Resolume</b>  "))
        for text, key, fn in [("New", "Ctrl+N", self.new), ("Open", "Ctrl+O", self.open), ("Save", "Ctrl+S", self.save),
                              ("Save as", "Ctrl+Shift+S", lambda: self.save(True)), ("Import videos", "Ctrl+I", self.browse),
                              ("Import folder", "Ctrl+Shift+I", self.folder), ("New deck", "Ctrl+D", lambda: self.add_deck()),
                              ("Delete deck", "Ctrl+Shift+D", self.delete_deck)]:
            a = QAction(icon({"Save as": "save", "Import videos": "import", "Import folder": "folder", "New deck": "deck", "Delete deck": "trash"}.get(text, text.lower())), text, self); a.triggered.connect(lambda _=False, f=fn: f()); bar.addAction(a)

        self.favs = bar.addAction(icon("star"), "Favorites"); self.favs.setCheckable(True); self.favs.toggled.connect(lambda _: self.refresh())
        self.transition = QComboBox(); self.transition.addItems(["Cut", "Fade 0.5 s", "Fade 1 s", "Fade 2 s"])
        self.transition.currentIndexChanged.connect(lambda i: setattr(self.engine, "fade", [0, 500, 1000, 2000][i]))
        bar.addWidget(QLabel("  Transition ")); bar.addWidget(self.transition)
        bar.addAction(icon("edit"), "Shortcuts").triggered.connect(lambda _=False: self.keys.edit())
        side = QVBoxLayout()
        self.search = QLineEdit(placeholderText="Search videos"); self.search.setAcceptDrops(False); self.search.textChanged.connect(lambda _: self.refresh())
        self.recent = QListWidget(); self.recent.itemClicked.connect(lambda i: self.import_paths([i.data(Qt.UserRole)]))
        side.addWidget(self.search); side.addWidget(QLabel("Recently imported (click to add to deck)")); side.addWidget(self.recent)
        for p in self.settings.value("recent", [], list): self.add_recent(p)
        self.tabs = QTabWidget(); self.tabs.tabBarDoubleClicked.connect(self.rename_deck)

        right = QVBoxLayout()
        self.preview = View(self.engine.scene); self.preview.setFixedSize(320, 180); self.preview.setAcceptDrops(False)
        self.monitor = QComboBox()
        self.monitor.activated.connect(lambda i: (self.settings.setValue("monitor", self.monitor.currentData()), self.output and self.show_output()))
        app = QApplication.instance()
        app.screenAdded.connect(self.screens); app.screenRemoved.connect(self.screens)
        self.parallel = self.button("Parallel layers", self.set_mode, True)
        self.black = self.button("Blackout", self.blackout, True)
        self.layers = QListWidget(); self.layers.currentRowChanged.connect(lambda _: self.sync())
        for w in (QLabel("Output preview"), self.preview, self.monitor, self.button("Open output", self.show_output),
                  self.button("Close output", self.close_output), self.black, self.parallel,
                  QLabel("Active layers"), self.layers): right.addWidget(w)
        self.mute_all = self.button("Master mute", lambda v: self.engine.master(mute=v), True)
        for w in (self.button("Restore", lambda: self.blackout(False)), self.button("Pause all", self.engine.pause_all),
                  self.button("Resume all", self.resume_all), self.button("Stop all", self.engine.stop_all), self.mute_all,
                  QLabel("Master opacity")): right.insertWidget(right.indexOf(self.black) + 1, w)
        master = QSlider(Qt.Horizontal, maximum=100, value=100); master.valueChanged.connect(lambda v: self.engine.master(opacity=v))
        right.insertWidget(right.indexOf(self.black) + 1, master)
        self.sliders = {}
        for key in ("volume", "opacity"):
            s = QSlider(Qt.Horizontal, maximum=100); s.valueChanged.connect(lambda v, k=key: self.set_value(k, v))
            self.sliders[key] = s; right.addWidget(QLabel(key.title())); right.addWidget(s)
        self.checks = {}
        row = QHBoxLayout()
        for key, text in (("mute", "Mute"), ("loop", "Loop"), ("enabled", "Enabled")):
            c = QCheckBox(text); c.clicked.connect(lambda v, k=key: self.set_value(k, v)); self.checks[key] = c; row.addWidget(c)
        right.addLayout(row)
        controls = QHBoxLayout()
        controls.addWidget(self.button("Play / Pause", self.toggle))
        controls.addWidget(self.button("Stop layer", lambda: self.current() and self.engine.stop(self.current())))
        stop = self.button("EMERGENCY STOP (Esc)", self.emergency); stop.setObjectName("danger")
        controls.addWidget(stop)

        center = QVBoxLayout(); center.addWidget(self.tabs); center.addLayout(controls)
        seek = QHBoxLayout(); self.seek = QSlider(Qt.Horizontal); self.time = QLabel("0:00 / 0:00")
        self.seek.sliderMoved.connect(lambda v: self.current() and self.current().player.setPosition(v))
        seek.addWidget(self.seek); seek.addWidget(self.time); center.insertLayout(1, seek)
        split = QSplitter()
        for box, size in ((side, 230), (center, 900), (right, 340)):
            w = QWidget(); w.setLayout(box)
            if box is right:
                area = QScrollArea(widgetResizable=True); area.setWidget(w); area.setMinimumWidth(360); w = area
            split.addWidget(w)
        split.setSizes([230, 900, 340]); split.setChildrenCollapsible(False); self.setCentralWidget(split)
        self.timer = QTimer(self, interval=200); self.timer.timeout.connect(self.tick); self.timer.start()
        for n in range(9):
            QShortcut(QKeySequence(str(n + 1)), self, activated=lambda n=n: self.trigger_index(n), context=Qt.ApplicationShortcut)
        self.keys = Shortcuts(self, self.settings, {
            "Play / pause layer": self.toggle, "Close output": self.close_output, "Toggle fullscreen output": self.toggle_output,
            "Blackout": lambda: self.blackout(True), "Resume from blackout": lambda: self.blackout(False),
            "Stop all": self.engine.stop_all, "Pause all": self.engine.pause_all, "Resume all": self.resume_all,
            "Master mute": self.mute_all.click, "Show / hide output": self.hide_output, "Remove clip": self.delete_clip,
            "Save": self.save, "Open": self.open, "New": self.new, "Save as": lambda: self.save(True),
            "Import videos": self.browse, "New deck": self.add_deck})
        self.screens(); self.new()
        last = self.settings.value("last", "")
        if last and os.path.exists(last): self.open(last)

    def button(self, text, fn, checkable=False):
        b = QPushButton(text); b.setIcon(icon(ICONS.get(text, "film"))); b.setCheckable(checkable); b.setFocusPolicy(Qt.NoFocus)
        b.clicked.connect((lambda v: fn(v)) if checkable else (lambda _: fn())); return b

    # Decks and import
    def dragEnterEvent(self, e):
        if e.mimeData().hasUrls(): e.acceptProposedAction()

    def dropEvent(self, e):
        self.import_paths([u.toLocalFile() for u in e.mimeData().urls()]); e.acceptProposedAction()

    def blackout(self, on):
        if on and not self.engine.black.isVisible(): self.held = self.engine.pause_all()
        elif not on and self.engine.black.isVisible(): self.engine.resume(self.held); self.held = []
        self.engine.black.setVisible(on); self.black.setChecked(on)
        self.statusBar().showMessage("BLACKOUT" if on else "Output restored", 0 if on else 3000)

    def resume_all(self):
        self.engine.resume(list(self.engine.layers))

    def toggle_output(self):
        self.close_output() if self.output else self.show_output()

    def hide_output(self):
        if not self.output: self.show_output()
        elif self.output.isVisible(): self.output.hide()
        else: self.output.showFullScreen()

    def snapshot(self):
        return repr([(self.tabs.tabText(i), [dict(c, duration="") for c in self.tabs.widget(i).clips()]) for i in range(self.tabs.count())])

    def discard_ok(self):
        return self.clean is None or self.snapshot() == self.clean or QMessageBox.question(
            self, "Unsaved changes", "Discard unsaved changes to this project?") == QMessageBox.Yes

    def delete_deck(self):
        if self.tabs.count() < 2 or QMessageBox.question(self, "Delete deck", "Delete this deck and its clip slots? Video files are kept.") != QMessageBox.Yes: return
        g = self.tabs.currentWidget()
        for l in list(self.engine.layers):
            if any(l.clip is c for c in g.clips()): self.engine.stop(l)
        self.tabs.removeTab(self.tabs.currentIndex())

    def delete_clip(self):
        g = self.tabs.currentWidget(); item = g.currentItem()
        if not item or QMessageBox.question(self, "Remove clip", "Remove this clip from the deck?") != QMessageBox.Yes: return
        for l in list(self.engine.layers):
            if l.clip is item.data(Qt.UserRole): self.engine.stop(l)
        g.takeItem(g.row(item)); self.refresh()

    def tick(self):
        l = self.current()
        pos, dur = (l.player.position(), l.player.duration()) if l else (0, 0)
        if not self.seek.isSliderDown(): self.seek.setMaximum(dur); self.seek.setValue(pos)
        self.time.setText(" / ".join(f"{v//60000}:{v//1000%60:02d}" for v in (pos, dur)))

    def add_deck(self, name=None):
        g = Grid(self); self.tabs.addTab(g, name or f"Deck {self.tabs.count() + 1}"); self.tabs.setCurrentWidget(g); return g

    def rename_deck(self, i):
        name, ok = QInputDialog.getText(self, "Rename deck", "Name", text=self.tabs.tabText(i))
        if ok and name: self.tabs.setTabText(i, name)

    def browse(self):
        files, _ = QFileDialog.getOpenFileNames(self, "Import videos", "", "Videos (" + " ".join("*" + e for e in EXTS) + ")")
        self.import_paths(files)

    def folder(self):
        d = QFileDialog.getExistingDirectory(self, "Import folder")
        if d:
            g = self.add_deck(os.path.basename(d))
            self.import_paths(sorted(os.path.join(d, f) for f in os.listdir(d)), g)

    def import_paths(self, paths, grid=None):
        grid = grid or self.tabs.currentWidget()
        skipped = 0
        for p in expand(paths):
            if os.path.splitext(p)[1].lower() in EXTS:
                clip = new_clip(p); grid.add(clip); self.thumbnail(clip); self.add_recent(clip["path"])
            else: skipped += 1
        self.refresh()
        if skipped: self.statusBar().showMessage(f"Skipped {skipped} unsupported file(s)", 6000)

    def add_recent(self, p):
        for i in range(self.recent.count() - 1, -1, -1):
            if self.recent.item(i).data(Qt.UserRole) == p: self.recent.takeItem(i)
        item = QListWidgetItem(os.path.basename(p)); item.setData(Qt.UserRole, p); self.recent.insertItem(0, item)
        while self.recent.count() > 15: self.recent.takeItem(15)
        self.settings.setValue("recent", [self.recent.item(i).data(Qt.UserRole) for i in range(self.recent.count())][::-1])

    def thumbnail(self, clip):
        if os.path.exists(clip["path"]):
            self.pending += 1; self.statusBar().showMessage("Loading thumbnails...")
            QThreadPool.globalInstance().start(Thumb(clip["path"], self.signals))

    def thumb_done(self, path, thumb, duration):
        self.pending -= 1
        if not self.pending: self.statusBar().clearMessage()
        self.icons[path] = QIcon(thumb) if thumb else icon("film")
        for i in range(self.tabs.count()):
            for c in self.tabs.widget(i).clips():
                if c["path"] == path: c["duration"] = duration
        self.refresh()

    # Playback
    def trigger(self, clip):
        if not os.path.exists(clip["path"]):
            QMessageBox.warning(self, "Missing video", "File not found:\n" + clip["path"]); return
        self.engine.trigger(clip); self.layers.setCurrentRow(self.layers.count() - 1)

    def trigger_index(self, n):
        clips = self.tabs.currentWidget().clips()
        if n < len(clips): self.trigger(clips[n])

    def current(self):
        i = self.layers.currentRow()
        return self.engine.layers[i] if 0 <= i < len(self.engine.layers) else None

    def toggle(self):
        l = self.current()
        if l: l.player.pause() if l.player.isPlaying() else l.player.play()

    def set_value(self, key, value):
        l = self.current()
        if not l: return
        if key == "enabled": l.enabled = value
        else: l.clip[key] = value
        l.apply()

    def sync(self):
        l = self.current()
        if not l: return
        for k, w in list(self.sliders.items()) + list(self.checks.items()):
            w.blockSignals(True)
            v = l.enabled if k == "enabled" else l.clip[k]
            w.setValue(v) if k in self.sliders else w.setChecked(v)
            w.blockSignals(False)

    def set_mode(self, on):
        self.engine.parallel = on; self.parallel.setChecked(on)
        if not on:
            for l in self.engine.layers[:-1]: self.engine.stop(l)

    def emergency(self):
        self.engine.stop_all(); self.black.setChecked(True); self.engine.black.show()

    def refresh(self):
        playing = {id(l.clip): ("Playing" if l.player.isPlaying() else "Paused") for l in self.engine.layers}
        query = self.search.text().lower()
        for i in range(self.tabs.count()):
            g = self.tabs.widget(i)
            for r in range(g.count()):
                item = g.item(r); c = item.data(Qt.UserRole)
                state = "MISSING" if not os.path.exists(c["path"]) else playing.get(id(c), "Ready")
                item.setText(f"{'★ ' if c.get('fav') else ''}{c['name']}\n{c['duration']}  {state}")
                item.setIcon(self.icons.get(c["path"], QIcon())); item.setBackground(QColor("#1f5560") if id(c) in playing else QColor("#121316"))
                item.setHidden(query not in c["name"].lower() or (self.favs.isChecked() and not c.get("fav")))
        row = self.layers.currentRow()
        self.layers.blockSignals(True); self.layers.clear()
        self.layers.addItems([f"{n+1}. {l.clip['name']}" for n, l in enumerate(self.engine.layers)])
        self.layers.setCurrentRow(min(row if row >= 0 else 0, self.layers.count() - 1))
        self.layers.blockSignals(False); self.sync()

    # Output
    def screens(self, *_):
        saved = self.settings.value("monitor", ""); self.monitor.clear()
        for i, s in enumerate(QApplication.screens()):
            size = s.size() * s.devicePixelRatio()
            self.monitor.addItem(f"{i+1}: {s.name()} {size.width()}x{size.height()}", s.name())
        found = self.monitor.findData(saved)
        self.monitor.setCurrentIndex(found if found >= 0 else self.monitor.count() - 1)
        if self.output and self.output.screen_name not in [s.name() for s in QApplication.screens()]:
            self.close_output()

    def show_output(self):
        screen = QApplication.screens()[self.monitor.currentIndex()]
        if screen == QApplication.primaryScreen() and QMessageBox.question(
                self, "Primary monitor", "Cover the control screen? Press Esc to stop, then Close output.") != QMessageBox.Yes:
            return
        self.close_output()
        self.output = View(self.engine.scene); self.output.screen_name = screen.name()
        self.output.setWindowFlags(Qt.Window | Qt.FramelessWindowHint); self.output.setCursor(Qt.BlankCursor)
        self.output.setScreen(screen); self.output.setGeometry(screen.geometry()); self.output.showFullScreen()

    def close_output(self):
        if self.output: self.output.close(); self.output = None

    # Projects
    def clear(self):
        self.engine.stop_all(); self.tabs.clear()

    def new(self):
        if not self.discard_ok(): return
        self.clear(); self.file = None; self.add_deck(); self.clean = self.snapshot()

    def save(self, ask=False):
        self.search.clear(); self.favs.setChecked(False)  # hidden items have no grid position
        file = self.file
        if ask or not file:
            file, _ = QFileDialog.getSaveFileName(self, "Save project", "show.json", "Project (*.json)")
        if not file: return
        data = {"parallel": self.engine.parallel, "decks": [
            {"name": self.tabs.tabText(i), "clips": self.tabs.widget(i).clips()} for i in range(self.tabs.count())]}
        try:
            save_project(file, data); self.file = file; self.clean = self.snapshot(); self.settings.setValue("last", file)
            self.statusBar().showMessage("Saved", 3000)
        except OSError as e:
            QMessageBox.critical(self, "Could not save", str(e))

    def open(self, file=None):
        if not self.discard_ok(): return
        if not file: file, _ = QFileDialog.getOpenFileName(self, "Open project", "", "Project (*.json)")
        if not file: return
        try:
            data = load_project(file); self.clear()
            for d in data["decks"]:
                g = self.add_deck(d["name"])
                for c in d["clips"]:
                    clip = new_clip(c["path"]); clip.update(c); g.add(clip); self.thumbnail(clip)
            self.set_mode(data.get("parallel", False)); self.tabs.setCurrentIndex(0)
            self.file = file; self.settings.setValue("last", file); self.refresh(); self.clean = self.snapshot()
        except (OSError, ValueError, KeyError) as e:
            QMessageBox.critical(self, "Could not open project", str(e))

    def closeEvent(self, e):
        if not self.discard_ok(): e.ignore(); return
        self.engine.stop_all(); self.close_output()
        QThreadPool.globalInstance().clear(); QThreadPool.globalInstance().waitForDone(3000); e.accept()
