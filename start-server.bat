@echo off
title DriveFace Studio Server
cd /d "%~dp0"
echo Starting DriveFace Studio on http://localhost:8090 (No-API-Key Public Drive Mode)...
start "" http://localhost:8090
python server.py
pause
