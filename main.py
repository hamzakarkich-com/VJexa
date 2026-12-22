
import sys
import ctypes
from pathlib import Path
from PySide6.QtWidgets import QApplication
from PySide6.QtGui import QIcon
from ui.main_window import MainWindow

try:
    ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(
        "VJexa.Pro"
    )
except Exception:
    pass

app = QApplication(sys.argv)
app.setOrganizationName("VJexa")
app.setApplicationName("VJexa")

icon_path = Path(__file__).parent / "assets" / "logo.ico"
app_icon = QIcon(str(icon_path))
app.setWindowIcon(app_icon)

win = MainWindow()
win.setWindowTitle("VJexa")
win.setWindowIcon(app_icon)
win.show()

sys.exit(app.exec())
