'use strict';
/**
 * 迷你聊天窗：点球弹出来的那块 380×520 悬浮面板，就地聊天，
 * 不去恢复 1360×860 的主窗口。
 *
 * 关键设计——**共用同一个 chat tab**：
 *   主窗口「收起」只是 hide()，它的渲染层与 tab.items 都还活着，后端事件
 *   照样写进主窗口的 DOM。所以这边发消息时只要拿主窗口上报的 tabId 走同一条
 *   `chat.submit()`，两边天然是同一个会话；主窗口恢复后看到的是完整对话，
 *   不会出现「小窗聊了半天、回主窗一片空白」。
 *
 * 窗口参数的坑与球一致（见 orb.js）：不加 panel 类型、acceptFirstMouse、
 * 透明 + 无边框，圆角由 CSS 裁。
 */
const { app, BrowserWindow, ipcMain, screen, shell } = require('electron');
const path = require('path');
const { WIN_W: ORB_WIN_W, WIN_H: ORB_WIN_H, PILL_H: ORB_PILL_H } = require('./orb');

const W = 612;
const H = 514;
const GAP = 0;
const EDGE = 12;   // 距屏幕工作区的留白
const DRAFT_MAX = 4000;
const TEXT_MAX = 8000;

const clamp = (n, min, max) => Math.min(Math.max(n, min), max);
const safeExternal = (u) => typeof u === 'string' && (/^https:\/\//i.test(u) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(u));

/**
 * @param {object} opts
 * @param {object} opts.log
 * @param {function} opts.getAnchor  () => {x,y,width,height} 球的窗口 bounds
 * @param {function} opts.getContext () => {tabId,sessionId,title,model,theme,messages,running}
 * @param {function} opts.onSubmit   (text) => Promise<{ok:boolean,error?:string,running?:boolean}>
 * @param {function} opts.onAbort    () => void
 * @param {function} opts.onApprove  (requestId, choice) => void
 * @param {function} opts.onExpand   () => void  在 Hermes 主窗口中打开
 * @param {function} opts.onVisibilityChange () => void  开/关之后同步球上的「已展开」态
 */
function createOrbChat(opts) {
  const log = opts.log || { info() {}, warn() {} };

  let win = null;
  let loaded = false;
  let draft = '';
  let blurTimer = null;
  let shrinkTimer = null;
  let closeTimer = null;
  let moveSettleTimer = null;
  let closing = false;
  let programmaticResize = false;
  let dir = 'down';
  let attachSide = 'right';   // 融合球在胶囊的哪一端：'right'（输入条向左伸出）| 'left'（输入条向右伸出）
  const BAR_H = 72;
  const WIN_PAD_X = 16;       // 与 CSS .oc-shell 左右 padding 严格一致
  const WIN_PAD_Y = 14;       // 与 CSS .oc-shell 上下 padding 严格一致（14 + 44 + 14 = BAR_H）
  const BALL_SIZE = ORB_PILL_H || 44;

  function dirForBarY(barY, area) {
    return (barY + BAR_H / 2 > area.y + area.height / 2) ? 'up' : 'down';
  }

  function currentBarY(b) {
    return dir === 'up' ? (b.y + b.height - BAR_H) : b.y;
  }

  function setWindowHeight(nextH) {
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds();
    if (b.height === nextH) return;
    const area = screen.getDisplayMatching(b).workArea;
    const barY = currentBarY(b);
    let nextY = dir === 'up' ? (barY + BAR_H - nextH) : barY;
    nextY = clamp(nextY, area.y + EDGE, Math.max(area.y + EDGE, area.y + area.height - nextH - EDGE));
    programmaticResize = true;
    try { win.setBounds({ x: b.x, y: Math.round(nextY), width: b.width, height: nextH }); }
    finally { programmaticResize = false; }
  }
  let savedSize = (opts.initialSize && opts.initialSize.width >= 320 && opts.initialSize.height >= 400)
    ? { width: opts.initialSize.width, height: opts.initialSize.height } : null;
  let sizeTimer = null;
  let sizeDirty = false;
  const saveSizeSoon = (sz) => {
    if (typeof opts.onSizeChange !== 'function') return;
    sizeDirty = true;
    clearTimeout(sizeTimer);
    sizeTimer = setTimeout(() => {
      sizeTimer = null;
      sizeDirty = false;
      try { opts.onSizeChange(sz); } catch {}
    }, 200);
  };
  /** 上次「自动贴球」时球的屏幕坐标：用户手动拖过小窗之后，
   *  只要球没动就尊重用户摆的位置，别每次点开都把人拖回来。 */
  let placedAnchor = null;

  /** 兜底锚点：球窗口意外不在时，贴主屏右侧偏下（和球的默认位置一致） */
  function defaultAnchor() {
    const a = screen.getPrimaryDisplay().workArea;
    return {
      x: a.x + a.width - ORB_WIN_W - 24,
      y: a.y + Math.round(a.height * 0.62),
      width: ORB_WIN_W,
      height: ORB_WIN_H,
    };
  }

  /** 把后台悬浮球同步到融合球当前的精确屏幕坐标，收起时零跳变 */
  function syncOrbToBar(persist) {
    if (!win || win.isDestroyed() || typeof opts.onSyncAnchor !== 'function') return null;
    const b = win.getBounds();
    const barTop = currentBarY(b);
    const ballTop = barTop + WIN_PAD_Y;
    const ballLeft = attachSide === 'left'
      ? (b.x + WIN_PAD_X)
      : (b.x + b.width - WIN_PAD_X - BALL_SIZE);
    const orbMarginX = Math.round((ORB_WIN_W - BALL_SIZE) / 2);
    const orbMarginY = Math.round((ORB_WIN_H - BALL_SIZE) / 2);
    const pos = { x: Math.round(ballLeft - orbMarginX), y: Math.round(ballTop - orbMarginY) };
    opts.onSyncAnchor(pos, !!persist);
    return pos;
  }

  /** 球与输入条一体融合：把胶囊端头的 44×44 融合球精准叠在桌面小球原坐标上，
   *  根据小球所在屏幕半区自适应向左或向右伸出整条输入框。 */
  function place() {
    if (!win || win.isDestroyed()) return;
    const anchor = opts.getAnchor() || defaultAnchor();
    const [w, h] = win.getSize();
    const anchorW = anchor.width || ORB_WIN_W;
    const anchorH = anchor.height || ORB_WIN_H;
    const ballMarginX = Math.round((anchorW - BALL_SIZE) / 2);
    const ballMarginY = Math.round((anchorH - BALL_SIZE) / 2);
    const ballLeft = anchor.x + ballMarginX;
    const ballTop = anchor.y + ballMarginY;
    const ballRight = ballLeft + BALL_SIZE;
    const anchorCx = anchor.x + Math.round(anchorW / 2);
    const area = screen.getDisplayMatching({
      x: anchorCx,
      y: anchor.y + Math.round(anchorH / 2),
      width: 1,
      height: 1,
    }).workArea;

    const wantBarY = clamp(
      ballTop - WIN_PAD_Y,
      area.y + EDGE,
      Math.max(area.y + EDGE, area.y + area.height - BAR_H - EDGE)
    );
    dir = dirForBarY(wantBarY, area);

    const preferRight = anchorCx >= area.x + area.width / 2;
    const xIfRight = ballRight + WIN_PAD_X - w;
    const xIfLeft = ballLeft - WIN_PAD_X;
    const canFitLeftExtend = xIfRight >= area.x + EDGE;
    const canFitRightExtend = xIfLeft + w <= area.x + area.width - EDGE;

    let x;
    if ((preferRight && canFitLeftExtend) || !canFitRightExtend) {
      attachSide = 'right';
      x = xIfRight;
    } else {
      attachSide = 'left';
      x = xIfLeft;
    }
    let y = dir === 'up' ? (wantBarY + BAR_H - h) : wantBarY;

    x = clamp(x, area.x + EDGE, Math.max(area.x + EDGE, area.x + area.width - w - EDGE));
    y = clamp(y, area.y + EDGE, Math.max(area.y + EDGE, area.y + area.height - h - EDGE));
    programmaticResize = true;
    try { win.setPosition(Math.round(x), Math.round(y)); } finally { programmaticResize = false; }
    placedAnchor = { x: anchor.x, y: anchor.y };
    push('orbchat:state', { dir, side: sideOfBall(), attachSide });
  }

  /** 用户自己拖过 / 缩过窗口：只保证整块面板还在可见区内（换过显示器也能找回来） */
  function clampIntoView() {
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    const width = Math.min(b.width, area.width);
    const height = Math.min(b.height, area.height);
    const maxX = Math.max(area.x + EDGE, area.x + area.width - width - EDGE);
    const maxY = Math.max(area.y + EDGE, area.y + area.height - height - EDGE);
    const x = clamp(b.x, area.x + EDGE, maxX);
    const y = clamp(b.y, area.y + EDGE, maxY);
    if (x !== b.x || y !== b.y || width !== b.width || height !== b.height) {
      win.setBounds({ x: Math.round(x), y: Math.round(y), width, height });
    }
  }

  /** HUD 悬浮条在面板的哪一侧：渲染层据此把「连接轨」画在朝悬浮条那一边。
   *  每次现算而不是缓存——用户拖过面板或换过显示器后方位会变。 */
  function sideOfBall() {
    const anchor = opts.getAnchor() || defaultAnchor();
    if (!win || win.isDestroyed()) return 'bottom';
    const b = win.getBounds();
    const pillCenterX = anchor.x + (anchor.width || ORB_WIN_W) / 2;
    const pillCenterY = anchor.y + (anchor.height || ORB_WIN_H) / 2;
    if (pillCenterY >= b.y + b.height - 16) return 'bottom';
    if (pillCenterY <= b.y + 16) return 'top';
    return pillCenterX >= b.x + b.width / 2 ? 'right' : 'left';
  }

  function context() {
    let ctx = {};
    try { ctx = opts.getContext() || {}; }
    catch (err) {
      log.warn('orbchat', 'context failed', { err: String((err && err.message) || err) });
    }
    return { ...ctx, side: sideOfBall(), dir, attachSide };
  }

  const PUSHABLE = new Set([
    'orbchat:event', 'orbchat:approval', 'orbchat:approval-resolved', 'orbchat:state', 'orbchat:sync',
    'orbchat:focus',
  ]);

  /** 只允许推固定几种事件给面板，且窗口必须已加载完（否则首帧 send 会丢） */
  function push(channel, payload) {
    if (!PUSHABLE.has(channel)) return false;
    if (!win || win.isDestroyed() || !loaded) return false;
    win.webContents.send(channel, payload);
    return true;
  }

  function ensureWindow() {
    if (win && !win.isDestroyed()) return win;
    win = new BrowserWindow({
      width: (savedSize && savedSize.width) || W, height: (savedSize && savedSize.height) || H,
      show: false, frame: false, transparent: true, backgroundColor: '#00000000',
      resizable: true, minWidth: 440, minHeight: 72, maxWidth: 820, maxHeight: 760,
      hasShadow: false, roundedCorners: false, skipTaskbar: true,
      alwaysOnTop: true, acceptFirstMouse: true, autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'orb-chat-preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
        backgroundThrottling: false,
      },
    });
    win.setMenu(null);
    win.setHasShadow(false);
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.alt && input.shift && !input.meta && !input.control
        && (input.code === 'KeyJ' || (typeof input.key === 'string' && input.key.toLowerCase() === 'j'))) {
        event.preventDefault();
        if (typeof opts.onExpand === 'function') opts.onExpand();
      }
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      let origin = '';
      try { origin = new URL(url).origin; } catch {}
      log.warn('orbchat', 'blocked window.open', { origin: origin || 'invalid' });
      return { action: 'deny' };
    });
    win.setAlwaysOnTop(true, 'pop-up-menu', 1);
    try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); } catch { /* 非 macOS */ }
    loaded = false;
    win.webContents.on('did-finish-load', () => {
      loaded = true;
      // 首次加载由渲染层自己 bootstrap；之后每次重开都靠这条 sync 刷新上下文
      push('orbchat:sync', context());
      // 首帧就是在 open() 里亮出来的（那时还没 loaded，focus 推不进去）：这里补一次
      if (win.isVisible()) push('orbchat:focus', {});
    });
    win.on('moved', () => {
      if (!win || win.isDestroyed() || programmaticResize) return;
      const b = win.getBounds();
      const area = screen.getDisplayMatching(b).workArea;
      syncOrbToBar(false);
      if (b.height <= BAR_H + 10) {
        dir = dirForBarY(b.y, area);
        push('orbchat:state', { dir, side: sideOfBall() });
        if (moveSettleTimer) clearTimeout(moveSettleTimer);
        moveSettleTimer = setTimeout(() => {
          moveSettleTimer = null;
          if (!win || win.isDestroyed() || closing) return;
          syncOrbToBar(true);
        }, 220);
        return;
      }
      push('orbchat:state', { side: sideOfBall() });
      if (moveSettleTimer) clearTimeout(moveSettleTimer);
      moveSettleTimer = setTimeout(() => {
        moveSettleTimer = null;
        if (!win || win.isDestroyed() || closing) return;
        const b2 = win.getBounds();
        const area2 = screen.getDisplayMatching(b2).workArea;
        const barY2 = currentBarY(b2);
        const nextDir = dirForBarY(barY2, area2);
        if (nextDir !== dir) {
          dir = nextDir;
          let nextY = dir === 'up' ? (barY2 + BAR_H - b2.height) : barY2;
          nextY = clamp(nextY, area2.y + EDGE, Math.max(area2.y + EDGE, area2.y + area2.height - b2.height - EDGE));
          programmaticResize = true;
          try { win.setPosition(b2.x, Math.round(nextY)); } finally { programmaticResize = false; }
          push('orbchat:state', { dir, side: sideOfBall() });
        }
        syncOrbToBar(true);
      }, 220);
    });
    win.on('resized', () => {
      if (!win || win.isDestroyed() || programmaticResize) return;
      const [w, h] = win.getSize();
      if (h < 200) return;
      savedSize = { width: w, height: h };
      saveSizeSoon(savedSize);
      push('orbchat:state', { side: sideOfBall() });
    });
    win.on('focus', () => {
      if (blurTimer) { clearTimeout(blurTimer); blurTimer = null; }
      if (shrinkTimer) { clearTimeout(shrinkTimer); shrinkTimer = null; }
      if (!closing) {
        const b = win.getBounds();
        const area = screen.getDisplayMatching(b).workArea;
        dir = dirForBarY(currentBarY(b), area);
        setWindowHeight((savedSize && savedSize.height) || H);
        push('orbchat:state', { dir, drawerCollapsed: false, fromFocus: true });
      }
    });
    win.on('blur', () => {
      if (blurTimer) clearTimeout(blurTimer);
      blurTimer = setTimeout(() => {
        blurTimer = null;
        if (!win || win.isDestroyed() || !win.isVisible() || closing) return;
        if (win.isFocused()) return;
        // 失焦时只收起下方聊天抽屉，保留顶部输入框（不自动变回小球），
        // 动画结束后同步把窗口高度缩成单行条，确保下方区域点击直透桌面。
        push('orbchat:state', { drawerCollapsed: true, fromBlur: true });
        if (shrinkTimer) clearTimeout(shrinkTimer);
        shrinkTimer = setTimeout(() => {
          shrinkTimer = null;
          if (win && !win.isDestroyed() && win.isVisible() && !win.isFocused() && !closing) {
            setWindowHeight(BAR_H);
          }
        }, 190);
      }, 150);
    });
    win.on('closed', () => {
      if (blurTimer) { clearTimeout(blurTimer); blurTimer = null; }
      if (shrinkTimer) { clearTimeout(shrinkTimer); shrinkTimer = null; }
      if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
      if (moveSettleTimer) { clearTimeout(moveSettleTimer); moveSettleTimer = null; }
      closing = false;
      win = null; loaded = false;
    });
    win.loadFile(path.join(__dirname, '..', 'renderer', 'orb-chat.html'));
    return win;
  }

  const onDisplayChange = () => { clampIntoView(); };
  try {
    screen.on('display-removed', onDisplayChange);
    screen.on('display-metrics-changed', onDisplayChange);
  } catch {}

  /* ---- IPC（校验 sender：只有这个面板能调） ---- */
  const own = (event) => !!win && !win.isDestroyed() && event.sender === win.webContents;

  function handle(channel, fn) {
    try { ipcMain.removeHandler(channel); } catch { /* 未注册过 */ }
    ipcMain.handle(channel, async (event, ...args) => {
      if (!own(event)) return { ok: false, error: 'forbidden' };
      try { return await fn(...args); }
      catch (err) {
        const msg = String((err && err.message) || err);
        log.warn('orbchat', `${channel}: ${msg}`);
        return { ok: false, error: msg };
      }
    });
  }

  handle('orbchat:bootstrap', () => ({ ...context(), draft }));

  handle('orbchat:sessions', async () => (
    typeof opts.onListSessions === 'function' ? opts.onListSessions() : { currentProfile: '', profiles: [], sessions: [] }
  ));

  handle('orbchat:select-session', async (payload) => (
    typeof opts.onSelectSession === 'function' ? opts.onSelectSession(payload || {}) : { ok: false, error: 'unsupported' }
  ));

  handle('orbchat:models', async () => (
    typeof opts.onListModels === 'function' ? opts.onListModels() : { current: '', models: [] }
  ));

  handle('orbchat:set-model', async (payload) => (
    typeof opts.onSetModel === 'function'
      ? opts.onSetModel(String((payload && payload.model) || ''), String((payload && payload.provider) || ''))
      : { ok: false, error: 'unsupported' }
  ));

  handle('orbchat:send', async (payload) => {
    const text = String((payload && payload.text) || '').trim();
    if (!text) return { ok: false, error: '消息为空' };
    if (text.length > TEXT_MAX) return { ok: false, error: '消息过长（上限 8000 字）' };
    return opts.onSubmit(text);
  });

  handle('orbchat:abort', () => { opts.onAbort(); return { ok: true }; });

  handle('orbchat:approve', (payload) => {
    const p = payload || {};
    const choice = p.choice === 'deny' ? 'deny' : p.choice === 'always' ? 'always' : 'approve';
    if (!p.requestId) return { ok: false, error: '缺少 requestId' };
    const ok = opts.onApprove(String(p.requestId), choice);
    return ok ? { ok: true } : { ok: false, error: '审批已超时或已处理' };
  });

  const onOrbClose = (event) => { if (own(event)) close(); };
  const onOrbExpand = (event) => { if (own(event)) opts.onExpand(); };
  const onOrbDrag = (event, p) => {
    if (!own(event) || !p || !win || win.isDestroyed()) return;
    const nx = Number(p.x);
    const ny = Number(p.y);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
    const b = win.getBounds();
    const probe = { x: Math.round(nx), y: Math.round(ny), width: b.width, height: b.height };
    const inside = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return probe.x >= a.x && probe.y >= a.y
        && probe.x + probe.width <= a.x + a.width
        && probe.y + probe.height <= a.y + a.height;
    });
    let tx = probe.x;
    let ty = probe.y;
    if (!inside) {
      const a = screen.getDisplayMatching({
        x: probe.x + Math.round(b.width / 2), y: probe.y + Math.round(b.height / 2), width: 1, height: 1,
      }).workArea;
      tx = clamp(probe.x, a.x, Math.max(a.x, a.x + a.width - b.width));
      ty = clamp(probe.y, a.y, Math.max(a.y, a.y + a.height - b.height));
    }
    programmaticResize = true;
    try { win.setPosition(Math.round(tx), Math.round(ty)); } finally { programmaticResize = false; }
    syncOrbToBar(false);
    if (b.height <= BAR_H + 10) {
      const a = screen.getDisplayMatching({ x: tx + Math.round(b.width / 2), y: ty + Math.round(BAR_H / 2), width: 1, height: 1 }).workArea;
      const nextDir = dirForBarY(ty, a);
      if (nextDir !== dir) {
        dir = nextDir;
        push('orbchat:state', { dir, side: sideOfBall() });
      }
    }
  };
  const onOrbDragEnd = (event) => {
    if (!own(event) || !win || win.isDestroyed() || closing) return;
    const b = win.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    const barY = currentBarY(b);
    const nextDir = dirForBarY(barY, area);
    if (nextDir !== dir && b.height > BAR_H + 10) {
      dir = nextDir;
      let nextY = dir === 'up' ? (barY + BAR_H - b.height) : barY;
      nextY = clamp(nextY, area.y + EDGE, Math.max(area.y + EDGE, area.y + area.height - b.height - EDGE));
      programmaticResize = true;
      try { win.setPosition(b.x, Math.round(nextY)); } finally { programmaticResize = false; }
      push('orbchat:state', { dir, side: sideOfBall() });
    }
    syncOrbToBar(true);
  };
  const onOrbDraft = (event, text) => {
    if (!own(event)) return;
    draft = String(text == null ? '' : text).slice(0, DRAFT_MAX);
  };
  ipcMain.on('orbchat:close', onOrbClose);
  ipcMain.on('orbchat:expand', onOrbExpand);
  ipcMain.on('orbchat:drag', onOrbDrag);
  ipcMain.on('orbchat:dragend', onOrbDragEnd);
  ipcMain.on('orbchat:draft', onOrbDraft);

  function open() {
    if (blurTimer) { clearTimeout(blurTimer); blurTimer = null; }
    if (shrinkTimer) { clearTimeout(shrinkTimer); shrinkTimer = null; }
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
    closing = false;
    if (!opts.getContext || !opts.getContext().tabId) {
      // 主窗口还没上报 tab（极早期）：不弹空面板，让球先留着
      return false;
    }
    const w = ensureWindow();
    setWindowHeight((savedSize && savedSize.height) || H);
    const anchor = opts.getAnchor() || defaultAnchor();
    // 球自己动过才重新贴靠；否则保留用户手动摆的位置（不然每次点开都被拖回来）
    const anchorMoved = !placedAnchor || placedAnchor.x !== anchor.x || placedAnchor.y !== anchor.y;
    if (anchorMoved) place(); else clampIntoView();
    if (w.isMinimized()) w.restore();
    // 已加载过时先下发 opening 状态再 show()，避免窗口亮起首帧闪现旧态
    if (loaded) push('orbchat:state', { dir, attachSide, closing: false, opening: true, drawerCollapsed: false });
    // macOS：从其它应用按全局快捷键唤起时，必须先激活 Electron 应用本身，
    // 否则悬浮条只浮在顶层却拿不到键盘焦点（输入与 ⌥⇧J / Esc 全部打进背后应用）。
    try { app.focus({ steal: true }); } catch { /* 非 macOS / 无权限 */ }
    w.show();
    w.focus();
    // 面板刚亮出来就把光标放进输入框：点球 / 按 ⌥⇧H 之后可以直接打字，
    // 不用再用鼠标点一下（2026-11-11 要求）。窗口 focus 不等于 DOM 焦点，
    // 所以这里显式再推一条给渲染层；首次加载时 push 会失败，did-finish-load 里补。
    push('orbchat:focus', {});
    if (loaded) push('orbchat:sync', context());
    log.info('orbchat', 'opened');
    if (opts.onVisibilityChange) opts.onVisibilityChange();
    return true;
  }

  function close() {
    if (blurTimer) { clearTimeout(blurTimer); blurTimer = null; }
    if (shrinkTimer) { clearTimeout(shrinkTimer); shrinkTimer = null; }
    if (!win || win.isDestroyed()) return false;
    if (!win.isVisible() || closing) return false;
    closing = true;
    syncOrbToBar(true);
    push('orbchat:state', { closing: true });
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      closeTimer = null;
      // 保持 closing=true 让 isOpen() 返回 false，先让桌面球在融合球原位亮出再隐藏输入窗，零闪烁无缝交接
      if (opts.onVisibilityChange) opts.onVisibilityChange();
      if (win && !win.isDestroyed() && win.isVisible()) win.hide();
      closing = false;
      log.info('orbchat', 'closed');
    }, 215);
    return true;
  }

  function isOpen() {
    return !closing && !!(win && !win.isDestroyed() && win.isVisible());
  }

  function ownsWindow(w) {
    return !!(w && win && !win.isDestroyed() && w === win);
  }

  function pushEvent(evt) { return push('orbchat:event', evt); }
  function pushApproval(req) { return push('orbchat:approval', req); }
  function pushApprovalResolved(p) { return push('orbchat:approval-resolved', p); }
  function pushState(p) { return push('orbchat:state', p); }
  function pushSync() { return push('orbchat:sync', context()); }

  function destroy() {
    if (blurTimer) { clearTimeout(blurTimer); blurTimer = null; }
    if (shrinkTimer) { clearTimeout(shrinkTimer); shrinkTimer = null; }
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
    if (moveSettleTimer) { clearTimeout(moveSettleTimer); moveSettleTimer = null; }
    closing = false;
    if (sizeTimer) { clearTimeout(sizeTimer); sizeTimer = null; }
    if (sizeDirty && savedSize && typeof opts.onSizeChange === 'function') {
      sizeDirty = false;
      try { opts.onSizeChange(savedSize); } catch {}
    }
    try {
      screen.removeListener('display-removed', onDisplayChange);
      screen.removeListener('display-metrics-changed', onDisplayChange);
    } catch {}
    try {
      ipcMain.removeListener('orbchat:close', onOrbClose);
      ipcMain.removeListener('orbchat:expand', onOrbExpand);
      ipcMain.removeListener('orbchat:drag', onOrbDrag);
      ipcMain.removeListener('orbchat:dragend', onOrbDragEnd);
      ipcMain.removeListener('orbchat:draft', onOrbDraft);
    } catch {}
    for (const ch of ['orbchat:bootstrap', 'orbchat:sessions', 'orbchat:select-session', 'orbchat:models', 'orbchat:set-model', 'orbchat:send', 'orbchat:abort', 'orbchat:approve']) {
      try { ipcMain.removeHandler(ch); } catch { /* ignore */ }
    }
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
    loaded = false;
  }

  return { open, close, isOpen, ownsWindow, pushEvent, pushApproval, pushApprovalResolved, pushState, pushSync, destroy, W, H };
}

module.exports = { createOrbChat };
