'use strict';
/* ═══════════ Hermes Desktop Client — 设置 / 诊断 / MCP / Cron / Profile ═══════════ */
/* global $, esc, arr, clip, safeStringify, safeGet, safeSet, fmtTokens, uid, a11y, state, api, hasNative, toast, showConfirm, closeSubpages, syncInert, pushFocus, popFocus, openSession, refreshSessions, renderTabs, newTab, renderChat, applySettings, syncModelDrift, refreshProfileChip, doSwitchProfile */

/* ---------- 设置页（dsh 式大弹层：左导航 + 右面板 + 保存/取消） ----------
 * 分类注册表驱动：新增设置分类只需向 SETTINGS_CATEGORIES 追加描述符，
 * 渲染/脏检测/保存流程全部复用。存储经 SettingsStore 抽象——当前为
 * localStorage，接 hermes config.yaml 时替换 provider 即可，UI 不变。 */
const SETTINGS_CATEGORIES = [
  {
    id: 'general', label: '通用设置', ico: '⚙',
    groups: [
      { title: '权限', items: [
        { type: 'select', key: 'approvalMode', label: '新会话权限模式', hint: '选择新会话的默认审批模式', value: '工作区内修改',
          options: ['工作区内修改', '自动批准全部', '每次询问'] },
      ]},
      { title: '外观', bare: true, items: [
        { type: 'cards', key: 'theme', value: 'light', options: [
          { v: 'light', label: '浅色', ico: '☀' }, { v: 'dark', label: '深色', ico: '☾' }, { v: 'system', label: '跟随系统', ico: '🖥' },
        ]},
      ]},
      { title: '界面风格与质感', items: [
        { type: 'presets', key: 'uiPreset', bare: true, value: 'native', options: [
          { v: 'native', label: '原生默认', desc: 'macOS 暖中性 + 轻玻璃', swatch: 'linear-gradient(135deg,#ffffff,#e6eaf2)' },
          { v: 'liquid-glass', label: 'Apple Liquid Glass', desc: '液态玻璃分层 + 镜面高光', swatch: 'linear-gradient(135deg,#dff2fe,#ede9fe,#fce7f3)' },
          { v: 'minimal-flat', label: '极简纯平', desc: '零阴影零模糊、低功耗', swatch: '#ffffff' },
          { v: 'warm-paper', label: '柔光纸感', desc: '暖米白 / 深棕炭护眼', swatch: 'linear-gradient(135deg,#faf8f2,#e6dfd0)' },
          { v: 'swiss-mono', label: '终端极客', desc: '硬朗描边 + 等宽元信息', swatch: 'linear-gradient(135deg,#f8f9f6,#d6ddd0)' },
        ]},
        { type: 'segmented', key: 'uiIntensity', label: '质感强弱', hint: '调节液态玻璃透度、镜面高光与层级深度（实时预览）', value: 2, options: [
          { v: 1, label: '轻 · 克制' }, { v: 2, label: '标准' }, { v: 3, label: '强 · 高透' },
        ]},
        { type: 'segmented', key: 'uiRadius', label: '圆角松紧', hint: '统一调节卡片、按钮、输入框与 HUD 的圆角弧度', value: 'md', options: [
          { v: 'tight', label: '紧凑' }, { v: 'md', label: '标准' }, { v: 'soft', label: '圆润' },
        ]},
        { type: 'accents', key: 'uiAccent', label: '强调色', hint: '切换选中态、发送键、链接与焦点高亮的主色', value: 'blue', options: [
          { v: 'blue', label: 'Apple 蓝', color: '#007aff' },
          { v: 'terracotta', label: '陶土橙', color: '#c96442' },
          { v: 'emerald', label: '翡翠绿', color: '#0f9f6e' },
          { v: 'violet', label: '紫罗兰', color: '#7c3aed' },
          { v: 'graphite', label: '石墨黑', color: '#374151' },
        ]},
        { type: 'toggle', key: 'uiGlassBlur', label: '背景模糊（GPU 合成）', hint: '关闭即进入「零模糊省电模式」，仅保留高光与半透层次', value: true },
      ]},
      { title: '字体', items: [
        { type: 'stepper', key: 'fontSize', label: '字号大小', hint: '正文/输入框/信息行同步缩放，默认 16', value: 16, min: 10, max: 20, unit: 'px' },
      ]},
      { title: '行为', items: [
        { type: 'select', key: 'stepDetail', label: '工作步骤展示', hint: '选择希望看到多少工具调用细节', value: '详细', options: ['详细', '简洁'] },
        { type: 'toggle', key: 'streamThink', label: '流式思考', hint: '实时显示模型的思考过程（需上游已开启思考输出）', value: true },
        { type: 'action', key: 'reasoningUpstream', label: '上游思考输出', hint: '关闭时 CLI 一句推理都不下发，「思考过程」必然是空的',
          actionLabel: '检查', run: (row) => enableUpstreamReasoning(row) },
        { type: 'toggle', key: 'autoCollapse', label: '工作步骤收起时机', hint: '回答结束后自动收起工作步骤', value: true },
      ]},
    ],
  },
  {
    id: 'model', label: '模型', ico: '▤', custom: 'model',
    desc: '模型提供商与已配置模型来自 hermes CLI（providers.json / models.json）。',
  },
  {
    id: 'profile', label: 'Profile', ico: '◈', custom: 'profile',
    desc: '每个 profile 是一整套独立实例：各自的会话库、插件、技能、模型与凭证。切换后整个应用改用另一套。',
  },
  {
    id: 'shortcuts', label: '快捷键', ico: '⌨', custom: 'shortcuts',
    desc: '点击键位后按下新组合即可录制。必须带 ⌘ / Ctrl，Escape 与 ? 为系统保留键，冲突会被拒绝。',
  },
  {
    id: 'memory', label: '记忆', ico: '◈', custom: 'memory',
    desc: '只读查看 CLI 记忆状态与内置记忆文件；启停、重置等写操作仍以 hermes CLI 为准，桌面端不代劳。',
  },
  {
    id: 'tools', label: '工具集', ico: '⛭', custom: 'tools',
    desc: '控制 agent 在 CLI 平台能用哪些能力（shell、文件、浏览器等）。开关直接写 hermes CLI 配置，每次操作后回读确认，桌面端不缓存状态。',
  },
  {
    id: 'health', label: '健康检查', ico: '✚', custom: 'health',
    desc: '只读诊断，原样展示 CLI 输出；退出码非 0 有时只是「有建议」，不等于配置损坏。深度体检约 40 秒。',
  },
  {
    id: 'mcp', label: 'MCP 服务器', ico: '◇', custom: 'mcp',
    desc: '连接测试只读取不改动；添加会写入 CLI 的 config.yaml 并真实连接远端，移除需二次确认。增删的结果以 CLI 回读为准。',
  },
  {
    id: 'cron', label: '定时任务', ico: '◷', custom: 'cron',
    desc: '新建任务一律创建为暂停，不会立刻唤醒 agent 消耗额度；恢复、立即运行、移除都要二次确认。',
  },
  {
    id: 'kanban', label: '看板编排', ico: '◱', custom: 'kanban',
    desc: '看板卡片的自动处理方式。三档模式是 config.yaml 里两个开关的派生值；桌面端不缓存，每次打开都回读。',
  },
];
const SETTINGS_STORE_KEY = 'hermes.settings';
const SETTINGS_DEFAULTS = {
  theme: 'light', uiPreset: 'native', uiIntensity: 2, uiRadius: 'md', uiAccent: 'blue', uiGlassBlur: true,
  fontSize: 16, approvalMode: '工作区内修改',
  stepDetail: '详细', streamThink: true, autoCollapse: true,
};
const SETTINGS_ENUMS = {
  theme: ['light', 'dark', 'system'],
  uiPreset: ['native', 'liquid-glass', 'minimal-flat', 'warm-paper', 'swiss-mono'],
  uiIntensity: [1, 2, 3],
  uiRadius: ['tight', 'md', 'soft'],
  uiAccent: ['blue', 'terracotta', 'emerald', 'violet', 'graphite'],
  approvalMode: ['工作区内修改', '自动批准全部', '每次询问'],
  stepDetail: ['详细', '简洁'],
};
const LIVE_PREVIEW_KEYS = new Set(['theme', 'uiPreset', 'uiIntensity', 'uiRadius', 'uiAccent', 'uiGlassBlur', 'fontSize']);
function previewSettingsIfLive(key) {
  if (!LIVE_PREVIEW_KEYS.has(key)) return;
  if (typeof applySettings === 'function') {
    applySettings({ ...settingsRead(), ...cleanSettings(settingsDraft) });
  }
}
/** 设置值会被拼进 innerHTML：类型 + 枚举 + 范围全部收敛，杜绝存储型 XSS，
 *  也防止被篡改的 localStorage 把任意 HTML 带进设置页。 */
function cleanSettings(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, def] of Object.entries(SETTINGS_DEFAULTS)) {
    const v = raw[k];
    if (v === undefined || typeof v !== typeof def) continue;
    if (SETTINGS_ENUMS[k] && !SETTINGS_ENUMS[k].includes(v)) continue;
    if (k === 'fontSize' && (!Number.isFinite(v) || v < 10 || v > 20)) continue;
    out[k] = v;
  }
  return out;
}
function settingsRead() {
  let raw = null;
  try { raw = JSON.parse(safeGet(SETTINGS_STORE_KEY) || '{}'); } catch {}
  return cleanSettings(raw);
}
const SettingsStore = {
  get(k, fallback) { const s = settingsRead(); return s[k] !== undefined ? s[k] : fallback; },
  set(patch) {
    const next = { ...settingsRead(), ...cleanSettings(patch) };
    return safeSet(SETTINGS_STORE_KEY, JSON.stringify(next));
  },
  // 预留：接入 hermes config.yaml 时在此切换为 IPC provider，渲染层无需改动
};
let settingsCat = 'general';
let settingsDraft = {};      // 当前编辑中的值（key → value）
function settingsValue(key, fallback) {
  return settingsDraft[key] !== undefined ? settingsDraft[key] : SettingsStore.get(key, fallback);
}
function hasDirtySettingsDraft() {
  return Object.entries(settingsDraft).some(([k, v]) => v !== SettingsStore.get(k, SETTINGS_DEFAULTS[k]));
}
function hideUnsavedSettingsBar() {
  const bar = $('#settings-page .set-unsaved-bar');
  if (bar) bar.hidden = true;
}
function markSettingsDirty() {
  const dirty = hasDirtySettingsDraft();
  $('#set-save').classList.toggle('dirty', dirty);
  $('#set-hint').textContent = dirty ? '有未保存的更改' : '更改需保存后生效';
  if (!dirty) hideUnsavedSettingsBar();
}
function toggleSettings(show) {
  const page = $('#settings-page');
  const wasOpen = !!(page && !page.hidden);
  page.hidden = !show;
  hideUnsavedSettingsBar();
  if (show) {
    settingsDraft = {};
    $('#set-save').classList.remove('dirty');
    $('#set-hint').textContent = '更改需保存后生效';
    renderSettingsNav(); renderSettingsPanel();
    $('#set-panel').scrollTop = 0;
    // 预取两份「贵列表」：工具集 6.5–7.5s、MCP 约 2.5s。缓存命中时这两个调用
    // 是毫秒级（不会起子进程），过期才在后台重拉；用户点分类时通常已经就绪。
    if (isNativeCLI()) {
      try { api.toolsList(); api.mcpList(); } catch {}
    }
    const activeNav = $('#set-nav .set-nav-item.active') || $('#set-close');
    if (activeNav) { try { activeNav.focus({ preventScroll: true }); } catch {} }
  } else {
    if (typeof window.closeUiSelects === 'function') window.closeUiSelects();
    if (typeof subscribeCatalog === 'function') subscribeCatalog(null);
    settingsDraft = {};
    if (wasOpen && typeof applySettings === 'function') applySettings();
  }
}
function requestCloseSettings() {
  if ($('#settings-page').hidden) return;
  if (!hasDirtySettingsDraft()) { toggleSettings(false); return; }
  const box = $('#settings-page .settings-box');
  let bar = box && box.querySelector('.set-unsaved-bar');
  if (!bar && box) {
    bar = document.createElement('div');
    bar.className = 'set-unsaved-bar';
    bar.setAttribute('role', 'alertdialog');
    bar.setAttribute('aria-label', '未保存的设置更改');
    bar.innerHTML = '<span class="set-unsaved-msg">「通用设置」有未保存的更改，离开将丢失。</span>' +
      '<button type="button" class="mk-btn primary" data-set-unsaved="save">保存并关闭</button>' +
      '<button type="button" class="mk-btn danger" data-set-unsaved="discard">放弃更改</button>' +
      '<button type="button" class="mk-btn" data-set-unsaved="stay">继续编辑</button>';
    bar.onclick = (e) => {
      const act = e.target.closest && e.target.closest('[data-set-unsaved]');
      if (!act) return;
      const what = act.dataset.setUnsaved;
      if (what === 'save') { $('#set-save').click(); toggleSettings(false); }
      else if (what === 'discard') { settingsDraft = {}; toggleSettings(false); }
      else { hideUnsavedSettingsBar(); }
    };
    const foot = box.querySelector('.set-foot');
    if (foot) box.insertBefore(bar, foot); else box.appendChild(bar);
  }
  if (bar) {
    bar.hidden = false;
    const stay = bar.querySelector('[data-set-unsaved="stay"]');
    if (stay) { try { stay.focus({ preventScroll: true }); } catch {} }
  }
}
const SET_CAT_ICONS = {
  general: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.5M8 12.7v1.5M1.8 8h1.5M12.7 8h1.5M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1"/></svg>',
  model: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2"/><path d="M2.2 6.2h11.6M6.2 6.2v7.6"/></svg>',
  profile: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="5.5" r="2.5"/><path d="M3.2 13.5c.8-2.3 2.5-3.5 4.8-3.5s4 1.2 4.8 3.5"/></svg>',
  shortcuts: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><rect x="1.8" y="3.5" width="12.4" height="9" rx="1.8"/><path d="M4.5 6.8h1M7.5 6.8h1M10.5 6.8h1M5 9.8h6"/></svg>',
  memory: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="8" cy="4" rx="5" ry="1.8"/><path d="M3 4v8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8V4M3 8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8"/></svg>',
  tools: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M10.8 2.6a3.2 3.2 0 0 0-3.7 4.4L3 11.1a1.3 1.3 0 0 0 1.9 1.9L9 8.9a3.2 3.2 0 0 0 4.4-3.7l-1.9 1.9-1.5-1.5 1.8-3Z"/></svg>',
  health: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="5.8"/><path d="M8 5.2v5.6M5.2 8h5.6"/></svg>',
  mcp: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.2 13.2 5.2v5.6L8 13.8 2.8 10.8V5.2Z"/><path d="M8 8v5.8M8 8l5.2-2.8M8 8 2.8 5.2"/></svg>',
  cron: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="5.8"/><path d="M8 4.8V8l2.5 1.5"/></svg>',
  kanban: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><rect x="2.2" y="2.4" width="11.6" height="11.2" rx="1.8"/><path d="M6 2.4v11.2M10 2.4v11.2"/></svg>',
};
const THEME_CARD_ICONS = {
  light: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round"><circle cx="9" cy="9" r="3.2"/><path d="M9 2v1.6M9 14.4V16M2 9h1.6M14.4 9H16M4.1 4.1l1.1 1.1M12.8 12.8l1.1 1.1M13.9 4.1l-1.1 1.1M5.2 12.8l-1.1 1.1"/></svg>',
  dark: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><path d="M14.3 10.9A5.7 5.7 0 0 1 7.1 3.7a5.9 5.9 0 1 0 7.2 7.2Z"/></svg>',
  system: '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"><rect x="2.3" y="3" width="13.4" height="9.2" rx="1.6"/><path d="M6.3 15h5.4M9 12.2V15"/></svg>',
};
function renderSettingsNav() {
  const nav = $('#set-nav'); nav.innerHTML = '';
  nav.setAttribute('role', 'tablist');
  nav.setAttribute('aria-label', '设置分类');
  nav.setAttribute('aria-orientation', 'vertical');
  SETTINGS_CATEGORIES.forEach((c) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'set-nav-item' + (c.id === settingsCat ? ' active' : '');
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', c.id === settingsCat ? 'true' : 'false');
    const icoHtml = SET_CAT_ICONS[c.id] || esc(c.ico);
    b.innerHTML = `<span class="set-nav-ico" aria-hidden="true">${icoHtml}</span>${esc(c.label)}`;
    b.onclick = () => {
      const prevIdx = SETTINGS_CATEGORIES.findIndex((x) => x.id === settingsCat);
      const nextIdx = SETTINGS_CATEGORIES.findIndex((x) => x.id === c.id);
      const dir = prevIdx >= 0 && nextIdx >= 0 && prevIdx !== nextIdx ? (nextIdx > prevIdx ? 1 : -1) : 0;
      settingsCat = c.id;
      renderSettingsNav();
      renderSettingsPanel();
      if (dir && typeof animateTabPanel === 'function') animateTabPanel($('#set-panel'), dir, 'y');
    };
    nav.appendChild(b);
  });
  if (!nav._keyBound) {
    nav._keyBound = true;
    nav.addEventListener('keydown', (e) => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
      const tabs = Array.from(nav.querySelectorAll('.set-nav-item'));
      if (!tabs.length) return;
      const idx = tabs.indexOf(document.activeElement);
      let next = 0;
      if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = tabs.length - 1;
      else if (e.key === 'ArrowDown') next = idx < 0 ? 0 : (idx + 1) % tabs.length;
      else next = idx < 0 ? tabs.length - 1 : (idx - 1 + tabs.length) % tabs.length;
      e.preventDefault();
      tabs[next].click();
      const updated = nav.querySelectorAll('.set-nav-item')[next];
      if (updated) { try { updated.focus({ preventScroll: true }); } catch {} }
    });
  }
}
function setRow(label, hint, control) {
  const row = document.createElement('div'); row.className = 'set-row';
  row.innerHTML = `<div class="set-row-main"><div class="set-row-label">${esc(label)}</div>${hint ? `<div class="set-row-hint">${esc(hint)}</div>` : ''}</div>`;
  row.appendChild(control);
  return row;
}
function buildControl(c) {
  const val = () => settingsValue(c.key, c.value);
  if (c.type === 'select') {
    const sel = document.createElement('hm-select');
    sel.className = 'ui-select set-hm-select';
    sel.setAttribute('aria-label', c.label);
    sel.setOptions((c.options || []).map((o) => ({ value: o, label: o })));
    sel.value = val();
    sel.addEventListener('change', () => {
      settingsDraft[c.key] = sel.value;
      markSettingsDirty();
    });
    if (typeof guardFieldKey === 'function') guardFieldKey(sel, () => sel.blur());
    return sel;
  }
  if (c.type === 'toggle') {
    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'plg-switch' + (val() ? ' on' : ''); sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', val() ? 'true' : 'false');
    sw.onclick = () => {
      sw.classList.toggle('on');
      const next = sw.classList.contains('on');
      sw.setAttribute('aria-checked', next ? 'true' : 'false');
      settingsDraft[c.key] = next;
      markSettingsDirty();
      previewSettingsIfLive(c.key);
    };
    return sw;
  }
  if (c.type === 'stepper') {
    const wrap = document.createElement('div'); wrap.className = 'set-stepper';
    const num = document.createElement('span'); num.className = 'set-step-num'; num.textContent = val();
    const unit = document.createElement('span'); unit.className = 'set-step-unit'; unit.textContent = c.unit || '';
    const minus = document.createElement('button'); minus.textContent = '−'; minus.setAttribute('aria-label', '减小字号');
    const plus = document.createElement('button'); plus.textContent = '＋'; plus.setAttribute('aria-label', '增大字号');
    const clamp = (v) => Math.min(c.max, Math.max(c.min, v));
    minus.onclick = () => { settingsDraft[c.key] = clamp((+num.textContent) - 1); num.textContent = settingsDraft[c.key]; markSettingsDirty(); previewSettingsIfLive(c.key); };
    plus.onclick = () => { settingsDraft[c.key] = clamp((+num.textContent) + 1); num.textContent = settingsDraft[c.key]; markSettingsDirty(); previewSettingsIfLive(c.key); };
    wrap.append(minus, num, unit, plus);
    return wrap;
  }
  if (c.type === 'cards') {
    const wrap = document.createElement('div'); wrap.className = 'set-cards';
    const cards = c.options.map((o) => {
      const card = document.createElement('button');
      card.type = 'button';
      const icoHtml = THEME_CARD_ICONS[o.v] || esc(o.ico);
      card.innerHTML = `<span class="set-card-ico" aria-hidden="true">${icoHtml}</span>${esc(o.label)}`;
      card.onclick = () => { settingsDraft[c.key] = o.v; markSettingsDirty(); previewSettingsIfLive(c.key); sync(); };
      wrap.appendChild(card);
      return { o, card };
    });
    const sync = () => {
      const cur = val();
      cards.forEach(({ o, card }) => {
        const active = o.v === cur;
        card.className = 'set-card' + (active ? ' active' : '');
        card.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    };
    sync();
    return wrap;
  }
  if (c.type === 'presets') {
    const wrap = document.createElement('div'); wrap.className = 'set-preset-grid';
    const cards = c.options.map((o) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.innerHTML = `<span class="set-preset-swatch" style="background:${o.swatch}" aria-hidden="true"></span>` +
        `<span class="set-preset-meta"><strong>${esc(o.label)}</strong><span>${esc(o.desc || '')}</span></span>`;
      card.onclick = () => { settingsDraft[c.key] = o.v; markSettingsDirty(); previewSettingsIfLive(c.key); sync(); };
      wrap.appendChild(card);
      return { o, card };
    });
    const sync = () => {
      const cur = val();
      cards.forEach(({ o, card }) => {
        const active = o.v === cur;
        card.className = 'set-preset-card' + (active ? ' active' : '');
        card.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    };
    sync();
    return wrap;
  }
  if (c.type === 'segmented') {
    const wrap = document.createElement('div'); wrap.className = 'set-seg';
    const btns = c.options.map((o) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = o.label;
      btn.onclick = () => { settingsDraft[c.key] = o.v; markSettingsDirty(); previewSettingsIfLive(c.key); sync(); };
      wrap.appendChild(btn);
      return { o, btn };
    });
    const sync = () => {
      const cur = val();
      btns.forEach(({ o, btn }) => {
        const active = o.v === cur;
        btn.className = active ? 'on' : '';
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    };
    sync();
    return wrap;
  }
  if (c.type === 'accents') {
    const wrap = document.createElement('div'); wrap.className = 'set-accent-row';
    const btns = c.options.map((o) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.style.background = o.color;
      btn.title = o.label;
      btn.setAttribute('aria-label', o.label);
      btn.onclick = () => { settingsDraft[c.key] = o.v; markSettingsDirty(); previewSettingsIfLive(c.key); sync(); };
      wrap.appendChild(btn);
      return { o, btn };
    });
    const sync = () => {
      const cur = val();
      btns.forEach(({ o, btn }) => {
        const active = o.v === cur;
        btn.className = 'set-accent-dot' + (active ? ' on' : '');
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    };
    sync();
    return wrap;
  }
  if (c.type === 'action') {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'mk-btn'; btn.textContent = c.actionLabel || '执行';
    btn.onclick = () => { if (typeof c.run === 'function') c.run(btn.closest('.set-row')); };
    return btn;
  }
  if (c.type === 'text') {
    const input = document.createElement('input');
    input.className = 'set-input'; input.value = val(); input.spellcheck = false;
    input.oninput = () => { settingsDraft[c.key] = input.value; markSettingsDirty(); };
    return input;
  }
  return document.createElement('div');
}
/* 异步 custom 面板的代次戳：切分类后旧 CLI 结果不得写进新面板。 */
let settingsPanelEpoch = 0;
function renderSettingsPanel() {
  if (typeof window.closeUiSelects === 'function') window.closeUiSelects();
  if (typeof subscribeCatalog === 'function') subscribeCatalog(null);
  const cat = SETTINGS_CATEGORIES.find((c) => c.id === settingsCat);
  const panel = $('#set-panel'); panel.innerHTML = '';
  settingsPanelEpoch++;
  // 底部栏是「保存到本地设置」的语义；自带「应用」按钮的面板会把它收起来，
  // 切回来时必须还原，否则别的分类会失去保存入口。
  const saveBtn = $('#set-save'), cancelBtn = $('#set-cancel'), hintEl = $('#set-hint');
  const isGeneral = cat.id === 'general';
  const hasDraft = hasDirtySettingsDraft();
  if (saveBtn) saveBtn.hidden = !isGeneral && !hasDraft;
  if (cancelBtn) cancelBtn.textContent = isGeneral || hasDraft ? '取消' : '关闭';
  if (hintEl) {
    if (!isGeneral) hintEl.textContent = hasDraft ? '通用设置尚有未保存更改' : '';
    else if (hasDraft) hintEl.textContent = '有未保存的更改';
    else hintEl.textContent = '更改需保存后生效';
  }
  if (cat.custom === 'model') { renderModelPanel(panel, cat); return; }
  if (cat.custom === 'profile') { renderProfilePanel(panel, cat); return; }
  if (cat.custom === 'shortcuts') { renderShortcutPanel(panel, cat); return; }
  if (cat.custom === 'memory') { renderMemoryPanel(panel, cat); return; }
  if (cat.custom === 'tools') { renderToolsPanel(panel, cat); return; }
  if (cat.custom === 'health') { renderHealthPanel(panel, cat); return; }
  if (cat.custom === 'mcp') { renderMcpPanel(panel, cat); return; }
  if (cat.custom === 'cron') { renderCronPanel(panel, cat); return; }
  if (cat.custom === 'kanban') { renderKanbanModePanel(panel, cat); return; }
  cat.groups.forEach((g) => {
    const gt = document.createElement('div'); gt.className = 'pp-group-label'; gt.textContent = g.title;
    panel.appendChild(gt);
    g.items.forEach((c) => {
      if (g.bare || c.bare) { panel.appendChild(buildControl(c)); return; }
      panel.appendChild(setRow(c.label, c.hint, buildControl(c)));
    });
  });
}
/**
 * 设置页「默认模型」区块：状态对照 + 一键写入桌面端默认模型。
 * 置于「模型提供商」之前——先确认当前生效值，再看可用来源。
 * 只经 setModel → cfg:set 写 userData/config.json，绝不写 CLI 的 config.yaml。
 */
function buildDefaultModelBlock(ms, models) {
  const cliDefault = (ms && ms.defaultModel) || '';
  const rows = modelRows(ms, models, state.config.model);
  const block = document.createElement('section');
  block.className = 'dm-block';

  const title = document.createElement('div');
  title.className = 'pp-group-label'; title.textContent = '默认模型';
  block.appendChild(title);
  const desc = document.createElement('div');
  desc.className = 'set-desc dm-desc';
  desc.textContent = '桌面端默认模型保存在本机配置，新会话自动沿用；CLI 全局默认仅作对照，不会被修改。';
  block.appendChild(desc);

  const stateCard = document.createElement('div');
  stateCard.className = 'dm-state';
  stateCard.setAttribute('aria-live', 'polite');
  const mkRow = (label) => {
    const row = document.createElement('div'); row.className = 'dm-state-row';
    const k = document.createElement('span'); k.className = 'dm-state-k'; k.textContent = label;
    const v = document.createElement('span'); v.className = 'dm-state-v';
    const tag = document.createElement('span'); tag.className = 'dm-tag';
    row.append(k, v, tag);
    stateCard.appendChild(row);
    return { v, tag };
  };
  const curRow = mkRow('当前默认');
  const cliRow = mkRow('CLI 默认');
  block.appendChild(stateCard);

  const actions = document.createElement('div');
  actions.className = 'dm-actions';
  const label = document.createElement('label');
  label.className = 'dm-select-label'; label.textContent = '选择模型';
  const select = document.createElement('hm-select');
  select.className = 'dm-select';
  select.setAttribute('aria-label', '选择要设为默认模型的模型');
  const dmOptions = () => select.setOptions(rows.map((r) => ({
    value: r.provider ? `${r.provider}\0${r.key}` : r.key,
    label: r.tag ? `${r.name} · ${r.tag}` : r.name,
  })));
  dmOptions();
  label.appendChild(select);
  const setBtn = document.createElement('button');
  setBtn.type = 'button'; setBtn.className = 'mk-btn primary dm-set';
  setBtn.textContent = '设为默认模型';
  const follow = document.createElement('button');
  follow.type = 'button'; follow.className = 'dm-link';
  follow.textContent = '跟随 CLI 默认';
  actions.append(label, setBtn, follow);
  block.appendChild(actions);

  const note = document.createElement('div');
  note.className = 'dm-note';
  note.textContent = '点击后立即写入桌面端配置并同步顶部模型选择器；不会改动 CLI 配置文件。';
  block.appendChild(note);

  function sync() {
    const cur = state.config.model || '';
    const curProv = state.config.modelProvider || '';
    const same = !!cliDefault && cur === cliDefault && (!curProv || !ms || !ms.provider || curProv === ms.provider);
    curRow.v.textContent = cur ? (curProv ? `${curProv} / ${cur}` : cur) : '未设置';
    curRow.tag.textContent = cur ? '已生效' : '未设置';
    curRow.tag.className = 'dm-tag' + (cur ? ' on' : '');
    cliRow.v.textContent = cliDefault ? ((ms && ms.provider) ? `${ms.provider} / ${cliDefault}` : cliDefault) : '不可读取';
    cliRow.tag.textContent = cliDefault ? (same ? '一致' : '不同') : '未知';
    cliRow.tag.className = 'dm-tag' + (same ? ' on' : (cliDefault ? ' warn' : ''));
    const curVal = curProv ? `${curProv}\0${cur}` : cur;
    if (cur && !rows.some((r) => (r.provider ? `${r.provider}\0${r.key}` : r.key) === curVal || r.key === cur)) {
      rows.push({ key: cur, provider: curProv, name: cur + ' · 当前配置' });
      dmOptions();
    }
    const matched = rows.find((r) => (r.provider ? `${r.provider}\0${r.key}` : r.key) === curVal)
      || rows.find((r) => r.key === cur)
      || rows.find((r) => r.key === cliDefault)
      || rows[0];
    select.value = matched ? (matched.provider ? `${matched.provider}\0${matched.key}` : matched.key) : '';
    setBtn.disabled = !select.value;
    follow.disabled = !cliDefault || same;
  }
  setBtn.onclick = () => {
    const raw = select.value;
    if (!raw) return;
    const idx = raw.indexOf('\0');
    const prov = idx >= 0 ? raw.slice(0, idx) : '';
    const v = idx >= 0 ? raw.slice(idx + 1) : raw;
    state.config.modelProvider = prov;
    setModel(v);
    sync();
    a11y('默认模型已设为 ' + (prov ? `${prov} / ${v}` : v));
  };
  follow.onclick = () => {
    if (!cliDefault) return;
    state.config.modelProvider = (ms && ms.provider) || '';
    setModel(cliDefault);
    sync();
    a11y('已跟随 CLI 默认模型 ' + cliDefault);
  };
  // 表单内 Escape 只失焦，不冒泡到全局（否则会关掉整个设置页 / 中断生成回合）
  guardFieldKey(select, () => select.blur());
  sync();
  return block;
}

async function renderModelPanel(panel, cat) {
  // 本面板是 async：切分类后旧响应不得写进同一个 #set-panel
  const epoch = settingsPanelEpoch;
  const alive = () => epoch === settingsPanelEpoch;
  // 三路只读并行（configModelState 是纯文件读取、零子进程），任一失败降级为空列表不阻断面板
  const [ms, provRes, modelRes] = await Promise.all([
    (isNativeCLI() && typeof api.configModelState === 'function')
      ? api.configModelState().catch(() => null) : Promise.resolve(null),
    isNativeCLI() ? api.configProviders().catch(() => null) : Promise.resolve(null),
    isNativeCLI() ? api.configModels().catch(() => null) : Promise.resolve(null),
  ]);
  if (!alive()) return;
  const providers = provRes && provRes.ok ? arr(provRes.providers) : [];
  const models = modelRes && modelRes.ok ? arr(modelRes.models) : [];

  panel.appendChild(buildDefaultModelBlock(ms, models));

  const head = document.createElement('div');
  head.innerHTML = `<div class="pp-group-label">提供商</div><div class="set-desc">${cat.desc}</div>`;
  panel.appendChild(head);
  const list = document.createElement('div'); list.className = 'set-provider-list';
  panel.appendChild(list);
  if (!providers.length) {
    const empty = document.createElement('div'); empty.className = 'set-row';
    empty.innerHTML = `<div class="set-row-main"><div class="set-row-label">${isNativeCLI() ? '未找到模型提供商' : '演示模式'}</div><div class="set-row-hint">${isNativeCLI() ? '检查 ~/.hermes/providers.json 或通过 hermes CLI 登录配置' : '真机运行时此处展示 hermes 的模型提供商'}</div></div>`;
    list.appendChild(empty);
  } else {
    providers.forEach((p) => {
      const slug = p.slug || p.name;
      const count = typeof p.modelCount === 'number'
        ? p.modelCount
        : models.filter((m) => m.provider === slug || m.provider === p.name).length;
      const row = document.createElement('div'); row.className = 'set-provider';
      row.innerHTML = `
        <span class="set-provider-dot"></span>
        <span class="set-provider-main">
          <span class="set-provider-name">${esc(p.name)}</span>
          <span class="set-provider-hint">${esc(p.baseUrl || '')}${count ? ` · ${count} 个模型` : ''}</span>
        </span>
        <button class="set-provider-edit" title="只读列表：点击打开配置文件">只读 · 打开配置</button>`;
      row.querySelector('.set-provider-edit').onclick = () => {
        if (isNativeCLI() && typeof api.configOpenFile === 'function') {
          api.configOpenFile('providersJson').then((r) => {
            if (!r || !r.ok) toast((r && r.error) || '请通过 hermes CLI 编辑 ~/.hermes/providers.json', 2400);
          }).catch(() => toast('请通过 hermes CLI 编辑 ~/.hermes/providers.json', 2400));
        } else {
          toast('提供商列表为只读（请通过 hermes CLI 编辑 providers.json）', 2400);
        }
      };
      list.appendChild(row);
    });
  }
  const add = document.createElement('button'); add.className = 'set-add-provider'; add.textContent = '配置说明：通过 CLI 添加/修改提供商（只读）';
  add.onclick = () => toast('请通过 hermes CLI 配置提供商（hermes login / config.yaml）', 2400);
  panel.appendChild(add);
}
/* ---------- 设置页：快捷键自定义（立即生效，独立存储） ---------- */
function shortcutsReset() {
  const ok = safeSet(SHORTCUT_STORE_KEY, '{}');
  _shortcutCache = null;
  return ok;
}
function renderShortcutPanel(panel, cat) {
  const head = document.createElement('div');
  head.innerHTML = `<div class="pp-group-label">键盘快捷键</div><div class="set-desc">${esc(cat.desc)}</div>`;
  panel.appendChild(head);
  const map = shortcutMap();
  const groups = [...new Set(SHORTCUT_DEFS.map((d) => d.group))];
  groups.forEach((g) => {
    const gt = document.createElement('div'); gt.className = 'pp-group-label'; gt.textContent = g;
    panel.appendChild(gt);
    SHORTCUT_DEFS.filter((d) => d.group === g).forEach((d) => {
      const row = document.createElement('div'); row.className = 'set-row';
      row.innerHTML = `<div class="set-row-main"><div class="set-row-label">${esc(d.label)}</div>` +
        `<div class="set-row-hint">默认 ${esc(comboLabel(d.def))}</div></div>`;
      const wrap = document.createElement('div'); wrap.className = 'sk-control';
      const btn = document.createElement('button');
      btn.className = 'sk-key'; btn.type = 'button';
      btn.textContent = comboLabel(map[d.id]);
      btn.setAttribute('aria-label', `${d.label}，当前 ${comboLabel(map[d.id])}，点击录制新快捷键`);
      btn.onclick = () => {
        if (shortcutCapture) return;
        btn.classList.add('capturing'); btn.textContent = '请按组合键…';
        beginShortcutCapture(d.id, (combo, err) => {
          if (combo) shortcutsSave({ [d.id]: combo });
          if (err) toast(err, 2400);
          else toast(`${d.label} → ${comboLabel(combo)}`, 1800);
          renderSettingsPanel(); // 重绘以反映新键位 / 取消状态
          renderHelp(true);      // 帮助页同步，不残留旧键位
        });
      };
      const reset = document.createElement('button');
      reset.className = 'sk-reset'; reset.type = 'button';
      reset.textContent = '恢复默认'; reset.title = `恢复为 ${comboLabel(d.def)}`;
      reset.disabled = map[d.id] === d.def;
      reset.onclick = () => {
        const next = { ...shortcutsRead() }; delete next[d.id];
        shortcutsSave(next);
        renderSettingsPanel(); renderHelp(true);
        toast(`${d.label} 已恢复默认`, 1600);
      };
      wrap.append(btn, reset);
      row.appendChild(wrap);
      panel.appendChild(row);
    });
  });
  const foot = document.createElement('div'); foot.className = 'sk-foot';
  const note = document.createElement('span');
  note.textContent = '修改立即生效并保存在本机；Escape 保留给浮层关闭与中断生成，? 保留给帮助。';
  const all = document.createElement('button');
  all.type = 'button'; all.className = 'sk-reset'; all.textContent = '全部恢复默认';
  all.onclick = () => { shortcutsReset(); renderSettingsPanel(); renderHelp(true); toast('快捷键已全部恢复默认', 1600); };
  foot.append(note, all);
  panel.appendChild(foot);
}

/* ---------- 设置页：记忆（只读诊断 + 文件元信息，无写操作） ---------- */
async function renderMemoryPanel(panel, cat) {
  const epoch = settingsPanelEpoch;
  const alive = () => epoch === settingsPanelEpoch;
  const head = document.createElement('div');
  head.innerHTML = `<div class="pp-group-label">记忆状态</div><div class="set-desc">${esc(cat.desc)}</div>`;
  panel.appendChild(head);
  const statusBox = document.createElement('div'); statusBox.className = 'mem-status';
  statusBox.textContent = isNativeCLI() ? '正在读取…' : '演示模式：需要桌面端原生环境读取 CLI 记忆状态。';
  panel.appendChild(statusBox);
  const refresh = document.createElement('button');
  refresh.type = 'button'; refresh.className = 'mem-refresh'; refresh.textContent = '刷新 CLI 状态';
  refresh.disabled = !isNativeCLI();
  refresh.onclick = async () => {
    refresh.disabled = true; statusBox.textContent = '正在执行只读诊断（hermes memory status）…';
    try {
      const r = await api.diagnosticsRun('memory:status');
      statusBox.textContent = r && r.text ? r.text : (r && r.error) || 'CLI 未返回内容';
      statusBox.classList.toggle('is-error', !(r && r.ok));
    } catch (e) { statusBox.textContent = '读取失败：' + (e && e.message ? e.message : e); statusBox.classList.add('is-error'); }
    refresh.disabled = false;
  };
  panel.appendChild(refresh);

  const fTitle = document.createElement('div'); fTitle.className = 'pp-group-label'; fTitle.textContent = '内置记忆文件';
  panel.appendChild(fTitle);
  const list = document.createElement('div'); list.className = 'mem-files';
  list.innerHTML = '<div class="set-row-hint">正在读取…</div>';
  panel.appendChild(list);
  const note = document.createElement('div'); note.className = 'pf-note';
  note.innerHTML = `内置记忆（<code>MEMORY.md</code> / <code>USER.md</code>）由 hermes CLI 始终启用；` +
    `外部记忆 provider 的启停、配置与重置是交互式写操作，桌面端不代劳，请在终端执行 ` +
    `<code>hermes memory setup|off|reset</code>。此页只读取状态与文件元信息，不读取记忆正文、不改动任何文件。`;
  panel.appendChild(note);

  let files = [];
  if (isNativeCLI()) {
    try { const r = await api.diagnosticsMemoryFiles(); if (r && r.ok) files = arr(r.files); } catch {}
  }
  if (!alive()) return;
  list.innerHTML = '';
  if (!files.length) {
    list.innerHTML = '<div class="set-row-hint">未读取到记忆文件信息。</div>';
  } else {
    files.forEach((f) => {
      const row = document.createElement('div'); row.className = 'set-row';
      const when = f.mtime ? new Date(f.mtime).toLocaleString('zh-CN') : '—';
      row.innerHTML = `<div class="set-row-main"><div class="set-row-label">${esc(f.name)}</div>` +
        `<div class="set-row-hint">${f.exists ? `${fmtBytes(f.bytes)} · 更新于 ${esc(when)}` : '尚未创建'}</div></div>`;
      const open = document.createElement('button');
      open.type = 'button'; open.className = 'sk-reset'; open.textContent = '打开文件';
      open.disabled = !f.exists || !isNativeCLI();
      open.onclick = async () => {
        const key = f.name === 'MEMORY.md' ? 'memoryMd' : 'userMd';
        const r = await api.configOpenFile(key);
        if (!r || !r.ok) toast((r && r.error) || '打开失败', 2200);
      };
      row.appendChild(open);
      list.appendChild(row);
    });
  }
  // 打开设置页即拉取一次只读状态，不阻塞其它分区
  if (isNativeCLI()) refresh.click();
}

/* ---------- 设置页：健康检查（只读诊断，原样展示 CLI 输出） ----------
   不做结构化解析：CLI 的排版本 / 文案随版本变，把「✓」硬解析成布尔很容易误报。
   退出码非 0 也可能只是 doctor 报告了待办建议，因此状态区分：
     有输出 → 完成（附退出码）；无输出 / 超时 / error → 失败。 */
const HEALTH_CHECKS = [
  { key: 'status', label: '组件状态', cmd: 'hermes status', hint: '模型、provider、网关与任务概览', slow: false },
  { key: 'config:check', label: '配置检查', cmd: 'hermes config check', hint: '配置版本与缺失/可选环境变量', slow: false },
  { key: 'fallback:list', label: '备用模型链', cmd: 'hermes fallback list', hint: '主模型失败时按顺序尝试的 provider', slow: false },
  { key: 'memory:status', label: '记忆状态', cmd: 'hermes memory status', hint: '内置记忆与外部 provider', slow: false },
  { key: 'doctor', label: '深度体检', cmd: 'hermes doctor', hint: '枚举全部工具与环境，约 40 秒，建议单独运行', slow: true },
];
let healthRunning = false;
function healthStatusLine(r, ms) {
  const secs = (ms / 1000).toFixed(1) + 's';
  if (r && r.timedOut) return `超时（${secs}）`;
  if (r && r.hasOutput) return r.ok ? `完成 · 退出码 0 · ${secs}` : `完成 · 退出码 ${r.code}（可能含建议） · ${secs}`;
  return `未取得输出 · ${secs}`;
}
async function runHealthCard(check, card, onDone) {
  const epoch = settingsPanelEpoch;
  const btn = card.querySelector('.hc-run');
  const out = card.querySelector('.hc-out');
  const meta = card.querySelector('.hc-meta');
  btn.disabled = true; meta.textContent = '运行中…'; meta.classList.remove('is-error');
  const t0 = performance.now();
  let r;
  try { r = await api.diagnosticsRun(check.key); }
  catch (e) { r = { ok: false, error: String((e && e.message) || e), text: '' }; }
  if (epoch !== settingsPanelEpoch || !card.isConnected) { if (onDone) onDone(); return; }
  const ms = performance.now() - t0;
  out.textContent = r && r.text ? r.text : (r && r.error) || 'CLI 未返回内容';
  out.hidden = false;
  meta.textContent = healthStatusLine(r, ms);
  const failed = !!(r && !r.hasOutput);
  meta.classList.toggle('is-error', failed);
  card.classList.toggle('is-error', failed);
  btn.disabled = false;
  if (onDone) onDone();
}
function renderHealthPanel(panel, cat) {
  const head = document.createElement('div');
  head.innerHTML = `<div class="pp-group-label">只读诊断</div><div class="set-desc">${esc(cat.desc)}</div>`;
  panel.appendChild(head);
  const actions = document.createElement('div'); actions.className = 'hc-actions';
  const runQuick = document.createElement('button');
  runQuick.type = 'button'; runQuick.className = 'hc-quick';
  runQuick.textContent = healthRunning ? '运行中…' : '运行快速检查（4 项）';
  runQuick.disabled = !isNativeCLI() || healthRunning;
  const note = document.createElement('span'); note.className = 'hc-note';
  note.textContent = '命令由服务层白名单固定，串行执行，均不带 --fix / --live，不发真实网络探测。';
  actions.append(runQuick, note);
  panel.appendChild(actions);

  const grid = document.createElement('div'); grid.className = 'hc-grid';
  const cards = new Map();
  HEALTH_CHECKS.forEach((c) => {
    const card = document.createElement('div'); card.className = 'hc-card' + (c.slow ? ' slow' : '');
    card.innerHTML = `<div class="hc-head"><span class="hc-name">${esc(c.label)}</span>` +
      `<span class="hc-meta">未运行</span></div>` +
      `<div class="hc-cmd">${esc(c.cmd)}</div><div class="hc-hint">${esc(c.hint)}</div>`;
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'hc-run'; btn.textContent = c.slow ? '运行深度体检' : '运行';
    btn.disabled = !isNativeCLI();
    btn.onclick = async () => {
      if (healthRunning) return;
      healthRunning = true;
      try { await runHealthCard(c, card); }
      finally { healthRunning = false; }
    };
    const out = document.createElement('pre'); out.className = 'hc-out'; out.hidden = true;
    card.append(btn, out);
    grid.appendChild(card);
    cards.set(c.key, { check: c, card });
  });
  panel.appendChild(grid);

  const disclaimer = document.createElement('div'); disclaimer.className = 'pf-note';
  disclaimer.innerHTML = `这里只做<strong>只读</strong>诊断，不会修复、改写配置或安装依赖。` +
    `CLI 输出原样展示，<code>hermes doctor</code> 的退出码 1 通常只表示「有待处理建议」，` +
    `不能据此判定配置损坏；请以输出里的具体条目为准。修复请在终端执行对应 CLI 命令。`;
  panel.appendChild(disclaimer);

  const myEpoch = settingsPanelEpoch;
  runQuick.onclick = async () => {
    if (healthRunning) return;
    healthRunning = true; runQuick.disabled = true; runQuick.textContent = '运行中…';
    try {
      for (const c of HEALTH_CHECKS.filter((x) => !x.slow)) {
        if (settingsPanelEpoch !== myEpoch) return;
        const entry = cards.get(c.key);
        if (entry) await runHealthCard(c, entry.card);
      }
      if (settingsPanelEpoch === myEpoch) toast('快速检查完成', 1400);
    } finally {
      healthRunning = false;
      runQuick.disabled = !isNativeCLI();
      runQuick.textContent = '运行快速检查（4 项）';
      const liveBtn = $('#set-panel .hc-quick');
      if (liveBtn && liveBtn !== runQuick) {
        liveBtn.disabled = !isNativeCLI();
        liveBtn.textContent = '运行快速检查（4 项）';
      }
    }
  };
}

function setupSettings() {
  $('#set-close').onclick = () => requestCloseSettings();
  $('#settings-page').addEventListener('click', (e) => { if (e.target.id === 'settings-page') requestCloseSettings(); });
  $('#set-cancel').onclick = () => requestCloseSettings();
  $('#set-save').onclick = () => {
    const prevMode = settingsRead().approvalMode;
    const ok = SettingsStore.set(settingsDraft);
    settingsDraft = {};
    hideUnsavedSettingsBar();
    $('#set-save').classList.remove('dirty');
    if (!ok) { $('#set-hint').textContent = '保存失败（本地存储不可用）'; toast('设置无法保存', 2400); return; }
    // 设置此前只写不读，全部是摆设；保存后立刻应用到界面
    applySettings();
    const nextMode = settingsRead().approvalMode;
    if (nextMode !== prevMode && state && state.config) {
      state.config.yolo = nextMode === '自动批准全部';
      if (hasNative && api.setConfig) api.setConfig({ yolo: state.config.yolo });
      if (typeof syncComposerState === 'function') syncComposerState();
      if (typeof updateStatus === 'function') updateStatus();
    }
    $('#set-hint').textContent = '已保存并生效';
    toast('设置已保存并生效', 1400);
  };
  $('#set-open-config').onclick = async () => {
    if (isNativeCLI()) {
      const r = await window.hermesAPI.configOpenFile('configYaml');
      if (!r.ok) toast(r.error || '打开失败', 2200);
    } else {
      toast('配置文件位于 ~/.hermes/config.yaml（真机可直接打开）', 2400);
    }
  };
}
/* ---------- Profile：品牌行下拉 + 设置页分区共用一套数据/切换 ---------- */
let pfSnapshot = null;
const pfNative = () => hasNative && typeof api.profileList === 'function';
const fmtBytes = (n) => {
  const v = Number(n) || 0;
  if (v >= 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB';
  if (v >= 1024) return (v / 1024).toFixed(0) + ' KB';
  return v + ' B';
};

async function loadProfiles(force) {
  if (!pfNative()) return null;
  if (!force && pfSnapshot) return pfSnapshot;
  try { pfSnapshot = await api.profileList(); } catch { pfSnapshot = null; }
  return pfSnapshot;
}

async function refreshProfileChip() {
  const snap = await loadProfiles(true);
  if (!snap) return;
  $('#pf-name').textContent = snap.current;
  $('#pf-chip').title = `当前 Profile：${snap.current}（点击切换）`;
}

let pfSwitching = false;
/** 真正执行切换：主进程停后端 → 换 home → 重新拉起，随后重载渲染层重建所有列表。 */
async function doSwitchProfile(name) {
  if (!pfNative()) { toast('当前环境不支持切换 Profile', 2200); return false; }
  if (pfSwitching) return false;
  pfSwitching = true;
  toast(`正在切换到 ${name}…`, 2000);
  let r;
  try {
    r = await api.profileSwitch(name);
  } catch (e) {
    pfSwitching = false;
    toast('切换失败：' + (e?.message || e), 3000);
    return false;
  }
  if (!r || !r.ok) {
    pfSwitching = false;
    toast('切换失败：' + ((r && r.error) || '未知错误'), 3000);
    return false;
  }
  if (r.changed === false) {
    pfSwitching = false;
    return true;
  }
  location.reload();
  return true;
}
let pfConfirmOpener = null;

function closePfSwitchConfirm() {
  const old = document.querySelector('.pf-switch-confirm');
  if (!old) return false;
  old.remove();
  if (typeof syncPageLead === 'function') syncPageLead();
  if (pfConfirmOpener && typeof pfConfirmOpener.focus === 'function' && pfConfirmOpener.isConnected) {
    pfConfirmOpener.focus();
  }
  pfConfirmOpener = null;
  return true;
}

function askSwitch(name) {
  if (name === pfSnapshot?.current) return;
  closePfSwitchConfirm();
  pfConfirmOpener = document.activeElement;
  const wrap = document.createElement('div');
  wrap.className = 'palette pf-switch-confirm';
  const box = document.createElement('div');
  box.className = 'palette-box';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', '确认切换 Profile');
  box.style.padding = '16px 18px';
  const card = document.createElement('div');
  card.className = 'op-confirm';
  const h = document.createElement('div');
  h.className = 'op-confirm-title';
  h.textContent = `切换到 profile「${name}」？`;
  const p = document.createElement('p');
  p.className = 'op-confirm-note';
  p.textContent = '将重启后端并重载界面，当前进行中的对话会中断。桌面端只改自己的选择，不会写入 ~/.hermes，终端 CLI 不受影响。';
  const btns = document.createElement('div');
  btns.className = 'op-confirm-btns';
  const cancel = document.createElement('button');
  cancel.type = 'button'; cancel.className = 'mk-btn'; cancel.textContent = '取消';
  const ok = document.createElement('button');
  ok.type = 'button'; ok.className = 'mk-btn primary'; ok.textContent = '确认切换';
  cancel.onclick = () => closePfSwitchConfirm();
  ok.onclick = () => {
    pfConfirmOpener = null;
    wrap.remove();
    if (typeof syncPageLead === 'function') syncPageLead();
    doSwitchProfile(name);
  };
  wrap.addEventListener('click', (e) => { if (e.target === wrap) closePfSwitchConfirm(); });
  btns.append(cancel, ok);
  card.append(h, p, btns);
  box.append(card);
  wrap.append(box);
  document.body.append(wrap);
  if (typeof syncPageLead === 'function') syncPageLead();
  ok.focus();
}

function renderPfMenu() {
  const m = $('#pf-menu');
  const snap = pfSnapshot || (!pfNative() ? { current: 'default', profiles: [{ name: 'default', current: true }] } : null);
  if (!snap) { m.innerHTML = '<div class="pf-menu-head"><span>正在读取 Profile…</span></div>'; return; }
  const list = Array.isArray(snap.profiles) ? snap.profiles : [];
  m.innerHTML = `<div class="pf-menu-head"><span>工作区 Profile</span><span class="pf-menu-count">${list.length}</span></div>` +
    list.map((p) => {
      const cur = !!p.current || p.name === snap.current;
      return `<button class="pf-menu-item${cur ? ' is-current' : ''}" type="button" data-name="${esc(p.name)}">` +
        `<span class="pf-dot${cur ? '' : ' muted'}" aria-hidden="true"></span>` +
        `<span class="pf-mi-name">${esc(p.name)}</span>` +
        (cur ? '<span class="pf-mi-tag" aria-label="当前"><svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6.3 5 8.8 9.5 3.5"/></svg></span>' : '') +
        `</button>`;
    }).join('') +
    `<div class="pf-menu-foot">切换会重启后端并重载界面，不写入 <code>~/.hermes</code>。</div>`;
}
function togglePfMenu(show) {
  const m = $('#pf-menu');
  const chip = $('#pf-chip');
  const on = show !== undefined ? show : m.hidden;
  m.hidden = !on;
  if (chip) {
    chip.classList.toggle('open', !!on);
    chip.setAttribute('aria-expanded', on ? 'true' : 'false');
  }
  if (!on) return;
  const r = chip.getBoundingClientRect();
  m.style.left = Math.max(10, Math.min(r.right - 232, window.innerWidth - 242)) + 'px';
  m.style.top = (r.bottom + 6) + 'px';
  renderPfMenu();
}
$('#pf-chip').onclick = (e) => {
  e.stopPropagation();
  togglePfMenu();
  loadProfiles(true).then(() => { if (!$('#pf-menu').hidden) renderPfMenu(); });
};
$('#pf-menu').addEventListener('click', (e) => {
  const b = e.target.closest('.pf-menu-item');
  if (!b) return;
  togglePfMenu(false);
  askSwitch(b.dataset.name);
});
document.addEventListener('click', (e) => {
  const m = $('#pf-menu');
  if (!m.hidden && !m.contains(e.target) && !$('#pf-chip').contains(e.target)) togglePfMenu(false);
});

/** 设置页 → Profile 分区 */
async function renderProfilePanel(panel, cat) {
  const epoch = settingsPanelEpoch;
  const alive = () => epoch === settingsPanelEpoch;
  const head = document.createElement('div');
  head.innerHTML = `<div class="pp-group-label">实例</div><div class="set-desc">${esc(cat.desc)}</div>`;
  panel.appendChild(head);
  const grid = document.createElement('div');
  grid.className = 'pf-grid';
  grid.innerHTML = '<div class="set-row-hint">正在读取 profile…</div>';
  panel.appendChild(grid);
  const note = document.createElement('div');
  note.className = 'pf-note';
  note.innerHTML = `当前选择保存在桌面端自己的应用数据目录（Electron userData），` +
    `切换时所有 hermes CLI 子进程显式带 <code>-p &lt;名&gt;</code>。<br>` +
    `因此不会新建、修改或删除 <code>~/.hermes</code> 下的任何文件，也不会改动 hermes CLI 安装目录；` +
    `终端里执行 <code>hermes profile use &lt;名&gt;</code> 设置的 sticky 默认与桌面端互不干扰。` +
    `<br>切换会重启常驻后端并重载界面，进行中的对话会中断。`;
  panel.appendChild(note);

  const snap = await loadProfiles(true);
  if (!alive()) return;
  if (!snap) {
    grid.innerHTML = '<div class="set-row-hint">需要桌面端原生环境才能切换 profile。</div>';
    return;
  }
  grid.innerHTML = '';
  snap.profiles.forEach((p) => {
    const card = document.createElement('div');
    card.className = 'pf-card' + (p.current ? ' active' : '');
    card.innerHTML = `
      <div class="pf-card-top"><span class="pf-card-name">${esc(p.name)}</span>
        ${p.current ? '<span class="pf-badge">当前使用中</span>' : ''}
        ${p.cliActive && !p.current ? '<span class="pf-badge">CLI 默认</span>' : ''}</div>
      <div class="pf-card-meta">${esc(p.model)}<br>${esc(Number(p.skills) || 0)} 个技能 · 会话库 ${fmtBytes(p.dbBytes)}<br>${esc(p.home)}</div>`;
    const btn = document.createElement('button');
    btn.className = 'pf-card-btn';
    btn.textContent = p.current ? '当前使用中' : '切换到此';
    btn.disabled = !!p.current;
    btn.onclick = () => askSwitch(p.name);
    card.appendChild(btn);
    grid.appendChild(card);
  });
  refreshProfileChip();
}

setupSettings();
