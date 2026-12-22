"""Configurable, persistent, conflict-checked keyboard shortcuts."""
from PySide6.QtCore import Qt
from PySide6.QtGui import QKeySequence, QShortcut
from PySide6.QtWidgets import QApplication, QDialog, QDialogButtonBox, QFormLayout, QKeySequenceEdit, QMessageBox

DEFAULTS = {"Play / pause layer": "Space", "Close output": "Esc", "Toggle fullscreen output": "F11",
            "Blackout": "F1", "Resume from blackout": "F2", "Stop all": "F3", "Pause all": "F4", "Resume all": "F5",
            "Master mute": "F6", "Show / hide output": "F7", "Remove clip": "Del", "Save": "Ctrl+S", "Open": "Ctrl+O",
            "New": "Ctrl+N", "Save as": "Ctrl+Shift+S", "Import videos": "Ctrl+I", "New deck": "Ctrl+D"}
RESERVED = [str(n) for n in range(1, 10)]  # clip triggers

class Shortcuts:
    def __init__(self, window, settings, actions):
        self.window, self.settings, self.items = window, settings, {}
        for name, fn in actions.items():
            s = QShortcut(window); s.setContext(Qt.ApplicationShortcut); s.setAutoRepeat(False)
            s.setKey(QKeySequence(settings.value("keys/" + name, DEFAULTS[name])))
            s.activated.connect(lambda f=fn, n=name: self.run(n, f)); self.items[name] = s

    def run(self, name, fn):
        # never act behind a dialog, except to black out
        if name == "Blackout" or not QApplication.activeModalWidget(): fn()

    def edit(self):
        d = QDialog(self.window); d.setWindowTitle("Keyboard shortcuts"); form = QFormLayout(d)
        edits = {}
        for name, s in self.items.items():
            edits[name] = QKeySequenceEdit(s.key()); form.addRow(name, edits[name])
        buttons = QDialogButtonBox(QDialogButtonBox.Save | QDialogButtonBox.Cancel | QDialogButtonBox.RestoreDefaults)
        form.addRow(buttons); buttons.rejected.connect(d.reject)
        buttons.button(QDialogButtonBox.RestoreDefaults).clicked.connect(
            lambda: [e.setKeySequence(QKeySequence(DEFAULTS[n])) for n, e in edits.items()])

        def apply():
            used = {k: "Trigger clip " + k for k in RESERVED}
            for name, e in edits.items():
                key = e.keySequence().toString()
                if key in used:
                    QMessageBox.warning(d, "Shortcut conflict", f"{key} is used by both “{used[key]}” and “{name}”."); return
                if key: used[key] = name
            for name, e in edits.items():
                self.items[name].setKey(e.keySequence())
                self.settings.setValue("keys/" + name, e.keySequence().toString())
            d.accept()
        buttons.accepted.connect(apply); d.exec()
