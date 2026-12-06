'use strict';
/* ═══════════ Hermes Desktop Client — renderer 主逻辑（dsh web 风格） ═══════════ */
/* global hermesAPI */

/* ---------- 状态 ---------- */
const state = {
  tabs: [], activeTabId: null, view: 'chat',
  turnTab: new Map(),
  invalidTurns: new Set(),   // 已中止回合的 turnId：延迟到达的事件直接丢弃
  env: null, config: { model: '', reasoning: 'none', yolo: false },
  sessions: [], sendHistory: [], histIdx: -1, histDraft: '', histBrowsing: false,
  projectsTree: [],         // 侧栏项目树投影（/api/profiles/projects/tree，降级为 []）
  projectsTreeOk: false,    // 树请求是否成功；后端冷启慢于首屏时由 ensureSidebarTree 重试
  booted: false,            // 会话列表是否已成功落地过一次（false = 首屏骨架 + 后端启动提示）
  bootError: '',            // 首屏拉取失败的原因（骨架里显示，便于区分「慢」和「挂了」）
  attachments: [],           // [{ path, name, kind }] 本回合待附加的本地文件
};
const hasNative = typeof hermesAPI !== 'undefined';
const api = hasNative ? hermesAPI : window.__mockAPI;

function syncApprovalModeFromSettings() {
  if (typeof settingsRead !== 'function') return;
  const apMode = settingsRead().approvalMode;
  if (apMode === undefined) return;
  const wantYolo = apMode === '自动批准全部';
  if (!!state.config.yolo !== wantYolo) {
    state.config.yolo = wantYolo;
    if (hasNative && api.setConfig) api.setConfig({ yolo: wantYolo });
  }
}
function newTab(sessionId = null, title = '新会话', silent = false) {
  if (!sessionId) syncApprovalModeFromSettings();
  const tab = { id: 'tab_' + uid(), sessionId, title, model: '', running: false, items: [], startedAt: 0, lastResult: null, deltas: 0 };
  state.tabs.push(tab);
  setActiveTab(tab.id, silent);
  return tab;
}
function activeTab() { return state.tabs.find((t) => t.id === state.activeTabId); }
function setActiveTab(id, silent, animDir) {
  const prev = activeTab();
  const prevIdx = prev ? state.tabs.indexOf(prev) : -1;
  // 400ms 草稿防抖定时器在切页签后 firing 会用「新页签」的 key 保存输入框内容；
  // 这里先取消，再由下面针对旧页签的显式 saveDraftFor(prev) 落地正确归属。
  const inp = $('#input');
  if (inp && inp._draftTimer) { clearTimeout(inp._draftTimer); inp._draftTimer = null; }
  const _sc = $('#chat-scroll');
  if (prev && prev.id !== id) {
    if (typeof saveDraftFor === 'function') saveDraftFor(prev);
    if (_sc) {
      prev._scrollTop = _sc.scrollTop;
      prev._scrolledAway = !!_sc._userScrolledAway;
    }
  }
  state.activeTabId = id; state.view = 'chat';
  const _cur = state.tabs.find((x) => x.id === id);
  if (_cur) _cur.unread = false;
  if (_sc) _sc._userScrolledAway = !!(_cur && _cur._scrolledAway);
  closeSubpages();
  document.querySelectorAll('.vt').forEach((b) => {
    const on = b.dataset.view === 'chat';
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  renderTabs(); renderChat(); renderSessions(); updateStatus();
  if (prev && prev.id !== id && !(_cur && _cur.loading) && typeof animateTabPanel === 'function') {
    const nextIdx = _cur ? state.tabs.indexOf(_cur) : -1;
    const dir = animDir || (prevIdx >= 0 && nextIdx >= 0 && nextIdx < prevIdx ? -1 : 1);
    const target = $('#landing') && !$('#landing').hidden ? $('#landing') : $('#chat');
    if (target) animateTabPanel(target, dir, 'y');
  }
  if (_sc && _cur && _cur._scrolledAway && typeof _cur._scrollTop === 'number') {
    _sc.scrollTop = _cur._scrollTop;
    if (typeof syncScrollBottomBtn === 'function') syncScrollBottomBtn();
    if (typeof syncPromptNav === 'function') syncPromptNav();
  }
  if (typeof renderAttach === 'function') renderAttach();
  if (typeof renderQueue === 'function') renderQueue();
  syncComposerProject(); // 项目下拉按当前页签的 cwd 回填
  if (typeof restoreDraftFor === 'function') restoreDraftFor(state.tabs.find((x) => x.id === id));
  if (!silent && hasNative) api.tabState(id).then((st) => {
    // 必须按发起请求的 tabId 落地：A→B 快速切换时，A 的响应不能写进 B
    const t = state.tabs.find((x) => x.id === id);
    if (t && st && st.sessionId && !t.sessionId) {
      t.sessionId = st.sessionId;
      if (t.id === state.activeTabId) updateStatus();
    }
  }).catch(() => {});
}
function closeTab(id) {
  const i = state.tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const tab = state.tabs[i];
  if (tab._rafText) { cancelAnimationFrame(tab._rafText); tab._rafText = 0; }
  for (const [tid, tb] of state.turnTab) {
    if (tb === id) state.turnTab.delete(tid);
  }
  if (hasNative && api.abort) api.abort(id, { close: true });
  state.tabs.splice(i, 1);
  if (!state.tabs.length) newTab();
  else if (state.activeTabId === id) setActiveTab(state.tabs[Math.max(0, i - 1)].id);
}

/* ---------- 渲染：标题 / 会话列表 ---------- */
function renderTabs() {
  const tab = activeTab();
  const tEl = $('#chat-title');
  if (tEl) {
    const title = tab ? (tab.title || '新会话') : '';
    tEl.textContent = tab ? (tab.running ? '◷ ' : '') + title : '';
    tEl.title = title;
  }
  const pEl = $('#chat-proj-badge');
  if (pEl) {
    const cwd = tab && tab.cwd ? String(tab.cwd).trim() : '';
    const normCwd = cwd.replace(/\/+$/, '');
    const proj = normCwd && Array.isArray(state.projectsTree)
      ? state.projectsTree.find((p) => p && String(p.path || '').replace(/\/+$/, '') === normCwd)
      : null;
    const label = (proj && (proj.label || proj.name)) || (cwd ? cwd.split('/').filter(Boolean).pop() : '');
    if (label) {
      pEl.textContent = label;
      pEl.title = cwd || label;
      pEl.hidden = false;
    } else {
      pEl.textContent = '';
      pEl.title = '';
      pEl.hidden = true;
    }
  }
}

/** 搜索词高亮（只标第一处，输出安全 HTML） */
function hlMark(text, q) {
  const t = String(text || '');
  if (!q) return esc(t);
  const i = t.toLowerCase().indexOf(String(q).toLowerCase());
  if (i < 0) return esc(t);
  return esc(t.slice(0, i)) + '<mark>' + esc(t.slice(i, i + q.length)) + '</mark>' + esc(t.slice(i + q.length));
}
/** 侧栏搜索框当前词：会话菜单、看板写后刷新、项目树启动自愈共用（全局，勿塞进某个函数作用域） */
function currentSearch() { const el = $('#session-search'); return el ? el.value.trim() : ''; }
/** 侧栏只认用户显式创建的项目。auto 项目是 CLI 按历史会话 cwd/git 根动态推导的
 *  （.hermes / bin / memories / .pi 这类），Home 桶也不渲染。
 *  过滤必须发生在树落地时：认领会话排除集合与项目分组共用同一份数据，
 *  否则被 auto 项目认领的会话既不在分组里、也不会回到时间分组。 */
function sidebarProjectNodes(projects) {
  return (Array.isArray(projects) ? projects : [])
    .filter((p) => p && p.id && !p.isNoProject && !p.isAuto);
}
/** 会话列表：标题 + 消息全文命中合并（FTS5 由主进程提供，几十毫秒） */
let sessionsSeq = 0;
async function refreshSessions(search = '') {
  const seq = ++sessionsSeq;
  const q = String(search || '').trim();
  // 项目树与列表并行：项目归组失败不拖累会话列表本身（只降级成纯时间分组）
  // 只看通道是否存在：浏览器 Demo 桥也实现了 projectsTree，别用 hasNative 把它挡在门外
  const treeP = (typeof api.projectsTree === 'function')
    ? Promise.resolve(api.projectsTree({ previewLimit: 3 })).catch(() => null)
    : Promise.resolve(null);
  const searchP = (q && typeof api.searchMessages === 'function')
    ? Promise.resolve(api.searchMessages(q)).then(arr).catch((e) => { console.warn('fts', e); return []; })
    : Promise.resolve([]);
  try {
    const [allR, treeR, hits] = await Promise.all([api.listSessions({ limit: 200, search: q }), treeP, searchP]);
    const all = arr(allR);
    // 搜索是高频输入：只接受最新一次请求的结果，避免后发先至把列表刷回旧结果
    if (seq !== sessionsSeq) return;
    const hitMap = new Map(hits.filter((h) => h && h.id).map((h) => [h.id, h]));
    const ql = q.toLowerCase();
    const merged = all.map((s) => ({ ...s, snippet: (hitMap.get(s.id) || {}).snippet || '', fulltext: hitMap.has(s.id) }));
    if (q && hits.length) {
      const seen = new Set(all.map((s) => s.id));
      for (const h of hits) {
        if (!h || !h.id || seen.has(h.id)) continue;
        seen.add(h.id);
        merged.push({
          id: h.id,
          title: h.title || h.id,
          started_at: h.started_at || 0,
          ended_at: h.ended_at || 0,
          snippet: h.snippet || '',
          fulltext: true,
        });
      }
    }
    state.sessions = merged
      .filter((s) => !q || sessionLabel(s).toLowerCase().includes(ql) || String(s.id).toLowerCase().includes(ql) || s.fulltext)
      .slice(0, 80);
    // 后端冷启（CLI 常要 5~12s）会晚于首屏：树请求失败时保留上一次的分组，不把侧栏刷空，
    // 并用 projectsTreeOk 标记给启动自愈判断是否还要重试。成功才覆盖树。
    if (treeR && treeR.ok) {
      state.projectsTree = sidebarProjectNodes(treeR.projects);
      state.projectsTreeOk = true;
    } else {
      state.projectsTreeOk = false;
    }
    syncComposerProject(); // 树刷新后同步候选（冷启自愈落地时也走这里）
    // 有数据 = 后端确实答了话，首屏可以收骨架；空列表则等连接状态或下一次重试来确认。
    // 这里不调 bootSettled()：它会再补拉一次列表，而本次结果就是最新的。
    if (state.sessions.length && !state.booted) {
      state.booted = true;
      bootRetry = 0;
      if (bootTimer) { clearTimeout(bootTimer); bootTimer = null; }
    }
    state.bootError = '';
    renderSessions(q);
    if (!state.booted) ensureSidebarBoot();
  } catch (e) {
    state.projectsTreeOk = false;
    state.bootError = (e && e.message) || '会话列表读取失败';
    console.warn('sessions', e);
    if (!state.booted) { renderSessions(currentSearch()); ensureSidebarBoot(); }
  }
}
/** 后端冷启（gateway 常需 5~12s）会晚于首屏：树接口失败时按退避重试，直到项目分组落地。
 *  独立拉树、成功即落地并重绘侧栏，不与会话列表的并发代次（sessionsSeq）互相拖累。 */
let sidebarTreeRetry = 0;
function ensureSidebarTree() {
  if (typeof api.projectsTree !== 'function') return;
  if (state.projectsTreeOk) { sidebarTreeRetry = 0; return; }
  if (sidebarTreeRetry >= 10) return;
  const n = ++sidebarTreeRetry;
  setTimeout(async () => {
    if (state.projectsTreeOk) { sidebarTreeRetry = 0; return; }
    let r = null;
    try { r = await api.projectsTree({ previewLimit: 3 }); } catch {}
    if (r && r.ok) {
      state.projectsTree = sidebarProjectNodes(r.projects);
      state.projectsTreeOk = true;
      sidebarTreeRetry = 0;
      try { renderSessions(currentSearch()); syncComposerProject(); } catch {}
      return;
    }
    ensureSidebarTree();
  }, Math.min(1000 + n * 800, 3500));
}
/* ---------- 窗口重新获得焦点：补齐「后端侧发生的变化」 ----------
   项目树与会话列表只在启动和本地操作后刷新，终端里 `hermes project create`、
   或别的窗口新建的会话，切回来是看不到的。聚焦补一次，但要防抖（避免切来切去
   反复重建列表）并保住滚动位置。 */
const FOCUS_REFRESH_MS = 6000;
// 启动时的首屏刷新算作一次，别让紧接着的 focus 立刻再拉一遍
let lastFocusRefresh = Date.now();
let focusRefreshBusy = false;
function refreshOnFocus() {
  if (document.hidden) return;
  const now = Date.now();
  if (focusRefreshBusy || (lastFocusRefresh && now - lastFocusRefresh < FOCUS_REFRESH_MS)) return;
  lastFocusRefresh = now;
  focusRefreshBusy = true;
  const ul = $('#session-list');
  const top = ul ? ul.scrollTop : 0;
  Promise.resolve(refreshSessions(currentSearch()))
    .catch(() => {})
    .then(() => {
      // renderSessions 重建了整个列表，滚动位置要还回去（越界时浏览器会自己夹住）
      if (ul) ul.scrollTop = top;
      focusRefreshBusy = false;
      ensureSidebarTree();
    });
}
/* ---------- 首屏启动骨架 ----------
   CLI 冷启要 5~7.5s、gateway 10~15s，而首屏一开始就 await 会话列表：这段时间侧栏
   是一片空白，看起来像「没有历史会话」而不是「还在启动」。这里在列表区先铺骨架 + 一句
   状态说明，等后端真的可用（或列表已带回数据）再收掉；期间按退避重试拉列表，
   因为「后端还没起来」和「真的一条会话都没有」在界面上必须是两种东西。 */
let bootRetry = 0;
let bootTimer = null;
function bootSettled() {
  if (state.booted) return;
  state.booted = true;
  state.bootError = '';
  bootRetry = 0;
  if (bootTimer) { clearTimeout(bootTimer); bootTimer = null; }
  try { renderSessions(currentSearch()); } catch {}
  // 骨架收起后补拉一次：后端刚 ready 的那一刻，列表可能还是上一次的失败结果
  try { refreshSessions(currentSearch()).catch(() => {}); } catch {}
}
function ensureSidebarBoot() {
  if (state.booted || currentSearch()) return;
  if (bootRetry >= 12) {
    // 约 30s 还没答案就停下：一直转下去比承认「慢」更像卡死
    if (!state.bootError) {
      state.bootError = '后端启动超时';
      try { renderSessions(currentSearch()); } catch {}
    }
    return;
  }
  const n = ++bootRetry;
  if (bootTimer) clearTimeout(bootTimer);
  bootTimer = setTimeout(async () => {
    bootTimer = null;
    if (state.booted) return;
    try { await refreshSessions(currentSearch()); } catch {}
  }, Math.min(1200 + n * 500, 3000));
}
/** 骨架里的两行文案：慢、断开、超时是三种情况，不能都写成「正在启动」。 */
function bootCopy() {
  if (!state.bootError) return ['正在启动本地后端…', '首次启动要拉起 hermes serve，通常 5–15 秒'];
  if (state.bootError === '后端启动超时') return ['后端启动较慢', '仍在等待；可点左下角状态点重连，或稍后再试'];
  return ['后端未连接', '桌面端会自动重试，也可以点左下角状态点手动重连'];
}
function renderSidebarSkeleton(ul) {
  const [title, sub] = bootCopy();
  const head = document.createElement('li');
  head.className = 's-boot';
  head.setAttribute('role', 'presentation');
  const t = document.createElement('span');
  t.className = 's-boot-title';
  t.textContent = title;
  const s = document.createElement('span');
  s.className = 's-boot-sub';
  s.textContent = sub;
  head.append(t, s);
  ul.appendChild(head);
  for (let i = 0; i < 4; i++) {
    const li = document.createElement('li');
    li.className = 's-skel';
    li.setAttribute('role', 'presentation');
    li.setAttribute('aria-hidden', 'true');
    // 逐条错相，四条骨架不会像一块整体在闪
    li.style.setProperty('--i', String(i));
    const dot = document.createElement('span'); dot.className = 's-skel-dot';
    const bar = document.createElement('span'); bar.className = 's-skel-bar';
    li.append(dot, bar);
    ul.appendChild(li);
  }
}

/* ---------- 后端连接状态 ----------
   gateway 掉线过去只在「下一次操作失败」时以 toast 出现，用户看到的是一堆「连接已重置」，
   却不知道原因。这里把主进程推来的状态落成侧栏底部一个点：绿=可用、蓝=正在连、
   红=断开（点击重连）。状态只反映事实，不主动探测端口。 */
const CONN_TEXT = { ready: '已连接', connecting: '连接中', offline: '已断开' };
function renderConnStatus(st) {
  const btn = $('#btn-conn');
  if (!btn) return;
  const s = st || {};
  // 局部量别叫 state：外层还有一个全局 state（会话/页签模型），重名会把 booted 写丢
  let mode = 'connecting';
  if (s.connected) mode = 'ready';
  else if (s.state === 'error' || s.state === 'idle' || s.state === 'stopped') mode = 'offline';
  // serve 已就绪、但 WS 还没建立过（空闲启动后一条 RPC 都没发）＝ 正常待用，不是故障：
  // 会话列表读 SQLite、项目树走短连 HTTP，首轮对话才会建 WS。这里若报「连接中」，
  // 用户会在完全健康的空闲态看到一个永远转不完的蓝点。
  else if (s.state === 'ready' && !s.linked) mode = 'ready';
  btn.dataset.state = mode;
  // 后端刚可用 = 首屏骨架该收起了：即使一条会话都没有，也已经是确定答案
  // （首次装机的空列表和「还没拉回来」在界面上必须是两种东西）
  if (mode === 'ready' && !state.booted) bootSettled();
  else if (mode === 'offline' && !state.booted) { state.bootError = '后端未连接'; renderSessions(currentSearch()); }
  // 已经建立过长连接再补拉：此时取目录零成本；空闲启动不为它去唤醒 serve
  if (mode === 'ready' && s.linked && !cliCatalog.ok && typeof loadCliCatalog === 'function') loadCliCatalog();
  const label = CONN_TEXT[mode] || '未知';
  const txt = btn.querySelector('.sb-conn-text');
  if (txt) txt.textContent = label;
  const portTxt = s.port ? `（端口 ${s.port}）` : '';
  btn.title = mode === 'ready'
    ? (s.connected ? `后端已连接${portTxt}` : `后端已就绪${portTxt || '，'}，对话时按需建立长连接`)
    : (mode === 'offline' ? '后端未连接，点击重连' : '正在连接后端…');
  btn.setAttribute('aria-label', '后端' + label);
}
function initConnStatus() {
  const btn = $('#btn-conn');
  if (!btn) return;
  if (typeof api.onBackendStatus === 'function') {
    try { api.onBackendStatus(renderConnStatus); } catch { /* 订阅失败不影响主流程 */ }
  }
  const pull = () => {
    if (typeof api.backendStatus !== 'function') return;
    Promise.resolve(api.backendStatus()).then(renderConnStatus).catch(() => {});
  };
  pull();
  let busy = false;
  btn.onclick = async () => {
    if (busy) return;
    // 已连接时点一下只是复查，不做破坏性动作（用户可能是想确认状态）
    if (btn.dataset.state === 'ready') { pull(); toast('后端连接正常', 1400); return; }
    busy = true;
    btn.dataset.state = 'connecting';
    const txt = btn.querySelector('.sb-conn-text');
    if (txt) txt.textContent = '重连中';
    let r = null;
    try { r = await api.reconnectBackend(); }
    catch (e) { r = { ok: false, error: (e && e.message) || String(e) }; }
    busy = false;
    if (r && r.ok) toast('后端已重新连接', 1800);
    else toast('重连失败：' + ((r && r.error) || '未知错误'), 3200);
    pull();
  };
}
function initFocusRefresh() {
  window.addEventListener('focus', refreshOnFocus);
  // 切标签页回来时 focus 不一定会触发，可见性变化要单独接一次
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshOnFocus(); });
}
/* ---------- 对话/轨迹 视图切换 ---------- */
document.querySelectorAll('.vt').forEach((b) => {
  b.onclick = () => {
    const prev = state.view;
    state.view = b.dataset.view;
    const dir = prev !== state.view ? (state.view === 'trace' ? 1 : -1) : 0;
    document.querySelectorAll('.vt').forEach((x) => {
      const on = x === b;
      x.classList.toggle('active', on);
      x.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    renderChat();
    if (dir && typeof animateTabPanel === 'function') animateTabPanel($('#chat'), dir);
  };
});

function transcriptText() {
  const tab = activeTab(); if (!tab) return '';
  const lines = [`# ${tab.title || 'Hermes 会话'}`, `> 导出时间：${new Date().toLocaleString('zh-CN')}`];
  for (const i of tab.items) {
    if (i.kind === 'user') lines.push(`## 你\n${i.text}`);
    else if (i.kind === 'assistant') lines.push(`## Hermes\n${i.text}`);
    else if (i.kind === 'tool') lines.push(`## 工具 ${i.name} [${i.state}]\n${i.output || ''}`);
    else if (i.kind === 'thinking') lines.push(`<details><summary>思考过程</summary>\n\n${i.text}\n\n</details>`);
    else if (i.kind === 'approval') lines.push(`## 审批：${i.tool || ''}（${i.choice === 'deny' ? '已拒绝' : i.choice ? '已允许' : '待确认'}）\n${i.command || ''}`);
    else lines.push(`## 错误\n${i.text}`);
  }
  return lines.join('\n\n');
}
/** 导出为本地 .md 文件（Claude Code 的 transcript 导出习惯），并保留剪贴板副本命令。 */
function exportTranscript() {
  const tab = activeTab(); if (!tab) return;
  const text = transcriptText();
  try {
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safe = String(tab.title || 'hermes-session').replace(/[^\w\u4e00-\u9fa5-]+/g, '-').slice(0, 48);
    a.href = url; a.download = `${safe}.md`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('会话记录已导出为 Markdown', 1800);
  } catch (e) { toast('导出失败：' + ((e && e.message) || e), 2400); }
}
function copyTranscript() {
  const text = transcriptText(); if (!text) return;
  navigator.clipboard.writeText(text)
    .then(() => toast('会话记录已复制'))
    .catch(() => toast('复制失败，请改用 /export 导出', 2200));
}
/* ---------- 右侧 rail：预览 | 看板 ---------- */
const RAIL_TAB_KEY = 'rail-tab';
/* ---------- 聊天区事件委托：消息操作 / 代码复制 / 审批 ---------- */
$('#chat').addEventListener('click', (e) => {
  const t = e.target;
  const ap = t.closest && t.closest('[data-ap]');
  if (ap) {
    const msg = ap.closest('.msg'); const item = msg && msg._item;
    if (item && !item.choice) resolveApproval(item, ap.dataset.ap);
    return;
  }
  const clOpt = t.closest && t.closest('[data-clarify-opt]');
  if (clOpt) {
    const msg = clOpt.closest('.msg'); const item = msg && msg._item;
    if (item && !item.settled) {
      const qid = clOpt.dataset.qid || '';
      const val = clOpt.dataset.clarifyOpt || '';
      const q = (item.questions || []).find((x) => x.qid === qid);
      if (q) {
        item.answers = item.answers || {};
        if (q.multiSelect) {
          const cur = Array.isArray(item.selectedMap?.[qid]) ? item.selectedMap[qid] : [];
          item.selectedMap = item.selectedMap || {};
          item.selectedMap[qid] = cur.includes(val) ? cur.filter((x) => x !== val) : [...cur, val];
          item.answers[qid] = item.selectedMap[qid].join(', ');
        } else {
          item.answers[qid] = val;
        }
        renderChat();
      }
    }
    return;
  }
  const clAct = t.closest && t.closest('[data-clarify-act]');
  if (clAct) {
    const msg = clAct.closest('.msg'); const item = msg && msg._item;
    if (item && !item.settled) {
      if (clAct.dataset.clarifyAct === 'cancel') {
        resolvePromptItem(item, { answers: {}, outcome: 'cancelled' });
      } else {
        // 读取自定义文本输入补充
        const inputs = msg.querySelectorAll('[data-clarify-input]');
        const answers = { ...(item.answers || {}) };
        for (const inp of inputs) {
          const qid = inp.dataset.clarifyInput || '';
          const txt = String(inp.value || '').trim();
          if (qid && txt) answers[qid] = txt;
        }
        resolvePromptItem(item, { answers, outcome: 'submitted' });
      }
    }
    return;
  }
  const crAct = t.closest && t.closest('[data-cred-act]');
  if (crAct) {
    const msg = crAct.closest('.msg'); const item = msg && msg._item;
    if (item && !item.settled) {
      if (crAct.dataset.credAct === 'cancel') {
        resolvePromptItem(item, { value: '' });
      } else {
        const inp = msg.querySelector('[data-cred-input]');
        resolvePromptItem(item, { value: inp ? String(inp.value || '') : '' });
      }
    }
    return;
  }
  const ea = t.closest && t.closest('[data-err-act]');
  if (ea) {
    const msg = ea.closest('.msg'); const item = msg && msg._item;
    const kind = ea.dataset.errAct;
    if (kind === 'model') openModelPicker();
    else if (kind === 'billing') {
      const url = item && item.failure && item.failure.billing && item.failure.billing.billing_url;
      if (url && hasNative && api.openExternal) api.openExternal(url);
      else toggleSettings(true);
    }
    else if (kind === 'retry') retryFailedTurn(item);
    else if (kind === 'detail') {
      const raw = msg && msg.querySelector('.err-raw');
      if (raw) { raw.hidden = !raw.hidden; ea.textContent = raw.hidden ? '查看原始错误' : '收起原始错误'; }
    }
    return;
  }
  const pvOpen = t.closest && t.closest('[data-pv-open]');
  if (pvOpen) {
    e.stopPropagation();
    const target = pvOpen.dataset.pvOpen;
    if (target) {
      toggleRail(true);
      setRailTab('preview');
      loadPreviewInput(target);
    }
    return;
  }
  const act = t.closest && t.closest('[data-msg-act]');
  if (act) {
    // 助手脚注已经不在 .msg 里了（挪到了整轮末尾），兜一层从脚注行自己取回数据
    const msg = act.closest('.msg');
    const row = act.closest('.msg-foot-row');
    const item = (msg && msg._item) || (row && row._item);
    if (!item) return;
    if (act.dataset.msgAct === 'copy') {
      copyText(item.text || item.output || '').then(() => {
        toast('已复制该消息', 1200);
        if (!act._origHtml) act._origHtml = act.innerHTML;
        act.classList.add('copied');
        act.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8.4 6.4 11.6 12.8 4.8"/></svg>';
        clearTimeout(act._copyTimer);
        act._copyTimer = setTimeout(() => {
          act.classList.remove('copied');
          if (act._origHtml) act.innerHTML = act._origHtml;
        }, 1400);
      }).catch(() => toast('复制失败'));
    } else if (act.dataset.msgAct === 'retry') retryFrom(item);
    else if (act.dataset.msgAct === 'to-task' && typeof kbModalOpen === 'function') {
      const tab = activeTab();
      const raw = String(item.text || item.output || '').trim();
      const firstLine = (raw.split('\n')[0] || '对话转任务').replace(/^#+\s*/, '').slice(0, 80);
      kbModalOpen('task', {
        title: firstLine,
        body: raw,
        sessionId: (tab && tab.sessionId) || '',
        projectId: (tab && tab.sessionId && typeof sessionProjectId === 'function') ? sessionProjectId(tab.sessionId) : '',
      });
    }
    return;
  }
});
$('#chat').addEventListener('input', (e) => {
  const inp = e.target && e.target.closest && e.target.closest('[data-clarify-input]');
  if (!inp) return;
  const msg = inp.closest('.msg');
  const item = msg && msg._item;
  const qid = inp.dataset.clarifyInput || '';
  if (!item || !qid || item.settled) return;
  item.customInputs = item.customInputs || {};
  item.customInputs[qid] = String(inp.value || '');
});

/* ---------- 危险操作审批与服务端交互提问（clarify / sudo / secret） ---------- */
function onApprovalRequest(req) {
  const r = req || {};
  if (!r.requestId) return;
  const tab = (r.tabId && state.tabs.find((t) => t.id === r.tabId)) || activeTab();
  if (!tab) {
    if (hasNative && api.approvalRespond) Promise.resolve(api.approvalRespond({ requestId: r.requestId, choice: 'deny', tabId: r.tabId })).catch(() => {});
    return;
  }
  const item = {
    kind: 'approval', requestId: r.requestId, tabId: r.tabId || tab.id,
    tool: r.tool || '工具调用', command: r.command || '', description: r.description || '',
    risk: r.risk || '', allowPermanent: r.allowPermanent !== false, allowSession: r.allowSession !== false,
    smartDenied: r.smartDenied === true,
  };
  tab.items.push(item);
  if (tab.id === state.activeTabId) {
    renderChat(); scrollBottom(true);
  } else {
    toast(`后台会话「${tab.title || '会话'}」需要确认危险操作`, 12000, {
      actionLabel: '立即查看并处理',
      onClick: () => { state.view = 'chat'; setActiveTab(tab.id); scrollBottom(true); },
    });
  }
  a11y('需要确认危险操作');
}
function resolveApproval(item, choice, silent) {
  if (!item || item.choice) return;
  const norm = choice === 'always' || choice === 'session' || choice === 'once'
    ? choice : (choice === 'approve' ? 'once' : 'deny');
  item.choice = norm;
  item.always = norm === 'always';
  if (hasNative && api.approvalRespond) {
    Promise.resolve(api.approvalRespond({ requestId: item.requestId, choice: norm, tabId: item.tabId }))
      .then((ok) => {
        if (ok === false) {
          item.choice = 'deny';
          item.expired = true;
          if (item.tabId === state.activeTabId) renderChat();
          if (!silent) toast('该审批已超时或已在其他端处理', 2200);
        }
      })
      .catch(() => {});
  }
  if (item.tabId === state.activeTabId) renderChat();
  if (!silent) {
    const lbl = norm === 'deny' ? '已拒绝该操作'
      : norm === 'always' ? '已永久允许该类操作'
      : norm === 'session' ? '已在本会话内允许'
      : '已允许本次操作';
    toast(lbl, 1500);
  }
}

function onPromptRequest(req) {
  const r = req || {};
  if (!r.requestId || !r.kind) return;
  const tab = (r.tabId && state.tabs.find((t) => t.id === r.tabId)) || activeTab();
  if (!tab) {
    if (hasNative && api.promptRespond) {
      const empty = r.kind === 'clarify' ? { answers: {}, outcome: 'cancelled' } : { value: '' };
      Promise.resolve(api.promptRespond({ requestId: r.requestId, result: empty, tabId: r.tabId })).catch(() => {});
    }
    return;
  }
  const item = r.kind === 'clarify'
    ? {
        kind: 'clarify', requestId: r.requestId, tabId: r.tabId || tab.id,
        questions: Array.isArray(r.questions) ? r.questions : [], answers: {}, selectedMap: {},
      }
    : {
        kind: 'credential', promptKind: r.kind, requestId: r.requestId, tabId: r.tabId || tab.id,
        command: r.command || '', envVar: r.envVar || '', prompt: r.prompt || '',
      };
  tab.items.push(item);
  if (tab.id === state.activeTabId) {
    renderChat(); scrollBottom(true);
  } else {
    toast(`后台会话「${tab.title || '会话'}」${r.kind === 'clarify' ? '需要回答提问' : '需要输入凭据'}`, 12000, {
      actionLabel: '立即查看并处理',
      onClick: () => { state.view = 'chat'; setActiveTab(tab.id); scrollBottom(true); },
    });
  }
  a11y(r.kind === 'clarify' ? 'Agent 需要你回答问题' : '需要输入凭据');
}

function resolvePromptItem(item, result) {
  if (!item || item.settled) return;
  item.settled = true;
  if (item.kind === 'clarify') {
    item.outcome = (result && result.outcome) || 'submitted';
    item.answers = (result && result.answers) || item.answers || {};
  } else {
    item.submitted = !!(result && result.value);
  }
  if (hasNative && api.promptRespond) {
    Promise.resolve(api.promptRespond({ requestId: item.requestId, result, tabId: item.tabId }))
      .catch(() => {});
  }
  if (item.tabId === state.activeTabId) renderChat();
}

function onPromptClear(payload) {
  const ids = Array.isArray(payload && payload.ids) ? payload.ids : [];
  if (!ids.length) return;
  let changed = false;
  for (const tab of state.tabs) {
    for (const it of tab.items) {
      if ((it.kind === 'clarify' || it.kind === 'credential') && ids.includes(it.requestId) && !it.settled) {
        it.settled = true;
        it.expired = true;
        if (tab.id === state.activeTabId) changed = true;
      }
    }
  }
  if (changed) renderChat();
}

/** 设置落盘（或实时预览）后立刻生效；不动用户定稿的布局几何尺寸。 */
function applySettings(override) {
  const s = override && typeof override === 'object' ? { ...settingsRead(), ...override } : settingsRead();
  const theme = s.theme === 'dark' ? 'dark'
    : s.theme === 'system' ? ((window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light')
      : 'light';
  const preset = ['native', 'liquid-glass', 'minimal-flat', 'warm-paper', 'swiss-mono'].includes(s.uiPreset) ? s.uiPreset : 'native';
  const intensity = [1, 2, 3].includes(Number(s.uiIntensity)) ? Number(s.uiIntensity) : 2;
  const radius = ['tight', 'md', 'soft'].includes(s.uiRadius) ? s.uiRadius : 'md';
  const accent = ['blue', 'terracotta', 'emerald', 'violet', 'graphite'].includes(s.uiAccent) ? s.uiAccent : 'blue';
  const glassBlur = s.uiGlassBlur !== false;

  const el = document.documentElement;
  el.setAttribute('data-theme', theme);
  el.setAttribute('data-preset', preset);
  el.setAttribute('data-intensity', String(intensity));
  el.setAttribute('data-radius', radius);
  el.setAttribute('data-accent', accent);
  el.setAttribute('data-blur', glassBlur ? 'on' : 'off');
  // 字号是一个旋钮：写 --ui-fs，正文/气泡/摘要行/信息行/输入框/状态条全部按比例派生
  const fsPx = (Math.max(10, Math.min(20, Number(s.fontSize) || 16))) + 'px';
  el.style.setProperty('--ui-fs', fsPx);
  el.style.setProperty('--msg-font-size', fsPx);
  el.classList.toggle('compact-steps', s.stepDetail === '简洁');
  // 主题与风格变了迷你聊天窗/小球也要跟着变（它们读不到主窗口的 localStorage）
  publishOrbContext();
}
if (window.matchMedia) {
  const _mqDark = window.matchMedia('(prefers-color-scheme: dark)');
  if (_mqDark && typeof _mqDark.addEventListener === 'function') {
    _mqDark.addEventListener('change', () => {
      if (settingsRead().theme === 'system') applySettings();
    });
  }
}


/* ---------- 初始化 ---------- */
async function init() {
  refreshProfileChip(); // 尽早刷新，不受后续会话加载/后端重启阻塞
  applySettings();      // 设置此前只写不读：启动时也要恢复主题/字号/步骤详略
  // 先铺骨架：下面 env / 会话列表都要等后端，空白侧栏会被误读成「没有历史会话」
  try { renderSessions(''); } catch {}
  try { const env = await api.env(); state.env = env; state.config = { ...state.config, ...env.config }; } catch {}
  syncApprovalModeFromSettings();
  // env-chip 已按需求移除（侧栏左下角改为齿轮按钮），仅保留 state.env 数据
  await refreshSessions();
  ensureSidebarTree(); // 首屏树若撞上后端冷启失败，后台补拉，不阻塞首屏
  newTab();
  updateStatus();
  if (hasNative) {
    api.onEvent(({ tabId, evt }) => {
      if (evt && evt.turnId) state.turnTab.set(evt.turnId, tabId);
      routeEvent(evt, tabId);
    });
    api.onError(({ tabId, message }) => {
      const tab = state.tabs.find((t) => t.id === tabId); if (!tab) return;
      tab.items.push({ kind: 'error', text: message, failure: parseFailure('', message) });
      if (tab.id === state.activeTabId) renderChat();
    });
    api.onClose(handleClose);
    if (api.onApproval) api.onApproval(onApprovalRequest);
    if (api.onPrompt) api.onPrompt(onPromptRequest);
    if (api.onPromptClear) api.onPromptClear(onPromptClear);
    // 迷你聊天窗发出的消息：主窗口只是补数据模型（用户消息是渲染层自己 push 的，
    // 小窗那条绕过了它）。不补的话，回主窗口看到的会是「只有回答、没有提问」。
    if (api.onOrbUserMessage) api.onOrbUserMessage(({ tabId, text }) => {
      if (!tabId || !text) return;
      const tab = state.tabs.find((t) => t.id === tabId);
      if (!tab) return;
      tab.items.push({ kind: 'user', text: String(text), ts: Date.now(), fromOrb: true });
      tab.running = true;
      tab.showTyping = true;
      tab.startedAt = Date.now();
      tab.deltas = 0;
      tab.segDeltas = 0;
      tab.usageBase = (tab.usage && tab.usage.total) || 0;
      tab.activity = '思考中…';
      if (tab.title === '新会话') tab.title = String(text).slice(0, 24);
      if (tab.id === state.activeTabId) { renderChat(); syncActivityBar(); syncComposerState(); }
      renderTabs();
      if (typeof renderSessions === 'function') renderSessions();
    });
    // 小窗里点了「允许 / 拒绝」：主窗口那张卡立刻收口，
    // 否则它 24s 的自动拒绝定时器还会对同一个 requestId 再表一次态。
    // 球下拉选了某个 profile 里的会话：主进程已经先展开主窗，这里只负责
    // 「切 profile（复用既有后端重启链路）」或「直接打开当前 profile 的会话」。
    if (api.onOrbOpenSession) api.onOrbOpenSession(async (p) => {
      if (!p || !p.profile) return;
      if (p.needsSwitch) {
        // doSwitchProfile 内部会 location.reload()；把待打开会话记到
        // sessionStorage，重载后由 init() 末尾消费（只在本窗口生命周期有效）。
        try {
          sessionStorage.setItem('orb:open-session', JSON.stringify({
            profile: p.profile, sessionId: p.sessionId || '', at: Date.now(),
          }));
        } catch {}
        const ok = await doSwitchProfile(p.profile);
        if (!ok) {
          try { sessionStorage.removeItem('orb:open-session'); } catch {}
        }
        return;
      }
      if (p.sessionId) openSession(p.sessionId);
    });
    if (api.onOrbApprovalResolved) api.onOrbApprovalResolved(({ requestId, choice }) => {
      if (!requestId) return;
      for (const tab of state.tabs) {
        const it = tab.items.find((i) => i.kind === 'approval' && i.requestId === requestId);
        if (it && !it.choice) {
          it.choice = choice === 'deny' ? 'deny' : 'approve';
          if (tab.id === state.activeTabId) renderChat();
        }
      }
    });
    if (api.onMenuAction) api.onMenuAction((act) => {
      if (act === 'settings') toggleSettings(true);
      else if (act === 'new-session') newSessionAction();
      else if (act === 'kanban' && typeof showKanban === 'function') showKanban(true);
      else if (act && typeof act === 'object' && act.type === 'set-model') {
        state.config.model = String(act.model || '');
        if (act.provider !== undefined) state.config.modelProvider = String(act.provider || '');
        dismissModelDrift();
        updateStatus();
      }
    });
    if (api.onFocusTab) api.onFocusTab((tabId) => {
      if (tabId && state.tabs.some((t) => t.id === tabId)) {
        closeSubpages();
        state.view = 'chat';
        setActiveTab(tabId);
        scrollBottom(true);
      }
    });
    // 菜单「消息平台」是整页入口，不再被 serve 状态文字覆盖
  }
  syncComposerState();
  syncComposerProject(); // 首屏把项目下拉的候选与当前页签状态落地
  initConnStatus();      // 后端连接状态点：先拉一次快照，之后靠主进程推送
  // CLI 命令目录不在这里预热：空闲启动会为此唤醒 serve。第一次敲 / 时才拉（slashSync）。
  initFocusRefresh();    // 切回窗口时补齐终端 / 其他窗口产生的变化
  // 非阻断：启动即核对桌面端模型与 CLI 默认是否漂移；切 profile 会 reload 重跑
  syncModelDrift(true);
  // 球下拉里选了别的 profile 的会话：doSwitchProfile 重载后在这里补上打开动作。
  // 带 30s 时效，避免切换失败时残留到下次启动莫名其妙打开旧会话。
  try {
    const raw = sessionStorage.getItem('orb:open-session');
    if (raw) {
      sessionStorage.removeItem('orb:open-session');
      const p = JSON.parse(raw);
      const curPf = (typeof pfSnapshot !== 'undefined' && pfSnapshot && pfSnapshot.current)
        || ($('#pf-name') && $('#pf-name').textContent.trim())
        || '';
      const pfOk = !p.profile || !curPf || p.profile === curPf;
      if (p && p.sessionId && pfOk && Number.isFinite(p.at) && Date.now() - p.at < 30000) {
        openSession(p.sessionId);
      }
    }
  } catch {}
}
