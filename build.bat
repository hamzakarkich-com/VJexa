@echo off
cd /d %~dp0
py -3 -m venv .venv-win || exit /b 1
call .venv-win\Scripts\activate
pip install -r requirements.txt || exit /b 1
pyinstaller --noconfirm --clean VJexa.spec || exit /b 1
echo Done: dist\MiniResolume.exe
pause

