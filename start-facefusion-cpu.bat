@echo off
setlocal
set "FFMPEG_BIN=C:\Users\u0815\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-8.0.1-full_build\bin"
set "PATH=%FFMPEG_BIN%;%PATH%"
cd /d "%~dp0facefusion"
"C:\Users\u0815\miniconda3\Scripts\conda.exe" run -n facefusion python facefusion.py run --open-browser
endlocal
