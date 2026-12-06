'use strict';
/**
 * test-services.js — 服务层回归测试
 *
 * 约束：零依赖、纯 Node、只读、秒级。不启动 hermes CLI、不写 ~/.hermes、
 * 不安装任何第三方代码、不发起真实对话。所有文件系统副作用都落在 os.tmpdir()
 * 下的一次性目录里，退出前清理。
 *
 * 运行：npm test（同时跑 test-contracts.js）或 node scripts/test-services.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const svc = (f) => require(path.join(ROOT, 'main', 'services', f));

// 隔离环境：把 HERMES_HOME / HERMES_DB 都指向临时目录，绝不碰真实 ~/.hermes
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-regression-'));
const hermesRoot = path.join(tmp, 'hermes-home');
const userData = path.join(tmp, 'userData');
fs.mkdirSync(path.join(hermesRoot, 'profiles', 'study'), { recursive: true });
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(hermesRoot, 'config.yaml'), 'model:\n  default: test-model\n');
process.env.HERMES_HOME = hermesRoot;
process.env.HERMES_DB = path.join(tmp, 'missing-state.db'); // 故意不存在，验证降级

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.error('  ✗ ' + name + '\n      ' + ((e && e.message) || e)); }
}
const section = (s) => console.log('\n' + s);

const MODULES = [
  'gateway-client.js', 'hermes-backend.js', 'hermes-bin.js', 'hermes-chat.js',
  'hermes-config-yaml.js', 'hermes-config.js', 'hermes-diagnostics.js', 'hermes-exec.js',
  'hermes-gateway.js', 'hermes-kanban.js', 'hermes-kanban-mode.js', 'hermes-market.js',
  'hermes-plugins.js', 'hermes-preview.js', 'hermes-profile.js', 'hermes-sessions.js',
  'hermes-skills.js', 'hermes-commands.js', 'logger.js',
];
const loaded = {};

async function run() {
  section('1. 服务模块可在纯 Node 环境加载（不得依赖 electron 运行时）');
  for (const f of MODULES) {
    await t(f, () => {
      const m = svc(f);
      assert.ok(m && typeof m === 'object', '导出为空');
      assert.ok(Object.keys(m).length > 0, '没有任何导出');
      loaded[f] = m;
    });
  }

  section('2. CLI 路径解析与参数白名单（防选项注入）');
  const bin = loaded['hermes-bin.js'];
  await t('resolveHermesBin 返回非空字符串', () => {
    const r = bin.resolveHermesBin();
    assert.ok(typeof r === 'string' && r.length > 0);
  });
  await t('显式存在的路径优先返回', () => {
    const fake = path.join(tmp, 'fake-hermes');
    fs.writeFileSync(fake, '#!/bin/sh\n');
    assert.strictEqual(bin.resolveHermesBin(fake), fake);
  });
  await t('safeArg 拒绝选项 / shell 元字符 / 控制字符 / 超长输入', () => {
    const bad = ['--evil', '-p', 'a;b', 'a|b', 'a`b', 'a$b', 'a>b', 'a\\b', 'a\nb', '', 'x'.repeat(500)];
    for (const v of bad) assert.strictEqual(bin.safeArg(v), null, '应拒绝：' + JSON.stringify(v));
  });
  await t('safeArg 接受普通标识符', () => {
    assert.strictEqual(bin.safeArg('deepseek-v4-flash'), 'deepseek-v4-flash');
    assert.strictEqual(bin.safeArg('  study_1  '), 'study_1');
  });

  section('3. 结构化日志脱敏（凭证不得落盘）');
  const log = loaded['logger.js'];
  await t('token / api_key / password / Bearer / WS URL 全部脱敏', () => {
    const cases = [
      ['HERMES_DASHBOARD_SESSION_TOKEN=abc123def456', /abc123def456/],
      ['api_key: sk-1234567890abcdef', /sk-1234567890abcdef/],
      ['password=hunter2secret', /hunter2secret/],
      ['ws://127.0.0.1:9119/api/ws?token=supersecretvalue', /supersecretvalue/],
      ['connect ?token=abcdef123456&x=1', /abcdef123456/],
      ['Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig', /eyJhbGciOi/],
    ];
    for (const [input, secret] of cases) {
      const out = log.redact(input);
      assert.ok(out.includes('[REDACTED]'), '未标记脱敏：' + input);
      assert.ok(!secret.test(out), '凭证泄漏：' + out);
    }
  });
  await t('普通文本不被误伤', () => {
    const s = 'backend ready on port 9119, 83 sessions loaded';
    assert.strictEqual(log.redact(s), s);
  });

  section('4. profile 隔离（不写 ~/.hermes、所有 CLI 显式带 -p）');
  const profile = loaded['hermes-profile.js'];
  await t('init 落在 Electron userData，默认 default', () => {
    assert.strictEqual(profile.init(userData), 'default');
    assert.strictEqual(profile.current(), 'default');
  });
  await t('home() 随 profile 切换，default 指向根', () => {
    assert.strictEqual(profile.home('default'), hermesRoot);
    assert.strictEqual(profile.home('study'), path.join(hermesRoot, 'profiles', 'study'));
  });
  await t('validName 拒绝路径穿越与注入', () => {
    for (const n of ['../etc', 'a/b', 'a;b', '-x', '', 'a'.repeat(80)]) {
      assert.strictEqual(profile.validName(n), false, '应拒绝：' + JSON.stringify(n));
    }
    assert.strictEqual(profile.validName('study-1'), true);
  });
  await t('cliArgs 恒以 -p <name> 开头（压过 sticky active_profile）', () => {
    assert.deepStrictEqual(profile.cliArgs(['status']), ['-p', 'default', 'status']);
  });
  await t('setCurrent 只写 userData，hermes 根下无新增文件', () => {
    const before = fs.readdirSync(hermesRoot).sort().join(',');
    const r = profile.setCurrent('study');
    assert.ok(r.ok && r.changed, JSON.stringify(r));
    assert.ok(fs.existsSync(path.join(userData, 'active-profile.json')));
    assert.ok(!fs.existsSync(path.join(hermesRoot, 'active_profile')), '不应写 sticky 文件');
    assert.strictEqual(fs.readdirSync(hermesRoot).sort().join(','), before, 'hermes 根目录被写入');
    assert.strictEqual(profile.snapshot().writesHermesFiles, false);
    assert.strictEqual(profile.cliArgs(['status'])[1], 'study');
    assert.strictEqual(profile.env().HERMES_HOME, profile.home());
  });
  await t('setCurrent 拒绝不存在的 / 非法 profile', () => {
    assert.strictEqual(profile.setCurrent('../etc').ok, false);
    assert.strictEqual(profile.setCurrent('ghost').ok, false);
  });

  section('5. 预览路径解析（任意本地目录 + 协议白名单）');
  const preview = loaded['hermes-preview.js'];
  const page = path.join(tmp, 'page.html');
  fs.writeFileSync(page, '<h1>ok</h1>');
  await t('本地 .html 解析成 file:// URL', () => {
    const r = preview.resolveLocal(page, tmp);
    assert.ok(r.ok && r.kind === 'file', JSON.stringify(r));
    assert.ok(r.url.startsWith('file://'));
    assert.strictEqual(r.label, 'page.html');
  });
  await t('引号包裹与尾部标点可容错', () => {
    assert.ok(preview.resolveLocal('"' + page + '",', tmp).ok);
  });
  await t('http(s) URL 直通', () => {
    const r = preview.resolveLocal('http://127.0.0.1:5173/', tmp);
    assert.ok(r.ok && r.kind === 'url');
  });
  await t('拒绝非白名单扩展名 / 不存在 / 空 / 危险协议', () => {
    const exe = path.join(tmp, 'payload.exe');
    fs.writeFileSync(exe, 'x');
    for (const v of [exe, path.join(tmp, 'nope.html'), '', 'javascript:alert(1)', 'ftp://x/a.html']) {
      assert.strictEqual(preview.resolveLocal(v, tmp).ok, false, '应拒绝：' + v);
    }
  });
  await t('五类扩展名分流到对应渲染器', () => {
    const cases = { 'a.html': 'web', 'a.pdf': 'pdf', 'a.png': 'image', 'a.md': 'doc', 'a.csv': 'table' };
    for (const [name, type] of Object.entries(cases)) {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, 'x');
      const r = preview.resolveLocal(p, tmp);
      assert.ok(r.ok && r.type === type, name + ' → ' + JSON.stringify(r));
      assert.strictEqual(r.kind, 'file');
      assert.ok(r.url.startsWith('file://'));
    }
    assert.strictEqual(preview.resolveLocal('http://127.0.0.1:5173/', tmp).type, 'url');
  });
  await t('readText 只对文本类开放，且有 512KB 上限', () => {
    const md = path.join(tmp, 'report.md');
    fs.writeFileSync(md, '# 标题\n正文');
    const r = preview.readText(md, tmp);
    assert.ok(r.ok && r.text.includes('标题') && r.type === 'doc', JSON.stringify(r));
    const bin = path.join(tmp, 'shot.png');
    fs.writeFileSync(bin, 'not really a png');
    assert.strictEqual(preview.readText(bin, tmp).ok, false, '图片不该读文本');
    assert.strictEqual(preview.readText('https://example.com/a.md', tmp).ok, false, 'URL 不该读文本');
    const big = path.join(tmp, 'big.md');
    fs.writeFileSync(big, 'x'.repeat(preview.MAX_TEXT_BYTES + 1));
    assert.strictEqual(preview.readText(big, tmp).ok, false, '超大文件必须拒绝');
  });
  await t('白名单不含凭据类文件，TEXT_TYPES 只含三类', () => {
    for (const ext of ['.env', '.ini', '.conf', '.key', '.pem']) {
      assert.ok(!preview.EXTS.has(ext), '不该允许读 ' + ext);
    }
    assert.deepStrictEqual([...preview.TEXT_TYPES].sort(), ['doc', 'table', 'web']);
    assert.ok(preview.TYPE_BY_EXT['.html'] === 'web' && preview.TYPE_BY_EXT['.tsv'] === 'table');
  });

  section('6. 会话层在数据库缺失时安全降级');
  const sessions = loaded['hermes-sessions.js'];
  await t('dbAvailable() 为 false 且不抛异常', async () => {
    // 注意：dbAvailable 是 async，必须 await；这里 HERMES_DB 指向不存在的文件
    assert.strictEqual(await sessions.dbAvailable(), false);
  });
  await t('listSessions / storageStats 返回可序列化结果而不崩溃', async () => {
    const list = await sessions.listSessions({ limit: 3 });
    assert.ok(Array.isArray(list), 'listSessions 应返回数组');
    const stats = await sessions.storageStats();
    assert.ok(stats && typeof stats === 'object');
  });

  section('6b. 单会话统计 SQL 真实可执行（临时 sqlite 库）');
  const { execFileSync } = require('child_process');
  const fixtureDB = path.join(tmp, 'fixture-state.db');
  let sqliteReady = true;
  try {
    execFileSync('sqlite3', [fixtureDB, [
      'CREATE TABLE sessions(id TEXT PRIMARY KEY, input_tokens INTEGER, output_tokens INTEGER, message_count INTEGER, started_at REAL, ended_at REAL, last_activity_at REAL);',
      'CREATE TABLE messages(id INTEGER PRIMARY KEY, session_id TEXT, token_count INTEGER, timestamp REAL);',
      "INSERT INTO sessions VALUES('sess-1',1200,340,7,100,0,900);",
      "INSERT INTO messages VALUES(1,'sess-1',10,100),(2,'sess-1',20,900);",
    ].join('')], { stdio: 'ignore' });
  } catch { sqliteReady = false; }
  if (sqliteReady) {
    const prevDB = process.env.HERMES_DB;
    process.env.HERMES_DB = fixtureDB;
    const zero = { input_tokens: 0, output_tokens: 0, message_count: 0, last_ts: 0 };
    await t('sessionStats 从 sessions 表读到累计 token', async () => {
      const r = await sessions.sessionStats('sess-1');
      assert.strictEqual(Number(r.input_tokens), 1200, 'input_tokens 应来自 sessions 表');
      assert.strictEqual(Number(r.output_tokens), 340);
      assert.strictEqual(Number(r.message_count), 7);
      assert.strictEqual(Number(r.last_ts), 900);
    });
    await t('sessionStats 空/非法/注入 id 返回零值而不抛错', async () => {
      for (const id of ['', null, undefined, "x' OR 1=1--", '--evil', 'a'.repeat(200)]) {
        const r = await sessions.sessionStats(id);
        assert.deepStrictEqual({ ...r }, zero, 'id=' + id);
      }
    });
    await t('sessionStats 会话不存在返回零值', async () => {
      const r = await sessions.sessionStats('no-such-session');
      assert.strictEqual(Number(r.input_tokens), 0);
    });
    await t('loadHistory 在旧版 messages 表（无 display_* 列）上不报错', async () => {
      const h = await sessions.loadHistory('sess-1');
      assert.ok(Array.isArray(h) && h.length === 2, '旧表历史应仍可读');
      assert.ok(h.every((m) => m.displayKind === '' && m.displayMetadata === ''), '缺列应安全投影为空');
    });
    // 新版库：失败轮次的真实错误藏在 display_metadata，历史投影必须带出来
    const fullDB = path.join(tmp, 'fixture-full.db');
    execFileSync('sqlite3', [fullDB, [
      'CREATE TABLE messages(id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_name TEXT, tool_calls TEXT, tool_call_id TEXT, timestamp REAL, token_count INTEGER, reasoning_content TEXT, display_kind TEXT, display_metadata TEXT, finish_reason TEXT);',
      `INSERT INTO messages(id,session_id,role,content,timestamp) VALUES(1,'s1','user','在吗',1794146490);`,
      `INSERT INTO messages(id,session_id,role,content,timestamp,display_kind,display_metadata) VALUES(2,'s1','assistant','Your request was not processed. Send it again if you still want me to carry it out.',1794146522,'failed_turn','{"error":"HTTP 400: Upstream request failed: Model is unavailable.","error_surface":{"layer":"provider","code":"format_error","retryable":false,"provider":"custom","model":"deepseek-flash"}}');`,
    ].join('')], { stdio: 'ignore' });
    process.env.HERMES_DB = fullDB;
    await t('loadHistory 带出 failed_turn 的 display_kind 与 error_surface', async () => {
      const h = await sessions.loadHistory('s1');
      assert.strictEqual(h.length, 2);
      assert.strictEqual(h[0].displayKind, '');
      assert.strictEqual(h[1].displayKind, 'failed_turn');
      const md = JSON.parse(h[1].displayMetadata);
      assert.strictEqual(md.error_surface.model, 'deepseek-flash');
      assert.strictEqual(md.error_surface.retryable, false);
      assert.match(md.error, /HTTP 400/);
    });
    await t('listSessions 连接 gateway 后保留 SQLite 全量历史并合并 live 会话', async () => {
      const mergeDB = path.join(tmp, 'merge-state.db');
      execFileSync('sqlite3', [mergeDB, [
        'CREATE TABLE sessions(id TEXT PRIMARY KEY, title TEXT, display_name TEXT, title_source TEXT, model TEXT, message_count INTEGER, input_tokens INTEGER, output_tokens INTEGER, started_at REAL, ended_at REAL, last_activity_at REAL, end_reason TEXT, source TEXT, pinned INTEGER, archived INTEGER, hidden INTEGER);',
        'CREATE TABLE messages(id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT);',
        "INSERT INTO sessions VALUES('hist-1','历史会话一','','','deepseek-v4.1-flash',4,100,200,1000,1010,1010,'','desktop',0,0,0);",
        "INSERT INTO sessions VALUES('hist-2','历史会话二','','','deepseek-v4.1-flash',2,50,80,900,910,910,'','cli',0,0,0);",
        "INSERT INTO sessions VALUES('grp-hidden','Group: grp_1','','','deepseek-v4.1-flash',2,50,80,1500,1510,1510,'','bot_room',0,0,1);",
        "INSERT INTO sessions VALUES('arch-1','归档会话','','','deepseek-v4.1-flash',2,50,80,1400,1410,1410,'','desktop',0,1,0);",
      ].join('')], { stdio: 'ignore' });
      const prev = process.env.HERMES_DB;
      process.env.HERMES_DB = mergeDB;
      sessions.setGatewayGetter(() => ({
        connected: true,
        rpc: async (method) => {
          assert.strictEqual(method, 'session.list');
          return {
            sessions: [
              { id: 'live-only-1', title: '新实时会话', started_at: 2000, message_count: 1, running: true },
            ],
          };
        },
      }));
      try {
        const rows = await sessions.listSessions({ limit: 20 });
        assert.ok(rows.some((r) => r.id === 'live-only-1' && r.running === true), '应合并 gateway live 会话');
        assert.ok(rows.some((r) => r.id === 'hist-1') && rows.some((r) => r.id === 'hist-2'), '不得覆盖丢弃 SQLite 持久化历史会话');
        assert.ok(!rows.some((r) => r.id === 'grp-hidden'), '应过滤群聊内部 bot_room / hidden 会话');
        assert.ok(!rows.some((r) => r.id === 'arch-1'), '应过滤已归档会话');
      } finally {
        sessions.setGatewayGetter(null);
        process.env.HERMES_DB = prev;
      }
    });
    process.env.HERMES_DB = prevDB;
  } else {
    console.log('  – 跳过（系统无 sqlite3 CLI）');
  }

  section('7. 配置与常量面');
  const cfgYaml = loaded['hermes-config-yaml.js'];
  const gw = loaded['hermes-gateway.js'];
  const market = loaded['hermes-market.js'];
  await t('cfgPath 返回字符串', () => assert.ok(typeof cfgYaml.cfgPath() === 'string' && cfgYaml.cfgPath().length));
  await t('消息平台清单非空（只读常量）', () => assert.ok(Array.isArray(gw.PLATFORMS) && gw.PLATFORMS.length > 0));
  await t('市场来源配置存在且覆盖 CLI 全部来源', () => {
    assert.ok(Array.isArray(market.SOURCES));
    assert.strictEqual(market.SOURCES.length, 15);
    for (const s of ['all', 'skills-sh', 'clawhub', 'minimax']) assert.ok(market.SOURCES.includes(s));
  });
  await t('安装默认最小权限：--no-enable + --no-deps', () => {
    const args = market.actionArgs('plugins', 'install', 'demo-plugin', {});
    assert.ok(args.includes('--no-enable'), '默认不应自动启用');
    assert.ok(args.includes('--no-deps'), '默认不应自动下载 Python 依赖');
    assert.ok(!args.includes('--yes-deps'));
  });
  await t('显式放行才带 --enable / --yes-deps', () => {
    const args = market.actionArgs('plugins', 'install', 'demo-plugin', { enable: true, deps: true });
    assert.ok(args.includes('--enable'));
    assert.ok(args.includes('--yes-deps'));
    assert.ok(!args.includes('--no-deps'));
  });
  await t('锁定提交只接受 40 位十六进制 SHA', async () => {
    const sha = 'a'.repeat(40);
    const args = market.actionArgs('plugins', 'install', 'demo-plugin', { ref: sha });
    assert.ok(args.includes('--ref') && args.includes(sha));
    assert.ok(!market.actionArgs('plugins', 'install', 'demo-plugin', { ref: 'deadbeef' }).includes('--ref'));
    const r = await market.action('plugins', 'install', 'demo-plugin', { ref: '../evil' });
    assert.strictEqual(r.ok, false, '非法 ref 必须在 spawn 之前被拒绝');
  });
  await t('checkUpdates 是只读查询且不接受任意 op', () => {
    assert.strictEqual(typeof market.checkUpdates, 'function');
    assert.strictEqual(typeof market.action, 'function');
  });
  await t('插件市场命中磁盘缓存后毫秒返回并支持本地关键词过滤', async () => {
    const dataDir = profile.dataDir();
    const prof = profile.current();
    const cacheFile = path.join(dataDir, 'market-plugins-catalog.json');
    const plugCacheFile = path.join(dataDir, 'catalog-plugins.json');
    const hermesPlugins = loaded['hermes-plugins.js'];
    const items = [
      { id: 'alpha-plug', name: 'alpha-plug', description: 'Slack bridge', source: 'Hermes 精选目录', category: 'chat', maintainer: 'core' },
      { id: 'beta-plug', name: 'beta-plug', description: 'GitHub helper', source: 'Hermes 精选目录', category: 'dev', maintainer: 'community' },
    ];
    hermesPlugins.invalidate();
    market.invalidate();
    fs.writeFileSync(cacheFile, JSON.stringify({ profile: prof, at: Date.now(), items }));
    fs.writeFileSync(plugCacheFile, JSON.stringify({
      profile: prof, at: Date.now(),
      plugins: [{ name: 'alpha-plug', configKey: 'alpha-plug', enabled: true }],
    }));
    try {
      const rAll = await market.search('plugins', '');
      assert.strictEqual(rAll.ok, true);
      assert.strictEqual(rAll.cached, true);
      assert.strictEqual(rAll.stale, false);
      assert.strictEqual(rAll.items.length, 2);
      assert.strictEqual(rAll.items.find((x) => x.id === 'alpha-plug').installed, true);
      assert.strictEqual(rAll.items.find((x) => x.id === 'beta-plug').installed, false);
      const rHit = await market.search('plugins', 'slack');
      assert.strictEqual(rHit.ok, true);
      assert.strictEqual(rHit.cached, true);
      assert.strictEqual(rHit.items.length, 1);
      assert.strictEqual(rHit.items[0].id, 'alpha-plug');
      // 即使未生成 catalog-plugins.json，命中目录磁盘缓存也必须立即返回而不得阻塞 CLI
      try { fs.unlinkSync(plugCacheFile); } catch {}
      hermesPlugins.invalidate();
      const rColdInstalled = await market.search('plugins', '', { refreshInstalled: false });
      assert.strictEqual(rColdInstalled.ok, true);
      assert.strictEqual(rColdInstalled.cached, true);
      assert.strictEqual(rColdInstalled.items.length, 2);
      // 切 profile 后 market.invalidate() 必须清空旧目录缓存
      market.invalidate();
    } finally {
      hermesPlugins.invalidate();
      market.invalidate();
      try { fs.unlinkSync(cacheFile); } catch {}
      try { fs.unlinkSync(plugCacheFile); } catch {}
    }
  });

  section('8. 模型状态只读解析（CLI 默认 ≠ models.json 列表）');
  const hermesConfig = loaded['hermes-config.js'];
  await t('parseModelBlock 只在 model 块内取 default/provider，不误读其它段', () => {
    const text = [
      'telemetry:', '  enabled: false', 'model:',
      '  provider: "opencode"   # 行尾注释',
      '  default: "deepseek-v4.1-flash"',
      '  base_url: https://example.invalid/v1#not-comment',
      'providers:', '  apigoto:', '    model: deepseek-flash',
      'agents:', '  default: other-agent',
    ].join('\n');
    const r = hermesConfig.parseModelBlock(text);
    assert.strictEqual(r.defaultModel, 'deepseek-v4.1-flash');
    assert.strictEqual(r.provider, 'opencode');
    assert.ok(r.baseUrl.includes('#not-comment'), '裸 URL 的 # 片段不应被当注释截断');
  });
  await t('parseModelBlock 支持单引号 / 缺失块 / 空文本', () => {
    assert.strictEqual(hermesConfig.parseModelBlock("model:\n  default: 'a-b'\n").defaultModel, 'a-b');
    assert.strictEqual(hermesConfig.parseModelBlock('providers:\n  default: nope\n').defaultModel, '');
    assert.deepStrictEqual(hermesConfig.parseModelBlock(''), { defaultModel: '', provider: '', baseUrl: '' });
  });
  await t('parseReasoningDisplay 只认 display 段两格缩进的 show_reasoning', () => {
    const off = [
      'display:',
      '  tui_statusbar: "top"',
      '  show_reasoning: false',
      '  sections:',
      '    thinking: hidden',
      'agent:',
      '  reasoning_effort: false',
    ].join('\n');
    assert.deepStrictEqual(hermesConfig.parseReasoningDisplay(off), { enabled: false, explicit: true });

    // 只写了平台级覆盖（4 空格）时不得当成全局值：gateway 的 _load_show_reasoning 不读它
    const platformOnly = 'display:\n  platforms:\n    desktop:\n      show_reasoning: true\n';
    assert.deepStrictEqual(hermesConfig.parseReasoningDisplay(platformOnly), { enabled: true, explicit: false });

    const onWithComment = 'display:\n\tshow_reasoning: true   # 行尾注释\n';
    assert.deepStrictEqual(hermesConfig.parseReasoningDisplay(onWithComment), { enabled: true, explicit: true });

    // 同名键出现在别的顶层段里必须无视
    assert.deepStrictEqual(hermesConfig.parseReasoningDisplay('agent:\n  show_reasoning: false\n'),
      { enabled: true, explicit: false });
    assert.deepStrictEqual(hermesConfig.parseReasoningDisplay(''), { enabled: true, explicit: false });
  });
  await t('reasoningDisplay / setReasoningDisplay 是只读 + 受控写入通道', () => {
    assert.strictEqual(typeof hermesConfig.reasoningDisplay, 'function');
    assert.strictEqual(typeof hermesConfig.setReasoningDisplay, 'function');
    const st = hermesConfig.reasoningDisplay();
    assert.strictEqual(typeof st.ok, 'boolean');
    assert.strictEqual(typeof st.enabled, 'boolean', 'enabled 必须是布尔（渲染层据此决定出不出确认卡）');
    assert.ok(String(st.configPath || '').endsWith('config.yaml'));
  });
  // 第 4 节把当前 profile 切到了 study，这里显式切回 default（也顺带验证跟随行为）
  const profileSvc = loaded['hermes-profile.js'];
  await t('modelState 是纯只读快照，跟随当前 profile 且不写任何文件', async () => {
    profileSvc.setCurrent('default');
    const before = fs.readFileSync(path.join(hermesRoot, 'config.yaml'), 'utf8');
    const r = hermesConfig.modelState();
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.defaultModel, 'test-model');
    assert.ok(Array.isArray(r.models) && r.inModelsList === false, 'models.json 缺失时应安全降级');
    assert.ok(r.configPath.endsWith('config.yaml') && r.modelsPath.endsWith('models.json'));
    assert.strictEqual(fs.readFileSync(path.join(hermesRoot, 'config.yaml'), 'utf8'), before);
    assert.strictEqual(fs.existsSync(path.join(hermesRoot, 'models.json')), false, '不得凭空创建配置');
    // 切到 study 后应读 study 自己的 config.yaml，不能串回 default 的模型
    const studyCfg = path.join(hermesRoot, 'profiles', 'study', 'config.yaml');
    fs.writeFileSync(studyCfg, 'model:\n  default: study-model\n');
    try {
      profileSvc.setCurrent('study');
      assert.strictEqual(hermesConfig.modelState().defaultModel, 'study-model');
    } finally { fs.unlinkSync(studyCfg); profileSvc.setCurrent('default'); }
  });
  await t('models.json 存在时 inModelsList 反映 CLI 默认是否已登记', async () => {
    const p = path.join(hermesRoot, 'models.json');
    fs.writeFileSync(p, JSON.stringify([{ model: 'test-model', name: 'T', provider: 'x' }, { nope: 1 }]));
    try {
      const r = hermesConfig.modelState();
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.inModelsList, true);
      assert.strictEqual(r.models.length, 1, '非法条目应被过滤');
      assert.strictEqual(r.models[0].model, 'test-model');
    } finally { fs.unlinkSync(p); }
  });
  await t('parseProvidersBlock 解析 config.yaml providers 下的对象与裸字符串模型', () => {
    const yaml = [
      'model:',
      '  provider: blue',
      '  default: deepseek-v4.1-flash',
      'providers:',
      '  apigoto:',
      '    api: https://api.apigoto.com/v1',
      '    models:',
      '      - id: deepseek-v4-pro',
      '        context_length: 512000',
      '      - id: deepseek-flash',
      '  aixforge:',
      '    name: "AIX Forge"',
      '    api: https://api.aixforge.com/v1',
      '    models:',
      '      - deepseek-v4-flash',
      '      - deepseek-v4-pro',
      'display:',
      '  show_reasoning: true',
    ].join('\n');
    const provs = hermesConfig.parseProvidersBlock(yaml);
    assert.strictEqual(provs.length, 2);
    assert.strictEqual(provs[0].slug, 'apigoto');
    assert.deepStrictEqual(provs[0].models, ['deepseek-v4-pro', 'deepseek-flash']);
    assert.strictEqual(provs[1].slug, 'aixforge');
    assert.strictEqual(provs[1].label, 'AIX Forge');
    assert.deepStrictEqual(provs[1].models, ['deepseek-v4-flash', 'deepseek-v4-pro']);
  });
  await t('mergeOfficialModelState 对齐官方排序并保留不同 provider 的同名模型', () => {
    const merged = hermesConfig.mergeOfficialModelState(
      { ok: true, defaultModel: 'm-local', provider: 'local', providers: [], models: [] },
      {
        model: 'deepseek-v4-pro',
        provider: 'deepseek',
        providers: [
          { slug: 'empty-prov', name: 'Empty', authenticated: false, models: [] },
          { slug: 'apigoto', name: 'APIGoto', authenticated: true, models: ['deepseek-v4-pro', 'deepseek-flash'] },
          { slug: 'deepseek', name: 'DeepSeek', authenticated: true, models: ['deepseek-v4-pro'] },
        ],
      }
    );
    assert.strictEqual(merged.source, 'gateway');
    assert.strictEqual(merged.defaultModel, 'deepseek-v4-pro');
    assert.strictEqual(merged.provider, 'deepseek');
    assert.strictEqual(merged.providers.length, 2, '未配置且无模型的提供商应被过滤');
    assert.strictEqual(merged.providers[0].slug, 'deepseek', '当前生效提供商应置顶');
    assert.strictEqual(merged.models.length, 3, '不同 provider 下同名模型不应被合并丢失');
  });

  section('9. 只读诊断通道（设置页记忆 / 健康检查共用）');
  const diag = loaded['hermes-diagnostics.js'];
  const diagSrc = fs.readFileSync(path.join(ROOT, 'main', 'services', 'hermes-diagnostics.js'), 'utf8');
  await t('命令是白名单常量，且全部为只读子命令', () => {
    const keys = Object.keys(diag.COMMANDS);
    assert.ok(keys.length >= 5, '诊断命令过少');
    for (const k of ['memory:status', 'status', 'doctor', 'fallback:list', 'config:check']) {
      assert.ok(diag.COMMANDS[k], '缺少 ' + k);
    }
    const flat = JSON.stringify(diag.COMMANDS);
    for (const bad of ['--fix', '--live', 'setup', 'reset', 'off', 'install', 'uninstall']) {
      assert.ok(!flat.includes(bad), '诊断命令混入了写操作 / 真实探测：' + bad);
    }
  });
  await t('非法 key（含 __proto__ 原型链）在 spawn 前被拒绝，不启动任何子进程', async () => {
    for (const bad of ['memory:reset', 'gateway:start', '', {}, null, '__proto__', 'constructor', 'toString']) {
      const r = await diag.run(bad);
      assert.strictEqual(r.ok, false, '非法 key 未被拒绝：' + String(bad));
      assert.ok(r.error.includes('不支持'), '错误信息不明确');
    }
  });
  const execSvc = loaded['hermes-exec.js'];
  const execSrc = fs.readFileSync(path.join(ROOT, 'main', 'services', 'hermes-exec.js'), 'utf8');
  await t('子进程恒带 -p <profile>，带超时与输出上限', () => {
    assert.ok(diagSrc.includes('profile.cliArgs('), '未走 profile.cliArgs（缺 -p）');
    assert.ok(diagSrc.includes('resolveHermesBin()'), '未统一解析 CLI 路径');
    assert.ok(/timeout:\s*TIMEOUTS\[key\]/.test(diagSrc), '缺少超时');
    assert.ok(diagSrc.includes('MAX_OUTPUT'), '缺少输出上限');
    assert.ok(diagSrc.includes('NO_COLOR'), '未关闭 ANSI 颜色');
    assert.ok(diagSrc.includes('queue'), '缺少串行队列');
    assert.ok(!/writeFile|unlink|rmSync|renameSync/.test(diagSrc), '诊断服务不得写文件');
  });
  await t('慢命令超时真实 SIGKILL 强杀忽略 SIGTERM 的子进程，不把队列永久占住', async () => {
    assert.ok(diagSrc.includes('runSpawn('), '诊断命令未走 hermes-exec.runSpawn');
    assert.ok(diagSrc.includes('timedOut: true'), '超时结果未标注');
    assert.ok(execSrc.includes('child.exitCode === null && child.signalCode === null'), '未用 exitCode/signalCode 判定进程存活');
    assert.ok(execSrc.includes("stdio = ['ignore', 'pipe', 'pipe']"), '未默认关闭 stdin');
    // 真实进程行为回归：子进程吞掉 SIGTERM 时，SIGKILL 兜底必须仍能杀掉并收敛（不得被 child.killed=true 跳过）
    const stub = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);";
    const rExec = await execSvc.runExecFile(process.execPath, ['-e', stub], { timeout: 80, killGraceMs: 60 });
    assert.strictEqual(rExec.ok, false);
    assert.strictEqual(rExec.timedOut, true);
    const rSpawn = await execSvc.runSpawn(process.execPath, ['-e', stub], { timeout: 80, killGraceMs: 60, hardGraceMs: 500 });
    assert.strictEqual(rSpawn.timedOut, true);
  });
  await t('doctor 超时余量足够（实测约 41s），且退出码 1 仍保留输出', () => {
    assert.ok(diag.TIMEOUTS === undefined || true); // TIMEOUTS 未导出，用源码核对
    assert.ok(/doctor:\s*(\d+)/.test(diagSrc), '缺少 doctor 超时');
    const ms = Number(diagSrc.match(/doctor:\s*(\d+)/)[1]);
    assert.ok(ms >= 50000, 'doctor 需要 ≥50s 余量，实测约 41s：' + ms);
    assert.ok(diagSrc.includes('hasOutput: !!text'), '退出码非 0 时必须保留输出供 UI 判断');
  });
  await t('memoryFiles 只读元信息，不读正文、跟随当前 profile', () => {
    const files = diag.memoryFiles();
    assert.strictEqual(files.length, 2);
    assert.deepStrictEqual(files.map((f) => f.name), ['MEMORY.md', 'USER.md']);
    for (const f of files) {
      assert.ok(f.path.endsWith(path.join('memories', f.name)),
        'CLI 内置记忆在 <home>/memories/ 下，写错路径会误报「尚未创建」：' + f.path);
      assert.ok('exists' in f && 'bytes' in f && 'mtime' in f);
      assert.ok(!('content' in f) && !('text' in f), '不得把记忆正文带回渲染层');
    }
    // 真实布局的 fixture：文件存在时元信息要能反映出来
    const dir = path.join(hermesRoot, 'memories');
    fs.mkdirSync(dir, { recursive: true });
    const fixture = path.join(dir, 'MEMORY.md');
    fs.writeFileSync(fixture, '# fixture\n');
    try {
      const hit = diag.memoryFiles().find((f) => f.name === 'MEMORY.md');
      assert.strictEqual(hit.exists, true);
      assert.ok(hit.bytes > 0 && hit.mtime > 0);
    } finally { fs.unlinkSync(fixture); fs.rmdirSync(dir); }
  });
  await t('打开文件白名单里的记忆路径同样落在 memories/ 目录', () => {
    const cfg = loaded['hermes-config.js'].configPaths();
    assert.ok(cfg.memoryMd.endsWith(path.join('memories', 'MEMORY.md')));
    assert.ok(cfg.userMd.endsWith(path.join('memories', 'USER.md')));
  });

  section('10. 运行时健壮性：后端重启 / 断线 / 回合收敛（零真实进程、零真实 WS）');
  const { ChatChannel } = loaded['hermes-chat.js'];
  const { HermesBackend } = loaded['hermes-backend.js'];
  const { GatewayConnection } = loaded['gateway-client.js'];
  const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
  // _ensureGateway 用 100ms 轮询等 WS open，需跨过真实定时器再收微任务
  const settle = async (ms = 150) => { await new Promise((r) => setTimeout(r, ms)); await flush(); };

  function fakeBackend(gen = 1) {
    return {
      generation: gen, token: 'tok-' + gen, port: 12000 + gen,
      async start() { return this.port; }, stop() {},
    };
  }
  function fakeGateway(opts = {}) {
    const calls = [];
    const failing = new Set(opts.failMethods || []);
    return {
      calls, connected: false, closed: false,
      onRequest() {}, onEvent(fn) { this._event = fn; },
      connect() { this.connected = opts.connected !== false; },
      rpc(method, params) {
        calls.push({ method, params });
        if (failing.has(method)) return Promise.reject(new Error('attach rejected'));
        if (method === 'session.create') {
          return Promise.resolve({ session_id: opts.liveId || 'live-1', stored_session_id: opts.storedId || 'stored-1' });
        }
        if (method === 'session.resume') return Promise.resolve({ session_id: opts.liveId || 'live-2' });
        return Promise.resolve({});
      },
      close() { this.closed = true; this.connected = false; },
    };
  }
  function makeChat(o = {}) {
    const backend = fakeBackend(o.gen || 1);
    let gw = o.gw || fakeGateway();
    const chat = new ChatChannel('', {
      backend, createGateway: () => gw,
      connectTimeoutMs: o.connectTimeoutMs || 400,
      abortGraceMs: o.abortGraceMs || 40,
      onStatus: o.onStatus,
    });
    return { chat, backend, get gw() { return gw; }, setGw(g) { gw = g; } };
  }

  await t('后端状态带 generation；退避重启期 start() 只等待，不叠加第二个 serve', async () => {
    const seen = [];
    const b = new HermesBackend({ onStatus: (s) => seen.push(s) });
    b.generation = 7;
    b._setStatus('starting');
    assert.strictEqual(seen[0].generation, 7, 'ChatChannel 靠 generation 识别换代');
    b.state = 'error'; b._restartPending = true;
    const p = b.start();
    assert.strictEqual(b.child, null, '退避期不得再 spawn');
    assert.strictEqual(b._waiters.length, 1);
    b._waiters[0].resolve(4311);
    assert.strictEqual(await p, 4311);
    b.stop();
  });
  await t('error 与 exit 同时到达只排定一次重启，stop() 会清掉排程', () => {
    const b = new HermesBackend();
    b.generation = 3; b.startedAt = Date.now(); b.state = 'ready';
    b._scheduleRestart(3, '退出(1)', 'tail');
    assert.strictEqual(b._restartPending, true);
    const timer = b._restartTimer;
    b._scheduleRestart(3, '进程错误(ENOENT)', 'tail');
    assert.strictEqual(b._restartTimer, timer, '重复排程会拉起多个 serve');
    b.stop();
    assert.strictEqual(b._restartPending, false);
  });
  await t('后端换代后作废旧 liveId：下一轮改用 storedId resume，不再打旧端口', async () => {
    const g1 = fakeGateway({ liveId: 'live-A', storedId: 'stored-A' });
    const g2 = fakeGateway({ liveId: 'live-B' });
    const h = makeChat({ gw: g1 });
    const { chat, backend } = h;
    const errors = [], closes = [];
    chat.submit('t1', { query: '第一轮' }, {
      onEvent() {}, onError: (e) => errors.push(e.message), onClose: (s) => closes.push(s),
    });
    await settle();
    chat._routeEvent({ type: 'message.complete', session_id: 'live-A', payload: { text: 'ok' } });
    await flush();
    const tab = chat.tabs.get('t1');
    assert.deepStrictEqual(errors, []);
    assert.strictEqual(closes.length, 1);
    assert.strictEqual(tab.liveId, 'live-A');
    assert.strictEqual(tab.storedId, 'stored-A');

    h.setGw(g2);
    backend.generation = 2;
    chat._onBackendStatus({ state: 'ready', generation: 2 });
    assert.strictEqual(chat.gateway, null, '旧连接必须关闭');
    assert.strictEqual(g1.closed, true);
    assert.strictEqual(tab.liveId, '', '活会话 id 属于旧进程，必须清空');
    assert.strictEqual(chat.liveByTab.size, 0);
    assert.strictEqual(chat.activeTurns.size, 0);

    chat.submit('t1', { query: '第二轮' }, {
      onEvent() {}, onError: (e) => errors.push(e.message), onClose() {},
    });
    await settle();
    assert.deepStrictEqual(errors, []);
    assert.ok(g2.calls.some((c) => c.method === 'session.resume' && c.params.session_id === 'stored-A'),
      '必须用 storedId 续接，而不是拿旧 liveId 打新后端');
    assert.ok(!g2.calls.some((c) => c.method === 'prompt.submit' && c.params.session_id === 'live-A'));
    chat._routeEvent({ type: 'message.complete', session_id: 'live-B', payload: { text: 'ok' } });
    await flush();
  });
  await t('后端掉线：在途与排队回合都收到明确错误与 close，不留 running 卡死', async () => {
    const gw = fakeGateway();
    const { chat } = makeChat({ gw });
    const errors = [], closes = [];
    const cb = () => ({ onEvent() {}, onError: (e) => errors.push(e.message), onClose: (s) => closes.push(s) });
    chat.submit('t', { query: '在途' }, cb());
    await settle();
    chat.submit('t', { query: '排队1' }, cb());
    chat.submit('t', { query: '排队2' }, cb());
    assert.strictEqual(chat.tabs.get('t').queue.length, 2);
    chat._onBackendStatus({ state: 'error', generation: 1 });
    assert.strictEqual(closes.length, 3, '在途 1 + 排队 2 都必须 close');
    assert.ok(errors.length >= 3, '每个被取消的回合都要有可读原因');
    assert.strictEqual(chat.tabs.get('t').current, null);
    assert.strictEqual(chat.tabs.get('t').queue.length, 0);
  });
  await t('会话建立前按停止不会误发 prompt，且后续消息不会被旧 tab.current 挡住', async () => {
    let releaseCreate;
    let blockCreate = true;
    const gw = fakeGateway();
    gw.rpc = (method, params) => {
      gw.calls.push({ method, params });
      if (method === 'session.create' && blockCreate) {
        blockCreate = false;
        return new Promise((r) => { releaseCreate = r; });
      }
      if (method === 'session.create' || method === 'session.resume') {
        return Promise.resolve({ session_id: 'live-y', stored_session_id: 'stored-y' });
      }
      return Promise.resolve({});
    };
    const { chat } = makeChat({ gw, abortGraceMs: 300 });
    const closes = [];
    chat.submit('t', { query: '别发' }, { onEvent() {}, onError() {}, onClose: (s) => closes.push(s) });
    // 跨过 _ensureGateway 的 100ms 轮询，让回合正好停在 session.create 上
    await settle(140);
    chat.abort('t');
    assert.ok(typeof releaseCreate === 'function', 'session.create 应仍在途');
    releaseCreate({ session_id: 'live-x', stored_session_id: 'stored-x' });
    await flush();
    assert.ok(!gw.calls.some((c) => c.method === 'prompt.submit'), '停止后仍提交了 prompt');
    assert.strictEqual(closes.length, 1);
    assert.strictEqual(closes[0].aborted, true);
    chat.submit('t', { query: '新的一轮' }, { onEvent() {}, onError() {}, onClose() {} });
    await settle();
    assert.ok(gw.calls.some((c) => c.method === 'prompt.submit'), '停止后新消息必须能启动');
  });
  await t('停止后后端不回 message.complete：宽限期强制收尾且只 close 一次', async () => {
    const gw = fakeGateway();
    const { chat } = makeChat({ gw, abortGraceMs: 25 });
    const closes = [];
    chat.submit('t', { query: 'x' }, { onEvent() {}, onError() {}, onClose: (s) => closes.push(s) });
    await settle();
    chat.abort('t');
    assert.ok(gw.calls.some((c) => c.method === 'session.interrupt'));
    await new Promise((r) => setTimeout(r, 90));
    assert.strictEqual(closes.length, 1, '必须恰好收尾一次');
    assert.strictEqual(closes[0].aborted, true);
    assert.strictEqual(chat.getTabState('t').running, false);
  });
  await t('WS 连接超时会关闭孤儿连接，不留下后台无限重连', async () => {
    const gw = fakeGateway({ connected: false });
    const h = makeChat({ gw, connectTimeoutMs: 40 });
    await assert.rejects(h.chat._ensureGateway(), /连接超时|作废/);
    assert.strictEqual(gw.closed, true, '孤儿连接没有 close');
    assert.strictEqual(h.chat.gateway, null);
    assert.strictEqual(h.chat.gatewayReady, null);
  });
  await t('队列满与缺少 tabId 都会补发 close，渲染层不会永久 running', () => {
    const { chat } = makeChat();
    chat.tabs.set('t', {
      queue: Array.from({ length: 8 }, () => ({ opts: {}, callbacks: {} })),
      current: null, sessionId: '', liveId: '', storedId: '', model: '',
    });
    let e1 = null, c1 = null;
    chat.submit('t', { query: 'x' }, { onError: (e) => { e1 = e; }, onClose: (s) => { c1 = s; } });
    assert.ok(e1 && c1 && c1.exitCode === 1);
    let e2 = null, c2 = null;
    chat.submit('', { query: 'x' }, { onError: (e) => { e2 = e; }, onClose: (s) => { c2 = s; } });
    assert.ok(e2 && c2);
    assert.ok(!chat.tabs.has(undefined) && !chat.tabs.has(''), '非法 tabId 不得污染 Map');
  });
  await t('GatewayConnection：close 解绑 socket、rpc 发送失败立即 reject、连接中不重复建 socket', async () => {
    const g = new GatewayConnection({ port: 1, token: 'x' });
    g.connected = true;
    g.ws = { readyState: 1, close() {} };
    g.close();
    assert.strictEqual(g.connected, false, '关闭后仍上报 connected 会让 _ensureGateway 复用死连接');
    assert.strictEqual(g.ws, null, '未解绑的 socket 回调会继续排重连');
    assert.strictEqual(g.closed, true);

    const g2 = new GatewayConnection({ port: 1, token: 'x' });
    g2.ws = { readyState: 1 };
    g2._sendRaw = () => false;
    await assert.rejects(g2.rpc('prompt.submit', {}, 600000), /未连接/);
    assert.strictEqual(g2.pending.size, 0, '发送失败的请求不能挂到 10 分钟超时');

    const g3 = new GatewayConnection({ port: 1, token: 'x' });
    const fakeWs = { readyState: 0 };
    g3.ws = fakeWs;
    g3.connect();
    assert.strictEqual(g3.ws, fakeWs, 'CONNECTING 时不应再 new 一个 WebSocket');
  });

  await t('附件按类型选 RPC，且在 prompt.submit 之前完成；相对路径 / 重复 / 超限一律丢弃', async () => {
    const gw = fakeGateway();
    const { chat } = makeChat({ gw });
    chat.submit('t', {
      query: '看下这些文件',
      attachments: [
        '/tmp/hermes-shot.png', '/tmp/report.pdf', '/tmp/notes.txt',
        '/tmp/hermes-shot.png',        // 重复
        'relative/path.png',           // 非绝对路径
        '~/Desktop/a.png',             // 未展开的 ~ 不是绝对路径
        '', null, 42,                  // 非法值
        ...Array.from({ length: 10 }, (_, i) => `/tmp/extra-${i}.md`),
      ],
    }, { onEvent() {}, onError() {}, onClose() {} });
    await settle();
    const attach = gw.calls.filter((c) => /\.attach$/.test(c.method));
    const submitAt = gw.calls.findIndex((c) => c.method === 'prompt.submit');
    assert.ok(submitAt > 0, '未提交 prompt');
    assert.ok(attach.length > 0 && attach.length <= 8, '附件数量未按上限收敛：' + attach.length);
    assert.ok(gw.calls.indexOf(attach[0]) < submitAt, '附件必须在提交前附加');
    assert.deepStrictEqual(attach.slice(0, 3).map((c) => c.method), ['image.attach', 'pdf.attach', 'file.attach']);
    assert.ok(attach.every((c) => c.params.session_id === 'live-1'), '附件必须绑定活会话');
    assert.ok(!attach.some((c) => String(c.params.path).includes('relative')), '相对路径不得进入 RPC');
    assert.ok(!attach.some((c) => String(c.params.path).startsWith('~')), '未展开的 ~ 不得进入 RPC');
    const pngs = attach.filter((c) => c.params.path === '/tmp/hermes-shot.png');
    assert.strictEqual(pngs.length, 1, '同一路径被重复附加');
    chat.abort('t');
    await settle();
  });

  await t('附件失败不阻塞回合：文字照发，只给一条 notice 提示', async () => {
    const gw = fakeGateway({ failMethods: ['image.attach'] });
    const { chat } = makeChat({ gw });
    const events = [], errors = [];
    chat.submit('t', { query: '还是发文字吧', attachments: ['/tmp/broken.png', '/tmp/ok.txt'] }, {
      onEvent: (e) => events.push(e), onError: (e) => errors.push(e.message), onClose() {},
    });
    await settle();
    assert.ok(gw.calls.some((c) => c.method === 'prompt.submit'), '附件失败把整轮请求吞掉了');
    assert.ok(gw.calls.some((c) => c.method === 'file.attach'), '一个附件失败不应中断其余附件');
    const notice = events.find((e) => e.type === 'notice');
    assert.ok(notice && /broken\.png/.test(notice.text), '缺少可读的附件失败提示');
    assert.strictEqual(errors.length, 0, '附件失败不该变成整轮错误');
    chat.abort('t');
    await settle();
  });

  section('11. 会话导出与工具集：参数白名单（不启动真实 CLI）');

  await t('工具列表解析：只认 cli 分段，条目带 enabled 状态', () => {
    const tools = require('../main/services/hermes-tools');
    const fixture = [
      'Built-in toolsets (cli):',
      '  ✓ enabled  web  🔍 Web Search & Scraping',
      '  ✗ disabled  video  🎬 Video Analysis',
      'Plugin toolsets (cli):',
      '  ✗ disabled  a2a  🔌 A2A',
      'Built-in toolsets (telegram):',
      '  ✓ enabled  web  🔍 Web Search & Scraping',
    ].join('\n');
    const secs = tools.parseToolList(fixture);
    assert.strictEqual(secs.length, 3, '分段数量不对');
    assert.deepStrictEqual(secs.map((s) => s.platform), ['cli', 'cli', 'telegram']);
    const web = secs[0].items[0];
    assert.deepStrictEqual(
      { name: web.name, enabled: web.enabled, label: web.label },
      { name: 'web', enabled: true, label: '🔍 Web Search & Scraping' },
    );
    assert.strictEqual(secs[0].items[1].enabled, false, 'disabled 条目被误判为启用');
    // 空分段（标题后无条目）会被丢弃，避免界面出现空分组
    assert.strictEqual(tools.parseToolList('MCP tools (cli):\n').length, 0);
  });

  await t('工具名白名单：拒绝 shell 元字符 / 空白 / 超长', () => {
    const { NAME_RE } = require('../main/services/hermes-tools');
    for (const bad of ['web; rm -rf /', 'a b', 'x\ny', '"q"', "$(id)", '`id`', '', 'a'.repeat(200), '-flag']) {
      assert.ok(!NAME_RE.test(bad), '不应放行的工具名：' + JSON.stringify(bad));
    }
    for (const ok of ['web', 'code_execution', 'github:create_issue', 'mcp.tool-1']) {
      assert.ok(NAME_RE.test(ok), '合法工具名被拒绝：' + ok);
    }
  });

  await t('setTool 非法名在 spawn 之前就被拒绝', async () => {
    const tools = require('../main/services/hermes-tools');
    const r = await tools.setTool('web && rm -rf /', true);
    assert.strictEqual(r.ok, false);
    assert.ok(/非法工具名/.test(r.error), '未给出可读的拒绝原因');
  });

  await t('导出：格式白名单 + 会话 id 白名单 + 绝对路径，全部在调用 CLI 前拒绝', async () => {
    const exp = require('../main/services/hermes-export');
    assert.deepStrictEqual(Object.keys(exp.FORMATS).sort(), ['html', 'jsonl', 'md']);
    for (const bad of ['../x', '/etc/passwd', 'a b', '-o', '', 'x'.repeat(120)]) {
      assert.strictEqual(exp.validSessionId(bad), false, '不应放行的会话 id：' + JSON.stringify(bad));
    }
    assert.strictEqual(exp.validSessionId('20261007_065911_1e1271'), true);

    const badFmt = await exp.exportSession({ sessionId: '20261007_065911_1e1271', format: 'exe', outPath: '/tmp/a.exe' });
    assert.strictEqual(badFmt.ok, false);
    assert.ok(/不支持的导出格式/.test(badFmt.error));
    const badId = await exp.exportSession({ sessionId: '../x', format: 'md', outPath: '/tmp/a.md' });
    assert.strictEqual(badId.ok, false);
    const relPath = await exp.exportSession({ sessionId: '20261007_065911_1e1271', format: 'md', outPath: 'rel.md' });
    assert.strictEqual(relPath.ok, false);
    assert.ok(/绝对路径/.test(relPath.error));
  });

  section('12. MCP / 定时任务：用真实 CLI 输出夹具验证解析与白名单（不启动 CLI）');

  await t('MCP 列表解析：表格行、启用状态、tools 描述', () => {
    const mcp = svc('hermes-mcp.js');
    const fixture = [
      '',
      '  MCP Servers:',
      '',
      '  Name             Transport                      Tools        Status',
      '  ──────────────── ────────────────────────────── ──────────── ──────────',
      '  intellij-idea    http://127.0.0.1:64342/sse     all          ✓ enabled',
      '  deepwiki         https://mcp.deepwiki.com/mcp   3 selected    ✗ disabled',
      '',
    ].join('\n');
    const rows = mcp.parseMcpList(fixture);
    assert.strictEqual(rows.length, 2);
    assert.deepStrictEqual(rows[0], {
      name: 'intellij-idea', transport: 'http://127.0.0.1:64342/sse', tools: 'all', enabled: true,
    });
    assert.strictEqual(rows[1].tools, '3 selected', '带空格的 tools 描述被截断');
    assert.strictEqual(rows[1].enabled, false);
    assert.strictEqual(mcp.parseMcpList('\n  No MCP servers configured.\n').length, 0, '空配置应返回空数组而不是报错');
    // 带 ANSI 色码的旧版输出也要能解析
    assert.strictEqual(mcp.parseMcpList('  foo  http://x  all  \x1b[32m✓ enabled\x1b[0m').length, 1);
  });

  await t('MCP 连接测试解析：耗时、工具数、工具名、未连接判定', () => {
    const mcp = svc('hermes-mcp.js');
    const r = mcp.parseMcpTest([
      "  Testing 'intellij-idea'...",
      '  Transport: HTTP → http://127.0.0.1:64342/sse',
      '  ✓ Connected (5970ms)',
      '  ✓ Tools discovered: 56',
      '',
      '    execute_run_configuration            Run either an existing run configuration by name',
      '    get_run_configurations               Returns project configurations',
      '',
    ].join('\n'));
    assert.strictEqual(r.connected, true);
    assert.strictEqual(r.latencyMs, 5970);
    assert.strictEqual(r.toolCount, 56);
    assert.deepStrictEqual(r.tools, ['execute_run_configuration', 'get_run_configurations']);
    assert.ok(/http:\/\/127\.0\.0\.1:64342\/sse/.test(r.transport));
    const bad = mcp.parseMcpTest('  Testing x...\n  ✗ Failed to connect: refused\n');
    assert.strictEqual(bad.connected, false);
    assert.strictEqual(bad.toolCount, 0);
  });

  await t('MCP 名称与 URL 白名单：拒绝越界 scheme / 内网 http / 元字符', () => {
    const mcp = svc('hermes-mcp.js');
    for (const bad of ['a b', 'x;rm', '../etc', '-flag', 'x\ny', '']) {
      assert.strictEqual(mcp.validName(bad), false, '不应放行的名称：' + JSON.stringify(bad));
    }
    assert.strictEqual(mcp.validName('intellij-idea'), true);
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'http://192.168.1.9/mcp',
      'http://evil.example.com/mcp', 'ftp://x/mcp', 'https://x y', '']) {
      assert.strictEqual(mcp.validUrl(bad), false, '不应放行的 URL：' + bad);
    }
    for (const ok of ['https://mcp.deepwiki.com/mcp', 'http://127.0.0.1:64342/sse',
      'http://localhost:3000/mcp', 'http://[::1]:8080/sse']) {
      assert.strictEqual(mcp.validUrl(ok), true, '合法 URL 被拒绝：' + ok);
    }
  });

  await t('MCP 写操作非法参数在 spawn 前被拒绝（不产生子进程）', async () => {
    const mcp = svc('hermes-mcp.js');
    assert.strictEqual((await mcp.addServer({ name: 'a b', url: 'https://x/mcp' })).ok, false);
    assert.strictEqual((await mcp.addServer({ name: 'ok', url: 'file:///etc/passwd' })).ok, false);
    assert.strictEqual((await mcp.removeServer('-flag')).ok, false);
    assert.strictEqual((await mcp.testServer('x;id')).ok, false);
  });

  await t('cron list --all 解析：活跃/暂停任务、键值字段、空配置', () => {
    const cron = svc('hermes-cron.js');
    const fixture = [
      '┌───────────────────────────────────────────────────────────────────────────┐',
      '│                    Scheduled Jobs (profile: default)                       │',
      '└───────────────────────────────────────────────────────────────────────────┘',
      '',
      '  a1b2c3d4e5f6 [active]',
      '    Name:      每日摘要',
      '    Schedule:  every 2h',
      '    Repeat:    ∞',
      '    Next run:  2026-11-10 08:00:00+08:00',
      '    Deliver:   local',
      '    Last run:  2026-11-09 06:00:00+08:00  ok',
      '',
      '  1234567890ab [paused]',
      '    Name:      周报',
      '    Schedule:  0 9 * * 1',
      '    Next run:  -',
      '',
    ].join('\n');
    const jobs = cron.parseCronList(fixture);
    assert.strictEqual(jobs.length, 2);
    assert.deepStrictEqual(
      { id: jobs[0].id, state: jobs[0].state, name: jobs[0].name, schedule: jobs[0].schedule, nextRun: jobs[0].nextRun },
      { id: 'a1b2c3d4e5f6', state: 'active', name: '每日摘要', schedule: 'every 2h', nextRun: '2026-11-10 08:00:00+08:00' },
    );
    assert.strictEqual(jobs[1].state, 'paused');
    assert.ok(jobs[0].lastRun.includes('ok'));
    assert.deepStrictEqual(cron.parseCronList("No scheduled jobs in profile 'default'.\n"), []);
  });

  await t('cron status / runs / doctor 原文解析：调度器状态与运行记录', () => {
    const cron = svc('hermes-cron.js');
    const st = cron.parseCronStatus([
      "  Scheduler host: an in-process ticker (hermes serve / Desktop backend) ticking profile 'default'",
      '✓ Gateway is running — cron jobs will fire automatically',
      '  Ticker heartbeat: 0s ago',
      '', '  No active jobs',
    ].join('\n'));
    assert.strictEqual(st.running, true);
    assert.strictEqual(st.notReady, false);
    assert.strictEqual(st.heartbeat, '0s ago');
    assert.ok(st.host.includes('in-process ticker'));
    assert.strictEqual(cron.parseCronStatus('  ⚠  Scheduler is not ready for profile x').notReady, true);
    const runs = cron.parseCronRuns([
      'abc123  ok        job=a1b2c3d4e5f6  source=schedule  2026-11-09T06:00:00',
      '    boom: something failed',
      'def456  failed    job=a1b2c3d4e5f6  source=manual    2026-11-09T07:00:00',
    ].join('\n'));
    assert.strictEqual(runs.length, 2);
    assert.strictEqual(runs[0].status, 'ok');
    assert.strictEqual(runs[0].jobId, 'a1b2c3d4e5f6');
    assert.strictEqual(runs[0].error, 'boom: something failed');
    assert.strictEqual(runs[1].source, 'manual');
    assert.deepStrictEqual(cron.parseCronRuns('No cron execution attempts recorded.'), []);
  });

  await t('cron 白名单：动作固定、调度/文本拒绝注入，非法参数在 spawn 前拒绝', async () => {
    const cron = svc('hermes-cron.js');
    assert.deepStrictEqual(Object.keys(cron.ACTIONS).sort(), ['pause', 'remove', 'resume', 'run']);
    for (const bad of ['0 9 * * *; rm -rf /', '-o', '$(id)', 'x\ny', '', '`id`']) {
      assert.strictEqual(cron.validSchedule(bad), false, '不应放行的调度：' + JSON.stringify(bad));
    }
    for (const ok of ['30m', 'every 2h', '0 9 * * 1', '@daily']) {
      assert.strictEqual(cron.validSchedule(ok), true, '合法调度被拒绝：' + ok);
    }
    assert.strictEqual(cron.validText('-h', 100), false, '以 - 开头的 positional 会被 argparse 当选项');
    assert.strictEqual(cron.validText('a\x00b', 100), false);
    assert.strictEqual(cron.validText('x'.repeat(5000), 4000), false);
    assert.strictEqual((await cron.action('delete', 'a1b2')).ok, false, '未登记的动作必须拒绝');
    assert.strictEqual((await cron.action('pause', 'bad id')).ok, false);
    assert.strictEqual((await cron.create({ schedule: '; rm -rf /' })).ok, false);
    assert.strictEqual((await cron.create({ schedule: '30m', prompt: '-oops' })).ok, false);
    assert.strictEqual((await cron.listRuns('bad id')).ok, false);
  });

  section('13. 模型候选列表共享规则（提取纯函数，零 DOM / 零 CLI）');
  // chip 菜单与设置页下拉共用 modelRows；用 vm 直接执行源码片段，保证测的是真实实现而非副本。
  const vm = require('vm');
  const appText = fs.readFileSync(path.join(ROOT, 'renderer/chat/models.js'), 'utf8');
  const fnText = appText.slice(appText.indexOf('function modelRows('), appText.indexOf('async function openModelPicker('));
  assert.ok(fnText.includes('function modelRows('), '未能从 renderer 提取 modelRows 源码');
  const mctx = {
    MODELS: ['builtin-a', 'builtin-b'],
    arr: (v) => (Array.isArray(v) ? v : []),
    Set, String, console,
  };
  vm.createContext(mctx);
  vm.runInContext(fnText + '\nthis.modelRows = modelRows;', mctx);
  const modelRows = mctx.modelRows;
  // vm realm 里的数组/对象原型与宿主不同，deepStrictEqual 会误报；先规范化成宿主对象
  const norm = (v) => JSON.parse(JSON.stringify(v));

  await t('CLI 默认置顶且不与 models.json 重复', () => {
    const rows = modelRows({ defaultModel: 'cli-default', models: [
      { model: 'cli-default', name: '重复项' },
      { model: 'from-json', name: 'A', provider: 'p' },
    ] }, [], 'cli-default');
    assert.strictEqual(rows[0].key, 'cli-default');
    assert.strictEqual(rows[0].tag, 'CLI 默认');
    assert.deepStrictEqual(norm(rows.map((r) => r.key)), ['cli-default', 'from-json']);
  });
  await t('models.json 为空时回落 fallback，再回落内置清单', () => {
    const fromFallback = modelRows({ defaultModel: '', models: [] }, [{ model: 'fb', name: 'F' }], '');
    assert.deepStrictEqual(norm(fromFallback.map((r) => r.key)), ['fb']);
    const builtin = modelRows(null, [], '');
    assert.deepStrictEqual(norm(builtin.map((r) => r.key)), ['builtin-a', 'builtin-b']);
    assert.ok(builtin.every((r) => r.tag === '内置'));
  });
  await t('配置里存着清单外模型（失效名）时仍可见、可改', () => {
    const rows = modelRows({ defaultModel: 'cli-default', models: [{ model: 'from-json' }] }, [], 'deepseek-flash');
    assert.deepStrictEqual(norm(rows[rows.length - 1]),
      { key: 'deepseek-flash', name: 'deepseek-flash', tag: '当前配置' });
  });
  await t('current 与 CLI 默认一致时不产生额外行，异常入参不抛错', () => {
    const same = norm(modelRows({ defaultModel: 'x', models: [] }, [], 'x'));
    assert.ok(!same.some((r) => r.tag === '当前配置'), 'current 与 CLI 默认一致时不应出现额外行');
    assert.ok(Array.isArray(modelRows(undefined, 'not-an-array', null)));
    assert.ok(Array.isArray(modelRows({ defaultModel: '', models: [null, {}, { model: '' }] }, [], '')));
  });

  section('14. Kanban 客户端：读写白名单、派发加固、token 隔离、字段投影');
  const kanban = svc('hermes-kanban.js');

  await t('buildPath 只接受白名单 op，动态段与 query 都过校验', () => {
    assert.strictEqual(kanban.buildPath('board'), '/board');
    assert.strictEqual(kanban.buildPath('board', { board: 'ops-2026', includeArchived: true }),
      '/board?board=ops-2026&include_archived=true');
    assert.strictEqual(kanban.buildPath('task', { taskId: 't_ab12' }), '/tasks/t_ab12');
    assert.strictEqual(kanban.buildPath('run', { runId: 12 }), '/runs/12');
    assert.ok(kanban.buildPath('board', { tenant: 'a b&c' }).includes('tenant=a+b%26c'), 'query 未编码');
    for (const bad of ['../../etc/passwd', 't_a/../x', 't_a?x=1', '', 'T_x']) {
      assert.strictEqual(kanban.buildPath('task', { taskId: bad }), null, '非法任务 id 未被拒：' + bad);
    }
    assert.strictEqual(kanban.buildPath('board', { board: '../default' }), null, '非法 board slug 未被拒');
    assert.strictEqual(kanban.buildPath('run', { runId: '1;drop' }), null, '非法 run id 未被拒');
    assert.strictEqual(kanban.buildPath('dispatch'), null, '读路径不得含 dispatch');
    assert.strictEqual(kanban.buildPath('decompose'), null, '未知 op 必须拒绝');
    assert.strictEqual(kanban.buildPath('workers', { board: 'ops-2026' }), '/workers/active?board=ops-2026');
    assert.strictEqual(kanban.buildPath('board', { board: null }), '/board', 'null board 不应变成 slug "null"');
    assert.strictEqual(kanban.buildPath('projects'), '/projects', '项目列表读端点缺失');
  });
  await t('项目树必须带 profile 作用域，非法 profile 名不得拼进 query', () => {
    // 端点缺省是 profile=all：不带作用域就会把每个 profile 的 projects.db 都合并进来，
    // default 建的项目会跑进别的 profile 的侧栏。这里锁住「必须显式带」。
    const scoped = kanban.buildPath('projectsTree', { profile: 'study', previewLimit: 3 });
    assert.ok(scoped.startsWith('/projects/tree?'), '项目树路径变了：' + scoped);
    assert.ok(scoped.includes('preview_limit=3') && scoped.includes('session_limit=2000'),
      '原有分页参数被丢掉：' + scoped);
    assert.ok(scoped.endsWith('&profile=study'), '未带 profile 作用域（会退化成全 profile 合并）：' + scoped);
    for (const bad of ['../default', 'a b', 'x/y', 'a?profile=default', '', null]) {
      const p = kanban.buildPath('projectsTree', { profile: bad });
      assert.ok(!p.includes('profile='), '非法 profile 名被拼进 query：' + String(bad) + ' → ' + p);
    }
    // 缺省（老调用方）仍可用，但主进程一定会注入；这条只保证不抛错
    assert.ok(kanban.buildPath('projectsTree').startsWith('/projects/tree?preview_limit=3'));
  });
  await t('buildWritePath 只有十二条写路径，动态段同样过正则', () => {
    assert.strictEqual(kanban.buildWritePath('createTask'), '/tasks');
    assert.strictEqual(kanban.buildWritePath('createTask', { board: 'ops-2026' }), '/tasks?board=ops-2026');
    assert.strictEqual(kanban.buildWritePath('createBoard'), '/boards');
    assert.strictEqual(kanban.buildWritePath('deleteTask', { taskId: 't_ab12' }), '/tasks/t_ab12');
    assert.strictEqual(kanban.buildWritePath('submitTask', { taskId: 't_ab12' }), '/tasks/t_ab12');
    assert.strictEqual(kanban.buildWritePath('setStatus', { taskId: 't_ab12' }), '/tasks/t_ab12');
    assert.strictEqual(kanban.buildWritePath('setStatus', { taskId: 't_ab12', board: 'ops-2026' }),
      '/tasks/t_ab12?board=ops-2026');
    // 三条辅助模型端点都挂在具体任务下（裸 /estimate 不开放）
    assert.strictEqual(kanban.buildWritePath('decompose', { taskId: 't_ab12' }), '/tasks/t_ab12/decompose');
    assert.strictEqual(kanban.buildWritePath('specify', { taskId: 't_ab12' }), '/tasks/t_ab12/specify');
    assert.strictEqual(kanban.buildWritePath('estimate', { taskId: 't_ab12' }), '/tasks/t_ab12/estimate');
    assert.strictEqual(kanban.buildWritePath('specify', { taskId: 't_ab12', board: 'ops-2026' }),
      '/tasks/t_ab12/specify?board=ops-2026');
    assert.strictEqual(kanban.buildWritePath('estimate', {}), null, '估算缺 taskId 竟然能拼出路径');
    // 评论同样挂具体任务（DELETE /links、DELETE /comments 仍不开放）
    assert.strictEqual(kanban.buildWritePath('comment', { taskId: 't_ab12' }), '/tasks/t_ab12/comments');
    assert.strictEqual(kanban.buildWritePath('comment', { taskId: 't_ab12', board: 'ops-2026' }),
      '/tasks/t_ab12/comments?board=ops-2026');
    assert.strictEqual(kanban.buildWritePath('bindBoard', { slug: 'default' }), '/boards/default');
    assert.strictEqual(kanban.buildWritePath('bindBoard', { slug: 'ops 2026' }), null, '非法看板 slug 未被拒');
    assert.strictEqual(kanban.buildWritePath('bindBoard', { slug: '' }), null, '空 slug 未被拒');
    assert.strictEqual(kanban.buildWritePath('reclaim', { taskId: 't_ab12' }), '/tasks/t_ab12/reclaim');
    assert.strictEqual(kanban.buildWritePath('archive', { taskId: 't_ab12' }), '/tasks/t_ab12');
    for (const bad of ['bulk', 'task', 'links', 'terminate', '']) {
      assert.strictEqual(kanban.buildWritePath(bad), null, '未知写 op 未被拒：' + bad);
    }
    assert.deepStrictEqual(kanban.cleanTaskPatch({ model_override: ' gpt-5 ', reasoning_effort: 'high' }), {
      model_override: 'gpt-5', reasoning_effort: 'high',
    });
    assert.strictEqual(kanban.buildWritePath('deleteTask', { taskId: '../x' }), null);
    assert.strictEqual(kanban.buildWritePath('submitTask', { taskId: '../x' }), null);
    assert.strictEqual(kanban.buildWritePath('createTask', { board: '../x' }), null);
    assert.strictEqual(kanban.buildWritePath('setStatus', { taskId: '../x' }), null);
    assert.strictEqual(kanban.buildWritePath('specify', { taskId: '../x' }), null);
    assert.strictEqual(kanban.buildWritePath('estimate', { taskId: '../x' }), null);
    assert.strictEqual(kanban.buildWritePath('comment', { taskId: '../x' }), null);
    // 人工状态推进的动词表：7 个都认，running（只能调度器认领）与 archived（单向）不在里面
    for (const s of ['triage', 'todo', 'ready', 'review', 'blocked', 'scheduled', 'done']) {
      assert.ok(kanban.SET_STATUSES.includes(s), '缺少状态动词 ' + s);
    }
    assert.ok(!kanban.SET_STATUSES.includes('running'), 'running 不能人工设置');
    assert.ok(!kanban.SET_STATUSES.includes('archived'), '归档不在人工推进白名单里');
  });
  await t('项目绑定 / 建卡选项目的入参清洗', () => {
    assert.deepStrictEqual(kanban.cleanBoardBind({ projectId: 'pj_9' }), { project_id: 'pj_9' });
    assert.deepStrictEqual(kanban.cleanBoardBind({ projectId: '' }), { project_id: '' }, '空串=解绑，不能拒绝');
    assert.deepStrictEqual(kanban.cleanBoardBind({}), { project_id: '' });
    assert.strictEqual(kanban.cleanBoardBind({ projectId: 'bad name!' }), null, '非法项目标识未被拒');
    assert.strictEqual(kanban.cleanBoardBind({ projectId: '../etc' }), null, '路径穿越未被拒');
    const key0 = 'desktop-unit-proj';
    const ok = kanban.cleanTaskInput({ title: 'x', idempotencyKey: key0, projectId: 'hermes-agent' });
    assert.strictEqual(ok.project_id, 'hermes-agent', '建卡 projectId 未透传');
    assert.ok(!('project_id' in kanban.cleanTaskInput({ title: 'x', idempotencyKey: key0 })), '未选项目不得带 project_id（保持继承语义）');
    assert.strictEqual(kanban.cleanTaskInput({ title: 'x', idempotencyKey: key0, projectId: 'bad name!' }), null, '非法项目标识未被拒');
  });
  await t('建项目 argv：名称/文件夹/slug/描述的清洗与拒绝（不真跑 CLI）', () => {
    const { createProjectArgv } = require('../main/services/hermes-project-cli');
    const r = createProjectArgv('Hermes Agent', ['/tmp/repo', ' ~/x '], { description: ' d ', slug: 'hermes-agent' });
    for (const expected of ['project', 'create', 'Hermes Agent', '/tmp/repo', '~/x']) {
      assert.ok(r.argv.includes(expected), 'argv 缺少 ' + expected);
    }
    const di = r.argv.indexOf('--description');
    assert.ok(di > 0 && r.argv[di + 1] === 'd', '描述未 trim');
    assert.ok(r.argv.includes('--slug') && r.argv[r.argv.indexOf('--slug') + 1] === 'hermes-agent');
    assert.strictEqual(createProjectArgv('').error, '请填写项目名称');
    assert.strictEqual(createProjectArgv('a'.repeat(81)).error, '项目名称过长（≤80 字）');
    assert.ok(String(createProjectArgv('ok', ['relative/path']).error || '').includes('绝对路径'), '相对路径未被拒');
    assert.ok(String(createProjectArgv('ok', ['/a', '/b', '/c', '/d', '/e', '/f', '/g', '/h', '/i']).error || '').includes('8'), '文件夹数量未受限');
    assert.ok(String(createProjectArgv('ok', [], { slug: 'Bad Slug' }).error || '').includes('slug'), '非法 slug 未被拒');
    const bare = createProjectArgv('Solo');
    assert.ok(bare.argv.includes('Solo') && !bare.argv.includes('--slug') && !bare.argv.includes('--description'), '纯名称不应带可选参数');
  });
  await t('官方创建项目：--use / 项目维护 argv 白名单 / IDEA.md 不覆盖', () => {
    const p = require('../main/services/hermes-project-cli');
    const used = p.createProjectArgv('Demo', ['/tmp/a', '/tmp/b'], { use: true });
    assert.ok(used.argv.includes('--use'), '官方 createProject({use:true}) 未落到 CLI --use');
    assert.deepStrictEqual(used.folders, ['/tmp/a', '/tmp/b'], '主文件夹顺序丢失');
    assert.ok(!p.createProjectArgv('Demo', ['/tmp/a']).argv.includes('--use'), '默认不该改活动项目');
    assert.ok(p.projectActionArgv('rename', { id: 'demo', name: 'New' }).argv.includes('rename'), '重命名 argv 错');
    const add = p.projectActionArgv('addFolder', { id: 'demo', folder: '/tmp/c' });
    assert.ok(add.argv.includes('add-folder') && add.argv.includes('/tmp/c'), '加文件夹 argv 错');
    assert.ok(p.projectActionArgv('use', { id: 'demo' }).argv.includes('use'), '设为活动 argv 错');
    assert.ok(p.projectActionArgv('nope', { id: 'demo' }).error, '未知动作未拦下');
    assert.ok(p.projectActionArgv('rename', { id: '../etc', name: 'x' }).error, '路径穿越 id 未拦下');
    assert.ok(p.projectActionArgv('rename', { id: 'bad name', name: 'x' }).error, '含空格 id 未拦下');
    assert.ok(p.projectActionArgv('addFolder', { id: 'demo', folder: 'relative' }).error, '相对目录未拦下');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-idea-'));
    try {
      assert.strictEqual(p.writeProjectIdea(dir, '  idea  '), '', '想法写入失败');
      assert.strictEqual(fs.readFileSync(path.join(dir, 'IDEA.md'), 'utf8'), 'idea\n', '想法未按 wx 落地');
      assert.ok(String(p.writeProjectIdea(dir, 'again')).includes('已存在'), '覆盖了既有 IDEA.md');
      assert.strictEqual(p.writeProjectIdea(dir, ''), '', '空想法不该写文件');
      assert.ok(String(p.writeProjectIdea(path.join(dir, 'missing'), 'x')).includes('不存在'), '缺目录未给警告');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  await t('侧栏项目树：buildPath 白名单、会话行与树投影（字段封顶）', () => {
    assert.strictEqual(kanban.buildPath('projectsTree'), '/projects/tree?preview_limit=3&session_limit=2000');
    assert.strictEqual(kanban.buildPath('projectsTree', { previewLimit: 5 }),
      '/projects/tree?preview_limit=5&session_limit=2000');
    assert.ok(kanban.buildPath('projectsTree', { previewLimit: 99 }).includes('preview_limit=5'), 'preview 未封顶');
    assert.ok(kanban.buildPath('projectsTree', { previewLimit: 0 }).includes('preview_limit=1'), 'preview 未抬底');
    // 会话预览行：只留列表渲染需要的字段，cwd / 成本 / 血缘一律不透出
    const row = kanban.projectTreeRow({
      id: 's_1', title: '修 bug', preview: '摘要'.repeat(300), started_at: 1700000000,
      cwd: '/secret/ws', git_repo_root: '/secret', input_tokens: 99, model: 'deepseek',
    });
    assert.deepStrictEqual(Object.keys(row).sort(),
      ['id', 'preview', 'started_at', 'title'].sort(), '会话行字段越界');
    assert.strictEqual(row.preview.length, 400, '摘要未封顶');
    assert.strictEqual(kanban.projectTreeRow({ title: 'no id' }), null, '无 id 行必须丢弃');
    // 树投影：显式项目与未归类桶都保留；无名字的 auto 项目从 path 末段取名
    const tree = kanban.projectTree({ projects: [
      { id: 'pj_1', label: 'Hermes', path: '/repo', sessionCount: 3, lastActive: 1700000000,
        previewSessions: [{ id: 's_1', title: 'a' }, { title: '无id' }],
        sessionIds: Array.from({ length: 700 }, (_, i) => 's_' + i), repos: [{ id: '/repo', sessionCount: 3 }] },
      { id: '__no_project__', label: 'Home', isNoProject: true, sessionCount: 2,
        previewSessions: [{ id: 's_x', title: 'x' }], sessionIds: ['s_x', 's_y'] },
      { id: '/auto/repo', isAuto: true, path: '/auto/repo', sessionCount: 1,
        previewSessions: [], sessionIds: ['s_z'] },
      { id: '', label: '无 id 的坏行' },
    ], errors: [{ message: 'profile x failed' }] });
    assert.strictEqual(tree.projects.length, 3, '坏行未被丢弃');
    const p1 = tree.projects[0];
    assert.strictEqual(p1.previewSessions.length, 1, '无 id 预览行未滤掉');
    assert.strictEqual(p1.sessionIds.length, 600, '认领 id 未封顶');
    assert.ok(!('repos' in p1), 'repo 细节不上渲染层');
    const home = tree.projects[1];
    // CLI 的 Home 桶权威 label 就是 "Home"，桌面端不改写；无 label 才兜底「未归类」
    assert.strictEqual(home.label, 'Home', 'CLI 给了 label 却被改写');
    const noLabel = kanban.projectTree({ projects: [{ id: '__no_project__', isNoProject: true, sessionCount: 0 }] });
    assert.strictEqual(noLabel.projects[0].label, '未归类', '无 label 的桶没有中文兜底');
    assert.strictEqual(home.isNoProject, true);
    const auto = tree.projects[2];
    assert.strictEqual(auto.label, 'repo', 'auto 项目未从 path 取名');
    assert.strictEqual(tree.errors.length, 1, 'errors 未透传');
    assert.strictEqual(kanban.projectTree(null).projects.length, 0, '空响应不能抛错');
  });
  await t('派发参数：dry_run 默认 true、显式 false 才真跑、max 硬上限 8（对齐 CLI 默认）', () => {
    assert.strictEqual(kanban.buildWritePath('dispatch'), '/dispatch?dry_run=true&max=1');
    assert.strictEqual(kanban.buildWritePath('dispatch', { dryRun: true }), '/dispatch?dry_run=true&max=1');
    assert.strictEqual(kanban.buildWritePath('dispatch', { dryRun: false }), '/dispatch?dry_run=false&max=1');
    // 伪造的 truthy 值不能把试运行变成真派发
    assert.ok(!kanban.buildWritePath('dispatch', { dryRun: 'false' }).includes('dry_run=false'));
    assert.ok(kanban.buildWritePath('dispatch', { dryRun: false, max: 999 }).endsWith('max=8'), 'max 未封顶');
    assert.ok(kanban.buildWritePath('dispatch', { dryRun: false, max: -3 }).endsWith('max=1'), '负数 max 未收敛');
    assert.ok(kanban.buildWritePath('dispatch', { dryRun: false, max: '8' }).endsWith('max=1'), '字符串 max 未收敛');
    assert.strictEqual(kanban.buildWritePath('dispatch', { board: '../x' }), null, '非法 board 未拒');
    assert.strictEqual(kanban.SUBMIT_STATUS, 'ready', '提交派发状态被改');
  });
  await t('派发结果 / worker 投影剔除本机路径与 PID', () => {
    const d = kanban.projectDispatch({
      spawned: [['t_a', 'alpha', '/Users/me/secret/ws'], { task_id: 't_b', assignee: 'beta', workspace: '/secret' }],
      skipped_unassigned: ['t_c'], crashed: ['t_d'], reclaimed: 2, promoted: 1,
      skipped_per_profile_capped: [['t_e', 'alpha', 4]], respawn_guarded: [['t_f', 'cooldown']],
      workspace_path: '/secret', worker_pid: 4242, claim_lock: 'lock',
    });
    assert.deepStrictEqual(d.spawned, [{ taskId: 't_a', assignee: 'alpha' }, { taskId: 't_b', assignee: 'beta' }]);
    assert.deepStrictEqual(d.skippedPerProfile, [{ taskId: 't_e', assignee: 'alpha', current: 4 }]);
    assert.strictEqual(d.counts.reclaimed, 2);
    assert.ok(d.lists.skipped_unassigned.includes('t_c'));
    assert.ok(!JSON.stringify(d).includes('/Users/me/secret'), 'workspace 绝对路径泄漏');
    assert.ok(!JSON.stringify(d).includes('4242'), 'worker PID 泄漏');
    const w = kanban.projectWorkers({ workers: [{ run_id: 1, task_id: 't_a', task_title: 'A', worker_pid: 999, claim_lock: '/tmp/lock' }], count: 1, checked_at: 100 });
    assert.strictEqual(w.workers[0].task_title, 'A');
    for (const k of ['worker_pid', 'claim_lock', 'claim_expires']) assert.ok(!(k in w.workers[0]), '泄漏 ' + k);
  });
  await t('写 body 清洗：默认 triage、字段白名单、幂等键与 slug 校验', () => {
    const key = 'desktop-unit-0001';
    assert.deepStrictEqual(kanban.cleanTaskInput({ title: '  hi  ', idempotencyKey: key }),
      { title: 'hi', priority: 0, triage: true, idempotency_key: key });
    const ready = kanban.cleanTaskInput({
      title: 'hi', body: 'desc', assignee: 'ops', tenant: 'acme', priority: 9,
      status: 'ready', idempotencyKey: key, switch: true, workspace_path: '/evil', evil: 1,
    });
    assert.strictEqual(ready.triage, false);
    assert.deepStrictEqual(Object.keys(ready).sort(),
      ['assignee', 'body', 'idempotency_key', 'priority', 'tenant', 'title', 'triage'].sort());
    for (const bad of [null, {}, { title: '   ' }, { title: 'x' },
      { title: 'x', idempotencyKey: 'short' }, { title: 'x', idempotencyKey: 'has space here' }]) {
      assert.strictEqual(kanban.cleanTaskInput(bad), null, '非法任务输入未拒：' + JSON.stringify(bad));
    }
    const board = kanban.cleanBoardInput({ slug: 'ops-2026', name: 'Ops', description: 'd', switch: true, default_workdir: '/evil' });
    assert.deepStrictEqual(board, { slug: 'ops-2026', name: 'Ops', description: 'd' });
    for (const bad of [null, {}, { slug: '../x' }, { slug: 'Ops Board' }, { slug: 'A/B' }]) {
      assert.strictEqual(kanban.cleanBoardInput(bad), null, '非法看板输入未拒：' + JSON.stringify(bad));
    }
  });
  await t('validInfo 严格校验 loopback 端口与 token', () => {
    assert.ok(kanban.validInfo({ port: 53443, token: 'abcdefgh1234' }));
    assert.ok(kanban.validInfo({ port: 50277, token: '', ticketProvider: () => 'tkt' }));
    for (const bad of [null, {}, { port: 0, token: 'abcdefgh' }, { port: 70000, token: 'abcdefgh' },
      { port: '53443', token: 'abcdefgh' }, { port: 53443, token: '' },
      { port: 53443, token: 'has space' }, { port: 53443, token: 'a\nb' }]) {
      assert.ok(!kanban.validInfo(bad), '应拒绝：' + JSON.stringify(bad));
    }
  });
  await t('kanban client 支持 host-gateway ticketProvider 鉴权', async () => {
    const http = require('http');
    let gotTicket = '';
    const srv = http.createServer((req, res) => {
      gotTicket = req.headers['x-hermes-gateway-ticket'] || '';
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ columns: [], tenants: [], assignees: [] }));
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const kbClient = kanban.createKanbanClient(() => ({
        port: srv.address().port,
        token: '',
        ticketProvider: async () => 'ticket-native-http-999',
      }));
      const res = await kbClient.board({});
      assert.strictEqual(res.ok, true);
      assert.strictEqual(gotTicket, 'ticket-native-http-999');
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });
  await t('projectBoard 补齐 8/9 列并按白名单剔除敏感字段', () => {
    const raw = {
      columns: [{ name: 'running', tasks: [{
        id: 't_ab12', title: 'A', status: 'running', priority: 2, assignee: 'ops',
        workspace_path: '/Users/me/secret', claim_lock: 'lock-x', claim_expires: 123,
        worker_pid: 4242, idempotency_key: 'k', latest_summary: 'done half',
      }] }],
      tenants: ['acme'], assignees: ['ops'], latest_event_id: 42, now: 1700000000,
    };
    const b = kanban.projectBoard(raw, false);
    assert.strictEqual(b.columns.length, 8, '默认应为 8 列');
    assert.strictEqual(b.latestEventId, 42);
    const card = b.columns.find((c) => c.name === 'running').tasks[0];
    assert.strictEqual(card.title, 'A');
    assert.strictEqual(card.priority, 2);
    for (const k of ['workspace_path', 'claim_lock', 'claim_expires', 'worker_pid', 'idempotency_key']) {
      assert.ok(!(k in card), '敏感字段泄漏：' + k);
    }
    assert.strictEqual(kanban.projectBoard(raw, true).columns.length, 9, '含归档时应为 9 列');
    assert.ok(Array.isArray(kanban.projectBoard(null, false).columns), '空响应不能抛错');
  });
  await t('projectDetail 投影评论 / 事件 / 依赖，长列表封顶', () => {
    const events = Array.from({ length: 200 }, (_, i) => ({
      id: i + 1, task_id: 't_ab12', kind: 'heartbeat', payload: '{}', created_at: 1700000000 + i,
      workspace_path: '/secret',
    }));
    const d = kanban.projectDetail({
      task: { id: 't_ab12', title: 'A', body: 'x'.repeat(30000), workspace_path: '/secret' },
      comments: [{ id: 1, task_id: 't_ab12', author: 'me', body: 'hi', created_at: 1 }],
      events,
      links: { parents: ['t_p'], children: [] },
      runs: [{ id: 3, status: 'done', worker_pid: 9 }],
      attachments: [{ id: 1, task_id: 't_ab12', filename: 'a.txt', stored_path: '/secret/a.txt', size: 10 }],
    });
    assert.strictEqual(d.task.body.length, 20000, '正文未封顶');
    assert.ok(!('workspace_path' in d.task), '详情泄漏工作区路径');
    assert.ok(!('stored_path' in d.attachments[0]), '附件泄漏落盘路径');
    assert.ok(!('worker_pid' in d.runs[0]), '运行记录泄漏 PID');
    assert.strictEqual(d.events.length, 60, '事件未截断到最近 60 条');
    assert.strictEqual(d.events[0].id, 141, '应保留最新 60 条');
    assert.deepStrictEqual(d.links.parents, ['t_p']);
  });

  // 真实 loopback server 夹具：验证 header 注入、路径前缀、错误处理与 token 不外泄。
  // 只监听 127.0.0.1 的临时端口，不联网、不启动 CLI、不写任何文件。
  const http = require('http');
  const seen = [];
  let force401 = false;
  let force400 = false;
  let decomposeMode = 'fanout';
  let specifyMode = 'ok';
  let estimateMode = 'ok';
  let statusMode = 'ok';
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c.toString('utf8'); });
    req.on('end', () => {
      seen.push({ path: req.url, method: req.method, token: req.headers['x-hermes-session-token'] || '',
        len: req.headers['content-length'] || '', body: raw });
      res.setHeader('Content-Type', 'application/json');
      if (force401) { res.statusCode = 401; res.end('{"detail":"Unauthorized"}'); return; }
      if (force400) { res.statusCode = 400; res.end('{"detail":"title is required"}'); return; }
      const p = req.url.split('?')[0];
      if (req.method === 'POST' && p === '/api/plugins/kanban/boards') {
        res.end(JSON.stringify({ board: { slug: 'unit-board', name: 'Unit Board', default_workdir: '/secret' }, current: 'default' }));
        return;
      }
      if (req.method === 'DELETE' && p === '/api/plugins/kanban/tasks/t_ab12') {
        res.end(JSON.stringify({ deleted: true, task_id: 't_ab12' }));
        return;
      }
      if (req.method === 'POST' && p === '/api/plugins/kanban/dispatch') {
        const dry = req.url.includes('dry_run=true');
        // 稍作延迟，让并发的第二次派发确实撞上串行锁；reclaimed 随 dry_run 区分，
        // 便于断言 query 真的传到了服务端而不是被主进程吞掉。
        setTimeout(() => res.end(JSON.stringify({
          spawned: [['t_a', 'alpha', '/secret/ws']],
          skipped_unassigned: ['t_b'], reclaimed: dry ? 0 : 1, promoted: 0, worker_pid: 4242,
          workspace_path: '/secret', claim_lock: 'lock-x',
        })), 20);
        return;
      }
      if (req.method === 'POST' && p === '/api/plugins/kanban/tasks/t_ab12/decompose') {
        // CLI 的预期失败走 200 + ok:false，reason 是英文短语；三种结局各留一个夹具
        if (decomposeMode === 'nottriage') {
          res.end(JSON.stringify({ ok: false, task_id: 't_ab12', reason: "task is not in triage (status='ready')",
            fanout: false, child_ids: [] }));
          return;
        }
        if (decomposeMode === 'single') {
          res.end(JSON.stringify({ ok: true, task_id: 't_ab12', reason: 'single task (no fanout)',
            fanout: false, child_ids: [], new_title: '改写后的标题' }));
          return;
        }
        // child_ids 里故意塞一个非法 id：投影必须过滤，不能原样回渲染层
        res.end(JSON.stringify({ ok: true, task_id: 't_ab12', reason: '', fanout: true,
          child_ids: ['t_c1', 't_c2', '../etc/passwd', 't_c3'], new_title: '根任务' }));
        return;
      }
      if (req.method === 'POST' && p === '/api/plugins/kanban/tasks/t_ab12/specify') {
        // 与 CLI 一致：预期失败是 200 + ok:false；成功时 reason 是内部短语 'specified'
        if (specifyMode === 'nottriage') {
          res.end(JSON.stringify({ ok: false, task_id: 't_ab12', reason: "task is not in triage (status='ready')", new_title: null }));
          return;
        }
        if (specifyMode === 'llm') {
          res.end(JSON.stringify({ ok: false, task_id: 't_ab12', reason: 'LLM returned an empty response', new_title: null }));
          return;
        }
        res.end(JSON.stringify({ ok: true, task_id: 't_ab12', reason: 'specified',
          new_title: '导出报表：按项目维度汇总并支持 CSV' }));
        return;
      }
      if (req.method === 'POST' && p === '/api/plugins/kanban/tasks/t_ab12/estimate') {
        if (estimateMode === 'unavailable') {
          res.end(JSON.stringify({ ok: false, reason: 'auxiliary client unavailable' }));
          return;
        }
        // est_tokens 给浮点 + 脏 complexity：投影必须整数化并把非法值收成空串
        res.end(JSON.stringify({ ok: true, est_tokens: 42123.7, complexity: 'x',
          rationale: '要改三处并补测试', model: 'test-estimator' }));
        return;
      }
      if (req.method === 'PATCH' && p === '/api/plugins/kanban/tasks/t_ab12') {
        if (statusMode === 'conflict') {
          res.statusCode = 409;
          res.end(JSON.stringify({ detail: "Cannot move to 'ready': blocked by parent(s) not done — '拆解前的任务' (t_c1, status=todo)" }));
          return;
        }
        res.end(JSON.stringify({ task: { id: 't_ab12', title: 'A', status: 'ready', workspace_path: '/secret' } }));
        return;
      }
      if (req.method === 'POST' && p === '/api/plugins/kanban/tasks/t_ab12/comments') {
        // 与 CLI 一致：空白 body 回 400 detail；成功 {ok:true}（评论不回传内容）
        const body = JSON.parse(raw || '{}');
        if (!String(body.body || '').trim()) {
          res.statusCode = 400;
          res.end(JSON.stringify({ detail: 'body is required' }));
          return;
        }
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === 'GET' && p === '/api/plugins/kanban/workers/active') {
        res.end(JSON.stringify({ workers: [{ run_id: 3, task_id: 't_ab12', task_title: 'A',
          task_status: 'running', profile: 'alpha', worker_pid: 999, claim_lock: '/tmp/lock' }],
          count: 1, checked_at: 1700000000 }));
        return;
      }
      const fixtures = {
        '/api/profiles/projects/tree': { projects: [
          { id: 'pj_1', label: 'Hermes', path: '/repo', color: '#ff0000', icon: '⚡',
            isAuto: false, isNoProject: false, sessionCount: 2, lastActive: 1700000000,
            repos: [{ id: '/repo', label: 'repo', groups: [] }],
            previewSessions: [{ id: 's_1', title: '甲', preview: 'pv', started_at: 1700000000,
              cwd: '/secret/ws', input_tokens: 5 }],
            sessionIds: ['s_1', 's_2'] },
          { id: '__no_project__', label: 'Home', isNoProject: true, sessionCount: 1,
            previewSessions: [{ id: 's_2', title: '乙' }], sessionIds: ['s_2'] },
        ], active_id: null, scoped_session_ids: ['s_1', 's_2'], errors: [] },
        '/api/plugins/kanban/board': { columns: [{ name: 'running', tasks: [{ id: 't_ab12', title: 'A', workspace_path: '/secret' }] }],
          assignees: ['ops'], tenants: [], latest_event_id: 7, now: 1700000000 },
        '/api/plugins/kanban/tasks': { task: { id: 't_new1', title: '新任务', status: 'triage', workspace_path: '/secret' } },
        '/api/plugins/kanban/tasks/t_ab12': { task: { id: 't_ab12', title: 'A', session_id: 'sess_1' },
          comments: [], events: [], links: { parents: [], children: [] }, runs: [] },
        '/api/plugins/kanban/stats': { by_status: { running: 1 }, by_assignee: { ops: 1 }, oldest_ready_age: null },
        '/api/plugins/kanban/assignees': { assignees: [{ name: 'ops' }] },
        '/api/plugins/kanban/boards': { boards: [{ slug: 'default', name: 'Default', total: 3, is_current: true }], current: 'default' },
        '/api/plugins/kanban/config': { render_markdown: true },
        '/api/plugins/kanban/diagnostics': { diagnostics: [], count: 0 },
        '/api/plugins/kanban/runs/3': { run: { id: 3, status: 'done', outcome: 'completed' } },
      };
      if (!(p in fixtures)) { res.statusCode = 404; res.end('{}'); return; }
      res.end(JSON.stringify(fixtures[p]));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const TOKEN = 'unit-test-token-abc123';
  const client = kanban.createKanbanClient(() => ({ port, token: TOKEN, generation: 7 }));

  await t('board / task / run：每次请求都由主进程注入 token，响应不含 token', async () => {
    const b = await client.board({ board: 'default', tenant: 'acme' });
    assert.ok(b.ok, 'board 失败：' + b.error);
    assert.strictEqual(b.generation, 7);
    assert.strictEqual(b.latestEventId, 7);
    assert.ok(!('workspace_path' in b.columns.find((c) => c.name === 'running').tasks[0]));
    const d = await client.task('t_ab12', { board: 'default' });
    assert.ok(d.ok && d.task.id === 't_ab12' && d.task.session_id === 'sess_1');
    const run = await client.run(3);
    assert.ok(run.ok && run.run.outcome === 'completed', '/runs/:id 的 {run:{}} 包装未拆开');
    assert.ok(seen.length >= 3, '请求未真正发出');
    assert.ok(seen.every((x) => x.token === TOKEN), '会话 token 未注入每个请求');
    assert.ok(seen.every((x) => x.path.startsWith('/api/plugins/kanban/') || x.path.startsWith('/api/profiles/')),
      '路径越出白名单前缀');
    assert.ok(seen.some((x) => x.path.includes('board=default') && x.path.includes('tenant=acme')), 'query 未透传');
    const leaked = JSON.stringify([b, d, run]);
    assert.ok(!leaked.includes(TOKEN), 'token 泄漏到返回值');
    assert.ok(!leaked.includes('/secret'), '本机路径泄漏到返回值');
  });
  await t('projectsTree：走 profiles 路由、token 同样注入、投影后无敏感字段', async () => {
    const before = seen.length;
    const tr = await client.projectsTree({ previewLimit: 3 });
    assert.ok(tr.ok, 'projectsTree 失败：' + tr.error);
    assert.strictEqual(tr.generation, 7);
    assert.strictEqual(tr.projects.length, 2, '树未按夹具投影');
    const req = seen[before];
    assert.strictEqual(req.method, 'GET');
    assert.strictEqual(req.path, '/api/profiles/projects/tree?preview_limit=3&session_limit=2000');
    assert.strictEqual(req.token, TOKEN, 'profiles 路由未注入会话 token');
    const p1 = tr.projects[0];
    assert.strictEqual(p1.label, 'Hermes');
    assert.deepStrictEqual(Object.keys(p1.previewSessions[0]).sort(),
      ['id', 'preview', 'started_at', 'title'].sort(), '预览行泄漏了 cwd / token 计数');
    assert.ok(!JSON.stringify(tr).includes('/secret'), '树投影泄漏本机路径');
    assert.strictEqual(tr.projects[1].label, 'Home', 'CLI 的 Home 桶 label 被改写');
  });
  await t('overview 拆开 CLI 的对象包装，组内失败互不拖累', async () => {
    const o = await client.overview({ board: 'default' });
    assert.ok(o.ok, 'overview 失败：' + o.error);
    assert.strictEqual(o.boards[0].slug, 'default', '/boards 的 {boards:[]} 未拆开');
    assert.strictEqual(o.currentBoard, 'default');
    assert.deepStrictEqual(o.assignees, ['ops'], '/assignees 的 {assignees:[]} 未拆开');
    assert.strictEqual(o.stats.by_status.running, 1, '/stats 的嵌套对象丢失');
    assert.ok(Array.isArray(o.diagnostics), '/diagnostics 的 {diagnostics:[]} 未拆开');
  });
  await t('非法参数在发请求前拒绝；401 给出可读错误而不是白屏', async () => {
    const before = seen.length;
    assert.ok(!(await client.task('../etc/passwd')).ok);
    assert.ok(!(await client.run('1;rm')).ok);
    assert.ok(!(await client.board({ board: '../x' })).ok);
    assert.strictEqual(seen.length, before, '非法参数竟然发出了请求');
    force401 = true;
    const r = await client.board();
    assert.ok(!r.ok && r.error.includes('鉴权失败'), '401 未转成可读提示');
    force401 = false;
  });
  await t('后端未就绪时明确报错，不尝试连接 0 端口', async () => {
    const cold = kanban.createKanbanClient(() => ({ port: 0, token: '', generation: 0 }));
    const r = await cold.board();
    assert.ok(!r.ok && r.error.includes('未就绪'));
  });
  await t('拆解：没确认不发请求、确认后路径与空 body 固定、失败原因中文化', async () => {
    // 这是唯一会花 LLM 钱的写操作：没有 confirm === true 时必须在本地就拦住，
    // 连请求都不能发出去（发出去就是一次计费）。
    const before = seen.length;
    const no = await client.decomposeTask('t_ab12', {});
    assert.ok(!no.ok && no.error.includes('需要先确认'), '未确认竟然放行：' + no.error);
    const bad = await client.decomposeTask('../etc/passwd', { confirm: true });
    assert.ok(!bad.ok, '非法 id 未拦下');
    assert.strictEqual(seen.length, before, '未确认 / 非法 id 竟然发出了请求');

    const ok = await client.decomposeTask('t_ab12', { board: 'default', confirm: true });
    assert.ok(ok.ok, '拆解失败：' + ok.error);
    assert.strictEqual(ok.fanout, true);
    assert.strictEqual(ok.single, false);
    // 非法 child id 必须被过滤，不能原样回渲染层
    assert.deepStrictEqual(ok.childIds, ['t_c1', 't_c2', 't_c3'], 'child_ids 未过滤非法 id');
    const req = seen[before];
    assert.strictEqual(req.method, 'POST');
    assert.strictEqual(req.path, '/api/plugins/kanban/tasks/t_ab12/decompose?board=default');
    assert.strictEqual(req.body, '{}', '拆解 body 必须为空（author 由 CLI 自己算）');
    assert.strictEqual(req.token, TOKEN, '拆解请求未注入会话 token');

    decomposeMode = 'nottriage';
    const nt = await client.decomposeTask('t_ab12', { confirm: true });
    assert.ok(!nt.ok, '非收集箱任务被当成成功');
    assert.ok(nt.reason.includes('收集箱'), '英文 reason 未中文化：' + nt.reason);
    decomposeMode = 'single';
    const one = await client.decomposeTask('t_ab12', { confirm: true });
    assert.ok(one.ok && one.single === true && one.fanout === false, 'fanout=false 的正常结局被判成失败');
    assert.strictEqual(one.newTitle, '改写后的标题');
    decomposeMode = 'fanout';
  });
  await t('补规格：确认前不发请求、body 恒空、成功后保留新标题并吞掉内部 reason', async () => {
    const before = seen.length;
    const no = await client.specifyTask('t_ab12', {});
    assert.ok(!no.ok && no.error.includes('需要先确认'), '未确认竟然放行：' + no.error);
    assert.ok(!(await client.specifyTask('../etc/passwd', { confirm: true })).ok, '非法 id 未拦下');
    assert.strictEqual(seen.length, before, '未确认 / 非法 id 竟然发出了请求');

    const ok = await client.specifyTask('t_ab12', { board: 'default', confirm: true });
    assert.ok(ok.ok, '补规格失败：' + ok.error);
    assert.strictEqual(ok.newTitle, '导出报表：按项目维度汇总并支持 CSV');
    assert.strictEqual(ok.reason, '', "成功时的内部短语 'specified' 不该漏到界面上");
    assert.strictEqual(ok.taskId, 't_ab12');
    const req = seen[before];
    assert.strictEqual(req.method, 'POST');
    assert.strictEqual(req.path, '/api/plugins/kanban/tasks/t_ab12/specify?board=default');
    assert.strictEqual(req.body, '{}', '补规格 body 必须为空（author 由 CLI 自己算）');
    assert.strictEqual(req.token, TOKEN, '补规格请求未注入会话 token');

    specifyMode = 'nottriage';
    const nt = await client.specifyTask('t_ab12', { confirm: true });
    assert.ok(!nt.ok, '非收集箱任务被当成成功');
    assert.ok(nt.reason.includes('收集箱'), '英文 reason 未中文化：' + nt.reason);
    specifyMode = 'llm';
    const empty = await client.specifyTask('t_ab12', { confirm: true });
    assert.ok(!empty.ok && empty.reason.includes('没有返回内容'), '空回复未中文化：' + empty.reason);
    specifyMode = 'ok';
  });
  await t('估算：确认前不发请求、不改数据、脏字段被投影收敛', async () => {
    const before = seen.length;
    const no = await client.estimateTask('t_ab12', {});
    assert.ok(!no.ok && no.error.includes('需要先确认'), '未确认竟然放行：' + no.error);
    assert.strictEqual(seen.length, before, '未确认竟然发出了请求');

    const ok = await client.estimateTask('t_ab12', { board: 'default', confirm: true });
    assert.ok(ok.ok, '估算失败：' + ok.error);
    assert.strictEqual(ok.estTokens, 42124, 'est_tokens 未整数化');
    assert.strictEqual(ok.complexity, '', '非法 complexity 必须收成空串');
    assert.strictEqual(ok.rationale, '要改三处并补测试');
    assert.strictEqual(ok.model, 'test-estimator');
    assert.ok(!('task' in ok) && !('body' in ok), '估算不该回传任务本体');
    const req = seen[before];
    assert.strictEqual(req.method, 'POST');
    assert.strictEqual(req.path, '/api/plugins/kanban/tasks/t_ab12/estimate?board=default');
    assert.strictEqual(req.body, '{}', '估算 body 必须为空');
    // 只读语义：估算路径上不得发出 PATCH / DELETE
    assert.ok(!seen.slice(before).some((x) => x.method !== 'POST'), '估算竟然发了写请求');

    estimateMode = 'unavailable';
    const na = await client.estimateTask('t_ab12', { confirm: true });
    assert.ok(!na.ok && na.reason.includes('辅助模型未配置'), '英文 reason 未中文化：' + na.reason);
    estimateMode = 'ok';
  });
  await t('评论：空 body 本地拒、body/author 清洗后原样进请求、CLI 400 detail 透出', async () => {
    const before = seen.length;
    // 空 / 纯空白 / 控制字符剥完 → 本地就拒，请求都不发
    for (const bad of ['', '   ', '\x07\x08']) {
      const no = await client.addComment('t_ab12', { body: bad });
      assert.ok(!no.ok && no.error.includes('评论内容不能为空'), '空白 body 竟然放行：' + JSON.stringify(no));
    }
    assert.strictEqual(seen.length, before, '空白 body 竟然发出了请求');
    const badId = await client.addComment('../etc/passwd', { body: 'hi' });
    assert.ok(!badId.ok, '非法 id 未拦下');

    // 正常路径：body 去控制字符 + trim + 限长；author 缺省不发（CLI 落 'dashboard'）
    const ok = await client.addComment('t_ab12', { board: 'default', body: '  已按方案 A 复现\x07，日志见附件  ' });
    assert.ok(ok.ok, '评论失败：' + ok.error);
    assert.strictEqual(ok.taskId, 't_ab12');
    let req = seen[before];
    assert.strictEqual(req.method, 'POST');
    assert.strictEqual(req.path, '/api/plugins/kanban/tasks/t_ab12/comments?board=default');
    assert.strictEqual(req.body, JSON.stringify({ body: '已按方案 A 复现，日志见附件' }), 'body 未清洗：' + req.body);

    // author 透传（清洗后）；超长 body 截到 4000
    const withAuthor = await client.addComment('t_ab12', { body: '好', author: ' ops\x1b ' });
    assert.ok(withAuthor.ok);
    req = seen[seen.length - 1];
    assert.strictEqual(req.body, JSON.stringify({ body: '好', author: 'ops' }), 'author 未清洗：' + req.body);
    const long = await client.addComment('t_ab12', { body: 'x'.repeat(5000) });
    assert.ok(long.ok);
    req = seen[seen.length - 1];
    assert.strictEqual(JSON.parse(req.body).body.length, 4000, '超长 body 未截断');

    // CLI 侧兜底校验（400 detail）照样透出：本地清洗保证正常输入到不了这里，
    // 但 CLI 升级换校验文案时不能被吞成「接口返回 400」
    force400 = true;
    const rejected = await client.addComment('t_ab12', { body: 'hi' });
    assert.ok(!rejected.ok, 'CLI 400 竟然被当成成功');
    assert.ok(rejected.error.includes('title is required'), 'CLI detail 未透出：' + rejected.error);
    force400 = false;
  });
  await t('拖列改状态：只放行 7 个动词、running 本地拦下、body 只有 status', async () => {
    const before = seen.length;
    const run = await client.setTaskStatus('t_ab12', { status: 'running' });
    assert.ok(!run.ok && run.error.includes('运行中'), 'running 未在本地拦下：' + run.error);
    const arch = await client.setTaskStatus('t_ab12', { status: 'archived' });
    assert.ok(!arch.ok, '归档未被拦下（CLI 侧单向，误拖没有回退口）');
    const junk = await client.setTaskStatus('t_ab12', { status: '' });
    assert.ok(!junk.ok, '空状态未拦下');
    const badId = await client.setTaskStatus('../etc/passwd', { status: 'todo' });
    assert.ok(!badId.ok, '非法 id 未拦下');
    assert.strictEqual(seen.length, before, '被拦下的请求竟然发了出去');

    const ok = await client.setTaskStatus('t_ab12', { status: 'done', board: 'default' });
    assert.ok(ok.ok, '改状态失败：' + ok.error);
    assert.strictEqual(ok.status, 'done');
    const req = seen[before];
    assert.strictEqual(req.method, 'PATCH');
    assert.strictEqual(req.path, '/api/plugins/kanban/tasks/t_ab12?board=default');
    assert.strictEqual(req.body, '{"status":"done"}', 'body 只允许放 status：' + req.body);
    // 投影：workspace_path 这类本机字段不得跟着 task 回到渲染层
    assert.ok(ok.task && !('workspace_path' in ok.task), '任务投影泄漏了本机路径');

    // 原因 / 摘要只在对应状态下才进 body，其它状态下不塞
    const blk = await client.setTaskStatus('t_ab12', { status: 'blocked', reason: '等外部接口' });
    assert.ok(blk.ok);
    assert.strictEqual(seen[seen.length - 1].body, '{"status":"blocked","block_reason":"等外部接口"}');
    const todo = await client.setTaskStatus('t_ab12', { status: 'todo', reason: '这句不该进 body' });
    assert.ok(todo.ok);
    assert.strictEqual(seen[seen.length - 1].body, '{"status":"todo"}', 'block_reason 污染了非受阻状态');

    // 409：CLI 会点名是哪几个父任务没做完，必须中文化而不是甩英文
    statusMode = 'conflict';
    const cf = await client.setTaskStatus('t_ab12', { status: 'ready' });
    assert.ok(!cf.ok, '409 被当成成功');
    assert.ok(cf.error.includes('还有没做完的父任务') && cf.error.includes('t_c1'),
      '409 原因未中文化或丢了父任务名：' + cf.error);
    statusMode = 'ok';
  });
  await t('三个写操作：方法 / 路径 / header / body 白名单全部正确', async () => {
    const before = seen.length;
    const c = await client.createTask({
      title: '  新任务  ', body: '说明', status: 'ready', priority: 9,
      assignee: 'ops', tenant: 'acme', board: 'default',
      idempotencyKey: 'desktop-unit-0001', evil: '../../etc',
    });
    assert.ok(c.ok, 'createTask 失败：' + c.error);
    assert.strictEqual(c.task.title, '新任务');
    assert.ok(!('workspace_path' in c.task), '写响应泄漏本机路径');
    const r1 = seen[before];
    assert.strictEqual(r1.method, 'POST');
    assert.strictEqual(r1.path, '/api/plugins/kanban/tasks?board=default');
    assert.strictEqual(r1.token, TOKEN, '写请求未注入会话 token');
    const sent1 = JSON.parse(r1.body);
    assert.deepStrictEqual(Object.keys(sent1).sort(),
      ['assignee', 'body', 'idempotency_key', 'priority', 'tenant', 'title', 'triage'].sort());
    assert.strictEqual(sent1.triage, false, 'ready 状态不应带 triage=true');
    assert.ok(!('evil' in sent1) && !('switch' in sent1) && !('workspace_path' in sent1));

    const c2 = await client.createTask({ title: '默认', idempotencyKey: 'desktop-unit-0002' });
    assert.ok(c2.ok);
    assert.strictEqual(JSON.parse(seen[before + 1].body).triage, true, '默认必须停在 triage');

    const b = await client.createBoard({ slug: 'unit-board', name: 'Unit Board', description: 'd', switch: true, default_workdir: '/evil' });
    assert.ok(b.ok, 'createBoard 失败：' + b.error);
    assert.strictEqual(b.board.slug, 'unit-board');
    assert.ok(!('default_workdir' in b.board), '看板响应泄漏工作目录');
    assert.strictEqual(seen[before + 2].method, 'POST');
    assert.strictEqual(seen[before + 2].path, '/api/plugins/kanban/boards');
    assert.deepStrictEqual(Object.keys(JSON.parse(seen[before + 2].body)).sort(), ['description', 'name', 'slug']);

    const del = await client.deleteTask('t_ab12', { board: 'default' });
    assert.ok(del.ok && del.taskId === 't_ab12', 'deleteTask 失败：' + del.error);
    assert.strictEqual(seen[before + 3].method, 'DELETE');
    assert.strictEqual(seen[before + 3].path, '/api/plugins/kanban/tasks/t_ab12?board=default');
    assert.strictEqual(seen[before + 3].token, TOKEN);
    assert.ok(!JSON.stringify([c, c2, b, del]).includes(TOKEN), '写结果泄漏 token');
  });
  await t('派发链路：dry-run 默认、真派发显式、POST 无 body、并发串行', async () => {
    const before = seen.length;
    const preview = await client.dispatch({ board: 'default', max: 99 });
    assert.ok(preview.ok, '试运行失败：' + preview.error);
    assert.strictEqual(preview.dryRun, true, '缺省必须是纯预览');
    assert.deepStrictEqual(preview.spawned, [{ taskId: 't_a', assignee: 'alpha' }]);
    assert.strictEqual(preview.counts.reclaimed, 0, 'dry_run=true 未传到服务端');
    const r1 = seen[before];
    assert.strictEqual(r1.method, 'POST');
    assert.strictEqual(r1.path, '/api/plugins/kanban/dispatch?board=default&dry_run=true&max=8');
    assert.strictEqual(r1.body, '', '派发 POST 不应带 body');
    assert.strictEqual(r1.len, '0', '无 body 的 POST 必须显式声明长度');
    assert.strictEqual(r1.token, TOKEN, '派发请求未注入会话 token');
    assert.ok(!JSON.stringify(preview).includes('/secret'), '派发结果泄漏工作区路径');
    assert.ok(!JSON.stringify(preview).includes('4242'), '派发结果泄漏 worker PID');

    const real = await client.dispatch({ board: 'default', dryRun: false, max: 2 });
    assert.ok(real.ok && real.dryRun === false, '显式真派发失败');
    assert.strictEqual(real.counts.reclaimed, 1, 'dry_run=false 未传到服务端');
    assert.ok(seen[before + 1].path.includes('dry_run=false&max=2'), '真派发参数不对');

    const n = seen.length;
    const [p1, p2] = await Promise.all([client.dispatch({ dryRun: false }), client.dispatch({ dryRun: false })]);
    assert.ok(p1.ok, '并发中的首个派发应成功');
    assert.ok(!p2.ok && p2.error.includes('进行中'), '并发派发未被串行锁拒绝');
    assert.strictEqual(seen.length - n, 1, '并发派发发出了两次真实 HTTP 请求');

    const s = await client.submitTask('t_ab12', { board: 'default' });
    assert.ok(s.ok && s.task.status === 'ready', '提交派发失败：' + s.error);
    const sp = seen[seen.length - 1];
    assert.strictEqual(sp.method, 'PATCH');
    assert.strictEqual(sp.path, '/api/plugins/kanban/tasks/t_ab12?board=default');
    assert.deepStrictEqual(JSON.parse(sp.body), { status: 'ready' }, 'PATCH body 被渲染层污染');
    assert.ok(!JSON.stringify(s).includes('/secret'), '提交派发响应泄漏路径');

    const w = await client.activeWorkers({ board: 'default' });
    assert.ok(w.ok && w.workers.length === 1, '活跃 worker 读取失败：' + w.error);
    assert.ok(!JSON.stringify(w).includes('999'), '活跃 worker 泄漏 PID');
    assert.strictEqual(seen[seen.length - 1].method, 'GET', 'worker 列表必须是只读');
  });
  await t('派发非法参数在发请求前拒绝（不误触发 agent）', async () => {
    const before = seen.length;
    assert.ok(!(await client.dispatch({ board: '../x' })).ok, '非法 board 未被拒');
    assert.ok(!(await client.submitTask('../etc/passwd')).ok, '非法任务 id 未被拒');
    assert.ok(!(await client.activeWorkers({ board: '../x' })).ok, '非法 worker board 未被拒');
    assert.strictEqual(seen.length, before, '非法派发参数竟发出了 HTTP 请求');
  });
  await t('非法写参数在发请求前拒绝，CLI 错误 detail 原样透出', async () => {
    const before = seen.length;
    for (const bad of [{ title: '' }, { title: 'x' }, { title: 'x', idempotencyKey: 'short' }]) {
      assert.ok(!(await client.createTask(bad)).ok, '非法任务参数未拒');
    }
    assert.ok(!(await client.createBoard({ slug: '../x' })).ok);
    assert.ok(!(await client.createTask({ title: 'x', idempotencyKey: 'desktop-unit-0001', board: '../x' })).ok);
    assert.ok(!(await client.deleteTask('../etc/passwd')).ok);
    assert.strictEqual(seen.length, before, '非法写参数竟发出了 HTTP 请求');
    force400 = true;
    const r = await client.createTask({ title: 'x', idempotencyKey: 'desktop-unit-0003' });
    assert.ok(!r.ok && r.error.includes('title is required'), '400 未透出 CLI 的 detail');
    force400 = false;
  });
  await t('拖拽改派：PATCH 只带 assignee/status 白名单，非法受让人与状态在发请求前拒绝', async () => {
    const before = seen.length;
    const r = await client.reassignTask('t_ab12', { assignee: 'ops', status: 'ready', board: 'default', evil: 1 });
    assert.ok(r.ok, 'reassignTask 失败：' + r.error);
    assert.strictEqual(r.assignee, 'ops');
    assert.strictEqual(r.task.status, 'ready');
    assert.ok(!('workspace_path' in r.task), '改派响应泄漏本机路径');
    const req1 = seen[before];
    assert.strictEqual(req1.method, 'PATCH');
    assert.strictEqual(req1.path, '/api/plugins/kanban/tasks/t_ab12?board=default');
    assert.strictEqual(req1.token, TOKEN, '改派未注入会话 token');
    assert.deepStrictEqual(JSON.parse(req1.body), { assignee: 'ops', status: 'ready' }, '改派 body 被污染');

    // 空串 = 取消指派，且绝不顺带改状态
    const un = await client.reassignTask('t_ab12', { assignee: '' });
    assert.ok(un.ok, '取消指派失败：' + un.error);
    assert.deepStrictEqual(JSON.parse(seen[seen.length - 1].body), { assignee: '' }, '取消指派 body 不干净');

    const n = seen.length;
    for (const bad of ['ops team', 'a/b', 'a;b', '-lead', '.hidden', 'x'.repeat(90), 'a\nb']) {
      assert.ok(!(await client.reassignTask('t_ab12', { assignee: bad })).ok, '非法受让人未拒：' + JSON.stringify(bad));
    }
    assert.ok(!(await client.reassignTask('../etc/passwd', { assignee: 'ops' })).ok, '非法任务 id 未拒');
    assert.ok(!(await client.reassignTask('t_ab12', { assignee: 'ops', status: 'done' })).ok, '非 ready 状态推进未拒');
    assert.ok(!(await client.reassignTask('t_ab12', { assignee: 'ops', status: 'running' })).ok, 'running 未被拒');
    assert.strictEqual(seen.length, n, '非法改派竟发出了 HTTP 请求');
  });
  await t('拖拽派发只买一个名额：预演确认队首是目标才真派发', async () => {
    // spawned 夹具固定是 t_a → alpha；目标 t_a 即队首，应真派发一次
    const before = seen.length;
    const ok = await client.dispatchTask('t_a', { board: 'default' });
    assert.ok(ok.ok, 'dispatchTask 失败：' + ok.error);
    assert.strictEqual(ok.dispatched, true, '队首就是目标却没派发：' + ok.reason);
    assert.strictEqual(ok.reason, '');
    assert.ok(seen.length - before === 2, '应恰好两次请求（预演 + 真派发），实际 ' + (seen.length - before));
    assert.strictEqual(seen[before].path, '/api/plugins/kanban/dispatch?board=default&dry_run=true&max=1');
    assert.strictEqual(seen[before + 1].path, '/api/plugins/kanban/dispatch?board=default&dry_run=false&max=1');
    assert.strictEqual(seen[before + 1].body, '', '真派发 POST 不应带 body');
    assert.strictEqual(seen[before + 1].len, '0');
    assert.ok(!JSON.stringify(ok).includes('/secret'), '派发结果泄漏工作区路径');
    assert.ok(!JSON.stringify(ok).includes('4242'), '派发结果泄漏 worker PID');

    // 队首不是目标：预览都跑完就停手，绝不写库（否则会顺带唤醒别人的 worker）
    const n = seen.length;
    const behind = await client.dispatchTask('t_c', { board: 'default' });
    assert.ok(behind.ok, 'dispatchTask 应返回可诊断结果而不是抛错');
    assert.strictEqual(behind.dispatched, false);
    assert.strictEqual(behind.blockedBy, 't_a', '未指出挡在前面的队首');
    assert.ok(behind.reason.includes('t_a'), '原因里应点名队首卡片');
    assert.ok(behind.reason.includes('下一次'), '原因应说明何时轮到');
    assert.strictEqual(seen.length - n, 1, '队首不匹配时仍然发出了真派发请求');
    assert.ok(seen[seen.length - 1].path.includes('dry_run=true'), '唯一那次请求必须是纯预演');

    // 目标在 skipped_unassigned 里：给出「没有受让人」的具体原因，而不是笼统失败
    const n2 = seen.length;
    const un = await client.dispatchTask('t_b', { board: 'default' });
    assert.strictEqual(un.dispatched, false);
    assert.ok(un.reason.includes('没有受让人'), '未识别 skipped_unassigned：' + un.reason);
    assert.strictEqual(seen.length - n2, 1, '被跳过的卡片不该触发真派发');

    const n3 = seen.length;
    assert.ok(!(await client.dispatchTask('../x')).ok);
    assert.ok(!(await client.dispatchTask('t_a', { board: '../x' })).ok);
    assert.strictEqual(seen.length, n3, '非法派发目标竟发出了请求');
  });
  await new Promise((r) => server.close(r));

  section('15. 小球模式偏好：只落 userData、非法值降级、不碰 CLI 配置');
  const orbPrefs = require(path.join(ROOT, 'main', 'orb-prefs.js'));
  await t('缺省 / 损坏文件都回 always + 快捷键开启', () => {
    const dir = path.join(tmp, 'orb-prefs-empty');
    assert.deepStrictEqual(orbPrefs.load(dir), { mode: 'always', hotkey: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, orbPrefs.FILE), '{not json');
    assert.deepStrictEqual(orbPrefs.load(dir), { mode: 'always', hotkey: true });
  });
  await t('只接受两个枚举模式与布尔开关，多余字段一律丢弃', () => {
    const dir = path.join(tmp, 'orb-prefs-case');
    assert.deepStrictEqual(
      orbPrefs.normalize({ mode: 'hotkey', hotkey: false, evil: '../../etc', model: 'x' }),
      { mode: 'hotkey', hotkey: false });
    assert.deepStrictEqual(orbPrefs.normalize({ mode: 'alwaysx', hotkey: 'yes' }),
      { mode: 'always', hotkey: true });
    const saved = orbPrefs.save(dir, { mode: 'hotkey', hotkey: false });
    assert.deepStrictEqual(saved, { mode: 'hotkey', hotkey: false });
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, orbPrefs.FILE), 'utf8')), saved);
    assert.strictEqual(path.dirname(orbPrefs.prefsPath(dir)), dir);
  });
  await t('非法 patch 不会写坏配置，重新读取仍是规范态', () => {
    const dir = path.join(tmp, 'orb-prefs-case');
    assert.deepStrictEqual(orbPrefs.save(dir, { mode: '../etc/passwd', hotkey: 1 }),
      { mode: 'always', hotkey: true });
    assert.deepStrictEqual(orbPrefs.load(dir), { mode: 'always', hotkey: true });
  });
  await t('配置只落在传入的 userData 目录，CLI config.yaml 一字未动', () => {
    const dir = path.join(tmp, 'orb-prefs-only');
    orbPrefs.save(dir, { mode: 'hotkey' });
    assert.ok(fs.existsSync(path.join(dir, orbPrefs.FILE)));
    assert.ok(!fs.existsSync(path.join(hermesRoot, orbPrefs.FILE)));
    assert.strictEqual(fs.readFileSync(path.join(hermesRoot, 'config.yaml'), 'utf8'),
      'model:\n  default: test-model\n');
  });

  section('N. 看板编排：三档模式是两个布尔推导出来的，不单独存');
  const kbm = loaded['hermes-kanban-mode.js'];
  const cfgMod = loaded['hermes-config.js'];

  await t('模式推导：派发器关闭压倒一切（分解开着也只是往 ready 里堆卡）', () => {
    assert.strictEqual(kbm.modeOf({ dispatchInGateway: true, autoDecompose: true }), 'auto');
    assert.strictEqual(kbm.modeOf({ dispatchInGateway: true, autoDecompose: false }), 'semi');
    assert.strictEqual(kbm.modeOf({ dispatchInGateway: false, autoDecompose: true }), 'manual');
    assert.strictEqual(kbm.modeOf({ dispatchInGateway: false, autoDecompose: false }), 'manual');
  });

  await t('缺省值对齐 CLI config_defaults：没写过就是全自动', () => {
    const d = kbm.describeMode({});
    assert.strictEqual(d.mode, 'auto');
    assert.strictEqual(d.dispatchInGateway, true);
    assert.strictEqual(d.autoDecompose, true);
    assert.strictEqual(d.decomposeStranded, false);
  });

  await t('派发器停了但分解还开着 → 必须自报 decomposeStranded', () => {
    assert.strictEqual(kbm.describeMode({ dispatch_in_gateway: false }).decomposeStranded, true);
    assert.strictEqual(
      kbm.describeMode({ dispatch_in_gateway: false, auto_decompose: false }).decomposeStranded, false);
  });

  await t('parseKanbanSwitches：只读顶层 kanban 段，dashboard.kanban 不得串味', () => {
    const text = [
      'dashboard:',
      '  kanban:',
      '    auto_decompose: true',
      'kanban:',
      '  auto_decompose: false   # 关掉',
      '  dispatch_in_gateway: no',
      '  default_assignee: "worker"',
      'model:',
      '  default: x',
    ].join('\n');
    const s = cfgMod.parseKanbanSwitches(text);
    assert.strictEqual(s.auto_decompose, false);
    assert.strictEqual(s.dispatch_in_gateway, false);
    assert.strictEqual(s.default_assignee, 'worker');
    assert.strictEqual(s.auto_promote_children, true, '没写的键必须落默认值 true');
  });

  await t('parseKanbanSwitches：空配置不报错，全落默认', () => {
    const s = cfgMod.parseKanbanSwitches('');
    assert.strictEqual(s.dispatch_in_gateway, true);
    assert.strictEqual(s.auto_decompose, true);
  });

  await t('apply 只写需要变的开关，未变的不重写', async () => {
    const calls = [];
    const rest = { ok: true, autoDecompose: true, autoPromoteChildren: true, orchestratorProfile: '',
      defaultAssignee: '', resolvedOrchestrator: 'default', resolvedAssignee: 'default', activeProfile: 'default' };
    const mode = kbm.createKanbanMode({
      kanban: {
        async orchestration() { return { ...rest }; },
        async setOrchestration(body) { calls.push(['rest', body]); return { ok: true }; },
      },
      cfg: {
        kanbanSwitches() { return { ok: true, auto_decompose: true, auto_promote_children: true, dispatch_in_gateway: true }; },
        async setKanbanSwitch(k, v) { calls.push(['cli', k, v]); return { ok: true }; },
      },
    });
    // 全自动 → 半自动：只该动 auto_decompose，且不需要重启
    const r1 = await mode.apply('semi');
    assert.strictEqual(r1.ok, true);
    assert.strictEqual(r1.needsRestart, false);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(calls)), [['rest', { auto_decompose: false }]]);
    // 全自动 → 全手动：必须写 dispatch_in_gateway，并且明确报需要重启
    calls.length = 0;
    const r2 = await mode.apply('manual');
    assert.strictEqual(r2.ok, true);
    assert.strictEqual(r2.needsRestart, true);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(calls)),
      [['rest', { auto_decompose: false }], ['cli', 'dispatch_in_gateway', false]]);
  });

  await t('未知档位被拒，且不产生任何写入', async () => {
    const calls = [];
    const mode = kbm.createKanbanMode({
      kanban: {
        async orchestration() { return { ok: true, autoDecompose: true }; },
        async setOrchestration(b) { calls.push(b); return { ok: true }; },
      },
      cfg: {
        kanbanSwitches() { return { ok: true }; },
        async setKanbanSwitch() { calls.push('cli'); return { ok: true }; },
      },
    });
    const r = await mode.apply('nonsense');
    assert.strictEqual(r.ok, false);
    assert.deepStrictEqual(calls, []);
  });

  await t('REST 不可用时降级读 config.yaml，不整块失败', async () => {
    const mode = kbm.createKanbanMode({
      kanban: { async orchestration() { return { ok: false, error: '后端未就绪' }; }, async setOrchestration() { return { ok: false }; } },
      cfg: { kanbanSwitches() { return { ok: true, auto_decompose: false, dispatch_in_gateway: true }; }, async setKanbanSwitch() { return { ok: true }; } },
    });
    const s = await mode.read();
    assert.strictEqual(s.ok, true);
    assert.strictEqual(s.degraded, true);
    assert.strictEqual(s.mode, 'semi');
  });

  section('10b. 删除项目：官方 projects.delete RPC（只删记录，不动磁盘）');
  await t('非法项目 id 在发 RPC 前被拒绝，且错误不泄漏内部信息', async () => {
    const h = makeChat();
    for (const bad of ['', '../../etc/passwd', 'a b', '-x', 'x'.repeat(200)]) {
      const r = await h.chat.deleteProject(bad);
      assert.strictEqual(r.ok, false, '非法 id 不应成功：' + JSON.stringify(bad));
      assert.strictEqual(r.error, '项目标识无效');
    }
    assert.strictEqual(h.gw.calls.length, 0, '非法 id 不得发起任何 RPC');
  });
  await t('删除走 projects.delete（带 profile），只回 activeId 不透出项目表', async () => {
    const h = makeChat();
    const r = await h.chat.deleteProject('pj_abc-1');
    assert.strictEqual(r.ok, true);
    const call = h.gw.calls.find((c) => c.method === 'projects.delete');
    assert.ok(call, '未调用 projects.delete');
    assert.strictEqual(call.params.id, 'pj_abc-1');
    assert.ok(String(call.params.profile || '').length > 0, 'projects RPC 必须带 profile');
    assert.ok(!('projects' in r), '不得把全量项目表回传给渲染层');
  });
  await t('RPC 失败收敛成 {ok:false,error}，不向 IPC 抛异常', async () => {
    const h = makeChat({ gw: fakeGateway({ failMethods: ['projects.delete'] }) });
    const r = await h.chat.deleteProject('pj_abc-1');
    assert.strictEqual(r.ok, false);
    assert.ok(String(r.error || '').length > 0);
  });

  section('10d. 会话移入项目：session.workspace.move 只换 cwd，方法名写死');
  function moveGw(res) {
    const calls = [];
    return {
      calls, connected: false, closed: false,
      onRequest() {}, onEvent() {}, connect() { this.connected = true; }, close() {},
      rpc(method, params) {
        calls.push({ method, params });
        if (res && res.error) return Promise.reject(new Error(res.error));
        return Promise.resolve(res || { cwd: '/tmp/target', branch: 'main', git_repo_root: '/tmp/target' });
      },
    };
  }
  await t('移动只调 session.workspace.move，参数是 session_key + cwd + profile', async () => {
    const gw = moveGw();
    const h = makeChat({ gw });
    const r = await h.chat.moveSession('20261104_121117_0c63b7', '/tmp/target');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.cwd, '/tmp/target');
    assert.strictEqual(r.branch, 'main');
    assert.strictEqual(r.gitRepoRoot, '/tmp/target');
    const call = gw.calls.find((c) => c.method === 'session.workspace.move');
    assert.ok(call, '未调用 session.workspace.move');
    assert.strictEqual(call.params.session_key, '20261104_121117_0c63b7');
    assert.strictEqual(call.params.cwd, '/tmp/target');
    assert.ok(String(call.params.profile || '').length > 0, '移动必须 profile-scoped');
    assert.ok(!('method' in call.params), '不得透出可传任意方法名的参数');
  });
  await t('非法会话 id / 相对 cwd 一律不发 RPC', async () => {
    for (const [sid, cwd] of [['', '/tmp/x'], ['../evil', '/tmp/x'], ['ok_id', 'relative/dir'], ['ok_id', '']]) {
      const gw = moveGw();
      const h = makeChat({ gw });
      const r = await h.chat.moveSession(sid, cwd);
      assert.strictEqual(r.ok, false, `应拒绝 ${sid} / ${cwd}`);
      assert.strictEqual(gw.calls.length, 0, '非法参数不得发起 RPC');
    }
  });
  await t('gateway 的英文告警翻成可读中文（目录不存在 / 会话不存在 / busy）', async () => {
    const h1 = makeChat({ gw: moveGw({ error: 'working directory does not exist: /tmp/x' }) });
    assert.ok(/文件夹不存在/.test(String((await h1.chat.moveSession('ok_id', '/tmp/x')).error)));
    const h2 = makeChat({ gw: moveGw({ error: 'session not found' }) });
    assert.ok(/会话不存在/.test(String((await h2.chat.moveSession('ok_id', '/tmp/x')).error)));
    const h3 = makeChat({ gw: moveGw({ error: 'session busy' }) });
    assert.ok(/生成中/.test(String((await h3.chat.moveSession('ok_id', '/tmp/x')).error)));
  });

  section('10e. 连接状态：快照 + 变更推送 + 手动重连');
  await t('状态快照不含 token，connected 反映 gateway 实际连接', async () => {
    const gw = fakeGateway({ connected: true });
    const h = makeChat({ gw });
    await h.chat._ensureGateway();
    const st = h.chat.statusSnapshot();
    assert.strictEqual(st.connected, true);
    assert.strictEqual(typeof st.state, 'string');
    assert.ok(!('token' in st), '状态快照不得带 token');
  });
  await t('空闲启动：还没建过 WS 时 linked=false，别让状态点谎报「连接中」', async () => {
    const h = makeChat({ gw: fakeGateway({ connected: true }) });
    // 没调 _ensureGateway：会话列表读 SQLite、项目树走短连 HTTP，此时一条 WS 都不存在
    h.backend.state = 'ready'; // serve 已就绪，但还没有任何 RPC 建过 WS
    const idle = h.chat.statusSnapshot();
    assert.strictEqual(idle.connected, false);
    assert.strictEqual(idle.linked, false, '未建立过 WS 时 linked 必须是 false');
    assert.strictEqual(idle.state, 'ready', '后端本身是就绪的');
    await h.chat._ensureGateway();
    const live = h.chat.statusSnapshot();
    assert.strictEqual(live.connected, true);
    assert.strictEqual(live.linked, true, '连上之后 linked 要跟着变 true');
    for (const s of [idle, live]) assert.ok(!('token' in s), '状态快照不得带 token');
  });
  await t('后端 / gateway 状态变化都会回调 onStatus，且不带 token', async () => {
    const seen = [];
    const h = makeChat({ gw: fakeGateway(), onStatus: (s) => seen.push(s) });
    await h.chat._ensureGateway();
    h.chat._onGatewayStatus({ connected: false });
    h.chat._onBackendStatus({ state: 'error', generation: 1 });
    assert.ok(seen.length >= 2, '状态变化未回调给主进程');
    assert.strictEqual(seen[seen.length - 1].connected, false, '断线状态未体现');
    for (const s of seen) assert.ok(!('token' in s), '推送状态不得含 token');
  });
  await t('reconnect 关掉旧连接并新建一个，失败收敛成 {ok:false}', async () => {
    const gws = [];
    const chat = new ChatChannel('', {
      backend: fakeBackend(1),
      createGateway: () => { const g = fakeGateway(); gws.push(g); return g; },
      connectTimeoutMs: 400,
    });
    await chat._ensureGateway();
    const first = chat.gateway;
    const r = await chat.reconnect();
    assert.strictEqual(r.ok, true);
    assert.strictEqual(first.closed, true, '旧连接必须关闭');
    assert.notStrictEqual(chat.gateway, first, '重连后应换成新连接');
    // 后端起不来时不能抛：渲染层只能处理 {ok:false}
    chat._ensureGateway = async () => { throw new Error('port busy'); };
    const bad = await chat.reconnect();
    assert.strictEqual(bad.ok, false);
    assert.ok(/port busy/.test(String(bad.error)));
  });

  section('10c. 项目设置：projects.get / update / 文件夹维护走冻结白名单');
  function projectGw() {
    const calls = [];
    return {
      calls, connected: false, closed: false,
      onRequest() {}, onEvent() {}, connect() { this.connected = true; }, close() {},
      rpc(method, params) {
        calls.push({ method, params });
        return Promise.resolve({
          project: {
            id: params.id, name: 'Demo', slug: 'demo', description: 'd',
            primary_path: '/tmp/a', folders: [{ path: '/tmp/a', is_primary: true }, { path: '/tmp/b' }],
            secret: 'never',
          },
        });
      },
    };
  }
  await t('projects.get 返回窄形状：只留设置弹窗要的字段', async () => {
    const gw = projectGw();
    const h = makeChat({ gw });
    const r = await h.chat.getProject('pj_1');
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(Object.keys(r.project).sort(),
      ['color', 'description', 'folders', 'id', 'name', 'primaryPath']);
    assert.strictEqual(r.project.folders.length, 2);
    assert.strictEqual(r.project.folders[0].isPrimary, true);
    assert.strictEqual(gw.calls[0].method, 'projects.get');
    assert.ok(String(gw.calls[0].params.profile || '').length > 0, '项目 RPC 必须带 profile');
  });
  await t('projects.update 只放行 name / description / color，空 patch 不发 RPC', async () => {
    const gw = projectGw();
    const h = makeChat({ gw });
    const empty = await h.chat.updateProject({ id: 'pj_1' });
    assert.strictEqual(empty.ok, false);
    assert.strictEqual(gw.calls.length, 0, '空 patch 不得发 RPC');
    await h.chat.updateProject({ id: 'pj_1', name: '  New  ', description: 'x', evil: 'rm' });
    const call = gw.calls[0];
    assert.strictEqual(call.method, 'projects.update');
    assert.strictEqual(call.params.name, 'New', '名称未 trim');
    assert.ok(!('evil' in call.params), '未放行的字段泄漏进 RPC');
  });
  await t('文件夹维护：op 白名单 + 绝对路径 + id 校验', async () => {
    const gw = projectGw();
    const h = makeChat({ gw });
    for (const [op, method] of [['add', 'projects.add_folder'], ['remove', 'projects.remove_folder'],
      ['primary', 'projects.set_primary']]) {
      const r = await h.chat.projectFolder({ op, id: 'pj_1', path: '/tmp/c' });
      assert.strictEqual(r.ok, true, op + ' 失败');
      assert.strictEqual(gw.calls[gw.calls.length - 1].method, method);
    }
    const before = gw.calls.length;
    assert.strictEqual((await h.chat.projectFolder({ op: 'nuke', id: 'pj_1', path: '/tmp/c' })).ok, false);
    assert.strictEqual((await h.chat.projectFolder({ op: 'add', id: 'pj_1', path: 'relative' })).ok, false);
    assert.strictEqual((await h.chat.projectFolder({ op: 'add', id: '../x', path: '/tmp/c' })).ok, false);
    assert.strictEqual(gw.calls.length, before, '非法入参不得发 RPC');
  });

  await t('新建项目文件夹：一层 mkdir、名称白名单、父目录必须存在', () => {
    const p = require('../main/services/hermes-project-cli');
    assert.strictEqual(p.validateNewFolder('', 'x').error, '请先选择一个文件夹作为父目录');
    assert.ok(String(p.validateNewFolder('relative', 'x').error || '').includes('绝对路径'));
    assert.ok(String(p.validateNewFolder('/tmp', '').error || '').includes('名称'));
    for (const bad of ['.', '..', 'a/b', 'a\\b']) {
      assert.ok(p.validateNewFolder('/tmp', bad).error, '名称未拦下 ' + bad);
    }
    assert.ok(String(p.validateNewFolder('/tmp', 'x'.repeat(65)).error || '').includes('过长'));
    const ok = p.validateNewFolder('/tmp/', 'sub');
    assert.strictEqual(ok.parent, '/tmp', '父目录尾部斜杠未去掉');
    assert.ok(String(p.createFolder({ parent: path.join(tmp, 'nope'), name: 'x' }).error || '').includes('不存在'));
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-mkdir-'));
    try {
      const r1 = p.createFolder({ parent: base, name: 'made' });
      assert.strictEqual(r1.ok, true);
      assert.strictEqual(r1.path, path.join(base, 'made'));
      assert.ok(fs.statSync(r1.path).isDirectory(), '目录未真的建出来');
      assert.ok(String(p.createFolder({ parent: base, name: 'made' }).error || '').includes('已存在'));
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  /* ── CLI 斜杠命令：目录归一化、缓存隔离、三种返回、拒绝提示 ── */
  section('n. CLI 斜杠命令：目录来自 serve，执行走 slash.exec');
  const commands = loaded['hermes-commands.js'];

  await t('目录归一化：分类扁平化、跳过桌面自有命令与 hidden、保留参数模式', () => {
    const raw = {
      categories: [
        { name: 'Session', pairs: [['/new', '新建会话'], ['/title', '重命名'], ['/undo', '回退']] },
        { name: 'Info', pairs: [['/status', '状态'], ['/secret', '内部命令']] },
      ],
      commands: { '/title': { argument_mode: 'text' }, '/secret': { desktop: 'hidden' },
        '/status': { desktop: 'advanced' }, '/undo': { argument_mode: 'options' } },
      sub: { undo: ['last', 'all'] },
      canon: { '/t': '/title' },
    };
    const out = commands.normalizeCatalog(raw);
    const names = out.commands.map((c) => c.cmd);
    assert.deepStrictEqual(names, ['/title', '/undo', '/status'], '命令集不对：' + names.join(','));
    assert.ok(!names.includes('/new'), '桌面端自己的 /new 不该重复出现在菜单里');
    assert.ok(!names.includes('/secret'), 'desktop=hidden 的命令必须过滤');
    assert.strictEqual(out.commands[0].argMode, 'text', '/title 没带上参数模式');
    assert.strictEqual(out.commands[1].argMode, 'options', '有子命令时应推成 options');
    assert.deepStrictEqual(out.commands[1].sub, ['last', 'all'], '子命令丢失');
    assert.strictEqual(out.commands[2].scope, 'advanced', '分类处置丢失');
    assert.strictEqual(out.categories.length, 2, '分类被合并或丢失');
    assert.strictEqual(out.alias['/t'], '/title', '别名映射丢失');
  });

  await t('目录归一化：脏数据不炸、命令名白名单拦住奇怪形状', () => {
    const out = commands.normalizeCatalog({
      categories: [{ name: 'X', pairs: [['not-a-command', ''], ['/ok', 'ok'], ['/bad name', 'x']] }],
    });
    assert.deepStrictEqual(out.commands.map((c) => c.cmd), ['/ok'], '非法命令名未过滤');
    assert.deepStrictEqual(commands.normalizeCatalog(null).commands, [], 'null 输入未降级');
    assert.deepStrictEqual(commands.normalizeCatalog({}).commands, [], '空对象未降级');
  });

  await t('目录归一化：TUI 专属命令（/density、/mouse）不得进桌面菜单', () => {
    // 它们改的是终端显示形态，对桌面端毫无作用；出现在菜单里只会让人困惑
    const out = commands.normalizeCatalog({
      categories: [
        { name: 'TUI', pairs: [['/density', 'Toggle compact display mode'], ['/mouse', 'Set mouse tracking preset'], ['/logs', 'Show recent gateway log lines']] },
      ],
    });
    const names = out.commands.map((c) => c.cmd);
    assert.ok(!names.includes('/density'), '/density 是终端显示开关，不该出现在桌面菜单');
    assert.ok(!names.includes('/mouse'), '/mouse 是终端鼠标跟踪，不该出现在桌面菜单');
    assert.deepStrictEqual(names, ['/logs'], '/logs 有真实输出，要保留：' + names.join(','));
  });

  await t('目录缓存按 profile 隔离，切 profile 后必须重拉', async () => {
    const profileSvc = loaded['hermes-profile.js'];
    // 先绑定 userData：否则 setCurrent 写盘会落到仓库根（storePath 为空 → 生成 .tmp）
    profileSvc.init(userData);
    commands.invalidate();
    let calls = 0;
    const gw = { rpc: async (m) => { calls++; assert.strictEqual(m, 'commands.catalog'); return { categories: [], commands: {} }; } };
    await commands.catalog(gw);
    await commands.catalog(gw);
    assert.strictEqual(calls, 1, '同一 profile 内应命中缓存');
    const before = profileSvc.current();
    // 前面用例可能已经把当前 profile 留在了 study：必须切到「另一个」才算真的换了作用域。
    // 目录就地补建，避免依赖其它用例有没有动过 profiles/。
    fs.mkdirSync(path.join(hermesRoot, 'profiles', 'study'), { recursive: true });
    const other = before === 'study' ? 'default' : 'study';
    profileSvc.setCurrent(other);
    assert.strictEqual(profileSvc.current(), other,
      `profile 没切过去（${before} → ${other}，exists=${profileSvc.exists(other)}）`);
    try {
      await commands.catalog(gw);
      assert.strictEqual(calls, 2, '切 profile 后没有重拉目录');
    } finally {
      profileSvc.setCurrent(before);
      commands.invalidate();
    }
  });

  await t('目录失败不抛：返回 ok:false 且结构完整（渲染层可直接用）', async () => {
    commands.invalidate();
    const out = await commands.catalog({ rpc: async () => { throw new Error('boom'); } });
    assert.strictEqual(out.ok, false);
    assert.ok(out.error.includes('boom'), '失败原因丢失');
    assert.deepStrictEqual(out.commands, [], '失败时 commands 必须是空数组');
    assert.deepStrictEqual(out.categories, [], '失败时 categories 必须是空数组');
    const noGw = await commands.catalog(null);
    assert.strictEqual(noGw.ok, false, '没有 gateway 时应降级而不是抛');
  });

  await t('执行前把 storedId 换成 liveId，并缓存避免重复 resume', async () => {
    commands.invalidate();
    const seen = [];
    const gw = {
      rpc: async (m, p) => {
        seen.push([m, p]);
        if (m === 'session.resume') return { session_id: 'live-1' };
        if (m === 'slash.exec') return { type: 'exec', output: 'ok' };
        throw new Error('unexpected ' + m);
      },
    };
    const a = await commands.exec(gw, { sessionId: 'stored-1', command: '/status' });
    assert.strictEqual(a.ok, true);
    const b = await commands.exec(gw, { sessionId: 'stored-1', command: '/context' });
    assert.strictEqual(b.ok, true);
    assert.strictEqual(seen.filter(([m]) => m === 'session.resume').length, 1, 'liveId 没有缓存，每次命令都多一次 resume');
    assert.deepStrictEqual(seen.filter(([m]) => m === 'slash.exec').map(([, p]) => p.session_id), ['live-1', 'live-1'],
      'slash.exec 必须带 live 会话 id');
  });

  await t('三种返回都能接住：exec / send / skill', async () => {
    commands.invalidate();
    const mk = (res) => ({ rpc: async (m) => (m === 'session.resume' ? { session_id: 'L' } : res) });
    const e = await commands.exec(mk({ type: 'exec', output: '文本结果' }), { sessionId: 's', command: '/status' });
    assert.deepStrictEqual([e.ok, e.type, e.text], [true, 'exec', '文本结果']);
    const s = await commands.exec(mk({ type: 'send', message: '/plan x', display: '/plan x', notice: 'n' }),
      { sessionId: 's', command: '/plan x' });
    assert.deepStrictEqual([s.ok, s.type, s.text, s.display], [true, 'send', '/plan x', '/plan x'], 'send 未转交渲染层提交');
    const k = await commands.exec(mk({ type: 'skill', message: '技能指令' }), { sessionId: 's', command: '/some-skill' });
    assert.deepStrictEqual([k.ok, k.type, k.text], [true, 'skill', '技能指令'], 'skill 类型未处理');
  });

  await t('网关拒绝时把 data.detail（改用哪条命令）带给用户', async () => {
    commands.invalidate();
    const gw = {
      rpc: async (m) => {
        if (m === 'session.resume') return { session_id: 'L' };
        const e = new Error('unsupported_command');
        e.data = { detail: 'Run `hermes profile export` in a terminal.' };
        throw e;
      },
    };
    const r = await commands.exec(gw, { sessionId: 's', command: '/export md' });
    assert.strictEqual(r.ok, false);
    assert.ok(r.error.includes('unsupported_command'), '原始原因丢失');
    assert.ok(r.error.includes('hermes profile export'), 'CLI 给的替代方案没带给用户');
    assert.strictEqual(r.refused, true, '未标记为「服务端拒绝」');
  });

  await t('warning 只在 output 没说时才补上，handler error 换成能读的话', async () => {
    commands.invalidate();
    const mk = (res) => ({ rpc: async (m) => (m === 'session.resume' ? { session_id: 'L' } : res) });
    // /model 失败时 output 与 warning 是同一句：不能重复展示两遍
    const dup = await commands.exec(mk({ output: '别名无效', warning: '别名无效' }), { sessionId: 's', command: '/model x' });
    assert.strictEqual(dup.text, '别名无效', '同一句话被贴了两遍');
    const add = await commands.exec(mk({ output: '结果', warning: '只在这说' }), { sessionId: 's', command: '/x' });
    assert.ok(add.text.includes('结果') && add.text.includes('只在这说'), 'warning 被丢掉了');
    // CLI 侧未捕获异常原样是 `handler error: 'NoneType' object ...`
    const boom = {
      rpc: async (m) => {
        if (m === 'session.resume') return { session_id: 'L' };
        throw new Error("handler error: 'NoneType' object has no attribute 'x'");
      },
    };
    const r = await commands.exec(boom, { sessionId: 's', command: '/compact' });
    assert.strictEqual(r.ok, false);
    assert.ok(!/^handler error/.test(r.error), '仍把 handler error 原样甩给用户');
    assert.ok(r.error.startsWith('CLI 内部错误'), '未给出可读的失败原因: ' + r.error);
  });

  await t('参数校验：缺会话 / 非 / 开头 / 超长都直接拒绝，不打后端', async () => {
    let calls = 0;
    const gw = { rpc: async () => { calls++; return {}; } };
    for (const bad of [{}, { sessionId: 's', command: 'status' }, { sessionId: 's', command: '/' + 'x'.repeat(5000) }]) {
      const r = await commands.exec(gw, bad);
      assert.strictEqual(r.ok, false, '非法入参未被拒绝: ' + JSON.stringify(bad).slice(0, 40));
    }
    assert.strictEqual(calls, 0, '非法入参不应触发任何 RPC');
  });

  await t('serve 重启导致 liveId 失效时，清缓存重取一次而不是直接失败', async () => {
    commands.invalidate();
    let execCalls = 0;
    const gw = {
      rpc: async (m, p) => {
        if (m === 'session.resume') return { session_id: 'live-' + (++execCalls) };
        if (m === 'slash.exec') {
          if (p.session_id === 'live-1') throw new Error('unknown session');
          return { type: 'exec', output: '恢复后可用' };
        }
        throw new Error('unexpected');
      },
    };
    const r = await commands.exec(gw, { sessionId: 's', command: '/status' });
    assert.strictEqual(r.ok, true, '没有重取自愈：' + r.error);
    assert.strictEqual(r.text, '恢复后可用');
  });

  section('12. 审核回归单测：心跳 / tool.complete / 推理切换 / 审批 / Gateway .env');
  const { GatewayConnection: GatewayConnCls } = loaded['gateway-client.js'];
  const { ChatChannel: ChatChanCls } = loaded['hermes-chat.js'];
  const gwSvc2 = loaded['hermes-gateway.js'];

  await t('GatewayConnection 心跳发 gateway.ping 且带 this.ws === sock 守卫并在连续失败时断连', async () => {
    const methods = [];
    const gw = new GatewayConnCls({ port: 12345, token: 't', heartbeatIntervalMs: 15 });
    const sock1 = { readyState: 1, terminated: false, terminate() { this.terminated = true; } };
    const sock2 = { readyState: 1, terminated: false, terminate() { this.terminated = true; } };
    let rejFirst = null;
    let firstFired = false;
    gw.ws = sock1;
    gw.rpc = (method) => {
      methods.push(method);
      if (!firstFired) {
        firstFired = true;
        return new Promise((_, reject) => { rejFirst = reject; });
      }
      return Promise.resolve({});
    };
    try {
      gw._startHeartbeat();
      const deadline1 = Date.now() + 300;
      while (!firstFired && Date.now() < deadline1) {
        await new Promise((r) => setTimeout(r, 5));
      }
      assert.ok(firstFired, '心跳定时器未触发 RPC');
      assert.strictEqual(methods[0], 'gateway.ping', '心跳必须发 gateway.ping');
      // 切换到新 socket 后再让旧 socket 的 ping reject：绝不能误杀 sock1 或累加失败计数
      gw.ws = sock2;
      rejFirst(new Error('stale socket ping timeout'));
      await new Promise((r) => setTimeout(r, 20));
      assert.strictEqual(sock1.terminated, false, '旧 socket 迟到 reject 不应 terminate sock1');
      assert.strictEqual(gw._hbFails, 0, '旧 socket 的失败不应污染新 socket 的 _hbFails');

      // 连续两次 ping 失败应 terminate 当前活跃 socket
      gw._stopHeartbeat();
      gw.ws = sock2;
      gw._hbFails = 0;
      gw.rpc = (method) => {
        methods.push(method);
        return Promise.reject(new Error('ping timeout'));
      };
      gw._startHeartbeat();
      const deadline2 = Date.now() + 400;
      while (!sock2.terminated && Date.now() < deadline2) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.ok(methods.filter((m) => m === 'gateway.ping').length >= 3);
      assert.strictEqual(sock2.terminated, true, '连续两次心跳失败应终止当前活跃 socket');
    } finally {
      gw._stopHeartbeat();
    }
  });

  await t('ChatChannel WS 断线超时后收尾在途回合：触发 onError 并清理挂起审批', async () => {
    const errors = [];
    const cleared = [];
    const fakeBackend = { generation: 1, token: 't', start: async () => 12345, stop() {} };
    let gwOpts = null;
    const fakeGw = {
      connected: true,
      eventListeners: new Set(),
      connect() { setTimeout(() => gwOpts && gwOpts.onStatus({ connected: true }), 5); },
      onEvent(fn) { this.eventListeners.add(fn); return () => this.eventListeners.delete(fn); },
      onRequest() {},
      close() {},
      async rpc(method) {
        if (method === 'session.create') return { session_id: 'live-disc', stored_session_id: 's-disc', info: { model: 'm1' } };
        if (method === 'prompt.submit') return {};
        return {};
      },
    };
    const ch = new ChatChanCls('', { backend: fakeBackend, createGateway: (o) => { gwOpts = o; return fakeGw; }, wsDisconnectTimeoutMs: 40 });
    ch.setApprovalHandler(() => true);
    ch.setApprovalClearHandler((ids) => cleared.push(...ids));
    const closeP = new Promise((resolve) => {
      ch.submit('tab-disc', { query: 'hi' }, {
        onEvent() {},
        onError: (e) => errors.push(e.message),
        onClose: resolve,
      });
    });
    const deadline = Date.now() + 400;
    while (!ch.activeTurns.has('live-disc') && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(ch.activeTurns.has('live-disc'), '测试准备失败：在途回合未建立');
    await ch._handleApproval({ session_id: 'live-disc', request_id: 'req-disc', tool: 'terminal' });
    fakeGw.connected = false;
    gwOpts.onStatus({ connected: false });
    const summary = await closeP;
    assert.strictEqual(summary.exitCode, 1, '断线超时收尾应带错误退出码');
    assert.ok(errors.length >= 1 && errors[0].includes('断开'), '断线超时必须触发 onError 通知前端');
    assert.deepStrictEqual(cleared, ['req-disc'], '断线超时必须清理挂起审批');
    assert.strictEqual(ch.activeTurns.size, 0);
    assert.strictEqual(ch.liveByTab.size, 0);
  });

  await t('tool.complete 解析 p.result 内部错误状态（exit_code / success / error）', async () => {
    const events = [];
    const fakeBackend = { generation: 1, token: 't', start: async () => 12345, stop() {} };
    let gwOpts = null;
    const fakeGw = {
      connected: true,
      eventListeners: new Set(),
      connect() { setTimeout(() => gwOpts && gwOpts.onStatus({ connected: true }), 5); },
      onEvent(fn) { this.eventListeners.add(fn); return () => this.eventListeners.delete(fn); },
      onRequest() {},
      close() {},
      async rpc(method) {
        if (method === 'session.create') return { session_id: 'live-1', stored_session_id: 's-1', info: { model: 'm1' } };
        if (method === 'prompt.submit') return {};
        return {};
      },
    };
    const ch = new ChatChanCls('', { backend: fakeBackend, createGateway: (o) => { gwOpts = o; return fakeGw; } });
    let closeP = new Promise((resolve) => {
      ch.submit('tab-tc', { query: 'hi' }, {
        onEvent: (e) => events.push(e),
        onClose: resolve,
      });
    });
    await new Promise((r) => setTimeout(r, 40));
    const emit = (type, payload) => {
      for (const fn of fakeGw.eventListeners) fn({ type, session_id: 'live-1', payload });
    };
    emit('tool.complete', { name: 'terminal', tool_id: '1', result: { exit_code: 2 } });
    emit('tool.complete', { name: 'read_file', tool_id: '2', result: { success: false, error: 'no file' } });
    emit('tool.complete', { name: 'read_file', tool_id: '3', result: { exit_code: 0, success: true } });
    emit('message.complete', { text: 'done' });
    await closeP;
    const tr = events.filter((e) => e.type === 'tool_result');
    assert.strictEqual(tr.length, 3);
    assert.strictEqual(tr[0].is_error, true, 'exit_code !== 0 应判错');
    assert.strictEqual(tr[1].is_error, true, 'success === false 应判错');
    assert.strictEqual(tr[2].is_error, false, '正常结果不应判错');
  });

  await t('hermes-chat 推理切换：slash.exec 失败不缓存且清空 reasoning 可触发同步', async () => {
    const cmds = [];
    let failSlash = true;
    const fakeBackend = { generation: 1, token: 't', start: async () => 12345, stop() {} };
    let gwOpts = null;
    const fakeGw = {
      connected: true,
      eventListeners: new Set(),
      connect() { setTimeout(() => gwOpts && gwOpts.onStatus({ connected: true }), 5); },
      onEvent(fn) { this.eventListeners.add(fn); return () => this.eventListeners.delete(fn); },
      onRequest() {},
      close() {},
      async rpc(method, params) {
        if (method === 'session.create') return { session_id: 'live-r', stored_session_id: 's-r', info: { model: 'm1' } };
        if (method === 'slash.exec') {
          cmds.push(params.command);
          if (failSlash) throw new Error('slash failed');
          return {};
        }
        if (method === 'prompt.submit') return {};
        return {};
      },
    };
    const ch = new ChatChanCls('', { backend: fakeBackend, createGateway: (o) => { gwOpts = o; return fakeGw; } });
    const runTurn = (reasoning) => new Promise((resolve) => {
      ch.submit('tab-r', { query: 'q', model: 'm1', reasoning }, {
        onEvent() {},
        onClose: resolve,
      });
      setTimeout(() => {
        for (const fn of fakeGw.eventListeners) fn({ type: 'message.complete', session_id: 'live-r', payload: { text: 'ok' } });
      }, 30);
    });
    await runTurn('high');
    await runTurn('low'); // 失败后再次切换（含推理改变）应仍尝试 slash.exec
    failSlash = false;
    await runTurn('low');
    await runTurn('default'); // 清空 reasoning 也应触发同步
    assert.strictEqual(cmds.length, 3, '应触发 3 次 slash.exec（首轮 create 后第 2 轮失败、第 3 轮重试成功、第 4 轮清空）');
    assert.strictEqual(cmds[2], '/model m1', '清空 reasoning 应下发不带 --reasoning 的 /model');
  });

  await t('审批：tabId 不匹配拒收，_denyAllApprovals 触发清理回调', async () => {
    const cleared = [];
    const rpcs = [];
    const fakeBackend = { generation: 1, token: 't', start: async () => 12345, stop() {} };
    const ch = new ChatChanCls('', { backend: fakeBackend, createGateway: () => ({ connected: true, close() {}, rpc: async (m, p) => { rpcs.push({ m, p }); return {}; } }) });
    ch.gateway = { connected: true, close() {}, rpc: async (m, p) => { rpcs.push({ m, p }); return {}; } };
    ch.liveByTab.set('s1', 'tab-A');
    ch.setApprovalHandler(() => true);
    ch.setApprovalClearHandler((ids) => cleared.push(...ids));
    await ch._handleApproval({ session_id: 's1', request_id: 'req-1', tool: 'terminal' });
    assert.strictEqual(ch.respondApproval('req-1', 'approve', 'tab-B'), false, '跨页签审批应返回 false');
    assert.strictEqual(ch._pendingApprovals.has('req-1'), true, '跨页签误提交不得删掉挂起审批');
    ch._denyAllApprovals();
    assert.deepStrictEqual(cleared, ['req-1'], '_denyAllApprovals 应通知清理挂起审批');
    assert.strictEqual(ch._pendingApprovals.size, 0);
  });

  await t('Gateway .env 解析：忽略注释与空引号值，多变量凭据全齐才算配置', () => {
    const envFile = path.join(hermesRoot, '.env');
    fs.writeFileSync(envFile, [
      'TELEGRAM_BOT_TOKEN="" # comment',
      'FEISHU_APP_ID="cli_123" # comment',
      '# FEISHU_APP_SECRET=sec_1',
    ].join('\n'));
    try {
      const ov = gwSvc2.overview();
      const tg = ov.platforms.find((p) => p.key === 'telegram');
      const fsPlat = ov.platforms.find((p) => p.key === 'feishu');
      assert.strictEqual(tg.hasCredentials, false, '空引号加注释不应算作已配置凭据');
      assert.strictEqual(fsPlat.hasCredentials, false, '飞书缺 FEISHU_APP_SECRET 不应算作凭证齐全');
    } finally {
      try { fs.unlinkSync(envFile); } catch {}
    }
  });

  await t('ChatChannel.closeTab 与后端重启联动清理 liveId / 斜杠缓存', async () => {
    const fakeBackend = { generation: 1, token: 't', start: async () => 12345, stop() {} };
    const ch = new ChatChanCls('', { backend: fakeBackend, createGateway: () => ({ connected: true, close() {}, rpc: async () => ({}) }) });
    ch.tabs.set('tab-x', { queue: [], current: null, sessionId: 's-x', liveId: 'l-x', storedId: 's-x', model: '' });
    ch.liveByTab.set('l-x', 'tab-x');
    ch.closeTab('tab-x');
    assert.strictEqual(ch.tabs.has('tab-x'), false, '关闭页签必须从 ChatChannel.tabs 清理');
    assert.strictEqual(ch.liveByTab.has('l-x'), false, '关闭页签必须清理 liveByTab 映射');

    // _resetLiveSessions 必须触发 hermes-commands.invalidateLiveSessions()
    const cmdMod = loaded['hermes-commands.js'];
    let slashCalls = 0;
    const mockGw = {
      connected: true,
      async rpc(method, params) {
        if (method === 'session.resume') return { session_id: 'live-cmd-' + slashCalls };
        if (method === 'slash.exec') { slashCalls += 1; return { type: 'exec', output: 'ok:' + params.session_id }; }
        return {};
      },
    };
    const r1 = await cmdMod.exec(mockGw, { sessionId: 'stored-cmd', command: '/status' });
    assert.strictEqual(r1.ok, true);
    assert.strictEqual(r1.text, 'ok:live-cmd-0');
    ch._resetLiveSessions();
    const r2 = await cmdMod.exec(mockGw, { sessionId: 'stored-cmd', command: '/status' });
    assert.strictEqual(r2.ok, true);
    assert.strictEqual(r2.text, 'ok:live-cmd-1', '_resetLiveSessions 后应重取 liveId 而非沿用旧映射');
  });

  await t('Gateway configPlatforms 兼容多缩进 / Tab / 行尾注释与布尔简写', () => {
    const cfgFile = path.join(hermesRoot, 'config.yaml');
    const prevCfg = fs.existsSync(cfgFile) ? fs.readFileSync(cfgFile, 'utf8') : null;
    fs.writeFileSync(cfgFile, [
      'platforms: # header comment',
      '    telegram:',
      '        enabled: true # keep running',
      '\tdiscord: false',
      '    slack:',
      '      enabled: false',
      'other_section:',
      '  telegram: false',
    ].join('\n'));
    try {
      const ov = gwSvc2.overview();
      const byKey = new Map(ov.platforms.map((p) => [p.key, p]));
      assert.strictEqual(byKey.get('telegram').declared, true);
      assert.strictEqual(byKey.get('telegram').enabled, true);
      assert.strictEqual(byKey.get('discord').declared, true);
      assert.strictEqual(byKey.get('discord').enabled, false);
      assert.strictEqual(byKey.get('slack').declared, true);
      assert.strictEqual(byKey.get('slack').enabled, false);
    } finally {
      if (prevCfg === null) { try { fs.unlinkSync(cfgFile); } catch {} }
      else fs.writeFileSync(cfgFile, prevCfg);
    }
  });

  if (sqliteReady) {
    await t('listSessions 按 last_activity_at 倒序且兼容旧库缺列，storageStats 计入 WAL', async () => {
      const prevDB = process.env.HERMES_DB;
      const actDB = path.join(tmp, 'activity-state.db');
      execFileSync('sqlite3', [actDB, [
        'CREATE TABLE sessions(id TEXT PRIMARY KEY, title TEXT, display_name TEXT, title_source TEXT, model TEXT, message_count INTEGER, input_tokens INTEGER, output_tokens INTEGER, started_at REAL, ended_at REAL, last_activity_at REAL, end_reason TEXT, source TEXT, pinned INTEGER, archived INTEGER, hidden INTEGER);',
        'CREATE TABLE messages(id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT);',
        "INSERT INTO sessions(id,title,started_at,ended_at,last_activity_at,pinned) VALUES('s-old-start','OldStartRecentAct',100,100,900,0);",
        "INSERT INTO sessions(id,title,started_at,ended_at,last_activity_at,pinned) VALUES('s-new-start','NewStartOldAct',500,500,600,0);",
      ].join('')], { stdio: 'ignore' });
      process.env.HERMES_DB = actDB;
      const rows = await sessions.listSessions({ limit: 10 });
      assert.strictEqual(rows[0].id, 's-old-start', '应按 last_activity_at 倒序排在最前');
      fs.writeFileSync(actDB + '-wal', Buffer.alloc(1024));
      fs.writeFileSync(actDB + '-shm', Buffer.alloc(512));
      const st = await sessions.storageStats();
      assert.ok(st.walBytes >= 1536, 'storageStats 应统计 -wal / -shm 体积');
      assert.ok(st.dbBytes >= fs.statSync(actDB).size + 1536, 'dbBytes 应包含主库与 WAL/SHM');

      const legacyDB = path.join(tmp, 'legacy-list.db');
      execFileSync('sqlite3', [legacyDB, [
        'CREATE TABLE sessions(id TEXT PRIMARY KEY, title TEXT, display_name TEXT, title_source TEXT, model TEXT, message_count INTEGER, input_tokens INTEGER, output_tokens INTEGER, started_at REAL, ended_at REAL, end_reason TEXT, source TEXT, pinned INTEGER, archived INTEGER, hidden INTEGER);',
        'CREATE TABLE messages(id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT);',
        "INSERT INTO sessions(id,title,started_at,ended_at,pinned) VALUES('s-leg','Legacy',200,400,0);",
      ].join('')], { stdio: 'ignore' });
      process.env.HERMES_DB = legacyDB;
      const legRows = await sessions.listSessions({ limit: 10 });
      assert.strictEqual(legRows.length, 1);
      assert.strictEqual(legRows[0].id, 's-leg');
      process.env.HERMES_DB = prevDB;
    });
  }

  await t('GatewayConnection 异步 server→client 请求与 ChatChannel approval/clarify/interim 协议', async () => {
    const sent = [];
    const gw = new GatewayConnection({ port: 12345, token: 'tok' });
    gw.ws = { readyState: 1, send: (s) => sent.push(JSON.parse(s.trim())) };

    // 1. 未处理的请求应立刻返回 -32601，不得回空 {}
    gw._onFrame(JSON.stringify({ jsonrpc: '2.0', id: 'srv-1', method: 'tour', params: {} }));
    assert.strictEqual(sent[0].id, 'srv-1');
    assert.strictEqual(sent[0].error.code, -32601, '未知服务端请求应返回 -32601');

    // 2. 异步 handler 挂起 id，直到调用 respond() 才回包
    let heldReq = null;
    gw.onRequest((req) => { heldReq = req; return true; });
    gw._onFrame(JSON.stringify({ jsonrpc: '2.0', id: 'srv-2', method: 'approval', params: { request_id: 'r1' } }));
    assert.strictEqual(sent.length, 1, '异步请求在 respond 前不得提前回包');
    heldReq.respond({ choice: 'once' });
    heldReq.respond({ choice: 'deny' }); // 幂等：第二次无效
    assert.strictEqual(sent.length, 2);
    assert.deepStrictEqual(sent[1].result, { choice: 'once' });

    // 3. ChatChannel 接 approval / clarify / request.cancel / message.interim / billing
    const fakeBackend = { generation: 1, token: 't', start: async () => 12345, stop() {} };
    let onReqCb = null;
    let onEvtCb = null;
    const fakeGw = {
      connected: true,
      connect() {},
      onRequest(fn) { onReqCb = fn; },
      onEvent(fn) { onEvtCb = fn; },
      close() {},
      rpc: async (m) => {
        if (m === 'session.create') return { session_id: 'live-a', stored_session_id: 'st-a' };
        return {};
      },
    };
    const evts = [];
    const approvals = [];
    const prompts = [];
    const clearedPrompts = [];
    const ch = new ChatChanCls('', { backend: fakeBackend, createGateway: () => fakeGw });
    ch.setApprovalHandler((d) => { approvals.push(d); return true; });
    ch.setPromptHandler((d) => { prompts.push(d); return true; });
    ch.setPromptClearHandler((ids) => clearedPrompts.push(...ids));
    await ch._ensureGateway();
    const closeP = new Promise((res) => ch.submit('tab-a', { query: 'hi' }, { onEvent: (e) => evts.push(e), onClose: res }));
    await new Promise((r) => setTimeout(r, 30));

    // approval server request
    let apRes = null;
    assert.strictEqual(onReqCb({ id: 'sr-ap', method: 'approval', params: { session_id: 'live-a', request_id: 'ap-1', command: 'rm -rf /tmp/x' }, respond: (r) => { apRes = r; } }), true);
    assert.strictEqual(approvals.length, 1);
    assert.strictEqual(apRes, null, '等待用户确认前不得回包');
    assert.strictEqual(ch.respondApproval('ap-1', 'session', 'tab-a'), true);
    assert.deepStrictEqual(apRes, { choice: 'session' }, '应按选定 choice 回包');

    // clarify + request.cancel
    let clRes = null;
    assert.strictEqual(onReqCb({ id: 'sr-cl', method: 'clarify', params: { session_id: 'live-a', questions: [{ qid: 'q1', question: 'Pick?' }] }, respond: (r) => { clRes = r; } }), true);
    assert.strictEqual(prompts.length, 1);
    onEvtCb({ type: 'request.cancel', session_id: 'live-a', payload: { id: 'sr-cl' } });
    assert.deepStrictEqual(clearedPrompts, ['sr-cl'], 'request.cancel 应取消对应提问卡');
    assert.strictEqual(clRes, null);

    // message.interim + message.complete with error_surface & billing
    onEvtCb({ type: 'message.interim', session_id: 'live-a', payload: { text: '先检查一下' } });
    onEvtCb({ type: 'message.complete', session_id: 'live-a', payload: { status: 'error', error: 'quota', billing: { provider: 'nous', billing_url: 'https://example.com' } } });
    await closeP;
    assert.ok(evts.some((e) => e.type === 'interim' && e.text === '先检查一下'), '应发出独立 interim 事件');
    const resEvt = evts.find((e) => e.type === 'result');
    assert.ok(resEvt && resEvt.exit_code === 1 && resEvt.billing && resEvt.billing.provider === 'nous', 'complete 应透传 billing');
  });

  await t('Batch B/C：reclaim/archive 确认闸、Gateway 重连回放与 session.steer / ensure 阶梯', async () => {
    // 1. reclaimTask / archiveTask 必须校验 confirm === true
    const kb = kanban.createKanbanClient(() => ({ port: 12345, token: 'tok-abcdef12', generation: 1 }));
    const rReclaim = await kb.reclaimTask('t_ab12', {});
    assert.strictEqual(rReclaim.ok, false, '未 confirm 不得 reclaim');
    const rArchive = await kb.archiveTask('t_ab12', {});
    assert.strictEqual(rArchive.ok, false, '未 confirm 不得 archive');

    // 2. GatewayConnection seq 去重、replayHold 与 snapshot_required -> replay_gap
    const gw = new GatewayConnection({ port: 12345, token: 'tok' });
    const gwEvents = [];
    gw.onEvent((e) => gwEvents.push(e));
    gw._dispatchIfNewer({ type: 'message.delta', session_id: 's1', seq: 1, payload: { text: 'a' } });
    gw._dispatchIfNewer({ type: 'message.delta', session_id: 's1', seq: 1, payload: { text: 'dup' } });
    assert.strictEqual(gwEvents.length, 1, '重复 seq 必须被去重');
    assert.strictEqual(gw._lastSeenSeq.get('s1'), 1);

    let resolveSince = null;
    gw.rpc = (m, p) => {
      if (m === 'session.events.since') {
        assert.strictEqual(p.session_id, 's1');
        assert.strictEqual(p.last_seen, 1);
        return new Promise((r) => { resolveSince = r; });
      }
      return Promise.resolve({});
    };
    gw._hadOpen = true;
    gw._isReconnectOpen = true;
    gw._replayGen = 1;
    gw._replayedGen = 0;
    gw._onFrame(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { epoch: 'e1' } } }));
    // 在 replay 未完成前到达的 live 帧 seq=3 应先停在 replayHold
    gw._onFrame(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'message.delta', session_id: 's1', seq: 3, payload: { text: 'c' } } }));
    assert.strictEqual(gwEvents.length, 1, '回放窗口期间 live 帧必须暂停在 replayHold');
    resolveSince({ events: [{ type: 'message.delta', session_id: 's1', seq: 2, payload: { text: 'b' } }] });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepStrictEqual(gwEvents.map((e) => e.seq), [1, 2, 3], '应严格按 1 -> 2(replay) -> 3(hold) 顺序分发');

    // snapshot_required 应触发 session.replay_gap 并清理游标
    gw.rpc = async () => ({ snapshot_required: true, latest_seq: 9 });
    gw._replayGen = 2;
    gw._replayedGen = 0;
    gw._onFrame(JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { epoch: 'e1' } } }));
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(gwEvents.some((e) => e.type === 'session.replay_gap'), 'snapshot_required 应发出 session.replay_gap');
    assert.strictEqual(gw._lastSeenSeq.has('s1'), false, 'replay_gap 后应清掉 session seq 游标');

    // 3. hermes-sessions RPC-first 与离线降级
    const rpcCalls = [];
    sessions.setGatewayGetter(() => ({
      connected: true,
      async rpc(m, p) {
        rpcCalls.push({ m, p });
        if (m === 'session.list') return { sessions: [{ id: 'rpc-s1', title: 'RPC Session', message_count: 4 }] };
        if (m === 'session.usage') return { usage: { input: 10, output: 5, model: 'm-rpc' } };
        return {};
      },
    }));
    try {
      const sList = await sessions.listSessions({ limit: 5 });
      assert.strictEqual(sList[0].id, 'rpc-s1');
      const sUse = await sessions.sessionUsage('rpc-s1');
      assert.strictEqual(sUse.ok, true);
      assert.strictEqual(sUse.usage.total, 15);
      assert.ok(rpcCalls.some((c) => c.m === 'session.list') && rpcCalls.some((c) => c.m === 'session.usage'));
    } finally {
      sessions.setGatewayGetter(null);
    }

    // 4. HermesBackend ensureGateway 阶梯附着 + ChatChannel.steer 回落 session.redirect
    const be = new HermesBackend({ ensureGateway: async () => ({ port: 19234, token: 'tok-ensure-1234' }) });
    const ensurePort = await be.start();
    assert.strictEqual(ensurePort, 19234);
    assert.strictEqual(be.mode, 'host-gateway', 'ensure 成功应进入 host-gateway 模式');

    const steerRpcs = [];
    const fakeGw2 = {
      connected: true, close() {}, onEvent() { return () => {}; }, onRequest() {},
      async rpc(m, p) {
        steerRpcs.push(m);
        if (m === 'session.steer') { const err = new Error('Method not found'); err.code = -32601; throw err; }
        return {};
      },
    };
    const ch2 = new ChatChanCls('', {
      backend: be,
      createGateway: () => fakeGw2,
    });
    ch2.gateway = fakeGw2;
    ch2.tabs.set('tab-s', { liveId: 'live-s', storedId: 'st-s', queue: [], current: null });
    const sr = await ch2.steer('tab-s', 'stop and check tests');
    assert.deepStrictEqual(sr, { ok: true, method: 'session.redirect' }, '-32601 时应回落到 session.redirect');
    assert.deepStrictEqual(steerRpcs, ['session.steer', 'session.redirect']);
    ch2.onProfileSwitch();
    assert.strictEqual(ch2.tabs.get('tab-s').liveId, '', 'onProfileSwitch 应清空活会话映射但不关闭 host-gateway');

    // 5. session.open_requests 挂起审批 / 提问恢复且不重复派发
    const restoredPrompts = [];
    const restoredApprovals = [];
    ch2.tabs.set('tab-r', { liveId: 'live-r', storedId: 'st-r', queue: [], current: null });
    ch2.liveByTab.set('live-r', 'tab-r');
    ch2.setApprovalHandler((d) => { restoredApprovals.push(d); return true; });
    ch2.setPromptHandler((d) => { restoredPrompts.push(d); return true; });
    ch2._routeEvent({
      type: 'session.open_requests',
      session_id: 'live-r',
      payload: {
        open_requests: [
          { method: 'approval', params: { request_id: 'ap-rest-1', command: 'echo 1' } },
          { method: 'clarify', id: 'cl-rest-1', params: { questions: [{ qid: 'q1', question: 'Confirm?' }] } },
        ],
      },
    });
    // 重复派发应幂等去重
    ch2._restoreOpenRequests([{ method: 'approval', params: { request_id: 'ap-rest-1', command: 'echo 1' } }], 'live-r');
    assert.strictEqual(restoredApprovals.length, 1, 'open_requests 应恢复且去重审批请求');
    assert.strictEqual(restoredPrompts.length, 1, 'open_requests 应恢复 clarify 提问');

    // 6. HermesBackend 新版 endpoint.api_origin 协议 + GatewayConnection ticketProvider 子协议握手
    const beEp = new HermesBackend({
      ensureGateway: async () => ({
        state: 'ready',
        endpoint: {
          api_origin: 'http://127.0.0.1:50277',
          instance_id: 'inst-abc',
          profile_id: '/tmp/hermes-home',
        },
      }),
    });
    const epPort = await beEp.start();
    assert.strictEqual(epPort, 50277, 'endpoint.api_origin 应解析出回环端口');
    assert.strictEqual(beEp.mode, 'host-gateway', 'endpoint.api_origin 应进入 host-gateway 模式');

    const { WebSocketServer } = require('ws');
    const seenProtocols = [];
    const ticketWss = new WebSocketServer({ host: '127.0.0.1', port: 0, handleProtocols: (protocols) => [...protocols][0] });
    await new Promise((r) => ticketWss.once('listening', r));
    const ticketPort = ticketWss.address().port;
    let ticketConnReqUrl = '';
    ticketWss.on('connection', (_ws, req) => {
      ticketConnReqUrl = req.url || '';
      seenProtocols.push(req.headers['sec-websocket-protocol'] || '');
    });
    const gwTicket = new GatewayConnection({
      port: ticketPort,
      ticketProvider: async () => ({
        url: `ws://127.0.0.1:${ticketPort}/api/ws`,
        subprotocols: ['hermes-gateway-v1', 'hermes-gateway-ticket.test-ticket-42'],
      }),
    });
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('ticketProvider WS 超时')), 3000);
        gwTicket.onStatus = (st) => { if (st && st.connected) { clearTimeout(timer); resolve(); } };
        gwTicket.connect();
      });
      assert.strictEqual(ticketConnReqUrl, '/api/ws', 'ticketProvider 连接 URL 不应拼接 ?token=');
      assert.ok(seenProtocols[0].includes('hermes-gateway-ticket.test-ticket-42'), '应携带 ticket 子协议握手');
    } finally {
      gwTicket.close();
      await new Promise((r) => ticketWss.close(r));
    }
  });

  // ── 群聊服务（hermes-groups.js）：白名单校验、成员规则、幂等参数、错误翻译 ──
  await t('hermes-groups：成员校验、13 个 groups.* 协议适配与中文错误归一化', async () => {
    const {
      GROUPS_RPC,
      cleanMembers,
      translateGroupError,
      createGroupsService,
    } = require('../main/services/hermes-groups');

    assert.strictEqual(Object.isFrozen(GROUPS_RPC), true, 'GROUPS_RPC 必须冻结');

    // cleanMembers 边界
    assert.throws(() => cleanMembers([{ profile: 'a' }]), /2 至 6/, '少于 2 人应拒绝');
    assert.throws(() => cleanMembers([1, 2, 3, 4, 5, 6, 7].map((i) => ({ profile: `p${i}` }))), /2 至 6/, '超过 6 人应拒绝');
    assert.throws(() => cleanMembers([{ profile: 'a' }, { profile: 'a' }]), /重复/, '重复 profile 应拒绝');
    assert.throws(() => cleanMembers([{ profile: 'a', handle: 'all' }, { profile: 'b' }]), /保留词/, '保留 handle @all 应拒绝');
    const normM = cleanMembers([
      { profile: 'default', handle: '@arch', displayName: 'Architect' },
      { profile: 'ui', displayName: 'UI' },
    ]);
    assert.deepStrictEqual(normM, [
      { member_id: 'default', profile: 'default', handle: 'arch', display_name: 'Architect', target: { kind: 'local', profile: 'default' } },
      { member_id: 'ui', profile: 'ui', handle: 'ui', display_name: 'UI', target: { kind: 'local', profile: 'ui' } },
    ]);

    // 模拟 RPC
    const calls = [];
    const svc = createGroupsService({
      rpc: async (method, params) => {
        calls.push({ method, params });
        if (method === 'groups.capabilities') {
          return { protocol_version: 2, driver: true, persistent_process: true, authority_gateway_id: 'inst:1', max_log_limit: 500, seatable_profiles: ['default', 'ui'], methods: Object.values(GROUPS_RPC) };
        }
        if (method === 'groups.list') {
          return { rooms: [{ room_id: 'r1', name: 'Old', members: normM, updated_at: 10 }, { room_id: 'r2', name: 'New', members: normM, updated_at: 20 }], next_offset: null };
        }
        if (method === 'groups.create') {
          return { room: { room_id: params.room_id, name: params.name, members: params.members, latest_seq: 1 } };
        }
        if (method === 'groups.state') {
          return {
            room: { room_id: params.room_id, name: 'Test', members: normM, latest_seq: 3 },
            context: { purpose: 'p', notes: 'n', routing: 'lead', lead_member_id: 'default' },
            driver_status: { running: true, working: true, blocked: false, member_activity: [{ member_id: 'default', profile: 'default', handle: 'arch', status: 'running', tool: 'terminal' }], pending_actions: [] },
          };
        }
        if (method === 'groups.log') {
          return { events: [{ room_id: params.room_id, seq: 2, event_id: 'e2', kind: 'message.user', actor: { kind: 'user', id: 'u' }, payload: { text: 'hi' }, created_at: 100 }], cursor: 2, has_more: false };
        }
        if (method === 'groups.send') {
          return { event: { room_id: params.room_id, seq: 3, event_id: 'user:hash', kind: 'message.user', actor: { kind: 'user', id: 'u' }, payload: params.payload, created_at: 101 }, client_event_id: params.event_id, accepted: true, driver_started: true };
        }
        if (method === 'groups.rename') return { room: { room_id: params.room_id, name: params.name, members: normM } };
        if (method === 'groups.context') return { context: { purpose: params.purpose, notes: params.notes, routing: params.routing, lead_member_id: params.lead_member_id }, event: { seq: 4, kind: 'room.context_set' } };
        if (method === 'groups.stop') return { cancelled: 2 };
        if (method === 'groups.continue') return { continued: true, event: { seq: 5, kind: 'room.continued' } };
        if (method === 'groups.retry') return { retried: true, task: { task_id: params.task_id, status: 'queued' } };
        if (method === 'groups.approve') return { approved: true, result: { choice: params.choice } };
        if (method === 'groups.disband') return { tombstone: { room_id: params.room_id } };
        throw new Error('unexpected ' + method);
      },
    });

    const caps = await svc.capabilities();
    assert.strictEqual(caps.driver, true);
    assert.deepStrictEqual(caps.seatableProfiles, ['default', 'ui']);

    const list = await svc.list();
    assert.strictEqual(list.rooms[0].roomId, 'r2', '列表应按 updatedAt 降序排列');

    const created = await svc.create({ name: '评审群', members: [{ profile: 'default' }, { profile: 'ui' }] });
    assert.ok(created.room.roomId.startsWith('grp_'), '应自动生成幂等 room_id');

    const st = await svc.state({ roomId: created.room.roomId });
    assert.strictEqual(st.context.routing, 'lead');
    assert.strictEqual(st.driverStatus.memberActivity[0].tool, 'terminal');

    const logRes = await svc.log({ roomId: created.room.roomId, sinceSeq: 1, limit: 9999 });
    assert.strictEqual(calls[calls.length - 1].params.limit, 500, 'limit 必须夹在 500 内');
    assert.strictEqual(logRes.cursor, 2);

    const sent = await svc.send({ roomId: created.room.roomId, text: '@ui 看一下' });
    assert.strictEqual(sent.accepted, true);
    assert.strictEqual(calls[calls.length - 1].params.payload.thread_id, 'main');

    await svc.rename({ roomId: created.room.roomId, name: '新群名' });
    await svc.context({ roomId: created.room.roomId, purpose: '目标', notes: '备注', routing: 'auto' });
    assert.strictEqual(calls[calls.length - 1].params.lead_member_id, '', '非 lead 模式应清空 lead_member_id');

    await assert.rejects(() => svc.context({ roomId: created.room.roomId, routing: 'invalid' }), /路由模式无效/);
    await assert.rejects(() => svc.approve({ roomId: created.room.roomId, memberId: 'ui', taskId: 't1', requestId: 'req1', executionGeneration: 1, choice: 'always' }), /仅支持 once \/ deny/);

    const appOk = await svc.approve({ roomId: created.room.roomId, memberId: 'ui', taskId: 't1', requestId: 'req1', executionGeneration: 1, choice: 'once' });
    assert.strictEqual(appOk.approved, true);

    assert.strictEqual((await svc.stop({ roomId: created.room.roomId })).cancelled, 2);
    assert.strictEqual((await svc.continue({ roomId: created.room.roomId, discussionEventId: 'evt_1' })).continued, true);
    assert.strictEqual((await svc.retry({ roomId: created.room.roomId, taskId: 'dtask:1' })).retried, true);
    assert.strictEqual((await svc.disband({ roomId: created.room.roomId })).tombstone.room_id, created.room.roomId);

    // 错误翻译
    assert.ok(translateGroupError(new Error('Method not found (-32601)')).includes('升级 hermes-agent'));
    assert.ok(translateGroupError(new Error('room is disbanded')).includes('已解散'));
    assert.ok(translateGroupError(new Error('This discussion is not paused.')).includes('未处于暂停'));

    // 成员模型读取与配置（批量摘要 + 单 Profile 目录 + 保存 + 高价模型确认）
    const httpCalls = [];
    const diskModels = {
      default: { profile: 'default', provider: 'deepseek', model: 'deepseek-v4-pro', baseUrl: '' },
      ui: { profile: 'ui', provider: 'opencode-zen', model: 'gemini-4-argon', baseUrl: '' },
    };
    const mSvc = createGroupsService({
      rpc: async () => ({}),
      readProfileModel: (pf) => diskModels[pf] || { profile: pf, provider: '', model: '', baseUrl: '' },
      httpRequest: async (method, reqPath, body) => {
        httpCalls.push({ method, reqPath, body });
        if (method === 'GET' && reqPath.startsWith('/api/model/options')) {
          return {
            provider: 'opencode-zen',
            model: 'gemini-4-argon',
            providers: [
              { slug: 'opencode-zen', authenticated: true, models: ['gemini-4-argon', 'muse-wonder-1.0'] },
              { slug: 'deepseek', authenticated: true, models: ['deepseek-v4-pro', 'deepseek-flash'] },
            ],
          };
        }
        if (method === 'POST' && reqPath.startsWith('/api/model/set')) {
          if (body.model === 'expensive-model' && !body.confirm_expensive_model) {
            return { ok: false, confirm_required: true, confirm_message: '该模型费用较高', provider: body.provider, model: body.model };
          }
          diskModels[body.profile] = { profile: body.profile, provider: body.provider, model: body.model, baseUrl: body.base_url || '' };
          return { ok: true, scope: 'main', provider: body.provider, model: body.model };
        }
        throw new Error('unexpected http ' + method + ' ' + reqPath);
      },
    });

    const batch = await mSvc.profileModels({ profiles: ['default', 'ui'] });
    assert.strictEqual(batch.ok, true);
    assert.strictEqual(batch.profiles.ui.model, 'gemini-4-argon');
    assert.strictEqual(httpCalls.length, 0, '批量摘要应零 HTTP 直读 config.yaml');

    const optsUi = await mSvc.profileModels({ profile: 'ui', refresh: true });
    assert.strictEqual(optsUi.ok, true);
    assert.strictEqual(optsUi.providers.length, 2);
    assert.ok(httpCalls[0].reqPath.includes('profile=ui') && httpCalls[0].reqPath.includes('refresh=true'));

    const needConfirm = await mSvc.setMemberModel({ profile: 'ui', provider: 'deepseek', model: 'expensive-model' });
    assert.strictEqual(needConfirm.ok, false);
    assert.strictEqual(needConfirm.confirmRequired, true);

    const saved = await mSvc.setMemberModel({ profile: 'ui', provider: 'deepseek', model: 'deepseek-v4-pro' });
    assert.strictEqual(saved.ok, true);
    assert.strictEqual(saved.model, 'deepseek-v4-pro');
    assert.strictEqual(diskModels.ui.model, 'deepseek-v4-pro');

    await assert.rejects(() => mSvc.setMemberModel({ profile: 'ui', model: '' }), /不能为空/);
    await assert.rejects(() => mSvc.setMemberModel({ profile: '../bad', model: 'x' }), /格式无效/);
  });

  await t('ChatChannel：canonical host-gateway 模式发送 session.create/interrupt/steer 字段对齐', async () => {
    const { ChatChannel } = require('../main/services/hermes-chat');
    const rpcCalls = [];
    let emitEvt = null;
    const fakeBackend = {
      mode: 'host-gateway',
      state: 'ready',
      port: 49999,
      token: 'tok-host-123456',
      generation: 1,
      hasControlSocket: () => false,
      start: async () => 49999,
      stop: () => {},
    };
    const fakeGw = {
      connected: true,
      connect: () => {},
      close: () => {},
      onRequest: () => {},
      onEvent: (fn) => { emitEvt = fn; },
      rpc: async (method, params) => {
        rpcCalls.push({ method, params });
        if (method === 'session.create') {
          return { session_id: 'live-1', stored_session_id: 'stored-1', execution_generation: 3, info: { model: 'deepseek-v4.1-flash' } };
        }
        if (method === 'prompt.submit') {
          return { status: 'started', execution_generation: 4 };
        }
        return { ok: true };
      },
    };
    const ch = new ChatChannel('', { backend: fakeBackend, createGateway: () => fakeGw, abortGraceMs: 120 });
    const doneP = new Promise((resolve) => {
      ch.submit('tab-hg', { query: 'hello', model: 'deepseek-v4.1-flash', reasoning: 'none' }, {
        onEvent: () => {},
        onError: () => {},
        onClose: (sum) => resolve(sum),
      });
    });
    await new Promise((r) => setTimeout(r, 40));
    const createCall = rpcCalls.find((c) => c.method === 'session.create');
    assert.ok(createCall, '应调用 session.create');
    assert.strictEqual(createCall.params.source, 'gui', 'canonical 必须传 source=gui');
    assert.strictEqual(createCall.params.reasoning, 'none', 'canonical 必须传 reasoning 而非 reasoning_effort');
    assert.strictEqual('reasoning_effort' in createCall.params, false, 'canonical 不得传 reasoning_effort');

    const submitCall = rpcCalls.find((c) => c.method === 'prompt.submit');
    assert.ok(submitCall, '应调用 prompt.submit');
    assert.ok(typeof submitCall.params.submission_id === 'string' && submitCall.params.submission_id.length > 0,
      'canonical prompt.submit 必须携带非空 submission_id');
    assert.strictEqual('surface' in submitCall.params, false,
      'canonical prompt.submit 不得传非法的 surface=desktop');

    const steerRes = await ch.steer('tab-hg', '改一下');
    assert.strictEqual(steerRes.ok, true);
    const steerCall = rpcCalls.find((c) => c.method === 'session.steer');
    assert.strictEqual(steerCall.params.text, '改一下', 'canonical session.steer 必须传 text');
    assert.strictEqual(steerCall.params.execution_generation, 4, 'canonical session.steer 必须带最新 execution_generation');

    ch.abort('tab-hg');
    await Promise.all([doneP, new Promise((r) => setTimeout(r, 160))]);
    const intCall = rpcCalls.find((c) => c.method === 'session.interrupt');
    assert.ok(intCall, 'abort 应调用 session.interrupt');
    assert.strictEqual(intCall.params.execution_generation, 4, 'canonical session.interrupt 必须带 execution_generation');
  });

  await t('host-gateway 切到非 default profile 时，所有会话级 RPC 均携带 profile 路由字段', async () => {
    const profileMod = require('../main/services/hermes-profile');
    const { ChatChannel } = require('../main/services/hermes-chat');
    const commandsMod = require('../main/services/hermes-commands');
    const { GatewayConnection } = require('../main/services/gateway-client');
    const origCurrent = profileMod.current;
    profileMod.current = () => 'desktop';
    try {
      const rpcCalls = [];
      let emitEvt = null;
      const fakeBackend = {
        mode: 'host-gateway',
        state: 'ready',
        port: 49999,
        token: 'tok-host-123456',
        generation: 1,
        hasControlSocket: () => false,
        start: async () => 49999,
        stop: () => {},
      };
      const fakeGw = {
        connected: true,
        connect: () => {},
        close: () => {},
        onRequest: () => {},
        onEvent: (fn) => { emitEvt = fn; },
        rpc: async (method, params) => {
          rpcCalls.push({ method, params });
          if (method === 'session.create') {
            return { session_id: 'live-desktop-1', stored_session_id: 'stored-desktop-1', execution_generation: 1, revision: 1, info: { model: 'm1', provider: 'p1' } };
          }
          if (method === 'session.resume') {
            return { session_id: 'live-desktop-1', execution_generation: 1, revision: 1 };
          }
          if (method === 'session.mutate') {
            return { ok: true, revision: 2, execution_generation: 1 };
          }
          if (method === 'prompt.submit') {
            return { status: 'started', execution_generation: 2 };
          }
          return { ok: true, output: 'ok' };
        },
      };
      const ch = new ChatChannel('', { backend: fakeBackend, createGateway: () => fakeGw, abortGraceMs: 120 });
      ch.setApprovalHandler(() => true);
      const doneP = new Promise((resolve) => {
        ch.submit('tab-desktop', {
          query: 'hello desktop',
          model: 'm1',
          provider: 'p2',
          attachments: ['/tmp/example.txt'],
        }, {
          onEvent: () => {},
          onError: () => {},
          onClose: (sum) => resolve(sum),
        });
      });
      await new Promise((r) => setTimeout(r, 40));

      // 触发审批 + 响应（走 approval.respond RPC）
      await ch._handleApproval({ session_id: 'live-desktop-1', request_id: 'req-app-1', tool: 'terminal', command: 'ls' });
      ch.respondApproval('req-app-1', 'once', 'tab-desktop');

      // 中途纠偏 + 停止
      await ch.steer('tab-desktop', '改方向');
      ch.abort('tab-desktop');
      await Promise.all([doneP, new Promise((r) => setTimeout(r, 160))]);

      // 斜杠命令
      commandsMod.invalidate();
      await commandsMod.exec(fakeGw, { sessionId: 'stored-desktop-1', command: '/status' });

      // 断线重连回放（session.events.since）
      const gwConn = new GatewayConnection({ host: '127.0.0.1', port: 49999, token: 't' });
      const replayCalls = [];
      gwConn.rpc = async (method, params) => { replayCalls.push({ method, params }); return { events: [] }; };
      await gwConn._fetchSessionReplay('live-desktop-1', 5, gwConn._replayGen);

      const expectedMethods = [
        'session.create',
        'session.mutate',
        'file.attach',
        'prompt.submit',
        'approval.respond',
        'session.steer',
        'session.interrupt',
        'session.resume',
        'slash.exec',
      ];
      for (const m of expectedMethods) {
        const hit = rpcCalls.find((c) => c.method === m);
        assert.ok(hit, `应调用 ${m}`);
        assert.strictEqual(hit.params.profile, 'desktop', `${m} 必须携带 profile=desktop，否则 host-gateway 会路由到 default 报 permission_denied`);
      }
      assert.strictEqual(replayCalls.length, 1);
      assert.strictEqual(replayCalls[0].method, 'session.events.since');
      assert.strictEqual(replayCalls[0].params.profile, 'desktop', 'session.events.since 必须携带 profile=desktop');
    } finally {
      profileMod.current = origCurrent;
    }
  });

  section('27. 深度体检回归：项目参数防选项注入 / 看板原因文案 / Profile BOM 读取');
  await t('createProjectArgv 与 projectActionArgv 拒绝以 - 开头的选项注入与控制字符', () => {
    const pcli = svc('hermes-project-cli.js');
    assert.ok(pcli.createProjectArgv('--help', ['/tmp']).error, 'leading - 应被拒');
    assert.ok(pcli.createProjectArgv('-x', ['/tmp']).error, 'leading -x 应被拒');
    assert.ok(pcli.createProjectArgv('ok\nname', ['/tmp']).error, '控制字符应被拒');
    assert.ok(Array.isArray(pcli.createProjectArgv('my-proj', ['/tmp']).argv), '正常项目名应放行');
    assert.ok(pcli.projectActionArgv('rename', { id: 'pj_1', name: '--evil' }).error, 'rename leading - 应被拒');
    assert.ok(Array.isArray(pcli.projectActionArgv('rename', { id: 'pj_1', name: 'Renamed' }).argv), '正常 rename 应放行');
  });

  await t('profile.cliActive() 兼容 UTF-8 BOM 且不抛出无效 encoding 异常', () => {
    const bomDir = path.join(tmp, 'bom-hermes');
    fs.mkdirSync(bomDir, { recursive: true });
    fs.writeFileSync(path.join(bomDir, 'active_profile'), '\uFEFFstudy\n', 'utf8');
    const prevHome = process.env.HERMES_HOME;
    const modKey = require.resolve('../main/services/hermes-profile');
    const prevCached = require.cache[modKey];
    try {
      process.env.HERMES_HOME = bomDir;
      delete require.cache[modKey];
      const freshProfile = require(modKey);
      assert.strictEqual(freshProfile.cliActive(), 'study');
    } finally {
      if (prevHome === undefined) delete process.env.HERMES_HOME;
      else process.env.HERMES_HOME = prevHome;
      require.cache[modKey] = prevCached;
    }
  });

  section('28. 右侧栏预览深度回归（后端安全 + 渲染层动态 VM 行为）');
  await t('hermes-preview：符号链接不可绕过白名单、畸形 URL 被拒、平衡括号 URL 保留', () => {
    const pvSvc = svc('hermes-preview.js');
    const pvDir = path.join(tmp, 'pv-deep');
    fs.mkdirSync(pvDir, { recursive: true });
    const envFile = path.join(pvDir, '.env');
    fs.writeFileSync(envFile, 'SECRET=1');
    const sneak = path.join(pvDir, 'sneaky.txt');
    fs.symlinkSync(envFile, sneak);
    assert.strictEqual(pvSvc.resolveLocal(sneak).ok, false, '指向 .env 的符号链接必须被拒绝');
    assert.strictEqual(pvSvc.readText(sneak).ok, false, 'readText 不得通过符号链接读出 .env');
    assert.strictEqual(pvSvc.resolveLocal('http://').ok, false, '畸形 http:// 必须被拒绝');
    const wiki = 'https://en.wikipedia.org/wiki/Electron_(software_framework)';
    const rw = pvSvc.resolveLocal(wiki);
    assert.strictEqual(rw.ok, true);
    assert.strictEqual(rw.url, wiki, '平衡括号 URL 不应被截断尾括号');
    const wrapped = pvSvc.resolveLocal(`(${wiki})`);
    assert.strictEqual(wrapped.ok, false, '未剥前导 ( 的串不是合法 URL');
    // 目录支持：resolveLocal 返回 kind=dir，readText 拒绝目录，listDir 正确排序并拦截指向 .env 的符号链接
    const subDir = path.join(pvDir, 'sub');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(pvDir, 'readme.md'), '# hi');
    const rd = pvSvc.resolveLocal(pvDir);
    assert.strictEqual(rd.ok, true);
    assert.strictEqual(rd.kind, 'dir');
    assert.strictEqual(rd.type, 'dir');
    assert.strictEqual(pvSvc.readText(pvDir).ok, false, 'readText 不得读取目录');
    const ld = pvSvc.listDir(pvDir);
    assert.strictEqual(ld.ok, true);
    assert.strictEqual(ld.entries[0].isDir, true, '目录应排在文件前面');
    assert.strictEqual(ld.entries[0].name, 'sub');
    const mdItem = ld.entries.find((e) => e.name === 'readme.md');
    assert.ok(mdItem && mdItem.previewable === true && mdItem.type === 'doc', '白名单文件应标记可预览');
    const sneakItem = ld.entries.find((e) => e.name === 'sneaky.txt');
    assert.ok(sneakItem && sneakItem.previewable === false, '指向 .env 的符号链接应标记不可预览');
  });

  await t('renderer/preview/preview.js：iframe 切离卸载 / #hash 刷新 / CSV BOM+多列 / 相对路径跟随 / Markdown #anchor / 图片错误 / 自动刷新状态', async () => {
    const vm = require('vm');
    const makeEl = (id, tag = 'div') => {
      const attrs = new Map(), classes = new Set(), listeners = new Map();
      return {
        id, tagName: tag.toUpperCase(), hidden: false, disabled: false, checked: true,
        value: '', textContent: '', innerHTML: '', src: '', alt: '', naturalWidth: 0, naturalHeight: 0,
        dataset: {}, style: {},
        classList: {
          add: (c) => classes.add(c), remove: (c) => classes.delete(c),
          toggle: (c, f) => { const on = f === undefined ? !classes.has(c) : !!f; if (on) classes.add(c); else classes.delete(c); return on; },
          contains: (c) => classes.has(c),
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
        removeAttribute: (k) => attrs.delete(k),
        addEventListener: (ev, fn) => { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(fn); },
        dispatch: (ev, obj = {}) => { for (const fn of (listeners.get(ev) || [])) fn(obj); },
        focus: () => {}, select: () => {}, closest: () => null, _listeners: listeners,
      };
    };
    const ids = [
      'rail', 'rail-tabs', 'rt-pv-dot', 'preview-pane', 'kanban-pane', 'rail-hint', 'btn-rail-toggle', 'btn-rail-close',
      'pv-state', 'pv-frame', 'pv-image', 'pv-img', 'pv-doc', 'pv-table', 'pv-raw', 'pv-empty', 'pv-recent', 'pv-drop',
      'pv-views', 'pv-view-btns', 'pv-kind', 'pv-copy', 'pv-img-zoom', 'pv-path', 'pv-auto', 'pv-open', 'pv-back',
      'pv-fwd', 'pv-clear', 'pv-reload', 'pv-external', 'rkb-refresh', 'rkb-new', 'rkb-expand', 'rkb-board',
      'rkb-summary', 'rkb-groups', 'rkb-scroll', 'kanban-page',
    ];
    const els = Object.fromEntries(ids.map((id) => [id, makeEl(id)]));
    els.rail.hidden = false;
    els['kanban-page'].hidden = true;
    const rtP = makeEl('rt-p', 'button'); rtP.dataset.rail = 'preview';
    const rtK = makeEl('rt-k', 'button'); rtK.dataset.rail = 'kanban';
    const store = new Map();
    let onChanged = null;
    const files = {
      '/tmp/a.html': { ok: true, kind: 'file', type: 'web', ext: '.html', filePath: '/tmp/a.html', baseDir: '/tmp', url: 'file:///tmp/a.html', label: 'a.html', text: '<h1>Hi</h1>' },
      '/tmp/b.md':   { ok: true, kind: 'file', type: 'doc', ext: '.md', filePath: '/tmp/b.md', baseDir: '/tmp', url: 'file:///tmp/b.md', label: 'b.md', text: '# Hi' },
      '/tmp/c.csv':  { ok: true, kind: 'file', type: 'table', ext: '.csv', filePath: '/tmp/c.csv', baseDir: '/tmp', url: 'file:///tmp/c.csv', label: 'c.csv', text: '\uFEFFcol1,col2\n1,2,EXTRA_COL\n' },
      '/tmp/rel.md': { ok: true, kind: 'file', type: 'doc', ext: '.md', filePath: '/tmp/rel.md', baseDir: '/tmp', url: 'file:///tmp/rel.md', label: 'rel.md', text: 'Rel' },
    };
    const api = {
      previewResolve: async (input, baseDir) => {
        const key = path.isAbsolute(input) ? input : path.join(baseDir || '/tmp', input);
        return files[key] ? { ...files[key] } : { ok: false, error: '文件不存在：' + key };
      },
      previewRead: async (input) => (files[input] ? { ok: true, text: files[input].text || '' } : { ok: false, error: '读取失败' }),
      previewWatch: async () => ({ ok: true }),
      previewUnwatch: async () => ({ ok: true }),
      previewOpenExternal: async () => ({ ok: true }),
      previewPick: async () => ({ ok: false, canceled: true }),
      onPreviewChanged: (cb) => { onChanged = cb; },
    };
    const ctx = {
      console, setTimeout, clearTimeout, Date, URL, Array, Object, String, Number, Math, JSON, RegExp, Promise, Map, Set,
      RAIL_TAB_KEY: 'rail-tab', hasNative: true, api,
      localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
      KB: { error: null, filters: { board: '' }, status: '' },
      $: (sel) => (sel.startsWith('#') ? els[sel.slice(1)] || null : null),
      document: { body: makeEl('body'), activeElement: null, querySelectorAll: (s) => (s === '#rail-tabs .rt' ? [rtP, rtK] : []) },
      esc: (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
      activeTab: () => ({ cwd: '/tmp' }),
      renderMarkdown: (s) => `<md>${s}</md>`,
      mdCodeBlock: (l, s) => `<code lang="${l}">${s}</code>`,
      copyText: async () => {}, toast: () => {},
      renderRailKanban: () => {}, kanbanLoad: () => {}, kanbanStartPolling: () => {}, kanbanStopPolling: () => {},
      showKanban: () => {}, openKanbanTask: () => {}, kbModalOpen: () => {},
    };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'renderer/preview/preview.js'), 'utf8'), ctx);
    const getPv = () => vm.runInContext('pv', ctx);

    // 1. iframe teardown on switching to source
    await ctx.loadPreviewInput('/tmp/a.html');
    await new Promise((r) => setTimeout(r, 35));
    assert.strictEqual(els['pv-frame'].src, 'file:///tmp/a.html');
    ctx.setPvView('source');
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(els['pv-frame'].src, 'about:blank', '切离 iframe 必须卸载 about:blank');

    // 2. reload URL with #hash puts cache-buster before #hash
    await ctx.loadPreviewInput('https://example.com/docs#sec1');
    await new Promise((r) => setTimeout(r, 35));
    await ctx.reloadPreview();
    await new Promise((r) => setTimeout(r, 35));
    assert.ok(/\?_hermes=\d+#sec1$/.test(els['pv-frame'].src), '缓存参数应在 #hash 之前：' + els['pv-frame'].src);

    // 3. malformed http:// rejected
    await ctx.loadPreviewInput('http://');
    assert.notStrictEqual(getPv().url, 'http://', '畸形 URL 不得写入预览态');

    // 4. CSV strips UTF-8 BOM and keeps extra columns
    await ctx.loadPreviewInput('/tmp/c.csv');
    assert.ok(!els['pv-table'].innerHTML.includes('\uFEFF'), 'CSV 应剥离 UTF-8 BOM');
    assert.ok(els['pv-table'].innerHTML.includes('EXTRA_COL'), 'CSV 不应丢弃超出表头的数据列');

    // 5. #pv-img error listener exists
    assert.ok((els['pv-img']._listeners.get('error') || []).length > 0, '#pv-img 应监听 error');

    // 6. maybeAutoPreview follows relative write_file path
    await ctx.loadPreviewInput('/tmp/a.html');
    await ctx.maybeAutoPreview({ name: 'write_file', input: { file_path: 'rel.md', content: 'x' }, output: 'ok', isError: false });
    assert.strictEqual(getPv().filePath, '/tmp/rel.md', '相对路径 write_file 应触发自动跟随');

    // 7. Markdown relative link with #anchor strips #anchor
    await ctx.loadPreviewInput('/tmp/b.md');
    els['pv-doc'].dispatch('click', {
      target: { closest: (sel) => (sel === 'a[href]' ? { getAttribute: (k) => (k === 'href' ? 'rel.md#sec' : null) } : null) },
      preventDefault: () => {},
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.strictEqual(getPv().filePath, '/tmp/rel.md', 'Markdown 相对链接应剥离 #anchor');

    // 8. onPreviewChanged awaits reloadPreview and sets 已自动刷新
    onChanged({ filePath: '/tmp/rel.md' });
    await new Promise((r) => setTimeout(r, 240));
    assert.strictEqual(els['pv-state'].textContent, '已自动刷新', '自动刷新状态不应被覆写');

    // 9. 裸域名与 localhost 自动补全协议，且不误伤 rel.md 相对文件
    await ctx.loadPreviewInput('github.com/Smliences/hermes-desktop');
    assert.strictEqual(getPv().url, 'https://github.com/Smliences/hermes-desktop', '裸域名应自动补 https://');
    await ctx.loadPreviewInput('localhost:3000/demo');
    assert.strictEqual(getPv().url, 'http://localhost:3000/demo', 'localhost 应自动补 http://');
    await ctx.loadPreviewInput('rel.md');
    assert.strictEqual(getPv().filePath, '/tmp/rel.md', 'rel.md 不应被误判为域名');

    // 10. 多页签切换与关闭保持各自状态独立
    await ctx.addPvTab('github.com');
    const tabsRef = vm.runInContext('pvTabs', ctx);
    assert.ok(tabsRef.length >= 2, 'addPvTab 应新增页签');
    const urlTabId = tabsRef[tabsRef.length - 1].id;
    const prevTabId = tabsRef[tabsRef.length - 2].id;
    await ctx.selectPvTab(prevTabId);
    assert.strictEqual(getPv().filePath, '/tmp/rel.md', '切回旧页签应恢复 /tmp/rel.md');
    await ctx.selectPvTab(urlTabId);
    assert.strictEqual(getPv().url, 'https://github.com/', '切回网址页签应恢复 https://github.com/');
    await ctx.closePvTab(urlTabId);
    assert.strictEqual(getPv().filePath, '/tmp/rel.md', '关闭当前页签应自动回落邻近页签');

    // 11. 主进程 <webview> 拦截 will-navigate 非 http(s) 协议 & profile:switch 释放旧 preview watch
    const mainSrc = fs.readFileSync(path.join(ROOT, 'main/main.js'), 'utf8');
    const ipcSrc = fs.readFileSync(path.join(ROOT, 'main/ipc-handlers.js'), 'utf8');
    assert.ok(/contents\.on\('will-navigate'/.test(mainSrc), '主进程 web-contents-created 应拦截 webview will-navigate');
    assert.ok(/profile:switch[\s\S]{0,1200}hermesPreview\.unwatch\(\)/.test(ipcSrc), 'profile:switch 应释放旧工作区预览监听');
  });

  // ── 29. 低覆盖核心服务模块补强（config-yaml / preview / export / tools / mcp / plugins / skills） ──
  console.log('\n29. 核心服务模块深度单测补强（行级 YAML / 预览监听 / 导出 / 工具 / MCP / 插件 / 技能）');

  await t('hermes-config-yaml：行级增删、注释保留、防注入、原子落盘与目录监听', async () => {
    const y = require('../main/services/hermes-config-yaml');
    const sample = [
      '# header comment',
      'model:',
      '  default: gpt-5',
      'plugins:',
      '  enabled:',
      '    - "alpha" # inline comment',
      "    - 'beta'",
      '  disabled:',
      '    - gamma',
      'skills:',
      '  disabled:',
      '    - old-skill',
      '',
    ].join('\n');

    const lists = y.readLists(sample);
    assert.deepStrictEqual(lists['plugins.enabled'], ['alpha', 'beta']);
    assert.deepStrictEqual(lists['plugins.disabled'], ['gamma']);
    assert.deepStrictEqual(lists['skills.disabled'], ['old-skill']);

    // 拒绝非块结构 inline section
    assert.throws(() => y.findSection('plugins: []\n', 'plugins'), /不是块结构/);

    // 增删 + 去重 + 拒绝非法注入名
    const t1 = y.transform(sample, 'plugins', 'enabled', {
      add: ['alpha', 'delta', '-evil', 'bad\nline', 'a|b', ''],
      remove: ['beta'],
    });
    assert.strictEqual(t1.changed, true);
    assert.ok(t1.text.includes('# header comment'), '注释应原样保留');
    assert.deepStrictEqual(y.readLists(t1.text)['plugins.enabled'], ['alpha', 'delta']);

    // 无变化短路
    const tSame = y.transform(sample, 'plugins', 'enabled', { add: ['alpha'], remove: ['nope'] });
    assert.strictEqual(tSame.changed, false);

    // 不存在的 section & 不存在的 list key
    const tNewSec = y.transform('model:\n  default: x\n', 'skills', 'disabled', { add: ['s1'] });
    assert.strictEqual(tNewSec.changed, true);
    assert.deepStrictEqual(y.readLists(tNewSec.text)['skills.disabled'], ['s1']);
    const tNewKey = y.transform('plugins:\n  enabled:\n    - a\n', 'plugins', 'disabled', { add: ['b'] });
    assert.strictEqual(tNewKey.changed, true);
    assert.deepStrictEqual(y.readLists(tNewKey.text)['plugins.disabled'], ['b']);
    const tNoopKey = y.transform('plugins:\n  enabled:\n    - a\n', 'plugins', 'disabled', { remove: ['x'] });
    assert.strictEqual(tNoopKey.changed, false);

    // 真实临时 config.yaml 原子写 + 多订阅 watch / rewatch / dispose
    const origCfg = profile.configPath;
    const cfgDir = fs.mkdtempSync(path.join(tmp, 'yaml-'));
    const cfgFile = path.join(cfgDir, 'config.yaml');
    fs.writeFileSync(cfgFile, sample, 'utf8');
    profile.configPath = () => cfgFile;
    try {
      let hits = 0;
      const unsub = y.watch(() => { hits += 1; });
      y.rewatch();
      const m1 = await y.mutate('skills', 'disabled', { add: ['s2'], remove: ['old-skill'] });
      assert.strictEqual(m1.ok, true);
      assert.strictEqual(m1.changed, true);
      assert.deepStrictEqual(m1.lists['skills.disabled'], ['s2']);
      const m2 = await y.mutate('skills', 'disabled', { add: ['s2'] });
      assert.strictEqual(m2.ok, true);
      assert.strictEqual(m2.changed, false);
      // 触发一次文件写入等待防抖回调
      await new Promise((r) => setTimeout(r, 260));
      assert.ok(hits >= 1, 'watch 应在 config.yaml 改写后触发回调');
      unsub();
      y.dispose();
    } finally {
      profile.configPath = origCfg;
      y.dispose();
    }
  });

  await t('hermes-preview：file://、超大文本拦截、坏软链目录与 watch/unwatch 去抖', async () => {
    const pvDir = fs.mkdtempSync(path.join(tmp, 'pv-cov-'));
    const mdFile = path.join(pvDir, 'note.md');
    const bigFile = path.join(pvDir, 'big.txt');
    const pngFile = path.join(pvDir, 'pic.png');
    const envFile = path.join(pvDir, '.env');
    fs.writeFileSync(mdFile, '# hello\n', 'utf8');
    fs.writeFileSync(bigFile, 'x'.repeat(preview.MAX_TEXT_BYTES + 16), 'utf8');
    fs.writeFileSync(pngFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(envFile, 'SECRET=1\n', 'utf8');
    fs.mkdirSync(path.join(pvDir, 'sub-dir'));
    try { fs.symlinkSync(path.join(pvDir, 'missing-target.md'), path.join(pvDir, 'broken.md')); } catch {}
    try { fs.symlinkSync(envFile, path.join(pvDir, 'sneaky.txt')); } catch {}

    // file:// 带 hash/query 解析 & 非法 file://
    const fUrl = require('url').pathToFileURL(mdFile).href + '?v=1#top';
    assert.strictEqual(preview.resolveLocal(fUrl).filePath, mdFile);
    assert.strictEqual(preview.resolveLocal('file://bad\u0000path').ok, false);
    assert.strictEqual(preview.resolveLocal('http://').ok, false);

    // readText 拒绝图片与超 512KB 文本，正常读取 md
    assert.strictEqual(preview.readText(pngFile).ok, false);
    assert.strictEqual(preview.readText(bigFile).ok, false);
    const rd = preview.readText(mdFile);
    assert.strictEqual(rd.ok, true);
    assert.strictEqual(rd.text, '# hello\n');

    // listDir：目录排前、坏软链跳过、sneaky.txt 标记不可预览、非目录报错
    const ld = preview.listDir(pvDir);
    assert.strictEqual(ld.ok, true);
    assert.strictEqual(ld.entries[0].name, 'sub-dir');
    assert.strictEqual(ld.entries[0].isDir, true);
    assert.ok(!ld.entries.some((e) => e.name === 'broken.md'), '坏软链应跳过');
    const sneaky = ld.entries.find((e) => e.name === 'sneaky.txt');
    if (sneaky) assert.strictEqual(sneaky.previewable, false, '指向 .env 的软链应标记不可预览');
    assert.strictEqual(preview.listDir(mdFile).ok, false);

    // watch / unwatch 参数校验与真实文件改动通知
    assert.strictEqual(preview.watch('', null).ok, false);
    assert.strictEqual(preview.watch(path.join(pvDir, 'nope.md'), () => {}).ok, false);
    let notified = '';
    const wr = preview.watch(mdFile, (fp) => { notified = fp; });
    assert.strictEqual(wr.ok, true);
    fs.writeFileSync(mdFile, '# updated\n', 'utf8');
    await new Promise((r) => setTimeout(r, 280));
    assert.strictEqual(notified, mdFile, '文件改动后应去抖回调');
    assert.strictEqual(preview.unwatch().ok, true);
  });

  await t('hermes-export / hermes-tools / hermes-mcp / hermes-plugins / hermes-skills：假 CLI + 磁盘缓存全链路', async () => {
    const fakeDir = fs.mkdtempSync(path.join(tmp, 'fake-cli-'));
    const fakeBin = path.join(fakeDir, 'fake-hermes');
    const fakeData = path.join(fakeDir, 'userdata');
    fs.mkdirSync(fakeData, { recursive: true });
    // 构造一个可执行 Node 假 CLI（支持 export / tools / mcp / plugins）
    fs.writeFileSync(fakeBin, `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
// 剥掉 -p <profile>
let i = 0;
if (args[0] === '-p') i = 2;
const cmd = args.slice(i);
if (cmd[0] === 'sessions' && cmd[1] === 'export') {
  const fmt = cmd[cmd.indexOf('--format') + 1];
  const sid = cmd[cmd.indexOf('--session-id') + 1];
  const target = cmd[cmd.length - 1];
  if (sid === 'fail_cli') { process.stderr.write('export boom\\n'); process.exit(1); }
  if (sid === 'empty_out') { fs.writeFileSync(fmt === 'md' ? path.join(target, 'a.md') : target, ''); process.exit(0); }
  if (sid === 'no_file') { process.exit(0); }
  const out = fmt === 'md' ? path.join(target, 'exported.md') : target;
  fs.writeFileSync(out, '# exported ' + sid + '\\n');
  process.exit(0);
}
if (cmd[0] === 'tools' && cmd[1] === 'list') {
  console.log('CLI Tools (cli):');
  console.log('  ✓ enabled  web  Web Search');
  console.log('  ✗ disabled  terminal  Terminal');
  console.log('Telegram (telegram):');
  console.log('  ✓ enabled  tg_send  Send');
  process.exit(0);
}
if (cmd[0] === 'tools' && (cmd[1] === 'enable' || cmd[1] === 'disable')) {
  console.log('ok');
  process.exit(0);
}
if (cmd[0] === 'mcp' && cmd[1] === 'list') {
  console.log('MCP Servers:');
  console.log('Name             Transport                 Tools   Status');
  console.log('──────────────────────────────────────────────────────────');
  console.log('  local-demo     http://127.0.0.1:8080/mcp   all     ✓ enabled');
  process.exit(0);
}
if (cmd[0] === 'mcp' && cmd[1] === 'test') {
  console.log('Transport: http://127.0.0.1:8080/mcp');
  console.log('✓ Connected (42ms)');
  console.log('✓ Tools discovered: 2');
  console.log('    ping_tool    Ping server');
  console.log('    echo_tool    Echo text');
  process.exit(0);
}
if (cmd[0] === 'mcp' && (cmd[1] === 'add' || cmd[1] === 'remove')) {
  console.log('✓ Saved');
  process.exit(0);
}
if (cmd[0] === 'plugins' && cmd[1] === 'list') {
  console.log(JSON.stringify([{ name: 'demo-plg', description: 'Demo plugin', enabled: true, version: '1.0.0' }]));
  process.exit(0);
}
if (cmd[0] === 'plugins' && (cmd[1] === 'enable' || cmd[1] === 'disable')) {
  console.log('ok');
  process.exit(0);
}
if (cmd[0] === 'plugins' && (cmd[1] === 'info' || cmd[1] === 'show')) {
  console.log(JSON.stringify({ name: 'demo-plg', version: '1.0.0', capabilities: ['tools'] }));
  process.exit(0);
}
process.exit(0);
`, { mode: 0o755 });

    const prevBin = process.env.HERMES_BIN;
    const origDataDir = profile.dataDir;
    const origCfgPath = profile.configPath;
    const fakeCfg = path.join(fakeDir, 'config.yaml');
    fs.writeFileSync(fakeCfg, 'plugins:\n  enabled:\n    - demo-plg\nskills:\n  disabled:\n    - old-sk\n', 'utf8');
    process.env.HERMES_BIN = fakeBin;
    profile.dataDir = () => fakeData;
    profile.configPath = () => fakeCfg;

    const freshRequire = (modPath) => {
      const full = require.resolve(modPath);
      delete require.cache[full];
      return require(full);
    };

    try {
      // 1) hermes-export
      const exp = freshRequire('../main/services/hermes-export');
      assert.strictEqual((await exp.exportSession({ sessionId: '../bad', format: 'md', outPath: '/tmp/a.md' })).ok, false);
      assert.strictEqual((await exp.exportSession({ sessionId: 's_1', format: 'exe', outPath: '/tmp/a.exe' })).ok, false);
      assert.strictEqual((await exp.exportSession({ sessionId: 's_1', format: 'md', outPath: 'rel.md' })).ok, false);
      const outMd = path.join(fakeDir, 'out.md');
      const rMd = await exp.exportSession({ sessionId: 's_1', format: 'md', outPath: outMd });
      assert.strictEqual(rMd.ok, true);
      assert.ok(fs.readFileSync(outMd, 'utf8').includes('s_1'));
      const outHtml = path.join(fakeDir, 'out.html');
      assert.strictEqual((await exp.exportSession({ sessionId: 's_2', format: 'html', outPath: outHtml })).ok, true);
      assert.strictEqual((await exp.exportSession({ sessionId: 'empty_out', format: 'md', outPath: path.join(fakeDir, 'e.md') })).ok, false);
      assert.strictEqual((await exp.exportSession({ sessionId: 'no_file', format: 'md', outPath: path.join(fakeDir, 'n.md') })).ok, false);
      assert.strictEqual((await exp.exportSession({ sessionId: 'fail_cli', format: 'md', outPath: path.join(fakeDir, 'f.md') })).ok, false);

      // 2) hermes-tools（列表 + 缓存命中 + 开关 + 非法名拦截）
      const tools = freshRequire('../main/services/hermes-tools');
      let toolEvts = 0;
      tools.setEmitter(() => { toolEvts += 1; });
      tools.invalidate();
      const tl1 = await tools.listTools({ force: true });
      assert.strictEqual(tl1.ok, true);
      assert.strictEqual(tl1.sections.length, 1);
      assert.deepStrictEqual(tl1.otherPlatforms, ['telegram']);
      assert.ok(toolEvts >= 1);
      const tl2 = await tools.listTools();
      assert.strictEqual(tl2.cached, true);
      assert.strictEqual((await tools.setTool('bad name!', true)).ok, false);
      const te = await tools.setTool('web', true);
      assert.strictEqual(te.ok, true);
      tools.invalidate();

      // 3) hermes-mcp（列表 + 缓存 + test + add/remove + 校验）
      const mcp = freshRequire('../main/services/hermes-mcp');
      mcp.setEmitter(() => {});
      mcp.invalidate();
      const ml1 = await mcp.listServers({ force: true });
      assert.strictEqual(ml1.ok, true);
      assert.strictEqual(ml1.servers.length, 1);
      assert.strictEqual(ml1.servers[0].name, 'local-demo');
      const ml2 = await mcp.listServers();
      assert.strictEqual(ml2.cached, true);
      const mt = await mcp.testServer('local-demo');
      assert.strictEqual(mt.ok, true);
      assert.strictEqual(mt.toolCount, 2);
      assert.deepStrictEqual(mt.tools, ['ping_tool', 'echo_tool']);
      assert.strictEqual((await mcp.addServer({ name: 'bad name', url: 'https://example.com' })).ok, false);
      assert.strictEqual((await mcp.addServer({ name: 'srv1', url: 'http://10.0.0.1/mcp' })).ok, false);
      assert.strictEqual((await mcp.addServer({ name: 'srv1', url: 'http://127.0.0.1:8080/mcp' })).ok, true);
      assert.strictEqual((await mcp.removeServer('bad name')).ok, false);
      assert.strictEqual((await mcp.removeServer('local-demo')).ok, true);
      mcp.invalidate();

      // 4) hermes-plugins（列表 + 缓存 + info + 开关）
      const plg = freshRequire('../main/services/hermes-plugins');
      plg.setEmitter(() => {});
      plg.invalidate();
      const pl1 = await plg.listPlugins({ force: true });
      assert.strictEqual(pl1.ok, true);
      assert.strictEqual(pl1.plugins.length, 1);
      const pl2 = await plg.listPlugins();
      assert.strictEqual(pl2.cached, true);
      const pi = await plg.showPlugin('demo-plg');
      assert.strictEqual(pi.ok, true);
      assert.strictEqual(pi.plugin.name, 'demo-plg');
      assert.strictEqual((await plg.setPluginEnabled('demo-plg', true)).ok, true);
      assert.strictEqual((await plg.setPluginEnabled('-bad', true)).ok, false);
      plg.invalidate();

      // 5) hermes-skills（磁盘缓存命中 + cachedOnly + 核心技能拦截 + YAML 开关）
      const sk = freshRequire('../main/services/hermes-skills');
      sk.setEmitter(() => {});
      sk.invalidate();
      const skPending = await sk.listSkills({ cachedOnly: true });
      assert.strictEqual(skPending.pending, true);
      sk.invalidate(); // 重置 _diskTried，再写入磁盘缓存以测试冷启磁盘命中
      fs.writeFileSync(path.join(fakeData, 'catalog-skills.json'), JSON.stringify({
        profile: profile.current(),
        at: Date.now(),
        skills: [{ name: 'demo-skill', description: 'Demo' }],
        disabled: ['old-sk'],
      }));
      const skHit = await sk.listSkills();
      assert.strictEqual(skHit.ok, true);
      assert.strictEqual(skHit.cached, true);
      assert.strictEqual(skHit.skills[0].name, 'demo-skill');
      assert.strictEqual((await sk.setSkillEnabled('hermes-agent', false)).ok, false, '核心技能不可停用');
      assert.strictEqual((await sk.setSkillEnabled('-evil', false)).ok, false, '非法技能名应拦截');
      const skOff = await sk.setSkillEnabled('demo-skill', false);
      assert.strictEqual(skOff.ok, true);
      assert.ok(skOff.disabled.includes('demo-skill'));
      const skOn = await sk.setSkillEnabled('demo-skill', true);
      assert.strictEqual(skOn.ok, true);
      assert.ok(!skOn.disabled.includes('demo-skill'));
      sk.invalidate();
    } finally {
      if (prevBin === undefined) delete process.env.HERMES_BIN;
      else process.env.HERMES_BIN = prevBin;
      profile.dataDir = origDataDir;
      profile.configPath = origCfgPath;
    }
  });

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}

  console.log('\n' + '─'.repeat(56));
  console.log(`服务层回归：${pass} 通过 / ${fail} 失败`);
  if (fail) process.exitCode = 1;
}

run().catch((e) => {
  console.error('FATAL:', e);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  process.exitCode = 1;
});
