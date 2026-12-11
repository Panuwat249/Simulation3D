@echo off
rem Double-click to run TrackLab 3D in your browser.
start "" http://localhost:5173/
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\serve.ps1" -Port 5173
