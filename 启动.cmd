@echo off
chcp 65001 >nul
cd /d "%~dp0"
title HTML Studio
powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File "%~dp0launch.ps1"
if errorlevel 1 pause
