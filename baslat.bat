@echo off
cd /d "%~dp0"
start "" msedge http://localhost:5177
node server.mjs
pause
