'use strict';
/**
 * hermes-backend.js — `hermes serve` 常驻后端托管
 *
 * 对齐官方桌面版（apps/desktop/electron/backend-command.ts / backend-ready.ts）：
 *   - 启动 `hermes serve --isolated --host 127.0.0.1 --port 0 --skip-build`
 *   - env 需带 HERMES_DESKTOP=1 + HERMES_DASHBOARD_SESSION_TOKEN
 *     （loopback 鉴权豁免的硬性条件，见 hermes_cli/web_server.py）
 *   - 从 stdout 解析 `HERMES_BACKEND_READY port=<N>` 哨兵获取端口
 *   - 进程意外退出时自动重启（指数退避，长时间稳定运行后重置计数）
 *
 * 为什么必须带 --isolated（v0.23.0 起）：
 *   CLI 改成「一台机器一个 machine-level gateway」，`hermes -p X serve` 默认会
 *   **附着到已存在的机器级服务并立刻退出**，只打印
 *   `Hermes backend already running on this host: PID …, port 9119`，
 *   既不打 READY 哨兵也不监听我们的端口 → 桌面端会误判启动失败并无限重试。
 *   而且附着时我们注入的 HERMES_DASHBOARD_SESSION_TOKEN 对那个服务无效（token 是
 *   逐进程的），REST/WS 会 401。--isolated 让本 profile 拿到自己的专用服务 +
 *   自己的 token，端口与代次仍归主进程管。
 */
const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const profile = require('./hermes-profile');
const { DEFAULT_HERMES, resolveHermesBin } = require('./hermes-bin');
const log = require('./logger');

const READY_RE = /HERMES_(?:BACKEND|DASHBOARD)_READY port=(\d+)/;

function parseLoopbackOrigin(origin) {
  if (typeof origin !== 'string' || !origin) return null;
  try {
    const u = new URL(origin);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost' && u.hostname !== '::1') return null;
    const port = Number(u.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
    return { apiOrigin: u.origin, port };
  } catch { return null; }
}

function realOrResolve(p) {
  try { return fs.realpathSync(p); } catch { return path.resolve(p); }
}

function resolveControlSocket(homeDir) {
  if (process.platform === 'win32' || !homeDir) return '';
  const direct = path.join(homeDir, 'gateway.sock');
  try {
    fs.lstatSync(direct);
    return direct;
  } catch {}
  const ptr = path.join(homeDir, 'gateway.sock.path');
  try {
    const target = fs.readFileSync(ptr, 'utf8').trim();
    if (target) {
      fs.lstatSync(target);
      return target;
    }
  } catch {}
  return '';
}

function controlRpc(socketPath, verb, params = {}, timeoutMs = 1000) {
  if (!socketPath) return Promise.reject(new Error('missing control socket'));
  return new Promise((resolve, reject) => {
    let done = false;
    let buf = '';
    const sock = net.createConnection(socketPath);
    const timer = setTimeout(() => finish(new Error(`control socket ${verb} timeout`)), timeoutMs);
    function finish(err, result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
      if (err) reject(err);
      else resolve(result);
    }
    sock.once('error', (err) => finish(err));
    sock.on('connect', () => {
      try {
        sock.write(JSON.stringify({ protocol: 1, id: 1, verb, params }) + '\n');
      } catch (err) {
        finish(err);
      }
    });
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const line = buf.slice(0, nl).trim();
      if (!line) return;
      try {
        const msg = JSON.parse(line);
        if (msg && msg.ok) finish(null, msg.result || {});
        else finish(new Error((msg && msg.error) || `${verb} rejected`));
      } catch (err) {
        finish(err);
      }
    });
    sock.once('end', () => finish(new Error(`control socket closed before ${verb} reply`)));
  });
}

function matchServedProfile(ident, targetHome, currentProfileName) {
  const wanted = realOrResolve(targetHome);
  const list = Array.isArray(ident && ident.served_profiles) ? ident.served_profiles : [];
  for (const entry of list) {
    if (!entry || !entry.profile_id) continue;
    const candHome = realOrResolve(entry.home || entry.profile_id);
    if (candHome === wanted) return String(entry.profile_id);
  }
  if (ident && ident.hermes_home && realOrResolve(ident.hermes_home) === wanted) {
    return String(ident.hermes_home);
  }
  if (list.length === 0 && currentProfileName === 'default') {
    return String((ident && ident.hermes_home) || targetHome);
  }
  return '';
}

class HermesBackend {
  /**
   * @param {object} [opts]
   * @param {string}  [opts.hermesBin]
   * @param {(status: object) => void} [opts.onStatus] 状态回调 {state, port, error}
   */
  constructor(opts = {}) {
    this.hermesBin = opts.hermesBin || '';
    this.onStatus = opts.onStatus || (() => {});
    this.child = null;
    this.port = 0;
    this.token = '';
    this.state = 'idle'; // idle | starting | ready | stopped
    this.buffer = '';      // stdout（READY 哨兵）
    this.errBuffer = '';   // stderr（诊断用，独立缓冲避免互相污染）
    this.restarts = 0;
    this.startedAt = 0;
    this.stopped = false;
    this.mode = 'isolated-serve'; // host-gateway | isolated-serve
    this._hostGateway = null; // { apiOrigin, port, instanceId, profileId, socketPath }
    this._ensureGateway = opts.ensureGateway || null;
    this._useEnsure = opts.useEnsure !== false;
    this.generation = 0;   // 每次 _spawn / ensure 成功递增；异步 exit 用它识别「这是不是当前进程」
    this._waiters = [];
    this._restartTimer = null;
    this._killTimer = null;
    this._restartPending = false; // 已排定自动重启：start() 必须等待，不能再 spawn 一个
  }

  _setStatus(state, extra = {}) {
    this.state = state;
    // generation 是「第几代后端」的权威标识，ChatChannel 靠它判断旧连接 / 旧会话是否失效
    this.onStatus({ state, port: this.port, generation: this.generation, mode: this.mode, ...extra });
  }

  /** 启动（幂等）：优先尝试 `hermes gateway ensure --json` 复用宿主机多 profile 网关，
   *  若旧版 CLI 不支持或未就绪则回落到 `hermes serve --isolated`。 */
  start() {
    if (this.state === 'ready') return Promise.resolve(this.port);
    // 正在启动，或已排定退避重启：都只等待现有进程，绝不叠加第二个 serve
    if (this.state === 'starting' || this._restartPending) return this.whenReady();
    if (this._useEnsure) return this._startLadder();
    return this._spawn();
  }

  hasControlSocket() {
    return Boolean(this._hostGateway && this._hostGateway.socketPath);
  }

  async _probeControlSocket(homeHint) {
    const roots = [homeHint, profile.root(), profile.home()].filter(Boolean);
    let socketPath = '';
    for (const dir of roots) {
      socketPath = resolveControlSocket(dir);
      if (socketPath) break;
    }
    if (!socketPath) return null;
    let ident;
    try {
      ident = await controlRpc(socketPath, 'identify', {}, 900);
    } catch {
      return null;
    }
    if (!ident || ident.state !== 'ready') return null;
    const origin = parseLoopbackOrigin(ident.api_origin);
    if (!origin) return null;
    const profileId = matchServedProfile(ident, profile.home(), profile.current());
    if (!profileId) return null;
    return {
      port: origin.port,
      token: '',
      endpoint: {
        apiOrigin: origin.apiOrigin,
        port: origin.port,
        instanceId: String(ident.instance_id || ''),
        profileId,
        socketPath,
        servedProfiles: Array.isArray(ident.served_profiles) ? ident.served_profiles : [],
      },
    };
  }

  async _mintTicket({ purpose, scope, profileId } = {}) {
    if (!this._hostGateway || !this._hostGateway.socketPath) {
      throw new Error('host-gateway control socket unavailable');
    }
    const callTicket = (hg, pid) => {
      const params = {
        profile_id: pid || hg.profileId,
        instance_id: hg.instanceId,
        purpose: purpose || 'interactive',
      };
      if (scope) params.scope = scope;
      return controlRpc(hg.socketPath, 'session-ticket', params, 1500);
    };

    let res;
    try {
      res = await callTicket(this._hostGateway, profileId);
    } catch (firstErr) {
      const refreshed = await this._probeControlSocket(path.dirname(this._hostGateway.socketPath));
      if (!refreshed || !refreshed.endpoint) throw firstErr;
      this._hostGateway = refreshed.endpoint;
      this.port = refreshed.port;
      const pid = profileId ? this._resolveTicketProfileId(null, profileId) : this._hostGateway.profileId;
      res = await callTicket(this._hostGateway, pid);
    }
    if (!res || typeof res.ticket !== 'string' || !res.ticket) {
      throw new Error('gateway session-ticket missing ticket');
    }
    return res.ticket;
  }

  _resolveTicketProfileId(reqPath, fallbackHome) {
    const hg = this._hostGateway;
    if (!hg) return '';
    let profileName = '';
    if (typeof reqPath === 'string' && reqPath) {
      try {
        const u = new URL(reqPath, 'http://127.0.0.1');
        const q = (u.searchParams.get('profile') || '').trim();
        if (q && q !== 'current') profileName = q;
      } catch {}
    }
    const targetHome = fallbackHome || profile.home(profileName || undefined);
    const wanted = realOrResolve(targetHome);
    const list = Array.isArray(hg.servedProfiles) ? hg.servedProfiles : [];
    for (const entry of list) {
      if (!entry || !entry.profile_id) continue;
      if (realOrResolve(entry.home || entry.profile_id) === wanted) return String(entry.profile_id);
    }
    return wanted || hg.profileId;
  }

  async mintWsTicket() {
    const ticket = await this._mintTicket({ purpose: 'interactive', scope: 'host' });
    return {
      url: `${this._hostGateway.apiOrigin.replace(/^http/, 'ws')}/api/ws`,
      subprotocols: ['hermes-gateway-v1', `hermes-gateway-ticket.${ticket}`],
    };
  }

  async mintHttpTicket(reqPath = '') {
    const profileId = this._resolveTicketProfileId(reqPath);
    return this._mintTicket({ purpose: 'native-http', profileId });
  }

  async _startLadder() {
    this.stopped = false;
    this._restartPending = false;
    this._hostGateway = null;
    this._setStatus('starting');
    // 快速路径：若宿主机 gateway 控制 socket 已就绪，直接 ~10ms 探测附着，避免 Python CLI ~4s 冷启动
    let info = null;
    if (typeof this._ensureGateway !== 'function') {
      info = await this._probeControlSocket();
    }
    if (!info) {
      info = await this._tryEnsureGateway();
    }
    if (this.stopped) return Promise.reject(new Error('backend stopped'));
    if (info) {
      this.generation += 1;
      this.mode = 'host-gateway';
      this.port = info.port;
      this.token = info.token || '';
      this._hostGateway = info.endpoint || null;
      if (this._hostGateway && this._hostGateway.socketPath && (!Array.isArray(this._hostGateway.servedProfiles) || !this._hostGateway.servedProfiles.length)) {
        try {
          const ident = await controlRpc(this._hostGateway.socketPath, 'identify', {}, 900);
          if (ident && Array.isArray(ident.served_profiles)) {
            this._hostGateway.servedProfiles = ident.served_profiles;
          }
        } catch { /* fallback to resolved home path */ }
      }
      this.restarts = 0;
      this._setStatus('ready', { mode: 'host-gateway' });
      log.info('backend', `attached host gateway on port ${this.port}${this._hostGateway ? ' (socket)' : ''}`);
      for (const w of this._waiters.splice(0)) w.resolve(this.port);
      return this.port;
    }
    this.mode = 'isolated-serve';
    this._hostGateway = null;
    return this._spawn();
  }

  _tryEnsureGateway() {
    const hasCustomEnsure = typeof this._ensureGateway === 'function';
    const parseEnsure = (raw) => {
      if (!raw || typeof raw !== 'object') return null;
      // 新版 Hermes CLI (`hermes gateway ensure --json`) 返回 { state: "ready", endpoint: { api_origin, instance_id, profile_id, control_home } }
      if (raw.endpoint && typeof raw.endpoint === 'object') {
        if (raw.state && raw.state !== 'ready') return null;
        const ep = raw.endpoint;
        const origin = parseLoopbackOrigin(ep.api_origin);
        if (!origin) return null;
        const socketPath = resolveControlSocket(ep.control_home || profile.root())
          || resolveControlSocket(profile.root())
          || resolveControlSocket(profile.home());
        if (!socketPath && !hasCustomEnsure) return null;
        return {
          port: origin.port,
          token: '',
          endpoint: {
            apiOrigin: origin.apiOrigin,
            port: origin.port,
            instanceId: String(ep.instance_id || ''),
            profileId: String(ep.profile_id || profile.home()),
            socketPath,
          },
        };
      }
      // 兼容旧版/测试注入 { port, token } 或 { url, token }
      let port = Number(raw.port);
      if ((!Number.isInteger(port) || port <= 0) && typeof raw.url === 'string') {
        try {
          const u = new URL(raw.url);
          if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') port = Number(u.port);
        } catch {}
      }
      const token = typeof raw.token === 'string' ? raw.token : '';
      if (!Number.isInteger(port) || port <= 0 || port > 65535 || token.length < 8 || /[\s\x00-\x1f]/.test(token)) {
        return null;
      }
      return { port, token };
    };
    if (hasCustomEnsure) {
      return Promise.resolve().then(() => this._ensureGateway()).then(parseEnsure).catch(() => null);
    }
    const bin = resolveHermesBin(this.hermesBin);
    const pName = profile.current();
    const ensureArgs = pName && pName !== 'default'
      ? ['-p', pName, 'gateway', 'ensure', '--json']
      : ['gateway', 'ensure', '--json'];
    return new Promise((resolve) => {
      try {
        execFile(bin, ensureArgs, {
          timeout: 8000,
          maxBuffer: 64 * 1024,
          env: profile.env({ HERMES_DESKTOP: '1', NO_COLOR: '1' }),
        }, (err, stdout) => {
          if (err || !stdout) return resolve(null);
          try {
            const parsed = JSON.parse(String(stdout).trim().split('\n').pop() || '{}');
            resolve(parseEnsure(parsed));
          } catch { resolve(null); }
        });
      } catch { resolve(null); }
    });
  }

  _spawn() {
    this.stopped = false;
    this._restartPending = false;
    this._setStatus('starting');
    this.token = crypto.randomBytes(24).toString('base64url');
    const bin = resolveHermesBin(this.hermesBin);
    const args = profile.cliArgs(['serve', '--isolated', '--host', '127.0.0.1', '--port', '0', '--skip-build']);
    let child;
    try {
      child = spawn(bin, args, {
        env: profile.env({
          HERMES_DESKTOP: '1',
          HERMES_DASHBOARD_SESSION_TOKEN: this.token,
          NO_COLOR: '1',
        }),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      this._setStatus('error', { error: `无法启动 hermes serve: ${err.message}` });
      return Promise.reject(err);
    }
    const gen = ++this.generation;
    this.child = child;
    this.buffer = '';
    this.errBuffer = '';
    this.startedAt = Date.now();

    // 哨兵可能打在 stdout 或 stderr，两条流各自缓冲、都做 READY 解析
    const onChunk = (chunk, isErr) => {
      if (isErr) {
        this.errBuffer += chunk;
        if (this.errBuffer.length > 20000) this.errBuffer = this.errBuffer.slice(-10000);
      } else {
        this.buffer += chunk;
        if (this.buffer.length > 20000) this.buffer = this.buffer.slice(-10000);
      }
      this._checkReady(gen);
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c) => onChunk(c, false));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c) => onChunk(c, true));

    child.on('error', (err) => {
      if (gen !== this.generation) return;
      log.error('backend', `spawn error: ${err.message}`);
      // ENOENT 之类的启动失败只发 error + close，不一定发 exit；
      // 不补一次排程就会永远停在 error 状态，直到用户再发一条消息才重试。
      if (this.state !== 'ready') this._scheduleRestart(gen, `进程错误(${err.message})`, err.message);
    });

    child.on('exit', (code, signal) => {
      // 关键：切换 profile 时 stop() 会先发 SIGTERM 再立刻 _spawn 新进程；
      // 旧进程的 exit 是异步到达的，若不加身份校验会把新 child 句柄清空、
      // 误判为「意外退出」并触发退避重启，最终拉起多个 serve。
      if (gen !== this.generation) return;
      if (this.child === child) this.child = null;
      if (this.stopped) { this._setStatus('idle'); return; }
      const tail = (this.errBuffer || this.buffer).split('\n').filter(Boolean).slice(-3).join(' ');
      this._scheduleRestart(gen, `退出(${signal || code})`, tail);
    });

    return this.whenReady();
  }

  /** 异常退出 / 启动失败后排定唯一一次退避重启。
   *  error 与 exit 可能同时到达，_restartPending 去重保证同一代只拉起一个 serve。 */
  _scheduleRestart(gen, how, tail) {
    if (this.stopped || this._restartPending || gen !== this.generation) return;
    // 先置位：_setStatus 会通知 ChatChannel 清理回合，清理过程中若有人重新 submit，
    // start() 必须等待这次排程，不能绕过退避直接 spawn 出第二个 serve。
    this._restartPending = true;
    // 运行 >60s 后重置重启计数，否则指数退避（上限 15s）
    if (Date.now() - this.startedAt > 60000) this.restarts = 0;
    const delay = Math.min(15000, 1000 * 2 ** this.restarts);
    this.restarts += 1;
    const safeTail = log.redact(String(tail || '')).slice(0, 300);
    log.warn('backend', `serve ${how}, restart in ${delay / 1000}s`, { tail: safeTail });
    this._setStatus('error', { error: `hermes serve ${how}，${delay / 1000}s 后重启 ${safeTail}` });
    this._rejectWaiters(new Error(`hermes serve ${how}`));
    clearTimeout(this._restartTimer);
    this._restartTimer = setTimeout(() => {
      this._restartPending = false;
      if (!this.stopped && gen === this.generation) this._spawn();
    }, delay);
  }

  _rejectWaiters(err) {
    for (const w of this._waiters.splice(0)) w.reject(err);
  }

  _checkReady(gen) {
    if (gen !== this.generation || this.state === 'ready') return;
    const m = (this.buffer + '\n' + this.errBuffer).match(READY_RE);
    if (!m) return;
    this.port = parseInt(m[1], 10);
    this.restarts = 0;
    this._setStatus('ready');
    log.info('backend', `ready on port ${this.port}`);
    for (const w of this._waiters.splice(0)) w.resolve(this.port);
  }

  whenReady(timeoutMs = 120000) {
    if (this.state === 'ready') return Promise.resolve(this.port);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this._waiters.indexOf(w);
        if (i >= 0) this._waiters.splice(i, 1);
        reject(new Error('hermes serve 启动超时'));
      }, timeoutMs);
      const w = {
        resolve: (port) => { clearTimeout(timer); resolve(port); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      };
      this._waiters.push(w);
    });
  }

  stop() {
    this.stopped = true;
    // 让旧进程的所有异步回调（exit/error/close）失效：切 profile 时新进程
    // 会立刻 _spawn，旧 exit 晚到也不能改动新 child 的状态。
    this.generation += 1;
    this._restartPending = false;
    clearTimeout(this._restartTimer);
    clearTimeout(this._killTimer);
    this._restartTimer = null;
    this._rejectWaiters(new Error('backend stopped'));
    if (this.child) {
      // 必须捕获旧进程：3s 后的 SIGKILL 只能打在它身上，不能误杀新后端。
      const old = this.child;
      try { old.kill('SIGTERM'); } catch {}
      this._killTimer = setTimeout(() => {
        // killed 只表示「发过信号」，不能判断进程是否真的退出；用 exitCode 判定
        try { if (old.exitCode === null && old.signalCode === null) old.kill('SIGKILL'); } catch {}
      }, 3000);
    }
    this.child = null;
    this.port = 0;
    this.token = '';
    this._hostGateway = null;
    this._setStatus('idle');
  }
}

module.exports = { HermesBackend, resolveHermesBin, DEFAULT_HERMES, READY_RE };
