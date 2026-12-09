@echo off
chcp 65001 >nul
where node >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 22 or newer, then open this file again.
  pause
  exit /b 1
)
node "%~dp0server.js"
if errorlevel 1 pause
