'use strict';
/* ═══════════ Group Chat（官方 Hosted Rooms 多 Profile 协作群聊） ═══════════ */

const GRP_COLORS = ['#4d6bfe', '#0f766e', '#7c3aed', '#c2410c', '#0369a1', '#be185d'];
const GRP_ROUTING_LABELS = { everyone: '全员讨论', lead: '主控协调', auto: '自动路由' };
const GRP_ROUTING_SHORT = { everyone: '全员', lead: '主控', auto: '自动' };

const GRP = {
  caps: null,
  rooms: [],
  activeRoomId: '',
  room: null,
  context: { purpose: '', notes: '', routing: 'everyone', leadMemberId: '' },
  driverStatus: null,
  events: [],
  cursor: 0,
  search: '',
  drawerOpen: false,
  disbandConfirm: false,
  createOpen: false,
  createSelected: [],
  createRouting: 'everyone',
  sending: false,
  loadingRooms: false,
  loadingRoom: false,
  lastSendAt: 0,
  pollTimer: null,
  epoch: 0,
  roomEpoch: 0,
  mentionOpen: false,
  mentionItems: [],
  mentionIdx: 0,
  mentionStart: -1,
  profileModels: {},
  modelModal: {
    open: false,
    targets: [],
    activeProfile: '',
    loading: false,
    saving: false,
    options: null,
    selectedProvider: '',
    selectedModel: '',
    pendingConfirm: null,
    reqSeq: 0,
  },
  initialized: false,
};

function grpShortModel(info) {
  const m = info && info.model ? String(info.model) : '';
  if (!m) return '';
  const parts = m.split('/');
  return parts[parts.length - 1] || m;
}

function grpFormatModelLabel(info) {
  if (!info || !info.model) return '未配置默认模型';
  return info.provider ? `${info.provider} · ${info.model}` : info.model;
}

async function grpLoadProfileModelSummary(profiles) {
  if (typeof api.groupsProfileModels !== 'function') return;
  const list = [...new Set((Array.isArray(profiles) ? profiles : []).filter(Boolean))];
  if (!list.length) return;
  try {
    const res = await api.groupsProfileModels({ profiles: list });
    if (res && res.ok && res.profiles && typeof res.profiles === 'object') {
      GRP.profileModels = { ...GRP.profileModels, ...res.profiles };
      grpRenderStage();
      if (GRP.createOpen) grpRenderCreateModal();
    }
  } catch { /* 非阻塞 */ }
}

function grpColorFor(key) {
  const s = String(key || '');
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = ((h * 31) + s.charCodeAt(i)) >>> 0;
  return GRP_COLORS[h % GRP_COLORS.length];
}

function grpInitial(label) {
  const s = String(label || '?').trim().replace(/^@+/, '');
  return s ? s.slice(0, 1).toUpperCase() : '?';
}

function grpFmtTime(ts) {
  const n = Number(ts || 0);
  if (!n) return '';
  const ms = n > 1e12 ? n : n * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (d.toDateString() === now.toDateString()) return `${hh}:${mm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

function grpMemberMap(room) {
  const map = new Map();
  const list = (room && Array.isArray(room.members)) ? room.members : [];
  for (const m of list) {
    if (!m) continue;
    if (m.memberId) map.set(m.memberId, m);
    if (m.profile) map.set(m.profile, m);
    if (m.handle) map.set(m.handle, m);
  }
  return map;
}

function grpSetNavActive(on) {
  const b1 = $('#btn-groups');
  const b2 = $('#btn-groups-ir');
  if (b1) b1.classList.toggle('active', !!on);
  if (b2) b2.classList.toggle('active', !!on);
}

function grpStopPolling() {
  if (GRP.pollTimer) {
    clearTimeout(GRP.pollTimer);
    GRP.pollTimer = null;
  }
}

function grpPollIntervalMs() {
  const ds = GRP.driverStatus;
  const active = Boolean(ds && (ds.working || ds.blocked)) || (Date.now() - GRP.lastSendAt < 8000);
  return active ? 700 : 4000;
}

function grpSchedulePoll() {
  grpStopPolling();
  const page = $('#groups-page');
  if (!page || page.hidden || document.hidden) return;
  GRP.pollTimer = setTimeout(async () => {
    GRP.pollTimer = null;
    if (!page || page.hidden || document.hidden) return;
    if (GRP.activeRoomId) {
      await grpSyncActiveRoom({ quiet: true });
    } else {
      await grpLoadRooms({ quiet: true });
    }
    grpSchedulePoll();
  }, grpPollIntervalMs());
}

function showGroupsPage(force) {
  const page = $('#groups-page');
  if (!page) return;
  if (!page.hidden && !force) {
    closeGroupsPage();
    return;
  }
  document.querySelectorAll('.subpage').forEach((pg) => {
    if (pg === page) return;
    if (pg.id === 'gateway-page') { try { closeGatewayPage(); } catch {} }
    else if (pg.id === 'kanban-page') { try { closeKanbanPage(); } catch {} }
    else pg.hidden = true;
  });
  try { toggleSettings(false); } catch {}
  try { togglePalette(false); } catch {}
  page.hidden = false;
  grpSetNavActive(true);
  grpLoadInitial();
  grpSchedulePoll();
}

function closeGroupsPage() {
  const page = $('#groups-page');
  if (!page) return;
  grpCloseMention();
  grpCloseModelModal();
  grpCloseCreateModal();
  GRP.disbandConfirm = false;
  page.hidden = true;
  grpSetNavActive(false);
  grpStopPolling();
  GRP.epoch += 1;
  GRP.roomEpoch += 1;
}

async function grpLoadInitial() {
  const ep = ++GRP.epoch;
  GRP.loadingRooms = true;
  grpRenderSidebar();
  try {
    const [capsRes, listRes] = await Promise.all([
      typeof api.groupsCapabilities === 'function'
        ? api.groupsCapabilities().catch((e) => ({ ok: false, error: e.message }))
        : Promise.resolve({ ok: false, error: '群聊通道不可用' }),
      typeof api.groupsList === 'function'
        ? api.groupsList({ limit: 200 }).catch((e) => ({ ok: false, error: e.message }))
        : Promise.resolve({ ok: false, error: '群聊通道不可用' }),
    ]);
    if (ep !== GRP.epoch) return;
    GRP.loadingRooms = false;
    if (capsRes && capsRes.ok) GRP.caps = capsRes;
    else GRP.caps = { ok: false, error: (capsRes && capsRes.error) || '群聊能力探测失败', seatableProfiles: [] };

    if (listRes && listRes.ok) {
      GRP.rooms = Array.isArray(listRes.rooms) ? listRes.rooms : [];
    }
    const allProfiles = [
      ...((GRP.caps && GRP.caps.seatableProfiles) || []),
      ...GRP.rooms.flatMap((r) => (r.members || []).map((m) => m.profile)),
    ];
    grpLoadProfileModelSummary(allProfiles);
    grpRenderSidebar();
    if (GRP.activeRoomId && GRP.rooms.some((r) => r.roomId === GRP.activeRoomId)) {
      await grpSelectRoom(GRP.activeRoomId, { keepEvents: true });
    } else if (GRP.rooms.length > 0) {
      await grpSelectRoom(GRP.rooms[0].roomId, { keepEvents: false });
    } else {
      GRP.activeRoomId = '';
      GRP.room = null;
      GRP.driverStatus = null;
      GRP.events = [];
      GRP.cursor = 0;
      grpRenderStage();
    }
  } catch (e) {
    if (ep !== GRP.epoch) return;
    GRP.loadingRooms = false;
    toast(`加载群聊失败：${(e && e.message) || e}`, 2600);
    grpRenderSidebar();
    grpRenderStage();
  }
}

async function grpLoadRooms(opts = {}) {
  if (typeof api.groupsList !== 'function') return;
  const ep = GRP.epoch;
  try {
    const res = await api.groupsList({ limit: 200 });
    if (ep !== GRP.epoch || !res || !res.ok) return;
    GRP.rooms = Array.isArray(res.rooms) ? res.rooms : [];
    grpRenderSidebar();
  } catch (e) {
    if (!opts.quiet) toast(`刷新群聊列表失败：${(e && e.message) || e}`, 2400);
  }
}

async function grpSelectRoom(roomId, opts = {}) {
  if (!roomId) return;
  const prevRoomId = GRP.activeRoomId;
  const changed = prevRoomId !== roomId;
  if (changed) {
    const prevIdx = GRP.rooms.findIndex((r) => r.roomId === prevRoomId);
    const nextIdx = GRP.rooms.findIndex((r) => r.roomId === roomId);
    GRP._pendingSwitchDir = (prevIdx >= 0 && nextIdx >= 0 && nextIdx < prevIdx) ? -1 : 1;
  }
  GRP.activeRoomId = roomId;
  GRP.disbandConfirm = false;
  if (changed || !opts.keepEvents) {
    GRP.events = [];
    GRP.cursor = 0;
    GRP.room = GRP.rooms.find((r) => r.roomId === roomId) || null;
    GRP.driverStatus = null;
    GRP.loadingRoom = true;
    grpCloseMention();
    grpRenderSidebar();
    grpRenderStage();
  }
  await grpSyncActiveRoom({ full: changed || !opts.keepEvents, quiet: false });
  grpSchedulePoll();
}

function grpMergeEvents(incoming) {
  if (!Array.isArray(incoming) || !incoming.length) return false;
  const bySeq = new Map();
  for (const e of GRP.events) bySeq.set(e.seq || e.eventId, e);
  let added = false;
  for (const e of incoming) {
    const key = e.seq || e.eventId;
    if (!bySeq.has(key)) added = true;
    bySeq.set(key, e);
  }
  if (!added) return false;
  GRP.events = [...bySeq.values()].sort((a, b) => (a.seq - b.seq) || (a.createdAt - b.createdAt));
  const last = GRP.events[GRP.events.length - 1];
  if (last && last.seq > GRP.cursor) GRP.cursor = last.seq;
  return true;
}

async function grpSyncActiveRoom(opts = {}) {
  const roomId = GRP.activeRoomId;
  if (!roomId || typeof api.groupsState !== 'function' || typeof api.groupsLog !== 'function') return;
  const rep = opts.full ? ++GRP.roomEpoch : GRP.roomEpoch;
  const ep = GRP.epoch;
  try {
    const stateRes = await api.groupsState({ roomId });
    if (ep !== GRP.epoch || rep !== GRP.roomEpoch || GRP.activeRoomId !== roomId) return;
    if (!stateRes || !stateRes.ok) {
      GRP.loadingRoom = false;
      if (!opts.quiet && stateRes && stateRes.error) toast(stateRes.error, 2600);
      grpRenderStage();
      return;
    }
    const prevLatest = GRP.room ? GRP.room.latestSeq : -1;
    GRP.room = stateRes.room;
    GRP.context = stateRes.context || { purpose: '', notes: '', routing: 'everyone', leadMemberId: '' };
    GRP.driverStatus = stateRes.driverStatus || null;
    // 更新左侧列表中当前房间信息
    const idx = GRP.rooms.findIndex((r) => r.roomId === roomId);
    if (idx >= 0 && GRP.room) GRP.rooms[idx] = GRP.room;

    let streamChanged = false;
    const needLog = opts.full || !GRP.events.length || (GRP.room && GRP.room.latestSeq > GRP.cursor) || (GRP.room && GRP.room.latestSeq !== prevLatest);
    if (needLog) {
      let since = opts.full ? 0 : GRP.cursor;
      let loops = 0;
      while (loops < 6) {
        loops += 1;
        const logRes = await api.groupsLog({ roomId, sinceSeq: since, limit: 200 });
        if (ep !== GRP.epoch || rep !== GRP.roomEpoch || GRP.activeRoomId !== roomId) return;
        if (!logRes || !logRes.ok) break;
        if (grpMergeEvents(logRes.events)) streamChanged = true;
        if (Number(logRes.cursor) > GRP.cursor) GRP.cursor = Number(logRes.cursor);
        if (!logRes.hasMore || Number(logRes.cursor) <= since) break;
        since = Number(logRes.cursor);
      }
    }
    GRP.loadingRoom = false;
    grpRenderSidebar();
    grpRenderStage({ scrollBottom: opts.full || streamChanged });
    if (GRP._pendingSwitchDir && typeof animateTabPanel === 'function') {
      const dir = GRP._pendingSwitchDir;
      GRP._pendingSwitchDir = 0;
      const inner = $('#grp-stream-inner');
      if (inner) animateTabPanel(inner, dir, 'y');
    }
  } catch (e) {
    if (ep !== GRP.epoch || rep !== GRP.roomEpoch) return;
    GRP.loadingRoom = false;
    if (!opts.quiet) toast(`同步群聊失败：${(e && e.message) || e}`, 2400);
    grpRenderStage();
  }
}

/* ---------- 渲染：左侧房间列表 ---------- */
function grpRenderSidebar() {
  const capEl = $('#grp-cap-pill');
  if (capEl) {
    if (GRP.caps && GRP.caps.ok) {
      const n = (GRP.caps.seatableProfiles || []).length;
      capEl.textContent = `${n} Profile`;
      capEl.title = GRP.caps.driver ? '官方 Hosted Rooms 驱动运行中' : '群聊驱动未就绪';
    } else {
      capEl.textContent = '…';
    }
  }
  const listEl = $('#grp-room-list');
  if (!listEl) return;
  const prevPill = typeof capturePillRect === 'function' ? capturePillRect(listEl, listEl._pillKey) : null;
  if (GRP.loadingRooms && !GRP.rooms.length) {
    listEl.classList.remove('has-pill');
    listEl._pillKey = '';
    listEl.innerHTML = '<div class="grp-list-empty">正在读取群聊列表…</div>';
    return;
  }
  const q = GRP.search.trim().toLowerCase();
  const filtered = GRP.rooms.filter((r) => {
    if (!q) return true;
    if ((r.name || '').toLowerCase().includes(q)) return true;
    return (r.members || []).some((m) =>
      (m.handle || '').toLowerCase().includes(q)
      || (m.profile || '').toLowerCase().includes(q)
      || (m.displayName || '').toLowerCase().includes(q));
  });
  if (!filtered.length) {
    listEl.classList.remove('has-pill');
    listEl._pillKey = '';
    listEl.innerHTML = GRP.rooms.length
      ? '<div class="grp-list-empty">没有匹配的群聊</div>'
      : '<div class="grp-list-empty">还没有群聊<br>点击上方「新建群聊」拉起多个 Profile 协作讨论</div>';
    return;
  }
  listEl.innerHTML = filtered.map((r) => {
    const active = r.roomId === GRP.activeRoomId;
    const members = Array.isArray(r.members) ? r.members : [];
    const avs = members.slice(0, 5).map((m) =>
      `<span class="grp-mini-av" style="background:${grpColorFor(m.memberId || m.profile)}" title="@${esc(m.handle)} (${esc(m.profile)})">${esc(grpInitial(m.displayName || m.handle || m.profile))}</span>`
    ).join('');
    const t = grpFmtTime(r.updatedAt || r.createdAt);
    return `<button type="button" class="grp-room-item${active ? ' active' : ''}" data-grp-room="${esc(r.roomId)}">
      <div class="grp-room-top">
        <span class="grp-room-name">${esc(r.name || r.roomId)}</span>
        <span class="grp-room-time">${esc(t)}</span>
      </div>
      <div class="grp-room-sub">
        <span class="grp-avatar-stack">${avs}</span>
        <span class="grp-room-count">${members.length} 成员</span>
      </div>
    </button>`;
  }).join('');
  if (typeof applySlidingPill === 'function') {
    applySlidingPill(listEl, '.grp-room-item.active', prevPill, GRP.activeRoomId || '');
  }
}

/* ---------- 判定哪些讨论目前处于可继续（bounded pause）状态 ---------- */
function grpPausedDiscussionIds(events, maxContinues) {
  const paused = new Map();
  const grants = new Map();
  const seqByEventId = new Map();
  for (const ev of events) {
    if (ev.eventId) seqByEventId.set(ev.eventId, ev.seq);
    const p = ev.payload || {};
    const did = String(p.discussion_event_id || '');
    if (!did) continue;
    if (ev.kind === 'room.continued') {
      grants.set(did, (grants.get(did) || 0) + 1);
      paused.delete(did);
    } else if (ev.kind === 'room.activity') {
      if (p.status === 'bounded') paused.set(did, ev);
      else paused.delete(did);
    }
  }
  const active = new Map();
  for (const [did, bEv] of paused.entries()) {
    const nextGrant = (grants.get(did) || 0) + 1;
    if (nextGrant > (maxContinues || 5)) continue;
    const srcSeq = seqByEventId.get(did) ?? bEv.seq;
    const tid = (bEv.payload || {}).thread_id;
    const blocked = events.some((ev) =>
      (ev.kind === 'room.stop_requested' && ev.seq > srcSeq)
      || (ev.seq > bEv.seq && ev.kind === 'message.user' && (ev.payload || {}).thread_id === tid));
    if (!blocked) active.set(did, { grant: nextGrant, seq: bEv.seq });
  }
  return active;
}

function grpFormatUserText(text) {
  return esc(text).replace(/(^|\s)(@[A-Za-z0-9_.-]+)/g, '$1<span class="grp-mention-hl">$2</span>');
}

/* ---------- 渲染：中间舞台 + 右侧设置抽屉 ---------- */
function grpRenderStage(opts = {}) {
  const emptyEl = $('#grp-empty-stage');
  const activeEl = $('#grp-active-stage');
  if (!emptyEl || !activeEl) return;

  if (!GRP.room) {
    emptyEl.hidden = false;
    activeEl.hidden = true;
    const profiles = (GRP.caps && GRP.caps.seatableProfiles) || [];
    const warnEl = $('#grp-welcome-warn');
    if (warnEl) {
      if (GRP.caps && !GRP.caps.ok) {
        warnEl.hidden = false;
        warnEl.textContent = GRP.caps.error || '群聊能力暂不可用，请确认 hermes serve 正常启动。';
      } else if (GRP.caps && !GRP.caps.driver) {
        warnEl.hidden = false;
        warnEl.textContent = '群聊后台驱动尚未就绪，稍候会自动恢复。';
      } else if (GRP.caps && profiles.length < 2) {
        warnEl.hidden = false;
        warnEl.textContent = `当前仅检测到 ${profiles.length} 个本地 Profile（至少需要 2 个）。可在终端执行 hermes profile create <name> 创建第二个 Profile。`;
      } else {
        warnEl.hidden = true;
      }
    }
    return;
  }

  emptyEl.hidden = true;
  activeEl.hidden = false;

  const room = GRP.room;
  const ctx = GRP.context || { purpose: '', notes: '', routing: 'everyone', leadMemberId: '' };
  const ds = GRP.driverStatus || { working: false, blocked: false, memberActivity: [], pendingActions: [], maxContinues: 5 };
  const members = Array.isArray(room.members) ? room.members : [];
  const memberMap = grpMemberMap(room);
  const workingSet = new Set((ds.memberActivity || []).map((a) => a.memberId || a.profile));

  const titleEl = $('#grp-stage-title');
  if (titleEl) titleEl.textContent = room.name || room.roomId;

  const modeEl = $('#grp-mode-badge');
  if (modeEl) modeEl.textContent = GRP_ROUTING_LABELS[ctx.routing] || '全员讨论';

  const stopBtn = $('#grp-stop-btn');
  if (stopBtn) stopBtn.hidden = !(ds.working || ds.blocked);

  const settingsBtn = $('#grp-settings-btn');
  if (settingsBtn) {
    settingsBtn.classList.toggle('on', GRP.drawerOpen);
    settingsBtn.setAttribute('aria-expanded', GRP.drawerOpen ? 'true' : 'false');
  }

  // 成员芯片栏
  const memBar = $('#grp-member-bar');
  if (memBar) {
    memBar.innerHTML = members.map((m) => {
      const isLead = ctx.routing === 'lead' && ctx.leadMemberId === m.memberId;
      const isWork = workingSet.has(m.memberId) || workingSet.has(m.profile);
      const pm = GRP.profileModels[m.profile];
      const shortM = grpShortModel(pm);
      const modelTip = pm && pm.model ? ` · 模型: ${grpFormatModelLabel(pm)}` : '';
      return `<button type="button" class="grp-member-chip${isWork ? ' is-working' : ''}" data-grp-mention="${esc(m.handle)}" title="点击插入 @${esc(m.handle)} · Profile: ${esc(m.profile)}${esc(modelTip)}">
        <span class="grp-member-dot" style="background:${grpColorFor(m.memberId || m.profile)}">${esc(grpInitial(m.displayName || m.handle))}</span>
        <span>@${esc(m.handle)}</span>
        ${shortM ? `<span class="grp-member-model-tag">${esc(shortM)}</span>` : ''}
        ${isLead ? '<span class="grp-lead-star" title="主控 Lead">★</span>' : ''}
      </button>`;
    }).join('');
  }

  // 待处理操作（审批 / 重试）
  const actionsEl = $('#grp-actions-bar');
  if (actionsEl) {
    const acts = Array.isArray(ds.pendingActions) ? ds.pendingActions : [];
    if (!acts.length) {
      actionsEl.hidden = true;
      actionsEl.innerHTML = '';
    } else {
      actionsEl.hidden = false;
      actionsEl.innerHTML = acts.map((a, idx) => {
        const m = memberMap.get(a.memberId);
        const who = m ? `@${m.handle}` : (a.memberId || '成员');
        const isApproval = Boolean(a.requestId) || a.kind === 'approval';
        if (isApproval) {
          return `<div class="grp-action-card is-approval" data-grp-act="${idx}">
            <div class="grp-action-body">
              <div class="grp-action-title">${esc(who)} 请求执行审批：${esc(a.tool || '危险操作')}</div>
              <div class="grp-action-desc">${esc(a.command || a.description || '请确认是否允许本次工具调用')}</div>
            </div>
            <div class="grp-action-btns">
              <button type="button" class="grp-btn primary" data-grp-approve="once" data-grp-idx="${idx}">允许一次</button>
              <button type="button" class="grp-btn danger" data-grp-approve="deny" data-grp-idx="${idx}">拒绝</button>
            </div>
          </div>`;
        }
        return `<div class="grp-action-card" data-grp-act="${idx}">
          <div class="grp-action-body">
            <div class="grp-action-title">${esc(who)} 任务中断待确认</div>
            <div class="grp-action-desc">${esc(a.reason || a.description || a.taskId || '可手动重试该成员回合')}</div>
          </div>
          <div class="grp-action-btns">
            <button type="button" class="grp-btn primary" data-grp-retry="${idx}">重试</button>
          </div>
        </div>`;
      }).join('');
    }
  }

  // 快捷 @mention 栏
  const qmEl = $('#grp-quick-mentions');
  if (qmEl) {
    qmEl.innerHTML = `<button type="button" class="grp-qm-chip" data-grp-mention="all">@all</button>`
      + members.map((m) =>
        `<button type="button" class="grp-qm-chip" data-grp-mention="${esc(m.handle)}">@${esc(m.handle)}</button>`
      ).join('');
  }

  // 事件流渲染
  const streamEl = $('#grp-stream');
  const innerEl = $('#grp-stream-inner');
  if (innerEl) {
    const wasNearBottom = streamEl
      ? (streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight < 90)
      : true;
    const pausedMap = grpPausedDiscussionIds(GRP.events, ds.maxContinues || 5);
    const parts = [];

    if (GRP.loadingRoom && !GRP.events.length) {
      parts.push('<div class="grp-sys-pill">正在加载群聊记录…</div>');
    } else if (!GRP.events.length) {
      parts.push(`<div class="grp-sys-pill">群聊已就绪 · 直接输入话题开始讨论，或使用 @handle 指定成员回复</div>`);
    }

    for (const ev of GRP.events) {
      const p = ev.payload || {};
      const t = grpFmtTime(ev.createdAt);

      if (ev.kind === 'message.user') {
        const text = String(p.text || '');
        const author = (ev.actor && ev.actor.displayName) ? ev.actor.displayName : '你';
        parts.push(`<div class="grp-msg-user" data-seq="${ev.seq}">
          <div class="grp-user-bubble">${grpFormatUserText(text)}</div>
          <div class="grp-msg-meta"><span>${esc(author)}</span>${t ? `<span>${esc(t)}</span>` : ''}</div>
        </div>`);
      } else if (ev.kind === 'message.member') {
        const m = memberMap.get(ev.actor && (ev.actor.id || ev.actor.profile));
        const handle = (m && m.handle) || (ev.actor && ev.actor.profile) || (ev.actor && ev.actor.id) || 'member';
        const displayName = (m && m.displayName) || (ev.actor && ev.actor.displayName) || handle;
        const color = grpColorFor((m && m.memberId) || (ev.actor && ev.actor.id) || handle);
        const text = String(p.text || '');
        const roundIdx = Number.isInteger(p.round_index) ? p.round_index + 1 : null;
        const bodyHtml = typeof renderMarkdown === 'function' ? renderMarkdown(text) : esc(text).replace(/\n/g, '<br>');
        parts.push(`<article class="grp-msg-member" data-seq="${ev.seq}">
          <div class="grp-av" style="background:${color}" aria-hidden="true">${esc(grpInitial(displayName))}</div>
          <div class="grp-member-col">
            <div class="grp-member-head">
              <span class="grp-member-name">${esc(displayName)}</span>
              <span class="grp-member-handle">@${esc(handle)}</span>
              ${roundIdx != null ? `<span class="grp-round-tag">第 ${roundIdx} 轮</span>` : ''}
              ${t ? `<span class="grp-msg-meta">${esc(t)}</span>` : ''}
              <button type="button" class="grp-reply-btn" data-grp-mention="${esc(handle)}">回复 @${esc(handle)}</button>
            </div>
            <div class="grp-member-body md">${bodyHtml}</div>
          </div>
        </article>`);
      } else if (ev.kind === 'room.routed') {
        const who = p.everyone
          ? '全员'
          : (Array.isArray(p.member_ids) ? p.member_ids.map((id) => {
              const m = memberMap.get(id);
              return `@${m ? m.handle : id}`;
            }).join('、') : '全员');
        const note = p.fallback ? `自动路由回退至 ${who}` : `自动路由 → ${who}`;
        parts.push(`<div class="grp-sys-pill">${esc(note)}</div>`);
      } else if (ev.kind === 'room.activity') {
        const status = String(p.status || '');
        const did = String(p.discussion_event_id || '');
        if (status === 'bounded') {
          const canContinue = pausedMap.has(did);
          const summary = String(p.summary || p.reason || '本轮讨论已达到轮次/消息上限，已暂停等待确认。');
          parts.push(`<div class="grp-pause-card">
            <div class="grp-pause-text"><strong>讨论已达到上限</strong><br>${esc(summary)}</div>
            ${canContinue ? `<button type="button" class="grp-btn primary" data-grp-continue="${esc(did)}">继续讨论</button>` : '<span class="grp-msg-meta">已结束</span>'}
          </div>`);
        } else if (status === 'passed') {
          const m = memberMap.get(p.member_id || p.target_member_id);
          const who = m ? `@${m.handle}` : (p.member_id || '成员');
          parts.push(`<div class="grp-sys-pill">${esc(who)} 选择暂不发言 (PASS)</div>`);
        }
      } else if (ev.kind === 'room.continued') {
        parts.push(`<div class="grp-sys-pill">已继续讨论（第 ${Number(p.grant || 1)} 次延展）</div>`);
      } else if (ev.kind === 'room.stop_requested') {
        parts.push('<div class="grp-sys-pill">已请求停止当前讨论</div>');
      } else if (ev.kind === 'turn.failed' || ev.kind === 'member.unavailable') {
        const m = memberMap.get(p.member_id || p.target_member_id);
        const who = m ? `@${m.handle}` : (p.member_id || '成员');
        const reason = String(p.error || p.reason || p.message || '执行失败');
        parts.push(`<div class="grp-sys-pill is-error">${esc(who)}：${esc(reason)}</div>`);
      } else if (ev.kind === 'turn.cancelled') {
        const m = memberMap.get(p.member_id || p.target_member_id);
        const who = m ? `@${m.handle}` : (p.member_id || '成员');
        parts.push(`<div class="grp-sys-pill">${esc(who)} 的回合已取消</div>`);
      } else if (ev.kind === 'room.created') {
        parts.push(`<div class="grp-sys-pill">创建了群聊「${esc(p.name || room.name)}」${t ? ` · ${esc(t)}` : ''}</div>`);
      } else if (ev.kind === 'room.renamed') {
        parts.push(`<div class="grp-sys-pill">群聊已重命名为「${esc(p.name || '')}」</div>`);
      } else if (ev.kind === 'room.context_set') {
        const mode = p.routing ? `（路由：${GRP_ROUTING_SHORT[p.routing] || p.routing}）` : '';
        parts.push(`<div class="grp-sys-pill">群聊设定已更新${esc(mode)}</div>`);
      }
    }

    // 实时活跃状态条
    if (ds.memberActivity && ds.memberActivity.length) {
      const desc = ds.memberActivity.map((a) => {
        const m = memberMap.get(a.memberId || a.profile);
        const who = m ? `@${m.handle}` : (a.handle ? `@${a.handle}` : (a.profile || a.memberId || '成员'));
        return a.tool ? `${who}（使用 ${a.tool}）` : who;
      }).join('、');
      parts.push(`<div class="grp-live-bar"><span class="grp-pulse-dot" aria-hidden="true"></span><span>${esc(desc)} 正在思考与回复…</span></div>`);
    } else if (ds.lastError) {
      parts.push(`<div class="grp-sys-pill is-error">驱动告警：${esc(ds.lastError)}</div>`);
    }

    innerEl.innerHTML = parts.join('');
    if (streamEl && (opts.scrollBottom || wasNearBottom)) {
      streamEl.scrollTop = streamEl.scrollHeight;
    }
  }

  grpRenderDrawer();
}

function grpRenderDrawer(forceForm = false) {
  const drawer = $('#grp-drawer');
  if (!drawer) return;
  drawer.hidden = !GRP.drawerOpen || !GRP.room;
  if (drawer.hidden) return;

  const room = GRP.room;
  const ctx = GRP.context || { purpose: '', notes: '', routing: 'everyone', leadMemberId: '' };
  const members = Array.isArray(room.members) ? room.members : [];
  const skipForm = !forceForm && !!GRP.drawerDirty && GRP._drawerDirtyRoom === room.roomId;

  if (!skipForm) {
    const renameInput = $('#grp-set-name');
    if (renameInput && document.activeElement !== renameInput) renameInput.value = room.name || '';

    const purposeEl = $('#grp-set-purpose');
    if (purposeEl && document.activeElement !== purposeEl) purposeEl.value = ctx.purpose || '';

    const notesEl = $('#grp-set-notes');
    if (notesEl && document.activeElement !== notesEl) notesEl.value = ctx.notes || '';

    // 路由分段按钮
    drawer.querySelectorAll('[data-grp-routing]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.grpRouting === (ctx.routing || 'everyone'));
    });

    const leadWrap = $('#grp-lead-wrap');
    const leadSel = $('#grp-set-lead');
    if (leadWrap && leadSel) {
      leadWrap.hidden = ctx.routing !== 'lead';
      const curVal = ctx.leadMemberId || (members[0] ? members[0].memberId : '');
      const items = members.map((m) => ({
        value: m.memberId,
        label: `@${m.handle} (${m.profile})`,
      }));
      if (typeof leadSel.setOptions === 'function') {
        leadSel.setOptions(items, '选择主控成员');
        leadSel.value = curVal;
      } else {
        leadSel.value = curVal;
      }
    }
  }

  const rosterEl = $('#grp-roster-list');
  if (rosterEl) {
    rosterEl.innerHTML = members.map((m) => {
      const isLead = ctx.routing === 'lead' && ctx.leadMemberId === m.memberId;
      const pm = GRP.profileModels[m.profile];
      return `<div class="grp-roster-row">
        <span class="grp-av" style="width:24px;height:24px;font-size:11px;margin-top:0;background:${grpColorFor(m.memberId || m.profile)}">${esc(grpInitial(m.displayName || m.handle))}</span>
        <div class="grp-roster-meta">
          <div class="grp-roster-name">${esc(m.displayName || m.handle)}${isLead ? ' · ★ Lead' : ''}</div>
          <div class="grp-roster-sub">@${esc(m.handle)} · profile: ${esc(m.profile)}</div>
          <div class="grp-roster-model" title="${esc(grpFormatModelLabel(pm))}">${esc(grpFormatModelLabel(pm))}</div>
        </div>
        <button type="button" class="grp-mini-btn" data-grp-edit-model="${esc(m.profile)}">配模型</button>
      </div>`;
    }).join('');
  }

  const confirmBox = $('#grp-disband-confirm');
  const disbandBtn = $('#grp-disband-btn');
  if (confirmBox && disbandBtn) {
    confirmBox.hidden = !GRP.disbandConfirm;
    disbandBtn.hidden = GRP.disbandConfirm;
  }
}

/* ---------- @mention 自动补全 ---------- */
function grpInsertMention(handle) {
  const inp = $('#grp-input');
  if (!inp) return;
  const tag = `@${handle} `;
  const val = inp.value || '';
  const start = inp.selectionStart ?? val.length;
  const end = inp.selectionEnd ?? val.length;
  const prefix = start > 0 && !/\s$/.test(val.slice(0, start)) ? ' ' : '';
  inp.value = val.slice(0, start) + prefix + tag + val.slice(end);
  const pos = start + prefix.length + tag.length;
  inp.focus();
  try { inp.setSelectionRange(pos, pos); } catch {}
  grpAutoResizeInput();
  grpCloseMention();
}

function grpUpdateMentionPop() {
  const inp = $('#grp-input');
  const pop = $('#grp-mention-pop');
  if (!inp || !pop || !GRP.room) { grpCloseMention(); return; }
  const val = inp.value || '';
  const pos = inp.selectionStart ?? val.length;
  const before = val.slice(0, pos);
  const m = before.match(/(^|\s)@([A-Za-z0-9_.-]*)$/);
  if (!m) { grpCloseMention(); return; }
  const q = (m[2] || '').toLowerCase();
  const members = Array.isArray(GRP.room.members) ? GRP.room.members : [];
  const allItems = [
    { handle: 'all', label: '全体成员', sub: '通知所有人', color: '#4d6bfe' },
    ...members.map((mb) => ({
      handle: mb.handle,
      label: mb.displayName || mb.handle,
      sub: mb.profile,
      color: grpColorFor(mb.memberId || mb.profile),
    })),
  ].filter((it) => !q || it.handle.toLowerCase().includes(q) || it.label.toLowerCase().includes(q));

  if (!allItems.length) { grpCloseMention(); return; }
  GRP.mentionOpen = true;
  GRP.mentionItems = allItems;
  GRP.mentionIdx = Math.min(GRP.mentionIdx, allItems.length - 1);
  GRP.mentionStart = pos - m[2].length - 1;
  pop.hidden = false;
  pop.innerHTML = allItems.map((it, idx) =>
    `<button type="button" class="grp-mention-item${idx === GRP.mentionIdx ? ' active' : ''}" data-grp-pick-mention="${idx}">
      <span class="grp-member-dot" style="background:${it.color}">${esc(grpInitial(it.handle))}</span>
      <span>@${esc(it.handle)}</span>
      <span class="grp-mention-sub">${esc(it.sub)}</span>
    </button>`
  ).join('');
}

function grpApplyMention(idx) {
  const item = GRP.mentionItems[idx];
  const inp = $('#grp-input');
  if (!item || !inp) { grpCloseMention(); return; }
  const val = inp.value || '';
  const pos = inp.selectionStart ?? val.length;
  const start = GRP.mentionStart >= 0 ? GRP.mentionStart : pos;
  const replacement = `@${item.handle} `;
  inp.value = val.slice(0, start) + replacement + val.slice(pos);
  const nextPos = start + replacement.length;
  inp.focus();
  try { inp.setSelectionRange(nextPos, nextPos); } catch {}
  grpAutoResizeInput();
  grpCloseMention();
}

function grpCloseMention() {
  GRP.mentionOpen = false;
  GRP.mentionItems = [];
  GRP.mentionIdx = 0;
  GRP.mentionStart = -1;
  const pop = $('#grp-mention-pop');
  if (pop) pop.hidden = true;
}

function grpAutoResizeInput() {
  const inp = $('#grp-input');
  if (!inp) return;
  inp.style.height = 'auto';
  inp.style.height = `${Math.min(150, Math.max(24, inp.scrollHeight))}px`;
}

/* ---------- 操作：发送 / 停止 / 继续 / 审批 / 重试 / 保存设定 / 解散 ---------- */
async function grpSendMessage() {
  const inp = $('#grp-input');
  if (!inp || !GRP.room || GRP.sending) return;
  const text = inp.value.trim();
  if (!text) return;
  if (typeof api.groupsSend !== 'function') return;

  const targetRoomId = GRP.room.roomId;
  GRP.sending = true;
  const sendBtn = $('#grp-send-btn');
  if (sendBtn) sendBtn.disabled = true;
  const savedDraft = inp.value;
  inp.value = '';
  grpAutoResizeInput();
  grpCloseMention();

  try {
    const res = await api.groupsSend({ roomId: targetRoomId, text, threadId: 'main' });
    const sameRoom = !!(GRP.room && GRP.room.roomId === targetRoomId);
    if (!res || !res.ok) {
      if (sameRoom) { inp.value = savedDraft; grpAutoResizeInput(); }
      toast((res && res.error) || '发送失败', 2600);
      return;
    }
    GRP.lastSendAt = Date.now();
    if (!sameRoom) return;
    if (res.event && res.event.seq) grpMergeEvents([res.event]);
    grpRenderStage({ scrollBottom: true });
    await grpSyncActiveRoom({ quiet: true });
    grpSchedulePoll();
  } catch (e) {
    if (GRP.room && GRP.room.roomId === targetRoomId) { inp.value = savedDraft; grpAutoResizeInput(); }
    toast(`发送失败：${(e && e.message) || e}`, 2600);
  } finally {
    GRP.sending = false;
    if (sendBtn) sendBtn.disabled = false;
  }
}

async function grpStopRoom() {
  if (!GRP.room || typeof api.groupsStop !== 'function') return;
  try {
    const res = await api.groupsStop({ roomId: GRP.room.roomId });
    if (!res || !res.ok) { toast((res && res.error) || '停止失败', 2400); return; }
    toast('已发送停止请求', 1600);
    await grpSyncActiveRoom({ quiet: true });
    grpSchedulePoll();
  } catch (e) { toast(`停止失败：${(e && e.message) || e}`, 2400); }
}

async function grpContinueDiscussion(discussionEventId) {
  if (!GRP.room || !discussionEventId || typeof api.groupsContinue !== 'function') return;
  try {
    const res = await api.groupsContinue({ roomId: GRP.room.roomId, discussionEventId });
    if (!res || !res.ok) { toast((res && res.error) || '继续讨论失败', 2600); return; }
    GRP.lastSendAt = Date.now();
    toast('已延展讨论轮次', 1600);
    await grpSyncActiveRoom({ quiet: true });
    grpSchedulePoll();
  } catch (e) { toast(`继续讨论失败：${(e && e.message) || e}`, 2600); }
}

async function grpApproveAction(idx, choice) {
  const acts = (GRP.driverStatus && GRP.driverStatus.pendingActions) || [];
  const act = acts[idx];
  if (!act || !GRP.room || typeof api.groupsApprove !== 'function') return;
  try {
    const res = await api.groupsApprove({
      roomId: GRP.room.roomId,
      memberId: act.memberId,
      taskId: act.taskId,
      executionGeneration: act.executionGeneration,
      requestId: act.requestId,
      choice,
    });
    if (!res || !res.ok) { toast((res && res.error) || '审批提交失败', 2600); return; }
    toast(choice === 'once' ? '已允许本次操作' : '已拒绝该操作', 1600);
    GRP.lastSendAt = Date.now();
    await grpSyncActiveRoom({ quiet: true });
    grpSchedulePoll();
  } catch (e) { toast(`审批提交失败：${(e && e.message) || e}`, 2600); }
}

async function grpRetryAction(idx) {
  const acts = (GRP.driverStatus && GRP.driverStatus.pendingActions) || [];
  const act = acts[idx];
  if (!act || !GRP.room || typeof api.groupsRetry !== 'function') return;
  try {
    const res = await api.groupsRetry({
      roomId: GRP.room.roomId,
      taskId: act.taskId,
      memberId: act.memberId || undefined,
      executionGeneration: act.executionGeneration || undefined,
    });
    if (!res || !res.ok) { toast((res && res.error) || '重试失败', 2600); return; }
    toast('已重新派发成员回合', 1600);
    GRP.lastSendAt = Date.now();
    await grpSyncActiveRoom({ quiet: true });
    grpSchedulePoll();
  } catch (e) { toast(`重试失败：${(e && e.message) || e}`, 2600); }
}

async function grpSaveRename() {
  const inp = $('#grp-set-name');
  if (!inp || !GRP.room || typeof api.groupsRename !== 'function') return;
  const name = inp.value.trim();
  if (!name) { toast('群聊名称不能为空', 2000); return; }
  const rid = GRP.room.roomId;
  const ep = GRP.epoch;
  try {
    const res = await api.groupsRename({ roomId: rid, name });
    if (!res || !res.ok) { toast((res && res.error) || '重命名失败', 2400); return; }
    if (ep === GRP.epoch && GRP.activeRoomId === rid) GRP.drawerDirty = false;
    toast('群聊名称已更新', 1600);
    if (ep === GRP.epoch && GRP.activeRoomId === rid) await grpSyncActiveRoom({ quiet: true });
  } catch (e) { toast(`重命名失败：${(e && e.message) || e}`, 2400); }
}

async function grpSaveContext() {
  if (!GRP.room || typeof api.groupsContext !== 'function') return;
  const rid = GRP.room.roomId;
  const ep = GRP.epoch;
  const purpose = ($('#grp-set-purpose') && $('#grp-set-purpose').value) || '';
  const notes = ($('#grp-set-notes') && $('#grp-set-notes').value) || '';
  const activeSeg = document.querySelector('#grp-drawer [data-grp-routing].active');
  const routing = (activeSeg && activeSeg.dataset.grpRouting) || 'everyone';
  const leadSel = $('#grp-set-lead');
  const leadMemberId = routing === 'lead' ? ((leadSel && leadSel.value) || '') : '';
  try {
    const res = await api.groupsContext({
      roomId: rid,
      purpose,
      notes,
      routing,
      leadMemberId,
    });
    if (!res || !res.ok) { toast((res && res.error) || '保存群聊设定失败', 2600); return; }
    if (ep === GRP.epoch && GRP.activeRoomId === rid) GRP.drawerDirty = false;
    toast('群聊设定已保存', 1600);
    if (ep === GRP.epoch && GRP.activeRoomId === rid) await grpSyncActiveRoom({ quiet: true });
  } catch (e) { toast(`保存群聊设定失败：${(e && e.message) || e}`, 2600); }
}

async function grpConfirmDisband() {
  if (!GRP.room || typeof api.groupsDisband !== 'function') return;
  const rid = GRP.room.roomId;
  const ep = GRP.epoch;
  try {
    const res = await api.groupsDisband({ roomId: rid });
    if (!res || !res.ok) { toast((res && res.error) || '解散群聊失败', 2600); return; }
    GRP.rooms = GRP.rooms.filter((r) => r.roomId !== rid);
    toast('群聊已解散', 1800);
    if (ep !== GRP.epoch || GRP.activeRoomId !== rid) { grpRenderSidebar(); return; }
    GRP.disbandConfirm = false;
    GRP.drawerOpen = false;
    GRP.drawerDirty = false;
    GRP.activeRoomId = '';
    GRP.room = null;
    GRP.events = [];
    GRP.cursor = 0;
    if (GRP.rooms.length) await grpSelectRoom(GRP.rooms[0].roomId, { keepEvents: false });
    else { grpRenderSidebar(); grpRenderStage(); }
  } catch (e) { toast(`解散群聊失败：${(e && e.message) || e}`, 2600); }
}

/* ---------- 创建群聊弹窗 ---------- */
function grpOpenCreateModal() {
  const modal = $('#grp-create-modal');
  if (!modal) return;
  const profiles = (GRP.caps && Array.isArray(GRP.caps.seatableProfiles)) ? GRP.caps.seatableProfiles : [];
  GRP.createOpen = true;
  GRP.createSelected = profiles.slice(0, Math.min(2, profiles.length));
  GRP.createRouting = 'everyone';
  const nameInp = $('#grp-create-name');
  if (nameInp) nameInp.value = '';
  const purposeInp = $('#grp-create-purpose');
  if (purposeInp) purposeInp.value = '';
  const errEl = $('#grp-create-error');
  if (errEl) errEl.textContent = '';
  modal.hidden = false;
  grpRenderCreateModal();
  if (nameInp) setTimeout(() => nameInp.focus(), 20);
}

function grpCloseCreateModal() {
  GRP.createOpen = false;
  const modal = $('#grp-create-modal');
  if (modal) modal.hidden = true;
}

function grpRenderCreateModal() {
  const grid = $('#grp-create-profiles');
  const countEl = $('#grp-create-count');
  const submitBtn = $('#grp-create-submit');
  const profiles = (GRP.caps && Array.isArray(GRP.caps.seatableProfiles)) ? GRP.caps.seatableProfiles : [];

  if (countEl) countEl.textContent = `已选 ${GRP.createSelected.length} / 6（需 2–6 个 Profile）`;
  if (submitBtn) submitBtn.disabled = GRP.createSelected.length < 2 || GRP.createSelected.length > 6;

  document.querySelectorAll('#grp-create-modal [data-grp-create-routing]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.grpCreateRouting === GRP.createRouting);
  });

  if (!grid) return;
  if (!profiles.length) {
    grid.innerHTML = '<div class="grp-hint" style="grid-column:1/-1">未检测到可用本地 Profile，请确认 hermes serve 已运行。</div>';
    return;
  }
  grid.innerHTML = profiles.map((pf) => {
    const sel = GRP.createSelected.includes(pf);
    const pm = GRP.profileModels[pf];
    const shortM = grpShortModel(pm) || '未配置模型';
    return `<button type="button" class="grp-profile-opt${sel ? ' selected' : ''}" data-grp-toggle-pf="${esc(pf)}">
      <span class="grp-profile-check">${sel ? '✓' : ''}</span>
      <span class="grp-member-dot" style="background:${grpColorFor(pf)}">${esc(grpInitial(pf))}</span>
      <span class="grp-profile-info">
        <span class="grp-profile-name">${esc(pf)}</span>
        <span class="grp-profile-model" title="${esc(grpFormatModelLabel(pm))}">${esc(shortM)}</span>
      </span>
    </button>`;
  }).join('');

  const mBar = $('#grp-create-models-bar');
  if (mBar) {
    if (!GRP.createSelected.length) {
      mBar.hidden = true;
      mBar.innerHTML = '';
    } else {
      mBar.hidden = false;
      mBar.innerHTML = `<span>已选 ${GRP.createSelected.length} 位成员可在创建前调整各自模型</span>
        <button type="button" class="grp-mini-btn" data-grp-create-config-models="1">配置成员模型</button>`;
    }
  }
}

/* ---------- 成员模型配置弹窗 ---------- */
function grpOpenModelModal(targets, initialProfile) {
  const modal = $('#grp-model-modal');
  if (!modal) return;
  const list = (Array.isArray(targets) ? targets : []).filter((t) => t && t.profile);
  if (!list.length) {
    toast('当前没有可配置模型的成员', 1800);
    return;
  }
  const active = list.some((t) => t.profile === initialProfile) ? initialProfile : list[0].profile;
  GRP.modelModal = {
    open: true,
    targets: list,
    activeProfile: active,
    loading: false,
    saving: false,
    options: null,
    selectedProvider: '',
    selectedModel: '',
    pendingConfirm: null,
    reqSeq: (GRP.modelModal.reqSeq || 0) + 1,
  };
  modal.hidden = false;
  grpRenderModelTabs();
  grpLoadMemberModelOptions(active, false);
}

function grpCloseModelModal() {
  GRP.modelModal.open = false;
  GRP.modelModal.pendingConfirm = null;
  GRP.modelModal.reqSeq = (GRP.modelModal.reqSeq || 0) + 1;
  const modal = $('#grp-model-modal');
  if (modal) modal.hidden = true;
}

function grpRenderModelTabs() {
  const tabsEl = $('#grp-model-tabs');
  if (!tabsEl) return;
  const mm = GRP.modelModal;
  const prevPill = typeof capturePillRect === 'function' ? capturePillRect(tabsEl, tabsEl._pillKey) : null;
  tabsEl.innerHTML = mm.targets.map((t) => {
    const active = t.profile === mm.activeProfile;
    const label = t.handle ? `@${t.handle}` : t.profile;
    return `<button type="button" role="tab" aria-selected="${active ? 'true' : 'false'}" class="grp-model-tab${active ? ' active' : ''}" data-grp-model-tab="${esc(t.profile)}">
      <span class="grp-member-dot" style="background:${grpColorFor(t.profile)}">${esc(grpInitial(t.displayName || t.handle || t.profile))}</span>
      <span>${esc(label)}</span>
    </button>`;
  }).join('');
  if (typeof applySlidingPill === 'function') {
    applySlidingPill(tabsEl, '.grp-model-tab.active', prevPill, mm.activeProfile || '');
  }
}

function grpSyncModelDropdowns() {
  const mm = GRP.modelModal;
  const provSel = $('#grp-model-provider');
  const modSel = $('#grp-model-select');
  const customInp = $('#grp-model-custom');
  const curEl = $('#grp-model-current');
  const confirmEl = $('#grp-model-confirm');
  const confirmTxt = $('#grp-model-confirm-text');
  const errEl = $('#grp-model-error');
  const saveBtn = $('#grp-model-save');

  const opts = mm.options;
  const providers = (opts && Array.isArray(opts.providers)) ? opts.providers : [];
  if (curEl) {
    if (mm.loading) {
      curEl.textContent = `正在加载 ${mm.activeProfile} 的可用模型目录…`;
    } else {
      const cached = GRP.profileModels[mm.activeProfile];
      const curProv = (opts && opts.provider) || (cached && cached.provider) || '';
      const curMod = (opts && opts.model) || (cached && cached.model) || '';
      curEl.textContent = curMod
        ? `当前生效（${mm.activeProfile}）：${curProv ? `${curProv} / ` : ''}${curMod}`
        : `当前生效（${mm.activeProfile}）：未配置默认模型`;
    }
  }

  if (provSel) {
    const provItems = providers.map((p) => ({
      value: p.slug,
      label: p.label && p.label !== p.slug ? `${p.label} (${p.slug})` : p.slug,
    }));
    if (mm.selectedProvider && !provItems.some((it) => it.value === mm.selectedProvider)) {
      provItems.unshift({ value: mm.selectedProvider, label: mm.selectedProvider });
    }
    if (typeof provSel.setOptions === 'function') {
      provSel.setOptions(provItems, '选择提供商');
      provSel.value = mm.selectedProvider || '';
    } else {
      provSel.value = mm.selectedProvider || '';
    }
  }

  const chosenProv = providers.find((p) => p.slug === mm.selectedProvider);
  const provModels = chosenProv && Array.isArray(chosenProv.models) ? chosenProv.models : [];
  if (modSel) {
    const modItems = provModels.map((m) => ({ value: m, label: m }));
    if (mm.selectedModel && !modItems.some((it) => it.value === mm.selectedModel)) {
      modItems.unshift({ value: mm.selectedModel, label: `${mm.selectedModel}（当前）` });
    }
    if (typeof modSel.setOptions === 'function') {
      modSel.setOptions(modItems, provModels.length ? '从提供商目录选择模型' : '该提供商暂无预设列表，可在下方手填');
      modSel.value = mm.selectedModel || '';
    } else {
      modSel.value = mm.selectedModel || '';
    }
  }

  if (customInp && document.activeElement !== customInp) {
    customInp.value = mm.selectedModel || '';
  }

  if (confirmEl && confirmTxt) {
    if (mm.pendingConfirm) {
      confirmEl.hidden = false;
      confirmTxt.textContent = mm.pendingConfirm.message || '该模型费用较高，确认继续切换吗？';
    } else {
      confirmEl.hidden = true;
      confirmTxt.textContent = '';
    }
  }
  if (errEl && opts && opts.warning && !errEl.textContent) {
    errEl.textContent = `目录刷新降级：${opts.warning}`;
  }
  if (saveBtn) {
    saveBtn.disabled = mm.loading || mm.saving;
    saveBtn.textContent = mm.saving ? '保存中…' : '保存模型';
  }
}

async function grpLoadMemberModelOptions(profileName, refresh = false) {
  const mm = GRP.modelModal;
  const seq = ++mm.reqSeq;
  mm.activeProfile = profileName;
  mm.loading = true;
  mm.pendingConfirm = null;
  const errEl = $('#grp-model-error');
  if (errEl) errEl.textContent = '';
  grpRenderModelTabs();
  grpSyncModelDropdowns();

  if (typeof api.groupsProfileModels !== 'function') {
    mm.loading = false;
    if (errEl) errEl.textContent = '模型查询通道不可用';
    grpSyncModelDropdowns();
    return;
  }
  try {
    const res = await api.groupsProfileModels({ profile: profileName, refresh: refresh === true });
    if (seq !== GRP.modelModal.reqSeq || !GRP.modelModal.open) return;
    mm.loading = false;
    if (!res || !res.ok) {
      if (errEl) errEl.textContent = (res && res.error) || '读取模型目录失败';
      grpSyncModelDropdowns();
      return;
    }
    mm.options = res;
    const providers = Array.isArray(res.providers) ? res.providers : [];
    mm.selectedProvider = res.provider || (providers[0] ? providers[0].slug : '');
    const matchProv = providers.find((p) => p.slug === mm.selectedProvider);
    mm.selectedModel = res.model || (matchProv && matchProv.models && matchProv.models[0]) || '';
    GRP.profileModels[profileName] = {
      profile: profileName,
      model: res.model || '',
      provider: res.provider || '',
      baseUrl: res.baseUrl || '',
    };
    const customInp = $('#grp-model-custom');
    if (customInp) customInp.value = mm.selectedModel;
    grpSyncModelDropdowns();
  } catch (e) {
    if (seq !== GRP.modelModal.reqSeq) return;
    mm.loading = false;
    if (errEl) errEl.textContent = (e && e.message) || '读取模型目录失败';
    grpSyncModelDropdowns();
  }
}

async function grpSaveMemberModel(confirmExpensive = false) {
  const mm = GRP.modelModal;
  if (!mm.open || mm.saving || typeof api.groupsSetMemberModel !== 'function') return;
  const errEl = $('#grp-model-error');
  const provSel = $('#grp-model-provider');
  const customInp = $('#grp-model-custom');
  const provider = String((provSel && provSel.value) || mm.selectedProvider || '').trim();
  const model = String((customInp && customInp.value) || mm.selectedModel || '').trim();
  if (!model) {
    if (errEl) errEl.textContent = '请选择或输入模型名称';
    if (customInp) customInp.focus();
    return;
  }
  const providers = (mm.options && Array.isArray(mm.options.providers)) ? mm.options.providers : [];
  const provMeta = providers.find((p) => p.slug === provider);
  const baseUrl = (provMeta && provMeta.baseUrl) || '';

  const targetProfile = mm.activeProfile;
  mm.saving = true;
  mm.pendingConfirm = null;
  if (errEl) errEl.textContent = '';
  grpSyncModelDropdowns();
  try {
    const res = await api.groupsSetMemberModel({
      profile: targetProfile,
      provider,
      model,
      baseUrl,
      confirmExpensiveModel: confirmExpensive === true,
    });
    mm.saving = false;
    const sameProfile = mm.open && mm.activeProfile === targetProfile;
    if (res && res.confirmRequired) {
      if (sameProfile) {
        mm.pendingConfirm = { message: res.confirmMessage || '该模型费用较高，请确认是否继续切换。' };
      }
      if (mm.open) grpSyncModelDropdowns();
      return;
    }
    if (!res || !res.ok) {
      if (sameProfile && errEl) errEl.textContent = (res && res.error) || '保存模型失败';
      if (mm.open) grpSyncModelDropdowns();
      return;
    }
    GRP.profileModels[targetProfile] = {
      profile: targetProfile,
      provider: res.provider || provider,
      model: res.model || model,
      baseUrl: res.baseUrl || baseUrl,
    };
    if (sameProfile) {
      if (mm.options) {
        mm.options.provider = GRP.profileModels[targetProfile].provider;
        mm.options.model = GRP.profileModels[targetProfile].model;
      }
      mm.selectedProvider = GRP.profileModels[targetProfile].provider;
      mm.selectedModel = GRP.profileModels[targetProfile].model;
    }
    if (mm.open) grpSyncModelDropdowns();
    toast(`已将 ${targetProfile} 的模型设为 ${GRP.profileModels[targetProfile].model}`, 2000);
    grpRenderStage();
    if (GRP.createOpen) grpRenderCreateModal();
  } catch (e) {
    mm.saving = false;
    if (mm.open) {
      if (mm.activeProfile === targetProfile && errEl) errEl.textContent = (e && e.message) || '保存模型失败';
      grpSyncModelDropdowns();
    }
  }
}

async function grpSubmitCreate() {
  const errEl = $('#grp-create-error');
  const nameInp = $('#grp-create-name');
  const purposeInp = $('#grp-create-purpose');
  const submitBtn = $('#grp-create-submit');
  const name = ((nameInp && nameInp.value) || '').trim();
  const purpose = ((purposeInp && purposeInp.value) || '').trim();

  if (!name) {
    if (errEl) errEl.textContent = '请输入群聊名称';
    if (nameInp) nameInp.focus();
    return;
  }
  if (GRP.createSelected.length < 2 || GRP.createSelected.length > 6) {
    if (errEl) errEl.textContent = '请选择 2 至 6 个 Profile';
    return;
  }
  if (GRP.creating || typeof api.groupsCreate !== 'function') return;

  const ep = GRP.epoch;
  GRP.creating = true;
  if (errEl) errEl.textContent = '';
  if (submitBtn) submitBtn.disabled = true;
  try {
    const members = GRP.createSelected.map((pf) => ({
      memberId: pf,
      profile: pf,
      handle: pf,
      displayName: pf,
    }));
    const res = await api.groupsCreate({ name, members });
    if (!res || !res.ok || !res.room) {
      if (errEl) errEl.textContent = (res && res.error) || '创建群聊失败';
      return;
    }
    const created = res.room;
    if ((purpose || GRP.createRouting !== 'everyone') && typeof api.groupsContext === 'function') {
      await api.groupsContext({
        roomId: created.roomId,
        purpose,
        notes: '',
        routing: GRP.createRouting,
        leadMemberId: GRP.createRouting === 'lead' ? members[0].memberId : '',
      }).catch(() => {});
    }
    GRP.rooms = [created, ...GRP.rooms.filter((r) => r.roomId !== created.roomId)];
    if (ep !== GRP.epoch) return;
    grpCloseCreateModal();
    toast(`已创建群聊「${created.name}」`, 1800);
    await grpSelectRoom(created.roomId, { keepEvents: false });
  } catch (e) {
    if (errEl) errEl.textContent = (e && e.message) || '创建群聊失败';
  } finally {
    GRP.creating = false;
    if (submitBtn) submitBtn.disabled = GRP.createSelected.length < 2 || GRP.createSelected.length > 6;
  }
}

/* ---------- 初始化事件绑定 ---------- */
function setupGroups() {
  if (GRP.initialized) return;
  GRP.initialized = true;

  const btnSidebar = $('#btn-groups');
  if (btnSidebar) btnSidebar.onclick = () => showGroupsPage();
  const btnRail = $('#btn-groups-ir');
  if (btnRail) btnRail.onclick = () => showGroupsPage();

  const closeBtn = $('#grp-close-btn');
  if (closeBtn) closeBtn.onclick = () => closeGroupsPage();

  const refreshBtn = $('#grp-refresh-btn');
  if (refreshBtn) refreshBtn.onclick = () => {
    grpLoadRooms({ quiet: false });
    if (GRP.activeRoomId) grpSyncActiveRoom({ quiet: false });
  };

  const newBtn = $('#grp-new-btn');
  if (newBtn) newBtn.onclick = () => grpOpenCreateModal();
  const welcomeNewBtn = $('#grp-welcome-new-btn');
  if (welcomeNewBtn) welcomeNewBtn.onclick = () => grpOpenCreateModal();

  const searchInp = $('#grp-search');
  if (searchInp) searchInp.oninput = () => {
    GRP.search = searchInp.value || '';
    grpRenderSidebar();
  };

  const roomList = $('#grp-room-list');
  if (roomList) roomList.onclick = (e) => {
    const item = e.target.closest('[data-grp-room]');
    if (!item) return;
    const rid = item.getAttribute('data-grp-room');
    if (rid) grpSelectRoom(rid, { keepEvents: false });
  };

  const stopBtn = $('#grp-stop-btn');
  if (stopBtn) stopBtn.onclick = () => grpStopRoom();

  const modelsBtn = $('#grp-models-btn');
  if (modelsBtn) modelsBtn.onclick = () => {
    if (!GRP.room || !Array.isArray(GRP.room.members) || !GRP.room.members.length) return;
    grpOpenModelModal(GRP.room.members, GRP.room.members[0].profile);
  };

  const settingsBtn = $('#grp-settings-btn');
  if (settingsBtn) settingsBtn.onclick = () => {
    GRP.drawerOpen = !GRP.drawerOpen;
    GRP.disbandConfirm = false;
    grpRenderStage();
  };
  const drawerClose = $('#grp-drawer-close');
  if (drawerClose) drawerClose.onclick = () => {
    GRP.drawerOpen = false;
    GRP.disbandConfirm = false;
    grpRenderStage();
  };

  // 舞台事件委托（@mention、继续讨论、审批、重试）
  const stage = $('#grp-active-stage');
  if (stage) stage.onclick = (e) => {
    const mentionBtn = e.target.closest('[data-grp-mention]');
    if (mentionBtn) {
      grpInsertMention(mentionBtn.getAttribute('data-grp-mention'));
      return;
    }
    const contBtn = e.target.closest('[data-grp-continue]');
    if (contBtn) {
      grpContinueDiscussion(contBtn.getAttribute('data-grp-continue'));
      return;
    }
    const appBtn = e.target.closest('[data-grp-approve]');
    if (appBtn) {
      grpApproveAction(Number(appBtn.getAttribute('data-grp-idx')), appBtn.getAttribute('data-grp-approve'));
      return;
    }
    const retryBtn = e.target.closest('[data-grp-retry]');
    if (retryBtn) {
      grpRetryAction(Number(retryBtn.getAttribute('data-grp-retry')));
      return;
    }
    const pickMention = e.target.closest('[data-grp-pick-mention]');
    if (pickMention) {
      grpApplyMention(Number(pickMention.getAttribute('data-grp-pick-mention')));
    }
  };

  // 输入框与发送
  const inp = $('#grp-input');
  if (inp) {
    inp.oninput = () => {
      grpAutoResizeInput();
      grpUpdateMentionPop();
    };
    inp.onkeydown = (e) => {
      if (e.isComposing) return;
      if (GRP.mentionOpen) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          GRP.mentionIdx = (GRP.mentionIdx + 1) % GRP.mentionItems.length;
          grpUpdateMentionPop();
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          GRP.mentionIdx = (GRP.mentionIdx - 1 + GRP.mentionItems.length) % GRP.mentionItems.length;
          grpUpdateMentionPop();
          return;
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          grpApplyMention(GRP.mentionIdx);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          grpCloseMention();
          return;
        }
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        grpSendMessage();
      }
    };
  }
  const sendBtn = $('#grp-send-btn');
  if (sendBtn) sendBtn.onclick = () => grpSendMessage();

  // 设置抽屉交互
  const renameBtn = $('#grp-save-name-btn');
  if (renameBtn) renameBtn.onclick = () => grpSaveRename();
  const saveCtxBtn = $('#grp-save-ctx-btn');
  if (saveCtxBtn) saveCtxBtn.onclick = () => grpSaveContext();
  const drawer = $('#grp-drawer');
  if (drawer) drawer.onclick = (e) => {
    const editModel = e.target.closest('[data-grp-edit-model]');
    if (editModel && GRP.room) {
      grpOpenModelModal(GRP.room.members || [], editModel.getAttribute('data-grp-edit-model'));
      return;
    }
    const seg = e.target.closest('[data-grp-routing]');
    if (!seg) return;
    const mode = seg.dataset.grpRouting;
    GRP.context = { ...(GRP.context || {}), routing: mode };
    GRP.drawerDirty = true;
    GRP._drawerDirtyRoom = GRP.room ? GRP.room.roomId : '';
    drawer.querySelectorAll('[data-grp-routing]').forEach((b) => {
      const on = b.dataset.grpRouting === mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const leadWrap = $('#grp-lead-wrap');
    if (leadWrap) leadWrap.hidden = mode !== 'lead';
  };
  const disbandBtn = $('#grp-disband-btn');
  if (disbandBtn) disbandBtn.onclick = () => {
    GRP.disbandConfirm = true;
    grpRenderDrawer();
  };
  const disbandCancel = $('#grp-disband-cancel');
  if (disbandCancel) disbandCancel.onclick = () => {
    GRP.disbandConfirm = false;
    grpRenderDrawer();
  };
  const disbandOk = $('#grp-disband-ok');
  if (disbandOk) disbandOk.onclick = () => grpConfirmDisband();

  // 创建弹窗交互
  const createMask = $('#grp-create-modal');
  if (createMask) createMask.onclick = (e) => {
    if (e.target === createMask) { grpCloseCreateModal(); return; }
    const pfBtn = e.target.closest('[data-grp-toggle-pf]');
    if (pfBtn) {
      const pf = pfBtn.getAttribute('data-grp-toggle-pf');
      if (GRP.createSelected.includes(pf)) {
        GRP.createSelected = GRP.createSelected.filter((x) => x !== pf);
      } else if (GRP.createSelected.length < 6) {
        GRP.createSelected = [...GRP.createSelected, pf];
      } else {
        toast('单个群聊最多选择 6 个成员', 1800);
      }
      grpRenderCreateModal();
      return;
    }
    const rBtn = e.target.closest('[data-grp-create-routing]');
    if (rBtn) {
      GRP.createRouting = rBtn.getAttribute('data-grp-create-routing') || 'everyone';
      grpRenderCreateModal();
      return;
    }
    const cfgModelsBtn = e.target.closest('[data-grp-create-config-models]');
    if (cfgModelsBtn && GRP.createSelected.length) {
      grpOpenModelModal(
        GRP.createSelected.map((pf) => ({ profile: pf, handle: pf, displayName: pf })),
        GRP.createSelected[0]
      );
    }
  };
  const createClose = $('#grp-create-close');
  if (createClose) createClose.onclick = () => grpCloseCreateModal();
  const createCancel = $('#grp-create-cancel');
  if (createCancel) createCancel.onclick = () => grpCloseCreateModal();
  const createSubmit = $('#grp-create-submit');
  if (createSubmit) createSubmit.onclick = () => grpSubmitCreate();

  // 成员模型配置弹窗交互
  const modelMask = $('#grp-model-modal');
  if (modelMask) modelMask.onclick = (e) => {
    if (e.target === modelMask) { grpCloseModelModal(); return; }
    const tabBtn = e.target.closest('[data-grp-model-tab]');
    if (tabBtn) {
      const pf = tabBtn.getAttribute('data-grp-model-tab');
      if (pf && pf !== GRP.modelModal.activeProfile) {
        const prevIdx = GRP.modelModal.targets.findIndex((t) => t.profile === GRP.modelModal.activeProfile);
        const nextIdx = GRP.modelModal.targets.findIndex((t) => t.profile === pf);
        const dir = (prevIdx >= 0 && nextIdx >= 0 && nextIdx < prevIdx) ? -1 : 1;
        grpLoadMemberModelOptions(pf, false);
        if (typeof animateTabPanel === 'function') animateTabPanel($('#grp-model-current'), dir);
      }
    }
  };
  const modelClose = $('#grp-model-close');
  if (modelClose) modelClose.onclick = () => grpCloseModelModal();
  const modelCancel = $('#grp-model-cancel');
  if (modelCancel) modelCancel.onclick = () => grpCloseModelModal();
  const modelSave = $('#grp-model-save');
  if (modelSave) modelSave.onclick = () => grpSaveMemberModel(false);
  const modelRefresh = $('#grp-model-refresh');
  if (modelRefresh) modelRefresh.onclick = () => {
    if (GRP.modelModal.activeProfile) grpLoadMemberModelOptions(GRP.modelModal.activeProfile, true);
  };
  const modelConfirmOk = $('#grp-model-confirm-ok');
  if (modelConfirmOk) modelConfirmOk.onclick = () => grpSaveMemberModel(true);
  const modelConfirmCancel = $('#grp-model-confirm-cancel');
  if (modelConfirmCancel) modelConfirmCancel.onclick = () => {
    GRP.modelModal.pendingConfirm = null;
    grpSyncModelDropdowns();
  };
  const provSel = $('#grp-model-provider');
  if (provSel) provSel.addEventListener('change', () => {
    const mm = GRP.modelModal;
    mm.selectedProvider = String(provSel.value || '');
    const providers = (mm.options && Array.isArray(mm.options.providers)) ? mm.options.providers : [];
    const chosen = providers.find((p) => p.slug === mm.selectedProvider);
    const models = chosen && Array.isArray(chosen.models) ? chosen.models : [];
    if (models.length && !models.includes(mm.selectedModel)) {
      mm.selectedModel = models[0];
      const customInp = $('#grp-model-custom');
      if (customInp) customInp.value = mm.selectedModel;
    }
    mm.pendingConfirm = null;
    grpSyncModelDropdowns();
  });
  const modSel = $('#grp-model-select');
  if (modSel) modSel.addEventListener('change', () => {
    const val = String(modSel.value || '').trim();
    if (!val) return;
    GRP.modelModal.selectedModel = val;
    GRP.modelModal.pendingConfirm = null;
    const customInp = $('#grp-model-custom');
    if (customInp) customInp.value = val;
    grpSyncModelDropdowns();
  });
  const customInp = $('#grp-model-custom');
  if (customInp) customInp.oninput = () => {
    GRP.modelModal.selectedModel = customInp.value.trim();
    GRP.modelModal.pendingConfirm = null;
  };

  // 标记设定抽屉表单为未保存（防止 700ms/4s 轮询冲掉用户刚改的路由/目标/备忘）
  const drawerEl = $('#grp-drawer');
  if (drawerEl) {
    const markDirty = () => { GRP.drawerDirty = true; GRP._drawerDirtyRoom = GRP.room ? GRP.room.roomId : ''; };
    for (const id of ['#grp-set-name', '#grp-set-purpose', '#grp-set-notes']) {
      const el = $(id);
      if (el) el.addEventListener('input', markDirty);
    }
    const leadSel = $('#grp-set-lead');
    if (leadSel) leadSel.addEventListener('change', markDirty);
  }

  // 窗口可见性恢复轮询（Escape 已统一收口至 shortcuts.js）
  document.addEventListener('visibilitychange', () => {
    const page = $('#groups-page');
    if (!page || page.hidden) return;
    if (document.hidden) grpStopPolling();
    else {
      if (GRP.activeRoomId) grpSyncActiveRoom({ quiet: true });
      grpSchedulePoll();
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', setupGroups);
} else {
  setupGroups();
}
