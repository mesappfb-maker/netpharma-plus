@echo off
chcp 65001 >nul
node "%~dp0publier-catalogue.mjs" %*
echo.
pause
