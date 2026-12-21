'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage, nativeTheme } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const files = require('./engine/files');
const native = require('./engine/native');
const dotnet = require('./engine/dotnet');
const icons = require('./engine/icons');

if (process.env.EXEMERGER_STUDIO_USERDATA) app.setPath('userData', process.env.EXEMERGER_STUDIO_USERDATA);

// The launchers and rcedit ship twice: inside app.asar (locked while the app runs) and as loose files.
const RES_IN_ASAR = path.join(__dirname, '..', '..', 'resources');
const RES_DIR = app.isPackaged ? path.join(process.resourcesPath, 'resources') : RES_IN_ASAR;
native.setResourcesDir(RES_DIR);

/**
 * The portable .exe unpacks the app into a fixed temp folder, and opening it a
 * second time wipes that folder while the first window is still open. So the
 * tools are copied to the app's own data folder and used from there.
 */
function prepareTools() {
  if (!app.isPackaged) return;
  const dest = path.join(app.getPath('userData'), 'herramientas', app.getVersion());
  const wanted = [...native.ARCHES.map((a) => path.join('stubs', `stub-${a}.exe`)), path.join('bin', 'rcedit.exe'), path.join('ripgrep', 'rg.exe')];
  let ok = true;
  for (const rel of wanted) {
    const out = path.join(dest, rel);
    let done = false;
    for (const src of [RES_IN_ASAR, RES_DIR]) {
      try {
        const buf = fs.readFileSync(path.join(src, rel));
        if (!fs.existsSync(out) || fs.statSync(out).size !== buf.length) {
          fs.mkdirSync(path.dirname(out), { recursive: true });
          fs.writeFileSync(out + '.tmp', buf);
          fs.renameSync(out + '.tmp', out);
        }
        done = true;
        break;
      } catch {}
    }
    if (!done && !fs.existsSync(out)) ok = false;
  }
  native.setResourcesDir(ok ? dest : RES_DIR);
  // tools of older versions
  try {
    for (const d of fs.readdirSync(path.dirname(dest))) {
      if (d !== app.getVersion()) fs.rmSync(path.join(path.dirname(dest), d), { recursive: true, force: true });
    }
  } catch {}
}

let win = null;
let currentBuild = null;

/* ----------------------------------------------------------------- store */

const storeFile = () => path.join(app.getPath('userData'), 'store.json');
let store = { settings: {}, history: [], recent: [] };
function loadStore() {
  try {
    store = { settings: {}, history: [], recent: [], ...JSON.parse(fs.readFileSync(storeFile(), 'utf8')) };
  } catch {}
}
let saveTimer = null;
function saveStore() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
      fs.writeFileSync(storeFile(), JSON.stringify(store, null, 2));
    } catch {}
  }, 150);
}
function flushStore() {
  clearTimeout(saveTimer);
  try {
    fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
    fs.writeFileSync(storeFile(), JSON.stringify(store, null, 2));
  } catch {}
}
const workDir = (...p) => path.join(app.getPath('userData'), ...p);
const dotnetDir = () => workDir('dotnet');

/* ---------------------------------------------------------------- window */

function createWindow() {
  const dark = store.settings.theme === 'dark' || (store.settings.theme !== 'light' && nativeTheme.shouldUseDarkColors);
  win = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 1000,
    minHeight: 660,
    frame: false,
    show: false,
    backgroundColor: dark ? '#161922' : '#eef1f6',
    icon: path.join(__dirname, 'icon.ico'),
    title: 'ExeMerger Studio',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('maximize', () => send('win:state', { maximized: true }));
  win.on('unmaximize', () => send('win:state', { maximized: false }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

const gotLock = process.env.EXEMERGER_STUDIO_MULTI ? true : app.requestSingleInstanceLock();
if (!gotLock) app.quit();
app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(() => {
  prepareTools();
  loadStore();
  createWindow();
});
app.on('window-all-closed', () => {
  flushStore();
  app.quit();
});

/* -------------------------------------------------------------- helpers */

function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err), cancelled: !!(err && err.cancelled) };
    }
  });
}

function itemKind(p) {
  try {
    return fs.statSync(p).isDirectory() ? 'dir' : 'file';
  } catch {
    return null;
  }
}

function icoPreview(buf, fallbackPath) {
  try {
    const best = icons.largestIcoImage(buf);
    if (best && best.data.readUInt32BE(0) === 0x89504e47) {
      return 'data:image/png;base64,' + Buffer.from(best.data).toString('base64');
    }
    if (best && best.data.readUInt32LE(0) === 40) {
      // BITMAPINFOHEADER: decode 32-bit images (the common case)
      const d = best.data;
      const w = d.readInt32LE(4);
      const h = d.readInt32LE(8) / 2;
      const bpp = d.readUInt16LE(14);
      if (bpp === 32 && w > 0 && h > 0) {
        const px = Buffer.alloc(w * h * 4);
        for (let y = 0; y < h; y++) {
          const src = 40 + (h - 1 - y) * w * 4;
          d.copy(px, y * w * 4, src, src + w * 4);
        }
        return nativeImage.createFromBitmap(px, { width: w, height: h }).toDataURL();
      }
    }
  } catch {}
  return fallbackPath ? null : null;
}

/** Turns the icon choice into an .ico file path (or '' for the default icon). */
async function resolveIcon(project, entries) {
  const icon = project.icon || {};
  let buf = null;
  let label = '';
  if (icon.source === 'main') {
    const main = entries.find((e) => !e.isDir && e.archivePath.toLowerCase() === String(project.main || '').toLowerCase());
    if (main && /\.exe$/i.test(main.source)) {
      buf = icons.extractIconFromExe(main.source);
      label = main.source;
    }
  } else if (icon.source === 'file' && icon.path) {
    buf = await iconFromFile(icon.path);
    label = icon.path;
  }
  if (!buf) return { path: '', preview: null };
  const out = path.join(os.tmpdir(), `exemerger-icon-${crypto.randomBytes(6).toString('hex')}.ico`);
  await fs.promises.writeFile(out, buf);
  return { path: out, preview: icoPreview(buf, label), temp: true };
}

async function iconFromFile(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.ico') {
    const buf = await fs.promises.readFile(file);
    if (!icons.isIco(buf)) throw new Error('El archivo .ico no es válido.');
    return buf;
  }
  if (ext === '.exe' || ext === '.dll') {
    const buf = icons.extractIconFromExe(file);
    if (!buf) throw new Error('Ese archivo no contiene ningún icono.');
    return buf;
  }
  const img = nativeImage.createFromPath(file);
  if (img.isEmpty()) throw new Error('No se pudo leer la imagen. Usa PNG, JPG, ICO o un .exe.');
  const { width, height } = img.getSize();
  const side = Math.max(width, height);
  const pngs = [16, 24, 32, 48, 64, 128, 256].map((s) => {
    // keep the aspect ratio, centered on a transparent square
    const scale = s / side;
    const r = img.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'best' });
    if (width === height) return r.toPNG();
    const bmp = r.toBitmap();
    const rs = r.getSize();
    const canvas = Buffer.alloc(s * s * 4);
    const ox = Math.floor((s - rs.width) / 2);
    const oy = Math.floor((s - rs.height) / 2);
    for (let y = 0; y < rs.height; y++) bmp.copy(canvas, ((y + oy) * s + ox) * 4, y * rs.width * 4, (y + 1) * rs.width * 4);
    return nativeImage.createFromBitmap(canvas, { width: s, height: s }).toPNG();
  });
  return icons.icoFromPngs(pngs);
}

function sanitizeFolder(name) {
  return String(name || 'App').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').trim().replace(/[. ]+$/, '') || 'App';
}

/** Turns a project into the engine options and builds it. */
async function buildProject(project, { onProgress, onLog, signal }) {
  onProgress({ phase: 'scan', done: 0, total: 1 });
  prepareTools();
  const { entries, warnings, missing } = await files.collectEntries(native.packageItems(project.items, project), project.excludes);
  if (missing.length) throw new Error('Estos elementos ya no existen:\n' + missing.join('\n'));
  if (signal.aborted) throw new native.CancelledError();
  const icon = await resolveIcon(project, entries);
  try {
    const name = (project.name || '').trim() || path.basename(project.output || 'App', '.exe');
    const b = { ...(project.behavior || {}) };
    if (b.dir !== 'custom' && !b.folder) b.folder = sanitizeFolder(name);
    const common = {
      entries,
      main: project.main,
      also: project.also || [],
      name,
      admin: !!project.admin,
      iconPath: icon.path,
      version: project.version || {},
      compressionLevel: project.compressionLevel ?? 6,
      output: project.output,
    };
    let result;
    if (project.engine === 'dotnet') {
      const det = await dotnet.detect(dotnetDir());
      const d = project.dotnet || {};
      result = await dotnet.buildDotnet(
        { ...common, workdir: b.workdir, dotnet: det, runtime: d.runtime, selfContained: d.selfContained !== false, trimmed: d.trimmed !== false, compress: !!d.compress, original: !!d.original, folder: sanitizeFolder(b.folder || 'InstallerFiles') },
        { onProgress, onLog, signal }
      );
    } else {
      result = await native.buildNative({ ...common, arch: project.arch, behavior: b }, { onProgress, signal });
      result.engine = 'native';
    }
    result.warnings = warnings;
    return result;
  } finally {
    if (icon.temp) fs.promises.rm(icon.path, { force: true }).catch(() => {});
  }
}

function addHistory(project, result) {
  const entry = {
    id: crypto.randomBytes(6).toString('hex'),
    date: new Date().toISOString(),
    name: project.name || path.basename(result.output, '.exe'),
    output: result.output,
    size: result.size,
    files: result.files,
    seconds: result.seconds,
    engine: result.engine,
    arch: result.arch,
    project,
  };
  const same = (h) => h.output.toLowerCase() === entry.output.toLowerCase();
  store.history = [entry, ...(store.history || []).filter((h) => !same(h))].slice(0, 100);
  saveStore();
  return entry;
}

/* ------------------------------------------------------------------- ipc */

ipcMain.on('win:minimize', () => win && win.minimize());
ipcMain.on('win:toggle-maximize', () => win && (win.isMaximized() ? win.unmaximize() : win.maximize()));
ipcMain.on('win:close', () => win && win.close());

handle('app:info', async () => ({
  version: app.getVersion(),
  platformArch: process.arch,
  osArch: os.arch(),
  dark: nativeTheme.shouldUseDarkColors,
  settings: store.settings,
  defaultOutputDir: store.settings.outputDir || path.join(app.getPath('desktop')),
  stubs: native.ARCHES.filter((a) => fs.existsSync(native.stubPath(a))),
}));

handle('settings:set', async (patch) => {
  store.settings = { ...store.settings, ...patch };
  saveStore();
  return store.settings;
});

handle('dialog:open', async (opts = {}) => {
  const props = [];
  if (opts.folders) props.push('openDirectory');
  else props.push('openFile');
  if (opts.multi) props.push('multiSelections');
  const r = await dialog.showOpenDialog(win, {
    title: opts.title,
    properties: props,
    filters: opts.filters,
    defaultPath: opts.defaultPath,
  });
  return r.canceled ? [] : r.filePaths;
});

handle('dialog:save', async (opts = {}) => {
  const r = await dialog.showSaveDialog(win, {
    title: opts.title,
    defaultPath: opts.defaultPath,
    filters: opts.filters || [{ name: 'Programa', extensions: ['exe'] }],
  });
  return r.canceled ? '' : r.filePath;
});

handle('fs:kinds', async (paths) => paths.map((p) => ({ path: p, kind: itemKind(p) })));

handle('project:scan', async (items, excludes, opts) => {
  const { entries, warnings, missing } = await files.collectEntries(native.packageItems(items, opts), excludes);
  const summary = files.summarize(entries);
  return { ...summary, warnings, missing, guess: files.guessMain(summary.launchables, '') };
});

handle('icon:preview', async (project) => {
  const { entries } = await files.collectEntries(
    project.icon && project.icon.source === 'main'
      ? project.items
      : [],
    project.excludes
  );
  const r = await resolveIcon(project, entries);
  if (r.temp) fs.promises.rm(r.path, { force: true }).catch(() => {});
  return r.preview;
});

handle('pe:info', async (file) => icons.peInfo(file));

handle('build:start', async (project) => {
  if (currentBuild) throw new Error('Ya se está creando un ejecutable.');
  const controller = new AbortController();
  currentBuild = controller;
  try {
    const result = await buildProject(project, {
      signal: controller.signal,
      onProgress: (p) => send('build:progress', p),
      onLog: (l) => send('build:log', l),
    });
    result.history = addHistory(project, result);
    return result;
  } finally {
    currentBuild = null;
  }
});

handle('build:cancel', async () => {
  if (currentBuild) currentBuild.abort();
  return true;
});

handle('batch:start', async (jobs) => {
  if (currentBuild) throw new Error('Ya se está creando un ejecutable.');
  const controller = new AbortController();
  currentBuild = controller;
  const results = [];
  try {
    for (let i = 0; i < jobs.length; i++) {
      if (controller.signal.aborted) break;
      const job = jobs[i];
      send('batch:job', { index: i, state: 'running' });
      try {
        const project = job.project;
        if (!project.main) {
          const { entries } = await files.collectEntries(project.items, project.excludes);
          project.main = files.guessMain(files.summarize(entries).launchables, project.name);
        }
        const r = await buildProject(project, {
          signal: controller.signal,
          onProgress: (p) => send('batch:progress', { index: i, ...p }),
          onLog: () => {},
        });
        r.history = addHistory(project, r);
        results.push({ index: i, ok: true, result: r });
        send('batch:job', { index: i, state: 'done', result: r });
      } catch (e) {
        results.push({ index: i, ok: false, error: e.message });
        send('batch:job', { index: i, state: e.cancelled ? 'cancelled' : 'error', error: e.message });
      }
    }
  } finally {
    currentBuild = null;
  }
  return results;
});

handle('batch:guess', async (folder) => {
  const items = [{ path: folder, kind: 'dir', mode: 'contents', dest: '' }];
  const { entries } = await files.collectEntries(items, []);
  const s = files.summarize(entries);
  return { main: files.guessMain(s.launchables, path.basename(folder)), files: s.files, size: s.size, launchables: s.launchables.map((l) => l.archivePath) };
});

handle('history:list', async () => store.history || []);
handle('history:remove', async (id) => {
  store.history = (store.history || []).filter((h) => h.id !== id);
  saveStore();
  return store.history;
});
handle('history:clear', async () => {
  store.history = [];
  saveStore();
  return [];
});

handle('project:save', async (project, filePath) => {
  let target = filePath;
  if (!target) {
    const r = await dialog.showSaveDialog(win, {
      title: 'Guardar proyecto',
      defaultPath: (project.name || 'proyecto') + '.exmproj',
      filters: [{ name: 'Proyecto de ExeMerger Studio', extensions: ['exmproj'] }],
    });
    if (r.canceled) return null;
    target = r.filePath;
  }
  await fs.promises.writeFile(target, JSON.stringify({ format: 'exemerger-studio', version: 1, project }, null, 2));
  store.recent = [target, ...(store.recent || []).filter((r) => r !== target)].slice(0, 12);
  saveStore();
  return target;
});

async function readProjectFile(file) {
  const data = JSON.parse(await fs.promises.readFile(file, 'utf8'));
  if (!data || data.format !== 'exemerger-studio' || !data.project) throw new Error('Ese archivo no es un proyecto de ExeMerger Studio.');
  return data.project;
}

handle('project:open', async (filePath) => {
  let target = filePath;
  if (!target) {
    const r = await dialog.showOpenDialog(win, {
      title: 'Abrir proyecto',
      properties: ['openFile'],
      filters: [{ name: 'Proyecto de ExeMerger Studio', extensions: ['exmproj'] }],
    });
    if (r.canceled) return null;
    target = r.filePaths[0];
  }
  const project = await readProjectFile(target);
  store.recent = [target, ...(store.recent || []).filter((r) => r !== target)].slice(0, 12);
  saveStore();
  return { project, path: target };
});
handle('project:read', async (file) => readProjectFile(file));
handle('project:recent', async () => (store.recent || []).filter((r) => fs.existsSync(r)));

/** Unpacks an exe made with this tool (or an ExeMerger installer.zip) to edit it again. */
handle('import:package', async (file) => {
  const isZip = /\.zip$/i.test(file);
  const base = path.basename(file).replace(/\.(exe|zip)$/i, '');
  const dest = workDir('importados', `${sanitizeFolder(base)}-${Date.now().toString(36)}`);
  await fs.promises.mkdir(dest, { recursive: true });
  let pkg;
  const onProgress = (n) => {
    if (n % 25 === 0) send('import:progress', { files: n });
  };
  try {
    if (isZip) pkg = await native.listZip(file, dest, onProgress);
    else pkg = await native.listPackage(file, dest, onProgress);
  } catch (e) {
    await fs.promises.rm(dest, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
  const result = { items: [{ path: dest, kind: 'dir', mode: 'contents', dest: '' }], files: pkg.files.length, dir: dest, name: base, kind: pkg.kind || 'zip' };
  if (!isZip) {
    if (pkg.config) result.config = pkg.config;
    let ico = null;
    try { ico = icons.extractIconFromExe(file); } catch {}
    if (ico) {
      const icoPath = path.join(path.dirname(dest), `${path.basename(dest)}.ico`);
      await fs.promises.writeFile(icoPath, ico);
      result.icon = icoPath;
    }
    try {
      result.peArch = icons.peInfo(file).arch;
    } catch {}
  }
  return result;
});

handle('inspect:package', async (file) => {
  let listing;
  try {
    listing = await native.listPackage(file);
  } catch (e) {
    return { kind: 'none', error: e.message, size: fs.statSync(file).size, arch: safeArch(file) };
  }
  return { ...listing, arch: safeArch(file) };
});
function safeArch(file) {
  try {
    return icons.peInfo(file).arch;
  } catch {
    return '';
  }
}

handle('extract:package', async (file, dest) => {
  const onProgress = (n) => { if (n % 25 === 0) send('import:progress', { files: n }); };
  const res = /\.zip$/i.test(file) ? await native.listZip(file, dest, onProgress) : await native.listPackage(file, dest, onProgress);
  return { files: res.files.filter((f) => !f.d).length, dest };
});

handle('shell:reveal', async (p) => shell.showItemInFolder(p));
handle('shell:open', async (p) => shell.openPath(p));
handle('shell:external', async (url) => {
  if (/^https:\/\//.test(url)) await shell.openExternal(url);
});
handle('shell:run', async (p, args = []) => {
  const child = spawn(p, args, { detached: true, stdio: 'ignore', cwd: path.dirname(p) });
  child.on('error', () => {});
  child.unref();
  return true;
});
handle('fs:exists', async (p) => fs.existsSync(p));

/* ---------------------------------------------------------------- .NET */

handle('dotnet:detect', async () => dotnet.detect(dotnetDir()));
handle('dotnet:install', async () => {
  if (currentBuild) throw new Error('Espera a que termine la tarea en curso.');
  const controller = new AbortController();
  currentBuild = controller;
  try {
    return await dotnet.installSdk(dotnetDir(), { onLog: (l) => send('dotnet:log', l), signal: controller.signal });
  } finally {
    currentBuild = null;
  }
});
handle('dotnet:export', async (project) => {
  const r = await dialog.showOpenDialog(win, { title: 'Carpeta donde exportar el proyecto ExeMerger', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled) return null;
  const dir = path.join(r.filePaths[0], sanitizeFolder((project.name || 'App') + '-ExeMerger'));
  return exportDotnet(project, dir);
});
async function exportDotnet(project, dir) {
  const { entries, missing } = await files.collectEntries(native.packageItems(project.items, project), project.excludes);
  if (missing.length) throw new Error('Estos elementos ya no existen:\n' + missing.join('\n'));
  if (!entries.some((e) => !e.isDir)) throw new Error('El paquete está vacío: añade al menos un archivo.');
  if (!project.main) throw new Error('Elige el programa principal que se abrirá.');
  const icon = await resolveIcon(project, entries);
  try {
    const det = await dotnet.detect(dotnetDir());
    const d = project.dotnet || {};
    const name = (project.name || '').trim() || 'App';
    const res = await dotnet.writeProject(dir, {
      entries,
      main: project.main,
      also: project.also || [],
      name,
      admin: !!project.admin,
      iconPath: icon.path,
      version: project.version || {},
      framework: det.found ? `net${det.best.major}.0` : 'net8.0',
      folder: sanitizeFolder((project.behavior && project.behavior.folder) || 'InstallerFiles'),
      runtime: d.runtime,
      selfContained: d.selfContained !== false,
      trimmed: d.trimmed !== false,
      compress: !!d.compress,
      original: !!d.original,
      compressionLevel: project.compressionLevel ?? 6,
    });
    return res;
  } finally {
    if (icon.temp) fs.promises.rm(icon.path, { force: true }).catch(() => {});
  }
}
handle('dotnet:export-to', async (project, dir) => exportDotnet(project, dir));
