@echo off
chcp 65001 >nul
title San Andreas Multiplayer - сервер
cd /d "%~dp0"
echo Запуск сайта... Откройте http://localhost:3000
node --no-warnings server.js
pause