# Hermes Desktop Client

**中文** | [English](README.en.md)

> Hermes 官方桌面客户端太丑了，于是仿照 DeepSeek 风格写了这个壳子。

连接本机 `hermes` CLI（Nous Research Hermes Agent）的 Electron 桌面客户端。采用 **Apple Liquid Glass 4 级液态玻璃视觉体系**（Dark / Light 双主题）与 macOS 内嵌悬浮画布，聚焦流畅对话、悬浮球 HUD 速记与多任务工作流。

<p align="center">
  <img src="docs/assets/preview-dark.png" alt="Dark Mode Chat" width="100%" />
</p>

<details>
<summary>查看明亮模式（极简新建会话页）</summary>
<p align="center">
  <img src="docs/assets/preview-light-landing.png" alt="Light Mode Landing" width="100%" />
</p>
</details>

### 悬浮球与 HUD 形态

| 就绪（呼吸环） | 忙碌（旋转弧） | 待审批（角标） | 离线（红点） |
| :---: | :---: | :---: | :---: |
| <img src="docs/assets/orb-idle.png" width="72" alt="Orb Idle" /> | <img src="docs/assets/orb-busy.png" width="72" alt="Orb Busy" /> | <img src="docs/assets/orb-approval.png" width="72" alt="Orb Approval" /> | <img src="docs/assets/orb-offline.png" width="72" alt="Orb Offline" /> |

<p align="center">
  <img src="docs/assets/preview-hud.png" alt="Hermes HUD" width="560" />
</p>

---

## 下载与安装

- **macOS (x64)**：前往 [Releases v0.2.1](https://github.com/Smliences/hermes-desktop/releases/tag/v0.2.1) 下载 `Hermes.Desktop.Client-0.2.1.dmg`。
- **Gatekeeper 提示**：当前为本地未签名构建包，首次打开若提示「无法验证开发者」，请前往 **系统设置 → 隐私与安全性** 点击 **仍要打开**。

### 前置依赖：`hermes` CLI

本客户端只是 **Nous Research Hermes Agent**（`hermes` CLI）的桌面端外壳，**安装包不捆绑 CLI 与模型服务**，使用前需确保本机已安装并配置好 `hermes`：

| 项目 | 说明 |
|---|---|
| **所需组件** | 本机已安装 `hermes` CLI（支持 `hermes serve` WebSocket 网关，推荐同时具备 `hermes gateway ensure`、`plugins` / `skills` / `kanban` / `rooms` 子命令） |
| **配置来源** | 直接复用 `~/.hermes/`（及 `~/.hermes/profiles/<name>/`）下的 `config.yaml`、`models.json` 与 `state.db` |
| **自动探测路径** | 按 `~/.local/bin/hermes` → `/usr/local/bin/hermes` → `/opt/homebrew/bin/hermes` → `~/bin/hermes` → `PATH` 顺序查找 |
| **无 CLI 降级** | 未检测到 `hermes` 时自动进入 `mock-bridge.js` Demo 模式（仅用于界面预览，无法发起真实对话） |

---

## 核心特性

| 模块 | 能力 |
|---|---|
| **Liquid Glass 工作区** | macOS 悬浮画布 + 4 级液态玻璃分层（L1 画布 / L1.5 磨砂槽 / L2 浮起玻璃卡与控件 / L3 毛玻璃弹层）、Dark/Light 双主题、无边框 Hermes 品牌标与居中淡雅水印落地页、全局中性玻璃聚焦环 |
| **流式对话与纠偏** | 块级增量 Markdown、折叠思考与工具步骤、液态玻璃输入台与圆镜发送/停止钮、执行中 `⌘Enter` 即刻插话、排队消息上移/编辑 |
| **导航与命令面板** | 左侧主导航 / 项目分组 / 会话 / 设置统一悬浮玻璃选中态、`⌘K` 分组模糊搜索、`⌥↑/↓` 提示词跳转、滚动位置记忆 |
| **桌面悬浮球 & HUD** | `84×84` 瓷釉悬浮球 + 独立迷你聊天窗，支持与主窗口双向切换、独立上下文隔离 |
| **Hosted Rooms 群聊** | 圆角液态玻璃双栏与抽屉、多成员群聊房间、JSON-RPC 实时桥接、成员级 Profile 与模型配置 |
| **看板与右侧预览** | 液态玻璃任务卡片与筛选胶囊、Linear 风格任务详情模态框、Markdown / 网页 / PDF / 图片 / 表格实时热预览 |
| **多 Profile & 插件技能** | `userData` 独立隔离切换、宿主机网关复用（免重启）、插件/技能磁盘缓存秒开与详情页启停 |

---

## 快捷键

| 快捷键 | 功能 |
|---|---|
| `⌘⇧M` | 收起主窗口成桌面悬浮球（保留 Dock 与 `⌘+Tab` 切换入口） |
| `⌥⇧H` (`Option + Shift + H`) | 主窗收起后全局唤起 / 收起悬浮球 HUD 聊天窗 |
| `⌥⇧J` (`Option + Shift + J`) | 在悬浮球 HUD 内快速切回主窗口 |
| `⌘ / Ctrl + K` | 打开分组命令面板 |
| `⌘ / Ctrl + B` | 显示 / 隐藏左侧栏 |
| `⌘ / Ctrl + T` | 新建会话页签 |
| `⌘ / Ctrl + F` | 会话内查找 / 侧栏搜索 |
| `⌘ / Ctrl + 1 / 2` | 切换「对话 / 轨迹」视图 |
| `Option + ↑ / ↓` | 在历史提示词间快速跳转 |
| `⌘ / Ctrl + Enter` | 发送消息 / 生成中即刻插话 |
| `⌘ / Ctrl + /` | 查看全部快捷键 |

---

## 开发与构建

```sh
npm install
npm start          # 启动桌面端
npm test           # 服务层单测 + 静态契约检查 + 打包自检
npm run test:ui    # 无头 Chrome UI 冒烟测试
npm run dist:mac   # 打包 macOS .dmg（另有 dist:dir / dist:win / dist:linux）
```

<details>
<summary>架构、技术边界与测试说明</summary>

```text
Renderer (renderer/, vanilla JS)     ── 对话流 / 侧栏 / 预览与看板 / 群聊 / 迷你小窗
        ▲
        │ contextBridge 白名单 (sandbox: true, contextIsolation: true)
        ▼
Main (main/main.js + main/services/) ── 纯 Node 服务层（可独立单测）
        ├── WS /api/ws       ──▶ hermes serve（优先复用宿主机网关，回落 --isolated）
        ├── SQLite (只读)    ──▶ ~/.hermes[/profiles/<name>]/state.db
        └── CLI / REST       ──▶ 插件 · 技能 · 市场 · MCP · 看板 · 群聊
```

- **运行时健壮性**：支持后端换代（`generation`）与断线无损回放、`渲染层跨页签隔离`，以及带账单/额度指引的 `failed_turn` 结构化错误卡片。
- **悬浮球与 HUD**：支持「常驻小圆球 / 仅快捷键唤起」双模式（持久化于 `orb-prefs.json`）、单视觉信号呼吸状态、屏幕坐标增量式拖动，以及内置最近会话与 Profile 下拉入口。
- **界面与布局**：全应用统一自绘下拉（`hm-select`），右侧「预览 / 看板」双页签支持 `rail-resize.js` 调节宽度（`280–760px`，主区至少留白 `420px`，写入 `--rail-w`）。

| 命令 | 说明 |
|---|---|
| `npm run test:services` | 纯 Node 服务层回归测试（SQLite fixture、假网关、看板 REST、CLI 解析） |
| `npm run test:contracts` | IPC / DOM / CSS / 安全边界 / 状态机静态契约检查 |
| `npm run pack:check` | 打包静态自检（图标、入口、依赖、`asar` 配置与资源引用） |

</details>
