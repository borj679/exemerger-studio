'use strict';
// Icon helpers: extract the icon of a Windows executable (PE resources) as an
// .ico file, and assemble an .ico from PNG images.

const fs = require('fs');

const RT_ICON = 3;
const RT_GROUP_ICON = 14;

class FileReader {
  constructor(file) {
    this.fd = fs.openSync(file, 'r');
    this.size = fs.fstatSync(this.fd).size;
  }
  read(offset, length) {
    if (offset < 0 || length < 0 || offset + length > this.size) throw new Error('Lectura fuera del archivo');
    const buf = Buffer.alloc(length);
    fs.readSync(this.fd, buf, 0, length, offset);
    return buf;
  }
  close() {
    fs.closeSync(this.fd);
  }
}

function parsePE(r) {
  const dos = r.read(0, 64);
  if (dos.readUInt16LE(0) !== 0x5a4d) throw new Error('No es un ejecutable de Windows');
  const peOff = dos.readUInt32LE(0x3c);
  const head = r.read(peOff, 24);
  if (head.readUInt32LE(0) !== 0x4550) throw new Error('Cabecera PE no válida');
  const machine = head.readUInt16LE(4);
  const nSections = head.readUInt16LE(6);
  const optSize = head.readUInt16LE(20);
  const opt = r.read(peOff + 24, optSize);
  const magic = opt.readUInt16LE(0);
  const ddBase = magic === 0x20b ? 112 : 96;
  const subsystem = opt.readUInt16LE(68);
  const resRva = optSize >= ddBase + 24 ? opt.readUInt32LE(ddBase + 16) : 0;
  const sections = [];
  const secBuf = r.read(peOff + 24 + optSize, nSections * 40);
  for (let i = 0; i < nSections; i++) {
    const b = i * 40;
    sections.push({
      vsize: secBuf.readUInt32LE(b + 8),
      va: secBuf.readUInt32LE(b + 12),
      rawSize: secBuf.readUInt32LE(b + 16),
      rawPtr: secBuf.readUInt32LE(b + 20),
    });
  }
  const rvaToOff = (rva) => {
    for (const s of sections) {
      const span = Math.max(s.vsize, s.rawSize);
      if (rva >= s.va && rva < s.va + span) return rva - s.va + s.rawPtr;
    }
    throw new Error('RVA fuera de las secciones');
  };
  const arch = { 0x14c: 'x86', 0x8664: 'x64', 0xaa64: 'arm64', 0x1c4: 'arm' }[machine] || 'desconocida';
  return { machine, arch, subsystem, resRva, rvaToOff };
}

function readResourceDir(r, pe) {
  if (!pe.resRva) return null;
  const base = pe.rvaToOff(pe.resRva);
  const dir = (off) => {
    const h = r.read(base + off, 16);
    const count = h.readUInt16LE(12) + h.readUInt16LE(14);
    const entries = [];
    const eb = r.read(base + off + 16, count * 8);
    for (let i = 0; i < count; i++) {
      const name = eb.readUInt32LE(i * 8);
      const target = eb.readUInt32LE(i * 8 + 4);
      entries.push({
        id: name & 0x80000000 ? null : name & 0xffff,
        named: !!(name & 0x80000000),
        isDir: !!(target & 0x80000000),
        off: target & 0x7fffffff,
      });
    }
    return entries;
  };
  const data = (off) => {
    const d = r.read(base + off, 16);
    return { rva: d.readUInt32LE(0), size: d.readUInt32LE(4) };
  };
  return { dir, data };
}

/** First leaf (any language) of a resource name directory entry. */
function firstLeaf(res, entry) {
  let e = entry;
  while (e.isDir) {
    const sub = res.dir(e.off);
    if (!sub.length) return null;
    e = sub[0];
  }
  return res.data(e.off);
}

/** Returns an .ico Buffer with the main icon of a PE file, or null if it has none. */
function extractIconFromExe(file) {
  const r = new FileReader(file);
  try {
    const pe = parsePE(r);
    const res = readResourceDir(r, pe);
    if (!res) return null;
    const types = res.dir(0);
    const groupType = types.find((t) => t.id === RT_GROUP_ICON && t.isDir);
    const iconType = types.find((t) => t.id === RT_ICON && t.isDir);
    if (!groupType || !iconType) return null;
    const groups = res.dir(groupType.off);
    if (!groups.length) return null;
    const leaf = firstLeaf(res, groups[0]);
    if (!leaf) return null;
    const grp = r.read(pe.rvaToOff(leaf.rva), leaf.size);
    const count = grp.readUInt16LE(4);
    const icons = new Map();
    for (const e of res.dir(iconType.off)) if (e.id != null) icons.set(e.id, e);

    const images = [];
    for (let i = 0; i < count; i++) {
      const b = 6 + i * 14;
      if (b + 14 > grp.length) break;
      const id = grp.readUInt16LE(b + 12);
      const ie = icons.get(id);
      if (!ie) continue;
      const l = firstLeaf(res, ie);
      if (!l) continue;
      images.push({ header: grp.subarray(b, b + 12), data: r.read(pe.rvaToOff(l.rva), l.size) });
    }
    if (!images.length) return null;
    const head = Buffer.alloc(6);
    head.writeUInt16LE(0, 0);
    head.writeUInt16LE(1, 2);
    head.writeUInt16LE(images.length, 4);
    const dirBuf = Buffer.alloc(images.length * 16);
    let offset = 6 + images.length * 16;
    images.forEach((img, i) => {
      img.header.copy(dirBuf, i * 16, 0, 8);
      dirBuf.writeUInt32LE(img.data.length, i * 16 + 8);
      dirBuf.writeUInt32LE(offset, i * 16 + 12);
      offset += img.data.length;
    });
    return Buffer.concat([head, dirBuf, ...images.map((i) => i.data)]);
  } finally {
    r.close();
  }
}

/** Basic facts about a PE file: architecture and whether it is a console program. */
function peInfo(file) {
  const r = new FileReader(file);
  try {
    const pe = parsePE(r);
    return { arch: pe.arch, console: pe.subsystem === 3, gui: pe.subsystem === 2 };
  } finally {
    r.close();
  }
}

function pngSize(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('No es un PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** Builds an .ico Buffer from PNG Buffers (each up to 256x256). */
function icoFromPngs(pngs) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pngs.length, 4);
  const dir = Buffer.alloc(pngs.length * 16);
  let offset = 6 + pngs.length * 16;
  pngs.forEach((png, i) => {
    const { width, height } = pngSize(png);
    const b = i * 16;
    dir.writeUInt8(width >= 256 ? 0 : width, b);
    dir.writeUInt8(height >= 256 ? 0 : height, b + 1);
    dir.writeUInt8(0, b + 2);
    dir.writeUInt8(0, b + 3);
    dir.writeUInt16LE(1, b + 4);
    dir.writeUInt16LE(32, b + 6);
    dir.writeUInt32LE(png.length, b + 8);
    dir.writeUInt32LE(offset, b + 12);
    offset += png.length;
  });
  return Buffer.concat([head, dir, ...pngs]);
}

/** Checks that a Buffer looks like a valid .ico file. */
function isIco(buf) {
  return buf.length > 22 && buf.readUInt16LE(0) === 0 && buf.readUInt16LE(2) === 1 && buf.readUInt16LE(4) > 0;
}

/** Returns the largest image of an .ico as { width, png|bmp data } for previews. */
function largestIcoImage(buf) {
  const count = buf.readUInt16LE(4);
  let best = null;
  for (let i = 0; i < count; i++) {
    const b = 6 + i * 16;
    const w = buf.readUInt8(b) || 256;
    const size = buf.readUInt32LE(b + 8);
    const off = buf.readUInt32LE(b + 12);
    if (!best || w > best.width) best = { width: w, data: buf.subarray(off, off + size) };
  }
  return best;
}

module.exports = { extractIconFromExe, icoFromPngs, isIco, largestIcoImage, peInfo };
