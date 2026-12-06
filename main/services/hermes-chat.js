'use strict';
/**
 * hermes-chat.js — 与 hermes agent 的核心通信通道
 *
 * 主路径（对齐官方桌面版）：常驻 `hermes serve` 后端 + WebSocket JSON-RPC。
 *   - 应用启动即拉起 backend（main.js 调 chat.startBackend()），对话零冷启动
 *   - 每个页签一个 gateway 会话（session.create / session.resume）
 *   - prompt.submit 提交回合，事件流翻译为原 stream-json 协议类型
 *     （text / tool_use / tool_result / result），渲染层零改动
 *
 * 兼容层（stream-json 事件类型，渲染协议保持不变）：
 *   {"type":"system","subtype":"init","model":...,"session_id":...}
 *   {"type":"text","text":"<delta>"}
 *   {"type":"tool_use","name":...,"tool_call_id":...,"input":{...}}
 *   {"type":"tool_result","name":...,"output":...,"duration_ms":...,"is_error":...}
 *   {"type":"result","session_id":...,"exit_code":...,"text":...}
 */
const os = require('os');
const path = require('path');
const { HermesBackend, resolveHermesBin, DEFAULT_HERMES } = require('./hermes-backend');
const { GatewayConnection } = require('./gateway-client');
const profile = require('./hermes-profile');
const hermesCommands = require('./hermes-commands');
const log = require('./logger');

/** 树投影里的项目 id（slug / p_xxx / 绝对路径）只允许这些字符，且不许 .. 跳出。 */
const PROJECT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;

/** 会话 id 与会话库同款白名单（见 hermes-sessions.js 的 delete/rename）。 */
const SESSION_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

/** 项目 RPC 方法名白名单：渲染层的 op/key 只能映射到这几个常量，永远传不进任意方法名。 */
const PROJECT_RPC = Object.freeze({
  get: 'projects.get',
  update: 'projects.update',
  add: 'projects.add_folder',
  remove: 'projects.remove_folder',
  primary: 'projects.set_primary',
});

/** `projects.get/update/add_folder/…` 回传的项目对象 → 渲染层要的窄形状。
 *  只留设置弹窗用得到的字段：名称 / 描述 / 主文件夹 / 全部文件夹，别的也不许透出。 */
function projectInfo(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const s = (v, n) => String(v == null ? '' : v).slice(0, n);
  const folders = (Array.isArray(o.folders) ? o.folders : []).slice(0, 8).map((f) => {
    const x = f && typeof f === 'object' ? f : {};
    return { path: s(x.path, 512), label: s(x.label, 120), isPrimary: x.is_primary === true };
  }).filter((f) => f.path);
  return {
    id: s(o.id, 128), name: s(o.name, 120), description: s(o.description, 400),
    color: s(o.color, 16), primaryPath: s(o.primary_path, 512),
    folders,
  };
}

/** 附件走网关的三种 RPC：图片可多模态、PDF 解析成页、其余按文件引用。 */
const ATTACH_LIMIT = 8;
const RE_IMAGE = /\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|heif)$/i;
const RE_PDF = /\.pdf$/i;
function attachMethod(p) {
  if (RE_IMAGE.test(p)) return 'image.attach';
  if (RE_PDF.test(p)) return 'pdf.attach';
  return 'file.attach';
}
/** 只接受绝对路径：渲染层不可能拼出相对路径混进 CLI 的工作目录。 */
function cleanAttachments(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const p = raw.trim();
    if (!p || p.length > 4096 || /[\u0000-\u001f]/.test(p)) continue;
    if (!path.isAbsolute(p)) continue;
    if (!out.includes(p)) out.push(p);
    if (out.length >= ATTACH_LIMIT) break;
  }
  return out;
}

/** gateway 事件 payload.text 可能是字符串或分段数组 */
function extractText(t) {
  if (typeof t === 'string') return t;
  if (Array.isArray(t)) return t.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('');
  return '';
}

/** 用量字段归一化：兼容后端 session.usage 与 message.complete.usage 两种命名 */
function normalizeUsage(u) {
  const n = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
  const out = {
    model: u.model || '',
    input: n(u.input ?? u.input_tokens ?? u.prompt ?? u.prompt_tokens),
    output: n(u.output ?? u.output_tokens ?? u.completion ?? u.completion_tokens),
    reasoning: n(u.reasoning ?? u.reasoning_tokens),
    cacheRead: n(u.cache_read ?? u.cache_read_input_tokens),
    cacheWrite: n(u.cache_write ?? u.cache_write_input_tokens),
    total: n(u.total ?? u.total_tokens),
    calls: n(u.calls ?? u.api_calls),
  };
  if (out.total === 0) out.total = out.input + out.output;
  // 上下文占用：后端给了真实口径就用，否则不下发（渲染层标「估算」）
  if (n(u.context_max) > 0) {
    out.contextUsed = n(u.context_used);
    out.contextMax = n(u.context_max);
    out.contextPercent = n(u.context_percent);
    out.contextEstimated = !!u.context_estimated;
  }
  if (n(u.cache_hit_pct) > 0) out.cacheHitPct = n(u.cache_hit_pct);
  if (n(u.avg_tps) > 0) out.tps = n(u.avg_tps);
  if (n(u.avg_latency_s) > 0) out.latencyS = n(u.avg_latency_s);
  return out;
}

/** 工具结果可读化：网关回传原始 JSON 串时提取常用字段 */
function prettyToolOutput(out) {
  if (typeof out !== 'string') out = JSON.stringify(out);
  try {
    const j = JSON.parse(out);
    if (j && typeof j === 'object' && !Array.isArray(j)) {
      const pick = j.output ?? j.summary ?? j.content ?? j.text ?? j.message;
      if (pick != null) return typeof pick === 'string' ? pick : JSON.stringify(pick, null, 2);
      if (j.status === 'success' && j.output != null) return String(j.output);
      return JSON.stringify(j, null, 2);
    }
  } catch { /* 非 JSON 原样返回 */ }
  return out;
}

class GatewayTurn {
  /**
   * @param {ChatChannel} channel
   * @param {string} tabId
   * @param {object} opts {query, sessionId, model, reasoning, yolo, cwd, ...}
   * @param {object} callbacks {onEvent, onError, onClose}
   */
  constructor(channel, tabId, opts, callbacks) {
    this.channel = channel;
    this.tabId = tabId;
    this.opts = opts;
    this.cb = callbacks;
    this.turnId = opts.turnId || `turn_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this.finished = false;
    this.aborted = false;
    this._abortTimer = null;
    this.liveId = '';
    this.storedId = opts.sessionId || '';
    this.model = opts.model || '';
    this.profile = profile.current() || '';
    this.executionGeneration = 0;
    this._run();
  }

  async _run() {
    try {
      await this.channel._ensureGateway();
      const gw = this.channel.gateway;
      if (!gw) throw new Error('gateway 连接已重置，请重试');
      const tab = this.channel.tabs.get(this.tabId);
      const liveByTab = this.channel.liveByTab;

      const prevModel = tab ? (tab.model || '') : '';
      const prevProvider = tab ? (tab.provider || '') : '';
      const prevReasoning = tab ? (tab.reasoning || '') : '';
      let createdNow = false;

      // ---- 确保活会话 ----
      const isHostGateway = !!(this.channel.backend && this.channel.backend.mode === 'host-gateway');
      const turnProfile = this.profile || profile.current() || '';
      const withProfile = (p) => (turnProfile ? { ...p, profile: turnProfile } : p);
      if (tab && tab.liveId) {
        this.liveId = tab.liveId;
        this.storedId = tab.storedId || this.storedId;
        this.executionGeneration = Number(tab.executionGeneration) || 0;
        this.revision = Number(tab.revision) || 0;
        // 复用活会话时必须重建事件路由索引：回合结束会清理 liveByTab，
        // 漏掉这一步会让同一个会话的第二轮收不到任何后端事件。
        liveByTab.set(this.liveId, this.tabId);
      } else if (this.storedId) {
        // 续接既有会话（serve 重启后活会话丢失，用 stored id 恢复）
        try {
          const resumeParams = withProfile({ session_id: this.storedId });
          const r = await gw.rpc('session.resume', resumeParams, 30000);
          this.liveId = r?.session_id || '';
          if (Number.isInteger(r?.execution_generation)) this.executionGeneration = r.execution_generation;
          if (Number.isInteger(r?.revision)) this.revision = r.revision;
          if (r?.info?.model) this.model = this.model || r.info.model;
          if (r?.info?.provider && tab && !tab.provider) tab.provider = r.info.provider;
          if (this.liveId) liveByTab.set(this.liveId, this.tabId);
          // resume 的 info 里自带 usage 快照（模型 / token / 上下文占用），作为初值
          if (r && r.usage && typeof r.usage === 'object') {
            this._emit({ type: 'usage', usage: normalizeUsage(r.usage) });
          }
          const openList = [
            ...(Array.isArray(r?.open_requests) ? r.open_requests : []),
            ...(Array.isArray(r?.pending_requests) ? r.pending_requests : []),
            ...(r?.pending_approval ? [{ method: 'approval', params: r.pending_approval }] : []),
          ];
          if (openList.length && typeof this.channel._restoreOpenRequests === 'function') {
            this.channel._restoreOpenRequests(openList, this.liveId);
          }
        } catch { this.liveId = ''; }
      }
      if (!this.liveId) {
        // canonical host-gateway 校验 CanonicalCreateParams：
        //   - source 枚举仅允许 cli/tui/gui/acp/tool/oneshot（'gui' 双端均兼容）
        //   - 推理力度字段在 canonical 为 reasoning，在 standalone serve 为 reasoning_effort
        const createParams = withProfile({
          cwd: this.opts.cwd || os.homedir(),
          source: 'gui',
        });
        if (this.opts.model) createParams.model = this.opts.model;
        if (this.opts.reasoning && this.opts.reasoning !== 'default') {
          if (isHostGateway) createParams.reasoning = this.opts.reasoning;
          else createParams.reasoning_effort = this.opts.reasoning;
        }
        const r = await gw.rpc('session.create', createParams, 30000);
        createdNow = true;
        this.liveId = r.session_id;
        this.storedId = r.stored_session_id || this.storedId;
        if (Number.isInteger(r.execution_generation)) this.executionGeneration = r.execution_generation;
        if (Number.isInteger(r.revision)) this.revision = r.revision;
        if (r.info?.model) this.model = this.model || r.info.model;
        this.createdProvider = r.info?.provider || '';
        liveByTab.set(this.liveId, this.tabId);
      }
      if (tab) {
        tab.liveId = this.liveId;
        tab.storedId = this.storedId;
        tab.profile = turnProfile;
        tab.executionGeneration = this.executionGeneration;
        tab.revision = Number.isInteger(this.revision) ? this.revision : (Number(tab.revision) || 0);
        if (createdNow) {
          tab.model = this.opts.model || this.model || '';
          tab.provider = this.createdProvider || '';
          tab.reasoning = this.opts.reasoning || '';
        }
      }

      // ---- 模型/提供商/推理力度切换 ----
      // canonical host-gateway 必须走 revision-fenced `session.mutate` (operation="model")；
      // standalone serve 仍走 `slash.exec` `/model ...`。
      {
        const nextModel = this.opts.model || '';
        const nextProvider = this.opts.provider || '';
        const nextReasoning = this.opts.reasoning || '';
        const normR = (v) => (v && v !== 'default' ? v : '');
        const baseProvider = createdNow ? (this.createdProvider || '') : prevProvider;
        const modelChanged = !createdNow && !!(nextModel && nextModel !== prevModel);
        const providerChanged = !!(nextProvider && nextProvider !== baseProvider);
        const reasoningChanged = !createdNow && normR(nextReasoning) !== normR(prevReasoning);
        const syncModel = nextModel || this.model || prevModel;
        const syncProvider = nextProvider || baseProvider;
        if ((modelChanged || providerChanged || reasoningChanged) && syncModel) {
          const eff = normR(nextReasoning);
          if (isHostGateway) {
            const doMutate = (operation, payload) => gw.rpc('session.mutate', withProfile({
              session_id: this.liveId,
              request_id: `req_${operation}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
              expected_revision: Number.isInteger(this.revision) ? this.revision : 0,
              expected_generation: Number.isInteger(this.executionGeneration) ? this.executionGeneration : 0,
              operation,
              payload,
            }), 30000);
            const runWithRetry = async (operation, payload) => {
              let mr;
              try {
                mr = await doMutate(operation, payload);
              } catch (err) {
                const msg = String((err && err.message) || err || '');
                if (/revision_conflict|stale_generation/i.test(msg)) {
                  const snap = await gw.rpc('session.resume', withProfile({ session_id: this.liveId }), 15000);
                  if (Number.isInteger(snap?.revision)) this.revision = snap.revision;
                  if (Number.isInteger(snap?.execution_generation)) this.executionGeneration = snap.execution_generation;
                  mr = await doMutate(operation, payload);
                } else {
                  throw err;
                }
              }
              if (Number.isInteger(mr?.revision)) this.revision = mr.revision;
              if (Number.isInteger(mr?.execution_generation)) this.executionGeneration = mr.execution_generation;
              return mr;
            };
            try {
              const onlyResetReasoning = !modelChanged && !providerChanged && reasoningChanged && (!eff || eff === 'none');
              if (onlyResetReasoning) {
                await runWithRetry('reasoning', { effort: eff === 'none' ? 'none' : null });
              } else {
                const payload = { model: syncModel };
                if (syncProvider) payload.provider = syncProvider;
                if (eff && eff !== 'none') payload.reasoning = eff;
                await runWithRetry('model', payload);
                if (reasoningChanged && (!eff || eff === 'none')) {
                  await runWithRetry('reasoning', { effort: eff === 'none' ? 'none' : null }).catch(() => {});
                }
              }
              if (tab) {
                tab.revision = this.revision;
                tab.executionGeneration = this.executionGeneration;
                tab.model = syncModel;
                tab.provider = syncProvider;
                tab.reasoning = nextReasoning;
              }
            } catch { /* 切换失败时不写 tab 状态，下轮可重试 */ }
          } else {
            const cmd = `/model ${syncModel}${syncProvider ? ` --provider ${syncProvider}` : ''}${eff ? ` --reasoning ${eff}` : ''}`;
            try {
              await gw.rpc('slash.exec', withProfile({ session_id: this.liveId, command: cmd }), 30000);
              if (tab) {
                tab.model = syncModel;
                tab.provider = syncProvider;
                tab.reasoning = nextReasoning;
              }
            } catch { /* 切换失败时不写 tab 状态，下轮可重试 */ }
          }
        }
      }

      // ---- 合成 init 事件（渲染层靠它绑定 sessionId/model）----
      this._emit({ type: 'system', subtype: 'init', session_id: this.storedId || this.liveId, model: this.opts.model || this.model });

      // 会话还在建立时用户就按了停止：不要在停止后把 prompt 发出去
      if (this.aborted) {
        this._finish({ exitCode: 130, aborted: true, sessionId: this.storedId, model: this.model });
        return;
      }

      // ---- 附件（必须在 prompt.submit 之前：后端在回合开始时消费 attached_images 并清空）----
      await this._attachFiles(gw);
      if (this.finished) return;
      if (this.aborted) {
        this._finish({ exitCode: 130, aborted: true, sessionId: this.storedId, model: this.model });
        return;
      }

      // ---- 提交回合 ----
      this.channel.activeTurns.set(this.liveId, this);
      // canonical host-gateway 要求 submission_id 非空，且 surface 仅允许 'hud' | 'voice-live'（常规桌面端须省略）；
      // 复用宿主机多 profile 网关时必须携带 profile，否则会路由到 default 权威并报 permission_denied。
      const submitParams = isHostGateway
        ? withProfile({ session_id: this.liveId, text: String(this.opts.query || ''), submission_id: this.turnId })
        : { session_id: this.liveId, text: String(this.opts.query || ''), surface: 'desktop' };
      const submitRes = await gw.rpc('prompt.submit', submitParams, 600000);
      if (submitRes && Number.isInteger(submitRes.execution_generation)) {
        this.executionGeneration = submitRes.execution_generation;
        if (tab) tab.executionGeneration = this.executionGeneration;
      }
    } catch (err) {
      if (!this.finished) {
        // 回调在 webContents 销毁等情况下可能抛；不能让它挡住回合收尾
        try { this.cb.onError && this.cb.onError(err); } catch {}
        this._finish({ exitCode: 1, error: err.message });
      }
    }
  }

  /**
   * 附加本地文件到活会话。失败不阻塞回合：文字照发，并给渲染层一条可读提示。
   * 不把异常抛给 _run 的 catch —— 附件坏了不该让整轮对话变成错误卡。
   */
  async _attachFiles(gw) {
    const paths = cleanAttachments(this.opts.attachments);
    if (!paths.length) return;
    const failed = [];
    for (const p of paths) {
      if (this.finished || this.aborted) return;
      try {
        const attachParams = { session_id: this.liveId, path: p };
        if (this.profile) attachParams.profile = this.profile;
        await gw.rpc(attachMethod(p), attachParams, 20000);
      } catch (err) {
        failed.push(`${path.basename(p)}：${(err && err.message) || '附加失败'}`);
      }
    }
    if (failed.length) {
      const text = `附件未能附加（${failed.join('；')}），本轮仅发送文字。`;
      log.warn('chat', log.redact(text));
      this._emit({ type: 'notice', level: 'warn', text });
    }
  }

  _emit(evt) {
    if (this.finished) return;
    try { this.cb.onEvent && this.cb.onEvent({ ...evt, turnId: this.turnId }); } catch {}
  }

  /** 处理路由到本回合的 gateway 事件（envelope: {type, payload, session_id}） */
  handleEvent(env) {
    if (this.finished) return;
    const t = env.type;
    const p = env.payload || {};
    if (Number.isInteger(env && env.execution_generation)) {
      this.executionGeneration = env.execution_generation;
      const tab = this.channel.tabs.get(this.tabId);
      if (tab) tab.executionGeneration = this.executionGeneration;
    }
    if (t === 'message.start') {
      const tid = typeof p.turn_id === 'string' ? p.turn_id : '';
      if (tid && this._seenTurnId === tid) return;
      this._seenTurnId = tid;
      this._emit({ type: 'turn_start', turn_id: tid });
    } else if (t === 'message.delta') {
      const text = extractText(p.text ?? p);
      if (text) this._emit({ type: 'text', text });
    } else if (t === 'message.interim') {
      // 工具调用前或中途生成的阶段性正文：独立为 interim 气泡，防止后续完整回复覆盖或与后续片段粘连
      const text = extractText(p.text ?? p);
      this._emit({ type: 'interim', text });
    } else if (t === 'reasoning.delta') {
      // 真·推理流：独立事件类型，渲染层折叠展示，绝不混进正文
      const text = extractText(p.text ?? p.delta ?? p);
      if (text) this._emit({ type: 'thinking', text });
    } else if (t === 'reasoning.available') {
      // 后端在回合内给「已提取的完整推理」快照（可能比流式片段更完整/更干净）：
      // 语义是替换当前推理块，不是追加，也不是正文（官方桌面版同为 replace）。
      const text = extractText(p.text ?? p);
      if (text) this._emit({ type: 'thinking', text, final: true });
    } else if (t === 'thinking.delta') {
      // v0.23.0 起 thinking.delta 是「等待/加载提示」（颜文字 spinner、provider 等待），
      // 不是推理内容（见 tui_gateway/agent_callbacks.py:_agent_thinking_update）。它只该进
      // 底部状态行，绝不能变成一条空的「思考过程」块。
      const text = extractText(p.text ?? p.delta ?? p);
      if (text) this._emit({ type: 'thinking_wait', text });
    } else if (t === 'tool.start') {
      this._emit({
        type: 'tool_use', name: p.name || '', tool_call_id: p.tool_id || '',
        input: p.args || null, preview: p.preview || undefined,
      });
    } else if (t === 'tool.complete') {
      const raw = p.summary ?? p.result_text ?? (p.result != null ? JSON.stringify(p.result) : '');
      const res = p.result && typeof p.result === 'object' ? p.result : null;
      const isErr = !!(
        p.is_error || p.error || p.status === 'error'
        || (res && (
          res.is_error === true || res.success === false || res.error
          || (typeof res.exit_code === 'number' && res.exit_code !== 0)
          || (typeof res.returncode === 'number' && res.returncode !== 0)
        ))
      );
      this._emit({
        type: 'tool_result', name: p.name || '', tool_call_id: p.tool_id || '',
        output: prettyToolOutput(raw),
        duration_ms: Math.round((p.duration_s || 0) * 1000), is_error: isErr,
      });
    } else if (t === 'session.usage') {
      // 后端在回合进行中按间隔推送（tui_gateway: _emit("session.usage", sid, {usage})）
      const u = p.usage || p;
      if (u && typeof u === 'object') this._emit({ type: 'usage', usage: normalizeUsage(u) });
    } else if (t === 'session.info') {
      if (p.model) { this.model = p.model; this._emit({ type: 'system', subtype: 'init', session_id: this.storedId || this.liveId, model: p.model }); }
    } else if (t === 'message.complete') {
      const text = extractText(p.text ?? p.rendered);
      const err = p.error || (p.failure_reason ? String(p.failure_reason) : '');
      const isErr = !!(err || p.status === 'error');
      // 兜底：后端把本回合最后一段推理随 complete 一起给（display.show_reasoning 关掉时
      // 通常没有流式 reasoning.delta，但 last_reasoning 仍可能在这里）。必须在 _finish 之前发，
      // 否则会被 finished 拦掉。
      const reasoning = extractText(p.reasoning);
      if (reasoning) this._emit({ type: 'thinking', text: reasoning, final: true });
      this._emit({
        type: 'result',
        session_id: this.storedId || this.liveId,
        text,
        exit_code: isErr ? 1 : 0,
        status: typeof p.status === 'string' ? p.status : undefined,
        error: isErr ? String(err || 'Hermes reported an error') : undefined,
        error_surface: p.error_surface && typeof p.error_surface === 'object' ? p.error_surface : undefined,
        billing: p.billing && typeof p.billing === 'object' ? p.billing : undefined,
        warning: typeof p.warning === 'string' ? p.warning : undefined,
        tokens: p.usage ? normalizeUsage(p.usage) : null,
        partial: !!p.partial,
        interrupted: this.aborted || p.status === 'interrupted' || (!!p.partial && !isErr),
      });
      this._finish({ exitCode: isErr ? 1 : 0, sessionId: this.storedId, model: this.model, aborted: this.aborted });
    } else if (t === 'error') {
      const msg = typeof p === 'string' ? p : (p.message || p.error || JSON.stringify(p));
      this._emit({ type: 'result', session_id: this.storedId || this.liveId, text: '', exit_code: 1, error: String(msg) });
      this._finish({ exitCode: 1, sessionId: this.storedId, model: this.model });
    }
  }

  abort() {
    if (this.finished) return;
    // 即使 liveId 还没拿到（session.create 在途），也要先打上标记
    this.aborted = true;
    if (this.liveId) {
      try {
        const isHostGateway = !!(this.channel.backend && this.channel.backend.mode === 'host-gateway');
        const params = isHostGateway
          ? { session_id: this.liveId, execution_generation: Number(this.executionGeneration) || 0, ...(this.profile ? { profile: this.profile } : {}) }
          : { session_id: this.liveId };
        this.channel.gateway?.rpc('session.interrupt', params, 15000).catch(() => {});
      } catch { /* 连接已关闭 */ }
    }
    // 后端若没有回 message.complete（断线 / 卡住），tab.current 会一直占用队列，
    // 用户「停止后再发」的新消息会被永久排队。宽限期后强制收尾。
    if (!this._abortTimer) {
      this._abortTimer = setTimeout(() => {
        this._abortTimer = null;
        this._finish({ exitCode: 130, aborted: true, sessionId: this.storedId, model: this.model });
      }, this.channel._abortGraceMs);
      if (this._abortTimer.unref) this._abortTimer.unref();
    }
  }

  _finish(summary) {
    if (this.finished) return;
    this.finished = true;
    if (this._abortTimer) { clearTimeout(this._abortTimer); this._abortTimer = null; }
    if (this.liveId) {
      this.channel.activeTurns.delete(this.liveId);
      // 只清理属于本回合的索引；下轮 run() 会重新 set，避免无限增长的 Map
      if (this.channel.liveByTab.get(this.liveId) === this.tabId) {
        this.channel.liveByTab.delete(this.liveId);
      }
    }
    try {
      this.cb.onClose && this.cb.onClose({ turnId: this.turnId, sessionId: this.storedId || this.liveId, model: this.model, exitCode: 0, ...summary });
    } catch { /* 页面已关闭等场景 */ }
  }
}

class ChatChannel {
  /**
   * @param {string} [hermesBin]
   * @param {object} [opts] 仅用于依赖注入（回归测试），生产路径全部走默认值
   * @param {object} [opts.backend] 假后端
   * @param {function} [opts.createGateway] 假 WS 连接工厂
   * @param {number} [opts.connectTimeoutMs] 等 WS open 的时限，默认 20s
   * @param {number} [opts.abortGraceMs] 停止后强制收尾的宽限，默认 10s
   */
  constructor(hermesBin, opts = {}) {
    this.hermesBin = hermesBin || '';
    this.tabs = new Map();     // tabId -> {queue, current, sessionId(stored), liveId, storedId, model}
    this.activeTurns = new Map(); // liveId -> GatewayTurn
    this.liveByTab = new Map();   // liveId -> tabId（事件路由索引）
    this.gateway = null;
    this.gatewayReady = null;
    this._approvalHandler = null;
    this._promptHandler = null;
    this._promptClearHandler = null;
    this._pendingApprovals = new Map(); // requestId -> {tabId, sid, serverRequestId, respond, timer}
    this._pendingPrompts = new Map();   // requestId -> {kind, tabId, sid, respond, fail, timer}
    this._approvalTimeoutMs = Number(opts.approvalTimeoutMs) > 0 ? Number(opts.approvalTimeoutMs) : 300000;
    this._backendEpoch = 0;   // 最近一次见到的 HermesBackend.generation（构造后同步）
    this._epochStamp = 0;     // 每次后端失效递增；在途连接靠它判定自己是否已过期
    this._connectTimeoutMs = Number(opts.connectTimeoutMs) > 0 ? Number(opts.connectTimeoutMs) : 20000;
    this._abortGraceMs = Number(opts.abortGraceMs) > 0 ? Number(opts.abortGraceMs) : 10000;
    this._wsDisconnectTimeoutMs = Number(opts.wsDisconnectTimeoutMs) > 0 ? Number(opts.wsDisconnectTimeoutMs) : 5000;
    this._wsDisconnectTimer = null;
    this._gwConnectListeners = new Set();
    /** 连接状态变化回调：{state, port, connected, epoch}。主进程负责转发给渲染层。 */
    this._onStatusCb = typeof opts.onStatus === 'function' ? opts.onStatus : () => {};
    this._gatewayFactory = typeof opts.createGateway === 'function'
      ? opts.createGateway
      : ((o) => new GatewayConnection(o));
    this.backend = opts.backend || new HermesBackend({
      hermesBin: this.hermesBin,
      onStatus: (s) => this._onBackendStatus(s),
    });
    this._backendEpoch = Number(this.backend.generation) || 0;
  }

  /**
   * 后端只读快照，供主进程内的旁路客户端（如 kanban REST）拼 loopback 请求。
   * 只返回标量与代次，不返回 child 句柄；token 永远不进渲染层。
   * state 为 ready 之外时 port 归零，避免换代期间拿到旧端口。
   */
  backendInfo() {
    const b = this.backend;
    const ready = !!b && b.state === 'ready' && Number(b.port) > 0;
    const hasSocket = ready && typeof b.hasControlSocket === 'function' && b.hasControlSocket();
    return {
      port: ready ? Number(b.port) : 0,
      token: ready ? String(b.token || '') : '',
      ticketProvider: hasSocket ? ((reqPath) => b.mintHttpTicket(reqPath)) : null,
      generation: Number(b?.generation) || 0,
      state: b ? String(b.state || 'idle') : 'idle',
      mode: (b && b.mode) || 'isolated-serve',
    };
  }

  /** 切换 profile 时在宿主机复用网关模式下收口在途回合、清空旧 profile 会话映射而不重启进程。 */
  onProfileSwitch() {
    this._denyAllApprovals();
    for (const tab of this.tabs.values()) {
      tab.queue.length = 0;
      if (tab.current && !tab.current.finished) {
        tab.current._finish({ exitCode: 130, aborted: true, sessionId: tab.current.storedId, model: tab.current.model });
      }
      tab.current = null;
      tab.liveId = '';
      tab.storedId = '';
      tab.sessionId = '';
      tab.profile = '';
      tab.model = '';
      tab.provider = '';
      tab.reasoning = '';
    }
    this._resetLiveSessions();
    if (this.gateway && this.gateway._lastSeenSeq) {
      this.gateway._lastSeenSeq.clear();
      this.gateway._replayEpochBySession.clear();
    }
  }

  /** 向正在运行的回合发送中途纠偏（session.steer，旧版 CLI 回落 session.redirect）。 */
  async steer(tabId, message) {
    const text = String(message || '').trim();
    if (!text) return { ok: false, error: '纠偏内容不能为空' };
    const tab = this.tabs.get(tabId);
    const liveId = (tab && tab.current && !tab.current.finished && tab.current.liveId) || (tab && tab.liveId) || '';
    if (!liveId) return { ok: false, error: '当前没有活跃会话，请等待回合建立或直接排队发送' };
    if (!this.gateway || !this.gateway.connected) return { ok: false, error: 'gateway 尚未连接' };
    const isHostGateway = !!(this.backend && this.backend.mode === 'host-gateway');
    const execGen = Number((tab && tab.current && tab.current.executionGeneration) ?? (tab && tab.executionGeneration) ?? 0) || 0;
    const steerProfile = (tab && tab.current && tab.current.profile) || (tab && tab.profile) || profile.current() || '';
    const steerParams = isHostGateway
      ? { session_id: liveId, text, execution_generation: execGen, ...(steerProfile ? { profile: steerProfile } : {}) }
      : { session_id: liveId, message: text };
    try {
      await this.gateway.rpc('session.steer', steerParams, 15000);
      return { ok: true, method: 'session.steer' };
    } catch (err) {
      const code = err && err.code;
      const msg = String((err && err.message) || '');
      if (code === -32601 || /method not found/i.test(msg)) {
        try {
          await this.gateway.rpc('session.redirect', steerParams, 15000);
          return { ok: true, method: 'session.redirect' };
        } catch (err2) {
          return { ok: false, error: (err2 && err2.message) || '发送中途纠偏失败' };
        }
      }
      return { ok: false, error: msg || '发送中途纠偏失败' };
    }
  }

  /**
   * 删除项目（官方 `projects.delete` JSON-RPC）：只删 projects.db 里的项目记录与文件夹关联，
   * **不删磁盘上的文件 / git 仓库 / 工作树**。走常驻 serve 的 RPC，方法名写死、id 先校验，
   * 渲染层拿不到任意 RPC 调用能力。CLI 没有 `project delete` 子命令，这是唯一官方写口。
   */
  async deleteProject(projectId) {
    const id = String(projectId || '').trim();
    if (!PROJECT_ID_RE.test(id) || id.includes('..')) return { ok: false, error: '项目标识无效' };
    try {
      await this._ensureGateway();
      const gw = this.gateway;
      if (!gw) return { ok: false, error: 'gateway 连接已重置，请重试' };
      const res = await gw.rpc('projects.delete', { id, profile: profile.current() }, 20000);
      return { ok: true, activeId: String((res && res.active_id) || '') };
    } catch (err) {
      const msg = String((err && err.message) || err || '删除失败');
      log.warn('chat', `projects.delete: ${msg}`);
      return { ok: false, error: msg };
    }
  }

  /**
   * 把已存储的会话重新挂到另一个项目的根目录（官方 `session.workspace.move`）：后端换 cwd
   * 并**替换** git 身份（留着旧 git_repo_root 会把会话锁在它已经离开的项目里），项目树的分组
   * 随之跟过来。这是「会话建错目录」唯一的补救通道。
   * 官方语义允许在 turn 运行中移动（live agent 跟着换目录），所以这里不预判 busy。
   */
  async moveSession(sessionId, cwd) {
    const id = String(sessionId || '');
    const dir = String(cwd || '').trim();
    if (!SESSION_ID_RE.test(id)) return { ok: false, error: '会话 ID 不合法' };
    if (!dir.startsWith('/') || dir.length > 512) return { ok: false, error: '目标项目缺少可用的文件夹' };
    try {
      await this._ensureGateway();
      const gw = this.gateway;
      if (!gw) return { ok: false, error: 'gateway 连接已重置，请重试' };
      const res = await gw.rpc('session.workspace.move',
        { session_key: id, cwd: dir, profile: profile.current() }, 30000);
      return {
        ok: true,
        cwd: String((res && res.cwd) || dir),
        branch: String((res && res.branch) || ''),
        gitRepoRoot: String((res && res.git_repo_root) || ''),
      };
    } catch (err) {
      const msg = String((err && err.message) || err || '移动失败');
      log.warn('chat', `session.workspace.move: ${msg}`);
      // gateway 的原始告警是英文短语，直接弹给用户看不懂
      if (/does not exist/i.test(msg)) return { ok: false, error: '目标文件夹不存在（可能已被移动或删除）' };
      if (/session not found/i.test(msg)) return { ok: false, error: '会话不存在（可能已被删除）' };
      if (/session busy/i.test(msg)) return { ok: false, error: '会话正在生成中，等这一轮结束再移动' };
      return { ok: false, error: msg };
    }
  }

  /** 读单个项目（官方 `projects.get`）：设置弹窗需要完整字段——名称 / 描述 / 主文件夹 /
   *  全部文件夹，侧栏树只投影了名字与路径，不够用。 */
  async getProject(projectId) {
    return this._projectRpc('get', { id: String(projectId || '').trim() }, '读取项目');
  }

  /** 改显示字段（官方 `projects.update`）：只放行 name / description / color 三个键，
   *  空字符串表示清除（与 gateway 契约一致）。 */
  async updateProject(input) {
    const o = input || {};
    const id = String(o.id || '').trim();
    const patch = {};
    if (typeof o.name === 'string' && o.name.trim()) patch.name = o.name.trim().slice(0, 80);
    if (typeof o.description === 'string') patch.description = o.description.slice(0, 400);
    if (typeof o.color === 'string') patch.color = o.color.slice(0, 16);
    if (!Object.keys(patch).length) return { ok: false, error: '没有要更新的字段' };
    return this._projectRpc('update', { id, ...patch }, '保存项目');
  }

  /** 项目文件夹维护（官方 projects.add_folder / remove_folder / set_primary）。
   *  op 走白名单，方法名与参数拼装都在这里，渲染层传不进任意 RPC。 */
  async projectFolder(input) {
    const o = input || {};
    const op = String(o.op || '');
    const path0 = String(o.path || '').trim();
    if (!path0.startsWith('/') || path0.length > 512) return { ok: false, error: '文件夹需为绝对路径' };
    if (op === 'add') return this._projectRpc('add', { id: String(o.id || '').trim(), path: path0 }, '添加文件夹');
    if (op === 'remove') return this._projectRpc('remove', { id: String(o.id || '').trim(), path: path0 }, '移除文件夹');
    if (op === 'primary') return this._projectRpc('primary', { id: String(o.id || '').trim(), path: path0 }, '设为主文件夹');
    return { ok: false, error: '不支持的项目文件夹操作' };
  }

  /** 项目类 RPC 的公共壳：key 只认 PROJECT_RPC 里的常量，id 先校验、补 profile，
   *  返回的项目对象收敛成渲染层需要的窄形状。 */
  async _projectRpc(key, params, label) {
    const method = PROJECT_RPC[String(key || '')];
    if (!method) return { ok: false, error: '不支持的项目操作' };
    const id = String((params && params.id) || '').trim();
    if (!PROJECT_ID_RE.test(id) || id.includes('..')) return { ok: false, error: '项目标识无效' };
    try {
      await this._ensureGateway();
      const gw = this.gateway;
      if (!gw) return { ok: false, error: 'gateway 连接已重置，请重试' };
      const res = await gw.rpc(method, { ...params, id, profile: profile.current() }, 20000);
      return { ok: true, project: projectInfo(res && res.project) };
    } catch (err) {
      const msg = String((err && err.message) || err || label || '操作失败');
      log.warn('chat', `${method}: ${msg}`);
      return { ok: false, error: msg };
    }
  }

  /** 应用启动时预热后端（不阻塞窗口） */
  startBackend() { this.backend.start().catch((e) => log.error('chat', `backend prewarm: ${e.message}`)); }
  stopBackend() {
    if (this._wsDisconnectTimer) { clearTimeout(this._wsDisconnectTimer); this._wsDisconnectTimer = null; }
    // 切换 profile 会让所有在途审批失效：先拒绝，避免旧会话悬挂
    this._denyAllApprovals();
    this.backend.stop();
    if (this.gateway) { try { this.gateway.close(); } catch {} this.gateway = null; }
    // 切换 profile 后必须清空：否则 _ensureGateway 会复用旧后端的连接 promise
    this.gatewayReady = null;
    this._resetLiveSessions();
    this._epochStamp += 1;
  }

  _denyAllApprovals() {
    const cleared = [];
    for (const [rid, p] of this._pendingApprovals) {
      cleared.push(rid);
      clearTimeout(p.timer);
      if (typeof p.respond === 'function') {
        try { p.respond({ choice: 'deny' }); } catch {}
      } else {
        try {
          this.gateway?.rpc('approval.respond', { session_id: p.sid, request_id: rid, choice: 'deny', ...(p.profile ? { profile: p.profile } : {}) }, 5000).catch(() => {});
        } catch { /* 连接已关闭 */ }
      }
    }
    this._pendingApprovals.clear();
    if (cleared.length && this._approvalClearHandler) {
      try { this._approvalClearHandler(cleared); } catch { /* ignore */ }
    }
    this._clearAllPrompts();
  }

  _clearAllPrompts() {
    if (!this._pendingPrompts || !this._pendingPrompts.size) return;
    const cleared = [];
    for (const [rid, p] of this._pendingPrompts) {
      cleared.push(rid);
      clearTimeout(p.timer);
      try {
        if (typeof p.respond === 'function') {
          p.respond(p.kind === 'clarify' ? { answers: {}, outcome: 'cancelled' } : { value: '' });
        }
      } catch { /* ignore */ }
    }
    this._pendingPrompts.clear();
    if (cleared.length && this._promptClearHandler) {
      try { this._promptClearHandler(cleared); } catch { /* ignore */ }
    }
  }

  /** 活会话 id 只在其所属 serve 进程内有效；进程一换，必须全部作废。
   *  storedId 保留，下一轮由 GatewayTurn 走 session.resume 恢复历史。 */
  _resetLiveSessions() {
    this.liveByTab.clear();
    this.activeTurns.clear();
    for (const tab of this.tabs.values()) tab.liveId = '';
    hermesCommands.invalidateLiveSessions();
  }

  /** 后端换代 / 掉线：关连接、废活会话、清空排队，避免重连旧端口或把旧 liveId 打给新后端。 */
  _invalidateBackend(reason) {
    if (this._wsDisconnectTimer) { clearTimeout(this._wsDisconnectTimer); this._wsDisconnectTimer = null; }
    this._epochStamp += 1;
    this._denyAllApprovals();
    if (this.gateway) { try { this.gateway.close(); } catch {} this.gateway = null; }
    this.gatewayReady = null;
    this._resetLiveSessions();
    // 先排空队列：否则在途回合收尾触发 _next() 会把排队消息灌进正在重启的后端
    for (const tab of this.tabs.values()) {
      const pending = tab.queue.splice(0);
      for (const q of pending) {
        // 排队请求没有 onStarted，只给 onError 会让渲染层永远停在 running=true
        try { q.callbacks.onError && q.callbacks.onError(new Error(`${reason}，已取消排队请求，请重试`)); } catch {}
        try { q.callbacks.onClose && q.callbacks.onClose({ exitCode: 1, queued: true, error: reason }); } catch {}
      }
    }
    // 在途回合立即收尾，不等 prompt.submit 的 10 分钟超时；迟到的 RPC reject 会被 finished 挡掉
    for (const tab of this.tabs.values()) {
      const turn = tab.current;
      if (!turn || turn.finished) continue;
      try { turn.cb.onError && turn.cb.onError(new Error(`${reason}，本轮未完成，请重试`)); } catch {}
      turn._finish({ exitCode: 1, error: reason });
    }
  }

  _onBackendStatus(s) {
    const gen = Number(s && s.generation) || 0;
    const state = s && s.state;
    if (gen && gen !== this._backendEpoch) {
      const first = this._backendEpoch === 0; // 首次启动不算「重启」
      this._backendEpoch = gen;
      if (!first) {
        this._invalidateBackend(state === 'idle' ? 'hermes serve 已停止' : 'hermes serve 正在重启');
      }
      this._emitStatus();
      return;
    }
    // 同一代进程异常退出：新进程还没 spawn，generation 未变，也要立刻停掉旧连接
    if ((state === 'error' || state === 'idle') && this._backendEpoch > 0) {
      this._invalidateBackend('hermes serve 连接中断');
    }
    this._emitStatus();
  }

  /** gateway WS 的连接状态（断线重连由 gateway-client 自己排期，这里只负责让状态可见）。 */
  _onGatewayStatus(st) {
    if (st && st.connected) {
      if (this._wsDisconnectTimer) { clearTimeout(this._wsDisconnectTimer); this._wsDisconnectTimer = null; }
      if (this._gwConnectListeners && this._gwConnectListeners.size) {
        for (const fn of [...this._gwConnectListeners]) { try { fn(); } catch {} }
        this._gwConnectListeners.clear();
      }
    } else if (st && st.connected === false && !this._wsDisconnectTimer) {
      this._wsDisconnectTimer = setTimeout(() => {
        this._wsDisconnectTimer = null;
        if (this.gateway && this.gateway.connected) return;
        this._denyAllApprovals();
        for (const turn of [...this.activeTurns.values()]) {
          if (turn.finished) continue;
          try { turn.cb.onError && turn.cb.onError(new Error('gateway 连接已断开，本轮未完成，请重试')); } catch {}
          turn._finish({ error: 'gateway 连接已断开', exitCode: 1 });
        }
        this._resetLiveSessions();
      }, this._wsDisconnectTimeoutMs);
      if (this._wsDisconnectTimer.unref && this.activeTurns.size === 0) this._wsDisconnectTimer.unref();
    }
    this._emitStatus(!!(st && st.connected));
  }

  /** 连接状态快照：不含 token，只给渲染层判断「能不能用 / 要不要重连」。
   *  `linked` = WS 是否**建立过**（现在断没断都算）。空闲启动时应用一条 RPC 都没发过，
   *  WS 还没建、connected 必然是 false —— 这不是故障，别让状态点显示成「连接中」。 */
  statusSnapshot() {
    const info = this.backendInfo();
    return {
      state: info.state,
      port: info.port,
      epoch: info.generation,
      connected: !!(this.gateway && this.gateway.connected),
      linked: !!this.gateway,
    };
  }

  _emitStatus(forceConnected) {
    const info = this.backendInfo();
    const connected = forceConnected === undefined ? !!(this.gateway && this.gateway.connected) : forceConnected;
    try {
      this._onStatusCb({
        state: info.state, port: info.port, epoch: info.generation,
        connected, linked: !!this.gateway || connected === true,
      });
    } catch { /* 状态回调异常不影响主流程 */ }
  }

  /**
   * 手动重连：丢到现有 gateway 后重新建连。gateway-client 有自己的退避重连，
   * 这里给用户一个「立刻再试一次」的入口（自动重连连续失败时最常见）。
   * 后端进程本身挂了会经 backend.start() 的幂等启动路径重新拉起。
   */
  async reconnect() {
    try { if (this.gateway) this.gateway.close(); } catch { /* 已关闭 */ }
    this.gateway = null;
    this.gatewayReady = null;
    this._emitStatus(false);
    try {
      await this._ensureGateway();
      this._emitStatus();
      return { ok: true };
    } catch (err) {
      const msg = String((err && err.message) || err || '重连失败');
      log.warn('chat', `reconnect: ${msg}`);
      this._emitStatus(false);
      return { ok: false, error: msg };
    }
  }

  async _ensureGateway() {
    if (this.gateway && this.gateway.connected) return;
    if (this.gatewayReady) return this.gatewayReady;
    const readyP = (async () => {
      const port = await this.backend.start(); // 内部幂等：退避重启期间会等待，不会叠加 spawn
      const stamp = this._epochStamp;
      const useTicket = this.backend.mode === 'host-gateway'
        && typeof this.backend.hasControlSocket === 'function'
        && this.backend.hasControlSocket();
      if (!port || (!useTicket && !this.backend.token)) throw new Error('hermes serve 未返回有效端口');
      if (this.gateway) { try { this.gateway.close(); } catch {} this.gateway = null; }
      let settled = false;
      let resolveConn, rejectConn;
      const connReady = new Promise((resolve, reject) => {
        resolveConn = () => { if (!settled) { settled = true; resolve(); } };
        rejectConn = (err) => { if (!settled) { settled = true; reject(err); } };
      });
      if (!this._gwConnectListeners) this._gwConnectListeners = new Set();
      this._gwConnectListeners.add(resolveConn);
      const gwOpts = useTicket
        ? { port, ticketProvider: () => this.backend.mintWsTicket(), onStatus: (st) => this._onGatewayStatus(st) }
        : { port, token: this.backend.token, onStatus: (st) => this._onGatewayStatus(st) };
      const gw = this._gatewayFactory(gwOpts);
      // 服务端 → 客户端交互请求（approval / clarify / sudo / secret）必须异步持有 id，
      // 待用户表态再回包；未知方法返回 false 触发 -32601，不以空 {} 误导后端。
      gw.onRequest((req) => {
        const method = req && req.method;
        const params = (req && req.params) || {};
        if (method === 'approval' || method === 'approval.received') {
          this._handleApproval(params, req).catch((e) => log.error('chat', `approval: ${e.message}`));
          return true;
        }
        if (method === 'clarify') {
          this._handleClarify(params, req);
          return true;
        }
        if (method === 'sudo' || method === 'secret') {
          this._handleCredentialPrompt(method, params, req);
          return true;
        }
        return false;
      });
      gw.onEvent((env) => this._routeEvent(env));
      let ok = false;
      try {
        gw.connect();
        if (gw.connected) resolveConn();
        const timer = setTimeout(() => rejectConn(new Error('gateway WS 连接超时')), this._connectTimeoutMs);
        try { await connReady; } finally { clearTimeout(timer); this._gwConnectListeners.delete(resolveConn); }
        // 等待期间后端换过代：这条连接指向旧端口/旧 token，绝不能挂上去
        if (stamp !== this._epochStamp) throw new Error('hermes serve 已重启，连接作废，请重试');
        this.gateway = gw;
        ok = true;
      } finally {
        // 失败时不能留下一个后台无限重连、又永远不会被 close 的孤儿连接
        if (!ok) { try { gw.close(); } catch {} }
      }
    })();
    this.gatewayReady = readyP;
    try {
      await readyP;
    } finally {
      if (this.gatewayReady === readyP) this.gatewayReady = null;
    }
  }

  _resolveTabIdForSession(sid) {
    if (!sid) return '';
    let tabId = this.liveByTab.get(sid);
    if (!tabId) {
      for (const [lid, tid] of this.liveByTab) {
        const t = this.tabs.get(tid);
        if (t && (t.storedId === sid || lid === sid)) { tabId = tid; break; }
      }
    }
    return tabId || '';
  }

  _normalizeApprovalChoice(choice) {
    if (choice === 'always' || choice === 'session' || choice === 'once') return choice;
    if (choice === 'approve') return 'once';
    return 'deny';
  }

  /** 危险操作审批：支持服务端请求 `approval`（异步回包）与 RPC 回退 `approval.respond`。
   *  超时默认对齐后端 approvals.timeout（300s），也可由后端 `request.cancel` / `approval.settled` 提前收口。 */
  async _handleApproval(params, req = null) {
    const sid = String(params.session_id || '');
    const serverRequestId = req && req.id != null ? String(req.id) : '';
    const requestId = String(params.request_id || serverRequestId || '');
    if (!requestId) return;
    const tabId = this._resolveTabIdForSession(sid);
    // 宿主机多 profile 共享 WS 上可能收到别的 profile / CLI 的审批请求：不归属本客户端会话时直接忽略，绝不替对方自动拒绝
    if (this.backend && this.backend.mode === 'host-gateway' && (!tabId || (params.profile && params.profile !== profile.current()))) {
      return;
    }
    const tab = tabId ? this.tabs.get(tabId) : null;
    const yolo = !!(tab && tab.current && tab.current.opts.yolo);
    const approvalProfile = (tab && tab.current && tab.current.profile) || (tab && tab.profile) || profile.current() || '';
    const sendAnswer = (choice) => {
      if (req && typeof req.respond === 'function') {
        try { req.respond({ choice }); return Promise.resolve(); } catch {}
      }
      if (this.gateway && typeof this.gateway.rpc === 'function') {
        return this.gateway.rpc('approval.respond', { session_id: sid, request_id: requestId, choice, ...(approvalProfile ? { profile: approvalProfile } : {}) }, 15000).catch(() => {});
      }
      return Promise.resolve();
    };
    if (yolo) {
      await sendAnswer('once');
      return;
    }
    const detail = {
      requestId,
      serverRequestId,
      tabId,
      sessionId: sid,
      tool: String(params.tool || params.tool_name || params.name || ''),
      command: String(params.command || params.cmd || params.description || params.reason || ''),
      description: String(params.description || ''),
      risk: String(params.risk || params.level || ''),
      choices: Array.isArray(params.choices) ? params.choices : null,
      allowPermanent: params.allow_permanent !== false,
      allowSession: params.allow_session !== false,
      smartDenied: params.smart_denied === true,
    };
    const sent = this._approvalHandler && this._approvalHandler(detail);
    if (!sent) {
      await sendAnswer('deny');
      if (tab && tab.current) tab.current._emit({ type: 'text', text: '\n\n> ⚠️ 已拒绝危险操作（无可用确认界面）\n\n' });
      return;
    }
    const timer = setTimeout(() => {
      if (!this._pendingApprovals.has(requestId)) return;
      this._pendingApprovals.delete(requestId);
      sendAnswer('deny');
      if (this._approvalTimeoutHandler) {
        try { this._approvalTimeoutHandler(detail); } catch { /* ignore */ }
      }
    }, this._approvalTimeoutMs);
    if (timer.unref) timer.unref();
    this._pendingApprovals.set(requestId, {
      tabId,
      sid,
      profile: approvalProfile,
      serverRequestId,
      respond: req && typeof req.respond === 'function' ? req.respond : null,
      timer,
    });
  }

  _handleClarify(params, req) {
    const sid = String(params.session_id || '');
    const requestId = String((req && req.id) || params.request_id || `clarify_${Date.now()}`);
    const tabId = this._resolveTabIdForSession(sid);
    if (this.backend && this.backend.mode === 'host-gateway' && (!tabId || (params.profile && params.profile !== profile.current()))) {
      return;
    }
    const tab = tabId ? this.tabs.get(tabId) : null;
    const promptProfile = (tab && tab.current && tab.current.profile) || (tab && tab.profile) || profile.current() || '';
    const questions = (Array.isArray(params.questions) ? params.questions : []).slice(0, 8).map((q, idx) => ({
      qid: String((q && q.qid) || `q_${idx}`),
      question: String((q && q.question) || ''),
      choices: Array.isArray(q && q.choices) ? q.choices.map((c) => String(c)) : null,
      multiSelect: !!(q && q.multi_select),
    })).filter((q) => q.question);
    const respond = req && typeof req.respond === 'function' ? req.respond : null;
    if (!questions.length || !this._promptHandler) {
      if (respond) try { respond({ answers: {}, outcome: 'cancelled' }); } catch {}
      return;
    }
    const detail = { kind: 'clarify', requestId, tabId, sessionId: sid, questions };
    const sent = this._promptHandler(detail);
    if (!sent) {
      if (respond) try { respond({ answers: {}, outcome: 'cancelled' }); } catch {}
      return;
    }
    const timer = setTimeout(() => {
      if (!this._pendingPrompts.has(requestId)) return;
      this._pendingPrompts.delete(requestId);
      if (respond) try { respond({ answers: {}, outcome: 'timed_out' }); } catch {}
      if (this._promptClearHandler) {
        try { this._promptClearHandler([requestId]); } catch {}
      }
    }, this._approvalTimeoutMs);
    if (timer.unref) timer.unref();
    this._pendingPrompts.set(requestId, { kind: 'clarify', tabId, sid, profile: promptProfile, respond, timer });
  }

  _handleCredentialPrompt(kind, params, req) {
    const sid = String(params.session_id || '');
    const requestId = String((req && req.id) || `${kind}_${Date.now()}`);
    const tabId = this._resolveTabIdForSession(sid);
    if (this.backend && this.backend.mode === 'host-gateway' && (!tabId || (params.profile && params.profile !== profile.current()))) {
      return;
    }
    const respond = req && typeof req.respond === 'function' ? req.respond : null;
    if (!this._promptHandler) {
      if (respond) try { respond({ value: '' }); } catch {}
      return;
    }
    const detail = {
      kind,
      requestId,
      tabId,
      sessionId: sid,
      command: String(params.command || ''),
      envVar: String(params.env_var || ''),
      prompt: String(params.prompt || ''),
    };
    const sent = this._promptHandler(detail);
    if (!sent) {
      if (respond) try { respond({ value: '' }); } catch {}
      return;
    }
    const timer = setTimeout(() => {
      if (!this._pendingPrompts.has(requestId)) return;
      this._pendingPrompts.delete(requestId);
      if (respond) try { respond({ value: '' }); } catch {}
      if (this._promptClearHandler) {
        try { this._promptClearHandler([requestId]); } catch {}
      }
    }, 120000);
    if (timer.unref) timer.unref();
    this._pendingPrompts.set(requestId, { kind, tabId, sid, respond, timer });
  }

  setApprovalHandler(fn) { this._approvalHandler = typeof fn === 'function' ? fn : null; }
  setApprovalTimeoutHandler(fn) { this._approvalTimeoutHandler = typeof fn === 'function' ? fn : null; }
  setApprovalClearHandler(fn) { this._approvalClearHandler = typeof fn === 'function' ? fn : null; }
  setPromptHandler(fn) { this._promptHandler = typeof fn === 'function' ? fn : null; }
  setPromptClearHandler(fn) { this._promptClearHandler = typeof fn === 'function' ? fn : null; }

  /** 渲染层回传用户选择；校验 requestId 归属，防止跨会话误批准。 */
  respondApproval(requestId, choice, tabId) {
    const key = String(requestId || '');
    const p = this._pendingApprovals.get(key);
    if (!p) return false;
    if (tabId && p.tabId && String(tabId) !== String(p.tabId)) return false;
    clearTimeout(p.timer);
    this._pendingApprovals.delete(key);
    const c = this._normalizeApprovalChoice(choice);
    if (typeof p.respond === 'function') {
      try { p.respond({ choice: c }); } catch {}
    } else {
      this.gateway?.rpc('approval.respond', { session_id: p.sid, request_id: key, choice: c, ...(p.profile ? { profile: p.profile } : {}) }, 15000)
        .catch((e) => log.error('chat', `approval respond: ${e.message}`));
    }
    return true;
  }

  /** 渲染层回传 clarify / sudo / secret 答案。 */
  respondPrompt(requestId, result, tabId) {
    const key = String(requestId || '');
    const p = this._pendingPrompts.get(key);
    if (!p) return false;
    if (tabId && p.tabId && String(tabId) !== String(p.tabId)) return false;
    clearTimeout(p.timer);
    this._pendingPrompts.delete(key);
    const payload = result && typeof result === 'object' ? result : {};
    if (typeof p.respond === 'function') {
      try {
        if (p.kind === 'clarify') {
          p.respond({
            answers: payload.answers && typeof payload.answers === 'object' ? payload.answers : {},
            outcome: payload.outcome === 'cancelled' ? 'cancelled' : 'submitted',
          });
        } else {
          p.respond({ value: typeof payload.value === 'string' ? payload.value : '' });
        }
      } catch {}
    } else if (p.kind === 'clarify' && this.gateway && typeof this.gateway.rpc === 'function') {
      this.gateway.rpc('clarify.respond', {
        session_id: p.sid,
        request_id: key,
        answers: payload.answers && typeof payload.answers === 'object' ? payload.answers : {},
        outcome: payload.outcome === 'cancelled' ? 'cancelled' : 'submitted',
        ...(p.profile ? { profile: p.profile } : {}),
      }, 15000).catch((e) => log.error('chat', `clarify respond: ${e.message}`));
    }
    return true;
  }

  _cancelByServerId(id) {
    if (!id) return;
    const clearedAp = [];
    for (const [rid, p] of this._pendingApprovals) {
      if (rid === id || p.serverRequestId === id) {
        clearedAp.push(rid);
        clearTimeout(p.timer);
        this._pendingApprovals.delete(rid);
      }
    }
    if (clearedAp.length && this._approvalClearHandler) {
      try { this._approvalClearHandler(clearedAp); } catch {}
    }
    if (this._pendingPrompts.has(id)) {
      const p = this._pendingPrompts.get(id);
      clearTimeout(p.timer);
      this._pendingPrompts.delete(id);
      if (this._promptClearHandler) {
        try { this._promptClearHandler([id]); } catch {}
      }
    }
  }

  /** 重连或 session.resume 返回挂起请求时，按方法补回未处理的审批 / clarify / 凭据卡片（幂等去重）。 */
  _restoreOpenRequests(list, fallbackSid) {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const method = String(raw.method || raw.kind || (raw.questions ? 'clarify' : 'approval'));
      const params = raw.params && typeof raw.params === 'object' ? { ...raw.params } : { ...raw };
      if (!params.session_id && fallbackSid) params.session_id = fallbackSid;
      const reqId = String(raw.id || params.request_id || '');
      if (reqId && (this._pendingApprovals.has(reqId) || this._pendingPrompts.has(reqId))) continue;
      const syntheticReq = raw.id != null ? { id: String(raw.id), respond: null, fail: null } : null;
      if (method === 'approval' || method === 'approval.received') {
        this._handleApproval(params, syntheticReq).catch(() => {});
      } else if (method === 'clarify') {
        this._handleClarify(params, syntheticReq);
      } else if (method === 'sudo' || method === 'secret') {
        this._handleCredentialPrompt(method, params, syntheticReq);
      }
    }
  }

  _routeEvent(env) {
    const t = env && env.type;
    const p = (env && env.payload) || {};
    if (t === 'request.cancel' && typeof p.id === 'string') {
      this._cancelByServerId(p.id);
      return;
    }
    if ((t === 'approval.settled' || t === 'clarify.settled') && typeof p.prompt_id === 'string') {
      this._cancelByServerId(p.prompt_id);
      return;
    }
    if (t === 'session.open_requests') {
      const list = Array.isArray(p.open_requests) ? p.open_requests : [];
      if (list.length) this._restoreOpenRequests(list, env.session_id || '');
      return;
    }
    if (t === 'session.replay_gap') {
      const gapTabId = this._resolveTabIdForSession(env.session_id || '');
      const gapTab = gapTabId ? this.tabs.get(gapTabId) : null;
      if (gapTab) {
        if (gapTab.liveId === env.session_id) {
          this.liveByTab.delete(gapTab.liveId);
          gapTab.liveId = '';
        }
        if (gapTab.current && !gapTab.current.finished) {
          gapTab.current._emit({ type: 'notice', text: '连接恢复期间部分流式事件已过期，下次操作将按会话快照同步' });
        }
      }
      return;
    }
    // 按 session_id 路由到活跃回合（兼容 live/stored 两种 id）
    const tabId = this._resolveTabIdForSession(env.session_id || '');
    if (tabId) {
      const tab = this.tabs.get(tabId);
      if (tab && tab.current) tab.current.handleEvent(env);
    } else if (t === 'message.complete' || t === 'error') {
      // 无归属的完成事件：忽略（广播型）
    }
  }

  submit(tabId, opts, callbacks) {
    const cb = callbacks || {};
    const failFast = (msg) => {
      try { cb.onError && cb.onError(new Error(msg)); } catch {}
      // 只发 onError 不够：渲染层 send() 已把 tab.running 置 true，没有 close 就永远解不开
      try { cb.onClose && cb.onClose({ exitCode: 1, error: msg }); } catch {}
    };
    if (!tabId) { failFast('缺少会话页签，无法发送'); return null; }
    const tab = this.tabs.get(tabId) || { queue: [], current: null, sessionId: '', liveId: '', storedId: '', model: '' };
    this.tabs.set(tabId, tab);
    if (tab.queue.length >= 8) {
      log.warn('chat', 'submit queue full', { tabId });
      failFast('排队请求过多，请稍后重试');
      return this.getTabState(tabId);
    }
    tab.queue.push({ opts, callbacks: cb });
    if (!tab.current) this._next(tabId);
    return this.getTabState(tabId);
  }

  _next(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.current || tab.queue.length === 0) return;
    const q = tab.queue.shift();
    const opts = q.opts || {};
    const callbacks = q.callbacks || {};
    const turn = new GatewayTurn(this, tabId, { ...opts, sessionId: opts.sessionId || tab.sessionId || tab.storedId }, {
      onEvent: (evt) => callbacks.onEvent(evt),
      onError: (err) => callbacks.onError && callbacks.onError(err),
      onClose: (summary) => {
        if (summary.sessionId) { tab.sessionId = summary.sessionId; tab.storedId = summary.sessionId; }
        if (summary.model) tab.model = summary.model;
        tab.current = null;
        // 单个回调异常不能堵住队列：否则后续排队回合永远不会启动
        try { callbacks.onClose && callbacks.onClose(summary); }
        catch (e) { log.warn('chat', `onClose callback: ${e.message}`); }
        this._next(tabId);
      },
    });
    tab.current = turn;
    try { callbacks.onStarted && callbacks.onStarted(turn); } catch {}
  }

  abort(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    // 停止必须同时废掉排队中的后续回合，否则中断当前轮后 _next() 会自动开下一轮
    const pending = tab.queue.splice(0);
    for (const q of pending) {
      try { q.callbacks.onClose && q.callbacks.onClose({ aborted: true, exitCode: 130 }); } catch {}
    }
    if (tab.current) tab.current.abort();
  }

  /** 页签关闭：中止在途回合与排队，并释放主进程 Map 与 liveId 映射，避免长期运行泄漏。 */
  closeTab(tabId) {
    if (!tabId) return;
    this.abort(tabId);
    for (const [lid, tid] of this.liveByTab) {
      if (tid === tabId) this.liveByTab.delete(lid);
    }
    this.tabs.delete(tabId);
  }

  abortAll() { for (const tabId of this.tabs.keys()) this.abort(tabId); }

  getTabState(tabId) {
    const tab = this.tabs.get(tabId);
    return tab ? { sessionId: tab.sessionId || tab.storedId, model: tab.model, running: !!tab.current, queued: tab.queue.length } : null;
  }
}

module.exports = { ChatChannel, GatewayTurn, resolveHermesBin, DEFAULT_HERMES };
