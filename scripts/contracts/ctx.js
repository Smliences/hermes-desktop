'use strict';
/**
 * Shared test harness & source bundle loader for static contract suites.
 */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const readTree = (relDir, ext = '.js', exclude = new Set()) => {
  const base = path.join(ROOT, relDir);
  if (!fs.existsSync(base)) return [];
  const out = [];
  const walk = (dir, prefix) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(path.join(dir, ent.name), rel);
      else if (ent.isFile() && ent.name.endsWith(ext) && !exclude.has(rel)) out.push(path.join(relDir, rel));
    }
  };
  walk(base, '');
  return out;
};

const uniq = (a) => [...new Set(a)].sort();
const collect = (text, re) => { const out = []; let m; while ((m = re.exec(text))) out.push(m[1]); return out; };
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

/** 从源码字符串按名字截出整个函数源码（括号配平），供 vm 沙箱真跑。 */
function grabFn(src, name) {
  let i = src.indexOf('function ' + name + '(');
  if (i < 0) i = src.indexOf('const ' + name + ' = ');
  assert.ok(i >= 0, '找不到函数 ' + name);
  let depth = 0, j = src.indexOf('{', i);
  for (; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') { depth--; if (!depth) break; }
  }
  return src.slice(i, j + 1);
}

const MAIN_FILES = ['main/orb-controller.js', 'main/main.js', 'main/ipc-handlers.js'];
const KB_APP_FILES = [
  'renderer/kanban-core.js',
  'renderer/kanban-board.js',
  'renderer/kanban-drawer.js',
  'renderer/kanban-dispatch.js',
  'renderer/kanban-modal.js',
  'renderer/kanban.js',
];
const RENDERER_SUBDIRS = ['core', 'sidebar', 'chat', 'gateway', 'preview', 'input', 'shortcuts', 'settings', 'groups'];
const CSS_FILES = [
  'renderer/styles.css',
  'renderer/styles/chat.css',
  'renderer/styles/rail.css',
  'renderer/styles/pages.css',
  'renderer/styles/claude-theme.css',
  'renderer/styles/presets.css',
  'renderer/styles/enhancements.css',
  'renderer/styles/kanban.css',
  'renderer/styles/groups.css',
  'renderer/styles/settings-ops.css',
];

function createContractContext() {
  let pass = 0, fail = 0;
  function t(name, fn) {
    try { fn(); pass++; console.log('  ✓ ' + name); }
    catch (e) { fail++; console.error('  ✗ ' + name + '\n      ' + ((e && e.message) || e)); }
  }
  const section = (s) => console.log('\n' + s);

  const mainSrc = MAIN_FILES.map(read).join('\n');
  const preloadSrc = read('preload/preload.js');
  const kbAppSrc = KB_APP_FILES.map(read).join('\n');
  const appSrc = [
    ...RENDERER_SUBDIRS.flatMap((d) => readTree(`renderer/${d}`, '.js')),
    'renderer/app.js',
    'renderer/market-plugins.js',
    'renderer/settings.js',
    ...KB_APP_FILES,
  ].map(read).join('\n');
  const htmlSrc = read('renderer/index.html');
  const htmlIds = uniq(collect(htmlSrc, /\bid="([^"]+)"/g));
  const cssSrc = CSS_FILES.map(read).join('\n');
  const kbCss = cssSrc.slice(cssSrc.indexOf('Kanban 看板（CLI 原生任务队列）'));
  const sessSrc = read('main/services/hermes-sessions.js');
  const chatSrc = read('main/services/hermes-chat.js');
  const execSrc = read('main/services/hermes-exec.js');
  const orbSrc = read('main/orb.js');
  const orbHtmlSrc = read('renderer/orb.html');
  const orbCssSrc = read('renderer/orb.css');
  const orbJsSrc = read('renderer/orb.js');
  const orbPreSrc = read('preload/orb-preload.js');
  const readmeSrc = read('README.md');
  const rkbApp = appSrc.slice(appSrc.indexOf('/* ---- 右侧 rail 紧凑看板'), appSrc.indexOf('/* ---- 任务详情抽屉 ---- */'));

  return {
    fs, path, cp, vm, assert,
    ROOT, read, readTree, uniq, collect, stripComments, grabFn,
    MAIN_FILES, mainSrc, preloadSrc,
    KB_APP_FILES, kbAppSrc, RENDERER_SUBDIRS, appSrc, rkbApp,
    htmlSrc, htmlIds, CSS_FILES, cssSrc, kbCss,
    sessSrc, chatSrc, execSrc, orbSrc, orbHtmlSrc, orbCssSrc, orbJsSrc, orbPreSrc, readmeSrc,
    section, t,
    finish() {
      console.log('\n' + '─'.repeat(56));
      console.log(`契约与静态检查：${pass} 通过 / ${fail} 失败`);
      if (fail) process.exitCode = 1;
    },
  };
}

module.exports = { createContractContext };
