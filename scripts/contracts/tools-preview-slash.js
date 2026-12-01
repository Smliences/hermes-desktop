'use strict';
/** 3ah..3ak, 3am: 工具行 / 项目选择器 / 右侧预览与 CLI 斜杠命令契约 */
module.exports = function runSuite(ctx) {
  const {
    fs, path, cp, vm, assert,
    ROOT, read, readTree, uniq, collect, stripComments, grabFn,
    MAIN_FILES, mainSrc, preloadSrc, KB_APP_FILES, kbAppSrc, appSrc, rkbApp,
    htmlSrc, htmlIds, CSS_FILES, cssSrc, kbCss, sessSrc, chatSrc, execSrc, orbSrc, readmeSrc,
    section, t,
  } = ctx;

  section('3ah. 工具行：照搬 WorkBuddy 的五段单行 —— 状态词三态、扫光、可展开');
  // 切片锚点用注释标题，后续样式重排不会把断言扫到无关的规则上
  const toolCss = cssSrc.slice(cssSrc.indexOf('═ 工具调用 ═'), cssSrc.indexOf('/* 错误卡 */'));
  const toolRender = appSrc.slice(appSrc.indexOf("} else if (item.kind === 'tool')"), appSrc.indexOf("} else if (item.kind === 'error')"));

  t('五段单行：图标 / 状态词 / 对象 / 次要信息 / 箭头，几何照 WB', () => {
    const rowRule = (toolCss.match(/\.tool-row \{[^}]*\}/) || [''])[0];
    assert.ok(/display: flex/.test(rowRule) && /gap: 8px/.test(rowRule), '工具行不是 WB 的 gap 8px 单行 flex');
    // 字号必须跟正文同一档：WB 的工具行与正文都是 14px（比例 1:1）。写死 14px 会让它
    // 相对 16px 的正文缩成 0.875 倍，正是「工具行比正文小一号」的根源。
    assert.ok(/font: 400 var\(--msg-font-size\)\/1\.75/.test(rowRule),
      '工具行字号没跟正文同档（--msg-font-size），会比正文小一号');
    assert.ok(/min-height: 1\.75em/.test(rowRule), 'min-height 没按 em 派生，换字号后行高会跑');
    assert.ok(!/font: 400 14px/.test(rowRule), '字号又写死成 14px 了');
    assert.ok(!/grid-template-columns/.test(rowRule), '又回到多列网格：固定动作列会把中文动作截成省略号');
    for (const c of ['ticon', 'tstate', 'tobj', 'tmeta', 'tchev']) {
      assert.ok(toolRender.includes(`class="${c}"`) || toolRender.includes(`class="${c} `)
        || toolRender.includes(`class="${c}$`), '渲染缺少 .' + c + ' 这一段');
    }
    assert.ok(toolCss.includes('text-overflow: ellipsis'), '长对象名会撑破行宽');
    // 图标按工具类型分，不再全用同一个字形
    const iconBlock = appSrc.slice(appSrc.indexOf('const TOOL_ICONS'), appSrc.indexOf('const TOOL_SPECS'));
    const kinds = (iconBlock.match(/^\s{2}(\w+):/gm) || []).length;
    assert.ok(kinds >= 8, '图标类型不足（读/写/命令/搜索/列表/网页/生成/派发…），又退回一个通用字形');
  });

  t('行间距 12px 与 em 派生几何：与 WB 的实测节奏一致', () => {
    // WB：顶层行 min-height 25 + 容器 padding-bottom 2 + 行间 12 = 39（截图量到 38.5）；
    // 子行 13×1.5=19.5 + 12 = 31.5（量到 32）。行间没有 12px 就会挤成一坨。
    const itemRule = (toolCss.match(/\.tool-item \{[^}]*\}/) || [''])[0];
    assert.ok(/margin-bottom: 12px/.test(itemRule), '工具行之间没有 12px 间距，连续调用会挤成一段');
    const iconRule = (toolCss.match(/\.tool-row \.ticon \{[^}]*\}/) || [''])[0];
    assert.ok(/width: 1em/.test(iconRule) && !/width: 14px/.test(iconRule),
      '图标没按字号派生（WB 是 icon 14 / 字号 14 = 1em）；写死 14px 换字号后比例会跑');
    const chevSvg = (toolCss.match(/\.tool-row \.tchev svg \{[^}]*\}/) || [''])[0];
    assert.ok(/width: 1\.14em/.test(chevSvg), '箭头没按 16/14 的比例派生');
  });

  t('状态词三态：每类工具各有 running/done/error 三种说法', () => {
    const specBlock = appSrc.slice(appSrc.indexOf('const TOOL_SPECS'), appSrc.indexOf('function toolObject('));
    for (const s of ['running', 'done', 'error']) {
      assert.ok(specBlock.includes(`${s}:`), 'TOOL_SPECS 缺 ' + s + ' 文案');
    }
    for (const w of ['已读取', '读取失败', '编辑中', '修改失败', '执行中…', '运行成功', '搜索文件内容', '已列出']) {
      assert.ok(specBlock.includes(w), `缺「${w}」：状态词退回一个笼统的「完成」`);
    }
    assert.ok(specBlock.includes('TOOL_SPEC_FALLBACK') && specBlock.includes("running: '执行中'"),
      '未知工具没有兜底三态词');
    assert.ok(appSrc.includes("const label = state === 'running' ? spec.running : state === 'error' ? spec.error : spec.done;"),
      '状态词没有随三态切换');
    assert.ok(toolRender.includes("const state = running ? 'running' : item.isError ? 'error' : 'done'"),
      '渲染层没有把 running/isError 换成三态');
  });

  t('运行中走渐变扫光，不是转圈；失败整段染红', () => {
    assert.ok(/\.tool-row \.tstate\.loading-text \{[^}]*background-clip: text/.test(toolCss),
      '运行中没有用 WB 的 background-clip:text 扫光');
    assert.ok(toolCss.includes('animation: tool-sweep 2.2s linear infinite'), '扫光缺动画');
    assert.ok(/@keyframes tool-sweep \{[^}]*background-position: 200% 0/.test(toolCss), '扫光关键帧缺失');
    assert.ok(toolRender.includes('loading-text') && toolRender.includes("${running ? ' loading-text' : ''}"),
      '运行中的状态词没挂 loading-text');
    assert.ok(/\.tool-row\.error \.tstate, \.tool-row\.error \.tobj \{[^}]*var\(--red\)/.test(toolCss),
      '失败没有把状态词与对象一起染红');
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(toolCss), '出现硬编码色值，深色主题会失配');
    assert.ok(toolCss.includes(':focus-visible'), '键盘焦点不可见');
    // 覆盖层里的第二处 running 上色也要跟主规则一致，否则深色主题会被改回陶土橙
    assert.ok(!/\.tool-row\.running \.ticon, \.spin \{ color: var\(--blue\)/.test(cssSrc),
      '覆盖层把运行中图标又改回 --blue');
  });

  t('箭头常显、默认朝右、展开转正；折叠只切 hidden', () => {
    const chevRule = (toolCss.match(/\.tool-row \.tchev \{[^}]*\}/) || [''])[0];
    assert.ok(/opacity: \.55/.test(chevRule), '箭头要常显（低透明度），hover 才出现的箭头等于没有');
    assert.ok(toolCss.includes('.tool-row .tchev svg { width: 1.14em; height: 1.14em; transform: rotate(-90deg);'),
      '箭头默认应朝右（WB 是 rotate(-90deg)）且按 16/14 派生');
    assert.ok(toolCss.includes('.tool-item.open .tchev svg { transform: rotate(0deg); }'), '展开时箭头没有转正');
    assert.ok(toolCss.includes('.tool-detail.hidden { display: none; }') && toolRender.includes("' hidden'"),
      '折叠没走 card-content 的 hidden 类');
    assert.ok(toolRender.includes("body.classList.toggle('hidden', !open)"), '点开时没切 hidden');
  });

  t('详情按 WB 的三个渲染器分流：编辑走 diff、命令走 stdout、其余铺 JSON', () => {
    for (const c of ['tool-detail-head', 'tdh-name', 'tdh-state', 'detail-section', 'detail-label', 'detail-content']) {
      assert.ok(toolCss.includes('.' + c), 'CSS 缺少 .' + c + '，会按默认字号渲染');
    }
    assert.ok(/\.tool-detail-head \.tdh-name \{[^}]*font-weight: 500/.test(toolCss), '详情头工具名不是 500 字重');
    assert.ok(/\.tool-detail-head \.tdh-state \{[^}]*padding: 2px 8px/.test(toolCss), '状态没用 WB 的胶囊（2px 8px）');
    assert.ok(/\.tool-detail-head \.tdh-state \{[^}]*border-radius: 3px/.test(toolCss), '胶囊圆角不是 WB 的 3px');
    // 外层照 WB 的 .default-tool-details：margin 4px 0 / padding 12 / 圆角 4
    assert.ok(/\.tool-detail \{[^}]*margin: 4px 0; padding: 12px/.test(toolCss),
      '详情外距/内边距不是 WB 的 4px 0 + 12px');
    assert.ok(/\.tool-detail \{[^}]*border-radius: 4px/.test(toolCss), '详情圆角不是 WB 的 4px');
    // 段与段 12px、标签 600 / 大写 / 字距 .5px、内容块 300px 上限
    assert.ok(toolCss.includes('.tool-detail .detail-section:not(:last-child) { margin-bottom: 12px; }'),
      '段间距不是 WB 的 .detail-section:not(:last-child) 12px');
    assert.ok(/\.tool-detail \.detail-label \{[^}]*font: 600 1em\/1[^}]*letter-spacing: \.5px/.test(toolCss),
      '分段标签字号/字重/字距没照 WB（与详情正文同字号、600、字距 .5px）');
    assert.ok(/\.tool-detail \.detail-label \{[^}]*text-transform: uppercase/.test(toolCss), '分段标签不是大写');
    assert.ok(/\.tool-detail \.detail-content \{[^}]*max-height: 300px/.test(toolCss), '内容块没照 WB 的 300px 上限');
    assert.ok(/\.tool-detail \.detail-content \{[^}]*border: 1px solid var\(--line\)/.test(toolCss), '内容块缺少描边');
    // 字体族：详情块整体 sans（WB 的 card-content 不换字体），等宽只给内容块
    const detailRule = (toolCss.match(/\.tool-detail \{[^}]*\}/) || [''])[0];
    assert.ok(/var\(--sans\)/.test(detailRule) && !/var\(--mono\)/.test(detailRule),
      '详情块整体换成了等宽字体，WB 只有代码块是等宽');
    const nameRule = (toolCss.match(/\.tool-detail-head \.tdh-name \{[^}]*\}/) || [''])[0];
    assert.ok(!/--mono/.test(nameRule), '详情头的工具名又用上等宽了（WB 的 .tool-name 只设字重）');
    assert.ok(/\.tool-detail-head \.tdh-state\.done \{[^}]*var\(--green\)/.test(toolCss),
      '成功胶囊不是 WB 的绿底绿字');
    // 类名必须跟渲染层一致：tool-item 三态是 running / error / done，写 .ok 会永远匹配不上
    assert.ok(!/\.tdh-state\.ok\b/.test(toolCss), 'CSS 用了 .ok，但渲染层产出的是 .done，胶囊样式不会生效');
    assert.ok(toolRender.includes("const state = running ? 'running' : item.isError ? 'error' : 'done'"),
      '三态类名变了，胶囊与行状态色会全部失配');
    assert.ok(toolRender.includes('toolDetailHTML(item)'), '渲染没走按工具类型分流的详情');
    // 分流三条 + 各自的实现都要在，缺一条就退回「什么都是 JSON dump」
    for (const fn of ['function toolDetailHTML(', 'function toolDiffHTML(', 'function toolStdoutHTML(', 'function lineDiff(']) {
      assert.ok(appSrc.includes(fn), '缺少 ' + fn + '，详情没有按工具类型分流');
    }
    const detailFn = appSrc.slice(appSrc.indexOf('function toolDetailHTML('), appSrc.indexOf('function errorCodeOf('));
    for (const k of ['isEdit', 'isWrite', 'isCmd']) assert.ok(detailFn.includes(k), '详情分流缺少 ' + k + ' 判断');
    assert.ok(detailFn.includes('safeStringify(input)'), '其余工具的参数不是格式化 JSON（WB 的 DefaultToolRenderer）');
    assert.ok(!appSrc.includes('tp-list') && !toolCss.includes('.tp-list'), '两列键值的老实现没删干净');
    // diff：WB 的 diff-viewer —— 左侧竖条 + 增绿减红
    assert.ok(toolCss.includes('.tool-detail .dv-g'), 'diff 缺少左侧竖条');
    assert.ok(/\.tool-detail \.dv-row\.add \.dv-t \{[^}]*var\(--green\)/.test(toolCss), '增行没上绿');
    assert.ok(/\.tool-detail \.dv-row\.del \.dv-t \{[^}]*var\(--red\)/.test(toolCss), '删行没上红');
    assert.ok(/\.tool-detail \.dv-row\.add \.dv-g \{[^}]*var\(--green\)/.test(toolCss), '增行的竖条没上绿');
    // 命令输出：WB 的 .execute-command .stdout-content —— 无描边、break-all
    assert.ok(/\.tool-detail \.stdout-content \.content \{[^}]*break-all/.test(toolCss),
      '命令输出没按 WB 用 break-all（长路径会撑出横向滚动）');
    assert.ok(/\.tool-detail \.stdout-content \.content \{[^}]*var\(--mono\)/.test(toolCss), '命令输出不是等宽');
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(toolCss), '出现硬编码色值，深色主题会失配');
    const reduced = toolCss.slice(toolCss.indexOf('@media (prefers-reduced-motion: reduce)'));
    assert.ok(reduced.includes('.tool-row .tstate.loading-text') && reduced.includes('animation: none'),
      '扫光没有 reduced-motion 回落');
  });

  t('多级下拉：连续调用收成父行，子项缩进 + 竖线 + 小一号字号', () => {
    assert.ok(appSrc.includes('function stepGroupEl('), '缺少步骤组父行');
    assert.ok(appSrc.includes('run.length > 1 && state.view !== \'trace\''), '单次调用也套了一层壳，或轨迹视图被折叠');
    assert.ok(appSrc.includes('stepGroupEl(run)'), '渲染层没接上步骤组');
    assert.ok(appSrc.includes('renderItem(t, false, true)'), '子项没有标记成 sub');
    assert.ok(toolRender.includes("(sub ? ' sub' : '')"), '渲染层没把子项标成 sub');
    // 父行几何与工具行一致，子项缩进 12px + 2px 竖线（WB 的 .cb-task-tool-item-inner）
    assert.ok(/\.step-head \{[^}]*gap: 8px/.test(toolCss), '父行几何与工具行不一致');
    assert.ok(/\.step-body \{[^}]*border-left: 2px solid/.test(toolCss), '子项缺少层级竖线');
    assert.ok(/\.step-body \{[^}]*padding-left: 12px/.test(toolCss), '子项未缩进 12px');
    assert.ok(/\.step-body \.tool-row \{ font-size: calc\(var\(--msg-font-size\) \* 0\.93\)/.test(toolCss),
      '子项未按 WB 的比例（父 14 / 子 13）小一号');
    assert.ok(toolCss.includes('.step-body.hidden { display: none; }'), '折叠没走 hidden');
    assert.ok(toolCss.includes('.step-group.open .step-head .tchev svg { transform: rotate(0deg); }'), '父行箭头没有展开态');
    assert.ok(appSrc.includes('list[0].groupOpen = open'), '用户展开/收起的选择没有记住，重绘就丢');
    // 默认展开条件：跑着或有失败才展开，否则收成一行
    assert.ok(/if \(typeof open !== 'boolean'\) open = running \|\| failed;/.test(appSrc),
      '默认展开条件变了：全成功的组会白白铺开，或运行中收起看不到进度');
    assert.ok(appSrc.includes('step-head') && appSrc.includes('aria-expanded'), '父行键盘/读屏不可达');
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(toolCss.slice(toolCss.indexOf('步骤组'))), '步骤组出现硬编码色');
  });

  t('自动展开只给跑着的和失败的：成功立刻收起，点过之后听用户的', () => {
    // 工具行这一层也要同一条规则：父行打开了、子项却全收着，失败的报错还是得再点两下才看得见
    assert.ok(toolRender.includes("let open = typeof item.open === 'boolean' ? item.open : (running || !!item.isError)"),
      '工具行的展开没按 running / isError 派生：跑着看不到在干什么，失败看不到错因');
    assert.ok(!/state: 'running', open: false/.test(appSrc),
      '工具创建时又写死 open:false，运行中不会自动展开');
    assert.ok(toolRender.includes('item.open = open;'), '点击没有固化成用户的选择，重绘会被状态派生覆盖');
    assert.ok(toolRender.includes('let open ='), '展开态必须每帧从状态派生，不能只存一份');
    const ac = appSrc.slice(appSrc.indexOf('function applyAutoCollapse'), appSrc.indexOf('function copyText'));
    assert.ok(/i\.state === 'done' && !i\.isError/.test(ac),
      '回合结束把失败的工具也折起来了，等于把报错藏掉');
    // 跑着的命令还没有输出：不许写成「运行成功」，也不摆只有一个空状态的盒子
    assert.ok(appSrc.includes("if (item.state === 'running') return ''"),
      '跑着的命令详情又在说「运行成功」或摆空盒子');
    assert.ok(toolRender.includes("detailHTML || (running ? '' :"), '空详情时又塞「暂无」占位');
  });

  t('本轮脚注挂在整轮末尾，不在正文与工具之间', () => {
    const asst = appSrc.slice(appSrc.indexOf("} else if (item.kind === 'assistant')"), appSrc.indexOf("} else if (item.kind === 'tool')"));
    assert.ok(!/msgActionBar\(item, false\)`/.test(asst), '脚注又内联回正文下面了');
    assert.ok(asst.includes('el._footHTML = msgActionBar(item, false)'), '脚注没交给整轮末尾统一挂');
    assert.ok(appSrc.includes('const flushTurnFoot = '), '缺少整轮的脚注收口');
    assert.ok(appSrc.includes("if (it.kind === 'user') flushTurnFoot()"), '换轮时没有收口上一轮');
    assert.ok(appSrc.includes('tail.after(foot)'), '脚注没挂在整轮最后一个节点之后');
    assert.ok(appSrc.includes('foot._item = merged'), '脚注没带回复数据，复制按钮会失效');
    assert.ok(appSrc.includes('acc.real ? acc.tokens : 0'), '把估算的 token 当成真实用量相加了');
    assert.ok(appSrc.includes("(msg && msg._item) || (row && row._item)"), '事件委托取不到挪出去的脚注对应的消息');
  });

  t('展开走局部切换，键盘可达且不整页重绘', () => {
    assert.ok(toolRender.includes('role="button"') && toolRender.includes('tabindex="0"')
      && toolRender.includes('aria-expanded='), '工具行键盘不可达');
    assert.ok(toolRender.includes('row.onkeydown') && toolRender.includes("e.key === 'Enter'")
      && toolRender.includes("e.key === ' '"), 'Enter / Space 未展开');
    assert.ok(toolRender.includes("el.classList.toggle('open', open)"), '展开未走局部 class 切换');
    assert.ok(!/const toggle = \(\) => \{[\s\S]{0,260}renderChat\(\)/.test(toolRender),
      '展开又整页重绘，键盘焦点会丢、展开动画也触发不了');
    assert.ok(toolRender.includes('tdh-name') && toolRender.includes('title="${esc(item.name'),
      '动作被中文化后，原始工具名在行与详情头都不可见');
  });

  section('3ai. 项目会话隐藏项目选择器：归属权威、显隐同步、弹层收起');
  t('归属只认显式项目，树 sessionIds 优先、cwd 最长前缀兜底', () => {
    assert.ok(appSrc.includes('function activeTabProject('), '缺少归属判定函数');
    const fn = appSrc.slice(appSrc.indexOf('function activeTabProject('),
      appSrc.indexOf('/** 下拉显示跟随当前页签'));
    assert.ok(fn.includes('sessionProjectId(tab.sessionId)'), '未以项目树 sessionIds 为权威来源');
    assert.ok(fn.includes('tab.cwd'), '新会话（CLI 尚未认领）未用 cwd 兜底');
    assert.ok(fn.includes("startsWith(root + '/')"), '子目录未做最长前缀命中');
    assert.ok(fn.includes('state.projectsTree'), '候选未复用已过滤的显式项目树');
    assert.ok(fn.includes("if (!cwd.startsWith('/')) return null;"), '默认会话必须仍显示选择器');
  });
  t('归属已定收起选择器，隐藏前先关掉挂在 body 上的面板', () => {
    const fn = appSrc.slice(appSrc.indexOf('function syncComposerProject('),
      appSrc.indexOf('function onComposerNewProject('));
    assert.ok(fn.includes('const fixed = !!activeTabProject()'), '显隐没有走统一判定');
    assert.ok(fn.includes('el.hidden = fixed'), '没有按归属写 hidden');
    assert.ok(fn.includes("if (fixed && typeof el.close === 'function') el.close();"),
      '自绘下拉面板挂在 document.body，不显式 close 会留孤儿浮层');
    assert.ok(/\[hidden\]\s*\{\s*display:\s*none\s*!important/.test(cssSrc)
      || cssSrc.includes('.ui-select[hidden]'), '作者样式的 display 会盖掉 UA 的 hidden');
  });
  t('元素保留在 DOM，切页签 / 打开历史会话 / 树落地都会重新校准', () => {
    assert.ok(htmlSrc.includes('<hm-select id="chip-project"'), '不能删元素，默认会话还要用');
    assert.ok(/id="chip-project"[^>]*aria-label=/.test(htmlSrc)
      && /id="chip-project"[^>]*placeholder="选择项目"/.test(htmlSrc), '无障碍名与空值占位不能丢');
    assert.ok(!/\$\('#chip-project'\)\.remove\(/.test(appSrc), '不得从 DOM 移除项目选择器');
    const sessJs = read('renderer/sidebar/sessions.js');
    const _os = sessJs.indexOf('async function openSession(');
    const openSess = sessJs.slice(_os);
    assert.ok(openSess.includes('syncComposerProject()'),
      '从项目分组点开已有会话会复用空 tab，不走 setActiveTab，显隐不会更新');
    const setTab = appSrc.slice(appSrc.indexOf('function setActiveTab('), appSrc.indexOf('function closeTab('));
    assert.ok(setTab.includes('syncComposerProject()'), '切换页签未重新校准显隐');
    const refresh = appSrc.slice(appSrc.indexOf('async function refreshSessions('),
      appSrc.indexOf('/** 后端冷启'));
    assert.ok(refresh.includes('syncComposerProject()'), '项目树冷启落地后未重新校准');
  });

  section('3aj. 右侧预览按类型分流：五视图、三层对齐、双主题与边界');
  const previewSvc = read('main/services/hermes-preview.js');
  const mockBridgeSrc = read('renderer/mock-bridge.js');
  const _pvStart = appSrc.indexOf('/* ---------- 右侧 rail：预览 | 看板 ---------- */');
  const _pvEnd = appSrc.indexOf('/* ---------- 危险操作审批', _pvStart);
  const pvApp = (_pvEnd > _pvStart ? appSrc.slice(_pvStart, _pvEnd) : appSrc.slice(_pvStart)) + '\n' + read('renderer/preview/preview.js');
  const pvCss = cssSrc.slice(cssSrc.indexOf('/* 多类型预览：'), cssSrc.indexOf('/* ══════════ 右侧 rail：看板速览'));
  const pvHtml = htmlSrc.slice(htmlSrc.indexOf('<div class="rail-pane" id="preview-pane">'),
    htmlSrc.indexOf('<div class="rail-pane" id="kanban-pane"'));

  t('六种来源各有视图定义，五个渲染面互斥且都有 DOM 节点', () => {
    for (const ty of ['url', 'web', 'pdf', 'image', 'doc', 'table']) {
      assert.ok(new RegExp('\\b' + ty + ':\\s*\\[\\[').test(pvApp), '缺少类型 ' + ty + ' 的视图定义');
    }
    for (const id of ['pv-frame', 'pv-image', 'pv-doc', 'pv-table', 'pv-raw', 'pv-views', 'pv-view-btns', 'pv-kind']) {
      assert.ok(pvHtml.includes('id="' + id + '"'), 'HTML 缺少节点 #' + id);
    }
    assert.ok(pvApp.includes("for (const s of ['#pv-frame', '#pv-image', '#pv-doc', '#pv-table', '#pv-raw'])"),
      '渲染面未互斥，iframe 会在背后继续跑脚本');
    assert.ok(pvApp.includes('function renderPreviewViews(') && pvApp.includes('data-pv-view=')
      && pvApp.includes('aria-selected='), '视图切换条缺少键盘 / 读屏语义');
  });
  t('文本视图走受限 IPC，iframe / img 类型完全不读内容', () => {
    assert.ok(pvApp.includes('api.previewRead('), '文本视图未走 previewRead');
    assert.ok(pvApp.includes('pv.textLoadedFor === pv.filePath'), '文本视图缺少缓存，切视图会反复读盘');
    assert.ok(pvApp.includes("if (pv.type === 'image')"), '图片未走 img 渲染面');
    assert.ok(pvApp.includes("pvShow('#pv-frame')"), 'iframe 视图缺失');
    assert.ok(previewSvc.includes('TEXT_TYPES.has(r.type)') && previewSvc.includes('MAX_TEXT_BYTES'),
      '服务层缺少文本类型 / 大小上限校验');
    assert.ok(!previewSvc.includes("'.env':"), '白名单不该收进凭据类文件');
    assert.ok(previewSvc.includes('function readText('), '缺少 readText');
  });
  t('IPC 三层对齐，文件对话框按类型分组且不再给「所有文件」', () => {
    assert.ok(mainSrc.includes("handle('preview:read'"), '主进程未注册 preview:read');
    assert.ok(preloadSrc.includes("previewRead: (input, baseDir) => ipcRenderer.invoke('preview:read'"),
      'preload 未暴露 previewRead');
    assert.ok(pvApp.includes('api.previewRead('), '渲染层未调用 previewRead');
    const pick = mainSrc.slice(mainSrc.indexOf("handle('preview:pick'"), mainSrc.indexOf("handle('preview:watch'"));
    for (const name of ["'网页'", "'PDF'", "'图片'", "'文档 / 源码'", "'表格'"]) {
      assert.ok(pick.includes(name), '对话框缺少类型分组 ' + name);
    }
    assert.ok(!pick.includes("extensions: ['*']"), '「所有文件」会让选进来的文件又被 resolveLocal 拒掉');
    assert.ok(previewSvc.includes("'.pdf': 'pdf'") && previewSvc.includes("'.csv': 'table'"),
      '服务层白名单与对话框分组不一致');
  });
  t('CSP / sandbox 边界未被放宽，外层定版几何不动', () => {
    const csp = (htmlSrc.match(/Content-Security-Policy[^>]*content="([^"]+)"/) || [])[1] || '';
    assert.ok(csp.includes('img-src') && csp.includes('frame-src'), 'CSP 缺少 img / frame 指令');
    assert.ok(csp.includes('data:') && csp.includes('file:'), 'CSP 未给图片 / 本地 iframe 留通道');
    assert.ok(pvHtml.includes('sandbox="'), 'iframe 缺少 sandbox');
    assert.ok(pvApp.includes("? 'allow-scripts'"), '远程页面 sandbox 未收紧');
    assert.ok(pvApp.includes('allow-scripts allow-forms allow-modals allow-downloads'),
      '本地文件 sandbox 被改');
    assert.ok(!pvHtml.includes('allow-popups') && !pvApp.includes('allow-popups'),
      '预览 iframe 不得放行 allow-popups（CVE-2026-70608）');
    const woh = mainSrc.slice(mainSrc.indexOf('setWindowOpenHandler('), mainSrc.indexOf('setWindowOpenHandler(') + 500);
    assert.ok(woh.includes("return { action: 'deny' }") && !woh.includes('shell.openExternal'),
      'setWindowOpenHandler 必须无条件拒绝且不得调用 shell.openExternal');
    assert.ok(/width:\s*var\(--rail-w, 400px\)/.test(cssSrc), '外层 rail 默认宽度被改');
  });
  t('新样式全走双主题 token，无硬编码色，每个新 class 都有规则', () => {
    for (const c of ['.pv-views', '.pv-kind', '.pv-view-btns', '.pv-vbtn', '.pv-vbtn.active',
      '.pv-vbtn:focus-visible', '.pv-surface', '.pv-image', '.pv-image img', '.pv-doc',
      '.pv-raw', '.pv-table', '.pv-table th', '.pv-table-note']) {
      assert.ok(pvCss.includes(c), '缺少样式规则 ' + c);
    }
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(pvCss), '出现硬编码色值，深色主题会失配');
    assert.ok(pvCss.includes('var(--canvas)') && pvCss.includes('var(--fill-2)'), '未使用双主题 token');
    assert.ok(pvCss.includes('position: absolute; inset: 0'), '渲染面未铺满预览舞台');
  });
  t('自动跟随覆盖新类型，Demo 桥不再被 hasNative 挡住', () => {
    assert.ok(pvApp.includes('function extractPreviewPaths('), '自动跟随仍只认 html');
    for (const ext of ['|md|markdown', '|csv|tsv', '|png|jpe?g', '|pdf|']) {
      assert.ok(pvApp.includes(ext), '自动跟随缺少扩展名组 ' + ext);
    }
    assert.ok(pvApp.includes('const pvAvailable = () => typeof api.previewResolve'),
      'Demo 桥被 hasNative 挡在门外，CDP / UI 冒烟测不到预览');
    assert.ok(mockBridgeSrc.includes('DEMO_PREVIEW_FILES'));
    for (const ty of ['web', 'pdf', 'image', 'doc', 'table']) {
      assert.ok(mockBridgeSrc.includes("type: '" + ty + "'"), 'Demo 桥缺少 ' + ty + ' 样例');
    }
    for (const fn of ['async previewResolve(', 'async previewRead(', 'async previewPick(',
      'async previewWatch(', 'async previewUnwatch(']) {
      assert.ok(mockBridgeSrc.includes(fn), 'Demo 桥缺少 ' + fn);
    }
  });
  t('自动跟随只认写入类工具：只读不抢页签、失败不跟随、只在结果阶段触发', () => {
    for (const c of ['const PV_WRITE_TOOLS =', 'const PV_CMD_TOOLS =',
      'const PV_WRITE_SIGNAL =', 'const PV_REDIRECT =', 'const PV_PATH_KEYS =']) {
      assert.ok(pvApp.includes(c), '缺少写入类判定常量 ' + c);
    }
    const writeLine = pvApp.split('\n').find((l) => l.includes('const PV_WRITE_TOOLS =')) || '';
    for (const ro of ['read_file', 'grep', 'glob', 'list_files', 'web_fetch', 'cat']) {
      assert.ok(!writeLine.includes(ro), '只读工具混进写入白名单：' + ro);
    }
    assert.ok(pvApp.includes('if (!isWrite && !isCmd) return;'),
      '未拦住只读 / 未知工具，Agent 读个 .md 又会弹面板');
    assert.ok(pvApp.includes('|| evt.isError) return'), '失败的工具结果不该跟随');
    assert.ok(pvApp.includes('if (isCmd && !redirected && !PV_WRITE_SIGNAL.test(out)) return;'),
      '命令类没有写入信号或重定向目标就该放过，否则 ls / git status 会误触发');
    assert.ok(pvApp.includes('for (const k of PV_PATH_KEYS)') && pvApp.includes('if (!parts.length) collectStrings'),
      'write_file 的 content 整段扫会把文中提到的路径当成产物');
    // 全文件只有「定义 + 一次调用」：tool_use 阶段文件还没写出来，跟随只会拿到旧内容
    const calls = appSrc.match(/maybeAutoPreview\(/g) || [];
    assert.strictEqual(calls.length, 2, 'maybeAutoPreview 调用点重复或残留 tool_use 阶段调用');
    const useBranch = appSrc.slice(appSrc.indexOf("evt.type === 'tool_use'"),
      appSrc.indexOf("evt.type === 'tool_result'"));
    assert.ok(!useBranch.includes('maybeAutoPreview('), '工具刚起手就跟随，文件还不存在');
    const resBranch = appSrc.slice(appSrc.indexOf("evt.type === 'tool_result'"),
      appSrc.indexOf("evt.type === 'usage'"));
    assert.ok(resBranch.includes('name: item.name') && resBranch.includes('isError: !!evt.is_error'),
      '结果阶段没把工具名 / 失败态传给自动跟随');
  });

  section('3ak. 右侧 rail 看板：双视图共享数据、写操作回整页、双主题与几何不变');
  const railHtml = htmlSrc.slice(htmlSrc.indexOf('<!-- ══════════ 右侧 rail'),
    htmlSrc.indexOf('<!-- ══════════ 新建弹窗'));
  const railCss = cssSrc.slice(cssSrc.indexOf('/* ══════════ 右侧 rail：看板速览'),
    cssSrc.indexOf('/* ══════════ 命令面板'));
  const railApp = pvApp;

  t('页签只剩预览 / 看板，终端 DOM 与脚本全部移除', () => {
    assert.ok(railHtml.includes('data-rail="preview"') && railHtml.includes('data-rail="kanban"'),
      '页签不是预览 / 看板');
    assert.ok(!railHtml.includes('data-rail="terminal"') && !railHtml.includes('id="term-pane"'),
      '终端页签没删干净');
    for (const id of ['kanban-pane', 'rkb-board', 'rkb-refresh', 'rkb-new', 'rkb-expand',
      'rkb-summary', 'rkb-scroll', 'rkb-groups', 'rkb-foot-text', 'rail-hint', 'btn-rail-close']) {
      assert.ok(railHtml.includes('id="' + id + '"'), '缺少节点 #' + id);
    }
    assert.ok(!htmlSrc.includes('term-screen.js'), '终端字符屏幕脚本仍在加载');
  });
  t('rail 与整页共用 KB.board，一个轮询，不另开 REST', () => {
    assert.ok(railApp.includes('function railKanbanVisible(') && railApp.includes('function kanbanAnyVisible('),
      '缺少双视图可见性判定');
    assert.ok(railApp.includes("railTab = tab === 'kanban' ? 'kanban' : 'preview'"), '页签状态仍认 terminal');
    assert.ok(railApp.includes("if (railTab === 'kanban')") && railApp.includes('kanbanLoad(true)')
      && railApp.includes('kanbanStartPolling()'), '切到看板未加载 / 未起轮询');
    assert.ok(railApp.includes("if (!railKanbanVisible()) setRailTab('preview')"),
      '自动跟随预览会抢走看板页签');
    assert.ok(appSrc.includes('renderRailKanban(); // 同一份数据'), '整页刷新未同步 rail');
    assert.ok(appSrc.includes('if (!kanbanAnyVisible()) { kanbanStopPolling(); return; }'),
      '轮询没按双视图可见性收停');
    assert.ok(appSrc.includes('if (railKanbanVisible()) {\n    renderRailKanban();'),
      '关整页看板时把 rail 的轮询也停了');
    assert.ok(!rkbApp.includes('kanbanBoard('), '紧凑视图不得另开一条看板 REST');
    assert.ok(rkbApp.includes('kbGroups()'), '紧凑视图必须复用分组计算');
  });
  t('紧凑视图只读，写操作一律回完整看板页', () => {
    assert.ok(rkbApp.includes('data-rkb-task=') && railApp.includes('openKanbanTask(card.dataset.rkbTask)'),
      '点卡片未打开详情抽屉');
    assert.ok(railApp.includes('showKanban(true)') && railApp.includes("kbModalOpen('task')"),
      '缺展开 / 新建入口');
    assert.ok(railApp.includes('function openFullKanban(') && railApp.includes('toggleRail(false)'),
      '进完整看板时未收起 rail，同一份数据会并排两份并挤窄 5 列');
    assert.ok(rkbApp.includes('details.rkb-group') && rkbApp.includes('const opened = {}'),
      '折叠状态会在轮询重渲染时被重置');
    assert.ok(rkbApp.includes('const first = existing.length === 0'),
      '「首次」按 host 是否为空判断会被加载态占位骗到，数据回来时五组全折叠');
    assert.ok(rkbApp.includes('g.all.slice(0, RKB_MAX_CARDS)'), '未限制单组卡片数，长列表会吃满 rail');
    assert.ok(railApp.includes("$('#rkb-refresh').onclick = async () => {")
      && railApp.includes('await kanbanLoad(false)'), '刷新按钮未接同一条加载链');
    assert.ok(railApp.includes("classList.add('is-busy')") && railCss.includes('@keyframes rkb-spin'),
      '刷新没有转起来的反馈，点下去像没反应');
    assert.ok(!/kanban(SetStatus|Reassign|DeleteTask|Dispatch)/.test(rkbApp),
      '紧凑视图不得自己写状态 / 改派 / 派发');
  });
  t('栏头带看板切换：换板走同一条 kanbanLoad，不新增通道', () => {
    assert.ok(railHtml.includes('<hm-select id="rkb-board"') && !railHtml.includes('<span class="rkb-board"'),
      '看板名不能只是只读文字，要能切板');
    assert.ok(rkbApp.includes('function rkbSyncBoardSwitch(') && rkbApp.includes('el.setOptions('),
      '看板切换器没有接候选');
    assert.ok(rkbApp.includes('const cur = String(KB.filters.board || o.currentBoard || \'\')'),
      '当前看板未作为「占位项」的唯一表达');
    assert.ok(rkbApp.includes('boards.filter((x) => x.value !== cur)'),
      '候选里没剔除当前看板，同一个看板会出现两行');
    assert.ok(rkbApp.includes("if (sig === rkbBoardSig) return"), '每 5 秒重建选项会把展开的面板顶掉');
    assert.ok(railApp.includes("rkbBoardSel.addEventListener('change'") &&
      railApp.includes("rkbBoardSel.addEventListener('select-action'"),
      '换板 / 新建看板两个入口没接');
    assert.ok(railApp.includes('KB.filters.board = next') && railApp.includes('kbSelectSig = \'\''),
      '换板后整页那个下拉的选项缓存没作废');
    assert.ok(railApp.includes("kbModalOpen('board')"), '缺「＋ 新建看板…」入口');
    assert.ok(!rkbApp.includes('kanbanOverview('), '紧凑视图不得自己拉 overview');
  });
  t('状态 chip 在本地过滤，卡片是两列方块', () => {
    assert.ok(railApp.includes("const key = String(b.dataset.rkbGroup || '')") &&
      railApp.includes("rkbFilter = rkbFilter === key ? '' : key"),
      '点 chip 未在本地切换筛选 / 无法回到全部');
    assert.ok(!railApp.includes('openFullKanban(b.dataset.rkbGroup)'), '点 chip 仍会跳走整页');
    assert.ok(rkbApp.includes('const shown = rkbFilter')
      && rkbApp.includes(': groups.filter((g) => g.all.length > 0)'),
      '筛选没有落到渲染上');
    assert.ok(rkbApp.includes('is-flat') && rkbApp.includes("state.first ? (g.key !== 'done')"),
      '筛到单组时不该再折叠；「已完成」默认应收起');
    assert.ok(rkbApp.includes('function rkbCardHtml(') && rkbApp.includes('class="rkb-cards"')
      && rkbApp.includes('data-rkb-more='), '缺方块网格 / 卡片 / 「还有 N 张」入口');
    // 方块卡的三块：顶行状态、标题 + 摘要、底行受让人。少一块卡里就会留一片空
    assert.ok(rkbApp.includes('class="rkb-card-top"') && rkbApp.includes('class="rkb-card-bot"'),
      '卡片缺顶行 / 底行，内容会全挤在上半张');
    assert.ok(rkbApp.includes('t.latest_summary || t.body'),
      '摘要没复用整页卡片的字段，方块卡里会空一大片');
    assert.ok(rkbApp.includes("pri > 0 ? `<span class=\"rkb-pri"), 'P0 也会渲染成胶囊，等于给每张卡加噪点');
  });
  t('新样式全走双主题 token，无硬编码色，每个 class 都有规则', () => {
    for (const c of ['.rkb-bar', '.rkb-board', '.rkb-board .us-trigger', '.rkb-actions',
      '.rkb-btn', '.rkb-btn:hover', '.rkb-btn:focus-visible', '.rkb-btn.is-busy svg', '.rkb-go',
      '.rkb-overview', '.rkb-meter', '.rkb-seg', '.rkb-seg[data-dot="green"]',
      '.rkb-summary', '.rkb-stat', '.rkb-stat:hover', '.rkb-stat:focus-visible',
      '.rkb-stat.is-on', '.rkb-stat b', '.rkb-dot', '.rkb-dot[data-dot="yellow"]',
      '.rkb-scroll', '.rkb-list', '.rkb-group', '.rkb-group + .rkb-group',
      '.rkb-group-head', '.rkb-group[open] .rkb-caret', '.rkb-group-head.is-static',
      '.rkb-group-head.is-hot .rkb-group-name', '.rkb-group-head:focus-visible',
      '.rkb-group-name', '.rkb-group-num', '.rkb-caret',
      '.rkb-card', '.rkb-cards', '.rkb-card-top', '.rkb-card-bot', '.rkb-card.is-running',
      '.rkb-card.is-running::after', '.rkb-card:hover', '.rkb-card-top .rkb-age',
      '.rkb-card-top .rkb-run', '.rkb-card:focus-visible', '.rkb-card > *',
      '.rkb-pri', '.rkb-pri.p3', '.rkb-pri.p2', '.rkb-pri.p1',
      '.rkb-title', '.rkb-sum', '.rkb-st', '.rkb-asg',
      '.rkb-age', '.rkb-run', '.rkb-more', '.rkb-none',
      '.rkb-empty', '.rkb-empty-ico', '.rkb-empty-main', '.rkb-empty-hint', '.rkb-foot']) {
      assert.ok(railCss.includes(c), '缺少样式规则 ' + c);
    }
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(railCss), '出现硬编码色值，深色主题会失配');
    assert.ok(railCss.includes('var(--canvas)') && railCss.includes('var(--fill-2)'), '未使用双主题 token');
    assert.ok(railCss.includes('prefers-reduced-motion'), '动效未降级');
    assert.ok(railCss.includes('flex-wrap: wrap'), '280px 窄栏统计条会溢出');
    // 方块卡：两列网格 + 截断 + 高度自适应。锁死宽高比会让短标题的卡空出小半张
    assert.ok(/\.rkb-cards \{[^}]*repeat\(auto-fill, minmax\(146px, 1fr\)\)/.test(railCss),
      '卡片网格没做成自适应列，rail 拉宽后仍只有一列');
    assert.ok(/\.rkb-card \{[^}]*min-height: 104px/.test(railCss), '卡片没有最小高度，网格会退化成一排横条');
    assert.ok(!/\.rkb-card \{[^}]*aspect-ratio/.test(railCss),
      '卡片锁死了宽高比：一行标题的任务会在方形卡里空出小半张');
    assert.ok(/\.rkb-title \{[^}]*line-clamp: 2/.test(railCss), '标题没截断，长标题会顶出卡片');
    assert.ok(/\.rkb-sum \{[^}]*line-clamp: 2/.test(railCss), '摘要没截断，会撑破卡片');
    assert.ok(railCss.includes('position: sticky'), '分组标题没吸顶，滚下去就丢了状态');
    assert.ok(railCss.includes('.rkb-cards:has(> .rkb-card:only-child)'),
      '单卡组仍占半行，右边空出半张卡位');
  });
  t('比例条只给「进行中 / 受阻」上色，其余留中性', () => {
    assert.ok(railHtml.includes('id="rkb-meter"'), '缺少状态比例条容器');
    assert.ok(/\.rkb-seg\[data-dot="green"\]/.test(railCss) && /\.rkb-seg\[data-dot="red"\]/.test(railCss),
      '进行中 / 受阻没有在比例条上着色');
    // 五组各上一色会变成一条没重点的彩虹：黄 / 陶土 / 灰都必须是透明占位
    for (const d of ['yellow', 'accent', 'muted']) {
      assert.ok(!railCss.includes(`.rkb-seg[data-dot="${d}"]`), '比例条不该给 ' + d + ' 上色');
    }
    assert.ok(railCss.includes('background: var(--line); overflow: hidden'),
      '比例条没有轨道底色，透明段会露出缝隙');
    assert.ok(rkbApp.includes('style="flex-grow:${g.all.length}"'),
      '分段宽度没按任务数分配（CSP 已允许内联样式）');
    assert.ok(railCss.includes('.rkb-meter:empty'), '空看板会留一条纯灰轨道');
  });
  t('分组顺序按「要关心的先看」，空组不占地方', () => {
    assert.ok(rkbApp.includes("const RKB_ORDER = Object.freeze(['running', 'blocked', 'ready', 'todo', 'done'])"),
      '速览顺序没按紧迫度排（整页仍是流程序）');
    assert.ok(rkbApp.includes('function rkbOrdered(') && rkbApp.includes('rkbOrdered(kbGroups())'),
      '排序函数没有落到渲染上');
    assert.ok(rkbApp.includes('groups.filter((g) => g.all.length > 0)'),
      '零任务的组没有隐藏，速览里一排「暂无任务」纯属占地方');
    assert.ok(rkbApp.includes('groups.filter((g) => g.key === rkbFilter)'),
      '筛选态也要显示空组（「这一组是空的」本身是信息）');
    assert.ok(rkbApp.includes('rkb-group-head${g.key === \'running\' ? \' is-hot\' : \'\'}'),
      '进行中的组没有在组头上强调');
  });
  t('栏头三个图标是矢量，不是三个字形方块', () => {
    const barHtml = railHtml.slice(railHtml.indexOf('id="rkb-refresh"'), railHtml.indexOf('id="rkb-meter"'));
    assert.strictEqual((barHtml.match(/<svg /g) || []).length, 3, '三个按钮不是统一的矢量图标');
    assert.ok(barHtml.includes('stroke="currentColor"'), '图标没吃主题色，深色下会发白');
    assert.ok(/\.rkb-btn \{[^}]*border: 0/.test(railCss), '图标按钮还留着描边和底色');
  });
  t('外层定版几何不动，命令 / 快捷键文案去终端化', () => {
    assert.ok(/width:\s*var\(--rail-w, 400px\)/.test(cssSrc), 'rail 默认宽度被改');
    assert.ok(htmlSrc.includes('aria-valuemin="280"') && htmlSrc.includes('aria-valuemax="760"'),
      '手柄范围被改');
    assert.ok(htmlSrc.includes('id="rail-resize"'), '宽度手柄被删');
    assert.ok(appSrc.includes("{ cmd: '/rail'") && !appSrc.includes("'/terminal'"),
      '命令面板仍留 /terminal');
    assert.ok(appSrc.includes("label: '切换右侧面板'"), '快捷键标签仍写终端');
  });

  section('3am. CLI 斜杠命令：目录 / 执行 / 结果三段都不自己发明语义');
  const cmdSrc = read('main/services/hermes-commands.js');
  const cmdCss = cssSrc.slice(cssSrc.indexOf('.msg-command {'), cssSrc.indexOf('.cmd-out {') + 400);

  t('目录与执行只走 serve 的两个方法，桌面端不重写命令实现', () => {
    assert.ok(cmdSrc.includes("gw.rpc('commands.catalog'"), '命令目录没走 commands.catalog');
    assert.ok(cmdSrc.includes("gw.rpc('slash.exec'"), '命令执行没走 slash.exec');
    // 命令语义留在 CLI：服务层不该出现任何具体命令名分支
    for (const hard of ["'/status'", "'/context'", "'/usage'", "'/compress'", "'/title'"]) {
      assert.ok(!cmdSrc.includes(hard), '服务层硬编码了命令 ' + hard + '，命令语义必须留在 CLI');
    }
    assert.ok(cmdSrc.includes('function normalizeCatalog(raw)'), '缺少目录归一化');
    assert.ok(cmdSrc.includes('argMode'), '归一化丢掉了参数模式（无法决定是否补全）');
  });

  t('三种返回都接住，被拒时把 CLI 的替代方案给用户', () => {
    for (const ty of ["type === 'send'", "type === 'skill'"]) {
      assert.ok(cmdSrc.includes(ty), '未处理返回类型 ' + ty);
    }
    assert.ok(cmdSrc.includes('res.output'), 'exec 类型没有取 output');
    // 少数命令（如 /model 写不进去）只在 warning 里说真话，丢了就等于谎报成功
    assert.ok(cmdSrc.includes('res.warning'), 'exec 丢弃了 warning 字段');
    assert.ok(cmdSrc.includes('!out.includes(warn)'), 'warning 未去重，会与 output 里同一句重复');
    // CLI 侧未捕获异常包成 handler error:，原样贴给用户读不懂
    assert.ok(cmdSrc.includes('CLI 内部错误'), 'handler error 未换成人话');
    assert.ok(cmdSrc.includes('err.data'), '拒绝原因没有读 error.data');
    assert.ok(cmdSrc.includes('detail'), '没有把 data.detail（改用哪条命令）带给用户');
    // 失败必须 resolve 成 ok:false：命令不可用是常态，抛异常会变成 IPC 错误弹窗
    assert.ok(!/throw new Error/.test(cmdSrc), '命令服务不应抛异常给 IPC 层');
    assert.ok(cmdSrc.includes('ok: false'), '失败未收敛成 {ok:false}');
  });

  t('live 会话 id 由主进程解析，失败能自愈一次', () => {
    assert.ok(cmdSrc.includes("gw.rpc('session.resume'"), '没有把 storedId 换成 liveId');
    assert.ok(cmdSrc.includes('_liveByStored'), 'liveId 未缓存，连续命令每次都多一次 resume');
    assert.ok(cmdSrc.includes('_liveByStored.delete(sid)'), 'serve 重启后没有失效重取');
  });

  t('目录缓存按 profile 隔离，切 profile 必须作废', () => {
    assert.ok(cmdSrc.includes('profile.current()'), '缓存未按 profile 分键');
    assert.ok(cmdSrc.includes('function invalidate()'), '缺少 invalidate');
    assert.ok(mainSrc.includes('hermesCommands.invalidate();'), 'profile:switch 没有作废命令目录');
  });

  t('IPC 三层对齐：main 注入 gateway，渲染层拿不到连接细节', () => {
    assert.ok(mainSrc.includes("handle('commands:catalog'"), 'main 未注册 commands:catalog');
    assert.ok(mainSrc.includes("handle('commands:exec'"), 'main 未注册 commands:exec');
    assert.ok(mainSrc.includes('hermesCommands.catalog(chat.gateway)'), '目录未从主进程的 gateway 取');
    assert.ok(preloadSrc.includes("invoke('commands:catalog'"), 'preload 未暴露目录');
    assert.ok(preloadSrc.includes("invoke('commands:exec'"), 'preload 未暴露执行');
    assert.ok(appSrc.includes('api.cliCommandExec('), '渲染层没有调用执行通道');
    assert.ok(!appSrc.includes("rpc('slash.exec'"), '渲染层不得直接发 RPC');
  });

  t('菜单合并本地动作与 CLI 命令，吃参数的命令只补全不误执行', () => {
    assert.ok(appSrc.includes('cliCatalog.commands'), '斜杠菜单没有合并 CLI 目录');
    assert.ok(appSrc.includes("c.aliasHit ? c.aliasHit : (c.source === 'cli' ? 'CLI' : '')"),
      'CLI 命令没有视觉区分（或别名没标出来）');
    assert.ok(appSrc.includes('function commandScore('), '缺少匹配打分（精确 > 前缀 > 包含）');
    assert.ok(appSrc.includes('const needsArg = row.source === \'cli\' && row.argMode && !argText && !typedFull;'),
      '吃参数的命令未走补全分支（或未区分「命令名已敲全」）');
    // 命令名敲全后再按 Enter 必须能真的执行：否则 62 条吃参数的命令永远停在「补个空格」
    assert.ok(appSrc.includes("const typedFull = qn === row.cmd.replace(/^\\//, '').toLowerCase()"),
      '没有识别「命令名已完整输入」，吃参数的命令会卡在补全');
    assert.ok(appSrc.includes("inp.value = row.cmd + ' ';"), '补全没有留下参数位');
    assert.ok(appSrc.includes('CMD_MENU_MAX'), '候选没有上限，空查询会铺满整屏');
    assert.ok(appSrc.includes('if (row.source === \'local\')'), '本地动作未与 CLI 命令分流');
  });

  t('别名能用：/compact → /compress（目录只列规范名，别名只在 canon 里）', () => {
    // CLI 侧的事实：command_discovery._catalog_registry 只 add /{cmd.name}，
    // 别名只写进 canon，所以桌面端必须自己把 alias 表用起来，否则 /compact 永远匹配不到。
    assert.ok(cmdSrc.includes('alias: Object.entries') || cmdSrc.includes('alias[k] = '),
      '主进程没有把 canon 归一化成别名字典');
    assert.ok(appSrc.includes('function cliAliasIndex('), '渲染层没有用上别名表');
    assert.ok(appSrc.includes("aliases.get(String(c.cmd || '').toLowerCase())"), '别名没有参与菜单匹配');
    assert.ok(appSrc.includes('function resolveSlashCommand('), '缺少「一整条命令」的解析（Enter 兜底要用）');
    assert.ok(appSrc.includes("(cliCatalog.alias || {})[name]"), '解析没走别名映射');
    // 别名敲全也算敲全，否则吃参数的别名命令会卡在补全
    assert.ok(appSrc.includes('!!row.aliasHit && qn === row.aliasHit.replace(/^\\//, \'\').toLowerCase()'),
      '别名敲全后仍被当成「没敲完」，会卡在补全一步');
    // 卡片上写用户敲的名字，送进 CLI 的仍是规范名
    assert.ok(appSrc.includes('runSlashCommand(row, argText, typedName)'), '执行时没把敲的名字带上');
    assert.ok(appSrc.includes('const shown = arg ?'), '命令卡没有区分「显示名」与「送进 CLI 的名字」');
  });

  t('菜单候选不许被「描述撞词」污染（/compac 不该带出 /density）', () => {
    // 现场：敲 /compac，desc 是「Toggle compact display mode」的 /density 以 3 分混进候选，
    // 用户看到一条毫不相干的命令，还以为匹配错了对象。
    assert.ok(appSrc.includes('const best = scored.length ? Math.min(...scored.map((x) => x.sc)) : -1;'),
      '没有计算最低分（判断是否存在名字层面的命中）');
    assert.ok(appSrc.includes('.filter((x) => x.sc < 3 || best >= 3)'),
      '描述匹配没有让位：只要有名字命中，desc 撞词的命令就必须出局');
    // TUI 专属命令（终端显示开关/鼠标跟踪）对桌面端毫无作用，主进程要拦在目录外
    assert.ok(cmdSrc.includes("const DESKTOP_HIDE = new Set(['/density', '/mouse'])"),
      '主进程没有过滤 TUI 专属命令');
    assert.ok(cmdSrc.includes("meta.desktop === 'hidden' || DESKTOP_HIDE.has(key)"),
      'DESKTOP_HIDE 没有参与目录过滤');
    // /compress 这类把整段 usage 塞进 desc 的命令，菜单里只留说明本身
    assert.ok(appSrc.includes(".replace(/\\s*\\(usage:[\\s\\S]*$/, '')"),
      'desc 里的 usage 尾巴没有截掉，菜单会被撑爆');
  });

  t('菜单行排版：名字不许被挤没，说明必须能缩，菜单不许横向滚动', () => {
    // 现场：/compress 的超长 desc 把菜单撑到比屏幕宽，命令名被 flex:1(basis 0) 挤成 0 宽，
    // 整行只剩一个徽标；横向滚动条来自 overflow-y:auto 把另一轴算成 auto。
    const menuCss = cssSrc;
    assert.ok(menuCss.includes('.wb-menu-name { flex: 1 0 auto;'),
      '名字会收缩：超长说明会把命令名挤成 0 宽（整行只剩徽标）');
    assert.ok(!/\.wb-menu-tag\s*\{[^}]*flex-shrink:\s*0/.test(menuCss),
      '说明 flex-shrink:0：超长 desc 会把整行撑爆');
    assert.ok(/\.wb-menu-tag\s*\{[^}]*text-overflow:\s*ellipsis/.test(menuCss),
      '说明没有省略号兜底');
    assert.ok(menuCss.includes('max-width: min(640px, calc(100vw - 16px))'),
      '菜单没有宽度上限，长 desc 会撑到比屏幕还宽');
    assert.ok(menuCss.includes('.wb-menu-list { display: flex; flex-direction: column; gap: 1px; padding: 0; overflow: hidden auto;'),
      '列表横向滚动条没有被显式关掉');
  });

  t('Enter 不能把斜杠命令当正文发给模型（Esc 关掉菜单 / 未知命令）', () => {
    // 这是「/compact 不能用」的现场：菜单没匹配 → Enter 把 /compact 当聊天正文发出去
    assert.ok(appSrc.includes('const hit = resolveSlashCommand(text);'), 'send() 没有命令解析兜底');
    assert.ok(appSrc.includes('return runSlashCommand(hit.row, hit.arg'), '兜底命中后没有执行命令');
    assert.ok(appSrc.includes('if (!rows.length && cliCatalog.ok) return false;'),
      '菜单没候选时 Enter 仍被拦死：既不发也不执行，用户看到的就是「按了没反应」');
    assert.ok(appSrc.includes("toast('命令目录还在加载，稍等一下再按 Enter'"), '目录没回来时静默吞掉 Enter');
    // 目录回来时菜单要就地重画，不然「加载中」占位会一直挂着
    assert.ok(appSrc.includes('if (typeof slashMenuOpen === \'function\' && slashMenuOpen()) slashSync();'),
      '命令目录到达后没有重画已打开的菜单');
    // /compress 要的是活 agent（session.resume 异步建），空输出要重试一次并给可照做的提示
    assert.ok(appSrc.includes('isCompress && res && res.ok'), '空输出没有针对 /compress 重试一次');
    assert.ok(appSrc.includes('还没把这个会话的 agent 建起来'), '空输出没有给出可读原因');
  });

  t('结果卡有独立渲染分支与双主题样式', () => {
    assert.ok(appSrc.includes("item.kind === 'command'"), 'renderItem 缺少 command 分支');
    assert.ok(appSrc.includes("kind: 'command'"), '执行时没有插入命令条目');
    for (const c of ['.msg-command {', '.cmd-card {', '.cmd-head {', '.cmd-line {', '.cmd-state {', '.cmd-out {',
      '.cmd-card.is-running', '.cmd-card.is-error', '.cmd-card.is-done']) {
      assert.ok(cssSrc.includes(c), '缺少命令卡样式 ' + c);
    }
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cmdCss), '命令卡样式出现硬编码色值，深色主题会失配');
    assert.ok(cssSrc.includes('.wb-menu-badge'), 'CLI 徽标缺少样式');
  });

  t('目录拿不到也不影响输入：菜单退回本地命令', () => {
    assert.ok(appSrc.includes("if (typeof api.cliCommandsCatalog !== 'function') return Promise.resolve(cliCatalog);"),
      '没有桥方法时未短路');
    assert.ok(appSrc.includes("cliCatalog.error = (res && res.error)"), '失败未记录原因');
    // 目录按需拉取：空闲启动不为了它唤醒 serve
    assert.ok(appSrc.includes('if (!cliCatalog.ok) loadCliCatalog();'), '斜杠菜单没有按需拉取目录');
    assert.ok(appSrc.includes("if (mode === 'ready' && s.linked && !cliCatalog.ok"), '已建连时没有补拉目录');
    assert.ok(!/\n  loadCliCatalog\(\);\n/.test(appSrc), '启动流程仍在预热目录（会为空闲启动唤醒 serve）');
  });

};
