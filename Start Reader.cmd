@echo off
setlocal

where node.exe >nul 2>&1
if errorlevel 1 (
    echo Install Node.js 22.13 or later and try again.
    pause
    exit /b 1
)

node.exe "%~dp0plugins\Books are ladders for humanity's progress\skills\paper-reader\scripts\open.mjs" --browser
if errorlevel 1 (
    echo Could not finish opening the paper reader.
    pause
    exit /b 1
)

exit /b 0
