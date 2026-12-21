# ExeMerger Studio

Interfaz de escritorio (Electron) para [ExeMerger](https://github.com/Gnayoah/ExeMerger): junta un programa con sus DLL, carpetas y datos en **un único .exe** que, al abrirse, extrae los archivos y lanza el programa principal.

## Instalar

Abre **cmd** y pega:

```bat
curl -fsSL https://raw.githubusercontent.com/borj679/exemerger-studio/main/install.cmd -o "%TEMP%\exemerger-install.cmd" && "%TEMP%\exemerger-install.cmd"
```

O en **PowerShell**:

```powershell
curl.exe -fsSL https://raw.githubusercontent.com/borj679/exemerger-studio/main/install.cmd -o "$env:TEMP\exemerger-install.cmd"; & "$env:TEMP\exemerger-install.cmd"
```

Descarga la versión de tu PC (x64 o ARM64), la descomprime en `%LOCALAPPDATA%\Programs\ExeMerger Studio`, crea accesos directos en el escritorio y en el menú Inicio, y la abre. Para actualizar, vuelve a ejecutar el mismo comando. Para desinstalar, borra esa carpeta y los dos accesos directos.

También puedes descargar el .exe directamente desde [Releases](https://github.com/borj679/exemerger-studio/releases/latest): es portable y no necesita instalarse.

## Uso rápido

1. Abre ExeMerger Studio.
2. Arrastra la carpeta de tu programa (o varios archivos y carpetas a la vez).
3. Comprueba el **programa principal** (la estrella), elige cómo se comporta y pulsa **Crear ejecutable** (`Ctrl+Enter`).

## Qué puedes hacer

| Sección | Para qué sirve |
| --- | --- |
| **Crear** | Añadir archivos y carpetas (varios a la vez, arrastrando o con los botones), elegir el programa principal, argumentos, comportamiento al abrir, icono, nombre, versión, empresa, copyright, permisos de administrador, compresión y exclusiones. Guardar y abrir proyectos `.exmproj`. |
| **Lote** | Crear muchos .exe de una vez: uno por carpeta, o a partir de proyectos guardados. |
| **Historial** | Probar, abrir la carpeta, extraer, editar o volver a crear cualquier ejecutable anterior. |
| **Extraer** | Ver qué lleva un .exe y sacar sus archivos a una carpeta, o editarlo. Funciona con los .exe de esta app, con los del ExeMerger original (.NET) y con otros .exe que lleven un zip dentro. |
| **Motor .NET** | El método original de ExeMerger (`dotnet publish` con el `installer.zip` incrustado). Instala el SDK de .NET automáticamente si no lo tienes, o exporta el proyecto para compilarlo en otro equipo. |
| **Ajustes** | Tema claro/oscuro y carpeta de salida por defecto. |

### Comportamiento al abrir el .exe creado

- **Rápido**: extrae en `%TEMP%\<Nombre>` la primera vez y reutiliza esa copia mientras no cambie el .exe.
- **ExeMerger clásico**: igual que el original, `%TEMP%\InstallerFiles`, extrae de cero cada vez.
- **Sin rastro**: carpeta temporal única que se borra al cerrar el programa.
- **Instalado**: se queda en `%LOCALAPPDATA%\<Nombre>`.
- Opciones detalladas: ruta personalizada (admite `%VARIABLES%`), esperar al programa y devolver su código de salida, pasar argumentos, ventana oculta/minimizada/maximizada, ventana de progreso y avisos de error.
- **Abrir también a la vez**: debajo del programa principal puedes añadir otros archivos del paquete (scripts `.bat`/`.cmd`/`.ps1`, otros programas o cualquier documento) que se abrirán justo después del principal, cada uno en ventana normal, minimizada u oculta. Con el botón de ajustes de cada uno puedes darle **argumentos** (por ejemplo `-RgPath "%EXEMERGER_DIR%\bin\rg.exe"`) y su **carpeta de trabajo** (su propia carpeta, la raíz del paquete o cualquier carpeta del paquete, como `core`). Los `.ps1` se ejecutan con `powershell.exe -NoProfile -ExecutionPolicy Bypass -File`. Si el .exe espera al programa y borra la carpeta al cerrar, también espera a que terminen estos. Funciona con los dos motores.
- **Carpeta de trabajo** (en Opciones detalladas): la carpeta "actual" del programa y de los scripts. Por defecto es la carpeta de cada archivo extraído. Con "Desde donde se abre el .exe (como ExeMerger original)", las rutas relativas apuntan a la carpeta donde está tu .exe, igual que en el ExeMerger original; el preset "ExeMerger clásico" la usa.
- El programa recibe las variables `EXEMERGER_DIR` (carpeta extraída) y `EXEMERGER_EXE` (ruta del .exe).
- El principal puede ser `.exe`, `.bat`, `.cmd`, `.ps1`, `.msi`…

## Desarrollo

```sh
npm install
npm start                 # abrir la app
npm test                  # pruebas del motor (crean y ejecutan .exe reales)
npm run test:ui           # pruebas de la interfaz con Playwright
npm run dist              # generar los .exe portables en dist/
```

Variables para las pruebas: `DOTNET_TEST_DIR=<carpeta con dotnet.exe>` activa también las pruebas de `dotnet publish`.

El lanzador nativo (`stub/stub.c`, con [miniz](https://github.com/richgel999/miniz)) se compila para x64, x86 y ARM64 con [zig](https://ziglang.org): `ZIG=ruta\zig.exe sh stub/build-stubs.sh`. Los binarios ya compilados están en `resources/stubs/`.

## Notas

- Windows SmartScreen puede avisar al abrir los .exe porque no están firmados digitalmente: "Más información" → "Ejecutar de todas formas".
- Los autoextraíbles a veces generan falsos positivos en antivirus. Los lanzadores incluidos se han analizado con Microsoft Defender sin detecciones.
- ExeMerger es de Gnayoah (AGPL-3.0); el `Program.cs` que genera el motor .NET deriva de él, por eso este proyecto también se publica bajo AGPL-3.0. Incluye [miniz](https://github.com/richgel999/miniz) (MIT), [rcedit](https://github.com/electron/rcedit) (MIT), [ripgrep](https://github.com/BurntSushi/ripgrep) 16.0.0 x64 (MIT o Unlicense, en `resources/ripgrep/`; la opción «Incluir ripgrep», activada por defecto, lo añade a cada paquete como `bin\rg.exe`) y las fuentes Bricolage Grotesque, Instrument Sans y JetBrains Mono (SIL OFL).
