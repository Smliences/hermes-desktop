'use strict';
/** 3ac..3af, 4: 自绘下拉 / 看板拖拽数学 / 输入区改版与打包配置契约 */
module.exports = function runSuite(ctx) {
  const {
    fs, path, cp, vm, assert,
    ROOT, read, readTree, uniq, collect, stripComments, grabFn,
    MAIN_FILES, mainSrc, preloadSrc, KB_APP_FILES, kbAppSrc, appSrc, rkbApp,
    htmlSrc, htmlIds, CSS_FILES, cssSrc, kbCss, sessSrc, chatSrc, execSrc,
    orbSrc, orbHtmlSrc, orbCssSrc, orbJsSrc, orbPreSrc, readmeSrc,
    section, t,
  } = ctx;

  section('3ac. 品牌行 / 自绘下拉 / 球 Profile 菜单 / 受让人 / 终端已下线');
  const uiSelectSrc = read('renderer/ui-select.js');

  t('品牌行左沿对齐菜单，profile 胶囊不再绝对定位 / 不再被裁名字', () => {
    const brand = cssSrc.slice(cssSrc.indexOf('.sb-brand {'), cssSrc.indexOf('.sb-logo'));
    assert.ok(/justify-content:\s*flex-start/.test(brand), '品牌行仍是居中');
    assert.ok(!/translateX\(-20px\)/.test(brand), '居中偏移没去掉');
    assert.ok(/padding:\s*0 10px 10px 20px/.test(brand), 'logo 左沿未与菜单图标持平');
    assert.ok(/\.sb-wordmark\s*\{[\s\S]{0,140}min-width:\s*0/.test(cssSrc), '窄侧栏会挤掉胶囊');
    const chip = cssSrc.slice(cssSrc.indexOf('.pf-chip {'), cssSrc.indexOf('.pf-chip:hover'));
    assert.ok(!/position:\s*absolute/.test(chip) && !/right:\s*-14px/.test(chip), '胶囊仍挂在容器外侧');
    assert.ok(/margin-left:\s*auto/.test(chip) && /flex-shrink:\s*0/.test(chip), '胶囊没有推到右侧且可被压缩');
    assert.ok(/\.pf-name\s*\{[^}]*max-width:\s*72px/.test(cssSrc), 'profile 名又被压成 defa…');
  });

  t('下拉全部自绘：HTML 无原生 select / datalist，动态创建也走 hm-select', () => {
    assert.ok(!/<select\b/.test(htmlSrc), '还留着 macOS 原生 <select>');
    assert.ok(!/<select\b/.test(appSrc), '渲染层 JS 中还留着 macOS 原生 <select>');
    assert.ok(!/<datalist\b/.test(htmlSrc), '还留着原生 datalist 弹层');
    assert.ok(!/createElement\('select'\)/.test(appSrc), '设置页默认模型仍是原生下拉');
    assert.ok(/<script src="ui-select\.js"><\/script>[\s\S]{0,200}<script src="app\.js">/.test(htmlSrc),
      '组件脚本必须在 app.js 之前加载');
    assert.ok(/customElements\.define\('hm-select'/.test(uiSelectSrc));
    assert.ok(/txt\.textContent = it\.label/.test(uiSelectSrc), '候选文本必须走 textContent');
    assert.ok(/setOptions\(/.test(uiSelectSrc) && /reset\(\)/.test(uiSelectSrc));
    assert.ok(/hm-select/.test(appSrc) && /kbFillSelect/.test(appSrc));
    const usCss = cssSrc.slice(cssSrc.indexOf('.ui-select {'));
    assert.ok(usCss.includes('.us-pop') && usCss.includes(':focus-visible') && usCss.includes('var(--'));
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(usCss), '自绘下拉出现硬编码色，会破坏深色主题');
  });

  /** 最小 DOM stub：让 ui-select.js 的类能在零依赖沙箱里真跑一遍。 */
  function makeSelect() {
    class El {
      constructor(tag) {
        this.tagName = String(tag || 'div').toUpperCase();
        this.children = []; this.attrs = {}; this.style = {}; this.dataset = {};
        this.hidden = false; this._events = []; this._handlers = {}; this._classes = new Set();
        const self = this;
        this.classList = {
          add: (c) => self._classes.add(c), remove: (c) => self._classes.delete(c),
          contains: (c) => self._classes.has(c),
          toggle: (c, on) => { if (on) self._classes.add(c); else self._classes.delete(c); },
        };
      }
      set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
      get className() { return [...this._classes].join(' '); }
      set innerHTML(v) { if (v === '') this.children = []; }
      get innerHTML() { return ''; }
      appendChild(c) { this.children.push(c); return c; }
      append(...cs) { cs.forEach((c) => this.appendChild(c)); }
      replaceChildren() { this.children = []; }
      setAttribute(k, v) { this.attrs[k] = String(v); }
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); }
      removeAttribute(k) { delete this.attrs[k]; }
      addEventListener(type, fn) { (this._handlers[type] || (this._handlers[type] = [])).push(fn); }
      dispatchEvent(e) { this._events.push(e.type); for (const fn of this._handlers[e.type] || []) fn(e); }
      focus() {} blur() {} scrollIntoView() {}
      querySelectorAll(sel) { return sel === '.us-opt' ? this.children.filter((c) => c._classes.has('us-opt')) : []; }
      contains(node) { return node === this || this.children.includes(node); }
      getBoundingClientRect() { return { left: 10, top: 10, right: 110, bottom: 38, width: 100 }; }
      set textContent(v) { this._text = String(v); }
      get textContent() { return this._text || ''; }
      get scrollHeight() { return 120; }
    }
    const body = new El('body');
    const sandbox = {
      HTMLElement: El,
      customElements: { get: () => null, define: (_n, cls) => { sandbox.Cls = cls; } },
      document: { body, createElement: (tag) => new El(tag), addEventListener() {}, getElementById: () => null },
      window: { innerWidth: 1200, innerHeight: 800, addEventListener() {} },
      Event: class { constructor(type, o) { this.type = type; this.bubbles = !!(o && o.bubbles); } },
      Date, console,
    };
    vm.createContext(sandbox);
    vm.runInContext(uiSelectSrc, sandbox, { filename: 'renderer/ui-select.js' });
    const inst = new sandbox.Cls();
    inst.connectedCallback();
    return inst;
  }

  t('自绘下拉数值语义：占位项、value、change、reset、自由值', () => {
    const s = makeSelect();
    s.setOptions([{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }], '全部');
    assert.strictEqual(s.value, '');
    assert.strictEqual(s._label.textContent, '全部');
    s.value = 'b';
    assert.strictEqual(s._label.textContent, 'Beta');
    s._pick({ value: 'a' });
    assert.strictEqual(s.value, 'a');
    assert.ok(s._events.includes('change') && s._events.includes('input'), '表单收不到 change');
    s.reset();
    assert.strictEqual(s.value, '', 'reset 没回到默认项');
    s.value = 'custom-profile';
    assert.strictEqual(s._label.textContent, 'custom-profile', '自由值不能显示成空白');
    s.setOptions([{ value: 'x', label: 'X' }], '请选择');
    assert.strictEqual(s.value, '', '换候选后旧值必须失效');
  });

  t('终端整条链已下线：无 DOM / 无脚本 / 无 IPC / 无渲染层接线', () => {
    for (const s of ['id="term-pane"', 'id="term-out"', 'id="term-in"', 'id="term-mode"',
      'term-screen.js', 'data-rail="terminal"', 'id="btn-term-close"']) {
      assert.ok(!htmlSrc.includes(s), '终端 UI 残留：' + s);
    }
    for (const s of ['termCreate', 'termWrite', 'termResize', 'termKill', 'onTermData', 'onTermExit']) {
      assert.ok(!preloadSrc.includes(s), 'preload 仍暴露 ' + s);
      assert.ok(!appSrc.includes(s), '渲染层仍调用 ' + s);
    }
    for (const ch of ['term:create', 'term:write', 'term:resize', 'term:kill', 'term:data', 'term:exit']) {
      assert.ok(!mainSrc.includes("'" + ch + "'"), '主进程仍有通道 ' + ch);
    }
    assert.ok(!read('renderer/mock-bridge.js').includes('termCreate'), 'Demo 桥仍留终端桩');
    assert.ok(!cssSrc.includes('.term-out {') && !cssSrc.includes('#term-in {'), '终端样式没删干净');
  });

  t('看板新建任务：受让人是自绘下拉，候选只认磁盘上的真实 profile', () => {
    assert.ok(/<hm-select id="kb-f-assignee"/.test(htmlSrc), '受让人还是文本输入框');
    assert.ok(!/id="kb-f-assignee-list"/.test(htmlSrc), 'datalist 没删干净');
    assert.ok(/ap\.setOptions\(profiles\.map/.test(appSrc), '候选没有来自 kbProfileSet()');
    assert.ok(/placeholder="留空则不指派"/.test(htmlSrc));
    assert.ok(/assignee: \$\('#kb-f-assignee'\)\?\.value/.test(appSrc), '提交路径仍要读 .value');
    assert.ok(/addEventListener\('change', \(\) => kbSyncAssigneeHint\(\)\)/.test(appSrc));
  });

  t('球下拉：每个 profile 有二级会话菜单，多出来的收进「更多」', () => {
    assert.ok(/menuSections:\s*orbMenuSections/.test(mainSrc), '球菜单没接主进程数据源');
    assert.ok(/async function orbMenuSections/.test(mainSrc));
    assert.ok(/listSessions\(\{ limit: ORB_MORE_LIMIT, profileName: name \}\)/.test(mainSrc));
    assert.ok(/profile\.validName\(profileName\)/.test(sessSrc) && /profile\.exists\(profileName\)/.test(sessSrc),
      '其它 profile 的 db 路径必须白名单化');
    assert.ok(/ORB_RECENT = 5/.test(mainSrc) && /更多会话 \(\$\{more\.length\}\)/.test(mainSrc));
    assert.ok(/submenu: orbProfileSubmenu/.test(mainSrc) && /submenu: more\.map/.test(mainSrc));
    assert.ok(/await opts\.menuSections\(\)/.test(orbSrc), '球窗口没有等异步菜单数据');
    assert.ok(!/open-session|listSessions|profile:list|sessions:/.test(orbPreSrc),
      '球 preload 不该直接读会话 / profile 数据');
    assert.ok(/orb-caret/.test(orbHtmlSrc) && /\.orb-caret/.test(orbCssSrc), '没有可见的下拉入口');
    assert.ok(/ArrowDown/.test(orbJsSrc) && /orb\.menu\(\)/.test(orbJsSrc), '键盘无法打开下拉');
  });

  t('球菜单的会话意图复用主窗口既有 profile 链路，不另造状态机', () => {
    assert.ok(preloadSrc.includes('onOrbOpenSession:'));
    assert.ok(mainSrc.includes("safeSend('orb:open-session'"));
    assert.ok(/needsSwitch/.test(mainSrc) && /needsSwitch/.test(appSrc));
    assert.ok(appSrc.includes("sessionStorage.setItem('orb:open-session'"));
    assert.ok(/doSwitchProfile\(p\.profile\)/.test(appSrc), '切 profile 没走既有的重启后端链路');
    assert.strictEqual(collect(mainSrc, /chat\.submit\(/g).length, 1, '球菜单不得另开一条提交通道');
  });

  t('README 同步：自绘下拉、球菜单、右侧预览 / 看板双页签', () => {
    assert.ok(readmeSrc.includes('自绘下拉') || readmeSrc.includes('hm-select'));
    assert.ok(readmeSrc.includes('Profile 下拉') || readmeSrc.includes('最近会话'));
    assert.ok(readmeSrc.includes('看板'), 'README 未写右侧看板页签');
    assert.ok(!readmeSrc.includes('预览 | 终端'), 'README 仍写旧的双页签');
  });

  section('3ad. 看板拖拽：投放区几何恒定、幽灵不挡指针、边缘自动滚动');

  const dragSandbox = { __out: null };
  vm.createContext(dragSandbox);
  vm.runInContext(
    grabFn(kbAppSrc, 'kbGhostPos') + '\n' + grabFn(kbAppSrc, 'kbScrollVel')
    + '\n__out = { kbGhostPos: kbGhostPos, kbScrollVel: kbScrollVel };',
    dragSandbox,
    { filename: 'renderer/app.js#drag-math' }
  );
  const { kbGhostPos, kbScrollVel } = dragSandbox.__out;

  t('幽灵卡永远浮在指针上方（底边 < 指针 y），且四个角都被夹进视口', () => {
    const normal = kbGhostPos(500, 300, 240, 80, 1200, 800);
    assert.strictEqual(normal.left, 380, '水平未按指针居中');
    assert.ok(normal.top + 80 < 300 - 8, '幽灵盖住了指针，投放目标会被挡住');
    const plain = (o) => JSON.parse(JSON.stringify(o));   // vm 跨 realm 的字面量原型不同，先拍平
    assert.deepStrictEqual(plain(kbGhostPos(4, 4, 240, 80, 1200, 800)), { left: 8, top: 8 }, '左上未夹进视口');
    const br = kbGhostPos(1198, 798, 240, 80, 1200, 800);
    assert.ok(br.left <= 1200 - 240 - 8 && br.top <= 800 - 80 - 8, '右下未夹进视口');
    // 视口比卡片还窄时不能算出负数
    assert.deepStrictEqual(plain(kbGhostPos(40, 40, 240, 80, 100, 90)), { left: 8, top: 8 }, '窄视口算出了负坐标');
  });

  t('chip 行边缘自动滚动：贴左向左滚、贴右向右滚、中间与区外静止', () => {
    const r = { left: 100, right: 500 };
    assert.strictEqual(kbScrollVel(300, r, 44, 12), 0, '中间不应滚动');
    assert.strictEqual(kbScrollVel(0, r, 44, 12), 0, '区外不应滚动');
    assert.ok(kbScrollVel(100, r, 44, 12) < 0, '贴左边缘应向左滚');
    assert.strictEqual(kbScrollVel(56, r, 44, 12), -12, '最左侧应达到最大速度');
    assert.ok(kbScrollVel(500, r, 44, 12) > 0, '贴右边缘应向右滚');
    assert.strictEqual(kbScrollVel(544, r, 44, 12), 12, '最右侧应达到最大速度');
  });

  t('投放区几何恒定：label 定宽、状态文字移出 dock、重建保住横向滚动', () => {
    const dock = htmlSrc.slice(htmlSrc.indexOf('id="kb-dock"'), htmlSrc.indexOf('kb-dock-status'));
    assert.ok(!dock.includes('kb-dock-msg'), '状态文字还在 dock 里：文案一变 chip 就会漂移');
    assert.ok(htmlSrc.includes('id="kb-dock-msg"'), '投放结果缺少播报节点');
    assert.ok(kbCss.includes('.kb-dock-status'), '状态行缺少样式');
    const label = kbCss.slice(kbCss.indexOf('.kb-dock-label {'), kbCss.indexOf('.kb-dock-hint'));
    assert.ok(/flex:\s*0 0 \d+px/.test(label) && /width:\s*\d+px/.test(label),
      'label 不是定宽槽位：拖动提示一长一短就会挤动 chip');
    // 投放区平时是隐藏浮层，所以 chip 直接就带「可投放」的虚线圈，不再是拖动时才加
    assert.ok(/\.kb-worker \{[^}]*border-style: dashed/.test(kbCss), '投放 chip 缺少「能放到哪」的范围提示');
    assert.ok(kbAppSrc.includes('const scrollLeft = host.scrollLeft'), '重建 chip 行未保住滚动位置');
    assert.ok(kbAppSrc.includes('host.scrollLeft = scrollLeft'), '重建后未恢复滚动位置');
  });

  t('拖拽交互：就近吸附、Esc 可撤、拖动中不重建不轮询、补发的 click 不误触', () => {
    assert.ok(kbAppSrc.includes('KB_DOCK_SNAP') && kbAppSrc.includes('function kbChipAt('),
      '缺少 chip 就近吸附：落在缝隙里就白拖');
    assert.ok(kbAppSrc.includes('kbChipAt(x, y)') && kbAppSrc.includes('kbDragAutoScroll(x, y)'),
      'pointermove 未同时做吸附与自动滚动');
    assert.ok(kbAppSrc.includes('requestAnimationFrame(step)'), '自动滚动未走 rAF 单循环');
    assert.ok(!/setInterval\([^)]*\)[\s\S]{0,120}scrollLeft/.test(kbAppSrc), '自动滚动不得用定时器');
    assert.ok(kbAppSrc.includes('function kbDragReset(instant)') && kbAppSrc.includes('kbReducedMotion()'),
      '取消拖动未降级「减少动态效果」');
    assert.ok(/if \(KbDrag\.on \|\| KbDrag\.armed\) \{[^}]*kbDragReset\(\)[^}]*return/.test(appSrc),
      'Esc 未优先取消拖动（撤掉拖动后必须 return，不能顺手关页/中断回合）');
    assert.ok(kbAppSrc.includes('if (KbDrag.on) return; // 拖动中不重建'), '拖动中仍会重建投放区');
    assert.ok(appSrc.includes('if (KbDrag.suppressClick) { KbDrag.suppressClick = false; return; }'),
      '落点补发的 click 会顺带切换筛选');
    // 幽灵只做视觉：克隆出来的卡片不能残留可点击 / 可聚焦标识
    assert.ok(kbAppSrc.includes("clone.removeAttribute('data-kb-task')"), '幽灵卡仍带任务 id，会抢命中');
    assert.ok(kbAppSrc.includes("clone.setAttribute('tabindex', '-1')"), '幽灵卡仍可被键盘聚焦');
    assert.ok(kbCss.includes('.kb-drag-ghost .kb-ghost-card'), '幽灵卡样式缺失');
    assert.ok(kbCss.includes('body.kb-dragging .kb-dock-label'), '拖动中槽位没有状态反馈');
  });

  section('3ae. 思考程度并进模型菜单：二级下拉、唯一写入口、/effort 仍可达');

  t('状态条不再有独立的思考程度 chip，力度收进模型菜单二级', () => {
    assert.ok(!htmlSrc.includes('id="chip-reasoning"'), '独立的思考程度 chip 未移除');
    assert.ok(!appSrc.includes("$('#chip-reasoning')"), 'app.js 仍有指向已删 chip 的死绑定');
    assert.ok(htmlSrc.includes('id="chip-submenu"'), '缺少二级菜单宿主（放 body 层才能不被 overflow 裁掉）');
    assert.ok(kbAppSrc.includes('EFFORT_LEVELS') || appSrc.includes("const EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']"),
      '力度档位被改动');
    assert.ok(appSrc.includes("key: '::effort', name: '思考程度'"), '模型菜单里没有思考程度入口');
    assert.ok(appSrc.includes('h.openSub(') && appSrc.includes('openSub:'), '菜单未暴露展开二级的能力');
    assert.ok(appSrc.includes("if (opts && opts.effort && h) h.openSub('::effort');"), '/effort 未直接落到力度二级');
    assert.ok(appSrc.includes('$(\'#chip-model\').onclick = () => openModelPicker();'),
      '模型 chip 仍把事件对象当参数传进 openModelPicker');
  });

  t('力度只写桌面端 reasoning，不碰 CLI 的 agent.reasoning_effort', () => {
    const setEffort = grabFn(appSrc, 'setEffort');
    assert.ok(setEffort.includes('api.setConfig({ reasoning: level })'), '力度未走桌面端配置通道');
    assert.ok(setEffort.includes('updateStatus()'), '改完力度未刷新状态条');
    assert.ok(!/config set|writeFile|reasoning_effort/.test(setEffort), 'setEffort 不得触碰 CLI 配置');
    const codeOnly = appSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.ok(!/reasoning_effort/.test(codeOnly), 'renderer 不应出现 CLI 的 reasoning_effort 键');
    // 二级菜单的选中态与定位：贴右放不下要翻到左边
    assert.ok(appSrc.includes('src.subValue'), '二级菜单没有选中态来源');
    assert.ok(appSrc.includes('if (sl + sw > vw - 8) sl = Math.max(8, r.left - sw - 4);'), '二级菜单未做左右翻边');
    assert.ok(cssSrc.includes('#chip-submenu') && cssSrc.includes('.wb-menu-row.has-sub'),
      '二级菜单缺少样式');
    assert.ok(cssSrc.includes('.wb-menu-caret'), '缺少「有二级」的箭头暗示');
  });

  section('3af. dsh 输入区改版：圆形附件 / 权限胶囊 / 两态发送键 / 用量带 / 图标操作条');

  t('输入区结构与 dsh 对齐：圆形 +、权限胶囊、两态发送键', () => {
    // 图标改用 dsh 的 plus-outline（纯路径加号，不再用字符 +）：两笔 M8 2V14 / M2 8H14
    const attach = (htmlSrc.match(/<button id="btn-attach"[\s\S]*?<\/button>/) || [''])[0];
    assert.ok(/class="cr-icon"/.test(attach) && /aria-label="添加附件"/.test(attach),
      '附件按钮缺少圆形类或 aria-label（纯图标必须有无障碍名）');
    assert.ok(/<svg[\s\S]*M8 2V14[\s\S]*M2 8H14/.test(attach),
      '附件按钮没换成 dsh 的 plus-outline 图标');
    assert.ok(/id="chip-yolo" class="cr-pill"/.test(htmlSrc), '审批模式未改成独立胶囊');
    assert.ok(htmlSrc.includes('aria-pressed="false"'), '权限胶囊缺少 aria-pressed');
    assert.ok(htmlSrc.includes('发消息或创建任务，/ 调用指令，拖入文件可附加'), '占位文案未对齐（@ 引用无实现，已改为拖入附加）');
    // 运行态会重写 placeholder：只改 HTML 不改这里，发送一次就跳回旧文案
    assert.ok(appSrc.includes("running ? '正在生成…可按 Esc 或 ■ 停止' : '发消息或创建任务，/ 调用指令，拖入文件可附加'"),
      '运行态的占位文案仍是旧版');
    assert.ok(appSrc.includes("yoloBtn.textContent = state.config.yolo ? '⊙ 完全权限' : '⊙ 审批模式'"),
      '权限胶囊文案未对齐（完全权限 / 审批模式）');
    assert.ok(appSrc.includes('function syncSendState()') && appSrc.includes("b.classList.toggle('ready'"),
      '发送键缺少「空输入软底 / 有内容实心」两态');
    assert.ok(cssSrc.includes('.send-btn.ready'), '缺少发送键实心态样式');
    for (const cls of ['.cr-icon', '.cr-pill']) assert.ok(cssSrc.includes(cls + ' {'), '缺少 ' + cls + ' 样式');
  });

  t('内联指令菜单：/ 起手即弹，Enter 执行，无匹配不误发', () => {
    assert.ok(appSrc.includes('function slashRows') && appSrc.includes('function slashSync')
      && appSrc.includes('function slashNav') && appSrc.includes('function slashClose'),
      '内联指令菜单四件套（rows/sync/nav/close）缺件');
    // 输入事件接线：非 / 起手必须自动收起
    assert.ok(appSrc.includes('slashSync(); // / 起手弹内联指令菜单；非 / 起手自动收起'),
      'input 事件未接 slashSync');
    // 键盘接线：菜单开着时 Enter/↑↓ 拦在发送之前
    assert.ok(appSrc.includes('if (slashNav(e)) return;'), 'keydown 未先问 slashNav');
    // 无候选时不再把 Enter 拦死：交回 send() 兜底（精确解析 / 让 CLI 回答 Unknown command），
    // 但目录还没回来时必须拦下，免得 /compact 被当正文发出去
    assert.ok(appSrc.includes('if (!rows.length && cliCatalog.ok) return false;'),
      '无匹配时 Enter 必须交回 send() 兜底，否则用户看到的是「按了没反应」');
    // 标记管理：openChipMenu 入口清标记、slashSync 打开后补标记（防 chip 菜单误判）
    assert.ok(appSrc.includes("menu.dataset.slash = '';"), 'openChipMenu 入口未清 slash 标记');
    assert.ok(appSrc.includes("menu.dataset.slash = '1'; // 必须在 openChipMenu 之后打标记"),
      'slashSync 未在 openChipMenu 之后打标记');
    // send 乐观清空不走 input 事件，必须显式收起
    assert.ok(appSrc.includes('slashClose(); // 乐观清空不走 input 事件'), 'send() 未兜底收起指令菜单');
    // 复用 chip-menu 浮层与统一候选表，不另起炉灶
    assert.ok(appSrc.includes('openChipMenu($(\'#composer\')'), '指令菜单未锚到 composer 复用浮层');
    assert.ok(appSrc.includes('function commandRows(q)'), '缺少统一候选表 commandRows');
    assert.ok(appSrc.includes('function slashRows(q) { return commandRows(q); }'),
      'slashRows 必须转发到统一候选表（改一处即可同时服务菜单与筛选）');
    assert.ok(appSrc.includes('COMMANDS.map((c) => ({ cmd: c.cmd'), '本地命令未从 COMMANDS 派生');
    // role=menuitem 键盘可达性：普通行 Enter/Space 激活
    assert.ok(/row\.onkeydown = \(e\) => \{\s*\n\s*if \(e\.key === 'Enter' \|\| e\.key === ' '\)/.test(appSrc),
      'wb-menu-row 普通行缺少 Enter/Space 激活');
    assert.ok(cssSrc.includes('.wb-menu-empty'), '无匹配占位行缺少样式');
  });

  t('新会话落地页：时段问候 + 快捷开始（全真实入口）', () => {
    assert.ok(appSrc.includes('function renderLanding()'), '缺少 renderLanding');
    assert.ok(appSrc.includes("if (!$('#landing').hidden) renderLanding();"), 'renderChat 未在落地页可见时渲染问候');
    assert.ok(appSrc.includes('function landingGreet()'), '缺少时段问候');
    for (const key of ['slash', 'kanban', 'model', 'project']) {
      assert.ok(appSrc.includes(`data-landing="${key}"`), '落地页缺少 chip ' + key);
      assert.ok(appSrc.includes(`${key}: () =>`), 'LANDING_ACTIONS 缺少动作 ' + key);
    }
    assert.ok(appSrc.includes("e.target.closest('[data-landing]')"), '落地页未做事件委托');
    assert.ok(cssSrc.includes('.landing-greet'), '缺少问候样式');
    assert.ok(cssSrc.includes('.landing-chip'), '缺少快捷 chip 样式');
    assert.ok(cssSrc.includes('.landing-chip:focus-visible'), '快捷 chip 缺少焦点环');
    // 空会话布局：组居中靠两条 auto margin，不许用 flex:0 0 0 把问候藏掉
    assert.ok(/#main\.empty #chat-scroll \{[^}]*margin-top: auto/.test(cssSrc), '空会话 chat-scroll 缺 auto margin');
    assert.ok(cssSrc.includes('#main.empty #status-strip { margin-top: auto; }'), '状态条缺 auto margin（组无法居中）');
  });

  t('文案对齐现实：placeholder 不承诺未实现能力，状态条不说「未选择」', () => {
    assert.ok(!appSrc.includes('@ 文件或对话'), '@ 文件引用无实现，placeholder 不得保留该承诺');
    assert.ok(appSrc.includes("|| '跟随 CLI 默认'"), '状态条空模型文案应为「跟随 CLI 默认」（发送走 CLI default）');
    assert.ok(!appSrc.includes("|| '未选择'"), '状态条不得再用误导性的「未选择」');
  });

  t('用量带：轮次/步数 + 总量/缓存命中 + 上下文，且不挤格子', () => {
    assert.ok(htmlSrc.includes('id="st-rounds"'), '状态条缺少轮次/步数');
    // 图标必须是 dsh 原版字形（用户 2026-11-11 二次要求「底部的 token 图标也换」）
    assert.ok(appSrc.includes("setStCell('#st-rounds', MSG_ICO_RETRY, rounds ? `${rounds} 轮"),
      '轮次/步数未渲染或没换成图标');
    assert.ok(appSrc.includes("setStCell('#st-tokens', MSG_ICO_DB, tokTxt)"), '用量未换成数据库图标格');
    assert.ok(appSrc.includes("let tokTxt = `${fmtTokens(total)} tok`"), '用量未改成 dsh 的总量口径');
    // 状态条两处渲染（含复位）都不得再用 ▤ / ↻ 字符
    const stripCode = grabFn(appSrc, 'resetUsageUI') + grabFn(appSrc, 'updateStatus');
    assert.ok(!stripCode.includes('▤'), '状态条仍残留 ▤ 字符图标（已统一为 dsh SVG）');
    assert.ok(!stripCode.includes('`↻ ${rounds} 轮'), '状态条仍残留 ↻ 字符图标（已统一为 dsh SVG）');
    // 图标尺寸必须显式给，否则 SVG 会按 intrinsic 撑满 16px 一行
    assert.ok(/#st-rounds, #st-tokens \{[^}]*align-items: center/.test(cssSrc), '图标格未做垂直居中');
    assert.ok(/\.st-ico svg \{[^}]*width: 13px[^}]*height: 13px/.test(cssSrc), '用量带图标缺少 13px 尺寸');
    assert.ok(cssSrc.includes('#st-session { max-width:'), '会话 id 未封顶，会把中间用量组挤出去');
    assert.ok(appSrc.includes('sid.slice(0, 8)'), '状态条仍显示 48 位会话哈希');
  });

  t('消息底部：图标 + 用量 + 时间整行常显（不依赖悬停）', () => {
    const bar = grabFn(appSrc, 'msgActionBar');
    assert.ok(bar.includes('MSG_ICO_COPY') && bar.includes('MSG_ICO_RETRY'), '操作按钮未图标化');
    assert.ok(!bar.includes('>复制<') && !bar.includes('>重试<'), '图标仍是文字按钮');
    assert.ok(bar.includes('aria-label="复制"') && bar.includes('aria-label="重试"'), '图标按钮缺少无障碍名');
    assert.ok(bar.includes('msg-foot-row'), '缺少常显的底部信息行容器');
    assert.ok(bar.includes('msg-usage') && bar.includes('MSG_ICO_DB'), '缺少用量（含数据库图标）');
    assert.ok(!/data-msg-act="(like|up|down)"/.test(bar), '不应实现点赞 / 倒赞（用户 2026-11-11 明确不要）');
    // 用量必须写在图标组之外：写在里面就又是「悬停才看得见」（用户 2026-11-11 二次反馈）
    const tpl = bar.slice(bar.indexOf('return `'));
    const actsOpen = tpl.indexOf('class="msg-actions"');
    const actsClose = tpl.indexOf('</span>', actsOpen);
    const usageIdx = tpl.indexOf('${usage}');
    assert.ok(actsOpen > 0 && actsClose > actsOpen && usageIdx > 0, '底部信息行模板缺用量或图标组');
    assert.ok(usageIdx < actsOpen || usageIdx > actsClose,
      '用量仍包在 .msg-actions 里 → 又变成悬停才可见');
    // dsh 版式顺序：图标组 → 用量 → 时间（dsh 截图逐列量：图标在最左，
    // glyph 左缘与正文左缘齐平；用户消息靠 row-reverse 反向排到气泡右缘）
    const tsIdx = tpl.indexOf('${item.ts');
    assert.ok(actsOpen < usageIdx && usageIdx < tsIdx,
      '信息行顺序与 dsh 不一致（应为 图标 → 用量 → 时间）');
    // 信息行必须在文档流内紧随消息（dsh 版式）：absolute 会让它悬在两条消息正中间
    const foot = cssSrc.slice(cssSrc.indexOf('.msg-foot-row {'), cssSrc.indexOf('.msg-user .msg-foot-row'));
    assert.ok(!/position:\s*absolute/.test(foot), '信息行又脱离文档流（会悬在两条消息中间）');
    // dsh 实测：正文块底 → 32px 图标按钮顶 = 15.5px，取 16px
    assert.ok(/margin-top:\s*([4-9]|1[0-2])px/.test(foot), '信息行与正文的间距偏松（用户 2026-11-11 已收两轮）');
    assert.ok(/\.msg \{[^}]*flex-direction:\s*column/.test(cssSrc), '消息容器未纵向排列，信息行会挤到气泡右侧');
    assert.ok(/\.msg-user \{[^}]*align-items:\s*flex-end/.test(cssSrc), '用户气泡未右对齐');
    const acts = cssSrc.slice(cssSrc.indexOf('.msg-actions {'), cssSrc.indexOf('.msg-act {'));
    assert.ok(!/opacity:\s*0/.test(acts), '图标组默认隐藏 → 又回到「悬停才看得见」（用户已两次反馈）');
    assert.ok(!/pointer-events:\s*none/.test(acts), '图标常显却点不到');
    assert.ok(/\.msg:hover \.msg-act/.test(cssSrc), '悬停未提亮图标');
    assert.ok(!/\.msg:hover \.msg-actions[^{]*\{[^}]*display:\s*none/.test(cssSrc), '悬停改变了布局，用量会左右跳');
    // 信息行收在消息内部，消息之间只需 6~16px 呼吸区（按钮盒自带 8px 内留白，2026-11-11 收到 8px）
    assert.ok(/\.msg-assistant \{[^}]*margin: (6|7|8|9|1[0-6])px 0 0/.test(cssSrc), '助手消息底部间距与 dsh 不符');
    assert.ok(/\.msg-user \{[^}]*margin: \d+px 0 0/.test(cssSrc), '用户消息底部间距与 dsh 不符');
    // 用量不再用胶囊描边（dsh 是图标 + 文字），图标放大到 16px 与 dsh 一致
    const u = cssSrc.slice(cssSrc.indexOf('.msg-usage {'), cssSrc.indexOf('.msg-ts {'));
    assert.ok(!/border-radius:\s*999px/.test(u), '用量又变回胶囊样式');
    assert.ok(/width:\s*1[456]px;\s*height:\s*1[456]px/.test(cssSrc.slice(cssSrc.indexOf('.msg-act svg'))),
      '操作图标尺寸偏离 dsh 的 14~16px');
    // 单条用量：实时回合用会话累计差；历史消息 CLI 的 messages.token_count 实测整列 NULL → 按字符估算并标 ≈
    assert.ok(appSrc.includes('tab.usageBase') && appSrc.includes('last.tokens = nowTotal > base'),
      '实时回合未换算单条用量');
    const est = grabFn(appSrc, 'msgTokens');
    assert.ok(/item\.tokens > 0/.test(est), 'msgTokens 未优先用真实 token');
    assert.ok(/est: true/.test(est) && /cjk \/ 1\.3/.test(est), '缺少按字符估算的兜底（中英分开算）');
    assert.ok(!bar.includes('≈'), '估算标记 ≈ 已按用户要求去掉（2026-11-11），不得加回');
    // 用户消息也必须显示用量（用户 2026-11-11 反馈「自己的消息不显示 token」）
    const userLine = appSrc.slice(appSrc.indexOf("el.className = 'msg msg-user'"), appSrc.indexOf("} else if (item.kind === 'assistant')"));
    assert.ok(/msgActionBar\(item, true\)/.test(userLine), '用户消息没有挂底部信息行 → 不显示 token');
  });

  section('4. 打包配置（静态核对，无需联网 / 原生编译）');
  const buildCfg = read('electron-builder.yml');
  const pkg = JSON.parse(read('package.json'));
  t('package.json 的入口存在且脚本完整', () => {
    assert.ok(fs.existsSync(path.join(ROOT, pkg.main)), 'main 入口不存在：' + pkg.main);
    for (const s of ['start', 'test', 'test:services', 'test:contracts', 'dist:mac', 'dist:win', 'dist:linux']) {
      assert.ok(pkg.scripts[s], '缺少脚本 ' + s);
    }
  });
  t('构建白名单覆盖全部运行时目录，且不含构建产物', () => {
    for (const f of ['main/**/*', 'preload/**/*', 'renderer/**/*', 'package.json']) {
      assert.ok(buildCfg.includes(f), 'files 缺少 ' + f);
    }
    assert.ok(!/^\s*-\s*release\//m.test(buildCfg), 'release/ 不应进入构建白名单');
  });
  t('asar / npmRebuild 未被改坏且已清理 node-pty', () => {
    assert.ok(/asar:\s*true/.test(buildCfg));
    assert.ok(/npmRebuild:\s*false/.test(buildCfg),
      'npmRebuild 必须是 false（否则机器上没编译链就打不出包，见 README 打包一节）');
    assert.ok(!/node-pty/.test(buildCfg), 'electron-builder.yml 不应再包含 node-pty');
  });
  t('运行时依赖齐备', () => {
    assert.ok(pkg.dependencies && pkg.dependencies.ws, 'WS 客户端依赖 ws 缺失');
    assert.ok(!pkg.optionalDependencies || !pkg.optionalDependencies['node-pty'], 'node-pty 应已移除');
    assert.ok(fs.existsSync(path.join(ROOT, 'main/services/logger.js')));
    assert.ok(fs.existsSync(path.join(ROOT, 'main/services/hermes-bin.js')));
  });
  t('README 与当前架构保持同步', () => {
    const md = read('README.md');
    assert.ok(md.includes('hermes serve'), 'README 未描述 serve 主通道');
    assert.ok(md.includes('npm test'), 'README 未写测试入口');
    assert.ok(!/stream-json 命令执行通道（主通道/.test(md), 'README 仍在宣称 stream-json 是主通道');
  });

};
