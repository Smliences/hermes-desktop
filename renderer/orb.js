'use strict';
/**
 * 小球窗口的渲染逻辑：拖动 / 点击判定 / 状态点。
 * 点球后丝滑展开为 HUD 输入条 + 对话抽屉；收起后恢复小圆球。
 */
const orb = window.orbAPI;
const ball = document.getElementById('orb-ball');
const badge = document.getElementById('orb-badge');
const caret = document.getElementById('orb-caret');

const DRAG_THRESHOLD = 4;   // px：小于这个距离算手抖，不算拖动
const CLICK_MS = 350;       // ms：按住超过这个时长不算点击

let press = null;

ball.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  try { ball.setPointerCapture(event.pointerId); } catch { /* 老版本不支持 */ }
  press = {
    winX: event.screenX - event.clientX,
    winY: event.screenY - event.clientY,
    sx: event.screenX,
    sy: event.screenY,
    at: performance.now(),
    moved: 0,
    raf: 0,
    next: null,
  };
  ball.classList.add('is-dragging');
});

ball.addEventListener('pointermove', (event) => {
  if (!press) return;
  press.moved = Math.max(press.moved, Math.hypot(event.screenX - press.sx, event.screenY - press.sy));
  if (press.moved < DRAG_THRESHOLD) return;
  press.next = {
    x: Math.round(press.winX + (event.screenX - press.sx)),
    y: Math.round(press.winY + (event.screenY - press.sy)),
  };
  if (press.raf) return;
  press.raf = requestAnimationFrame(() => {
    if (!press) return;
    press.raf = 0;
    if (press.next) orb.drag(press.next.x, press.next.y);
  });
});

function endPress(event) {
  if (!press) return;
  const p = press;
  press = null;
  if (p.raf) cancelAnimationFrame(p.raf);
  ball.classList.remove('is-dragging');
  try { ball.releasePointerCapture(event.pointerId); } catch { /* 已释放 */ }

  if (event.type === 'pointercancel') { orb.dragEnd(); return; }
  const dx = !Number.isFinite(event.screenX) ? 0 : event.screenX - p.sx;
  const dy = !Number.isFinite(event.screenY) ? 0 : event.screenY - p.sy;
  const moved = Math.max(p.moved, Math.hypot(dx, dy));
  if (moved >= DRAG_THRESHOLD || performance.now() - p.at > CLICK_MS) {
    orb.dragEnd();
    return;
  }
  orb.click();
}

ball.addEventListener('pointerup', endPress);
ball.addEventListener('pointercancel', endPress);

ball.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown' || event.key === 'ContextMenu') {
    event.preventDefault(); orb.menu(); return;
  }
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  orb.click();
});

if (caret && caret.addEventListener) {
  caret.addEventListener('pointerdown', (event) => { event.stopPropagation(); event.preventDefault(); });
  caret.addEventListener('click', (event) => { event.stopPropagation(); orb.menu(); });
}

ball.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  event.stopPropagation();
  orb.menu();
});

document.addEventListener('dragstart', (event) => event.preventDefault());

const STATES = new Set(['busy', 'approval', 'offline']);
const STATE_TEXT = {
  idle: '空闲',
  busy: '正在回复',
  approval: '有危险操作待审批',
  offline: '后端已断开',
};
const live = document.getElementById('orb-live');

orb.onStatus((status) => {
  const s = status || {};
  const state = STATES.has(s.state) ? s.state : 'idle';
  const count = Number(s.count) || 0;
  const open = s.open === true;

  const a = s.appearance && typeof s.appearance === 'object' ? s.appearance : {};
  const rootEl = document.documentElement;
  rootEl.setAttribute('data-theme', s.theme === 'dark' ? 'dark' : 'light');
  rootEl.setAttribute('data-preset', a.preset || 'native');
  rootEl.setAttribute('data-intensity', String(a.intensity || 2));
  rootEl.setAttribute('data-accent', a.accent || 'blue');
  document.body.dataset.state = state;
  document.body.dataset.open = open ? 'true' : 'false';
  if (s.launching) {
    document.body.classList.remove('is-launching');
    void document.body.offsetWidth;
    document.body.classList.add('is-launching');
  } else if (!open) {
    document.body.classList.remove('is-launching');
  }

  if (state === 'approval' && count > 0) {
    badge.textContent = count > 9 ? '9+' : String(count);
    badge.hidden = false;
  } else {
    badge.textContent = '';
    badge.hidden = true;
  }

  ball.setAttribute('aria-pressed', open ? 'true' : 'false');
  const label = open ? '收起 Hermes HUD' : '展开 Hermes HUD';
  ball.setAttribute('aria-label', label);
  ball.title = label + ' · 可拖动';

  let spoken = STATE_TEXT[state];
  if (state === 'approval' && count > 0) spoken += `，${count} 条`;
  if (open) spoken += '，HUD 对话已展开';
  if (live.textContent !== spoken) live.textContent = spoken;
});
