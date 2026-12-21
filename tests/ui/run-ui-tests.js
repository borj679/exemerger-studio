'use strict';
// End-to-end tests of the interface: drives the real Electron app with Playwright.
// usage: node tests/ui/run-ui-tests.js [--exe path\to\packaged.exe] [--shots dir]
//        set DOTNET_TEST_DIR to also build through the .NET engine.

const { _electron: electron } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const FIX = path.join(__dirname, '..', 'fixtures');
const argv = process.argv.slice(2);
const exeArg = argv.includes('--exe') ? argv[argv.indexOf('--exe') + 1] : null;
const shots = argv.includes('--shots') ? argv[argv.indexOf('--shots') + 1] : null;

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ems-ui-'));
const UD = path.join(TMP, 'userdata');
const OUT = path.join(TMP, 'salida');
fs.mkdirSync(OUT, { recursive: true });

function makeApp(name, probe = 'probe-x64.exe') {
  const app = path.join(TMP, name);
  fs.mkdirSync(path.join(app, 'data'), { recursive: true });
  fs.copyFileSync(path.join(FIX, probe), path.join(app, name.replace(/\s/g, '') + '.exe'));
  fs.writeFileSync(path.join(app, 'data', 'config.json'), '{}');
  return app;
}
function readProbe(file) {
  const t = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const o = { args: [] };
  for (const l of t.split(/\r?\n/)) {
    const i = l.indexOf('=');
    if (i > 0) l.slice(0, i) === 'arg' ? o.args.push(l.slice(i + 1)) : (o[l.slice(0, i)] = l.slice(i + 1));
  }
  return o;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, what = 'condición') {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) { last = e; }
    await sleep(150);
  }
  throw new Error('Tiempo agotado esperando: ' + what + (last instanceof Error ? ' (' + last.message + ')' : ''));
}

let app, page;
const errors = [];
const results = [];

async function launch() {
  const opts = exeArg
    ? { executablePath: exeArg, args: [] }
    : { executablePath: require('electron'), args: [ROOT] };
  app = await electron.launch({ ...opts, env: { ...process.env, EXEMERGER_STUDIO_USERDATA: UD, EXEMERGER_STUDIO_MULTI: '1' }, timeout: 60000 });
  page = await app.firstWindow();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push('console: ' + m.text()));
  await page.waitForSelector('body.ready', { state: 'attached', timeout: 30000 });
}
async function stubOpen(paths) {
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: p });
  }, paths);
}
async function stubSave(file) {
  await app.evaluate(({ dialog }, f) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: f });
  }, file);
}
async function shot(name) {
  if (shots) await page.screenshot({ path: path.join(shots, name + '.png') });
}
async function step(name, fn) {
  const t = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t });
    console.log(`  ✔ ${name} (${Date.now() - t} ms)`);
  } catch (e) {
    results.push({ name, ok: false, error: e.message });
    console.log(`  ✖ ${name}\n      ${e.stack.split('\n').slice(0, 3).join('\n      ')}`);
    await shot('FAIL-' + name.replace(/[^\w]+/g, '_'));
  }
}
const text = (sel) => page.textContent(sel);
const count = (sel) => page.locator(sel).count();

(async () => {
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const appA = makeApp('Alpha App');
  const appB = makeApp('Beta');
  const appC = makeApp('Gamma');
  const loose = [path.join(TMP, 'suelto1.txt'), path.join(TMP, 'suelto2.dll'), path.join(TMP, 'herramienta.exe')];
  fs.writeFileSync(loose[0], 'uno');
  fs.writeFileSync(loose[1], 'dll');
  fs.copyFileSync(path.join(FIX, 'probe-x64.exe'), loose[2]);

  console.log('ExeMerger Studio: pruebas de interfaz' + (exeArg ? ` (${path.basename(exeArg)})` : ''));
  await launch();

  await step('arranca con la pantalla vacía y los botones de ventana', async () => {
    assert.equal(await text('#tbVersion'), 'v' + require(path.join(ROOT, 'package.json')).version, 'la versión se ve arriba');
    assert.ok(await page.isVisible('#dropEmpty'));
    for (const id of ['#btnMin', '#btnMax', '#btnClose']) assert.ok(await page.isVisible(id), id);
    assert.ok(await page.isDisabled('#buildBtn'));
    assert.match(await text('#outPath'), /MiPrograma\.exe/);
    const frameless = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      return { frame: w.isNormal() !== undefined, title: w.getTitle() };
    });
    assert.equal(frameless.title, 'ExeMerger Studio');
    await shot('01-vacio');
  });

  await step('minimizar, maximizar y restaurar la ventana', async () => {
    await page.click('#btnMax');
    await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized()), 5000, 'maximizada');
    // the button changes when the window tells the page it was maximized
    await until(async () => (await page.getAttribute('#btnMax', 'title')) === 'Restaurar', 5000, 'botón Restaurar');
    await page.click('#btnMax');
    await until(async () => !(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized())), 5000, 'restaurada');
    await until(async () => (await page.getAttribute('#btnMax', 'title')) === 'Maximizar', 5000, 'botón Maximizar');
    await page.click('#btnMin');
    await until(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()), 5000, 'minimizada');
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.restore(); w.focus(); });
    await until(async () => !(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized())), 5000, 'visible otra vez');
  });

  await step('añadir una carpeta elige solo el programa principal', async () => {
    await stubOpen([appA]);
    await page.click('#emptyAddFolder');
    await page.waitForSelector('.item');
    await until(async () => (await count('.main-opt[aria-checked="true"]')) === 1, 8000, 'programa principal');
    assert.match(await text('.main-opt[aria-checked="true"]'), /AlphaApp\.exe/);
    // bin/rg.exe is added by default
    assert.ok(await page.isChecked('#fRg'), 'ripgrep marcado por defecto');
    assert.match(await text('#capFiles'), /3 archivos/);
    assert.match(await text('#outPath'), /AlphaApp\.exe/);
    assert.ok(!(await page.isDisabled('#buildBtn')));
    assert.equal(await page.inputValue('.item select'), 'contents');
    await shot('02-carpeta');
  });

  await step('ripgrep: bin/rg.exe se añade por defecto y se puede quitar', async () => {
    await page.click('#toggleContents');
    await until(async () => /rg\.exe/.test(await text('.contents')), 5000, 'bin/rg.exe en el contenido');
    await page.click('#toggleContents');
    assert.equal(await count('.main-opt'), 1, 'rg.exe no se ofrece como programa principal');
    await page.uncheck('#fRg');
    await until(async () => /2 archivos/.test(await text('#capFiles')), 5000, 'sin rg.exe');
    await page.check('#fRg');
    await until(async () => /3 archivos/.test(await text('#capFiles')), 5000, 'con rg.exe');
  });

  await step('añadir varios archivos a la vez y quitar uno', async () => {
    await stubOpen(loose);
    await page.click('#addFiles');
    await until(async () => (await count('.item')) === 4, 5000, '4 elementos');
    await until(async () => /6 archivos/.test(await text('#capFiles')), 5000, '6 archivos');
    assert.equal(await count('.main-opt'), 2, 'dos programas para elegir');
    await page.click('.item:nth-child(2) .icon-btn');
    await until(async () => (await count('.item')) === 3, 5000, '3 elementos');
    await page.click('.item:nth-child(2) .icon-btn');
    await page.click('.item:nth-child(2) .icon-btn');
    await until(async () => (await count('.item')) === 1, 5000, '1 elemento');
    await until(async () => (await count('.main-opt')) === 1, 5000, 'un solo programa');
  });

  await step('ver el contenido del paquete', async () => {
    await page.click('#toggleContents');
    await page.waitForSelector('.contents li.main');
    assert.match(await text('.contents li.main'), /AlphaApp\.exe/);
    await page.click('#toggleContents');
    await page.waitForSelector('.item');
  });

  await step('presets de comportamiento y opciones detalladas', async () => {
    await page.click('[data-preset="classic"]');
    assert.equal(await page.inputValue('#fCwd'), 'inherit', 'el clásico trabaja desde donde se abre el .exe');
    await page.click('[data-preset="fast"]');
    assert.equal(await page.inputValue('#fCwd'), 'package');
    await page.click('[data-preset="classic"]');
    await page.click('#advBehavior summary');
    assert.equal(await page.inputValue('#fFolder'), 'InstallerFiles');
    assert.equal(await page.inputValue('#fMode'), 'clean');
    await page.click('[data-preset="clean"]');
    assert.ok(await page.isChecked('#fUnique'));
    assert.ok(await page.isChecked('#fWait'));
    assert.ok(await page.isChecked('#fCleanup'));
    await page.click('#fWait');
    assert.ok(!(await page.isChecked('#fCleanup')), 'sin esperar no se puede borrar');
    assert.equal(await page.getAttribute('[data-preset="clean"]', 'aria-checked'), 'false');
    await page.click('[data-preset="fast"]');
    assert.equal(await page.getAttribute('[data-preset="fast"]', 'aria-checked'), 'true');
    await page.check('#fWait');
    await page.check('#fPassArgs');
    await page.uncheck('#fProgress');
    await page.fill('#fArgs', '--fijo');
    await page.selectOption('#fDir', 'custom');
    await page.fill('#fFolder', path.join(TMP, 'extraccion'));
    assert.equal(await text('#fFolderLabel'), 'Ruta completa');
  });

  await step('icono, nombre y versión; versión inválida bloquea el botón', async () => {
    await page.fill('#fName', 'Programa Alfa');
    await page.fill('#fCompany', 'ACME');
    await page.fill('#fVer', '1.2.x');
    assert.ok(await page.isDisabled('#buildBtn'), 'versión inválida');
    await page.fill('#fVer', '1.2.3');
    assert.ok(!(await page.isDisabled('#buildBtn')));
    assert.match(await text('#outPath'), /Programa Alfa\.exe/);
    await stubOpen([path.join(ROOT, 'build', 'icon.png')]);
    await page.click('#iconTile');
    await until(() => page.getAttribute('#iconImg', 'src'), 8000, 'vista previa del icono');
    assert.match(await text('#iconFileLabel'), /icon\.png/);
    await page.fill('#fLevel', '9');
    await page.dispatchEvent('#fLevel', 'input');
    assert.equal(await text('#fLevelOut'), 'Máxima');
    await shot('03-configurado');
  });

  const out1 = path.join(OUT, 'Programa Alfa.exe');
  await step('crear el ejecutable y probarlo', async () => {
    await stubSave(out1);
    await page.click('#outPath');
    await until(async () => (await text('#outPath')).includes(out1), 5000, 'ruta de salida');
    await page.click('#buildBtn');
    await page.waitForSelector('#sheetDone:not([hidden])', { timeout: 60000 });
    assert.match(await text('#doneTitle'), /Programa Alfa\.exe está listo/);
    await shot('04-creado');
    assert.ok(fs.existsSync(out1));
    const probe = path.join(TMP, 'p1.txt');
    const r = spawnSync(out1, ['desde', 'la prueba', '--exit', '6'], { env: { ...process.env, PROBE_OUT: probe }, timeout: 30000 });
    assert.equal(r.status, 6);
    const p = readProbe(probe);
    assert.deepEqual(p.args, ['--fijo', 'desde', 'la prueba', '--exit', '6']);
    assert.equal(p.cwd.toLowerCase(), path.join(TMP, 'extraccion').toLowerCase());
    const rg = spawnSync(path.join(TMP, 'extraccion', 'bin', 'rg.exe'), ['--version'], { encoding: 'utf8' });
    assert.match(rg.stdout, /^ripgrep /, 'bin/rg.exe va dentro y funciona');
    const ps = spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Item -LiteralPath '${out1}').VersionInfo.CompanyName + '|' + (Get-Item -LiteralPath '${out1}').VersionInfo.FileVersion`], { encoding: 'utf8' });
    assert.equal(ps.stdout.trim(), 'ACME|1.2.3.0');
    await page.click('#doneClose');
    assert.ok(await page.isHidden('#sheet'));
  });

  await step('crear de nuevo sobrescribe el ejecutable anterior', async () => {
    const before = fs.statSync(out1).mtimeMs;
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('#sheetDone:not([hidden])', { timeout: 60000 });
    assert.ok(fs.statSync(out1).mtimeMs > before);
    await page.click('#doneClose');
  });

  await step('errores claros: la salida no puede ser un archivo del paquete', async () => {
    await stubSave(path.join(appA, 'AlphaApp.exe'));
    await page.click('#outPath');
    await page.click('#buildBtn');
    await page.waitForSelector('#sheetError:not([hidden])', { timeout: 30000 });
    assert.match(await text('#errText'), /no puede ser uno de los archivos/);
    await page.click('#errClose');
    await stubSave(out1);
    await page.click('#outPath');
  });

  await step('abrir otros archivos a la vez que el programa principal', async () => {
    const extra = path.join(TMP, 'extras');
    fs.mkdirSync(extra, { recursive: true });
    const bat = path.join(extra, 'avisar.bat');
    const notes = path.join(extra, 'notas.txt');
    fs.writeFileSync(bat, '@echo off\r\n>"%MARK_OUT%" echo %CD%\r\n');
    fs.writeFileSync(notes, 'hola');
    await page.click('.rail-btn[data-view="create"]');
    await stubOpen([bat, notes]);
    await page.click('#addFiles');
    await until(async () => (await count('.main-opt')) === 2, 8000, 'el .bat aparece como programa');
    assert.match(await text('.main-opt[aria-checked="true"]'), /AlphaApp\.exe/, 'el principal no cambia');
    // pick the script
    await page.click('#alsoAdd');
    await page.waitForSelector('#alsoPicker:not([hidden])');
    assert.equal(await count('.also-opt'), 1, 'solo el script sin buscar');
    assert.match(await text('#alsoOptions'), /Escribe para buscar/);
    await page.click('.also-opt:has-text("avisar.bat")');
    await page.waitForSelector('.also-row');
    assert.ok(await page.isHidden('#alsoPicker'));
    // any file can be found by searching, and removed again
    await page.click('#alsoAdd');
    await page.fill('#alsoSearch', 'notas');
    await page.keyboard.press('Enter');
    await until(async () => (await count('.also-row')) === 2, 5000, 'dos archivos a la vez');
    await shot('05b-a-la-vez');
    await page.click('.also-row:has-text("notas.txt") .icon-btn[aria-label^="Quitar"]');
    await until(async () => (await count('.also-row')) === 1, 5000, 'quitado');
    await page.selectOption('.also-row select', 'hidden');
    // choosing it as the main program takes it out of the list; then back
    await page.click('.main-opt:has-text("avisar.bat")');
    await until(async () => (await count('.also-row')) === 0, 5000, 'ya no se abre a la vez');
    await page.click('.main-opt:has-text("AlphaApp.exe")');
    await page.click('#alsoAdd');
    await page.click('.also-opt:has-text("avisar.bat")');
    await page.selectOption('.also-row select', 'hidden');
    await page.click('#toggleContents');
    await page.waitForSelector('.contents li.also');
    assert.match(await text('.contents li.also'), /avisar\.bat/);
    await page.click('#toggleContents');
    // build and run: both start
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('#sheetDone:not([hidden])', { timeout: 60000 });
    await page.click('#doneClose');
    const mark = path.join(TMP, 'marca.txt');
    const probe = path.join(TMP, 'p-also.txt');
    const r = spawnSync(out1, ['--exit', '2'], { env: { ...process.env, PROBE_OUT: probe, MARK_OUT: mark }, timeout: 30000 });
    assert.equal(r.status, 2);
    assert.ok(fs.existsSync(probe), 'programa principal abierto');
    await until(() => fs.existsSync(mark), 10000, 'el script se abrió a la vez');
    assert.equal(fs.readFileSync(mark, 'utf8').trim().toLowerCase(), path.join(TMP, 'extraccion').toLowerCase());
  });

  const proj = path.join(TMP, 'proyecto alfa.exmproj');
  await step('guardar, empezar de nuevo y abrir el proyecto', async () => {
    await stubSave(proj);
    await page.keyboard.press('Control+s');
    await until(() => fs.existsSync(proj), 5000, 'proyecto guardado');
    assert.match(await text('#tbProject'), /proyecto alfa\.exmproj/);
    assert.equal(await count('#tbProject .dirty'), 0);
    await page.keyboard.press('Control+n');
    await page.waitForSelector('#dropEmpty', { state: 'visible' });
    await stubOpen([proj]);
    await page.keyboard.press('Control+o');
    await page.waitForSelector('.item');
    assert.equal(await page.inputValue('#fName'), 'Programa Alfa');
    assert.equal(await page.inputValue('#fCompany'), 'ACME');
    assert.ok(await page.isChecked('#fWait'));
    assert.match(await text('#outPath'), /Programa Alfa\.exe/);
    await page.waitForSelector('.also-row');
    assert.match(await text('.also-row'), /avisar\.bat/);
    assert.equal(await page.inputValue('.also-row select'), 'hidden');
  });

  await step('modo oscuro', async () => {
    await page.click('.rail-btn[data-view="settings"]');
    await page.click('#themeSeg [data-theme="dark"]');
    assert.equal(await page.getAttribute('html', 'data-theme'), 'dark');
    await page.click('.rail-btn[data-view="create"]');
    await shot('05-oscuro');
    await page.click('.rail-btn[data-view="settings"]');
    await page.click('#themeSeg [data-theme="light"]');
    assert.equal(await page.getAttribute('html', 'data-theme'), 'light');
  });

  await step('historial: muestra lo creado y vuelve a crearlo', async () => {
    await page.click('.rail-btn[data-view="history"]');
    await page.waitForSelector('.h-item');
    assert.ok((await count('.h-item')) >= 1);
    assert.equal(await count('.h-item'), 1, 'rebuilding the same exe does not duplicate the entry');
    assert.match(await text('.h-item'), /Programa Alfa/);
    await shot('06-historial');
    fs.rmSync(out1);
    await page.click('.h-item .btn:has-text("Volver a crear")');
    await page.waitForSelector('#sheetDone:not([hidden])', { timeout: 60000 });
    assert.ok(fs.existsSync(out1));
    await page.click('#doneClose');
  });

  await step('inspeccionar un ejecutable creado y editarlo', async () => {
    await page.click('.rail-btn[data-view="inspect"]');
    await stubOpen([out1]);
    await page.click('#inspectPick');
    await page.waitForSelector('.inspect-result dl');
    const t = await text('.inspect-result');
    assert.match(t, /AlphaApp\.exe/);
    assert.match(t, /Programa Alfa/);
    assert.match(t, /Se abre también\s*avisar\.bat \(oculto\)/);
    await shot('07-inspeccion');
    const dest = path.join(TMP, 'extraido');
    fs.mkdirSync(dest);
    await stubOpen([dest]);
    await app.evaluate(({ shell }) => { shell.openPath = async () => ''; });
    await page.click('.inspect-head .btn:has-text("Extraer")');
    await until(() => fs.existsSync(path.join(dest, 'AlphaApp.exe')), 8000, 'archivos extraídos');
    await page.click('.inspect-head .btn:has-text("Editar en Crear")');
    await page.waitForSelector('#view-create.active .item');
    await until(async () => /AlphaApp\.exe/.test(await text('.main-opt[aria-checked="true"]')), 8000, 'principal importado');
    assert.equal(await page.inputValue('#fName'), 'Programa Alfa');
    assert.match(await text('.item-path'), /importados/);
    await until(async () => /avisar\.bat/.test(await text('#alsoList')), 5000, 'archivos a la vez importados');
  });

  await step('extraer los archivos de un .exe desde el menú y desde el historial', async () => {
    const dest = path.join(TMP, 'extraido-menu');
    fs.mkdirSync(dest);
    await page.click('.rail-btn[data-view="create"]');
    await page.click('#projectMenuBtn');
    await stubOpen([out1]);
    await app.evaluate(({ dialog }, d) => {
      let n = 0;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [n++ === 0 ? d.exe : d.dest] });
    }, { exe: out1, dest });
    await page.click('#projectMenu [data-act="extract"]');
    await until(() => fs.existsSync(path.join(dest, 'AlphaApp.exe')) && fs.existsSync(path.join(dest, 'data', 'config.json')), 10000, 'extraído desde el menú');
    const dest2 = path.join(TMP, 'extraido-historial');
    fs.mkdirSync(dest2);
    await page.click('.rail-btn[data-view="history"]');
    await page.waitForSelector('.h-item');
    await stubOpen([dest2]);
    await page.click('.h-item .btn[title="Extraer sus archivos…"]');
    await until(() => fs.existsSync(path.join(dest2, 'AlphaApp.exe')), 10000, 'extraído desde el historial');
  });

  await step('importar un installer.zip de ExeMerger', async () => {
    // build a zip like ExeMerger's (installer.exe inside)
    const zdir = path.join(TMP, 'zipsrc');
    fs.mkdirSync(zdir);
    fs.copyFileSync(path.join(FIX, 'probe-x64.exe'), path.join(zdir, 'installer.exe'));
    const zip = path.join(TMP, 'installer.zip');
    execSync(`powershell -NoProfile -Command "Compress-Archive -Path '${zdir}\\*' -DestinationPath '${zip}'"`);
    await page.click('.rail-btn[data-view="create"]');
    await page.click('#projectMenuBtn');
    await stubOpen([zip]);
    await page.click('#projectMenu [data-act="import"]');
    await until(async () => /installer\.exe/.test((await text('#mainPick')) || ''), 10000, 'installer.exe');
  });

  await step('lote: varias carpetas, un ejecutable por carpeta', async () => {
    await page.click('.rail-btn[data-view="batch"]');
    const bout = path.join(OUT, 'lote');
    fs.mkdirSync(bout);
    await stubOpen([bout]);
    await page.click('#batchOut');
    await until(async () => (await text('#batchOut')).includes('lote'), 5000, 'carpeta de salida');
    await stubOpen([appB, appC]);
    await page.click('#batchAddFolders');
    await until(async () => (await count('#batchBody select')) === 2, 8000, 'dos carpetas analizadas');
    await stubOpen([proj]);
    await page.click('#batchAddProjects');
    await until(async () => (await count('#batchBody tr')) === 3, 5000, 'proyecto añadido');
    await shot('08-lote');
    await page.click('#batchRun');
    await until(async () => (await count('#batchBody .state.done')) === 3, 180000, 'tres creados');
    for (const n of ['Beta.exe', 'Gamma.exe', 'Programa Alfa.exe']) assert.ok(fs.existsSync(path.join(bout, n)), n);
    const probe = path.join(TMP, 'pb.txt');
    // batch uses the Create tab behaviour (wait, pass arguments)
    const r = spawnSync(path.join(bout, 'Beta.exe'), ['--exit', '2'], { env: { ...process.env, PROBE_OUT: probe }, timeout: 30000 });
    assert.equal(r.status, 2);
    assert.equal(readProbe(probe).data, '1');
    await shot('09-lote-hecho');
  });

  await step('motor .NET: estado del SDK y comando', async () => {
    if (process.env.DOTNET_TEST_DIR) {
      const link = path.join(UD, 'dotnet');
      if (!fs.existsSync(link)) execSync(`cmd /c mklink /J "${link}" "${process.env.DOTNET_TEST_DIR}"`);
    }
    await page.click('.rail-btn[data-view="dotnet"]');
    await until(async () => !/Buscando/.test(await text('#sdkCard')), 20000, 'detección del SDK');
    assert.match(await text('#dnCmd'), /dotnet publish -r win-/);
    await page.uncheck('#dnSelf');
    assert.ok(await page.isDisabled('#dnTrim'));
    assert.match(await text('#dnCmd'), /--self-contained false/);
    await page.check('#dnSelf');
    await shot('10-dotnet');
  });

  await step('motor .NET: exportar el proyecto ExeMerger', async () => {
    await page.click('.rail-btn[data-view="create"]');
    await stubOpen([proj]);
    await page.keyboard.press('Control+o');
    await page.waitForSelector('.item');
    await page.click('.rail-btn[data-view="dotnet"]');
    const exp = path.join(TMP, 'export');
    fs.mkdirSync(exp);
    await stubOpen([exp]);
    await page.click('#dnExport');
    const dir = path.join(exp, 'Programa Alfa-ExeMerger');
    await until(() => fs.existsSync(path.join(dir, 'build.bat')), 10000, 'proyecto exportado');
    for (const f of ['ExeMerger.csproj', 'Program.cs', 'installer.zip', 'LEEME.txt']) assert.ok(fs.existsSync(path.join(dir, f)), f);
  });

  if (process.env.DOTNET_TEST_DIR) {
    await step('motor .NET: crear con dotnet publish desde la interfaz', async () => {
      await page.click('#dnUse');
      await page.waitForSelector('#view-create.active');
      assert.equal(await page.getAttribute('#engineSeg [data-engine="dotnet"]', 'aria-checked'), 'true');
      assert.ok(await page.isVisible('#dotnetBehaviorNote'));
      const out = path.join(OUT, 'Alfa NET.exe');
      await stubSave(out);
      await page.click('#outPath');
      await page.click('#buildBtn');
      await page.waitForSelector('#sheetLog:not([hidden])', { timeout: 120000 });
      await shot('11-dotnet-compilando');
      await page.waitForSelector('#sheetDone:not([hidden]), #sheetError:not([hidden])', { timeout: 300000 });
      if (await page.isVisible('#sheetError')) throw new Error(await text('#errText'));
      assert.ok(fs.existsSync(out));
      const probe = path.join(TMP, 'pn.txt');
      spawnSync(out, ['x y'], { env: { ...process.env, PROBE_OUT: probe }, timeout: 30000 });
      await until(() => fs.existsSync(probe) && fs.statSync(probe).size > 0, 20000, 'programa lanzado por .NET');
      assert.deepEqual(readProbe(probe).args, ['x y']);
      await page.click('#doneClose');
      // the files of an exe built with the original ExeMerger method can be extracted too
      await page.click('.rail-btn[data-view="inspect"]');
      await stubOpen([out]);
      await page.click('#inspectPick');
      await page.waitForSelector('.inspect-result dl');
      assert.match(await text('.inspect-result'), /Archivos incrustados/);
      assert.match(await text('.inspect-result .contents'), /AlphaApp\.exe/);
      await shot('11b-extraer-net');
      const dx = path.join(TMP, 'extraido-net');
      fs.mkdirSync(dx);
      await stubOpen([dx]);
      await page.click('.inspect-head .btn:has-text("Extraer")');
      await until(() => fs.existsSync(path.join(dx, 'AlphaApp.exe')), 10000, 'extraído del exe .NET');
      await page.click('.rail-btn[data-view="create"]');
      await page.click('#engineSeg [data-engine="native"]');
    });
  }

  await step('un script .ps1 con argumentos y carpeta de trabajo hace su trabajo', async () => {
    // same layout as a real launcher: program, license.ps1 (needs -RgPath and to run in core), core\run.ps1, bin\rg.exe
    const pk = path.join(TMP, 'paquete script');
    fs.mkdirSync(path.join(pk, 'core'), { recursive: true });
    fs.mkdirSync(path.join(pk, 'bin'), { recursive: true });
    fs.copyFileSync(path.join(FIX, 'probe-x64.exe'), path.join(pk, 'Programa.exe'));
    fs.copyFileSync(path.join(FIX, 'probe-x64.exe'), path.join(pk, 'bin', 'rg.exe'));
    fs.writeFileSync(path.join(pk, 'license.ps1'), '\uFEFF' + [
      'param([string]$RgPath)',
      'function W($t) { Add-Content -LiteralPath $env:MARK_OUT -Value $t -Encoding UTF8 }',
      'W ("cwd=" + (Get-Location).Path)',
      'if (-not $RgPath -or -not (Test-Path -LiteralPath $RgPath)) { W "ERROR rg"; exit 1 }',
      '$env:PROBE_OUT = $env:MARK_OUT + ".rg"',
      '& $RgPath --buscar',
      'if (-not (Test-Path ".\\run.ps1")) { W "ERROR carpeta"; exit 1 }',
      '& ".\\run.ps1"',
      'W "FIN OK"',
    ].join('\r\n'));
    fs.writeFileSync(path.join(pk, 'core', 'run.ps1'), '\uFEFFAdd-Content -LiteralPath $env:MARK_OUT -Value "core ok"\r\n');
    await page.click('.rail-btn[data-view="create"]');
    await page.keyboard.press('Control+n');
    await page.keyboard.press('Control+n');
    await stubOpen([pk]);
    await page.click('#emptyAddFolder');
    await until(async () => /Programa\.exe/.test(await text('.main-opt[aria-checked="true"]')), 8000, 'principal');
    await page.click('#alsoAdd');
    await page.click('.also-opt:has-text("license.ps1")');
    await page.click('.also-row .ar-more');
    await page.fill('.ar-args', '-RgPath "%EXEMERGER_DIR%\\bin\\rg.exe"');
    await page.selectOption('.ar-workdir', 'core');
    await shot('05c-ps1-argumentos');
    await page.click('.also-row .ar-more');
    assert.match(await text('.also-row .ar-summary'), /en core.*-RgPath/);
    const out = path.join(OUT, 'Con script.exe');
    await stubSave(out);
    await page.click('#outPath');
    await page.click('#buildBtn');
    await page.waitForSelector('#sheetDone:not([hidden])', { timeout: 60000 });
    await page.click('#doneClose');
    const mark = path.join(TMP, 'informe-ui.txt');
    spawnSync(out, [], { env: { ...process.env, MARK_OUT: mark, PROBE_OUT: path.join(TMP, 'p-ui.txt') }, timeout: 30000 });
    await until(() => fs.existsSync(mark) && /FIN OK|ERROR/.test(fs.readFileSync(mark, 'utf8')), 30000, 'informe del script');
    const rep = fs.readFileSync(mark, 'utf8');
    assert.doesNotMatch(rep, /ERROR/, rep);
    assert.match(rep, /cwd=.*\\core\s/);
    assert.match(rep, /core ok/);
    assert.ok(fs.existsSync(mark + '.rg'), 'rg.exe ejecutado');
    // the settings survive in the .exe: inspect shows them
    await page.click('.rail-btn[data-view="inspect"]');
    await stubOpen([out]);
    await page.click('#inspectPick');
    await page.waitForSelector('.inspect-result dl');
    assert.match(await text('.inspect-result'), /license\.ps1 en core -RgPath/);
  });

  await step('cancelar una creación grande', async () => {
    const big = path.join(TMP, 'grande');
    fs.mkdirSync(big);
    fs.copyFileSync(path.join(FIX, 'probe-x64.exe'), path.join(big, 'Grande.exe'));
    const crypto = require('crypto');
    for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(big, `datos${i}.bin`), crypto.randomBytes(40 * 1024 * 1024));
    await page.click('.rail-btn[data-view="create"]');
    await page.keyboard.press('Control+n');
    await page.keyboard.press('Control+n');
    await stubOpen([big]);
    await page.click('#emptyAddFolder');
    await until(async () => /Grande\.exe/.test(await text('#mainPick')), 8000, 'principal');
    await page.click('#buildBtn');
    await page.waitForSelector('#sheetRun:not([hidden])');
    await until(async () => /de/.test(await text('#sheetBytes')), 20000, 'progreso');
    await shot('12-progreso');
    await page.click('#sheetCancel');
    await page.waitForSelector('#sheet', { state: 'hidden', timeout: 20000 });
    const out = await text('#outPath');
    assert.ok(!fs.existsSync(out.replace('\u200e', '') + '.part'), 'sin restos');
  });

  await step('el borrador se conserva al cerrar y volver a abrir', async () => {
    await page.click('#btnClose');
    await until(async () => { try { return app.windows().length === 0 || page.isClosed(); } catch { return true; } }, 10000, 'cierre');
    await app.close().catch(() => {});
    await launch();
    await page.waitForSelector('.item');
    assert.match(await text('.item-name'), /grande/);
  });

  await app.close().catch(() => {});

  await step('sin errores de JavaScript en la interfaz', async () => {
    assert.deepEqual(errors, []);
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} pruebas de interfaz superadas`);
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch {}
  process.exit(failed.length ? 1 : 0);
})().catch(async (e) => {
  console.error(e);
  if (app) await app.close().catch(() => {});
  process.exit(1);
});
