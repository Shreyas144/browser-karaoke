@echo off
rem Starts the YouTube helper for Browser Karaoke (double-click this file).
rem Needs Node.js, yt-dlp and ffmpeg. Leave the window open while you use YouTube links.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install it from https://nodejs.org and try again.
  pause
  exit /b 1
)
node scripts\yt-helper.mjs
echo.
echo The helper stopped.
pause
