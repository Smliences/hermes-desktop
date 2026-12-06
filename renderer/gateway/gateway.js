'use strict';
/* ═══════════ Gateway 消息平台接入总览页 ═══════════ */
/* global $, esc, toast, closeKanbanPage */

/* ---------- 消息平台接入页 ---------- */
const GW_GROUPS = [
  { key: 'common', label: '常用平台' },
  { key: 'cn', label: '国内平台' },
  { key: 'advanced', label: '其他通道' },
];
let gwData = null;

/** 菜单入口：打开/关闭「消息平台接入」整页（原为一条 toast） */
function showGateway() {
  const page = $('#gateway-page');
  if (!page) return;
  if (!page.hidden) { closeGatewayPage(); return; }
  ['#plugins-page', '#skills-page', '#market-page'].forEach((s) => { const p = $(s); if (p) p.hidden = true; });
  try { closeKanbanPage(); } catch {}
  try { closeGroupsPage(); } catch {}
  page.hidden = false;
  loadGatewayOverview();
}
function closeGatewayPage() {
  const p = $('#gateway-page'); if (p) p.hidden = true;
  const cf = $('#gw-confirm'); if (cf) { cf.hidden = true; cf.innerHTML = ''; }
  const out = $('#gw-cli-out'); if (out) { out.hidden = true; out.textContent = ''; }
}

let gwLoadSeq = 0;
async function loadGatewayOverview() {
  const seq = ++gwLoadSeq;
  const stateEl = $('#gw-service-state');
  if (stateEl) stateEl.textContent = '读取中…';
  const api = window.hermesAPI;
  let nextData;
  if (!api || !api.gwOverview) {
    nextData = { ok: false, error: '此页需要在 Hermes 桌面端运行（Demo 模式无本地配置）', platforms: [] };
  } else {
    try { nextData = await api.gwOverview(); }
    catch (e) { nextData = { ok: false, error: e.message, platforms: [] }; }
  }
  if (seq !== gwLoadSeq) return;
  gwData = nextData;
  const p = $('#gateway-page');
  if (p && !p.hidden) renderGatewayPage();
}

function gwStatusOf(p) {
  if (p.declared && !p.enabled) return { cls: 'off', text: '已禁用' };
  if (!p.env.length) return { cls: '', text: '内置通道' };
  if (p.presentEnv.length === p.env.length) return { cls: 'ok', text: '已配置' };
  if (p.presentEnv.length > 0) return { cls: 'part', text: `缺 ${p.missingEnv.length} 项` };
  return { cls: '', text: '未配置' };
}

function renderGatewayPage() {
  const d = gwData || { ok: false, error: '尚未加载', platforms: [] };
  const stateEl = $('#gw-service-state'), metaEl = $('#gw-service-meta'), dot = $('#gw-live-dot');
  if (!d.ok) {
    if (stateEl) stateEl.textContent = '无法读取';
    if (dot) dot.classList.toggle('on', false);
    if (metaEl) metaEl.textContent = d.error || '';
  } else {
    if (stateEl) stateEl.textContent = d.running ? '运行中' : '已停止';
    if (dot) dot.classList.toggle('on', !!d.running);
    const s = d.service || {};
    const bits = [];
    if (d.running && s.pid) bits.push(`PID ${s.pid}`);
    if (s.kind) bits.push(String(s.kind));
    if (s.startedAt) bits.push(`启动于 ${s.startedAt}`);
    if (!d.running && s.exitReason) bits.push(`上次退出：${s.exitReason}`);
    if (s.codeVersion) bits.push(String(s.codeVersion));
    if (metaEl) metaEl.textContent = bits.join(' · ') || '暂无历史状态';
    document.querySelectorAll('.gw-hero-actions .gw-btn').forEach((b) => {
      if (b.dataset.act === 'start') b.disabled = !!d.running;
      if (b.dataset.act === 'stop') b.disabled = !d.running;
    });
  }

  const cur = (d.profiles || []).find((p) => p.current);
  const homeLabel = (d.hermesHome && String(d.hermesHome))
    || (cur && cur.name && cur.name !== 'default' ? `~/.hermes/profiles/${cur.name}` : '~/.hermes');
  const envLabel = (d.envFile && String(d.envFile)) || `${homeLabel}/.env`;
  const subEnv = $('#gw-sub-env'); if (subEnv) subEnv.textContent = envLabel;
  const footEnv = $('#gw-foot-env'); if (footEnv) footEnv.textContent = envLabel;

  const stats = $('#gw-stats');
  if (stats) {
    const ps = d.platforms || [];
    const configured = typeof d.configuredCount === 'number'
      ? d.configuredCount
      : ps.filter((p) => gwStatusOf(p).cls === 'ok').length;
    stats.innerHTML = [
      [`${configured} / ${ps.length}`, '已配置平台'],
      [cur ? cur.name : 'default', '当前 Profile'],
      [(d.service && d.service.sessionStore) || '—', '会话库状态'],
      [homeLabel, '配置目录'],
    ].map(([v, k]) => `<div class="gw-stat"><b>${esc(String(v))}</b><span>${esc(k)}</span></div>`).join('');
  }

  const q = ($('#gw-search') && $('#gw-search').value || '').trim().toLowerCase();
  const all = d.platforms || [];
  const ps = all.filter((p) => !q || (p.label + ' ' + p.key + ' ' + p.env.join(' ')).toLowerCase().indexOf(q) >= 0);
  const cnt = $('#gw-count'); if (cnt) cnt.textContent = q ? `${ps.length} / ${all.length}` : `共 ${all.length} 个`;
  const clr = $('#gw-search-clear'); if (clr) clr.hidden = !q;
  const groups = $('#gw-groups');
  if (groups) {
    groups.innerHTML = ps.length ? GW_GROUPS.map((g) => {
      const cards = ps.filter((p) => p.group === g.key);
      if (!cards.length) return '';
      return `<div class="gw-section-label">${esc(g.label)} <span style="font-weight:400;color:var(--text-3)">（${cards.length}）</span></div>
        <div class="gw-grid">${cards.map(gwCardHtml).join('')}</div>`;
    }).join('') : '<div class="gw-empty">没有匹配的平台</div>';
  }

  const profiles = $('#gw-profiles');
  if (profiles) {
    const mb = (n) => (n >= 1073741824 ? (n / 1073741824).toFixed(1) + ' GB' : (n / 1048576).toFixed(n >= 10485760 ? 0 : 1) + ' MB');
    profiles.innerHTML = (d.profiles || []).map((p) => `
      <div class="gw-prof-card ${p.current ? 'current' : ''}">
        <div class="gw-prof-top"><b>${esc(p.name)}</b>${p.current ? '<span class="gw-prof-badge">当前</span>' : '<span class="gw-prof-badge dim">未激活</span>'}</div>
        <div class="gw-prof-meta">${esc(p.model || '未指定模型')}</div>
        <div class="gw-prof-meta dim">会话库 ${mb(p.dbBytes || 0)} · 技能 ${p.skills || 0}</div>
      </div>`).join('');
  }
}

function gwCardHtml(p) {
  const st = gwStatusOf(p);
  const envPath = (gwData && gwData.envFile) || '~/.hermes/.env';
  const envHtml = p.env.length
    ? `<div class="gw-env-label">所需凭证（写入 ${esc(envPath)}）</div><div class="gw-env-keys">${p.env.map((k) =>
        `<code class="${p.presentEnv.indexOf(k) >= 0 ? 'present' : ''}">${esc(k)}</code>`).join('')}</div>`
    : '<div class="gw-env-label">无需额外凭证，由 Gateway 内置提供</div>';
  return `<div class="gw-card" data-key="${esc(p.key)}">
    <div class="gw-card-top">
      <span class="gw-card-ico">${p.ico}</span>
      <div class="gw-card-title">
        <div class="gw-card-name">${esc(p.label)}<span class="gw-badge ${st.cls}">${st.text}</span></div>
        <div class="gw-card-key">${esc(p.key)}</div>
      </div>
    </div>
    ${envHtml}
    <div class="gw-card-actions">
      <button data-act="copy-setup" data-cmd="${esc(p.setup)}">复制配置命令</button>
      <button data-act="open-env">打开 .env</button>
    </div>
  </div>`;
}

function gwCopy(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
      return true;
    }
  } catch {}
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch {}
  ta.remove(); return ok;
}

function gwShowCliOut(text, isErr) {
  const pre = $('#gw-cli-out');
  if (!pre) return;
  const body = String(text || '').trim();
  if (!body) { pre.hidden = true; pre.textContent = ''; return; }
  pre.hidden = false;
  pre.classList.toggle('err', !!isErr);
  pre.textContent = body;
}
async function gwCheckCliStatus() {
  const btn = $('#gw-cli-status');
  const api = window.hermesAPI;
  if (!api || !api.gwCliStatus) { toast('此页需要在 Hermes 桌面端运行', 2000); return; }
  if (btn) btn.disabled = true;
  gwShowCliOut('正在执行 hermes gateway status…', false);
  try {
    const r = await api.gwCliStatus();
    if (r && r.ok) gwShowCliOut(r.text || '（无输出）', false);
    else gwShowCliOut((r && (r.text || r.error)) || '读取 CLI 状态失败', true);
  } catch (e) {
    gwShowCliOut((e && e.message) || '读取 CLI 状态失败', true);
  } finally {
    if (btn) btn.disabled = false;
  }
}
let gwActionBusy = false;
function gwRunAction(op) {
  if (gwActionBusy) { toast('已有 Gateway 操作正在执行，请稍候', 1800); return; }
  const label = { start: '启动', stop: '停止', restart: '重启' }[op];
  const host = $('#gw-confirm');
  if (!host) return;
  host.hidden = false;
  host.innerHTML = `<div class="op-confirm" role="alertdialog" aria-label="确认操作">
    <div class="op-confirm-title">${esc(label)} Gateway 后台服务？</div>
    <code class="op-confirm-cmd">hermes gateway ${esc(op)}</code>
    <div class="op-confirm-note">会影响所有消息平台的收发。</div>
    <div class="op-confirm-btns">
      <button class="kb-btn primary" type="button" data-gw-go="1">确认${esc(label)}</button>
      <button class="kb-btn" type="button" data-gw-cancel="1">取消</button>
    </div>
  </div>`;
  host.querySelector('[data-gw-cancel]').onclick = () => { host.hidden = true; host.innerHTML = ''; };
  host.querySelector('[data-gw-go]').onclick = async () => {
    if (gwActionBusy) return;
    host.hidden = true; host.innerHTML = '';
    const api = window.hermesAPI;
    if (!api || !api.gwAction) { toast('需要在桌面端运行', 2200); return; }
    gwActionBusy = true;
    const btns = Array.from(document.querySelectorAll('#gateway-page [data-act="start"], #gateway-page [data-act="stop"], #gateway-page [data-act="restart"]'));
    btns.forEach((b) => { b.disabled = true; });
    toast(`正在${label} Gateway…`, 2000);
    try {
      const r = await api.gwAction(op);
      if (r && r.ok) {
        gwData = r.overview || gwData;
        renderGatewayPage();
        gwShowCliOut(r.output || '', false);
        toast(`Gateway 已${label}`, 2200);
      } else {
        const errTxt = (r && (r.output || r.error)) || '未知错误';
        gwShowCliOut(errTxt, true);
        toast(`${label}失败，详见上方输出`, 3600);
      }
    } catch (e) {
      gwShowCliOut(e.message, true);
      toast(`${label}失败：${e.message}`, 3200);
    } finally {
      gwActionBusy = false;
      btns.forEach((b) => { b.disabled = false; });
      renderGatewayPage();
    }
  };
}

$('#gw-refresh').onclick = () => loadGatewayOverview();
$('#gw-close').onclick = closeGatewayPage;
$('#gw-open-config').onclick = async () => {
  const api = window.hermesAPI;
  if (api && api.gwOpenFile) { const r = await api.gwOpenFile('config'); if (!r.ok) toast(r.error, 2600); }
};
$('#gw-search').addEventListener('input', renderGatewayPage);
$('#gw-search-clear').onclick = () => { $('#gw-search').value = ''; renderGatewayPage(); $('#gw-search').focus(); };
$('#gateway-page').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act;
  if (act === 'cli-status') return gwCheckCliStatus();
  if (act === 'start' || act === 'stop' || act === 'restart') return gwRunAction(act);
  if (act === 'copy-setup') {
    const cmd = b.dataset.cmd || 'hermes gateway setup';
    toast(gwCopy(cmd) ? `已复制：${cmd}` : '复制失败，请手动复制', 2200);
    return;
  }
  if (act === 'open-env') {
    const api = window.hermesAPI;
    if (api && api.gwOpenFile) { const r = await api.gwOpenFile('env'); if (!r.ok) toast(r.error, 2600); }
  }
});
