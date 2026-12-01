'use strict';
/** 3r: Kanban 受控读写与派发边界契约 */
module.exports = function runSuite(ctx) {
  const {
    fs, path, cp, vm, assert,
    ROOT, read, readTree, uniq, collect, stripComments, grabFn,
    MAIN_FILES, mainSrc, preloadSrc, KB_APP_FILES, kbAppSrc, appSrc, rkbApp,
    htmlSrc, htmlIds, CSS_FILES, cssSrc, kbCss, sessSrc, chatSrc, execSrc, orbSrc, readmeSrc,
    section, t,
  } = ctx;

  section('3r. Kanban 看板：受控读写 + 派发、token 不出主进程、代次守卫');
  const kbSrc = read('main/services/hermes-kanban.js');
  // 切片锚点用注释标题而不是某个常量名：常量重构改名时不会让整段断言静默失空
  const KB_ANCHOR = 'Kanban 看板（CLI 原生任务队列）';

  t('四层接线齐备：页面 DOM、两个入口、IPC、preload、renderer', () => {
    assert.ok(htmlSrc.includes('id="kanban-page"') && htmlSrc.includes('class="subpage"'), '缺少看板整页');
    assert.ok(htmlSrc.includes('id="btn-kanban"') && htmlSrc.includes('id="btn-kanban-ir"'), '缺少侧栏 / 图标栏入口');
    for (const ch of ['kanban:board', 'kanban:task', 'kanban:overview', 'kanban:run',
      'kanban:create-task', 'kanban:create-board', 'kanban:delete-task',
      'kanban:submit-task', 'kanban:reassign', 'kanban:dispatch-task',
      'kanban:dispatch', 'kanban:workers', 'kanban:bind-board', 'kanban:create-project',
      'projects:tree']) {
      assert.ok(mainSrc.includes("handle('" + ch + "'"), 'main 缺少 handler ' + ch);
      assert.ok(preloadSrc.includes("ipcRenderer.invoke('" + ch + "'"), 'preload 缺少通道 ' + ch);
    }
    for (const fn of ['kanbanBoard', 'kanbanTask', 'kanbanOverview',
      'kanbanCreateTask', 'kanbanCreateBoard', 'kanbanDeleteTask',
      'kanbanSubmitTask', 'kanbanReassign', 'kanbanDispatchTask',
      'kanbanDispatch', 'kanbanActiveWorkers', 'kanbanBindBoard', 'kanbanCreateProject']) {
      assert.ok(kbAppSrc.includes('a.' + fn + '(') || kbAppSrc.includes('api.' + fn + '('), 'renderer 未调用 ' + fn);
    }
    // 侧栏项目树在会话层消费（不在看板切片里）
    assert.ok(appSrc.includes('api.projectsTree('), 'renderer 未消费项目树');
    assert.ok(mainSrc.includes('chat.backendInfo()'), '主进程未把后端只读快照注入看板客户端');
    assert.ok(read('main/services/hermes-chat.js').includes('backendInfo()'), 'ChatChannel 缺少 backendInfo 快照');
  });
  t('项目树按当前 profile 作用域读，别的 profile 的项目不并进侧栏', () => {
    // GET /api/profiles/projects/tree 的缺省 scope 是 profile=all：不显式限定，CLI 会把
    // 每个 profile 的 projects.db 都读一遍再按文件夹路径合并（_merge_profile_tree），
    // 于是 default 里建的项目会出现在别的 profile 的侧栏里，而会话列表只读当前 profile。
    const at = mainSrc.indexOf("handle('projects:tree'");
    assert.ok(at > 0, '缺少 projects:tree handler');
    const block = mainSrc.slice(at, at + 420);
    assert.ok(block.includes('profile.current()'), '主进程未注入当前 profile，树会退化成全 profile 合并');
    assert.ok(kbSrc.includes('&profile=${encodeURIComponent(who)}'), 'buildPath 未把 profile 拼进 query');
    assert.ok(kbSrc.includes('PROFILE_NAME_RE.test(who)'), 'profile 名未过白名单，可注入任意 query');
    assert.ok(!appSrc.includes('projectsTree({ profile'), '渲染层自己指定了作用域，切 profile 后会指向旧值');
  });
  t('会话 token 只存在于主进程服务层', () => {
    assert.ok(kbSrc.includes("'X-Hermes-Session-Token': info.token"), '服务层未注入会话 token');
    assert.ok(!preloadSrc.includes('X-Hermes-Session-Token'), 'preload 不应接触 token');
    assert.ok(!appSrc.includes('X-Hermes-Session-Token'), 'renderer 不应接触 token');
    assert.ok(!appSrc.includes('HERMES_DASHBOARD_SESSION_TOKEN'), 'renderer 不应读环境变量里的 token');
    assert.ok(!appSrc.includes('backend.token'), 'renderer 不应直接读后端 token');
    assert.ok(!kbAppSrc.includes('127.0.0.1'), 'renderer 不应自己拼后端地址');
  });
  t('读写边界：读固定 GET，写只有十二条白名单，危险端点一律不暴露', () => {
    assert.ok(kbSrc.includes("requestJSON(info, 'GET', pathWithQuery, null, base)"), '读端点未固定 GET');
    assert.ok(kbSrc.includes("method !== 'GET' && method !== 'POST' && method !== 'PATCH' && method !== 'PUT' && method !== 'DELETE'"),
      '写方法未收窄');
    assert.ok(kbSrc.includes('function buildWritePath'), '缺少写路径白名单');
    for (const op of ['createTask', 'createBoard', 'deleteTask', 'submitTask', 'reassign', 'dispatch',
      'orchestration', 'bindBoard', 'decompose', 'specify', 'estimate', 'comment']) {
      assert.ok(kbSrc.includes("case '" + op + "':"), '缺少写端点 ' + op);
    }
    assert.ok(kbSrc.includes('TASK_ID_RE.test(String(p.taskId'), '任务 id 未过正则');
    assert.ok(!kbSrc.includes('execFile') && !kbSrc.includes('child_process') && !kbSrc.includes('spawn('),
      '不得新起 CLI 子进程');
    assert.ok(!kbSrc.includes('sqlite3') && !kbSrc.includes("kanban.db'"), '不得直读 kanban.db');
    for (const op of ['board', 'task', 'run', 'stats', 'assignees', 'boards', 'projects', 'config', 'diagnostics', 'workers']) {
      assert.ok(kbSrc.includes("case '" + op + "':"), '缺少只读端点 ' + op);
    }
    assert.ok(kbSrc.includes('default: return null'), '白名单之外必须拒绝');
    // orchestration 是唯一一条带 body 白名单的写端点，body 必须经 cleanOrchestration 投影；
    // 三条会花 LLM 钱的端点必须走 /tasks/{id}/…（见下方「辅助模型三条路径」）；
    // 其余危险端点仍一律不暴露（/tasks/bulk、/links、/terminate 仍不开放；
    // reclaim 与 archive 仅以显式 confirm === true 门禁暴露）。
    for (const bad of ["'/tasks/bulk'", "'/links'", "'/terminate'"]) {
      assert.ok(!kbSrc.includes(bad), '不得暴露端点 ' + bad);
    }
    const reclaimAt = kbSrc.indexOf('async reclaimTask(');
    assert.ok(reclaimAt > 0 && kbSrc.slice(reclaimAt, reclaimAt + 420).includes('confirm !== true'),
      'reclaimTask 必须要求 confirm === true');
    const archiveAt = kbSrc.indexOf('async archiveTask(');
    assert.ok(archiveAt > 0 && kbSrc.slice(archiveAt, archiveAt + 420).includes('confirm !== true'),
      'archiveTask 必须要求 confirm === true');
    // 裸的文本级 /estimate（无任务、直接吃 title/body 并计费）不开放：
    // 唯一合法形态是 /tasks/{id}/estimate。这两条断言防止有人图省事放行全局端点。
    assert.ok(!kbSrc.includes("return '/estimate'"), '不得暴露文本级 /estimate 端点');
    const estAt = kbSrc.indexOf("case 'estimate':");
    assert.ok(estAt > 0, '缺少估算写端点');
    const estCase = kbSrc.slice(estAt, estAt + 320);
    assert.ok(estCase.includes("'/tasks/' + encodeURIComponent(String(p.taskId)) + '/estimate'"),
      '估算必须挂在具体任务上');
    assert.ok(kbSrc.includes('function cleanOrchestration'), 'orchestration 写 body 未过白名单');
    // bindBoard 的 body 只放行 project_id 一个键（PATCH /boards/{slug}），且必须过 cleanBoardBind
    assert.ok(kbSrc.includes('function cleanBoardBind') && kbSrc.includes("cleanBoardBind(o)"),
      '看板绑项目写 body 未过白名单');
    assert.ok(!/case 'bindBoard':[^}]*default_workdir/.test(kbSrc),
      '绑定项目不得顺带改 default_workdir，防把任意路径写进看板元数据');
    assert.ok(/ORCHESTRATION_KEYS = Object\.freeze\(\[\s*'auto_decompose',\s*'auto_promote_children',\s*'orchestrator_profile',\s*'default_assignee'/.test(kbSrc),
      '编排字段必须锁定为 CLI 端点的四个键');
    assert.ok(!/case 'orchestration':[^}]*dispatch_in_gateway/.test(kbSrc),
      'dispatch_in_gateway 不在 CLI 端点的字段里，不得从 REST 写');
    // write() 分发器必须显式接住每个白名单方法：漏分支会落到 deleteJSON，
    // PUT /orchestration 曾被当成 DELETE 发出去，404 表现为「切换编排没用」。
    const writeFn = kbSrc.slice(kbSrc.indexOf('async function write('), kbSrc.indexOf('return {\n    /** 完整看板'));
    for (const m of ['postJSON', 'patchJSON', 'putJSON', 'deleteJSON']) {
      assert.ok(writeFn.includes(`return ${m}(snap, path`), `write() 缺少 ${m} 分发分支`);
    }
  });
  t('派发边界：默认 dry-run、显式才真跑、上限 8、串行、提交状态写死', () => {
    assert.ok(kbSrc.includes("case 'dispatch':") && kbSrc.includes("return '/dispatch?' + q.toString()"),
      '派发路径不固定');
    assert.ok(kbSrc.includes("p.dryRun === false ? 'false' : 'true'"), 'dry_run 缺省必须是 true');
    assert.ok(kbSrc.includes('o.dryRun !== false'), '客户端缺省必须是纯预览');
    // 上限与 CLI 的 POST /dispatch 默认 max=8 对齐：max_spawn 是「本看板并发上限
    // （running + 本次）」，不是每次批量。以前桌面端自砍到 4，属于无来由的保守。
    assert.ok(kbSrc.includes('const DISPATCH_MAX_SPAWN = 8'), '派发上限必须与 CLI 默认 8 对齐');
    assert.ok(!/DISPATCH_MAX_SPAWN = 4/.test(kbSrc), '旧的 4 上限残留');
    assert.ok(kbSrc.includes('clampMaxSpawn(p.max)'), 'max 未做上限收敛');
    assert.ok(kbSrc.includes('dispatchBusy'), '缺少并发串行锁');
    assert.ok(kbSrc.includes("const SUBMIT_STATUS = 'ready'") && kbSrc.includes('{ status: SUBMIT_STATUS }'),
      'PATCH body 必须由服务层写死');
    assert.ok(kbSrc.includes('const WORKER_FIELDS'), '活跃 worker 缺少字段白名单');
    const wf = kbSrc.slice(kbSrc.indexOf('const WORKER_FIELDS'), kbSrc.indexOf('function strList'));
    for (const bad of ['worker_pid', 'claim_lock', 'claim_expires', 'last_heartbeat_at']) {
      assert.ok(!wf.includes("'" + bad + "'"), 'worker 投影泄漏 ' + bad);
    }
    const pdf = kbSrc.slice(kbSrc.indexOf('function projectDispatch'), kbSrc.indexOf('function projectWorkers'));
    assert.ok(!pdf.includes('workspace_path'), '派发投影出现工作区路径字段');
    assert.ok(pdf.includes('taskId: str(x[0], 80), assignee: str(x[1], 80)'),
      'spawned 三元组必须截断成 id + 受让人');
  });
  t('拆解边界：唯一花 LLM 钱的写路径，必须显式确认 + 独立超长预算', () => {
    // 这是本模块唯一会调用辅助模型（计费）的写操作，三道闸一道都不能少。
    assert.ok(kbSrc.includes("case 'decompose':"), '缺少拆解写端点');
    assert.ok(kbSrc.includes("'/decompose' + suffix"), '拆解路径不固定');
    assert.ok(kbSrc.includes('const DECOMPOSE_TIMEOUT_MS = 200000'), '拆解必须有自己的超长超时（CLI 侧上限 180s）');
    // 6s 的常规预算会把 180s 的模型调用半路掐断，且渲染层不能自己传超时
    assert.ok(kbSrc.includes('const SLOW_BUDGETS = Object.freeze([DECOMPOSE_TIMEOUT_MS, SPECIFY_TIMEOUT_MS, ESTIMATE_TIMEOUT_MS])'),
      '超长预算必须集中在 SLOW_BUDGETS 白名单里');
    assert.ok(kbSrc.includes('SLOW_BUDGETS.includes(timeoutMs) ? timeoutMs : TIMEOUT_MS'),
      '超时预算必须只认模块常量，渲染层不得自选');
    assert.ok(kbSrc.includes("if (o.confirm !== true)"), '缺少 confirm 闸门：任何顺手调用都能触发计费');
    // body 恒为 {}：author 由 CLI 自己算，桌面端不往审计字段里写东西
    assert.ok(kbSrc.includes("write('decompose', 'POST', { board: o.board, taskId: id }, {}, DECOMPOSE_TIMEOUT_MS)"),
      '拆解请求体必须是空的，超时走常量');
    // 失败一次可能已经计过一次费，绝不自动重试
    const fn = kbSrc.slice(kbSrc.indexOf('async decomposeTask('), kbSrc.indexOf('/** 删除任务'));
    assert.ok(!/retry|for\s*\(|while\s*\(/.test(fn), '拆解不得自动重试');
    assert.ok(kbSrc.includes('function projectDecompose') && kbSrc.includes('function kbReason'),
      '缺少拆解结果 / 失败原因的中文投影');
    // 渲染层：按钮只在收集箱出现 + 必须带 confirm:true，并且全局只允许一次在途
    assert.ok(appSrc.includes("const canDelete && isTriage") || appSrc.includes('canDelete && isTriage'),
      '拆解按钮未按 triage 状态显示');
    assert.ok(appSrc.includes("kanbanDecompose(id, { board: KB.filters.board || '', confirm: true })"),
      '渲染层调用拆解必须显式 confirm:true');
    assert.ok(appSrc.includes('KB.decomposeBusy'), '缺少拆解在途锁，连点会拆两次、计两份费');
    assert.ok(appSrc.includes("cmd: `POST /api/plugins/kanban/tasks/${id}/decompose`"),
      '确认卡里必须明示将要发出的请求');
  });
  t('辅助模型三条路径：补规格改数据、估算只读，都要 confirm + 独立预算', () => {
    // 服务层：两条新端点都挂在具体任务下（路径固定、id 过正则）
    assert.ok(kbSrc.includes("case 'specify':"), '缺少补规格端点');
    assert.ok(kbSrc.includes("'/specify' + suffix"), '补规格路径不固定');
    assert.ok(kbSrc.includes("case 'estimate':"), '缺少估算端点');
    assert.ok(kbSrc.includes("'/estimate' + suffix"), '估算路径不固定');
    assert.ok(kbSrc.includes('const SPECIFY_TIMEOUT_MS = 150000')
      && kbSrc.includes('const ESTIMATE_TIMEOUT_MS = 90000'), '两条路径缺少独立预算');
    // confirm 闸门：两条都必须有，且在发请求之前；失败一次可能已计费，不得自动重试
    for (const fn of ['specifyTask', 'estimateTask']) {
      const at = kbSrc.indexOf('async ' + fn + '(');
      assert.ok(at > 0, '缺少方法 ' + fn);
      const body = kbSrc.slice(at, at + 1000);
      const iConfirm = body.indexOf('o.confirm !== true');
      const iWrite = body.indexOf('await write(');
      assert.ok(iConfirm > 0, fn + ' 缺少 confirm 闸门');
      assert.ok(iWrite > iConfirm, fn + ' 的 confirm 必须在发请求之前');
      assert.ok(!/retry|for\s*\(|while\s*\(/.test(body), fn + ' 不得自动重试（失败可能已计费）');
    }
    // 结果投影：估算只透出 5 个数值/短文本字段，工作区与正文一律不上渲染层
    assert.ok(kbSrc.includes('function projectEstimate') && kbSrc.includes('function projectSpecify'),
      '缺少两条结果投影');
    const pe = kbSrc.slice(kbSrc.indexOf('function projectEstimate'), kbSrc.indexOf('const STATUS_REASON'));
    for (const bad of ['workspace_path', 'claim_lock', 'worker_pid']) {
      assert.ok(!pe.includes("'" + bad + "'"), '估算投影泄漏字段 ' + bad);
    }
    // 失败原因中文化：两套 reason 各自有映射，未命中保留原文
    assert.ok(kbSrc.includes('function kbSpecifyReason') && kbSrc.includes('function kbEstimateReason'),
      '缺少补规格 / 估算的原因映射');
    assert.ok(kbSrc.includes('auxiliary.triage_specifier'), '补规格未点明要配哪个 auxiliary 任务');
    // 渲染层：两个按钮 + 两个实现 + 在途锁 + 调用时必须显式 confirm:true
    assert.ok(appSrc.includes('data-kb-specify='), '抽屉缺少补规格按钮');
    assert.ok(appSrc.includes('data-kb-estimate='), '抽屉缺少估算按钮');
    assert.ok(appSrc.includes('function kbSpecifyTask(') && appSrc.includes('function kbEstimateTask('),
      '缺少两个动作的实现');
    assert.ok(appSrc.includes("a.kanbanSpecify(id, { board: KB.filters.board || '', confirm: true })"),
      '补规格必须显式 confirm:true');
    assert.ok(appSrc.includes("a.kanbanEstimate(id, { board: KB.filters.board || '', confirm: true })"),
      '估算必须显式 confirm:true');
    assert.ok(appSrc.includes('KB.specifyBusy') && appSrc.includes('KB.estimateBusy'), '缺少在途锁');
    // 补规格会把卡推出收集箱（triage→todo）：成功后必须回读看板并重开抽屉
    const sf = appSrc.slice(appSrc.indexOf('function kbSpecifyTask('), appSrc.indexOf('function kbEstimateTask('));
    assert.ok(sf.includes('await kanbanLoad(true)') && sf.includes('await openKanbanTask(id, true)'),
      '补规格成功后没回读看板 / 刷新抽屉');
    // 估算结果按 taskId 缓存：重开抽屉不再花第二次钱
    assert.ok(appSrc.includes('KB.estimate[id] = view'), '估算结果未缓存');
    // 三段接线（主进程 / preload / Demo 桥）
    for (const ch of ['kanban:specify', 'kanban:estimate']) {
      assert.ok(mainSrc.includes("handle('" + ch + "'"), '主进程缺少 ' + ch);
      assert.ok(preloadSrc.includes("ipcRenderer.invoke('" + ch + "'"), 'preload 缺少 ' + ch);
    }
    const mockSrc = read('renderer/mock-bridge.js');
    assert.ok(mockSrc.includes('async kanbanSpecify(') && mockSrc.includes('async kanbanEstimate('),
      'Demo 桥缺少两条路径');
  });
  t('评论：追加文本、不计费、不改状态，空 body 本地就拒', () => {
    // 服务层：路径固定挂在任务下；body / author 过 cleanText（控制字符剥除 + 限长）
    assert.ok(kbSrc.includes("case 'comment':") && kbSrc.includes("'/comments' + suffix"),
      '评论端点路径不固定');
    assert.ok(kbSrc.includes('function cleanCommentInput'), '评论 body 未清洗');
    const cf = kbSrc.slice(kbSrc.indexOf('function cleanCommentInput'), kbSrc.indexOf('/** 新建看板'));
    assert.ok(cf.includes('if (!body) return null'), '空 body 必须整体拒绝（CLI 对空白串回 400）');
    assert.ok(cf.includes('cleanText(o.body, 4000)'), '评论 body 未限长');
    assert.ok(cf.includes("cleanText(o.author, 80)"), 'author 未限长（缺省交 CLI 落 dashboard）');
    // addComment：本地空 body 校验在 write 之前；不过模型、没有 confirm 闸（不计费），
    // 但渲染层仍走一次确认卡（与全部受控写操作一致）
    const at = kbSrc.indexOf('async addComment(');
    assert.ok(at > 0, '缺少 addComment 方法');
    const fn = kbSrc.slice(at, at + 900);
    const iEmpty = fn.indexOf("return { ok: false, error: '评论内容不能为空' }");
    const iWrite = fn.indexOf('await write(');
    assert.ok(iEmpty > 0 && iWrite > iEmpty, '空 body 校验必须在发请求之前');
    assert.ok(!/confirm/.test(fn), '评论不计费，不需要 confirm 硬闸（确认卡由渲染层出）');
    assert.ok(!/retry|for\s*\(|while\s*\(/.test(fn), '评论不得自动重试');
    // 渲染层：输入框 + 按钮 + 实现 + 委托分支 + 成功后重读详情
    assert.ok(appSrc.includes('id="kbd-comment-input"') && appSrc.includes('data-kb-comment='),
      '抽屉评论区缺输入框或按钮');
    assert.ok(appSrc.includes('function kbAddComment('), '缺少评论实现');
    assert.ok(appSrc.includes("e.target.closest('[data-kb-comment]')"), '抽屉事件委托缺评论分支');
    assert.ok(appSrc.includes("a.kanbanAddComment(id, { board: KB.filters.board || '', body: text })"),
      '调用未传清洗后的 body');
    const af = appSrc.slice(appSrc.indexOf('function kbAddComment('), appSrc.indexOf('/** 抽屉里的「保存改派」'));
    assert.ok(af.includes("await openKanbanTask(id, true)"), '发布成功后没重读详情刷新评论列表');
    // 接线三段
    assert.ok(mainSrc.includes("handle('kanban:add-comment'"), '主进程缺少 kanban:add-comment');
    assert.ok(preloadSrc.includes("ipcRenderer.invoke('kanban:add-comment'"), 'preload 缺少 kanban:add-comment');
    const mockSrc = read('renderer/mock-bridge.js');
    assert.ok(mockSrc.includes('async kanbanAddComment('), 'Demo 桥缺少评论路径');
  });
  t('抽屉「移到」行：拖列之外的第二条改状态路径（复用 kbDropToStatus，不开新通道）', () => {
    // 渲染：按钮值必须是 KB_GROUP_STATUS 的状态动词；目标列排除当前所在列
    assert.ok(appSrc.includes('id="kbd-actions-move"') && appSrc.includes('data-kb-move="${esc(verb)}"'),
      '抽屉缺「移到」操作行或按钮值不是状态动词');
    assert.ok(appSrc.includes("KB_GROUPS.filter((g) => g.key !== curGroup.key)"),
      '「移到」目标必须排除当前所在列');
    assert.ok(appSrc.includes('const curGroup = KB_GROUPS.find((g) => g.statuses.includes(curSt))'),
      '当前列必须按 KB_GROUPS.statuses 归属判定（archived 不在任何组 → 不出按钮）');
    // 委托：顶部 StatusMenu（#kbd-actions-move）点选项走 kbDropToStatus（同态短路 / running 确认卡 / 写后回读都由它兜底）
    assert.ok(appSrc.includes("e.target.closest('[data-kb-move]')") || appSrc.includes('e.target.closest("[data-kb-move]")'), '抽屉事件委托缺「移到」分支');
    const mvAt = appSrc.indexOf("e.target.closest('[data-kb-move]')");
    const mv = appSrc.slice(mvAt, mvAt + 200);
    assert.ok(mv.includes('kbDropToStatus(KB.detailId'), '「移到」必须复用 kbDropToStatus，不得直连 kanbanSetStatus');
    assert.ok(!mv.includes('kanbanSetStatus'), '「移到」分支不得绕过 kbDropToStatus 直接写');
  });
  t('轻浮层菜单键盘导航：↑↓/Home/End 全覆盖，Esc/Enter 维持既有链路', () => {
    assert.ok(appSrc.includes('function menuArrowNav('), '缺 menuArrowNav 实现');
    assert.ok(appSrc.includes("document.addEventListener('keydown', menuArrowNav, true)"),
      'menuArrowNav 必须以捕获阶段注册（否则菜单内默认滚动先发生）');
    // 覆盖面：五个固定浮层 + 插件/技能页动态 .pp-menu 一个不落
    for (const sel of ['#chip-menu', '#chip-submenu', '#kb-more-menu', '#session-menu', '#pf-menu']) {
      assert.ok(appSrc.includes(`'${sel}'`), 'menuArrowNav 未覆盖 ' + sel);
    }
    assert.ok(appSrc.includes(".find((m) => !m.hidden) || null"), '动态 .pp-menu 必须纳入 openMenuRoot');
    for (const k of ["'ArrowDown'", "'ArrowUp'", "'Home'", "'End'"]) {
      assert.ok(appSrc.includes(`e.key !== ${k}`), 'menuArrowNav 未处理 ' + k);
    }
    // 不抢输入框的箭头键：焦点在 INPUT/TEXTAREA/SELECT 且不在菜单内时直接返回
    assert.ok(appSrc.includes("ae.type !== 'checkbox'"), '必须放行菜单内 checkbox、拦下输入框');
  });
  t('npm run test:ui：UI 冒烟固化（Demo 页通道，不碰 CLI / 不写 ~/.hermes）', () => {
    const pkg = JSON.parse(read('package.json'));
    assert.ok(pkg.scripts['test:ui'] === 'node scripts/test-ui.js', 'package.json 缺 test:ui 脚本');
    const ui = read('scripts/test-ui.js');
    assert.ok(ui.includes("require(path.join(__dirname, '..', 'node_modules', 'ws'))"), 'UI 冒烟必须用仓库内 ws，不引新依赖');
    assert.ok(ui.includes('mock-bridge') === false || ui.includes('renderer'), 'UI 冒烟只服务 renderer/（mock 桥）');
    // 红线：冒烟脚本绝不启动 serve、绝不写 CLI 目录（HERMES_HOME）
    assert.ok(!/hermes\s+serve|HERMES_HOME|\.hermes/.test(ui), 'UI 冒烟不得触碰 CLI / ~/.hermes');
    assert.ok(!ui.includes('fs.writeFile') || ui.includes("path.join(os.tmpdir()"), '截图等输出只能进系统临时目录');
    assert.ok(ui.includes('process.exit(0)') && /process\.exit\(fails\.length \? 1 : 0\)/.test(ui),
      '有失败必须以非零码退出；无 Chrome 时 SKIP 退 0');
  });
  t('派发上限与 CLI 对齐：下拉与双端钳制都是 8', () => {
    const htmlSrc = read('renderer/index.html');
    for (const v of ['1', '2', '3', '4', '5', '6', '7', '8']) {
      assert.ok(htmlSrc.includes(`<option value="${v}">`), '并发下拉缺 ' + v + ' 档');
    }
    const hits = appSrc.match(/Math\.min\(8, Number\(\$\('#kb-dp-max'\)/g) || [];
    assert.ok(hits.length === 2, '渲染层两处（容量计算与发送）都必须钳到 8，实测 ' + hits.length);
    assert.ok(!appSrc.includes('Math.min(4,'), '渲染层残留旧的 4 上限');
  });
  t('新建边界：默认收集箱、幂等键、绝不改 CLI 当前看板指针', () => {
    assert.ok(kbSrc.includes("const CREATE_STATUSES = Object.freeze(['triage', 'ready'])"), '起始状态白名单缺失');
    assert.ok(kbSrc.includes("triage: status !== 'ready'"), '默认必须停在 triage，不能被派发');
    assert.ok(kbSrc.includes('IDEMPOTENCY_RE.test(key)') && kbSrc.includes('idempotency_key: key'), '缺少幂等键');
    assert.ok(kbSrc.includes('function cleanTaskInput') && kbSrc.includes('function cleanBoardInput'), '写 body 未清洗');
    assert.ok(!kbSrc.includes('switch:'), 'createBoard 不得传 switch，避免改 CLI current 指针');
    assert.ok(kbSrc.includes("case 'createBoard': return '/boards';"), '创建看板路径不固定');
    assert.ok(kbSrc.includes('MAX_WRITE_BODY'), '写请求体未限长');
  });
  t('loopback 加固：端口校验、不跟随重定向、超时与响应体上限', () => {
    assert.ok(kbSrc.includes("host: '127.0.0.1'"), '必须锁定 loopback');
    assert.ok(kbSrc.includes('Number.isInteger(port) && port > 0 && port <= 65535'), '端口未严格校验');
    assert.ok(kbSrc.includes('URLSearchParams'), 'query 未编码');
    assert.ok(kbSrc.includes('status >= 300 && status < 400'), '未拒绝重定向');
    assert.ok(kbSrc.includes('TIMEOUT_MS') && kbSrc.includes('MAX_BODY'), '缺少超时 / 体积上限');
    assert.ok(kbSrc.includes('TASK_ID_RE.test') && kbSrc.includes('BOARD_RE.test'), '动态路径未过白名单');
  });
  t('字段白名单投影：工作区路径 / 认领锁 / PID 不得进入渲染层', () => {
    assert.ok(kbSrc.includes('const TASK_FIELDS'), '缺少卡片字段白名单');
    const fields = kbSrc.slice(kbSrc.indexOf('const TASK_FIELDS'), kbSrc.indexOf('const RUN_FIELDS'));
    for (const bad of ['workspace_path', 'claim_lock', 'claim_expires', 'worker_pid', 'idempotency_key']) {
      assert.ok(!fields.includes("'" + bad + "'"), '敏感字段被投影：' + bad);
    }
    assert.ok(kbSrc.includes('MAX_TEXT') && kbSrc.includes('MAX_ITEMS'), '正文 / 列表未封顶');
  });
  t('页面互斥与关闭路径：四处硬编码都覆盖看板', () => {
    assert.ok(appSrc.includes("try { closeKanbanPage(); } catch {}"), 'closeSubpages 未关看板');
    assert.ok(appSrc.includes("if (page.id === 'kanban-page') return;"), 'toggleSubpage 未让看板走专用开关');
    assert.ok(appSrc.includes("pg.id === 'kanban-page'"), 'Escape 未处理看板 / 抽屉');
    assert.ok(appSrc.includes("'/kanban'"), '命令面板缺少 /kanban');
    assert.ok(appSrc.includes('function showKanban(') && appSrc.includes('function closeKanbanPage('), '缺少开关函数');
  });
  t('新建会话必定落到聊天视图：closeSubpages 覆盖全部整页（含市场 / 消息平台）', () => {
    const fn = grabFn(appSrc, 'closeSubpages');
    // 整页清单直接从 index.html 里取：以后新增一个 .subpage 忘了登记，这里就会红
    const ids = [...htmlSrc.matchAll(/id="([a-z0-9-]+)"[^>]*class="[^"]*\bsubpage\b/g)].map((m) => m[1]);
    assert.ok(ids.length >= 5, 'subpage 清单解析失败：' + ids.join(','));
    // 每个整页要么被 #id 直接收起，要么走自己的专用关闭函数（toggleSubpage 对它们会早退）
    const closers = { 'kanban-page': 'closeKanbanPage()', 'gateway-page': 'closeGatewayPage()' };
    for (const id of ids) {
      const ok = fn.includes("'#" + id + "'") || (closers[id] && fn.includes(closers[id]));
      assert.ok(ok, 'closeSubpages 漏关整页：' + id + '（新建会话会停在旧页面上）');
    }
    // 市场页记着来源页并在关闭时把它重新显示出来，顺序反了就等于没关
    const iMk = fn.indexOf("$('#market-page')"), iPl = fn.indexOf("$('#plugins-page')");
    assert.ok(iMk >= 0 && iPl > iMk, '市场页必须排在插件页之前收起');
    const nsa = grabFn(appSrc, 'newSessionAction');
    assert.ok(nsa.includes('closeSubpages()'), '已经在新会话时未关闭子页面（不会跳回聊天）');
    assert.ok(nsa.includes('newTab()'), '新会话分支未建页签');
    assert.ok(appSrc.includes("document.querySelectorAll('.subpage').forEach((pg) => { pg.hidden = true; })"),
      '整页引导按钮的 data-lead="new" 兜底被删');
  });

  t('异步代次守卫与轮询：切页后旧响应不写 DOM，页面隐藏时停轮询', () => {
    assert.ok(kbAppSrc.includes('const my = ++KB.epoch') && kbAppSrc.includes('if (my !== KB.epoch) return'),
      '首屏缺少代次守卫');
    assert.ok(kbAppSrc.includes('const my = ++KB.detailEpoch') && kbAppSrc.includes('my !== KB.detailEpoch'),
      '详情抽屉缺少独立代次戳');
    assert.ok(kbAppSrc.includes('kanbanStopPolling()') && kbAppSrc.includes('page.hidden'),
      '隐藏时未停轮询');
    assert.ok(kbAppSrc.includes('latestEventId'), '未用 latest_event_id 做事件游标');
    assert.ok(kbAppSrc.includes('KB.filters.q = q.value.trim()'), '搜索未接入过滤');
    assert.ok(kbAppSrc.includes('data-kb-session'), '缺少按 session_id 跳会话');
  });
  t('看板样式只用设计 token，双主题与键盘可达性齐备', () => {
    for (const s of ['.kb-col', '.kb-card', '.kb-drawer', '.kb-group', '.kb-status-chip',
      '.kb-modal', '.kb-empty-state', '.kb-columns', '.kb-add-col', '.kb-more-menu',
      '.kb-dispatch', '.kb-dp-col', '.kbd-actions', '.kbd-reassign']) {
      assert.ok(kbCss.includes(s), '缺少核心样式 ' + s);
    }
    // 归组色改成 data-dot 驱动（9 状态 → 5 组后不再按单状态上色）
    assert.ok(kbCss.includes('var(--') && kbCss.includes('[data-dot='), '未使用设计 token / 归组色');
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(kbCss), '出现硬编码色值，深色主题会失配');
    assert.ok(kbCss.includes(':focus-visible'), '卡片 / 控件缺少键盘焦点');
    assert.ok(kbCss.includes('[hidden] { display: none !important; }'), 'display:flex 会盖过 UA 的 hidden');
    assert.ok(kbCss.includes('.compact .kb-group-cards') && kbCss.includes('prefers-reduced-motion'), '缺少窄主区 / 动效降级');
    const emptyCss = (kbCss.match(/\.kb-col\.is-empty[^{]*\{[^}]*\}/g) || []).join('\n')
      + (kbCss.match(/\.kb-empty-state[^{]*\{[^}]*\}/g) || []).join('\n');
    assert.ok(!emptyCss.includes('writing-mode: vertical'), '空状态不得再用竖排文字');
    assert.ok(kbCss.includes('color-mix('), '遮罩必须用主题色混合而非写死色值');
  });
  t('新建弹窗里的每个类都有样式，不许退回浏览器默认正文', () => {
    const start = htmlSrc.indexOf('id="kb-modal-mask"');
    // 弹窗已移出看板页，截块不能再用 </section> 收尾，否则会把后面的浮层一起算进来
    const layerEnd = htmlSrc.indexOf('<!-- /kb-modal-layer -->', start);
    assert.ok(layerEnd > start, '缺少全局弹窗层结束标记');
    const block = htmlSrc.slice(start, layerEnd);
    const kanbanEnd = htmlSrc.indexOf('</section>', htmlSrc.indexOf('id="kanban-page"'));
    assert.ok(start > kanbanEnd, '新建弹窗仍在看板页内，从聊天页打开会跳页');
    const used = new Set();
    for (const m of block.matchAll(/class="([^"]+)"/g)) {
      m[1].split(/\s+/).filter(Boolean).forEach((c) => used.add(c));
    }
    const missing = [...used].filter((c) => !cssSrc.includes('.' + c));
    assert.deepEqual(missing, [], '这些类没有 CSS 规则，会按浏览器默认字体渲染: ' + missing.join(', '));
    assert.ok(/\.kb-fhint\s*\{[^}]*font:\s*400 11px/.test(kbCss), '字段说明字号必须小于 11.5px 的字段标签');
    assert.ok(/\.kb-fhint\s*\{[^}]*var\(--caption\)/.test(kbCss), '字段说明必须用次级文字色，不能抢标签层级');
    // 每次打开弹窗都从空白开始：上次取消/创建的标题不能带进来
    assert.ok(kbAppSrc.includes('taskForm.reset()') && kbAppSrc.includes('boardForm.reset()'),
      '弹窗未在打开时清空表单');
  });
  t('创建 / 派发交互：静态表单、二次确认、写后回读、Esc 最上层', () => {
    for (const id of ['kb-new-task', 'kb-more', 'kb-more-menu', 'kb-modal', 'kb-modal-submit',
      'kb-f-title', 'kb-b-slug', 'kb-board-name', 'kb-head-stat', 'kb-statusbar', 'kb-columns',
      'kb-dispatch-panel', 'kb-dp-preview', 'kb-dp-run', 'kb-dp-max',
      'kb-dp-result', 'kb-dp-workers', 'kb-dp-confirm', 'kb-dp-workers-refresh']) {
      assert.ok(htmlSrc.includes('id="' + id + '"'), '缺少页面元素 ' + id);
    }
    assert.ok(kbAppSrc.includes('idempotencyKey: key'), '表单未带幂等键');
    assert.ok(kbAppSrc.includes("KB.modalBusy = true") && kbAppSrc.includes('submit.disabled = true'), '未防连点');
    assert.ok(kbAppSrc.includes('opConfirm(host, {'), '删除未走二次确认卡');
    assert.ok(kbAppSrc.includes('await kanbanLoad(true); // 写后回读'), '写操作后未回读');
    assert.ok(kbAppSrc.includes('kbSetBackgroundInert(true)') && kbAppSrc.includes('kbSetBackgroundInert(false)'),
      '模态未隔离背景交互树');
    assert.ok(kbAppSrc.includes("guardFieldKey(el, () => kbModalClose())"), '表单 Esc 未阻止冒泡');
    assert.ok(appSrc.includes("if (!$('#kb-modal').hidden) kbModalClose();"), '全局 Esc 未优先关弹窗');
    // 视图切换只剩「⋯」菜单一项，写成三元翻转型（菜单项文字随之变）
    assert.ok(/KB\.view = KB\.view === 'grid' \? 'cols' : 'grid'/.test(kbAppSrc), '缺少双视图切换');
    assert.ok(kbAppSrc.includes('function kbMoreSync()'), '菜单里的视图项文字未同步');
    assert.ok(kbAppSrc.includes("KB.status = KB.status === v ? '' : v"), '缺少状态筛选');
    // 派发：真派发与提交派发都必须过二次确认卡，且写后回读；试运行是纯读
    assert.ok(kbAppSrc.includes('function kbDispatchConfirm()') && kbAppSrc.includes('onGo: () => kbDispatchRun(false)'),
      '真派发未走二次确认卡');
    assert.ok(kbAppSrc.includes('function kbSubmitTask(') && kbAppSrc.includes('onGo: async () =>'),
      '提交派发未走二次确认卡');
    assert.ok(kbAppSrc.includes('dryRun: !!dryRun') && kbAppSrc.includes('kbDispatchRun(true)'),
      '缺少独立的试运行入口');
    assert.ok(kbAppSrc.includes('KB_DP_SUBMITTABLE') && kbAppSrc.includes('data-kb-submit'),
      '抽屉缺少按状态门控的提交派发按钮');
    assert.ok(kbAppSrc.includes('KB.dispatch.epoch') && kbAppSrc.includes('my !== KB.dispatch.epoch'),
      '派发面板缺少代次守卫');
    assert.ok(kbAppSrc.includes('KB.dispatch.busy') && kbAppSrc.includes('preview.disabled = true'),
      '派发按钮未防连点');
    assert.ok(appSrc.includes('kbDispatchToggle(false)') && appSrc.includes('dpCard.remove()'),
      '全局 Esc 未处理派发面板与确认卡');
  });

  t('拖拽派发：投放区齐备、只改指派不越权、真派发仍过二次确认', () => {
    for (const id of ['kb-dock', 'kb-dock-workers', 'kb-dock-hint', 'kb-dock-msg', 'kb-dock-confirm']) {
      assert.ok(htmlSrc.includes('id="' + id + '"'), '缺少投放区元素 ' + id);
    }
    // 拖拽用指针事件而不是 HTML5 DnD：能吞掉误触 click，也不与滚动 / 文本选中打架
    assert.ok(kbAppSrc.includes('function kbDragDown(') && kbAppSrc.includes('function kbDragUp('),
      '缺少指针拖拽骨架');
    assert.ok(!kbAppSrc.includes('dataTransfer') && !appSrc.includes('draggable="true"'),
      '不应依赖 HTML5 拖放：拦不住误触 click，也拦不住拖拽期间的轮询重建');
    assert.ok(kbAppSrc.includes("scroll.addEventListener('pointerdown', kbDragDown)"), '卡片未挂拖拽起点');
    assert.ok(kbAppSrc.includes('KbDrag.suppressClick'), '拖拽结束后未吞掉浏览器补发的 click（会误打开抽屉）');
    // 可拖状态分两档：改派源（running 要先 reclaim，done / archived 再派发没意义）
    // 与拖拽源（多一个 done —— 已完成的卡片要能拖回别的列重开）
    assert.ok(kbAppSrc.includes("const KB_DRAGGABLE = Object.freeze(['triage', 'todo', 'scheduled', 'ready', 'blocked', 'review'])"),
      '可改派状态白名单被改');
    assert.ok(kbAppSrc.includes('const KB_DRAG_SOURCE = Object.freeze([...KB_DRAGGABLE, \'running\', \'done\'])'),
      '拖拽源没有在改派白名单上补 running / done');
    const reassignDecl = kbAppSrc.slice(kbAppSrc.indexOf('const KB_DRAGGABLE'), kbAppSrc.indexOf('const KB_DRAG_SOURCE'));
    assert.ok(!/['"]running['"]/.test(reassignDecl) && !/['"]done['"]/.test(reassignDecl)
      && !/['"]archived['"]/.test(reassignDecl),
      'running / done / archived 不应进入改派白名单');
    assert.ok(kbAppSrc.includes("KB_DRAG_SOURCE.includes(st) ? '1' : '0'"), '卡片未按状态决定可拖性');
    // 落地只做两件 CLI 原生支持的事：PATCH 改派（可顺带 → ready）+ 派发 1 个名额
    assert.ok(kbAppSrc.includes('a.kanbanReassign(taskId, {'), '落地未走改派通道');
    assert.ok(kbAppSrc.includes("assignee: profile, status: 'ready'"), '落地未把卡片推进到 ready');
    assert.ok(kbAppSrc.includes('function kbAskDispatch(') && kbAppSrc.includes("confirmLabel: '立即启动 worker'"),
      '真派发未过二次确认卡');
    assert.ok(kbAppSrc.includes('a.kanbanDispatchTask(taskId'), '确认后未走单卡派发通道');
    assert.ok(kbAppSrc.includes('await kanbanLoad(true); // 写后回读'), '拖拽写操作后未回读');
    // 拖动中不重建投放区、不停轮询，否则正在悬停的投放目标会被换掉
    assert.ok(kbAppSrc.includes('if (KbDrag.on) return; // 拖动中不重建'), '拖动中仍会重建投放区');
    assert.ok(kbAppSrc.includes('KB.busy || KbDrag.on'), '拖动中仍在轮询重渲染');
    // Esc 最上层：拖动中先取消拖动，其次才是投放确认卡
    assert.ok(/if \(KbDrag\.on \|\| KbDrag\.armed\) \{[^}]*kbDragReset\(\)[^}]*return/.test(appSrc),
      'Esc 未优先取消拖动（撤掉拖动后必须 return，不能顺手关页/中断回合）');
    assert.ok(appSrc.includes("'#kb-dock-confirm .op-confirm'"), 'Esc 未处理投放确认卡');
    assert.ok(appSrc.includes("kbDockMsg('', '')") && appSrc.includes("dockCard.innerHTML = ''"),
      '关闭看板未清理投放区状态');
    // 弹窗在 #frame 之外：整块 frame inert 比逐个元素 inert 更强，投放区自然也在交互树外
    assert.ok(kbAppSrc.includes('kbSetBackgroundInert') && /frame\.inert\s*=\s*modalOpen/.test(appSrc),
      '新建弹窗未隔离背景交互树');
    assert.ok(/const modals = \[[^\]]*'#kb-modal'\)/.test(appSrc),
      '新建弹窗未纳入 modalOpen 判定，frame.inert 不会生效');
  });
  t('拖拽派发样式：幽灵卡穿透指针、投放目标高亮、双主题无硬编码色', () => {
    for (const s of ['.kb-dock', '.kb-worker', '.kb-drag-ghost', '.kb-dock-confirm', '.kb-card.is-dragging']) {
      assert.ok(kbCss.includes(s), '缺少拖拽样式 ' + s);
    }
    // 投放区改成「只在拖动时浮现」的浮层：唤醒靠 body.kb-dragging，不再是静态 .is-drag
    assert.ok(kbCss.includes('body.kb-dragging .kb-dock'), '拖动中缺少投放区浮现');
    assert.ok(/\.kb-dock \{[^}]*opacity:\s*0/.test(kbCss) && /\.kb-dock \{[^}]*pointer-events:\s*none/.test(kbCss),
      '投放区平时必须不可见且不吃指针（否则浮层会挡住卡片点击）');
    assert.ok(kbCss.includes('.kb-worker.over'), '缺少悬停投放目标高亮');
    assert.ok(kbCss.includes('.kb-card[data-kb-drag="1"]:hover::after'), '可拖卡片缺少拖拽手柄暗示');
    assert.ok(kbCss.includes('pointer-events: none'), '幽灵卡必须穿透指针，否则 elementFromPoint 命不中 chip');
    assert.ok(kbCss.includes('body.kb-dragging'), '拖动中未禁用文本选中');
    assert.ok(kbCss.includes('.compact .kb-dock-label'), '窄主区未适配投放区');
  });

  /* ---- 拖列改状态：卡片拖进另一列 = 走 CLI 的状态动词（PATCH /tasks/{id}） ---- */
  t('拖列改状态：5 列各落一个 CLI 状态动词，running 与归档都不许手动设', () => {
    // 列 → 状态：进行中列落 review（人不能直接设 running，能做的只是「提交待验收」）
    assert.ok(kbAppSrc.includes("const KB_GROUP_STATUS = Object.freeze({\n  todo: 'todo', ready: 'ready', running: 'review', blocked: 'blocked', done: 'done',\n})"),
      '列到状态的映射被改（running 列必须落 review）');
    const mapDecl = kbAppSrc.slice(kbAppSrc.indexOf('const KB_GROUP_STATUS'),
      kbAppSrc.indexOf('const KB_STATUS_ACTION'));
    assert.ok(!/archived/.test(mapDecl), '已归档列不得成为落地目标（CLI 侧归档单向，误拖没有回退口）');
    assert.ok(!/running:\s*'running'/.test(mapDecl), '不能把任务手动设成 running');
    assert.ok(kbAppSrc.includes('const KB_STATUS_SETTABLE = Object.freeze(Object.values(KB_GROUP_STATUS))'),
      '缺少落地状态的取值白名单');
    // 落地函数：过 IPC 通道、写后回读、同列 no-op、从 running 强制完成要先确认
    assert.ok(kbAppSrc.includes('async function kbDropToStatus('), '缺少拖列落地函数');
    assert.ok(kbAppSrc.includes('a.kanbanSetStatus(taskId, { status: target, board: KB.filters.board || \'\' })'),
      '落地未走 set-status 通道');
    assert.ok(kbAppSrc.includes("if (from === target) { kbDockMsg(`这张卡已经是「${label}」`, ''); return; }"),
      '同列拖拽未短路（会白写一条事件）');
    assert.ok(kbAppSrc.includes("if (from === 'running') {"),
      '从运行中拖出（强制覆盖在跑 worker）未先确认');
    assert.ok(kbAppSrc.includes("confirmLabel: target === 'done' ? '强制标为完成' : `强制改为${label}`"),
      '强制覆盖的确认按钮文案缺失');
    assert.ok(/await kanbanLoad\(true\);\s*\/\/ write-ok|await kanbanLoad\(true\); \/\/ 写后回读/.test(kbAppSrc)
      && kbAppSrc.includes('if (KB.detailId === taskId) openKanbanTask(taskId, true);'),
      '落地后没有回读并刷新抽屉');
    // 拖拽编排：chip 优先，其次才是列；reset 必须把列高亮一起摘掉
    assert.ok(kbAppSrc.includes('kbSetColTarget(chip ? null : kbColAt(x, y));'),
      '悬停判定没有区分「profile chip」与「列」');
    assert.ok(kbAppSrc.includes("el.closest('.kb-col[data-group]')"), '列命中没有限定在 .kb-col[data-group]');
    assert.ok(kbAppSrc.includes('if (KbDrag.col && KbDrag.col.el) KbDrag.col.el.classList.remove(\'over\');'),
      '拖动结束没有摘掉列高亮');
    assert.ok(kbAppSrc.includes("if (col) kbDropToStatus(id, col, from);"),
      '松手没有把落点列交给状态推进');
    // 主进程 / preload / 服务层三段白名单
    assert.ok(mainSrc.includes("handle('kanban:set-status'"), '主进程缺少 kanban:set-status 通道');
    assert.ok(preloadSrc.includes("invoke('kanban:set-status'"), 'preload 缺少 kanbanSetStatus');
    assert.ok(kbSrc.includes("const SET_STATUSES = Object.freeze(['triage', 'todo', 'ready', 'review', 'blocked', 'scheduled', 'done'])"),
      '服务层状态白名单被改');
    assert.ok(kbSrc.includes("case 'setStatus':"), 'buildWritePath 缺少 setStatus 分支');
    assert.ok(kbSrc.includes("if (status === 'running')"), '服务层未拦 running');
    assert.ok(kbSrc.includes('kbStatusReason('), '缺少状态拒绝原因中文化');
    assert.ok(kbSrc.includes('还有没做完的父任务'), '409 的父任务原因未中文化');
    // Demo 桥 + 落点高亮样式
    assert.ok(read('renderer/mock-bridge.js').includes('async kanbanSetStatus('), 'Demo 桥缺少 kanbanSetStatus');
    assert.ok(kbCss.includes('.kb-col.over'), '缺少列落点高亮样式');
  });

  /* ---- 3r-2. 侧栏项目树：会话按项目归组 + 项目内新建会话（cwd 管道） ---- */
  t('侧栏项目树：数据只来自 /api/profiles/projects/tree 投影，时间分组不重复显示已归组会话', () => {
    // 服务层：唯一走 profiles 前缀的读端点；前缀白名单只放行两个值
    assert.ok(kbSrc.includes("const PROFILE_BASE = '/api/profiles'"), '缺少 profiles 前缀常量');
    assert.ok(/function requestJSON\(info, method, pathWithQuery, body, base(?:, timeoutMs)?\)/.test(kbSrc),
      'requestJSON 未开放前缀参数');
    assert.ok(kbSrc.includes('BASES.includes(base) ? base : PLUGIN_BASE'), '请求前缀未按白名单收敛');
    assert.ok(kbSrc.includes("case 'projectsTree':"), '缺少项目树读端点');
    assert.ok(kbSrc.includes('function projectTree(') && kbSrc.includes('function projectTreeRow('),
      '缺少树投影函数');
    // 会话行白名单：cwd / 成本 / 血缘不上渲染层
    assert.ok(kbSrc.includes("const TREE_SESSION_FIELDS = Object.freeze(['id', 'title', 'preview', 'started_at', 'last_active'])"),
      '树会话行字段白名单被改动');
    // 渲染层：refreshSessions 并行拉树、失败降级为纯时间分组；preview 行与认领 id 排除集合
    assert.ok(appSrc.includes("api.projectsTree({ previewLimit: 3 })"), '渲染层未按 3 条预览拉项目树');
    assert.ok(appSrc.includes('!p.isNoProject'), '未归类桶不得渲染成项目分组');
    // 侧栏只显示显式项目：auto 项目（CLI 按 cwd/git 根动态推导）必须在树落地时滤掉，
    // 且两条落地路径（首屏刷新 / 冷启自愈）都走同一过滤器，否则认领集合会把会话吞掉
    assert.ok(appSrc.includes('function sidebarProjectNodes(') && appSrc.includes('!p.isAuto'),
      '缺少 auto 项目源头过滤');
    assert.strictEqual((appSrc.match(/state\.projectsTree = sidebarProjectNodes\(/g) || []).length, 2,
      '两条树落地路径未共用过滤器');
    assert.ok(appSrc.includes('const projects = (!searching && Array.isArray(state.projectsTree)) ? state.projectsTree : []'),
      '渲染与认领集合未共用同一份项目列表');
    assert.ok(appSrc.includes('const claimed = new Set()'), '缺少已归组会话排除集合');
    assert.ok(appSrc.includes('sessionItemEl('), '项目预览行未复用会话行渲染');
    assert.ok(appSrc.includes("older: { label: '其他会话'") && appSrc.includes('function dateDividerEl('),
      '缺少剩余会话分组（今天 / 昨天 / 其他会话）与折叠分隔条');
    // 样式类必须在 styles.css 有规则（CSS class 契约）
    for (const cls of ['.s-proj', '.s-pname', '.s-pcount', '.s-pnew', '.s-pmore',
      '.s-ptoggle', '.s-pcaret', '.s-pempty', '.s-pshow', '.s-psess']) {
      assert.ok(cssSrc.includes(cls), '缺少样式规则 ' + cls);
    }
  });
  t('会话显示名：标题 → 预览 → 未命名会话，id 式标题不算标题', () => {
    // 官方 lib/chat-runtime sessionTitle 同序；服务层 title 会退化成 session id，不能再原样显示
    assert.ok(appSrc.includes('function sessionLabel(s)'), '缺少会话显示名兜底');
    const anchor = 'function sessionLabel(s)';
    const body = appSrc.slice(appSrc.indexOf(anchor), appSrc.indexOf('function sessionItemEl('));
    assert.ok(body.includes("const title = raw && raw !== id ? raw : ''"), '未过滤 id 式标题');
    assert.ok(/return title \|\| preview \|\| '未命名会话'/.test(body), '标题回退顺序不符官方');
    // 三处显示口都要走同一个兜底：侧栏行、搜索过滤、打开会话后的页签标题
    assert.ok(appSrc.includes("hlMark(sessionLabel(s), query)"), '侧栏行未使用显示名兜底');
    assert.ok(appSrc.includes('sessionLabel(s).toLowerCase().includes(ql)'), '搜索未匹配显示名');
    assert.ok(appSrc.includes("|| (known ? sessionLabel(known) : '') || '未命名会话'"),
      '打开空会话后页签标题仍回落成 session id');
  });
  t('项目分组折叠与分页：官方 WorkspaceHeader / ShowMoreRow 同语义', () => {
    // 折叠状态存「解析后的布尔」：有会话默认展开、空项目默认收起，用户显式选择优先
    assert.ok(appSrc.includes("const SB_PROJECT_OPEN_KEY = 'sb-project-open'"), '缺少折叠状态存储键');
    assert.ok(appSrc.includes('function projectOpen(id, fallback)'), '缺少折叠状态读取');
    assert.ok(appSrc.includes('function setProjectOpen(id, open)'), '缺少折叠状态写入');
    assert.ok(appSrc.includes("typeof v === 'boolean' ? v : !!fallback"), '折叠默认值未按「有会话才展开」解析');
    assert.ok(appSrc.includes('const open = projectOpen(pid, (p.sessionCount || 0) > 0)'), '项目分组未按会话数决定默认展开');
    // 头部是开关：aria-expanded + 点名字切换；收起时不渲染任何会话行
    assert.ok(/class="s-ptoggle" type="button" aria-expanded="\$\{open \? 'true' : 'false'\}"/.test(appSrc),
      '项目行缺少 aria-expanded 开关');
    assert.ok(appSrc.includes('setProjectOpen(pid, !open)') && appSrc.includes('focusProjectToggle(pid)'),
      '折叠后未切换状态或未归还焦点');
    assert.ok(appSrc.includes('if (!open) continue;'), '收起状态仍渲染了会话行');
    // 展开空项目显示占位（官方 noSessions）
    assert.ok(appSrc.includes("empty.textContent = '暂无会话'"), '空项目展开后没有占位提示');
    // 分页：首屏 5 条，「再显示」每次 +50（官方 SIDEBAR_GROUP_PAGE / PROJECT_SESSION_PAGE）
    assert.ok(appSrc.includes('const SB_PROJECT_PAGE = 5;') && appSrc.includes('const SB_PROJECT_STEP = 50;'),
      '分页尺寸与官方不一致');
    assert.ok(appSrc.includes('中再显示 ${page} 个'), '缺少「再显示 N 个」分页行');
    assert.ok(appSrc.includes('sbProjectShown.set(pid, shown + SB_PROJECT_STEP)'), '分页点击未推进已显示行数');
    // 分组取数：树预览 + 本地列表按 sessionIds 补齐，标题用本地（带首条用户消息回退）
    assert.ok(appSrc.includes('function projectSessionRows(p, byId, liveIds)'), '缺少项目分组取数函数');
    assert.ok(appSrc.includes('if (!liveIds.has(id)) continue;'), '无数据的认领 id 被伪造成空行');
    // 「＋」先展开目标分组（官方 prepareWorkspaceTarget），否则新会话落进收起的项目
    assert.ok(/if \(proj\) setProjectOpen\(proj\.id, true\);/.test(appSrc), '新建会话前未展开目标项目');
  });
  t('项目内新建会话：cwd 从项目根一路传到 session.create，主进程校验绝对路径 + 目录存在', () => {
    // 渲染层：项目行「＋」→ newTabInProject（带 cwd 的新页签）；send payload 带 cwd
    assert.ok(appSrc.includes('function newTabInProject('), '缺少项目内新建入口');
    assert.ok(/if \(p\.startsWith\('\/'\)\) t\.cwd = p;/.test(appSrc), '新建页签未记录项目根');
    assert.ok(/cwd: tab\.cwd \|\| undefined,/.test(appSrc), '发送回合未携带项目 cwd');
    // 主进程：submitTurn 只放行真实存在的绝对目录（伪造路径丢弃，session.create 兜底 homedir）
    const submitAnchor = 'function submitTurn(tabId, payload)';
    const submitSlice = mainSrc.slice(mainSrc.indexOf(submitAnchor));
    assert.ok(/typeof p\.cwd !== 'string' \|\| !path\.isAbsolute\(p\.cwd\) \|\| !fs\.existsSync\(p\.cwd\)/.test(submitSlice),
      '主进程未校验 cwd（绝对路径 + 目录存在）');
    assert.ok(submitSlice.includes('p.cwd = undefined'), '非法 cwd 未被丢弃');
    // CLI 侧的承接：session.create 的 cwd 参数兜底 homedir（链条终点必须真的用上 cwd）
    const chatSrc = read('main/services/hermes-chat.js');
    assert.ok(chatSrc.includes('cwd: this.opts.cwd || os.homedir()'), 'session.create 未接 cwd');
  });

};
