@echo off
echo ========================================================
echo    Starting Football 3-In-A-Row Prediction Web Dashboard
echo ========================================================
start "" http://127.0.0.1:5000
.\.venv\Scripts\python.exe app.py
pause
