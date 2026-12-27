@echo off
cd /d "%~dp0"
if exist "%~dp0dist\FrierenManager.exe" (
    start "" "%~dp0dist\FrierenManager.exe"
) else if exist "%~dp0src-tauri\target\release\FrierenManager.exe" (
    start "" "%~dp0src-tauri\target\release\FrierenManager.exe"
) else (
    echo FrierenManager.exe not found. Run "cargo build --release" in src-tauri first.
    pause
)
