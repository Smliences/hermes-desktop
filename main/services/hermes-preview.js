'use strict';
/**
 * hermes-preview.js — 右侧栏多类型预览的本地文件通道
 *
 * 设计边界：
 *   - 允许打开本机任意目录下白名单扩展名的文件，不限工作区；也允许 http(s) URL
 *   - 按扩展名分流到 web / pdf / image / doc / table 五种渲染器（渲染层负责）
 *   - 主进程只做路径解析与存在性校验，不回写、不执行任何文件
 *   - iframe 用 sandbox 加载，脚本可运行但没有同源 / Node / 父窗口权限；
 *     远程页面进一步收紧到 allow-scripts
 *   - readText 只对文本类（web/doc/table）开放且有 512KB 上限，
 *     二进制 / PDF / 图片 / 可执行文件一律读不到内容
 *   - fs.watch 监听目标文件所在目录，写入保存后自动通知渲染层刷新
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { pathToFileURL, fileURLToPath } = require('url');

/** 扩展名 → 渲染器类型。刻意不含 .env/.ini/.conf 等可能含凭据的文件。 */
const TYPE_BY_EXT = Object.freeze({
  '.html': 'web', '.htm': 'web', '.xhtml': 'web', '.svg': 'web',
  '.pdf': 'pdf',
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image',
  '.webp': 'image', '.bmp': 'image', '.avif': 'image', '.ico': 'image',
  '.md': 'doc', '.markdown': 'doc', '.txt': 'doc', '.log': 'doc',
  '.json': 'doc', '.jsonl': 'doc', '.yaml': 'doc', '.yml': 'doc', '.xml': 'doc',
  '.js': 'doc', '.mjs': 'doc', '.cjs': 'doc', '.ts': 'doc', '.tsx': 'doc', '.jsx': 'doc',
  '.py': 'doc', '.css': 'doc', '.scss': 'doc', '.sh': 'doc', '.rb': 'doc',
  '.go': 'doc', '.rs': 'doc', '.java': 'doc', '.c': 'doc', '.h': 'doc', '.cpp': 'doc',
  '.sql': 'doc', '.toml': 'doc',
  '.csv': 'table', '.tsv': 'table',
});
const EXTS = new Set(Object.keys(TYPE_BY_EXT));
/** 只有这三类允许把内容读成文本交给渲染层；pdf / image 走 URL，不读字节。 */
const TEXT_TYPES = new Set(['web', 'doc', 'table']);
const MAX_TEXT_BYTES = 512 * 1024;
let watcher = null;
let watchedFile = '';
let watchedDir = '';
let notify = null;
let debounce = null;

/** 剥离路径/URL 外层多余尾部标点，但保留成对平衡的 `)`（例如 Wikipedia URL 或 `report (1).md`） */
function stripTrailingPunct(s) {
  let out = String(s || '').trim();
  while (out.length) {
    const last = out[out.length - 1];
    if (last === ',' || last === ';') {
      out = out.slice(0, -1).trim();
      continue;
    }
    if (last === ')') {
      const opens = (out.match(/\(/g) || []).length;
      const closes = (out.match(/\)/g) || []).length;
      if (closes > opens) {
        out = out.slice(0, -1).trim();
        continue;
      }
    }
    break;
  }
  return out;
}

/** 把用户输入（绝对路径 / ~/ 相对 / file:// / 引号包裹）解析成本机绝对路径 */
function resolveLocal(input, baseDir) {
  let raw = String(input == null ? '' : input).trim();
  if (!raw) return { ok: false, error: '路径为空' };
  // 先剥尾部多余标点，再剥引号，再剥一次：tool 输出常见 `"/path/a.html",`
  // 这类「引号外还有逗号」的包裹，只做一遍会留下引号导致 statSync 失败。
  raw = stripTrailingPunct(raw);
  raw = raw.replace(/^["'`]+|["'`]+$/g, '').trim();
  raw = stripTrailingPunct(raw);
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      if (!u.hostname) return { ok: false, error: '网页地址格式无效' };
      return { ok: true, url: u.href, kind: 'url', type: 'url', label: raw };
    } catch {
      return { ok: false, error: '网页地址格式无效' };
    }
  }
  if (raw.startsWith('file://')) {
    try { raw = fileURLToPath(raw.split('#')[0].split('?')[0]); }
    catch { return { ok: false, error: 'file:// 地址无法解析' }; }
  }
  if (raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\')) {
    raw = path.join(os.homedir(), raw.slice(1).replace(/^[/\\]/, ''));
  }
  const abs = path.resolve(baseDir || os.homedir(), raw);
  let st;
  try { st = fs.statSync(abs); }
  catch { return { ok: false, error: '文件不存在：' + abs }; }
  if (st.isDirectory()) {
    const parent = path.dirname(abs);
    return {
      ok: true, kind: 'dir', type: 'dir', ext: '',
      filePath: abs, baseDir: abs, parentDir: parent !== abs ? parent : '',
      url: pathToFileURL(abs).href, label: path.basename(abs) || abs,
    };
  }
  if (!st.isFile()) return { ok: false, error: '不是文件或目录：' + abs };
  const ext = path.extname(abs).toLowerCase();
  if (!EXTS.has(ext)) {
    return { ok: false, error: '不支持预览该类型：' + path.basename(abs) };
  }
  // 校验符号链接真实目标扩展名，防止 sneaky.txt -> .env 绕过白名单读取敏感文件
  let realPath = abs;
  try { realPath = fs.realpathSync(abs); } catch {}
  const realExt = path.extname(realPath).toLowerCase();
  if (!EXTS.has(realExt)) {
    return { ok: false, error: '不支持预览链接指向的文件类型：' + path.basename(realPath) };
  }
  return {
    ok: true, kind: 'file', type: TYPE_BY_EXT[ext], ext,
    filePath: abs, baseDir: path.dirname(abs),
    url: pathToFileURL(abs).href, label: path.basename(abs), size: st.size,
  };
}

/** 读文本类文件的原文交给渲染层（Markdown / CSV / 源码视图）。
 *  重新走一遍 resolveLocal 校验白名单，避免 IPC 被拿来读任意本地文件；
 *  二进制、PDF、图片、非白名单扩展名、超大文件一律拒绝。 */
function readText(input, baseDir) {
  const r = resolveLocal(input, baseDir);
  if (!r.ok) return r;
  if (r.kind !== 'file' || !TEXT_TYPES.has(r.type)) {
    return { ok: false, error: '该类型不提供文本视图：' + r.label };
  }
  let st;
  try { st = fs.statSync(r.filePath); }
  catch { return { ok: false, error: '文件不存在：' + r.filePath }; }
  if (st.size > MAX_TEXT_BYTES) {
    return { ok: false, error: '文件超过 512 KB，请用外部程序打开：' + r.label, size: st.size };
  }
  let text;
  try { text = fs.readFileSync(r.filePath, 'utf8'); }
  catch (err) { return { ok: false, error: '读取失败：' + String((err && err.message) || err) }; }
  return { ok: true, text, size: st.size, type: r.type, filePath: r.filePath, label: r.label };
}

/** 读取目录条目供右侧栏目录浏览（按目录优先、名称排序，不读文件内容，最多 500 项） */
function listDir(input, baseDir) {
  const r = resolveLocal(input, baseDir);
  if (!r.ok) return r;
  if (r.kind !== 'dir') return { ok: false, error: '不是目录：' + r.label };
  let dirents;
  try { dirents = fs.readdirSync(r.filePath, { withFileTypes: true }); }
  catch (err) { return { ok: false, error: '无法读取目录：' + String((err && err.message) || err) }; }
  const MAX_ENTRIES = 500;
  const items = [];
  for (const d of dirents) {
    const name = d.name;
    if (!name || name === '.' || name === '..') continue;
    const full = path.join(r.filePath, name);
    let isDir = d.isDirectory();
    let isFile = d.isFile();
    let size = 0;
    if (d.isSymbolicLink() || (!isDir && !isFile)) {
      try {
        const st = fs.statSync(full);
        isDir = st.isDirectory();
        isFile = st.isFile();
        size = isFile ? st.size : 0;
      } catch {
        continue;
      }
    } else if (isFile) {
      try { size = fs.statSync(full).size; } catch {}
    }
    if (!isDir && !isFile) continue;
    let ext = '';
    let type = '';
    let previewable = false;
    if (isFile) {
      ext = path.extname(name).toLowerCase();
      if (EXTS.has(ext)) {
        let realPath = full;
        try { realPath = fs.realpathSync(full); } catch {}
        const realExt = path.extname(realPath).toLowerCase();
        if (EXTS.has(realExt)) {
          previewable = true;
          type = TYPE_BY_EXT[ext] || '';
        }
      }
    }
    items.push({ name, path: full, isDir, ext, type, previewable, size });
  }
  items.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' });
  });
  const total = items.length;
  const truncated = total > MAX_ENTRIES;
  return {
    ok: true,
    dirPath: r.filePath,
    parentDir: r.parentDir || '',
    label: r.label,
    entries: truncated ? items.slice(0, MAX_ENTRIES) : items,
    total,
    truncated,
  };
}

/** 监听文件所在目录或目标目录；写入保存（含编辑器原子替换）后去抖通知渲染层 */
function watch(filePath, cb) {
  unwatch();
  if (!filePath || typeof cb !== 'function') return { ok: false, error: '参数无效' };
  let st;
  try { st = fs.statSync(filePath); } catch { return { ok: false, error: '路径不存在' }; }
  const isDir = st.isDirectory();
  if (!isDir && !st.isFile()) return { ok: false, error: '不是文件或目录' };
  watchedFile = filePath;
  watchedDir = isDir ? filePath : path.dirname(filePath);
  notify = cb;
  try {
    watcher = fs.watch(watchedDir, { persistent: false }, (_event, filename) => {
      if (!isDir) {
        const name = filename ? String(filename) : path.basename(watchedFile);
        if (path.join(watchedDir, name) !== watchedFile) return;
      }
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        // 原子写（tmp + rename）后目标文件可能短暂消失，存在才通知
        if (fs.existsSync(watchedFile) && notify) notify(watchedFile);
      }, 180);
    });
    watcher.on('error', () => {});
    return { ok: true, watching: true, dir: watchedDir };
  } catch (err) {
    watcher = null;
    return { ok: false, error: String((err && err.message) || err) };
  }
}

function unwatch() {
  clearTimeout(debounce);
  debounce = null;
  if (watcher) { try { watcher.close(); } catch {} }
  watcher = null; watchedFile = ''; watchedDir = ''; notify = null;
  return { ok: true };
}

module.exports = {
  resolveLocal, readText, listDir, watch, unwatch,
  EXTS, TYPE_BY_EXT, TEXT_TYPES, MAX_TEXT_BYTES,
};
