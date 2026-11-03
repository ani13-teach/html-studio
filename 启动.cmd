@echo off
chcp 65001 >nul
cd /d "%~dp0"
title HTML Studio
where node.exe >nul 2>nul
if errorlevel 1 (
  echo 请先安装 Node.js 22 或更高版本。
  pause
  exit /b 1
)
node server.mjs --open
if errorlevel 1 pause
