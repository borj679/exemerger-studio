@echo off
rem Instala (o actualiza) ExeMerger Studio desde la ultima version publicada en GitHub.
setlocal
chcp 65001 >nul
set "REPO=borj679/exemerger-studio"
set "ARCH=%PROCESSOR_ARCHITECTURE%"
if defined PROCESSOR_ARCHITEW6432 set "ARCH=%PROCESSOR_ARCHITEW6432%"
if /i not "%ARCH%"=="ARM64" set "ARCH=AMD64"
set "DIR=%LOCALAPPDATA%\Programs\ExeMerger Studio"
set "EXE=%DIR%\ExeMerger Studio.exe"
set "ZIP=%TEMP%\ExeMerger-Studio-%ARCH%.zip"

echo.
echo  Instalando ExeMerger Studio para Windows %ARCH%...
echo.
curl -fL --progress-bar -o "%ZIP%" "https://github.com/%REPO%/releases/latest/download/ExeMerger-Studio-%ARCH%.zip"
if errorlevel 1 (
  echo.
  echo  No se pudo descargar. Comprueba la conexion e intentalo de nuevo.
  del "%ZIP%" >nul 2>&1
  exit /b 1
)

rem cierra la app si estaba abierta y sustituye la version anterior
taskkill /im "ExeMerger Studio.exe" /f >nul 2>&1
timeout /t 1 /nobreak >nul
if exist "%DIR%" rmdir /s /q "%DIR%"
mkdir "%DIR%"
tar -xf "%ZIP%" -C "%DIR%"
if errorlevel 1 (
  echo.
  echo  No se pudo descomprimir la descarga.
  exit /b 1
)
del "%ZIP%" >nul 2>&1
if not exist "%EXE%" (
  echo.
  echo  La descarga no contiene ExeMerger Studio.exe.
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$s = New-Object -ComObject WScript.Shell; foreach ($d in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) { $l = $s.CreateShortcut((Join-Path $d 'ExeMerger Studio.lnk')); $l.TargetPath = $env:EXE; $l.WorkingDirectory = $env:DIR; $l.Save() }"

echo.
echo  Listo. Tienes ExeMerger Studio en el escritorio y en el menu Inicio.
echo  Instalado en: %DIR%
echo.
start "" "%EXE%"
