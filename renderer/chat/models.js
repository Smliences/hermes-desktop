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

async function readCliModelState(force) {
  if (!force && cliModelState) return cliModelState;
  if (typeof api.configModelState !== 'function') return cliModelState;
  try {
    const r = await api.configModelState();
    if (r && r.ok) { cliModelState = r; return r; }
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
    : '；该默认模型未列入 models.json，现已加入模型选择器。';
  $('#model-drift-text').innerHTML =
    `桌面端配置使用 <code>${esc(current)}</code>，会覆盖 CLI 默认 <code>${esc(cliDefault)}</code>${tip}` +
    ' 若调用失败，可一键跟随（只改桌面端配置，不动 CLI）。';
  box.dataset.cliDefault = cliDefault;
  box.hidden = false;
}

$('#btn-md-follow').onclick = () => {
  const box = $('#model-drift');
  const v = box && box.dataset.cliDefault;
  if (!v) return;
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
 * 模型候选行：CLI 默认置顶 → models.json → 内置兜底，按 key 去重。
 * chip 菜单与设置页「默认模型」下拉共用同一份规则，避免两处列表漂移。
 * current 单独兜底：配置里存着不在任何清单中的模型（例如失效名）时仍可见、可改。
 */
function modelRows(ms, fallback, current) {
  const rows = [];
  const seen = new Set();
  const cliDefault = ms && ms.defaultModel;
  if (cliDefault) {
    rows.push({ key: cliDefault, name: cliDefault, tag: 'CLI 默认' });
    seen.add(cliDefault);
  }
  const fromState = arr(ms && ms.models);
  const real = fromState.length ? fromState : arr(fallback);
  if (real.length) {
    for (const m of real) {
      if (!m || !m.model || seen.has(m.model)) continue;
      seen.add(m.model);
      rows.push({ key: m.model, name: m.name || m.model, tag: m.provider || '' });
    }
  } else {
    for (const m of MODELS) {
      if (seen.has(m)) continue;
      seen.add(m);
      rows.push({ key: m, name: m, tag: '内置' });
    }
  }
  const cur = String(current || '');
  if (cur && !seen.has(cur)) rows.push({ key: cur, name: cur, tag: '当前配置' });
  return rows;
}

const EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
async function openModelPicker(opts) {
  // 每次打开都重读一次：CLI 侧 config.yaml 可能被手工改过，缓存会掩盖新默认值
  const ms = await readCliModelState(true);
  let fallback = [];
  if (!arr(ms && ms.models).length) {
    try { if (hasNative) { const r = await api.configModels(); if (r && r.ok) fallback = arr(r.models); } } catch {}
  }
  const rows = modelRows(ms, fallback, state.config.model);
  // 思考程度是「跟模型一起决定输出形态」的二级参数，收进模型菜单的最后一项
  rows.push({
    key: '::effort', name: '思考程度',
    subValue: state.config.reasoning || 'none',
    sub: EFFORT_LEVELS.map((l) => ({ key: l, name: l, tag: l === 'none' ? '不思考' : '' })),
  });
  const h = openChipMenu($('#chip-model'), rows, state.config.model, (r, parent) => {
    if (parent && parent.key === '::effort') setEffort(r.key);
    else setModel(r.key);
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

function setModel(m) {
  state.config.model = m;
  if (hasNative) api.setConfig({ model: state.config.model });
  // 用户已主动做出选择，本次会话不再反复提示漂移
  dismissModelDrift();
  updateStatus(); toast('模型 → ' + state.config.model);
}

/** 唯一入口在模型 chip 里；/effort 只是把同一个菜单打开并直接落到二级上 */
function openEffortPicker() {
  return openModelPicker({ effort: true });
}
