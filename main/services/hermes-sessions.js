'use strict';
/**
 * hermes-sessions.js — 会话管理服务
 *
 * 会话元数据与消息历史存于 ~/.hermes/state.db（SQLite）。
 * 为避免原生依赖（better-sqlite3 跨 Electron ABI 问题），通过系统自带
 * sqlite3 CLI（-readonly -json）只读访问。CLI 不支持绑定参数，故采用
 * 全内联 SQL：数值经 Number 白名单化，字符串经 lit() 单引号转义防注入。
 */
const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const profile = require('./hermes-profile');
const { resolveHermesBin, safeArg } = require('./hermes-bin');
const { runSpawn } = require('./hermes-exec');
const log = require('./logger');
const getDB = () => profile.dbPath();
const HERMES_BIN = process.env.HERMES_BIN || resolveHermesBin();

let _getGateway = null;
function setGatewayGetter(fn) { _getGateway = typeof fn === 'function' ? fn : null; }
function activeGateway() {
  try {
    const gw = _getGateway && _getGateway();
    return gw && gw.connected && typeof gw.rpc === 'function' ? gw : null;
  } catch { return null; }
}

/** 字符串字面量转义（SQL 单引号） */
function lit(v) {
  return `'${String(v).replace(/'/g, "''").replace(/\0/g, '')}'`;
}
/** 数值白名单化 */
function num(v, def, max = 1e9) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), max) : def;
}

function sqliteExec(sql, db) {
  // 只允许服务内部传入 profile.dbPath(name) 派生出来的路径（调用方需先校验
  // 名字合法性），外部 IPC 无法指定任意文件。
  const target = db || getDB();
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(target)) return resolve([]);
    execFile('sqlite3', ['-readonly', '-json', target, sql], { maxBuffer: 32 * 1024 * 1024, timeout: 8000 }, (err, stdout) => {
      if (err) return reject(new Error(`sqlite3 查询失败: ${String(err.message).split('\n')[0]}`));
      try { resolve(stdout.trim() ? JSON.parse(stdout) : []); }
      catch (e) { reject(new Error(`JSON 解析失败: ${e.message}`)); }
    });
  });
}

let _sessColsDb = '';
let _sessColsSet = null;
async function sessionColumns(db) {
  const target = db || getDB();
  if (_sessColsSet && _sessColsDb === target) return _sessColsSet;
  const info = await sqliteExec('PRAGMA table_info(sessions)', target);
  const s = new Set(info.map((r) => r.name));
  if (s.size) { _sessColsDb = target; _sessColsSet = s; }
  return s;
}

/** 列出最近会话。profileName 只接受合法且真实存在的名字，用于「球菜单」
 *  在不切换当前 profile 的前提下读其它实例的会话（纯只读、白名单路径）。
 *  host-gateway 的 session.list 仅返回当前内存里的 live 会话，因此必须以
 *  SQLite 持久化全量历史为底，只把 gateway 的实时会话合并进来，绝不覆盖丢弃历史。 */
async function listSessions({ limit = 50, search = '', profileName = '' } = {}) {
  const cap = num(limit, 50, 200);
  const gw = activeGateway();
  const isCurrentProf = !profileName || profileName === profile.current();

  const curProf = profile.current();
  const gwP = (gw && !search && isCurrentProf)
    ? gw.rpc('session.list', { limit: cap, ...(curProf ? { profile: curProf } : {}) }, 5000)
        .then((res) => {
          const raw = Array.isArray(res) ? res : (Array.isArray(res && res.sessions) ? res.sessions : null);
          if (!raw || !raw.length) return [];
          return raw.slice(0, cap).map((r) => ({
            id: r.id || r.session_id || '',
            title: r.title || r.display_name || '',
            title_source: r.title_source || '',
            model: r.model || '',
            message_count: Number(r.message_count) || 0,
            input_tokens: Number(r.input_tokens) || 0,
            output_tokens: Number(r.output_tokens) || 0,
            started_at: Number(r.started_at) || 0,
            ended_at: Number(r.ended_at) || 0,
            last_active: Number(r.last_active || r.last_activity_at || r.ended_at || r.started_at) || 0,
            end_reason: r.end_reason || '',
            source: r.source || '',
            pinned: r.pinned ? 1 : 0,
            archived: r.archived ? 1 : 0,
            hidden: r.hidden ? 1 : 0,
            running: !!r.running,
          })).filter((x) => x.id && !x.hidden && !x.archived && x.source !== 'bot_room');
        })
        .catch(() => [])
    : Promise.resolve([]);

  const dbP = (async () => {
    const db = profileName && profile.validName(profileName) && profile.exists(profileName)
      ? profile.dbPath(profileName) : getDB();
    const cols = await sessionColumns(db);
    if (!cols.size) return [];
    const lastExpr = cols.has('last_activity_at')
      ? 'COALESCE(NULLIF(s.last_activity_at,0), NULLIF(s.ended_at,0), s.started_at, 0)'
      : 'COALESCE(NULLIF(s.ended_at,0), s.started_at, 0)';
    const dispExpr = cols.has('display_name') ? "NULLIF(s.display_name,''), " : '';
    const titleSrcExpr = cols.has('title_source') ? "COALESCE(s.title_source,'')" : "''";
    const pinnedExpr = cols.has('pinned') ? 'COALESCE(s.pinned,0)' : '0';
    const archivedExpr = cols.has('archived') ? 'COALESCE(s.archived,0)' : '0';
    const hiddenExpr = cols.has('hidden') ? 'COALESCE(s.hidden,0)' : '0';
    // 只按标题/ID 过滤；正文命中走 FTS（searchMessages），避免 messages LIKE 全表扫（实测 849ms）
    // 同时过滤掉官方标记为 hidden / archived 以及群聊内部 bot_room 会话，不污染普通侧栏。
    const conds = [];
    if (cols.has('hidden')) conds.push('COALESCE(s.hidden,0) = 0');
    if (cols.has('archived')) conds.push('COALESCE(s.archived,0) = 0');
    if (cols.has('source')) conds.push("COALESCE(s.source,'') <> 'bot_room'");
    if (search) {
      conds.push(`(s.id LIKE ${lit('%' + search + '%')} OR COALESCE(s.title,'') LIKE ${lit('%' + search + '%')}${cols.has('display_name') ? ` OR COALESCE(s.display_name,'') LIKE ${lit('%' + search + '%')}` : ''})`);
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const rows = await sqliteExec(
      `SELECT s.id, COALESCE(NULLIF(s.title,''), ${dispExpr}
                (SELECT NULLIF(substr(trim(m.content),1,28),'') FROM messages m
                  WHERE m.session_id = s.id AND m.role = 'user' ORDER BY m.id LIMIT 1),
                s.id) AS title,
              ${titleSrcExpr} AS title_source,
              s.model, s.message_count,
              s.input_tokens, s.output_tokens, s.started_at, s.ended_at,
              ${lastExpr} AS last_active, s.end_reason, s.source,
              ${pinnedExpr} AS pinned, ${archivedExpr} AS archived, ${hiddenExpr} AS hidden
       FROM sessions s ${where}
       ORDER BY ${pinnedExpr} DESC, last_active DESC LIMIT ${cap}`,
      db
    );
    return rows.map((r) => ({ ...r, title: r.title || r.id }));
  })().catch(() => []);

  const [dbRows, gwRows] = await Promise.all([dbP, gwP]);
  if (!gwRows.length) return dbRows;

  const byId = new Map();
  for (const r of dbRows) byId.set(r.id, r);
  for (const g of gwRows) {
    const prev = byId.get(g.id);
    if (!prev) {
      byId.set(g.id, { ...g, title: g.title || g.id });
    } else {
      const mergedTitle = (g.title && g.title !== g.id) ? g.title : (prev.title || g.id);
      byId.set(g.id, {
        ...prev,
        title: mergedTitle,
        title_source: g.title_source || prev.title_source || '',
        model: g.model || prev.model || '',
        message_count: Math.max(Number(prev.message_count) || 0, Number(g.message_count) || 0),
        last_active: Math.max(Number(prev.last_active) || 0, Number(g.last_active) || 0),
        running: !!g.running,
      });
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (Number(b.last_active) - Number(a.last_active)))
    .slice(0, cap);
}

/** messages 表列集合：CLI 各版本会增减列，动态投影保证新旧库都能读。
 *  失败轮次（display_kind='failed_turn'）的真实错误藏在 display_metadata 里，
 *  早期投影把它丢掉了，界面只剩一句「Your request was not processed」。 */
let _msgColsDb = '';
let _msgColsSet = null;
async function messageColumns() {
  const db = getDB();
  if (_msgColsSet && _msgColsDb === db) return _msgColsSet;
  const info = await sqliteExec('PRAGMA table_info(messages)', db);
  const s = new Set(info.map((r) => r.name));
  if (s.size) { _msgColsDb = db; _msgColsSet = s; }
  return s;
}

/** 加载某会话的消息历史（渲染用轻量投影） */
async function loadHistory(sessionId, { limit = 200 } = {}) {
  const sid = String(sessionId || '');
  const cap = num(limit, 200, 1000);
  const gw = activeGateway();
  if (gw && /^[A-Za-z0-9_.:-]{1,128}$/.test(sid)) {
    try {
      const curProf = profile.current();
      const res = await gw.rpc('session.history', { session_id: sid, limit: cap, ...(curProf ? { profile: curProf } : {}) }, 6000);
      const msgs = Array.isArray(res) ? res : (Array.isArray(res && res.messages) ? res.messages : null);
      if (msgs && msgs.length > 0) {
        return msgs.map((r, i) => {
          let toolCalls = r.toolCalls || r.tool_calls;
          if (typeof toolCalls === 'string') { try { toolCalls = JSON.parse(toolCalls); } catch {} }
          return {
            id: r.id != null ? r.id : i + 1,
            role: r.role === 'tool' ? 'tool' : r.role,
            content: r.content || '',
            toolName: r.toolName || r.tool_name || '',
            toolCalls,
            toolCallId: r.toolCallId || r.tool_call_id || '',
            reasoningContent: r.reasoningContent || r.reasoning_content || '',
            timestamp: r.timestamp,
            tokens: r.tokens || r.token_count || 0,
            displayKind: r.displayKind || r.display_kind || '',
            displayMetadata: String(r.displayMetadata || r.display_metadata || '').slice(0, 4000),
            finishReason: r.finishReason || r.finish_reason || '',
          };
        });
      }
    } catch { /* 回落到本地 sqlite3 */ }
  }
  const cols = await messageColumns();
  if (!cols.has('id') || !cols.has('session_id')) return [];
  const pick = (name) => cols.has(name) ? name : `NULL AS ${name}`;
  const names = ['id', 'role', 'content', 'tool_name', 'tool_calls', 'tool_call_id',
    'timestamp', 'token_count', 'reasoning_content', 'display_kind', 'display_metadata', 'finish_reason'];
  const rows = await sqliteExec(
    `SELECT ${names.map(pick).join(', ')}
     FROM (SELECT * FROM messages WHERE session_id = ${lit(sessionId)} ORDER BY id DESC LIMIT ${num(limit, 200, 1000)}) sub
     ORDER BY id ASC`
  );
  return rows.map((r) => {
    let toolCalls;
    if (r.tool_calls) { try { toolCalls = JSON.parse(r.tool_calls); } catch { /* ignore */ } }
    return {
      id: r.id,
      role: r.role === 'tool' ? 'tool' : r.role,
      content: r.content || '',
      toolName: r.tool_name || '',
      toolCalls,
      toolCallId: r.tool_call_id || '',
      reasoningContent: r.reasoning_content || '',
      timestamp: r.timestamp,
      tokens: r.token_count || 0,
      displayKind: r.display_kind || '',
      displayMetadata: String(r.display_metadata || '').slice(0, 4000),
      finishReason: r.finish_reason || '',
    };
  });
}

/** 单会话统计（状态栏上下文估算用）。
 *  input_tokens / output_tokens 是 sessions 表由 CLI 维护的累计列；
 *  messages 表只有 token_count。早期实现误把累计列写在 messages 上，SQL 必然报错。 */
async function sessionStats(sessionId) {
  const zero = { input_tokens: 0, output_tokens: 0, message_count: 0, last_ts: 0 };
  const id = String(sessionId || '');
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) return zero;
  const cols = await sessionColumns();
  const lastExpr = cols.has('last_activity_at')
    ? 'COALESCE(NULLIF(s.last_activity_at,0), NULLIF(s.ended_at,0), s.started_at, 0)'
    : 'COALESCE(NULLIF(s.ended_at,0), s.started_at, 0)';
  const rows = await sqliteExec(
    `SELECT COALESCE(s.input_tokens,0) AS input_tokens,
            COALESCE(s.output_tokens,0) AS output_tokens,
            COALESCE(s.message_count,0) AS message_count,
            ${lastExpr} AS last_ts
     FROM sessions s WHERE s.id = ${lit(id)} LIMIT 1`
  );
  return rows[0] || zero;
}

async function dbAvailable() { return fs.existsSync(getDB()); }

/** 可写 SQL（仅用于单表安全的 rename / pin，删除交由 CLI 保证关联表与 FTS 一致）。 */
function sqliteWrite(sql) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(getDB())) return reject(new Error('会话数据库不存在'));
    execFile('sqlite3', [getDB(), sql], { maxBuffer: 4 * 1024 * 1024, timeout: 15000 }, (err, _stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message).split('\n')[0]));
      resolve(true);
    });
  });
}

/** 全文搜索消息内容：FTS5 优先（英文/短语），中文或无结果时回退 LIKE。 */
async function searchMessages(query, { limit = 40 } = {}) {
  const q = String(query || '').trim();
  if (!q) return [];
  const cap = num(limit, 40, 100);
  let rows = [];
  const ftsQ = '"' + q.replace(/"/g, '""') + '"';
  try {
    rows = await sqliteExec(
      `SELECT m.session_id AS id, COUNT(*) AS hits,
              snippet(messages_fts, 0, ${lit('[[')}, ${lit(']]')}, '…', 14) AS snip,
              s.title AS title, s.started_at AS started_at, s.ended_at AS ended_at
       FROM messages_fts f JOIN messages m ON m.id = f.rowid
       LEFT JOIN sessions s ON s.id = m.session_id
       WHERE messages_fts MATCH ${lit(ftsQ)}
       GROUP BY m.session_id ORDER BY hits DESC LIMIT ${cap}`
    );
  } catch { /* FTS 语法不兼容（中文/特殊字符）时走兜底 */ }
  if (!rows.length) {
    rows = await sqliteExec(
      `SELECT sub.session_id AS id, 1 AS hits,
              substr(sub.content, MAX(1, instr(sub.content, ${lit(q)}) - 30), 110) AS snip,
              s.title AS title, s.started_at AS started_at, s.ended_at AS ended_at
       FROM (SELECT session_id, content FROM messages WHERE content LIKE ${lit('%' + q + '%')} LIMIT ${cap * 8}) sub
       LEFT JOIN sessions s ON s.id = sub.session_id
       GROUP BY sub.session_id LIMIT ${cap}`
    );
  }
  return rows.map((r) => ({
    id: r.id,
    hits: Number(r.hits) || 1,
    snippet: String(r.snip || '').replace(/[\r\n]+/g, ' ').slice(0, 120),
    title: r.title || '',
    started_at: Number(r.started_at) || 0,
    ended_at: Number(r.ended_at) || 0,
  }));
}

/** 会话库空间统计（只读）：单次 SQLite 查询合批读取，库大小（含 -wal/-shm）、页数与计数。 */
async function storageStats() {
  const db = getDB();
  const sizeOf = (p) => { try { return fs.statSync(p).size; } catch { return 0; } };
  const mainBytes = sizeOf(db);
  const walBytes = sizeOf(db + '-wal') + sizeOf(db + '-shm');
  const dbBytes = mainBytes + walBytes;
  let row = {};
  try {
    row = (await sqliteExec(
      `SELECT
        (SELECT page_count FROM pragma_page_count()) AS page_count,
        (SELECT page_size FROM pragma_page_size()) AS page_size,
        (SELECT freelist_count FROM pragma_freelist_count()) AS freelist_count,
        (SELECT COUNT(*) FROM sessions) AS sessions,
        (SELECT COUNT(*) FROM messages) AS messages,
        (SELECT COUNT(*) FROM sessions WHERE COALESCE(archived,0)=1 OR COALESCE(hidden,0)=1) AS archived,
        (SELECT COUNT(*) FROM sessions WHERE COALESCE(pinned,0)=1) AS pinned,
        (SELECT MIN(started_at) FROM sessions) AS oldest,
        (SELECT MAX(started_at) FROM sessions) AS newest`
    ))[0] || {};
  } catch {
    try {
      row = (await sqliteExec(
        `SELECT
          (SELECT page_count FROM pragma_page_count()) AS page_count,
          (SELECT page_size FROM pragma_page_size()) AS page_size,
          (SELECT freelist_count FROM pragma_freelist_count()) AS freelist_count,
          (SELECT COUNT(*) FROM sessions) AS sessions,
          (SELECT COUNT(*) FROM messages) AS messages,
          (SELECT MIN(started_at) FROM sessions) AS oldest,
          (SELECT MAX(started_at) FROM sessions) AS newest`
      ))[0] || {};
    } catch { row = {}; }
  }
  const pageCount = Number(row.page_count) || 0;
  const pageSize = Number(row.page_size) || 4096;
  const freePages = Number(row.freelist_count) || 0;
  return {
    ok: true, dbPath: db, dbBytes, walBytes, pageCount, pageSize,
    freeBytes: freePages * pageSize, freePages,
    sessions: Number(row.sessions) || 0, messages: Number(row.messages) || 0,
    archived: Number(row.archived) || 0, pinned: Number(row.pinned) || 0,
    oldest: Number(row.oldest) || 0, newest: Number(row.newest) || 0,
  };
}

/** 会话是否仍存在（删除后校验用；CLI 对不存在的 ID 也返回 exit 0） */
async function sessionExists(id) {
  try {
    const rows = await sqliteExec(`SELECT COUNT(*) AS n FROM sessions WHERE id = ${lit(id)}`);
    return Number((rows[0] || {}).n) > 0;
  } catch { return null; }
}

/**
 * 删除会话：走官方 CLI，保证关联表 / FTS 索引 / 归档状态一并处理。
 * 注意：`hermes sessions delete` 对不存在的 ID 打印 "No session" 但 **exit 0**，
 * 因此不能只看退出码，必须在删后回查数据库确认真的没了。
 */
async function deleteSession(sessionId) {
  const id = String(sessionId || '');
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) return { ok: false, error: '会话 ID 不合法' };
  if ((await sessionExists(id)) === false) return { ok: false, error: '会话不存在（可能已被删除）' };
  const raw = await runSpawn(HERMES_BIN, profile.cliArgs(['sessions', 'delete', '--yes', id]), {
    timeout: 30000,
    env: profile.env({ NO_COLOR: '1' }),
  });
  const r = { code: raw.code, out: raw.stdout.trim(), err: raw.stderr.trim() };
  const gone = (await sessionExists(id)) === false;
  if (gone) return { ok: true, output: r.out.slice(0, 200) };
  const msg = (r.err || r.out || `exit ${r.code}`).split('\n')[0];
  return { ok: false, error: msg || '删除未生效', output: r.out.slice(0, 200) };
}

async function renameSession(sessionId, title) {
  const id = String(sessionId || '');
  const t = String(title || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id) || !t) return { ok: false, error: '参数无效' };
  try {
    // 标题写在 title + title_source（CLI 的 set_session_title 语义），display_name 是空的旧字段
    const cols = await sessionColumns();
    const extraWhere = `${cols.has('hidden') ? ' AND COALESCE(hidden,0) = 0' : ''}${cols.has('archived') ? ' AND COALESCE(archived,0) = 0' : ''}`;
    const dup = await sqliteExec(
      `SELECT id FROM sessions WHERE title = ${lit(t)} AND id <> ${lit(id)}${extraWhere} LIMIT 1`
    );
    if (dup.length) return { ok: false, error: '已有同名会话，请换一个标题' };
    await sqliteWrite(`UPDATE sessions SET title = ${lit(t)}, title_source = 'user' WHERE id = ${lit(id)}`);
    const chk = await sqliteExec(`SELECT title FROM sessions WHERE id = ${lit(id)}`);
    return (chk[0] && chk[0].title === t) ? { ok: true } : { ok: false, error: '重命名未生效' };
  } catch (e) { return { ok: false, error: e.message }; }
}

/**
 * 置顶/取消置顶：同一压缩谱系（compression-ended 父链 + 续接子会话）一起改，
 * 否则刷新时谱系根部会把状态改回去。与 CLI 的 set_session_pinned 同语义。
 */
async function setPinned(sessionId, pinned) {
  const id = String(sessionId || '');
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) return { ok: false, error: '参数无效' };
  const v = pinned ? 1 : 0;
  try {
    await sqliteWrite(`WITH RECURSIVE
      ancestors(id) AS (
        SELECT ${lit(id)} UNION
        SELECT p.id FROM ancestors a
          JOIN sessions c ON c.id = a.id
          JOIN sessions p ON p.id = c.parent_session_id
        WHERE p.end_reason = 'compression'
      ),
      descendants(id) AS (
        SELECT ${lit(id)} UNION
        SELECT c.id FROM descendants d
          JOIN sessions p ON p.id = d.id
          JOIN sessions c ON c.parent_session_id = p.id
        WHERE p.end_reason = 'compression'
      )
      UPDATE sessions SET pinned = ${v}
      WHERE id IN (SELECT id FROM ancestors UNION SELECT id FROM descendants)`);
    const chk = await sqliteExec(`SELECT COALESCE(pinned,0) AS p FROM sessions WHERE id = ${lit(id)}`);
    return (chk[0] && Number(chk[0].p) === v) ? { ok: true } : { ok: false, error: '置顶未生效' };
  } catch (e) { return { ok: false, error: e.message }; }
}

/** 会话累计用量（打开历史会话时给状态条初值；活会话的实时值由 gateway session.usage 推送） */
async function sessionUsage(sessionId) {
  const id = String(sessionId || '');
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) return { ok: false, error: '参数无效' };
  const gw = activeGateway();
  if (gw) {
    try {
      const curProf = profile.current();
      const res = await gw.rpc('session.usage', { session_id: id, ...(curProf ? { profile: curProf } : {}) }, 4000);
      const u = res && (res.usage || res);
      if (u && typeof u === 'object' && (u.input != null || u.input_tokens != null || u.total != null)) {
        const inp = Number(u.input ?? u.input_tokens) || 0;
        const out = Number(u.output ?? u.output_tokens) || 0;
        return {
          ok: true,
          usage: {
            model: u.model || '',
            messages: Number(u.messages ?? u.message_count) || 0,
            input: inp,
            output: out,
            cacheRead: Number(u.cacheRead ?? u.cache_read_tokens) || 0,
            cacheWrite: Number(u.cacheWrite ?? u.cache_write_tokens) || 0,
            reasoning: Number(u.reasoning ?? u.reasoning_tokens) || 0,
            calls: Number(u.calls ?? u.api_call_count) || 0,
            cost: Number(u.cost ?? u.estimated_cost_usd) || 0,
            total: Number(u.total) || (inp + out),
          },
        };
      }
    } catch { /* 回落本地 sqlite3 */ }
  }
  try {
    const rows = await sqliteExec(
      `SELECT COALESCE(model,'') AS model, COALESCE(message_count,0) AS messages,
              COALESCE(input_tokens,0) AS input, COALESCE(output_tokens,0) AS output,
              COALESCE(cache_read_tokens,0) AS cacheRead, COALESCE(cache_write_tokens,0) AS cacheWrite,
              COALESCE(reasoning_tokens,0) AS reasoning, COALESCE(api_call_count,0) AS calls,
              COALESCE(estimated_cost_usd,0) AS cost
       FROM sessions WHERE id = ${lit(id)}`
    );
    if (!rows.length) return { ok: false, error: '会话不存在' };
    const u = rows[0];
    return { ok: true, usage: { ...u, total: Number(u.input) + Number(u.output) } };
  } catch (e) { return { ok: false, error: e.message }; }
}

module.exports = {
  listSessions, loadHistory, sessionStats, dbAvailable, getDB, setGatewayGetter,
  searchMessages, storageStats, deleteSession, renameSession, setPinned, sessionUsage,
};
