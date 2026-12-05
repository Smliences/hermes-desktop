'use strict';
/* ═══════════ 模型选择 / 思考程度 / CLI 配置漂移检测 ═══════════ */
/* global $, esc, arr, state, api, hasNative, MODELS, updateStatus, toast, openChipMenu */

/* ---------- 模型配置漂移 ----------
   桌面端 userData/config.json 的 model 会覆盖 CLI config.yaml 的 model.default。
   旧实现只列 models.json，而 CLI 默认模型常常不在那个列表里 —— 用户即使知道
   默认值也选不到，失败后只能看到错误卡。这里把 CLI 默认作为选择器首项，
   并在启动时对「已保存的模型 ≠ CLI 默认」给出非阻断提示。
   提示只是信息，唯一会写配置的入口是用户点「跟随 CLI 默认」。 */
let cliModelState = null;
let driftDismissed = false;

async function readCliModelState(force, refresh) {
  if (!force && !refresh && cliModelState) return cliModelState;
  const fn = refresh && typeof api.configModelStateRefresh === 'function'
    ? () => api.configModelStateRefresh()
    : (typeof api.configModelState === 'function' ? () => api.configModelState() : null);
  if (!fn) return cliModelState;
  try {
    const r = await fn();
    if (r && (r.ok || (Array.isArray(r.providers) && r.providers.length) || (Array.isArray(r.models) && r.models.length))) {
      cliModelState = r;
      return r;
    }
  } catch {}
  return cliModelState; // 读失败沿用上次快照，绝不阻断界面
}

async function syncModelDrift(force) {
  const box = $('#model-drift');
  if (!box) return;
  if (driftDismissed) { box.hidden = true; return; }
  const ms = await readCliModelState(force);
  const cliDefault = ms && ms.defaultModel;
  const current = state.config.model || '';
  if (!cliDefault || !current || current === cliDefault) { box.hidden = true; return; }
  const tip = ms.inModelsList
    ? '。'
    : '；该默认模型已加入模型选择器。';
  $('#model-drift-text').innerHTML =
    `桌面端配置使用 <code>${esc(current)}</code>，会覆盖 CLI 默认 <code>${esc(cliDefault)}</code>${tip}` +
    ' 若调用失败，可一键跟随（只改桌面端配置，不动 CLI）。';
  box.dataset.cliDefault = cliDefault;
  box.dataset.cliProvider = (ms && ms.provider) || '';
  box.hidden = false;
}

$('#btn-md-follow').onclick = () => {
  const box = $('#model-drift');
  const v = box && box.dataset.cliDefault;
  if (!v) return;
  state.config.modelProvider = (box && box.dataset.cliProvider) || '';
  setModel(v); // 用户主动点击才写 userData/config.json
  box.hidden = true;
  toast('已跟随 CLI 默认模型：' + v);
};
function dismissModelDrift() {
  driftDismissed = true;
  const box = $('#model-drift');
  if (box) box.hidden = true;
}
$('#btn-md-later').onclick = dismissModelDrift;
$('#btn-md-close').onclick = dismissModelDrift;

/**
 * 扁平模型候选行：CLI 默认置顶 → 官方/本地完整提供商目录 → 内置兜底。
 * 按 provider+model 去重，保留不同提供商下的同名模型，供设置页 / 看板 / 斜杠补全共用。
 * current 单独兜底：配置里存着不在任何清单中的模型时仍可见、可改。
 */
function modelRows(ms, fallback, current) {
  const rows = [];
  const seen = new Set();
  const cliDefault = ms && ms.defaultModel;
  const cliProvider = (ms && ms.provider) || '';
  if (cliDefault) {
    rows.push({
      key: cliDefault,
      model: cliDefault,
      provider: cliProvider,
      name: cliDefault,
      tag: 'CLI 默认',
      badge: cliProvider || '',
    });
    seen.add(`${cliProvider}\0${cliDefault}`);
    if (!cliProvider) seen.add(`\0${cliDefault}`);
  }
  const fromState = arr(ms && ms.models);
  const real = fromState.length ? fromState : arr(fallback);
  if (real.length) {
    for (const m of real) {
      if (!m || !m.model) continue;
      const prov = String(m.provider || '');
      const uniq = `${prov}\0${m.model}`;
      if (seen.has(uniq)) continue;
      seen.add(uniq);
      rows.push({
        key: m.model,
        model: m.model,
        provider: prov,
        name: m.name || m.model,
        tag: m.providerLabel || prov || '',
      });
    }
  } else {
    for (const m of MODELS) {
      const uniq = `\0${m}`;
      if (seen.has(uniq)) continue;
      seen.add(uniq);
      rows.push({ key: m, model: m, provider: '', name: m, tag: '内置' });
    }
  }
  const cur = String(current || '');
  if (cur && !rows.some((r) => r.key === cur)) {
    const curProv = (typeof state !== 'undefined' && state && state.config && state.config.modelProvider) || '';
    const item = { key: cur, name: cur, tag: '当前配置' };
    if (curProv) item.provider = curProv;
    rows.push(item);
  }
  return rows;
}

const EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
async function openModelPicker(opts) {
  const refresh = !!(opts && opts.refresh);
  // 每次打开对齐官方 /api/model/options（主进程带 15s 缓存 + 本地 config.yaml 兜底）
  const ms = refresh ? await readCliModelState(true, true) : await readCliModelState(true);
  let fallback = [];
  if (!arr(ms && ms.models).length) {
    try { if (hasNative) { const r = await api.configModels(); if (r && r.ok) fallback = arr(r.models); } } catch {}
  }

  const curModel = String(state.config.model || '');
  const curProv = String(state.config.modelProvider || (ms && ms.provider) || '');
  const cliDefault = String((ms && ms.defaultModel) || '');
  const cliProvider = String((ms && ms.provider) || '');
  const providers = arr(ms && ms.providers).filter((p) => p && p.slug && Array.isArray(p.models) && p.models.length > 0);

  const rows = [];
  if (providers.length > 0) {
    // 对齐官方两级逻辑：顶部快捷入口（CLI 默认）+ 按已配置提供商分组展开二级模型列表
    if (cliDefault) {
      rows.push({
        key: `::default::${cliProvider}\0${cliDefault}`,
        model: cliDefault,
        provider: cliProvider,
        name: cliDefault,
        tag: cliProvider ? `默认 · ${cliProvider}` : 'CLI 默认',
      });
    }
    for (const p of providers) {
      const isCurProv = !!curModel && p.models.includes(curModel) && (!curProv || curProv === p.slug);
      rows.push({
        key: `::prov::${p.slug}`,
        name: p.label && p.label !== p.slug ? `${p.label}` : p.slug,
        provider: p.slug,
        subValue: isCurProv ? `当前 · ${p.models.length}` : `${p.models.length}`,
        subSelected: isCurProv ? curModel : '',
        sub: p.models.map((m) => ({
          key: m,
          model: m,
          provider: p.slug,
          name: m,
          tag: (cliDefault === m && (!cliProvider || cliProvider === p.slug)) ? '默认' : '',
          selected: curModel === m && (!curProv || curProv === p.slug),
        })),
      });
    }
  } else {
    rows.push(...modelRows(ms, fallback, curModel));
  }

  // 思考程度：保留二级入口（/effort 直接展开它）
  rows.push({
    key: '::effort', name: '思考程度',
    subValue: state.config.reasoning || 'none',
    sub: EFFORT_LEVELS.map((l) => ({ key: l, name: l, tag: l === 'none' ? '不思考' : '' })),
  });
  if (hasNative && typeof api.configModelStateRefresh === 'function') {
    rows.push({ key: '::refresh', name: '刷新模型目录', tag: ms && ms.source === 'gateway' ? '在线' : '本地' });
  }

  const selectedKey = (providers.length > 0 && cliDefault && curModel === cliDefault && (!curProv || curProv === cliProvider))
    ? `::default::${cliProvider}\0${cliDefault}`
    : curModel;

  const h = openChipMenu($('#chip-model'), rows, selectedKey, (r, parent) => {
    if (parent && parent.key === '::effort') {
      setEffort(r.key);
    } else if (r.key === '::refresh') {
      toast('正在刷新模型目录…', 1500);
      openModelPicker({ refresh: true });
    } else if (parent && String(parent.key || '').startsWith('::prov::')) {
      setModel(r.model || r.key, r.provider || parent.provider || '');
    } else {
      setModel(r.model || r.key, r.provider || '');
    }
  });
  if (opts && opts.effort && h) h.openSub('::effort');
}

/** 思考程度只写桌面端 config.json 的 reasoning，不碰 CLI 的 agent.reasoning_effort */
function setEffort(level) {
  state.config.reasoning = level;
  if (hasNative) api.setConfig({ reasoning: level });
  updateStatus();
  toast('思考程度 → ' + level);
}

function setModel(m, provider) {
  state.config.model = m;
  if (provider !== undefined) state.config.modelProvider = provider || '';
  if (hasNative) {
    api.setConfig({ model: state.config.model });
    api.setConfig({ modelProvider: state.config.modelProvider || '' });
  }
  // 用户已主动做出选择，本次会话不再反复提示漂移
  dismissModelDrift();
  updateStatus();
  toast('模型 → ' + (state.config.modelProvider ? `${state.config.modelProvider} / ${state.config.model}` : state.config.model));
}

/** 唯一入口在模型 chip 里；/effort 只是把同一个菜单打开并直接落到二级上 */
function openEffortPicker() {
  return openModelPicker({ effort: true });
}
