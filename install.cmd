@echo off
rem Instala ExeMerger Studio desde la ultima version publicada en GitHub.
setlocal
chcp 65001 >nul
set "REPO=borj679/exemerger-studio"
set "ARCH=%PROCESSOR_ARCHITECTURE%"
if defined PROCESSOR_ARCHITEW6432 set "ARCH=%PROCESSOR_ARCHITEW6432%"
if /i not "%ARCH%"=="ARM64" set "ARCH=AMD64"
set "DIR=%LOCALAPPDATA%\Programs\ExeMerger Studio"
set "EXE=%DIR%\ExeMerger Studio.exe"

echo.
echo  Instalando ExeMerger Studio para Windows %ARCH%...
echo.
if not exist "%DIR%" mkdir "%DIR%"
taskkill /im "ExeMerger Studio.exe" /f >nul 2>&1
curl -fL --progress-bar -o "%EXE%.part" "https://github.com/%REPO%/releases/latest/download/ExeMerger-Studio-%ARCH%.exe"
if errorlevel 1 (
  echo.
  echo  No se pudo descargar. Comprueba la conexion e intentalo de nuevo.
  del "%EXE%.part" >nul 2>&1
  exit /b 1
)
move /y "%EXE%.part" "%EXE%" >nul

powershell -NoProfile -ExecutionPolicy Bypass -Command "$s = New-Object -ComObject WScript.Shell; foreach ($d in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) { $l = $s.CreateShortcut((Join-Path $d 'ExeMerger Studio.lnk')); $l.TargetPath = $env:EXE; $l.WorkingDirectory = $env:DIR; $l.Save() }"

echo.
echo  Listo. Tienes ExeMerger Studio en el escritorio y en el menu Inicio.
echo  Instalado en: %DIR%
echo.
start "" "%EXE%"
