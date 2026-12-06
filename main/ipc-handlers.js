'use strict';
/* ═══════════ 主进程 IPC 通道注册与回合/审批编排 ═══════════ */
const { BrowserWindow, ipcMain, shell, dialog, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');

const { resolveHermesBin } = require('./services/hermes-chat');
const sessions = require('./services/hermes-sessions');
const { serveStatus } = require('./services/gateway-client');
const hermesGateway = require('./services/hermes-gateway');
const hermesPreview = require('./services/hermes-preview');
const profile = require('./services/hermes-profile');
const yamlCfg = require('./services/hermes-config-yaml');
const hermesExport = require('./services/hermes-export');
const hermesTools = require('./services/hermes-tools');
const hermesMcp = require('./services/hermes-mcp');
const hermesCron = require('./services/hermes-cron');
const hermesPlugins = require('./services/hermes-plugins');
const hermesSkills = require('./services/hermes-skills');
const hermesConfig = require('./services/hermes-config');
const hermesMarket = require('./services/hermes-market');
const hermesCommands = require('./services/hermes-commands');
const diagnostics = require('./services/hermes-diagnostics');
const { createKanbanMode } = require('./services/hermes-kanban-mode');
const { createGroupsService } = require('./services/hermes-groups');

/**
 * 集中注册渲染层（主窗口）所有 IPC 处理通道、危险操作审批流与回合调度。
 * 返回 { submitTurn, respondApproval, activeApprovals, warmPluginsAndSkills } 供生命周期与小球总控复用。
 */
function registerIpcHandlers(deps) {
  const {
    app, log, chat, kanban, warmTimers,
    loadConfig, saveConfig, hermesYamlModel, safeExternal, safeSend, notifyDesktop,
    getMainWindow, orbCtl,
  } = deps;

  /** 统一 IPC 包装：异常不外泄成 Electron 的 "Error occurred in handler"，
   *  脱敏后落日志，并返回稳定形态（数组型调用点可指定 fallback）。 */
  function handle(channel, fn, fallback) {
    ipcMain.handle(channel, async (event, ...args) => {
      try { return await fn(event, ...args); }
      catch (err) {
        const msg = log.redact(String((err && err.message) || err));
        log.error('ipc', `${channel}: ${msg}`);
        return fallback !== undefined ? fallback : { ok: false, error: msg };
      }
    });
  }

  async function ensureBackendReady() {
    if (chat.backendInfo().port) return true;
    try { await chat.backend.whenReady(8000); } catch {}
    return !!chat.backendInfo().port;
  }

  const withBackend = (fn) => async (...args) => {
    if (!await ensureBackendReady()) return { ok: false, error: '后端正在启动，请稍后重试' };
    return fn(...args);
  };

  // 官方模型目录缓存（按 profile 隔离，15s 内复用；支持 refresh 强制穿透后端 1h 缓存）
  let modelOptionsCache = { profile: '', ts: 0, payload: null };
  function invalidateModelOptionsCache() {
    modelOptionsCache = { profile: '', ts: 0, payload: null };
  }
  async function fetchBackendModelOptions(profileName, refresh) {
    const info = chat.backendInfo();
    if (!info || !info.port) return null;
    const qs = new URLSearchParams();
    if (profileName) qs.set('profile', profileName);
    if (refresh) qs.set('refresh', 'true');
    const reqPath = `/api/model/options${qs.toString() ? '?' + qs.toString() : ''}`;
    const headers = { Accept: 'application/json' };
    const useTicket = typeof info.ticketProvider === 'function' && !(typeof info.token === 'string' && info.token.length >= 8);
    if (useTicket) {
      try {
        const ticket = await info.ticketProvider(reqPath);
        if (ticket) headers['X-Hermes-Gateway-Ticket'] = ticket;
      } catch {
        return null;
      }
    } else if (info.token) {
      headers['X-Hermes-Session-Token'] = info.token;
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (v) => { if (settled) return; settled = true; clearTimeout(timer); resolve(v); };
      const req = http.request({ hostname: '127.0.0.1', port: info.port, path: reqPath, method: 'GET', headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) return done(null);
          try { done(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { done(null); }
        });
      });
      const timer = setTimeout(() => { try { req.destroy(); } catch {} done(null); }, refresh ? 12000 : 4000);
      req.on('error', () => done(null));
      req.end();
    });
  }
  async function loadOfficialModelState(opts) {
    const refresh = !!(opts && opts.refresh);
    const local = hermesConfig.modelState();
    const curProf = profile.current() || 'default';
    const now = Date.now();
    if (!refresh && modelOptionsCache.payload && modelOptionsCache.profile === curProf && (now - modelOptionsCache.ts) < 15000) {
      return hermesConfig.mergeOfficialModelState(local, modelOptionsCache.payload);
    }
    const official = await fetchBackendModelOptions(curProf, refresh);
    if (official && Array.isArray(official.providers) && official.providers.length) {
      modelOptionsCache = { profile: curProf, ts: Date.now(), payload: official };
      return hermesConfig.mergeOfficialModelState(local, official);
    }
    return local;
  }

  // ---------------- 对话 / 环境 / 回合 ----------------

  handle('hermes:env', async () => {
    const bin = resolveHermesBin();
    const dbOk = await sessions.dbAvailable();
    let version = '';
    try { version = (await new Promise((res) => {
      const { execFile } = require('child_process');
      execFile(bin, ['--version'], { timeout: 6000 }, (e, out) => res(e ? '' : String(out).trim()));
    })) || ''; } catch {}
    const cfg = loadConfig();
    if (!cfg.model) cfg.model = hermesYamlModel();
    return { hermesBin: bin, hermesFound: fs.existsSync(bin) || bin === 'hermes', version,
      dbOk, dbPath: sessions.getDB(), home: os.homedir(), config: cfg, profile: profile.current() };
  }, { config: { model: '', reasoning: 'none', yolo: false } });

  function focusMainTab(tabId) {
    orbCtl.leaveOrb();
    const win = getMainWindow();
    if (win && !win.isDestroyed()) win.focus();
    safeSend('app:focus-tab', tabId);
  }

  /* 提交一个回合。主窗口（hermes:send）与迷你聊天窗（orbchat:send）共用这一条，
     保证 busyTurns / 球态计数 / 事件投递 / 关闭收尾只有一个口径。 */
  function submitTurn(tabId, payload) {
    const p = payload || {};
    // 项目内新建会话：渲染层可以带 cwd（项目根）。必须是真实存在的绝对目录，
    // 否则丢弃 —— session.create 兜底 homedir，绝不把伪造路径交给 CLI。
    if (typeof p.cwd !== 'string' || !path.isAbsolute(p.cwd) || !fs.existsSync(p.cwd)) p.cwd = undefined;
    orbCtl.onTurnStart(tabId);
    const isInBg = () => {
      const mainWindow = getMainWindow();
      return (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isFocused() || orbCtl.isActive())
        && !orbCtl.isOrbChatOpen();
    };
    chat.submit(tabId, {
      query: p.query, sessionId: p.sessionId, model: p.model, provider: p.provider, reasoning: p.reasoning,
      yolo: p.yolo, toolsets: p.toolsets, skills: p.skills,
      attachments: p.attachments, image: p.image, cwd: p.cwd,
    }, {
      onEvent: (evt) => orbCtl.fanoutEvent(tabId, evt),
      onError: (err) => {
        safeSend('hermes:error', { tabId, message: err.message });
        orbCtl.pushTurnError(tabId, err.message);
        if (isInBg()) {
          notifyDesktop({
            title: 'Hermes 执行出错',
            body: String(err.message || '请回到主窗口查看详情').slice(0, 120),
            onClick: () => focusMainTab(tabId),
          });
        }
      },
      onClose: (summary) => {
        orbCtl.onTurnEnd(tabId, summary);
        safeSend('hermes:close', { tabId, summary });
        const failed = summary && (summary.aborted || summary.error || (summary.exitCode != null && summary.exitCode !== 0));
        if (!failed && isInBg()) {
          notifyDesktop({
            title: 'Hermes 回复已完成',
            body: '点击回到对话查看结果',
            onClick: () => focusMainTab(tabId),
          });
        }
      },
    });
    return chat.getTabState(tabId);
  }

  handle('hermes:send', (_e, payload) => {
    const p = payload || {};
    return submitTurn(p.tabId, p);
  });
  handle('chat:saveClipboardImage', async (_e, dataUrl) => {
    const m = String(dataUrl || '').match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return { ok: false, error: '不支持的图片格式' };
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length || buf.length > 20 * 1024 * 1024) return { ok: false, error: '图片体积超限' };
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const dir = path.join(app.getPath('temp'), 'hermes-clipboard');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `clip-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`);
    fs.writeFileSync(file, buf);
    return { ok: true, path: file };
  });

  handle('hermes:abort', (_e, tabId, opts) => {
    if (opts && opts.close) chat.closeTab(tabId);
    else chat.abort(tabId);
    return true;
  });
  handle('hermes:steer', (_e, tabId, text) => chat.steer(tabId, text));
  // 顺序：先清空旧 profile 态与切换通知（若 host-gateway 模式保留复用连接）
  handle('hermes:tabState', (_e, tabId) => chat.getTabState(tabId));
  // 后端连接状态：读快照 + 手动重连（掉线时侧栏状态点可点）
  handle('chat:status', () => chat.statusSnapshot());
  handle('chat:reconnect', () => chat.reconnect());

  // ---------------- 会话与导出 ----------------

  // 会话管理（网关在线优先走 RPC，离线回落 sqlite3；数组型结果异常时返回 []）
  if (typeof sessions.setGatewayGetter === 'function') sessions.setGatewayGetter(() => chat && chat.gateway);
  handle('sessions:list', (_e, args) => sessions.listSessions(args || {}), []);
  handle('sessions:history', (_e, args) => {
    const a = args || {};
    if (!a.sessionId) return [];
    return sessions.loadHistory(a.sessionId, { limit: a.limit });
  }, []);
  handle('sessions:stats', (_e, sessionId) => sessions.sessionStats(sessionId));
  handle('sessions:search', (_e, q) => sessions.searchMessages(q), []);
  handle('sessions:storage', () => sessions.storageStats());
  handle('sessions:delete', (_e, id) => sessions.deleteSession(id));
  // 会话移到项目：官方 session.workspace.move（换 cwd + git 身份，树分组跟着走）
  handle('sessions:move', (_e, id, cwd) => chat.moveSession(id, cwd));
  handle('sessions:rename', (_e, id, title) => sessions.renameSession(id, title));
  handle('sessions:pin', (_e, id, pinned) => sessions.setPinned(id, pinned));
  handle('sessions:usage', (_e, id) => sessions.sessionUsage(id), null);

  /* ---- 会话导出 ----
     路径由主进程的保存对话框决定，渲染层只传 { sessionId, format, title }，
     拿不到任意可写路径，也不能自己拼 argv。成功后返回落盘路径供「在访达中显示」。 */
  handle('sessions:export', async (e, args) => {
    const a = args || {};
    const fmt = String(a.format || '').toLowerCase();
    const ext = hermesExport.FORMATS[fmt];
    if (!ext) return { ok: false, error: '不支持的导出格式' };
    if (!hermesExport.validSessionId(String(a.sessionId || ''))) return { ok: false, error: '非法会话 id' };
    const safe = String(a.title || 'hermes-session')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'hermes-session';
    const parent = BrowserWindow.fromWebContents(e.sender) || getMainWindow();
    const { canceled, filePath } = await dialog.showSaveDialog(parent, {
      title: '导出会话',
      defaultPath: path.join(app.getPath('downloads'), safe + ext),
      filters: [{ name: fmt.toUpperCase(), extensions: [ext.slice(1)] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    const res = await hermesExport.exportSession({ sessionId: a.sessionId, format: fmt, outPath: filePath });
    if (res.ok) shell.showItemInFolder(res.path);
    return res;
  });

  handle('app:reveal', (_e, p) => {
    if (typeof p !== 'string' || !path.isAbsolute(p)) return false;
    try { shell.showItemInFolder(p); return true; } catch { return false; }
  });

  // ---------------- 多类型预览 ----------------

  // 右侧栏多类型预览（网页 / PDF / 图片 / 文档 / 表格）
  handle('preview:resolve', (_e, input, baseDir) => hermesPreview.resolveLocal(input, baseDir));
  // 文本类才开放内容读取，白名单与 512KB 上限在 hermes-preview 里二次校验
  handle('preview:read', (_e, input, baseDir) => hermesPreview.readText(input, baseDir));
  handle('preview:list-dir', (_e, input, baseDir) => hermesPreview.listDir(input, baseDir));
  handle('preview:pick', async () => {
    const win = getMainWindow();
    const allExts = Array.from(hermesPreview.EXTS, (ext) => ext.replace(/^\./, ''));
    const r = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, {
      title: '选择要预览的文件或目录',
      properties: ['openFile', 'openDirectory'],
      // macOS NSOpenPanel 默认只启用 filters[0] 且隐藏格式下拉菜单，
      // 因此把「支持预览的文件」合集放第一位，保证所有白名单类型立即可选，同时仍不开放 '*'
      filters: [
        { name: '支持预览的文件', extensions: allExts },
        { name: '网页', extensions: ['html', 'htm', 'xhtml', 'svg'] },
        { name: 'PDF', extensions: ['pdf'] },
        { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'ico'] },
        { name: '文档 / 源码', extensions: ['md', 'markdown', 'txt', 'log', 'json', 'jsonl', 'yaml', 'yml', 'xml', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'css', 'scss', 'sh', 'rb', 'go', 'rs', 'java', 'c', 'h', 'cpp', 'sql', 'toml'] },
        { name: '表格', extensions: ['csv', 'tsv'] },
      ],
    });
    if (r.canceled || !r.filePaths?.length) return { ok: false, canceled: true };
    return hermesPreview.resolveLocal(r.filePaths[0]);
  });
  handle('preview:watch', (_e, filePath) =>
    hermesPreview.watch(filePath, (p) => safeSend('preview:changed', { filePath: p })));
  handle('preview:unwatch', () => hermesPreview.unwatch());
  handle('preview:open-external', (_e, target) => {
    if (!target) return { ok: false, error: '路径为空' };
    if (/^https?:\/\//i.test(target)) {
      if (!safeExternal(target)) return { ok: false, error: '仅允许 https 或本机地址' };
      shell.openExternal(target); return { ok: true };
    }
    const r = hermesPreview.resolveLocal(target);
    if (!r.ok) return r;
    if (r.kind === 'url') {
      if (!safeExternal(r.url)) return { ok: false, error: '仅允许 https 或本机地址' };
      shell.openExternal(r.url); return { ok: true };
    }
    shell.openPath(r.filePath);
    return { ok: true, file: r.filePath };
  });

  // ---------------- Kanban 看板与项目空间 ----------------

  const kbPrevStatuses = new Map();
  handle('kanban:board', withBackend(async (_e, opts) => {
    const r = await kanban.board(opts || {});
    if (r && r.ok && Array.isArray(r.columns)) {
      const mainWindow = getMainWindow();
      const bg = !mainWindow || mainWindow.isDestroyed() || !mainWindow.isFocused() || orbCtl.isActive();
      for (const col of r.columns) {
        const list = col && Array.isArray(col.tasks) ? col.tasks : [];
        for (const t of list) {
          if (!t || !t.id) continue;
          const prev = kbPrevStatuses.get(t.id);
          const cur = String(t.status || '');
          if (bg && prev === 'running' && (cur === 'done' || cur === 'blocked' || cur === 'review')) {
            notifyDesktop({
              title: '看板任务状态更新',
              body: `${t.title || t.id} → ${cur === 'done' ? '已完成' : cur === 'blocked' ? '受阻' : '待审阅'}`,
              onClick: () => {
                orbCtl.leaveOrb();
                const win = getMainWindow();
                if (win && !win.isDestroyed()) win.focus();
                safeSend('app:menu-action', 'kanban');
              },
            });
          }
          kbPrevStatuses.set(t.id, cur);
        }
      }
    }
    return r;
  }));
  handle('kanban:task', withBackend((_e, taskId, opts) => kanban.task(taskId, opts || {})));
  handle('kanban:overview', withBackend((_e, opts) => kanban.overview(opts || {})));
  // 侧栏项目树（GET /api/profiles/projects/tree）：会话按项目归组的数据源
  // profile 由主进程注入，渲染层传不进来：这个端点缺省会扫**所有** profile 并按文件夹
  // 合并，不限定就会把别的 profile 的项目并进当前侧栏（会话列表却只读当前 profile）。
  handle('projects:tree', withBackend((_e, opts) =>
    kanban.projectsTree({ ...(opts || {}), profile: profile.current() })));
  handle('kanban:run', withBackend((_e, runId, opts) => kanban.run(runId, opts || {})));
  handle('kanban:create-task', withBackend((_e, input) => kanban.createTask(input || {})));
  handle('kanban:create-board', withBackend((_e, input) => kanban.createBoard(input || {})));
  // 项目（命名工作空间）：列表随 kanban:overview 下发；绑定走 PATCH /boards/{slug}
  handle('kanban:bind-board', withBackend((_e, input) => kanban.bindBoard(input || {})));
  // 建项目没有 REST 端点，唯一官方入口是 CLI 子命令（写 projects.db，用户点击触发）
  handle('kanban:create-project', async (_e, input) => {
    return require('./services/hermes-project-cli').createProject(input || {});
  });
  // 官方 project-dialog 的文件夹选择：原生目录选择器（可多选），只回绝对路径且真实存在的目录。
  // 「打开文件夹为项目」走单选，同一个通道用 multiple:false 收敛。
  handle('project:pick-folders', async (_e, input) => {
    const o = input || {};
    const multiple = o.multiple !== false;
    const win = getMainWindow();
    const r = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, {
      title: multiple ? '添加文件夹' : '选择文件夹',
      buttonLabel: '添加',
      // createDirectory：macOS 原生面板自带「新建文件夹」，用户不必先到访达里建好
      properties: multiple ? ['openDirectory', 'multiSelections', 'createDirectory'] : ['openDirectory', 'createDirectory'],
    });
    if (r.canceled || !Array.isArray(r.filePaths) || !r.filePaths.length) return { ok: false, canceled: true };
    const folders = r.filePaths.filter((p) => {
      if (typeof p !== 'string' || !path.isAbsolute(p)) return false;
      try { return fs.statSync(p).isDirectory(); } catch { return false; }
    }).slice(0, 8);
    return folders.length ? { ok: true, folders } : { ok: false, canceled: true };
  });
  // 在既有目录下新建空文件夹（弹窗里的「新建文件夹…」）；只建一层，父目录必须存在
  handle('project:mkdir', (_e, input) => require('./services/hermes-project-cli').createFolder(input || {}));
  // 既有项目的重命名 / 加文件夹 / 设为活动：argv 由服务层白名单拼装，用户点击触发
  handle('project:action', async (_e, input) => {
    return require('./services/hermes-project-cli').projectAction(input || {});
  });
  // 项目设置弹窗的读写：读完整项目、改名称/描述、维护文件夹（官方 projects.* RPC，方法名写死）
  handle('project:get', (_e, id) => chat.getProject(id));
  handle('project:update', (_e, input) => chat.updateProject(input || {}));
  handle('project:folder', (_e, input) => chat.projectFolder(input || {}));
  // 删除项目：CLI 没有 delete 子命令，官方桌面版走 `projects.delete` RPC。默认只删项目记录、
  // 不动磁盘文件；勾选「同时移到废纸篓」时才把**该项目自己的文件夹**逐个 trashItem（可恢复），
  // 且先读一次项目核对路径，免得渲染层传来任意目录。
  handle('project:delete', async (_e, input) => {
    const o = typeof input === 'string' ? { id: input } : (input || {});
    const id = String(o.id || '');
    const trash = o.trash === true;
    if (!trash) return chat.deleteProject(id);
    const cur = await chat.getProject(id);
    if (!cur || !cur.ok) return cur || { ok: false, error: '读取项目失败' };
    const allowed = new Set((cur.project.folders || []).map((f) => f.path));
    const wanted = (Array.isArray(o.folders) ? o.folders : [])
      .map((p) => String(p || '')).filter((p) => p.startsWith('/'));
    if (!wanted.length) return { ok: false, error: '该项目没有可删除的磁盘文件夹' };
    if (wanted.some((p) => !allowed.has(p))) return { ok: false, error: '文件夹不属于该项目，已取消删除' };
    const trashed = []; const failed = [];
    for (const dir of wanted.slice(0, 8)) {
      try {
        // 目录早就不在了：没什么可移的，跳过而不是把整个删除拦住
        if (!fs.existsSync(dir)) continue;
        if (!fs.statSync(dir).isDirectory()) { failed.push(dir + '（不是文件夹）'); continue; }
        await shell.trashItem(dir); // 走系统废纸篓：可恢复，绝不做硬删除
        trashed.push(dir);
      } catch (e) { failed.push(dir + '：' + String((e && e.message) || e).slice(0, 120)); }
    }
    if (failed.length) {
      return { ok: false, error: '未能全部移到废纸篓，项目记录已保留：' + failed.join('；').slice(0, 300), trashed };
    }
    const r = await chat.deleteProject(id);
    return (r && r.ok) ? { ...r, trashed } : r;
  });
  handle('app:copy', (_e, text) => {
    const s = String(text || '').slice(0, 512);
    if (!s) return false;
    try { clipboard.writeText(s); return true; } catch { return false; }
  });
  handle('kanban:delete-task', withBackend((_e, taskId, opts) => kanban.deleteTask(taskId, opts || {})));
  handle('kanban:submit-task', withBackend((_e, taskId, opts) => kanban.submitTask(taskId, opts || {})));
  // 拆解收集箱任务（调用 CLI 的辅助模型，最长 180s）：渲染层必须先过确认卡，
  // 服务层再要求显式 confirm === true 才发请求。
  handle('kanban:decompose', withBackend((_e, taskId, opts) => kanban.decomposeTask(taskId, opts || {})));
  // 补规格（辅助模型，120s）：同样要求渲染层带 confirm:true，成功会把任务推出收集箱
  handle('kanban:specify', withBackend((_e, taskId, opts) => kanban.specifyTask(taskId, opts || {})));
  // 估算工作量（辅助模型，60s，不改数据）：会计费，所以也要 confirm
  handle('kanban:estimate', withBackend((_e, taskId, opts) => kanban.estimateTask(taskId, opts || {})));
  // 添加评论：追加文本，不计费、不改状态；空白内容在服务层本地就拒。
  handle('kanban:add-comment', withBackend((_e, taskId, opts) => kanban.addComment(taskId, opts || {})));
  // 拖拽指派：改派受让人（可选同时推进到 ready），不启动任何进程
  handle('kanban:reassign', withBackend((_e, taskId, opts) => kanban.reassignTask(taskId, opts || {})));
  // 拖列改状态：把卡片拖进另一列（PATCH /tasks/{id}，body 只放 status）
  handle('kanban:set-status', withBackend((_e, taskId, opts) => kanban.setTaskStatus(taskId, opts || {})));
  handle('kanban:reclaim-task', withBackend((_e, taskId, opts) => kanban.reclaimTask(taskId, opts || {})));
  handle('kanban:archive-task', withBackend((_e, taskId, opts) => kanban.archiveTask(taskId, opts || {})));
  handle('kanban:update-task', withBackend((_e, taskId, opts) => kanban.updateTask(taskId, opts || {})));
  handle('kanban:task-log', withBackend((_e, taskId, opts) => kanban.taskLog(taskId, opts || {})));
  // 拖拽派发：dry_run 预演确认队首就是这张卡片，再真派发 1 个名额
  handle('kanban:dispatch-task', withBackend((_e, taskId, opts) => kanban.dispatchTask(taskId, opts || {})));
  handle('kanban:dispatch', withBackend((_e, opts) => kanban.dispatch(opts || {})));
  handle('kanban:workers', withBackend((_e, opts) => kanban.activeWorkers(opts || {})));

  // ---------------- Gateway 与应用配置 ----------------

  // 消息平台线：统一经 handle() 包装以便脱敏与错误兜底
  handle('gw:status', () => serveStatus());
  handle('gw:overview', () => hermesGateway.overview());
  handle('gw:action', (_e, op) => hermesGateway.action(op));
  handle('gw:cli-status', () => hermesGateway.cliStatus());
  handle('gw:open-file', (_e, kind) => {
    const file = kind === 'env' ? profile.envFilePath() : profile.configPath();
    if (!fs.existsSync(file)) return { ok: false, error: '文件不存在：' + file };
    shell.openPath(file);
    return { ok: true, file };
  });

  handle('cfg:set', (_e, patch) => saveConfig(patch));
  handle('app:openExternal', (_e, url) => {
    if (safeExternal(url)) shell.openExternal(url);
    else log.warn('ipc', 'blocked openExternal', { url: log.redact(url) });
    return true;
  });
  handle('app:path', (_e, name) => {
    const map = { home: os.homedir(), hermesHome: profile.home(), workspace: path.join(__dirname, '..') };
    return map[name] || '';
  });

  /* 渲染层上报真实视口，主进程与窗口 frame 比对。
     窗口比视口大出 4px 以上说明内容区没跟上（典型是右侧白块），
     此时按窗口尺寸重新 setContentSize 把它拉回来。 */
  ipcMain.on('window:viewport', (event, size) => {
    const mainWindow = getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (event.sender !== mainWindow.webContents) return;
    const w = Number(size && size.width);
    const h = Number(size && size.height);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
    const b = mainWindow.getContentBounds();
    if (b.width - w <= 4 && b.height - h <= 4) return;
    log.warn('window', 'viewport drift', { bounds: [b.width, b.height], viewport: [w, h] });
    try {
      mainWindow.setContentSize(b.width, b.height + 1);
      setTimeout(() => {
        const cur = getMainWindow();
        if (cur && !cur.isDestroyed()) cur.setContentSize(b.width, b.height);
      }, 80);
    } catch (err) {
      log.warn('window', 'viewport resync failed', { err: String((err && err.message) || err) });
    }
  });

  // ---------------- 插件 / 技能 / 市场 / CLI 命令 ----------------

  hermesMarket.setEmitter((p) => safeSend('market:progress', p));
  // 插件 / 技能列表走「磁盘缓存 + 后台刷新」：刷新完成时通知渲染层原地重绘，
  // 用户先看到上次运行的结果，不必在页面里等 6–8s 的 CLI 冷启。
  hermesPlugins.setEmitter((p) => safeSend('catalog:updated', p));
  hermesSkills.setEmitter((p) => safeSend('catalog:updated', p));
  hermesTools.setEmitter((p) => safeSend('catalog:updated', p));
  hermesMcp.setEmitter((p) => safeSend('catalog:updated', p));
  handle('market:search', (_e, kind, query, opts) => hermesMarket.search(kind, query, opts || {}));
  handle('market:action', (_e, kind, op, identifier, opts) => hermesMarket.action(kind, op, identifier, opts || {}));
  handle('market:check-updates', (_e, kind) => hermesMarket.checkUpdates(kind));
  handle('plugins:list', (_e, opts) => hermesPlugins.listPlugins(opts || {}));
  handle('plugins:set-enabled', (_e, name, enabled) => hermesPlugins.setPluginEnabled(name, enabled));
  handle('skills:list', (_e, opts) => hermesSkills.listSkills(opts || {}));
  handle('skills:set-enabled', (_e, name, enabled) => hermesSkills.setSkillEnabled(name, enabled));
  // CLI 斜杠命令：目录与执行都走 serve（commands.catalog / slash.exec），
  // 桌面端不实现命令语义，只做「取目录 / 送命令 / 显示结果」。
  // 空闲启动时 WS 还没建立，这里按需建连（与 projects.delete 同一入口），否则目录永远拿不到。
  handle('commands:catalog', async () => {
    try { await chat._ensureGateway(); } catch { /* 连不上就按失败返回，菜单退回本地命令 */ }
    return hermesCommands.catalog(chat.gateway);
  });
  handle('commands:exec', async (_e, args) => {
    try { await chat._ensureGateway(); } catch { /* 交给 exec 统一报错 */ }
    return hermesCommands.exec(chat.gateway, args || {});
  });

  // Profile 切换：串行化，避免快速连点叠加 stop/start 拉起多个后端
  handle('profile:list', () => profile.snapshot());
  let switchChain = Promise.resolve();
  let switchSeq = 0;
  handle('profile:switch', (_e, name) => {
    const my = ++switchSeq;
    const job = switchChain.then(async () => {
      if (my !== switchSeq) return { ok: false, error: '已有切换正在进行' };
      const res = profile.setCurrent(name);
      if (!res.ok || !res.changed) return res;
      // 顺序要紧：宿主机多 profile 复用网关模式下只需清活跃映射，isolated-serve 则重启后端
      chat.abortAll();
      if (chat.backend && chat.backend.mode === 'host-gateway') chat.onProfileSwitch();
      else chat.stopBackend();
      hermesPlugins.invalidate();
      hermesSkills.invalidate();
      hermesTools.invalidate();
      hermesMcp.invalidate();
      hermesMarket.invalidate();
      hermesCommands.invalidate(); // 命令目录按 profile 隔离，切了就作废
      invalidateModelOptionsCache(); // 模型目录按 profile 隔离，切了就作废
      kbPrevStatuses.clear(); // 看板通知状态按 profile 隔离
      try { hermesPreview.unwatch(); } catch {} // 切 profile 时释放旧工作区的文件监听器
      yamlCfg.rewatch();
      if (!chat.backend || chat.backend.mode !== 'host-gateway') chat.startBackend();
      clearTimeout(warmTimers.plugins); clearTimeout(warmTimers.skills);
      warmTimers.plugins = setTimeout(() => { hermesPlugins.warm(); }, 500);
      warmTimers.skills = setTimeout(() => { hermesSkills.warm(); }, 1100);
      log.info('profile', `switched to ${name}`);
      return res;
    });
    switchChain = job.catch(() => {});
    return job;
  });

  // ---------------- Hermes CLI 配置 / 工具集 / MCP / Cron / 诊断 ----------------

  handle('hermes-config:providers', async () => {
    const ms = await loadOfficialModelState();
    if (ms && Array.isArray(ms.providers) && ms.providers.length) {
      return {
        ok: true,
        providers: ms.providers.map((p) => ({ id: p.slug, name: p.label || p.slug, slug: p.slug, baseUrl: p.baseUrl || '', authenticated: p.authenticated !== false, modelCount: Array.isArray(p.models) ? p.models.length : 0 })),
      };
    }
    return hermesConfig.listProviders();
  });
  handle('hermes-config:models', async () => {
    const ms = await loadOfficialModelState();
    if (ms && Array.isArray(ms.models) && ms.models.length) {
      return { ok: true, models: ms.models };
    }
    return hermesConfig.listModels();
  });
  // 只读：对齐官方 /api/model/options（已鉴权提供商 + 模型目录），离线/未就绪时自动回退到本地 config.yaml providers + models.json。
  // 桌面端自己的 config.json 由 env.config.model 给出，两者比较出「配置漂移」。
  handle('hermes-config:model-state', (_e, opts) => loadOfficialModelState(opts));
  // 上游思考输出：只读状态 + 受控写入（display.show_reasoning）。
  // 写入是**改 CLI 配置**，只有渲染层二次确认卡的回调会调它；桌面端不自动写。
  handle('hermes-config:reasoning-display', () => hermesConfig.reasoningDisplay());
  handle('hermes-config:set-reasoning-display', (_e, on) => hermesConfig.setReasoningDisplay(on === true));
  // 看板编排：三档模式 = 两个 CLI 开关的派生值（不单独存模式，避免自相矛盾）。
  // 读走「config.yaml 原文 + 看板 REST」，写 auto_decompose 走 REST、
  // 写 dispatch_in_gateway 走 `hermes config set`（5–7s，且改完必须重启 gateway）。
  // 这是**改 CLI 配置**，只有渲染层二次确认卡的回调会调 set-mode。
  const kanbanMode = createKanbanMode({ kanban, cfg: hermesConfig });
  handle('kanban:orchestration', () => kanbanMode.read());
  handle('kanban:set-mode', (_e, mode) => kanbanMode.apply(String(mode || '')));
  // 只读诊断：白名单 key → argv，渲染层无法传任意命令 / 参数
  handle('diagnostics:run', (_e, key) => diagnostics.run(key));
  handle('diagnostics:memory-files', () => ({ ok: true, files: diagnostics.memoryFiles() }));
  // 工具集：列表走缓存（CLI 6.5–7.5s），开关后的回读仍是真 CLI；名称在服务层过白名单正则
  handle('tools:list', (_e, opts) => hermesTools.listTools(opts || {}));
  handle('tools:toggle', (_e, name, enabled) => hermesTools.setTool(name, !!enabled));
  // MCP 服务器：只读列表 / 连接测试 / 增删（增删带 UI 确认卡，服务层回读确认）
  handle('mcp:list', (_e, opts) => hermesMcp.listServers(opts || {}));
  handle('mcp:test', (_e, name) => hermesMcp.testServer(name));
  handle('mcp:add', (_e, args) => hermesMcp.addServer(args || {}));
  handle('mcp:remove', (_e, name) => hermesMcp.removeServer(name));
  // 定时任务：首屏聚合 / 运行历史 / 四类动作 / 创建（默认暂停）
  handle('cron:overview', () => hermesCron.overview());
  handle('cron:runs', (_e, jobId, limit) => hermesCron.listRuns(jobId, limit));
  handle('cron:action', (_e, op, jobId) => hermesCron.action(op, jobId));
  handle('cron:create', (_e, args) => hermesCron.create(args || {}));
  handle('hermes-config:open-file', (_e, key) => {
    const paths = hermesConfig.configPaths();
    if (!Object.prototype.hasOwnProperty.call(paths, key)) return { ok: false, error: '不允许打开该文件' };
    const file = paths[key];
    if (file && fs.existsSync(file)) { shell.openPath(file); return { ok: true, file }; }
    return { ok: false, error: '文件不存在：' + file };
  });

  // ---------------- 危险操作审批与球上下文 ----------------

  // 主窗口与迷你聊天窗都能表态；任一侧表决后广播 resolved，另一侧立刻把卡片收口，
  // 否则那侧 24s 的自动拒绝定时器还会再发一次（对同一 requestId 的重复表态）。
  const activeApprovals = new Map();
  function emitApprovalDeny(requestId) {
    activeApprovals.delete(requestId);
    safeSend('orb:approval-resolved', { requestId, choice: 'deny' });
    orbCtl.pushApprovalResolved({ requestId, choice: 'deny' });
  }
  function respondApproval(requestId, choice, tabId) {
    const ok = chat.respondApproval(requestId, choice, tabId);
    if (!ok) return false;
    activeApprovals.delete(requestId);
    orbCtl.syncApprovals(activeApprovals);
    safeSend('orb:approval-resolved', { requestId, choice });
    orbCtl.pushApprovalResolved({ requestId, choice });
    return true;
  }
  chat.setApprovalHandler((req) => {
    const toMain = safeSend('hermes:approval', req);
    // 刻意不抢焦点：用户可能正在别的应用里打字，抢焦点比漏看一次更烦人。
    // 球上有珊瑚色「待确认」徽标，面板里有确认卡，回来就能看到。
    const toOrb = orbCtl.onApprovalRequest(req);
    if (!toMain && !toOrb) return false;
    activeApprovals.set(req.requestId, req);
    orbCtl.syncApprovals(activeApprovals);
    const mainWindow = getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isFocused() || orbCtl.isActive()) {
      notifyDesktop({
        title: `需要确认危险操作：${req.tool || '工具调用'}`,
        body: String(req.command || '请回到 Hermes 确认或拒绝该操作').slice(0, 120),
        urgency: 'critical',
        onClick: () => orbCtl.notifyApprovalClick(req),
      });
    }
    return true;
  });
  if (typeof chat.setApprovalTimeoutHandler === 'function') {
    chat.setApprovalTimeoutHandler((req) => {
      if (!req || !req.requestId) return;
      emitApprovalDeny(req.requestId);
      orbCtl.syncApprovals(activeApprovals);
    });
  }
  if (typeof chat.setApprovalClearHandler === 'function') {
    chat.setApprovalClearHandler((ids) => {
      for (const requestId of (ids || [])) emitApprovalDeny(requestId);
      orbCtl.syncApprovals(activeApprovals);
    });
  }
  handle('hermes:approval-respond', (_e, payload) => {
    const p = payload || {};
    return respondApproval(p.requestId, p.choice, p.tabId);
  });

  if (typeof chat.setPromptHandler === 'function') {
    chat.setPromptHandler((req) => {
      const toMain = safeSend('hermes:prompt', req);
      if (!toMain) return false;
      const mainWindow = getMainWindow();
      if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isFocused() || orbCtl.isActive()) {
        notifyDesktop({
          title: req.kind === 'clarify' ? 'Hermes 需要你的回答' : 'Hermes 需要输入凭据',
          body: req.kind === 'clarify'
            ? String((req.questions && req.questions[0] && req.questions[0].question) || '请回答提问').slice(0, 120)
            : String(req.command || req.envVar || '请回到 Hermes 完成输入').slice(0, 120),
          urgency: 'critical',
          onClick: () => orbCtl.notifyApprovalClick(req),
        });
      }
      return true;
    });
  }
  if (typeof chat.setPromptClearHandler === 'function') {
    chat.setPromptClearHandler((ids) => {
      safeSend('hermes:prompt-clear', { ids: Array.isArray(ids) ? ids : [] });
    });
  }
  handle('hermes:prompt-respond', (_e, payload) => {
    const p = payload || {};
    return typeof chat.respondPrompt === 'function'
      ? chat.respondPrompt(p.requestId, p.result, p.tabId)
      : false;
  });

  orbCtl.registerContextIpc();
  // 小球模式：命令面板 / 菜单之外的第三个入口（渲染层主动收起）
  handle('orb:enter', () => orbCtl.enterOrb());

  // ---------------- 群聊（Hosted Rooms，官方 groups.* JSON-RPC + Profile 模型配置） ----------------
  const groupsService = createGroupsService({
    logger: log,
    getBackendInfo: () => chat.backendInfo(),
    rpc: async (method, params, timeoutMs) => {
      await chat._ensureGateway();
      const gw = chat.gateway;
      if (!gw) throw new Error('gateway 连接已重置，请重试');
      return gw.rpc(method, params, timeoutMs);
    },
  });
  handle('groups:capabilities', () => groupsService.capabilities());
  handle('groups:list', (_e, opts) => groupsService.list(opts));
  handle('groups:create', (_e, input) => groupsService.create(input));
  handle('groups:state', (_e, input) => groupsService.state(input));
  handle('groups:log', (_e, input) => groupsService.log(input));
  handle('groups:send', (_e, input) => groupsService.send(input));
  handle('groups:rename', (_e, input) => groupsService.rename(input));
  handle('groups:context', (_e, input) => groupsService.context(input));
  handle('groups:disband', (_e, input) => groupsService.disband(input));
  handle('groups:stop', (_e, input) => groupsService.stop(input));
  handle('groups:continue', (_e, input) => groupsService.continue(input));
  handle('groups:retry', (_e, input) => groupsService.retry(input));
  handle('groups:approve', (_e, input) => groupsService.approve(input));
  handle('groups:profile-models', (_e, input) => groupsService.profileModels(input));
  handle('groups:set-member-model', withBackend((_e, input) => groupsService.setMemberModel(input)));

  return {
    submitTurn,
    respondApproval,
    activeApprovals,
    warmPluginsAndSkills() {
      warmTimers.plugins = setTimeout(() => { hermesPlugins.warm(); }, 1200);
      warmTimers.skills = setTimeout(() => { hermesSkills.warm(); }, 2200);
    },
  };
}

module.exports = { registerIpcHandlers };
