'use strict';
const { app, BrowserWindow, shell, Menu, dialog, powerMonitor, screen, nativeTheme, Notification } = require('electron');
const path = require('path');
const fs = require('fs');

const log = require('./services/logger');
const isDev = process.argv.includes('--dev');

// 受限环境兼容：仅在显式要求时禁用硬件加速，正常环境启用硬件合成提升滚动/动画帧率
if (process.env.HERMES_DISABLE_GPU === '1') app.disableHardwareAcceleration();
process.on('uncaughtException', (err) => log.error('process', 'uncaughtException', { err: log.redact(String((err && err.stack) || err)) }));
process.on('unhandledRejection', (err) => log.error('process', 'unhandledRejection', { err: log.redact(String((err && err.stack) || err)) }));
app.on('child-process-gone', (_e, details) => {
  if (details && details.type === 'GPU') log.warn('app', 'GPU process gone', { reason: details.reason });
});

/* 调试口：仅显式授权时开启。
   旧实现只要 /tmp/hermes_cdp_port 存在就 appendSwitch，而 /tmp 全局可写，
   等于给生产实例开了一个本地任意代码执行的后门。现在只接受进程环境变量
   （启动者显式注入），打包版还需 HERMES_ALLOW_CDP=1 或 --dev。 */
(function enableCDP() {
  if (app.isPackaged && !isDev && process.env.HERMES_ALLOW_CDP !== '1') return;
  const raw = process.env.HERMES_CDP_PORT || (isDev ? '9555' : '');
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return;
  app.commandLine.appendSwitch('remote-debugging-port', String(port));
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
})();

const { ChatChannel } = require('./services/hermes-chat');
const profile = require('./services/hermes-profile');
const yamlCfg = require('./services/hermes-config-yaml');
const hermesPreview = require('./services/hermes-preview');
const { createKanbanClient } = require('./services/hermes-kanban');
const { createOrbAccess, ACCEL_LABEL } = require('./orb-access');
const { createOrbController } = require('./orb-controller');
const { registerIpcHandlers } = require('./ipc-handlers');

/* ---------------- 生产级启动 ----------------
   常驻 `hermes serve` 与 config.yaml 写队列都是进程内状态，多开会拉起多个后端、
   并发写坏配置。取单实例锁，第二个实例聚焦已有窗口后直接退出。 */
let restoreMain = () => {};

function boot() {
  log.init(app.getPath('userData'));
  // 必须在拉起后端之前完成：所有 CLI 子进程靠它拿到 `-p <name>` 与 HERMES_HOME
  profile.init(app.getPath('userData'));

  let mainWindow = null;
  let orbAccess = null;
  let turnOps = null;
  // 连接状态变化 → 推给所有窗口（含小球聊天窗）：掉线要让用户看见，
  // 而不是等下一次操作失败才在 toast 里露一句「连接已重置」
  const pushConnStatus = (st) => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (w && !w.isDestroyed()) { try { w.webContents.send('hermes:status', st); } catch {} }
    }
  };
  const chat = new ChatChannel('', { onStatus: pushConnStatus });
  const kanban = createKanbanClient(() => chat.backendInfo());
  const warmTimers = { plugins: null, skills: null };

  // 进程加载即预热常驻 `hermes serve` 后端（比窗口创建更早，对话零冷启动）
  chat.startBackend();

  // ---- 配置（userData/config.json）----
  const CONFIG_SCHEMA = { model: 'string', modelProvider: 'string', reasoning: 'string', yolo: 'boolean' };
  function configPath() { return path.join(app.getPath('userData'), 'config.json'); }
  function loadConfig() {
    const base = { model: '', modelProvider: '', reasoning: 'none', yolo: false };
    try { return { ...base, ...JSON.parse(fs.readFileSync(configPath(), 'utf8')) }; }
    catch { return base; }
  }
  // 从 hermes 全局配置（当前 profile 的 config.yaml）读默认模型。
  // 与「模型状态」只读通道共用同一个行级解析器，避免两处解析规则漂移。
  function hermesYamlModel() {
    try {
      const yaml = fs.readFileSync(profile.configPath(), 'utf8');
      return require('./services/hermes-config').parseModelBlock(yaml).defaultModel || '';
    } catch { return ''; }
  }
  /** 只接受白名单字段与正确类型：渲染层不能借 cfg:set 往配置里塞任意结构。 */
  function saveConfig(patch) {
    const clean = {};
    for (const [k, v] of Object.entries(patch && typeof patch === 'object' ? patch : {})) {
      if (CONFIG_SCHEMA[k] && typeof v === CONFIG_SCHEMA[k]) clean[k] = v;
    }
    const cfg = { ...loadConfig(), ...clean };
    fs.mkdirSync(path.dirname(configPath()), { recursive: true });
    fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2));
    return cfg;
  }

  /** 外部链接：只允许 https，或本机 loopback（预览开发服务器）。 */
  function safeExternal(url) {
    if (typeof url !== 'string') return false;
    return /^https:\/\//i.test(url) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(url);
  }

  // ---- 主窗口几何持久化与系统通知 ----
  const winStatePath = () => path.join(app.getPath('userData'), 'window-state.json');
  function loadWinState() {
    try {
      const raw = JSON.parse(fs.readFileSync(winStatePath(), 'utf8'));
      const w = Number(raw.width), h = Number(raw.height);
      const out = {
        width: Number.isFinite(w) && w >= 940 ? Math.round(w) : 1360,
        height: Number.isFinite(h) && h >= 600 ? Math.round(h) : 860,
        maximized: !!raw.maximized,
      };
      if (Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
        out.x = Math.round(raw.x);
        out.y = Math.round(raw.y);
      }
      return out;
    } catch {
      return { width: 1360, height: 860, maximized: false };
    }
  }
  let winStateTimer = null;
  function saveWinStateNow() {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || orbCtl.isActive()) return;
    try {
      const maximized = mainWindow.isMaximized();
      const b = maximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
      fs.writeFileSync(winStatePath(), JSON.stringify({
        x: b.x, y: b.y, width: b.width, height: b.height, maximized,
      }), 'utf8');
    } catch { /* ignore */ }
  }
  function scheduleWinStateSave() {
    clearTimeout(winStateTimer);
    winStateTimer = setTimeout(saveWinStateNow, 300);
  }

  const activeNotifications = new Set();
  function notifyDesktop({ title, body, urgency = 'normal', onClick } = {}) {
    try {
      if (process.platform === 'darwin' && app.dock) {
        app.dock.bounce(urgency === 'critical' ? 'critical' : 'informational');
      }
      if (!Notification || !Notification.isSupported()) return;
      const n = new Notification({ title: String(title || 'Hermes'), body: String(body || ''), silent: urgency !== 'critical' });
      activeNotifications.add(n);
      n.on('close', () => activeNotifications.delete(n));
      n.on('click', () => { activeNotifications.delete(n); if (typeof onClick === 'function') { try { onClick(); } catch {} } });
      n.show();
    } catch { /* 通知权限被拒或无桌面会话时静默降级 */ }
  }

  /* ---- 窗口内容区自愈与越界收拢 ----
     macOS 睡眠唤醒、解锁、退出全屏或显示器变化后，AppKit 偶尔只更新窗口
     frame，不同步 WebContentsView；先抖 1px 再复位强制重排。 */
  let healTimer = null;
  function healViewport(reason) {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const [w, h] = mainWindow.getContentSize();
    if (!(w > 0 && h > 0)) return;
    try {
      mainWindow.setContentSize(w, h + 1);
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setContentSize(w, h);
      }, 80);
      log.info('window', 'viewport healed', { reason, size: [w, h] });
    } catch (err) {
      log.warn('window', 'viewport heal failed', { reason, err: String((err && err.message) || err) });
    }
  }
  /** 合并 400ms 内的重复触发，避免唤醒瞬间多个事件各抖一次窗口。 */
  function scheduleViewportHeal(reason) {
    if (healTimer) clearTimeout(healTimer);
    healTimer = setTimeout(() => { healTimer = null; healViewport(reason); }, 400);
  }

  /** 启动与显示器变化后将窗口收拢到所在显示器的 workArea 内。 */
  function fitWindowToDisplay() {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const b = mainWindow.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    const width = Math.min(b.width, area.width);
    const height = Math.min(b.height, area.height);
    const x = Math.min(Math.max(b.x, area.x), area.x + area.width - width);
    const y = Math.min(Math.max(b.y, area.y), area.y + area.height - height);
    if (x === b.x && y === b.y && width === b.width && height === b.height) return;
    log.info('window', 'fit to display', { from: [b.x, b.y, b.width, b.height], to: [x, y, width, height] });
    try { mainWindow.setBounds({ x, y, width, height }); }
    catch (err) { log.warn('window', 'fit to display failed', { err: String((err && err.message) || err) }); }
  }

  function safeSend(channel, payload, wc) {
    const target = wc || mainWindow?.webContents;
    if (target && !target.isDestroyed()) { target.send(channel, payload); return true; }
    return false;
  }

  const orbCtl = createOrbController({
    app, log, chat, kanban,
    loadConfig, saveConfig, safeSend, notifyDesktop,
    getMainWindow: () => mainWindow,
    createWindow: () => createWindow(),
    scheduleViewportHeal,
    getTurnOps: () => turnOps,
  });
  const { enterOrb, leaveOrb, toggleOrbChat, applyOrbMode } = orbCtl;

  function createWindow() {
    const ws = loadWinState();
    mainWindow = new BrowserWindow({
      x: ws.x, y: ws.y, width: ws.width, height: ws.height, minWidth: 940, minHeight: 600,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1a1a18' : '#fbfaf7',
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      trafficLightPosition: process.platform === 'darwin' ? { x: 16, y: 13 } : undefined,
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: true,
      },
    });
    if (ws.maximized) mainWindow.maximize();
    mainWindow.on('resize', scheduleWinStateSave);
    mainWindow.on('move', scheduleWinStateSave);
    mainWindow.on('maximize', scheduleWinStateSave);
    mainWindow.on('unmaximize', scheduleWinStateSave);
    mainWindow.on('close', saveWinStateNow);
    mainWindow.webContents.on('render-process-gone', async (_e, details) => {
      if (details && details.reason === 'clean-exit') return;
      log.error('window', 'render-process-gone', details || {});
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'error',
        title: '界面进程异常退出',
        message: '渲染进程意外终止，是否立即重新加载界面？',
        buttons: ['重新加载', '关闭'],
        defaultId: 0,
      });
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (response === 0) mainWindow.reload();
      else if (response === 1) mainWindow.close();
    });
    mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
    if (isDev) mainWindow.webContents.openDevTools({ mode: 'detach' });
    mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
      // 预览 <webview> 强制隔离：无 preload、无 Node、强沙箱，仅放行 http(s) 或 about:blank
      delete webPreferences.preload;
      delete webPreferences.preloadURL;
      webPreferences.nodeIntegration = false;
      webPreferences.contextIsolation = true;
      webPreferences.sandbox = true;
      const src = String((params && params.src) || '');
      if (src && src !== 'about:blank' && !/^https?:\/\//i.test(src)) {
        event.preventDefault();
      }
    });
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      // GHSA-9f4c-93c8-jc8g (CVE-2026-70608): 绝不在 windowOpenHandler 里拉起外部浏览器，
      // 防止沙箱 iframe / 不可信页面无手势强制触发系统浏览器导航。
      let origin = '<unparseable>';
      try { const u = new URL(url); origin = u.origin === 'null' ? u.protocol : u.origin; } catch {}
      log.warn('window', 'blocked window.open', { origin });
      return { action: 'deny' };
    });
    // 从最小化 / 全屏退出恢复时，窗口 frame 已变而内容区未必跟上，补一次校准
    mainWindow.on('restore', () => scheduleViewportHeal('restore'));
    // 黄灯：收成小球而不是进程序坞（右键菜单里留了「最小化到程序坞」逃生口）
    mainWindow.on('minimize', () => {
      if (orbCtl.consumeNativeMinimize()) return;
      enterOrb();
    });
    mainWindow.on('closed', () => { mainWindow = null; });
    return mainWindow;
  }

  // 预览 <webview> 安全护栏：target="_blank" 留在当前 webview 内跳转；will-navigate 仅放行 http(s)/about:blank
  app.on('web-contents-created', (_event, contents) => {
    if (!contents || contents.getType() !== 'webview') return;
    contents.on('will-navigate', (navEvent, navUrl) => {
      const target = String(navUrl || '');
      if (target && target !== 'about:blank' && !/^https?:\/\//i.test(target)) {
        navEvent.preventDefault();
        log.warn('preview', 'blocked webview navigation', { scheme: target.split(':')[0] || '' });
      }
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(String(url || ''))) {
        try { contents.loadURL(url); } catch {}
      }
      return { action: 'deny' };
    });
  });

  turnOps = registerIpcHandlers({
    app, log, chat, kanban, warmTimers,
    loadConfig, saveConfig, hermesYamlModel, safeExternal, safeSend, notifyDesktop,
    getMainWindow: () => mainWindow,
    orbCtl,
  });

  // ---------------- 生命周期 ----------------
  app.whenReady().then(() => {
    createWindow();
    // 全局快捷键是 app 级资源：必须在 whenReady 之后注册，且只建一次。
    // 收起成球之后主窗口仍 hide 着，⌥⇧H 是用户找回应用的兜底（托盘图标已移除）。
    orbAccess = createOrbAccess({
      userDataDir: app.getPath('userData'),
      log,
      onHotkey: () => toggleOrbChat(),
      onModeChange: (mode) => applyOrbMode(mode),
    });
    orbCtl.setOrbAccess(orbAccess);
    // 错峰预热：timer 集中登记，退出时可清理
    turnOps.warmPluginsAndSkills();
    // 睡眠唤醒 / 解锁是内容区尺寸失同步的高发点（窗口 frame 变了、view 没变）。
    // 等窗口真正回到前台再校准，避免在唤醒动画中间抖尺寸。
    try {
      powerMonitor.on('resume', () => scheduleViewportHeal('resume'));
      powerMonitor.on('unlock-screen', () => scheduleViewportHeal('unlock-screen'));
    } catch (err) {
      log.warn('window', 'powerMonitor unavailable', { err: String((err && err.message) || err) });
    }
    // Dock 图标被点时：球态下先展开主窗口。hotkey 模式的球是隐去的，
    // 所以判据要加上「主窗口本身被 hide 了」，否则点 Dock 会毫无反应。
    app.on('activate', () => {
      if (!mainWindow || mainWindow.isDestroyed()) { createWindow(); return; }
      const hidden = !mainWindow.isVisible();
      const orbActive = orbCtl.isActive();
      if (orbCtl.isOrbVisible() || orbActive || hidden) { leaveOrb(); return; }
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
    // 显示器分辨率 / 排列变化后，窗口可能落到可见区外，重新收拢一次
    setTimeout(fitWindowToDisplay, 300);
    screen.on('display-metrics-changed', () => setTimeout(fitWindowToDisplay, 300));
    screen.on('display-removed', () => setTimeout(fitWindowToDisplay, 300));
    // 异步清理超过 24 小时的剪贴板临时截图，避免 temp/hermes-clipboard 只增不减
    const clipCleanTimer = setTimeout(async () => {
      try {
        const dir = path.join(app.getPath('temp'), 'hermes-clipboard');
        const names = await fs.promises.readdir(dir);
        const cutoff = Date.now() - 24 * 60 * 60 * 1000;
        await Promise.all(names.map(async (name) => {
          const p = path.join(dir, name);
          try {
            const st = await fs.promises.stat(p);
            if (st.isFile() && st.mtimeMs < cutoff) await fs.promises.unlink(p);
          } catch {}
        }));
      } catch {}
    }, 5000);
    if (clipCleanTimer.unref) clipCleanTimer.unref();
  });
  app.on('window-all-closed', () => { chat.abortAll(); if (process.platform !== 'darwin') app.quit(); });
  app.on('will-quit', () => {
    chat.stopBackend();
    if (orbAccess) { orbAccess.destroy(); orbAccess = null; }
    orbCtl.destroy();
    try { hermesPreview.unwatch(); } catch {}
    try { yamlCfg.dispose(); } catch {}
    Object.values(warmTimers).forEach((t) => clearTimeout(t));
    log.info('app', 'will-quit: resources disposed');
  });

  // 应用菜单（生产包不暴露 DevTools 开关）
  const viewMenu = {
    label: '视图',
    submenu: [
      { role: 'reload' },
      ...(isDev || !app.isPackaged ? [{ role: 'toggleDevTools' }] : []),
      { type: 'separator' }, { role: 'togglefullscreen' },
    ],
  };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Hermes', submenu: [
      { role: 'about' },
      { type: 'separator' },
      { label: '偏好设置…', accelerator: 'CmdOrCtrl+,', click: () => { leaveOrb(); safeSend('app:menu-action', 'settings'); } },
      { type: 'separator' },
      ...(process.platform === 'darwin' ? [{ role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }] : []),
      { role: 'quit' },
    ] },
    { label: '编辑', submenu: [
      { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
      { type: 'separator' }, { role: 'find' },
    ] },
    viewMenu,
    { label: '窗口', submenu: [
      { label: '新建会话', accelerator: 'CmdOrCtrl+N', click: () => { leaveOrb(); safeSend('app:menu-action', 'new-session'); } },
      { label: '收起成小圆球', accelerator: 'CmdOrCtrl+Shift+M', click: () => enterOrb() },
      // 只写文案、不挂 accelerator：真正的全局快捷键由 globalShortcut 注册，
      // 这里再挂一次会变成「只在本应用前台生效」的第二套键位，容易互相抢。
      { label: `打开 / 收起迷你聊天窗（${ACCEL_LABEL}）`, click: () => toggleOrbChat() },
      { type: 'separator' },
      { role: 'minimize' }, { role: 'zoom' },
      {
        label: '关闭窗口',
        accelerator: 'CmdOrCtrl+W',
        click: () => {
          const focused = BrowserWindow.getFocusedWindow();
          if (orbCtl.closeFocusedWindow(focused)) return;
          if (focused && focused !== mainWindow) { focused.close(); return; }
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
        },
      },
    ] },
  ]));
  // 第二个实例（再次双击 app）要把球态收回来，而不是去 focus 一颗球
  restoreMain = leaveOrb;
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    restoreMain();
  });
  boot();
} else {
  app.quit();
}
