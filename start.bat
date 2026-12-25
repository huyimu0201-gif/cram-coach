@echo off
setlocal
pushd "%~dp0"
set "python=.venv\Scripts\python.exe"
if not exist "%python%" (
    where.exe py.exe >nul 2>&1
    if errorlevel 1 (
        python.exe -m venv .venv
    ) else (
        py.exe -3 -m venv .venv
    )
    if errorlevel 1 goto failed
)
"%python%" -c "import sys; sys.exit(sys.version_info < (3,11))"
if errorlevel 1 (
    echo Python 3.11 or newer is required.
    goto failed
)
"%python%" -c "import sys,importlib.util as u; sys.exit(any(u.find_spec(m) is None for m in ('fsrs','genanki','tzlocal','PIL','pypdfium2','pypdf','docx','pptx')))"
if errorlevel 1 (
    "%python%" -m pip install .
    if errorlevel 1 goto failed
)
"%python%" -m cram_coach serve %*
set "result=%errorlevel%"
popd
if not "%result%"=="0" pause
exit /b %result%
:failed
popd
pause
exit /b 1
