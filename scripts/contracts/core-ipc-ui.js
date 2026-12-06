'use strict';
/** 1..3h: IPC / DOM / 基线 / UI 与只读诊断契约 */
module.exports = function runSuite(ctx) {
  const {
    fs, path, cp, vm, assert,
    ROOT, read, readTree, uniq, collect, stripComments, grabFn,
    MAIN_FILES, mainSrc, preloadSrc, KB_APP_FILES, kbAppSrc, appSrc, rkbApp,
    htmlSrc, htmlIds, CSS_FILES, cssSrc, kbCss, sessSrc, chatSrc, execSrc, orbSrc, readmeSrc,
    section, t,
  } = ctx;

  section('1. IPC 契约：main ↔ preload ↔ renderer');
  const handlers = uniq([
    ...collect(mainSrc, /\bhandle\('([^']+)'/g),
    ...collect(mainSrc, /ipcMain\.handle\('([^']+)'/g),
  ]);
  const invokes = uniq(collect(preloadSrc, /ipcRenderer\.invoke\('([^']+)'/g));
  const preloadKeys = uniq(collect(preloadSrc, /^\s{2}([A-Za-z_$][\w$]*)\s*:/gm));

  t(`主进程注册了 ${handlers.length} 个 handler，preload 调用 ${invokes.length} 个通道`, () => {
    assert.ok(handlers.length >= 35, 'handler 数量异常偏少，可能解析失败');
    assert.ok(invokes.length >= 35, 'invoke 数量异常偏少，可能解析失败');
  });
  t('preload 的每个 invoke 都有对应 handler', () => {
    const missing = invokes.filter((c) => !handlers.includes(c));
    assert.deepStrictEqual(missing, [], '缺少 handler：' + missing.join(', '));
  });
  t('没有从未被调用的孤儿 handler', () => {
    const orphan = handlers.filter((c) => !invokes.includes(c));
    assert.deepStrictEqual(orphan, [], '孤儿 handler：' + orphan.join(', '));
  });
  t('事件通道在 main 中存在发送方', () => {
    const events = uniq(collect(preloadSrc, /ipcRenderer\.on\('([^']+)'/g));
    assert.ok(events.length >= 6, '事件通道数量异常');
    const missing = events.filter((c) => !mainSrc.includes("'" + c + "'"));
    assert.deepStrictEqual(missing, [], 'main 未发送：' + missing.join(', '));
  });
  t('renderer 调用的 api 方法都在 preload 暴露面里', () => {
    const used = uniq([
      ...collect(appSrc, /\bapi\.([A-Za-z_$][\w$]*)\s*\(/g),
      ...collect(appSrc, /\bhermesAPI\.([A-Za-z_$][\w$]*)\s*\(/g),
      ...collect(appSrc, /\bmkApi\(\)\.([A-Za-z_$][\w$]*)\s*\(/g),
    ]);
    assert.ok(used.length >= 25, 'api 调用数量异常偏少，可能解析失败：' + used.length);
    const missing = used.filter((k) => !preloadKeys.includes(k));
    assert.deepStrictEqual(missing, [], 'preload 未暴露：' + missing.join(', '));
  });

  section('2. DOM 契约：HTML id ↔ app.js 引用');
  const jsIds = uniq([
    ...collect(appSrc, /\$\('#([A-Za-z0-9_-]+)'\)/g),
    ...collect(appSrc, /getElementById\('([A-Za-z0-9_-]+)'\)/g),
  ]);
  // 不算死绑定：前三处本来就有 null 保护；其余是抽屉渲染时才生成的节点
  // （renderKanbanDetail 拼进 #kb-drawer-body，静态 index.html 里查不到）
  const NULL_GUARDED = new Set(['activity', 'activity-text', 'chat-title', 'kbd-assignee',
    'kbd-reassign-note', 'kbd-actions-decompose', 'kbd-actions-specify', 'kbd-actions-estimate',
    'kbd-comment-box', 'kbd-comment-input', 'kbd-edit-form', 'kbd-edit-title',
    'kbd-edit-priority', 'kbd-edit-body', 'kbd-log-meta', 'kbd-log-body']);
  t(`HTML 有 ${htmlIds.length} 个 id，app.js 引用 ${jsIds.length} 个`, () => {
    assert.ok(htmlIds.length >= 100 && jsIds.length >= 80, 'id/引用数量异常，可能解析失败');
  });
  t('app.js 没有引用不存在的 id', () => {
    const dead = jsIds.filter((id) => !htmlIds.includes(id) && !NULL_GUARDED.has(id));
    assert.deepStrictEqual(dead, [], '死绑定：' + dead.join(', '));
  });

  section('3. 语法与样式基线');
  const jsFiles = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) walk(rel);
      else if (e.name.endsWith('.js')) jsFiles.push(rel);
    }
  };
  ['main', 'preload', 'renderer', 'scripts'].forEach(walk);
  t(`${jsFiles.length} 个 JS 文件全部通过 node --check`, () => {
    const bad = [];
    for (const f of jsFiles) {
      try { cp.execFileSync(process.execPath, ['--check', path.join(ROOT, f)], { stdio: 'pipe' }); }
      catch (e) { bad.push(f); }
    }
    assert.deepStrictEqual(bad, [], '语法错误：' + bad.join(', '));
  });
  t('CSS 花括号平衡', () => {
    assert.strictEqual((cssSrc.match(/\{/g) || []).length, (cssSrc.match(/\}/g) || []).length);
    for (const f of readTree('renderer/styles', '.css')) {
      assert.ok(CSS_FILES.includes(f), 'CSS_FILES 漏收样式文件：' + f);
      assert.ok(htmlSrc.includes(`href="${f.replace(/^renderer\//, '')}"`), 'index.html 未挂载样式：' + f);
    }
  });
  t('亮/深两主题都定义了 --on-blue 与四级文字色', () => {
    assert.strictEqual((cssSrc.match(/--on-blue:/g) || []).length, 2, '--on-blue 应在 :root 与 [data-theme="dark"] 各定义一次');
    for (const token of ['--text:', '--text-2:', '--text-3:', '--caption:']) {
      assert.ok(cssSrc.includes(token), '缺少 ' + token);
    }
  });
  t('CSP 关键指令未被放宽', () => {
    const csp = (htmlSrc.match(/Content-Security-Policy[^>]*content="([^"]+)"/) || [])[1] || '';
    assert.ok(csp, '找不到 CSP meta');
    for (const d of ["default-src 'self'", "base-uri 'none'", "object-src 'none'", "form-action 'none'", 'frame-src', "connect-src 'none'"]) {
      assert.ok(csp.includes(d), 'CSP 缺少 ' + d);
    }
    assert.ok(!/'unsafe-eval'/.test(csp), 'CSP 不应允许 unsafe-eval');
    // 未显式写 script-src 时脚本策略回落到 default-src，它不能带 unsafe-inline
    // （style-src 里的 'unsafe-inline' 是内联样式所需，不在此约束内）。
    const scriptPolicy = (csp.match(/script-src[^;]*/) || csp.match(/default-src[^;]*/) || [''])[0];
    assert.ok(!/'unsafe-inline'/.test(scriptPolicy), '脚本策略允许 unsafe-inline');
  });

  section('3b. 用量 UI：无数据时必须复位（防跨会话串数据）');
  t('输入框上沿细条已移除，上下文占用只在状态条呈现', () => {
    // 2px 高 + 左右内缩 12px + 只填 18%，实际观感是「边框断口」而非进度条，已被用户否掉
    assert.ok(!htmlIds.includes('ctx-meter'), 'HTML 仍残留 #ctx-meter');
    assert.ok(!htmlIds.includes('ctx-meter-fill'), 'HTML 仍残留 #ctx-meter-fill');
    assert.ok(!/syncContextMeter/.test(appSrc), 'JS 仍引用已删除的 syncContextMeter');
    assert.ok(!/#ctx-meter|data-ctx=/.test(cssSrc), 'CSS 仍残留细条规则');
    // 能力不能丢：状态条里必须仍能读到上下文占用
    assert.ok(htmlIds.includes('st-ctx'), '状态条缺少 #st-ctx');
    assert.ok(!htmlIds.includes('ctxbar'), '状态条仍残留上下文进度轨（2026-11-11 已按 dsh 样式移除）');
  });
  t('updateStatus 有复位分支，且用圆环写回上下文占比', () => {
    assert.ok(/function resetUsageUI\s*\(/.test(appSrc), 'resetUsageUI 未定义');
    const body = appSrc.slice(appSrc.indexOf('function updateStatus()'), appSrc.indexOf('function renderAttach()'));
    assert.ok(body.includes('resetUsageUI()'), 'updateStatus 缺少无用量时的复位分支');
    assert.ok(body.includes("$('#st-ctx-pct')"), 'updateStatus 未把百分比写进圆环右侧文字');
    assert.ok(body.includes('strokeDashoffset'), 'updateStatus 未更新圆环弧长（圆环永远是空环）');
  });
  t('上下文圆环：JS 周长与 CSS dasharray 同值，12 点起顺时针', () => {
    const m = appSrc.match(/const CTX_RING_C = ([\d.]+)/);
    assert.ok(m, '缺少 CTX_RING_C 周长常量');
    const c = Number(m[1]);
    assert.ok(Math.abs(c - 2 * Math.PI * 8) < 0.1, '周长与 r=8 不符：' + c);
    const css = cssSrc.slice(cssSrc.indexOf('.ctx-ring-arc'));
    assert.ok(/stroke-dasharray:\s*50\.27/.test(css), 'CSS dasharray 与 JS 常量不一致（环会露缝或多一截）');
    assert.ok(/rotate\(-90deg\)/.test(css), '圆环未从 12 点起画');
    assert.ok(/stroke-linecap:\s*round/.test(css), '圆环端点未做圆角');
    assert.ok(/#st-ctx\[hidden\]\s*\{\s*display:\s*none/.test(cssSrc), 'display:inline-flex 会盖掉 [hidden]，缺显式 display:none');
  });
  t('上下文只留细环：无进度轨，无用量整组收起', () => {
    const body = appSrc.slice(appSrc.indexOf('function resetUsageUI'), appSrc.indexOf('function updateStatus'));
    assert.ok(body.includes('ctxEl.hidden = true'), 'resetUsageUI 未收起圆环');
    assert.ok(body.includes("$('#st-ctx-pct')"), 'resetUsageUI 未清空百分比文字');
    assert.ok(!/ctxbar/.test(appSrc), 'app.js 仍残留进度轨引用（会变成死绑定）');
    assert.ok(!/ctxbar/.test(cssSrc), 'CSS 仍残留进度轨规则');
  });
  t('超宽代码块的可横滚提示已完整接线', () => {
    assert.ok(appSrc.includes('md-code-hint'), 'mdCodeBlock 缺少提示节点');
    assert.ok(/function syncCodeScrollHints\s*\(/.test(appSrc), 'syncCodeScrollHints 未定义');
    const body = appSrc.slice(appSrc.indexOf('function renderChat()'), appSrc.indexOf('function msgActionBar('));
    assert.ok(body.includes('syncCodeScrollHints()'), 'renderChat 未调用超宽检测');
    assert.ok(cssSrc.includes('.md-code.scroll-x .md-code-hint'), 'CSS 缺少 scroll-x 显示规则');
  });

  section('3c. 市场：安全默认、来源一致性与审阅组件');
  const marketSrc = read('main/services/hermes-market.js');
  t('来源下拉与服务白名单逐项一致', () => {
    const m = marketSrc.match(/const SOURCES = new Set\(\[([^\]]+)\]\)/s);
    assert.ok(m, '找不到 SOURCES 定义');
    const sources = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort();
    const from = htmlSrc.indexOf('id="mk-source"');
    // 自绘下拉 <hm-select> 仍用 <option> 作静态数据源，逐项一致性照旧核对
    const select = htmlSrc.slice(from, htmlSrc.indexOf('</hm-select>', from));
    const opts = [...select.matchAll(/<option value="([^"]+)"/g)].map((x) => x[1]).sort();
    assert.deepStrictEqual(opts, sources, '下拉缺少或多了来源，搜索会静默失败');
  });
  t('安装默认不自动启用、不自动下载依赖', () => {
    assert.ok(marketSrc.includes("opts.deps === true ? '--yes-deps' : '--no-deps'"), '安全默认被改回 --yes-deps');
    assert.ok(appSrc.includes('deps: !!(deps && deps.checked)'), '界面未把勾选状态传给服务');
    const confirm = appSrc.slice(appSrc.indexOf('const confirmNote = isPlugin'), appSrc.indexOf('const armed = mk.armed'));
    assert.ok(!/<input[^>]*class="mk-deps"[^>]*checked/.test(confirm), '依赖复选框不得默认勾选');
    assert.ok(confirm.includes('--no-enable --no-deps'), '确认卡未说明默认权限');
  });
  t('技能安装确认卡不误用插件的权限文案', () => {
    // 实跑发现：skills install 只接受 --yes，装完默认启用；旧确认卡却显示
    // 「默认保持停用 / --no-enable --no-deps」，会让用户误判技能未生效。
    assert.ok(appSrc.includes('const isPlugin = mk.kind === \'plugins\';'), '确认卡缺少按类别分支');
    assert.ok(appSrc.includes('技能安装没有停用 / 依赖开关'), '技能确认卡缺少真实权限说明');
    assert.ok(appSrc.includes('hermes skills install ${esc(it.id)} --yes'), '技能确认卡未展示实际命令');
    assert.ok(appSrc.includes('const confirmNote = isPlugin'), '风险提示未按类别区分');
    assert.ok(cssSrc.includes('.mk-perm code { font: 400 10.5px/1.4 var(--mono); color: var(--green-text); min-width: 0; overflow-wrap: anywhere; }'),
      '长命令需要可换行，否则确认卡会横向溢出');
  });
  t('只读更新检查通道两端齐备且技能页不暴露不可靠解析', () => {
    assert.ok(mainSrc.includes("handle('market:check-updates'"), '主进程缺少 market:check-updates');
    assert.ok(preloadSrc.includes("invoke('market:check-updates'"), 'preload 缺少对应 invoke');
    assert.ok(appSrc.includes('marketCheckUpdates(\'plugins\')'), '未从插件页发起检查');
    assert.ok(appSrc.includes("$('#mk-check-updates').hidden = kind !== 'plugins'"), '技能页应隐藏无结构化输出的更新检查');
  });
  t('安装前审阅组件已接线且文案不含私有源假设', () => {
    for (const c of ['mk-cap', 'mk-cap-row', 'mk-review', 'mk-perm', 'mk-adv', 'mk-upd']) {
      assert.ok(cssSrc.includes('.' + c), 'CSS 缺少 .' + c);
    }
    assert.ok(appSrc.includes('function mkCapHTML('), '能力声明渲染函数缺失');
    assert.ok(appSrc.includes('安装前内容预览 · 只读'), '只读预览缺少明确标题');
    assert.ok(!appSrc.includes('私有源 token'), '用户已确认没有私有源，文案应移除该假设');
  });
  t('详情与确认卡互斥展开，避免确认按钮被推到折叠线以下', () => {
    const clickBody = appSrc.slice(appSrc.indexOf("$('#mk-results').addEventListener('click'"), appSrc.indexOf("$('#mk-refresh').onclick"));
    assert.ok(/act === 'install'[\s\S]{0,160}mk\.expanded\.delete\((?:key|idx)\)/.test(clickBody), '点安装时应收起详情');
    assert.ok(/act === 'detail'[\s\S]{0,120}mk\.confirm = null/.test(clickBody), '点详情时应收起确认卡');
  });
  t('市场卡片图标底色满足浅色 WCAG AA', () => {
    assert.ok(cssSrc.includes('.mk-ico { background: var(--fill-2); }'),
      '陶土图标压在 --fill-3 上仅 4.30:1，需 --fill-2 才达 4.5:1');
  });

  section('3d. 失败轮次：占位英文必须还原为可读错误');
  t('历史投影带出 display_kind / display_metadata，且旧库缺列时安全降级', () => {
    assert.ok(sessSrc.includes('PRAGMA table_info(messages)'), '缺少 messages 列探测');
    assert.ok(sessSrc.includes('NULL AS ${name}'), '缺列时应投影为 NULL 而不是让 SQL 报错');
    for (const c of ['display_kind', 'display_metadata', 'finish_reason']) {
      assert.ok(sessSrc.includes("'" + c + "'"), 'loadHistory 未投影 ' + c);
    }
    assert.ok(sessSrc.includes('displayKind:') && sessSrc.includes('displayMetadata:'), '返回对象缺少诊断字段');
  });
  t('历史里的 failed_turn 先于普通助手消息匹配，不再显示占位英文', () => {
    const sessJs = read('renderer/sidebar/sessions.js');
    const s = sessJs.indexOf('async function openSession(');
    const body = sessJs.slice(s);
    assert.ok(body.includes("m.displayKind === 'failed_turn'"), 'openSession 未识别失败轮次');
    assert.ok(body.indexOf("m.displayKind === 'failed_turn'") < body.indexOf("m.role === 'assistant'"),
      'failed_turn 的 role 是 assistant，必须先于普通助手分支匹配');
    assert.ok(body.includes('parseFailure(m.displayMetadata, m.content)'), '未解析 error_surface');
  });
  t('失败卡展示真实原因并给出切换模型 / 重试 / 原始错误入口', () => {
    for (const fn of ['parseFailure', 'failureHint', 'failureHTML', 'retryFailedTurn']) {
      assert.ok(appSrc.includes('function ' + fn + '('), '缺少 ' + fn);
    }
    assert.ok(appSrc.includes('本轮未获得模型回复'), '缺少中文标题');
    assert.ok(appSrc.includes('不可重试'), '未说明 retryable=false 的后果');
    for (const a of ['model', 'retry', 'detail']) {
      assert.ok(appSrc.includes('data-err-act="' + a + '"'), '缺少按钮 ' + a);
      assert.ok(appSrc.includes("kind === '" + a + "'"), '事件委托未处理 ' + a);
    }
    assert.ok(appSrc.includes("kind === 'model') openModelPicker()"), '切换模型未接模型选择器');
    assert.ok(appSrc.includes('bad === state.config.model'), '重试前应拦住仍不可用的旧模型');
    assert.ok(appSrc.includes('sameModel'), '应用当前模型与失效模型相同时应明确警示「新建会话也会失败」');
    assert.ok(appSrc.includes('failureHint(f, sameModel)'), '同模型时不得再建议「新建一个会话」，避免自相矛盾');
    assert.ok(cssSrc.includes('.err-hint.err-same'), '缺少同模型警示样式');
  });
  t('实时错误与 WS 错误也走结构化卡，而不是只剩一行英文', () => {
    assert.ok(appSrc.includes('parseFailure({') && appSrc.includes('error_surface: evt.error_surface'), 'result 错误未结构化');
    assert.ok(appSrc.includes('failure: parseFailure(\'\', message)'), 'onError 未结构化');
    assert.ok(appSrc.includes('failure: f'), 'renderItem 未区分结构化错误卡');
  });
  t('失败卡样式沿用双主题 token，长文本可换行', () => {
    for (const c of ['err-card', 'err-head', 'err-msg', 'err-chip', 'err-hint', 'err-actions', 'err-btn', 'err-raw']) {
      assert.ok(cssSrc.includes('.' + c), 'CSS 缺少 .' + c);
    }
    assert.ok(cssSrc.includes('.err-btn:focus-visible'), '按钮缺少键盘焦点样式');
    assert.ok(cssSrc.includes('.err-chip code') && cssSrc.includes('overflow-wrap: anywhere'), '长模型名可能撑破卡片');
    assert.ok(!/#[0-9a-f]{6}/i.test(cssSrc.slice(cssSrc.indexOf('.err-card'))), '失败卡不应引入硬编码颜色');
  });

  section('3e. 窄主区降级与模态焦点隔离（生产级可访问性）');
  const compactStart = cssSrc.indexOf('11. 窄主区降级层');
  const compactEnd = cssSrc.indexOf('/* ══', compactStart + 1);
  const compactCss = compactEnd > compactStart ? cssSrc.slice(compactStart, compactEnd) : cssSrc.slice(compactStart);
  t('主区宽度状态机齐备，且只依据 #main 实际宽度', () => {
    assert.ok(appSrc.includes('ResizeObserver'), '缺少 ResizeObserver 宽度监听');
    assert.ok(appSrc.includes("classList.toggle('compact'"), '缺少 compact 切换');
    assert.ok(/COMPACT_MAX\s*=\s*600/.test(appSrc), '紧凑阈值被改动');
    assert.ok(appSrc.includes('.observe(main)'), '未观察 #main');
    assert.ok(appSrc.includes("attributeFilter: ['style']"), '缺少侧栏宽度变化兜底（隐藏窗口下 ResizeObserver 不派发）');
    assert.ok(appSrc.includes("addEventListener('resize', syncCompactLayout)"), '缺少窗口缩放兜底');
    assert.ok(compactCss.length > 200, '缺少窄主区降级样式块');
  });
  t('关键控件在窄主区不被裁切：发送按钮 / 页签 / 工具栏 / 状态条', () => {
    for (const sel of ['.compact #composer-row', '.compact #composer-row .send-btn',
                       '.compact #view-tabs', '.compact .vt',
                       '.compact .pp-toolbar', '.compact .pp-search-wrap',
                       '.compact #status-strip']) {
      assert.ok(compactCss.includes(sel), '降级层缺少 ' + sel);
    }
    assert.ok(compactCss.includes('flex-wrap: wrap'), '输入行 / 工具栏未允许换行');
    assert.ok(compactCss.includes('flex-shrink: 0'), 'chip 与发送按钮未禁止挤压');
  });
  t('卡片网格使用可收缩最小列宽，窄容器自动退单列', () => {
    assert.ok(cssSrc.includes('minmax(min(300px, 100%), 1fr)'), 'cat-grid 固定 300px 最小列宽会撑破窄主区');
    assert.ok(cssSrc.includes('minmax(min(330px, 100%), 1fr)'), 'mk-results 固定 330px 最小列宽会撑破窄主区');
    assert.ok(!cssSrc.includes('minmax(300px, 1fr)') && !cssSrc.includes('minmax(330px, 1fr)'), '仍残留裸固定列宽');
  });
  t('降级层不触碰用户定版几何', () => {
    assert.ok(!/#sidebar|\.sb-brand|translateX|--sb-w/.test(compactCss), '降级层改动了侧栏 / 品牌行几何');
    assert.ok(!compactCss.includes('#chat {'), '降级层改动了聊天列对齐基准');
  });
  t('三个模态都有 dialog 语义与可访问名称', () => {
    for (const box of ['palette-box', 'settings-box', 'help-box']) {
      const at = htmlSrc.indexOf('class="' + box + '"');
      assert.ok(at > 0, '找不到 ' + box);
      const seg = htmlSrc.slice(at - 40, at + 220);
      assert.ok(seg.includes('role="dialog"') && seg.includes('aria-modal="true"'), box + ' 缺少 dialog 语义');
    }
    assert.ok(htmlSrc.includes('id="set-title"') && htmlSrc.includes('aria-labelledby="set-title"'), '设置弹层缺少标题关联');
    assert.ok(htmlSrc.includes('aria-labelledby="help-title"'), '帮助弹层缺少标题关联');
  });
  t('模态打开时整块背景 inert，关闭后焦点归还触发者', () => {
    assert.ok(/frame\.inert\s*=\s*modalOpen/.test(appSrc), '未把 #frame 设为 inert，Tab 会跑到遮罩下');
    assert.ok(/head\.inert\s*=\s*pageOpen \|\| modalOpen/.test(appSrc), '整页状态判定被改坏');
    assert.ok(appSrc.includes('modalOpener') && appSrc.includes('focus({ preventScroll: true })'), '缺少关闭后焦点归还');
    assert.ok(appSrc.includes("const fallback = $('#input')"), '触发者不可用时缺少输入框兜底（帮助层关闭会卡焦点）');
  });

  section('3f. 模型配置漂移：CLI 默认必须可选，且不得擅自改写用户配置');
  const cfgSvcSrc = read('main/services/hermes-config.js');
  t('只读模型状态通道三端齐备（handler ↔ preload ↔ renderer）', () => {
    assert.ok(mainSrc.includes("handle('hermes-config:model-state'"), '主进程缺少只读 handler');
    assert.ok(preloadSrc.includes("invoke('hermes-config:model-state')"), 'preload 缺少通道');
    assert.ok(preloadSrc.includes('configModelState:'), 'preload 未暴露方法');
    assert.ok(appSrc.includes('api.configModelState()'), '渲染层未调用');
    assert.ok(cfgSvcSrc.includes('function modelState(') && cfgSvcSrc.includes('function parseModelBlock('),
      '缺少行级解析器 / 只读快照');
    assert.ok(!/modelState[\s\S]{0,600}writeFile|renameSync/.test(cfgSvcSrc), '模型状态通道不得写文件');
  });
  t('parseModelBlock 限定在 model 块内，不误读 providers 段的 model/default', () => {
    assert.ok(/inBlock\s*&&\s*\/\^\\S\//.test(cfgSvcSrc), '缺少顶层块边界判定');
    assert.ok(/function scalar\(/.test(cfgSvcSrc), '缺少引号 / 注释处理');
    assert.ok(mainSrc.includes('hermesConfig') || mainSrc.includes('parseModelBlock'),
      'env 的 CLI 默认模型应复用同一解析器');
  });
  t('模型选择器把 CLI 默认列为首项，且不与 models.json 重复', () => {
    const rows = appSrc.slice(appSrc.indexOf('function modelRows('), appSrc.indexOf('async function openModelPicker('));
    const picker = appSrc.slice(appSrc.indexOf('async function openModelPicker('), appSrc.indexOf('function setModel('));
    assert.ok(picker.includes('readCliModelState(true)'), '打开选择器应重读 CLI 默认（外部改过 config.yaml 不能靠缓存）');
    assert.ok(rows.includes('function modelRows(') && picker.includes('modelRows('),
      '选择器必须复用共享候选列表，避免与设置页下拉规则漂移');
    assert.ok(rows.includes("tag: 'CLI 默认'"), '缺少 CLI 默认项');
    assert.ok(rows.indexOf('cliDefault') < rows.indexOf('fromState'), 'CLI 默认必须在回退列表之前');
    assert.ok(rows.includes('seen.has('), '未去重：CLI 默认与 models.json 同名会出两行');
    assert.ok(rows.includes("tag: '当前配置'"), '配置里存着清单外的模型时必须仍可见、可改');
  });
  t('漂移提示是非阻断浮层，唯一写配置的入口是用户点击「跟随」', () => {
    assert.ok(htmlSrc.includes('id="model-drift"') && htmlSrc.includes('role="status"'), '缺少提示条 DOM / 语义');
    assert.ok(htmlSrc.includes('id="btn-md-follow"') && htmlSrc.includes('id="btn-md-later"'), '缺少跟随 / 忽略按钮');
    const follow = appSrc.slice(appSrc.indexOf("$('#btn-md-follow').onclick"), appSrc.indexOf("$('#btn-md-later').onclick"));
    assert.ok(follow.includes('setModel(v)'), '跟随按钮未切模型');
    const drift = appSrc.slice(appSrc.indexOf('let cliModelState'), appSrc.indexOf('function modelRows('));
    assert.ok(!drift.includes('api.setConfig('), '启动检测不得自动写 userData/config.json');
    assert.ok(!drift.includes('saveConfig(') && !drift.includes('writeFile'), '启动检测不得写 CLI 配置');
    assert.ok(appSrc.includes('syncModelDrift(true)'), 'init 未做启动检测');
    assert.ok(cssSrc.includes('#composer-wrap { position: relative; }') && cssSrc.includes('.model-drift[hidden]'),
      '提示条必须 absolute 零布局占用且可隐藏');
    assert.ok(!/#[0-9a-f]{6}/i.test(cssSrc.slice(cssSrc.indexOf('10b. 模型配置漂移'), cssSrc.indexOf('11. 窄主区降级层'))),
      '提示条不应引入硬编码颜色');
  });

  section('3g. 设置页补全：快捷键自定义 + 记忆只读诊断');
  const diagSrc = read('main/services/hermes-diagnostics.js');
  t('诊断通道三端齐备，且白名单在服务层而非渲染层', () => {
    assert.ok(mainSrc.includes("handle('diagnostics:run'"), '缺少诊断 handler');
    assert.ok(mainSrc.includes("handle('diagnostics:memory-files'"), '缺少记忆文件 handler');
    assert.ok(preloadSrc.includes("invoke('diagnostics:run'") && preloadSrc.includes('diagnosticsRun:'), 'preload 未暴露');
    assert.ok(preloadSrc.includes('diagnosticsMemoryFiles:'), 'preload 未暴露记忆文件');
    assert.ok(appSrc.includes('api.diagnosticsRun(') && appSrc.includes('api.diagnosticsMemoryFiles('), '渲染层未调用');
    assert.ok(diagSrc.includes('const COMMANDS = Object.freeze('), '命令白名单应冻结在服务层');
    assert.ok(!/diagnostics:run[\s\S]{0,200}argv/.test(mainSrc), '渲染层不得传 argv');
  });
  t('记忆分区只做只读诊断，不暴露启停 / 重置等写操作', () => {
    const body = appSrc.slice(appSrc.indexOf('async function renderMemoryPanel('), appSrc.indexOf('function setupSettings('));
    assert.ok(body.includes("diagnosticsRun('memory:status')"), '缺少只读状态查询');
    assert.ok(body.includes('diagnosticsMemoryFiles()'), '缺少文件元信息');
    assert.ok(body.includes("configOpenFile(key)"), '缺少打开内置记忆文件入口');
    assert.ok(!body.includes("diagnosticsRun('memory:off')") && !body.includes("diagnosticsRun('memory:reset')"),
      '不得把写操作接进 UI');
    assert.ok(body.includes('不读取记忆正文'), '缺少只读声明');
    assert.ok(mainSrc.includes("hasOwnProperty.call(paths, key)"), '打开配置文件未做 key 白名单');
  });
  t('快捷键映射可配置且经白名单清洗，冲突与保留键被拒绝', () => {
    for (const fn of ['validCombo', 'cleanShortcuts', 'shortcutsRead', 'shortcutsSave', 'comboFromEvent', 'comboLabel']) {
      assert.ok(appSrc.includes('function ' + fn + '('), '缺少 ' + fn);
    }
    assert.ok(appSrc.includes('const SHORTCUT_DEFS'), '缺少动作定义表');
    assert.ok(/COMBO_RE\s*=/.test(appSrc), '缺少组合键格式白名单');
    assert.ok(appSrc.includes('SHORTCUT_STORE_KEY'), '缺少独立存储键');
    assert.ok(appSrc.includes('used.has(v.toLowerCase())'), '存储读取时未做冲突去重');
    assert.ok(appSrc.includes('FIXED_COMBOS'), '缺少系统保留键');
    assert.ok(appSrc.includes('shortcutCapture'), '缺少录制态');
    assert.ok(appSrc.includes('const clash = SHORTCUT_DEFS.find('), '录制时未做冲突检测');
    assert.ok(appSrc.includes('SHORTCUT_ACTIONS[hit.id]'), '全局按键未走映射分派');
  });
  t('设置页新增两个分区，帮助页读当前映射且不残留旧键位', () => {
    assert.ok(appSrc.includes("id: 'shortcuts', label: '快捷键'") && appSrc.includes("id: 'memory', label: '记忆'"),
      '设置页缺少新分区');
    assert.ok(appSrc.includes("cat.custom === 'shortcuts'") && appSrc.includes("cat.custom === 'memory'"),
      '新分区未接进 renderSettingsPanel');
    assert.ok(appSrc.includes('function helpGroups()') && appSrc.includes('comboLabel(m[id])'),
      '帮助页未动态读映射');
    assert.ok(appSrc.includes('renderHelp(true)'), '改键后未强制重绘帮助页');
    assert.ok(htmlSrc.includes('id="help-foot-palette"'), '帮助页脚键位未动态化');
    assert.ok(appSrc.includes("focusSearch: ()"), '帮助页宣称的 ⌘F 搜索会话仍未实现');
  });
  t('快捷键与记忆面板样式沿用双主题 token，无硬编码色', () => {
    const seg = cssSrc.slice(cssSrc.indexOf('10a. 设置页'), cssSrc.indexOf('10b. 模型配置漂移'));
    assert.ok(seg.includes('.sk-key') && seg.includes('.mem-status') && seg.includes('.mem-refresh'), '缺少新面板样式');
    assert.ok(!/#[0-9a-f]{6}/i.test(seg), '新面板引入硬编码颜色');
    assert.ok(seg.includes(':focus-visible'), '新控件缺少键盘焦点样式');
  });

  section('3h. 健康检查面板：只读、超时兜底、不误报退出码');
  t('面板五项与服务层白名单逐项一致，且只经只读通道', () => {
    const body = appSrc.slice(appSrc.indexOf('const HEALTH_CHECKS'), appSrc.indexOf('function setupSettings('));
    for (const k of ['status', 'config:check', 'fallback:list', 'memory:status', 'doctor']) {
      assert.ok(body.includes("key: '" + k + "'"), '面板缺少 ' + k);
      assert.ok(diagSrc.includes("'" + k + "':"), '服务层白名单缺少 ' + k);
    }
    assert.ok(body.includes('api.diagnosticsRun(check.key)'), '未走只读诊断通道');
    assert.ok(!body.includes("diagnosticsRun('doctor', {") && !body.includes('argv'), '渲染层不得拼 argv');
    assert.ok(body.includes('runQuick') && body.includes('!x.slow'), '深度体检不应进快速检查');
  });
  t('doctor 退出码 1 不当作失败，且明确不自动修复 / 不真实探测', () => {
    assert.ok(appSrc.includes('hasOutput') && appSrc.includes('可能含建议'), '未区分「有建议」与真失败');
    assert.ok(appSrc.includes('const failed = !!(r && !r.hasOutput)'), '状态判定被改坏');
    assert.ok(appSrc.includes('不会修复、改写配置或安装依赖'), '缺少只读声明');
    assert.ok(!appSrc.includes('--live') || appSrc.includes('不带 --fix / --live'), '未声明禁用真实探测');
    assert.ok(diagSrc.includes("doctor: 60000"), 'doctor 实测约 41s，超时余量不足会假失败');
    assert.ok(diagSrc.includes("'--fix'") === false, '服务层不得带 --fix');
  });
  t('慢命令有真实 SIGKILL 兜底，不会因 child.killed 死锁永久占住串行队列', () => {
    assert.ok(diagSrc.includes('runSpawn('), '诊断命令未走统一子进程执行器 hermes-exec');
    assert.ok(diagSrc.includes('timedOut: true'), '超时未返回明确状态');
    assert.ok(execSrc.includes('child.exitCode === null && child.signalCode === null'), '缺少真实存活判定（!child.killed 会被 SIGTERM 骗过）');
    assert.ok(execSrc.includes("SIGKILL") && execSrc.includes("stdio = ['ignore', 'pipe', 'pipe']"), '缺少 SIGKILL 或默认忽略 stdin');
    assert.ok(execSrc.includes('let settled = false') && execSrc.includes('let done = false'), '完成态未去重，可能重复 resolve');
  });
  t('健康检查卡片样式可收缩，双主题 token 无硬编码色', () => {
    const seg = cssSrc.slice(cssSrc.indexOf('.hc-actions'), cssSrc.indexOf('#set-panel .pf-note'));
    assert.ok(seg.includes('minmax(min(320px, 100%), 1fr)'), '卡片固定最小列宽会撑破窄主区');
    assert.ok(seg.includes('.hc-out[hidden]') && seg.includes('max-height'), '长输出未限制高度');
    assert.ok(!/#[0-9a-f]{6}/i.test(seg), '健康检查样式引入硬编码颜色');
  });

  section('3i. 群聊（Hosted Rooms）：闭合白名单、三端通道、整页互斥');
  const groupsSvcSrc = read('main/services/hermes-groups.js');
  t('群聊 15 个 IPC 通道三端齐备，且 RPC 与模型 HTTP 白名单冻结在服务层', () => {
    const ops = [
      ['groups:capabilities', 'groupsCapabilities'],
      ['groups:list', 'groupsList'],
      ['groups:create', 'groupsCreate'],
      ['groups:state', 'groupsState'],
      ['groups:log', 'groupsLog'],
      ['groups:send', 'groupsSend'],
      ['groups:rename', 'groupsRename'],
      ['groups:context', 'groupsContext'],
      ['groups:disband', 'groupsDisband'],
      ['groups:stop', 'groupsStop'],
      ['groups:continue', 'groupsContinue'],
      ['groups:retry', 'groupsRetry'],
      ['groups:approve', 'groupsApprove'],
      ['groups:profile-models', 'groupsProfileModels'],
      ['groups:set-member-model', 'groupsSetMemberModel'],
    ];
    for (const [ch, key] of ops) {
      assert.ok(mainSrc.includes(`handle('${ch}'`), `缺少主进程 handler: ${ch}`);
      assert.ok(preloadSrc.includes(`invoke('${ch}'`) && preloadSrc.includes(`${key}:`), `preload 未暴露: ${key}`);
      assert.ok(appSrc.includes(`api.${key}`), `渲染层未调用: api.${key}`);
    }
    assert.ok(groupsSvcSrc.includes('const GROUPS_RPC = Object.freeze('), 'RPC 白名单应冻结在服务层');
    assert.ok(groupsSvcSrc.includes('const MODEL_HTTP_PATHS = Object.freeze('), '模型 HTTP 路径白名单应冻结在服务层');
    assert.ok(groupsSvcSrc.includes('MIN_MEMBERS = 2') && groupsSvcSrc.includes('MAX_MEMBERS = 6'), '缺少 2-6 成员边界校验');
  });
  t('群聊侧栏入口、整页 DOM 与子页互斥收口齐备', () => {
    for (const id of ['btn-groups', 'btn-groups-ir', 'groups-page', 'grp-room-list', 'grp-stream', 'grp-input', 'grp-send-btn', 'grp-drawer', 'grp-create-modal', 'grp-models-btn', 'grp-model-modal', 'grp-model-save']) {
      assert.ok(htmlIds.includes(id), `index.html 缺少群聊 DOM 节点 #${id}`);
    }
    assert.ok(appSrc.includes('closeGroupsPage()'), '子页关闭链未调用 closeGroupsPage()');
    assert.ok(appSrc.includes("page.id === 'groups-page'"), 'toggleSubpage 未避让群聊专有生命周期');
  });

};
