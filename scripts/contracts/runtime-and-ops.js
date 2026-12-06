'use strict';
/** 3i..3q, 3s..3u: 运行时 / 会话 / 运维面板 / 缓存与思考轨契约 */
module.exports = function runSuite(ctx) {
  const {
    fs, path, cp, vm, assert,
    ROOT, read, readTree, uniq, collect, stripComments, grabFn,
    MAIN_FILES, mainSrc, preloadSrc, KB_APP_FILES, kbAppSrc, appSrc, rkbApp,
    htmlSrc, htmlIds, CSS_FILES, cssSrc, kbCss, sessSrc, chatSrc, execSrc, orbSrc, readmeSrc,
    section, t,
  } = ctx;

  section('3i. 运行时健壮性：后端换代 / WS 生命周期 / 回合收敛');
  const gwSrc = read('main/services/gateway-client.js');
  const backendSrc = read('main/services/hermes-backend.js');

  t('后端状态暴露 generation，且 ChatChannel 真的订阅了 onStatus', () => {
    assert.ok(backendSrc.includes('generation: this.generation'), '状态回调缺 generation，前端无法识别换代');
    assert.ok(/onStatus:\s*\(s\)\s*=>\s*this\._onBackendStatus\(s\)/.test(chatSrc), 'ChatChannel 未订阅后端状态');
    assert.ok(chatSrc.includes('_onBackendStatus(s)'), '缺状态分发入口');
  });
  t('后端换代必须关旧连接、作废旧 liveId、保留 storedId 走 resume', () => {
    assert.ok(/if \(this\.gateway\).*?this\.gateway\.close\(\)/s.test(chatSrc), '未关闭旧连接会无限重连旧端口');
    assert.ok(chatSrc.includes("_resetLiveSessions()") && chatSrc.includes("tab.liveId = ''"), '活会话 id 必须清空');
    assert.ok(chatSrc.includes('this.storedId') && chatSrc.includes("gw.rpc('session.resume'"), 'storedId 必须用于续接');
    assert.ok(chatSrc.includes('this.gatewayReady = null;'), '旧连接 promise 必须失效');
  });
  t('后端掉线时排队与在途回合都要收尾，不能只靠 prompt.submit 的 10 分钟超时', () => {
    const invStart = chatSrc.indexOf('_invalidateBackend(reason)');
    const invEnd = chatSrc.indexOf('_onBackendStatus(s) {', invStart);
    assert.ok(invStart > 0 && invEnd > invStart, '未定位到 _invalidateBackend 方法体');
    const inv = chatSrc.slice(invStart, invEnd);
    assert.ok(inv.includes('tab.queue.splice(0)'), '未排空队列会把新消息灌进正在重启的后端');
    assert.ok(inv.includes('q.callbacks.onClose'), '排队回合只发 onError 会让渲染层永久 running');
    assert.ok(inv.includes('turn._finish('), '在途回合未立即收尾');
    assert.ok(inv.indexOf('tab.queue.splice(0)') < inv.indexOf('turn._finish('), '必须先排空队列再收尾在途回合');
    assert.ok(chatSrc.includes('_denyAllApprovals()'), '挂起审批必须默认拒绝，不能跨后端悬挂');
  });
  t('_ensureGateway 失败不留孤儿连接，且过期连接不得挂上旧端口', () => {
    assert.ok(/if \(!ok\) \{ try \{ gw\.close\(\)/.test(chatSrc), '连接超时后未关闭孤儿 WS');
    assert.ok(chatSrc.includes('const stamp = this._epochStamp;'), '未记录连接建立时的后端代次');
    assert.ok(/stamp !== this\._epochStamp/.test(chatSrc), '后端换代后仍可能挂上使用旧 token 的连接');
    assert.ok(!/const \{ port \} = await/.test(chatSrc), '连接参数必须来自当前 backend');
  });
  t('后端退避重启不叠加 serve：start 等待、error/exit 去重、spawn 错误也排程', () => {
    assert.ok(/_restartPending\) return this\.whenReady\(\)/.test(backendSrc), '退避期 start() 仍会 spawn 第二个 serve');
    assert.ok(/if \(this\.stopped \|\| this\._restartPending/.test(backendSrc), 'error 与 exit 同时到达会重复排程');
    assert.ok(backendSrc.includes('_scheduleRestart(gen, `进程错误'), 'ENOENT 只发 error 时会永远停在 error 状态');
    assert.ok(backendSrc.includes('this._restartPending = false;'), 'stop()/定时触发后未清理排程标志');
  });
  // v0.23.0 起 CLI 默认「一台机器一个 machine-level gateway」：hermes -p X serve 会
  // 附着到已存在的服务并立刻退出（只打印 already running，不打 READY 哨兵、端口也不是
  // 我们的），桌面端会误判启动失败并无限重试。--isolated 才能拿到自己的服务与 token。
  t('hermes serve 必须带 --isolated，否则新 CLI 会附着机器级服务直接退出', () => {
    const spawnArgs = (backendSrc.match(/profile\.cliArgs\(\[[^\]]*\]\)/) || [''])[0];
    assert.ok(spawnArgs.includes("'serve'"), '未定位到 serve 启动参数');
    assert.ok(spawnArgs.includes("'--isolated'"), '缺少 --isolated：会附着机器级 gateway 并拿不到 READY 哨兵');
    assert.ok(spawnArgs.includes("'--port', '0'"), '端口必须交给 OS 分配（0）');
    assert.ok(spawnArgs.includes("'--skip-build'"), '缺少 --skip-build 会触发 web UI 构建');
    assert.ok(backendSrc.includes('already running on this host'), '未记录附着语义的排障说明');
  });
  t('GatewayConnection：旧 socket 回调隔离、close 解绑、发送失败立即拒绝、连接中不重复建 socket', () => {
    assert.ok(/if \(this\.ws !== ws\) return;/.test(gwSrc), '旧 socket 的迟到回调会覆盖新连接状态');
    assert.ok(/readyState === WebSocket\.OPEN \|\| this\.ws\.readyState === WebSocket\.CONNECTING/.test(gwSrc), '缺少重复 connect 防护');
    assert.ok(/const ws = this\.ws;[\s\S]{0,160}this\.ws = null;[\s\S]{0,120}this\.connected = false;/.test(gwSrc), 'close 未先解绑再置 disconnected');
    assert.ok(/if \(!this\._sendRaw\([\s\S]{0,200}reject\(new Error\('gateway 未连接'\)\)/.test(gwSrc), '发送失败会把请求挂到超时');
  });
  t('停止语义：会话建立前也能停止、后端无 complete 时宽限期强制收尾', () => {
    assert.ok(/if \(this\.finished\) return;\s*\/\/ 即使 liveId[\s\S]{0,120}this\.aborted = true;/.test(chatSrc), 'liveId 未就绪时 abort 直接返回，停止无效');
    assert.ok(/if \(this\.aborted\) \{[\s\S]{0,180}this\._finish\(\{ exitCode: 130/.test(chatSrc), '停止后仍会提交 prompt');
    assert.ok(chatSrc.includes('this.channel._abortGraceMs') && chatSrc.includes('clearTimeout(this._abortTimer)'), '缺少强制收尾或收尾未清理定时器');
  });
  t('submit 的快失败路径与 onClose 异常都不能让队列卡死', () => {
    assert.ok(chatSrc.includes('const failFast = (msg)') && /cb\.onClose && cb\.onClose\(\{ exitCode: 1/.test(chatSrc), '队列满/缺 tabId 没补 close');
    assert.ok(/catch \(e\) \{ log\.warn\('chat', `onClose callback/.test(chatSrc), '回调异常会堵住 _next');
  });
  t('渲染层跨页签隔离：后台回合不得改写可见页签 DOM / 状态条', () => {
    const rStart = appSrc.indexOf('function routeEvent(');
    const rEnd = appSrc.indexOf('function liveActivity(', rStart);
    assert.ok(rStart > 0 && rEnd > rStart, '未定位到 routeEvent');
    const route = appSrc.slice(rStart, rEnd);
    assert.ok(route.includes('const visible = tab.id === state.activeTabId;'), '缺少可见页签判定');
    assert.ok(route.includes("if (visible && state.view === 'chat')"), 'text / thinking 分支未做可见性判断');
    assert.ok(route.includes('if (visible) { renderChat(); setActivity'), '后台 tool_use 会整页重绘');
    assert.ok(route.includes('if (visible) renderChat();'), '后台 tool_result 会整页重绘');
    assert.ok(route.includes("if (visible) { renderChat(); updateStatus(); setActivity('空闲')"), '后台回合会误置状态条');
    const textBranch = route.slice(route.indexOf("evt.type === 'text'"), route.indexOf("evt.type === 'interim'"));
    assert.ok((textBranch.includes('updateAssistantStreamNode(') || textBranch.includes('chat.replaceChild(')) && !textBranch.includes('renderChat()'),
      '流式文本必须单节点增量更新，按 delta 整页重建会让长会话 O(n²)');

    const cStart = appSrc.indexOf('function handleClose(');
    const cEnd = appSrc.indexOf('/* ---------- 状态条', cStart);
    const close = appSrc.slice(cStart, cEnd);
    assert.ok(close.includes('const visible = tab.id === state.activeTabId;'), 'close 未判定可见页签');
    assert.ok(close.indexOf("setActivity('空闲')") > close.indexOf('if (visible) {'), '后台 close 仍会重置状态条');
    assert.ok(appSrc.includes("if (tab.id === state.activeTabId) renderChat();"), '后台 error 仍会重绘可见页签');
  });
  t('草稿防抖在切页签 / 发送时取消；观察者是页面级单例且无自激循环', () => {
    assert.ok(appSrc.includes("if (inp && inp._draftTimer) { clearTimeout(inp._draftTimer); inp._draftTimer = null; }"),
      '切页签未取消草稿定时器，会用新页签的 key 保存旧输入');
    assert.ok(appSrc.includes("if ($('#input')._draftTimer) { clearTimeout($('#input')._draftTimer); $('#input')._draftTimer = null; }"),
      '发送后未取消草稿定时器');
    assert.ok(appSrc.includes("attributeFilter: ['hidden']") && appSrc.includes("attributeFilter: ['style']"),
      '观察器必须收窄属性范围，否则会自激回调');
    assert.strictEqual((appSrc.match(/new ResizeObserver\(/g) || []).length, 1, 'ResizeObserver 应只建一次');
    assert.ok(appSrc.includes('if (state.invalidTurns.size > 200) state.invalidTurns.clear();'), '失效回合集合需有上限');
  });
  t('README 同步运行时健壮性说明，且市场实跑表述不再自相矛盾', () => {
    assert.ok(readmeSrc.includes('运行时健壮性'), 'README 未记录本轮收敛结论');
    assert.ok(!readmeSrc.includes('未在目标机实跑'), '功能表已写「已实跑」，已知边界仍是旧表述');
    assert.ok(readmeSrc.includes('generation') || readmeSrc.includes('换代'), 'README 未说明后端换代');
    assert.ok(readmeSrc.includes('渲染层跨页签隔离'), 'README 未记录跨页签收敛');
  });

  section('3j. 附件链路：路径必须取真实绝对路径，且真的进到后端');

  t('Electron 32+ 没有 File.path：preload 必须用 webUtils 暴露取路径能力', () => {
    assert.ok(/const \{[^}]*webUtils[^}]*\} = require\('electron'\)/.test(preloadSrc), 'preload 未引入 webUtils');
    assert.ok(preloadSrc.includes('webUtils.getPathForFile(file)'), '未用 getPathForFile 取真实路径');
    assert.ok(preloadSrc.includes('pathForFile:'), 'contextBridge 未暴露 pathForFile');
    assert.ok(!/f\.path \|\|/.test(appSrc), '仍把已移除的 File.path 当主路径，附件会退化成文件名');
  });

  t('附件 UI：多文件、可移除、空态不占布局，且发送时随 payload 一起走', () => {
    assert.ok(htmlSrc.includes('id="attach-list"'), '缺少附件列表容器');
    assert.ok(!htmlSrc.includes('attach-chip'), '旧的单附件 chip 未清理');
    assert.ok(!/id="file-input"[^>]*accept="image\/\*"/.test(htmlSrc), '文件选择仍只允许图片');
    assert.ok(/id="file-input"[^>]*multiple/.test(htmlSrc), '文件选择必须支持多选');
    assert.ok(appSrc.includes('function addAttachments(') && appSrc.includes('function removeAttachment('), '缺少附件增删');
    assert.ok(appSrc.includes('renderAttach()'), '附件列表未接线渲染');
    assert.ok(/attachments: (?:state\.attachments|atts)\.length \? (?:state\.attachments|atts)\.map\(\(a\) => a\.path\) : undefined/.test(appSrc),
      '发送时没有把附件路径交给主进程');
    assert.ok(/(?:state|tab)\.attachments = \[\]; renderAttach\(\);/.test(appSrc), '发送后未清空附件');
    assert.ok(appSrc.includes("if (evt.type === 'notice')"), '附件失败提示没有落点');
  });

  t('主进程与服务层：只接受绝对路径、按类型选 RPC、提交前附加、失败不吞回合', () => {
    assert.ok(/attachments: p\.attachments/.test(mainSrc), 'IPC 未把附件透传给 ChatChannel');
    assert.ok(chatSrc.includes('const ATTACH_LIMIT = 8;'), '缺少附件数量上限');
    assert.ok(chatSrc.includes("return 'image.attach';") && chatSrc.includes("return 'pdf.attach';") && chatSrc.includes("return 'file.attach';"),
      '三类附件必须走各自的 RPC');
    assert.ok(chatSrc.includes('if (!path.isAbsolute(p)) continue;'), '相对路径可能被当成附件路径');
    assert.ok(chatSrc.includes('if (!out.includes(p)) out.push(p);'), '未按路径去重');
    const runStart = chatSrc.indexOf('async _run()');
    const submitAt = chatSrc.indexOf("gw.rpc('prompt.submit'", runStart);
    const attachAt = chatSrc.indexOf('await this._attachFiles(gw);', runStart);
    assert.ok(attachAt > 0 && attachAt < submitAt, '附件必须在 prompt.submit 之前附加（后端在回合开始时清空 attached_images）');
    const fnStart = chatSrc.indexOf('async _attachFiles(gw)');
    const fnBody = chatSrc.slice(fnStart, chatSrc.indexOf('_emit(evt)', fnStart));
    assert.ok(fnBody.includes('catch (err)') && fnBody.includes("type: 'notice'"), '附件失败必须降级为提示而不是抛错');
    assert.ok(!/throw err/.test(fnBody), '附件失败不得冒泡成整轮错误');
  });

  t('附件样式只用设计 token，且不撑高输入区', () => {
    assert.ok(cssSrc.includes('.attach-list {'), '缺少附件条样式');
    assert.ok(/\.attach-list\[hidden\] \{ display: none; \}/.test(cssSrc), '空附件条必须完全隐藏');
    assert.ok(/\.attach-list \{[^}]*max-height/.test(cssSrc), '附件过多会撑高 composer');
    const block = cssSrc.slice(cssSrc.indexOf('.attach-list {'), cssSrc.indexOf('/* ══════════ 11.'));
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(block), '附件样式出现硬编码颜色，深色主题会失配');
  });

  t('窗口内容区自愈：漂移上报 + 唤醒校准，且不干扰正常尺寸', () => {
    assert.ok(/powerMonitor/.test(mainSrc), '主进程未监听睡眠唤醒 / 解锁');
    assert.ok(mainSrc.includes("ipcMain.on('window:viewport'"), '缺少视口上报通道');
    assert.ok(mainSrc.includes('function healViewport(') && mainSrc.includes('function scheduleViewportHeal('),
      '缺少内容区自愈实现');
    // 同值 setContentSize 不会触发重排，必须抖 1px 再复位
    assert.ok(/setContentSize\(w, h \+ 1\)/.test(mainSrc), '自愈未做 1px 抖动，AppKit 不会重新布局内容区');
    assert.ok(/b\.width - w <= 4/.test(mainSrc), '正常窗口也会触发抖动，缺漂移阈值');
    assert.ok(preloadSrc.includes('reportViewport:'), 'preload 未暴露 reportViewport');
    assert.ok(appSrc.includes('initViewportWatch') && appSrc.includes('api.reportViewport('),
      '渲染层没有上报真实视口');
  });

  t('状态条三段式：用量与上下文居中，模型与状态分列两端', () => {
    const at = htmlSrc.indexOf('id="status-strip"');
    const strip = htmlSrc.slice(at, at + 900);
    assert.ok(strip.includes('class="st-metrics"'), '状态条缺少居中的用量组');
    assert.ok(strip.includes('class="st-end"'), '状态条缺少右侧状态组');
    const metrics = strip.slice(strip.indexOf('st-metrics'), strip.indexOf('st-end'));
    for (const id of ['st-tokens', 'st-ctx', 'st-rounds']) {
      assert.ok(metrics.includes(id), `用量组未包含 ${id}`);
    }
    assert.ok(/#status-strip \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto minmax\(0, 1fr\)/.test(cssSrc),
      '状态条未用三段网格，中间组无法相对整条居中');
    assert.ok(/#status-strip > \.st-metrics \{[^}]*justify-self: center/.test(cssSrc), '用量组未居中');
    assert.ok(/#status-strip > \.st-end \{[^}]*justify-self: end/.test(cssSrc), '状态组未靠右');
  });

  t('会话分组入口：SVG 图标 + 可聚焦按钮，不再是 12px unicode 符号', () => {
    assert.ok(/id="sb-storage-btn"[^>]*class="sb-ga"/.test(htmlSrc), '存储入口未套用按钮样式');
    assert.ok(!htmlSrc.includes('title="搜索">⌕'), '仍是 unicode 搜索符号，字号过小看不清');
    assert.ok(!htmlSrc.includes('⛁'), '仍是 unicode 存储符号');
    const ids = htmlSrc.match(/id="([^"]+)"/g) || [];
    const dup = ids.filter((v, i) => ids.indexOf(v) !== i);
    assert.deepStrictEqual(dup, [], '存在重复 id：' + dup.join(', '));
    const ga = cssSrc.slice(cssSrc.indexOf('.sb-ga {'), cssSrc.indexOf('.sb-ga {') + 400);
    assert.ok(/width: 20px; height: 20px/.test(ga), '入口点击区仍过小');
    // 侧栏「新建项目」入口：弹窗是 #frame 外的全局浮层，直接在当前页面弹出，不许跳看板页
    assert.ok(/id="sb-new-project"[^>]*class="sb-ga"/.test(htmlSrc), '侧栏缺少新建项目入口');
    assert.ok(appSrc.includes("$('#sb-new-project')"), '新建项目入口未接线');
    assert.ok(/sb-new-project'\)\.onclick[\s\S]{0,120}?kbProjectDialog\('create'\)/.test(appSrc), '新建项目入口未落到项目弹窗');
    assert.ok(!/sb-new-project'\)\.onclick[\s\S]{0,160}?showKanban\(/.test(appSrc), '新建项目入口仍会跳看板页');
    // 项目类写操作（create / rename / add-folder）都必须即时刷新侧栏项目树
    assert.ok(appSrc.includes("if (KB_PROJECT_KINDS.includes(kind)) await refreshSessions(currentSearch())"),
      '项目写操作后未刷新侧栏树');
    assert.ok(/const KB_PROJECT_KINDS = \[[^\]]*'project'/.test(appSrc), '项目弹窗模式表漏了 create');
    // 后端冷启慢于首屏：树失败要保留旧树 + 标记，启动挂自愈重试（否则侧栏项目分组永远为空）
    assert.ok(appSrc.includes('state.projectsTreeOk = true') && appSrc.includes('state.projectsTreeOk = false'), '树请求缺少成功/失败标记');
    assert.ok(appSrc.includes('function ensureSidebarTree('), '缺少项目树启动自愈');
    assert.ok(/await refreshSessions\(\);[\s\S]{0,120}?ensureSidebarTree\(\);/.test(appSrc), 'init 未挂项目树自愈');
    // currentSearch 曾被定义在 openSessionMenu 内部，全局调用会 ReferenceError 并被空 catch 吞掉
    assert.ok(appSrc.includes('function currentSearch(') && !appSrc.includes('const currentSearch ='), 'currentSearch 必须是全局函数');
  });

  t('窗口不越出显示器：启动与显示器变化时收拢到 workArea', () => {
    assert.ok(mainSrc.includes('function fitWindowToDisplay('), '缺少窗口收拢实现');
    assert.ok(/screen\.getDisplayMatching\(b\)\.workArea/.test(mainSrc), '未按所在显示器的可用区域计算');
    assert.ok(mainSrc.includes("screen.on('display-metrics-changed'"), '显示器分辨率变化后未重新收拢');
    assert.ok(mainSrc.includes('setTimeout(fitWindowToDisplay, 300)'), '启动后未做一次收拢');
    assert.ok(!/setInterval\(/.test(mainSrc), '不应轮询窗口位置');
  });

  section('3k. 消息流排版：信息行紧随消息、折叠思考条收窄');
  t('消息信息行紧跟消息在文档流内，用户消息右对齐', () => {
    const i = cssSrc.indexOf('.msg-foot-row {');
    assert.ok(i > 0, '缺少 .msg-foot-row 样式');
    const block = cssSrc.slice(i, i + 420);
    assert.ok(!/position:\s*absolute/.test(block), '信息行脱离文档流 → 会悬在两条消息正中间（2026-11-11 已改回流内）');
    // dsh 实测：用户脚注是「时间 [复制]」，图标贴气泡右缘 → 用 row-reverse 让 DOM 顺序
    // 与助手消息保持一致，视觉顺序各自成立；旧写法是 justify-content:flex-end。
    assert.ok(/\.msg-user \.msg-foot-row \{[^}]*flex-direction:\s*row-reverse/.test(cssSrc),
      '用户消息信息行未反向排列（图标必须收在气泡右缘）');
    assert.ok(/\.msg-user \.msg-foot-row \{[^}]*justify-content:\s*flex-start/.test(cssSrc),
      '用户消息信息行未右对齐');
    // 用户气泡右侧必须与内容列右边缘对齐
    assert.ok(/\.msg-user \{[^}]*align-items:\s*flex-end/.test(cssSrc), '用户消息未右对齐');
  });
  t('折叠态思考条按内容收窄，不横贯整列', () => {
    assert.ok(/\.think-box:not\(\[open\]\) \{ width: fit-content/.test(cssSrc), '折叠态思考条仍占满整列宽度');
    assert.ok(/\.think-box \{[^}]*max-width: 100%/.test(cssSrc), '思考条缺少宽度上限');
    assert.ok(htmlSrc.length > 0 && appSrc.includes('class="think-box"'), '思考条标记与样式不同步');
  });
  t('最后一条消息不贴输入框（#chat 底部内边距）', () => {
    const i = cssSrc.indexOf('#chat { max-width');
    assert.ok(i > 0, '未找到 #chat 宽度定义');
    const block = cssSrc.slice(i, i + 120);
    const m = block.match(/padding:\s*0 24px (\d+)px/);
    assert.ok(m, '#chat 内边距不再是 0 24px Npx 形式');
    // 信息行早已回到文档流（常显），不再需要 26px 让它「露出来」；
    // 但最后一条消息仍要有呼吸区，同时不能像原来 30px 那样松（用户 2026-11-11 反馈「聊天下面的间距太大」）
    assert.ok(Number(m[1]) >= 12, '#chat 底部内边距过小，最后一条消息会贴住输入框');
    assert.ok(Number(m[1]) <= 20, '#chat 底部内边距过大，聊天下面会空出一截');
  });
  t('字号是单一旋钮：--ui-fs 派生全站，设置一改整片同步', () => {
    assert.ok(/--ui-fs:\s*16px/.test(cssSrc), '缺少字号基准 --ui-fs');
    assert.ok(/--msg-font-size:\s*var\(--ui-fs\)/.test(cssSrc), '正文字号没有接到 --ui-fs 上');
    assert.ok(/--fs-xs:\s*calc\(var\(--ui-fs\)\s*\*\s*0\.75\)/.test(cssSrc), '缺 --fs-xs 派生（信息行/时间/状态条）');
    assert.ok(/--fs-sm:\s*calc\(var\(--ui-fs\)\s*\*\s*0\.875\)/.test(cssSrc), '缺 --fs-sm 派生（摘要行/chip）');
    // 输入框必须与正文同字号；写死 px 就会出现「只有正文变大、输入框纹丝不动」
    const inp = cssSrc.slice(cssSrc.indexOf('#input {'), cssSrc.indexOf('#input::placeholder'));
    assert.ok(/font-size:\s*var\(--ui-fs\)/.test(inp), '输入框字号没跟基准走');
    assert.ok(!/font:\s*400\s*\d+px/.test(inp), '输入框还在用固定 px 的 font 简写');
    // 小字必须用派生值，不能再写死 12px
    const usage = cssSrc.slice(cssSrc.indexOf('.msg-usage {'), cssSrc.indexOf('.msg-usage .mu-ico'));
    assert.ok(/font-size:\s*var\(--fs-xs\)/.test(usage), '用量字号写死了，不随设置缩放');
    const ts = cssSrc.slice(cssSrc.indexOf('.msg-ts {'), cssSrc.indexOf('.msg-ts {') + 160);
    assert.ok(/font-size:\s*var\(--fs-xs\)/.test(ts), '时间字号写死了，不随设置缩放');
    const strip = cssSrc.slice(cssSrc.indexOf('#status-strip {'), cssSrc.indexOf('#status-strip >'));
    assert.ok(/font-size:\s*var\(--fs-xs\)/.test(strip), '状态条字号写死了，不随设置缩放');
    // 摘要行要比正文小一级，否则元信息抢正文的视觉重量
    const meta = cssSrc.slice(cssSrc.indexOf('.turn-meta {'), cssSrc.indexOf('.turn-meta {') + 320);
    assert.ok(/font-size:\s*var\(--fs-sm\)/.test(meta), '回合摘要行字号未比正文降一级');
    // 设置写进基准变量，派生值才会一起动
    assert.ok(/style\.setProperty\('--ui-fs'/.test(appSrc), 'applySettings 没写 --ui-fs，改字号不会同步');
  });

  section('3l. 会话导出：格式白名单 + 路径由主进程决定');
  const exportSrc = read('main/services/hermes-export.js');
  t('导出格式是白名单，渲染层只能传键名', () => {
    assert.ok(/FORMATS = Object\.freeze\(\{ md: '\.md', html: '\.html', jsonl: '\.jsonl' \}\)/.test(exportSrc), '导出格式白名单被改动或放宽');
    assert.ok(exportSrc.includes("if (!ext) return { ok: false, error: '不支持的导出格式' }"), '缺少未知格式的拒绝分支');
  });
  t('会话 id 过正则白名单，且走无 shell execFile', () => {
    assert.ok(/function validSessionId/.test(exportSrc), '缺少 sessionId 校验');
    assert.ok(exportSrc.includes('runExecFile(') && execSrc.includes('execFile('), '必须经 hermes-exec 走无 shell execFile');
    assert.ok(!/exec\(|execSync\(|shell:\s*true/.test(exportSrc), '导出链路出现了 shell 执行');
  });
  t('导出目标路径由主进程保存对话框决定，渲染层拿不到任意可写路径', () => {
    const i = mainSrc.indexOf("handle('sessions:export'");
    assert.ok(i > 0, '缺少 sessions:export handler');
    const block = mainSrc.slice(i, i + 1600);
    assert.ok(block.includes('dialog.showSaveDialog'), '未弹保存对话框，等于让渲染层指定任意路径');
    assert.ok(block.includes('hermesExport.exportSession'), 'handler 未调用导出服务');
    assert.ok(block.includes('BrowserWindow.fromWebContents'), '对话框未挂到发起窗口，会出现游离模态');
    assert.ok(!/outPath\s*[:=]\s*a\./.test(block), '仍接受渲染层传入的 outPath');
  });
  t('会话菜单有三个导出入口且已接线', () => {
    for (const fmt of ['md', 'html', 'jsonl']) {
      assert.ok(appSrc.includes(`data-act="export" data-fmt="${fmt}"`), '会话菜单缺少 ' + fmt + ' 导出入口');
    }
    assert.ok(appSrc.includes('api.exportSession('), '导出入口未接线到 IPC');
    assert.ok(preloadSrc.includes("invoke('sessions:export'"), 'preload 未暴露导出通道');
    assert.ok(/\.session-menu \{[^}]*max-height/.test(cssSrc), '菜单加了条目后需要高度上限，否则小窗口下底部按钮不可见');
  });

  section('3m. 工具集开关：只动 cli 平台，状态以 CLI 回读为准');
  const toolsSrc = read('main/services/hermes-tools.js');
  t('解析与开关都在主进程，渲染层只拿结构化结果', () => {
    assert.ok(/function parseToolList/.test(toolsSrc), '缺少列表解析');
    assert.ok(/const NAME_RE = /.test(toolsSrc), '缺少工具名白名单');
    assert.ok(mainSrc.includes("handle('tools:list'"), 'main 缺少 tools:list');
    assert.ok(mainSrc.includes("handle('tools:toggle'"), 'main 缺少 tools:toggle');
    assert.ok(preloadSrc.includes("invoke('tools:list'") && preloadSrc.includes("invoke('tools:toggle'"), 'preload 未暴露工具集通道');
    assert.ok(appSrc.includes('api.toolsList()') && appSrc.includes('api.toolsToggle('), '设置页未接线');
    // 渲染层不得自己解析 CLI 文本（格式随版本变）
    assert.ok(!/enabled\\s\+\\S\+/.test(appSrc), '渲染层出现了对 CLI 文本的解析');
  });
  t('只返回 cli 分段，其它平台不展示不可改', () => {
    assert.ok(/s\.platform === 'cli'/.test(toolsSrc), '未按 cli 平台过滤分段');
    assert.ok(/otherPlatforms/.test(toolsSrc), '未把「还有其它平台」告知渲染层');
  });
  t('开关后回读确认，状态未变则明确报错', () => {
    // 回读必须走「不走缓存」的 readListRaw：列表默认读缓存，回读读缓存就会把
    // 开关之前的状态当成结果，等于自欺欺人
    assert.ok(/const after = await readListRaw\(\)/.test(toolsSrc), '开/关后没有真回读列表');
    assert.ok(!/async function readListRaw\(\)[\s\S]{0,200}listTools\(/.test(toolsSrc), 'readListRaw 不得回头读缓存');
    assert.ok(/hit\.enabled !== !!enabled/.test(toolsSrc), 'CLI 静默失败会被当成成功');
    // 设置页必须处理失败分支（把开关拨回 + 提示）
    const i = appSrc.indexOf('function toolRow(');
    const block = appSrc.slice(i, i + 3600);
    assert.ok(block.includes('sw.classList.toggle(\'on\', prev)'), '失败时未回滚开关');
    assert.ok(block.includes('aria-checked'), '开关缺少 aria-checked');
    assert.ok(block.includes('label.textContent = item.label'), 'CLI 文本未走 textContent（存在注入风险）');
  });
  t('设置页注册了「工具集」分区并接入面板', () => {
    assert.ok(/id: 'tools', label: '工具集', ico: '[^']+', custom: 'tools'/.test(appSrc), '缺少工具集分类');
    assert.ok(appSrc.includes("cat.custom === 'tools'"), '分类未路由到面板');
  });

  section('3n. 会话内查找：零布局占用、不改 DOM、Esc 不误中断');
  t('查找条结构齐备且不占布局', () => {
    for (const id of ['find-bar', 'find-input', 'find-count', 'find-prev', 'find-next', 'find-close', 'btn-find']) {
      assert.ok(htmlIds.includes(id), 'HTML 缺少 #' + id);
    }
    const i = cssSrc.indexOf('.find-bar {');
    assert.ok(i > 0, '缺少 .find-bar 样式');
    const block = cssSrc.slice(i, i + 300);
    assert.ok(/position:\s*absolute/.test(block), '查找条必须在文档流外，否则会挤压定版几何');
    assert.ok(!/position:\s*fixed/.test(block), '不应使用 fixed（窗口内浮层用 absolute 即可）');
  });
  t('高亮走 Custom Highlight API，不往 #chat 插节点', () => {
    assert.ok(appSrc.includes("CSS.highlights.set('hermes-find'"), '未使用 Custom Highlight API');
    assert.ok(appSrc.includes("CSS.highlights.set('hermes-find-active'"), '缺少当前命中的独立高亮');
    assert.ok(/::highlight\(hermes-find\)/.test(cssSrc), 'CSS 缺少 ::highlight 规则');
    assert.ok(/::highlight\(hermes-find-active\)[^}]*background-color:\s*var\(--blue\)/.test(cssSrc), '当前命中没有实色底');
    // 关键：查找不得改写 #chat 的 DOM（流式重建会被打断）
    const i = appSrc.indexOf('function findCollect');
    const block = appSrc.slice(i, i + 1500);
    assert.ok(!block.includes('appendChild') && !block.includes('innerHTML'), '查找过程改写了 DOM');
  });
  t('⌘F 上下文分派：有会话走查找，空态回落侧栏搜索', () => {
    assert.ok(/function hasOpenTranscript/.test(appSrc), '缺少「是否已打开会话」判定');
    const i = appSrc.indexOf('focusSearch: () =>');
    const block = appSrc.slice(i, i + 260);
    assert.ok(block.includes('findOpen()'), '⌘F 未接会话内查找');
    assert.ok(block.includes('session-search'), '空态未回落到侧栏搜索');
  });
  t('Esc 先关查找条，且输入框内 Esc 不冒泡（不误中断生成）', () => {
    // 用分支内注释定位，不绑定 Escape 后第一行（拖动取消插在最前面，属预期）
    const i = appSrc.indexOf('// 统一按「最上层优先」收起');
    assert.ok(i > 0, '未找到统一 Esc 分支');
    const order = appSrc.slice(i, i + 400);
    assert.ok(order.indexOf('FIND_STATE.open') > 0 && order.indexOf('FIND_STATE.open') < order.indexOf('help-modal'),
      '查找条不在 Esc 处理的最上层');
    const inputBlock = appSrc.slice(appSrc.indexOf('input.addEventListener(\'keydown\''), appSrc.indexOf('input.addEventListener(\'keydown\'') + 700);
    assert.ok(/preventDefault\(\); e\.stopPropagation\(\);/.test(inputBlock), '输入框 Esc 未阻断冒泡，会顺带中断回合');
  });
  t('流式重建后重算命中（MutationObserver）', () => {
    assert.ok(/new MutationObserver/.test(appSrc.slice(appSrc.indexOf('function wireFindBar'), appSrc.indexOf('function wireFindBar') + 2200)),
      '缺少聊天区变化后的命中重算');
  });

  t('搜索结果点进会话时带上查询词，直接落到命中处', () => {
    const i = appSrc.indexOf('const carry = s.fulltext ? query : ');
    assert.ok(i > 0, '搜索结果点击未传递查询词');
    const block = appSrc.slice(i, i + 420);
    assert.ok(block.includes('findOpen(carry)'), '未在会话加载后自动打开查找');
    assert.ok(block.includes('t.sessionId === s.id'), '未校验目标会话（过期响应会抢焦点）');
    assert.ok(/s\.fulltext \? query : ''/.test(block), '标题命中也会自动开查找，可能得到 0/0');
  });

  section('3o. MCP 服务器管理：白名单 argv、只读测试、写后回读');
  const mcpSrc = read('main/services/hermes-mcp.js');
  t('CLI 调用统一经 hermes-exec 无 shell execFile、带 -p profile、串行队列 + 超时强杀', () => {
    // hermes-mcp 经 hermes-exec.runExecFile 调度 CLI，自身不得引入任何 shell / 同步 / spawn 执行入口。
    assert.ok(mcpSrc.includes('runExecFile(HERMES_BIN, profile.cliArgs(argv)'), '未走 hermes-exec.runExecFile + 数组 argv 调用 CLI');
    assert.ok(!/execSync\(|shell:\s*true|spawn\(|require\('child_process'\)/.test(mcpSrc), 'MCP 链路出现 shell / 同步 / 直接子进程执行');
    assert.ok(/profile\.cliArgs\(argv\)/.test(mcpSrc), '未带 -p <profile>，会读到 CLI 的 sticky 默认');
    assert.ok(/let queue = Promise\.resolve\(\)/.test(mcpSrc) && /function enqueue\(/.test(mcpSrc), '缺少串行队列');
    assert.ok(execSrc.includes('SIGKILL') && /function exec\(/.test(mcpSrc), '缺少超时强杀兜底');
  });
  t('服务器名/URL 白名单：拒绝 file://、任意内网 http 与 shell 元字符', () => {
    assert.ok(/const NAME_RE = /.test(mcpSrc) && /const HTTPS_RE = /.test(mcpSrc), '缺少名称/URL 正则');
    assert.ok(/LOCAL_HTTP_RE/.test(mcpSrc), '未单独放行本机 http');
    assert.ok(mcpSrc.includes('function validName(') && mcpSrc.includes('function validUrl('), '缺少校验函数');
    assert.ok(/if \(!validName\(name\)\)/.test(mcpSrc), '名称未在 spawn 前校验');
    assert.ok(/if \(!validUrl\(url\)\)/.test(mcpSrc), 'URL 未在 spawn 前校验');
  });
  t('添加只走 --url，喂默认换行避开 CLI 的 TTY 工具选择；失败不落配置', () => {
    const i = mcpSrc.indexOf('function addServer(');
    const block = mcpSrc.slice(i, i + 1300);
    assert.ok(block.includes("'--url'"), '添加未使用 --url');
    assert.ok(block.includes("input: '\\n'"), '非 TTY 下必须喂默认换行，否则 input() EOF 会取消添加');
    assert.ok(!block.includes("'--args'"), 'stdio --args 是 REMAINDER，桌面端不可靠，不应放行');
    assert.ok(/Failed to connect\|Save config anyway/.test(block), '连接失败时未识别 CLI 的不保存结果');
  });
  t('增删后回读列表确认，回读失败返回 warning 而非谎称失败', () => {
    assert.ok(/async function readBack\(/.test(mcpSrc), '缺少回读');
    assert.ok(/await exec\(\['mcp', 'list'\]\)/.test(mcpSrc), '回读不是真实 CLI 列表');
    assert.ok(/warning:/.test(mcpSrc), '回读失败没有给 UI 明确警示');
    assert.ok(mcpSrc.includes('return await readBack(\'添加\')') && mcpSrc.includes('return await readBack(\'移除\')'),
      '增删未走回读');
  });
  t('三层接线与设置页分类齐备', () => {
    for (const ch of ['mcp:list', 'mcp:test', 'mcp:add', 'mcp:remove']) {
      assert.ok(mainSrc.includes(`handle('${ch}'`), 'main 缺少 ' + ch);
      assert.ok(preloadSrc.includes(`invoke('${ch}'`), 'preload 缺少 ' + ch);
    }
    for (const k of ['api.mcpList()', 'api.mcpTest(', 'api.mcpAdd(', 'api.mcpRemove(']) {
      assert.ok(appSrc.includes(k), '渲染层未调用 ' + k);
    }
    assert.ok(/id: 'mcp', label: 'MCP 服务器'/.test(appSrc), '缺少 MCP 设置分类');
    assert.ok(appSrc.includes("cat.custom === 'mcp'"), 'MCP 分类未路由到面板');
  });

  section('3p. 定时任务：默认暂停、动作白名单、二次确认与代次守卫');
  const cronSrc = read('main/services/hermes-cron.js');
  t('新建恒为 --paused，不因渲染层传参变成「创建即跑」', () => {
    assert.ok(/argv\.push\('--paused'\)/.test(cronSrc), '缺少 --paused 安全默认');
    assert.ok(/void paused;/.test(cronSrc), '渲染层的 paused 参数不得影响安全默认');
    const i = cronSrc.indexOf('function create(');
    assert.ok(cronSrc.slice(i, i + 900).indexOf("argv.push('--paused')") > 0, '--paused 未在创建链路内');
  });
  t('动作是固定白名单，任务 id / 调度 / 文本都在 spawn 前校验', () => {
    assert.ok(/const ACTIONS = Object\.freeze\(\{ pause: 'pause', resume: 'resume', run: 'run', remove: 'remove' \}\)/.test(cronSrc),
      '动作白名单被改动或放宽');
    assert.ok(/if \(!cmd\)/.test(cronSrc) && /if \(!validJobId\(jobId\)\)/.test(cronSrc), '动作/id 未校验');
    assert.ok(/if \(!validSchedule\(schedule\)\)/.test(cronSrc), '调度表达式未校验');
    assert.ok(/!v\.startsWith\('-'\)\s*;/.test(cronSrc) || /v\.startsWith\('-'\)/.test(cronSrc),
      '未拒绝以 - 开头的 positional（会被 argparse 当成选项）');
    assert.ok(/CONTROL_RE/.test(cronSrc), '缺少控制字符过滤');
    assert.ok(!/execSync\(|shell:\s*true/.test(cronSrc), 'cron 链路出现 shell 执行');
    assert.ok(/profile\.cliArgs\(argv\)/.test(cronSrc), '未带 -p <profile>');
    assert.ok(cronSrc.includes('runExecFile(') && execSrc.includes('SIGKILL') && /let queue = Promise\.resolve\(\)/.test(cronSrc), '缺少串行队列与超时强杀');
  });
  t('写操作后回读 cron list --all，并返回结构化任务列表', () => {
    assert.ok(/await exec\(\['cron', 'list', '--all'\]\)/.test(cronSrc), '回读不是 --all 真实列表');
    assert.ok(/jobs: parseCronList\(after\.text\)/.test(cronSrc), '回读结果未结构化');
    assert.ok(/warning:/.test(cronSrc), '回读失败没有警示');
  });
  t('三层接线、分类注册、危险操作必须二次确认', () => {
    for (const ch of ['cron:overview', 'cron:runs', 'cron:action', 'cron:create']) {
      assert.ok(mainSrc.includes(`handle('${ch}'`), 'main 缺少 ' + ch);
      assert.ok(preloadSrc.includes(`invoke('${ch}'`), 'preload 缺少 ' + ch);
    }
    for (const k of ['api.cronOverview()', 'api.cronRuns(', 'api.cronAction(', 'api.cronCreate(']) {
      assert.ok(appSrc.includes(k), '渲染层未调用 ' + k);
    }
    assert.ok(/id: 'cron', label: '定时任务'/.test(appSrc) && appSrc.includes("cat.custom === 'cron'"), '缺少定时任务分类');
    assert.ok(/function opConfirm\(/.test(appSrc), '缺少危险操作确认卡');
    assert.ok((appSrc.match(/opConfirm\(/g) || []).length >= 7, '暂停/恢复/运行/移除/创建/添加/移除未全部走确认卡');
    assert.ok(/async function write\(fn, okMsg, failMsg\)/.test(appSrc), '缺少统一的写操作失败处理');
  });
  t('异步面板有代次守卫，表单 Esc 不冒泡关掉整个设置页', () => {
    assert.ok(/settingsPanelEpoch\+\+/.test(appSrc), '切分类后旧 CLI 响应会写进新面板');
    assert.ok(/const alive = \(\) => epoch === settingsPanelEpoch/.test(appSrc), '两个面板缺少过期响应检查');
    assert.ok(/function guardFieldKey\(/.test(appSrc) && /e\.stopPropagation\(\)/.test(appSrc.slice(appSrc.indexOf('function guardFieldKey('), appSrc.indexOf('function guardFieldKey(') + 400)),
      '表单 Esc 未阻断冒泡');
  });
  t('新样式只用设计 token，空结果与隐藏区不占布局', () => {
    const i = cssSrc.indexOf('/* ══════════ 设置页：MCP 服务器 / 定时任务');
    assert.ok(i > 0, '缺少两个面板的样式段');
    const block = cssSrc.slice(i);
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(block), '新样式出现硬编码颜色，深色主题会失配');
    assert.ok(/\.op-out\[hidden\] \{ display: none; \}/.test(block), '隐藏的输出区仍占空间');
    assert.ok(/minmax\(min\(230px, 100%\), 1fr\)/.test(block), '卡片网格在窄设置页会撑破');
  });

  section('3q. 设置页默认模型：状态对照、只写桌面端配置、代次守卫');
  const dmBlockSrc = appSrc.slice(appSrc.indexOf('function buildDefaultModelBlock('), appSrc.indexOf('async function renderModelPanel('));
  const dmPanelSrc = appSrc.slice(appSrc.indexOf('async function renderModelPanel('), appSrc.indexOf('function shortcutsReset('));
  t('模型面板首屏是默认模型区块，主按钮与双状态对照齐备', () => {
    assert.ok(dmBlockSrc.includes("'设为默认模型'"), '缺少「设为默认模型」主按钮');
    assert.ok(dmBlockSrc.includes("'跟随 CLI 默认'"), '缺少跟随 CLI 默认的快捷入口');
    assert.ok(dmPanelSrc.includes('panel.appendChild(buildDefaultModelBlock(ms, models))'), '默认模型区块未挂到面板');
    assert.ok(appSrc.indexOf('panel.appendChild(buildDefaultModelBlock') < appSrc.indexOf('>提供商<'),
      '默认模型必须排在「模型提供商」之前：状态 → 操作 → 来源');
    assert.ok(dmBlockSrc.includes("mkRow('当前默认')") && dmBlockSrc.includes("mkRow('CLI 默认')"),
      '缺少桌面端 / CLI 双状态对照');
    assert.ok(dmBlockSrc.includes("setAttribute('aria-live', 'polite')"), '状态变化需可播报');
    assert.ok(dmBlockSrc.includes('modelRows(ms, models, state.config.model)'), '下拉必须复用共享候选列表');
  });
  t('唯一写入口是 setModel → cfg:set，绝不改 CLI 的全局默认', () => {
    assert.ok(dmBlockSrc.includes('setModel(v)') && dmBlockSrc.includes('setModel(cliDefault)'),
      '两个入口都要走唯一写配置函数');
    assert.ok(!/config\s+set|writeFile|saveConfig/.test(dmBlockSrc), '默认模型区块不得触碰 CLI 配置文件');
    const setModel = appSrc.slice(appSrc.indexOf('function setModel('), appSrc.indexOf('function openEffortPicker('));
    assert.ok(/api\.setConfig\(\{\s*model:\s*state\.config\.model\b/.test(setModel), 'setModel 未写桌面端 config.json');
    assert.ok(mainSrc.includes("handle('cfg:set'") && preloadSrc.includes('setConfig:'), 'cfg:set 三层接线断开');
  });
  t('async 面板切换后旧响应不得写进新面板', () => {
    assert.ok(dmPanelSrc.includes('const epoch = settingsPanelEpoch') && dmPanelSrc.includes('if (!alive()) return'),
      '模型面板缺少 settingsPanelEpoch 代次守卫（同一个 #set-panel 会被旧响应污染）');
    assert.ok(dmPanelSrc.includes('Promise.all('), '三路只读应并行，避免串行冷启动');
  });
  t('下拉 Esc 只失焦，不冒泡关掉设置页 / 中断生成', () => {
    assert.ok(dmBlockSrc.includes('guardFieldKey(select, () => select.blur())'), 'select 未阻断 Escape 冒泡');
  });
  t('默认模型样式只用设计 token，双主题与窄面板自动适配', () => {
    const dm = cssSrc.slice(cssSrc.indexOf('设置页 · 模型 / 默认模型'));
    assert.ok(dm.includes('.dm-state') && dm.includes('.dm-select') && dm.includes('.dm-tag'), '缺少核心样式类');
    assert.ok(dm.includes('var(--'), '未使用设计 token');
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(dm), '出现硬编码色值，会破坏深色主题');
    assert.ok(dm.includes(':focus-visible'), '键盘焦点不可见');
    assert.ok(/@media \(max-width: 720px\)/.test(dm), '窄设置页缺少回落');
    assert.ok(dm.includes('min-width: 0') && dm.includes('overflow-wrap'), '长模型名可能撑破面板');
  });

  section('3s. 插件 / 技能列表：磁盘缓存 + 后台刷新（打开页面不再等 6–8s 冷启）');
  const pluginsSrc = read('main/services/hermes-plugins.js');
  const skillsSrc = read('main/services/hermes-skills.js');
  const profileSrc = read('main/services/hermes-profile.js');
  const catalogFor = (src) => {
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const m = code.match(/function cachePath\(\)\s*\{([\s\S]*?)\n\}/);
    return { code, cachePathBody: m ? m[1] : '' };
  };
  const pcat = catalogFor(pluginsSrc);
  const scat = catalogFor(skillsSrc);
  t('缓存只落 Electron userData，且按 profile 隔离', () => {
    for (const [name, cat, file] of [['插件', pcat, 'catalog-plugins.json'], ['技能', scat, 'catalog-skills.json']]) {
      assert.ok(cat.cachePathBody.includes('profile.dataDir()'), `${name}服务的 cachePath 必须走 profile.dataDir()（userData），不得写 ~/.hermes`);
      assert.ok(!/profile\.(home|root)\(\)/.test(cat.cachePathBody), `${name}服务的缓存路径不得拼 ~/.hermes 目录`);
      assert.ok(cat.code.includes(file), `${name}服务缺少磁盘缓存文件名 ${file}`);
      assert.ok(cat.code.includes('raw.profile !== profile.current()'), `${name}缓存未按 profile 校验，切 profile 会读到别人的列表`);
      assert.ok(cat.code.includes('HARD_TTL'), `${name}缓存缺少最长期限，CLI 升级后可能一直用旧结构`);
    }
    assert.ok(profileSrc.includes('function dataDir()'), 'profile 未导出 dataDir()');
  });
  t('非 force 读取必须先返回缓存，且后台刷新不 await', () => {
    for (const [name, cat] of [['插件', pcat], ['技能', scat]]) {
      assert.ok(/if \(stale \|\| revalidate\) refresh\(\)\.catch\(\(\) => \{\}\)/.test(cat.code),
        `${name}服务的过期缓存路径必须「先返回、后台 refresh」，不能 await`);
      // 非 force 分支里不允许出现 await refresh()（那等于又把 7s 挡在页面路径上）
      const block = cat.code.slice(cat.code.indexOf('if (!force) {'), cat.code.indexOf('const r = await refresh();'));
      assert.ok(block.length > 0, `${name}服务缺少非 force 快路径`);
      assert.ok(!/await\s+refresh\(\)/.test(block), `${name}服务的快路径里不得 await refresh()`);
      assert.ok(cat.code.includes('revalidate'), `${name}服务缺少 revalidate（装/卸之后强制重拉）`);
    }
  });
  t('force 刷新失败时退回旧缓存，不把页面清空', () => {
    assert.ok(/if \(_cache\) return \{ ok: true, plugins: _cache\.plugins, cached: true, stale: true, warning/.test(pluginsSrc),
      '插件服务在 CLI 失败时应返回旧缓存 + warning');
    assert.ok(/if \(_cache\) return \{ ok: true, skills: _cache\.skills/.test(skillsSrc),
      '技能服务在 CLI 失败时应返回旧缓存 + warning');
  });
  t('invalidate 连磁盘缓存一起删，避免装完反而读回装之前那份', () => {
    for (const [name, src] of [['插件', pluginsSrc], ['技能', skillsSrc]]) {
      assert.ok(/function invalidate\(\)[\s\S]{0,320}fs\.unlinkSync\(file\)/.test(src),
        `${name}服务的 invalidate 未删除磁盘缓存`);
    }
  });
  t('刷新完成经 catalog:updated 回到渲染层，且重绘不跳滚动位置', () => {
    assert.ok(mainSrc.includes('hermesPlugins.setEmitter') && mainSrc.includes('hermesSkills.setEmitter'),
      'main 未把两个服务的 emitter 接到 webContents');
    assert.ok(mainSrc.includes("'catalog:updated'"), 'main 未发送 catalog:updated');
    assert.ok(preloadSrc.includes('onCatalogUpdated'), 'preload 未暴露 onCatalogUpdated');
    assert.ok(appSrc.includes('onCatalogUpdated') && /onCatalogUpdated\(\(p\) => \{[\s\S]{0,300}loadLive\(kind, page, \{ quiet: true \}\)/.test(appSrc),
      'renderer 未订阅 catalog:updated 就地重绘');
    assert.ok(appSrc.includes('withScrollKept'), '后台重绘必须保持滚动位置');
    assert.ok(!/loadLive\(mk\.kind, page, \{ force: true \}\)/.test(appSrc),
      '市场装/卸后不得再 force 冷启 CLI（会阻塞 6–8s），应 revalidate');
  });
  t('缓存命中时统计条显示数据源，刷新中给出轻提示', () => {
    assert.ok(appSrc.includes('hermes CLI · 刷新中'), '统计条缺少「刷新中」状态');
    assert.ok(appSrc.includes('首次读取 hermes CLI 数据'), '首次冷启的骨架文案未说明代价');
  });
  t('工具集 / MCP 列表同款缓存，但回读与连接测试永远真跑', () => {
    const tools = read('main/services/hermes-tools.js');
    const mcp = read('main/services/hermes-mcp.js');
    for (const [n, src, file] of [['工具集', tools, 'catalog-tools.json'], ['MCP', mcp, 'catalog-mcp.json']]) {
      assert.ok(src.includes(file), `${n}缺少磁盘缓存文件 ${file}`);
      assert.ok(src.includes('profile.dataDir()'), `${n}缓存必须落 userData`);
      assert.ok(src.includes('raw.profile !== profile.current()'), `${n}缓存未按 profile 校验`);
      assert.ok(src.includes('HARD_TTL'), `${n}缓存缺少最长期限`);
      assert.ok(/function invalidate\(\)[\s\S]{0,320}fs\.unlinkSync\(file\)/.test(src), `${n}的 invalidate 未删磁盘缓存`);
      assert.ok(src.includes('setEmitter'), `${n}缺少刷新完成广播`);
      assert.ok(/if \(stale \|\| revalidate\) refresh\(\)\.catch\(\(\) => \{\}\)/.test(src), `${n}过期缓存必须先返回再后台刷新`);
    }
    // 回读路径不得出现 _cache 读取，否则回读会把开关之前的状态当结果
    assert.ok(!/async function readListRaw\(\)[\s\S]{0,400}_cache/.test(tools), '工具集回读不得读缓存');
    assert.ok(!/function readServersRaw\(\)[\s\S]{0,400}_cache/.test(mcp), 'MCP 回读不得读缓存');
    assert.ok(/function testServer\(name\)[\s\S]{0,500}exec\(\['mcp', 'test'/.test(mcp), 'MCP 连接测试必须真连，不许走缓存');
    // 终端里改 config.yaml（tools enable / mcp add / 手改 yaml）后必须让缓存过期
    for (const [n, src] of [['工具集', tools], ['MCP', mcp]]) {
      assert.ok(/yamlCfg\.watch\(\(\) => \{ if \(_cache\) _cache\.at = Math\.min/.test(src),
        `${n}未响应 config.yaml 的外部变更，最长会显示 30 分钟过期状态`);
    }
  });
  t('设置页打开即预取工具集 / MCP，刷新按钮 force 真重读', () => {
    assert.ok(/function toggleSettings\(show\)[\s\S]{0,900}api\.toolsList\(\)[\s\S]{0,120}api\.mcpList\(\)/.test(appSrc),
      '打开设置未预取工具集 / MCP 列表');
    assert.ok(appSrc.includes('refresh.onclick = () => reload({ force: true })'), 'MCP 刷新按钮必须 force 真重读');
    assert.ok(appSrc.includes('后台刷新中'), '工具集 / MCP 面板缺少「后台刷新中」提示');
    assert.ok(appSrc.includes('function subscribeCatalog('), '缺少设置面板的 catalog:updated 订阅去重');
  });

  section('3t. 思考轨：只认真推理，等待提示不得冒充思考内容');
  const reasonChatSrc = read('main/services/hermes-chat.js');
  t('thinking.delta（等待/spinner）不得变成「思考过程」块，只走状态行', () => {
    // v0.23.0: thinking.delta 是等待提示（gateway/agent_callbacks.py:_agent_thinking_update 明确写着
    // "not reasoning blocks"）；真推理走 reasoning.delta。映射错就会渲染出一条空/占位思考块。
    assert.ok(/\} else if \(t === 'thinking\.delta'\) \{[\s\S]{0,700}type: 'thinking_wait'/.test(reasonChatSrc),
      'thinking.delta 必须映射成 thinking_wait（状态行），不能是 thinking');
    assert.ok(!/t === 'thinking\.delta'[\s\S]{0,400}type: 'thinking'/.test(reasonChatSrc),
      'thinking.delta 仍被当成推理内容');
    assert.ok(/\} else if \(t === 'reasoning\.delta'\) \{[\s\S]{0,320}type: 'thinking'/.test(reasonChatSrc),
      'reasoning.delta 才是推理流');
  });
  t('reasoning.available 是「替换推理块」的快照，不得混进正文', () => {
    assert.ok(!/t === 'message\.delta' \|\| t === 'message\.interim' \|\| t === 'reasoning\.available'/.test(reasonChatSrc),
      'reasoning.available 仍被当正文追加（会把思考灌进回答里）');
    assert.ok(/t === 'reasoning\.available'[\s\S]{0,320}type: 'thinking', text, final: true/.test(reasonChatSrc),
      'reasoning.available 必须以 final 语义替换推理块');
  });
  t('message.complete 的 reasoning 兜底在 _finish 之前发出', () => {
    const i = reasonChatSrc.indexOf("t === 'message.complete'");
    const seg = reasonChatSrc.slice(i, i + 1400);
    const emitAt = seg.indexOf("type: 'thinking', text: reasoning, final: true");
    const finishAt = seg.indexOf('this._finish(');
    assert.ok(emitAt > 0, 'message.complete.reasoning 没有被透传');
    assert.ok(finishAt > emitAt, '兜底推理必须在 _finish 之前发出，否则被 finished 拦掉');
  });
  t('渲染层：等待提示不建消息块，颜文字不进任何 UI', () => {
    assert.ok(/evt\.type === 'thinking_wait'[\s\S]{0,600}providerWaitText\(evt\.text\)/.test(appSrc),
      'thinking_wait 未经 providerWaitText 白名单过滤');
    assert.ok(/evt\.type === 'thinking_wait'[\s\S]{0,700}\} else if \(evt\.type === 'thinking'\)/.test(appSrc),
      'thinking_wait 分支不得 push 任何 item');
    assert.ok(/RE_PROVIDER_WAIT = \/\^\(\?:⏳\|⚠\|↻\|⚙\)/.test(appSrc), 'provider 等待白名单正则缺失');
  });
  t('渲染层：「流式思考」开关真的生效，推理块按回合隔离', () => {
    assert.ok(/evt\.type === 'thinking'[\s\S]{0,300}if \(!streamThinkOn\(\)\) return/.test(appSrc),
      'streamThink 开关没有参与渲染判断（此前是纯摆设）');
    assert.ok(appSrc.includes('function reasoningItemOf(') && appSrc.includes('function turnInsertIndex('),
      '缺少按回合查找 / 插入推理块的辅助函数');
    assert.ok(/if \(evt\.final\) item\.text = evt\.text; else item\.text \+= evt\.text/.test(appSrc),
      'final 快照必须是替换语义');
  });
  t('上游思考开关：只读状态 + 写 CLI 配置必须由二次确认卡触发', () => {
    assert.ok(mainSrc.includes("handle('hermes-config:reasoning-display'") &&
      mainSrc.includes("handle('hermes-config:set-reasoning-display'"), '主进程缺少上游思考输出的读写通道');
    assert.ok(/ipcRenderer\.invoke\('hermes-config:set-reasoning-display', on === true\)/.test(preloadSrc),
      'preload 必须把参数收敛成布尔');
    assert.ok(/function enableUpstreamReasoning[\s\S]{0,2200}opConfirm\(/.test(appSrc),
      '写 CLI 配置必须先出二次确认卡');
    const fn = appSrc.slice(appSrc.indexOf('async function enableUpstreamReasoning'));
    const go = fn.indexOf('onGo:');
    assert.ok(go > 0 && fn.indexOf('api.setReasoningDisplay(') > go,
      'api.setReasoningDisplay 只能在 onGo 里调用，不得自动写');
    assert.ok(fn.includes('display.show_reasoning'), '确认卡必须写明要写的键');
    const cfgSrc = read('main/services/hermes-config.js');
    assert.ok(/profile\.cliArgs\(\['config', 'set', 'display\.show_reasoning'/.test(cfgSrc),
      '写配置必须走 hermes config set（不做桌面端自制写盘）');
    assert.ok(/function parseReasoningDisplay[\s\S]{0,400}\^ \{2\}show_reasoning/.test(cfgSrc),
      '只读解析必须限定 display 段两格缩进，避免把 platforms.* 的同名键读成全局值');
  });

  section('3u. 弹层遮罩：不得用全屏 backdrop-filter（实测关闭一次 290ms）');
  t('三个 .palette 弹层共用的遮罩保持纯半透明，不用模糊', () => {
    const blocks = cssSrc.match(/\.palette\s*\{[^}]*\}/g) || [];
    assert.ok(blocks.length > 0, '未找到 .palette 遮罩规则');
    const joined = blocks.join('\n');
    assert.ok(!/backdrop-filter/.test(joined),
      '.palette 又用回 backdrop-filter：设置页/命令面板打开关闭会多花 220ms 并产生 50ms 长任务');
    assert.ok(/color-mix\(in srgb, var\(--n-1000\)/.test(joined),
      '遮罩应改用 color-mix 半透明底色，避免写死 hex 破坏双主题');
  });
  t('命令面板 / 快捷键帮助 / 设置页确实共用同一套遮罩类', () => {
    const htmlSrc = read('renderer/index.html');
    const n = (htmlSrc.match(/class="palette"/g) || []).length;
    assert.ok(n >= 3, `共用 .palette 的弹层数量异常（${n} 个）`);
  });

};
