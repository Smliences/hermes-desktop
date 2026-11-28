'use strict';
/** 3ag..3ag2, 3al, 3an..3ao: 看板二/三期、工作空间项目与进度条契约 */
module.exports = function runSuite(ctx) {
  const {
    fs, path, cp, vm, assert,
    ROOT, read, readTree, uniq, collect, stripComments, grabFn,
    MAIN_FILES, mainSrc, preloadSrc, KB_APP_FILES, kbAppSrc, appSrc, rkbApp,
    htmlSrc, htmlIds, CSS_FILES, cssSrc, kbCss, sessSrc, chatSrc, execSrc, orbSrc, readmeSrc,
    section, t,
  } = ctx;

  section('3ag. 看板重设计：9 个 CLI 状态归 5 组，统计与筛选合一');
  const kbGroupBlock = kbAppSrc.slice(kbAppSrc.indexOf('const KB_GROUPS'), kbAppSrc.indexOf('const KB_STATUS_LABEL'));
  t('归组映射：待办 / 就绪 / 进行中 / 受阻 / 已完成，archived 单独成列', () => {
    assert.ok(kbGroupBlock.includes("statuses: ['triage', 'todo', 'scheduled']"), '待办组必须收 triage / todo / scheduled');
    assert.ok(kbGroupBlock.includes("statuses: ['ready']"), 'ready 必须单独成列（唯一可被派发的状态）');
    assert.ok(kbGroupBlock.includes("statuses: ['running', 'review']"), '进行中必须收 running / review');
    assert.ok(kbGroupBlock.includes("statuses: ['blocked']"), '受阻只收 blocked');
    assert.ok(kbGroupBlock.includes("statuses: ['done']"), '已完成只收 done');
    // scheduled 归待办而不是受阻：受阻是等人，scheduled 是等时间，混在一起会虚高「受阻」
    const blockedDef = kbGroupBlock.slice(kbGroupBlock.indexOf("label: '受阻'"), kbGroupBlock.indexOf("label: '已完成'"));
    assert.ok(!blockedDef.includes('scheduled'), 'scheduled 不得塞进受阻列');
    assert.ok(kbAppSrc.includes("const KB_GROUP_ARCHIVED = Object.freeze("), 'archived 必须独立定义');
    assert.ok(kbAppSrc.includes('KB.filters.archived ? [...KB_GROUPS, KB_GROUP_ARCHIVED] : [...KB_GROUPS]'),
      '归档列只应由「显示已归档」开关追加');
  });

  t('分组 chip 的计数恒为全局条数，不随筛选变小', () => {
    // 计数用 all（过滤前）：筛完还能看见「别处还有多少」，否则失去全局感
    assert.ok(kbAppSrc.includes('<span class="kb-sc-num">${g.all.length}</span>'), 'chip 计数未用全局条数');
    assert.ok(!kbAppSrc.includes('<span class="kb-sc-num">${g.tasks.length}</span>'), 'chip 计数错用了过滤后条数');
    assert.ok(kbAppSrc.includes("return { key: g.key, label: g.label, hint: g.hint, dot: g.dot, all, tasks: all.filter(kbMatch) };"),
      '分组必须同时保留 all 与 tasks 两份条数');
  });

  t('列尾「＋ 添加任务」只在待办 / 就绪出现（后端只认 triage / ready）', () => {
    assert.ok(kbAppSrc.includes("const canAdd = g.key === 'todo' || g.key === 'ready';"),
      '不应在其余列给新建入口：后端 CREATE_STATUSES 只有 triage / ready');
    assert.ok(kbAppSrc.includes("const addStatus = g.key === 'ready' ? 'ready' : 'triage';"), '预填状态映射不对');
    assert.ok(kbAppSrc.includes("presetStatus === 'ready' || presetStatus === 'triage'"), '弹窗必须过滤非法起始状态');
  });

  t('Demo 模式能打开看板：门禁按 kanbanBoard 是否存在判断，不再要求 hasNative', () => {
    assert.ok(kbAppSrc.includes("const kbApi = () => (api && typeof api.kanbanBoard === 'function' ? api : null);"),
      'kbApi 又回到 hasNative 门禁，浏览器预览会打不开看板');
    const mock = read('renderer/mock-bridge.js');
    for (const m of ['kanbanBoard(', 'kanbanOverview(', 'kanbanTask(', 'kanbanCreateTask(', 'kanbanReassign(', 'kanbanDispatch(', 'projectsTree(']) {
      assert.ok(mock.includes(m), 'mock-bridge 缺少看板方法 ' + m);
    }
  });

  t('低频入口全部收进「⋯」：页面上不再有统计卡 / 视图按钮 / 新建看板按钮', () => {
    for (const id of ['kb-stats', 'kb-view-grid', 'kb-view-cols', 'kb-new-board', 'kb-dispatch-toggle']) {
      assert.ok(!htmlSrc.includes('id="' + id + '"'), '页面仍保留常驻元素 ' + id);
    }
    for (const k of ['board', 'dispatch', 'view']) {
      assert.ok(htmlSrc.includes('data-kb-more="' + k + '"'), '菜单缺少入口 ' + k);
    }
    assert.ok(htmlSrc.includes('id="kb-archived"') && htmlSrc.includes('kb-more-menu'), '归档开关必须收进菜单');
    assert.ok(appSrc.includes('if (kbMoreMenu && !kbMoreMenu.hidden) { kbMoreToggle(false); return; }'),
      'Esc 未优先收起「⋯」菜单');
  });

  t('抽屉改派只写 assignee，不越权推进状态', () => {
    assert.ok(kbAppSrc.includes('function kbReassignTask('), '缺少抽屉改派实现');
    assert.ok(kbAppSrc.includes('a.kanbanReassign(taskId, { assignee: name, board: KB.filters.board || \'\' })'),
      '改派未走 kanbanReassign');
    const fn = kbAppSrc.slice(kbAppSrc.indexOf('function kbReassignTask('), kbAppSrc.indexOf('function kbJumpToSession('));
    assert.ok(!/status:/.test(fn), '抽屉改派不得顺带改状态（推进 ready 走「提交派发」）');
    assert.ok(kbAppSrc.includes('id="kbd-assignee"'), '抽屉缺少改派下拉');
    // 抽屉里的状态 chip 必须和卡片一样显示中文归组名，不能一处「收集箱」一处 triage
    assert.ok(kbAppSrc.includes('esc(KB_STATUS_LABEL[t.status] || t.status)'), '抽屉状态 chip 未走中文标签');
    assert.ok(!kbAppSrc.includes('meta.push(`<span class="kb-chip">${esc(t.status)}</span>`)'),
      '抽屉状态 chip 又退回原始 CLI 值');
    // 事件 payload 是对象，String() 会把它拍成 "[object Object]"，日志整段失去信息
    assert.ok(kbAppSrc.includes("const text = typeof value === 'string' ? value : JSON.stringify(value);"),
      'kbdRow 未对对象 payload 做 JSON 序列化');
  });

  t('5 列自适应：列宽恒等分，空列不许抢宽度', () => {
    assert.ok(/\.kb-col \{[^}]*flex: 1 1 0/.test(kbCss), '列必须是可伸缩的（flex 1 1 0）');
    assert.ok(/\.kb-col \{[^}]*min-width: 160px/.test(kbCss), '列最小宽应为 160px，否则五列在默认窗口就要横向滚动');
    assert.ok(!/\.kb-col \{[^}]*min-width: 210px/.test(kbCss), '旧的 210px 固定最小宽会让五列必然横向滚动');
    assert.ok(/\.kb-col-body \{[^}]*overflow-y: auto/.test(kbCss), '列内必须能纵向滚动');
    assert.ok(/\.kb-card \{[^}]*(?:flex:\s*0 0 auto|flex-shrink:\s*0)/.test(kbCss),
      '列内卡片必须禁止 flex 收缩（flex: 0 0 auto），否则卡片一多会被压扁成一条缝');
    // 空列曾写成 flex: 0 0 132px，结果「只有已完成有卡」时那一列吃掉其余四列的宽度
    const emptyRule = (kbCss.match(/\.kb-col\.is-empty \{[^}]*\}/) || [''])[0];
    assert.ok(!/flex:|min-width:|width:/.test(emptyRule), '空列不得单独指定宽度，五列必须等分');
  });

  t('显示已归档＝在五列右侧追加一列，不重新切六份', () => {
    // 六列曾经直接走 flex 等分：容器固定，每列从 207px 掉到 171px，卡片标题多折一行，
    // 而 min-width 只有 160px，够不到触发横向滚动的门槛 —— 观感就是「多开一列，五列全乱」。
    assert.ok(/\.kb-columns \{[^}]*--kb-gap: 10px/.test(kbCss), '列间距必须收敛成 --kb-gap 变量，宽度公式要用同一个值');
    assert.ok(/\.kb-columns \{[^}]*gap: var\(--kb-gap\)/.test(kbCss), 'gap 未引用 --kb-gap');
    const rule = (kbCss.match(/\.kb-columns\.has-archived \.kb-col \{[^}]*\}/) || [''])[0];
    assert.ok(rule, '缺少「六列保持五列宽度」的规则');
    assert.ok(/flex: 0 0 calc\(\(100% - var\(--kb-gap\) \* 4\) \/ 5\)/.test(rule),
      '六列时列宽必须是「五列时的宽度」而不是等分成六份');
    assert.ok(/min-width: 200px/.test(rule), '六列时列宽下限要抬到 200px，否则容器一窄卡片就读不了');
    // 宽度策略挂在容器上：容器不随 innerHTML 重建，class 不会被冲掉
    assert.ok(kbAppSrc.includes("colsHost.classList.toggle('has-archived', !!KB.filters.archived && !KB.status)"),
      '渲染层未按「显示已归档 + 未按分组筛选」挂 has-archived');
  });

  t('切「显示已归档」只滚一次，日常渲染不抢滚动位置', () => {
    const fn = kbAppSrc.slice(kbAppSrc.indexOf('function kbScrollToArchived('), kbAppSrc.indexOf('function renderKanban('));
    assert.ok(fn, '缺少 kbScrollToArchived');
    assert.ok(fn.includes('sc.scrollWidth <= sc.clientWidth + 1'), '没有溢出时不该滚动');
    assert.ok(fn.includes('prefers-reduced-motion: reduce'), '滚动未尊重 reduced-motion');
    const off = kbAppSrc.slice(kbAppSrc.indexOf("$('#kb-archived')"), kbAppSrc.indexOf("$('#kb-archived')") + 700);
    assert.ok(off.includes('kanbanLoad(false).then(() => kbScrollToArchived(KB.filters.archived))'),
      '切换「显示已归档」后未把第 6 列带进视野（渲染完才滚，此时 scrollWidth 才是六列的值）');
    // 轮询 / 聚焦刷新都会重渲染，滚动位置必须留在用户手上
    const poll = kbAppSrc.slice(kbAppSrc.indexOf('function kanbanStartPolling('), kbAppSrc.indexOf('async function kanbanLoad('));
    assert.ok(!poll.includes('kbScrollToArchived'), '轮询渲染不得改动滚动位置');
  });

  t('卡片只留有色语义 chip，弱信息合成一行灰字', () => {
    // 列宽 160px 是常态：状态（列头已写）、评论数、子任务、时间各占一个 chip，
    // 会折成两三行小方块，一张卡大半面积在做噪声。状态改由列头承担，
    // 其余弱信息合并进 .kb-card-foot。
    const card = kbAppSrc.slice(kbAppSrc.indexOf('function kbCardHtml('), kbAppSrc.indexOf('function kbGroups('));
    assert.ok(card.includes('kb-card-foot'), '卡片缺少弱信息行');
    assert.ok(!/kb-chip">\$\{[^}]*评论/.test(card), '评论数不该再单独占一个 chip');
    assert.ok(!/kb-chip">\$\{[^}]*子任务/.test(card), '子任务进度不该再单独占一个 chip');
    assert.ok(!card.includes('kb-card-id'), 'ID 已并入弱信息行，不该再单占顶部一行');
    // 列视图列头就是分组名，卡上再挂一次状态是冗余；网格视图跨组，必须保留
    assert.ok(card.includes('if (o.showStatus && st)'), '状态 chip 未做成按视图开关');
    const grid = kbAppSrc.slice(kbAppSrc.indexOf('function renderKanbanBody('), kbAppSrc.indexOf('function renderKanban('));
    assert.ok(grid.includes('kbCardHtml(t, t.status || g.statuses[0], { showStatus: true })'),
      '网格视图丢了状态 chip，跨组时就分不清在哪一步');
    const col = grid.slice(grid.indexOf('kb-col-body'));
    assert.ok(col.includes('kbCardHtml(t, t.status || g.statuses[0])'), '列视图不该再传 showStatus');
    assert.ok(/\.kb-card-foot \{[^}]*font: 400 10px/.test(kbCss), '弱信息行字号要明显小于标题，否则又变成第二层正文');
  });

  t('筛选维度没有可选值时收起整个控件', () => {
    // 只有「全部 / 当前看板」一项的下拉是死控件：点开什么都没有，
    // 看着像数据没加载出来，还白占工具栏格子。
    assert.ok(kbAppSrc.includes('function kbToggleField('), '缺少维度显隐函数');
    assert.ok(kbAppSrc.includes("kbToggleField('#kb-board', boards.length > 1)"), '看板维度未按数量收起');
    assert.ok(kbAppSrc.includes("kbToggleField('#kb-assignee', assignees.length > 0)"), '受让人维度未按数量收起');
    assert.ok(kbAppSrc.includes("kbToggleField('#kb-tenant', tenants.length > 0)"), '租户维度未按数量收起');
    assert.ok(kbAppSrc.includes("kbToggleField('#kb-f-board', boards.length > 1)"), '弹窗目标看板未按数量收起');
    // 藏起来之前必须清掉筛选值，否则「看不见的筛选还在生效」
    assert.ok(kbAppSrc.includes('if (!tenants.length && KB.filters.tenant) KB.filters.tenant = \'\';'),
      '收起租户筛选前未清空筛选值');
    // 受让人说明第二行不再抄一遍全部 profile 名，只在填了非法值时出声
    const hint = kbAppSrc.slice(kbAppSrc.indexOf('function kbSyncAssigneeHint('), kbAppSrc.indexOf('function kbProfileSet('));
    assert.ok(!hint.includes("profiles.join(' · ')"), '受让人提示又把整串 profile 名抄了一遍');
    assert.ok(hint.includes('el.hidden = true'), '没有非法值时那行提示应整行收起');
  });

  t('没有冗余横幅：无任务状态交给列表达，错误才出条', () => {
    assert.ok(!htmlSrc.includes('id="kb-summary"'), '首屏不该再挂一条摘要横幅');
    assert.ok(!kbAppSrc.includes('当前没有进行中的任务'), '摘要横幅的文案仍在，说明那段逻辑没删干净');
    assert.ok(kbAppSrc.includes("if (msg) { msg.hidden = !KB.error; if (KB.error) msg.textContent = KB.error; }"),
      '错误条必须保留');
  });

  t('收集箱不能承诺「不会被派发」：gateway 默认会自动分解 triage', () => {
    // kanban.auto_decompose 默认 true：gateway 每个 tick 把 triage 卡交给分解器，
    // 补 spec + 填受让人 + 推到 todo→ready，随后照样 spawn。旧的「不派发」文案是假承诺。
    const uiText = htmlSrc + kbAppSrc;
    for (const lie of ['不会被自动派发', '收集箱 triage（不派发）', '不派发</span>']) {
      assert.ok(!uiText.includes(lie), '仍在承诺 triage 不会被派发：' + lie);
    }
    assert.ok(kbAppSrc.includes('kanban.auto_decompose'), '新建弹窗底注必须点明自动分解这个真实机制');
    assert.ok(kbAppSrc.includes('等自动分解'), '列尾入口文案要说明收集箱是「等自动分解」，不是「不派发」');
  });

  t('看板渲染链调用的每个函数都真的有定义', () => {
    // 血泪教训：renderKanban() 调了一个已被改名删除的函数，ReferenceError 把整条
    // 渲染链打断在第一步 —— 页面打开是空的，但 catch 里只留一句 unhandled rejection，
    // 连 KB.error 都是干净的。node --check 只查语法，查不出这种「调用了不存在的名字」。
    const called = new Set();
    for (const m of kbAppSrc.matchAll(/(?<![\w$.])((?:kb|Kb|renderKanban)[A-Za-z0-9_]*)\s*\(/g)) called.add(m[1]);
    assert.ok(called.size > 20, '函数调用扫描失败（正则失效会静默通过）');
    const missing = [...called].filter((name) => !new RegExp(
      '(?:function\\s+' + name + '\\s*\\(|(?:const|let|var)\\s+' + name + '\\s*=|class\\s+' + name + '\\b)').test(appSrc));
    assert.deepStrictEqual(missing, [], '看板段调用了未定义的函数：' + missing.join(', '));
    assert.ok(kbAppSrc.includes('function renderKanbanHead('), '页头渲染函数缺失');
    assert.ok(kbAppSrc.includes('function renderKanbanBody(') && kbAppSrc.includes('function renderKanbanStatusbar('),
      '主体 / 筛选条渲染函数缺失');
  });

  t('页头仍是「看板名 + 一行概览」：模式标记同属这一行，不新增第二行', () => {
    assert.ok(htmlSrc.includes('id="kb-board-name"') && htmlSrc.includes('id="kb-head-stat"'), '页头缺少看板名 / 概览节点');
    const fn = kbAppSrc.slice(kbAppSrc.indexOf('function renderKanbanHead('), kbAppSrc.indexOf('function kbAge('));
    assert.ok(fn.includes("sep.hidden = !text"), '概览为空时未收起「·」，页头会挂一个孤零零的分隔符');
    assert.ok(!fn.includes('innerHTML'), '页头只写文本，不用 innerHTML');
    // 模式标记必须待在 .kb-head-meta 里，不许另起一行 / 抢到动作区
    const meta = htmlSrc.slice(htmlSrc.indexOf('class="kb-head-meta"'), htmlSrc.indexOf('class="kb-head-actions"'));
    assert.ok(meta.includes('id="kb-head-mode"'), '模式标记必须留在概览那一行');
  });

  t('页头模式标记只读：点击只跳设置，绝不直接改模式', () => {
    assert.ok(htmlSrc.includes('id="kb-head-mode"'), '页头缺少模式标记节点');
    const i = appSrc.indexOf("const modeChip = $('#kb-head-mode')");
    assert.ok(i > 0, '页头标记未绑定点击');
    const bind = appSrc.slice(i, i + 260);
    assert.ok(!bind.includes('kanbanSetMode'), '页头标记不得直接改模式（写入必须走设置页的二次确认）');
    assert.ok(bind.includes('toggleSettings(true)'), '页头标记应跳到设置');
    assert.ok(appSrc.includes('function kbLoadMode('), '缺少模式读取');
    assert.ok(appSrc.includes('kbLoadMode();'), '打开看板时必须刷新模式标记');
  });

  t('看板编排设置：模式是派生值、写入走二次确认、结果如实说重启', () => {
    const modeSrc = read('main/services/hermes-kanban-mode.js');
    const cfgSrc = read('main/services/hermes-config.js');
    assert.ok(modeSrc.includes('function modeOf'), '缺少模式推导');
    assert.ok(!/(MODE_STORE|savedMode|kbModeCache|storedMode)/.test(modeSrc + appSrc),
      '模式不得单独存储：它必须是 auto_decompose / dispatch_in_gateway 的派生值');
    assert.ok(cfgSrc.includes("'config', 'set', 'kanban.' + key"),
      'dispatch_in_gateway 必须经 hermes config set 写入（看板 REST 端点没有这个字段）');
    for (const label of ['全自动', '半自动', '全手动']) {
      assert.ok(modeSrc.includes("label: '" + label + "'"), '缺少档位 ' + label);
    }
    assert.ok(modeSrc.includes('needsRestart = true'), '改派发器必须标记需要重启');

    assert.ok(appSrc.includes("custom: 'kanban'"), '设置页缺少看板编排分类');
    const panel = appSrc.slice(appSrc.indexOf('function renderKanbanModePanel('),
      appSrc.indexOf('async function renderCronPanel('));
    assert.ok(panel.length > 2000, '看板编排面板不见了');
    assert.ok(panel.includes('opConfirm(stage, {'), '切换档位未走二次确认卡');
    assert.ok(panel.includes('kanbanSetMode'), '面板未接写入通道');
    assert.ok(panel.includes('needsRestart') && panel.includes('hermes gateway restart'),
      '结果未如实告诉用户要重启 gateway 才生效');
    assert.ok(panel.includes('textContent'), '面板必须用 textContent 写远端文本');
    assert.ok(panel.includes('settingsPanelEpoch') || panel.includes('const epoch = settingsPanelEpoch'),
      '异步面板必须带代次戳，否则切分类后旧结果会写进新面板');
    // 明细是当前值，必须标清楚，否则「选了全手动却看到 auto_decompose=开」会被当成没生效
    assert.ok(panel.includes('当前生效值'), '生效值明细未标注「当前值」，会和「将写入」混');
    // 该面板自带「应用」，底部那个写 localStorage 的「保存」必须收起
    assert.ok(panel.includes("saveBtn.hidden = true"), '自带应用按钮的面板未收起全局保存，会出现两个写入口');
    // 卡片必须带 dispatch/decompose：少下发会让「全自动」也显示重启警告
    assert.ok(/dispatch: m\.dispatch, decompose: m\.decompose/.test(modeSrc),
      '档位的 dispatch / decompose 未一起下发，渲染层只能瞎猜');
  });

  section('3ag2. 官方创建项目 / 工作空间操作（数据层 + 视图层 + 交互层）');
  t('原生目录选择器与项目写通道：main ↔ preload ↔ renderer ↔ Demo 全对齐', () => {
    for (const ch of ['project:pick-folders', 'project:action', 'app:copy']) {
      assert.ok(mainSrc.includes("handle('" + ch + "'"), '主进程缺少 handler ' + ch);
      assert.ok(preloadSrc.includes("invoke('" + ch + "'"), 'preload 缺少 invoke ' + ch);
    }
    const picker = mainSrc.slice(mainSrc.indexOf("handle('project:pick-folders'"),
      mainSrc.indexOf("handle('project:action'"));
    assert.ok(picker.includes("'openDirectory'") && picker.includes("'multiSelections'"), '未开多选目录');
    assert.ok(picker.includes('o.multiple !== false'), '单选模式未收敛');
    assert.ok(picker.includes('path.isAbsolute') && picker.includes('statSync(p).isDirectory()'), '未校验绝对且真实目录');
    assert.ok(picker.includes('.slice(0, 8)'), '多选未封顶 8 个');
    for (const k of ['pickProjectFolders:', 'projectAction:', 'copyText:']) {
      assert.ok(preloadSrc.includes(k), 'preload 未暴露 ' + k);
    }
    const mock = read('renderer/mock-bridge.js');
    for (const m of ['pickProjectFolders(', 'projectAction(', 'copyText(']) {
      assert.ok(mock.includes(m), 'Demo 桥缺少 ' + m);
    }
    const cliSrc = read('main/services/hermes-project-cli.js');
    assert.ok(cliSrc.includes('--use') && cliSrc.includes('flag: \'wx\''), '缺 --use 或 IDEA.md 不覆盖');
  });
  t('新建项目弹窗：原生文件夹列表 / 三模式 / 硬性校验 / 自动命名 / 建完进入', () => {
    assert.ok(/id="kb-p-folders" class="kb-pfolders" role="list"/.test(htmlSrc), '文件夹仍是手输 textarea');
    assert.ok(!htmlSrc.includes('文件夹（每行一个）'), '还在让用户手打路径');
    for (const id of ['kb-p-name-row', 'kb-p-folders-row', 'kb-p-add', 'kb-p-addnote',
      'kb-p-create-only', 'kb-p-idea', 'kb-p-ideas']) {
      assert.ok(htmlSrc.includes('id="' + id + '"'), 'HTML 缺少 ' + id);
      assert.ok(appSrc.includes("$('#" + id + "')"), 'app.js 未接线 ' + id);
    }
    assert.ok(/KB_PROJECT_KINDS = \[[^\]]*'project'[^\]]*'project-rename'[^\]]*'project-add-folder'[^\]]*'project-settings'[^\]]*'project-delete'/.test(appSrc),
      '弹窗五种模式定义不全（create / rename / add-folder / settings / delete）');
    assert.ok(appSrc.includes("if (!KB.projFolders.length) { kbModalErr('请至少添加一个文件夹')"),
      '官方硬性校验（名称 + ≥1 文件夹）缺失');
    assert.ok(appSrc.includes('nameEl.value = kbProjectFolderBasename(picked[0])'), '选文件夹未自动命名');
    assert.ok(appSrc.includes('KB.projFolders = [...new Set(['), '多选未去重累加');
    assert.ok(appSrc.includes('submit.disabled = !(('), '提交按钮未随校验禁用');
    assert.ok(appSrc.includes('use: true, // 官方 createProject({ use: true })'), '建完未设为活动项目');
    assert.ok(appSrc.includes("idea: ($('#kb-p-idea')?.value || '').trim()"), '想法未进 payload');
    assert.ok(appSrc.includes("if (!$('#kanban-page').hidden) closeKanbanPage();") &&
      appSrc.includes('newTabInProject(root)'), '建完未进入项目根会话（且不该动本来隐藏的看板页）');
    assert.ok(appSrc.includes("if (KB_PROJECT_KINDS.includes(kind)) await refreshSessions(currentSearch())"),
      '项目类写操作后未刷新侧栏树');
    assert.ok(appSrc.includes("payload = { op: 'rename', id, name: pname }"), 'rename 模式未接维护通道');
    assert.ok(appSrc.includes('op: \'addFolder\'') && appSrc.includes('kbSubmitAddFolders(picked)'),
      'add-folder 模式未做到选完即写');
    for (const cls of ['.kb-pfolders', '.kb-pfold', '.kb-pfold-empty', '.kb-pfold-path',
      '.kb-pfold-primary', '.kb-pfold-rm', '.kb-p-add', '.kb-pchip', '.kb-pideas',
      '.kb-p-create-only', '.kb-p-addnote', '.s-pmore']) {
      assert.ok(cssSrc.includes(cls), '缺少样式规则 ' + cls);
    }
  });
  t('打开文件夹为项目 + 项目行 ⋯ 菜单：官方工作空间操作', () => {
    assert.ok(/id="sb-open-folder"[^>]*class="sb-ga"/.test(htmlSrc), '侧栏缺少打开文件夹入口');
    assert.ok(appSrc.includes("$('#sb-open-folder').onclick"), '入口未接线');
    assert.ok(appSrc.includes('async function openFolderAsProject('), '缺少 openFolderAsProject 实现');
    assert.ok(appSrc.includes('api.pickProjectFolders({ multiple: false })'), '打开文件夹应单选');
    assert.ok(appSrc.includes('const existing = (state.projectsTree || []).find('), '未先查既有项目');
    assert.ok(appSrc.includes('api.kanbanCreateProject({ name, folders: [dir], use: true })'),
      '未以目录名建项目并设为活动');
    assert.ok(appSrc.includes('function openProjectMenu(') && appSrc.includes("more.className = 's-pmore'"),
      '项目行缺少 ⋯ 菜单');
    for (const act of ['rename', 'settings', 'add-folder', 'use', 'reveal', 'copy']) {
      assert.ok(appSrc.includes('data-pact="' + act + '"'), '菜单缺少动作 ' + act);
    }
    assert.ok(appSrc.includes("api.projectAction({ op: 'use', id: p.id })"), '设为活动未接写通道');
    assert.ok(appSrc.includes('api.revealPath(p.path)') && appSrc.includes('api.copyText(p.path)'),
      '本机路径动作缺失');
    assert.ok(appSrc.includes('kbProjectDialog(act, p)'), '重命名 / 加文件夹未复用同一弹窗');
  });
  t('删除项目：官方 projects.delete RPC、确认弹窗、可选移入废纸篓', () => {
    // CLI 没有 `project delete` 子命令 → 唯一官方写口是 serve 的 projects.delete RPC
    assert.ok(chatSrc.includes("rpc('projects.delete'") && chatSrc.includes('profile: profile.current()'),
      '删除项目未走官方 projects.delete RPC（且必须是 profile-scoped）');
    assert.ok(chatSrc.includes('PROJECT_ID_RE.test(id)') && chatSrc.includes("id.includes('..')"),
      '删除项目缺少 id 白名单校验');
    assert.ok(chatSrc.includes('async deleteProject(projectId)') && chatSrc.includes('{ ok: true, activeId'),
      '服务层缺少 deleteProject');
    // 项目 RPC 只认冻结白名单里的常量，渲染层传不进任意方法名
    assert.ok(chatSrc.includes('const PROJECT_RPC = Object.freeze('), '项目 RPC 方法名必须写死成白名单常量');
    assert.ok(!/rpc\(\s*(String\(|params\.method|o\.method)/.test(chatSrc),
      '不得把外部传入的方法名直接交给 RPC');
    // 通道：main ↔ preload ↔ renderer
    assert.ok(mainSrc.includes("handle('project:delete'"), '主进程缺少 project:delete');
    assert.ok(preloadSrc.includes("ipcRenderer.invoke('project:delete'"), 'preload 缺少 project:delete');
    assert.ok(appSrc.includes('api.deleteProject({ id: p.id, trash:'), '删除项目未接通道（含 trash 开关）');
    // 菜单项 + 破坏性样式 + 确认弹窗（默认只删记录，勾选才动磁盘）
    assert.ok(/data-pact="delete"[^>]*class="danger"[^>]*>✕ 删除项目…/.test(appSrc), '项目菜单缺少删除入口');
    assert.ok(appSrc.includes('function kbProjectDeleteDialog(') && appSrc.includes("kbModalOpen('project-delete')"),
      '删除项目缺少确认弹窗');
    assert.ok(htmlSrc.includes('id="kb-p-del-trash"'), '缺少「同时移到废纸篓」开关');
    assert.ok(appSrc.includes("$('#kb-p-del-trash')") && appSrc.includes('trash, folders: trash ? d.folders : []'),
      '勾选状态没有传到写通道');
    // 主进程：只移项目自己的文件夹，走 shell.trashItem（可恢复），不用 rm -rf
    const delHandler = mainSrc.slice(mainSrc.indexOf("handle('project:delete'"),
      mainSrc.indexOf("handle('app:copy'"));
    assert.ok(delHandler.includes('shell.trashItem('), '磁盘删除必须走系统废纸篓');
    assert.ok(!/rm -rf|unlinkSync\(|rmdirSync\(|rmSync\(/.test(delHandler), '项目删除不得直接删文件');
    assert.ok(delHandler.includes('const allowed = new Set((cur.project.folders || [])'),
      '移废纸篓前必须核对路径属于该项目');
    assert.ok(appSrc.includes('默认**不动磁盘'), '确认文案必须说明默认不动磁盘文件');
    // 删完刷新侧栏树，并把落在被删项目里的 cwd 回落
    assert.ok(appSrc.includes('async function deleteProjectFromSidebar('), '缺少删除项目实现');
    assert.ok(appSrc.includes('await refreshSessions(currentSearch())') && appSrc.includes('syncComposerProject();'),
      '删除后未刷新树 / 未同步项目下拉');
    assert.ok(appSrc.includes('delete tab.cwd'), '被删项目的 cwd 未回落');
  });
  t('composer 项目下拉：紧邻权限胶囊、自绘 pill、双主题 token、cwd 写口', () => {
    // 位置：权限胶囊之后、spacer 之前，属于左侧工具组
    assert.ok(/id="chip-yolo"[\s\S]{0,400}?id="chip-project"[\s\S]{0,300}?class="cr-spacer"/.test(htmlSrc),
      '项目下拉没有紧挨权限胶囊');
    assert.ok(/<hm-select id="chip-project"[^>]*aria-label=/.test(htmlSrc), '项目下拉缺少无障碍名');
    assert.ok(/id="chip-project"[^>]*placeholder="选择项目"/.test(htmlSrc), '缺少空值占位（默认工作目录）');
    for (const cls of ['.ui-select.cr-project', '.cr-project .us-trigger', '.cr-project .us-trigger:hover',
      '.cr-project .us-value.is-placeholder', '.compact #composer-row .ui-select.cr-project']) {
      assert.ok(cssSrc.includes(cls), '缺少样式规则 ' + cls);
    }
    const start = cssSrc.indexOf('.ui-select.cr-project');
    const end = cssSrc.indexOf('.cr-spacer { flex: 1; }', start);
    const block = cssSrc.slice(start, end > start ? end : start + 1200);
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(block), '项目下拉出现硬编码色，深色主题会失配');
    assert.ok(/font-size:\s*var\(--fs-sm\)/.test(block), '字号未跟随 --ui-fs 单一旋钮');
    assert.ok(/height:\s*28px/.test(block) && /border-radius:\s*var\(--r-sm\)/.test(block) && /border:\s*none/.test(block), '未与选模型按钮统一为 28px 无边框样式');
    // 数据 / 行为：候选来自侧栏项目树，选中写 tab.cwd，已开始的会话另开项目页签
    for (const fn of ['composerProjectOptions(', 'syncComposerProject(', 'applyComposerProject(']) {
      assert.ok(appSrc.includes('function ' + fn), '缺少函数 ' + fn);
    }
    assert.ok(appSrc.includes('state.projectsTree'), '候选未复用侧栏项目树');
    assert.ok(appSrc.includes("$('#chip-project').addEventListener('change'"), 'change 未接线');
    // 下拉末尾的「＋ 新建项目…」：动作行不改 value，只派发 select-action
    assert.ok(appSrc.includes("items.push({ value: COMPOSER_NEW_PROJECT, label: '＋ 新建项目…', action: true })"),
      '项目下拉缺少「新建项目」动作行');
    assert.ok(appSrc.includes("$('#chip-project').addEventListener('select-action'"), '动作行未接线');
    assert.ok(appSrc.includes('function onComposerNewProject(') && appSrc.includes("kbProjectDialog('create')"),
      '动作行没有打开新建项目弹窗');
    // 前缀命中要跳过动作行，否则 '__new_project__' 会被当成项目路径参与比较
    assert.ok(appSrc.includes('const nested = items.filter((i) => !i.action && cwd.startsWith('),
      '项目前缀匹配未排除动作行');
    assert.ok(appSrc.includes('if (path) tab.cwd = path; else delete tab.cwd;'), '未把项目根写进 / 清出 tab.cwd');
    assert.ok(appSrc.includes('if (!tab.sessionId)') && appSrc.includes('newTabInProject(path)'),
      '已开始的会话未在该项目另开页签（CLI 无改归属的写接口）');
    const setTab = appSrc.slice(appSrc.indexOf('function setActiveTab('), appSrc.indexOf('function closeTab('));
    assert.ok(setTab.includes('syncComposerProject()'), '切换页签未回填下拉显示');
    const refresh = appSrc.slice(appSrc.indexOf('async function refreshSessions('), appSrc.indexOf('/** 后端冷启'));
    assert.ok(refresh.includes('syncComposerProject()'), '项目树刷新后未同步候选');
  });

  t('自绘下拉支持「动作行」：选中不取值，只派发 select-action', () => {
    const ui = read('renderer/ui-select.js');
    assert.ok(ui.includes('action: x.action === true'), 'setOptions 未解析 action 标记');
    assert.ok(ui.includes("row.className = 'us-opt is-action'"), '动作行没有独立样式类');
    // 动作行绝不能写进 _value：否则「＋ 新建项目…」会被当成当前项目
    const pick = ui.slice(ui.indexOf('_pick(item) {'), ui.indexOf('_typeahead(ch) {'));
    assert.ok(pick.indexOf('item.action') < pick.indexOf('this._value = String('),
      '动作行分支必须在赋 value 之前返回');
    assert.ok(pick.includes("new CustomEvent('select-action'"), '动作行未派发 select-action');
    // 显示回填与占位都不能把动作行当成候选取值
    assert.ok(ui.includes('const hit = this._items.find((i) => !i.group && !i.action && i.value === this._value);'),
      '_labelFor 会把动作行当成当前选中值');
    assert.ok(ui.includes("if (!this._items.some((i) => !i.group && !i.action && i.value === this._value)) this._value = '';"),
      'setOptions 未把动作行排除在值匹配外');
    // 键盘 Enter 走同一份 item（而不是回读 DOM 的 data-value 重建对象），动作行才点得动
    assert.ok(ui.includes('else if (this._optItems && this._optItems[this._active]) this._pick(this._optItems[this._active]);'),
      '键盘选择未复用 item，动作行回车会失效');
    assert.ok(cssSrc.includes('.us-opt.is-action'), '缺少动作行样式');
  });

  t('创建项目不再跳看板页：弹窗是全局浮层且任意页面可 Esc 关闭', () => {
    const frameEnd = htmlSrc.indexOf('  </div>\n\n  <!-- ══════════ 新建弹窗');
    const mask = htmlSrc.indexOf('id="kb-modal-mask"');
    assert.ok(frameEnd > 0 && mask > frameEnd, '新建弹窗仍在 #frame 内，无法跨页面弹出');
    assert.ok(/\.kb-modal-mask\s*\{[^}]*position:\s*fixed/.test(cssSrc) &&
      /\.kb-modal\s*\{[^}]*position:\s*fixed/.test(cssSrc), '弹窗 / 遮罩未改为全窗口 fixed');
    assert.ok(/\.kb-modal\[hidden\]/.test(cssSrc), '移出看板页后 hidden 兜底缺失');
    const dialog = appSrc.slice(appSrc.indexOf('function kbProjectDialog('), appSrc.indexOf('function kbModalOpen('));
    assert.ok(!dialog.includes('showKanban('), '项目弹窗入口仍会切到看板页');
    assert.ok(dialog.includes('kbModalOpen('), '项目弹窗入口未打开弹窗');
    assert.ok(appSrc.includes("document.querySelectorAll('.subpage, #settings-page, #palette, #help-modal, #kb-modal')"),
      '弹窗 hidden 变化未被观察，frame.inert 不会重算');
    const esc = appSrc.slice(appSrc.indexOf("if (e.key === 'Escape')"), appSrc.indexOf('/* ---------- 插件/技能页'));
    assert.ok(/if \(kbModalEl && !kbModalEl\.hidden\) \{ kbModalClose\(\); return; \}/.test(esc),
      '非看板页下 Esc 收不掉全局弹窗');
  });

  t('侧栏时间分组：今天 / 昨天 / 其他会话，可折叠 + 与项目分组视觉分层', () => {
    // 分桶：last_active || started_at（与行上日期同源），4 点滚夜；标签只留三档
    assert.ok(appSrc.includes('const DAY_ROLLOVER_HOUR = 4'), '缺少官方 4 点滚夜规则');
    assert.ok(appSrc.includes('Number(o.last_active || o.started_at)'), '分桶未按 last_active 优先');
    for (const [k, label] of [["pinned", '置顶'], ["today", '今天'], ["yesterday", '昨天'], ["older", '其他会话']]) {
      assert.ok(appSrc.includes(`${k}: { label: '${label}'`), `分桶缺少 ${label}`);
    }
    // 折叠：布尔持久化，默认展开；搜索时强制展开，命中不会被折叠藏起来
    assert.ok(appSrc.includes("const SB_DATE_OPEN_KEY = 'sb-date-open'"), '缺少时间分组折叠状态键');
    assert.ok(appSrc.includes('function dateGroupOpen(key)') && appSrc.includes('function setDateGroupOpen('),
      '缺少时间分组折叠读写');
    assert.ok(appSrc.includes('const open = searching ? true : dateGroupOpen(bucket)'),
      '搜索时必须展开全部分组');
    assert.ok(appSrc.includes('if (!searching && !dateGroupOpen(bucket)) continue;'), '折叠后仍在渲染会话行');
    assert.ok(appSrc.includes('function focusDateToggle('), '折叠后焦点未归还分组标题');
    // 分隔条结构：标题 + 箭头 + 横线 + 折叠态条数
    for (const cls of ['s-dtoggle', 's-dlabel', 's-dcaret', 's-drule', 's-dcount']) {
      assert.ok(appSrc.includes(cls) && cssSrc.includes('.' + cls), '缺少分隔条部件 ' + cls);
    }
    for (const cls of ['li.s-div', '[data-bucket="today"]', '[data-bucket="yesterday"]',
      '[data-bucket="older"]', 'li.s-proj', '.s-pdot']) {
      assert.ok(cssSrc.includes(cls), '缺少分层样式 ' + cls);
    }
    const divCss = cssSrc.slice(cssSrc.indexOf('#session-list li.s-div'), cssSrc.indexOf('li.s-div[data-bucket="older"] .s-drule'));
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(divCss), '时间分组样式出现硬编码色，深色主题会失配');
    // 项目头升级：色点只接受 #rgb / #rrggbb
    assert.ok(appSrc.includes('function projectDotHtml(') && appSrc.includes('/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/'),
      '项目色点缺少颜色白名单');
    assert.ok(appSrc.includes('projectDotHtml(p.color)'), '项目头未渲染色点');
  });

  t('新建文件夹 + 项目设置：创建后可继续改，磁盘只做一层 mkdir', () => {
    // 原生面板也能新建；弹窗里另有「新建文件夹…」入口
    assert.ok(mainSrc.includes("'createDirectory'"), '原生目录面板未开启「新建文件夹」');
    assert.ok(htmlSrc.includes('id="kb-p-mkdir-open"') && htmlSrc.includes('id="kb-p-mkdir-name"'),
      '弹窗缺少新建文件夹入口');
    assert.ok(appSrc.includes('function kbMkdirToggle(') && appSrc.includes('function kbMkdirSubmit('),
      '缺少新建文件夹实现');
    assert.ok(appSrc.includes('a.projectMkdir({ parent, name })'), '新建文件夹未接写通道');
    assert.ok(appSrc.includes('if (!parent) { kbModalErr('), '没有父目录时未拦住');
    // 主进程：非递归 mkdir + 名称/路径校验
    assert.ok(mainSrc.includes("handle('project:mkdir'"), '主进程缺少 project:mkdir');
    assert.ok(preloadSrc.includes("invoke('project:mkdir'"), 'preload 缺少 project:mkdir');
    const cli = read('main/services/hermes-project-cli.js');
    assert.ok(cli.includes('function validateNewFolder(') && cli.includes('fs.mkdirSync(target)'),
      '缺少一层 mkdir 实现');
    assert.ok(!cli.includes('recursive: true'), '新建文件夹不得递归造多级目录');
    assert.ok(cli.includes("n === '.' || n === '..' || /[/\\\\]/.test(n)"), '名称未拦斜杠 / ..');
    // 设置弹窗：projects.get 预填、projects.update 存名称+描述、文件夹增删/设主
    assert.ok(htmlSrc.includes('id="kb-p-sdesc"'), '设置弹窗缺少描述字段');
    assert.ok(appSrc.includes('function kbFillProjectSettings(') && appSrc.includes('a.projectGet(d.projectId)'),
      '设置弹窗未按 projects.get 预填');
    assert.ok(appSrc.includes('function kbSubmitProjectSettings('), '缺少设置保存实现');
    assert.ok(appSrc.includes('a.projectUpdate({ id, ...patch })'), '名称/描述未走 projects.update');
    for (const op of ['remove', 'add', 'primary']) {
      assert.ok(appSrc.includes(`a.projectFolder({ op: '${op}', id, path:`), '文件夹维护缺少 op ' + op);
    }
    assert.ok(appSrc.includes('if (!KB.projFolders.length) { kbModalErr(\'至少保留一个文件夹\')'),
      '设置里删空文件夹未拦住');
    assert.ok(appSrc.includes("if (KB.modal === 'project-settings') return kbSubmitProjectSettings();"),
      '设置弹窗的提交未分流');
    // 两个新通道的 main / preload 对齐
    for (const ch of ['project:get', 'project:update', 'project:folder']) {
      assert.ok(mainSrc.includes("handle('" + ch + "'"), '主进程缺少 handler ' + ch);
      assert.ok(preloadSrc.includes("invoke('" + ch + "'"), 'preload 缺少 invoke ' + ch);
    }
    assert.ok(chatSrc.includes("get: 'projects.get'") && chatSrc.includes("primary: 'projects.set_primary'"),
      '项目 RPC 白名单缺方法');
    assert.ok(chatSrc.includes('function projectInfo('), '缺少项目对象窄化投影');
    // 样式
    for (const cls of ['.kb-pactions', '.kb-pmkdir', '.kb-pfold-pri', '.kb-pcheck', '.kb-pdel-list', '.kb-btn.danger']) {
      assert.ok(cssSrc.includes(cls), '缺少样式规则 ' + cls);
    }
    // Demo 桥要能走通新流程
    const mock = read('renderer/mock-bridge.js');
    for (const m of ['projectMkdir(', 'projectGet(', 'projectUpdate(', 'projectFolder(']) {
      assert.ok(mock.includes(m), 'Demo 桥缺少 ' + m);
    }
  });


  t('会话移到项目：官方 session.workspace.move + 二级菜单 + 候选过滤', () => {
    // 服务层：方法名写死、session_key 契约、id / cwd 白名单
    assert.ok(chatSrc.includes("rpc('session.workspace.move'"), '移动未走官方 session.workspace.move');
    assert.ok(chatSrc.includes('session_key: id'), '参数必须是 session_key（session.workspace.move 契约）');
    assert.ok(chatSrc.includes('const SESSION_ID_RE ='), '缺少会话 id 白名单');
    assert.ok(chatSrc.includes('async moveSession(sessionId, cwd)'), '服务层缺少 moveSession');
    assert.ok(chatSrc.includes('目标项目缺少可用的文件夹'), '相对路径 / 空 cwd 必须拦掉');
    assert.ok(chatSrc.includes('目标文件夹不存在') && chatSrc.includes('会话不存在'), '缺少 gateway 英文告警的中文化');
    // 通道对齐
    assert.ok(mainSrc.includes("handle('sessions:move'"), '主进程缺少 sessions:move');
    assert.ok(preloadSrc.includes("invoke('sessions:move'"), 'preload 缺少 sessions:move');
    assert.ok(appSrc.includes('api.moveSession(s.id, p.path)'), '菜单未接移动通道');
    // 菜单：一级项 + 二级页
    assert.ok(appSrc.includes('data-act="move"') && appSrc.includes('⇢ 移到项目'), '会话菜单缺少移到项目入口');
    assert.ok(appSrc.includes('function openMoveToProjectMenu('), '缺少二级页实现');
    assert.ok(appSrc.includes("if (act === 'move') { e.stopPropagation(); openMoveToProjectMenu(s, () => openSessionMenu(s, anchor)); return; }"),
      '二级页必须替换菜单内容并支持返回一级');
    // 重绘后旧按钮已不在 #session-menu 里，document 的关闭监听器会把这次点击当成「点了外面」
    assert.ok(appSrc.includes('e.stopPropagation();\n    const b = e.target.closest && e.target.closest(\'button\');'),
      '二级页的点击必须拦住冒泡，否则菜单刚开就被关掉');
    // 候选：剔除 Home 桶、当前所属项目、没有根目录的项目
    assert.ok(appSrc.includes('function sessionProjectId(') && appSrc.includes('p.sessionIds.includes(sid)'),
      '当前归属必须读树的 sessionIds');
    assert.ok(appSrc.includes("String(p.id || '') !== cur") && appSrc.includes("String(p.path || '').startsWith('/')"),
      '候选过滤不完整（当前项目 / 无根目录）');
    // 移完：页签 cwd 跟着换 + 刷新树与项目下拉
    assert.ok(appSrc.includes('if (t.sessionId === s.id) t.cwd = r.cwd || p.path;'), '页签 cwd 未跟随移动');
    assert.ok(appSrc.includes('await refreshSessions(currentSearch());\n    syncComposerProject();'),
      '移动后未刷新树的归属 / 未同步项目下拉');
    // 项目对象只经索引回查，路径不进 DOM 属性
    assert.ok(appSrc.includes('data-move="${i}"'), '项目对象应经索引回查，不得把 id / 路径写进属性');
    // gateway 客户端保留 code / data（busy 等可判定原因不能被扔掉）
    assert.ok(read('main/services/gateway-client.js').includes('err.data = msg.error.data'), 'RPC 错误丢了 data');
    // Demo 桥：移动要让树跟着走，否则 Demo 里看起来「移了没反应」
    const mockMove = read('renderer/mock-bridge.js');
    assert.ok(mockMove.includes('async moveSession(sessionId, cwd)'), 'Demo 桥缺少 moveSession');
    assert.ok(mockMove.includes('DEMO_MOVED_SESSIONS'), 'Demo 桥未让树跟随移动');
    // 样式
    assert.ok(cssSrc.includes('.sess-menu-label') && cssSrc.includes('.session-menu button[data-move]'),
      '缺少二级页样式');
  });

  t('后端连接状态：侧栏状态点 + 主进程推送 + 手动重连', () => {
    // 服务层：快照 / 回调 / 重连
    assert.ok(chatSrc.includes('statusSnapshot()'), 'ChatChannel 缺少 statusSnapshot');
    assert.ok(chatSrc.includes('this._onStatusCb('), '状态回调未落地');
    assert.ok(chatSrc.includes('async reconnect()'), '缺少手动重连');
    // gateway 的 onStatus 原本是空函数，断线只有超时才暴露
    assert.ok(chatSrc.includes('onStatus: (st) => this._onGatewayStatus(st)'), 'gateway 连接状态未接入');
    assert.ok(chatSrc.includes('state: info.state, port: info.port, epoch: info.generation, connected')
      || (chatSrc.includes('state: info.state,') && chatSrc.includes('port: info.port,')
        && chatSrc.includes('epoch: info.generation,') && chatSrc.includes('connected: !!')),
      '状态快照字段不全（不得含 token）');
    // linked = WS 是否建立过。没有它，空闲启动（一条 RPC 都没发）会被判成「连接中」
    assert.ok(/linked:\s*!!this\.gateway/.test(chatSrc), '状态快照缺少 linked（WS 是否建立过）');
    // 主进程：广播给所有窗口 + 两条通道
    assert.ok(mainSrc.includes("webContents.send('hermes:status'"), '主进程未广播连接状态');
    assert.ok(mainSrc.includes('BrowserWindow.getAllWindows()'), '广播应覆盖所有窗口');
    assert.ok(mainSrc.includes("handle('chat:status'") && mainSrc.includes("handle('chat:reconnect'"),
      '主进程缺少状态 / 重连通道');
    assert.ok(preloadSrc.includes("invoke('chat:status'") && preloadSrc.includes("invoke('chat:reconnect'"),
      'preload 缺少状态 / 重连通道');
    // 渲染层：DOM + 三态 + 订阅 + 点击重连
    assert.ok(/id="btn-conn"/.test(htmlSrc) && htmlSrc.includes('sb-conn-dot'), '侧栏缺少连接状态点');
    assert.ok(appSrc.includes('function renderConnStatus(') && appSrc.includes("CONN_TEXT = { ready: '已连接'"),
      '缺少连接状态渲染');
    // 局部量不能叫 state：外层还有全局 state，重名会把 booted 写丢（真踩过）
    assert.ok(appSrc.includes("let mode = 'connecting';") && appSrc.includes("if (s.connected) mode = 'ready';")
      && appSrc.includes("mode = 'offline';"),
      '状态映射不完整（ready / offline）');
    // 空闲启动：serve 就绪但 WS 还没建 → 必须算就绪，不能显示「连接中」
    assert.ok(appSrc.includes("else if (s.state === 'ready' && !s.linked) mode = 'ready';"),
      '空闲态（WS 未建立）被误判成「连接中」');
    assert.ok(appSrc.includes('对话时按需建立长连接'), '就绪但未建 WS 时缺少如实的 title 说明');
    assert.ok(!/function renderConnStatus\(st\) \{[^}]*let state = 'connecting'/.test(appSrc),
      'renderConnStatus 的局部量又变回 state，会遮蔽全局 state');
    assert.ok(appSrc.includes('api.onBackendStatus(renderConnStatus)'), '未订阅状态变化');
    assert.ok(appSrc.includes('await api.reconnectBackend()'), '点击未接重连通道');
    assert.ok(appSrc.includes('initConnStatus();'), '启动时未初始化连接状态');
    // 样式：三态圆点 + 呼吸动画（减少动效偏好下要关掉）
    for (const rule of ['.sb-conn', '.sb-conn-dot', '[data-state="ready"]', '[data-state="offline"]',
      'sb-conn-pulse', 'prefers-reduced-motion']) {
      assert.ok(cssSrc.includes(rule), '缺少连接状态样式 ' + rule);
    }
    // 只能用既有 token（没有 --amber 这类）
    assert.ok(!/--amber/.test(cssSrc), '不得发明不存在的 token');
    // Demo 桥
    assert.ok(read('renderer/mock-bridge.js').includes('async backendStatus()'), 'Demo 桥缺少 backendStatus');
  });

  t('首屏骨架：后端冷启期间不把侧栏留白，也不谎称「暂无会话」', () => {
    // CLI 冷启 5~7.5s、gateway 10~15s，首屏 await 列表的这段时间过去是整片空白，
    // 用户会以为历史会话没了。骨架 + 一句状态说明把「慢」和「空」区分开。
    assert.ok(appSrc.includes('booted: false') && appSrc.includes("bootError: ''"),
      'state 缺少首屏 boot 标记');
    assert.ok(appSrc.includes("if (!query && !state.booted) { renderSidebarSkeleton(ul); return; }"),
      '空列表时没有先走骨架分支（会直接显示「暂无会话」）');
    assert.ok(appSrc.includes('function renderSidebarSkeleton('), '缺少骨架渲染');
    // 退出条件：后端 ready（会话数为 0 也算确定答案）或列表真的带回数据
    assert.ok(appSrc.includes("if (mode === 'ready' && !state.booted) bootSettled();"),
      '后端 ready 时没有收掉骨架（首次装机空列表会一直转）');
    assert.ok(appSrc.includes("if (mode === 'offline' && !state.booted)"),
      '后端断开时骨架没有切到错误提示');
    assert.ok(appSrc.includes('if (state.sessions.length && !state.booted) {'),
      '列表带回数据后没有立即收骨架');
    // 重试要有上限：连不上就停在错误提示，不无限轮询
    assert.ok(appSrc.includes('if (bootRetry >= 12) {'), '首屏重试缺少上限');
    assert.ok(appSrc.includes("state.bootError = '后端启动超时';"), '重试用尽后没有把「一直在转」换成可读状态');
    assert.ok(appSrc.includes('function bootCopy()'), '骨架文案未按慢 / 断开 / 超时分开');
    assert.ok(appSrc.includes('Math.min(1200 + n * 500, 3000)'), '首屏重试缺少退避');
    // 首屏要在 await 之前就把骨架铺上，否则 await 期间仍是空白
    const initFn = appSrc.slice(appSrc.indexOf('async function init('), appSrc.indexOf('await api.env()'));
    assert.ok(initFn.includes("try { renderSessions(''); } catch {}"), 'init 未在 await 之前铺骨架');
    // 样式：占位块 + 扫光 + 减少动效 / 只用既有 token
    for (const rule of ['.s-boot', '.s-boot-title', '.s-boot-sub', '.s-skel', '.s-skel-dot',
      '.s-skel-bar', 's-skel-fade']) {
      assert.ok(cssSrc.includes(rule), '缺少骨架样式 ' + rule);
    }
    assert.ok(/@media \(prefers-reduced-motion: reduce\) \{\s*#session-list \.s-skel-dot, #session-list \.s-skel-bar \{ animation: none/.test(cssSrc),
      '骨架扫光未尊重 reduced-motion');
    // 骨架行的权重必须压过 `#session-list li`（ID 选择器），否则又会被拉回「一行居中」
    assert.ok(/#session-list li\.s-boot \{[^}]*align-items: stretch/.test(cssSrc),
      '骨架状态行没压过 #session-list li 的 align-items:center');
  });

  t('窗口聚焦刷新：防抖 + 并发保护 + 保滚动位置', () => {
    assert.ok(appSrc.includes('const FOCUS_REFRESH_MS = 6000'), '缺少聚焦刷新防抖阈值');
    assert.ok(appSrc.includes('function refreshOnFocus('), '缺少聚焦刷新实现');
    assert.ok(appSrc.includes('function initFocusRefresh('), '缺少聚焦刷新初始化');
    assert.ok(appSrc.includes("window.addEventListener('focus', refreshOnFocus)"), '未监听窗口聚焦');
    assert.ok(appSrc.includes("document.addEventListener('visibilitychange'"), '未监听可见性变化');
    assert.ok(appSrc.includes('if (document.hidden) return;'), '隐藏时不应刷新');
    assert.ok(appSrc.includes('focusRefreshBusy'), '缺少并发保护（连续触发会叠加重建列表）');
    // renderSessions 会重建整个列表：滚动位置必须还原
    assert.ok(appSrc.includes('ul.scrollTop = top'), '刷新后未还原滚动位置');
    assert.ok(appSrc.includes('let lastFocusRefresh = Date.now();'), '启动时应把首屏刷新计为一次');
    assert.ok(appSrc.includes('initFocusRefresh();'), '启动时未注册聚焦刷新');
  });

  section('3al. 运行中卡片：profile 工作进度、本地秒表、预算预警与零额外请求');
  const runApp = appSrc.slice(appSrc.indexOf('/* ---- 运行进度：running 卡片'), appSrc.indexOf('function kbSetLive('));
  const runPanel = appSrc.slice(appSrc.indexOf('function kbRunPanel('), appSrc.indexOf('const kbDrafts = {};'));
  const runCard = appSrc.slice(appSrc.indexOf('function kbCardHtml('), appSrc.indexOf('/** 按归组摊平当前看板'));
  const runCss = cssSrc.slice(cssSrc.indexOf('/* 运行中卡片的秒表'), cssSrc.indexOf('.kbd-danger {'));
  const progCss = runCss;
  const rkbRunCss = cssSrc.slice(cssSrc.indexOf('.rkb-run {'), cssSrc.indexOf('.rkb-more {'));

  t('计时口径只有一份：秒 / 毫秒兼容，卡片与抽屉共用同一套格式', () => {
    for (const fn of ['function kbRunStart(', 'function kbRunLimit(', 'function kbDur(',
      'function kbRunPct(', 'function kbRunClockText(']) {
      assert.ok(runApp.includes(fn), '缺少计时函数 ' + fn);
    }
    assert.ok(runApp.includes('t.current_run_started_at || t.started_at'),
      '运行起点未优先用 current_run_started_at');
    assert.ok(runApp.includes('n < 1e12 ? Math.round(n) : Math.round(n / 1000)'),
      '秒 / 毫秒时间戳未兼容，CLI 换单位后秒表会差 1000 倍');
    assert.ok(runApp.includes("const p2 = (n) => String(n).padStart(2, '0')"),
      '时长格式未补零，会出现 3:1 这种读不出来的数');
    assert.ok(runApp.includes('function kbRunStrip(') && runCard.includes('kbRunStrip(t)')
      && runPanel.includes('kbRunClockText(elapsed, limit)'),
      '卡片与抽屉各写了一份时长格式');
    assert.ok(runApp.includes('kbRunPct(elapsed, limit)') && runPanel.includes('kbRunPct(elapsed, limit)'),
      '进度条百分比未复用同一个钳制函数');
  });

  t('每秒推进一个 tick：不可见即跳过，没有可见节点时自停', () => {
    assert.ok(runApp.includes("document.querySelectorAll('[data-kb-run]')"), '秒表没有可推进的锚点');
    assert.ok(runApp.includes('.filter((el) => el.getClientRects().length > 0)'),
      'rail 收起 / 整页切走后仍在空转打 DOM');
    assert.ok(runApp.includes('clearInterval(kbRunTimer); kbRunTimer = null;'),
      '没有可见节点时未自停，一个 1s 定时器会跟到进程退出');
    assert.ok(runApp.includes('setInterval(kbRunTick, 1000)'), '秒表不是 1s 粒度');
    assert.ok(runApp.includes("el.classList.toggle('is-hot'") && runApp.includes('elapsed / limit >= 0.85'),
      '预算用到 85% 没有预警态，超时前看不出来');
    assert.ok(runApp.includes('Math.min(100, Math.max(1.5, (elapsed / limit) * 100))'),
      '进度条未钳制，超时后宽度会溢出轨道');
    assert.ok(appSrc.includes('if (String(t.status || \'\') === \'running\') kbRunWatch();'),
      '抽屉打开 running 任务时没有启动秒表');
    assert.ok(appSrc.includes('kbRunWatch(); // 运行中的卡在缩略视图里也要走表'),
      'rail 速览里的秒表不会动');
  });

  t('profile 视角只读既有字段，不新开接口、不写数据', () => {
    assert.ok(runPanel.includes("String((t && t.status) || '') !== 'running'") && runPanel.includes("return '';"),
      '非 running 任务也会渲染进度面板');
    assert.ok(runPanel.includes("runs.filter((r) => String((r && r.status) || '') === 'running').pop()"),
      '没定位到当前这次运行');
    assert.ok(runPanel.includes('String(cur.profile || t.assignee || \'\')'),
      'profile 未优先取运行记录里的 worker，退回受让人的兜底缺失');
    assert.ok(runPanel.includes('kbRunSiblings(t)') && runApp.includes('out.slice(0, 3)'),
      '同 profile 其它在跑的任务没有入口 / 未限条数');
    assert.ok(runApp.includes('(KB.board && Array.isArray(KB.board.columns))'),
      '同 profile 任务未复用已加载的看板数据');
    for (const bad of ['kanbanTask(', 'kanbanActiveWorkers(', 'kanbanBoard(', 'fetch(']) {
      assert.ok(!runPanel.includes(bad), '进度面板自己打了请求（' + bad + '），打开抽屉会多一次往返');
    }
    assert.ok(!/kanban(SetStatus|Reassign|Dispatch|AddComment)/.test(runPanel),
      '进度面板不得写任何看板数据');
  });

  t('卡片 / 抽屉 / 缩略图三处都给出运行时长，样式全走 token', () => {
    assert.ok(runCard.includes("st === 'running' ? kbRunStrip(t) : ''"), '运行中的卡片没有秒表');
    assert.ok(runCard.includes('${runHtml}'), '秒表没插进卡片模板');
    assert.ok(rkbApp.includes("const runStart = st === 'running' ? kbRunStart(t) : 0"),
      'rail 缩略卡没有运行时长');
    for (const c of ['.kb-run {', '.kb-run-bar > i', '.kb-run.is-hot', '.kb-run.is-hot .kb-run-bar > i']) {
      assert.ok(runCss.includes(c), '缺少卡片进度样式 ' + c);
    }
    for (const c of ['.kbd-prog {', '.kbd-prog.is-hot', '.kbd-prog-pulse', '.kbd-prog-clock',
      '.kbd-prog-bar > i', '.kbd-prog-facts', '.kbd-prog-now', '.kbd-prog-sibs']) {
      assert.ok(progCss.includes(c), '缺少抽屉进度样式 ' + c);
    }
    assert.ok(rkbRunCss.includes('.rkb-run {'), '缺少缩略卡秒表样式');
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(runCss + progCss + rkbRunCss),
      '运行进度出现硬编码色值，深色主题会失配');
    assert.ok((runCss + progCss).includes('color-mix('), '状态底色必须走主题色混合');
    assert.ok(progCss.includes('prefers-reduced-motion') && runCss.includes('prefers-reduced-motion'),
      '秒表动效未降级');
    assert.ok(runCss.includes('font-variant-numeric: tabular-nums'),
      '等宽数字缺失，秒表每跳一格宽度会抖');
  });

  t('重渲染不再吞掉评论草稿', () => {
    assert.ok(appSrc.includes('const kbDrafts = {};'), '缺少草稿暂存');
    assert.ok(appSrc.includes('if (draftEl && t.id) kbDrafts[String(t.id)] = draftEl.value;'),
      '重渲染前没有保存草稿');
    assert.ok(appSrc.includes('if (draftBox && draft) draftBox.value = draft;'),
      '重渲染后没有填回草稿');
    assert.ok(appSrc.includes('delete kbDrafts[String(id)];'), '评论发出后草稿没有清掉');
  });

  /* ══════════════════════════════════════════════════════════════
     3am. CLI 斜杠命令：目录来自 serve，执行走 slash.exec，不在桌面端重写命令语义
     ══════════════════════════════════════════════════════════════ */
  section('3an. Kanban 第二期：排序 / 持久化 / 快捷键 / 搜索高亮 / 卡住提示 / 列折叠 / 抽屉切卡 / 整列落点');

  t('本地排序与偏好持久化（按 profile + 看板隔离，搜索词不落盘）', () => {
    assert.ok(kbAppSrc.includes("const KB_SORT_MODES = Object.freeze(['default', 'priority', 'updated', 'created'])"),
      '缺少排序模式常量');
    assert.ok(kbAppSrc.includes('function kbSortTasks(') && kbAppSrc.includes('kbSortTasks('),
      '缺少本地排序函数');
    for (const mode of ['default', 'priority', 'updated', 'created']) {
      assert.ok(htmlSrc.includes(`data-kb-sort="${mode}"`), '「⋯」菜单缺少排序项 ' + mode);
    }
    assert.ok(kbAppSrc.includes("const KB_PREFS_KEY = 'kb-prefs'"), '持久化键名不是 kb-prefs');
    assert.ok(kbAppSrc.includes('function kbPrefScope(') && kbAppSrc.includes('`${prof}::${board}`'),
      '持久化未按 profile + 看板区分作用域');
    const saveFn = kbAppSrc.slice(kbAppSrc.indexOf('function kbSavePrefs('), kbAppSrc.indexOf('function kbSavePrefs(') + 450);
    for (const k of ['view:', 'sort:', 'status:', 'assignee:', 'collapsed:']) {
      assert.ok(saveFn.includes(k), '持久化缺少字段 ' + k);
    }
    assert.ok(!saveFn.includes('filters.q'), '搜索词不得持久化');
  });

  t('看板键盘快捷键 + 帮助页同步 + 不抢输入框', () => {
    assert.ok(kbAppSrc.includes('function kbHandleKeydown(') && kbAppSrc.includes("document.addEventListener('keydown', kbHandleKeydown)"),
      '缺少看板键盘事件处理');
    const fn = kbAppSrc.slice(kbAppSrc.indexOf('function kbHandleKeydown('), kbAppSrc.indexOf('function setupKanban('));
    assert.ok(fn.includes('e.metaKey || e.ctrlKey || e.altKey'), '未放行全局组合键');
    assert.ok(fn.includes('kbIsTypingTarget('), '未过滤输入控件焦点');
    for (const k of ["k === 'n'", "e.key === '/'", "k === 'r'", "e.key === 'ArrowRight'", "e.key === 'ArrowLeft'", "e.key === 'Enter'"]) {
      assert.ok(fn.includes(k), '看板快捷键缺少分支 ' + k);
    }
    assert.ok(appSrc.includes("['看板',"), '快捷键帮助页缺少「看板」分组');
  });

  t('搜索高亮先转义再包 <mark> + 卡住提示阈值常量化', () => {
    assert.ok(kbAppSrc.includes('function kbHighlight('), '缺少搜索高亮函数');
    const hl = kbAppSrc.slice(kbAppSrc.indexOf('function kbHighlight('), kbAppSrc.indexOf('function kbStuckInfo('));
    assert.ok(hl.includes('<mark class="kb-mark">') && hl.includes('esc('), '高亮未走 esc 转义');
    assert.ok(kbAppSrc.includes('ready: 30 * 60') && kbAppSrc.includes('blocked: 86400') && kbAppSrc.includes('review: 86400'),
      '卡住提示阈值常量与约定不一致');
    assert.ok(kbAppSrc.includes('function kbStuckInfo(') && kbAppSrc.includes('已等 ${dur}'),
      '缺少卡住提示计算');
    assert.ok(kbCss.includes('.kb-mark {') && kbCss.includes('.kb-stuck {'), '缺少高亮 / 卡住提示样式');
  });

  t('列折叠 44px 竖条、抽屉内 ‹ › / ↑↓ 切卡、整列虚线落点', () => {
    assert.ok(kbAppSrc.includes('function kbToggleCol(') && kbAppSrc.includes('data-kb-collapse='),
      '缺少列折叠交互');
    assert.ok(/\.kb-columns \.kb-col\.is-collapsed\s*\{[^}]*width:\s*44px/.test(kbCss),
      '折叠列宽度不是 44px');
    assert.ok(kbCss.includes('.kb-col.is-collapsed .kb-col-name') && kbCss.includes('writing-mode: vertical-rl'),
      '折叠列未竖排列名');
    assert.ok(htmlSrc.includes('id="kbd-prev"') && htmlSrc.includes('id="kbd-next"'),
      '抽屉头缺少 ‹ / › 切卡按钮');
    assert.ok(kbAppSrc.includes('function kbDrawerStep(') && kbAppSrc.includes("e.key === 'ArrowUp'") && kbAppSrc.includes("e.key === 'ArrowDown'"),
      '抽屉缺少 ↑/↓ 切卡逻辑');
    assert.ok(kbAppSrc.includes('KB_STATUS_ACTION[dropVerb]') && kbCss.includes('.kb-drop-prompt'),
      '空列拖拽落点未复用 KB_STATUS_ACTION 文案');
    assert.ok(kbCss.includes('body.kb-dragging .kb-col[data-group]:not([data-group="archived"])'),
      '拖拽时未对可落点整列做虚线高亮');
  });

  section('3ao. Kanban 第三期：模块拆分与空状态模板复用');
  t('kanban.js 按功能拆分为 6 个独立脚本且按依赖顺序挂载在 index.html', () => {
    const vm = require('vm');
    let cursor = -1;
    for (const rel of KB_APP_FILES) {
      const base = path.basename(rel);
      const tag = `<script src="${base}"></script>`;
      const idx = htmlSrc.indexOf(tag);
      assert.ok(idx > cursor, `${base} 未按顺序挂载在 index.html`);
      cursor = idx;
      new vm.Script(read(rel), { filename: rel });
    }
  });

  t('renderKanbanBody 的网格与列视图复用 kbEmptyStateHtml', () => {
    const bodyFn = kbAppSrc.slice(kbAppSrc.indexOf('function renderKanbanBody('), kbAppSrc.indexOf('function kbHasActiveFilters('));
    assert.ok(kbAppSrc.includes('function kbEmptyStateHtml('), '缺少复用的 kbEmptyStateHtml');
    assert.ok(bodyFn.includes('kbEmptyStateHtml(total, shown, true)') && bodyFn.includes('kbEmptyStateHtml(total, shown, false)'),
      '网格与列视图未共用 kbEmptyStateHtml');
    assert.strictEqual((bodyFn.match(/这个看板还没有任务/g) || []).length, 0, 'renderKanbanBody 内仍残留重复空状态文案');
  });

};
