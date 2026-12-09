@echo off
setlocal
set "LAN_RELAY_HOST=127.0.0.1"
set "LAN_RELAY_TAILSCALE=1"
set "PORT=8787"
call "%~dp0start-windows.bat"
