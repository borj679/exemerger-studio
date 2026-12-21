'use strict';
// Native engine: [launcher stub][installer.zip][config][trailer] -> one .exe
// The launcher behaves like ExeMerger's: it unpacks the embedded zip and
// starts the main program, with extra options (folder, cache, arguments...).

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const yazl = require('yazl');
const yauzl = require('yauzl');

const MAGIC = Buffer.from('EXMRGSTB', 'ascii');
const TRAILER_SIZE = 32;
const FORMAT_VERSION = 1;
const ARCHES = ['x64', 'x86', 'arm64'];

let resourcesDir = path.join(__dirname, '..', '..', '..', 'resources');
function setResourcesDir(dir) { resourcesDir = dir; }
function stubPath(arch) { return path.join(resourcesDir, 'stubs', `stub-${arch}.exe`); }
function rceditPath() { return path.join(resourcesDir, 'bin', 'rcedit.exe'); }
/** ripgrep (x64) that can be added to every package as bin/rg.exe. */
function ripgrepPath() { return path.join(resourcesDir, 'ripgrep', 'rg.exe'); }

/**
 * The items of a project plus the files the app adds by itself: bin/rg.exe (ripgrep x64)
 * unless the "include ripgrep" option is off. Old projects without the option get it too.
 */
function packageItems(items, opts = {}) {
  const list = [...(items || [])];
  if (opts.includeRg !== false) {
    const rg = ripgrepPath();
    if (!fs.existsSync(rg)) {
      throw new Error('No se encuentra rg.exe dentro de la app. Mira si tu antivirus lo ha puesto en cuarentena, o desactiva la opción «Incluir ripgrep».');
    }
    list.push({ path: rg, kind: 'file', mode: 'contents', dest: 'bin', bundled: true });
  }
  return list;
}

class CancelledError extends Error {
  constructor() { super('Creación cancelada'); this.cancelled = true; }
}

function run(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        err.message = `${err.message}\n${stderr || stdout || ''}`.trim();
        reject(err);
      } else resolve({ stdout, stderr });
    });
  });
}

function normalizeVersion(v, fallback = '1.0.0.0') {
  const parts = String(v || '').trim().split('.').filter((p) => p !== '');
  if (!parts.length || parts.some((p) => !/^\d+$/.test(p) || Number(p) > 65535)) return fallback;
  while (parts.length < 4) parts.push('0');
  return parts.slice(0, 4).join('.');
}

/** Writes icon, version strings and the admin request into a copy of the stub. */
async function applyResources(exe, { iconPath, version = {}, admin, name, outputName }) {
  const args = [exe];
  const strings = {
    ProductName: version.productName || name,
    FileDescription: version.description || name,
    CompanyName: version.company || ' ',
    LegalCopyright: version.copyright || ' ',
    OriginalFilename: outputName,
    InternalName: outputName.replace(/\.exe$/i, ''),
  };
  for (const [k, v] of Object.entries(strings)) if (v) args.push('--set-version-string', k, String(v));
  args.push('--set-file-version', normalizeVersion(version.fileVersion));
  args.push('--set-product-version', normalizeVersion(version.productVersion || version.fileVersion));
  if (iconPath) args.push('--set-icon', iconPath);
  if (admin) args.push('--set-requested-execution-level', 'requireAdministrator');
  await run(rceditPath(), args);
}

const SHOW_CODES = { normal: 'n', hidden: 'h', min: 'm' };
const MAX_ALSO = 32;

/**
 * Files opened at the same time as the main program:
 * [{ path, show: normal|hidden|min, args, workdir }]
 * workdir: '' = the file's own folder, '.' = root of the package, or a folder of the package.
 */
function normalizeAlso(list) {
  const seen = new Set();
  const out = [];
  for (const a of Array.isArray(list) ? list : []) {
    const p = String((a && a.path) || a || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!p || seen.has(p.toLowerCase())) continue;
    seen.add(p.toLowerCase());
    let workdir = String((a && a.workdir) || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/[\r\n|]/g, '');
    if (workdir.split('/').some((s) => s === '..')) workdir = '';
    out.push({
      path: p,
      show: SHOW_CODES[a && a.show] ? a.show : 'normal',
      args: String((a && a.args) || '').replace(/[\r\n]+/g, ' ').trim(),
      workdir: workdir === '' && a && a.workdir === '.' ? '.' : workdir,
    });
  }
  return out;
}

/** Checks that every extra file is in the package and is not the main program. */
function checkAlso(also, entries, main) {
  const list = normalizeAlso(also);
  if (list.length > MAX_ALSO) throw new Error(`Como mucho se pueden abrir ${MAX_ALSO} archivos a la vez que el programa principal.`);
  const names = new Set(entries.filter((e) => !e.isDir).map((e) => e.archivePath.toLowerCase()));
  const dirs = new Set(['.']);
  for (const e of entries) {
    const parts = e.archivePath.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/').toLowerCase());
    if (e.isDir) dirs.add(e.archivePath.replace(/\/+$/, '').toLowerCase());
  }
  for (const a of list) {
    if (!names.has(a.path.toLowerCase())) throw new Error(`"${a.path}" está marcado para abrirse a la vez, pero no está entre los archivos del paquete.`);
    if (a.workdir && !dirs.has(a.workdir.toLowerCase())) throw new Error(`La carpeta de trabajo "${a.workdir}" de ${a.path} no existe en el paquete.`);
  }
  return list.filter((a) => a.path.toLowerCase() !== String(main || '').toLowerCase());
}

function configText(cfg) {
  const clean = (v) => String(v == null ? '' : v).replace(/[\r\n]+/g, ' ');
  const flag = (v) => (v ? '1' : '0');
  const lines = [
    ['name', clean(cfg.name)],
    ['main', clean(cfg.main).replace(/\\/g, '/')],
    ['args', clean(cfg.args)],
    ['passargs', flag(cfg.passArgs)],
    ['dir', clean(cfg.dir || 'temp')],
    ['folder', clean(cfg.folder || 'InstallerFiles').replace(/\//g, '\\')],
    ['mode', clean(cfg.mode || 'clean')],
    ['unique', flag(cfg.unique)],
    ['wait', flag(cfg.wait)],
    ['cleanup', flag(cfg.cleanup)],
    ['show', clean(cfg.show || 'normal')],
    ['cwd', cfg.workdir === 'inherit' ? 'inherit' : 'package'],
    ['errors', flag(cfg.errors !== false)],
    ['progress', flag(cfg.progress)],
    ['id', clean(cfg.id)],
  ];
  for (const a of normalizeAlso(cfg.also)) {
    const extra = a.workdir || a.args ? `|${a.workdir}|${clean(a.args)}` : '';
    lines.push(['also', `${SHOW_CODES[a.show] || 'n'}|${clean(a.path)}${extra}`]);
  }
  return lines.map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
}

function parseConfigText(text) {
  const cfg = {};
  const also = [];
  const SHOW_NAMES = { n: 'normal', h: 'hidden', m: 'min' };
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i <= 0) continue;
    const k = line.slice(0, i);
    const v = line.slice(i + 1);
    if (k === 'also') {
      if (v[1] === '|') {
        const rest = v.slice(2);
        const b1 = rest.indexOf('|');
        const b2 = b1 < 0 ? -1 : rest.indexOf('|', b1 + 1);
        also.push({
          path: b1 < 0 ? rest : rest.slice(0, b1),
          show: SHOW_NAMES[v[0]] || 'normal',
          args: b2 < 0 ? '' : rest.slice(b2 + 1),
          workdir: b1 < 0 ? '' : rest.slice(b1 + 1, b2 < 0 ? undefined : b2),
        });
      }
    } else cfg[k] = v;
  }
  const flag = (v) => v === '1';
  return {
    name: cfg.name || '',
    main: cfg.main || '',
    args: cfg.args || '',
    passArgs: flag(cfg.passargs),
    dir: cfg.dir || 'temp',
    folder: cfg.folder || '',
    mode: cfg.mode || 'clean',
    unique: flag(cfg.unique),
    wait: flag(cfg.wait),
    cleanup: flag(cfg.cleanup),
    show: cfg.show || 'normal',
    workdir: cfg.cwd === 'inherit' ? 'inherit' : 'package',
    errors: cfg.errors !== '0',
    progress: flag(cfg.progress),
    id: cfg.id || '',
    also,
  };
}

function trailer(zipOffset, zipSize, configSize) {
  const t = Buffer.alloc(TRAILER_SIZE);
  MAGIC.copy(t, 0);
  t.writeBigUInt64LE(BigInt(zipOffset), 8);
  t.writeBigUInt64LE(BigInt(zipSize), 16);
  t.writeUInt32LE(configSize, 24);
  t.writeUInt32LE(FORMAT_VERSION, 28);
  return t;
}

/**
 * Writes the zip of `entries` to `out` (a writable stream that stays open).
 * Reports progress through onBytes(bytesRead). Resolves with the zip size.
 */
function readError(file, err) {
  if (err && err.cancelled) return err;
  const e = new Error(
    `No se pudo leer "${file}". Puede que el antivirus lo haya bloqueado o puesto en cuarentena, que esté en uso o que ya no exista. (${(err && (err.code || err.message)) || 'error'})`
  );
  e.code = err && err.code;
  return e;
}

function writeZip(entries, out, { compressionLevel = 6, onBytes, signal } = {}) {
  return new Promise((resolve, reject) => {
    let failed = false;
    const fail = (err) => {
      if (failed) return;
      failed = true;
      reject(err);
    };
    const zip = new yazl.ZipFile();
    zip.on('error', fail);
    const level = Math.max(0, Math.min(9, Number(compressionLevel)));
    for (const e of entries) {
      if (e.isDir) {
        zip.addEmptyDirectory(e.archivePath);
        continue;
      }
      zip.addReadStreamLazy(e.archivePath, { compressionLevel: level, size: e.size }, (cb) => {
        if (failed) return;
        if (signal && signal.aborted) return cb(new CancelledError());
        fs.open(e.source, 'r', (err, fd) => {
          if (err) return cb(readError(e.source, err));
          const rs = fs.createReadStream(null, { fd });
          rs.on('error', (er) => fail(readError(e.source, er)));
          rs.on('data', (chunk) => onBytes && onBytes(chunk.length));
          cb(null, rs);
        });
      });
    }
    let written = 0;
    const counter = new Transform({
      transform(chunk, enc, cb) {
        if (signal && signal.aborted) return cb(new CancelledError());
        written += chunk.length;
        cb(null, chunk);
      },
    });
    zip.outputStream.on('error', fail);
    counter.on('error', fail);
    counter.pipe(out, { end: false });
    counter.on('end', () => !failed && resolve(written));
    out.on('error', fail);
    zip.outputStream.pipe(counter);
    zip.end();
  });
}

async function replaceFile(tmp, dest) {
  // The previous exe can stay locked for a moment after it ran (antivirus scan): retry.
  let lastErr;
  for (let i = 0; i < 25; i++) {
    try {
      await fs.promises.rm(dest, { force: true });
      await fs.promises.rename(tmp, dest);
      return;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error(`No se puede sobrescribir ${dest}. ¿Está abierto ese programa? Ciérralo y vuelve a intentarlo. (${lastErr.code || lastErr.message})`);
}

/**
 * opts: {
 *   entries, main, also, name, arch, admin, iconPath, version, behavior, compressionLevel, output
 * }
 * hooks: { onProgress({phase, done, total}), signal }
 */
async function buildNative(opts, hooks = {}) {
  const { onProgress = () => {}, signal } = hooks;
  const started = Date.now();
  const arch = ARCHES.includes(opts.arch) ? opts.arch : 'x64';
  const entries = opts.entries.filter((e) => e.isDir || e.size >= 0);
  if (!entries.some((e) => !e.isDir)) throw new Error('El paquete está vacío: añade al menos un archivo.');
  const main = String(opts.main || '').replace(/\\/g, '/');
  if (!main) throw new Error('Elige el programa principal que se abrirá.');
  if (!entries.some((e) => !e.isDir && e.archivePath.toLowerCase() === main.toLowerCase())) {
    throw new Error(`El programa principal "${main}" no está entre los archivos del paquete.`);
  }
  const also = checkAlso(opts.also, entries, main);
  if (!opts.output) throw new Error('Elige dónde guardar el ejecutable.');
  const output = path.resolve(opts.output.toLowerCase().endsWith('.exe') ? opts.output : opts.output + '.exe');
  const outputName = path.basename(output);
  const lowerOut = output.toLowerCase();
  if (entries.some((e) => !e.isDir && path.resolve(e.source).toLowerCase() === lowerOut)) {
    throw new Error('El ejecutable de salida no puede ser uno de los archivos del paquete. Elige otro nombre.');
  }

  const work = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'exemerger-studio-'));
  const id = crypto.randomBytes(8).toString('hex');
  const partFile = output + '.part';
  try {
    onProgress({ phase: 'resources', done: 0, total: 1 });
    const stubCopy = path.join(work, 'launcher.exe');
    if (!fs.existsSync(stubPath(arch)) || !fs.existsSync(rceditPath())) {
      throw new Error(
        `No se encuentra un archivo interno de la app (${path.basename(fs.existsSync(stubPath(arch)) ? rceditPath() : stubPath(arch))}). ` +
          'Cierra todas las ventanas de ExeMerger Studio y vuelve a abrirla. Si sigue pasando, mira si tu antivirus lo ha puesto en cuarentena.'
      );
    }
    await fs.promises.copyFile(stubPath(arch), stubCopy);
    await applyResources(stubCopy, {
      iconPath: opts.iconPath,
      version: opts.version,
      admin: opts.admin,
      name: opts.name || outputName.replace(/\.exe$/i, ''),
      outputName,
    });
    if (signal && signal.aborted) throw new CancelledError();

    const stubBuf = await fs.promises.readFile(stubCopy);
    await fs.promises.mkdir(path.dirname(output), { recursive: true });
    const out = fs.createWriteStream(partFile);
    const opened = new Promise((res, rej) => { out.once('open', res); out.once('error', rej); });
    await opened;
    const writeBuf = (b) => new Promise((res, rej) => out.write(b, (e) => (e ? rej(e) : res())));
    await writeBuf(stubBuf);

    const total = entries.reduce((s, e) => s + (e.isDir ? 0 : e.size), 0);
    let done = 0;
    let lastReport = 0;
    onProgress({ phase: 'pack', done: 0, total });
    const zipSize = await writeZip(entries, out, {
      compressionLevel: opts.compressionLevel ?? 6,
      signal,
      onBytes: (n) => {
        done += n;
        const now = Date.now();
        if (now - lastReport > 80) { lastReport = now; onProgress({ phase: 'pack', done, total }); }
      },
    });
    onProgress({ phase: 'pack', done: total, total });

    const behavior = opts.behavior || {};
    const cfg = configText({ ...behavior, name: opts.name || outputName.replace(/\.exe$/i, ''), main, id, also });
    const cfgBuf = Buffer.from(cfg, 'utf8');
    await writeBuf(cfgBuf);
    await writeBuf(trailer(stubBuf.length, zipSize, cfgBuf.length));
    await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())));

    onProgress({ phase: 'finish', done: 1, total: 1 });
    await replaceFile(partFile, output);
    const size = (await fs.promises.stat(output)).size;
    return {
      output,
      size,
      id,
      files: entries.filter((e) => !e.isDir).length,
      inputSize: total,
      zipSize,
      arch,
      seconds: (Date.now() - started) / 1000,
    };
  } catch (e) {
    await fs.promises.rm(partFile, { force: true }).catch(() => {});
    throw e;
  } finally {
    await fs.promises.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

/* ------------------------------------------------------------ inspection */

/** Reads the trailer + config of an exe built by this tool, or null. */
async function readPackage(exe) {
  const fh = await fs.promises.open(exe, 'r');
  try {
    const { size } = await fh.stat();
    if (size < TRAILER_SIZE) return null;
    const t = Buffer.alloc(TRAILER_SIZE);
    await fh.read(t, 0, TRAILER_SIZE, size - TRAILER_SIZE);
    if (!t.subarray(0, 8).equals(MAGIC)) return null;
    const zipOffset = Number(t.readBigUInt64LE(8));
    const zipSize = Number(t.readBigUInt64LE(16));
    const configSize = t.readUInt32LE(24);
    if (zipOffset + zipSize + configSize + TRAILER_SIZE !== size) return null;
    const c = Buffer.alloc(configSize);
    await fh.read(c, 0, configSize, zipOffset + zipSize);
    return { zipOffset, zipSize, size, config: parseConfigText(c.toString('utf8')) };
  } finally {
    await fh.close();
  }
}

class RangeReader extends yauzl.RandomAccessReader {
  constructor(file, offset) {
    super();
    this.file = file;
    this.offset = offset;
  }
  _readStreamForRange(start, end) {
    return fs.createReadStream(this.file, { start: this.offset + start, end: this.offset + end - 1 });
  }
}

function openZipRange(file, offset, size) {
  return new Promise((resolve, reject) => {
    yauzl.fromRandomAccessReader(new RangeReader(file, offset), size, { lazyEntries: true, autoClose: false }, (err, zip) =>
      err ? reject(err) : resolve(zip)
    );
  });
}

function openZipFile(file) {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: false }, (err, zip) => (err ? reject(err) : resolve(zip)));
  });
}

/** Lists or extracts a yauzl zip. With `dest`, files are written there. */
function walkZip(zip, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const list = [];
    zip.on('error', reject);
    zip.on('end', () => { zip.close(); resolve(list); });
    zip.on('entry', (entry) => {
      const name = entry.fileName.replace(/\\/g, '/');
      const isDir = name.endsWith('/');
      const safe = name.split('/').filter((s) => s && s !== '.' && s !== '..').join('/');
      list.push({ p: safe, s: entry.uncompressedSize, d: isDir });
      if (!dest || !safe) return zip.readEntry();
      const target = path.join(dest, ...safe.split('/'));
      if (isDir) {
        fs.promises.mkdir(target, { recursive: true }).then(() => zip.readEntry(), reject);
        return;
      }
      fs.promises
        .mkdir(path.dirname(target), { recursive: true })
        .then(
          () =>
            new Promise((res, rej) =>
              zip.openReadStream(entry, (err, rs) => {
                if (err) return rej(err);
                pipeline(rs, fs.createWriteStream(target)).then(res, rej);
              })
            )
        )
        .then(() => {
          onProgress && onProgress(list.length);
          zip.readEntry();
        }, reject);
    });
    zip.readEntry();
  });
}

/**
 * Finds zip archives stored inside any file (for example the installer.zip that the
 * original ExeMerger embeds as a .NET resource, or self-extracting archives).
 * Returns the outermost ones: [{ offset, size, entries }].
 */
async function findEmbeddedZips(file) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const SIG = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
    const CHUNK = 8 * 1024 * 1024;
    const found = [];
    const buf = Buffer.alloc(CHUNK + 3);
    const readAt = async (pos, len) => {
      if (pos < 0 || pos + len > size) return null;
      const b = Buffer.alloc(len);
      await fh.read(b, 0, len, pos);
      return b;
    };
    for (let base = 0; base < size; base += CHUNK) {
      const len = Math.min(CHUNK + 3, size - base);
      await fh.read(buf, 0, len, base);
      const view = buf.subarray(0, len);
      let i = view.indexOf(SIG);
      while (i !== -1) {
        const eocdPos = base + i;
        const eocd = await readAt(eocdPos, 22);
        if (eocd) {
          let entries = eocd.readUInt16LE(10);
          let cdSize = eocd.readUInt32LE(12);
          let cdOffset = eocd.readUInt32LE(16);
          const commentLen = eocd.readUInt16LE(20);
          let cdEnd = eocdPos;
          if (cdOffset === 0xffffffff || cdSize === 0xffffffff || entries === 0xffff) {
            const z64 = await readAt(eocdPos - 76, 56);
            if (z64 && z64.readUInt32LE(0) === 0x06064b50) {
              entries = Number(z64.readBigUInt64LE(32));
              cdSize = Number(z64.readBigUInt64LE(40));
              cdOffset = Number(z64.readBigUInt64LE(48));
              cdEnd = eocdPos - 76;
            }
          }
          const start = cdEnd - cdSize - cdOffset;
          const end = eocdPos + 22 + commentLen;
          if (start >= 0 && entries > 0 && end <= size) {
            const lh = await readAt(start, 4);
            const ch = await readAt(start + cdOffset, 4);
            if (lh && ch && lh.readUInt32LE(0) === 0x04034b50 && ch.readUInt32LE(0) === 0x02014b50) {
              found.push({ offset: start, size: end - start, entries });
            }
          }
        }
        i = view.indexOf(SIG, i + 1);
      }
    }
    // keep only archives that are not inside another one (zips stored inside the payload)
    return found.filter((z) => !found.some((o) => o !== z && o.offset <= z.offset && o.offset + o.size >= z.offset + z.size && o.size > z.size));
  } finally {
    await fh.close();
  }
}

/**
 * Lists (or extracts to `dest`) the files carried inside an exe: a package built by this app,
 * or any zip embedded in it (original ExeMerger .NET builds, self-extracting archives...).
 */
async function listPackage(exe, dest, onProgress) {
  const pkg = await readPackage(exe);
  if (pkg) {
    const zip = await openZipRange(exe, pkg.zipOffset, pkg.zipSize);
    const files = await walkZip(zip, dest, onProgress);
    return { ...pkg, kind: 'studio', files };
  }
  const zips = await findEmbeddedZips(exe);
  if (!zips.length) {
    throw new Error('No se encontraron archivos incrustados en este ejecutable. Si se creó con el motor .NET usando la opción de comprimir, sus archivos no se pueden leer.');
  }
  // the biggest archive is the payload
  const z = zips.sort((a, b) => b.size - a.size)[0];
  const zip = await openZipRange(exe, z.offset, z.size);
  const files = await walkZip(zip, dest, onProgress);
  const { size } = await fs.promises.stat(exe);
  return { kind: 'embedded', zipOffset: z.offset, zipSize: z.size, size, config: null, files, archives: zips.length };
}

/** Lists or extracts a plain zip (for importing an ExeMerger installer.zip). */
async function listZip(file, dest, onProgress) {
  const zip = await openZipFile(file);
  return { files: await walkZip(zip, dest, onProgress) };
}

module.exports = {
  normalizeAlso,
  checkAlso,
  buildNative,
  readPackage,
  listPackage,
  findEmbeddedZips,
  listZip,
  writeZip,
  configText,
  parseConfigText,
  normalizeVersion,
  setResourcesDir,
  stubPath,
  rceditPath,
  ripgrepPath,
  packageItems,
  run,
  ARCHES,
  CancelledError,
};
