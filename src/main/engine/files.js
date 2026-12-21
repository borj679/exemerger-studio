'use strict';
// Turns the items the user added (files and folders) into the list of entries
// that go inside the package, with their path inside the archive.

const fs = require('fs');
const path = require('path');

const LAUNCHABLE = new Set(['.exe', '.bat', '.cmd', '.ps1', '.msi', '.com', '.vbs', '.jar', '.lnk']);

const CATEGORY_BY_EXT = {
  program: ['.exe', '.com', '.bat', '.cmd', '.ps1', '.msi', '.vbs', '.jar'],
  library: ['.dll', '.ocx', '.sys', '.so', '.pyd', '.node'],
  config: ['.json', '.xml', '.ini', '.cfg', '.config', '.yaml', '.yml', '.toml', '.txt', '.md', '.manifest'],
  media: ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.ico', '.svg', '.webp', '.mp3', '.wav', '.ogg', '.mp4', '.avi', '.ttf', '.otf', '.woff', '.woff2'],
};
const EXT_TO_CATEGORY = {};
for (const [cat, list] of Object.entries(CATEGORY_BY_EXT)) for (const e of list) EXT_TO_CATEGORY[e] = cat;

function categoryOf(file) {
  return EXT_TO_CATEGORY[path.extname(file).toLowerCase()] || 'data';
}

function isLaunchable(file) {
  return LAUNCHABLE.has(path.extname(file).toLowerCase());
}

/** Normalizes a path inside the archive: forward slashes, no leading slash, no "..". */
function cleanArchivePath(p) {
  const parts = String(p || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s && s !== '.' && s !== '..');
  return parts.join('/');
}

function joinArchive(...parts) {
  return cleanArchivePath(parts.filter(Boolean).join('/'));
}

/** Compiles simple glob patterns (*, ?, **) into a matcher for archive paths and names. */
function makeExcluder(patterns) {
  const list = (patterns || [])
    .map((p) => String(p).trim())
    .filter(Boolean)
    .map((p) => {
      const glob = p.replace(/\\/g, '/').replace(/\/$/, '');
      let re = '';
      for (let i = 0; i < glob.length; i++) {
        const c = glob[i];
        if (c === '*') {
          if (glob[i + 1] === '*') { re += '.*'; i++; if (glob[i + 1] === '/') i++; }
          else re += '[^/]*';
        } else if (c === '?') re += '[^/]';
        else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
      }
      const rx = new RegExp('^' + re + '$', 'i');
      const hasSlash = glob.includes('/');
      return (archivePath) => {
        if (hasSlash) return rx.test(archivePath);
        // Without a slash the pattern matches any path segment (like .gitignore).
        return archivePath.split('/').some((seg) => rx.test(seg));
      };
    });
  return (archivePath) => list.some((m) => m(archivePath));
}

/**
 * Item: { path, kind: 'file'|'dir', mode: 'contents'|'folder', dest: 'sub/folder', bundled?: true }
 * bundled items are added by the app (like bin/rg.exe): a file the user added at the same path wins.
 * Returns { entries: [{source, archivePath, size, isDir}], warnings: [], missing: [] }
 */
async function collectEntries(items, excludes = []) {
  const excluded = makeExcluder(excludes);
  const byPath = new Map();
  const warnings = [];
  const missing = [];

  let current = 0;
  let bundled = false;
  const add = (entry) => {
    entry.item = current;
    if (bundled) entry.bundled = true;
    const key = entry.archivePath.toLowerCase();
    const prev = byPath.get(key);
    // files the app adds on its own never replace one the user added
    if (prev && entry.bundled) return;
    if (prev && prev.bundled && !entry.isDir) {
      byPath.set(key, entry);
      return;
    }
    if (prev && !prev.isDir && !entry.isDir) {
      warnings.push(`"${entry.archivePath}" aparece dos veces; se usa ${entry.source}`);
    }
    if (prev && prev.isDir && entry.isDir) return;
    byPath.set(key, entry);
  };

  async function walk(dir, archiveBase) {
    let list;
    try {
      list = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (e) {
      warnings.push(`No se pudo leer la carpeta ${dir}: ${e.message}`);
      return;
    }
    if (list.length === 0 && archiveBase && !excluded(archiveBase)) add({ source: dir, archivePath: archiveBase, size: 0, isDir: true });
    for (const d of list) {
      const full = path.join(dir, d.name);
      const ap = joinArchive(archiveBase, d.name);
      if (excluded(ap)) continue;
      let st;
      try {
        st = await fs.promises.stat(full);
      } catch (e) {
        warnings.push(`No se pudo leer ${full}: ${e.message}`);
        continue;
      }
      if (st.isDirectory()) await walk(full, ap);
      else if (st.isFile()) add({ source: full, archivePath: ap, size: st.size, isDir: false });
    }
  }

  for (const [index, item] of (items || []).entries()) {
    current = index;
    bundled = !!item.bundled;
    let st;
    try {
      st = await fs.promises.stat(item.path);
    } catch {
      missing.push(item.path);
      continue;
    }
    const dest = cleanArchivePath(item.dest);
    if (st.isDirectory()) {
      const base = item.mode === 'folder' ? joinArchive(dest, path.basename(item.path)) : dest;
      await walk(item.path, base);
    } else {
      const ap = joinArchive(dest, path.basename(item.path));
      if (!excluded(ap)) add({ source: item.path, archivePath: ap, size: st.size, isDir: false });
    }
  }

  const entries = [...byPath.values()].sort((a, b) => a.archivePath.localeCompare(b.archivePath));
  return { entries, warnings, missing };
}

/** Summary for the interface: sizes per category, launchable candidates, preview list. */
function summarize(entries, previewLimit = 4000) {
  const categories = { program: 0, library: 0, config: 0, media: 0, data: 0 };
  let size = 0;
  let files = 0;
  const launchables = [];
  const perItem = {};
  for (const e of entries) {
    if (e.isDir) continue;
    files++;
    size += e.size;
    const pi = perItem[e.item] || (perItem[e.item] = { files: 0, size: 0 });
    pi.files++;
    pi.size += e.size;
    categories[categoryOf(e.archivePath)] += e.size;
    if (isLaunchable(e.archivePath)) {
      const l = { archivePath: e.archivePath, size: e.size, depth: e.archivePath.split('/').length - 1 };
      if (e.bundled) l.bundled = true;
      launchables.push(l);
    }
  }
  launchables.sort((a, b) => a.depth - b.depth || (b.archivePath.toLowerCase().endsWith('.exe') - a.archivePath.toLowerCase().endsWith('.exe')) || b.size - a.size);
  return {
    files,
    size,
    categories,
    perItem,
    launchables: launchables.slice(0, 400),
    preview: entries.slice(0, previewLimit).map((e) => ({ p: e.archivePath, s: e.size, d: e.isDir })),
    truncated: entries.length > previewLimit,
  };
}

/** Picks the most likely main program: an .exe at the top level, preferring one named like the app. */
function guessMain(all, hint = '') {
  const launchables = (all || []).filter((l) => !l.bundled);
  if (!launchables.length) return '';
  const h = hint.toLowerCase().replace(/\.[^.]+$/, '');
  const exes = launchables.filter((l) => l.archivePath.toLowerCase().endsWith('.exe'));
  const pool = exes.length ? exes : launchables;
  const minDepth = Math.min(...pool.map((l) => l.depth));
  const top = pool.filter((l) => l.depth === minDepth && !/unins|uninstall|crashpad|helper|update/i.test(l.archivePath));
  const named = h && (top.length ? top : pool).find((l) => path.basename(l.archivePath).toLowerCase().replace(/\.[^.]+$/, '') === h);
  if (named) return named.archivePath;
  const installer = (top.length ? top : pool).find((l) => /^installer\.exe$/i.test(path.basename(l.archivePath)));
  if (installer) return installer.archivePath;
  return (top[0] || pool[0]).archivePath;
}

module.exports = { collectEntries, summarize, guessMain, cleanArchivePath, makeExcluder, categoryOf, isLaunchable };
