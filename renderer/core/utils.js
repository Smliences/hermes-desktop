'use strict';
/* ---------- 公共基础工具与 Toast ---------- */
const $ = (sel) => document.querySelector(sel);
// 单引号一并转义：所有 innerHTML 属性插值都经过这里，避免属性上下文逃逸
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
/** IPC 返回值形态归一化：主进程异常时返回 {ok:false} 而非数组，旧的 .map 会白屏。 */
const arr = (v) => (Array.isArray(v) ? v : []);
/** 超长工具输出 / 代码截断，避免一次 innerHTML 卡死渲染进程。 */
const clip = (s, n = 20000) => {
  const t = String(s == null ? '' : s);
  return t.length > n ? `${t.slice(0, n)}\n…（已截断，共 ${t.length} 字符）` : t;
};
const safeStringify = (v) => { try { return JSON.stringify(v, null, 2) || ''; } catch { return String(v); } };
const safeGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const safeSet = (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } };
const fmtTokens = (n) => {
  const v = Number(n) || 0;
  if (v >= 1000000) return (v / 1000000).toFixed(v >= 10000000 ? 0 : 1) + 'M';
  if (v >= 1000) return (v / 1000).toFixed(1) + 'k';
  return String(Math.round(v));
};
const uid = () => Math.random().toString(36).slice(2, 10);
/** 独立 live region：只播状态变化，不随聊天流全量重建而重播整段对话。 */
function a11y(msg) {
  const el = $('#a11y-status'); if (!el) return;
  el.textContent = '';
  setTimeout(() => { el.textContent = String(msg); }, 20);
}
function toast(msg, ms = 2200, opts = null) {
  const t = $('#toast'); if (!t) return;
  t.onclick = null;
  t.classList.remove('is-action');
  if (opts && typeof opts.onClick === 'function') {
    t.innerHTML = '';
    const span = document.createElement('span');
    span.textContent = String(msg);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-act';
    btn.textContent = opts.actionLabel || '立即查看';
    btn.onclick = (e) => { e.stopPropagation(); t.hidden = true; opts.onClick(); };
    t.append(span, btn);
    t.classList.add('is-action');
  } else {
    t.textContent = msg;
  }
  t.hidden = false;
  a11y(msg);
  clearTimeout(t._h); t._h = setTimeout(() => { t.hidden = true; }, ms);
}

/* ---------- 弹窗 / 抽屉焦点陷阱（WCAG 2.4.3 / WAI-ARIA APG） ---------- */
const FOCUSABLE_SEL = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), hm-select:not([disabled]), [tabindex]:not([tabindex="-1"])';
function dialogFocusables(root) {
  if (!root) return [];
  return Array.from(root.querySelectorAll(FOCUSABLE_SEL)).filter((el) => {
    if (el.tagName === 'HM-SELECT') return false; // 焦点落在内部的 .us-trigger 上
    if (el.hidden || el.closest('[hidden]') || el.closest('[inert]')) return false;
    return el.getClientRects().length > 0;
  });
}
function topmostTrapDialog() {
  const pfConfirm = document.querySelector('.pf-switch-confirm');
  if (pfConfirm) return pfConfirm;
  for (const sel of ['#attach-lightbox', '#kb-modal', '#help-modal', '#palette', '#settings-page', '#kb-drawer', '#kb-dispatch-panel']) {
    const el = $(sel);
    if (el && !el.hidden && !el.closest('[hidden]') && !el.closest('[inert]')) return el;
  }
  return null;
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab') return;
  const dlg = topmostTrapDialog();
  if (!dlg) return;
  const items = dialogFocusables(dlg);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  const ae = document.activeElement;
  if (!dlg.contains(ae)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
    return;
  }
  if (e.shiftKey && ae === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && ae === last) {
    e.preventDefault();
    first.focus();
  }
}, true);

/** 全站统一页签切换方向动效（dir: 1 右/下, -1 左/上; axis: 'x' | 'y'） */
function animateTabPanel(el, dir, axis) {
  if (!el || !dir) return;
  const cls = axis === 'y'
    ? (dir > 0 ? 'ui-tab-d' : 'ui-tab-u')
    : (dir > 0 ? 'ui-tab-r' : 'ui-tab-l');
  el.classList.remove('ui-tab-r', 'ui-tab-l', 'ui-tab-d', 'ui-tab-u');
  void el.offsetWidth;
  el.classList.add(cls);
}
/** 共享滑动高亮胶囊（支持水平、垂直、多行换行：#rail-tabs / .sb-menu / #kb-statusbar / .pp-filters） */
function syncSlidingPill(bar, activeSel, immediate) {
  if (!bar || bar.hidden || typeof bar.querySelector !== 'function') return;
  let pill = bar.querySelector(':scope > .ui-tab-pill') || bar.querySelector('.ui-tab-pill');
  if (!pill && typeof document !== 'undefined' && typeof document.createElement === 'function') {
    pill = document.createElement('div');
    pill.className = 'ui-tab-pill';
    pill.setAttribute('aria-hidden', 'true');
    if (typeof bar.prepend === 'function') bar.prepend(pill);
    else bar.appendChild(pill);
  }
  const active = bar.querySelector(activeSel);
  if (!pill) return;
  if (!active || !active.offsetWidth || !active.offsetHeight) { pill.style.opacity = '0'; return; }
  const wasHidden = pill.style.opacity === '' || pill.style.opacity === '0';
  if (immediate || wasHidden) pill.style.transition = 'none';
  pill.style.width = `${active.offsetWidth}px`;
  pill.style.height = `${active.offsetHeight}px`;
  pill.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
  pill.style.opacity = '1';
  if (immediate || wasHidden) { void pill.offsetWidth; pill.style.transition = ''; }
}
/** 跨 innerHTML 重建保留滑动胶囊位置（#session-list / #grp-room-list / #grp-model-tabs / #rkb-summary） */
function capturePillRect(bar, prevKey) {
  if (!bar || typeof bar.querySelector !== 'function') return null;
  const p = bar.querySelector(':scope > .ui-tab-pill') || bar.querySelector('.ui-tab-pill');
  if (!p || p.style.opacity !== '1') return null;
  return { w: p.style.width, h: p.style.height, tr: p.style.transform, key: String(prevKey || '') };
}
function applySlidingPill(bar, activeSel, prevRect, nextKey) {
  if (!bar || typeof bar.querySelector !== 'function') return;
  const active = bar.querySelector(activeSel);
  const key = String(nextKey || '');
  if (active && active.offsetWidth && active.offsetHeight && typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const pill = document.createElement('div');
    pill.className = 'ui-tab-pill';
    pill.setAttribute('aria-hidden', 'true');
    if (typeof bar.prepend === 'function') bar.prepend(pill);
    else bar.appendChild(pill);
    bar.classList.add('has-pill');
    bar._pillKey = key;
    const nextW = `${active.offsetWidth}px`;
    const nextH = `${active.offsetHeight}px`;
    const nextTr = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
    if (prevRect && prevRect.key !== key) {
      pill.style.transition = 'none';
      pill.style.width = prevRect.w;
      pill.style.height = prevRect.h;
      pill.style.transform = prevRect.tr;
      pill.style.opacity = '1';
      void pill.offsetWidth;
      pill.style.transition = '';
      pill.style.width = nextW;
      pill.style.height = nextH;
      pill.style.transform = nextTr;
    } else {
      pill.style.transition = 'none';
      pill.style.width = nextW;
      pill.style.height = nextH;
      pill.style.transform = nextTr;
      pill.style.opacity = '1';
      void pill.offsetWidth;
      pill.style.transition = '';
    }
  } else {
    bar.classList.remove('has-pill');
    bar._pillKey = '';
  }
}
// 左侧栏导航组（.sb-menu）滑动胶囊 + 整页切换方向动效自动联动
(function initSidebarNavAnimation() {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
  const sbMenu = document.querySelector('.sb-menu');
  if (sbMenu) {
    const syncMenu = (imm) => syncSlidingPill(sbMenu, '.sb-item.active, .sb-item.on', imm);
    const obs = new MutationObserver(() => syncMenu(false));
    sbMenu.querySelectorAll('.sb-item').forEach((b) => obs.observe(b, { attributes: true, attributeFilter: ['class'] }));
    requestAnimationFrame(() => syncMenu(true));
  }
  const order = ['groups-page', 'kanban-page', 'plugins-page', 'skills-page', 'gateway-page', 'market-page'];
  let lastPageIdx = -1;
  const pgObs = new MutationObserver((muts) => {
    for (const m of muts) {
      const pg = m.target;
      if (!pg || pg.hidden) continue;
      const idx = order.indexOf(pg.id);
      const dir = lastPageIdx >= 0 && idx >= 0 && idx !== lastPageIdx ? (idx > lastPageIdx ? 1 : -1) : 1;
      lastPageIdx = idx;
      animateTabPanel(pg, dir, 'y');
      break;
    }
  });
  document.querySelectorAll('.subpage').forEach((pg) => pgObs.observe(pg, { attributes: true, attributeFilter: ['hidden'] }));
})();
