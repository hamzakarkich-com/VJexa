
# -*- mode: python -*-

a = Analysis(
    ['main.py'],
    datas=[('assets', 'assets')],
    hiddenimports=[
        'cv2',
        'PySide6.QtSvg',
    ],
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    name='VJexa',
    console=False,
    icon='assets/logo.ico',
    upx=False,
)
