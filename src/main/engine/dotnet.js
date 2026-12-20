'use strict';
// ".NET engine": the original ExeMerger method (https://github.com/Gnayoah/ExeMerger).
// installer.zip is embedded as a resource of a small C# program, published with
// `dotnet publish` as a single executable. Needs the .NET SDK.

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { spawn, execFile } = require('child_process');
const { writeZip, normalizeVersion, CancelledError, checkAlso, normalizeAlso } = require('./native');

const RUNTIMES = ['win-x64', 'win-x86', 'win-arm64'];

function xml(s) {
  return String(s == null ? '' : s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
}
function csString(s) {
  return '@"' + String(s == null ? '' : s).replace(/"/g, '""') + '"';
}
function safeAssemblyName(name) {
  const n = String(name || 'App').replace(/\.exe$/i, '').replace(/[^\p{L}\p{N}_.-]+/gu, '_').replace(/^[.]+/, '');
  return n || 'App';
}

/* ------------------------------------------------------------ detection */

function listSdks(dotnetExe) {
  return new Promise((resolve) => {
    execFile(dotnetExe, ['--list-sdks'], { windowsHide: true, timeout: 20000, env: dotnetEnv(dotnetExe) }, (err, stdout) => {
      if (err) return resolve([]);
      const sdks = stdout
        .split(/\r?\n/)
        .map((l) => l.trim().match(/^(\d+)\.(\d+)\.(\d+)\S*\s+\[(.+)\]$/))
        .filter(Boolean)
        .map((m) => ({ version: `${m[1]}.${m[2]}.${m[3]}`, major: Number(m[1]), path: m[4] }));
      resolve(sdks);
    });
  });
}

function dotnetEnv(dotnetExe) {
  const env = { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1' };
  if (dotnetExe && path.isAbsolute(dotnetExe)) {
    env.DOTNET_ROOT = path.dirname(dotnetExe);
    env.PATH = path.dirname(dotnetExe) + path.delimiter + (env.PATH || '');
  }
  return env;
}

/** Finds a usable dotnet: the app's private copy first, then the system one. */
async function detect(localDir) {
  const candidates = [];
  if (localDir) candidates.push(path.join(localDir, 'dotnet.exe'));
  for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
    if (base) candidates.push(path.join(base, 'dotnet', 'dotnet.exe'));
  }
  candidates.push('dotnet');
  for (const exe of candidates) {
    if (path.isAbsolute(exe) && !fs.existsSync(exe)) continue;
    const sdks = (await listSdks(exe)).filter((s) => s.major >= 6);
    if (sdks.length) {
      const best = sdks.sort((a, b) => b.major - a.major || b.version.localeCompare(a.version, undefined, { numeric: true }))[0];
      return { found: true, exe, sdks, best, local: !!localDir && exe.startsWith(localDir) };
    }
  }
  return { found: false, sdks: [] };
}

function download(url, dest, redirects = 5) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': 'ExeMerger-Studio' } }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
          res.resume();
          return resolve(download(new URL(res.headers.location, url).toString(), dest, redirects - 1));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Descarga fallida (${res.statusCode}) ${url}`));
        }
        const out = fs.createWriteStream(dest);
        res.pipe(out);
        out.on('finish', () => out.close(resolve));
        out.on('error', reject);
      })
      .on('error', reject);
  });
}

/** Installs the .NET 8 SDK in `localDir` with Microsoft's dotnet-install script (no admin needed). */
async function installSdk(localDir, { onLog = () => {}, signal } = {}) {
  await fs.promises.mkdir(localDir, { recursive: true });
  const script = path.join(localDir, 'dotnet-install.ps1');
  onLog('Descargando el instalador oficial de Microsoft (dotnet-install.ps1)…');
  await download('https://dot.net/v1/dotnet-install.ps1', script);
  onLog('Instalando el SDK de .NET 8 (unos 200 MB). Puede tardar unos minutos…');
  await runStreaming(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Channel', '8.0', '-InstallDir', localDir, '-NoPath'],
    { onLog, signal }
  );
  const res = await detect(localDir);
  if (!res.found) throw new Error('La instalación terminó pero no se encontró el SDK de .NET.');
  onLog(`SDK de .NET ${res.best.version} listo.`);
  return res;
}

function runStreaming(file, args, { cwd, env, onLog = () => {}, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env, windowsHide: true });
    let tail = '';
    const onData = (d) => {
      const text = d.toString();
      tail = (tail + text).slice(-6000);
      text.split(/\r?\n/).filter((l) => l.trim()).forEach((l) => onLog(l));
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const abort = () => { try { spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }); } catch {} };
    if (signal) signal.addEventListener('abort', abort, { once: true });
    child.on('error', reject);
    child.on('close', (code) => {
      if (signal) signal.removeEventListener('abort', abort);
      if (signal && signal.aborted) return reject(new CancelledError());
      if (code === 0) resolve(tail);
      else {
        const errLines = tail.split(/\r?\n/).filter((l) => /error/i.test(l)).slice(-6).join('\n');
        reject(new Error(`dotnet terminó con código ${code}.\n${errLines || tail.slice(-1500)}`));
      }
    });
  });
}

/* ------------------------------------------------------------- project */

/** C# lines that open the extra files next to the main program. */
function alsoCs(also, indent, inherit) {
  const list = normalizeAlso(also);
  if (!list.length) return '';
  const style = { normal: 'Normal', hidden: 'Hidden', min: 'Minimized' };
  const dir = (a) => (a.workdir === '.' ? 'extractPath' : a.workdir ? `Path.Combine(extractPath, ${csString(a.workdir.replace(/\//g, '\\'))})` : inherit ? 'null' : '""');
  return list
    .map((a) => `${indent}StartExtra(Path.Combine(extractPath, ${csString(a.path.replace(/\//g, '\\'))}), ProcessWindowStyle.${style[a.show]}, ${dir(a)}, ${csString(a.args)});`)
    .join('\n') + '\n';
}

const START_EXTRA_CS = `
        // Opens a file of the package at the same time as the main program.
        // workDir: null = keep the current folder, "" = the file's own folder.
        // args may use %EXEMERGER_DIR% and other environment variables.
        static void StartExtra(string path, ProcessWindowStyle style, string workDir, string args)
        {
            try
            {
                if (!File.Exists(path)) return;
                args = Environment.ExpandEnvironmentVariables(args);
                var psi = new ProcessStartInfo(path)
                {
                    UseShellExecute = true,
                    WindowStyle = style,
                    Arguments = args
                };
                if (workDir != null) psi.WorkingDirectory = workDir == "" ? Path.GetDirectoryName(path) : workDir;
                if (path.EndsWith(".ps1", StringComparison.OrdinalIgnoreCase))
                {
                    psi.FileName = "powershell.exe";
                    psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -File \\"" + path + "\\" " + args;
                }
                Process.Start(psi);
            }
            catch (Exception ex)
            {
                Console.WriteLine("Error: " + ex.Message);
            }
        }
`;

function programCs({ main, folder, original, also, workdir }) {
  // the original ExeMerger keeps the folder where the .exe was opened
  const inherit = original || workdir === 'inherit';
  const extras = normalizeAlso(also);
  const helper = extras.length ? START_EXTRA_CS : '';
  const header = `// ExeMerger by Gnayoah.com
// View on Github https://github.com/Gnayoah/ExeMerger
// A tool to merge exe, dll, and other program files or folders into a single executable
// AGPL-3.0 License
// Generated by ExeMerger Studio.
`;
  if (original) {
    return `${header}
using System;
using System.IO;
using System.IO.Compression;
using System.Diagnostics;
using System.Reflection;

namespace UnzipAndRunInstaller
{
    class Program
    {
        static void Main(string[] args)
        {
            try
            {
                string tempPath = Path.GetTempPath();
                string zipFileName = "installer.zip";
                string exeFileName = ${csString(main.replace(/\//g, '\\'))};
                string extractPath = Path.Combine(tempPath, ${csString(folder)});

                if (Directory.Exists(extractPath))
                {
                    Directory.Delete(extractPath, true);
                }

                Directory.CreateDirectory(extractPath);
                string zipFilePath = Path.Combine(tempPath, zipFileName);

                using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("Installer.installer.zip"))
                {
                    if (stream == null)
                    {
                        Console.WriteLine("installer.zip not found.");
                        return;
                    }

                    using (FileStream fileStream = new FileStream(zipFilePath, FileMode.Create, FileAccess.Write))
                    {
                        stream.CopyTo(fileStream);
                    }
                }

                ZipFile.ExtractToDirectory(zipFilePath, extractPath);
                string exeFilePath = Path.Combine(extractPath, exeFileName);

                if (File.Exists(exeFilePath))
                {
                    Process.Start(exeFilePath);
${alsoCs(extras, '                    ', inherit)}
                }
                else
                {
                    Console.WriteLine("installer.exe not found.");
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine("Error: " + ex.Message);
            }
        }
${helper}    }
}
`;
  }
  return `${header}// Same flow as the original, plus: working folder, argument pass-through,
// a unique zip name and the child's exit code.

using System;
using System.IO;
using System.IO.Compression;
using System.Diagnostics;
using System.Reflection;

namespace UnzipAndRunInstaller
{
    class Program
    {
        static int Main(string[] args)
        {
            try
            {
                string tempPath = Path.GetTempPath();
                string exeFileName = ${csString(main.replace(/\//g, '\\'))};
                string extractPath = Path.Combine(tempPath, ${csString(folder)});

                if (Directory.Exists(extractPath))
                {
                    try { Directory.Delete(extractPath, true); }
                    catch { extractPath = extractPath + "_" + Environment.ProcessId; }
                }
                Directory.CreateDirectory(extractPath);

                using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("Installer.installer.zip"))
                {
                    if (stream == null) return 2;
                    using (var zip = new ZipArchive(stream, ZipArchiveMode.Read))
                    {
                        zip.ExtractToDirectory(extractPath, true);
                    }
                }

                string exeFilePath = Path.Combine(extractPath, exeFileName);
                if (!File.Exists(exeFilePath)) return 3;

                var psi = new ProcessStartInfo(exeFilePath)
                {
                    UseShellExecute = true${inherit ? '' : ',\n                    WorkingDirectory = Path.GetDirectoryName(exeFilePath)'}
                };
                foreach (var a in args) psi.ArgumentList.Add(a);
                psi.UseShellExecute = args.Length == 0;
                Environment.SetEnvironmentVariable("EXEMERGER_DIR", extractPath);
                Environment.SetEnvironmentVariable("EXEMERGER_EXE", Environment.ProcessPath);
                Process.Start(psi);
${alsoCs(extras, '                ', inherit)}
                return 0;
            }
            catch (Exception ex)
            {
                Console.WriteLine("Error: " + ex.Message);
                return 1;
            }
        }
${helper}    }
}
`;
}

function csproj({ name, framework, iconFile, admin, version = {} }) {
  const v = normalizeVersion(version.fileVersion);
  const pv = normalizeVersion(version.productVersion || version.fileVersion);
  return `<Project Sdk="Microsoft.NET.Sdk">

  <PropertyGroup>
    <OutputType>WinExe</OutputType>
    <TargetFramework>${framework}</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>disable</Nullable>
    <RootNamespace>Installer</RootNamespace>
    <AssemblyName>${xml(safeAssemblyName(name))}</AssemblyName>
${iconFile ? `    <ApplicationIcon>${xml(iconFile)}</ApplicationIcon>\n` : ''}${admin ? '    <ApplicationManifest>app.manifest</ApplicationManifest>\n' : ''}    <Product>${xml(version.productName || name)}</Product>
    <AssemblyTitle>${xml(version.description || name)}</AssemblyTitle>
    <Company>${xml(version.company || '')}</Company>
    <Authors>${xml(version.company || '')}</Authors>
    <Copyright>${xml(version.copyright || '')}</Copyright>
    <Version>${pv}</Version>
    <FileVersion>${v}</FileVersion>
    <AssemblyVersion>${v}</AssemblyVersion>
    <InformationalVersion>${pv}</InformationalVersion>
    <IncludeSourceRevisionInInformationalVersion>false</IncludeSourceRevisionInInformationalVersion>
    <InvariantGlobalization>true</InvariantGlobalization>
    <SatelliteResourceLanguages>en</SatelliteResourceLanguages>
    <GenerateDocumentationFile>false</GenerateDocumentationFile>
  </PropertyGroup>

  <ItemGroup>
    <EmbeddedResource Include="installer.zip" LogicalName="Installer.installer.zip" />
  </ItemGroup>

</Project>
`;
}

const ADMIN_MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<assembly manifestVersion="1.0" xmlns="urn:schemas-microsoft-com:asm.v1">
  <assemblyIdentity version="1.0.0.0" name="Installer.app"/>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v2">
    <security>
      <requestedPrivileges xmlns="urn:schemas-microsoft-com:asm.v3">
        <requestedExecutionLevel level="requireAdministrator" uiAccess="false" />
      </requestedPrivileges>
    </security>
  </trustInfo>
</assembly>
`;

function publishArgs({ runtime, selfContained, trimmed, compress }) {
  const args = ['publish', 'ExeMerger.csproj', '-c', 'Release', '-r', runtime];
  args.push('--self-contained', selfContained ? 'true' : 'false');
  args.push('-p:PublishSingleFile=true');
  if (selfContained) args.push('-p:IncludeNativeLibrariesForSelfExtract=true');
  if (selfContained && trimmed) args.push('-p:PublishTrimmed=true');
  if (selfContained && compress) args.push('-p:EnableCompressionInSingleFile=true');
  args.push('-p:DebugType=None', '-o', 'publish');
  return args;
}

/** Writes the ExeMerger project (csproj, Program.cs, installer.zip...) into `dir`. */
async function writeProject(dir, opts, { onProgress, signal } = {}) {
  await fs.promises.mkdir(dir, { recursive: true });
  const name = opts.name || 'App';
  const framework = opts.framework || 'net8.0';
  const folder = opts.folder || 'InstallerFiles';
  let iconFile = '';
  if (opts.iconPath) {
    iconFile = 'logo.ico';
    await fs.promises.copyFile(opts.iconPath, path.join(dir, iconFile));
  }
  if (opts.admin) await fs.promises.writeFile(path.join(dir, 'app.manifest'), ADMIN_MANIFEST);
  await fs.promises.writeFile(path.join(dir, 'ExeMerger.csproj'), csproj({ name, framework, iconFile, admin: opts.admin, version: opts.version }));
  await fs.promises.writeFile(path.join(dir, 'Program.cs'), programCs({ main: opts.main, folder, original: opts.original, workdir: opts.workdir, also: checkAlso(opts.also, opts.entries || [], opts.main) }));

  const total = opts.entries.reduce((s, e) => s + (e.isDir ? 0 : e.size), 0);
  let done = 0;
  const out = fs.createWriteStream(path.join(dir, 'installer.zip'));
  await new Promise((res, rej) => { out.once('open', res); out.once('error', rej); });
  await writeZip(opts.entries, out, {
    compressionLevel: opts.compressionLevel ?? 6,
    signal,
    onBytes: (n) => { done += n; onProgress && onProgress({ phase: 'pack', done, total }); },
  });
  await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())));

  const runtime = RUNTIMES.includes(opts.runtime) ? opts.runtime : 'win-x64';
  const cmd = 'dotnet ' + publishArgs({ ...opts, runtime }).map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
  await fs.promises.writeFile(
    path.join(dir, 'build.bat'),
    `@echo off\r\ncd /d "%~dp0"\r\n${cmd}\r\necho.\r\necho Ejecutable creado en: %~dp0publish\r\npause\r\n`
  );
  await fs.promises.writeFile(
    path.join(dir, 'LEEME.txt'),
    `Proyecto ExeMerger generado por ExeMerger Studio\r\n\r\n` +
      `Contenido:\r\n  installer.zip      archivos de tu programa\r\n  Program.cs         lanzador (basado en ExeMerger de Gnayoah, AGPL-3.0)\r\n  ExeMerger.csproj   proyecto .NET\r\n\r\n` +
      `Para compilar necesitas el SDK de .NET (${framework.replace('net', '')} o superior).\r\nEjecuta build.bat o este comando:\r\n\r\n  ${cmd}\r\n\r\nEl ejecutable aparecerá en la carpeta publish.\r\n`
  );
  return { dir, cmd };
}

/** Builds with dotnet publish and copies the result to opts.output. */
async function buildDotnet(opts, { onProgress = () => {}, onLog = () => {}, signal } = {}) {
  const started = Date.now();
  const det = opts.dotnet;
  if (!det || !det.found) throw new Error('No se encontró el SDK de .NET. Instálalo desde la sección Motor .NET.');
  const framework = `net${det.best.major}.0`;
  const work = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'exemerger-dotnet-'));
  try {
    onProgress({ phase: 'pack', done: 0, total: 1 });
    await writeProject(work, { ...opts, framework }, { onProgress, signal });
    onProgress({ phase: 'compile', done: 0, total: 1 });
    const runtime = RUNTIMES.includes(opts.runtime) ? opts.runtime : 'win-x64';
    onLog(`> dotnet ${publishArgs({ ...opts, runtime }).join(' ')}`);
    await runStreaming(det.exe, publishArgs({ ...opts, runtime }), { cwd: work, env: dotnetEnv(det.exe), onLog, signal });
    const produced = path.join(work, 'publish', safeAssemblyName(opts.name) + '.exe');
    if (!fs.existsSync(produced)) throw new Error('dotnet publish no generó el ejecutable esperado.');
    const output = path.resolve(opts.output.toLowerCase().endsWith('.exe') ? opts.output : opts.output + '.exe');
    await fs.promises.mkdir(path.dirname(output), { recursive: true });
    let copied = false;
    for (let i = 0; i < 25 && !copied; i++) {
      try {
        await fs.promises.rm(output, { force: true });
        await fs.promises.copyFile(produced, output);
        copied = true;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    if (!copied) throw new Error(`No se puede sobrescribir ${output}. ¿Está abierto ese programa?`);
    onProgress({ phase: 'finish', done: 1, total: 1 });
    const size = (await fs.promises.stat(output)).size;
    return {
      output,
      size,
      files: opts.entries.filter((e) => !e.isDir).length,
      inputSize: opts.entries.reduce((s, e) => s + (e.isDir ? 0 : e.size), 0),
      arch: runtime.replace('win-', ''),
      engine: 'dotnet',
      seconds: (Date.now() - started) / 1000,
    };
  } finally {
    if (!opts.keepWork) await fs.promises.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { detect, installSdk, writeProject, buildDotnet, programCs, csproj, publishArgs, RUNTIMES, safeAssemblyName };
