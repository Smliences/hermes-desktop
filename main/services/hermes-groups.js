'use strict';
/**
 * hermes-groups.js — 官方 Hermes 群聊（Hosted Rooms）协议适配层
 *
 * 通过常驻 `hermes serve` / host-gateway 的 `/api/ws` JSON-RPC 驱动 `groups.*` 方法：
 *   - 方法名走闭合白名单（GROUPS_RPC），渲染层无法传入任意 RPC 方法名
 *   - 写操作全部附带幂等键（room_id / event_id / cancel_id），重发安全
 *   - 所有入参（roomId / members / text / routing / choice）在本层严格校验与收口
 *   - 支持注入 `rpc` 函数，纯 Node 单元测试无需 Electron 或真实网关
 */
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const profileSvc = require('./hermes-profile');
const { parseModelBlock } = require('./hermes-config');

const GROUPS_RPC = Object.freeze({
  capabilities: 'groups.capabilities',
  list: 'groups.list',
  create: 'groups.create',
  state: 'groups.state',
  log: 'groups.log',
  send: 'groups.send',
  rename: 'groups.rename',
  context: 'groups.context',
  disband: 'groups.disband',
  stop: 'groups.stop',
  continue: 'groups.continue',
  retry: 'groups.retry',
  approve: 'groups.approve',
});

const MODEL_HTTP_PATHS = Object.freeze({
  options: '/api/model/options',
  set: '/api/model/set',
});

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const HANDLE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const RESERVED_HANDLES = new Set(['all', 'everyone']);
const ROUTING_MODES = new Set(['everyone', 'lead', 'auto']);
const APPROVAL_CHOICES = new Set(['once', 'deny']);
const MIN_MEMBERS = 2;
const MAX_MEMBERS = 6;
const MAX_ROOM_NAME_CHARS = 200;
const MAX_PURPOSE_CHARS = 1000;
const MAX_NOTES_CHARS = 16000;
const MAX_TEXT_BYTES = 64 * 1024;
const MAX_LOG_LIMIT = 500;

function newId(prefix) {
  const id = typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().replace(/-/g, '')
    : crypto.randomBytes(16).toString('hex');
  return `${prefix}_${id}`;
}

function cleanId(raw, label = 'id') {
  const s = String(raw == null ? '' : raw).trim();
  if (!ID_RE.test(s) || s.includes('..')) {
    throw new Error(`${label} 格式无效`);
  }
  return s;
}

function cleanOptionalId(raw, prefix) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return newId(prefix);
  return cleanId(s, prefix);
}

function cleanRoomName(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) throw new Error('群聊名称不能为空');
  if (s.length > MAX_ROOM_NAME_CHARS) throw new Error(`群聊名称不能超过 ${MAX_ROOM_NAME_CHARS} 字`);
  return s;
}

function sanitizeHandle(raw, fallbackProfile) {
  let s = String(raw == null ? '' : raw).trim().replace(/^@+/, '');
  if (!s) s = String(fallbackProfile || '').trim();
  s = s.replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 64);
  if (!s || !HANDLE_RE.test(s)) throw new Error(`成员 handle「${raw || fallbackProfile}」格式无效`);
  if (RESERVED_HANDLES.has(s.toLowerCase())) {
    throw new Error(`成员 handle 不能使用保留词 @${s.toLowerCase()}`);
  }
  return s;
}

function cleanMembers(rawList) {
  if (!Array.isArray(rawList)) throw new Error('成员列表必须为数组');
  if (rawList.length < MIN_MEMBERS || rawList.length > MAX_MEMBERS) {
    throw new Error(`群聊成员需为 ${MIN_MEMBERS} 至 ${MAX_MEMBERS} 个 Profile`);
  }
  const seenProfiles = new Set();
  const seenHandles = new Set();
  const seenIds = new Set();
  const out = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    if (!item || typeof item !== 'object') throw new Error(`第 ${i + 1} 位成员格式无效`);
    const profile = cleanId(item.profile, `第 ${i + 1} 位成员 profile`);
    const pKey = profile.toLowerCase();
    if (seenProfiles.has(pKey)) throw new Error(`成员 Profile「${profile}」重复`);
    seenProfiles.add(pKey);

    const memberId = item.memberId || item.member_id
      ? cleanId(item.memberId || item.member_id, `第 ${i + 1} 位成员 member_id`)
      : profile;
    const idKey = memberId.toLowerCase();
    if (seenIds.has(idKey)) throw new Error(`成员标识「${memberId}」重复`);
    seenIds.add(idKey);

    const handle = sanitizeHandle(item.handle, profile);
    const hKey = handle.toLowerCase();
    if (seenHandles.has(hKey)) throw new Error(`成员 @${handle} 重复`);
    seenHandles.add(hKey);

    const displayName = String(item.displayName ?? item.display_name ?? '').trim().slice(0, 200);
    const normalized = {
      member_id: memberId,
      profile,
      handle,
      target: { kind: 'local', profile },
    };
    if (displayName) normalized.display_name = displayName;
    out.push(normalized);
  }
  return out;
}

function cleanText(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) throw new Error('消息内容不能为空');
  if (Buffer.byteLength(s, 'utf8') > MAX_TEXT_BYTES) {
    throw new Error('消息内容超出 64KB 上限');
  }
  return s;
}

function normalizeMember(raw) {
  const m = raw && typeof raw === 'object' ? raw : {};
  const profile = String(m.profile || m.member_id || '');
  const memberId = String(m.member_id || m.memberId || profile);
  const handle = String(m.handle || profile || memberId);
  const displayName = String(m.display_name || m.displayName || '').trim();
  const target = m.target && typeof m.target === 'object'
    ? { kind: String(m.target.kind || 'local'), profile: String(m.target.profile || profile) }
    : { kind: 'local', profile };
  return { memberId, profile, handle, displayName, target };
}

function normalizeRoom(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    roomId: String(r.room_id || r.roomId || ''),
    name: String(r.name || ''),
    members: Array.isArray(r.members) ? r.members.map(normalizeMember) : [],
    authorityGatewayId: String(r.authority_gateway_id || ''),
    authorityEpoch: Number(r.authority_epoch || 1),
    latestSeq: Number(r.latest_seq ?? (r.next_seq ? Number(r.next_seq) - 1 : 0)),
    revision: Number(r.revision || 1),
    createdAt: Number(r.created_at || 0),
    updatedAt: Number(r.updated_at || 0),
    disbandedAt: r.disbanded_at == null ? null : Number(r.disbanded_at),
  };
}

function normalizeContext(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const routing = ROUTING_MODES.has(c.routing) ? c.routing : 'everyone';
  return {
    purpose: String(c.purpose || ''),
    notes: String(c.notes || ''),
    routing,
    leadMemberId: String(c.lead_member_id || c.leadMemberId || ''),
  };
}

function normalizeEvent(raw) {
  const e = raw && typeof raw === 'object' ? raw : {};
  const actor = e.actor && typeof e.actor === 'object' ? {
    kind: String(e.actor.kind || ''),
    id: String(e.actor.id || ''),
    profile: String(e.actor.profile || ''),
    displayName: String(e.actor.display_name || e.actor.displayName || ''),
  } : { kind: '', id: '', profile: '', displayName: '' };
  return {
    roomId: String(e.room_id || e.roomId || ''),
    seq: Number(e.seq || 0),
    eventId: String(e.event_id || e.eventId || ''),
    kind: String(e.kind || ''),
    actor,
    authorityEpoch: Number(e.authority_epoch || 1),
    payload: e.payload && typeof e.payload === 'object' ? e.payload : {},
    createdAt: Number(e.created_at || 0),
  };
}

function normalizeDriverStatus(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const activity = Array.isArray(s.member_activity) ? s.member_activity.map((a) => ({
    memberId: String((a && (a.member_id || a.memberId)) || ''),
    profile: String((a && a.profile) || ''),
    handle: String((a && a.handle) || ''),
    status: String((a && a.status) || ''),
    tool: String((a && (a.tool || a.current_tool)) || ''),
    startedAt: Number((a && (a.started_at || a.startedAt)) || 0),
    updatedAt: Number((a && (a.updated_at || a.updatedAt)) || 0),
    taskId: String((a && (a.task_id || a.taskId)) || ''),
  })) : [];
  const pendingActions = Array.isArray(s.pending_actions) ? s.pending_actions.map((p) => ({
    kind: String((p && (p.kind || p.action)) || ''),
    roomId: String((p && (p.room_id || p.roomId)) || ''),
    memberId: String((p && (p.member_id || p.memberId)) || ''),
    taskId: String((p && (p.task_id || p.taskId)) || ''),
    requestId: String((p && (p.request_id || p.requestId)) || ''),
    executionGeneration: Number((p && (p.execution_generation || p.executionGeneration)) || 0),
    tool: String((p && (p.tool || p.tool_name)) || ''),
    command: String((p && (p.command || p.cmd || p.description || p.reason)) || ''),
    description: String((p && p.description) || ''),
    reason: String((p && p.reason) || ''),
  })) : [];
  return {
    running: s.running === true,
    working: s.working === true,
    blocked: s.blocked === true,
    counts: s.counts && typeof s.counts === 'object' ? s.counts : {},
    memberActivity: activity,
    pendingActions,
    lastError: s.last_error ? String(s.last_error) : '',
    maxRounds: Number(s.max_rounds || 3),
    maxContinues: Number(s.max_continues || 5),
    routingModes: Array.isArray(s.routing_modes) ? s.routing_modes.map(String) : ['everyone', 'lead', 'auto'],
  };
}

function translateGroupError(err) {
  const raw = String((err && err.message) || err || '群聊请求失败');
  if (/Method not found|unknown method|-32601/i.test(raw)) {
    return '当前 Hermes CLI 版本暂不支持群聊（groups.*），请升级 hermes-agent';
  }
  if (/room is disbanded|room_history_expired/i.test(raw)) return '该群聊已解散';
  if (/not found/i.test(raw) && /room/i.test(raw)) return '群聊不存在或已被解散';
  if (/not local to this gateway/i.test(raw)) return '所选 Profile 在当前网关不可用';
  if (/between 2 and 6/i.test(raw)) return '群聊需要选择 2 至 6 个本地 Profile';
  if (/lead must be a member/i.test(raw)) return '主控成员（Lead）必须是本群成员';
  if (/discussion is not paused/i.test(raw)) return '当前讨论并未处于暂停状态';
  if (/already used every Continue/i.test(raw)) return '本次讨论已达到最大继续次数上限';
  if (/approval is no longer pending/i.test(raw)) return '该审批请求已失效或已被处理';
  if (/still stopping/i.test(raw)) return '成员仍在停止中，请稍候再试';
  if (/managed by another gateway|authority_conflict/i.test(raw)) return '该群聊由其他网关实例托管，当前无法修改';
  if (/worker.*unavailable|driver.*unavailable/i.test(raw)) return '群聊后台驱动未就绪，请检查 hermes serve 状态';
  return raw;
}

function cleanModelValue(raw, label = 'model', maxLen = 200) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) throw new Error(`${label} 不能为空`);
  if (s.length > maxLen || /[\x00-\x1f\x7f]/.test(s)) {
    throw new Error(`${label} 格式无效`);
  }
  return s;
}

function cleanOptionalScalar(raw, maxLen = 120) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  if (s.length > maxLen || /[\x00-\x1f\x7f]/.test(s)) {
    throw new Error('字段格式无效');
  }
  return s;
}

function defaultReadProfileModel(profileName) {
  try {
    const pf = cleanId(profileName, 'profile');
    const cfgPath = path.join(profileSvc.home(pf), 'config.yaml');
    const text = fs.readFileSync(cfgPath, 'utf8');
    const parsed = parseModelBlock(text);
    return {
      profile: pf,
      model: String(parsed.defaultModel || ''),
      provider: String(parsed.provider || ''),
      baseUrl: String(parsed.baseUrl || ''),
    };
  } catch {
    return { profile: String(profileName || ''), model: '', provider: '', baseUrl: '' };
  }
}

function createLoopbackHttp(getBackendInfo) {
  return async function loopbackHttp(method, reqPath, body = null, timeoutMs = 15000) {
    const info = typeof getBackendInfo === 'function' ? getBackendInfo() : null;
    const port = Number(info && info.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error('后端服务未就绪，请稍后重试');
    }
    const useTicket = typeof (info && info.ticketProvider) === 'function'
      && !(typeof info.token === 'string' && info.token.length >= 8);
    const headers = { Accept: 'application/json' };
    if (useTicket) {
      const ticket = await info.ticketProvider(reqPath);
      if (typeof ticket !== 'string' || !ticket || /[\s\x00-\x1f]/.test(ticket)) {
        throw new Error('后端网关票据无效');
      }
      headers['X-Hermes-Gateway-Ticket'] = ticket;
    } else if (typeof (info && info.token) === 'string' && info.token.length >= 8) {
      headers['X-Hermes-Session-Token'] = info.token;
    } else {
      throw new Error('后端认证信息缺失');
    }
    const payload = body != null ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(payload.length);
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve(val);
      };
      const req = http.request({ host: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
        const chunks = [];
        let total = 0;
        res.on('data', (c) => {
          total += c.length;
          if (total > 2 * 1024 * 1024) {
            try { req.destroy(); } catch {}
            done(new Error('后端返回体过大'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = text ? JSON.parse(text) : {}; } catch { json = null; }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            done(null, json || {});
          } else {
            const detail = (json && (json.detail || json.error || json.message)) || text.slice(0, 200) || `HTTP ${res.statusCode}`;
            done(new Error(String(detail)));
          }
        });
      });
      const timer = setTimeout(() => {
        try { req.destroy(); } catch {}
        done(new Error('请求模型配置超时'));
      }, timeoutMs);
      req.on('error', (err) => done(err));
      if (payload) req.write(payload);
      req.end();
    });
  };
}

function normalizeModelOptionsPayload(profileName, raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const providers = (Array.isArray(r.providers) ? r.providers : [])
    .filter((p) => p && typeof p === 'object' && p.slug)
    .map((p) => ({
      slug: String(p.slug || ''),
      label: String(p.label || p.name || p.slug || ''),
      authenticated: p.authenticated !== false,
      baseUrl: String(p.base_url || p.baseUrl || ''),
      models: (Array.isArray(p.models) ? p.models : [])
        .map((m) => (typeof m === 'string' ? m : String((m && (m.id || m.model || m.name)) || '')))
        .filter(Boolean)
        .slice(0, 200),
    }));
  return {
    ok: true,
    profile: profileName,
    model: String(r.model || r.current_model || ''),
    provider: String(r.provider || r.current_provider || ''),
    baseUrl: String(r.base_url || r.current_base_url || ''),
    providers,
  };
}

function createGroupsService(opts = {}) {
  const rpc = opts.rpc;
  const logger = opts.logger || null;
  const readProfileModel = typeof opts.readProfileModel === 'function' ? opts.readProfileModel : defaultReadProfileModel;
  const httpRequest = typeof opts.httpRequest === 'function'
    ? opts.httpRequest
    : (typeof opts.getBackendInfo === 'function' ? createLoopbackHttp(opts.getBackendInfo) : null);
  if (typeof rpc !== 'function') {
    throw new Error('createGroupsService requires an rpc(method, params, timeoutMs) function');
  }

  async function invoke(key, params = {}, timeoutMs = 20000) {
    const method = GROUPS_RPC[key];
    if (!method) throw new Error(`未知群聊方法：${key}`);
    try {
      return await rpc(method, params, timeoutMs);
    } catch (err) {
      const msg = translateGroupError(err);
      if (logger && typeof logger.warn === 'function') {
        logger.warn('groups', `${method}: ${err && err.message ? err.message : msg}`);
      }
      const wrapped = new Error(msg);
      if (err && err.code != null) wrapped.code = err.code;
      if (err && err.data != null) wrapped.data = err.data;
      throw wrapped;
    }
  }

  return {
    async capabilities() {
      const res = await invoke('capabilities', {}, 15000);
      const r = res && typeof res === 'object' ? res : {};
      const profiles = Array.isArray(r.seatable_profiles)
        ? r.seatable_profiles.map((p) => String(p || '').trim()).filter(Boolean)
        : [];
      return {
        ok: true,
        protocolVersion: Number(r.protocol_version || 0),
        driver: r.driver === true,
        persistentProcess: r.persistent_process === true,
        authorityGatewayId: String(r.authority_gateway_id || ''),
        maxLogLimit: Number(r.max_log_limit || MAX_LOG_LIMIT),
        methods: Array.isArray(r.methods) ? r.methods.map(String) : [],
        features: Array.isArray(r.features) ? r.features.map(String) : [],
        seatableProfiles: profiles,
      };
    },

    async list(input = {}) {
      const o = input && typeof input === 'object' ? input : {};
      const limit = Math.max(1, Math.min(500, Number(o.limit) || 200));
      const offset = Math.max(0, Number(o.offset) || 0);
      const res = await invoke('list', {
        include_disbanded: o.includeDisbanded === true,
        limit,
        offset,
      }, 15000);
      const rooms = Array.isArray(res && res.rooms) ? res.rooms.map(normalizeRoom) : [];
      rooms.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
      return {
        ok: true,
        rooms,
        nextOffset: res && res.next_offset != null ? Number(res.next_offset) : null,
      };
    },

    async create(input = {}) {
      const o = input && typeof input === 'object' ? input : {};
      const roomId = cleanOptionalId(o.roomId || o.room_id, 'grp');
      const name = cleanRoomName(o.name);
      const members = cleanMembers(o.members);
      const res = await invoke('create', { room_id: roomId, name, members }, 20000);
      return { ok: true, room: normalizeRoom(res && res.room) };
    },

    async state(input = {}) {
      const o = typeof input === 'string' ? { roomId: input } : (input || {});
      const roomId = cleanId(o.roomId || o.room_id, 'roomId');
      const res = await invoke('state', {
        room_id: roomId,
        include_disbanded: o.includeDisbanded === true,
      }, 15000);
      return {
        ok: true,
        room: normalizeRoom(res && res.room),
        context: normalizeContext(res && res.context),
        driverStatus: normalizeDriverStatus(res && res.driver_status),
      };
    },

    async log(input = {}) {
      const o = input && typeof input === 'object' ? input : {};
      const roomId = cleanId(o.roomId || o.room_id, 'roomId');
      const sinceSeq = Math.max(0, Math.floor(Number(o.sinceSeq ?? o.since_seq ?? 0) || 0));
      const limit = Math.max(1, Math.min(MAX_LOG_LIMIT, Math.floor(Number(o.limit) || 200)));
      const res = await invoke('log', {
        room_id: roomId,
        since_seq: sinceSeq,
        limit,
        include_disbanded: o.includeDisbanded === true,
      }, 15000);
      const events = Array.isArray(res && res.events) ? res.events.map(normalizeEvent) : [];
      const lastSeq = events.length ? events[events.length - 1].seq : sinceSeq;
      const cursor = Number((res && res.cursor) ?? lastSeq);
      return {
        ok: true,
        roomId,
        events,
        cursor: Number.isFinite(cursor) ? cursor : lastSeq,
        hasMore: Boolean(res && res.has_more),
      };
    },

    async send(input = {}) {
      const o = input && typeof input === 'object' ? input : {};
      const roomId = cleanId(o.roomId || o.room_id, 'roomId');
      const eventId = cleanOptionalId(o.eventId || o.event_id, 'evt');
      const text = cleanText(o.text);
      const threadId = cleanOptionalId(o.threadId || o.thread_id || 'main', 'thr');
      const res = await invoke('send', {
        room_id: roomId,
        event_id: eventId,
        payload: { thread_id: threadId, text },
      }, 20000);
      return {
        ok: true,
        event: normalizeEvent(res && res.event),
        clientEventId: String((res && res.client_event_id) || eventId),
        accepted: res ? res.accepted !== false : true,
        driverStarted: Boolean(res && res.driver_started),
      };
    },

    async rename(input = {}) {
      const o = input && typeof input === 'object' ? input : {};
      const roomId = cleanId(o.roomId || o.room_id, 'roomId');
      const eventId = cleanOptionalId(o.eventId || o.event_id, 'ren');
      const name = cleanRoomName(o.name);
      const res = await invoke('rename', { room_id: roomId, event_id: eventId, name }, 15000);
      return { ok: true, room: normalizeRoom(res && res.room) };
    },

    async context(input = {}) {
      const o = input && typeof input === 'object' ? input : {};
      const roomId = cleanId(o.roomId || o.room_id, 'roomId');
      const eventId = cleanOptionalId(o.eventId || o.event_id, 'ctx');
      const purpose = String(o.purpose == null ? '' : o.purpose).slice(0, MAX_PURPOSE_CHARS);
      const notes = String(o.notes == null ? '' : o.notes).slice(0, MAX_NOTES_CHARS);
      const params = { room_id: roomId, event_id: eventId, purpose, notes };
      if (o.routing != null && o.routing !== '') {
        const routing = String(o.routing).trim();
        if (!ROUTING_MODES.has(routing)) throw new Error('路由模式无效（仅支持 everyone / lead / auto）');
        params.routing = routing;
        if (routing === 'lead') {
          params.lead_member_id = cleanId(o.leadMemberId || o.lead_member_id, 'leadMemberId');
        } else {
          params.lead_member_id = '';
        }
      }
      const res = await invoke('context', params, 15000);
      return {
        ok: true,
        context: normalizeContext(res && res.context),
        event: normalizeEvent(res && res.event),
      };
    },

    async disband(input = {}) {
      const o = typeof input === 'string' ? { roomId: input } : (input || {});
      const roomId = cleanId(o.roomId || o.room_id, 'roomId');
      const cancelId = cleanOptionalId(o.cancelId || o.cancel_id, 'disband');
      const res = await invoke('disband', { room_id: roomId, cancel_id: cancelId }, 20000);
      return { ok: true, tombstone: (res && res.tombstone) || { room_id: roomId } };
    },

    async stop(input = {}) {
      const o = typeof input === 'string' ? { roomId: input } : (input || {});
      const roomId = cleanId(o.roomId || o.room_id, 'roomId');
      const cancelId = cleanOptionalId(o.cancelId || o.cancel_id, 'stop');
      const res = await invoke('stop', { room_id: roomId, cancel_id: cancelId }, 15000);
      return { ok: true, cancelled: Number((res && res.cancelled) || 0) };
    },

    async continue(input = {}) {
      const o = input && typeof input === 'object' ? input : {};
      const roomId = cleanId(o.roomId || o.room_id, 'roomId');
      const discussionEventId = cleanId(o.discussionEventId || o.discussion_event_id, 'discussionEventId');
      const res = await invoke('continue', {
        room_id: roomId,
        discussion_event_id: discussionEventId,
      }, 15000);
      return {
        ok: true,
        continued: res ? res.continued !== false : true,
        event: normalizeEvent(res && res.event),
      };
    },

    async retry(input = {}) {
      const o = input && typeof input === 'object' ? input : {};
      const roomId = cleanId(o.roomId || o.room_id, 'roomId');
      const taskId = cleanId(o.taskId || o.task_id, 'taskId');
      const params = { room_id: roomId, task_id: taskId };
      if (o.memberId || o.member_id) params.member_id = cleanId(o.memberId || o.member_id, 'memberId');
      if (o.executionGeneration != null || o.execution_generation != null) {
        const gen = Number(o.executionGeneration ?? o.execution_generation);
        if (Number.isInteger(gen) && gen >= 1) params.execution_generation = gen;
      }
      const res = await invoke('retry', params, 15000);
      return { ok: true, retried: Boolean(res && res.retried), task: (res && res.task) || {} };
    },

    async approve(input = {}) {
      const o = input && typeof input === 'object' ? input : {};
      const roomId = cleanId(o.roomId || o.room_id, 'roomId');
      const memberId = cleanId(o.memberId || o.member_id, 'memberId');
      const taskId = cleanId(o.taskId || o.task_id, 'taskId');
      const requestId = cleanId(o.requestId || o.request_id, 'requestId');
      const executionGeneration = Number(o.executionGeneration ?? o.execution_generation ?? 0);
      if (!Number.isInteger(executionGeneration) || executionGeneration < 1) {
        throw new Error('executionGeneration 必须为正整数');
      }
      const choice = String(o.choice || '').trim();
      if (!APPROVAL_CHOICES.has(choice)) {
        throw new Error('审批选择无效（仅支持 once / deny）');
      }
      const res = await invoke('approve', {
        room_id: roomId,
        member_id: memberId,
        task_id: taskId,
        execution_generation: executionGeneration,
        choice,
        request_id: requestId,
      }, 15000);
      return { ok: true, approved: Boolean(res && res.approved), result: (res && res.result) || {} };
    },

    async profileModels(input = {}) {
      const o = typeof input === 'string' ? { profile: input } : (input || {});
      // 单 Profile 详细模式：查该 Profile 当前模型 + 全部已鉴权提供商与候选模型列表
      if (o.profile) {
        const pf = cleanId(o.profile, 'profile');
        const disk = readProfileModel(pf);
        if (!httpRequest) {
          return {
            ok: true,
            profile: pf,
            model: disk.model,
            provider: disk.provider,
            baseUrl: disk.baseUrl,
            providers: disk.provider ? [{ slug: disk.provider, label: disk.provider, authenticated: true, baseUrl: disk.baseUrl, models: disk.model ? [disk.model] : [] }] : [],
          };
        }
        const qs = new URLSearchParams({ profile: pf });
        if (o.refresh === true) qs.set('refresh', 'true');
        const reqPath = `${MODEL_HTTP_PATHS.options}?${qs.toString()}`;
        try {
          const raw = await httpRequest('GET', reqPath, null, 20000);
          const norm = normalizeModelOptionsPayload(pf, raw);
          if (!norm.model && disk.model) norm.model = disk.model;
          if (!norm.provider && disk.provider) norm.provider = disk.provider;
          if (!norm.baseUrl && disk.baseUrl) norm.baseUrl = disk.baseUrl;
          return norm;
        } catch (err) {
          if (logger && typeof logger.warn === 'function') {
            logger.warn('groups', `model.options(${pf}): ${(err && err.message) || err}`);
          }
          return {
            ok: true,
            profile: pf,
            model: disk.model,
            provider: disk.provider,
            baseUrl: disk.baseUrl,
            providers: disk.provider ? [{ slug: disk.provider, label: disk.provider, authenticated: true, baseUrl: disk.baseUrl, models: disk.model ? [disk.model] : [] }] : [],
            warning: String((err && err.message) || err),
          };
        }
      }
      // 批量摘要模式：零子进程直读每个 Profile 的 config.yaml（毫秒级）
      const list = Array.isArray(o.profiles) ? o.profiles.slice(0, 32) : [];
      const profiles = {};
      for (const rawPf of list) {
        try {
          const pf = cleanId(rawPf, 'profile');
          profiles[pf] = readProfileModel(pf);
        } catch { /* 跳过非法名 */ }
      }
      return { ok: true, profiles };
    },

    async setMemberModel(input = {}) {
      const o = input && typeof input === 'object' ? input : {};
      const pf = cleanId(o.profile, 'profile');
      const model = cleanModelValue(o.model, '模型名称', 200);
      const provider = cleanOptionalScalar(o.provider, 100);
      const baseUrl = cleanOptionalScalar(o.baseUrl ?? o.base_url, 400);
      if (!httpRequest) {
        throw new Error('模型配置通道未就绪，请稍后重试');
      }
      const qs = new URLSearchParams({ profile: pf });
      const reqPath = `${MODEL_HTTP_PATHS.set}?${qs.toString()}`;
      const body = {
        scope: 'main',
        profile: pf,
        provider,
        model,
        base_url: baseUrl,
        confirm_expensive_model: o.confirmExpensiveModel === true,
      };
      const res = await httpRequest('POST', reqPath, body, 25000);
      if (res && res.confirm_required) {
        return {
          ok: false,
          confirmRequired: true,
          confirmMessage: String(res.confirm_message || '该模型费用较高，请确认是否继续切换。'),
          profile: pf,
          provider: String(res.provider || provider),
          model: String(res.model || model),
        };
      }
      const fresh = readProfileModel(pf);
      return {
        ok: true,
        profile: pf,
        provider: String((res && res.provider) || fresh.provider || provider),
        model: String((res && res.model) || fresh.model || model),
        baseUrl: String((res && res.base_url) || fresh.baseUrl || baseUrl),
      };
    },
  };
}

module.exports = {
  GROUPS_RPC,
  MODEL_HTTP_PATHS,
  MIN_MEMBERS,
  MAX_MEMBERS,
  cleanId,
  cleanMembers,
  normalizeRoom,
  normalizeContext,
  normalizeEvent,
  normalizeDriverStatus,
  normalizeModelOptionsPayload,
  translateGroupError,
  createGroupsService,
};
