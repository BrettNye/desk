@echo off
setlocal
set "BASH_EXE=%DESK_BASH%"
if not defined BASH_EXE for /f "delims=" %%G in ('where git.exe 2^>nul') do if not defined BASH_EXE (
  if exist "%%~dpG..\bin\bash.exe" set "BASH_EXE=%%~dpG..\bin\bash.exe"
)
if not defined BASH_EXE if exist "%ProgramFiles%\Git\bin\bash.exe" set "BASH_EXE=%ProgramFiles%\Git\bin\bash.exe"
if not defined BASH_EXE goto nobash
if not exist "%BASH_EXE%" goto nobash
"%BASH_EXE%" "%~dp0desk.sh" %*
exit /b %ERRORLEVEL%
:nobash
echo desk: Git Bash not found. Install Git for Windows (https://git-scm.com) or set DESK_BASH. 1>&2
exit /b 1
