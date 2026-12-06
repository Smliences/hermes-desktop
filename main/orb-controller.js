'use strict';
/* ═══════════ 桌面小球与迷你聊天窗总控 ═══════════ */
const fs = require('fs');
const path = require('path');
const { ipcMain } = require('electron');

const { createOrb } = require('./orb');
const { createOrbChat } = require('./orb-chat');
const sessions = require('./services/hermes-sessions');
const profile = require('./services/hermes-profile');
const hermesConfig = require('./services/hermes-config');

const ORB_RECENT = 5;
const ORB_MORE_LIMIT = 20;

/**
 * 封装桌面小圆球（orb）、迷你聊天窗（orbChat）、Profile/最近会话右键菜单，
 * 以及与主窗口之间的在途回合 / 待审批 / 焦点协同状态。
 */
function createOrbController(deps) {
  const {
    app, log, chat, kanban,
    loadConfig, saveConfig, safeSend, notifyDesktop,
    getMainWindow, createWindow, scheduleViewportHeal,
    getTurnOps,
  } = deps;

  /* ---- 小球模式 ----
     黄灯 / ⌘M / ⌘⇧M / 命令面板 `/orb` 都把主窗口收成桌面上一颗小球；
     点球弹出迷你聊天窗（380×520），在球旁边就能继续对话。
     主窗口只 hide()，不改尺寸与位置，恢复时零成本、不会触发视口自愈。 */
  let orb = null;
  let orbChat = null;
  let orbAccess = null;      // 全局快捷键 + 偏好（app 级资源，只创建一次；托盘已移除）
  let orbActive = false;     // 主窗口是否已收起（球态），与球是否可见解耦
  let orbUserHidden = false; // 常驻球模式下用户显式点「隐藏悬浮球」后的抑制标记
  let orbTimer = null;
  let orbChatLastRunning = null;  // 上一次推给小窗的回合态，避免每次 syncOrb 重复推
  let allowNativeMinimize = false;
  let busyTurns = 0;
  const busyByTab = new Map();
  let pendingApprovals = 0;
  /** 主窗口渲染层上报的当前会话上下文（tabId / 标题 / 最近消息 / 主题）。
   *  迷你窗靠它绑定「同一个会话」，所以它由渲染层推、主进程只做缓存。 */
  let orbCtx = null;
  let hudPinnedNew = false;
  let recentLookupBusy = false;
  let launchTimer = null;

  function ensureRecentHudSession() {
    if (hudPinnedNew || recentLookupBusy) return;
    if (orbCtx && (orbCtx.sessionId || (Array.isArray(orbCtx.messages) && orbCtx.messages.length))) return;
    recentLookupBusy = true;
    const cur = profile.current();
    Promise.resolve(sessions.listSessions({ limit: 1, profileName: cur })).then((rows) => {
      if (hudPinnedNew) return;
      if (orbCtx && (orbCtx.sessionId || (Array.isArray(orbCtx.messages) && orbCtx.messages.length))) return;
      const latest = Array.isArray(rows) ? rows.find((s) => s && s.id) : null;
      if (latest && latest.id) {
        safeSend('orb:open-session', { profile: cur, sessionId: String(latest.id), needsSwitch: false });
      }
    }).catch(() => {}).finally(() => { recentLookupBusy = false; });
  }

  const isOrbTabBusy = () => !!(orbCtx && orbCtx.tabId && (busyByTab.get(orbCtx.tabId) || 0) > 0);
  const orbMenuLabel = (s) => {
    const t = String((s && s.title) || '未命名会话').replace(/[\r\n\t]+/g, ' ').trim();
    return t.length > 44 ? t.slice(0, 43) + '…' : t;
  };
  const orbSessionItem = (profileName, s) => ({
    label: orbMenuLabel(s),
    click: () => openOrbSession(profileName, String(s.id || '')),
  });

  function orbStatus() {
    if (pendingApprovals > 0) return { state: 'approval', count: pendingApprovals };
    if (busyTurns > 0) return { state: 'busy', count: 0 };
    // starting / idle 是启动瞬间的常态，不该在球上亮红点；只有 stopped 才是真的没后端
    if (chat.backendInfo().state === 'stopped') return { state: 'offline', count: 0 };
    return { state: 'idle', count: 0 };
  }

  const VALID_PRESETS = new Set(['native', 'liquid-glass', 'minimal-flat', 'warm-paper', 'swiss-mono']);
  const VALID_RADII = new Set(['tight', 'md', 'soft']);
  const VALID_ACCENTS = new Set(['blue', 'terracotta', 'emerald', 'violet', 'graphite']);
  function cleanAppearance(raw) {
    const a = raw && typeof raw === 'object' ? raw : {};
    const inten = Number(a.intensity);
    return {
      preset: VALID_PRESETS.has(a.preset) ? a.preset : 'native',
      intensity: (inten === 1 || inten === 2 || inten === 3) ? inten : 2,
      radius: VALID_RADII.has(a.radius) ? a.radius : 'md',
      accent: VALID_ACCENTS.has(a.accent) ? a.accent : 'blue',
      glassBlur: a.glassBlur !== false,
    };
  }

  /** 状态快照里顺带告诉球「迷你聊天窗是否展开」与外观主题：球据此实时同步。 */
  function orbSnapshot() {
    let model = (orbCtx && orbCtx.model) || '';
    if (!model) {
      try { model = String((loadConfig() || {}).model || ''); } catch {}
    }
    return {
      ...orbStatus(),
      open: !!(orbChat && orbChat.isOpen()),
      model,
      theme: (orbCtx && orbCtx.theme) || 'light',
      appearance: cleanAppearance(orbCtx && orbCtx.appearance),
    };
  }

  /** 球态、迷你小窗的状态对齐都收在这一处：
   *  - 球：状态点 / 内环 / 读屏播报；
   *  - 小窗：回合运行态（连接轨呼吸只认主进程下发的这个值）；
   *  - hotkey 模式：球只允许在迷你聊天窗打开时出现，收起即隐去。
   *  （菜单栏托盘已按用户 2026-11-11 要求删除，这里不再推 tray 文案） */
  function syncOrb() {
    if (process.platform === 'darwin' && app.dock) {
      try { app.dock.setBadge(pendingApprovals > 0 ? String(pendingApprovals) : ''); } catch {}
    }
    if (orb) orb.setStatus(orbSnapshot());
    const tabBusy = isOrbTabBusy();
    if (orbChat && orbChat.isOpen() && tabBusy !== orbChatLastRunning) {
      pushOrbChatRunning(tabBusy);
    }
    const chatOpen = !!(orbChat && orbChat.isOpen());
    const hotkeyOnly = !!(orbAccess && orbAccess.prefs().mode === 'hotkey');
    // 小球已融合进输入框内部：展开期间隐藏桌面独立球，避免与融合球重叠；
    // 收起后：常驻球模式在融合球新坐标无缝恢复桌面球，hotkey / 主窗还在前台时保持隐藏。
    if (orb) {
      if (chatOpen) {
        if (orb.isVisible()) orb.hide();
      } else if (!chatOpen && (hotkeyOnly || !orbActive)) {
        if (orb.isVisible()) orb.hide();
      } else if (!chatOpen && orbUserHidden) {
        if (orb.isVisible()) orb.hide();
      } else if (orbActive && !hotkeyOnly && !orbUserHidden && !orb.isVisible()) {
        orb.show(orbSnapshot());
      }
    }
  }

  /** 主进程唯一的小窗回合态出口：submitTurn / onClose / syncOrb 都走这里，
   *  渲染层不自造状态机，也不会因为同一次回合收到两份矛盾的 running。 */
  function pushOrbChatRunning(running, extra) {
    orbChatLastRunning = !!running;
    if (orbChat) orbChat.pushState({ running: !!running, ...(extra || {}) });
  }

  /** 球态期间低频对一次状态：后端可能自己停掉 / 换代。
   *  用递归 setTimeout 而不是 setInterval —— 契约里有一条「主进程不得轮询窗口位置」，
   *  递归超时能保证任何时候都只有一个在途定时器，退出时也能一次清干净。
   *  判据是「主窗口已收起」而不是「球可见」：hotkey 模式球平时是隐去的，
   *  若按球可见来判，状态对齐就再也不会发生。 */
  function scheduleOrbTick() {
    if (orbTimer) return;
    orbTimer = setTimeout(() => {
      orbTimer = null;
      if (!orbActive) return;
      syncOrb();
      scheduleOrbTick();
    }, 5000);
    if (orbTimer.unref) orbTimer.unref();
  }

  function orbOpenProfile(name) {
    if (!name || name === profile.current()) return;
    leaveOrb();
    safeSend('orb:open-session', { profile: name, sessionId: '', needsSwitch: true });
  }

  function openOrbSession(profileName, sessionId) {
    if (!sessionId) return orbOpenProfile(profileName);
    const needsSwitch = profileName !== profile.current();
    leaveOrb();
    safeSend('orb:open-session', { profile: profileName, sessionId, needsSwitch });
  }

  function orbProfileSubmenu(entry, current) {
    const head = [{
      label: entry.name === current ? '当前 Profile' : `切换到 ${entry.name}`,
      enabled: entry.name !== current,
      click: () => orbOpenProfile(entry.name),
    }, { type: 'separator' }];
    const recent = entry.sessions.slice(0, ORB_RECENT);
    const more = entry.sessions.slice(ORB_RECENT);
    const list = recent.length
      ? recent.map((s) => orbSessionItem(entry.name, s))
      : [{ label: '（暂无会话）', enabled: false }];
    if (more.length) {
      list.push({
        label: `更多会话 (${more.length})`,
        submenu: more.map((s) => orbSessionItem(entry.name, s)),
      });
    }
    return head.concat(list);
  }

  /** 异步拉一次快照；失败时仍返回可用的菜单（只是会话列表为空），不阻塞弹菜单。 */
  async function orbMenuSections() {
    const snap = profile.snapshot();
    const current = snap.current;
    const names = snap.profiles.map((p) => p.name).filter((n) => profile.validName(n));
    const entries = await Promise.all(names.map(async (name) => {
      let rows = [];
      try { rows = await sessions.listSessions({ limit: ORB_MORE_LIMIT, profileName: name }); }
      catch (err) {
        log.warn('orb', 'recent sessions unavailable', { name, err: String((err && err.message) || err) });
      }
      return {
        name,
        sessions: (Array.isArray(rows) ? rows : []).filter((s) => s && s.id)
          .slice(0, ORB_MORE_LIMIT).map((s) => ({ id: String(s.id), title: String(s.title || s.id) })),
      };
    }));
    const cur = entries.find((e) => e.name === current);
    const recentItems = cur && cur.sessions.length
      ? cur.sessions.slice(0, ORB_RECENT).map((s) => orbSessionItem(current, s))
      : [{ label: '（暂无会话）', enabled: false }];
    if (cur && cur.sessions.length > ORB_RECENT) {
      recentItems.push({
        label: `更多会话 (${cur.sessions.length - ORB_RECENT})`,
        submenu: cur.sessions.slice(ORB_RECENT).map((s) => orbSessionItem(current, s)),
      });
    }
    return [
      {
        label: `切换 Profile · 当前 ${current}`,
        submenu: entries.map((e) => ({
          label: e.name === current ? `${e.name}（当前）` : e.name,
          submenu: orbProfileSubmenu(e, current),
        })),
      },
      { label: '最近会话', submenu: recentItems },
      { type: 'separator' },
    ];
  }

  /** 球窗口懒创建。全局快捷键也要能唤起它，所以不再只在 enterOrb 里建。 */
  function ensureOrb() {
    if (orb) return orb;
    orb = createOrb({
      userDataDir: app.getPath('userData'),
      log,
      getStatus: orbStatus,
      onClick: toggleOrbChat,
      onRestore: leaveOrb,
      onDragStart: () => { if (orbChat) orbChat.close(); },
      onMinimizeToDock: () => {
        const mainWindow = getMainWindow();
        if (!mainWindow || mainWindow.isDestroyed()) return;
        allowNativeMinimize = true;
        mainWindow.minimize();
      },
      onQuit: () => app.quit(),
      getPrefs: () => (orbAccess ? orbAccess.prefs() : { mode: 'always', hotkey: true }),
      onSetMode: (mode) => { if (orbAccess) orbAccess.setMode(mode); },
      onSetHotkey: (on) => { if (orbAccess) orbAccess.setHotkey(on); },
      onHideBall: () => hideOrbBall(),
      shortcutLabel: orbAccess ? orbAccess.shortcutLabel : 'Alt+Shift+H',
      menuSections: orbMenuSections,
    });
    return orb;
  }

  function enterOrb() {
    const mainWindow = getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    if (orbActive && orb && orb.isVisible()) return true;
    if (mainWindow.isFullScreen()) {
      // 全屏窗口不能直接 hide()，先退全屏再收（一次性事件，避免递归）
      mainWindow.once('leave-full-screen', () => enterOrb());
      mainWindow.setFullScreen(false);
      return true;
    }
    const o = ensureOrb();
    orbActive = true;
    orbUserHidden = false;
    // hotkey 模式：主窗口收起后桌面不常驻球，球随小窗一起出现。
    if (orbAccess && orbAccess.prefs().mode === 'hotkey') o.hide();
    else orb.show(orbSnapshot());
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
    ensureRecentHudSession();
    scheduleOrbTick();
    log.info('orb', 'collapsed to ball', { mode: orbAccess ? orbAccess.prefs().mode : 'always' });
    return true;
  }

  /** 全局快捷键 / 点球都要先把球亮出来，小窗才有可依附的锚点。 */
  function revealBallForChat() {
    orbUserHidden = false;
    const o = ensureOrb();
    if (!o.isVisible()) o.show(orbSnapshot());
  }

  /** 只隐球，不恢复主窗口：always 模式下用户也能把桌面清干净，
   *  全局快捷键随时把球 + 小窗一起叫回来。 */
  function hideOrbBall() {
    orbUserHidden = true;
    if (launchTimer) { clearTimeout(launchTimer); launchTimer = null; }
    if (orbChat) orbChat.close();
    if (orb) orb.hide();
    syncOrb();
  }

  /** 球右键菜单切换常驻 / 快捷键模式：不重建窗口、不碰主窗口几何。 */
  function applyOrbMode(mode) {
    if (mode === 'always' && orbActive) {
      orbUserHidden = false;
      const o = ensureOrb();
      if (!o.isVisible()) o.show(orbSnapshot());
    }
    syncOrb();   // hotkey 模式里，这一步会按「球可见但小窗未开」把球隐去
  }

  async function listOrbSessions() {
    const snap = profile.snapshot();
    const cur = snap.current;
    const [rowsRes, treeRes] = await Promise.all([
      sessions.listSessions({ limit: 50, profileName: cur }).catch(() => []),
      kanban.projectsTree({ profile: cur, previewLimit: 5 }).catch(() => null),
    ]);
    const allRows = (Array.isArray(rowsRes) ? rowsRes : []).filter((s) => s && s.id).map((s) => ({
      id: String(s.id),
      title: String(s.title || s.id),
      updatedAt: Number(s.last_active || s.updated_at || s.started_at || 0),
    }));
    const byId = new Map(allRows.map((s) => [s.id, s]));
    const claimed = new Set();
    const groups = [];
    const projects = (treeRes && treeRes.ok && Array.isArray(treeRes.projects)) ? treeRes.projects : [];
    for (const p of projects) {
      if (!p || !p.id || p.isNoProject || p.isAuto) continue;
      const allProjIds = Array.isArray(p.sessionIds) ? p.sessionIds : [];
      for (const sid of allProjIds) {
        if (sid) claimed.add(String(sid));
      }
      const items = [];
      const seenInProj = new Set();
      for (const ps of (Array.isArray(p.previewSessions) ? p.previewSessions : [])) {
        if (!ps || !ps.id || seenInProj.has(ps.id)) continue;
        seenInProj.add(ps.id);
        claimed.add(ps.id);
        const full = byId.get(ps.id);
        items.push({ id: String(ps.id), title: String((full && full.title) || ps.title || ps.id) });
      }
      for (const sid of allProjIds) {
        if (!sid || seenInProj.has(sid)) continue;
        const full = byId.get(sid);
        if (!full) continue;
        seenInProj.add(sid);
        items.push({ id: full.id, title: full.title });
        if (items.length >= 15) break;
      }
      if (items.length) {
        groups.push({ id: String(p.id || p.label || ''), label: String(p.label || '项目'), isProject: true, sessions: items });
      }
    }
    const ungrouped = allRows.filter((s) => !claimed.has(s.id)).slice(0, 20);
    if (ungrouped.length) {
      groups.push({ id: '__other__', label: '其他会话', isProject: false, sessions: ungrouped });
    }
    return {
      currentProfile: cur,
      profiles: snap.profiles.map((p) => p.name).filter((n) => profile.validName(n)),
      groups,
      sessions: allRows.slice(0, 20),
    };
  }

  async function listOrbModels() {
    const cfg = loadConfig();
    let ms = null;
    try { ms = hermesConfig.modelState ? await Promise.resolve(hermesConfig.modelState()) : null; } catch {}
    let fallback = [];
    if (!ms || !Array.isArray(ms.models) || !ms.models.length) {
      try {
        const r = hermesConfig.listModels ? await Promise.resolve(hermesConfig.listModels()) : null;
        if (r && r.ok) fallback = r.models || [];
      } catch {}
    }
    const rows = [];
    const seen = new Set();
    const cliDefault = ms && ms.defaultModel ? String(ms.defaultModel) : '';
    const cliProvider = ms && ms.provider ? String(ms.provider) : '';
    if (cliDefault) {
      rows.push({ key: cliDefault, name: cliDefault, tag: cliProvider ? `CLI 默认 · ${cliProvider}` : 'CLI 默认', provider: cliProvider });
      seen.add(`${cliProvider}\0${cliDefault}`);
      if (!cliProvider) seen.add(`\0${cliDefault}`);
    }
    const list = (ms && Array.isArray(ms.models) && ms.models.length) ? ms.models : fallback;
    for (const m of (Array.isArray(list) ? list : [])) {
      if (!m || !m.model) continue;
      const prov = String(m.provider || '');
      const uniq = `${prov}\0${m.model}`;
      if (seen.has(uniq)) continue;
      seen.add(uniq);
      rows.push({ key: String(m.model), name: String(m.name || m.model), tag: String(m.providerLabel || prov), provider: prov });
    }
    const cur = String(cfg.model || '');
    if (cur && !rows.some((r) => r.key === cur)) rows.push({ key: cur, name: cur, tag: '当前配置' });
    return { current: cur || cliDefault, models: rows };
  }

  /** 迷你聊天窗：懒创建。它只认主窗口上报的会话（orbCtx），
   *  所以在主窗口还没 ready 之前不会弹出空面板。 */
  function ensureOrbChat() {
    if (orbChat) return orbChat;
    const ops = getTurnOps();
    const orbSizeFile = path.join(app.getPath('userData'), 'orb-chat-size.json');
    let initialOrbSize = null;
    try {
      const raw = JSON.parse(fs.readFileSync(orbSizeFile, 'utf8'));
      if (raw && Number(raw.width) >= 440 && Number(raw.height) >= 200) {
        initialOrbSize = { width: Number(raw.width), height: Number(raw.height) };
      }
    } catch {}
    orbChat = createOrbChat({
      log,
      initialSize: initialOrbSize,
      onSizeChange: (sz) => { try { fs.writeFileSync(orbSizeFile, JSON.stringify(sz), 'utf8'); } catch {} },
      getAnchor: () => (orb ? orb.bounds() : null),
      onSyncAnchor: (pos, persist) => { if (orb && pos) orb.moveTo(pos.x, pos.y, !!persist); },
      isAnchorFocused: () => !!(orb && orb.isFocused && orb.isFocused()),
      getContext: () => ({
        tabId: orbCtx ? orbCtx.tabId : '',
        sessionId: orbCtx ? orbCtx.sessionId : null,
        title: (orbCtx && orbCtx.title) || '新会话',
        model: (orbCtx && orbCtx.model) || '',
        theme: (orbCtx && orbCtx.theme) || 'light',
        appearance: cleanAppearance(orbCtx && orbCtx.appearance),
        fontSize: orbCtx && orbCtx.fontSize,
        messages: (orbCtx && orbCtx.messages) || [],
        approvals: Array.from(ops.activeApprovals.values()).filter((a) => !orbCtx || !a.tabId || a.tabId === orbCtx.tabId),
        running: isOrbTabBusy(),
      }),
      onSubmit: (text) => {
        if (!orbCtx || !orbCtx.tabId) return { ok: false, error: '还没有可用的会话，先回主窗口发一条' };
        hudPinnedNew = false;
        const tabId = orbCtx.tabId;
        const cfg = loadConfig();
        ops.submitTurn(tabId, { query: text, sessionId: orbCtx.sessionId || null, model: cfg.model || undefined, provider: cfg.modelProvider || undefined, reasoning: cfg.reasoning, yolo: !!cfg.yolo, cwd: orbCtx.cwd || undefined });
        // 主窗口只是 hide，渲染层还活着：告诉它补一条用户消息，
        // 否则小窗聊的内容回主窗后「只有回答、没有提问」。
        safeSend('orb:user-message', { tabId, text });
        if (orbCtx) {
          orbCtx.messages = [...(orbCtx.messages || []), { role: 'user', text, done: true, ts: Date.now() }].slice(-14);
        }
        return { ok: true, running: true };
      },
      onAbort: () => { if (orbCtx && orbCtx.tabId) chat.abort(orbCtx.tabId); },
      onApprove: (requestId, choice) => ops.respondApproval(requestId, choice, orbCtx && orbCtx.tabId),
      onExpand: () => leaveOrb(),
      onListSessions: listOrbSessions,
      onSelectSession: (payload) => {
        const p = payload || {};
        if (p.isNew) {
          hudPinnedNew = true;
          safeSend('app:menu-action', 'new-session');
          return { ok: true };
        }
        hudPinnedNew = false;
        const cur = profile.current();
        const targetProfile = (p.profile && profile.validName(p.profile)) ? p.profile : cur;
        const needsSwitch = targetProfile !== cur;
        const sessionId = String(p.sessionId || '');
        if (!sessionId && !needsSwitch) return { ok: false, error: 'missing sessionId' };
        safeSend('orb:open-session', { profile: targetProfile, sessionId, needsSwitch });
        return { ok: true };
      },
      onListModels: listOrbModels,
      onSetModel: (modelKey, providerKey) => {
        const m = String(modelKey || '').trim();
        const p = String(providerKey == null ? '' : providerKey).trim();
        if (!m) return { ok: false, error: '模型为空' };
        saveConfig({ model: m, modelProvider: p });
        if (orbCtx) orbCtx.model = m;
        safeSend('app:menu-action', { type: 'set-model', model: m, provider: p });
        if (orbChat && orbChat.isOpen()) orbChat.pushSync();
        return { ok: true, model: m, provider: p };
      },
      // 点球 / Esc / × / 拖球 / 展开都会走 open() 或 close()，统一在这里回推球态，
      // 免得漏掉某条路径让球一直亮着内环。
      onVisibilityChange: () => syncOrb(),
    });
    return orbChat;
  }

  /** 点球 / 全局快捷键：开着就收起，没开就立即原地同步展开融合输入框（零两段停顿）。
   *  hotkey 模式下球平时隐着，唤起小窗前先确保锚点就绪。 */
  function toggleOrbChat() {
    const oc = ensureOrbChat();
    if (oc.isOpen()) {
      if (launchTimer) { clearTimeout(launchTimer); launchTimer = null; }
      return oc.close();
    }
    const mainWindow = getMainWindow();
    const mainExpanded = Boolean(
      mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()
    );
    if (!orbActive && mainExpanded) return false;
    if (launchTimer) { clearTimeout(launchTimer); launchTimer = null; }
    ensureRecentHudSession();
    revealBallForChat();
    const ok = oc.open();
    if (!ok) syncOrb();   // 主窗口还没上报 tab：别把球孤零零留在桌面上
    return ok;
  }

  function leaveOrb() {
    if (launchTimer) { clearTimeout(launchTimer); launchTimer = null; }
    if (orbTimer) { clearTimeout(orbTimer); orbTimer = null; }
    orbActive = false;
    hudPinnedNew = false;
    if (orbChat) orbChat.close();
    if (orb) orb.hide();
    let mainWindow = getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      try { app.focus({ steal: true }); } catch { /* 非 macOS / 无权限 */ }
      mainWindow.focus();
      scheduleViewportHeal('orb-exit');
    }
    log.info('orb', 'restored window');
  }

  /* 主窗口渲染层上报当前会话上下文（节流后的快照）。
     迷你聊天窗据此绑定「同一个会话」，主进程只做缓存、不解析内容。 */
  let onOrbContext = null;
  function registerContextIpc() {
    if (onOrbContext) ipcMain.removeListener('orb:context', onOrbContext);
    onOrbContext = (event, ctx) => {
      const mainWindow = getMainWindow();
      if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;
      if (!ctx || typeof ctx !== 'object' || typeof ctx.tabId !== 'string' || !ctx.tabId) return;
      orbCtx = {
        tabId: ctx.tabId,
        sessionId: typeof ctx.sessionId === 'string' ? ctx.sessionId : null,
        title: typeof ctx.title === 'string' ? ctx.title.slice(0, 80) : '',
        model: typeof ctx.model === 'string' ? ctx.model.slice(0, 80) : '',
        cwd: typeof ctx.cwd === 'string' ? ctx.cwd : undefined,
        theme: ctx.theme === 'dark' ? 'dark' : 'light',
        appearance: cleanAppearance(ctx.appearance),
        fontSize: (ctx.fontSize != null && ctx.fontSize !== '' && Number.isFinite(Number(ctx.fontSize)))
          ? Math.max(10, Math.min(20, Number(ctx.fontSize))) : undefined,
        messages: Array.isArray(ctx.messages) ? ctx.messages.slice(-14).map((m) => ({
          role: m && m.role === 'user' ? 'user' : 'assistant',
          text: String((m && m.text) || '').slice(0, 4000),
          done: !m || m.done !== false,
          ts: Number(m && m.ts) || 0,
          tokens: Number(m && m.tokens) || 0,
          turnMs: Number(m && m.turnMs) || 0,
        })) : [],
      };
      if (orbChat && orbChat.isOpen()) orbChat.pushSync();
      syncOrb();
    };
    ipcMain.on('orb:context', onOrbContext);
  }

  function fanoutEvent(tabId, evt) {
    safeSend('hermes:event', { tabId, evt });
    if (orbChat && orbChat.isOpen() && (!orbCtx || orbCtx.tabId === tabId)) {
      orbChat.pushEvent(evt);
    }
  }

  return {
    orbStatus,
    orbSnapshot,
    syncOrb,
    pushOrbChatRunning,
    enterOrb,
    revealBallForChat,
    ensureOrbChat,
    toggleOrbChat,
    applyOrbMode,
    leaveOrb,
    registerContextIpc,
    fanoutEvent,
    getOrbCtx: () => orbCtx,
    isActive: () => orbActive,
    isOrbTabBusy,
    isOrbChatOpen: () => !!(orbChat && orbChat.isOpen()),
    isOrbVisible: () => !!(orb && orb.isVisible()),
    setOrbAccess(a) { orbAccess = a; },
    consumeNativeMinimize() {
      if (!allowNativeMinimize) return false;
      allowNativeMinimize = false;
      return true;
    },
    onTurnStart(tabId) {
      busyTurns += 1;
      if (tabId) busyByTab.set(tabId, (busyByTab.get(tabId) || 0) + 1);
      if (!orbCtx || orbCtx.tabId === tabId) pushOrbChatRunning(true);
      syncOrb();
    },
    onTurnEnd(tabId, summary) {
      busyTurns = Math.max(0, busyTurns - 1);
      if (tabId) {
        const left = (busyByTab.get(tabId) || 0) - 1;
        if (left > 0) busyByTab.set(tabId, left);
        else busyByTab.delete(tabId);
      }
      if (!orbCtx || orbCtx.tabId === tabId) pushOrbChatRunning(isOrbTabBusy(), { summary: summary || null });
      syncOrb();
    },
    pushTurnError(tabId, message) {
      if (orbChat && orbChat.isOpen() && (!orbCtx || orbCtx.tabId === tabId)) {
        orbChat.pushEvent({ type: 'error', text: message });
      }
    },
    onApprovalRequest(req) {
      if (orbChat && orbChat.isOpen() && orbCtx && String(req.tabId) === String(orbCtx.tabId)) {
        return orbChat.pushApproval(req);
      }
      return false;
    },
    syncApprovals(activeApprovals) {
      pendingApprovals = activeApprovals.size;
      syncOrb();
    },
    pushApprovalResolved(payload) {
      if (orbChat) orbChat.pushApprovalResolved(payload);
    },
    closeFocusedWindow(focused) {
      if (orbChat && orbChat.ownsWindow(focused)) { orbChat.close(); return true; }
      if (orb && orb.ownsWindow(focused)) { if (orbChat && orbChat.isOpen()) orbChat.close(); return true; }
      return false;
    },
    notifyApprovalClick(req) {
      if (orbActive) {
        revealBallForChat();
        ensureOrbChat().open();
      } else {
        leaveOrb();
        const mainWindow = getMainWindow();
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
        safeSend('app:focus-tab', req.tabId);
      }
    },
    destroy() {
      if (onOrbContext) { ipcMain.removeListener('orb:context', onOrbContext); onOrbContext = null; }
      if (orbTimer) { clearTimeout(orbTimer); orbTimer = null; }
      if (orb) { orb.destroy(); orb = null; }
      if (orbChat) { orbChat.destroy(); orbChat = null; }
    },
  };
}

module.exports = { createOrbController };
