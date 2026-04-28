@echo off
setlocal
for /f "tokens=5" %%p in (netstat -ano ^| findstr ":3100" ^| findstr "LISTENING") do (
  taskkill /F /PID %%p >nul 2>&1
)
start "T3 API" cmd /k "cd /d ""%~dp0api"" && ""C:\Program Files\nodejs\node.exe"" src\server.js"
timeout /t 2 /nobreak >nul
start "" "http://localhost:8180"
echo [OK] API restarted and site opened: http://localhost:8180 (API: http://localhost:3100)
endlocal
