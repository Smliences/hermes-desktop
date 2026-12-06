'use strict';
/* ---- 任务详情抽屉 ---- */
/* ============================================================================
 * kanban-drawer.js — 居中 Linear 风格双栏任务详情模态框：
 *   StatusMenu、Diagnostics Callouts、运行秒表、AI 辅助动作、四合一 FeedTabs
 *   （评论+Note&requeue / 动态 / 运行记录 / Worker 日志）、右侧属性检查器
 * 依赖：core / kanban-core / kanban-board
 * ============================================================================ */

/* ---- 状态翻译与视觉映射（对应官方 src/plugins/kanban/ui.tsx） ---- */
const KB_STATUS_TONE = Object.freeze({
  triage: 'muted',
  todo: 'neutral',
  scheduled: 'blue',
  ready: 'accent',
  running: 'blue',
  blocked: 'red',
  review: 'amber',
  done: 'green',
  archived: 'muted',
});
const KB_EVENT_LABELS = Object.freeze({
  created: '创建任务',
  status: '变更状态',
  status_changed: '变更状态',
  assigned: '改派受让人',
  reassigned: '改派受让人',
  run_started: '开始运行',
  step: '推进步骤',
  progress: '更新进度',
  blocked: '标记受阻',
  unblocked: '解除受阻',
  completed: '执行完成',
  failed: '执行失败',
  reclaimed: '回收认领',
  comment: '发表评论',
  commented: '发表评论',
  decomposed: 'AI 拆解',
  specified: 'AI 补规格',
  archived: '已归档',
});
const KB_ADMIN_SUMMARY_RE = /^(?:(?:status|state)\s*[:=-]\s*\S+|moved\s+(?:to|from)\s+\S+|unblocked|reclaimed|archived|completed)$/i;

/** 过滤系统自动写入的纯状态摘要，避免重复占用正文版面。 */
function kbIsAdminSummary(text, task) {
  const s = String(text || '').trim();
  if (!s) return true;
  if (KB_ADMIN_SUMMARY_RE.test(s)) return true;
  if (task && (s === task.status || s === task.assignee)) return true;
  return false;
}

/** 受让人头像圆标（单字符首字母）。 */
function kbAvatarHtml(name) {
  const n = String(name || '').trim();
  if (!n) return '<span class="kbd-avatar is-empty" aria-hidden="true">?</span>';
  return `<span class="kbd-avatar" aria-hidden="true">${esc(n.slice(0, 1).toUpperCase())}</span>`;
}

/** Linear 风格信号条优先级图标（P0-P4）。 */
function kbPriGlyphHtml(priority) {
  const m = kbPriMeta(priority);
  const bars = m.tag === 'P0' ? 4 : (m.tag === 'P1' ? 3 : (m.tag === 'P2' ? 2 : (m.tag === 'P3' ? 1 : 0)));
  const rects = [0, 1, 2, 3].map((i) => {
    const h = 3 + i * 2.4;
    const y = 12 - h;
    const on = i < bars ? 'on' : 'off';
    return `<rect x="${2 + i * 3}" y="${y.toFixed(1)}" width="2" height="${h.toFixed(1)}" rx="0.6" class="kbd-pri-b ${on}"/>`;
  }).join('');
  return `<svg class="kbd-pri-svg tone-${esc(m.cls)}" width="14" height="14" viewBox="0 0 16 14" aria-hidden="true">${rects}</svg>`;
}

/** 用聊天同款 Markdown 渲染器把正文 / 结果 / 评论渲染成干净富文本。 */
function kbRenderMd(text) {
  const s = String(text || '');
  if (!s.trim()) return '';
  if (typeof renderMarkdown === 'function') {
    try { return `<div class="kbd-md">${renderMarkdown(s)}</div>`; } catch {}
  }
  return `<pre class="kbd-md-pre">${esc(s)}</pre>`;
}

/** 把同列前后可切的任务算出来，支撑详情 ‹ / › 与 ↑ / ↓。 */
function kbDrawerNeighbors(id) {
  const groups = kbGroups();
  for (const g of groups) {
    const idx = g.tasks.findIndex((t) => t.id === id);
    if (idx < 0) continue;
    return {
      group: g,
      index: idx,
      total: g.tasks.length,
      prevId: idx > 0 ? g.tasks[idx - 1].id : '',
      nextId: idx + 1 < g.tasks.length ? g.tasks[idx + 1].id : '',
    };
  }
  return null;
}

function kbSyncDrawerNav() {
  const nav = $('#kbd-nav');
  if (!nav) return;
  const info = KB.detailId ? kbDrawerNeighbors(KB.detailId) : null;
  if (!info || info.total <= 1) { nav.hidden = true; return; }
  nav.hidden = false;
  $('#kbd-nav-pos').textContent = `${info.index + 1} / ${info.total}`;
  $('#kbd-prev').disabled = !info.prevId;
  $('#kbd-next').disabled = !info.nextId;
}

function kbDrawerStep(dir) {
  const info = KB.detailId ? kbDrawerNeighbors(KB.detailId) : null;
  if (!info) return;
  const target = dir < 0 ? info.prevId : info.nextId;
  if (target) {
    KB.focusId = target;
    openKanbanTask(target);
  }
}

function kbdMoreToggle(open) {
  const btn = $('#kbd-more'), menu = $('#kbd-menu');
  if (!btn || !menu) return;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function kbdStatusMenuToggle(open) {
  const wrap = $('#kbd-head-status');
  if (!wrap) return;
  const pop = wrap.querySelector('#kbd-actions-move');
  const btn = wrap.querySelector('[data-kb-status-toggle]');
  if (!pop || !btn) return;
  if (open) {
    kbdMoreToggle(false);
    const activeSelect = document.querySelector('#ui-select-pop:not([hidden])');
    if (activeSelect) activeSelect.hidden = true;
  }
  pop.hidden = !open;
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

let kbDrawerOpener = null;
function syncKanbanOverlayInert() {
  const wrap = document.querySelector('#kanban-page .kb-wrap');
  if (!wrap) return;
  const dr = $('#kb-drawer'), dp = $('#kb-dispatch-panel');
  wrap.inert = !!((dr && !dr.hidden) || (dp && !dp.hidden));
}

function closeKanbanDrawer() {
  kbStopLogTail();
  kbdMoreToggle(false);
  kbdStatusMenuToggle(false);
  KB.detailEpoch += 1;
  KB.detailId = ''; KB.detail = null;
  KB.feedTab = 'comments';
  $('#kb-drawer').hidden = true;
  $('#kb-drawer-mask').hidden = true;
  const hs = $('#kbd-head-status');
  if (hs) hs.innerHTML = '<span class="kb-drawer-kicker">任务详情</span>';
  if ($('#kbd-nav')) $('#kbd-nav').hidden = true;
  if ($('#kbd-more-wrap')) $('#kbd-more-wrap').hidden = true;
  document.querySelectorAll('.kb-card.sel, .rkb-card.sel').forEach((n) => n.classList.remove('sel'));
  syncKanbanOverlayInert();
  const back = kbDrawerOpener;
  kbDrawerOpener = null;
  if (back && document.contains(back) && !back.closest('[inert]')) {
    try { back.focus({ preventScroll: true }); } catch {}
  }
}

async function openKanbanTask(id, silent) {
  if (!id) return;
  const dr = $('#kb-drawer'), mask = $('#kb-drawer-mask'), body = $('#kb-drawer-body');
  if (dr && dr.hidden) {
    const ae = document.activeElement;
    if (ae && ae !== document.body && !dr.contains(ae)) kbDrawerOpener = ae;
  }
  const prevInput = $('#kbd-comment-input');
  if (prevInput && KB.detailId && prevInput.value) kbDrafts[String(KB.detailId)] = prevInput.value;
  const sameCard = KB.detailId === id;
  if (!sameCard) kbStopLogTail();
  const my = ++KB.detailEpoch;
  KB.detailId = id;
  if (!sameCard) KB.feedTab = 'comments';
  if ($('#kbd-more-wrap')) $('#kbd-more-wrap').hidden = true;
  kbSyncDrawerNav();
  document.querySelectorAll('.kb-card, .rkb-card').forEach((n) => n.classList.toggle('sel', n.getAttribute('data-kb-task') === id));
  dr.hidden = false; mask.hidden = false;
  syncKanbanOverlayInert();
  if (!silent) {
    const closeBtn = $('#kb-drawer-close');
    if (closeBtn) { try { closeBtn.focus({ preventScroll: true }); } catch {} }
    if ($('#kbd-head-status')) $('#kbd-head-status').innerHTML = '<span class="kb-drawer-kicker">加载任务中…</span>';
    body.innerHTML = '<div class="kb-detail-loading"><span class="kb-spin" aria-hidden="true"></span><span>正在加载任务详情…</span></div>';
  }
  const a = kbApi();
  if (!a || !a.kanbanTask) {
    body.innerHTML = '<div class="kb-dp-warn">此页需要 Hermes 桌面端才能查看任务详情。</div>';
    return;
  }
  try {
    const r = await a.kanbanTask(id, kbParams());
    if (my !== KB.detailEpoch || KB.detailId !== id) return;
    if (!r || !r.ok) {
      body.innerHTML = `<div class="kb-dp-warn">${esc((r && r.error) || '读取失败')}</div>`;
      return;
    }
    KB.detail = r;
    // 静默轮询刷新时若用户正在编辑标题/模型或有确认卡展开，跳过破坏性重绘以免丢失编辑内容
    const editOpen = !!(body && (body.querySelector('#kbd-edit-form:not([hidden])') || body.querySelector('[data-kb-model-form]') || body.querySelector('.op-confirm')));
    if (silent && editOpen) return;
    renderKanbanDetail(r);
  } catch (e) {
    if (my !== KB.detailEpoch || KB.detailId !== id) return;
    body.innerHTML = `<div class="kb-dp-warn">${esc((e && e.message) || '读取失败')}</div>`;
  }
}

function kbdRow(label, value, time) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return `<div class="kbd-item"><span class="kbd-k">${esc(label)}</span>`
    + `<span class="kbd-v">${esc(text || '—')}</span>`
    + `${time ? `<span class="kbd-t">${esc(time)}</span>` : ''}</div>`;
}

/**
 * 运行进度面板：只在 status === 'running' 且有运行信息时呈现。
 * 纯视图 —— 只消费 task + runs + KB.board，绝不发任何网络请求或写库。
 */
function kbRunPanel(t, d) {
  if (String((t && t.status) || '') !== 'running') return '';
  const runs = Array.isArray(d && d.runs) ? d.runs : [];
  const cur = runs.filter((r) => String((r && r.status) || '') === 'running').pop() || runs[runs.length - 1] || null;
  const profile = cur ? String(cur.profile || t.assignee || '') : String(t.assignee || '');
  const step = String((cur && cur.step_key) || '');
  const runId = cur && cur.id ? String(cur.id) : '';
  const p = t.progress && typeof t.progress === 'object' ? t.progress : null;
  const doneN = p && Number.isFinite(p.done) ? p.done : 0;
  const totN = p && Number.isFinite(p.total) ? p.total : 0;
  const start = kbRunStart(t) || (cur && Number(cur.started_at)) || 0;
  const limit = kbRunLimit(t) || (cur && Number(cur.max_runtime_seconds)) || 0;
  const nowSec = Math.floor(Date.now() / 1000);
  const elapsed = start ? kbRunElapsed(start, nowSec) : 0;
  const pct = limit > 0 ? kbRunPct(elapsed, limit) : 0;
  const hot = limit > 0 && (elapsed / limit >= 0.85) ? ' is-hot' : '';
  const clock = start ? kbRunClockText(elapsed, limit) : (limit > 0 ? `上限 ${kbDur(limit)}` : '进行中');
  const sibs = kbRunSiblings(t);
  const evs = Array.isArray(d && d.events) ? d.events : [];
  const lastStepEv = evs.filter((e) => e && (e.kind === 'step' || e.kind === 'progress')).pop();
  const fmtPay = (v) => (v == null ? '' : (typeof v === 'string' ? v : JSON.stringify(v)));
  const nowText = fmtPay(t.latest_summary || (lastStepEv && lastStepEv.payload) || '');

  const facts = [
    profile ? `<span>执行者：<b>${esc(profile)}</b></span>` : '<span>调度中</span>',
    step ? `<span>步骤 <code>${esc(step)}</code></span>` : '',
    totN > 0 ? `<span>子任务进度 <b>${doneN}/${totN}</b></span>` : '',
  ].filter(Boolean).join('');

  const bar = limit > 0
    ? `<div class="kbd-prog-bar kb-run-bar"><i data-kb-run-bar style="width:${pct.toFixed(1)}%"></i></div>` : '';

  const sibHtml = sibs.length
    ? `<div class="kbd-prog-sibs"><span>${esc(profile)} 同时还在跑：</span>${sibs.map((s) => `<button type="button" class="kbd-sib" data-kb-task="${esc(s.id)}">${esc(s.title || s.id)} <i>${esc(kbAgo(kbRunStart(s) || s.started_at || s.start))}</i></button>`).join('')}</div>`
    : '';

  return `<div class="kbd-prog${hot}" data-kb-run="${start}" data-kb-run-max="${limit}">
    <div class="kbd-prog-head">
      <span class="kbd-prog-pulse" aria-hidden="true"></span>
      <span class="kbd-prog-who">${profile ? `<b>${esc(profile)}</b> 正在后台执行` : '正在后台执行'}</span>
      ${runId ? `<span class="kbd-prog-run">运行 #${esc(runId)}</span>` : ''}
      <span class="kbd-prog-clock"><span class="kb-run-txt" data-kb-run-text>${esc(clock)}</span></span>
    </div>
    ${bar}
    <div class="kbd-prog-facts">${facts}</div>
    ${nowText ? `<div class="kbd-prog-now"><b>最近活动</b>${esc(nowText)}</div>` : ''}
    ${sibHtml}
  </div>`;
}

const kbDrafts = {};
const kbModelEditOpen = new Set();

function kbSyncHeaderBar(t) {
  const hs = $('#kbd-head-status');
  const prevPop = hs ? hs.querySelector('#kbd-actions-move') : null;
  const wasOpen = !!(prevPop && !prevPop.hidden && KB.detailId === t.id);
  const curSt = String(t.status || '');
  const tone = KB_STATUS_TONE[curSt] || 'neutral';
  const curGroup = KB_GROUPS.find((g) => g.statuses.includes(curSt));
  const moveTargets = curGroup
    ? KB_GROUPS.filter((g) => g.key !== curGroup.key).map((g) => ({
        key: g.key,
        label: g.label || g.title || g.name,
        verb: KB_GROUP_STATUS[g.key],
      })).filter((x) => !!x.verb)
    : [];
  const moveItems = moveTargets.map(({ label, verb }) => {
    const vTone = KB_STATUS_TONE[verb] || 'neutral';
    return `<button type="button" class="kbd-st-opt" role="menuitem" data-kb-move="${esc(verb)}">`
      + `<span class="kbd-st-dot tone-${esc(vTone)}" aria-hidden="true"></span>`
      + `<span class="kbd-st-lbl">${esc(label)}</span>`
      + `<span class="kbd-st-verb">${esc(verb)}</span></button>`;
  }).join('');

  if (hs) {
    const canMove = moveTargets.length > 0 && curSt !== 'archived';
    const menuHtml = canMove
      ? `<div class="kbd-st-pop" id="kbd-actions-move" role="menu" aria-label="切换任务状态" hidden>${moveItems}</div>`
      : `<div class="kbd-st-pop" id="kbd-actions-move" role="menu" hidden></div>`;
    hs.innerHTML = `<div class="kbd-st-wrap">
      <button type="button" class="kbd-st-btn tone-${esc(tone)}" data-kb-status-toggle="1" aria-haspopup="menu" aria-expanded="false" ${canMove ? '' : 'disabled title="已归档任务不可再改状态"'}>
        <span class="kbd-st-dot tone-${esc(tone)}" aria-hidden="true"></span>
        <span>${esc(KB_STATUS_LABEL[t.status] || t.status)}</span>
        ${canMove ? '<span class="kbd-st-caret" aria-hidden="true">⌄</span>' : ''}
      </button>
      ${menuHtml}
    </div>
    <button type="button" class="kbd-id-chip" data-kb-copy="${esc(t.id)}" title="点击复制任务 ID：${esc(t.id)}">${esc(t.id)}</button>`;
    if (wasOpen && canMove) kbdStatusMenuToggle(true);
  }

  const wrap = $('#kbd-more-wrap');
  if (wrap) wrap.hidden = !t.id;
  const mSess = $('#kbd-menu-session');
  if (mSess) { mSess.hidden = !t.session_id; mSess.dataset.sessionId = t.session_id || ''; }
  const mReclaim = $('#kbd-menu-reclaim');
  if (mReclaim) mReclaim.hidden = curSt !== 'running';
  const mArch = $('#kbd-menu-archive');
  if (mArch) mArch.hidden = curSt === 'archived';
}

function kbRenderDiagnostics(t) {
  const out = [];
  const curSt = String(t.status || '');
  if (curSt === 'ready' && !t.assignee) {
    out.push(`<div class="kbd-callout tone-warn">
      <span class="kbd-co-dot" aria-hidden="true"></span>
      <div class="kbd-co-body">
        <div class="kbd-co-title">待派发但尚未指派受让人</div>
        <div class="kbd-co-text">任务处于「待派发」，但还没有执行者（profile）。请先在右侧选择一个受让人，调度器才能认领并拉起 worker。</div>
      </div>
      <div class="kbd-co-act"><button type="button" class="kb-btn kbd-mini-btn" data-kb-focus-assignee="1">去指派</button></div>
    </div>`);
  }
  const diags = Array.isArray(t.diagnostics) ? t.diagnostics : [];
  for (const diag of diags) {
    if (!diag || typeof diag !== 'object') continue;
    const sev = String(diag.severity || diag.level || 'info');
    const tone = sev === 'error' || sev === 'danger' ? 'red' : (sev === 'warning' || sev === 'warn' ? 'warn' : 'blue');
    const act = String(diag.action || '');
    let actBtn = '';
    if (act === 'reclaim') {
      actBtn = `<button type="button" class="kb-btn kbd-mini-btn danger" data-kb-reclaim="${esc(t.id)}">回收认领</button>`;
    } else if (act === 'unblock') {
      actBtn = `<button type="button" class="kb-btn kbd-mini-btn" data-kb-move="ready">解除受阻 → 待派发</button>`;
    }
    const hint = diag.cli_hint
      ? `<div class="kbd-co-cli"><code>${esc(diag.cli_hint)}</code><button type="button" class="kbd-copy-inline" data-kb-copy="${esc(diag.cli_hint)}" title="复制命令">复制</button></div>`
      : '';
    out.push(`<div class="kbd-callout tone-${tone}">
      <span class="kbd-co-dot" aria-hidden="true"></span>
      <div class="kbd-co-body">
        <div class="kbd-co-title">${esc(diag.title || diag.kind || '诊断提示')}</div>
        ${diag.detail || diag.message ? `<div class="kbd-co-text">${esc(diag.detail || diag.message)}</div>` : ''}
        ${hint}
      </div>
      ${actBtn ? `<div class="kbd-co-act">${actBtn}</div>` : ''}
    </div>`);
  }
  return out.join('');
}

function kbRenderFeedTabs(t, d) {
  const comments = Array.isArray(d.comments) ? d.comments : [];
  const events = Array.isArray(d.events) ? d.events : [];
  const runs = Array.isArray(d.runs) ? d.runs : [];
  const tab = KB.feedTab || 'comments';
  const curSt = String(t.status || '');
  const isRunning = curSt === 'running';

  const tabBar = `<div class="kbd-tabs" role="tablist" aria-label="任务记录">
    <button type="button" class="kbd-tab${tab === 'comments' ? ' is-on' : ''}" role="tab" aria-selected="${tab === 'comments'}" data-kb-feed-tab="comments">评论 <span class="kbd-tab-n">${comments.length}</span></button>
    <button type="button" class="kbd-tab${tab === 'activity' ? ' is-on' : ''}" role="tab" aria-selected="${tab === 'activity'}" data-kb-feed-tab="activity">动态 <span class="kbd-tab-n">${events.length}</span></button>
    <button type="button" class="kbd-tab${tab === 'runs' ? ' is-on' : ''}" role="tab" aria-selected="${tab === 'runs'}" data-kb-feed-tab="runs">运行记录 <span class="kbd-tab-n">${runs.length}</span></button>
    <button type="button" class="kbd-tab${tab === 'log' ? ' is-on' : ''}" role="tab" aria-selected="${tab === 'log'}" data-kb-feed-tab="log">Worker 日志</button>
  </div>`;

  let panel = '';
  if (tab === 'comments') {
    const listHtml = comments.length
      ? comments.map((c) => {
          const author = String(c.author || 'agent');
          const roleLabel = author === 'user' || author === 'dashboard' ? '用户' : author;
          return `<div class="kbd-cmt kbd-row">
            <div class="kbd-cmt-head">
              ${kbAvatarHtml(author)}
              <b class="kbd-cmt-author">${esc(roleLabel)}</b>
              <span class="kbd-cmt-time" title="${esc(kbFullTime(c.created_at))}">${esc(kbTime(c.created_at))}</span>
            </div>
            <div class="kbd-cmt-body">${kbRenderMd(c.body || '')}</div>
          </div>`;
        }).join('')
      : '<div class="kbd-empty-inline">暂无评论，发一条附注给后续或运行中的 Agent。</div>';
    const requeueBtn = isRunning
      ? `<button type="button" class="kb-btn kbd-mini-btn" data-kb-requeue="${esc(t.id)}" title="附加评论并回收认领，让下一轮立即读取该提示">附注并重跑</button>`
      : '';
    panel = `<div class="kbd-cmt-list kbd-list">${listHtml}</div>
      <div class="kbd-comment-box" id="kbd-comment-box">
        <textarea id="kbd-comment-input" maxlength="4000" rows="2" placeholder="${isRunning ? '输入补充指令（Enter 发送，Shift+Enter 换行）…' : '给任务留一条附注或上下文（Enter 发送，Shift+Enter 换行）…'}"></textarea>
        <div class="kbd-comment-bar">
          <span class="kbd-act-note" id="kbd-comment-note"></span>
          <div class="kbd-comment-btns">
            ${requeueBtn}
            <button type="button" class="kb-btn primary" data-kb-comment="${esc(t.id)}">发送评论</button>
          </div>
        </div>
      </div>`;
  } else if (tab === 'activity') {
    panel = events.length
      ? `<div class="kbd-ev-list">${events.slice().reverse().map((e) => {
          const kind = String(e.kind || 'event');
          const label = KB_EVENT_LABELS[kind] || kind;
          const payText = e.payload == null ? '—' : (typeof e.payload === 'string' ? (e.payload || '—') : JSON.stringify(e.payload));
          return `<div class="kbd-ev-row">
            <span class="kbd-ev-dot" aria-hidden="true"></span>
            <span class="kbd-ev-kind">${esc(label)}</span>
            <span class="kbd-ev-pay">${esc(payText)}</span>
            <span class="kbd-ev-time" title="${esc(kbFullTime(e.created_at))}">${esc(kbTime(e.created_at))}</span>
          </div>`;
        }).join('')}</div>`
      : '<div class="kbd-empty-inline">暂无动态事件。</div>';
  } else if (tab === 'runs') {
    panel = runs.length
      ? `<div class="kbd-runs-list">${runs.slice().reverse().map((u) => {
          const rSt = String(u.status || 'done');
          const dur = u.started_at && u.ended_at ? kbDur(Math.max(0, Number(u.ended_at) - Number(u.started_at))) : '';
          const meta = [u.outcome || '', dur, u.started_at ? kbTime(u.started_at) : ''].filter(Boolean).join(' · ');
          const extra = u.error || u.summary || '';
          return `<div class="kbd-run-card">
            <div class="kbd-run-head">
              ${kbAvatarHtml(u.profile || t.assignee)}
              <span class="kbd-run-id">#${esc(u.id)}</span>
              <span class="kbd-run-st status-${esc(rSt)}">${esc(rSt)}</span>
              ${u.step_key ? `<code class="kbd-run-step">${esc(u.step_key)}</code>` : ''}
              <span class="kbd-run-meta">${esc(meta)}</span>
              <button type="button" class="kbd-row-btn" data-kb-run-id="${esc(u.id)}">详情</button>
            </div>
            ${extra ? `<div class="kbd-run-note${u.error ? ' is-err' : ''}">${esc(clip(extra, 240))}</div>` : ''}
            <div class="kbd-run-detail" id="kbd-run-${esc(u.id)}" hidden></div>
          </div>`;
        }).join('')}</div>`
      : '<div class="kbd-empty-inline">还没有运行记录。</div>';
  } else {
    panel = `<div class="kbd-log-panel">
      <div class="kbd-log-bar">
        <span class="kbd-log-meta" id="kbd-log-meta">点击刷新或等待自动同步…</span>
        <button type="button" class="kb-btn kbd-mini-btn" data-kb-log="${esc(t.id)}">${KB.detail && KB.detail.task && KB.detail.task.status === 'running' ? '立即刷新' : '读取日志'}</button>
      </div>
      <pre class="kbd-log-body" id="kbd-log-body"></pre>
    </div>`;
  }

  return `<div class="kbd-feed">${tabBar}<div class="kbd-feed-panel">${panel}</div></div>`;
}

function kbRenderSidebar(t, d) {
  const curSt = String(t.status || '');
  const links = Array.isArray(d.linkTasks) ? d.linkTasks : [];
  const attachments = Array.isArray(d.attachments) ? d.attachments : [];
  const profs = KB.overview && Array.isArray(KB.overview.profiles) ? KB.overview.profiles : [];
  const assigns = KB.overview && Array.isArray(KB.overview.assignees) ? KB.overview.assignees : [];
  const curAssign = String(t.assignee || '');
  const candSet = [...new Set([...profs, ...assigns, ...(curAssign ? [curAssign] : [])])];
  const canReassign = !['running', 'done', 'archived'].includes(curSt);
  const assigneeOpts = ['<option value="">未指派</option>']
    .concat(candSet.map((p) => {
      const tag = kbIsProfile(p) ? '' : '（非磁盘）';
      return `<option value="${esc(p)}">${esc(p)}${tag}</option>`;
    })).join('');
  const reassignNote = !canReassign
    ? (curSt === 'running' ? '运行中不可改派，需先回收认领' : '终态任务不再改派')
    : (curAssign && !kbIsProfile(curAssign) ? '⚠️ 非磁盘真实 profile，调度器会跳过' : '');

  const curPri = Number(t.priority) || 0;
  const curPriVal = curPri >= 10 ? '10' : (curPri >= 3 ? '3' : String(curPri));
  const priOpts = KB_PRI_OPTIONS.map(([val, lbl]) =>
    `<option value="${esc(val)}">${esc(lbl)}</option>`).join('');

  const projList = kbProjectOptions();
  const projObj = t.project_id ? projList.find((p) => p.value === t.project_id || p.id === t.project_id || p.slug === t.project_id) : null;
  const projName = projObj ? (projObj.label || projObj.name || projObj.slug || projObj.value || projObj.id) : (t.project_id || '');

  const estView = (KB.estimate && KB.estimate[t.id]) || null;
  const modelEditing = kbModelEditOpen.has(t.id);
  const modelParts = [t.provider_override, t.model_override].filter(Boolean);
  const modelSummary = modelParts.length ? modelParts.join(' · ') : '跟随默认';

  const hasBlockDiag = !!(t.block_kind || t.block_recurrences || t.consecutive_failures || t.last_failure_error);

  const linkChips = links.map((x) => {
    const stTone = KB_STATUS_TONE[String(x.status || '')] || 'neutral';
    return `<button type="button" class="kbd-link-chip" data-kb-task="${esc(x.id)}" title="${esc(x.id)} · ${esc(KB_STATUS_LABEL[x.status] || x.status || '')}">
      <span class="kbd-st-dot tone-${esc(stTone)}" aria-hidden="true"></span>
      <span class="kbd-link-title">${esc(x.title || x.id)}</span>
    </button>`;
  }).join('');

  const attHtml = attachments.map((x) => {
    const bytes = Number(x.size) || 0;
    const sz = bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : (bytes >= 1024 ? Math.round(bytes / 1024) + ' KB' : bytes + ' B');
    return `<div class="kbd-att-row"><span class="kbd-att-name" title="${esc(x.filename)}">${esc(x.filename || '附件')}</span><span class="kbd-att-sz">${esc(sz)}</span></div>`;
  }).join('');

  return `<aside class="kbd-sidebar" aria-label="任务属性">
    <div class="kbd-side-sec">
      <div class="kbd-prop kbd-reassign">
        <div class="kbd-prop-inline">
          <span class="kbd-prop-lbl">受让人</span>
          <div class="kbd-prop-ctrl kbd-assign-row">
            ${kbAvatarHtml(curAssign)}
            <hm-select class="ui-select kbd-sel kbd-sel-ghost" id="kbd-assignee" value="${esc(curAssign)}" aria-label="受让人"${canReassign ? '' : ' disabled'}>${assigneeOpts}</hm-select>
            ${canReassign ? `<button type="button" class="kb-btn kbd-mini-btn kbd-apply-btn" data-kb-reassign="${esc(t.id)}" title="保存受让人变更">保存</button>` : ''}
          </div>
        </div>
        ${reassignNote ? `<div class="kbd-prop-hint${curAssign && !kbIsProfile(curAssign) ? ' is-warn' : ''}" id="kbd-reassign-note">${esc(reassignNote)}</div>` : '<div class="kbd-prop-hint" id="kbd-reassign-note" hidden></div>'}
      </div>

      <div class="kbd-prop">
        <div class="kbd-prop-inline">
          <span class="kbd-prop-lbl">优先级</span>
          <div class="kbd-prop-ctrl kbd-pri-row">
            ${kbPriGlyphHtml(t.priority)}
            <hm-select class="ui-select kbd-sel kbd-sel-ghost" data-kb-quick-pri="${esc(t.id)}" value="${esc(curPriVal)}" aria-label="优先级">${priOpts}</hm-select>
          </div>
        </div>
      </div>

      <div class="kbd-prop">
        <div class="kbd-prop-inline">
          <span class="kbd-prop-lbl">模型</span>
          <div class="kbd-prop-ctrl kbd-model-inline">
            <span class="kbd-prop-text${modelParts.length ? ' mono' : ' is-muted'}" title="${esc(modelSummary)}">${esc(modelSummary)}</span>
            <button type="button" class="kbd-inline-edit" data-kb-model-toggle="${esc(t.id)}">${modelEditing ? '收起' : '修改'}</button>
          </div>
        </div>
        ${modelEditing
          ? `<div class="kbd-model-form" data-kb-model-form>
              <input class="kb-field" data-kb-model-input="model_override" value="${esc(t.model_override || '')}" placeholder="model_override（留空用默认）" maxlength="120" />
              <input class="kb-field" data-kb-model-input="provider_override" value="${esc(t.provider_override || '')}" placeholder="provider_override（可选）" maxlength="80" />
              <div class="kbd-model-btns">
                <button type="button" class="kb-btn primary kbd-mini-btn" data-kb-model-save="${esc(t.id)}">保存</button>
                <button type="button" class="kb-btn kbd-mini-btn" data-kb-model-toggle="${esc(t.id)}">取消</button>
              </div>
            </div>`
          : ''}
      </div>
    </div>

    ${hasBlockDiag ? `<div class="kbd-side-sec">
      <div class="kbd-prop-alert">
        <div class="kbd-prop-k">阻塞与失败</div>
        <div class="kbd-prop-v">
          ${t.block_kind ? `<div class="kbd-kv"><span>阻塞类型</span><code>${esc(t.block_kind)}</code></div>` : ''}
          ${t.block_recurrences ? `<div class="kbd-kv"><span>重复次数</span><b>${esc(t.block_recurrences)}</b></div>` : ''}
          ${t.consecutive_failures ? `<div class="kbd-kv"><span>连续失败</span><b>${esc(t.consecutive_failures)} 次</b></div>` : ''}
          ${t.last_failure_error ? `<pre class="kbd-err-snip">${esc(clip(t.last_failure_error, 260))}</pre>` : ''}
        </div>
      </div>
    </div>` : ''}

    ${(t.workspace_kind || t.branch_name || projName || t.session_id) ? `<div class="kbd-side-sec kbd-kv-stack">
      ${projName ? `<div class="kbd-prop-inline"><span class="kbd-prop-lbl">项目</span><span class="kbd-pill">${esc(projName)}</span></div>` : ''}
      ${t.workspace_kind ? `<div class="kbd-prop-inline"><span class="kbd-prop-lbl">工作区</span><code class="kbd-pill mono">${esc(t.workspace_kind)}</code></div>` : ''}
      ${t.branch_name ? `<div class="kbd-prop-inline"><span class="kbd-prop-lbl">分支</span><div class="kbd-branch-wrap"><code class="kbd-branch" title="${esc(t.branch_name)}">${esc(t.branch_name)}</code><button type="button" class="kbd-copy-inline" data-kb-copy="${esc(t.branch_name)}">复制</button></div></div>` : ''}
      ${t.session_id ? `<div class="kbd-prop-inline"><span class="kbd-prop-lbl">关联会话</span><button type="button" class="kb-btn kbd-mini-btn kbd-sess-btn" data-kb-session="${esc(t.session_id)}">打开会话 ↗</button></div>` : ''}
    </div>` : ''}

    <div class="kbd-side-sec" id="kbd-actions-estimate">
      <div class="kbd-prop-inline">
        <span class="kbd-prop-lbl">工作量</span>
        <div class="kbd-est-row">
          <button type="button" class="kb-btn kbd-mini-btn" data-kb-estimate="${esc(t.id)}"${KB.estimateBusy ? ' disabled' : ''}>${KB.estimateBusy ? '估算中…' : '估算'}</button>
        </div>
      </div>
      <div class="kbd-est-val${estView ? '' : ' is-muted'}" id="kbd-estimate-note">${estView ? esc(kbEstimateLine(estView)) : (KB.estimateBusy ? '正在调用辅助模型估算…' : '尚未估算')}</div>
    </div>

    ${links.length ? `<div class="kbd-side-sec">
      <div class="kbd-prop-k">前后置关联 · ${links.length}</div>
      <div class="kbd-link-list">${linkChips}</div>
    </div>` : ''}

    ${attachments.length ? `<div class="kbd-side-sec">
      <div class="kbd-prop-k">附件 · ${attachments.length}</div>
      <div class="kbd-att-list">${attHtml}</div>
    </div>` : ''}

    <div class="kbd-side-sec kbd-side-meta">
      <div class="kbd-prop-inline"><span class="kbd-prop-lbl">创建</span><span class="kbd-meta-val">${esc(kbTime(t.created_at) || '—')}</span></div>
      ${t.started_at ? `<div class="kbd-prop-inline"><span class="kbd-prop-lbl">开始</span><span class="kbd-meta-val">${esc(kbTime(t.started_at))}</span></div>` : ''}
      ${t.completed_at ? `<div class="kbd-prop-inline"><span class="kbd-prop-lbl">完成</span><span class="kbd-meta-val">${esc(kbTime(t.completed_at))}</span></div>` : ''}
      ${t.tenant ? `<div class="kbd-prop-inline"><span class="kbd-prop-lbl">租户</span><code class="kbd-meta-val">${esc(t.tenant)}</code></div>` : ''}
    </div>
  </aside>`;
}

function renderKanbanDetail(d) {
  const t = d.task || {};
  const draftEl = $('#kbd-comment-input');
  if (draftEl && t.id) kbDrafts[String(t.id)] = draftEl.value;
  const host = $('#kb-drawer-body');
  const prevTop = host ? host.scrollTop : 0;

  kbSyncHeaderBar(t);

  const childResults = Array.isArray(d.childResults) ? d.childResults : [];
  const curSt = String(t.status || '');
  const isTriage = curSt === 'triage';
  const canDelete = true;
  const canSubmit = ['triage', 'todo', 'blocked', 'scheduled'].includes(curSt);

  const actBtns = [];
  if (canDelete && isTriage) {
    actBtns.push(`<div class="kbd-act-slot" id="kbd-actions-specify"><button type="button" class="kb-btn" data-kb-specify="${esc(t.id)}"${KB.specifyBusy ? ' disabled' : ''}>${KB.specifyBusy ? '补规格中…' : 'AI 补规格'}</button></div>`);
    actBtns.push(`<div class="kbd-act-slot" id="kbd-actions-decompose"><button type="button" class="kb-btn" data-kb-decompose="${esc(t.id)}"${KB.decomposeBusy ? ' disabled' : ''}>${KB.decomposeBusy ? '拆解中…' : 'AI 拆解'}</button></div>`);
  }
  if (canSubmit) {
    actBtns.push(`<button type="button" class="kb-btn primary" data-kb-submit="${esc(t.id)}">提交派发 (Ready)</button>`);
  }
  if (curSt === 'running') {
    actBtns.push(`<button type="button" class="kb-btn" data-kb-log="${esc(t.id)}">查看 Worker 日志</button>`);
    actBtns.push(`<button type="button" class="kb-btn danger" data-kb-reclaim="${esc(t.id)}">回收运行认领</button>`);
  }
  const actsHtml = actBtns.length
    ? `<div class="kbd-actions" id="kbd-actions"><div class="kbd-act-row">${actBtns.join('')}<span class="kbd-act-note" id="kbd-act-note"></span></div></div>`
    : '<div class="kbd-actions kbd-actions-empty" id="kbd-actions"></div>';

  const curPriVal = Number(t.priority) >= 10 ? '10' : (Number(t.priority) >= 3 ? '3' : String(Number(t.priority) || 0));
  const priOpts = KB_PRI_OPTIONS.map(([val, lbl]) =>
    `<option value="${esc(val)}"${curPriVal === val ? ' selected' : ''}>${esc(lbl)}</option>`).join('');

  const showLatest = t.latest_summary && !kbIsAdminSummary(t.latest_summary, t);
  const resultBlock = (showLatest || t.result)
    ? `<section class="kbd-sec">
        <div class="kbd-sec-head"><span>执行产出</span></div>
        ${showLatest ? `<div class="kbd-summary-callout"><b>最新进展</b>${kbRenderMd(t.latest_summary)}</div>` : ''}
        ${t.result ? `<div class="kbd-result-box">${kbRenderMd(t.result)}</div>` : ''}
      </section>`
    : '';

  const childrenBlock = childResults.length
    ? `<section class="kbd-sec">
        <div class="kbd-sec-head"><span>子任务 (${childResults.length})</span></div>
        <div class="kbd-kids">${childResults.map((c) => {
          const cTone = KB_STATUS_TONE[String(c.status || '')] || 'neutral';
          return `<div class="kbd-kid-row">
            <button type="button" class="kbd-kid-btn" data-kb-task="${esc(c.id)}">
              <span class="kbd-st-dot tone-${esc(cTone)}" aria-hidden="true"></span>
              <span class="kbd-kid-title">${esc(c.title || c.id)}</span>
              <span class="kbd-kid-st">${esc(KB_STATUS_LABEL[c.status] || c.status || '')}</span>
            </button>
            ${c.result ? `<div class="kbd-kid-res">${esc(clip(c.result, 180))}</div>` : ''}
          </div>`;
        }).join('')}</div>
      </section>`
    : '';

  host.innerHTML = `<div class="kbd-grid">
    <div class="kbd-main">
      <div class="kbd-title-row">
        <h2 class="kbd-title" data-kb-edit title="点击编辑标题与描述">${esc(t.title || t.id)}</h2>
        <button type="button" class="kb-btn kbd-mini-btn" data-kb-edit>✎ 编辑</button>
      </div>
      <div class="kbd-edit-form" id="kbd-edit-form" hidden>
        <input class="kb-field" id="kbd-edit-title" type="text" maxlength="200" value="${esc(t.title || '')}" placeholder="任务标题（1–200 字）" />
        <div class="kbd-edit-row"><label class="kbd-edit-lbl" for="kbd-edit-priority">优先级</label><hm-select class="ui-select kbd-edit-sel" id="kbd-edit-priority" value="${esc(curPriVal)}" aria-label="优先级">${priOpts}</hm-select></div>
        <textarea class="kb-field" id="kbd-edit-body" rows="6" maxlength="20000" placeholder="任务详细描述（支持 Markdown，可留空）">${esc(t.body || '')}</textarea>
        <div class="kbd-edit-acts">
          <button type="button" class="kb-btn primary" data-kb-edit-save="${esc(t.id)}">保存修改</button>
          <button type="button" class="kb-btn" data-kb-edit-cancel="1">取消</button>
        </div>
      </div>

      ${kbRenderDiagnostics(t)}
      ${kbRunPanel(t, d)}
      ${actsHtml}

      <section class="kbd-sec">
        <div class="kbd-sec-head"><span>任务描述</span></div>
        ${t.body && String(t.body).trim()
          ? `<div class="kbd-desc-box">${kbRenderMd(t.body)}</div>`
          : '<div class="kbd-empty-inline kbd-desc-empty" data-kb-edit>暂无详细描述，点击此处或「✎ 编辑」补充…</div>'}
      </section>

      ${resultBlock}
      ${childrenBlock}
      ${kbRenderFeedTabs(t, d)}
      <div class="kbd-danger" id="kbd-danger"></div>
    </div>
    ${kbRenderSidebar(t, d)}
  </div>`;

  const draft = t.id ? kbDrafts[String(t.id)] : '';
  const draftBox = $('#kbd-comment-input');
  if (draftBox && draft) draftBox.value = draft;
  if (draftBox) {
    draftBox.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        kbAddComment(t.id);
      }
    });
  }
  if ((KB.feedTab || 'comments') === 'log') kbLoadTaskLog(t.id, true);
  if (String(t.status || '') === 'running') kbRunWatch();
  if (host && prevTop) host.scrollTop = prevTop;
}

/** 从详情表单保存标题 / 描述 / 优先级（PATCH /tasks/:id，不过模型）。 */
async function kbSaveTaskEdit(taskId) {
  const id = String(taskId || '');
  const a = kbApi();
  if (!id || !a || !a.kanbanUpdateTask) return;
  const titleEl = $('#kbd-edit-title'), priEl = $('#kbd-edit-priority'), bodyEl = $('#kbd-edit-body');
  const title = titleEl ? titleEl.value.trim() : '';
  if (!title) { toast('请填写任务标题（1–200 字）', 2600); if (titleEl) titleEl.focus(); return; }
  const priority = priEl ? Number(priEl.value) : 0;
  const body = bodyEl ? bodyEl.value : '';
  const saveBtn = document.querySelector(`[data-kb-edit-save="${id}"]`);
  if (saveBtn) saveBtn.disabled = true;
  try {
    const r = await a.kanbanUpdateTask(id, { board: KB.filters.board || '', title, body, priority });
    if (!r || !r.ok) { toast((r && r.error) || '保存失败', 3200); return; }
    const form = $('#kbd-edit-form');
    if (form) form.hidden = true;
    toast('已保存修改', 2000);
    await kanbanLoad(true);
    if (KB.detailId === id) await openKanbanTask(id, true);
  } catch (e) {
    toast((e && e.message) || '保存失败', 3200);
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

/** 快捷保存优先级或模型覆盖字段。 */
async function kbQuickPatchTask(taskId, patch, successMsg) {
  const id = String(taskId || '');
  const a = kbApi();
  if (!id || !a || !a.kanbanUpdateTask) return false;
  try {
    const r = await a.kanbanUpdateTask(id, { board: KB.filters.board || '', ...patch });
    if (!r || !r.ok) { toast((r && r.error) || '更新失败', 3000); return false; }
    if (successMsg) toast(successMsg, 1800);
    await kanbanLoad(true);
    if (KB.detailId === id) await openKanbanTask(id, true);
    return true;
  } catch (e) {
    toast((e && e.message) || '更新失败', 3000);
    return false;
  }
}

async function kbSaveModelOverride(taskId) {
  const id = String(taskId || '');
  const form = $('#kb-drawer-body')?.querySelector('[data-kb-model-form]');
  if (!form) return;
  const getVal = (k) => (form.querySelector(`[data-kb-model-input="${k}"]`)?.value || '').trim();
  kbModelEditOpen.delete(id);
  const ok = await kbQuickPatchTask(id, {
    model_override: getVal('model_override'),
    provider_override: getVal('provider_override'),
  }, '已更新模型覆盖');
  if (!ok) kbModelEditOpen.add(id);
}

/** 停掉详情抽屉里的 Worker 日志尾随轮询。 */
function kbStopLogTail() {
  if (KB.logTailTimer) { clearInterval(KB.logTailTimer); KB.logTailTimer = null; }
  KB.logTailTaskId = '';
  KB.logTailInFlight = false;
}

/** 拉取任务执行日志（并按是否在跑自动开启 2.5s 轮询）。 */
async function kbLoadTaskLog(taskId, silent = false) {
  const id = String(taskId || '');
  const a = kbApi();
  if (!id || !a || !a.kanbanTaskLog) return;
  if (KB.logTailInFlight) return;
  const metaEl = $('#kbd-log-meta'), bodyEl = $('#kbd-log-body');
  if (!metaEl || !bodyEl) return;
  if (!silent) metaEl.textContent = '正在读取日志…';
  KB.logTailInFlight = true;
  const epoch = KB.detailEpoch;
  try {
    const r = await a.kanbanTaskLog(id, kbParams());
    if (KB.detailEpoch !== epoch || KB.detailId !== id || !bodyEl.isConnected) return;
    if (!r || !r.ok) { metaEl.textContent = (r && r.error) || '读取失败'; return; }
    if (!r.exists) {
      metaEl.textContent = '暂无日志文件（任务尚未进入运行或日志文件已清理）';
      bodyEl.textContent = '';
    } else {
      const kb = r.sizeBytes >= 1024 ? `${(r.sizeBytes / 1024).toFixed(1)} KB` : `${r.sizeBytes} B`;
      metaEl.textContent = `日志大小 ${kb}${r.truncated ? '（仅显示末尾 32KB）' : ''}`;
      const atBottom = bodyEl.scrollHeight - bodyEl.scrollTop - bodyEl.clientHeight < 24;
      bodyEl.textContent = r.content || '（日志文件为空）';
      if (atBottom || !silent) bodyEl.scrollTop = bodyEl.scrollHeight;
    }
    const isRunning = KB.detail && KB.detail.task && KB.detail.task.status === 'running';
    if (isRunning && KB.logTailTaskId !== id) {
      kbStopLogTail();
      KB.logTailTaskId = id;
      KB.logTailTimer = setInterval(() => {
        if (KB.detailId !== id || !$('#kb-drawer') || $('#kb-drawer').hidden || (KB.feedTab || 'comments') !== 'log') {
          kbStopLogTail(); return;
        }
        kbLoadTaskLog(id, true);
      }, 2500);
    } else if (!isRunning && KB.logTailTaskId === id) {
      kbStopLogTail();
    }
  } catch (e) {
    if (KB.detailEpoch === epoch && metaEl.isConnected) metaEl.textContent = (e && e.message) || '读取失败';
  } finally {
    if (KB.detailEpoch === epoch) KB.logTailInFlight = false;
  }
}

/** AI 拆解收集箱任务（二次确认 + 180s 超时）。 */
function kbDecomposeTask(taskId, host) {
  const id = String(taskId || '');
  if (!id || !host) return;
  const a = kbApi();
  if (!a || !a.kanbanDecompose) return;
  const t = kbFindTask(id) || (KB.detail && KB.detail.task) || {};
  if (String(t.status || '') !== 'triage') { toast('只有收集箱（triage）里的任务能拆解', 3200); return; }
  if (KB.decomposeBusy) { toast('上一个拆解还没返回，请稍候', 2400); return; }
  const params = kbParams();
  const q = params.board ? `?board=${params.board}` : '';
  const say = (txt, err) => {
    if (KB.detailId !== id) return;
    const n = document.querySelector('#kbd-act-note');
    if (n) { n.textContent = txt; n.classList.toggle('err', !!err); }
  };
  opConfirm(host, {
    title: `拆解这条任务：${String(t.title || id).slice(0, 32)}`,
    cmd: `POST /api/plugins/kanban/tasks/${id}/decompose` + (q ? ` ${q}` : ''),
    note: '会调用辅助模型把任务拆成子任务图并写入看板（会产生少量模型费用，最长约 3 分钟）。失败不重试。',
    confirmLabel: '开始拆解',
    onGo: async () => {
      KB.decomposeBusy = id;
      const btn = host.querySelector('[data-kb-decompose]');
      if (btn) { btn.disabled = true; btn.textContent = '拆解中…'; }
      say('正在拆解（最长约 3 分钟）…', false);
      try {
        const r = await a.kanbanDecompose(id, { board: KB.filters.board || '', confirm: true });
        if (!r || !r.ok) {
          const msg = (r && r.reason) || (r && r.error) || '拆解没成功';
          say(msg, true); toast(msg, 4200); return;
        }
        const n = Array.isArray(r.childIds) ? r.childIds.length : 0;
        const msg = r.single ? '这条任务本身就够小，没有继续拆' : `已拆成 ${n} 个子任务`;
        say(msg, false); toast(msg, 3400);
        await kanbanLoad(true);
        if (KB.detailId === id) openKanbanTask(id, true);
      } catch (e) {
        const msg = (e && e.message) || '拆解失败';
        say(msg, true); toast(msg, 4000);
      } finally {
        if (KB.decomposeBusy === id) KB.decomposeBusy = '';
        if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = 'AI 拆解'; }
      }
    },
  });
}

function kbKilo(n) {
  const v = Number(n) || 0;
  if (v >= 1000000) return (v / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (v >= 1000) return Math.round(v / 1000) + 'k';
  return String(v);
}

function kbEstimateLine(e) {
  if (!e) return '';
  const tok = e.tokenEstimate || e.estTokens || 0;
  const band = (e.tokensLow && e.tokensHigh)
    ? `${kbKilo(e.tokensLow)}–${kbKilo(e.tokensHigh)} tokens`
    : (tok ? `约 ${kbKilo(tok)} tokens` : '');
  const tag = {
    S: 'S（小）', M: 'M（中）', L: 'L（大）',
    small: 'S（小）', medium: 'M（中）', large: 'L（大）',
  }[e.complexity] || (e.complexity || '');
  const parts = [tag, band].filter(Boolean);
  if (e.confidence) parts.push(`置信度 ${e.confidence}`);
  if (e.rationale) parts.push(e.rationale);
  return parts.join(' · ');
}

/** AI 补规格（仅 triage，确认后执行并推进到 todo）。 */
function kbSpecifyTask(taskId, host) {
  const id = String(taskId || '');
  if (!id || !host) return;
  const a = kbApi();
  if (!a || !a.kanbanSpecify) return;
  const t = kbFindTask(id) || (KB.detail && KB.detail.task) || {};
  if (String(t.status || '') !== 'triage') { toast('只有收集箱（triage）里的任务能补规格', 3200); return; }
  if (KB.specifyBusy) { toast('上一条补规格还没返回，请稍候', 2400); return; }
  const q = KB.filters.board ? `?board=${KB.filters.board}` : '';
  const say = (txt, err) => {
    if (KB.detailId !== id) return;
    const n = document.querySelector('#kbd-act-note');
    if (n) { n.textContent = txt; n.classList.toggle('err', !!err); }
  };
  opConfirm(host, {
    title: `给这条任务补规格：${String(t.title || id).slice(0, 32)}`,
    cmd: `POST /api/plugins/kanban/tasks/${id}/specify${q}   {}`,
    note: '会调用辅助模型把一句话扩成 Goal / Approach / 验收标准，并顺手推进到「待办」列（最长约 2 分钟）。',
    confirmLabel: '开始补规格',
    onGo: async () => {
      KB.specifyBusy = id;
      const btn = host.querySelector('[data-kb-specify]');
      if (btn) { btn.disabled = true; btn.textContent = '补规格中…'; }
      say('正在补全规格…', false);
      try {
        const r = await a.kanbanSpecify(id, { board: KB.filters.board || '', confirm: true });
        if (!r || !r.ok) {
          const msg = (r && r.reason) || (r && r.error) || '补规格没成功';
          say(msg, true); toast(msg, 4200); return;
        }
        const msg = r.alreadyStructured ? '标题和正文已经够清晰，已移入「待办」' : '规格已写回正文，任务移入「待办」';
        say(msg, false); toast(msg, 3400);
        await kanbanLoad(true);
        if (KB.detailId === id) await openKanbanTask(id, true);
      } catch (e) {
        const msg = (e && e.message) || '补规格失败';
        say(msg, true); toast(msg, 4000);
      } finally {
        if (KB.specifyBusy === id) KB.specifyBusy = '';
        if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = 'AI 补规格'; }
      }
    },
  });
}

/** AI 估算工作量（任意状态，只读不改数据）。 */
function kbEstimateTask(taskId, host) {
  const id = String(taskId || '');
  if (!id || !host) return;
  const a = kbApi();
  if (!a || !a.kanbanEstimate) return;
  const t = kbFindTask(id) || (KB.detail && KB.detail.task) || {};
  if (KB.estimateBusy) { toast('上一次估算还没返回，请稍候', 2400); return; }
  const q = KB.filters.board ? `?board=${KB.filters.board}` : '';
  const say = (txt, err) => {
    const n = document.querySelector('#kbd-estimate-note');
    if (n) { n.textContent = txt; n.classList.toggle('is-err', !!err); n.classList.remove('is-muted'); }
  };
  opConfirm(host, {
    title: `估算工作量：${String(t.title || id).slice(0, 32)}`,
    cmd: `POST /api/plugins/kanban/tasks/${id}/estimate${q}   {}`,
    note: '调用一次辅助模型给出复杂度与 token 量级估算，不改任务数据。',
    confirmLabel: '开始估算',
    onGo: async () => {
      KB.estimateBusy = id;
      const btn = host.querySelector('[data-kb-estimate]');
      if (btn) btn.disabled = true;
      say('估算中…', false);
      try {
        const r = await a.kanbanEstimate(id, { board: KB.filters.board || '', confirm: true });
        if (!r || !r.ok) {
          const msg = (r && r.reason) || (r && r.error) || '估算没成功';
          say(msg, true); toast(msg, 3800); return;
        }
        const estObj = (r.estimate && typeof r.estimate === 'object') ? r.estimate : r;
        const view = {
          taskId: id,
          complexity: estObj.complexity || '',
          tokensLow: estObj.tokensLow || 0,
          tokensHigh: estObj.tokensHigh || 0,
          tokenEstimate: estObj.tokenEstimate || estObj.estTokens || r.tokenEstimate || 0,
          confidence: estObj.confidence || '',
          rationale: estObj.rationale || '',
        };
        if (!KB.estimate || typeof KB.estimate !== 'object') KB.estimate = {};
        KB.estimate[id] = view;
        say(kbEstimateLine(view), false);
        toast('估算完成：' + kbEstimateLine(view), 3000);
      } catch (e) {
        const msg = (e && e.message) || '估算失败';
        say(msg, true); toast(msg, 3600);
      } finally {
        if (KB.estimateBusy === id) KB.estimateBusy = '';
        if (btn && btn.isConnected) btn.disabled = false;
      }
    },
  });
}

/** 评论发布：非空白校验 + 二次确认卡 + 发送 + 清理草稿 + 刷新详情。 */
function kbAddComment(taskId) {
  const id = String(taskId || '');
  const a = kbApi();
  if (!id || !a || !a.kanbanAddComment) return;
  const input = $('#kbd-comment-input');
  const box = $('#kbd-comment-box');
  const text = String((input && input.value) || '').trim();
  if (!text) { toast('先写点内容再发评论', 2200); if (input) input.focus(); return; }
  const t = kbFindTask(id) || (KB.detail && KB.detail.task) || {};
  const q = KB.filters.board ? `?board=${KB.filters.board}` : '';
  const go = async () => {
    const btn = box?.querySelector(`[data-kb-comment="${id}"]`);
    if (btn) btn.disabled = true;
    try {
      const r = await a.kanbanAddComment(id, { board: KB.filters.board || '', body: text });
      if (!r || !r.ok) { toast('发送失败：' + ((r && r.error) || '未知错误'), 3400); return; }
      delete kbDrafts[String(id)];
      if (input) input.value = '';
      toast('评论已添加', 2000);
      await openKanbanTask(id, true);
    } catch (e) {
      toast('发送失败：' + ((e && e.message) || '未知错误'), 3400);
    } finally {
      if (btn && btn.isConnected) btn.disabled = false;
    }
  };
  if (box) {
    opConfirm(box, {
      title: `给「${String(t.title || id).slice(0, 28)}」发评论`,
      cmd: `POST /api/plugins/kanban/tasks/${id}/comments${q}`,
      note: '把附注追加到任务上下文，不过模型、不计费。',
      confirmLabel: '发送评论',
      onGo: go,
    });
    return;
  }
  go();
}

/** 运行中任务：附注指令并回收当前认领（Note & requeue，官方同款）。 */
function kbRequeueWithNote(taskId, host) {
  const id = String(taskId || '');
  const a = kbApi();
  if (!id || !a || !a.kanbanAddComment || !a.kanbanReclaimTask) return;
  const input = $('#kbd-comment-input');
  const text = String((input && input.value) || '').trim();
  if (!text) { toast('先输入要附给下一次执行的指令，再点「附注并重跑」', 2600); if (input) input.focus(); return; }
  const t = kbFindTask(id) || (KB.detail && KB.detail.task) || {};
  opConfirm(host, {
    title: `附注并重跑：${String(t.title || id).slice(0, 32)}`,
    cmd: `POST /tasks/${id}/comments + POST /tasks/${id}/reclaim`,
    note: '将先写入这条评论，再回收当前正在跑的 worker 认领，让任务回到可调度状态以读取新指令。',
    confirmLabel: '确认附注并重跑',
    danger: true,
    onGo: async () => {
      try {
        const c = await a.kanbanAddComment(id, { board: KB.filters.board || '', body: text });
        if (!c || !c.ok) { toast('写入评论失败：' + ((c && c.error) || '未知错误'), 3400); return; }
        delete kbDrafts[String(id)];
        if (input) input.value = '';
        const rc = await a.kanbanReclaimTask(id, { board: KB.filters.board || '', confirm: true });
        if (!rc || !rc.ok) { toast('评论已写入，但回收失败：' + ((rc && rc.error) || '未知错误'), 3800); }
        else toast('已写入附注并回收认领', 2600);
        await kanbanLoad(true);
        if (KB.detailId === id) await openKanbanTask(id, true);
      } catch (e) {
        toast('操作失败：' + ((e && e.message) || '未知错误'), 3400);
      }
    },
  });
}

/** 回收运行中的 worker 认领（确认后 POST /tasks/{id}/reclaim）。 */
function kbReclaimTask(taskId, host) {
  const id = String(taskId || '');
  const a = kbApi();
  if (!id || !host || !a || !a.kanbanReclaimTask) return;
  const t = kbFindTask(id) || (KB.detail && KB.detail.task) || {};
  const q = KB.filters.board ? `?board=${KB.filters.board}` : '';
  opConfirm(host, {
    title: `回收运行中的任务：${String(t.title || id).slice(0, 32)}`,
    cmd: `POST /api/plugins/kanban/tasks/${id}/reclaim${q}`,
    note: '会释放当前 worker 认领并把任务退回可重新调度状态。适合卡住或需要人工接管时使用。',
    confirmLabel: '确认回收',
    danger: true,
    onGo: async () => {
      try {
        const r = await a.kanbanReclaimTask(id, { board: KB.filters.board || '', confirm: true });
        if (!r || !r.ok) { toast('回收失败：' + ((r && r.error) || '未知错误'), 3600); return; }
        toast('已回收认领', 2400);
        await kanbanLoad(true);
        if (KB.detailId === id) await openKanbanTask(id, true);
      } catch (e) {
        toast('回收失败：' + ((e && e.message) || '未知错误'), 3600);
      }
    },
  });
}

/** 单向归档（仅在确认后执行）。 */
function kbArchiveTask(taskId, host) {
  const id = String(taskId || '');
  const a = kbApi();
  if (!id || !host || !a || !a.kanbanArchiveTask) return;
  const t = kbFindTask(id) || (KB.detail && KB.detail.task) || {};
  opConfirm(host, {
    title: `归档任务：${String(t.title || id).slice(0, 32)}`,
    cmd: `PATCH /api/plugins/kanban/tasks/${id}   {"status":"archived"}`,
    note: '归档是单向操作，不会再参与调度（可在右上「⋯ → 显示已归档」中查看）。',
    confirmLabel: '确认归档',
    danger: true,
    onGo: async () => {
      try {
        const r = await a.kanbanArchiveTask(id, { board: KB.filters.board || '', confirm: true });
        if (!r || !r.ok) { toast('归档失败：' + ((r && r.error) || '未知错误'), 3600); return; }
        toast('已归档任务', 2400);
        await kanbanLoad(true);
        if (KB.detailId === id) await openKanbanTask(id, true);
      } catch (e) {
        toast('归档失败：' + ((e && e.message) || '未知错误'), 3600);
      }
    },
  });
}

/** 抽屉里的「提交派发」：把任务推进到 ready。 */
function kbSubmitTask(taskId, host) {
  const id = String(taskId || '');
  const a = kbApi();
  if (!id || !host || !a || !a.kanbanSubmitTask) return;
  const t = kbFindTask(id) || (KB.detail && KB.detail.task) || {};
  opConfirm(host, {
    title: `提交派发：${String(t.title || id).slice(0, 32)}`,
    cmd: `PATCH /api/plugins/kanban/tasks/${id}   {"status":"ready"}`,
    note: '将把任务移入「待派发 (Ready)」列，下一次调度器 tick 时可被指派的 profile 认领。',
    confirmLabel: '提交派发',
    onGo: async () => {
      try {
        const r = await a.kanbanSubmitTask(id, kbParams());
        if (!r || !r.ok) { toast('提交失败：' + ((r && r.error) || '未知错误'), 3400); return; }
        toast('已提交到「待派发」', 2200);
        await kanbanLoad(true);
        if (KB.dispatch && KB.dispatch.open && typeof kbDispatchLoadWorkers === 'function') kbDispatchLoadWorkers();
        if (KB.detailId === id) await openKanbanTask(id, true);
      } catch (e) {
        toast('提交失败：' + ((e && e.message) || '未知错误'), 3400);
      }
    },
  });
}

/** 抽屉里的「保存改派」：只写 PATCH assignee，不越权改状态。 */
async function kbReassignTask(taskId, host) {
  const id = String(taskId || '');
  const a = kbApi();
  if (!id || !a || !a.kanbanReassign) return;
  const sel = $('#kbd-assignee');
  if (!sel) return;
  const name = String(sel.value || '');
  const btn = host ? host.querySelector(`[data-kb-reassign="${CSS.escape(id)}"]`) : null;
  if (btn) btn.disabled = true;
  try {
    const r = await a.kanbanReassign(taskId, { assignee: name, board: KB.filters.board || '' });
    if (!r || !r.ok) { toast('改派失败：' + ((r && r.error) || '未知错误'), 3400); return; }
    toast(name ? `已改派给 ${name}` : '已取消指派', 2200);
    await kanbanLoad(true);
    if (KB.detailId === id) await openKanbanTask(id, true);
  } catch (e) {
    toast('改派失败：' + ((e && e.message) || '未知错误'), 3400);
  } finally {
    if (btn && btn.isConnected) btn.disabled = false;
  }
}

function kbJumpToSession(sid) {
  if (!sid) return;
  closeKanbanDrawer();
  closeKanbanPage();
  if (typeof openSession === 'function') openSession(sid);
}

function kbDeleteTask(id, host) {
  const a = kbApi();
  if (!id || !a || !a.kanbanDeleteTask) return;
  const q = KB.filters.board ? `?board=${KB.filters.board}` : '';
  const target = host || document.querySelector('#kbd-danger') || $('#kb-drawer-body');
  if (!target) return;
  opConfirm(target, {
    title: `删除任务 ${id} ？`,
    cmd: `DELETE /api/plugins/kanban/tasks/${id}${q}`,
    note: '删除不可恢复；若该任务仍有未完成子任务，后端会拒绝操作。',
    confirmLabel: '确认删除',
    danger: true,
    onGo: async () => {
      try {
        const r = await a.kanbanDeleteTask(id, kbParams());
        if (!r || !r.ok) { toast('删除失败：' + ((r && r.error) || '未知错误'), 3600); return; }
        toast('任务已删除', 2200);
        if (KB.detailId === id) closeKanbanDrawer();
        await kanbanLoad(true);
      } catch (e) {
        toast('删除失败：' + ((e && e.message) || '未知错误'), 3600);
      }
    },
  });
}
