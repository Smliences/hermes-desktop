# Hermes Desktop 主界面 UI 与交互优化方案

> 基于 `/grill-me` 访谈共识整理，覆盖亮/暗双主题同等打磨，并通过共享 CSS Token 自动同步子页面（群聊 / 看板 / 插件 / 技能 / 消息平台 / 设置 / 浮窗）。

---

## 一、设计总纲

- **视觉气质**：精致极简工作台（macOS 原生 + Linear 感）。统一单套设计语言，消除现有 DeepSeek 蓝白、Claude 覆盖层、WorkBuddy 工具流三套风格混搭的割裂感。
- **色彩与层次**：
  - 浅色：纯净中性画布（主区 / 侧栏 / 浮层三档清晰明度阶梯），发丝级描边（`--line` / `--line-2`）替代粗重边框与灰脏投影。
  - 深色：高质感深炭灰层次（避免黑底发糊与高饱和刺眼），微亮内描边增强卡片边界。
  - 强调色：品牌蓝（`--blue` / `--accent`）克制收敛，只用于主行动点、选中态与键盘焦点环。
- **契约与安全红线**：严格保留所有现有 DOM ID、`<hm-select>` 零原生下拉约束、CSP 策略、无硬编码十六进制色（统一 Token）、状态条上下文圆环 `#st-ctx` 与现有 311+ 契约测试兼容。

---

## 二、里程碑 1：视觉 Token 统一与主界面布局重塑

### 1.1 共享设计 Token 与样式收敛
- **文件**：`renderer/styles.css`、`renderer/styles/claude-theme.css`、`renderer/styles/rail.css`
- **改动**：
  - 梳理并统一亮/暗双主题表面层级、边框、微阴影（`--elev` / `--elev-sm`）、圆角体系（小控件 `8px`、卡片 `12px`、输入卡 `16px`、气泡 `16px`）、统一过渡曲线（`cubic-bezier(0.2, 0, 0, 1)`）。
  - 清理 `claude-theme.css` 与 `styles.css` / `chat.css` 之间互相打架的重复覆盖规则，确保子页面（群聊 / 看板 / 设置 / 市场）自动继承统一质感。

### 1.2 左侧栏精简与会话区扩容
- **文件**：`renderer/index.html`、`renderer/styles.css`、`renderer/sidebar/sessions.js`
- **改动**：
  - **压缩上半区高度**：保留品牌行左对齐与 Profile 胶囊（符合 `3ac` 契约），把 5 个模块入口（消息平台 / 插件 / 技能 / 看板 / 群聊）整合为更紧凑的导航组（支持折叠「工作区」或紧凑双列网格，预计释放约 90–110px 纵向高度给会话列表），并增加清晰的活动高亮态。
  - **会话列表质感**：优化项目分组头与时间分桶（置顶 / 今天 / 昨天 / 其他）层级对比；选中态采用精致柔底 + 左侧微妙指示；悬停时 `⋯` 菜单平滑显现且不与时间戳抖动碰撞；底部连接状态点与设置齿轮收紧对齐。

### 1.3 顶栏补全会话上下文 + 落地页极简化
- **文件**：`renderer/index.html`、`renderer/chat/stream.js`、`renderer/styles.css`
- **改动**：
  - **顶栏（`#chat-head`）**：
    - 对话态新增当前会话标题（省略号截断 + hover 完整标题）与所属项目徽标（若有 `cwd`）。
    - 将「对话 | 轨迹」升级为精致的分段控件（Segmented Control），与右侧预览栏标签风格统一。
  - **新会话落地页（`#landing`）**：
    - 收敛视觉噪音：更干净的品牌徽标 + 问候标题，移除冗余说明文案和重复入口。
    - 快捷入口重整为克制的轻量胶囊（包含「群聊」「任务看板」「斜杠指令」「新建项目」），视觉上退后半档，突出中央输入卡。

### 1.4 聊天消息流降噪与层级重塑
- **文件**：`renderer/styles/chat.css`、`renderer/styles/enhancements.css`、`renderer/chat/stream.js`
- **改动**：
  - **操作与元信息降噪**：`.msg-foot-row` 保持不跳动占位，但操作按钮默认降透明度/收小至精致的 `26×26`，hover 或键盘聚焦时清晰显现；精简 `.turn-head` / `.turn-meta` 视觉重量，让正文成为绝对视觉中心。
  - **工具调用与思考块降级紧凑化**：`.tool-row`、`.step-group` 与 `.think-box` 字号比正文低一档（`calc(var(--ui-fs) * 0.875)`），收敛为统一 `10px` 圆角的紧凑卡片，展开详情区边框/背景层次与代码块完全统一。
  - **排版细节**：统一代码块、表格、引用块、用户气泡圆角与间距节奏，优化暗色模式下代码块头、diff 高亮与表格 hover 对比度。

### 1.5 输入区（Composer）与底部单一信息带整合
- **文件**：`renderer/index.html`、`renderer/styles/chat.css`、`renderer/styles/claude-theme.css`
- **改动**：
  - **悬浮输入卡**：圆角收紧至 `16px`，优化默认轻浮影与克制品牌蓝焦点环；工具栏清晰划分为「左侧上下文（附件 / 项目 / 审批）」与「右侧执行（模型与思考 / 停止 / 发送）」，发送键采用利落的品牌蓝高亮态。
  - **底部双栏合一**：将原有的 `.composer-foot`（免责声明 + `⌘/` 快捷键 + 字数）与 `#status-strip` 收拢为一条高质感极细信息带，去掉与 `#chip-model` 重复的冗余模型噪音（保留契约所需全部 DOM ID，如 `#st-ctx`、`#st-ctx-pct`、`#ctx-ring-arc`、`#btn-help`、`#input-count` 等，通过布局与显隐策略实现干净单行体验）。

### 里程碑 1 验收标准
- 无头浏览器实拍亮/暗双主题主界面截图（落地页、活跃对话含代码块与工具调用、侧栏折叠/展开、右侧栏打开）逐一视觉自检。
- `npm test`（服务单测 + 全量契约 + 打包检查）与 `npm run test:ui`（UI 冒烟测试）0 失败。
- 重启桌面端守护进程，提交 Git commit。

---

## 三、里程碑 2：全套高频交互升级

### 2.1 微动效与即时反馈统一
- **文件**：`renderer/styles.css`、`renderer/styles/chat.css`、`renderer/styles/enhancements.css`、`renderer/chat/stream.js`
- 统一侧栏、抽屉、弹出菜单与右侧栏开关过渡曲线；复制按钮点击切换「✓ 已复制」微反馈；流式生成态采用柔和呼吸光而非生硬方块闪烁；全面遵守 `prefers-reduced-motion`。

### 2.2 侧栏会话右键上下文菜单
- **文件**：`renderer/sidebar/sessions.js`
- 为 `#session-list` 会话项绑定 `contextmenu` 事件，复用现有 `openSessionMenu`（置顶 / 重命名 / 移入项目 / 导出 / 删除），并支持鼠标坐标精准定位与边界防溢出。

### 2.3 多会话滚动位置记忆与防抢滚动条
- **文件**：`renderer/chat/stream.js`、`renderer/sidebar/sessions.js`
- 每个 Tab 记录独立 `scrollTop` 与 `pinnedToBottom` 状态：切回历史会话自动恢复阅读位置；流式生成时若用户主动上滑阅读，绝不强行拉回底部，并在「↓ 回到底部」悬浮胶囊上显示柔和脉冲提示。

### 2.4 命令面板（`⌘K`）全面强化
- **文件**：`renderer/chat/slash.js`、`renderer/styles/enhancements.css`
- 升级 `⌘K` 为分组模糊搜索面板：支持一键搜索并跳转 **最近会话**、**导航页面（群聊 / 看板 / 插件 / 技能 / 消息平台 / 设置）**、**切换模型**、**切换 Profile** 及 **常用斜杠动作**，支持键盘上下键跨组导航与高亮匹配关键词。

### 2.5 粘贴/附加图片缩略图预览
- **文件**：`renderer/input/composer.js`、`renderer/styles/enhancements.css`
- 在 `#attach-list` 中对图片类附件渲染真实 `file://` 缩略图卡片（带悬浮大图预览/文件名与快捷删除键），并保持 PDF/普通文件优雅徽章展示，严格遵守现有 CSP（`img-src 'self' data: file: http: https:`）。

### 2.6 排队消息快捷编辑与顺序管理
- **文件**：`renderer/input/composer.js`、`renderer/styles/enhancements.css`
- 在 `#queue-bar` 中为待发送消息提供「回填编辑（移回输入框）」「上移插队」「删除」快捷按钮，让连续派发任务更顺手。

### 2.7 长对话提问快速跳转（上/下一条用户消息）
- **文件**：`renderer/index.html`、`renderer/chat/stream.js`、`renderer/shortcuts/shortcuts.js`、`renderer/styles/enhancements.css`
- 当会话包含多轮提问（≥ 2 条用户消息）时，在对话区边缘提供极简悬浮的「↑ / ↓ 提问跳转」小胶囊（同时支持快捷键 `Option+↑` / `Option+↓` 或在非输入态导航），点击平滑滚动定位并轻高亮目标提问，并可展开轻量大纲直达任意一轮。

### 里程碑 2 验收标准
- 补充对应契约与 UI 冒烟测试覆盖新增交互。
- 实机 / 无头浏览器验证亮暗双主题交互无错位、无报错。
- `npm test` + `npm run test:ui` 全部通过，重启应用并提交 Git commit。
