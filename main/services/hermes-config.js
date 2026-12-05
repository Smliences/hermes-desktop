'use strict';
/**
 * hermes-config.js — hermes 全局配置只读通道 + 配置文件直达
 *
 * providers/models 来自 ~/.hermes/providers.json、models.json（hermes 官方存储）。
 * 只读展示；写操作仍以 hermes CLI / 手动编辑 config.yaml 为准。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const profile = require('./hermes-profile');
const { resolveHermesBin } = require('./hermes-bin');
const { runExecFile } = require('./hermes-exec');
const hermesHome = () => profile.home();

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return null; }
}

/** YAML 标量：引号内的 # 不当注释，裸值尾部注释剥掉。 */
function scalar(v) {
  const s = String(v == null ? '' : v).trim();
  const q = s[0];
  if ((q === '"' || q === "'") && s.length > 1) {
    const end = s.indexOf(q, 1);
    if (end > 0) return s.slice(1, end).trim();
  }
  return s.replace(/\s+#.*$/, '').trim();
}

/**
 * 只读解析 config.yaml 顶层 `model:` 块（行级，不引入 YAML 库、不改写文件）。
 * 必须限定在块内：文件后面 `providers:` / `agents:` 等也可能出现 `model:` 或
 * `default:`，全局正则会把别人的默认值当成 CLI 默认模型。
 */
function parseModelBlock(text) {
  const out = { defaultModel: '', provider: '', baseUrl: '' };
  let inBlock = false;
  for (const raw of String(text == null ? '' : text).split(/\r?\n/)) {
    if (/^model\s*:\s*(?:#.*)?$/.test(raw)) { inBlock = true; continue; }
    if (inBlock && /^\S/.test(raw)) inBlock = false; // 遇到下一个顶层键即退出
    if (!inBlock) continue;
    const line = raw.replace(/\t/g, '  ');
    let m = line.match(/^\s+default\s*:\s*(.+)$/);
    if (m) { out.defaultModel = scalar(m[1]); continue; }
    m = line.match(/^\s+provider\s*:\s*(.+)$/);
    if (m) { out.provider = scalar(m[1]); continue; }
    m = line.match(/^\s+base_url\s*:\s*(.+)$/);
    if (m) out.baseUrl = scalar(m[1]);
  }
  return out;
}

/**
 * 只读解析 config.yaml 顶层 `providers:` 块，提取每个自定义 provider 的
 * slug / label / baseUrl / models（支持 `- id: xxx` 与 `- xxx` 两种列表项）。
 */
function parseProvidersBlock(text) {
  const providers = [];
  let inBlock = false;
  let cur = null;
  let inModels = false;
  let modelsIndent = -1;
  for (const raw of String(text == null ? '' : text).split(/\r?\n/)) {
    if (/^providers\s*:\s*(?:#.*)?$/.test(raw)) { inBlock = true; cur = null; inModels = false; continue; }
    if (inBlock && /^\S/.test(raw)) { inBlock = false; cur = null; inModels = false; continue; }
    if (!inBlock) continue;
    const line = raw.replace(/\t/g, '  ');
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const indent = line.match(/^(\s*)/)[1].length;
    // 2 格缩进：<slug>:
    const provMatch = indent === 2 ? line.match(/^  ([A-Za-z0-9._-]+)\s*:\s*(?:#.*)?$/) : null;
    if (provMatch) {
      cur = { slug: provMatch[1], label: provMatch[1], baseUrl: '', authenticated: true, models: [] };
      providers.push(cur);
      inModels = false;
      modelsIndent = -1;
      continue;
    }
    if (!cur) continue;
    if (inModels && indent <= modelsIndent && !/^\s*-\s/.test(line)) {
      inModels = false;
    }
    if (!inModels) {
      let m = line.match(/^\s{4}name\s*:\s*(.+)$/);
      if (m) { const v = scalar(m[1]); if (v) cur.label = v; continue; }
      m = line.match(/^\s{4}(?:api|base_url)\s*:\s*(.+)$/);
      if (m) { const v = scalar(m[1]); if (v) cur.baseUrl = v; continue; }
      m = line.match(/^\s{4}models\s*:\s*(.*)$/);
      if (m) {
        const rest = m[1].replace(/\s+#.*$/, '').trim();
        if (rest.startsWith('[') && rest.endsWith(']')) {
          const items = rest.slice(1, -1).split(',').map((s) => scalar(s)).filter(Boolean);
          for (const id of items) {
            if (!cur.models.includes(id)) cur.models.push(id);
          }
          inModels = false;
        } else {
          inModels = true;
          modelsIndent = indent;
        }
        continue;
      }
      continue;
    }
    // models 列表内：`- id: xxx` 或 `- xxx`
    let item = line.match(/^\s*-\s+id\s*:\s*(.+)$/);
    if (item) {
      const id = scalar(item[1]);
      if (id && !cur.models.includes(id)) cur.models.push(id);
      continue;
    }
    item = line.match(/^\s*-\s+([^:#\s][^#]*?)\s*(?:#.*)?$/);
    if (item) {
      const rawVal = item[1].trim();
      if (!/^[A-Za-z0-9_]+\s*:/.test(rawVal)) {
        const id = scalar(rawVal);
        if (id && !cur.models.includes(id)) cur.models.push(id);
      }
    }
  }
  return providers;
}

function orderProvidersOfficial(providers, currentProvider) {
  const cur = String(currentProvider || '');
  const withModels = [];
  const withoutModels = [];
  for (const p of providers) {
    if (!p || !p.slug) continue;
    if (Array.isArray(p.models) && p.models.length > 0) withModels.push(p);
    else withoutModels.push(p);
  }
  if (cur) {
    const idx = withModels.findIndex((p) => p.slug === cur);
    if (idx > 0) {
      const [hit] = withModels.splice(idx, 1);
      withModels.unshift(hit);
    }
  }
  return [...withModels, ...withoutModels];
}

function flattenProvidersToModels(providers) {
  const out = [];
  const seen = new Set();
  for (const p of providers) {
    if (!p || !p.slug) continue;
    for (const rawM of (Array.isArray(p.models) ? p.models : [])) {
      const m = typeof rawM === 'string' ? rawM : String((rawM && (rawM.id || rawM.model || rawM.name)) || '');
      if (!m) continue;
      const key = `${p.slug}\0${m}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        id: `${p.slug}:${m}`,
        name: m,
        provider: p.slug,
        providerLabel: p.label || p.slug,
        model: m,
        baseUrl: p.baseUrl || '',
      });
    }
  }
  return out;
}

/**
 * 合并官方 `GET /api/model/options`（或 JSON-RPC `model.options`）与本地快照。
 * 对齐官方 ModelPickerDialog：只保留已鉴权/已配置提供商，有模型的置顶，当前提供商优先。
 */
function mergeOfficialModelState(localState, officialPayload) {
  const base = localState && typeof localState === 'object' ? localState : {};
  const raw = officialPayload && typeof officialPayload === 'object' ? officialPayload : {};
  const defaultModel = String(raw.model || raw.current_model || base.defaultModel || '');
  const provider = String(raw.provider || raw.current_provider || base.provider || '');
  const baseUrl = String(raw.base_url || raw.current_base_url || base.baseUrl || '');

  const provMap = new Map();
  const upsert = (slug, label, authenticated, url, models) => {
    if (!slug) return;
    let entry = provMap.get(slug);
    if (!entry) {
      entry = { slug, label: label || slug, authenticated: authenticated !== false, baseUrl: url || '', models: [] };
      provMap.set(slug, entry);
    } else {
      if (label && entry.label === entry.slug) entry.label = label;
      if (url && !entry.baseUrl) entry.baseUrl = url;
      if (authenticated === true) entry.authenticated = true;
    }
    for (const rawM of (Array.isArray(models) ? models : [])) {
      const id = typeof rawM === 'string' ? rawM : String((rawM && (rawM.id || rawM.model || rawM.name)) || '');
      if (id && !entry.models.includes(id)) entry.models.push(id);
    }
  };

  const offProvs = Array.isArray(raw.providers) ? raw.providers : [];
  for (const p of offProvs) {
    if (!p || typeof p !== 'object' || !p.slug) continue;
    // 默认仅收录已配置/已鉴权或确实携带模型的提供商（避免几十个 0 模型的未配置提供商淹没下拉）
    const pModels = Array.isArray(p.models) ? p.models : [];
    if (p.authenticated === false && !pModels.length) continue;
    upsert(String(p.slug), String(p.label || p.name || p.slug), p.authenticated !== false, String(p.base_url || p.baseUrl || ''), pModels);
  }
  // 补齐当前生效模型（防止自定义/临时模型不在预设列表中）
  if (provider && defaultModel) {
    upsert(provider, provider, true, baseUrl, [defaultModel]);
  }
  // 若官方接口未返回 providers，则回退到本地解析的 providers
  if (provMap.size === 0 && Array.isArray(base.providers)) {
    for (const p of base.providers) {
      upsert(p.slug, p.label, p.authenticated, p.baseUrl, p.models);
    }
  }

  const providers = orderProvidersOfficial(Array.from(provMap.values()), provider);
  const models = flattenProvidersToModels(providers);
  return {
    ...base,
    ok: !!(defaultModel || models.length || providers.length),
    defaultModel,
    provider,
    baseUrl,
    providers,
    models,
    inModelsList: !!defaultModel && models.some((m) => m.model === defaultModel),
    source: offProvs.length ? 'gateway' : (base.source || 'local'),
  };
}

/**
 * 模型状态快照（纯只读，零子进程）：CLI 默认模型与 providers 来自 config.yaml，
 * 已配置模型补充自 models.json。桌面端 userData/config.json 不在这里读，
 * 由渲染层拿 env.config.model 自行比较，避免服务层耦合 Electron userData。
 */
function modelState() {
  const configPath = path.join(hermesHome(), 'config.yaml');
  const modelsPath = path.join(hermesHome(), 'models.json');
  let text;
  try { text = fs.readFileSync(configPath, 'utf8'); }
  catch (err) {
    return { ok: false, defaultModel: '', provider: '', baseUrl: '', providers: [], models: [], inModelsList: false,
      configPath, modelsPath, source: 'local', error: 'config.yaml 不可读：' + String((err && err.message) || err) };
  }
  const parsed = parseModelBlock(text);
  const yamlProviders = parseProvidersBlock(text);
  const rawModels = readJson(modelsPath);
  const jsonModels = (Array.isArray(rawModels) ? rawModels : [])
    .filter((m) => m && typeof m === 'object' && typeof m.model === 'string' && m.model)
    .map((m) => ({ id: m.id, name: m.name || m.model, provider: m.provider || '', model: m.model, baseUrl: m.baseUrl || '' }));

  // 合并 config.yaml providers 与 models.json（config.yaml 优先）
  const provMap = new Map();
  for (const p of yamlProviders) {
    provMap.set(p.slug, { ...p, models: [...p.models] });
  }
  for (const m of jsonModels) {
    const slug = m.provider || 'default';
    let entry = provMap.get(slug);
    if (!entry) {
      entry = { slug, label: slug, baseUrl: m.baseUrl || '', authenticated: true, models: [] };
      provMap.set(slug, entry);
    }
    if (!entry.models.includes(m.model)) entry.models.push(m.model);
  }
  if (parsed.provider && parsed.defaultModel) {
    let entry = provMap.get(parsed.provider);
    if (!entry) {
      entry = { slug: parsed.provider, label: parsed.provider, baseUrl: parsed.baseUrl || '', authenticated: true, models: [] };
      provMap.set(parsed.provider, entry);
    }
    if (!entry.models.includes(parsed.defaultModel)) entry.models.unshift(parsed.defaultModel);
  }

  const providers = orderProvidersOfficial(Array.from(provMap.values()), parsed.provider);
  const models = flattenProvidersToModels(providers);
  return {
    ok: !!(parsed.defaultModel || models.length),
    defaultModel: parsed.defaultModel,
    provider: parsed.provider,
    baseUrl: parsed.baseUrl,
    providers,
    models,
    inModelsList: !!parsed.defaultModel && models.some((m) => m.model === parsed.defaultModel),
    configPath, modelsPath, source: 'local',
  };
}

/** 模型提供商列表（真实 providers.json） */
function listProviders() {
  const data = readJson(path.join(hermesHome(),'providers.json'));
  const providers = Array.isArray(data?.providers) ? data.providers : [];
  return { ok: providers.length > 0, providers: providers.map((p) => ({ id: p.id, name: p.name, baseUrl: p.baseUrl || '' })) };
}

/** 已配置模型列表（真实 models.json） */
function listModels() {
  const data = readJson(path.join(hermesHome(),'models.json'));
  const models = Array.isArray(data) ? data : [];
  return { ok: models.length > 0, models: models.map((m) => ({ id: m.id, name: m.name, provider: m.provider, model: m.model })) };
}

/** 配置文件路径（渲染端「打开配置文件」用） */
function configPaths() {
  return {
    configYaml: path.join(hermesHome(),'config.yaml'),
    providersJson: path.join(hermesHome(),'providers.json'),
    modelsJson: path.join(hermesHome(),'models.json'),
    memoryMd: path.join(hermesHome(),'memories','MEMORY.md'),
    userMd: path.join(hermesHome(),'memories','USER.md'),
  };
}

/**
 * 只读：`display.show_reasoning`（CLI 默认 true）。
 *
 * 这是「上游到底发不发推理」的唯一开关：v0.23.0 的 tui_gateway 在
 * agent_callbacks._emit_reasoning_delta 里直接用 `_session_show_reasoning(sid)` 短路，
 * 值为 false 时连一条 reasoning.delta 都不会下发（thinking.delta 是等待提示，不是推理）。
 * 关掉时桌面端再怎么渲染也拿不到内容，所以设置页要能看见这个真实状态。
 *
 * 只看 display 段里**恰好两格缩进**的 show_reasoning：`display.platforms.<x>.show_reasoning`
 * 是更深的键，gateway 的 _load_show_reasoning() 并不读它，混进来会误报「已开启」。
 */
function reasoningDisplay() {
  const configPath = path.join(hermesHome(), 'config.yaml');
  let text;
  try { text = fs.readFileSync(configPath, 'utf8'); }
  catch (err) {
    return { ok: false, enabled: true, explicit: false, configPath,
      error: 'config.yaml 不可读：' + String((err && err.message) || err) };
  }
  return { ok: true, configPath, ...parseReasoningDisplay(text) };
}

/** reasoningDisplay 的纯解析部分（便于单测：不碰文件系统）。 */
function parseReasoningDisplay(text) {
  let inDisplay = false;
  let enabled = true;
  let explicit = false;
  for (const raw of String(text == null ? '' : text).split(/\r?\n/)) {
    const line = raw.replace(/\t/g, '  ');
    if (/^display\s*:\s*(?:#.*)?$/.test(line)) { inDisplay = true; continue; }
    if (inDisplay && /^\S/.test(line)) break;          // 下一个顶层键
    if (!inDisplay) continue;
    const m = line.match(/^ {2}show_reasoning\s*:\s*(.+)$/);
    if (m) { explicit = true; enabled = !/^(?:false|no|off|0)\b/i.test(scalar(m[1])); }
  }
  return { enabled, explicit };
}

/**
 * 写 `display.show_reasoning`。走官方 `hermes config set`（唯一会做键校验 + 正确回写的路径；
 * 桌面端自己改 yaml 容易把注释和引号弄丢）。
 *
 * 这是**写 CLI 配置**：会同时改变命令行（hermes CLI / TUI）是否显示思考过程，
 * 因此只能由用户点二次确认卡触发，渲染层不得自动调用。
 */
function execConfigSet(argv) {
  return runExecFile(resolveHermesBin(), argv, {
    timeout: 40000,
    killGraceMs: 2000,
    maxBuffer: 1024 * 1024,
    maxStdout: 2000,
    trimStdout: true,
    env: profile.env({ NO_COLOR: '1' }),
    timeoutError: '写入超时（hermes config set 未在 40s 内返回）',
  });
}

async function setReasoningDisplay(on) {
  const argv = profile.cliArgs(['config', 'set', 'display.show_reasoning', on ? 'true' : 'false']);
  const r = await execConfigSet(argv);
  return r.ok ? { ok: true, text: r.text, state: reasoningDisplay() } : { ok: false, error: r.error || '写入失败', text: r.text };
}

/**
 * 看板编排的布尔开关（写进 config.yaml 的 `kanban` 段）。
 *
 * 为什么从原文解析而不是问 CLI：`hermes config get` 要冷启动 CLI，实测 5.7 秒，
 * 设置页打开时等不起；而 `dispatch_in_gateway` 压根不在看板 REST 的 /orchestration
 * 白名单里（那边只有 auto_decompose / auto_promote_children / 两个 profile），
 * 没有更快的接口可问。
 */
const KANBAN_BOOL_KEYS = Object.freeze(['auto_decompose', 'auto_promote_children', 'dispatch_in_gateway']);
const KANBAN_PROFILE_KEYS = Object.freeze(['orchestrator_profile', 'default_assignee']);

/**
 * 解析 `kanban:` 段的开关。缺省值对齐 CLI 的 config_defaults.py，全部默认 true ——
 * 宁可显示「默认开」，也不要把「没写过」误报成关。
 */
function parseKanbanSwitches(text) {
  const out = {
    auto_decompose: true, auto_promote_children: true, dispatch_in_gateway: true,
    orchestrator_profile: '', default_assignee: '', explicit: {},
  };
  let inKanban = false;
  for (const raw of String(text == null ? '' : text).split(/\r?\n/)) {
    const line = raw.replace(/\t/g, '  ');
    if (/^kanban\s*:\s*(?:#.*)?$/.test(line)) { inKanban = true; continue; }
    if (inKanban && /^\S/.test(line)) break;          // 下一个顶层键，段结束
    if (!inKanban) continue;
    const m = line.match(/^ {2}([a-z_]+)\s*:\s*(.+)$/);
    if (!m) continue;
    const key = m[1];
    const val = scalar(m[2]);
    if (KANBAN_BOOL_KEYS.includes(key)) {
      out.explicit[key] = val;
      out[key] = !/^(?:false|no|off|0)$/i.test(val);
    } else if (KANBAN_PROFILE_KEYS.includes(key)) {
      out.explicit[key] = val;
      out[key] = val;
    }
  }
  return out;
}

/** 读 `kanban` 段开关（文件读失败也返回可用的默认值，附 error 供 UI 提示）。 */
function kanbanSwitches() {
  const configPath = path.join(hermesHome(), 'config.yaml');
  let text;
  try { text = fs.readFileSync(configPath, 'utf8'); }
  catch (err) {
    return { ok: false, configPath, ...parseKanbanSwitches(''),
      error: 'config.yaml 不可读：' + String((err && err.message) || err) };
  }
  return { ok: true, configPath, ...parseKanbanSwitches(text) };
}

/**
 * 写一个 `kanban.*` 布尔。走官方 `hermes config set` —— 唯一会做键校验 + 正确回写的
 * 路径；桌面端自己改 yaml 会丢注释。冷启动约 5–7 秒，调用方必须异步等。
 *
 * 这是**写 CLI 配置**：只允许用户点二次确认卡触发，渲染层不得自动调用。
 */
async function setKanbanSwitch(key, on) {
  if (!KANBAN_BOOL_KEYS.includes(key)) {
    return { ok: false, error: '不支持的看板开关：' + String(key) };
  }
  const argv = profile.cliArgs(['config', 'set', 'kanban.' + key, on ? 'true' : 'false']);
  const r = await execConfigSet(argv);
  return r.ok ? { ok: true, text: r.text, state: kanbanSwitches() } : { ok: false, error: r.error || '写入失败', text: r.text };
}

module.exports = {
  listProviders, listModels, configPaths, hermesHome, parseModelBlock, parseProvidersBlock,
  mergeOfficialModelState, modelState,
  parseKanbanSwitches, kanbanSwitches, setKanbanSwitch, KANBAN_BOOL_KEYS,
  reasoningDisplay, parseReasoningDisplay, setReasoningDisplay,
};
