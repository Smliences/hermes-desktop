'use strict';
/** 3v..3ab: 小球模式 / 迷你聊天窗 / 全局快捷键与 rail 调宽契约 */
module.exports = function runSuite(ctx) {
  const {
    fs, path, cp, vm, assert,
    ROOT, read, readTree, uniq, collect, stripComments, grabFn,
    MAIN_FILES, mainSrc, preloadSrc, KB_APP_FILES, kbAppSrc, appSrc, rkbApp,
    htmlSrc, htmlIds, CSS_FILES, cssSrc, kbCss, sessSrc, chatSrc, execSrc,
    orbSrc, orbHtmlSrc, orbCssSrc, orbJsSrc, orbPreSrc, readmeSrc,
    section, t,
  } = ctx;

  section('3v. 小球模式：透明置顶窗口 + 沙箱白名单 + 只 hide 不改几何');

  t('球窗口：透明 / 无边框 / 置顶 / 不抢焦点，且不用 type:panel', () => {
    for (const re of [/transparent:\s*true/, /frame:\s*false/, /alwaysOnTop:\s*true/, /acceptFirstMouse:\s*true/, /skipTaskbar:\s*true/, /hasShadow:\s*false/]) {
      assert.ok(re.test(orbSrc), '缺少窗口参数 ' + re);
    }
    assert.ok(/setAlwaysOnTop\(true, 'pop-up-menu'/.test(orbSrc), '置顶层级不够，会被全屏应用压住');
    assert.ok(!/type:\s*'panel'/.test(orbSrc),
      "type:'panel' 在 macOS 13 + Electron 33 上会报 nonactivating panel styleMask 并完全收不到鼠标事件");
  });

  t('球窗口与主窗口同等级沙箱，且必须用独立 preload', () => {
    const from = orbSrc.indexOf('webPreferences');
    const block = orbSrc.slice(from, from + 420);
    assert.ok(/sandbox:\s*true/.test(block), '球窗口未开 sandbox');
    assert.ok(/contextIsolation:\s*true/.test(block), '球窗口未开 contextIsolation');
    assert.ok(/nodeIntegration:\s*false/.test(block), '球窗口不得开 nodeIntegration');
    assert.ok(/orb-preload\.js/.test(block), '球窗口应加载 preload/orb-preload.js');
    assert.ok(!/'preload', 'preload\.js'\)/.test(block), '球窗口不得复用主 preload（会把全部 IPC 暴露给一颗球）');
  });

  t('球 preload 只开五个动作，通道全部限定在 orb: 前缀', () => {
    const keys = uniq(collect(orbPreSrc, /^\s{2}([A-Za-z_$][\w$]*)\s*:/gm));
    assert.deepStrictEqual(keys, ['click', 'drag', 'dragEnd', 'menu', 'onStatus', 'restore'], '暴露面变化：' + keys.join(', '));
    assert.ok(!/exposeInMainWorld\('hermesAPI'/.test(orbPreSrc), '不得覆盖主窗口的 API');
    const sends = uniq(collect(orbPreSrc, /ipcRenderer\.send\('([^']+)'/g));
    assert.deepStrictEqual(sends, ['orb:click', 'orb:drag', 'orb:dragend', 'orb:menu', 'orb:restore']);
    const listens = uniq(collect(orbSrc, /ipcMain\.on\('([^']+)'/g));
    const orphan = sends.filter((c) => !listens.includes(c));
    assert.deepStrictEqual(orphan, [], '主进程未监听：' + orphan.join(', '));
  });

  t('球窗口的 IPC 只认自己的 webContents，位置永不越出 workArea', () => {
    assert.ok(/event\.sender === win\.webContents/.test(orbSrc), '未校验 IPC 来源，任意页面都能拖走这颗球');
    assert.ok(/screen\.getDisplayMatching\(/.test(orbSrc) && /workArea/.test(orbSrc), '位置未收进可见区');
    assert.ok(/orb\.json/.test(orbSrc), '位置未持久化');
    assert.ok(/defaultPos\(\)/.test(orbSrc), '读不到位置时应回默认位');
  });

  t('球页面与主窗口同等级 CSP', () => {
    const csp = (orbHtmlSrc.match(/Content-Security-Policy[^>]*content="([^"]+)"/) || [])[1] || '';
    assert.ok(csp, 'orb.html 缺少 CSP meta');
    for (const d of ["default-src 'self'", "base-uri 'none'", "object-src 'none'", "connect-src 'none'"]) {
      assert.ok(csp.includes(d), 'CSP 缺少 ' + d);
    }
    assert.ok(!/'unsafe-eval'/.test(csp), 'CSP 不应允许 unsafe-eval');
  });

  t('球页面每个 class 都有样式规则（否则静默退回 14px 深色正文）', () => {
    const classes = uniq(
      collect(orbHtmlSrc, /class="([^"]+)"/g).flatMap((c) => c.split(/\s+/)).filter(Boolean)
    );
    const missing = classes.filter((c) => !orbCssSrc.includes('.' + c));
    assert.deepStrictEqual(missing, [], 'CSS 缺少：' + missing.join(', '));
  });

  t('就绪态亮绿环（呼吸），且外投影必须用 drop-shadow', () => {
    // 1) 就绪要有可见信号：静息态等于「看不出后端连上没连上」
    assert.ok(orbHtmlSrc.includes('class="orb-ready"'), '球页面缺少就绪环节点');
    assert.ok(/body\[data-state="idle"\] \.orb-ready \{[^}]*animation: orb-breathe/.test(orbCssSrc),
      '就绪环没有呼吸动画');
    assert.ok(/@keyframes orb-breathe/.test(orbCssSrc), '缺少呼吸关键帧');
    assert.ok(/--orb-ready: #[0-9a-f]{6}/i.test(orbCssSrc), '缺少就绪环颜色 token');
    // 与忙碌态的橙弧必须形状不同，否则两者会看混
    const ring = (orbCssSrc.match(/\.orb-ring \{[^}]*\}/) || [''])[0];
    assert.ok(/inset: -5px/.test(ring), '忙碌弧的半径应与就绪环错开');
    assert.ok(/inset: -3px/.test((orbCssSrc.match(/\.orb-ready \{[^}]*\}/) || [''])[0]),
      '就绪环应贴在球面外侧 3px，不要和忙碌弧同半径');
    // 减少动态效果时呼吸要定格，不能直接消失
    const rm = orbCssSrc.slice(orbCssSrc.indexOf('prefers-reduced-motion'));
    assert.ok(/\.orb-ready/.test(rm) && /body\[data-state="idle"\] \.orb-ready \{[^}]*opacity/.test(rm),
      '减少动态效果下就绪环没有静态兜底');

    // 2) 外投影不能落回 box-shadow：窗口是 68px 方盒，box-shadow 按方盒绘制，
    //    模糊超出球外 8px 余量就被裁成一块方形暗斑 —— 用户看到的就是「球下面一个方托盘」。
    const ball = (orbCssSrc.match(/\.orb-ball \{[^}]*\}/) || [''])[0];
    assert.ok(/filter: drop-shadow\(/.test(ball), '球的外投影必须用 drop-shadow（沿圆形轮廓扩散）');
    const outerShadows = (ball.match(/box-shadow:([^;]+);/) || [, ''])[1]
      .split(/,(?![^(]*\))/).map((s) => s.trim()).filter(Boolean)
      .filter((s) => !s.startsWith('inset'));
    assert.deepStrictEqual(outerShadows, [], 'box-shadow 里又出现外投影，会裁出方形底：' + outerShadows.join(' | '));
    assert.ok(!/0 5px 14px rgba\(0, 0, 0, 0\.42\)/.test(orbCssSrc), '旧的方形外投影值仍在');
  });

  t('拖动用指针事件自己算坐标（透明窗口上 app-region:drag 会吞掉 click）', () => {
    assert.ok(/pointerdown/.test(orbJsSrc) && /pointermove/.test(orbJsSrc), '未用指针事件');
    assert.ok(!/-webkit-app-region/.test(orbCssSrc), '不要用 app-region: drag');
    assert.ok(/DRAG_THRESHOLD/.test(orbJsSrc) && /CLICK_MS/.test(orbJsSrc), '缺少拖动/点击阈值');
    assert.ok(/requestAnimationFrame/.test(orbJsSrc), '拖动未按帧节流');
    assert.ok(/contextmenu/.test(orbJsSrc), '缺少右键菜单入口');
  });

  t('收起成球只 hide 主窗口，不改任何几何', () => {
    const from = mainSrc.indexOf('function enterOrb()');
    assert.ok(from > 0, '找不到 enterOrb');
    const body = mainSrc.slice(from, mainSrc.indexOf('function leaveOrb()'));
    assert.ok(/mainWindow\.hide\(\)/.test(body), '未隐藏主窗口');
    assert.ok(!/setBounds|setSize|setContentSize|setMinimumSize|setPosition/.test(body),
      'enterOrb 不得改主窗口尺寸/位置（会触发视口漂移与白块）');
    const leave = mainSrc.slice(mainSrc.indexOf('function leaveOrb()'), mainSrc.indexOf('function safeSend'));
    assert.ok(/mainWindow\.show\(\)/.test(leave), '未恢复主窗口');
    assert.ok(/isMinimized\(\)/.test(leave) && /restore\(\)/.test(leave), '最小化态恢复必须先 restore');
  });

  t('黄灯 / ⌘M 被拦成小球，并留了「最小化到程序坞」逃生口', () => {
    assert.ok(/on\('minimize'[\s\S]{0,220}enterOrb\(\)/.test(mainSrc), '最小化未接到小球');
    assert.ok(/allowNativeMinimize/.test(mainSrc), '缺少原生最小化逃生开关');
    assert.ok(/最小化到程序坞/.test(orbSrc), '球右键菜单缺少「最小化到程序坞」');
  });

  t('三个入口都能进小球：⌘⇧M 菜单 / 命令面板 /orb / 渲染层 IPC', () => {
    assert.ok(/收起成小圆球/.test(mainSrc) && /CmdOrCtrl\+Shift\+M/.test(mainSrc), '菜单缺少 ⌘⇧M');
    assert.ok(/cmd: '\/orb'/.test(appSrc), '命令面板缺少 /orb');
    assert.ok(/enterOrb: \(\) => ipcRenderer\.invoke\('orb:enter'\)/.test(preloadSrc), 'preload 未暴露 enterOrb');
  });

  t('球上的状态点由在途回合 / 待审批数推导，且不把启动瞬间报成故障', () => {
    assert.ok(/busyTurns \+= 1/.test(mainSrc) && /busyTurns = Math\.max\(0, busyTurns - 1\)/.test(mainSrc), '在途回合计数缺失');
    assert.ok(/pendingApprovals\s*(\+= 1|=\s*activeApprovals\.size)/.test(mainSrc), '待审批计数缺失');
    const body = mainSrc.slice(mainSrc.indexOf('function orbStatus()'), mainSrc.indexOf('function syncOrb'));
    for (const s of ["'approval'", "'busy'", "'offline'", "'idle'"]) assert.ok(body.includes(s), '缺少状态 ' + s);
    assert.ok(!/!== 'ready'/.test(body), 'started/idle 阶段不该亮红点（启动瞬间必然不是 ready）');
    assert.ok(/clearTimeout\(orbTimer\)/.test(mainSrc), '球态定时器未清理');
    assert.ok(!/setInterval\(/.test(mainSrc), '主进程仍不得轮询（用递归 setTimeout 做低频状态对齐）');
  });

  section('3w. 迷你聊天窗：点球弹出小窗口聊天，与主窗口共用同一个会话');
  const ocSrc = read('main/orb-chat.js');
  const ocPreSrc = read('preload/orb-chat-preload.js');
  const ocHtmlSrc = read('renderer/orb-chat.html');
  const ocCssSrc = read('renderer/orb-chat.css');
  const ocJsSrc = read('renderer/orb-chat.js');

  t('小窗：透明无边框 + 可拖拉尺寸 + 置顶，沙箱与主窗口同等级', () => {
    for (const re of [/transparent:\s*true/, /frame:\s*false/, /alwaysOnTop:\s*true/, /acceptFirstMouse:\s*true/, /resizable:\s*true/]) {
      assert.ok(re.test(ocSrc), '缺少窗口参数 ' + re);
    }
    const from = ocSrc.indexOf('webPreferences');
    const block = ocSrc.slice(from, from + 460);
    assert.ok(/sandbox:\s*true/.test(block), '小窗未开 sandbox');
    assert.ok(/contextIsolation:\s*true/.test(block), '小窗未开 contextIsolation');
    assert.ok(/nodeIntegration:\s*false/.test(block), '小窗不得开 nodeIntegration');
    assert.ok(/orb-chat-preload\.js/.test(block), '小窗应加载 preload/orb-chat-preload.js');
    assert.ok(!/'preload', 'preload\.js'\)/.test(block), '小窗不得复用主 preload（会拿到 CLI / 看板 / 终端全套 IPC）');
  });

  t('小窗 preload 只开聊天与开关窗动作，通道全在 orbchat: 前缀', () => {
    const keys = uniq(collect(ocPreSrc, /^\s{2}([A-Za-z_$][\w$]*)\s*:/gm));
    assert.deepStrictEqual(keys, [
      'abort', 'approve', 'bootstrap', 'close', 'draft', 'drag', 'dragEnd', 'expand', 'listModels', 'listSessions',
      'onApproval', 'onApprovalResolved', 'onEvent', 'onFocus', 'onState', 'onSync',
      'selectSession', 'send', 'setModel',
    ], '暴露面变化：' + keys.join(', '));
    assert.ok(!/exposeInMainWorld\('hermesAPI'/.test(ocPreSrc), '不得覆盖主窗口的 API');
    assert.ok(!/'hermes:/.test(ocPreSrc), '小窗不得直接触碰 hermes:* 通道');
    const calls = [
      ...uniq(collect(ocPreSrc, /ipcRenderer\.invoke\('([^']+)'/g)),
      ...uniq(collect(ocPreSrc, /ipcRenderer\.send\('([^']+)'/g)),
    ];
    const handled = [
      ...uniq(collect(ocSrc, /handle\('([^']+)'/g)),
      ...uniq(collect(ocSrc, /ipcMain\.on\('([^']+)'/g)),
    ];
    const orphan = calls.filter((c) => !handled.includes(c));
    assert.deepStrictEqual(orphan, [], '主进程未接：' + orphan.join(', '));
  });

  t('小窗与球页面同等级 CSP，且每个 class 都有样式规则', () => {
    const csp = (ocHtmlSrc.match(/Content-Security-Policy[^>]*content="([^"]+)"/) || [])[1] || '';
    assert.ok(csp, 'orb-chat.html 缺少 CSP meta');
    for (const d of ["default-src 'self'", "base-uri 'none'", "object-src 'none'", "connect-src 'none'"]) {
      assert.ok(csp.includes(d), 'CSP 缺少 ' + d);
    }
    assert.ok(!/'unsafe-eval'/.test(csp), 'CSP 不应允许 unsafe-eval');
    const classes = uniq(collect(ocHtmlSrc, /class="([^"]+)"/g).flatMap((c) => c.split(/\s+/)).filter(Boolean));
    const missing = classes.filter((c) => !ocCssSrc.includes('.' + c));
    assert.deepStrictEqual(missing, [], 'CSS 缺少：' + missing.join(', '));
  });

  t('点球只开关小窗，绝不恢复主窗口', () => {
    const body = mainSrc.slice(mainSrc.indexOf('function toggleOrbChat'), mainSrc.indexOf('function leaveOrb'));
    assert.ok(/isOpen\(\)/.test(body) && /\.close\(\)/.test(body) && /\.open\(\)/.test(body), '点球应 toggle 小窗');
    assert.ok(!/mainWindow\.(show|focus)/.test(body), '点球不得恢复主窗口（那是右键菜单的事）');
    assert.ok(/onClick:\s*toggleOrbChat/.test(mainSrc), '球窗口未接 onClick');
    assert.ok(/orb\.click\(\)/.test(orbJsSrc), '球渲染层点击应走 orb.click()');
    assert.ok(!/orb\.restore\(\)/.test(orbJsSrc), '球渲染层不应再直接 restore 主窗口');
    assert.ok(/onRestore:\s*leaveOrb/.test(mainSrc), '球右键菜单仍要能回主窗口');
  });

  t('小窗与主窗口共用同一个 chat tab，事件双投且不串页签', () => {
    assert.strictEqual(collect(mainSrc, /chat\.submit\(/g).length, 1,
      'chat.submit 只应有一处（submitTurn）：否则 busyTurns / 球态 / 事件投递会分叉');
    assert.ok(/function submitTurn\(tabId, payload\)/.test(mainSrc), '缺少统一的 submitTurn');
    assert.ok(/return submitTurn\(p\.tabId, p\)/.test(mainSrc), 'hermes:send 未走 submitTurn');
    assert.ok(/submitTurn\(tabId, \{ query: text/.test(mainSrc), '小窗发送未走 submitTurn');
    assert.ok(/if \(!orbCtx \|\| !orbCtx\.tabId\)/.test(mainSrc), '小窗发送必须绑定主窗口上报的 tabId');
    assert.ok(/function fanoutEvent\(tabId, evt\)/.test(mainSrc), '缺少事件双投');
    assert.ok(/orbChat\.pushEvent\(evt\)/.test(mainSrc), '事件未推给小窗');
    assert.ok(/orbCtx\.tabId === tabId/.test(mainSrc), '小窗只应收到自己 tab 的事件');
  });

  t('主窗口节流上报会话上下文，小窗据此渲染最近对话', () => {
    assert.ok(/function publishOrbContext\(\)/.test(appSrc), '渲染层缺少上下文上报');
    assert.ok(/api\.orbContext\(\{/.test(appSrc) && /tabId: tab\.id/.test(appSrc), '上报缺少 tabId');
    assert.ok(/\[\.\.\.\(|slice\(-14\)/.test(appSrc), '上报应只带最近十几条，不要把整段会话塞进 IPC');
    assert.ok(/ipcMain\.on\('orb:context'/.test(mainSrc), '主进程未接收上下文');
    assert.ok(/event\.sender !== mainWindow\.webContents/.test(mainSrc), '上下文未校验来源');
    assert.ok(/safeSend\('orb:user-message'/.test(mainSrc), '小窗发的消息未回灌主窗口');
    assert.ok(/api\.onOrbUserMessage/.test(appSrc), '主窗口未订阅回灌');
  });

  t('审批两侧都能表态，任一侧表决后另一侧立刻收口', () => {
    assert.ok(/function respondApproval\(/.test(mainSrc), '缺少统一的审批表态入口');
    assert.ok(/safeSend\('orb:approval-resolved'/.test(mainSrc), '未广播给主窗口');
    assert.ok(/orbChat\.pushApprovalResolved/.test(mainSrc), '未广播给小窗');
    assert.ok(/orbChat\.pushApproval\(req\)/.test(mainSrc), '审批未推给小窗');
    assert.ok(/onOrbApprovalResolved/.test(appSrc) && /it\.choice/.test(appSrc), '主窗口未把卡片收口');
    assert.ok(/orbchat:approve/.test(ocSrc) && /onApprovalResolved/.test(ocJsSrc), '小窗未处理审批');
  });

  t('小窗渲染只用 textContent，模型输出不可能变成可执行 HTML', () => {
    assert.ok(!/innerHTML/.test(ocJsSrc), '小窗渲染层不得用 innerHTML');
    assert.ok(/textContent/.test(ocJsSrc), '应使用 textContent 落地文本');
    assert.ok(!/eval\(|new Function/.test(ocJsSrc), '不得动态求值');
  });

  t('拖动球 / 收起小窗 / 回主窗口三条路径各自独立', () => {
    assert.ok(/if \(opts\.onDragStart\) opts\.onDragStart\(\)/.test(orbSrc), '拖动球未先收起小窗');
    assert.ok(/onDragStart:\s*\(\) => \{ if \(orbChat\) orbChat\.close\(\); \}/.test(mainSrc), '主进程未接 onDragStart');
    assert.ok(/onExpand:\s*\(\) => leaveOrb\(\)/.test(mainSrc), '小窗「在主窗口打开」未接回主窗');
    assert.ok(/api\.close\(\)/.test(ocJsSrc) && /api\.expand\(\)/.test(ocJsSrc), '小窗未绑定收起 / 打开主窗');
    assert.ok(/win\.hide\(\)/.test(ocSrc), 'close 应 hide 而不是 destroy（重开要秒开）');
    assert.ok(/if \(orbChat\) \{ orbChat\.destroy\(\); orbChat = null; \}/.test(mainSrc), 'will-quit 未释放小窗');
  });

  t('草稿只留在主进程内存里：不落盘、不进日志', () => {
    assert.ok(/draft = String\(text == null \? '' : text\)\.slice\(0, DRAFT_MAX\)/.test(ocSrc), '草稿未截断保存');
    assert.ok(!/writeFileSync/.test(ocSrc), '小窗服务不得写盘');
    assert.ok(/orbchat:draft/.test(ocPreSrc), '渲染层未上报草稿');
  });

  t('用户拖过小窗之后不会被拽回球边（只有球自己动了才重新贴靠）', () => {
    assert.ok(/placedAnchor/.test(ocSrc), '缺少锚点记忆：每次点开都会把面板拽回球旁边');
    assert.ok(/const anchorMoved = !placedAnchor \|\|/.test(ocSrc), '未比较球是否移动过');
    assert.ok(/if \(anchorMoved\) place\(\); else clampIntoView\(\)/.test(ocSrc), '球未动时应保留用户摆的位置');
    assert.ok(/getDisplayMatching\(b\)\.workArea/.test(ocSrc), '保留位置时仍要收进可见区（换显示器后能找回来）');
  });

  section('3x. 圆球设计系统：球面体积、状态信号去重、球↔小窗连接闭环、无障碍');

  t('球面是「有体积的球」：多层渐变 + 顶部镜面高光 + 底部反光', () => {
    const ball = (orbCssSrc.match(/\.orb-ball\s*\{[^}]*\}/) || [])[0] || '';
    assert.ok((ball.match(/radial-gradient\(/g) || []).length >= 2, '球面缺少明暗过渡与镜面光斑两层渐变');
    assert.ok(/inset 0 -7px/.test(ball) || /inset 0 -/.test(ball), '球面下沿缺内暗边');
    assert.ok(/\.orb-ball::before/.test(orbCssSrc), '缺少顶部弧形高光');
    assert.ok(/\.orb-ball::after/.test(orbCssSrc), '缺少底部环境反光');
  });

  t('每个状态只有一个主视觉信号，不再出现「弧+点」「徽标+点」重复', () => {
    assert.ok(!/body\[data-state="busy"\][^{]*\.orb-dot/.test(orbCssSrc), 'busy 不应再点亮右下角状态点（已有外弧）');
    assert.ok(!/body\[data-state="approval"\][^{]*\.orb-dot/.test(orbCssSrc), 'approval 不应再点亮右下角状态点（已有数字徽标）');
    assert.ok(/body\[data-state="offline"\] \.orb-dot\s*\{/.test(orbCssSrc), 'offline 必须保留状态点');
    assert.ok(/body\[data-state="busy"\] \.orb-ring\s*\{/.test(orbCssSrc), 'busy 必须保留旋转弧');
    assert.ok(/\.orb-badge\s*\{[^}]*border-radius: 9px/.test(orbCssSrc), 'approval 徽标仍应是圆形胶囊');
  });

  t('点球展开小窗时球亮内环，收起后灭：open 态只在主进程推导', () => {
    assert.ok(/body\[data-open="true"\] \.orb-halo\s*\{/.test(orbCssSrc), '缺少展开态内环');
    assert.ok(/body\[data-open="true"\] \.orb-letter/.test(orbCssSrc), '展开态字标未提亮');
    assert.ok(/function orbSnapshot\(\)/.test(mainSrc), '主进程缺少带 open 的状态快照');
    assert.ok(/open: !!\(orbChat && orbChat\.isOpen\(\)\)/.test(mainSrc), 'open 必须由小窗真实可见性推导');
    assert.ok(/orb\.show\(orbSnapshot\(\)\)/.test(mainSrc) && /orb\.setStatus\(orbSnapshot\(\)\)/.test(mainSrc), '球的两个入口都要带 open');
    assert.ok(/dataset\.open = open \? 'true' : 'false'/.test(orbJsSrc), '球渲染层未消费 open');
  });

  t('开/关小窗的任何路径都会回推球态（点球 / Esc / × / 拖球 / 展开）', () => {
    assert.ok(/onVisibilityChange:\s*\(\) => syncOrb\(\)/.test(mainSrc), '主进程未接可见性变化');
    assert.ok((ocSrc.match(/opts\.onVisibilityChange\(\)/g) || []).length === 2, 'open 与 close 都必须回推一次');
    assert.ok(/onDragStart:\s*\(\) => \{ if \(orbChat\) orbChat\.close\(\); \}/.test(mainSrc), '拖球收窗路径被改动');
  });

  t('小窗按实时方位显示朝球一侧的连接轨，圆标与桌面球同为圆形', () => {
    assert.ok(/class="oc-rail"/.test(ocHtmlSrc), '缺少连接轨节点');
    assert.ok(/body\[data-side="right"\] \.oc-rail/.test(ocCssSrc) && /body\[data-side="left"\] \.oc-rail/.test(ocCssSrc), '连接轨缺少左右两侧规则');
    assert.ok(/function sideOfBall\(\)/.test(ocSrc) && /side: sideOfBall\(\)/.test(ocSrc), '主进程未把方位带进上下文');
    assert.ok(/function applySide\(/.test(ocJsSrc) && /dataset\.side/.test(ocJsSrc), '渲染层未消费方位');
    for (const cls of ['oc-glyph', 'oc-empty-mark']) {
      const block = (ocCssSrc.match(new RegExp('\\.' + cls + '\\s*\\{[^}]*\\}')) || [])[0] || '';
      assert.ok(/border-radius:\s*50%/.test(block), cls + ' 必须是圆形（与桌面球同几何）');
    }
  });

  t('聚焦不是校验错误：边框保持中性，只给品牌色柔光', () => {
    const block = (ocCssSrc.match(/\.oc-composer:focus-within\s*\{[^}]*\}/) || [])[0] || '';
    assert.ok(!/var\(--accent\)/.test(block), 'focus 不得用警示色 --accent（会被读成输入校验失败）');
    assert.ok(/var\(--blue\)/.test(block), 'focus 应使用品牌色 --blue');
    assert.ok(/var\(--line-2\)/.test(block), 'focus 时边框颜色应保持不变');
    assert.ok(/\.oc-input:focus-visible/.test(ocCssSrc), 'HUD 输入框应显式抑制默认 focus-visible 描边');
  });

  t('HUD 输入框支持 Option+Shift+J（KeyJ）直接回到主窗口，主窗口内 Option+Shift+H 最小化收球', () => {
    assert.ok(/function isExpandShortcut/.test(ocJsSrc), '缺少 Option+Shift+J 判定函数');
    assert.ok(/event\.altKey[\s\S]{0,80}event\.shiftKey[\s\S]{0,120}KeyJ/.test(ocJsSrc),
      'macOS Option+Shift+J 会产生死键字符，必须用 event.code === KeyJ 匹配');
    assert.ok(/isExpandShortcut\(event\)[\s\S]{0,120}api\.expand\(\)/.test(ocJsSrc),
      '命中 Option+Shift+J 时未调用 api.expand() 回到主窗');
    const toggleBody = mainSrc.slice(mainSrc.indexOf('function toggleOrbChat'), mainSrc.indexOf('function leaveOrb'));
    assert.ok(/mainWindow\.isVisible\(\)\s*&&\s*mainWindow\.isFocused\(\)[\s\S]{0,60}enterOrb\(\)/.test(toggleBody),
      '主窗口聚焦时按 Option+Shift+H 应调用 enterOrb() 最小化收起');
    assert.ok(/e\.code === 'KeyH'[\s\S]{0,160}api\.enterOrb\(\)/.test(appSrc),
      '主窗口渲染层应保底监听 Option+Shift+H（KeyH）并调用 api.enterOrb()');
  });

  t('球对辅助技术可读：aria-pressed / 动态标签 / 状态播报 / 减少动态效果', () => {
    assert.ok(/aria-pressed="false"/.test(orbHtmlSrc) && /aria-live="polite"/.test(orbHtmlSrc), '缺少按钮按下态或状态播报');
    assert.ok(/class="orb-sr"/.test(orbHtmlSrc) && /\.orb-sr\s*\{/.test(orbCssSrc), '播报节点必须视觉隐藏且有样式规则');
    assert.ok(/setAttribute\('aria-pressed'/.test(orbJsSrc) && /setAttribute\('aria-label'/.test(orbJsSrc), '开合时未更新按钮语义');
    assert.ok(/STATE_TEXT/.test(orbJsSrc) && /live\.textContent/.test(orbJsSrc), '状态变化未播报');
    const reduced = (orbCssSrc.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/) || [])[1] || '';
    assert.ok(/\.orb-halo/.test(reduced) && /\.orb-ring/.test(reduced), '减少动态效果未覆盖新增的内环与旋转弧');
  });

  section('3y. 全局快捷键模式：app 级入口成对注册、只写 userData（菜单栏托盘已按用户要求移除）');
  const accessSrc = read('main/orb-access.js');
  const prefSrc = read('main/orb-prefs.js');
  const buildYml = read('electron-builder.yml');
  /** 注释里会写「绝不碰 ~/.hermes」这类排障说明，负向断言必须只看代码 */
  const accessCode = stripComments(accessSrc);
  const prefCode = stripComments(prefSrc);
  const mainCode = stripComments(mainSrc);

  t('快捷键只存在于主进程，两个小窗的 preload 暴露面一行未动', () => {
    assert.ok(/require\('electron'\)/.test(accessCode), '快捷键模块应只在主进程加载');
    assert.ok(!/contextBridge|ipcRenderer|ipcMain/.test(accessCode), '不得给快捷键开 IPC 通道');
    assert.ok(!/require\('electron'\)/.test(prefCode), '偏好模块必须能在纯 Node 单测里直接 require');
    for (const src of [preloadSrc, orbPreSrc, ocPreSrc]) {
      assert.ok(!/globalShortcut|new Tray\(|contextBridge\.exposeInMainWorld\('orbTray'/.test(src),
        'renderer / preload 不得拿到托盘或全局快捷键能力');
    }
  });

  t('全局快捷键只注册一条，关闭开关与退出时都注销', () => {
    assert.strictEqual((accessCode.match(/globalShortcut\.register\(/g) || []).length, 1);
    assert.ok(/globalShortcut\.register\(ACCELERATOR,/.test(accessCode));
    assert.ok(/Alt\+Shift\+H/.test(accessCode), '快捷键必须是不会和普通打字抢的三键组合');
    assert.ok((accessCode.match(/globalShortcut\.unregister\(/g) || []).length >= 2, '注销路径不完整');
    assert.ok(!/globalShortcut/.test(mainCode), '快捷键注册必须集中在 orb-access.js，不能散进 main.js');
  });

  t('菜单栏托盘已整体移除：不再 new Tray、不再有托盘菜单、图标资源同步删除', () => {
    for (const [name, src] of [['main.js', mainCode], ['orb.js', stripComments(orbSrc)], ['orb-access.js', accessCode]]) {
      assert.ok(!/\bnew Tray\b/.test(src), name + ' 仍在创建菜单栏托盘图标');
      assert.ok(!/setContextMenu|popUpContextMenu/.test(src), name + ' 仍在维护托盘上下文菜单');
      assert.ok(!/setToolTip/.test(src), name + ' 仍在写托盘 tooltip');
    }
    assert.ok(!fs.existsSync(path.join(ROOT, 'renderer', 'orb-tray.png')), '托盘图标应随托盘一起删除');
    assert.ok(!fs.existsSync(path.join(ROOT, 'renderer', 'orb-tray@2x.png')));
    assert.ok(!mainSrc.includes('orb-tray'), 'main.js 不得再引用已删除的托盘模块');
    assert.ok(mainSrc.includes("require('./orb-access')"), '主进程必须接上新的快捷键模块');
    assert.ok(buildYml.includes('renderer/**/*'), '渲染层资源仍在打包白名单里（球 / 小窗靠它）');
  });

  t('模式偏好只写 userData/orb-prefs.json，不碰 CLI 配置 / ~/.hermes', () => {
    assert.ok(/orb-prefs\.json/.test(prefCode));
    assert.ok(/fs\.writeFileSync\(prefsPath\(userDataDir\)/.test(prefCode));
    assert.ok(!/\.hermes|config\.yaml|HERMES_HOME|current/.test(prefCode));
    assert.ok(!/\.hermes|config\.yaml|HERMES_HOME/.test(accessCode));
    assert.ok(/MODES = \['always', 'hotkey'\]/.test(prefCode), '只认两个枚举模式');
  });

  t('主进程在 whenReady 之后只建一次快捷键，退出时成对释放', () => {
    assert.ok(/const \{ createOrbAccess, ACCEL_LABEL \} = require\('\.\/orb-access'\)/.test(mainSrc));
    assert.ok(/app\.whenReady\(\)\.then\(\(\) => \{[\s\S]{0,700}orbAccess = createOrbAccess\(/.test(mainSrc));
    assert.ok(/if \(orbAccess\) \{ orbAccess\.destroy\(\); orbAccess = null; \}/.test(mainSrc));
    assert.ok(/onHotkey: \(\) => toggleOrbChat\(\)/.test(mainSrc));
    assert.ok(/onModeChange: \(mode\) => applyOrbMode\(mode\)/.test(mainSrc));
  });

  t('hotkey 模式下球不常驻桌面，唤起小窗才出现，收起即隐去', () => {
    assert.ok(/orbActive = true/.test(mainSrc) && /orbActive = false/.test(mainSrc));
    assert.ok(/if \(orbAccess && orbAccess\.prefs\(\)\.mode === 'hotkey'\) o\.hide\(\);/.test(mainSrc));
    assert.ok(/else orb\.show\(orbSnapshot\(\)\)/.test(mainSrc), 'always 模式必须保持原有常驻行为');
    assert.ok(/function revealBallForChat\(\)/.test(mainSrc));
    assert.ok(/revealBallForChat\(\);[\s\S]{0,140}const ok = oc\.open\(\)/.test(mainSrc));
    assert.ok(/!chatOpen && \(hotkeyOnly \|\| !orbActive\)/.test(mainSrc),
      '球只在「主窗口已收起」或「小窗正开着」时允许留在桌面');
    const hideBody = mainSrc.slice(mainSrc.indexOf('const chatOpen'), mainSrc.indexOf('function pushOrbChatRunning'));
    assert.ok(/orb\.hide\(\)/.test(hideBody));
    assert.ok(/if \(!orbActive\) return;/.test(mainSrc), '球隐去时低频状态对齐不能停摆');
  });

  t('hotkey 模式点 Dock / 再次打开 app 也能找回主窗口', () => {
    const activate = mainSrc.slice(mainSrc.indexOf("app.on('activate'"), mainSrc.indexOf('// 显示器分辨率'));
    assert.ok(/orbActive/.test(activate) && /!mainWindow\.isVisible\(\)/.test(activate));
    assert.ok(/leaveOrb\(\)/.test(activate));
    assert.ok(/restoreMain = leaveOrb/.test(mainSrc));
  });

  t('球右键菜单是模式 / 快捷键的唯一可视化入口，且留了隐藏球的入口', () => {
    assert.ok(/常驻小圆球/.test(orbSrc) && /仅快捷键唤起/.test(orbSrc));
    assert.ok(/全局快捷键 \$\{shortcut\}/.test(orbSrc) && /隐藏小圆球/.test(orbSrc));
    assert.ok(/opts\.onSetMode/.test(orbSrc) && /opts\.onSetHotkey/.test(orbSrc));
    assert.ok(/getPrefs: \(\) => \(orbAccess \? orbAccess\.prefs\(\)/.test(mainSrc));
    assert.ok(/orb-prefs/.test(accessSrc), '模式偏好仍由主进程统一持有');
  });

  section('3z. 连接轨运行中呼吸：只认主进程回合态、减少动态效果有降级');

  t('连接轨只在主进程下发 running=true 时呼吸，走既有 orbchat:state 通道', () => {
    assert.ok(/data-running="false"/.test(ocHtmlSrc), 'HTML 要有静态初始态，避免首帧闪一下');
    assert.ok(/body\[data-running="true"\] \.oc-rail\s*\{/.test(ocCssSrc));
    assert.ok(/@keyframes oc-rail-breathe/.test(ocCssSrc));
    const kf = (ocCssSrc.match(/@keyframes oc-rail-breathe\s*\{[\s\S]*?\n\}/) || [])[0] || '';
    assert.ok(/translateY\(-50%\)/.test(kf), '动画里必须保留垂直居中');
    assert.ok(/opacity:/.test(kf) && /scaleY\(/.test(kf), '呼吸要有明暗与伸缩两个维度');
    assert.ok(!/body\[data-running="false"\][^{]*animation/.test(ocCssSrc), '空闲态不得呼吸');
    assert.ok(/function applyTurnState\(/.test(ocJsSrc));
    assert.strictEqual((ocJsSrc.match(/dataset\.running\s*=/g) || []).length, 1, '回合态只能有一个写入口');
    for (const call of ['applyTurnState(S.running)', 'applyTurnState(p.running)', 'applyTurnState(r.running)']) {
      assert.ok(ocJsSrc.includes(call), '缺少主进程快照消费点：' + call);
    }
    const evtBody = ocJsSrc.slice(ocJsSrc.indexOf('function onEvent'), ocJsSrc.indexOf('/* ---------------- 发送'));
    assert.ok(!/dataset\.running|applyTurnState/.test(evtBody), '不得根据本地事件流自造回合态');
    assert.ok(/running: isOrbTabBusy\(\)/.test(mainSrc) && /busyByTab/.test(mainSrc), '主进程快照必须按聚焦页签统计真实在途回合数');
    assert.ok(/function pushOrbChatRunning\(/.test(mainSrc) && /pushOrbChatRunning\(true\)/.test(mainSrc));
    assert.ok(/orbchat:state/.test(ocPreSrc) && /pushState/.test(ocSrc), '不新增 IPC 通道');
  });

  t('打开面板后光标直接落在输入框：点球 / ⌥⇧H 就能打字', () => {
    assert.ok(/onFocus: \(fn\) => on\('orbchat:focus'/.test(ocPreSrc), 'preload 未暴露 focus 订阅');
    assert.ok(/push\('orbchat:focus', \{\}\)/.test(ocSrc), 'open() 未推送 focus');
    assert.ok(/'orbchat:focus'/.test(ocSrc), 'focus 通道不在 PUSHABLE 白名单里会被静默丢弃');
    assert.ok(/did-finish-load[\s\S]{0,420}orbchat:focus/.test(ocSrc), '首次加载要补一次 focus');
    assert.ok(/api\.onFocus\(/.test(ocJsSrc), '渲染层未订阅 focus');
    const body = ocJsSrc.slice(ocJsSrc.indexOf('api.onFocus('), ocJsSrc.indexOf('api.onSync('));
    assert.ok(/els\.input\.focus\(\)/.test(body), '订阅里必须真的调用 input.focus()');
    assert.ok(/setSelectionRange\(n, n\)/.test(body), '插入点应落在草稿末尾（不能全选覆盖）');
  });

  t('减少动态效果：呼吸停转但保留一条完整可读的静态轨', () => {
    const reduced = (ocCssSrc.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/) || [])[1] || '';
    assert.ok(/body\[data-running="true"\] \.oc-rail/.test(reduced));
    assert.ok(/animation: none !important/.test(reduced),
      '通配符把动画压成 0.001ms 会把轨冻在最暗最短那帧，必须显式停转');
    assert.ok(/opacity: 1/.test(reduced));
  });

  t('README 同步：两种模式 / 快捷键 / 呼吸语义都要写清', () => {
    assert.ok(readmeSrc.includes('仅快捷键唤起'));
    assert.ok(readmeSrc.includes('Alt+Shift+H') || readmeSrc.includes('⌥⇧H'));
    assert.ok(readmeSrc.includes('呼吸'));
    assert.ok(readmeSrc.includes('orb-prefs.json'));
  });

  section('3aa. 小球拖动坐标：实机复现「一拖飞到左上角」后的防回归');

  /** 在零依赖沙箱里真跑一遍 renderer/orb.js，捕获它发给主进程的坐标。
   *  静态正则只能查「有没有 pointermove」，查不出公式写反；必须做数值断言。 */
  function makeOrbSandbox() {
    const sent = [];
    const handlers = {};
    const ball = {
      classList: { add() {}, remove() {} },
      addEventListener(type, fn) { (handlers[type] || (handlers[type] = [])).push(fn); },
      setPointerCapture() {}, releasePointerCapture() {}, setAttribute() {},
    };
    const nodes = { 'orb-ball': ball, 'orb-badge': {}, 'orb-live': {} };
    let raf = null;
    let now = 0;
    const sandbox = {
      window: {
        orbAPI: {
          drag: (x, y) => sent.push({ drag: [x, y] }),
          dragEnd: () => sent.push('dragEnd'),
          click: () => sent.push('click'),
          restore: () => sent.push('restore'),
          menu: () => sent.push('menu'),
          onStatus: () => () => {},
        },
      },
      document: {
        body: { dataset: {} },
        getElementById: (id) => nodes[id] || {},
        addEventListener() {},
      },
      performance: { now: () => now },
      requestAnimationFrame: (cb) => { raf = cb; return 1; },
      cancelAnimationFrame: () => { raf = null; },
      console,
    };
    vm.createContext(sandbox);
    vm.runInContext(orbJsSrc, sandbox, { filename: 'renderer/orb.js' });
    const fire = (type, o) => {
      const ev = Object.assign({ type, button: 0, pointerId: 1, preventDefault() {} }, o);
      for (const fn of handlers[type] || []) fn(ev);
    };
    const flushRaf = () => { const cb = raf; raf = null; if (cb) cb(); };
    return { sent, fire, flushRaf, setNow: (v) => { now = v; } };
  }

  t('拖动 100px：发给主进程的是「窗口原点 + 指针位移」，不是 screenX - 窗口原点', () => {
    const s = makeOrbSandbox();
    const W = { x: 1588, y: 651 };   // 球在屏幕右侧，旧公式在这里会算出 x=126
    s.fire('pointerdown', { screenX: W.x + 26, screenY: W.y + 26, clientX: 26, clientY: 26 });
    s.fire('pointermove', { screenX: W.x + 126, screenY: W.y + 26, clientX: 126, clientY: 26 });
    s.flushRaf();
    assert.deepStrictEqual(s.sent, [{ drag: [W.x + 100, W.y] }],
      '球会飞到屏幕左上角：x 被算成了 clientX 量级');
  });

  t('窗口跟随移动后继续拖：clientX 随窗口变化也不产生累积漂移', () => {
    const s = makeOrbSandbox();
    const W = { x: 1588, y: 651 };
    s.fire('pointerdown', { screenX: W.x + 26, screenY: W.y + 26, clientX: 26, clientY: 26 });
    s.fire('pointermove', { screenX: W.x + 126, screenY: W.y + 26, clientX: 126, clientY: 26 });
    s.flushRaf();
    // 窗口已跟上，指针回到窗口内原抓取点（clientX 变回 26），再物理右移 100px
    s.fire('pointermove', { screenX: W.x + 226, screenY: W.y + 26, clientX: 26, clientY: 26 });
    s.flushRaf();
    assert.deepStrictEqual(s.sent, [
      { drag: [W.x + 100, W.y] },
      { drag: [W.x + 200, W.y] },
    ]);
  });

  t('手抖 2px 仍是点击；长按不动不算点击；pointercancel 不得误弹小窗', () => {
    const tap = makeOrbSandbox();
    tap.fire('pointerdown', { screenX: 1614, screenY: 677, clientX: 26, clientY: 26 });
    tap.fire('pointermove', { screenX: 1616, screenY: 677, clientX: 28, clientY: 26 });
    tap.fire('pointerup', { screenX: 1616, screenY: 677, clientX: 28, clientY: 26 });
    assert.deepStrictEqual(tap.sent, ['click'], '轻微位移不应注册 rAF / 发 drag');

    const hold = makeOrbSandbox();
    hold.fire('pointerdown', { screenX: 1614, screenY: 677, clientX: 26, clientY: 26 });
    hold.setNow(400);
    hold.fire('pointerup', { screenX: 1614, screenY: 677, clientX: 26, clientY: 26 });
    assert.deepStrictEqual(hold.sent, ['dragEnd'], '长按不应触发 click');

    const cancel = makeOrbSandbox();
    cancel.fire('pointerdown', { screenX: 1614, screenY: 677, clientX: 26, clientY: 26 });
    cancel.fire('pointercancel', {});
    assert.deepStrictEqual(cancel.sent, ['dragEnd'], '缺屏幕坐标的 pointercancel 不能被当成点击');
  });

  t('主进程：跨屏按球心选屏、一次拖动只收一次小窗、dragend 立即落盘', () => {
    assert.ok(!/press\.offX|event\.screenX\s*-\s*press\.offX/.test(orbJsSrc), '旧的错误公式又回来了');
    assert.ok(/press\.winX \+ \(event\.screenX - press\.sx\)/.test(orbJsSrc), '缺少增量式坐标');
    assert.ok(/screen\.getAllDisplays\(\)/.test(orbSrc) && /width: 1, height: 1/.test(orbSrc),
      '跨屏拖动必须按球心选屏，否则球会卡在屏幕边缘');
    assert.ok(/if \(!dragging\) \{[\s\S]{0,120}opts\.onDragStart\(\)/.test(orbSrc),
      '每帧 drag IPC 都会关一次小窗');
    assert.ok(/dragging = false;\s*savePos\(\)/.test(orbSrc), '拖动结束未复位标志并落盘');
    assert.ok(!orbSrc.includes('saveTimer'), '拖完立刻退出会丢位置：不能再等 400ms 节流');
    assert.ok(/function hide\(\) \{[\s\S]{0,80}dragging = false/.test(orbSrc),
      '拖动中途球被隐去时要复位标志');
  });

  t('README 同步：拖动坐标是增量式', () => {
    assert.ok(readmeSrc.includes('增量式') || readmeSrc.includes('拖动坐标'),
      'README 未记录拖动坐标语义');
  });

  section('3ab. 右侧 rail 宽度可调：方向、上限、键盘等价与 iframe 命中');

  const railVm = require('vm');
  const railJsSrc = read('renderer/rail-resize.js');

  /** 在零依赖沙箱里真跑一遍 renderer/rail-resize.js。
   *  静态正则查不出「方向写反 / 上限算错」，必须做数值断言。 */
  function makeRailSandbox(opts = {}) {
    const style = {
      props: {},
      setProperty(k, v) { this.props[k] = String(v); },
      getPropertyValue(k) { return this.props[k] || ''; },
    };
    const handlers = {};
    const handle = {
      attrs: {}, blurred: false,
      addEventListener(type, fn) { (handlers[type] || (handlers[type] = [])).push(fn); },
      setPointerCapture() {}, setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; }, blur() { this.blurred = true; },
    };
    const rail = {
      style,
      hidden: opts.hidden === true,
      getBoundingClientRect: () => ({ width: opts.railW === undefined ? 400 : opts.railW }),
    };
    const main = { getBoundingClientRect: () => ({ width: opts.mainW === undefined ? 643 : opts.mainW }) };
    const classes = new Set();
    const body = { classList: {
      add(c) { classes.add(c); }, remove(c) { classes.delete(c); }, has(c) { return classes.has(c); },
    } };
    const store = Object.assign({}, opts.store || {});
    const sandbox = {
      document: {
        getElementById: (id) => ({ rail, main, 'rail-resize': handle })[id] || null,
        body,
      },
      window: { addEventListener() {} },
      localStorage: {
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => { store[k] = String(v); },
      },
      MutationObserver: class { observe() {} },
      console,
    };
    railVm.createContext(sandbox);
    railVm.runInContext(railJsSrc, sandbox, { filename: 'renderer/rail-resize.js' });
    const fire = (type, o) => {
      const ev = Object.assign({
        button: 0, pointerId: 1, pointerType: 'mouse', clientX: 0,
        preventDefault() {}, stopPropagation() {},
      }, o || {});
      for (const fn of handlers[type] || []) fn(ev);
    };
    return {
      rail, handle, body, store, fire,
      width: () => parseFloat(style.props['--rail-w']) || 400,
    };
  }

  t('默认 400px；向左拖 100px = 面板变宽 100px（方向与左侧栏相反）', () => {
    const s = makeRailSandbox();
    assert.strictEqual(s.width(), 400, '默认宽度被改，破坏了定版几何');
    s.fire('pointerdown', { clientX: 900 });
    s.fire('pointermove', { clientX: 800 });
    assert.strictEqual(s.width(), 500, '方向写反，或又拿窗口原点当抓取偏移');
    assert.ok(s.body.classList.has('rail-resizing'), '拖拽期未锁定光标 / iframe');
    s.fire('pointerup', { clientX: 800 });
    assert.strictEqual(s.store['rail-width'], '500', '松开后没有落盘');
    assert.strictEqual(s.handle.getAttribute('aria-valuenow'), '500', 'aria 未同步');
    assert.ok(!s.body.classList.has('rail-resizing'), '拖拽结束后未解锁');
  });

  t('向右拖是变窄，且 280px 下限不会被穿透', () => {
    const s = makeRailSandbox();
    s.fire('pointerdown', { clientX: 900 });
    s.fire('pointermove', { clientX: 960 });
    assert.strictEqual(s.width(), 340);
    s.fire('pointermove', { clientX: 9000 });
    assert.strictEqual(s.width(), 280);
  });

  t('上限按主区留白实时收紧，不把聊天区挤没', () => {
    const s = makeRailSandbox({ railW: 400, mainW: 643 }); // 可用 1043 → 上限 623
    s.fire('pointerdown', { clientX: 900 });
    s.fire('pointermove', { clientX: -9000 });
    assert.strictEqual(s.width(), 623, '上限未扣掉主区最小宽度 420');
    assert.strictEqual(s.handle.getAttribute('aria-valuemax'), '623', 'aria 上限没跟着窗口变');
  });

  t('键盘与鼠标等价：←/→ ±16、Shift 加速、Home/End、Enter 与双击复位', () => {
    const s = makeRailSandbox();
    s.fire('keydown', { key: 'ArrowLeft' });
    assert.strictEqual(s.width(), 416);
    s.fire('keydown', { key: 'ArrowRight' });
    assert.strictEqual(s.width(), 400);
    s.fire('keydown', { key: 'ArrowLeft', shiftKey: true });
    assert.strictEqual(s.width(), 448);
    s.fire('keydown', { key: 'Home' });
    assert.strictEqual(s.width(), 280);
    s.fire('keydown', { key: 'End' });
    assert.strictEqual(s.width(), 623);
    s.fire('keydown', { key: 'Enter' });
    assert.strictEqual(s.width(), 400);
    s.fire('dblclick', {});
    assert.strictEqual(s.width(), 400);
    s.fire('keydown', { key: 'Escape' });
    assert.ok(s.handle.blurred, 'Esc 应只让手柄失焦，不冒泡关掉别的层');
  });

  t('偏好恢复：合法值生效、非法值回落、隐藏态不把偏好砍掉', () => {
    assert.strictEqual(makeRailSandbox({ store: { 'rail-width': '560' } }).width(), 560);
    assert.strictEqual(makeRailSandbox({ store: { 'rail-width': 'oops' } }).width(), 400);
    assert.strictEqual(makeRailSandbox({ hidden: true, store: { 'rail-width': '740' } }).width(), 740,
      '面板隐藏时量不到尺寸，不该按 0 宽度夹到下限');
  });

  t('触摸不抢滚动；pointercancel / lostpointercapture 都能收口', () => {
    const s = makeRailSandbox();
    s.fire('pointerdown', { pointerType: 'touch', clientX: 900 });
    s.fire('pointermove', { clientX: 800 });
    assert.strictEqual(s.width(), 400, '触摸按下不该启动拖拽');
    s.fire('pointerdown', { clientX: 900 });
    s.fire('pointercancel', {});
    assert.ok(!s.body.classList.has('rail-resizing'), '取消后仍锁着全局光标');
    assert.strictEqual(s.store['rail-width'], '400', '取消也要落盘当前值');
  });

  t('三层接线：手柄语义、CSS 变量、iframe 屏蔽、双主题与动效降级', () => {
    assert.ok(/id="rail-resize"[\s\S]{0,160}role="separator"/.test(htmlSrc), '手柄缺少 separator 语义');
    assert.ok(/id="rail-resize"[\s\S]{0,300}tabindex="0"/.test(htmlSrc), '手柄不可键盘聚焦');
    assert.ok(/<script src="rail-resize\.js"><\/script>/.test(htmlSrc), '增强层脚本没被引入');
    assert.ok(/#rail \{[\s\S]{0,240}width: var\(--rail-w, 400px\)/.test(cssSrc), '默认宽度必须仍是 400px');
    assert.ok(/#rail \{[\s\S]{0,240}position: relative/.test(cssSrc), '手柄缺少定位基准');
    assert.ok(/body\.rail-resizing iframe \{ pointer-events: none; \}/.test(cssSrc),
      'iframe 会吞掉跨文档 pointermove');
    assert.ok(/#rail-resize:focus-visible/.test(cssSrc), '键盘焦点不可见');
    assert.ok(/@media \(prefers-reduced-motion: reduce\)[\s\S]{0,220}#rail-resize::after/.test(cssSrc),
      '指示线缺少减少动态效果降级');
    const seg = cssSrc.slice(cssSrc.indexOf('#rail-resize {'), cssSrc.indexOf('.rail-head'));
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(seg), '新手柄样式引入硬编码颜色，深色主题会失配');
    assert.ok(!/rail\.style\.width/.test(railJsSrc), '增强层只该写 CSS 变量');
    assert.ok(/setPointerCapture/.test(railJsSrc) && /pointercancel/.test(railJsSrc), '缺少捕获 / 取消收口');
    assert.ok(/MIN_MAIN = 420/.test(railJsSrc), '主区最小宽度保护被去掉');
  });

  t('README 同步：方向、范围与主区留白都写清', () => {
    assert.ok(/rail-resize\.js/.test(readmeSrc) && /--rail-w/.test(readmeSrc), 'README 未记录增强层');
    assert.ok(/280–760px/.test(readmeSrc) && /420px/.test(readmeSrc), 'README 未记录范围与主区留白');
  });

};
