'use strict';
/**
 * 迷你聊天窗渲染层。
 *
 * 它和主窗口**共用同一个 chat tab**（tabId 由主窗口渲染层上报，见 app.js 的
 * publishOrbContext）：主窗口只是 hide()，它的渲染层与 tab.items 都还活着，
 * 所以这边发出去的消息、流式回复，主窗口恢复后同样是完整的，不会出现
 * 「小窗聊了半天、回主窗一片空白」。
 *
 * 这里刻意只渲染「用户 / 助手 / 一行工具状态 / 错误 / 审批」五类：
 * 小窗宽度只有 380px，工具卡片与推理块在主窗口里看更合适。
 */
const api = window.orbChat;

const els = {
  shell: document.querySelector('.oc-shell'),
  topbar: document.querySelector('.oc-composer.hud-topbar'),
  orbBtn: document.getElementById('oc-orb'),
  newBtn: document.getElementById('oc-new-btn'),
  drawerToggle: document.getElementById('oc-drawer-toggle'),
  pill: document.getElementById('oc-pill'),
  popover: document.getElementById('oc-popover'),
  popTitle: document.getElementById('oc-pop-title'),
  popNew: document.getElementById('oc-pop-new'),
  popSessions: document.getElementById('oc-pop-sessions'),
  popProfiles: document.getElementById('oc-pop-profiles'),
  popExpand: document.getElementById('oc-pop-expand'),
  modelPopover: document.getElementById('oc-model-popover'),
  title: document.getElementById('oc-title'),
  meta: document.getElementById('oc-meta'),
  barInfo: document.getElementById('oc-bar-info'),
  barLabel: document.getElementById('oc-bar-label'),
  feed: document.getElementById('oc-feed'),
  empty: document.getElementById('oc-empty'),
  status: document.getElementById('oc-status'),
  input: document.getElementById('oc-input'),
  send: document.getElementById('oc-send'),
  stop: document.getElementById('oc-stop'),
};

const S = {
  tabId: '',
  title: '新会话',
  model: '',
  theme: 'light',
  running: false,
  turnRunning: false,  // 只认主进程下发的回合态：连接轨呼吸的唯一依据
  items: [],        // { kind:'user'|'ai'|'tool'|'error'|'approval', ... }
  ready: false,     // bootstrap 完成前不接受输入
  drawerCollapsed: false,
  manualCollapse: false,
};

function applyDrawerCollapsed(collapsed) {
  S.drawerCollapsed = !!collapsed;
  document.body.dataset.drawerCollapsed = S.drawerCollapsed ? 'true' : 'false';
}

/** 回合态唯一入口。bootstrap / sync / state 都由主进程给快照，
 *  渲染层不根据本地事件流自造状态机 —— 否则小窗点开时机的不同会让
 *  连接轨和球上的 busy 弧对不上。 */
function applyTurnState(running) {
  S.turnRunning = !!running;
  document.body.dataset.running = S.turnRunning ? 'true' : 'false';
}

/* ---------------- 渲染 ---------------- */

let raf = 0;
/** 合帧：流式 delta 一秒可能上百条，逐条重建 DOM 会抖 */
function render() {
  if (raf) return;
  raf = requestAnimationFrame(() => { raf = 0; paint(); });
}

function nearBottom() {
  const f = els.feed;
  return f.scrollHeight - f.scrollTop - f.clientHeight < 56;
}

/** 轻量安全 Markdown：围栏代码块 / 行内 code / 粗体 / 链接 / 列表，全部经 DOM 节点写入。 */
function appendInline(parent, text) {
  const re = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\))/g;
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
    const tok = m[0];
    if (tok.startsWith('`')) {
      const c = document.createElement('code');
      c.textContent = tok.slice(1, -1);
      parent.appendChild(c);
    } else if (tok.startsWith('**')) {
      const b = document.createElement('strong');
      b.textContent = tok.slice(2, -2);
      parent.appendChild(b);
    } else {
      const a = document.createElement('a');
      a.textContent = m[2];
      a.href = m[3];
      a.target = '_blank';
      a.rel = 'noopener';
      parent.appendChild(a);
    }
    last = re.lastIndex;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}
function renderText(el, text) {
  const src = String(text == null ? '' : text);
  src.split(/```/).forEach((part, i) => {
    if (i % 2 === 1) {
      const pre = document.createElement('pre');
      pre.textContent = part.replace(/^[A-Za-z0-9_+-]*\n/, '').replace(/\n$/, '');
      el.appendChild(pre);
      return;
    }
    if (!part) return;
    const lines = part.split('\n');
    let listEl = null;
    const flushList = () => { if (listEl) { el.appendChild(listEl); listEl = null; } };
    lines.forEach((line, li) => {
      const ul = line.match(/^\s*[-*]\s+(.+)$/);
      const ol = !ul && line.match(/^\s*\d+[.)]\s+(.+)$/);
      if (ul || ol) {
        const tag = ul ? 'ul' : 'ol';
        if (!listEl || listEl.tagName.toLowerCase() !== tag) { flushList(); listEl = document.createElement(tag); }
        const item = document.createElement('li');
        appendInline(item, (ul || ol)[1]);
        listEl.appendChild(item);
        return;
      }
      flushList();
      if (li > 0 && !lines[li - 1].match(/^\s*(?:[-*]|\d+[.)])\s+/)) el.appendChild(document.createTextNode('\n'));
      appendInline(el, line);
    });
    flushList();
  });
}

function typingNode() {
  const wrap = document.createElement('span');
  wrap.className = 'oc-typing';
  wrap.appendChild(document.createElement('i'));
  wrap.appendChild(document.createElement('i'));
  wrap.appendChild(document.createElement('i'));
  return wrap;
}

function approvalNode(it) {
  const card = document.createElement('div');
  card.className = 'oc-approval';
  const head = document.createElement('div');
  head.className = 'oc-approval-head';
  head.textContent = '需要确认：' + (it.tool || '工具调用');
  card.appendChild(head);

  const cmd = document.createElement('div');
  cmd.className = 'oc-approval-cmd';
  cmd.textContent = String(it.command || '').slice(0, 600) || '（无命令预览）';
  card.appendChild(cmd);

  if (it.choice) {
    const done = document.createElement('div');
    done.className = 'oc-approval-done';
    done.textContent = it.choice !== 'deny' ? '已允许该操作' : '已拒绝该操作';
    card.appendChild(done);
    return card;
  }

  const row = document.createElement('div');
  row.className = 'oc-approval-row';
  const deny = document.createElement('button');
  deny.type = 'button';
  deny.textContent = '拒绝';
  deny.addEventListener('click', () => decide(it, 'deny'));
  const allow = document.createElement('button');
  allow.type = 'button';
  allow.className = 'oc-allow';
  allow.textContent = '允许';
  allow.addEventListener('click', () => decide(it, 'approve'));
  row.appendChild(deny);
  row.appendChild(allow);
  card.appendChild(row);
  return card;
}

function nodeOf(it, retryPrompt) {
  const row = document.createElement('div');

  if (it.kind === 'approval') return approvalNode(it);

  if (it.kind === 'tool') {
    row.className = 'oc-msg is-tool' + (it.state === 'running' ? '' : it.isError ? ' is-error' : ' is-done');
    const body = document.createElement('div');
    body.className = 'oc-body';
    const dot = document.createElement('span');
    dot.className = 'oc-tool-dot';
    const label = document.createElement('span');
    label.textContent = (it.name || '工具') + (it.state === 'running' ? ' · 运行中' : '');
    body.appendChild(dot);
    body.appendChild(label);
    row.appendChild(body);
    return row;
  }

  const body = document.createElement('div');
  body.className = 'oc-body';

  if (it.kind === 'error') {
    row.className = 'oc-msg is-error';
    body.textContent = String(it.text || '出错了');
    row.appendChild(body);
    return row;
  }

  if (it.kind === 'user') {
    row.className = 'oc-msg is-user';
    body.textContent = String(it.text || '');
    row.appendChild(body);
    if (it.text) row.appendChild(footRowNode(it, ''));
    return row;
  }

  row.className = 'oc-msg is-ai';
  const aiRow = document.createElement('div');
  aiRow.className = 'oc-ai-row';
  const avatar = document.createElement('span');
  avatar.className = 'oc-ai-avatar';
  avatar.setAttribute('aria-hidden', 'true');
  const avatarImg = document.createElement('img');
  avatarImg.className = 'oc-ai-avatar-img';
  avatarImg.src = 'assets/hermes-logo.png';
  avatarImg.alt = '';
  avatarImg.draggable = false;
  avatar.appendChild(avatarImg);
  const aiCol = document.createElement('div');
  aiCol.className = 'oc-ai-col';
  if (!it.text && !it.done) body.appendChild(typingNode());
  else renderText(body, it.text);
  aiCol.appendChild(body);
  if (it.done && it.text) aiCol.appendChild(footRowNode(it, retryPrompt));
  aiRow.appendChild(avatar);
  aiRow.appendChild(aiCol);
  row.appendChild(aiRow);
  return row;
}

function fmtClock(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n < 1e12 ? n * 1000 : n);
  if (Number.isNaN(d.getTime())) return '';
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function fmtTok(n) {
  return n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n);
}

function estTokens(it) {
  if (it.tokens > 0) return { n: it.tokens, est: false };
  const txt = String(it.text || '');
  if (!txt) return null;
  const cjk = (txt.match(/[\u4e00-\u9fff]/g) || []).length;
  const rest = txt.length - cjk;
  return { n: Math.max(1, Math.round(cjk / 1.3 + rest / 3.8)), est: true };
}

function makeSvg(viewBox, fn) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.35');
  svg.setAttribute('aria-hidden', 'true');
  fn(svg, (tag, attrs) => {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.appendChild(el);
    return el;
  });
  return svg;
}

function copySvgNode() {
  return makeSvg('0 0 16 16', (svg, add) => {
    add('rect', { x: '1.52', y: '4.07', width: '10.39', height: '10.39', rx: '2' });
    add('path', {
      d: 'M11.98 1.53C13.36 1.53 14.48 2.65 14.48 4.03V9.43C14.48 10.38 13.95 11.2 13.18 11.62V10.33C13.37 10.08 13.48 9.77 13.48 9.43V4.03C13.48 3.2 12.81 2.53 11.98 2.53H6.58C6.28 2.53 6 2.62 5.76 2.78H4.42C4.86 2.03 5.66 1.53 6.58 1.53H11.98Z',
      fill: 'currentColor', stroke: 'none',
    });
  });
}

function retrySvgNode() {
  return makeSvg('0 0 16 16', (svg, add) => {
    add('path', { d: 'M14.5 8A6.5 6.5 0 1 1 13 3.6L14.5 5.1', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    add('path', { d: 'M14.5 1.5V5.1H10.9', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  });
}

function dbSvgNode() {
  return makeSvg('0 0 16 16', (svg, add) => {
    add('ellipse', { cx: '8', cy: '3.8', rx: '6', ry: '2.7' });
    add('path', { d: 'M2 3.8V11.8C2 13.3 4.7 14.8 8 14.8C11.3 14.8 14 13.3 14 11.8V3.8' });
    add('path', { d: 'M2 7.8C2 9.3 4.7 10.8 8 10.8C11.3 10.8 14 9.3 14 7.8' });
  });
}

function footRowNode(it, retryPrompt) {
  const foot = document.createElement('div');
  foot.className = 'oc-foot-row';

  const acts = document.createElement('span');
  acts.className = 'oc-msg-actions';
  acts.setAttribute('role', 'group');
  acts.setAttribute('aria-label', '消息操作');

  const cp = document.createElement('button');
  cp.type = 'button';
  cp.className = 'oc-msg-act';
  cp.title = '复制这条消息';
  cp.setAttribute('aria-label', '复制');
  cp.appendChild(copySvgNode());
  cp.addEventListener('click', (event) => {
    event.stopPropagation();
    navigator.clipboard.writeText(String(it.text || '')).then(() => {
      cp.replaceChildren(checkSvg());
      cp.classList.add('is-copied');
      setTimeout(() => {
        cp.classList.remove('is-copied');
        cp.replaceChildren(copySvgNode());
      }, 1200);
    }).catch(() => {});
  });
  acts.appendChild(cp);

  if (it.kind === 'ai' && retryPrompt) {
    const rt = document.createElement('button');
    rt.type = 'button';
    rt.className = 'oc-msg-act';
    rt.title = '重新生成回复';
    rt.setAttribute('aria-label', '重试');
    rt.appendChild(retrySvgNode());
    rt.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!S.running && S.ready) send(retryPrompt);
    });
    acts.appendChild(rt);
  }
  foot.appendChild(acts);

  if (it.kind === 'ai') {
    const tok = estTokens(it);
    if (tok) {
      const usage = document.createElement('span');
      usage.className = 'oc-msg-usage';
      usage.title = (tok.est ? '按字符估算 · ' : '本回合用量 · ') + fmtTok(tok.n) + ' tok';
      const ico = document.createElement('span');
      ico.className = 'oc-mu-ico';
      ico.appendChild(dbSvgNode());
      const txt = document.createElement('span');
      txt.textContent = fmtTok(tok.n) + ' tok';
      usage.appendChild(ico);
      usage.appendChild(txt);
      foot.appendChild(usage);
    }
  }

  const clock = fmtClock(it.ts);
  if (clock) {
    const tm = document.createElement('time');
    tm.className = 'oc-ts';
    tm.textContent = clock;
    foot.appendChild(tm);
  }

  return foot;
}

function paint() {
  const stick = nearBottom();
  const frag = document.createDocumentFragment();
  if (!S.items.length) frag.appendChild(els.empty);
  else {
    let lastUserText = '';
    let lastAiNode = null;
    for (const it of S.items) {
      if (it.kind === 'user' && it.text) lastUserText = String(it.text);
      const node = nodeOf(it, lastUserText);
      if (it.kind === 'ai') lastAiNode = node;
      frag.appendChild(node);
    }
    if (lastAiNode) lastAiNode.classList.add('is-latest');
  }
  els.feed.replaceChildren(frag);
  if (stick) els.feed.scrollTop = els.feed.scrollHeight;

  // 主窗只在上报时给标题，而新会话的标题要等第一句话才有意义：这里自己兜一层
  if ((!S.title || S.title === '新会话') && S.items.length) {
    const first = S.items.find((i) => i.kind === 'user' && i.text);
    if (first) S.title = String(first.text).replace(/\s+/g, ' ').slice(0, 24);
  }
  els.title.textContent = S.title || '新会话';
  if (els.popTitle) els.popTitle.textContent = S.title || '新会话';
  const rootEl = document.documentElement;
  const ap = S.appearance || {};
  rootEl.setAttribute('data-theme', S.theme === 'dark' ? 'dark' : 'light');
  rootEl.setAttribute('data-preset', ap.preset || 'native');
  rootEl.setAttribute('data-intensity', String(ap.intensity || 2));
  rootEl.setAttribute('data-radius', ap.radius || 'md');
  rootEl.setAttribute('data-accent', ap.accent || 'blue');
  document.body.dataset.hasMessages = S.items.length > 0 ? 'true' : 'false';

  const running = S.running;
  els.send.hidden = running;
  els.stop.hidden = !running;
  els.send.disabled = !S.ready || !els.input.value.trim();
  syncMeta();
}

function syncMeta() {
  let stateText = '就绪';
  if (!S.ready) stateText = '连接中…';
  else if (S.running) stateText = '运行中…';
  else if (S.model) stateText = S.model;
  els.meta.textContent = stateText;
  if (els.barLabel) {
    const m = String(S.model || '').trim();
    const shortM = m.includes('/') ? m.split('/').pop() : m;
    els.barLabel.textContent = S.running ? '运行中…' : (shortM || '对话');
  }
}

function checkSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'oc-pop-check');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M3.5 8.5l3 3 6-6.5');
  svg.appendChild(p);
  return svg;
}

let popoverOpener = null;

function focusPopoverItem(pop) {
  if (!pop || pop.hidden) return;
  const items = Array.from(pop.querySelectorAll('button:not(:disabled)')).filter((el) => !el.closest('[hidden]'));
  if (!items.length) return;
  const active = items.find((el) => el.classList.contains('is-active')) || items[0];
  try { active.focus({ preventScroll: true }); } catch {}
}

function bindPopoverNav(pop) {
  if (!pop || pop._navBound) return;
  pop._navBound = true;
  pop.addEventListener('keydown', (event) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(pop.querySelectorAll('button:not(:disabled)')).filter((el) => !el.closest('[hidden]'));
    if (!items.length) return;
    const idx = items.indexOf(document.activeElement);
    let next = 0;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'ArrowDown') next = idx < 0 ? 0 : (idx + 1) % items.length;
    else next = idx < 0 ? items.length - 1 : (idx - 1 + items.length) % items.length;
    event.preventDefault();
    try { items[next].focus({ preventScroll: true }); } catch {}
  });
}

function closeAllPopovers(restoreFocus) {
  if (els.popover) els.popover.hidden = true;
  if (els.pill) els.pill.setAttribute('aria-expanded', 'false');
  if (els.modelPopover) els.modelPopover.hidden = true;
  if (restoreFocus && popoverOpener && typeof popoverOpener.focus === 'function' && popoverOpener.isConnected) {
    try { popoverOpener.focus({ preventScroll: true }); } catch {}
  }
  popoverOpener = null;
}

async function toggleSessionPopover(force) {
  if (!els.popover || !els.pill) return;
  const open = typeof force === 'boolean' ? force : els.popover.hidden;
  closeAllPopovers();
  if (!open) return;
  popoverOpener = els.pill;
  bindPopoverNav(els.popover);
  els.popover.hidden = false;
  els.pill.setAttribute('aria-expanded', 'true');
  if (els.popSessions) {
    els.popSessions.textContent = '';
    const loading = document.createElement('div');
    loading.className = 'oc-pop-empty';
    loading.textContent = '加载中…';
    els.popSessions.appendChild(loading);
  }
  try {
    const data = await api.listSessions();
    if (!els.popover || els.popover.hidden) return;
    renderSessionPopover(data || {});
    focusPopoverItem(els.popover);
  } catch {
    if (els.popSessions) {
      els.popSessions.textContent = '';
      const err = document.createElement('div');
      err.className = 'oc-pop-empty';
      err.textContent = '无法读取会话列表';
      els.popSessions.appendChild(err);
    }
  }
}

function chevSvg(cls) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.35');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M4.5 2.5L8 6l-3.5 3.5');
  svg.appendChild(p);
  return svg;
}

function renderSessionPopover(data) {
  if (els.popSessions) {
    els.popSessions.textContent = '';
    const groups = Array.isArray(data.groups) && data.groups.length
      ? data.groups
      : (Array.isArray(data.sessions) && data.sessions.length
        ? [{ id: '__other__', label: '其他会话', isProject: false, sessions: data.sessions }]
        : []);
    if (!groups.length) {
      const empty = document.createElement('div');
      empty.className = 'oc-pop-empty';
      empty.textContent = '暂无历史会话';
      els.popSessions.appendChild(empty);
    } else {
      const activeGroupIdx = groups.findIndex((g) => (g.sessions || []).some((s) => S.sessionId && s.id === S.sessionId));
      groups.forEach((g, idx) => {
        const list = Array.isArray(g.sessions) ? g.sessions : [];
        if (!list.length) return;
        const expanded = activeGroupIdx >= 0 ? idx === activeGroupIdx : idx === 0;
        const hd = document.createElement('button');
        hd.type = 'button';
        hd.className = 'oc-pop-group-btn';
        hd.setAttribute('aria-expanded', expanded ? 'true' : 'false');

        const name = document.createElement('span');
        name.className = 'oc-pop-group-name';
        name.textContent = g.isProject ? g.label : '其他会话';
        const cnt = document.createElement('span');
        cnt.className = 'oc-pop-group-count';
        cnt.textContent = String(list.length);
        hd.appendChild(name);
        hd.appendChild(cnt);
        hd.appendChild(chevSvg('oc-pop-group-chev'));

        const sub = document.createElement('div');
        sub.className = 'oc-pop-sub';
        sub.hidden = !expanded;

        hd.addEventListener('click', () => {
          const next = sub.hidden;
          sub.hidden = !next;
          hd.setAttribute('aria-expanded', next ? 'true' : 'false');
        });

        for (const s of list) {
          const btn = document.createElement('button');
          btn.type = 'button';
          const active = S.sessionId && s.id === S.sessionId;
          btn.className = 'oc-pop-item' + (active ? ' is-active' : '');
          const title = document.createElement('span');
          title.className = 'oc-pop-item-title';
          title.textContent = s.title || s.id;
          btn.appendChild(title);
          if (active) btn.appendChild(checkSvg());
          btn.addEventListener('click', async () => {
            closeAllPopovers();
            if (active) return;
            try {
              const r = await api.selectSession({ sessionId: s.id });
              if (r && r.ok === false) setStatus(r.error || '切换会话失败', true);
            } catch (err) {
              setStatus((err && err.message) || '切换会话失败', true);
            }
          });
          sub.appendChild(btn);
        }

        els.popSessions.appendChild(hd);
        els.popSessions.appendChild(sub);
      });
    }
  }
  if (els.popProfiles) {
    els.popProfiles.textContent = '';
    const profiles = Array.isArray(data.profiles) ? data.profiles : [];
    if (profiles.length > 1) {
      els.popProfiles.hidden = false;
      for (const name of profiles) {
        const pf = document.createElement('button');
        pf.type = 'button';
        const active = name === data.currentProfile;
        pf.className = 'oc-pop-pf' + (active ? ' is-active' : '');
        pf.textContent = name;
        pf.addEventListener('click', async () => {
          closeAllPopovers();
          if (active) return;
          try {
            const r = await api.selectSession({ profile: name });
            if (r && r.ok === false) setStatus(r.error || '切换 Profile 失败', true);
          } catch (err) {
            setStatus((err && err.message) || '切换 Profile 失败', true);
          }
        });
        els.popProfiles.appendChild(pf);
      }
    } else {
      els.popProfiles.hidden = true;
    }
  }
}

let modelPopSeq = 0;
async function toggleModelPopover(force) {
  if (!els.modelPopover) return;
  const open = typeof force === 'boolean' ? force : els.modelPopover.hidden;
  closeAllPopovers();
  if (!open) return;
  const seq = ++modelPopSeq;
  popoverOpener = els.barInfo;
  bindPopoverNav(els.modelPopover);
  els.modelPopover.hidden = false;
  els.modelPopover.textContent = '';
  const loading = document.createElement('div');
  loading.className = 'oc-pop-empty';
  loading.textContent = '加载模型中…';
  els.modelPopover.appendChild(loading);
  try {
    const data = await api.listModels();
    if (seq !== modelPopSeq || !els.modelPopover || els.modelPopover.hidden) return;
    els.modelPopover.textContent = '';
    const models = Array.isArray(data && data.models) ? data.models : [];
    const current = (data && data.current) || S.model || '';
    if (!models.length) {
      const empty = document.createElement('div');
      empty.className = 'oc-pop-empty';
      empty.textContent = '暂无可用模型';
      els.modelPopover.appendChild(empty);
      return;
    }
    for (const m of models) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = m.key === current;
      btn.className = 'oc-pop-item' + (active ? ' is-active' : '');
      const title = document.createElement('span');
      title.className = 'oc-pop-item-title';
      title.textContent = m.name || m.key;
      btn.appendChild(title);
      if (m.tag) {
        const tag = document.createElement('span');
        tag.className = 'oc-pop-item-tag';
        tag.textContent = m.tag;
        btn.appendChild(tag);
      }
      if (active) btn.appendChild(checkSvg());
      btn.addEventListener('click', async () => {
        closeAllPopovers();
        try {
          const r = await api.setModel(m.key, m.provider || '');
          if (r && r.ok === false) { setStatus(r.error || '切换模型失败', true); return; }
          S.model = m.key;
          syncMeta();
          setStatus('模型 → ' + (m.provider ? `${m.provider} / ${m.key}` : m.key));
        } catch (err) {
          setStatus((err && err.message) || '切换模型失败', true);
        }
      });
      els.modelPopover.appendChild(btn);
    }
    focusPopoverItem(els.modelPopover);
  } catch {
    if (seq === modelPopSeq && els.modelPopover && !els.modelPopover.hidden) {
      els.modelPopover.textContent = '';
      const err = document.createElement('div');
      err.className = 'oc-pop-empty';
      err.textContent = '无法读取模型列表';
      els.modelPopover.appendChild(err);
    }
  }
}

let statusTimer = null;
function setStatus(text, isError) {
  if (!text) {
    els.status.hidden = true;
    document.body.dataset.hasStatus = 'false';
    return;
  }
  els.status.textContent = text;
  els.status.classList.toggle('is-error', !!isError);
  els.status.hidden = false;
  document.body.dataset.hasStatus = 'true';
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    statusTimer = null;
    if (!S.running) {
      els.status.hidden = true;
      document.body.dataset.hasStatus = 'false';
    }
  }, 4000);
}

/* ---------------- 数据 ---------------- */

function bump() { render(); }

function pushItem(it) { S.items.push(it); bump(); }

function lastAi() {
  for (let i = S.items.length - 1; i >= 0; i--) {
    const it = S.items[i];
    if (it.kind === 'ai') return it;
    if (it.kind === 'user') return null;
  }
  return null;
}

/* v0.23.0 起 thinking.delta 是「等待提示」而不是推理：
   ⏳ waiting on … / ⚙ processing prompt 这类可以进状态行，
   颜文字 spinner 一律丢弃 —— 它不是能被展示的内容（主窗口同一套规则）。 */
const RE_PROVIDER_WAIT = /^(?:⏳|⚠|↻|⚙)\s*(?:(?:still\s+)?waiting on|loading|processing prompt|no (?:output|response)|model returned|rate limited|provider (?:overloaded|temporarily unavailable))/i;
function providerWaitText(text) {
  const v = String(text == null ? '' : text).trim();
  return RE_PROVIDER_WAIT.test(v) ? v : '';
}

function onEvent(evt) {
  if (!evt) return;
  switch (evt.type) {
    case 'text': {
      let last = lastAi();
      if (!last || last.done) { last = { kind: 'ai', text: '', done: false, ts: Date.now() }; S.items.push(last); }
      last.text += String(evt.text || '');
      S.running = true;
      bump();
      break;
    }
    case 'thinking': {
      // 小窗不铺推理正文（380px 塞不下），只在状态行示意
      S.running = true;
      setStatus('思考中…');
      break;
    }
    case 'thinking_wait': {
      const wait = providerWaitText(evt.text);
      if (wait) setStatus(wait);
      break;
    }
    case 'tool_use': {
      const last = lastAi();
      if (last && !last.done) last.done = true;
      pushItem({ kind: 'tool', name: evt.name || '工具', state: 'running', isError: false });
      setStatus('执行 ' + (evt.name || '工具') + '…');
      break;
    }
    case 'tool_result': {
      for (let i = S.items.length - 1; i >= 0; i--) {
        const it = S.items[i];
        if (it.kind === 'tool' && it.state === 'running') {
          it.state = 'done';
          it.isError = !!evt.is_error;
          break;
        }
      }
      bump();
      break;
    }
    case 'notice': {
      if (evt.text) setStatus(String(evt.text).slice(0, 120), true);
      break;
    }
    case 'system': {
      if (evt.model) { S.model = evt.model; syncMeta(); }
      break;
    }
    case 'error': {
      S.running = false;
      const last = lastAi();
      if (last && !last.done) {
        if (!last.text) {
          const idx = S.items.indexOf(last);
          if (idx >= 0) S.items.splice(idx, 1);
        } else {
          last.done = true;
        }
      }
      pushItem({ kind: 'error', text: String(evt.text || '出错了') });
      setStatus('');
      break;
    }
    case 'interim': {
      const txt = String(evt.text || '');
      if (txt) {
        const last = lastAi();
        if (last && !last.done) {
          if (!last.text) last.text = txt;
          last.done = true;
        } else {
          pushItem({ kind: 'ai', text: txt, done: true, ts: Date.now() });
        }
        bump();
      }
      break;
    }
    case 'result': {
      const last = lastAi();
      const failed = evt.exit_code !== 0 && !!evt.error;
      if (last && !last.done) {
        if (!last.text && evt.text) last.text = String(evt.text);
        if (failed && !last.text) {
          const idx = S.items.indexOf(last);
          if (idx >= 0) S.items.splice(idx, 1);
        } else {
          last.done = true;
          last.ts = last.ts || Date.now();
        }
      } else if (!last && evt.text) {
        pushItem({ kind: 'ai', text: String(evt.text), done: true, ts: Date.now() });
      }
      if (failed) {
        pushItem({ kind: 'error', text: String(evt.error || '请求失败') });
      }
      S.running = false;
      setStatus('');
      bump();
      break;
    }
    default: break;
  }
}

/* ---------------- 发送 / 停止 / 审批 ---------------- */

function autoGrow() {
  const el = els.input;
  if (!el.value) {
    el.style.height = '';
    return;
  }
  el.style.height = 'auto';
  el.style.height = Math.min(84, el.scrollHeight) + 'px';
}

let draftTimer = null;
function saveDraft() {
  if (draftTimer) return;
  draftTimer = setTimeout(() => {
    draftTimer = null;
    try { api.draft(els.input.value); } catch { /* ignore */ }
  }, 300);
}

async function send(overrideText) {
  const text = typeof overrideText === 'string'
    ? overrideText.replace(/\s+$/, '')
    : els.input.value.replace(/\s+$/, '');
  if (!text || S.running || !S.ready) return;

  if (typeof overrideText !== 'string') {
    els.input.value = '';
    autoGrow();
    els.send.disabled = true;
  }
  pushItem({ kind: 'user', text, ts: Date.now() });
  S.manualCollapse = false;
  applyDrawerCollapsed(false);
  const placeholder = { kind: 'ai', text: '', done: false, ts: Date.now() };
  S.items.push(placeholder);
  S.running = true;
  setStatus('已发送，等待回复…');
  bump();

  try {
    const r = await api.send(text);
    if (r && r.ok === false) throw new Error(r.error || '发送失败');
    if (r && typeof r.running === 'boolean') { S.running = r.running; applyTurnState(r.running); }
    bump();
  } catch (err) {
    // 发送失败：撤掉占位气泡，换成错误卡，别让三点动画一直转
    const i = S.items.indexOf(placeholder);
    if (i >= 0) S.items.splice(i, 1);
    S.running = false;
    applyTurnState(false);
    pushItem({ kind: 'error', text: '发送失败：' + ((err && err.message) || err) });
    setStatus('发送失败', true);
  }
}

function decide(it, choice) {
  if (!it || it.choice) return;
  it.choice = choice === 'deny' ? 'deny' : 'approve';
  bump();
  Promise.resolve(api.approve(it.requestId, choice)).then((r) => {
    if (r && r.ok === false) {
      it.choice = 'deny';
      setStatus(r.error || '审批已超时或已处理', true);
      bump();
    }
  }).catch(() => {});
}

function stop() {
  if (!S.running) return;
  S.running = false;
  applyTurnState(false);
  try { api.abort(); } catch { /* ignore */ }
  setStatus('已停止（再按 Esc 收起）');
  bump();
}

/* ---------------- 绑定 ---------------- */

els.input.addEventListener('input', () => {
  autoGrow();
  els.send.disabled = !els.input.value.trim();
  saveDraft();
});

function handleEscape() {
  if ((els.popover && !els.popover.hidden) || (els.modelPopover && !els.modelPopover.hidden)) {
    closeAllPopovers(true);
    return;
  }
  if (S.running) {
    stop();
    setStatus('已停止（再按 Esc 收起）', true);
  } else {
    api.close();
  }
}

function isExpandShortcut(event) {
  return Boolean(
    event
    && event.altKey
    && event.shiftKey
    && !event.metaKey
    && !event.ctrlKey
    && (event.code === 'KeyJ' || (typeof event.key === 'string' && event.key.toLowerCase() === 'j'))
  );
}

els.input.addEventListener('keydown', (event) => {
  if (isExpandShortcut(event)) {
    event.preventDefault();
    event.stopPropagation();
    closeAllPopovers();
    api.expand();
    return;
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    send();
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    handleEscape();
  }
});

els.send.addEventListener('click', send);
els.stop.addEventListener('click', stop);
const closeBtn = document.getElementById('oc-close');
if (closeBtn) closeBtn.addEventListener('click', (event) => { event.stopPropagation(); api.close(); });
document.getElementById('oc-expand').addEventListener('click', (event) => { event.stopPropagation(); api.expand(); });

/* 融合小球交互：单击收起回桌面悬浮球，按住拖动整条融合输入框并实时同步球位 */
if (els.orbBtn) {
  const ORB_DRAG_THRESHOLD = 4;
  let dragState = null;
  let dragRaf = 0;
  let pendingPos = null;

  const flushDrag = () => {
    dragRaf = 0;
    if (pendingPos && api.drag) {
      api.drag(pendingPos.x, pendingPos.y);
      pendingPos = null;
    }
  };

  els.orbBtn.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    els.orbBtn.setPointerCapture(event.pointerId);
    dragState = {
      id: event.pointerId,
      sx: event.screenX,
      sy: event.screenY,
      wx: window.screenX,
      wy: window.screenY,
      moved: false,
    };
  });

  els.orbBtn.addEventListener('pointermove', (event) => {
    if (!dragState || event.pointerId !== dragState.id) return;
    const dx = event.screenX - dragState.sx;
    const dy = event.screenY - dragState.sy;
    if (!dragState.moved && Math.hypot(dx, dy) >= ORB_DRAG_THRESHOLD) {
      dragState.moved = true;
      closeAllPopovers();
    }
    if (dragState.moved) {
      pendingPos = { x: dragState.wx + dx, y: dragState.wy + dy };
      if (!dragRaf) dragRaf = requestAnimationFrame(flushDrag);
    }
  });

  const finishOrbPointer = (event, cancelled) => {
    if (!dragState || event.pointerId !== dragState.id) return;
    const st = dragState;
    dragState = null;
    try { els.orbBtn.releasePointerCapture(event.pointerId); } catch {}
    if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; }
    if (st.moved) {
      if (pendingPos && api.drag) {
        api.drag(pendingPos.x, pendingPos.y);
        pendingPos = null;
      }
      if (api.dragEnd) api.dragEnd();
    } else if (!cancelled) {
      api.close();
    }
  };

  els.orbBtn.addEventListener('pointerup', (event) => finishOrbPointer(event, false));
  els.orbBtn.addEventListener('pointercancel', (event) => finishOrbPointer(event, true));
  els.orbBtn.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      api.close();
    }
  });
}
if (els.drawerToggle) els.drawerToggle.addEventListener('click', (event) => {
  event.stopPropagation();
  const next = !S.drawerCollapsed;
  S.manualCollapse = next;
  applyDrawerCollapsed(next);
});
if (els.newBtn) els.newBtn.addEventListener('click', async () => {
  closeAllPopovers();
  try {
    const r = await api.selectSession({ isNew: true });
    if (r && r.ok === false) setStatus(r.error || '新建会话失败', true);
  } catch (err) {
    setStatus((err && err.message) || '新建会话失败', true);
  }
  try { els.input.focus(); } catch {}
});
if (els.pill) els.pill.addEventListener('click', (event) => { event.stopPropagation(); toggleSessionPopover(); });
if (els.barInfo) els.barInfo.addEventListener('click', (event) => { event.stopPropagation(); toggleModelPopover(); });
if (els.popNew) els.popNew.addEventListener('click', async () => {
  closeAllPopovers();
  try {
    const r = await api.selectSession({ isNew: true });
    if (r && r.ok === false) setStatus(r.error || '新建会话失败', true);
  } catch (err) {
    setStatus((err && err.message) || '新建会话失败', true);
  }
});
if (els.popExpand) els.popExpand.addEventListener('click', () => { closeAllPopovers(); api.expand(); });
document.addEventListener('click', (event) => {
  if (els.popover && !els.popover.hidden && !els.popover.contains(event.target) && (!els.pill || !els.pill.contains(event.target))) {
    closeAllPopovers();
  }
  if (els.modelPopover && !els.modelPopover.hidden && !els.modelPopover.contains(event.target) && (!els.barInfo || !els.barInfo.contains(event.target))) {
    closeAllPopovers();
  }
});

document.addEventListener('keydown', (event) => {
  if (isExpandShortcut(event)) {
    event.preventDefault();
    event.stopPropagation();
    closeAllPopovers();
    api.expand();
    return;
  }
  if (event.key === 'Escape') { event.preventDefault(); handleEscape(); }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'w') { event.preventDefault(); api.close(); }
});

document.addEventListener('dragstart', (event) => event.preventDefault());

api.onEvent(onEvent);

api.onApproval((req) => {
  if (!req || !req.requestId) return;
  pushItem({
    kind: 'approval',
    requestId: req.requestId,
    tool: req.tool || '工具调用',
    command: req.command || '',
  });
  setStatus('有操作待确认', true);
});

api.onApprovalResolved((p) => {
  if (!p || !p.requestId) return;
  const it = S.items.find((x) => x.kind === 'approval' && x.requestId === p.requestId);
  if (it && !it.choice) { it.choice = p.choice === 'deny' ? 'deny' : 'approve'; bump(); }
});

function syncHudWidth() {
  const w = Math.max(320, (window.innerWidth || 612) - 32);
  document.documentElement.style.setProperty('--hud-w', `${w}px`);
}
syncHudWidth();
window.addEventListener('resize', syncHudWidth);

let openAnimTimer = null;
function triggerEnterAnim() {
  syncHudWidth();
  document.body.dataset.closing = 'false';
  document.body.dataset.entering = 'true';
  document.body.classList.remove('is-opening');
  if (openAnimTimer) { clearTimeout(openAnimTimer); openAnimTimer = null; }
  void document.body.offsetWidth;
  document.body.classList.add('is-opening');
  openAnimTimer = setTimeout(() => {
    openAnimTimer = null;
    document.body.classList.remove('is-opening');
  }, 360);
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      document.body.dataset.entering = 'false';
    });
  });
}

api.onState((p) => {
  if (!p) return;
  if (p.side) applySide(p.side);
  if (p.dir) applyDir(p.dir);
  if (p.attachSide) applyAttachSide(p.attachSide);
  if (p.fontSize) applyFontSize(p.fontSize);
  if (typeof p.closing === 'boolean') {
    if (p.closing) {
      syncHudWidth();
      if (openAnimTimer) { clearTimeout(openAnimTimer); openAnimTimer = null; }
      document.body.classList.remove('is-opening');
      closeAllPopovers();
    }
    document.body.dataset.closing = p.closing ? 'true' : 'false';
  }
  if (typeof p.drawerCollapsed === 'boolean') {
    if (p.fromBlur) {
      applyDrawerCollapsed(true);
    } else if (p.fromFocus) {
      if (!S.manualCollapse) applyDrawerCollapsed(false);
    } else {
      S.manualCollapse = p.drawerCollapsed;
      applyDrawerCollapsed(p.drawerCollapsed);
    }
  }
  if (p.opening) triggerEnterAnim();
  if (typeof p.running === 'boolean') {
    S.running = p.running;
    applyTurnState(p.running);
    if (!p.running) {
      const last = lastAi();
      if (last && !last.done) {
        if (!last.text) {
          const idx = S.items.lastIndexOf(last);
          if (idx >= 0) S.items.splice(idx, 1);
        } else {
          last.done = true;
        }
      }
    }
    setStatus('');
  }
  bump();
});

/** 主进程按 HUD 悬浮条与面板的实时坐标算方位：面板被拖到悬浮条的另一侧时要跟着翻 */
function applySide(side) {
  document.body.dataset.side = (side === 'left' || side === 'right' || side === 'top' || side === 'bottom') ? side : 'bottom';
}
/** 屏幕上半部分向下拉抽屉（down），下半部分向上拉抽屉（up） */
function applyDir(dir) {
  document.body.dataset.dir = dir === 'up' ? 'up' : 'down';
}
function applyAttachSide(attach) {
  document.body.dataset.attach = attach === 'left' ? 'left' : 'right';
}
function applyFontSize(fs) {
  const n = Number(fs);
  if (Number.isFinite(n) && n >= 15 && n <= 22) document.body.style.fontSize = `${n}px`;
}

/** 主进程每次「点球 / ⌥⇧H」把面板亮出来都会发这条：光标直接落进输入框，
 *  并把插入点放到草稿末尾（不选中，避免误覆盖）——用户不用再点一下才能打字。 */
api.onFocus(() => {
  try {
    els.input.focus();
    const n = els.input.value.length;
    els.input.setSelectionRange(n, n);
  } catch { /* 面板正在销毁 */ }
});

api.onSync((p) => {
  if (!p) return;
  if (p.side) applySide(p.side);
  if (p.dir) applyDir(p.dir);
  if (p.attachSide) applyAttachSide(p.attachSide);
  if (p.fontSize) applyFontSize(p.fontSize);
  if (p.theme) S.theme = p.theme;
  if (p.appearance && typeof p.appearance === 'object') S.appearance = p.appearance;
  if (p.title) S.title = p.title;
  if (p.model) S.model = p.model;
  if (typeof p.running === 'boolean') { S.running = p.running; applyTurnState(p.running); }
  // 主窗那边的会话换了（或主窗新加载了历史）：整块换掉。
  // 两种情况都要换：本地面板是空的（第一次打开 / 刚收起过），或者回合已经结束。
  // 唯独「本地正在流式输出」时不能换，那会把刚收到的半截回复冲掉。
  const tabChanged = Boolean(
    (p.tabId && p.tabId !== S.tabId) ||
    (p.sessionId && p.sessionId !== S.sessionId)
  );
  if (Array.isArray(p.messages) && (tabChanged || !S.running || !S.items.length)) {
    hydrate(p.messages, S.running);
    S.tabId = p.tabId || S.tabId;
    S.sessionId = p.sessionId || null;
  }
  mergeApprovals(p.approvals);
  bump();
});

function mergeApprovals(list) {
  if (!Array.isArray(list) || !list.length) return;
  for (const req of list) {
    if (!req || !req.requestId) continue;
    if (S.items.some((x) => x.kind === 'approval' && x.requestId === req.requestId)) continue;
    S.items.push({
      kind: 'approval',
      requestId: req.requestId,
      tool: req.tool || '工具调用',
      command: req.command || '',
    });
  }
}

/** 把主窗快照铺进面板：最后一条助手消息在回合未结束时保持 done=false，
 *  这样紧接着到达的 delta 会续写同一条，而不是另起一段。 */
function hydrate(messages, running) {
  const arr = Array.isArray(messages) ? messages : [];
  S.items = arr.map((m, i) => ({
    kind: m && m.role === 'user' ? 'user' : 'ai',
    text: String((m && m.text) || ''),
    done: i === arr.length - 1 ? !running : true,
    ts: Number(m && m.ts) || 0,
    tokens: Number(m && m.tokens) || 0,
    turnMs: Number(m && m.turnMs) || 0,
  }));
}

(async function boot() {
  try {
    const b = await api.bootstrap();
    if (b) {
      applySide(b.side);
      applyDir(b.dir);
      if (b.attachSide) applyAttachSide(b.attachSide);
      if (b.fontSize) applyFontSize(b.fontSize);
      S.tabId = b.tabId || '';
      S.sessionId = b.sessionId || null;
      S.title = b.title || '新会话';
      S.model = b.model || '';
      S.theme = b.theme === 'dark' ? 'dark' : 'light';
      S.appearance = b.appearance && typeof b.appearance === 'object' ? b.appearance : {};
      S.running = !!b.running;
      applyTurnState(S.running);
      hydrate(b.messages, S.running);
      mergeApprovals(b.approvals);
      if (b.draft) els.input.value = b.draft;
    }
  } catch (err) {
    pushItem({ kind: 'error', text: '无法连接主进程：' + ((err && err.message) || err) });
  }
  S.ready = true;
  autoGrow();
  paint();
  triggerEnterAnim();
  setTimeout(() => { try { els.input.focus(); } catch { /* ignore */ } }, 60);
})();
