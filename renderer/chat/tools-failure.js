'use strict';
/* ═══════════ 工具调用卡片与结构化错误卡 ═══════════ */
/* global $, esc, clip, state, activeTab */

/* ══════════ 工具行 ══════════
   直接照搬运 WorkBuddy 的 single-line-tool-header：一行五段
     [图标 14px] [状态词] [对象] [次要信息] [箭头 16px]
   拦包看过它的实现（renderer/assets/src-*.css + i18n 的 tool.* 表），要点：
   · 状态词不是一个泛泛的「完成」，每类工具各有一套三态词（读取 / 已读取 / 读取失败）；
   · 运行中的状态词走渐变扫光（background-clip:text + 2.2s 线性往复），不是转圈图标；
   · 箭头默认朝右（rotate(-90deg)），展开转正朝下；WorkBuddy 里 hover 才显，这里改成常显；
   · 折叠只切 card-content 的 hidden，行本身不做动画。
   图标按工具类型分（读/写/命令/搜索/列表/网页/生成/派发/清单/记忆），lucide 线性字形。 */
const TOOL_ICONS = {
  read: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.2"></circle><circle cx="8" cy="8" r="2" fill="currentColor" stroke="none"></circle></svg>',
  write: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.1 2.4a1.6 1.6 0 0 1 2.3 2.3L5.6 12.5 2.4 13.4l.9-3.2Z"></path><path d="M9.9 3.6a1.6 1.6 0 0 1 2.3 2.3"></path></svg>',
  create: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.4 2.1H4.6c-.8 0-1.5.7-1.5 1.5v8.8c0 .8.7 1.5 1.5 1.5h6.8c.8 0 1.5-.7 1.5-1.5V5.6Z"></path><path d="M9.3 2.2v3.5h3.6"></path><path d="M8 8.1v3.4M6.3 9.8h3.4"></path></svg>',
  cmd: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1.8" y="2.7" width="12.4" height="10.6" rx="2.1"></rect><path d="M4.9 6.4 6.5 8 4.9 9.6"></path><path d="M8.4 9.9h2.4"></path></svg>',
  list: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.4 4.2h8.2M5.4 8h8.2M5.4 11.8h8.2"></path><path d="M2.4 4.2h.6M2.4 8h.6M2.4 11.8h.6"></path></svg>',
  search: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.2" cy="7.2" r="4.9"></circle><path d="m10.9 10.9 2.6 2.6"></path></svg>',
  web: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.2"></circle><path d="M1.9 8h12.2"></path><path d="M8 1.8c1.7 1.9 2.6 4 2.6 6.2S9.7 12.3 8 14.2C6.3 12.3 5.4 10.2 5.4 8S6.3 3.7 8 1.8Z"></path></svg>',
  gen: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 1.9 1.5 4 4 1.5-4 1.5L8 12.9l-1.5-4-4-1.5 4-1.5Z"></path><path d="M12.6 11.4l.7 1.7 1.7.7-1.7.7-.7 1.7-.7-1.7-1.7-.7 1.7-.7Z"></path></svg>',
  dispatch: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.2 1.8 7 9M14.2 1.8 9.6 14.2l-2.6-5.2L1.8 6.4Z"></path></svg>',
  todo: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.6 4.1h7.2M6.6 8h7.2M6.6 11.9h7.2"></path><path d="m2.1 4 1.1 1.1 1.9-2M2.1 8l1.1 1.1L5.1 7"></path></svg>',
  memory: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="8" cy="4" rx="5.6" ry="2.2"></ellipse><path d="M2.4 4v8c0 1.2 2.5 2.2 5.6 2.2s5.6-1 5.6-2.2V4"></path><path d="M2.4 8c0 1.2 2.5 2.2 5.6 2.2s5.6-1 5.6-2.2"></path></svg>',
  ask: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.8 7.3c0 3-2.6 5.4-5.8 5.4-.8 0-1.6-.1-2.3-.4L2.2 13.4l1.2-3a5 5 0 0 1-1-3.1C2.4 4.3 5 1.9 8.2 1.9s5.6 2.4 5.6 5.4Z"></path><path d="M6.3 6.6a1.8 1.8 0 1 1 2.4 1.7c-.4.2-.6.5-.6.9M8 11h.01"></path></svg>',
  unknown: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.2"></circle><path d="M8 11.2h.01M6.5 6.2a1.6 1.6 0 1 1 2.2 1.5c-.3.1-.5.5-.5.8"></path></svg>',
};
/* 每类工具的三态词，照 WorkBuddy i18n 的 tool.* 表逐条对：它是
   「动作 / 已动作 / 失败了」三种说法，而不是一个笼统的完成态。 */
const TOOL_SPECS = [
  { re: /^(read_file|view_file|cat|skill_view|skills_list|drive_preview|desktop_preview|session_search)/,
    kind: 'read', running: '读取', done: '已读取', error: '读取失败' },
  { re: /^(write_file|apply_layout|annotate_preview)/,
    kind: 'create', running: '生成中', done: '创建', error: '生成失败' },
  { re: /^(patch|edit_file|multi_edit)/,
    kind: 'write', running: '编辑中', done: '编辑', error: '修改失败' },
  { re: /^(terminal|bash|shell|exec_command|run_command|execute_code|process_manage|cronjob_manage)/,
    kind: 'cmd', running: '执行中…', done: '运行成功', error: '执行失败' },
  { re: /^(glob|find_files)/,
    kind: 'search', running: '搜索中', done: '搜索文件', error: '搜索失败' },
  { re: /^(grep|search_files|rg)/,
    kind: 'search', running: '搜索中', done: '搜索文件内容', error: '搜索失败' },
  { re: /^(list_files|ls|tree)/,
    kind: 'list', running: '列出中', done: '已列出', error: '读取失败' },
  { re: /^(web_search|x_search|search_web)/,
    kind: 'web', running: '搜索网页中…', done: '搜索网页', error: '搜索失败' },
  { re: /^(web_fetch|web_extract|http_request|fetch_url)/,
    kind: 'web', running: '读取中', done: '读取网页内容', error: '读取失败' },
  { re: /^browser_/,
    kind: 'web', running: '操作浏览器中', done: '已操作浏览器', error: '浏览器操作失败' },
  { re: /^(image_generate|video_generate|text_to_speech)/,
    kind: 'gen', running: '生成中', done: '已生成', error: '生成失败' },
  { re: /^(vision_analyze|video_analyze)/,
    kind: 'read', running: '分析中', done: '已分析', error: '分析失败' },
  { re: /^(delegate_task|subagent)/,
    kind: 'dispatch', running: '派发中', done: '已派发', error: '派发失败' },
  { re: /^(todo_list|todo_write|update_plan)/,
    kind: 'todo', running: '更新计划中', done: '已更新计划', error: '计划处理失败' },
  { re: /^(memory|memory_store)/,
    kind: 'memory', running: '写入记忆中', done: '已更新记忆', error: '记忆操作失败' },
  { re: /_(ask|question|confirm)$|^ask/,
    kind: 'ask', running: '等待你的回答…', done: '已回答', error: '提问失败' },
];
const TOOL_SPEC_FALLBACK = { kind: 'unknown', running: '执行中', done: '已完成', error: '执行失败' };
/** 对象：这次调用最该被看见的那个参数（文件名取末段、命令取首行、搜索取关键词） */
function toolObject(input) {
  if (!input || typeof input !== 'object') return '';
  const f = input.file_path || input.path || input.filename || input.notebook_path;
  const c = input.command || input.cmd || input.script;
  const q = input.query || input.pattern || input.url || input.skill || input.topic || input.action;
  let obj = '';
  if (f) obj = String(f).split('/').filter(Boolean).pop() || String(f);
  else if (c) obj = String(c).split('\n')[0].replace(/\s+/g, ' ').trim();
  else if (q) obj = String(q).replace(/\s+/g, ' ').trim();
  return obj.length > 60 ? obj.slice(0, 60) + '…' : obj;
}
/** 次要信息：编辑类的增删行数（WorkBuddy 的 +7 −0 就是这一格），其余留空 */
function toolExtra(name, input) {
  if (!input || typeof input !== 'object') return null;
  if (Array.isArray(input.edits) && input.edits.length) return { text: `${input.edits.length} 处修改` };
  const o = input.old_string, n = input.new_string;
  if (typeof o === 'string' && typeof n === 'string') {
    const rows = lineDiff(o, n);
    let add = 0, del = 0;
    for (const r of rows) { if (r.t === '+') add++; else if (r.t === '-') del++; }
    return { add, del };
  }
  return null;
}
/** state: 'running' | 'done' | 'error' —— 三种状态换的是词，不是图标颜色 */
function toolMeta(name, input, state) {
  const n = String(name || '');
  const spec = TOOL_SPECS.find((s) => s.re.test(n)) || TOOL_SPEC_FALLBACK;
  const label = state === 'running' ? spec.running : state === 'error' ? spec.error : spec.done;
  return { icon: TOOL_ICONS[spec.kind] || TOOL_ICONS.unknown, label, obj: toolObject(input), extra: toolExtra(n, input), kind: spec.kind };
}
/** 行级 diff（LCS 回溯）：patch 的 old/new 通常十几行，O(n·m) 足够；
    超过 400×400 就退化成「整段删 + 整段增」，不为超大文件构造表格。 */
function lineDiff(oldText, newText) {
  const A = String(oldText == null ? '' : oldText).split('\n');
  const B = String(newText == null ? '' : newText).split('\n');
  const n = A.length, m = B.length;
  if (n * m > 160000) {
    return [...A.map((s) => ({ t: '-', s })), ...B.map((s) => ({ t: '+', s }))];
  }
  // 从右下角倒推公共子序列长度；Uint16 足够（单文件不会超过 65535 行）
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push({ t: ' ', s: A[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ t: '-', s: A[i] }); i++; }
    else { out.push({ t: '+', s: B[j] }); j++; }
  }
  while (i < n) out.push({ t: '-', s: A[i++] });
  while (j < m) out.push({ t: '+', s: B[j++] });
  return out;
}
/** WB 的 diff-viewer：一行一条，左侧 16px 竖条（增绿减红），行号条不画，
    行高 18px 与它的 12px×1.5 一致。超过 400 行截断并提示，不塞满 DOM。 */
function toolDiffHTML(oldText, newText) {
  const rows = lineDiff(oldText, newText);
  const CAP = 400;
  const shown = rows.length > CAP ? rows.slice(0, CAP) : rows;
  const body = shown.map((r) => {
    const cls = r.t === '+' ? 'add' : r.t === '-' ? 'del' : 'same';
    const glyph = r.t === '+' ? '+' : r.t === '-' ? '−' : '';
    return `<div class="dv-row ${cls}"><span class="dv-g">${glyph}</span><span class="dv-t">${esc(r.s) || '&nbsp;'}</span></div>`;
  }).join('');
  const more = rows.length > CAP
    ? `<div class="dv-more">还有 ${rows.length - CAP} 行未显示</div>` : '';
  return `<div class="dv">${body}${more}</div>`;
}
/** 命令类：WB 的 .execute-command .stdout-content —— 详情里只有输出本身，
    不在详情里重复一遍命令行（命令已经在上面那行里了），无底色无描边。 */
function toolStdoutHTML(item) {
  const out = item.output == null ? '' : String(item.output);
  const fail = !!item.isError;
  // 跑着的命令会自动展开（要让人看到这一步在干什么），但此刻还没有任何输出：
  // 不能写成「运行成功」，也不摆一个只有「执行中…」的空盒子 —— 行上和详情头
  // 已经各说过一次状态了。详情里就只留那一行头。
  if (!out.trim()) {
    if (item.state === 'running') return '';
    return `<div class="stdout-content"><span class="exec-status-text${fail ? ' err' : ''}">${fail ? '执行失败' : '运行成功'}</span></div>`;
  }
  return `<div class="stdout-content"><pre class="content${fail ? ' err-text' : ''}">${esc(clip(out, 20000))}</pre></div>`;
}
/** 详情内容：照 WB 的三个渲染器分流，而不是一套 JSON 走天下 ——
    · 编辑类（patch/写文件）→ diff（WB 的 diff-viewer，绿增红删 + 竖条）
    · 命令类（terminal/bash）→ 整块 stdout（WB 的 ExecuteCommandRenderer）
    · 其余 → Arguments / Result 两段格式化 JSON（WB 的 DefaultToolRenderer）
    段结构沿用 WB：.detail-section > .detail-label + .detail-content（pre）。 */
function toolDetailHTML(item) {
  const name = String(item.name || '');
  const input = item.input;
  const isEdit = /^(patch|edit_file|multi_edit|apply_layout|annotate_preview)/.test(name);
  const isWrite = /^write_file/.test(name);
  const isCmd = /^(terminal|bash|shell|exec_command|run_command|execute_code|process_manage|cronjob_manage)/.test(name);
  const sec = (label, body) =>
    `<div class="detail-section"><div class="detail-label">${esc(label)}</div>${body}</div>`;

  if (isCmd) {
    const cmd = input && typeof input === 'object' ? String(input.command || input.cmd || input.script || '') : '';
    const cmdHtml = cmd.trim() ? sec('命令', `<pre class="detail-content">${esc(clip(cmd, 8000))}</pre>`) : '';
    return cmdHtml + toolStdoutHTML(item);
  }

  let html = '';
  if (isEdit && input && typeof input === 'object') {
    if (Array.isArray(input.edits) && input.edits.length) {
      html += input.edits.map((e, i) => sec(`修改 ${i + 1}/${input.edits.length}`,
        toolDiffHTML(e && e.old_string, e && e.new_string))).join('');
    } else if (typeof input.old_string === 'string' || typeof input.new_string === 'string') {
      html += sec('改动', toolDiffHTML(input.old_string, input.new_string));
    }
  } else if (isWrite && input && typeof input.content === 'string') {
    html += sec('新内容', toolDiffHTML('', input.content));
  }
  // 参数：没走 diff 的工具才铺参数，且用格式化 JSON（WB 的 DefaultToolRenderer 就是
  // JSON.stringify(args, null, 2)）—— 上一版的两列键值虽然好读，但不是 WB 的形态。
  if (!html && input != null && input !== '') {
    html += sec('参数', `<pre class="detail-content">${esc(clip(safeStringify(input), 12000))}</pre>`);
  }
  if (item.output != null) {
    const out = String(item.output);
    if (out.trim()) {
      html += sec('输出', `<pre class="detail-content${item.isError ? ' err-text' : ''}">${esc(clip(out, 20000))}</pre>`);
    }
  }
  return html;
}
/** 从错误文本里提取 mono 状态胶囊（如 MISSING_CREDENTIAL / exit=1） */
function errorCodeOf(text) {
  const m = String(text).match(/\b([A-Z][A-Z_]{4,})\b/);
  if (m) return m[1];
  const e = String(text).match(/退出码\s*(\d+)|exit(?:_code)?[=:]\s*(\d+)/i);
  if (e) return `EXIT ${e[1] || e[2]}`;
  return 'ERROR';
}

/* ---------- 失败轮次：把 CLI 的占位英文还原成可读的结构化错误 ----------
 * 后端在请求失败时会补写一条 display_kind='failed_turn' 的助手消息，正文恒为
 * "Your request was not processed…"，真实原因在 display_metadata.error_surface。
 * 旧版投影没把这两列带出来，界面只能显示「请重发」，而上游往往标记 retryable=false。 */
function parseFailure(raw, fallback) {
  let md = raw;
  if (typeof md === 'string') { try { md = md ? JSON.parse(md) : {}; } catch { md = {}; } }
  if (!md || typeof md !== 'object') md = {};
  const s = (md.error_surface && typeof md.error_surface === 'object') ? md.error_surface : {};
  const b = (md.billing && typeof md.billing === 'object') ? md.billing : null;
  const err = String(md.error || (b && b.message) || '').trim();
  const text = err || String(fallback || '').trim() || '上游未返回可用回复';
  return {
    error: text,
    http: (text.match(/HTTP\s*(\d{3})/i) || [])[1] || '',
    code: String(s.code || ''),
    layer: String(s.layer || ''),
    provider: String(s.provider || s.provider_label || (b && (b.provider_label || b.provider)) || ''),
    model: String(s.model || (b && b.model) || ''),
    retryable: typeof s.retryable === 'boolean' ? s.retryable : null,
    billing: b,
    raw: [typeof raw === 'string' ? raw.trim() : JSON.stringify(md, null, 2),
      err && fallback ? `占位回复：${String(fallback).trim()}` : ''].filter(Boolean).join('\n\n') || text,
  };
}
/** 依据上游错误给出可执行的下一步，而不是笼统的「再发一次」。 */
function failureHint(f, sameModel) {
  const e = String(f.error || '').toLowerCase();
  if (/model is unavailable|model.*not found|unknown model|does not exist|no such model/.test(e))
    return sameModel
      ? '这个会话绑定的模型名已不可用，且应用当前也选中了它。请先切换模型再重试。'
      : '这个会话绑定的模型名已不可用（常见于旧会话沿用了旧模型）。请先切换模型再重试，或新建一个会话。';
  if (/api key|unauthorized|401|expired|credential|凭据/.test(e))
    return '上游凭据无效或已过期，请检查 API key 配置后再试。';
  if (/403|forbidden|permission|not allowed|仅限/.test(e))
    return '上游拒绝了本次请求（权限或客户端限制），重复发送同一条消息通常无效。';
  if (/402|quota|insufficient|额度|余额|credit|payment/.test(e))
    return '账户额度或余额不足，请先检查额度再试。';
  if (/429|rate limit|限流|too many requests/.test(e))
    return '触发限流，稍等片刻再重试。';
  if (/timed? out|timeout|connection|network|econn|unreachable/.test(e))
    return '网络或超时问题，可稍后重试。';
  if (f.retryable === false)
    return '上游判定此错误不可重试，重复发送同一条消息仍会失败；建议先调整模型或配置。';
  return '请核对上方错误与当前模型配置；需要继续时，可切换模型后重试。';
}
function failureHTML(f) {
  const meta = [
    f.model ? ['模型', f.model] : null,
    f.provider ? ['提供方', f.provider] : null,
    f.code ? ['错误码', f.code] : null,
    f.layer ? ['层级', f.layer] : null,
    f.retryable === false ? ['可重试', '否'] : (f.retryable === true ? ['可重试', '是'] : null),
  ].filter(Boolean);
  const badge = f.http ? `HTTP ${f.http}` : (f.code || 'FAILED');
  // 桌面端 config.json 会覆盖 CLI 的 config.yaml 默认模型；若两者都是失效模型，
  // 用户「新建会话再发」也一样失败，必须在卡里直接点破。
  const sameModel = !!(f.model && typeof state !== 'undefined' && state.config && f.model === state.config.model);
  return `<div class="err-card">
    <div class="err-head"><span class="e-dot"></span><b>本轮未获得模型回复</b><span class="e-badge">${esc(badge)}</span></div>
    <p class="err-msg">${esc(clip(f.error, 600))}</p>
    ${meta.length ? `<div class="err-meta">${meta.map(([k, v]) =>
      `<span class="err-chip"><span>${esc(k)}</span><code>${esc(clip(v, 80))}</code></span>`).join('')}</div>` : ''}
    <p class="err-hint">${esc(failureHint(f, sameModel))}</p>
    ${sameModel ? `<p class="err-hint err-same">当前应用选择的模型也是 <code>${esc(f.model)}</code>，新建会话同样会失败；请先切换模型。</p>` : ''}
    <div class="err-actions">
      ${f.billing && f.billing.billing_url ? '<button type="button" class="err-btn primary" data-err-act="billing">前往计费设置</button>' : ''}
      <button type="button" class="err-btn${f.billing && f.billing.billing_url ? '' : ' primary'}" data-err-act="model">切换模型</button>
      <button type="button" class="err-btn" data-err-act="retry">用当前模型重试</button>
      <button type="button" class="err-btn ghost" data-err-act="detail">查看原始错误</button>
    </div>
    <pre class="err-raw" hidden>${esc(clip(f.raw, 4000))}</pre>
  </div>`;
}
