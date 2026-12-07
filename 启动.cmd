@echo off
chcp 65001 >nul
cd /d "%~dp0"
title HTML Studio
if exist "%~dp0HtmlStudioShell\build\bin\HtmlStudioShell.exe" (
  start "HTML Studio" /wait "%~dp0HtmlStudioShell\build\bin\HtmlStudioShell.exe"
) else (
  powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File "%~dp0launch.ps1"
)
if errorlevel 1 pause
