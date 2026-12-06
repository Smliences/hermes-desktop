'use strict';
/**
 * gateway-client.js — `hermes serve` JSON-RPC/WebSocket 客户端（对齐官方桌面版）
 *
 * 协议（tui_gateway/ws.py）：WS /api/ws?token=... 上 newline-delimited JSON-RPC，
 * accept 后服务端先发 `gateway.ready` 事件通知；事件以 {"method":"event","params":
 * {type,payload,session_id,seq}} 推送；客户端需每 15s 发 gateway.ping 保活（服务端
 * 心跳宽限 45s）。服务端也可能发请求（approval.received 等），需回包。
 */
const WebSocket = require('ws');
const { execFile } = require('child_process');
const profile = require('./hermes-profile');
// CLI 路径统一走 hermes-bin（含 Homebrew/PATH 回退），此处曾硬编码三处候选，
// 导致与非默认安装路径的其它服务行为不一致。
const { resolveHermesBin } = require('./hermes-bin');

/** `hermes serve --status`（设置页显示用） */
function serveStatus() {
  return new Promise((resolve) => {
    execFile(resolveHermesBin(), profile.cliArgs(['serve', '--status']), { timeout: 8000, env: profile.env() }, (err, stdout) => {
      resolve({ ok: !err, output: (stdout || err?.message || '').toString() });
    });
  });
}

const HEARTBEAT_INTERVAL_MS = 15000;
const DEFAULT_RPC_TIMEOUT_MS = 60000;

class GatewayConnection {
  /**
   * @param {object} opts
   * @param {string} opts.host
   * @param {number} opts.port
   * @param {string} opts.token
   * @param {(status: {connected:boolean, error?:string}) => void} [opts.onStatus]
   */
  constructor(opts) {
    this.url = `ws://${opts.host || '127.0.0.1'}:${opts.port}/api/ws?token=${encodeURIComponent(opts.token || '')}`;
    this.ticketProvider = typeof opts.ticketProvider === 'function' ? opts.ticketProvider : null;
    this.onStatus = opts.onStatus || (() => {});
    this.ws = null;
    this._connecting = false;
    this.nextId = 1;
    this.pending = new Map(); // id -> {resolve, reject, timer}
    this.eventListeners = new Set(); // fn({type, payload, session_id, seq})
    this.requestHandler = null; // fn({method, params}) => result
    this.heartbeat = null;
    this.heartbeatIntervalMs = Number(opts.heartbeatIntervalMs) > 0 ? Number(opts.heartbeatIntervalMs) : HEARTBEAT_INTERVAL_MS;
    this.reconnectTimer = null;
    this.backoffMs = 1000;
    this.closed = false;
    this.connected = false;
    this._hadOpen = false;
    this._lastInboundAt = 0;
    this._lastHbTickAt = 0;
    this._lastSeenSeq = new Map(); // session_id -> seq
    this._replayEpoch = null;
    this._replayEpochBySession = new Map(); // session_id -> replay_epoch
    this._replayHold = null; // Map<session_id, { events: object[] }>
    this._replayGen = 0;
    this._replayTimeoutMs = Number(opts.replayTimeoutMs) > 0 ? Number(opts.replayTimeoutMs) : 15000;
  }

  connect() {
    if (this.closed || this._connecting) return;
    // 重连定时器与手工 connect 可能撞车；已有 socket 正在连接/已连接时不要再造一个
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    if (this.ticketProvider) {
      this._connecting = true;
      Promise.resolve()
        .then(() => this.ticketProvider())
        .then((auth) => {
          this._connecting = false;
          if (this.closed) return;
          if (!auth || !auth.url) {
            this._scheduleReconnect('invalid ticket');
            return;
          }
          this._openSocket(auth.url, auth.subprotocols);
        })
        .catch((err) => {
          this._connecting = false;
          if (this.closed) return;
          this._scheduleReconnect((err && err.message) || 'ticket error');
        });
      return;
    }
    this._openSocket(this.url);
  }

  _openSocket(url, subprotocols) {
    if (this.closed) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    let ws;
    try {
      ws = Array.isArray(subprotocols) && subprotocols.length
        ? new WebSocket(url, subprotocols, { handshakeTimeout: 10000 })
        : new WebSocket(url, { handshakeTimeout: 10000 });
    } catch (err) {
      this._scheduleReconnect(err.message);
      return;
    }
    this.ws = ws;
    // 旧 socket 的迟到回调（close 后仍可能触发）不能覆盖新 socket 的状态
    ws.on('open', () => {
      if (this.ws !== ws) return;
      const isReconnect = this._hadOpen;
      this._hadOpen = true;
      this._replayGen += 1;
      this._replayHold = null;
      this._isReconnectOpen = isReconnect;
      this._replayedGen = 0;
      this._lastInboundAt = Date.now();
      this.connected = true;
      this.backoffMs = 1000;
      this.onStatus({ connected: true });
      this._startHeartbeat();
    });
    ws.on('message', (data) => { if (this.ws === ws) this._onFrame(String(data)); });
    ws.on('error', () => { /* close 会跟随 */ });
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      const was = this.connected;
      this.connected = false;
      this._replayGen += 1;
      this._replayHold = null;
      this._stopHeartbeat();
      this._rejectAll(new Error('gateway 连接已断开'));
      if (was) this.onStatus({ connected: false });
      this._scheduleReconnect();
    });
  }

  _scheduleReconnect(reason) {
    if (this.closed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.backoffMs);
    this.backoffMs = Math.min(15000, this.backoffMs * 2);
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    this._hbFails = 0;
    this._lastHbTickAt = Date.now();
    this.heartbeat = setInterval(() => {
      const sock = this.ws;
      if (!sock || sock.readyState !== WebSocket.OPEN) return;
      const now = Date.now();
      // 系统休眠或定时器被冻结后首次唤醒：允许一次优雅探测，不把冻结期间直接判死
      const lateTick = this._lastHbTickAt > 0 && (now - this._lastHbTickAt) > (this.heartbeatIntervalMs * 2 + 5000);
      this._lastHbTickAt = now;
      if (!lateTick && this._lastInboundAt > 0 && (now - this._lastInboundAt) < this.heartbeatIntervalMs) {
        this._hbFails = 0;
        return;
      }
      this.rpc('gateway.ping', {}, 10000).then(() => {
        if (this.ws !== sock) return;
        this._hbFails = 0;
      }).catch(() => {
        if (this.ws !== sock) return;
        if (lateTick && this._hbFails === 0) {
          this._hbFails = 1;
          return;
        }
        this._hbFails += 1;
        if (this._hbFails >= 2 && this.ws === sock && !this.closed) {
          this._hbFails = 0;
          try { sock.terminate ? sock.terminate() : sock.close(); } catch { /* ignore */ }
        }
      });
    }, this.heartbeatIntervalMs);
    if (this.heartbeat.unref) this.heartbeat.unref();
  }

  _stopHeartbeat() {
    if (this.heartbeat) { clearInterval(this.heartbeat); this.heartbeat = null; }
  }

  _onFrame(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    this._lastInboundAt = Date.now();
    // 服务端 → 客户端请求（如 approval / clarify / sudo / secret）
    if (msg.method && msg.id != null && msg.method !== 'event') {
      let settled = false;
      const respond = (result = {}) => {
        if (settled) return;
        settled = true;
        this._sendRaw({ jsonrpc: '2.0', id: msg.id, result: result == null ? {} : result });
      };
      const fail = (code = -32603, message = 'Internal error') => {
        if (settled) return;
        settled = true;
        this._sendRaw({ jsonrpc: '2.0', id: msg.id, error: { code, message: String(message || 'error') } });
      };
      if (!this.requestHandler) {
        fail(-32601, 'Method not found');
        return;
      }
      try {
        const ret = this.requestHandler({
          id: msg.id,
          method: msg.method,
          params: msg.params || {},
          respond,
          fail,
        });
        if (ret === false) {
          fail(-32601, 'Method not found');
        } else if (ret && typeof ret.then === 'function') {
          ret.catch((err) => fail(-32603, (err && err.message) || 'Handler error'));
        } else if (ret && typeof ret === 'object') {
          respond(ret);
        }
      } catch (err) {
        fail(-32603, (err && err.message) || 'Handler error');
      }
      return;
    }
    // 事件通知
    if (msg.method === 'event' && msg.params) {
      const evt = msg.params;
      if (evt.type === 'gateway.ready') {
        const epoch = evt.payload && typeof evt.payload.epoch === 'string' ? evt.payload.epoch : null;
        if (epoch) this._adoptReplayEpoch(epoch);
        if (this._isReconnectOpen && this._replayedGen !== this._replayGen && this._lastSeenSeq.size > 0) {
          this._replayedGen = this._replayGen;
          this._replayAfterReconnect();
        }
        return;
      }
      const sid = evt.session_id;
      if (sid && this._replayHold && this._replayHold.has(sid)) {
        this._replayHold.get(sid).events.push(evt);
        return;
      }
      this._dispatchIfNewer(evt);
      return;
    }
    // RPC 响应
    if (msg.id != null && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      clearTimeout(p.timer);
      this.pending.delete(msg.id);
      if (msg.error) {
        // 保留 code / data：gateway 会把可判定的原因放在 data（如 reason=session_busy），
        // 只扔 message 会让调用方被迫用英文子串去猜。
        const err = new Error(msg.error.message || JSON.stringify(msg.error));
        if (msg.error.code != null) err.code = msg.error.code;
        if (msg.error.data != null) err.data = msg.error.data;
        p.reject(err);
      } else p.resolve(msg.result);
    }
  }

  _sendRaw(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(obj) + '\n');
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  /** JSON-RPC 请求。注意：服务端按行分帧，逐行发送。 */
  rpc(method, params = {}, timeoutMs = DEFAULT_RPC_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return reject(new Error('gateway 未连接'));
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`gateway rpc 超时: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      // socket 在检查与发送之间关闭时，不能把请求挂到超时（prompt.submit 是 10 分钟）
      if (!this._sendRaw({ jsonrpc: '2.0', id, method, params })) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error('gateway 未连接'));
      }
    });
  }

  onEvent(fn) { this.eventListeners.add(fn); return () => this.eventListeners.delete(fn); }
  onRequest(fn) { this.requestHandler = fn; }

  _rejectAll(err) {
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(err); }
    this.pending.clear();
  }

  clearSessionCursor(sessionId) {
    if (!sessionId) return;
    this._lastSeenSeq.delete(sessionId);
    this._replayEpochBySession.delete(sessionId);
  }

  _adoptReplayEpoch(epoch) {
    if (!epoch || this._replayEpoch === epoch) return;
    const changed = this._replayEpoch !== null;
    this._replayEpoch = epoch;
    if (changed) {
      this._lastSeenSeq.clear();
      this._replayEpochBySession.clear();
    }
  }

  _adoptSessionReplayEpoch(sid, rawEpoch) {
    if (!sid || typeof rawEpoch !== 'string' || !rawEpoch) return false;
    const prev = this._replayEpochBySession.get(sid);
    if (prev === rawEpoch) return false;
    this._replayEpochBySession.set(sid, rawEpoch);
    if (prev !== undefined) {
      this._lastSeenSeq.delete(sid);
      return true;
    }
    return false;
  }

  _dispatchEvent(evt) {
    for (const fn of this.eventListeners) {
      try { fn(evt); } catch { /* 单个监听器异常不中断分发 */ }
    }
  }

  _dispatchIfNewer(evt) {
    const sid = evt && evt.session_id;
    const seq = evt && evt.seq;
    if (sid) this._adoptSessionReplayEpoch(sid, evt.replay_epoch);
    if (sid && typeof seq === 'number' && Number.isFinite(seq)) {
      const prev = this._lastSeenSeq.get(sid) ?? 0;
      if (seq <= prev) return;
      this._lastSeenSeq.set(sid, seq);
    }
    this._dispatchEvent(evt);
  }

  _skipTruncatedWindow(sid, result) {
    const seqs = (Array.isArray(result && result.events) ? result.events : [])
      .map((e) => e && e.seq)
      .filter((s) => typeof s === 'number' && Number.isFinite(s));
    const head = Math.max(
      this._lastSeenSeq.get(sid) ?? 0,
      ...(typeof result?.latest_seq === 'number' && Number.isFinite(result.latest_seq) ? [result.latest_seq] : []),
      ...seqs
    );
    if (head > 0) this._lastSeenSeq.set(sid, head);
  }

  _applyReplayEpochs(sid, result) {
    if (result && result.snapshot_required === true) {
      this._lastSeenSeq.delete(sid);
      this._replayEpochBySession.delete(sid);
      this._dispatchEvent({
        type: 'session.replay_gap',
        session_id: sid,
        payload: { replay_epoch: result.replay_epoch, latest_seq: result.latest_seq },
      });
      return true;
    }
    const sessionEpoch = result && result.replay_epoch;
    const procEpoch = result && result.epoch;
    if (typeof sessionEpoch === 'string' && sessionEpoch) {
      if (this._adoptSessionReplayEpoch(sid, sessionEpoch)) return true;
    } else if (typeof procEpoch === 'string' && procEpoch && this._replayEpoch && procEpoch !== this._replayEpoch) {
      this._adoptReplayEpoch(procEpoch);
      return true;
    } else if (typeof procEpoch === 'string' && procEpoch && !this._replayEpoch) {
      this._replayEpoch = procEpoch;
    }
    return false;
  }

  _flushReplayHold(sid, gen) {
    if (this._replayGen !== gen || !this._replayHold) return;
    const entry = this._replayHold.get(sid);
    this._replayHold.delete(sid);
    if (this._replayHold.size === 0) this._replayHold = null;
    if (!entry) return;
    for (const evt of entry.events) {
      if (this._replayGen !== gen) return;
      this._dispatchIfNewer(evt);
    }
  }

  _replayAfterReconnect() {
    const entries = [...this._lastSeenSeq.entries()];
    if (!entries.length) return;
    const gen = this._replayGen;
    const hold = new Map();
    for (const [sid] of entries) hold.set(sid, { events: [] });
    this._replayHold = hold;
    for (const [sid, lastSeen] of entries) {
      void this._fetchSessionReplay(sid, lastSeen, gen);
    }
  }

  async _fetchSessionReplay(sid, lastSeen, gen) {
    if (this._replayGen !== gen) return;
    try {
      const sessionEpochBefore = this._replayEpochBySession.get(sid);
      const params = { session_id: sid, last_seen: lastSeen };
      const curProf = profile.current();
      if (curProf) params.profile = curProf;
      if (sessionEpochBefore) params.replay_epoch = sessionEpochBefore;
      const result = await this.rpc('session.events.since', params, this._replayTimeoutMs);
      if (this._replayGen !== gen) return;
      if (this._applyReplayEpochs(sid, result)) return;
      if (result && result.truncated === true) {
        this._skipTruncatedWindow(sid, result);
        return;
      }
      if (Array.isArray(result && result.events)) {
        for (const evt of result.events) {
          if (this._replayGen !== gen) return;
          if (evt && evt.type) this._dispatchIfNewer({ ...evt, replayed: true });
        }
      }
      if (Array.isArray(result && result.open_requests) && result.open_requests.length > 0) {
        this._dispatchEvent({
          type: 'session.open_requests',
          session_id: sid,
          payload: { open_requests: result.open_requests },
        });
      }
    } catch (err) {
      const msg = String((err && err.message) || '').toLowerCase();
      if (this._replayGen === gen && (err?.code === -32004 || msg.includes('not found') || msg.includes('unknown session'))) {
        this._lastSeenSeq.delete(sid);
        this._replayEpochBySession.delete(sid);
      }
    } finally {
      if (this._replayGen === gen) this._flushReplayHold(sid, gen);
    }
  }

  close() {
    this.closed = true;
    this._connecting = false;
    this._replayGen += 1;
    this._replayHold = null;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this._stopHeartbeat();
    this._rejectAll(new Error('gateway closed'));
    // 先解绑再 close：旧 socket 的 close 回调会检查 this.ws !== ws 而直接返回，
    // 不会在应用退出/切换 profile 后继续排重连定时器。
    const ws = this.ws;
    this.ws = null;
    this.connected = false;
    if (ws) { try { ws.close(); } catch {} }
  }
}

module.exports = { GatewayConnection, serveStatus };
