'use strict';
/* ExeMerger Studio - interface */

// `api` is exposed by the preload script (window.api)
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const el = (tag, attrs = {}, ...children) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'html') n.innerHTML = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
};
const icon = (name) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#i-' + name);
  s.append(u);
  return s;
};

const nf1 = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat('es-ES');
function fmtSize(b) {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return (i === 0 ? nf0.format(b) : nf1.format(b)) + ' ' + u[i];
}
const plural = (n, one, many) => `${nf0.format(n)} ${n === 1 ? one : many}`;
const basename = (p) => String(p).split(/[\\/]/).pop();
const dirname = (p) => String(p).replace(/[\\/][^\\/]*$/, '');
const stripExt = (n) => n.replace(/\.[^.]+$/, '');
function fmtDate(iso) {
  const d = new Date(iso);
  return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }) + ', ' + d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
}

/* ------------------------------------------------------------------ state */

const PRESETS = {
  fast: { dir: 'temp', folder: '', mode: 'cache', unique: false, wait: false, cleanup: false, workdir: 'package' },
  classic: { dir: 'temp', folder: 'InstallerFiles', mode: 'clean', unique: false, wait: false, cleanup: false, workdir: 'inherit' },
  clean: { dir: 'temp', folder: '', mode: 'clean', unique: true, wait: true, cleanup: true, workdir: 'package' },
  installed: { dir: 'localappdata', folder: '', mode: 'cache', unique: false, wait: false, cleanup: false, workdir: 'package' },
};
const ARCH_LABELS = { x64: 'Windows x64', x86: 'Windows x86', arm64: 'Windows ARM64' };
const CATEGORIES = [
  ['program', 'Programas'],
  ['library', 'Librerías'],
  ['config', 'Configuración'],
  ['media', 'Imágenes y multimedia'],
  ['data', 'Otros datos'],
];

function defaultProject() {
  return {
    name: '',
    items: [],
    excludes: ['.git', 'Thumbs.db', 'desktop.ini'],
    main: '',
    also: [],
    engine: 'native',
    arch: 'x64',
    admin: false,
    includeRg: true,
    icon: { source: 'main', path: '' },
    version: { company: '', description: '', copyright: '', fileVersion: '1.0.0.0', productVersion: '' },
    behavior: { dir: 'temp', folder: '', mode: 'cache', unique: false, wait: false, cleanup: false, passArgs: true, args: '', show: 'normal', workdir: 'package', progress: true, errors: true },
    compressionLevel: 6,
    output: '',
    outputAuto: true,
    dotnet: { selfContained: true, trimmed: true, compress: false, original: false },
  };
}

const state = {
  info: null,
  project: defaultProject(),
  projectPath: '',
  saved: '',
  scan: null,
  showContents: false,
  building: false,
  lastResult: null,
  batch: [],
  batchOut: '',
  dotnet: null,
};

function mergeProject(p) {
  const d = defaultProject();
  return {
    ...d,
    ...p,
    icon: { ...d.icon, ...(p.icon || {}) },
    version: { ...d.version, ...(p.version || {}) },
    behavior: { ...d.behavior, ...(p.behavior || {}) },
    dotnet: { ...d.dotnet, ...(p.dotnet || {}) },
    items: (p.items || []).map((i) => ({ mode: 'contents', dest: '', ...i })),
    also: Array.isArray(p.also) ? p.also.filter((a) => a && a.path).map((a) => ({ show: 'normal', args: '', workdir: '', ...a })) : [],
  };
}

const snapshot = () => JSON.stringify(state.project);
const isDirty = () => state.project.items.length > 0 && snapshot() !== state.saved;

function persistDraft() {
  try {
    localStorage.setItem('draft', JSON.stringify({ project: state.project, projectPath: state.projectPath, saved: state.saved }));
  } catch {}
}

/* ----------------------------------------------------------------- toasts */

function toast(msg, opts = {}) {
  const t = el('div', { class: 'toast' + (opts.error ? ' err' : '') }, msg);
  if (opts.action) {
    t.style.pointerEvents = 'auto';
    const b = el('button', { class: 'link', style: 'margin-left:12px;color:inherit;text-decoration:underline' }, opts.action.label);
    b.onclick = () => { t.remove(); opts.action.run(); };
    t.append(b);
  }
  $('#toasts').append(t);
  setTimeout(() => t.remove(), opts.action ? 9000 : opts.error ? 6000 : 3200);
}

async function safe(fn, label) {
  try {
    return await fn();
  } catch (e) {
    if (!e.cancelled) toast((label ? label + ': ' : '') + e.message, { error: true });
    return undefined;
  }
}

/* ---------------------------------------------------------------- window */

$('#btnMin').onclick = () => api.win.minimize();
$('#btnMax').onclick = () => api.win.toggleMaximize();
$('#btnClose').onclick = () => {
  persistDraft();
  api.win.close();
};
$('.titlebar').addEventListener('dblclick', (e) => {
  if (!e.target.closest('.tb-buttons')) api.win.toggleMaximize();
});
api.win.onState(({ maximized }) => {
  $('#maxIcon').innerHTML = maximized
    ? '<path d="M3.5 4.5h4a1 1 0 0 1 1 1v4h-4a1 1 0 0 1-1-1z"/><path d="M5 3h3.5a1 1 0 0 1 1 1v3.5"/>'
    : '<rect x="2.25" y="2.25" width="7.5" height="7.5" rx="1"/>';
  $('#btnMax').title = maximized ? 'Restaurar' : 'Maximizar';
});

/* ----------------------------------------------------------------- views */

function showView(name) {
  $$('.rail-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
  if (name === 'history') renderHistory();
  if (name === 'dotnet') refreshDotnet();
  if (name === 'settings') renderSettings();
  if (name === 'batch') renderBatch();
}
$$('.rail-btn').forEach((b) => (b.onclick = () => showView(b.dataset.view)));

/* ----------------------------------------------------------------- theme */

const media = window.matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const t = (state.info && state.info.settings.theme) || 'system';
  const dark = t === 'dark' || (t === 'system' && media.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $$('#themeSeg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.theme === t)));
}
media.addEventListener('change', applyTheme);
$$('#themeSeg button').forEach(
  (b) =>
    (b.onclick = async () => {
      state.info.settings = await api.call('settings:set', { theme: b.dataset.theme });
      applyTheme();
    })
);

/* ================================================================ CREATE */

function effectiveName() {
  const p = state.project;
  if (p.name.trim()) return p.name.trim();
  if (p.main) return stripExt(basename(p.main));
  const first = p.items[0];
  return first ? stripExt(basename(first.path)) : 'MiPrograma';
}
function safeFileName(n) {
  return n.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').trim().replace(/[. ]+$/, '') || 'MiPrograma';
}
function outputDir() {
  return (state.info && (state.info.settings.outputDir || state.info.defaultOutputDir)) || '';
}
function syncOutput() {
  const p = state.project;
  if (p.outputAuto || !p.output) {
    const dir = p.output ? dirname(p.output) : outputDir();
    p.output = `${dir}\\${safeFileName(effectiveName())}.exe`;
    p.outputAuto = true;
  }
}

function changed(opts = {}) {
  if (opts.rescan) scheduleScan();
  syncOutput();
  renderCreate();
  persistDraft();
}

/* ------- items */

async function addPaths(paths) {
  if (!paths || !paths.length) return;
  const kinds = await api.call('fs:kinds', paths);
  const p = state.project;
  const projects = kinds.filter((k) => k.kind === 'file' && /\.exmproj$/i.test(k.path));
  if (projects.length) {
    await openProject(projects[0].path);
    return;
  }
  let added = 0;
  const onlyOne = kinds.length === 1;
  for (const k of kinds) {
    if (!k.kind) continue;
    if (p.items.some((i) => i.path.toLowerCase() === k.path.toLowerCase())) continue;
    // a single folder: its content goes to the root; several: each keeps its folder
    const mode = k.kind === 'dir' && (onlyOne && p.items.length === 0) ? 'contents' : k.kind === 'dir' ? 'folder' : 'contents';
    p.items.push({ path: k.path, kind: k.kind, mode, dest: '' });
    added++;
  }
  if (!added) return;
  changed({ rescan: true });
  // Offer to unpack an ExeMerger zip or a package made with this app
  if (onlyOne && kinds[0].kind === 'file') {
    const f = kinds[0].path;
    if (/\.zip$/i.test(f)) {
      toast('¿Es un installer.zip de ExeMerger?', { action: { label: 'Usar su contenido', run: () => importPackage(f, true) } });
    } else if (/\.exe$/i.test(f)) {
      const pkg = await api.call('inspect:package', f).catch(() => null);
      if (pkg && pkg.kind !== 'none') {
        toast(pkg.kind === 'studio' ? 'Este .exe se creó con ExeMerger Studio.' : 'Este .exe lleva archivos dentro.', { action: { label: 'Editar su contenido', run: () => importPackage(f, true) } });
      }
    }
  }
}

function removeItem(i) {
  state.project.items.splice(i, 1);
  changed({ rescan: true });
}

$('#addFiles').onclick = $('#emptyAddFiles').onclick = async () => {
  const paths = await safe(() => api.call('dialog:open', { title: 'Añadir archivos', multi: true }));
  addPaths(paths);
};
$('#addFolder').onclick = $('#emptyAddFolder').onclick = async () => {
  const paths = await safe(() => api.call('dialog:open', { title: 'Añadir carpetas', folders: true, multi: true }));
  addPaths(paths);
};

/* ------- drag & drop */

function setupDrop(zone, onPaths, cls = 'dragging', target = zone) {
  let depth = 0;
  zone.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    depth++;
    target.classList.add(cls);
  });
  zone.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  zone.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (!depth) target.classList.remove(cls);
  });
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    target.classList.remove(cls);
    const paths = [...e.dataTransfer.files].map((f) => api.pathForFile(f)).filter(Boolean);
    onPaths(paths);
  });
}
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());
setupDrop($('#filesPane'), addPaths, 'dragging', $('#filesPane'));

/* ------- scanning */

let scanTimer = null;
let scanSeq = 0;
function scheduleScan() {
  clearTimeout(scanTimer);
  scanTimer = setTimeout(runScan, 220);
}
async function runScan() {
  const seq = ++scanSeq;
  const p = state.project;
  if (!p.items.length) {
    state.scan = null;
    renderCreate();
    return;
  }
  const res = await safe(() => api.call('project:scan', p.items, p.excludes, { includeRg: p.includeRg }));
  if (seq !== scanSeq || !res) return;
  state.scan = res;
  const names = res.launchables.map((l) => l.archivePath.toLowerCase());
  if (!p.main || !names.includes(p.main.toLowerCase())) {
    p.main = res.guess || '';
  }
  syncOutput();
  renderCreate();
  refreshIconPreview();
  persistDraft();
}

/* ------- rendering */

function renderTitle() {
  const t = $('#tbProject');
  t.textContent = '';
  if (!state.project.items.length && !state.projectPath) return;
  t.append(el('span', { text: '/' }), el('b', { text: state.projectPath ? basename(state.projectPath) : effectiveName() }));
  if (isDirty()) t.append(el('i', { class: 'dirty', title: 'Cambios sin guardar' }));
}

function renderItems() {
  const list = $('#itemsList');
  const p = state.project;
  const scan = state.scan;
  $('#dropZone').classList.toggle('has-items', p.items.length > 0);
  list.textContent = '';
  if (state.showContents && scan) {
    list.className = 'contents';
    const main = (p.main || '').toLowerCase();
    const also = new Set(p.also.map((a) => a.path.toLowerCase()));
    for (const e of scan.preview) {
      const li = el('li', { class: e.d ? 'dir' : e.p.toLowerCase() === main ? 'main' : also.has(e.p.toLowerCase()) ? 'also' : '' }, el('span', { text: e.d ? e.p + '/' : e.p }), el('span', { text: e.d ? 'carpeta vacía' : fmtSize(e.s) }));
      list.append(li);
    }
    if (scan.truncated) list.append(el('li', { class: 'more' }, el('span', { text: `… y más archivos (${plural(scan.files, 'archivo', 'archivos')} en total)` })));
    return;
  }
  list.className = 'items';
  p.items.forEach((item, i) => {
    const stats = scan && scan.perItem ? scan.perItem[i] : null;
    const missing = scan && scan.missing && scan.missing.includes(item.path);
    const isDir = item.kind === 'dir';
    const isProg = !isDir && /\.(exe|bat|cmd|ps1|msi|com)$/i.test(item.path);
    const isMainItem = !isDir && p.main && p.main.toLowerCase() === joinDest(item.dest, basename(item.path)).toLowerCase();
    const row = el('li', { class: 'item' + (missing ? ' missing' : '') });
    row.append(el('div', { class: 'item-ico' + (isDir ? ' dir' : isProg ? ' prog' : '') }, icon(isDir ? 'folder' : 'file')));
    const name = el('div', { class: 'item-name' }, el('span', { text: basename(item.path) }));
    if (isMainItem) name.append(el('span', { class: 'tag', text: 'Principal' }));
    if (missing) name.append(el('span', { class: 'tag red', text: 'No existe' }));
    row.append(el('div', { class: 'item-main' }, name, el('div', { class: 'item-path', title: item.path, text: '\u200e' + item.path })));
    const opts = el('div', { class: 'item-opts' });
    if (isDir) {
      const sel = el('select', { title: 'Cómo se coloca esta carpeta dentro del paquete', 'aria-label': 'Colocación de la carpeta' },
        el('option', { value: 'contents', text: 'Su contenido' }),
        el('option', { value: 'folder', text: 'La carpeta entera' }));
      sel.value = item.mode;
      sel.onchange = () => { item.mode = sel.value; changed({ rescan: true }); };
      opts.append(sel);
    }
    const destBtn = el('button', { class: 'item-dest', title: 'Subcarpeta de destino dentro del paquete', text: '/' + (item.dest || '') });
    destBtn.onclick = () => {
      const input = el('input', { type: 'text', value: item.dest || '', placeholder: 'subcarpeta', style: 'height:28px;width:140px;font-size:12px' });
      destBtn.replaceWith(input);
      input.focus();
      const commit = () => { item.dest = input.value.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''); changed({ rescan: true }); };
      input.onkeydown = (e) => { if (e.key === 'Enter') input.blur(); if (e.key === 'Escape') { input.value = item.dest || ''; input.blur(); } };
      input.onblur = commit;
    };
    opts.append(destBtn);
    const meta = el('div', { class: 'item-meta' }, stats ? [el('b', { text: fmtSize(stats.size) }), isDir ? plural(stats.files, 'archivo', 'archivos') : ''] : missing ? '' : '…');
    const rm = el('button', { class: 'icon-btn', title: 'Quitar', 'aria-label': 'Quitar ' + basename(item.path) }, icon('x'));
    rm.onclick = () => removeItem(i);
    opts.append(rm);
    row.append(meta, opts);
    list.append(row);
  });
  const more = el('li', { class: 'item-more', title: 'Añadir más archivos' }, icon('plus'), 'Suelta aquí más archivos o carpetas, o haz clic para elegirlos');
  more.onclick = () => $('#addFiles').click();
  list.append(more);
}
function joinDest(dest, name) {
  return [dest, name].filter(Boolean).join('/');
}

function renderCapsule() {
  const scan = state.scan;
  const cap = $('#capsule');
  cap.textContent = '';
  const legend = $('#legend');
  legend.textContent = '';
  $('#capsuleWrap').style.visibility = state.project.items.length ? 'visible' : 'hidden';
  $('#toggleContents').textContent = state.showContents ? 'Ver elementos añadidos' : 'Ver contenido';
  if (!scan) {
    $('#capSize').textContent = state.project.items.length ? '…' : '0 B';
    $('#capFiles').textContent = '';
    return;
  }
  $('#capSize').textContent = fmtSize(scan.size);
  $('#capFiles').textContent = `de contenido en ${plural(scan.files, 'archivo', 'archivos')}`;
  cap.append(el('div', { class: 'stub', title: 'Lanzador' }, icon('box')));
  for (const [key, label] of CATEGORIES) {
    const size = scan.categories[key];
    if (!size) continue;
    cap.append(el('div', { class: 'seg-part ' + key, style: `flex-grow:${Math.max(size / scan.size, 0.004)}`, title: `${label}: ${fmtSize(size)}` }));
    legend.append(el('li', {}, el('i', { style: `background:var(--c-${key})` }), label, el('em', { text: fmtSize(size) })));
  }
  const warn = $('#scanWarn');
  const msgs = [...(scan.missing || []).map((m) => 'No existe: ' + m), ...(scan.warnings || [])];
  warn.hidden = !msgs.length;
  warn.textContent = msgs.slice(0, 8).join('\n') + (msgs.length > 8 ? `\n… y ${msgs.length - 8} avisos más` : '');
}
$('#toggleContents').onclick = () => {
  state.showContents = !state.showContents;
  renderCreate();
};

let mainFilter = '';
function renderMainPick() {
  const box = $('#mainPick');
  box.textContent = '';
  const p = state.project;
  // bin/rg.exe added by the app is a command-line tool, not a program to open
  const list = state.scan ? state.scan.launchables.filter((l) => !l.bundled || l.archivePath.toLowerCase() === (p.main || '').toLowerCase()) : [];
  if (!list.length) {
    box.append(el('div', { class: 'main-empty', text: p.items.length ? 'No hay ningún .exe, .bat, .cmd, .ps1 ni .msi entre los archivos.' : 'Añade archivos para elegir cuál se abrirá.' }));
    return;
  }
  if (list.length > 7) {
    const f = el('input', { type: 'text', class: 'main-filter', placeholder: `Buscar entre ${list.length} programas`, value: mainFilter });
    f.oninput = () => { mainFilter = f.value; renderMainPick(); const n = $('#mainPick .main-filter'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); };
    box.append(f);
  }
  const q = mainFilter.toLowerCase();
  const shown = list.filter((l) => !q || l.archivePath.toLowerCase().includes(q) || l.archivePath.toLowerCase() === p.main.toLowerCase());
  for (const l of shown) {
    const sel = l.archivePath.toLowerCase() === (p.main || '').toLowerCase();
    const dir = l.archivePath.includes('/') ? dirname(l.archivePath) + '/' : '';
    const b = el('button', { class: 'main-opt', role: 'radio', 'aria-checked': String(sel), title: l.archivePath },
      icon('star'),
      el('span', { class: 'mo-name' }, basename(l.archivePath), dir ? el('small', { text: dir }) : null),
      el('span', { class: 'mo-size', text: fmtSize(l.size) }));
    b.onclick = () => {
      p.main = l.archivePath;
      p.also = p.also.filter((a) => a.path.toLowerCase() !== l.archivePath.toLowerCase());
      changed();
      refreshIconPreview();
    };
    box.append(b);
  }
  renderAlso();
}

/* ------- files opened at the same time as the main program */

const ALSO_SHOW = [['normal', 'Ventana normal'], ['min', 'Minimizada'], ['hidden', 'Oculta']];

function packageFiles() {
  const s = state.scan;
  if (!s) return [];
  const launch = new Set(s.launchables.filter((l) => !l.bundled).map((l) => l.archivePath.toLowerCase()));
  const all = s.preview.filter((e) => !e.d).map((e) => ({ archivePath: e.p, size: e.s, launch: launch.has(e.p.toLowerCase()) }));
  // programs and scripts first, then everything else
  return [...all.filter((f) => f.launch), ...all.filter((f) => !f.launch)];
}

/** Folders of the package, for the working folder of each extra file. */
function packageDirs() {
  const s = state.scan;
  const dirs = new Set();
  if (s) {
    for (const e of s.preview) {
      const parts = e.p.split('/');
      for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
      if (e.d) dirs.add(e.p.replace(/\/+$/, ''));
    }
  }
  return [...dirs].sort((x, y) => x.localeCompare(y));
}

const alsoOpen = new Set();

function renderAlso() {
  const p = state.project;
  const list = $('#alsoList');
  list.textContent = '';
  const known = state.scan && !state.scan.truncated ? new Set(state.scan.preview.map((e) => e.p.toLowerCase())) : null;
  const dirs = packageDirs();
  p.also.forEach((a, i) => {
    a.args = a.args || '';
    a.workdir = a.workdir || '';
    const dir = a.path.includes('/') ? dirname(a.path) + '/' : '';
    const missing = known && !known.has(a.path.toLowerCase());
    const sel = el('select', { 'aria-label': 'Cómo se abre ' + basename(a.path), title: 'Cómo se abre' });
    for (const [v, t] of ALSO_SHOW) sel.append(el('option', { value: v, text: t }));
    sel.value = a.show || 'normal';
    sel.onchange = () => { a.show = sel.value; changed(); };
    const key = a.path.toLowerCase();
    const open = alsoOpen.has(key);
    const more = el('button', { class: 'icon-btn ar-more' + (a.args || a.workdir ? ' set' : ''), title: 'Argumentos y carpeta de trabajo', 'aria-label': 'Argumentos y carpeta de trabajo de ' + basename(a.path), 'aria-expanded': String(open) }, icon('sliders'));
    more.onclick = () => { open ? alsoOpen.delete(key) : alsoOpen.add(key); renderAlso(); };
    const rm = el('button', { class: 'icon-btn', title: 'No abrirlo a la vez', 'aria-label': 'Quitar ' + basename(a.path) }, icon('x'));
    rm.onclick = () => { p.also.splice(i, 1); alsoOpen.delete(key); changed(); };
    const wdLabel = a.workdir === '.' ? 'raíz del paquete' : a.workdir;
    const summary = [a.workdir ? 'en ' + wdLabel : '', a.args].filter(Boolean).join('  ·  ');
    const row = el('div', { class: 'also-row', title: a.path },
      icon('play'),
      el('span', { class: 'ar-name' }, basename(a.path),
        missing ? el('small', { class: 'ar-missing', text: 'Ya no está en el paquete' })
          : summary && !open ? el('small', { class: 'ar-summary', text: summary })
          : dir ? el('small', { text: dir }) : null),
      sel, more, rm);
    const wrap = el('div', { class: 'also-item' + (open ? ' open' : '') }, row);
    if (open) {
      const argsIn = el('input', { type: 'text', class: 'ar-args', spellcheck: 'false', placeholder: /\.ps1$/i.test(a.path) ? '-Opcion "%EXEMERGER_DIR%\\carpeta\\archivo"' : 'p. ej. --modo rapido', value: a.args });
      argsIn.oninput = () => { a.args = argsIn.value; persistDraft(); renderTitle(); };
      argsIn.onchange = () => changed();
      const wd = el('select', { class: 'ar-workdir' });
      wd.append(el('option', { value: '', text: 'Su propia carpeta' + (dir ? ` (${dir.replace(/\/$/, '')})` : '') }));
      wd.append(el('option', { value: '.', text: 'La raíz del paquete' }));
      for (const d of dirs) wd.append(el('option', { value: d, text: d }));
      if (a.workdir && a.workdir !== '.' && !dirs.includes(a.workdir)) wd.append(el('option', { value: a.workdir, text: a.workdir + ' (no existe)' }));
      wd.value = a.workdir;
      wd.onchange = () => { a.workdir = wd.value; changed(); };
      wrap.append(el('div', { class: 'ar-details' },
        el('label', { class: 'field' }, el('span', { text: 'Argumentos' }), argsIn),
        el('label', { class: 'field' }, el('span', { text: 'Carpeta de trabajo' }), wd),
        el('p', { class: 'field-help', text: '%EXEMERGER_DIR% es la carpeta donde se extrae todo; úsalo para pasar rutas de archivos del paquete.' })));
    }
    list.append(wrap);
  });
  const free = packageFiles().filter((f) => f.archivePath.toLowerCase() !== (p.main || '').toLowerCase() && !p.also.some((a) => a.path.toLowerCase() === f.archivePath.toLowerCase()));
  const add = $('#alsoAdd');
  add.disabled = !free.length || p.also.length >= 32;
  add.title = !p.items.length ? 'Primero añade archivos' : !free.length ? 'No hay más archivos en el paquete' : '';
  if (!$('#alsoPicker').hidden) renderAlsoOptions();
}

function renderAlsoOptions() {
  const p = state.project;
  const box = $('#alsoOptions');
  box.textContent = '';
  const q = $('#alsoSearch').value.trim().toLowerCase();
  const taken = new Set([(p.main || '').toLowerCase(), ...p.also.map((a) => a.path.toLowerCase())]);
  const pool = packageFiles().filter((f) => !taken.has(f.archivePath.toLowerCase()));
  const shown = (q ? pool.filter((f) => f.archivePath.toLowerCase().includes(q)) : pool.filter((f) => f.launch)).slice(0, 80);
  for (const f of shown) {
    const b = el('button', { class: 'also-opt', role: 'option', type: 'button', title: f.archivePath }, el('span', { text: f.archivePath }), el('span', { text: fmtSize(f.size) }));
    b.onclick = () => {
      p.also.push({ path: f.archivePath, show: 'normal' });
      closeAlsoPicker();
      changed();
      toast(basename(f.archivePath) + ' se abrirá a la vez que el programa principal');
    };
    box.append(b);
  }
  const others = pool.length - shown.length;
  if (!shown.length) box.append(el('div', { class: 'also-hint', text: q ? 'Ningún archivo coincide.' : 'No hay más programas ni scripts. Escribe para buscar entre todos los archivos.' }));
  else if (!q && others > 0) box.append(el('div', { class: 'also-hint', text: `Escribe para buscar entre los ${plural(others, 'demás archivo', 'demás archivos')} (documentos, imágenes…).` }));
}

function closeAlsoPicker() {
  $('#alsoPicker').hidden = true;
  $('#alsoAdd').hidden = false;
}

$('#alsoAdd').onclick = () => {
  $('#alsoPicker').hidden = false;
  $('#alsoAdd').hidden = true;
  $('#alsoSearch').value = '';
  renderAlsoOptions();
  $('#alsoSearch').focus();
};
$('#alsoSearch').oninput = renderAlsoOptions;
$('#alsoSearch').onkeydown = (e) => {
  if (e.key === 'Escape') { e.stopPropagation(); closeAlsoPicker(); $('#alsoAdd').focus(); }
  if (e.key === 'Enter') { const first = $('#alsoOptions .also-opt'); if (first) first.click(); }
  if (e.key === 'ArrowDown') { e.preventDefault(); const first = $('#alsoOptions .also-opt'); if (first) first.focus(); }
};
$('#alsoPicker').addEventListener('focusout', (e) => {
  if (!$('#alsoPicker').contains(e.relatedTarget)) setTimeout(() => { if (!$('#alsoPicker').contains(document.activeElement)) closeAlsoPicker(); }, 0);
});

function currentPreset() {
  const b = state.project.behavior;
  for (const [k, v] of Object.entries(PRESETS)) {
    if (Object.entries(v).every(([kk, vv]) => b[kk] === vv)) return k;
  }
  return 'custom';
}

function renderBehavior() {
  const p = state.project;
  const b = p.behavior;
  const preset = currentPreset();
  $$('#presets button').forEach((btn) => btn.setAttribute('aria-checked', String(btn.dataset.preset === preset)));
  $('#fDir').value = b.dir;
  $('#fFolder').value = b.folder;
  $('#fFolderLabel').textContent = b.dir === 'custom' ? 'Ruta completa' : 'Nombre de la carpeta';
  $('#fFolder').placeholder = b.dir === 'custom' ? '%LOCALAPPDATA%\\MiPrograma' : safeFileName(effectiveName());
  $('#fMode').value = b.mode;
  $('#fShow').value = b.show;
  $('#fCwd').value = b.workdir;
  $('#fUnique').checked = b.unique;
  $('#fWait').checked = b.wait;
  $('#fCleanup').checked = b.cleanup;
  $('#fCleanup').closest('.check').classList.toggle('disabled', !b.wait);
  $('#fPassArgs').checked = b.passArgs;
  $('#fProgress').checked = b.progress;
  $('#fErrors').checked = b.errors;
  $('#fArgs').value = b.args;
  const dn = p.engine === 'dotnet';
  $('#grpBehavior').classList.toggle('disabled', dn);
  $('#dotnetBehaviorNote').hidden = !dn;
  $('#dnFolderName').textContent = b.folder || safeFileName(effectiveName());
}

$$('#presets button').forEach(
  (btn) =>
    (btn.onclick = () => {
      Object.assign(state.project.behavior, PRESETS[btn.dataset.preset]);
      changed();
    })
);
const bindB = (id, key, prop = 'value') => {
  const n = $(id);
  n.addEventListener(prop === 'checked' ? 'change' : 'input', () => {
    state.project.behavior[key] = n[prop];
    if (key === 'wait' && !n.checked) state.project.behavior.cleanup = false;
    if (key === 'unique' && n.checked && !state.project.behavior.wait) {
      state.project.behavior.wait = true;
      state.project.behavior.cleanup = true;
      toast('Carpeta distinta en cada ejecución: se borrará al cerrar el programa para no llenar el disco.');
    }
    changed();
  });
};
bindB('#fDir', 'dir');
bindB('#fFolder', 'folder');
bindB('#fMode', 'mode');
bindB('#fShow', 'show');
bindB('#fCwd', 'workdir');
bindB('#fUnique', 'unique', 'checked');
bindB('#fWait', 'wait', 'checked');
bindB('#fCleanup', 'cleanup', 'checked');
bindB('#fPassArgs', 'passArgs', 'checked');
bindB('#fProgress', 'progress', 'checked');
bindB('#fErrors', 'errors', 'checked');
bindB('#fArgs', 'args');

/* ------- identity */

function renderIdentity() {
  const p = state.project;
  $$('input[name="iconSrc"]').forEach((r) => (r.checked = r.value === p.icon.source));
  $('#iconFileLabel').textContent = p.icon.path ? basename(p.icon.path) : 'Elegir imagen o .ico…';
  $('#iconFileLabel').title = p.icon.path || '';
  setVal('#fName', p.name);
  $('#fName').placeholder = effectiveName();
  setVal('#fCompany', p.version.company);
  setVal('#fDesc', p.version.description);
  $('#fDesc').placeholder = p.name || effectiveName();
  setVal('#fVer', p.version.fileVersion);
  setVal('#fPVer', p.version.productVersion);
  setVal('#fCopy', p.version.copyright);
  $('#fVer').classList.toggle('invalid', !validVersion(p.version.fileVersion));
  $('#fPVer').classList.toggle('invalid', !!p.version.productVersion && !validVersion(p.version.productVersion));
  $('#fAdmin').checked = p.admin;
  $('#fRg').checked = p.includeRg !== false;
  $('#fLevel').value = p.compressionLevel;
  $('#fLevelOut').textContent = ['Sin comprimir', 'Mínima', 'Baja', 'Baja', 'Media', 'Media', 'Normal', 'Alta', 'Alta', 'Máxima'][p.compressionLevel];
  if (document.activeElement !== $('#fExcludes')) $('#fExcludes').value = p.excludes.join('\n');
}
function setVal(sel, v) {
  const n = $(sel);
  if (document.activeElement !== n) n.value = v || '';
}
function validVersion(v) {
  if (!v) return true;
  const parts = String(v).split('.');
  return parts.length <= 4 && parts.every((x) => /^\d+$/.test(x) && Number(x) <= 65535);
}

$('#fName').addEventListener('input', (e) => { state.project.name = e.target.value; changed(); });
const bindV = (id, key) => $(id).addEventListener('input', (e) => { state.project.version[key] = e.target.value.trim(); changed(); });
bindV('#fCompany', 'company');
bindV('#fDesc', 'description');
bindV('#fVer', 'fileVersion');
bindV('#fPVer', 'productVersion');
bindV('#fCopy', 'copyright');
$('#fAdmin').addEventListener('change', (e) => { state.project.admin = e.target.checked; changed(); });
$('#fRg').addEventListener('change', (e) => { state.project.includeRg = e.target.checked; changed({ rescan: true }); });
$('#fLevel').addEventListener('input', (e) => { state.project.compressionLevel = Number(e.target.value); changed(); });
$('#fExcludes').addEventListener('input', (e) => {
  state.project.excludes = e.target.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  changed({ rescan: true });
});

async function pickIconFile() {
  const paths = await safe(() =>
    api.call('dialog:open', { title: 'Elegir icono', filters: [{ name: 'Iconos e imágenes', extensions: ['ico', 'png', 'jpg', 'jpeg', 'bmp', 'exe', 'dll'] }] })
  );
  if (paths && paths[0]) {
    state.project.icon = { source: 'file', path: paths[0] };
    changed();
    refreshIconPreview();
    return true;
  }
  return false;
}
$$('input[name="iconSrc"]').forEach(
  (r) =>
    (r.onchange = async () => {
      if (r.value === 'file' && !state.project.icon.path) {
        if (!(await pickIconFile())) return renderIdentity();
      } else {
        state.project.icon.source = r.value;
        changed();
        refreshIconPreview();
      }
    })
);
$('#iconFileLabel').addEventListener('click', (e) => {
  if (state.project.icon.source === 'file' && state.project.icon.path) {
    e.preventDefault();
    pickIconFile();
  }
});
$('#iconTile').onclick = pickIconFile;

let iconSeq = 0;
async function refreshIconPreview() {
  const seq = ++iconSeq;
  const p = state.project;
  const img = $('#iconImg');
  let src = null;
  if (p.icon.source !== 'none' && (p.icon.source === 'file' ? p.icon.path : p.main)) {
    try {
      src = await api.call('icon:preview', { icon: p.icon, items: p.items, excludes: p.excludes, main: p.main });
    } catch (e) {
      if (p.icon.source === 'file') toast(e.message, { error: true });
    }
  }
  if (seq !== iconSeq) return;
  if (src) img.src = src;
  else img.removeAttribute('src');
  $('#iconPlaceholder').hidden = !!src;
}

/* ------- action bar */

function renderActionBar() {
  const p = state.project;
  $('#outPath').textContent = '\u200e' + (p.output || 'Elige dónde guardar');
  $('#outPath').title = p.output;
  $$('#engineSeg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.engine === p.engine)));
  const sel = $('#fArch');
  const arches = p.engine === 'dotnet' ? ['x64', 'x86', 'arm64'] : (state.info ? state.info.stubs : ['x64']);
  sel.textContent = '';
  for (const a of arches) sel.append(el('option', { value: a, text: ARCH_LABELS[a] }));
  sel.value = arches.includes(p.arch) ? p.arch : arches[0];
  const ready = p.items.length && p.main && p.output && validVersion(p.version.fileVersion) && (!p.version.productVersion || validVersion(p.version.productVersion));
  $('#buildBtn').disabled = !ready || state.building;
}
$('#outPath').onclick = async () => {
  const p = state.project;
  const f = await safe(() => api.call('dialog:save', { title: 'Guardar ejecutable como', defaultPath: p.output || safeFileName(effectiveName()) + '.exe' }));
  if (f) {
    p.output = /\.exe$/i.test(f) ? f : f + '.exe';
    p.outputAuto = stripExt(basename(p.output)) === safeFileName(effectiveName());
    changed();
  }
};
$$('#engineSeg button').forEach(
  (b) =>
    (b.onclick = () => {
      state.project.engine = b.dataset.engine;
      changed();
      if (b.dataset.engine === 'dotnet') ensureDotnetHint();
    })
);
$('#fArch').onchange = (e) => { state.project.arch = e.target.value; changed(); };

async function ensureDotnetHint() {
  const det = state.dotnet || (await safe(() => api.call('dotnet:detect')));
  state.dotnet = det;
  if (det && !det.found) toast('El motor .NET necesita el SDK de .NET.', { action: { label: 'Instalarlo', run: () => showView('dotnet') } });
}

function renderCreate() {
  renderTitle();
  renderItems();
  renderCapsule();
  renderMainPick();
  renderBehavior();
  renderIdentity();
  renderActionBar();
  const scan = state.scan;
  $('#filesSub').textContent = state.project.items.length
    ? `${plural(state.project.items.length, 'elemento añadido', 'elementos añadidos')}. Arrastra más cuando quieras.`
    : 'Todo lo que añadas viajará dentro del ejecutable.';
  if (scan && scan.missing && scan.missing.length) $('#filesSub').textContent += ' Hay elementos que ya no existen.';
}

/* ------- project menu */

const menu = $('#projectMenu');
$('#projectMenuBtn').onclick = async (e) => {
  e.stopPropagation();
  if (!menu.hidden) return (menu.hidden = true);
  const recent = await safe(() => api.call('project:recent'));
  const box = $('#recentList');
  box.textContent = '';
  if (recent && recent.length) {
    box.append(el('p', { text: 'Recientes' }));
    for (const r of recent.slice(0, 6)) {
      const b = el('button', { role: 'menuitem', title: r }, icon('file'), el('span', { text: basename(r) }));
      b.onclick = () => { menu.hidden = true; openProject(r); };
      box.append(b);
    }
  }
  menu.hidden = false;
};
document.addEventListener('click', (e) => {
  if (!menu.hidden && !e.target.closest('.menu-wrap')) menu.hidden = true;
});
menu.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  menu.hidden = true;
  ({ new: newProject, open: () => openProject(), save: () => saveProject(false), saveas: () => saveProject(true), import: () => importPackage(), extract: () => pickAndExtract() })[b.dataset.act]();
});

async function pickAndExtract() {
  const p = await safe(() => api.call('dialog:open', { title: 'Ejecutable del que extraer los archivos', filters: [{ name: 'Ejecutable', extensions: ['exe', 'dll'] }] }));
  if (p && p[0]) extractFrom(p[0]);
}

function newProject() {
  if (isDirty() && !confirmDiscard()) return;
  state.project = defaultProject();
  state.projectPath = '';
  state.saved = snapshot();
  state.scan = null;
  state.showContents = false;
  changed();
  refreshIconPreview();
  showView('create');
}
let discardArmed = 0;
function confirmDiscard() {
  // second press within 4 s confirms (no blocking dialogs)
  if (Date.now() - discardArmed < 4000) return true;
  discardArmed = Date.now();
  toast('Hay cambios sin guardar. Repite la acción para descartarlos.');
  return false;
}

function loadProject(project, projectPath = '') {
  state.project = mergeProject(project);
  state.projectPath = projectPath;
  state.saved = projectPath ? snapshot() : '';
  state.scan = null;
  state.showContents = false;
  mainFilter = '';
  changed({ rescan: true });
  refreshIconPreview();
  showView('create');
}

async function openProject(file) {
  if (isDirty() && !confirmDiscard()) return;
  const r = await safe(() => api.call('project:open', file), 'No se pudo abrir el proyecto');
  if (!r) return;
  loadProject(r.project, r.path);
  toast('Proyecto abierto: ' + basename(r.path));
}

async function saveProject(asNew) {
  const r = await safe(() => api.call('project:save', state.project, asNew ? '' : state.projectPath));
  if (!r) return;
  state.projectPath = r;
  state.saved = snapshot();
  persistDraft();
  renderTitle();
  toast('Proyecto guardado');
}

async function importPackage(file, replace) {
  if (!file) {
    const paths = await safe(() =>
      api.call('dialog:open', { title: 'Importar ejecutable o installer.zip', filters: [{ name: 'Ejecutable o zip', extensions: ['exe', 'zip'] }] })
    );
    if (!paths || !paths[0]) return;
    file = paths[0];
  }
  toast('Extrayendo ' + basename(file) + '…');
  const r = await safe(() => api.call('import:package', file), 'No se pudo importar');
  if (r && !r.files) return toast('No hay archivos dentro de ' + basename(file), { error: true });
  if (!r) return;
  const p = replace || !state.project.items.length ? defaultProject() : state.project;
  if (replace || !state.project.items.length) {
    p.items = r.items;
    if (r.config) {
      const c = r.config;
      p.name = c.name || r.name;
      p.main = c.main;
      p.also = (c.also || []).map((a) => ({ path: a.path, show: a.show, args: a.args || '', workdir: a.workdir || '' }));
      Object.assign(p.behavior, {
        dir: c.dir, folder: c.folder, mode: c.mode, unique: c.unique, wait: c.wait, cleanup: c.cleanup,
        passArgs: c.passArgs, args: c.args, show: c.show, workdir: c.workdir || 'package', progress: c.progress, errors: c.errors,
      });
      if (r.icon) p.icon = { source: 'file', path: r.icon };
      if (r.peArch) p.arch = r.peArch;
    } else {
      p.name = r.name === 'installer' ? '' : r.name;
      p.main = '';
      if (r.icon) p.icon = { source: 'file', path: r.icon };
    }
    loadProject(p, '');
  } else {
    state.project.items.push(...r.items);
    changed({ rescan: true });
  }
  toast(`${plural(r.files, 'archivo importado', 'archivos importados')}`);
}

/* ------- build */

const PHASES = {
  scan: 'Leyendo archivos…',
  resources: 'Aplicando icono y datos del archivo…',
  pack: 'Comprimiendo y empaquetando…',
  compile: 'Compilando con dotnet publish (puede tardar un minuto)…',
  finish: 'Guardando el ejecutable…',
};

function openSheet(mode) {
  $('#sheet').hidden = false;
  $('#sheetRun').hidden = mode !== 'run';
  $('#sheetDone').hidden = mode !== 'done';
  $('#sheetError').hidden = mode !== 'error';
}
function closeSheet() {
  $('#sheet').hidden = true;
}

api.on('build:progress', (p) => {
  if ($('#sheetRun').hidden) return;
  $('#sheetPhase').textContent = PHASES[p.phase] || '…';
  const bar = $('#sheetBar').parentElement;
  const indet = p.phase === 'compile' || p.phase === 'scan' || p.phase === 'resources';
  bar.classList.toggle('indeterminate', indet);
  if (!indet) $('#sheetBar').style.width = (p.total ? Math.min(100, (p.done / p.total) * 100) : 0) + '%';
  else $('#sheetBar').style.width = '';
  $('#sheetBytes').textContent = p.phase === 'pack' && p.total > 1 ? `${fmtSize(p.done)} de ${fmtSize(p.total)}` : '';
});
api.on('build:log', (line) => {
  const log = $('#sheetLog');
  log.hidden = false;
  log.textContent = (log.textContent + '\n' + line).split('\n').slice(-200).join('\n').trim();
  log.scrollTop = log.scrollHeight;
});

async function build(projectOverride) {
  if (state.building) return;
  const project = projectOverride || state.project;
  if (!projectOverride) {
    if (!project.items.length) return toast('Añade primero los archivos de tu programa.', { error: true });
    if (!project.main) return toast('Elige el programa principal.', { error: true });
  }
  if (project.engine === 'dotnet') {
    const det = await safe(() => api.call('dotnet:detect'));
    state.dotnet = det;
    if (!det || !det.found) {
      toast('Para usar el motor .NET hace falta el SDK de .NET.', { error: true, action: { label: 'Instalarlo', run: () => showView('dotnet') } });
      return;
    }
  }
  state.building = true;
  renderActionBar();
  $('#sheetTitle').textContent = 'Creando ' + safeFileName(project.name || effectiveName()) + '.exe';
  $('#sheetPhase').textContent = PHASES.scan;
  $('#sheetBar').style.width = '0';
  $('#sheetBar').parentElement.classList.add('indeterminate');
  $('#sheetBytes').textContent = '';
  $('#sheetLog').textContent = '';
  $('#sheetLog').hidden = true;
  $('#sheetCancel').disabled = false;
  openSheet('run');
  try {
    const r = await api.call('build:start', project);
    state.lastResult = r;
    showDone(r);
  } catch (e) {
    if (e.cancelled) {
      closeSheet();
      toast('Creación cancelada');
    } else {
      $('#errText').textContent = e.message;
      openSheet('error');
    }
  } finally {
    state.building = false;
    renderActionBar();
  }
}

function showDone(r) {
  $('#doneTitle').textContent = basename(r.output) + ' está listo';
  $('#donePath').textContent = r.output;
  const stats = $('#doneStats');
  stats.textContent = '';
  for (const [k, v] of [
    ['Tamaño final', fmtSize(r.size)],
    ['Archivos dentro', nf0.format(r.files)],
    [r.engine === 'dotnet' ? 'Motor' : 'Contenido original', r.engine === 'dotnet' ? '.NET ' + r.arch : fmtSize(r.inputSize)],
    ['Tiempo', nf1.format(r.seconds) + ' s'],
  ]) stats.append(el('div', {}, el('dt', { text: k }), el('dd', { text: v })));
  const w = $('#doneWarn');
  w.hidden = !(r.warnings && r.warnings.length);
  w.textContent = (r.warnings || []).slice(0, 6).join('\n');
  openSheet('done');
  $('#doneRun').focus();
}

$('#buildBtn').onclick = () => build();
$('#sheetCancel').onclick = () => {
  $('#sheetCancel').disabled = true;
  $('#sheetPhase').textContent = 'Cancelando…';
  api.call('build:cancel');
};
$('#doneClose').onclick = closeSheet;
$('#errClose').onclick = closeSheet;
$('#doneReveal').onclick = () => state.lastResult && api.call('shell:reveal', state.lastResult.output);
$('#doneRun').onclick = () => {
  if (!state.lastResult) return;
  api.call('shell:run', state.lastResult.output);
  toast('Abriendo ' + basename(state.lastResult.output) + '…');
};
$('#sheet').addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#sheetRun').hidden) closeSheet();
});

/* ================================================================= BATCH */

function batchOutDir() {
  return state.batchOut || outputDir();
}

async function addBatchPaths(paths) {
  if (!paths || !paths.length) return;
  const kinds = await api.call('fs:kinds', paths);
  for (const k of kinds) {
    if (state.batch.some((j) => j.path.toLowerCase() === k.path.toLowerCase())) continue;
    if (k.kind === 'dir') {
      const job = { kind: 'dir', path: k.path, name: basename(k.path), main: '', launchables: [], files: 0, size: 0, state: 'scanning' };
      state.batch.push(job);
      renderBatch();
      api
        .call('batch:guess', k.path)
        .then((g) => Object.assign(job, { main: g.main, launchables: g.launchables, files: g.files, size: g.size, state: g.main ? 'ready' : 'nomain' }))
        .catch((e) => Object.assign(job, { state: 'error', error: e.message }))
        .finally(renderBatch);
    } else if (k.kind === 'file' && /\.exmproj$/i.test(k.path)) {
      try {
        const project = mergeProject(await api.call('project:read', k.path));
        state.batch.push({ kind: 'project', path: k.path, name: project.name || stripExt(basename(k.path)), project, main: project.main, launchables: [project.main], files: project.items.length, state: 'ready' });
      } catch (e) {
        toast(e.message, { error: true });
      }
    } else {
      toast(basename(k.path) + ': solo se admiten carpetas y proyectos .exmproj', { error: true });
    }
  }
  renderBatch();
}

function renderBatch() {
  $('#batchOut').textContent = '\u200e' + batchOutDir();
  const body = $('#batchBody');
  body.textContent = '';
  $('#batchEmpty').hidden = state.batch.length > 0;
  $('#batchTable').hidden = !state.batch.length;
  state.batch.forEach((job, i) => {
    const tr = el('tr');
    tr.append(el('td', {}, el('div', { style: 'font-weight:600', text: job.name }), el('div', { class: 'sub', title: job.path, text: '\u200e' + job.path })));
    const mainTd = el('td');
    if (job.kind === 'dir' && job.launchables.length) {
      const sel = el('select', { 'aria-label': 'Programa principal de ' + job.name });
      for (const l of job.launchables) sel.append(el('option', { value: l, text: l }));
      sel.value = job.main;
      sel.onchange = () => (job.main = sel.value);
      mainTd.append(sel);
    } else mainTd.append(el('span', { class: 'muted', text: job.kind === 'project' ? job.main || '—' : job.state === 'scanning' ? 'Buscando…' : 'Sin programas' }));
    tr.append(mainTd);
    tr.append(el('td', { class: 'muted', text: job.kind === 'project' ? 'Proyecto guardado' : job.size ? `${fmtSize(job.size)}, ${plural(job.files, 'archivo', 'archivos')}` : '' }));
    const st = el('td');
    if (job.state === 'running') st.append(el('div', { class: 'mini-bar' }, el('i', { style: `width:${job.progress || 0}%` })));
    else if (job.state === 'done') {
      const a = el('button', { class: 'link state done', title: job.output }, icon('check'), 'Creado');
      a.onclick = () => api.call('shell:reveal', job.output);
      st.append(a);
    } else if (job.state === 'error') st.append(el('span', { class: 'state error', title: job.error }, icon('alert'), 'Error'));
    else if (job.state === 'nomain') st.append(el('span', { class: 'state error' }, 'Sin .exe'));
    else if (job.state === 'cancelled') st.append(el('span', { class: 'state muted' }, 'Cancelado'));
    else st.append(el('span', { class: 'state muted', text: job.state === 'scanning' ? '…' : 'En cola' }));
    if (job.error && job.state === 'error') st.append(el('div', { class: 'sub', style: 'direction:ltr;white-space:normal;max-width:240px', text: job.error.split('\n')[0] }));
    tr.append(st);
    const rm = el('button', { class: 'icon-btn', title: 'Quitar de la lista' }, icon('x'));
    rm.onclick = () => { state.batch.splice(i, 1); renderBatch(); };
    rm.disabled = state.building;
    tr.append(el('td', {}, rm));
    body.append(tr);
  });
  const ready = state.batch.filter((j) => j.main && j.state !== 'scanning').length;
  $('#batchSummary').textContent = state.batch.length ? `${plural(ready, 'ejecutable listo', 'ejecutables listos')} para crear en ${batchOutDir()}` : '';
  $('#batchRun').disabled = !ready || state.building;
  $('#batchRun').textContent = '';
  $('#batchRun').append(icon('layers'), state.building ? 'Creando…' : 'Crear todos');
}

$('#batchAddFolders').onclick = async () => addBatchPaths(await safe(() => api.call('dialog:open', { title: 'Añadir carpetas', folders: true, multi: true })));
$('#batchAddProjects').onclick = async () =>
  addBatchPaths(await safe(() => api.call('dialog:open', { title: 'Añadir proyectos', multi: true, filters: [{ name: 'Proyecto', extensions: ['exmproj'] }] })));
$('#batchClear').onclick = () => { if (!state.building) { state.batch = []; renderBatch(); } };
$('#batchOut').onclick = async () => {
  const d = await safe(() => api.call('dialog:open', { title: 'Carpeta de salida', folders: true }));
  if (d && d[0]) { state.batchOut = d[0]; renderBatch(); }
};
setupDrop($('#batchDrop'), addBatchPaths);

api.on('batch:job', ({ index, state: st, result, error }) => {
  const job = state.batchRunning && state.batchRunning[index];
  if (!job) return;
  job.state = st;
  if (result) job.output = result.output;
  if (error) job.error = error;
  renderBatch();
});
api.on('batch:progress', ({ index, phase, done, total }) => {
  const job = state.batchRunning && state.batchRunning[index];
  if (!job) return;
  job.progress = phase === 'pack' && total ? (done / total) * 90 : phase === 'finish' ? 100 : job.progress || 4;
  const bar = $$('#batchBody tr')[state.batch.indexOf(job)];
  const fill = bar && bar.querySelector('.mini-bar i');
  if (fill) fill.style.width = job.progress + '%';
});

$('#batchRun').onclick = async () => {
  if (state.building) return;
  const base = state.project;
  const outDir = batchOutDir();
  const jobs = state.batch.filter((j) => j.main && j.state !== 'scanning');
  const payload = jobs.map((job) => {
    let project;
    if (job.kind === 'project') project = { ...job.project };
    else {
      project = defaultProject();
      project.items = [{ path: job.path, kind: 'dir', mode: 'contents', dest: '' }];
      project.name = job.name;
      project.main = job.main;
      project.engine = base.engine;
      project.arch = base.arch;
      project.behavior = { ...base.behavior, folder: base.behavior.dir === 'custom' ? base.behavior.folder : '' };
      project.admin = base.admin;
      project.includeRg = base.includeRg;
      project.compressionLevel = base.compressionLevel;
      project.excludes = base.excludes;
      project.version = { ...defaultProject().version, company: base.version.company, copyright: base.version.copyright };
      project.icon = $('#batchIcon').checked ? { source: 'main', path: '' } : { ...base.icon, source: base.icon.source === 'main' ? 'none' : base.icon.source };
      project.dotnet = { ...base.dotnet };
    }
    project.output = `${outDir}\\${safeFileName(project.name || job.name)}.exe`;
    job.state = 'queued';
    job.progress = 0;
    job.error = '';
    return { project };
  });
  state.batchRunning = jobs;
  state.building = true;
  renderBatch();
  const results = await safe(() => api.call('batch:start', payload));
  state.building = false;
  state.batchRunning = null;
  renderBatch();
  renderActionBar();
  if (results) {
    const ok = results.filter((r) => r.ok).length;
    toast(`${plural(ok, 'ejecutable creado', 'ejecutables creados')}${ok < results.length ? `, ${results.length - ok} con error` : ''}`, { error: ok < results.length });
  }
};

/* =============================================================== HISTORY */

async function renderHistory() {
  const list = await safe(() => api.call('history:list'));
  const ul = $('#historyList');
  ul.textContent = '';
  $('#historyEmpty').hidden = !!(list && list.length);
  $('#historyClear').disabled = !(list && list.length);
  if (!list) return;
  const exists = await Promise.all(list.map((h) => api.call('fs:exists', h.output).catch(() => false)));
  list.forEach((h, i) => {
    const li = el('li', { class: 'h-item' });
    const hico = el('div', { class: 'h-ico' + (exists[i] ? '' : ' missing') }, icon('box'));
    if (exists[i]) {
      api.call('icon:preview', { icon: { source: 'file', path: h.output } }).then((src) => {
        if (src) { hico.textContent = ''; hico.classList.add('has-img'); hico.append(el('img', { src, alt: '' })); }
      }).catch(() => {});
    }
    li.append(hico);
    const name = el('div', { class: 'h-name' }, h.name);
    if (!exists[i]) name.append(el('span', { class: 'tag red', text: 'Ya no está en disco' }));
    name.append(el('span', { class: 'tag blue', text: (h.engine === 'dotnet' ? '.NET ' : '') + (ARCH_LABELS[h.arch] || h.arch) }));
    li.append(
      el('div', { style: 'min-width:0' }, name, el('div', { class: 'h-path', title: h.output, text: '\u200e' + h.output }),
        el('div', { class: 'h-facts' }, el('span', { text: fmtDate(h.date) }), el('span', { text: fmtSize(h.size) }), el('span', { text: plural(h.files, 'archivo', 'archivos') })))
    );
    const acts = el('div', { class: 'h-actions' });
    const mk = (label, ic, fn, title) => {
      const b = el('button', { class: 'btn', title: title || label }, ic ? icon(ic) : null, label);
      b.onclick = fn;
      return b;
    };
    if (exists[i]) {
      acts.append(mk('Probar', 'play', () => { api.call('shell:run', h.output); toast('Abriendo ' + basename(h.output) + '…'); }));
      acts.append(mk('', 'reveal', () => api.call('shell:reveal', h.output), 'Mostrar en la carpeta'));
      acts.append(mk('', 'download', () => extractFrom(h.output), 'Extraer sus archivos…'));
    }
    acts.append(mk('Editar', 'open', () => loadProject(h.project, ''), 'Cargar su configuración en Crear'));
    acts.append(mk('Volver a crear', 'refresh', () => { showView('create'); build(mergeProject(h.project)); }));
    const rm = el('button', { class: 'icon-btn', title: 'Quitar del historial' }, icon('x'));
    rm.onclick = async () => { await api.call('history:remove', h.id); renderHistory(); };
    acts.append(rm);
    li.append(acts);
    ul.append(li);
  });
}
$('#historyClear').onclick = async () => {
  await api.call('history:clear');
  renderHistory();
};

/* =============================================================== INSPECT */

async function extractFrom(file) {
  const d = await safe(() => api.call('dialog:open', { title: 'Carpeta donde extraer los archivos de ' + basename(file), folders: true }));
  if (!d || !d[0]) return;
  toast('Extrayendo archivos de ' + basename(file) + '…');
  const res = await safe(() => api.call('extract:package', file, d[0]), 'No se pudo extraer');
  if (res) {
    toast(plural(res.files, 'archivo extraído', 'archivos extraídos') + ' en ' + basename(d[0]));
    api.call('shell:open', d[0]);
  }
}

async function inspect(file) {
  if (!file) return;
  showView('inspect');
  const box = $('#inspectResult');
  $('#inspectEmpty').hidden = true;
  box.hidden = false;
  box.textContent = '';
  box.append(el('p', { class: 'muted', text: 'Leyendo ' + basename(file) + '…' }));
  const r = await safe(() => api.call('inspect:package', file), 'No se pudo leer');
  box.textContent = '';
  if (!r) return;
  const img = el('img', { alt: '' });
  api.call('icon:preview', { icon: { source: 'file', path: file } }).then((src) => src && (img.src = src)).catch(() => {});
  if (r.kind === 'none') {
    box.append(el('div', { class: 'inspect-head' }, img, el('div', {}, el('h2', { text: basename(file) }), el('p', { class: 'muted', style: 'margin:4px 0 0;max-width:70ch', text: r.error }))));
    return;
  }
  const c = r.config;
  const extractBtn = el('button', { class: 'btn' }, icon('download'), 'Extraer archivos…');
  extractBtn.onclick = () => extractFrom(file);
  const editBtn = el('button', { class: 'btn btn-primary' }, icon('open'), 'Editar en Crear');
  editBtn.onclick = () => importPackage(file, true);
  const title = c && c.name ? c.name : basename(file);
  box.append(el('div', { class: 'inspect-head' }, img, el('div', {}, el('h2', { text: title }), el('div', { class: 'muted', text: file })), el('div', { class: 'head-actions' }, extractBtn, editBtn)));
  const files = r.files.filter((f) => !f.d);
  const rows = [
    ['Origen', r.kind === 'studio' ? 'Creado con ExeMerger Studio' : 'Archivos incrustados (zip dentro del .exe, como hace ExeMerger)'],
    ['Arquitectura', ARCH_LABELS[r.arch] || r.arch || 'Desconocida'],
    ['Tamaño', fmtSize(r.size)],
    ['Contenido', `${plural(files.length, 'archivo', 'archivos')}, ${fmtSize(files.reduce((s, f) => s + f.s, 0))}`],
  ];
  if (c) {
    const dirLabel = { temp: '%TEMP%', localappdata: '%LOCALAPPDATA%', exedir: 'Junto al .exe', custom: '' }[c.dir] || c.dir;
    const modeLabel = { cache: 'Reutiliza la copia', clean: 'Extrae de cero', overwrite: 'Extrae encima' }[c.mode] || c.mode;
    rows.splice(1, 0, ['Programa principal', c.main]);
    rows.push(
      ['Se extrae en', c.dir === 'custom' ? c.folder : `${dirLabel}\\${c.folder}`],
      ['Si ya existe', modeLabel],
      ['Argumentos fijos', c.args || 'Ninguno'],
      ['Pasa argumentos', c.passArgs ? 'Sí' : 'No'],
      ['Espera al programa', c.wait ? (c.cleanup ? 'Sí, y borra al cerrar' : 'Sí') : 'No'],
      ['Carpeta única', c.unique ? 'Sí' : 'No'],
      ['Carpeta de trabajo', c.workdir === 'inherit' ? 'Desde donde se abre el .exe' : 'La de cada archivo extraído']
    );
    if (c.also && c.also.length) {
      const how = { normal: '', min: ' (minimizado)', hidden: ' (oculto)' };
      const extra = (a) => (a.workdir ? ` en ${a.workdir === '.' ? 'la raíz' : a.workdir}` : '') + (a.args ? ` ${a.args}` : '');
      rows.splice(2, 0, ['Se abre también', c.also.map((a) => a.path + how[a.show] + extra(a)).join('\n')]);
    }
  }
  const dl = el('dl');
  for (const [k, v] of rows) dl.append(el('dt', { text: k }), el('dd', { text: v }));
  const main = c ? c.main.toLowerCase() : '';
  const also = new Set(c && c.also ? c.also.map((a) => a.path.toLowerCase()) : []);
  const ul = el('ul', { class: 'contents' });
  for (const f of r.files.slice(0, 3000)) {
    ul.append(el('li', { class: f.d ? 'dir' : f.p.toLowerCase() === main ? 'main' : also.has(f.p.toLowerCase()) ? 'also' : '' }, el('span', { text: f.d ? f.p + '/' : f.p }), el('span', { text: f.d ? '' : fmtSize(f.s) })));
  }
  if (r.files.length > 3000) ul.append(el('li', { class: 'more' }, el('span', { text: `… y ${r.files.length - 3000} más` })));
  box.append(dl, ul);
}

$('#inspectPick').onclick = async () => {
  const p = await safe(() => api.call('dialog:open', { title: 'Elegir ejecutable', filters: [{ name: 'Ejecutable o librería', extensions: ['exe', 'dll'] }] }));
  if (p && p[0]) inspect(p[0]);
};
setupDrop($('#inspectDrop'), (paths) => inspect(paths[0]));

/* ================================================================= .NET */

async function refreshDotnet() {
  const card = $('#sdkCard');
  card.textContent = '';
  card.append(el('div', { class: 'dot no' }, icon('refresh')), el('div', { class: 'txt' }, el('b', { text: 'Buscando el SDK de .NET…' })));
  const det = await safe(() => api.call('dotnet:detect'));
  state.dotnet = det;
  renderDotnet();
}
function renderDotnet() {
  const det = state.dotnet;
  const card = $('#sdkCard');
  card.textContent = '';
  if (det && det.found) {
    const re = el('button', { class: 'btn' }, icon('refresh'), 'Comprobar de nuevo');
    re.onclick = refreshDotnet;
    card.append(el('div', { class: 'dot ok' }, icon('check')), el('div', { class: 'txt' }, el('b', { text: `SDK de .NET ${det.best.version} listo` }), el('span', { text: det.exe })), re);
  } else {
    const inst = el('button', { class: 'btn btn-primary' }, icon('download'), 'Instalar automáticamente');
    inst.onclick = installDotnet;
    const web = el('button', { class: 'btn' }, 'Descargar de Microsoft');
    web.onclick = () => api.call('shell:external', 'https://dotnet.microsoft.com/download/dotnet/8.0');
    card.append(
      el('div', { class: 'dot no' }, icon('alert')),
      el('div', { class: 'txt' }, el('b', { text: 'No hay SDK de .NET en este equipo' }), el('span', { text: 'Se instala solo para esta app, sin permisos de administrador (unos 280 MB).' })),
      web,
      inst
    );
  }
  const d = state.project.dotnet;
  $('#dnRuntime').value = 'win-' + state.project.arch;
  $('#dnSelf').checked = d.selfContained;
  $('#dnTrim').checked = d.trimmed && d.selfContained;
  $('#dnTrim').disabled = !d.selfContained;
  $('#dnCompress').checked = d.compress && d.selfContained;
  $('#dnCompress').disabled = !d.selfContained;
  $('#dnOriginal').checked = d.original;
  const args = ['publish', '-r', 'win-' + state.project.arch, '--self-contained', String(d.selfContained), '-p:PublishSingleFile=true'];
  if (d.selfContained) args.push('-p:IncludeNativeLibrariesForSelfExtract=true');
  if (d.selfContained && d.trimmed) args.push('-p:PublishTrimmed=true');
  if (d.selfContained && d.compress) args.push('-p:EnableCompressionInSingleFile=true');
  $('#dnCmd').textContent = 'dotnet ' + args.join(' ') + ' -o ./publish';
}
async function installDotnet() {
  const log = $('#dnLog');
  log.textContent = '';
  const card = $('#sdkCard');
  card.querySelectorAll('button').forEach((b) => (b.disabled = true));
  card.querySelector('b').textContent = 'Instalando el SDK de .NET…';
  const res = await safe(() => api.call('dotnet:install'), 'La instalación falló');
  if (res) toast('SDK de .NET instalado');
  refreshDotnet();
}
api.on('dotnet:log', (line) => {
  const log = $('#dnLog');
  log.textContent = (log.textContent === 'Sin actividad.' ? '' : log.textContent + '\n') + line;
  log.scrollTop = log.scrollHeight;
});
api.on('build:log', (line) => {
  const log = $('#dnLog');
  log.textContent = (log.textContent === 'Sin actividad.' ? '' : log.textContent + '\n') + line;
  log.textContent = log.textContent.split('\n').slice(-400).join('\n');
});
$('#dnRuntime').onchange = (e) => { state.project.arch = e.target.value.replace('win-', ''); changed(); renderDotnet(); };
const bindD = (id, key) => $(id).addEventListener('change', (e) => { state.project.dotnet[key] = e.target.checked; changed(); renderDotnet(); });
bindD('#dnSelf', 'selfContained');
bindD('#dnTrim', 'trimmed');
bindD('#dnCompress', 'compress');
bindD('#dnOriginal', 'original');
$('#dnUse').onclick = () => {
  state.project.engine = 'dotnet';
  changed();
  showView('create');
  toast('Motor .NET seleccionado');
};
$('#dnExport').onclick = async () => {
  if (!state.project.items.length || !state.project.main) return toast('Primero añade archivos y elige el programa principal en Crear.', { error: true });
  const r = await safe(() => api.call('dotnet:export', state.project), 'No se pudo exportar');
  if (r) {
    toast('Proyecto ExeMerger exportado');
    api.call('shell:open', r.dir);
  }
};

/* ============================================================= SETTINGS */

function renderSettings() {
  applyTheme();
  $('#setOutDir').textContent = '\u200e' + outputDir();
  const i = state.info;
  $('#aboutText').textContent = `ExeMerger Studio ${i.version}. Lanzadores incluidos: ${i.stubs.map((a) => ARCH_LABELS[a]).join(', ')}.`;
}
$('#setOutDir').onclick = async () => {
  const d = await safe(() => api.call('dialog:open', { title: 'Carpeta de salida por defecto', folders: true }));
  if (d && d[0]) {
    state.info.settings = await api.call('settings:set', { outputDir: d[0] });
    if (state.project.outputAuto) state.project.output = '';
    renderSettings();
    changed();
  }
};

/* ============================================================ shortcuts */

document.addEventListener('keydown', (e) => {
  if (!e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'enter') { e.preventDefault(); if (!$('#buildBtn').disabled) build(); }
  else if (k === 's') { e.preventDefault(); saveProject(e.shiftKey); }
  else if (k === 'o') { e.preventDefault(); openProject(); }
  else if (k === 'n') { e.preventDefault(); newProject(); }
});
window.addEventListener('beforeunload', persistDraft);

/* ================================================================= init */

(async function init() {
  state.info = await api.call('app:info');
  $('#tbVersion').textContent = 'v' + state.info.version;
  $('#tbVersion').title = 'Versión ' + state.info.version;
  applyTheme();
  try {
    const d = JSON.parse(localStorage.getItem('draft') || 'null');
    if (d && d.project) {
      state.project = mergeProject(d.project);
      state.projectPath = d.projectPath || '';
      state.saved = d.saved || '';
    }
  } catch {}
  if (!state.info.stubs.includes(state.project.arch)) state.project.arch = state.info.stubs[0] || 'x64';
  changed({ rescan: true });
  refreshIconPreview();
  document.body.classList.add('ready');
})();
