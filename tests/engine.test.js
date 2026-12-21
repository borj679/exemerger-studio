'use strict';
// End-to-end tests of the build engines: every test builds a real .exe and runs it.
// Run with: npm test   (set DOTNET_TEST_DIR=<folder with dotnet.exe> to also test dotnet publish)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const files = require('../src/main/engine/files');
const native = require('../src/main/engine/native');
const icons = require('../src/main/engine/icons');
const dotnet = require('../src/main/engine/dotnet');

const ROOT = path.join(__dirname, '..');
const FIX = path.join(__dirname, 'fixtures');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ems-test-'));
const ICON = path.join(ROOT, 'build', 'icon.ico');

test.after(() => {
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
});

let n = 0;
function dir(name = 'case') {
  const d = path.join(TMP, `${++n}-${name}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/** Creates a sample program folder: probe exe, data/config.json, unicode names, a .pdb, a .git dir. */
function makeApp(base, { probe = 'probe-x64.exe', exeName = 'Probe.exe' } = {}) {
  const app = path.join(base, 'Mi App ñ');
  fs.mkdirSync(path.join(app, 'data'), { recursive: true });
  fs.mkdirSync(path.join(app, 'datos ñ', 'más'), { recursive: true });
  fs.mkdirSync(path.join(app, '.git'), { recursive: true });
  fs.mkdirSync(path.join(app, 'vacía'), { recursive: true });
  fs.copyFileSync(path.join(FIX, probe), path.join(app, exeName));
  fs.writeFileSync(path.join(app, 'data', 'config.json'), '{"ok":true}');
  fs.writeFileSync(path.join(app, 'datos ñ', 'más', 'canción á.txt'), 'hola ñ');
  fs.writeFileSync(path.join(app, 'Probe.pdb'), 'debug');
  fs.writeFileSync(path.join(app, '.git', 'HEAD'), 'ref');
  return app;
}

function readProbe(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const out = { args: [] };
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i < 0) continue;
    const k = line.slice(0, i);
    const v = line.slice(i + 1);
    if (k === 'arg') out.args.push(v);
    else out[k] = v;
  }
  return out;
}

function run(exe, args = [], env = {}) {
  const r = spawnSync(exe, args, { env: { ...process.env, ...env }, timeout: 60000, windowsHide: true });
  if (r.error) throw r.error;
  return r.status;
}

async function waitFor(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

async function build(items, opts = {}) {
  const { entries } = await files.collectEntries(items, opts.excludes || []);
  return native.buildNative({
    entries,
    main: opts.main || 'Probe.exe',
    name: opts.name || 'Prueba',
    arch: opts.arch || 'x64',
    admin: !!opts.admin,
    iconPath: opts.iconPath === undefined ? ICON : opts.iconPath,
    version: opts.version || {},
    compressionLevel: opts.level ?? 6,
    behavior: { errors: false, ...opts.behavior },
    output: opts.output,
    also: opts.also,
  });
}

/** Adds scripts that record they ran (and from where) to a sample app. */
function addMarkers(app) {
  fs.mkdirSync(path.join(app, 'scripts ñ'), { recursive: true });
  // waits ~1 s before writing, so "wait + cleanup" must wait for it too
  fs.writeFileSync(path.join(app, 'scripts ñ', 'marca.bat'), '@echo off\r\nping -n 2 127.0.0.1 >nul\r\n>"%MARK_OUT%.bat" echo %CD%^|%EXEMERGER_DIR%\r\n');
  fs.writeFileSync(path.join(app, 'marca.ps1'), 'Set-Content -LiteralPath ($env:MARK_OUT + ".ps1") -Value ((Get-Location).Path + "|" + $env:EXEMERGER_DIR) -Encoding UTF8\r\n');
}
/**
 * A package like a real one: the program, plus a license.ps1 that needs
 * -RgPath, runs bin\rg.exe and calls core\run.ps1 with a relative path
 * (so it only works when its current folder is "core").
 */
function makeScriptedApp(base) {
  const app = path.join(base, 'paquete');
  fs.mkdirSync(path.join(app, 'core'), { recursive: true });
  fs.mkdirSync(path.join(app, 'bin'), { recursive: true });
  fs.copyFileSync(path.join(FIX, 'probe-x64.exe'), path.join(app, 'Programa.exe'));
  fs.copyFileSync(path.join(FIX, 'probe-x64.exe'), path.join(app, 'bin', 'rg.exe'));
  const bom = '\uFEFF';
  fs.writeFileSync(path.join(app, 'license.ps1'), bom + [
    'param([string]$RgPath)',
    'function W($t) { Add-Content -LiteralPath $env:MARK_OUT -Value $t -Encoding UTF8 }',
    'W ("cwd=" + (Get-Location).Path)',
    'if (-not $RgPath) { W "ERROR falta RgPath"; exit 1 }',
    'if (-not (Test-Path -LiteralPath $RgPath)) { W "ERROR no existe $RgPath"; exit 1 }',
    '$env:PROBE_OUT = $env:MARK_OUT + ".rg"',
    '& $RgPath --buscar "algo"',
    'if (-not (Test-Path ".\\run.ps1")) { W "ERROR carpeta actual"; exit 1 }',
    '& ".\\run.ps1"',
    'W "FIN OK"',
  ].join('\r\n') + '\r\n');
  fs.writeFileSync(path.join(app, 'core', 'run.ps1'), bom + 'Add-Content -LiteralPath $env:MARK_OUT -Value ("core=" + $PSScriptRoot) -Encoding UTF8\r\n');
  return app;
}
const LICENSE_ALSO = [{ path: 'license.ps1', show: 'hidden', workdir: 'core', args: '-RgPath "%EXEMERGER_DIR%\\bin\\rg.exe"' }];

async function checkScripted(mark, probe, dirName) {
  assert.ok(await waitFor(() => fs.existsSync(mark) && /FIN OK|ERROR/.test(fs.readFileSync(mark, 'utf8')), 30000), 'the script wrote its report');
  const rep = fs.readFileSync(mark, 'utf8').replace(/\uFEFF/g, '');
  assert.doesNotMatch(rep, /ERROR/, rep);
  assert.match(rep, /FIN OK/);
  const cwd = /cwd=(.*)/.exec(rep)[1].trim();
  assert.equal(path.basename(cwd), 'core', 'the script runs in core');
  if (dirName) assert.equal(path.basename(path.dirname(cwd)), dirName);
  assert.match(rep, /core=.*core/);
  assert.ok(fs.existsSync(probe), 'main program opened');
  assert.deepEqual(readProbe(mark + '.rg').args, ['--buscar', 'algo'], 'rg.exe ran with its arguments');
}
const readMark = (f) => fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '').trim().split('|');

/* ------------------------------------------------------------ files.js */

test('collectEntries: folder contents, folder mode, destination, exclusions, empty dirs', async () => {
  const base = dir('collect');
  const app = makeApp(base);
  const extra = path.join(base, 'extra.txt');
  fs.writeFileSync(extra, 'x');

  const a = await files.collectEntries([{ path: app, kind: 'dir', mode: 'contents' }], ['*.pdb', '.git']);
  const paths = a.entries.map((e) => e.archivePath);
  assert.ok(paths.includes('Probe.exe'));
  assert.ok(paths.includes('data/config.json'));
  assert.ok(paths.includes('datos ñ/más/canción á.txt'));
  assert.ok(paths.includes('vacía'), 'empty folders are kept');
  assert.ok(!paths.some((p) => p.endsWith('.pdb')), '*.pdb excluded');
  assert.ok(!paths.some((p) => p.startsWith('.git')), '.git excluded');

  const b = await files.collectEntries([
    { path: app, kind: 'dir', mode: 'folder' },
    { path: extra, kind: 'file', dest: 'docs/sub' },
  ]);
  const pb = b.entries.map((e) => e.archivePath);
  assert.ok(pb.includes('Mi App ñ/Probe.exe'));
  assert.ok(pb.includes('docs/sub/extra.txt'));

  const c = await files.collectEntries([{ path: path.join(base, 'no-existe'), kind: 'dir' }]);
  assert.equal(c.missing.length, 1);

  const s = files.summarize(a.entries);
  assert.equal(s.launchables[0].archivePath, 'Probe.exe');
  assert.equal(files.guessMain(s.launchables, ''), 'Probe.exe');
  assert.ok(s.categories.program > 0 && s.categories.config > 0);
  assert.equal(s.perItem[0].files, s.files);
});

test('guessMain prefers top-level exe named like the app and skips uninstallers', () => {
  const l = (p, size = 10) => ({ archivePath: p, size, depth: p.split('/').length - 1 });
  assert.equal(files.guessMain([l('unins000.exe', 99), l('Tool.exe', 5), l('bin/x.exe')], ''), 'Tool.exe');
  assert.equal(files.guessMain([l('a.exe'), l('MyApp.exe')], 'myapp'), 'MyApp.exe');
  assert.equal(files.guessMain([l('run.bat')], ''), 'run.bat');
  assert.equal(files.guessMain([l('x.exe'), l('installer.exe')], ''), 'installer.exe');
  assert.equal(files.guessMain([], ''), '');
});

test('ripgrep: bin/rg.exe is added by default, never replaces the user\'s own and is never the main program', async () => {
  const base = dir('rg');
  const app = makeApp(base);
  const rg = native.ripgrepPath();
  assert.ok(fs.existsSync(rg), 'rg.exe ships with the app');

  const off = await files.collectEntries(native.packageItems([{ path: app, kind: 'dir' }], { includeRg: false }));
  assert.ok(!off.entries.some((e) => e.archivePath === 'bin/rg.exe'));

  const on = await files.collectEntries(native.packageItems([{ path: app, kind: 'dir' }], {}));
  const e = on.entries.find((x) => x.archivePath === 'bin/rg.exe');
  assert.ok(e && e.bundled && e.source === rg);
  assert.deepEqual(on.warnings, []);
  const s = files.summarize(on.entries);
  assert.ok(s.launchables.some((l) => l.archivePath === 'bin/rg.exe' && l.bundled));
  assert.equal(files.guessMain(s.launchables, ''), 'Probe.exe');
  // only rg.exe in the package: still not guessed as the main program
  assert.equal(files.guessMain(files.summarize((await files.collectEntries(native.packageItems([], {}))).entries).launchables, ''), '');

  // the user already has bin/rg.exe: theirs is kept, with no warning
  const own = makeScriptedApp(base);
  const mine = await files.collectEntries(native.packageItems([{ path: own, kind: 'dir' }], { includeRg: true }));
  const m = mine.entries.find((x) => x.archivePath === 'bin/rg.exe');
  assert.equal(m.source, path.join(own, 'bin', 'rg.exe'));
  assert.ok(!m.bundled);
  assert.deepEqual(mine.warnings, []);
});

test('native: the packaged bin/rg.exe is the real ripgrep x64 and runs', async () => {
  const base = dir('rgrun');
  const app = makeApp(base);
  const target = path.join(base, 'fuera');
  const out = path.join(base, 'ConRg.exe');
  const { entries } = await files.collectEntries(native.packageItems([{ path: app, kind: 'dir' }], {}));
  await native.buildNative({ entries, main: 'Probe.exe', name: 'ConRg', arch: 'x64', iconPath: ICON, behavior: { errors: false, dir: 'custom', folder: target, wait: true }, output: out });
  assert.equal(run(out, [], { PROBE_OUT: path.join(base, 'p.txt') }), 0);
  const rgOut = path.join(target, 'bin', 'rg.exe');
  assert.equal(icons.peInfo(rgOut).arch, 'x64');
  const v = spawnSync(rgOut, ['--version'], { encoding: 'utf8', windowsHide: true });
  assert.match(v.stdout, /^ripgrep \d+\.\d+/);
});

test('cleanArchivePath blocks traversal', () => {
  assert.equal(files.cleanArchivePath('..\\..\\a/./b/../c'), 'a/b/c');
  assert.equal(files.cleanArchivePath('/abs/x'), 'abs/x');
});

/* ------------------------------------------------------------- native */

test('native x64: extracts everything, passes arguments, returns exit code, sets env and cwd', async () => {
  const base = dir('x64');
  const app = makeApp(base);
  const target = path.join(base, 'extraido aquí');
  const out = path.join(base, 'salida ñ', 'Mi Programa.exe');
  const r = await build([{ path: app, kind: 'dir', mode: 'contents' }], {
    output: out,
    excludes: ['*.pdb', '.git'],
    behavior: { dir: 'custom', folder: target, mode: 'cache', wait: true, passArgs: true, args: '--fijo "con espacio"' },
  });
  assert.equal(r.output, out);
  assert.ok(fs.existsSync(out));
  const probeOut = path.join(base, 'probe.txt');
  const code = run(out, ['hola', 'dos palabras', 'ñandú', '--exit', '7'], { PROBE_OUT: probeOut });
  assert.equal(code, 7, 'exit code of the child is returned');
  const p = readProbe(probeOut);
  assert.deepEqual(p.args, ['--fijo', 'con espacio', 'hola', 'dos palabras', 'ñandú', '--exit', '7']);
  assert.equal(p.cwd.toLowerCase(), target.toLowerCase());
  assert.equal(p.dir.toLowerCase(), target.toLowerCase());
  assert.equal(p.exe.toLowerCase(), out.toLowerCase());
  assert.equal(p.data, '1');
  assert.equal(fs.readFileSync(path.join(target, 'datos ñ', 'más', 'canción á.txt'), 'utf8'), 'hola ñ');
  assert.ok(fs.statSync(path.join(target, 'vacía')).isDirectory());
  assert.ok(!fs.existsSync(path.join(target, 'Probe.pdb')));
  assert.ok(!fs.existsSync(path.join(target, '.git')));
});

test('native: version info and icon are written into the exe', async () => {
  const base = dir('res');
  const app = makeApp(base);
  const out = path.join(base, 'Datos.exe');
  await build([{ path: app, kind: 'dir', mode: 'contents' }], {
    output: out,
    name: 'Mi Producto',
    version: { company: 'ACME ñ', description: 'Descripción', copyright: '© 2026', fileVersion: '2.5.1', productVersion: '2.5' },
    behavior: { dir: 'custom', folder: path.join(base, 'x'), wait: true },
  });
  const ps = spawnSync('powershell.exe', ['-NoProfile', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $v=(Get-Item -LiteralPath '${out}').VersionInfo; "$($v.ProductName)|$($v.CompanyName)|$($v.FileDescription)|$($v.LegalCopyright)|$($v.FileVersion)|$($v.ProductVersion)|$($v.OriginalFilename)"`], { encoding: 'utf8' });
  assert.equal(ps.stdout.trim(), 'Mi Producto|ACME ñ|Descripción|© 2026|2.5.1.0|2.5.0.0|Datos.exe');
  const ico = icons.extractIconFromExe(out);
  const src = fs.readFileSync(ICON);
  assert.ok(ico && icons.isIco(ico));
  assert.equal(ico.readUInt16LE(4), src.readUInt16LE(4), 'same number of icon images');
});

test('native: admin request goes into the manifest', async () => {
  const base = dir('admin');
  const app = makeApp(base);
  const out = path.join(base, 'Admin.exe');
  await build([{ path: app, kind: 'dir', mode: 'contents' }], { output: out, admin: true });
  const buf = fs.readFileSync(out);
  assert.ok(buf.includes(Buffer.from('requireAdministrator')));
  const out2 = path.join(base, 'NoAdmin.exe');
  await build([{ path: app, kind: 'dir', mode: 'contents' }], { output: out2 });
  assert.ok(!fs.readFileSync(out2).includes(Buffer.from('requireAdministrator')));
});

test('native: cache mode reuses the extraction until the exe is rebuilt', async () => {
  const base = dir('cache');
  const app = makeApp(base);
  const target = path.join(base, 'cache');
  const out = path.join(base, 'Cache.exe');
  const opts = { output: out, behavior: { dir: 'custom', folder: target, mode: 'cache', wait: true } };
  await build([{ path: app, kind: 'dir', mode: 'contents' }], opts);
  const env = { PROBE_OUT: path.join(base, 'p.txt') };
  assert.equal(run(out, [], env), 0);
  const sentinel = path.join(target, 'sentinel.txt');
  fs.writeFileSync(sentinel, 'x');
  assert.equal(run(out, [], env), 0);
  assert.ok(fs.existsSync(sentinel), 'second run reused the folder');
  await build([{ path: app, kind: 'dir', mode: 'contents' }], opts);
  assert.equal(run(out, [], env), 0);
  assert.ok(!fs.existsSync(sentinel), 'a new build re-extracts from scratch');
  assert.ok(fs.existsSync(path.join(target, 'Probe.exe')));
});

test('native: clean mode (ExeMerger classic) extracts from scratch every time; overwrite keeps extra files', async () => {
  const base = dir('clean');
  const app = makeApp(base);
  for (const [mode, keeps] of [['clean', false], ['overwrite', true]]) {
    const target = path.join(base, mode);
    const out = path.join(base, mode + '.exe');
    await build([{ path: app, kind: 'dir', mode: 'contents' }], { output: out, behavior: { dir: 'custom', folder: target, mode, wait: true } });
    const env = { PROBE_OUT: path.join(base, mode + '.txt') };
    assert.equal(run(out, [], env), 0);
    fs.writeFileSync(path.join(target, 'sentinel.txt'), 'x');
    fs.writeFileSync(path.join(target, 'data', 'config.json'), 'modificado');
    assert.equal(run(out, [], env), 0);
    assert.equal(fs.existsSync(path.join(target, 'sentinel.txt')), keeps, mode);
    assert.equal(fs.readFileSync(path.join(target, 'data', 'config.json'), 'utf8'), '{"ok":true}', 'files are restored');
  }
});

test('native: unique folder + wait + cleanup leaves no trace', async () => {
  const base = dir('unique');
  const app = makeApp(base);
  const out = path.join(base, 'SinRastro.exe');
  await build([{ path: app, kind: 'dir', mode: 'contents' }], {
    output: out,
    name: 'SinRastro',
    behavior: { dir: 'temp', folder: 'ems-test-sinrastro', mode: 'clean', unique: true, wait: true, cleanup: true, passArgs: true },
  });
  const probe = path.join(base, 'p.txt');
  assert.equal(run(out, ['--exit', '3'], { PROBE_OUT: probe }), 3);
  const p = readProbe(probe);
  assert.match(path.basename(p.dir), /^ems-test-sinrastro_\d+_\d+$/);
  assert.ok(p.dir.toLowerCase().startsWith(os.tmpdir().toLowerCase()));
  assert.ok(!fs.existsSync(p.dir), 'folder deleted after the program closed');
});

test('native: other files open at the same time as the main program', async () => {
  const base = dir('also');
  const app = makeApp(base);
  addMarkers(app);
  const out = path.join(base, 'ALaVez.exe');
  const mark = path.join(base, 'mark');
  const also = [{ path: 'scripts ñ/marca.bat', show: 'hidden' }, { path: 'marca.ps1', show: 'hidden' }];
  // without waiting: everything starts and the launcher returns
  const target = path.join(base, 'x');
  await build([{ path: app, kind: 'dir', mode: 'contents' }], { output: out, also, behavior: { dir: 'custom', folder: target, mode: 'clean', passArgs: true } });
  assert.deepEqual((await native.readPackage(out)).config.also, also.map((a) => ({ ...a, args: '', workdir: '' })));
  const probe = path.join(base, 'p.txt');
  run(out, ['uno'], { PROBE_OUT: probe, MARK_OUT: mark });
  assert.ok(await waitFor(() => fs.existsSync(probe) && fs.existsSync(mark + '.bat') && fs.existsSync(mark + '.ps1'), 20000), 'main program and both scripts ran');
  assert.deepEqual(readProbe(probe).args, ['uno'], 'only the main program gets the arguments');
  const [cwd, envDir] = readMark(mark + '.bat');
  // (cmd writes in the console code page, so compare without the ñ)
  assert.equal(path.dirname(cwd).toLowerCase(), target.toLowerCase(), 'script runs in its own folder');
  assert.match(path.basename(cwd), /^scripts /);
  assert.equal(envDir.toLowerCase(), target.toLowerCase());
  assert.equal(readMark(mark + '.ps1')[0].toLowerCase(), target.toLowerCase());

  // wait + cleanup: the folder is removed only after the scripts finished too
  fs.rmSync(mark + '.bat');
  fs.rmSync(mark + '.ps1');
  const out2 = path.join(base, 'ALaVezLimpio.exe');
  await build([{ path: app, kind: 'dir', mode: 'contents' }], { output: out2, also, behavior: { dir: 'temp', folder: 'ems-test-also', unique: true, wait: true, cleanup: true, passArgs: true } });
  assert.equal(run(out2, ['--exit', '4'], { PROBE_OUT: probe, MARK_OUT: mark }), 4);
  assert.ok(fs.existsSync(mark + '.bat'), 'the launcher waited for the slow script before cleaning');
  const [, dir2] = readMark(mark + '.bat');
  assert.ok(!fs.existsSync(dir2), 'folder deleted');

  // "like the original ExeMerger": everything starts in the folder the .exe was opened from
  const out3 = path.join(base, 'Heredada.exe');
  const here = path.join(base, 'donde está el exe');
  fs.mkdirSync(here);
  await build([{ path: app, kind: 'dir', mode: 'contents' }], { output: out3, also: [{ path: 'marca.ps1', show: 'hidden' }], behavior: { dir: 'temp', folder: 'ems-test-cwd', mode: 'clean', wait: true, workdir: 'inherit' } });
  assert.equal((await native.readPackage(out3)).config.workdir, 'inherit');
  fs.rmSync(mark + '.ps1', { force: true });
  const r3 = spawnSync(out3, [], { cwd: here, env: { ...process.env, PROBE_OUT: probe, MARK_OUT: mark }, timeout: 60000 });
  assert.equal(r3.status, 0);
  assert.equal(readProbe(probe).cwd.toLowerCase(), here.toLowerCase(), 'main program starts where the .exe was opened');
  assert.ok(await waitFor(() => fs.existsSync(mark + '.ps1'), 20000));
  assert.equal(readMark(mark + '.ps1')[0].toLowerCase(), here.toLowerCase(), 'the script too');

  // validation
  await assert.rejects(build([{ path: app, kind: 'dir', mode: 'contents' }], { output: path.join(base, 'mal.exe'), also: [{ path: 'no-existe.bat' }] }), /no-existe\.bat.*no está entre los archivos/);
});

test('native: a script opened at the same time gets its arguments and working folder (and does its job)', async () => {
  const base = dir('scripted');
  const app = makeScriptedApp(base);
  const out = path.join(base, 'Lanzador.exe');
  const { entries } = await files.collectEntries([{ path: app, kind: 'dir', mode: 'contents' }]);
  await native.buildNative({ entries, main: 'Programa.exe', name: 'Lanzador', arch: 'x64', iconPath: ICON, version: {}, behavior: { dir: 'temp', folder: 'ems-test-scripted', mode: 'clean', errors: false }, output: out, also: LICENSE_ALSO });
  assert.deepEqual((await native.readPackage(out)).config.also, LICENSE_ALSO);
  const mark = path.join(base, 'informe.txt');
  const probe = path.join(base, 'p.txt');
  run(out, [], { MARK_OUT: mark, PROBE_OUT: probe });
  await checkScripted(mark, probe, 'ems-test-scripted');
  // without arguments and folder the same script fails: this is what has to be set
  const out2 = path.join(base, 'SinArgs.exe');
  await native.buildNative({ entries, main: 'Programa.exe', name: 'SinArgs', arch: 'x64', iconPath: ICON, version: {}, behavior: { dir: 'temp', folder: 'ems-test-scripted2', mode: 'clean', errors: false }, output: out2, also: [{ path: 'license.ps1', show: 'hidden' }] });
  const mark2 = path.join(base, 'informe2.txt');
  run(out2, [], { MARK_OUT: mark2, PROBE_OUT: probe });
  assert.ok(await waitFor(() => fs.existsSync(mark2) && /ERROR/.test(fs.readFileSync(mark2, 'utf8')), 30000));
  // a working folder that is not in the package is refused
  await assert.rejects(native.buildNative({ entries, main: 'Programa.exe', name: 'X', arch: 'x64', behavior: {}, output: path.join(base, 'x.exe'), also: [{ path: 'license.ps1', workdir: 'nada' }] }), /carpeta de trabajo "nada"/);
  for (const f of ['ems-test-scripted', 'ems-test-scripted2']) await waitFor(() => { try { fs.rmSync(path.join(os.tmpdir(), f), { recursive: true, force: true }); return true; } catch { return false; } });
});

test('native: without wait the launcher returns at once and the program keeps running', async () => {
  const base = dir('nowait');
  const app = makeApp(base);
  const out = path.join(base, 'NoWait.exe');
  await build([{ path: app, kind: 'dir', mode: 'contents' }], {
    output: out,
    behavior: { dir: 'custom', folder: path.join(base, 'x'), mode: 'clean', wait: false, passArgs: false, args: '--sleep 2500 --exit 9' },
  });
  const probe = path.join(base, 'p.txt');
  const t = Date.now();
  const code = run(out, ['ignorado'], { PROBE_OUT: probe });
  assert.equal(code, 0);
  assert.ok(Date.now() - t < 2000, 'launcher did not wait');
  assert.ok(await waitFor(() => fs.existsSync(probe) && fs.statSync(probe).size > 0));
  const p = readProbe(probe);
  assert.deepEqual(p.args, ['--sleep', '2500', '--exit', '9'], 'received arguments are not passed when disabled');
});

test('native: main program in a subfolder and a .bat as main program', async () => {
  const base = dir('sub');
  const app = makeApp(base);
  const out = path.join(base, 'Sub.exe');
  await build([{ path: app, kind: 'dir', mode: 'contents', dest: 'bin/app' }], {
    output: out,
    main: 'bin/app/Probe.exe',
    behavior: { dir: 'custom', folder: path.join(base, 'x'), wait: true },
  });
  const probe = path.join(base, 'p.txt');
  assert.equal(run(out, [], { PROBE_OUT: probe }), 0);
  assert.equal(readProbe(probe).cwd.toLowerCase(), path.join(base, 'x', 'bin', 'app').toLowerCase());

  const batDir = path.join(base, 'bat');
  fs.mkdirSync(batDir);
  fs.writeFileSync(path.join(batDir, 'run.bat'), '@echo off\r\necho %* > "%PROBE_OUT%"\r\nexit /b 4\r\n');
  const out2 = path.join(base, 'Bat.exe');
  await build([{ path: batDir, kind: 'dir', mode: 'contents' }], {
    output: out2,
    main: 'run.bat',
    behavior: { dir: 'custom', folder: path.join(base, 'y'), wait: true, passArgs: true, show: 'hidden' },
  });
  const probe2 = path.join(base, 'bat.txt');
  assert.equal(run(out2, ['uno', 'dos'], { PROBE_OUT: probe2 }), 4);
  assert.equal(fs.readFileSync(probe2, 'utf8').trim(), 'uno dos');
});

test('native: x86 and ARM64 launchers work', async () => {
  const base = dir('arches');
  for (const [arch, probe] of [['x86', 'probe-x64.exe'], ['arm64', 'probe-arm64.exe']]) {
    if (arch === 'arm64' && os.arch() !== 'arm64') continue;
    const app = makeApp(path.join(base, arch), { probe });
    const out = path.join(base, `${arch}.exe`);
    await build([{ path: app, kind: 'dir', mode: 'contents' }], { output: out, arch, behavior: { dir: 'custom', folder: path.join(base, arch + '-x'), wait: true, passArgs: true } });
    assert.equal(icons.peInfo(out).arch, arch);
    const pf = path.join(base, arch + '.txt');
    assert.equal(run(out, ['--exit', '5'], { PROBE_OUT: pf }), 5, arch);
    assert.equal(readProbe(pf).data, '1');
  }
});

test('native: large file survives intact (60 MB, any compression level)', async () => {
  const base = dir('big');
  const app = makeApp(base);
  const big = crypto.randomBytes(30 * 1024 * 1024);
  const bigFile = path.join(app, 'big.bin');
  fs.writeFileSync(bigFile, Buffer.concat([big, Buffer.alloc(30 * 1024 * 1024, 7)]));
  const hash = crypto.createHash('sha256').update(fs.readFileSync(bigFile)).digest('hex');
  for (const level of [0, 9]) {
    const target = path.join(base, 'x' + level);
    const out = path.join(base, `Big${level}.exe`);
    const r = await build([{ path: app, kind: 'dir', mode: 'contents' }], { output: out, level, behavior: { dir: 'custom', folder: target, wait: true } });
    if (level === 9) assert.ok(r.size < 45 * 1024 * 1024, 'compressed');
    assert.equal(run(out, [], { PROBE_OUT: path.join(base, 'p.txt') }), 0);
    const got = crypto.createHash('sha256').update(fs.readFileSync(path.join(target, 'big.bin'))).digest('hex');
    assert.equal(got, hash, 'level ' + level);
  }
});

test('native: readPackage / listPackage / extraction round trip', async () => {
  const base = dir('inspect');
  const app = makeApp(base);
  const out = path.join(base, 'Insp.exe');
  await build([{ path: app, kind: 'dir', mode: 'contents' }], { output: out, name: 'Inspeccionado', main: 'Probe.exe', behavior: { mode: 'cache', folder: 'Carpeta', passArgs: true, args: '-x' } });
  const pkg = await native.readPackage(out);
  assert.equal(pkg.config.name, 'Inspeccionado');
  assert.equal(pkg.config.main, 'Probe.exe');
  assert.equal(pkg.config.folder, 'Carpeta');
  assert.equal(pkg.config.args, '-x');
  assert.equal(pkg.config.passArgs, true);
  const dest = path.join(base, 'extract');
  const listed = await native.listPackage(out, dest);
  assert.ok(listed.files.some((f) => f.p === 'datos ñ/más/canción á.txt'));
  assert.equal(fs.readFileSync(path.join(dest, 'data', 'config.json'), 'utf8'), '{"ok":true}');
  assert.equal(await native.readPackage(path.join(FIX, 'probe-x64.exe')), null, 'a normal exe has no package');
});

test('extraction works on any exe that carries a zip (self-extractors, ExeMerger .NET builds)', async () => {
  const base = dir('embedded');
  const app = makeApp(base);
  // a zip with nested zip inside (stored), glued to the end of a normal exe
  const inner = path.join(base, 'inner.zip');
  await new Promise((res, rej) => {
    const out = fs.createWriteStream(inner);
    out.on('open', () => native.writeZip([{ source: path.join(app, 'data', 'config.json'), archivePath: 'x.json', size: 11, isDir: false }], out, {}).then(() => out.end(res), rej));
  });
  const { entries } = await files.collectEntries([{ path: app, kind: 'dir', mode: 'contents' }, { path: inner, kind: 'file' }]);
  const zipFile = path.join(base, 'payload.zip');
  await new Promise((res, rej) => {
    const out = fs.createWriteStream(zipFile);
    out.on('open', () => native.writeZip(entries, out, { compressionLevel: 0 }).then(() => out.end(res), rej));
  });
  const sfx = path.join(base, 'sfx.exe');
  fs.writeFileSync(sfx, Buffer.concat([fs.readFileSync(path.join(FIX, 'probe-x64.exe')), fs.readFileSync(zipFile), Buffer.from('cola')]));
  const zips = await native.findEmbeddedZips(sfx);
  assert.equal(zips.length, 1, 'only the outer archive');
  const dest = path.join(base, 'out');
  const r = await native.listPackage(sfx, dest);
  assert.equal(r.kind, 'embedded');
  assert.ok(r.files.some((f) => f.p === 'inner.zip'));
  assert.equal(fs.readFileSync(path.join(dest, 'datos ñ', 'más', 'canción á.txt'), 'utf8'), 'hola ñ');
  await assert.rejects(native.listPackage(path.join(FIX, 'probe-x64.exe')), /No se encontraron archivos/);
});

test('native: refuses invalid input with clear messages', async () => {
  const base = dir('errors');
  const app = makeApp(base);
  const items = [{ path: app, kind: 'dir', mode: 'contents' }];
  await assert.rejects(build(items, { output: path.join(base, 'a.exe'), main: 'NoExiste.exe' }), /no está entre los archivos/);
  await assert.rejects(build(items, { output: path.join(app, 'Probe.exe') }), /no puede ser uno de los archivos/);
  await assert.rejects(build([], { output: path.join(base, 'b.exe') }), /vacío/);
  await assert.rejects(build(items, { output: '' }), /dónde guardar/);
  // a file that disappears (antivirus quarantine) gives a clear error instead of hanging
  const { entries } = await files.collectEntries(items, []);
  const gone = path.join(base, 'gone.bin');
  fs.writeFileSync(gone, 'x');
  entries.push({ source: gone, archivePath: 'gone.bin', size: 1, isDir: false });
  fs.rmSync(gone);
  await assert.rejects(
    native.buildNative({ entries, main: 'Probe.exe', name: 'X', arch: 'x64', behavior: {}, output: path.join(base, 'gone.exe') }),
    /No se pudo leer .*gone\.bin.*antivirus/
  );
  assert.ok(!fs.existsSync(path.join(base, 'gone.exe.part')), 'no leftovers');
  // output name without .exe gets the extension
  const r = await build(items, { output: path.join(base, 'sin-extension') });
  assert.ok(r.output.endsWith('sin-extension.exe'));
});

test('native: an exe with a broken payload is detected', async () => {
  const base = dir('broken');
  const app = makeApp(base);
  const out = path.join(base, 'Roto.exe');
  await build([{ path: app, kind: 'dir', mode: 'contents' }], { output: out });
  const buf = fs.readFileSync(out);
  fs.writeFileSync(out, buf.subarray(0, buf.length - 100));
  assert.equal(await native.readPackage(out), null);
});

test('native: icon from PNG and from other exe', async () => {
  const ico = icons.extractIconFromExe(require('electron'));
  assert.ok(ico && icons.isIco(ico), 'electron.exe icon');
  const png = fs.readFileSync(path.join(ROOT, 'build', 'icon.png'));
  const made = icons.icoFromPngs([png]);
  assert.ok(icons.isIco(made));
  assert.equal(made.readUInt8(6), 0, '512px PNG is written as 256 (0)');
});

/* ---------------------------------------------------------------- .NET */

test('dotnet: writes an ExeMerger project (csproj, Program.cs, installer.zip, build.bat)', async () => {
  const base = dir('dnproj');
  const app = makeApp(base);
  const { entries } = await files.collectEntries([{ path: app, kind: 'dir', mode: 'contents' }]);
  const proj = path.join(base, 'proj');
  await dotnet.writeProject(proj, { entries, main: 'Probe.exe', name: 'Mi App', iconPath: ICON, admin: true, version: { company: 'A&B <x>' }, folder: 'Mis Archivos', runtime: 'win-arm64', selfContained: true, trimmed: true });
  for (const f of ['ExeMerger.csproj', 'Program.cs', 'installer.zip', 'build.bat', 'LEEME.txt', 'logo.ico', 'app.manifest']) assert.ok(fs.existsSync(path.join(proj, f)), f);
  const cs = fs.readFileSync(path.join(proj, 'Program.cs'), 'utf8');
  assert.ok(cs.includes('@"Probe.exe"') && cs.includes('@"Mis Archivos"') && cs.includes('Installer.installer.zip'));
  const csproj = fs.readFileSync(path.join(proj, 'ExeMerger.csproj'), 'utf8');
  assert.ok(csproj.includes('A&amp;B &lt;x&gt;'));
  assert.ok(csproj.includes('LogicalName="Installer.installer.zip"'));
  assert.ok(fs.readFileSync(path.join(proj, 'build.bat'), 'utf8').includes('-r win-arm64'));
  const listed = await native.listZip(path.join(proj, 'installer.zip'));
  assert.ok(listed.files.some((f) => f.p === 'Probe.exe'));
  const withAlso = dotnet.programCs({ main: 'a.exe', folder: 'F', also: [{ path: 'sub/x.bat', show: 'hidden' }] });
  assert.match(withAlso, /Process\.Start\(psi\);\s+StartExtra\(Path\.Combine\(extractPath, @"sub\\x\.bat"\), ProcessWindowStyle\.Hidden, "", @""\);/, 'main program first');
  assert.match(withAlso, /static void StartExtra/);
  assert.doesNotMatch(dotnet.programCs({ main: 'a.exe', folder: 'F' }), /StartExtra/);
  assert.match(dotnet.programCs({ main: 'a.exe', folder: 'F' }), /WorkingDirectory = Path\.GetDirectoryName\(exeFilePath\)/);
  const inh = dotnet.programCs({ main: 'a.exe', folder: 'F', workdir: 'inherit', also: [{ path: 'x.ps1' }] });
  assert.doesNotMatch(inh, /WorkingDirectory = Path\.GetDirectoryName\(exeFilePath\)/);
  assert.match(inh, /ProcessWindowStyle\.Normal, null, @""\)/);
  const orig = dotnet.programCs({ main: 'installer.exe', folder: 'InstallerFiles', original: true });
  assert.ok(orig.includes('Process.Start(exeFilePath);'));
});

test('dotnet: a script opened at the same time gets its arguments and working folder (needs DOTNET_TEST_DIR)', { skip: !process.env.DOTNET_TEST_DIR, timeout: 600000 }, async () => {
  const base = dir('dnscripted');
  const app = makeScriptedApp(base);
  const det = await dotnet.detect(process.env.DOTNET_TEST_DIR);
  const { entries } = await files.collectEntries([{ path: app, kind: 'dir', mode: 'contents' }]);
  const out = path.join(base, 'Lanzador NET.exe');
  await dotnet.buildDotnet({ entries, main: 'Programa.exe', name: 'Lanzador NET', output: out, dotnet: det, runtime: 'win-x64', selfContained: true, trimmed: true, folder: 'ems-test-dnscripted', also: LICENSE_ALSO });
  const mark = path.join(base, 'informe.txt');
  const probe = path.join(base, 'p.txt');
  run(out, [], { MARK_OUT: mark, PROBE_OUT: probe });
  await checkScripted(mark, probe, 'ems-test-dnscripted');
  await waitFor(() => { try { fs.rmSync(path.join(os.tmpdir(), 'ems-test-dnscripted'), { recursive: true, force: true }); return true; } catch { return false; } });
});

test('dotnet: full dotnet publish build runs (needs DOTNET_TEST_DIR)', { skip: !process.env.DOTNET_TEST_DIR, timeout: 600000 }, async () => {
  const base = dir('dnbuild');
  const app = makeApp(base);
  addMarkers(app);
  const det = await dotnet.detect(process.env.DOTNET_TEST_DIR);
  assert.ok(det.found);
  const { entries } = await files.collectEntries([{ path: app, kind: 'dir', mode: 'contents' }]);
  const out = path.join(base, 'DotNet App.exe');
  const folder = 'ems-test-dn-' + Date.now();
  const r = await dotnet.buildDotnet({ entries, main: 'Probe.exe', name: 'DotNet App', iconPath: ICON, version: { company: 'ACME', fileVersion: '4.2' }, output: out, dotnet: det, runtime: 'win-x64', selfContained: true, trimmed: true, folder, also: [{ path: 'scripts ñ/marca.bat', show: 'hidden' }, { path: 'marca.ps1', show: 'min' }] });
  assert.equal(r.output, out);
  const probe = path.join(base, 'p.txt');
  const mark = path.join(base, 'mark');
  run(out, ['a b', 'c'], { PROBE_OUT: probe, MARK_OUT: mark });
  assert.ok(await waitFor(() => fs.existsSync(probe) && fs.statSync(probe).size > 0, 20000));
  assert.ok(await waitFor(() => fs.existsSync(mark + '.bat') && fs.existsSync(mark + '.ps1'), 20000), 'extra files opened by the .NET launcher');
  assert.match(path.basename(readMark(mark + '.bat')[0]), /^scripts /);
  const p = readProbe(probe);
  assert.deepEqual(p.args, ['a b', 'c']);
  assert.equal(p.data, '1');
  assert.equal(path.basename(p.dir), folder);
  // files can be read back from the .NET-built exe too
  const listed = await native.listPackage(out, path.join(base, 'dn-extract'));
  assert.equal(listed.kind, 'embedded');
  assert.ok(fs.existsSync(path.join(base, 'dn-extract', 'datos ñ', 'más', 'canción á.txt')));
  await waitFor(() => { try { fs.rmSync(p.dir, { recursive: true, force: true }); return true; } catch { return false; } });
});
