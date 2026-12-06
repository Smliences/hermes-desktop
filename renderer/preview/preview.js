'use strict';
/* ---------- 右侧面板（预览 + 自动跟随） ---------- */
const PV_AUTO_KEY = 'pv-auto';
const PV_RECENT_KEY = 'pv-recent';
let railTab = (() => {
  try { return localStorage.getItem(RAIL_TAB_KEY) === 'kanban' ? 'kanban' : 'preview'; }
  catch { return 'preview'; }
})();
const pv = {
  url: '', filePath: '', label: '', kind: '', type: '', view: '', ext: '',
  baseDir: '', text: '', textLoadedFor: '', srcdoc: '', imgActual: false,
};
// 只看通道是否存在：浏览器 Demo 桥也实现了预览，别用 hasNative 把它挡在门外
const pvAvailable = () => typeof api.previewResolve === 'function';
const PV_TYPE_LABEL = { url: '远程网页', web: '网页', pdf: 'PDF', image: '图片', doc: '文档', table: '表格', dir: '目录' };
/** 每种类型可用的视图：render=原生渲染，source=原始文本，table=表格解析，dir=目录浏览。 */
const PV_VIEWS = {
  url: [['render', '网页']],
  web: [['render', '渲染'], ['source', '源码']],
  pdf: [['render', 'PDF']],
  image: [['render', '图片']],
  doc: [['render', '渲染'], ['source', '源码']],
  table: [['table', '表格'], ['source', '源码']],
  dir: [['dir', '目录']],
};
const pvViews = (type) => PV_VIEWS[type] || [['render', '渲染']];
const pvBaseDir = () => (activeTab() && activeTab().cwd) || pv.baseDir || undefined;

/** 最近预览记录：最多保留 8 条，在空态下提供一键回切。 */
function loadPvRecent() {
  try {
    const arr = JSON.parse(localStorage.getItem(PV_RECENT_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((x) => x && x.target).slice(0, 8) : [];
  } catch { return []; }
}
function pushPvRecent(item) {
  if (!item || !item.target) return;
  const list = loadPvRecent().filter((x) => x.target !== item.target);
  list.unshift({ target: item.target, label: item.label || item.target, type: item.type || '' });
  try { localStorage.setItem(PV_RECENT_KEY, JSON.stringify(list.slice(0, 8))); } catch {}
  renderPvRecent();
}
function renderPvRecent() {
  const box = $('#pv-recent');
  if (!box) return;
  const list = loadPvRecent();
  if (!list.length) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = '<div class="pv-recent-head">最近预览</div>' + list.map((x) =>
    `<button class="pv-recent-item" type="button" data-pv-recent="${esc(x.target)}" title="${esc(x.target)}">` +
    `<span class="pv-recent-name">${esc(x.label)}</span>` +
    `<span class="pv-recent-type">${esc(PV_TYPE_LABEL[x.type] || x.type || '')}</span>` +
    `</button>`).join('');
}

/** 看板页签是否被看见。整页看板与 rail 看板共用一份 KB.board、一个轮询，
 *  谁可见谁就驱动刷新；两个都不可见时轮询彻底停掉，不空转打 REST。 */
function railKanbanVisible() {
  const rail = $('#rail');
  return !!rail && !rail.hidden && !rail.classList.contains('is-closing') && railTab === 'kanban';
}
function kanbanAnyVisible() {
  const page = $('#kanban-page');
  return (!!page && !page.hidden) || railKanbanVisible();
}
function setRailTab(tab, immediatePill) {
  const prevTab = railTab;
  railTab = tab === 'kanban' ? 'kanban' : 'preview';
  const dir = prevTab !== railTab ? (railTab === 'kanban' ? 1 : -1) : 0;
  try { localStorage.setItem(RAIL_TAB_KEY, railTab); } catch {}
  document.querySelectorAll('#rail-tabs .rt').forEach((b) => {
    const on = b.dataset.rail === railTab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  if (typeof syncSlidingPill === 'function') syncSlidingPill($('#rail-tabs'), '.rt.active', !!immediatePill);
  if (railTab === 'preview') {
    const dot = $('#rt-pv-dot');
    if (dot) dot.hidden = true;
  }
  $('#preview-pane').hidden = railTab !== 'preview';
  $('#kanban-pane').hidden = railTab !== 'kanban';
  if (dir && typeof animateTabPanel === 'function') {
    animateTabPanel(railTab === 'kanban' ? $('#kanban-pane') : $('#preview-pane'), dir);
  }
  $('#rail-hint').textContent = railTab === 'kanban'
    ? (KB.error ? '同步失败' : '实时同步')
    : (pv.kind === 'url' ? '远程网页' : (PV_TYPE_LABEL[pv.type] || '本地文件'));
  if (railTab === 'kanban') {
    renderRailKanban();
    kanbanLoad(true);
    kanbanStartPolling();
  } else if (!kanbanAnyVisible()) {
    kanbanStopPolling();
  }
}

function togglePvMenu(force) {
  const m = $('#pv-menu');
  const btn = $('#pv-more');
  if (!m) return;
  const open = typeof force === 'boolean' ? force : m.hidden;
  m.hidden = !open;
  if (btn) btn.setAttribute('aria-expanded', String(open));
}
let railCloseTimer = null;
function toggleRail(force, immediate) {
  const rail = $('#rail');
  const isOpen = !rail.hidden && !rail.classList.contains('is-closing');
  const show = force !== undefined ? force : !isOpen;
  const toggleBtn = $('#btn-rail-toggle');
  if (toggleBtn) {
    toggleBtn.classList.toggle('on', show);
    toggleBtn.setAttribute('aria-expanded', String(show));
  }
  if (railCloseTimer) { clearTimeout(railCloseTimer); railCloseTimer = null; }
  if (!show) {
    togglePvMenu(false);
    if (pvReloadTimer) { clearTimeout(pvReloadTimer); pvReloadTimer = null; }
    if (pvAvailable()) api.previewUnwatch();
    const reduce = immediate || typeof window === 'undefined' || !window.matchMedia || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (rail.hidden || reduce) {
      rail.classList.remove('is-opening', 'is-closing');
      rail.hidden = true;
      if (!kanbanAnyVisible()) kanbanStopPolling();
      return;
    }
    rail.classList.remove('is-opening');
    rail.classList.add('is-closing');
    if (!kanbanAnyVisible()) kanbanStopPolling();
    railCloseTimer = setTimeout(() => {
      railCloseTimer = null;
      rail.classList.remove('is-closing');
      rail.hidden = true;
    }, 140);
    return;
  }
  const wasHidden = rail.hidden || rail.classList.contains('is-closing');
  rail.classList.remove('is-closing');
  rail.hidden = false;
  if (wasHidden) {
    rail.classList.remove('is-opening');
    void rail.offsetWidth;
    rail.classList.add('is-opening');
  }
  setRailTab(railTab, true);
  if (typeof syncPvTabPill === 'function') syncPvTabPill(true);
  if (pvAvailable() && (pv.kind === 'file' || pv.kind === 'dir') && pv.filePath) {
    api.previewWatch(pv.filePath);
  }
}

function pvState(msg, isErr) {
  const el = $('#pv-state');
  if (el) {
    el.textContent = msg;
    el.classList.toggle('err', !!isErr);
  }
  if (railTab === 'preview') {
    const hint = $('#rail-hint');
    if (hint) hint.textContent = msg || (PV_TYPE_LABEL[pv.type] || '本地文件');
  }
  if (isErr && typeof toast === 'function') toast(msg, 2400);
}
let pvFrameTimer = null;
let pvReadSeq = 0;
function loadFrame(url, srcdoc) {
  if (pvFrameTimer) { clearTimeout(pvFrameTimer); pvFrameTimer = null; }
  const f = $('#pv-frame');
  // 本地文件保留表单/模态/下载能力（禁止弹窗，对齐 CVE-2026-70608 边界）；
  // 远程页面收紧：只允许 allow-scripts，避免钓鱼式 iframe 导航。
  const remote = /^https?:\/\//i.test(String(url));
  f.setAttribute('sandbox', remote
    ? 'allow-scripts'
    : 'allow-scripts allow-forms allow-modals allow-downloads');
  // Demo 桥没有磁盘文件，用 srcdoc 喂一段内存 HTML；真机一律走 file:// / http(s)
  if (srcdoc) f.setAttribute('srcdoc', srcdoc); else f.removeAttribute('srcdoc');
  // 后台窗口 rAF 会被节流，用定时器保证 file:// 变更一定触发重新导航
  f.src = 'about:blank';
  pvFrameTimer = setTimeout(() => { pvFrameTimer = null; f.src = url; }, 24);
}
/** 五个渲染面互斥：只显示当前视图，其余 hidden；切离 iframe / webview 时彻底卸载以停止后台脚本。 */
function pvShow(sel) {
  if (sel !== '#pv-frame') {
    if (pvFrameTimer) { clearTimeout(pvFrameTimer); pvFrameTimer = null; }
    const f = $('#pv-frame');
    if (f) { f.removeAttribute('srcdoc'); f.src = 'about:blank'; }
  }
  const wv = $('#pv-webview');
  if (wv) {
    wv.hidden = sel !== '#pv-webview';
    if (sel !== '#pv-webview' && wv.src && wv.src !== 'about:blank') {
      try { wv.src = 'about:blank'; } catch {}
    }
  }
  for (const s of ['#pv-frame', '#pv-image', '#pv-doc', '#pv-table', '#pv-raw']) {
    const el = $(s); if (el) el.hidden = s !== sel;
  }
  $('#pv-empty').hidden = true;
}
function pvWebviewAvailable() {
  const wv = $('#pv-webview');
  return !!(wv && wv.tagName === 'WEBVIEW' && typeof wv.loadURL === 'function');
}
function loadWebview(url) {
  const wv = $('#pv-webview');
  if (!wv) return;
  if (wv.src !== url) wv.src = url;
  else if (typeof wv.reload === 'function') { try { wv.reload(); } catch {} }
}
/** 文本类才走 IPC 读原文；同一文件缓存，文件变更时由 reloadPreview 清掉。 */
async function pvReadText() {
  if (!pv.filePath || typeof api.previewRead !== 'function') return { ok: true, text: '', stale: false };
  if (pv.textLoadedFor === pv.filePath) return { ok: true, text: pv.text, stale: false };
  const seq = ++pvReadSeq;
  const targetPath = pv.filePath;
  let r;
  try { r = await api.previewRead(targetPath, pv.baseDir || undefined); }
  catch (err) {
    if (seq !== pvReadSeq || pv.filePath !== targetPath) return { ok: false, text: '', stale: true };
    pvState('读取失败：' + String((err && err.message) || err), true);
    return { ok: false, text: '', stale: false };
  }
  if (seq !== pvReadSeq || pv.filePath !== targetPath) return { ok: false, text: '', stale: true };
  if (!r || !r.ok) { pvState((r && r.error) || '读取失败', true); return { ok: false, text: '', stale: false }; }
  pv.text = String(r.text || ''); pv.textLoadedFor = targetPath;
  return { ok: true, text: pv.text, stale: false };
}
/** Markdown 复用聊天流的转义渲染器；其它文本套代码块，带语言标签与复制按钮。 */
function pvDocHtml(text) {
  const ext = String(pv.ext || '').toLowerCase();
  if (ext === '.md' || ext === '.markdown') return renderMarkdown(text);
  const lang = { '.json': 'json', '.jsonl': 'json', '.yaml': 'yaml', '.yml': 'yaml', '.xml': 'xml',
    '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.ts': 'ts', '.tsx': 'tsx', '.jsx': 'jsx',
    '.py': 'python', '.css': 'css', '.scss': 'scss', '.sh': 'bash', '.rb': 'ruby',
    '.go': 'go', '.rs': 'rust', '.java': 'java', '.sql': 'sql', '.svg': 'xml', '.html': 'html' }[ext] || 'text';
  return mdCodeBlock(lang, text);
}
/** CSV / TSV → 表格。支持引号内分隔符、转义双引号与引号内换行（RFC 4180）。 */
function pvTableHtml(text) {
  const delim = String(pv.ext || '').toLowerCase() === '.tsv' ? '\t' : ',';
  const src = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const all = [];
  let row = [], cur = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { cur += '"'; i++; }
        else quoted = false;
      } else cur += c;
    } else if (c === '"') {
      quoted = true;
    } else if (c === delim) {
      row.push(cur); cur = '';
    } else if (c === '\n') {
      row.push(cur); cur = '';
      if (row.length > 1 || row[0] !== '') all.push(row);
      row = [];
    } else {
      cur += c;
    }
  }
  if (cur !== '' || row.length) {
    row.push(cur);
    if (row.length > 1 || row[0] !== '') all.push(row);
  }
  if (!all.length) return '<div class="pv-table-note">表格为空</div>';
  const MAX = 300;
  const rawHead = all[0] || [];
  const body = all.slice(1, MAX + 1);
  const colCount = body.reduce((m, r) => Math.max(m, r.length), rawHead.length);
  const head = Array.from({ length: colCount }, (_, i) => (rawHead[i] != null ? rawHead[i] : `列 ${i + 1}`));
  const note = `<div class="pv-table-note">${esc(pv.label || '表格')} · ${Math.max(0, all.length - 1)} 行 × ${colCount} 列` +
    (all.length > MAX + 1 ? ` · 仅显示前 ${MAX} 行` : '') + ' · 点击单元格可复制</div>';
  const th = head.map((c) => `<th>${esc(c)}</th>`).join('');
  const tr = body.map((r) => `<tr>${head.map((_, i) => {
    const c = String(r[i] == null ? '' : r[i]);
    return `<td title="${esc(c)}">${esc(c)}</td>`;
  }).join('')}</tr>`).join('');
  return note + `<table><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>`;
}
function updatePvTools() {
  const copyBtn = $('#pv-copy');
  const zoomBtn = $('#pv-img-zoom');
  const isTextView = pv.view === 'source' || pv.view === 'table' || pv.type === 'doc';
  if (copyBtn) copyBtn.hidden = !isTextView || !pv.filePath;
  if (zoomBtn) {
    zoomBtn.hidden = pv.type !== 'image' || !pv.url;
    zoomBtn.classList.toggle('active', !!pv.imgActual);
    zoomBtn.textContent = pv.imgActual ? '适应' : '1:1';
  }
}
function renderPreviewViews() {
  const views = pvViews(pv.type);
  if (!views.some(([v]) => v === pv.view)) pv.view = views[0][0];
  $('#pv-view-btns').innerHTML = views.map(([v, label]) =>
    `<button class="pv-vbtn${v === pv.view ? ' active' : ''}" type="button" role="tab" ` +
    `aria-selected="${v === pv.view}" data-pv-view="${v}">${esc(label)}</button>`).join('');
  $('#pv-kind').textContent = PV_TYPE_LABEL[pv.type] || '预览';
  $('#pv-views').hidden = false;
  updatePvTools();
}
async function setPvView(view) {
  const views = pvViews(pv.type);
  const prevIdx = views.findIndex(([v]) => v === pv.view);
  const nextIdx = views.findIndex(([v]) => v === view);
  if (nextIdx < 0) return;
  const dir = prevIdx >= 0 && prevIdx !== nextIdx ? (nextIdx > prevIdx ? 1 : -1) : 0;
  pv.view = view;
  renderPreviewViews();
  await renderPreviewContent();
  if (dir) animatePvStage(dir);
}
function fmtPvBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / (1024 * 1024)).toFixed(1)} MB`;
}
function pvDirHtml(data) {
  const entries = Array.isArray(data && data.entries) ? data.entries : [];
  const dirs = entries.filter((e) => e.isDir).length;
  const files = entries.length - dirs;
  const upBtn = data && data.parentDir
    ? `<button class="pv-dir-up" type="button" data-pv-dir-open="${esc(data.parentDir)}" title="${esc(data.parentDir)}">↑ 上级目录</button>`
    : '';
  const summary = `${dirs} 个目录 · ${files} 个文件` + (data && data.truncated ? `（共 ${data.total} 项，仅显示前 ${entries.length} 项）` : '');
  const head = `<div class="pv-dir-head">${upBtn}<span class="pv-dir-stat">${esc(summary)}</span></div>`;
  if (!entries.length) return head + '<div class="pv-dir-empty">目录为空</div>';
  const rows = entries.map((e) => {
    const ico = e.isDir ? '▸' : (e.previewable ? '◇' : '·');
    const meta = e.isDir
      ? '目录'
      : (e.previewable ? `${PV_TYPE_LABEL[e.type] || e.ext.slice(1) || '文件'} · ${fmtPvBytes(e.size)}` : `${e.ext ? e.ext.slice(1) : '文件'} · 不支持预览`);
    if (e.isDir || e.previewable) {
      return `<button class="pv-dir-item${e.isDir ? ' is-dir' : ''}" type="button" data-pv-dir-open="${esc(e.path)}" title="${esc(e.path)}">` +
        `<span class="pv-dir-ico" aria-hidden="true">${ico}</span>` +
        `<span class="pv-dir-name">${esc(e.name)}</span>` +
        `<span class="pv-dir-meta">${esc(meta)}</span>` +
        `</button>`;
    }
    return `<div class="pv-dir-item is-dim" title="${esc(e.path)}">` +
      `<span class="pv-dir-ico" aria-hidden="true">${ico}</span>` +
      `<span class="pv-dir-name">${esc(e.name)}</span>` +
      `<span class="pv-dir-meta">${esc(meta)}</span>` +
      `</div>`;
  }).join('');
  return head + `<div class="pv-dir-list">${rows}</div>`;
}
async function renderPreviewContent() {
  updatePvTools();
  if (pv.type === 'dir') {
    if (typeof api.previewListDir !== 'function') {
      pvState('此环境不支持目录浏览', true);
      return false;
    }
    const seq = ++pvReadSeq;
    const targetPath = pv.filePath;
    let r;
    try { r = await api.previewListDir(targetPath); }
    catch (err) {
      if (seq !== pvReadSeq || pv.filePath !== targetPath) return false;
      pvState('读取目录失败：' + String((err && err.message) || err), true);
      return false;
    }
    if (seq !== pvReadSeq || pv.filePath !== targetPath) return false;
    if (!r || !r.ok) {
      pvState((r && r.error) || '读取目录失败', true);
      return false;
    }
    pvShow('#pv-doc');
    $('#pv-doc').innerHTML = pvDirHtml(r);
    pvState(`${r.total} 项`);
    return true;
  }
  // 文本视图要读原文；iframe / img 类型完全不碰内容，只给 URL
  if (pv.view === 'source' || pv.view === 'table' || pv.type === 'doc') {
    const res = await pvReadText();
    if (res.stale) return false;
    const text = res.text;
    if (pv.view === 'source') { pvShow('#pv-raw'); $('#pv-raw').textContent = text || '（无可显示的文本）'; }
    else if (pv.view === 'table') { pvShow('#pv-table'); $('#pv-table').innerHTML = pvTableHtml(text); }
    else { pvShow('#pv-doc'); $('#pv-doc').innerHTML = pvDocHtml(text); }
    return res.ok;
  }
  if (pv.type === 'image') {
    pvShow('#pv-image');
    const box = $('#pv-image');
    if (box) box.classList.toggle('is-actual', !!pv.imgActual);
    const img = $('#pv-img');
    img.alt = pv.label || '预览图片';
    img.src = pv.url;
    return true;
  }
  if (pv.type === 'url' && pvWebviewAvailable()) {
    pvShow('#pv-webview');
    loadWebview(pv.url);
    return true;
  }
  pvShow('#pv-frame');
  loadFrame(pv.url, pv.srcdoc);
  return true;
}
/* ---------- 多页签预览（方案 B1：紧凑横排页签条） ---------- */
const pvTabs = [];
let pvActiveTabId = 0;
let pvNextTabId = 1;
const PV_TAB_ICO = {
  url: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"><circle cx="8" cy="8" r="5.5"/><path d="M2.8 8h10.4M8 2.5c1.5 1.5 1.5 9.5 0 11"/></svg>',
  web: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 5 2.5 8l3 3M10.5 5l3 3-3 3"/></svg>',
  pdf: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round"><path d="M4 2.5h5.5L12.5 5.5v8h-8.5z"/><path d="M9.5 2.5v3h3"/></svg>',
  image: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round"><rect x="2.5" y="3" width="11" height="10" rx="1.6"/><circle cx="6" cy="6.5" r="1"/><path d="M3 11.5l3-3 2.5 2.5 2-2 2.5 2.5"/></svg>',
  doc: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round"><path d="M4 2.5h5.5L12.5 5.5v8h-8.5z"/><path d="M9.5 2.5v3h3"/></svg>',
  table: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round"><rect x="2.5" y="3" width="11" height="10" rx="1.5"/><path d="M2.5 6.5h11M2.5 10h11M6.5 6.5V13"/></svg>',
  dir: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round"><path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.2 1.3h4.8a1 1 0 0 1 1 1v5.7a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z"/></svg>',
  empty: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45"><circle cx="8" cy="8" r="4.5"/></svg>',
};
function findPvTab(id) { return pvTabs.find((t) => t.id === id) || null; }
function snapshotActivePvTab() {
  const tab = findPvTab(pvActiveTabId);
  if (!tab) return;
  tab.url = pv.url; tab.filePath = pv.filePath; tab.label = pv.label;
  tab.kind = pv.kind; tab.type = pv.type; tab.view = pv.view;
  tab.ext = pv.ext; tab.baseDir = pv.baseDir; tab.srcdoc = pv.srcdoc;
  tab.imgActual = pv.imgActual;
  tab.history = { stack: [...pvHistory.stack], idx: pvHistory.idx };
}
function syncPvTabPill(immediate) {
  const bar = $('#pv-tabs');
  if (!bar || bar.hidden || typeof bar.querySelector !== 'function') return;
  const pill = bar.querySelector('.pv-tab-pill');
  const activeBtn = bar.querySelector('.pv-tab.on');
  if (!pill) return;
  if (!activeBtn) { pill.style.opacity = '0'; return; }
  if (immediate) pill.style.transition = 'none';
  pill.style.width = `${activeBtn.offsetWidth}px`;
  pill.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
  pill.style.opacity = '1';
  if (immediate) {
    void pill.offsetWidth;
    pill.style.transition = '';
  }
}
function animatePvStage(dir) {
  if (!dir) return;
  const cls = dir > 0 ? 'pv-anim-r' : 'pv-anim-l';
  for (const s of ['#pv-frame', '#pv-webview', '#pv-image', '#pv-doc', '#pv-table', '#pv-raw', '#pv-empty']) {
    const el = $(s);
    if (!el || el.hidden) continue;
    el.classList.remove('pv-anim-r', 'pv-anim-l');
    void el.offsetWidth;
    el.classList.add(cls);
  }
}
function renderPvTabs(immediatePill) {
  const bar = $('#pv-tabs');
  if (!bar) return;
  if (!pvTabs.length) { bar.hidden = true; bar.innerHTML = ''; return; }
  const wasHidden = bar.hidden;
  bar.hidden = false;
  // 保留同一枚 .pv-tab-pill 节点，切页签时 CSS transform + width 才能平滑滑动
  let pill = typeof bar.querySelector === 'function' ? bar.querySelector('.pv-tab-pill') : null;
  if (!pill && typeof document !== 'undefined' && typeof document.createElement === 'function') {
    pill = document.createElement('div');
    pill.className = 'pv-tab-pill';
    pill.setAttribute('aria-hidden', 'true');
  }
  const html = pvTabs.map((t) => {
    const on = t.id === pvActiveTabId;
    const ico = PV_TAB_ICO[t.type || 'empty'] || PV_TAB_ICO.doc;
    const title = t.label || (t.url ? t.url.replace(/^https?:\/\//i, '').split('/')[0] : '新页签');
    const tip = t.filePath || t.url || '空白页签';
    return `<button class="pv-tab${on ? ' on' : ''}" type="button" role="tab" aria-selected="${on}" data-pv-tab="${t.id}" title="${esc(tip)}">` +
      `<span class="pv-tab-ico" aria-hidden="true">${ico}</span>` +
      `<span class="pv-tab-txt">${esc(title)}</span>` +
      `<span class="pv-tab-x" role="button" tabindex="-1" aria-label="关闭页签" data-pv-tab-close="${t.id}">✕</span>` +
      `</button>`;
  }).join('') + `<button class="pv-tab-add" type="button" data-pv-tab-add="1" title="新建预览页签" aria-label="新建预览页签">＋</button>`;
  if (pill && typeof bar.querySelectorAll === 'function' && typeof bar.insertAdjacentHTML === 'function') {
    if (!pill.parentNode) bar.appendChild(pill);
    bar.querySelectorAll('.pv-tab, .pv-tab-add').forEach((n) => n.remove());
    bar.insertAdjacentHTML('beforeend', html);
    const activeBtn = bar.querySelector('.pv-tab.on');
    if (activeBtn && typeof activeBtn.scrollIntoView === 'function') {
      try { activeBtn.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch {}
    }
    syncPvTabPill(wasHidden || !!immediatePill);
  } else {
    bar.innerHTML = html;
  }
}
async function selectPvTab(id) {
  const target = findPvTab(id);
  if (!target) return;
  if (target.id === pvActiveTabId && (pv.url || pv.filePath || !target.url)) return;
  const prevIdx = pvTabs.findIndex((t) => t.id === pvActiveTabId);
  const nextIdx = pvTabs.findIndex((t) => t.id === target.id);
  const dir = prevIdx >= 0 && nextIdx >= 0 && prevIdx !== nextIdx ? (nextIdx > prevIdx ? 1 : -1) : 0;
  snapshotActivePvTab();
  pvActiveTabId = target.id;
  pv.url = target.url || ''; pv.filePath = target.filePath || ''; pv.label = target.label || '';
  pv.kind = target.kind || ''; pv.type = target.type || ''; pv.view = target.view || '';
  pv.ext = target.ext || ''; pv.baseDir = target.baseDir || pv.baseDir;
  pv.srcdoc = target.srcdoc || ''; pv.text = ''; pv.textLoadedFor = ''; pv.imgActual = !!target.imgActual;
  pvHistory.stack = target.history && Array.isArray(target.history.stack) ? [...target.history.stack] : [];
  pvHistory.idx = target.history && typeof target.history.idx === 'number' ? target.history.idx : -1;
  renderPvTabs(false);
  updatePvNavBtns();
  const displayTarget = (pv.kind === 'file' || pv.kind === 'dir') ? pv.filePath : pv.url;
  $('#pv-path').value = displayTarget || '';
  if (!displayTarget) {
    if (pvFrameTimer) { clearTimeout(pvFrameTimer); pvFrameTimer = null; }
    const f = $('#pv-frame'); if (f) { f.removeAttribute('srcdoc'); f.src = 'about:blank'; }
    const wv = $('#pv-webview'); if (wv) { wv.hidden = true; try { wv.src = 'about:blank'; } catch {} }
    for (const s of ['#pv-frame', '#pv-image', '#pv-doc', '#pv-table', '#pv-raw']) {
      const el = $(s); if (el) el.hidden = true;
    }
    $('#pv-views').hidden = true;
    $('#pv-empty').hidden = false;
    animatePvStage(dir);
    pvState('空白页签');
    if (pvAvailable()) await api.previewUnwatch();
    return;
  }
  renderPreviewViews();
  await renderPreviewContent();
  animatePvStage(dir);
  if (pvAvailable()) {
    if ((pv.kind === 'file' || pv.kind === 'dir') && pv.filePath) await api.previewWatch(pv.filePath);
    else await api.previewUnwatch();
  }
}
async function addPvTab(initialTarget) {
  snapshotActivePvTab();
  const id = pvNextTabId++;
  pvTabs.push({ id, url: '', filePath: '', label: '新页签', kind: '', type: '', view: '', ext: '', baseDir: pv.baseDir || '', srcdoc: '', imgActual: false, history: { stack: [], idx: -1 } });
  await selectPvTab(id);
  if (initialTarget) {
    await loadPreviewInput(initialTarget);
  } else {
    const inp = $('#pv-path');
    if (inp) { try { inp.focus(); } catch {} }
  }
}
async function closePvTab(id) {
  const idx = pvTabs.findIndex((t) => t.id === id);
  if (idx < 0) return;
  const wasActive = pvTabs[idx].id === pvActiveTabId;
  pvTabs.splice(idx, 1);
  if (!pvTabs.length) {
    pvActiveTabId = 0;
    renderPvTabs();
    await clearPreview(true);
    return;
  }
  if (wasActive) {
    const next = pvTabs[idx] || pvTabs[idx - 1];
    pvActiveTabId = 0;
    await selectPvTab(next.id);
  } else {
    renderPvTabs();
  }
}
async function setPreview(res) {
  if (!res || !res.ok) { pvState((res && res.error) || '加载失败', true); return false; }
  const isFile = res.kind === 'file';
  const isDir = res.kind === 'dir';
  const isLocal = isFile || isDir;
  const target = isLocal ? res.filePath : res.url;
  if (!findPvTab(pvActiveTabId)) {
    const id = pvNextTabId++;
    pvTabs.push({ id, url: '', filePath: '', label: '', kind: '', type: '', view: '', ext: '', baseDir: '', srcdoc: '', imgActual: false, history: { stack: [], idx: -1 } });
    pvActiveTabId = id;
  }
  if (!pvHistory.navigating && target && pvHistory.stack[pvHistory.idx] !== target) {
    pvHistory.stack = pvHistory.stack.slice(0, pvHistory.idx + 1);
    pvHistory.stack.push(target);
    if (pvHistory.stack.length > 30) pvHistory.stack.shift();
    pvHistory.idx = pvHistory.stack.length - 1;
  }
  pv.url = res.url; pv.filePath = res.filePath || ''; pv.label = res.label || '';
  pv.kind = res.kind; pv.type = res.type || (isDir ? 'dir' : (isFile ? 'web' : 'url'));
  pv.ext = res.ext || ''; pv.baseDir = res.baseDir || pv.baseDir;
  pv.srcdoc = res.srcdoc || '';
  pv.text = ''; pv.textLoadedFor = ''; pv.view = ''; pv.imgActual = false;
  $('#pv-path').value = target;
  pvState(isDir ? '目录浏览' : (isFile ? (pv.type === 'web' ? '已加载（沙箱模式）' : '已加载') : '网页预览'));
  snapshotActivePvTab();
  renderPvTabs();
  updatePvNavBtns();
  pushPvRecent({ target, label: res.label, type: pv.type });
  // 用户正在 rail 里看看板时，别把页签抢回预览：内容照常备好，切回来就是最新的
  if (!railKanbanVisible()) setRailTab('preview');
  else {
    $('#rail-hint').textContent = '预览已更新 · 看板';
    const dot = $('#rt-pv-dot');
    if (dot) dot.hidden = false;
  }
  renderPreviewViews();
  await renderPreviewContent();
  snapshotActivePvTab();
  if (!pvAvailable()) return true;
  if (isLocal) await api.previewWatch(res.filePath);
  else await api.previewUnwatch();
  return true;
}
/** 识别裸域名与本机端口（如 github.com、localhost:3000），但不误伤相对文件名（如 rel.md、a.html） */
const PV_LOCAL_EXT_RE = /\.(?:html?|xhtml|svg|pdf|png|jpe?g|gif|webp|bmp|avif|ico|md|markdown|txt|log|jsonl?|ya?ml|xml|csv|tsv|js|mjs|cjs|tsx?|jsx|py|css|scss|sh|rb|go|rs|java|c|h|cpp|sql|toml)$/i;
function normalizePreviewUrl(v) {
  if (/^https?:\/\//i.test(v)) return v;
  if (/^(?:file:\/\/|\/|~|\.\.?\/)/i.test(v) || /\s/.test(v)) return '';
  if (/^(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|\?|#|$)/i.test(v)) return 'http://' + v;
  if (/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d+)?(?:\/|\?|#|$)/i.test(v)) {
    const barePath = v.split(/[?#]/)[0];
    if (!barePath.includes('/') && PV_LOCAL_EXT_RE.test(barePath)) return '';
    return 'https://' + v;
  }
  return '';
}
let pvLoadSeq = 0;
async function loadPreviewInput(raw, baseDirOverride) {
  const v = String(raw || '').trim();
  if (!v) return;
  const seq = ++pvLoadSeq;
  const urlCandidate = normalizePreviewUrl(v);
  if (urlCandidate) {
    let parsed;
    try { parsed = new URL(urlCandidate); } catch {}
    if (!parsed || !parsed.hostname) { pvState('网页地址格式无效', true); return; }
    await setPreview({ ok: true, kind: 'url', type: 'url', url: parsed.href, label: parsed.host });
    return;
  }
  if (!pvAvailable()) { pvState('此环境无本地预览', true); return; }
  pvState('正在打开…');
  try {
    const res = await api.previewResolve(v, baseDirOverride || pvBaseDir());
    if (seq !== pvLoadSeq) return;
    await setPreview(res);
  } catch (err) {
    if (seq === pvLoadSeq) pvState('打开失败：' + String((err && err.message) || err), true);
  }
}
async function reloadPreview() {
  if (!pv.url) { pvState('请先打开一个文件', true); return false; }
  let ok = true;
  if (/^https?:\/\//i.test(pv.url)) {
    if (pv.type === 'url' && pvWebviewAvailable()) {
      const wv = $('#pv-webview');
      try { wv.reload(); } catch { loadWebview(pv.url); }
    } else {
      let nextUrl = pv.url;
      try {
        const u = new URL(pv.url);
        u.searchParams.set('_hermes', String(Date.now()));
        nextUrl = u.href;
      } catch {
        const [base, hash] = pv.url.split('#');
        nextUrl = base + (base.includes('?') ? '&' : '?') + '_hermes=' + Date.now() + (hash ? '#' + hash : '');
      }
      loadFrame(nextUrl, pv.srcdoc);
    }
  } else {
    pv.textLoadedFor = ''; // 文件可能被改写，文本视图必须重读
    if (pv.type === 'image') {
      const img = $('#pv-img');
      const sep = pv.url.includes('?') ? '&' : '?';
      img.src = pv.url + sep + 't=' + Date.now();
    } else ok = await renderPreviewContent();
  }
  if (ok !== false) pvState('已刷新');
  return ok;
}
$('#btn-rail-toggle').onclick = () => toggleRail();
$('#btn-rail-close').onclick = () => toggleRail(false);
document.querySelectorAll('#rail-tabs .rt').forEach((b) => { b.onclick = () => setRailTab(b.dataset.rail); });
$('#rail-tabs').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const tabs = Array.from(document.querySelectorAll('#rail-tabs .rt'));
  const idx = tabs.indexOf(document.activeElement);
  if (idx < 0) return;
  e.preventDefault();
  const next = tabs[(idx + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
  next.focus();
  setRailTab(next.dataset.rail);
});
// rail 看板：写操作一律回完整看板页（任务详情抽屉挂在整页里），这里只留新建弹窗这个全局入口
/** 进完整看板前收起 rail：同一份 KB.board 不该并排显示两份，也把 400px 还给 5 列。 */
function openFullKanban(status) {
  toggleRail(false, true);
  showKanban(true);
  if (status !== undefined && KB.status !== status) {
    KB.status = status;
    if (typeof kbSavePrefs === 'function') kbSavePrefs();
    if (typeof renderKanbanBody === 'function') renderKanbanBody();
  }
}
// 刷新按钮：转起来说明「确实在请求」，否则点了没反馈会让人连点三下
$('#rkb-refresh').onclick = async () => {
  const b = $('#rkb-refresh');
  if (b && b.classList.contains('is-busy')) return; // 已在拉，别叠请求
  if (b) b.classList.add('is-busy');
  try { await kanbanLoad(false); } finally { if (b) b.classList.remove('is-busy'); }
};
$('#rkb-new').onclick = () => kbModalOpen('task');
$('#rkb-expand').onclick = () => openFullKanban();
// 看板切换：占位项（空值）代表「当前看板」，选中别的 = 改筛选，走同一条 kanbanLoad；
// 末尾「＋ 新建看板…」是动作行，只开弹窗、不改 value
const rkbBoardSel = $('#rkb-board');
if (rkbBoardSel) {
  rkbBoardSel.addEventListener('change', () => {
    const next = String(rkbBoardSel.value || '');
    if (next === String(KB.filters.board || '')) return;
    KB.filters.board = next;
    KB.overview = null;
    kbSelectSig = '';   // 整页那个看板下拉的选项缓存要一起作废
    rkbBoardSig = '';
    rkbFilter = '';     // 换了看板，上一块的状态筛选没有意义
    kanbanLoad(true);
  });
  rkbBoardSel.addEventListener('select-action', (e) => {
    if (String((e.detail && e.detail.value) || '') !== '__new-board') return;
    kbModalOpen('board');
  });
}
$('#rkb-summary').addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-rkb-group]');
  if (!b) return;
  const chips = [...document.querySelectorAll('#rkb-summary .rkb-stat')];
  const prevIdx = chips.findIndex((x) => x.classList.contains('is-on'));
  const key = String(b.dataset.rkbGroup || '');
  // 再点一次同一组 = 回到全部；筛出 0 张也照样切过去（「这一组是空的」也是信息）
  rkbFilter = rkbFilter === key ? '' : key;
  const nextIdx = chips.findIndex((x) => String(x.dataset.rkbGroup || '') === rkbFilter);
  const dir = (prevIdx >= 0 && nextIdx >= 0 && nextIdx < prevIdx) ? -1 : 1;
  renderRailKanban();
  if (typeof animateTabPanel === 'function') animateTabPanel($('#rkb-groups'), dir);
  const sc = $('#rkb-scroll');
  if (sc) sc.scrollTop = 0;
});
$('#rkb-groups').addEventListener('click', (e) => {
  const more = e.target.closest && e.target.closest('[data-rkb-more]');
  if (more) { openFullKanban(more.dataset.rkbMore); return; }
  const card = e.target.closest && e.target.closest('[data-rkb-task]');
  if (!card || !card.dataset.rkbTask) return;
  // 带着 rail 当前的状态筛选进整页：在「受阻」里点开一张，整页也停在受阻
  openFullKanban(rkbFilter || '');
  openKanbanTask(card.dataset.rkbTask);
});
// 视图切换条是动态生成的，用委托；按钮带 role=tab 与 aria-selected 供读屏识别
$('#pv-view-btns').addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('[data-pv-view]');
  if (b) setPvView(b.dataset.pvView);
});
$('#pv-copy').onclick = () => {
  if (!pv.text) { toast('当前没有可复制的文本', 1600); return; }
  copyText(pv.text).then(() => toast('已复制预览内容', 1400)).catch(() => toast('复制失败', 1600));
};
const togglePvImgZoom = () => {
  if (pv.type !== 'image') return;
  pv.imgActual = !pv.imgActual;
  const box = $('#pv-image');
  if (box) box.classList.toggle('is-actual', pv.imgActual);
  updatePvTools();
};
$('#pv-img-zoom').onclick = togglePvImgZoom;
$('#pv-img').onclick = togglePvImgZoom;
$('#pv-img').addEventListener('load', () => {
  const img = $('#pv-img');
  if (pv.type === 'image' && img.naturalWidth && img.naturalHeight) {
    pvState(`${img.naturalWidth}×${img.naturalHeight}`);
  }
});
$('#pv-img').addEventListener('error', () => {
  if (pv.type === 'image' && pv.url) pvState('图片加载失败', true);
});
$('#pv-doc').addEventListener('click', async (e) => {
  const dirBtn = e.target.closest && e.target.closest('[data-pv-dir-open]');
  if (dirBtn) {
    const target = dirBtn.dataset.pvDirOpen;
    if (target) {
      if (e.metaKey || e.ctrlKey) addPvTab(target);
      else loadPreviewInput(target);
    }
    return;
  }
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a) return;
  const href = String(a.getAttribute('href') || '').trim();
  if (!href || href.startsWith('#')) return;
  e.preventDefault();
  if (/^https?:\/\//i.test(href)) {
    if (pvAvailable() && typeof api.previewOpenExternal === 'function') {
      const r = await api.previewOpenExternal(href);
      if (r && !r.ok) toast(r.error || '打开失败', 2200);
    }
    return;
  }
  const cleanHref = href.split('#')[0].split('?')[0].trim();
  if (!cleanHref) return;
  loadPreviewInput(cleanHref, pv.baseDir || pvBaseDir());
});
$('#pv-table').addEventListener('click', (e) => {
  const td = e.target.closest && e.target.closest('tbody td');
  if (!td) return;
  const val = td.textContent || '';
  copyText(val).then(() => toast('已复制单元格内容', 1200)).catch(() => toast('复制失败', 1400));
});
$('#pv-recent').addEventListener('click', (e) => {
  const btn = e.target.closest && e.target.closest('[data-pv-recent]');
  if (btn) loadPreviewInput(btn.dataset.pvRecent);
});
(() => {
  try {
    const savedAuto = localStorage.getItem(PV_AUTO_KEY);
    if (savedAuto === '0' || savedAuto === 'false') $('#pv-auto').checked = false;
  } catch {}
  $('#pv-auto').addEventListener('change', () => {
    try { localStorage.setItem(PV_AUTO_KEY, $('#pv-auto').checked ? '1' : '0'); } catch {}
  });
  renderPvRecent();
})();
async function pickPreviewTarget() {
  togglePvMenu(false);
  if (!pvAvailable()) { toast('此环境无法读取本地文件', 2000); return; }
  try {
    const r = await api.previewPick();
    if (r && r.ok) await setPreview(r);
    else if (r && !r.canceled) pvState(r.error || '选择失败', true);
  } catch (err) {
    pvState('选择失败：' + String((err && err.message) || err), true);
  }
}
$('#pv-open').onclick = pickPreviewTarget;
const pvNewTabBtn = $('#pv-new-tab');
if (pvNewTabBtn) pvNewTabBtn.onclick = () => { togglePvMenu(false); addPvTab(); };
const pvTabsBar = $('#pv-tabs');
if (pvTabsBar) {
  pvTabsBar.addEventListener('click', (e) => {
    const addBtn = e.target.closest && e.target.closest('[data-pv-tab-add]');
    if (addBtn) { addPvTab(); return; }
    const closeBtn = e.target.closest && e.target.closest('[data-pv-tab-close]');
    if (closeBtn) { e.stopPropagation(); closePvTab(Number(closeBtn.dataset.pvTabClose)); return; }
    const tabBtn = e.target.closest && e.target.closest('[data-pv-tab]');
    if (tabBtn) selectPvTab(Number(tabBtn.dataset.pvTab));
  });
}
const pvWebviewEl = $('#pv-webview');
if (pvWebviewEl && typeof pvWebviewEl.addEventListener === 'function') {
  const setWvLoading = (loading) => {
    const stage = pvWebviewEl.closest && pvWebviewEl.closest('.pv-stage');
    if (stage) stage.classList.toggle('is-loading', !!loading && pv.type === 'url');
  };
  const syncWvUrl = (nextUrl) => {
    if (pv.type !== 'url' || !nextUrl || nextUrl === 'about:blank') return;
    pv.url = nextUrl;
    const pathInp = $('#pv-path');
    if (pathInp && document.activeElement !== pathInp) pathInp.value = nextUrl;
    try { pv.label = new URL(nextUrl).host; } catch {}
    snapshotActivePvTab();
    renderPvTabs();
    updatePvNavBtns();
  };
  pvWebviewEl.addEventListener('did-start-loading', () => setWvLoading(true));
  pvWebviewEl.addEventListener('did-stop-loading', () => { setWvLoading(false); updatePvNavBtns(); });
  pvWebviewEl.addEventListener('did-navigate', (e) => syncWvUrl(e.url));
  pvWebviewEl.addEventListener('did-navigate-in-page', (e) => syncWvUrl(e.url));
  pvWebviewEl.addEventListener('page-title-updated', (e) => {
    if (pv.type !== 'url' || !e.title) return;
    pv.label = e.title.slice(0, 28);
    snapshotActivePvTab();
    renderPvTabs();
  });
  pvWebviewEl.addEventListener('did-fail-load', (e) => {
    setWvLoading(false);
    if (pv.type !== 'url' || !e || e.errorCode === -3 || e.isMainFrame === false) return;
    pvState(`网页加载失败 (${e.errorDescription || e.errorCode})`, true);
  });
}
const pvEmptyOpen = $('#pv-empty-open');
if (pvEmptyOpen) pvEmptyOpen.onclick = pickPreviewTarget;
const pvMoreBtn = $('#pv-more');
if (pvMoreBtn) {
  pvMoreBtn.onclick = (e) => {
    e.stopPropagation();
    togglePvMenu();
  };
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('click', (e) => {
    const m = $('#pv-menu');
    if (!m || m.hidden) return;
    if (m.contains(e.target) || (pvMoreBtn && pvMoreBtn.contains(e.target))) return;
    togglePvMenu(false);
  });
}
$('#pv-path').addEventListener('focus', (e) => { e.target.select(); });
$('#pv-path').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); loadPreviewInput(e.target.value); } });
const pvHistory = { stack: [], idx: -1, navigating: false };
function updatePvNavBtns() {
  const b = $('#pv-back'), f = $('#pv-fwd'), c = $('#pv-clear');
  const wv = $('#pv-webview');
  const wvBack = pv.type === 'url' && wv && !wv.hidden && typeof wv.canGoBack === 'function' && wv.canGoBack();
  const wvFwd = pv.type === 'url' && wv && !wv.hidden && typeof wv.canGoForward === 'function' && wv.canGoForward();
  if (b) b.disabled = !wvBack && pvHistory.idx <= 0;
  if (f) f.disabled = !wvFwd && (pvHistory.idx < 0 || pvHistory.idx >= pvHistory.stack.length - 1);
  if (c) c.disabled = !pv.url && !pv.filePath;
}
async function goPvHistory(delta) {
  const wv = $('#pv-webview');
  if (pv.type === 'url' && wv && !wv.hidden) {
    if (delta < 0 && typeof wv.canGoBack === 'function' && wv.canGoBack()) {
      try { wv.goBack(); } catch {}
      updatePvNavBtns();
      return;
    }
    if (delta > 0 && typeof wv.canGoForward === 'function' && wv.canGoForward()) {
      try { wv.goForward(); } catch {}
      updatePvNavBtns();
      return;
    }
  }
  const nextIdx = pvHistory.idx + delta;
  if (nextIdx < 0 || nextIdx >= pvHistory.stack.length) return;
  pvHistory.idx = nextIdx;
  pvHistory.navDepth = (pvHistory.navDepth || 0) + 1;
  pvHistory.navigating = true;
  try { await loadPreviewInput(pvHistory.stack[nextIdx]); }
  finally {
    pvHistory.navDepth = Math.max(0, (pvHistory.navDepth || 1) - 1);
    pvHistory.navigating = pvHistory.navDepth > 0;
    updatePvNavBtns();
  }
}
async function clearPreview(skipTabRemove) {
  pvLoadSeq += 1;
  if (pvFrameTimer) { clearTimeout(pvFrameTimer); pvFrameTimer = null; }
  if (pvReloadTimer) { clearTimeout(pvReloadTimer); pvReloadTimer = null; }
  pvReadSeq += 1;
  if (!skipTabRemove && pvTabs.length) {
    pvTabs.length = 0;
    pvActiveTabId = 0;
    renderPvTabs();
  }
  pv.url = ''; pv.filePath = ''; pv.label = ''; pv.kind = ''; pv.type = '';
  pv.ext = ''; pv.srcdoc = ''; pv.text = ''; pv.textLoadedFor = ''; pv.view = ''; pv.imgActual = false;
  pvHistory.stack = []; pvHistory.idx = -1;
  $('#pv-path').value = '';
  const f = $('#pv-frame'); if (f) { f.removeAttribute('srcdoc'); f.src = 'about:blank'; }
  const wv = $('#pv-webview'); if (wv) { wv.hidden = true; try { wv.src = 'about:blank'; } catch {} }
  for (const s of ['#pv-frame', '#pv-image', '#pv-doc', '#pv-table', '#pv-raw']) {
    const el = $(s); if (el) el.hidden = true;
  }
  $('#pv-views').hidden = true;
  $('#pv-empty').hidden = false;
  pvState('尚未加载');
  updatePvNavBtns();
  if (pvAvailable()) await api.previewUnwatch();
}
$('#pv-back').onclick = () => { togglePvMenu(false); goPvHistory(-1); };
$('#pv-fwd').onclick = () => { togglePvMenu(false); goPvHistory(1); };
$('#pv-clear').onclick = () => { togglePvMenu(false); clearPreview(); };
$('#pv-reload').onclick = reloadPreview;
$('#pv-external').onclick = async () => {
  const target = pv.filePath || pv.url || $('#pv-path').value.trim();
  if (!target) { toast('请先打开一个文件', 1800); return; }
  if (!pvAvailable()) return;
  const r = await api.previewOpenExternal(target);
  if (r && !r.ok) toast(r.error || '打开失败', 2400);
};
(() => {
  const pane = $('#preview-pane');
  const drop = $('#pv-drop');
  if (!pane || !drop) return;
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  pane.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepth += 1;
    drop.hidden = false;
  });
  pane.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  });
  pane.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    e.stopPropagation();
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) drop.hidden = true;
  });
  pane.addEventListener('drop', (e) => {
    dragDepth = 0;
    drop.hidden = true;
    document.body.classList.remove('dropping');
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    if (!file) return;
    const filePath = typeof api.pathForFile === 'function' ? api.pathForFile(file) : (file.path || '');
    if (!filePath) { pvState('此环境无法读取拖入的本地路径', true); return; }
    loadPreviewInput(filePath);
  });
})();
let pvReloadTimer = null;
if (hasNative && api.onPreviewChanged) {
  api.onPreviewChanged(({ filePath }) => {
    if (!pv.filePath || filePath !== pv.filePath || $('#rail').hidden) return;
    if (!$('#pv-auto').checked) { pvState('文件已变更 · 自动跟随已关闭'); return; }
    // 一次保存常触发多条 watch 事件，去抖合并，避免 iframe 反复重建闪烁
    clearTimeout(pvReloadTimer);
    pvReloadTimer = setTimeout(async () => {
      const ok = await reloadPreview();
      if (ok !== false) pvState('已自动刷新');
    }, 160);
  });
}

/** 从工具参数 / 结果里找可预览文件路径，自动跟随 Agent 写出的产物。
 *  扩展名与 main/services/hermes-preview.js 的 TYPE_BY_EXT 保持一致。 */
function collectStrings(v, out, depth) {
  if (depth > 3 || out.length > 40) return;
  if (typeof v === 'string') { out.push(v); return; }
  if (Array.isArray(v)) { v.forEach((x) => collectStrings(x, out, depth + 1)); return; }
  if (v && typeof v === 'object') { Object.values(v).forEach((x) => collectStrings(x, out, depth + 1)); }
}
function extractPreviewPaths(text) {
  const found = [];
  const re1 = /["'`](~?\/[^"'`\n]*?\.(?:html?|xhtml|svg|pdf|png|jpe?g|gif|webp|bmp|avif|ico|md|markdown|txt|log|jsonl?|ya?ml|xml|csv|tsv|js|mjs|cjs|tsx?|jsx|py|css|scss|sh|rb|go|rs|java|c|h|cpp|sql|toml))["'`]/gi;
  const re2 = /(?:^|[\s(\[])(~?\/[^\s"'<>\])},;]*\.(?:html?|xhtml|svg|pdf|png|jpe?g|gif|webp|bmp|avif|ico|md|markdown|txt|log|jsonl?|ya?ml|xml|csv|tsv|js|mjs|cjs|tsx?|jsx|py|css|scss|sh|rb|go|rs|java|c|h|cpp|sql|toml))(?=$|[\s"'<>\])},;])/gi;
  for (const re of [re1, re2]) {
    let m; while ((m = re.exec(text)) !== null) { if (!found.includes(m[1])) found.push(m[1]); }
  }
  return found;
}
/** 自动跟随只认「确实会产出/改写文件」的工具，且只在工具跑完之后。
 *  开关写的是「跟随 Agent 生成的文件」，但只读类（read_file / cat / grep /
 *  glob / list_files / web_fetch…）的参数与输出里同样满是已存在的路径，
 *  不拦住的话 Agent 只是读一个 .md 也会把 rail 页签抢到预览上。 */
const PV_WRITE_TOOLS = /^(write_file|save_file|create_file|patch|edit_file|multi_edit|image_generate|video_generate|text_to_speech)/i;
const PV_CMD_TOOLS = /^(terminal|bash|shell|exec_command|run_command|execute_code|process_manage|cronjob_manage)/i;
// 命令类没有 file_path 参数：要么命令里带明确的重定向目标，要么结果里有写入信号，
// 否则 `ls` / `git status` / `cat` 输出里的一串路径都会误触发。
const PV_WRITE_SIGNAL = /\b(?:wrote|written|created|generated|saved|exported|updated)\b|已(?:生成|写入|保存|创建|导出)/i;
const PV_REDIRECT = />{1,2}\s*["']?(~?\/[^\s"'>;|]+\.[a-z0-9]+)/i;
const PV_PATH_KEYS = ['file_path', 'filePath', 'path', 'filename', 'output_path', 'out_path', 'target'];
let pvAutoAt = 0;
async function maybeAutoPreview(evt) {
  if (!pvAvailable() || !$('#pv-auto').checked || evt.isError) return;
  const name = String(evt.name || '');
  const isWrite = PV_WRITE_TOOLS.test(name);
  const isCmd = PV_CMD_TOOLS.test(name);
  if (!isWrite && !isCmd) return;   // 新工具默认不打扰，想跟随就加进白名单
  const parts = [];
  const directPaths = [];
  const inp = evt.input;
  if (isWrite) {
    if (inp && typeof inp === 'object' && !Array.isArray(inp)) {
      // 只取路径类字段：write_file 的 content 是整篇文件内容，整段丢进正则
      // 会把文档里提到的其它路径也当成产物；同时保留相对路径直接交给 previewResolve 结合 baseDir 解析。
      for (const k of PV_PATH_KEYS) {
        if (typeof inp[k] === 'string' && inp[k].trim()) {
          const val = inp[k].trim();
          parts.push(val);
          if (!directPaths.includes(val)) directPaths.push(val);
        }
      }
    }
    if (!parts.length) collectStrings(inp, parts, 0);
  }
  const out = [
    typeof evt.output === 'string' ? evt.output : '',
    typeof evt.preview === 'string' ? evt.preview : '',
  ].join('\n');
  const cmd = isCmd && inp && typeof inp === 'object'
    ? String(inp.command || inp.cmd || inp.script || '') : '';
  const redirected = isCmd ? cmd.match(PV_REDIRECT) : null;
  if (isCmd && !redirected && !PV_WRITE_SIGNAL.test(out)) return;
  if (redirected) parts.unshift(redirected[1]);
  if (out.trim()) parts.push(out);
  const paths = [...directPaths];
  for (const p of extractPreviewPaths(parts.join('\n'))) {
    if (!paths.includes(p)) paths.push(p);
  }
  if (!paths.length) return;
  for (const p of paths.slice(0, 3)) {
    let res;
    try { res = await api.previewResolve(p, pvBaseDir()); } catch { continue; }
    if (!res.ok) continue;
    if (res.filePath === pv.filePath && Date.now() - pvAutoAt < 1200) continue;
    pvAutoAt = Date.now();
    if ($('#rail').hidden) toggleRail(true);
    await setPreview(res);
    pvState('已跟随 Agent 写入');
    break;
  }
}
